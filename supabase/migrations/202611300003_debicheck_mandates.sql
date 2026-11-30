-- DebiCheck mandates, verified payouts and collections — 30 November 2026.
--
-- Enforces four rules in the database so no screen, script or staff action can bypass them:
--   1. The debit order equals the offer: amount = total repayment, date = repayment date,
--      tracking on. Offer terms lock once accepted.
--   2. Payouts go only to the bank account on the debit order, and only after the provider's
--      account-holder check confirmed the borrower's name and ID number.
--   3. Only the provider can confirm approval, through server-side Edge Functions using the
--      service role. The manual "student types a reference, staff verify it" path is removed.
--   4. One open application or loan per student, and every provider message is kept in an
--      append-only evidence log.
--
-- Provider calls are made by Edge Functions (supabase/functions). This migration is
-- provider-neutral: 'stitch', 'netcash' and a 'test' provider share the same tables.

-- ---------------------------------------------------------------------------
-- Statuses and activity types
-- ---------------------------------------------------------------------------
alter table public.student_loan_applications drop constraint if exists student_loan_applications_status_check;
alter table public.student_loan_applications add constraint student_loan_applications_status_check
  check (status in ('draft','submitted','under_review','action_required','approved','disbursed','repaid','declined','cancelled'));

alter table public.student_activity_events drop constraint if exists student_activity_events_event_type_check;
alter table public.student_activity_events add constraint student_activity_events_event_type_check
  check (event_type in ('application_started','application_progressed','application_status_changed',
    'application_amount_changed','document_uploaded','document_reviewed','document_removed',
    'loan_disbursed','staff_reminder','debit_order_updated','loan_repayment_updated'));

-- ---------------------------------------------------------------------------
-- Rule 4a: one open application or loan per student
-- ---------------------------------------------------------------------------
create or replace function private.enforce_one_open_loan()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.student_loan_applications as other
    where other.user_id = new.user_id and other.id <> new.id
      and other.status not in ('repaid','declined','cancelled')
  ) then
    raise exception 'You already have an open application or loan. It must be repaid or closed before you start another.'
      using errcode = '23505';
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_one_open_loan on public.student_loan_applications;
create trigger enforce_one_open_loan
  before insert or update of status, user_id on public.student_loan_applications
  for each row when (new.status not in ('repaid','declined','cancelled'))
  execute function private.enforce_one_open_loan();

create unique index if not exists student_loan_applications_one_open_per_student
  on public.student_loan_applications (user_id)
  where status not in ('repaid','declined','cancelled');

-- ---------------------------------------------------------------------------
-- Offers: the provider handles authorization, so the manual link fields become optional
-- ---------------------------------------------------------------------------
alter table public.buddy_application_offers
  alter column mandate_provider drop not null,
  alter column mandate_request_reference drop not null,
  alter column mandate_authorization_url drop not null;

-- Rule 1 (part): offer terms cannot change once the student has decided.
create or replace function private.lock_offer_terms()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.offer_status <> 'offered'
     and (new.principal_amount, new.interest_amount, new.initiation_fee, new.service_fee,
          new.total_repayment, new.repayment_date, new.user_id, new.application_id)
         is distinct from
         (old.principal_amount, old.interest_amount, old.initiation_fee, old.service_fee,
          old.total_repayment, old.repayment_date, old.user_id, old.application_id) then
    raise exception 'Offer terms are locked once the student has accepted or declined.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists lock_offer_terms on public.buddy_application_offers;
create trigger lock_offer_terms before update on public.buddy_application_offers
  for each row execute function private.lock_offer_terms();

-- ---------------------------------------------------------------------------
-- Debit orders (DebiCheck mandates)
-- ---------------------------------------------------------------------------
create table if not exists public.debit_mandates (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references public.buddy_application_offers(id) on delete restrict,
  application_id uuid not null references public.student_loan_applications(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  provider text not null check (provider in ('stitch','netcash','test')),
  provider_mandate_ref text check (provider_mandate_ref is null or char_length(provider_mandate_ref) between 1 and 200),
  amount_cents integer not null check (amount_cents > 0),
  collection_date date not null,
  tracking_days smallint not null check (tracking_days between 1 and 10),
  status text not null default 'requested' check (status in ('requested','approved','declined','expired','cancelled')),
  status_detail text check (status_detail is null or char_length(status_detail) <= 300),
  account_holder_verified boolean not null,
  account_bank text not null check (char_length(account_bank) between 2 and 60),
  account_last4 text not null check (account_last4 ~ '^[0-9]{4}$'),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint debit_mandates_provider_ref_unique unique (provider, provider_mandate_ref),
  constraint debit_mandate_approval_metadata check ((status = 'approved') = (approved_at is not null)),
  constraint debit_mandate_requires_verified_holder check (account_holder_verified)
);

create unique index if not exists debit_mandates_one_live_per_offer
  on public.debit_mandates (offer_id) where status in ('requested','approved');
create index if not exists debit_mandates_user_created_idx on public.debit_mandates (user_id, created_at desc);
create index if not exists debit_mandates_application_idx on public.debit_mandates (application_id);

alter table public.debit_mandates enable row level security;
drop policy if exists "Students read their own debit orders" on public.debit_mandates;
create policy "Students read their own debit orders" on public.debit_mandates
  for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.debit_mandates from anon, authenticated;
grant select on public.debit_mandates to authenticated;

-- Rule 1: the debit order must equal the accepted offer, with tracking on.
-- Rule 3: status moves only forward, and only the service role (Edge Functions) writes here.
create or replace function private.guard_debit_mandate()
returns trigger language plpgsql security definer set search_path = '' as $$
declare offer_row public.buddy_application_offers%rowtype;
begin
  if tg_op = 'DELETE' then
    raise exception 'Debit order records are kept for disputes and cannot be deleted.' using errcode = '42501';
  end if;

  select * into offer_row from public.buddy_application_offers where id = new.offer_id;
  if not found
     or new.user_id <> offer_row.user_id
     or new.application_id <> offer_row.application_id
     or new.amount_cents <> offer_row.total_repayment * 100
     or new.collection_date <> offer_row.repayment_date then
    raise exception 'The debit order must match the accepted offer exactly.' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    if offer_row.offer_status <> 'accepted' then
      raise exception 'The student must accept the offer before a debit order is requested.' using errcode = '23514';
    end if;
    if new.status <> 'requested' or new.approved_at is not null then
      raise exception 'A new debit order starts as requested.' using errcode = '23514';
    end if;
    return new;
  end if;

  if (new.offer_id, new.application_id, new.user_id, new.provider, new.amount_cents, new.collection_date,
      new.tracking_days, new.account_holder_verified, new.account_bank, new.account_last4, new.created_at)
     is distinct from
     (old.offer_id, old.application_id, old.user_id, old.provider, old.amount_cents, old.collection_date,
      old.tracking_days, old.account_holder_verified, old.account_bank, old.account_last4, old.created_at) then
    raise exception 'Debit order terms cannot be changed. Cancel it and request a new one.' using errcode = '23514';
  end if;
  if old.provider_mandate_ref is not null and new.provider_mandate_ref is distinct from old.provider_mandate_ref then
    raise exception 'The provider reference cannot be changed.' using errcode = '23514';
  end if;
  if new.status <> old.status and not (
       (old.status = 'requested' and new.status in ('approved','declined','expired','cancelled'))
    or (old.status = 'approved' and new.status = 'cancelled')
  ) then
    raise exception 'Debit order status cannot move from % to %.', old.status, new.status using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists guard_debit_mandate on public.debit_mandates;
create trigger guard_debit_mandate before insert or update or delete on public.debit_mandates
  for each row execute function private.guard_debit_mandate();

-- Encrypted account details live in the unexposed private schema. The Edge Function encrypts
-- them with a key held only in its secrets; the database never sees the plain account number.
create table if not exists private.debit_mandate_accounts (
  mandate_id uuid primary key references public.debit_mandates(id) on delete restrict,
  account_ciphertext text not null check (char_length(account_ciphertext) between 20 and 4000),
  account_fingerprint text not null check (account_fingerprint ~ '^[0-9a-f]{64}$'),
  holder_check jsonb not null,
  created_at timestamptz not null default now()
);
alter table private.debit_mandate_accounts enable row level security;
revoke all on private.debit_mandate_accounts from anon, authenticated;

-- Rule 4b: every provider message is kept, append-only.
create table if not exists private.debit_provider_events (
  id bigint generated always as identity primary key,
  provider text not null check (provider in ('stitch','netcash','test')),
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 200),
  event_type text not null check (char_length(event_type) between 1 and 100),
  provider_mandate_ref text,
  payload jsonb not null,
  authenticity text not null check (authenticity in ('signature_verified','confirmed_by_provider_api')),
  received_at timestamptz not null default now(),
  constraint debit_provider_events_unique unique (provider, provider_event_id)
);
alter table private.debit_provider_events enable row level security;
revoke all on private.debit_provider_events from anon, authenticated;

create or replace function private.forbid_evidence_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'This record is evidence and cannot be changed or deleted.' using errcode = '42501';
end;
$$;

drop trigger if exists debit_provider_events_append_only on private.debit_provider_events;
create trigger debit_provider_events_append_only before update or delete on private.debit_provider_events
  for each row execute function private.forbid_evidence_change();
drop trigger if exists debit_provider_events_no_truncate on private.debit_provider_events;
create trigger debit_provider_events_no_truncate before truncate on private.debit_provider_events
  for each statement execute function private.forbid_evidence_change();
drop trigger if exists debit_mandate_accounts_append_only on private.debit_mandate_accounts;
create trigger debit_mandate_accounts_append_only before update or delete on private.debit_mandate_accounts
  for each row execute function private.forbid_evidence_change();

-- ---------------------------------------------------------------------------
-- Collections (repayments)
-- ---------------------------------------------------------------------------
create table if not exists public.loan_collections (
  id uuid primary key default gen_random_uuid(),
  mandate_id uuid not null references public.debit_mandates(id) on delete restrict,
  application_id uuid not null references public.student_loan_applications(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  provider_collection_ref text not null check (char_length(provider_collection_ref) between 1 and 200),
  amount_cents integer not null check (amount_cents > 0),
  status text not null check (status in ('submitted','tracking','collected','failed','disputed','reversed')),
  status_detail text check (status_detail is null or char_length(status_detail) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint loan_collections_ref_unique unique (mandate_id, provider_collection_ref)
);
create index if not exists loan_collections_user_idx on public.loan_collections (user_id, created_at desc);
alter table public.loan_collections enable row level security;
drop policy if exists "Students read their own repayments" on public.loan_collections;
create policy "Students read their own repayments" on public.loan_collections
  for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.loan_collections from anon, authenticated;
grant select on public.loan_collections to authenticated;

-- ---------------------------------------------------------------------------
-- Rules 2 and 3: payouts only to the verified debit-order account, only after approval
-- ---------------------------------------------------------------------------
alter table public.buddy_loan_disbursements
  add column if not exists mandate_id uuid references public.debit_mandates(id) on delete restrict,
  add column if not exists destination_fingerprint text,
  add column if not exists provider_payout_ref text;

create or replace function private.guard_disbursement()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  mandate_row public.debit_mandates%rowtype;
  offer_row public.buddy_application_offers%rowtype;
  account_fp text;
begin
  if tg_op = 'DELETE' then
    raise exception 'Payout records are kept and cannot be deleted.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'Payout records cannot be changed.' using errcode = '42501';
  end if;
  select * into mandate_row from public.debit_mandates where id = new.mandate_id;
  if not found or mandate_row.status <> 'approved' or not mandate_row.account_holder_verified then
    raise exception 'Funds can only be sent after the provider confirms the debit order.' using errcode = '23514';
  end if;
  if mandate_row.application_id is distinct from new.application_id or mandate_row.user_id <> new.user_id then
    raise exception 'The payout must match the debit order''s application and student.' using errcode = '23514';
  end if;
  select account_fingerprint into account_fp from private.debit_mandate_accounts where mandate_id = mandate_row.id;
  if account_fp is null or new.destination_fingerprint is distinct from account_fp then
    raise exception 'Funds can only be sent to the verified bank account on the debit order.' using errcode = '23514';
  end if;
  select * into offer_row from public.buddy_application_offers where id = mandate_row.offer_id;
  if new.principal_amount <> offer_row.principal_amount then
    raise exception 'The payout must equal the offered amount.' using errcode = '23514';
  end if;
  if nullif(btrim(coalesce(new.provider_payout_ref, '')), '') is null then
    raise exception 'A provider payout reference is required.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_disbursement on public.buddy_loan_disbursements;
create trigger guard_disbursement before insert or update or delete on public.buddy_loan_disbursements
  for each row execute function private.guard_disbursement();

create unique index if not exists buddy_loan_disbursements_one_per_application
  on public.buddy_loan_disbursements (application_id);

-- A payout lock stops double payouts if a button is clicked twice or a request is retried.
create table if not exists private.payout_locks (
  application_id uuid primary key references public.student_loan_applications(id) on delete restrict,
  mandate_id uuid not null references public.debit_mandates(id) on delete restrict,
  idempotency_key uuid not null default gen_random_uuid(),
  requested_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
alter table private.payout_locks enable row level security;
revoke all on private.payout_locks from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Rule 3: remove the manual verification path
-- ---------------------------------------------------------------------------
drop function if exists public.student_submit_mandate_reference(uuid, text);
drop function if exists public.buddy_admin_review_mandate(uuid, boolean, text);
drop function if exists public.buddy_admin_record_disbursement(uuid, text);
drop function if exists public.buddy_admin_send_offer(uuid, integer, date, text, text, text);

-- Offers no longer carry a manual link; the student sets up DebiCheck after accepting.
create or replace function public.buddy_admin_send_offer(p_application_id uuid, p_principal_amount integer, p_repayment_date date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  admin_role text;
  app_row public.student_loan_applications%rowtype;
  repeat_loan boolean;
  interest_value integer;
  initiation_value integer;
  service_value integer;
  offer_row public.buddy_application_offers%rowtype;
  year_start timestamptz;
begin
  admin_role := private.require_buddy_admin();
  if admin_role not in ('operations_admin','owner_admin') then
    raise exception 'Your role cannot issue an offer.' using errcode = '42501';
  end if;
  select * into app_row from public.student_loan_applications where id = p_application_id for update;
  if not found or app_row.status <> 'approved' then
    raise exception 'Approve the application before preparing an offer.' using errcode = '23514';
  end if;
  if p_principal_amount is null or p_principal_amount < 100 or p_principal_amount > app_row.requested_amount
     or p_principal_amount % 100 <> 0 then
    raise exception 'Choose an approved amount in R100 steps, no higher than requested.' using errcode = '23514';
  end if;
  if p_repayment_date is null or p_repayment_date <= (pg_catalog.now() at time zone 'Africa/Johannesburg')::date then
    raise exception 'Choose a repayment date after today.' using errcode = '23514';
  end if;
  if exists (select 1 from public.buddy_application_offers where application_id = app_row.id) then
    raise exception 'An offer has already been issued for this application.' using errcode = '23514';
  end if;
  if exists (
    select 1 from (values ('south_african_id'),('proof_of_registration'),('proof_of_residence'),('bank_statements')) as required(document_type)
    where not exists (
      select 1 from (
        select distinct on (review.document_type) review.document_type, review.review_status
        from public.student_document_reviews as review
        where review.application_id = app_row.id
        order by review.document_type, review.created_at desc
      ) latest where latest.document_type = required.document_type and latest.review_status = 'accepted'
    )
  ) then raise exception 'Accept all four latest documents before issuing an offer.' using errcode = '23514'; end if;

  year_start := pg_catalog.date_trunc('year', pg_catalog.now() at time zone 'Africa/Johannesburg') at time zone 'Africa/Johannesburg';
  repeat_loan := exists (
    select 1 from public.buddy_loan_disbursements as disbursement
    where disbursement.user_id = app_row.user_id and disbursement.disbursed_at >= year_start
  );
  interest_value := pg_catalog.round(p_principal_amount * case when repeat_loan then 0.03 else 0.05 end)::integer;
  initiation_value := pg_catalog.round(p_principal_amount * 0.15)::integer;
  service_value := least(60, pg_catalog.round(p_principal_amount * case when repeat_loan then 0.22 else 0.20 end)::integer);

  insert into public.buddy_application_offers(
    application_id, user_id, principal_amount, interest_amount, initiation_fee,
    service_fee, total_repayment, repayment_date, created_by
  ) values (
    app_row.id, app_row.user_id, p_principal_amount, interest_value, initiation_value,
    service_value, p_principal_amount + interest_value + initiation_value + service_value,
    p_repayment_date, (select auth.uid())
  ) returning * into offer_row;

  insert into public.student_activity_events(user_id, application_id, event_type, title, detail)
  values (app_row.user_id, app_row.id, 'application_status_changed', 'Your written offer is ready',
    'Review the amount, total repayment and date. If you accept, you will approve a DebiCheck debit order in your banking app.');
  perform private.write_buddy_admin_audit('offer_issued', app_row.id, null,
    pg_catalog.jsonb_build_object('offer_id', offer_row.id, 'principal_amount', offer_row.principal_amount,
      'total_repayment', offer_row.total_repayment));
  return pg_catalog.to_jsonb(offer_row);
end;
$$;
revoke execute on function public.buddy_admin_send_offer(uuid, integer, date) from public, anon;
grant execute on function public.buddy_admin_send_offer(uuid, integer, date) to authenticated;

-- Staff view: the offer plus its latest debit order, repayments and payout (no account details).
create or replace function public.buddy_admin_get_application_offer(p_application_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare admin_role text; result jsonb;
begin
  admin_role := private.require_buddy_admin();
  if admin_role not in ('operations_admin','owner_admin') then raise exception 'Your role cannot view offers.' using errcode = '42501'; end if;
  select pg_catalog.to_jsonb(offer)
    || pg_catalog.jsonb_build_object(
      'debit_mandate', (
        select pg_catalog.to_jsonb(m) from public.debit_mandates m
        where m.offer_id = offer.id order by m.created_at desc limit 1),
      'collections', coalesce((
        select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) order by c.created_at desc)
        from public.loan_collections c where c.application_id = offer.application_id), '[]'::jsonb),
      'disbursement', (
        select pg_catalog.jsonb_build_object('disbursed_at', d.disbursed_at, 'provider_payout_ref', d.provider_payout_ref, 'principal_amount', d.principal_amount)
        from public.buddy_loan_disbursements d where d.application_id = offer.application_id))
    into result
    from public.buddy_application_offers offer where offer.application_id = p_application_id;
  return result;
end;
$$;

-- Staff step 1 of a payout: authorise and lock. The Edge Function then pays the verified
-- debit-order account and records the result with the service role.
create or replace function public.buddy_admin_payout_authorize(p_offer_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  admin_role text;
  offer_row public.buddy_application_offers%rowtype;
  app_row public.student_loan_applications%rowtype;
  mandate_row public.debit_mandates%rowtype;
  lock_row private.payout_locks%rowtype;
begin
  admin_role := private.require_buddy_admin();
  if admin_role not in ('operations_admin','owner_admin') then
    raise exception 'Your role cannot send funds.' using errcode = '42501';
  end if;
  select * into offer_row from public.buddy_application_offers where id = p_offer_id for update;
  if not found or offer_row.offer_status <> 'accepted' then
    raise exception 'The student must accept the offer first.' using errcode = '23514';
  end if;
  select * into app_row from public.student_loan_applications where id = offer_row.application_id for update;
  if app_row.status <> 'approved' then
    raise exception 'This application cannot be paid out in its current state.' using errcode = '23514';
  end if;
  select * into mandate_row from public.debit_mandates
    where offer_id = offer_row.id and status = 'approved' order by created_at desc limit 1;
  if not found then
    raise exception 'The debit order has not been approved by the student''s bank yet.' using errcode = '23514';
  end if;
  if exists (select 1 from public.buddy_loan_disbursements where application_id = app_row.id) then
    raise exception 'Funds have already been sent for this application.' using errcode = '23514';
  end if;

  insert into private.payout_locks(application_id, mandate_id, requested_by)
  values (app_row.id, mandate_row.id, (select auth.uid()))
  on conflict (application_id) do nothing;
  select * into lock_row from private.payout_locks where application_id = app_row.id;
  if lock_row.completed_at is not null then
    raise exception 'Funds have already been sent for this application.' using errcode = '23514';
  end if;
  if lock_row.mandate_id <> mandate_row.id then
    raise exception 'A payout is already in progress for a different debit order. Contact the owner admin.' using errcode = '23514';
  end if;

  perform private.write_buddy_admin_audit('payout_requested', app_row.id, null,
    pg_catalog.jsonb_build_object('offer_id', offer_row.id, 'mandate_id', mandate_row.id,
      'principal_amount', offer_row.principal_amount));
  return pg_catalog.jsonb_build_object('mandate_id', mandate_row.id, 'idempotency_key', lock_row.idempotency_key,
    'amount_cents', offer_row.principal_amount * 100);
end;
$$;
revoke execute on function public.buddy_admin_payout_authorize(uuid) from public, anon;
grant execute on function public.buddy_admin_payout_authorize(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Service-role functions used only by Edge Functions
-- ---------------------------------------------------------------------------
create or replace function public.service_mandate_create(
  p_offer_id uuid, p_user_id uuid, p_provider text, p_tracking_days smallint,
  p_account_bank text, p_account_last4 text, p_account_ciphertext text, p_account_fingerprint text, p_holder_check jsonb)
returns public.debit_mandates language plpgsql security definer set search_path = '' as $$
declare offer_row public.buddy_application_offers%rowtype; mandate_row public.debit_mandates%rowtype;
begin
  select * into offer_row from public.buddy_application_offers
    where id = p_offer_id and user_id = p_user_id for update;
  if not found or offer_row.offer_status <> 'accepted' then
    raise exception 'Accept the offer before setting up the debit order.' using errcode = '23514';
  end if;
  if (p_holder_check ->> 'name_match') is distinct from 'true'
     or (p_holder_check ->> 'id_match') is distinct from 'true'
     or (p_holder_check ->> 'account_open') is distinct from 'true'
     or (p_holder_check ->> 'accepts_debits') is distinct from 'true' then
    raise exception 'The bank account must be open, accept debit orders, and be in your own name and ID number.' using errcode = '23514';
  end if;
  insert into public.debit_mandates(offer_id, application_id, user_id, provider, amount_cents, collection_date,
    tracking_days, account_holder_verified, account_bank, account_last4)
  values (offer_row.id, offer_row.application_id, offer_row.user_id, p_provider, offer_row.total_repayment * 100,
    offer_row.repayment_date, p_tracking_days, true, p_account_bank, p_account_last4)
  returning * into mandate_row;
  insert into private.debit_mandate_accounts(mandate_id, account_ciphertext, account_fingerprint, holder_check)
  values (mandate_row.id, p_account_ciphertext, p_account_fingerprint, p_holder_check);
  return mandate_row;
end;
$$;

create or replace function public.service_mandate_attach_ref(p_mandate_id uuid, p_provider_mandate_ref text)
returns void language plpgsql security definer set search_path = '' as $$
declare mandate_row public.debit_mandates%rowtype;
begin
  update public.debit_mandates set provider_mandate_ref = p_provider_mandate_ref
    where id = p_mandate_id and provider_mandate_ref is null returning * into mandate_row;
  if not found then raise exception 'Debit order not found or already linked.' using errcode = 'P0002'; end if;
  insert into public.student_activity_events(user_id, application_id, event_type, title, detail)
  values (mandate_row.user_id, mandate_row.application_id, 'debit_order_updated', 'Approve your debit order',
    'Your bank has been asked to confirm a DebiCheck debit order for R' || (mandate_row.amount_cents / 100)::text
    || ' on ' || pg_catalog.to_char(mandate_row.collection_date, 'DD Mon YYYY') || '. Approve it in your banking app or USSD.');
end;
$$;

-- Used when the provider call fails after the record was created, so the student can retry.
create or replace function public.service_mandate_fail(p_mandate_id uuid, p_detail text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.debit_mandates set status = 'cancelled',
    status_detail = left(nullif(btrim(coalesce(p_detail, '')), ''), 300)
  where id = p_mandate_id and status = 'requested';
end;
$$;

create or replace function public.service_provider_event_record(
  p_provider text, p_provider_event_id text, p_event_type text, p_provider_mandate_ref text, p_payload jsonb, p_authenticity text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare new_id bigint;
begin
  insert into private.debit_provider_events(provider, provider_event_id, event_type, provider_mandate_ref, payload, authenticity)
  values (p_provider, p_provider_event_id, p_event_type, p_provider_mandate_ref, p_payload, p_authenticity)
  on conflict (provider, provider_event_id) do nothing
  returning id into new_id;
  return new_id; -- null means this event was already processed
end;
$$;

create or replace function public.service_mandate_apply_status(
  p_provider text, p_provider_mandate_ref text, p_status text, p_detail text)
returns text language plpgsql security definer set search_path = '' as $$
declare mandate_row public.debit_mandates%rowtype;
begin
  select * into mandate_row from public.debit_mandates
    where provider = p_provider and provider_mandate_ref = p_provider_mandate_ref for update;
  if not found then raise exception 'Unknown debit order reference.' using errcode = 'P0002'; end if;
  if mandate_row.status = p_status then return mandate_row.status; end if;
  update public.debit_mandates set
    status = p_status,
    status_detail = left(nullif(btrim(coalesce(p_detail, '')), ''), 300),
    approved_at = case when p_status = 'approved' then now() else approved_at end
  where id = mandate_row.id returning * into mandate_row;
  insert into public.student_activity_events(user_id, application_id, event_type, title, detail)
  values (mandate_row.user_id, mandate_row.application_id, 'debit_order_updated',
    case p_status
      when 'approved' then 'Debit order approved'
      when 'declined' then 'Debit order declined'
      when 'expired' then 'Debit order request expired'
      else 'Debit order cancelled' end,
    case p_status
      when 'approved' then 'Your bank confirmed the DebiCheck debit order. Buddy will send your funds to the same account.'
      when 'declined' then 'Your bank reports the request was declined. You can request it again from your offer.'
      when 'expired' then 'The approval request timed out. You can request it again from your offer.'
      else 'This debit order is no longer active.' end);
  return mandate_row.status;
end;
$$;

create or replace function public.service_payout_target(p_mandate_id uuid, p_idempotency_key uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  select pg_catalog.jsonb_build_object(
    'provider', m.provider, 'provider_mandate_ref', m.provider_mandate_ref,
    'account_ciphertext', a.account_ciphertext, 'account_fingerprint', a.account_fingerprint,
    'amount_cents', o.principal_amount * 100, 'user_id', m.user_id, 'application_id', m.application_id)
  into result
  from private.payout_locks l
  join public.debit_mandates m on m.id = l.mandate_id
  join private.debit_mandate_accounts a on a.mandate_id = m.id
  join public.buddy_application_offers o on o.id = m.offer_id
  where l.mandate_id = p_mandate_id and l.idempotency_key = p_idempotency_key
    and l.completed_at is null and m.status = 'approved';
  if result is null then raise exception 'No authorised payout matches this request.' using errcode = '42501'; end if;
  return result;
end;
$$;

create or replace function public.service_payout_record(
  p_mandate_id uuid, p_idempotency_key uuid, p_provider_payout_ref text, p_destination_fingerprint text)
returns void language plpgsql security definer set search_path = '' as $$
declare lock_row private.payout_locks%rowtype; mandate_row public.debit_mandates%rowtype; offer_row public.buddy_application_offers%rowtype;
begin
  select * into lock_row from private.payout_locks
    where mandate_id = p_mandate_id and idempotency_key = p_idempotency_key for update;
  if not found or lock_row.completed_at is not null then
    raise exception 'No open payout matches this request.' using errcode = '42501';
  end if;
  select * into mandate_row from public.debit_mandates where id = p_mandate_id;
  select * into offer_row from public.buddy_application_offers where id = mandate_row.offer_id;
  insert into public.buddy_loan_disbursements(user_id, application_id, principal_amount, disbursed_at,
    mandate_id, destination_fingerprint, provider_payout_ref)
  values (mandate_row.user_id, mandate_row.application_id, offer_row.principal_amount, now(),
    mandate_row.id, p_destination_fingerprint, p_provider_payout_ref);
  update public.buddy_application_offers set payment_reference = left(p_provider_payout_ref, 120), updated_at = now()
    where id = offer_row.id;
  update private.payout_locks set completed_at = now() where application_id = lock_row.application_id;
  perform private.write_buddy_admin_audit('disbursement_recorded', mandate_row.application_id, null,
    pg_catalog.jsonb_build_object('mandate_id', mandate_row.id, 'principal_amount', offer_row.principal_amount,
      'provider_payout_ref_recorded', true));
end;
$$;

create or replace function public.service_collections_due(p_within_days integer default 3)
returns table (mandate_id uuid, provider text, provider_mandate_ref text, amount_cents integer, collection_date date, tracking_days smallint)
language sql security definer set search_path = '' as $$
  select m.id, m.provider, m.provider_mandate_ref, m.amount_cents, m.collection_date, m.tracking_days
  from public.debit_mandates m
  join public.student_loan_applications app on app.id = m.application_id
  where m.status = 'approved' and app.status = 'disbursed'
    and m.collection_date <= (now() at time zone 'Africa/Johannesburg')::date + p_within_days
    and not exists (select 1 from public.loan_collections c where c.mandate_id = m.id and c.status not in ('failed'));
$$;

create or replace function public.service_collection_record(
  p_provider text, p_provider_mandate_ref text, p_provider_collection_ref text,
  p_status text, p_amount_cents integer, p_detail text)
returns text language plpgsql security definer set search_path = '' as $$
declare mandate_row public.debit_mandates%rowtype; app_status text;
begin
  select * into mandate_row from public.debit_mandates
    where provider = p_provider and provider_mandate_ref = p_provider_mandate_ref;
  if not found then raise exception 'Unknown debit order reference.' using errcode = 'P0002'; end if;
  insert into public.loan_collections(mandate_id, application_id, user_id, provider_collection_ref, amount_cents, status, status_detail)
  values (mandate_row.id, mandate_row.application_id, mandate_row.user_id, p_provider_collection_ref,
    coalesce(p_amount_cents, mandate_row.amount_cents), p_status, left(nullif(btrim(coalesce(p_detail, '')), ''), 300))
  on conflict (mandate_id, provider_collection_ref) do update
    set status = excluded.status, status_detail = excluded.status_detail, updated_at = now();

  select status into app_status from public.student_loan_applications where id = mandate_row.application_id for update;
  if p_status = 'collected' and app_status = 'disbursed'
     and coalesce(p_amount_cents, mandate_row.amount_cents) >= mandate_row.amount_cents then
    update public.student_loan_applications set status = 'repaid' where id = mandate_row.application_id;
  elsif p_status in ('disputed','reversed') and app_status = 'repaid' then
    update public.student_loan_applications set status = 'disbursed' where id = mandate_row.application_id;
  end if;

  insert into public.student_activity_events(user_id, application_id, event_type, title, detail)
  values (mandate_row.user_id, mandate_row.application_id, 'loan_repayment_updated',
    case p_status when 'collected' then 'Repayment received' when 'failed' then 'Repayment not collected'
      when 'tracking' then 'Waiting for funds' when 'disputed' then 'Repayment disputed'
      when 'reversed' then 'Repayment reversed' else 'Repayment submitted' end,
    case p_status
      when 'collected' then 'Thank you. Your repayment of R' || (coalesce(p_amount_cents, mandate_row.amount_cents) / 100)::text || ' was received.'
      when 'tracking' then 'Your bank will collect the repayment as soon as funds arrive in your account.'
      when 'failed' then 'The repayment could not be collected. Buddy will contact you.'
      when 'disputed' then 'This repayment was disputed with your bank. Buddy will contact you.'
      when 'reversed' then 'This repayment was reversed by your bank. Buddy will contact you.'
      else 'Your repayment has been submitted to your bank for the agreed date.' end);
  return p_status;
end;
$$;

-- Only the service role (Edge Functions) may call service_* functions.
revoke execute on function public.service_mandate_create(uuid, uuid, text, smallint, text, text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.service_mandate_attach_ref(uuid, text) from public, anon, authenticated;
revoke execute on function public.service_mandate_fail(uuid, text) from public, anon, authenticated;
grant execute on function public.service_mandate_fail(uuid, text) to service_role;
revoke execute on function public.service_provider_event_record(text, text, text, text, jsonb, text) from public, anon, authenticated;
revoke execute on function public.service_mandate_apply_status(text, text, text, text) from public, anon, authenticated;
revoke execute on function public.service_payout_target(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.service_payout_record(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.service_collections_due(integer) from public, anon, authenticated;
revoke execute on function public.service_collection_record(text, text, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.service_mandate_create(uuid, uuid, text, smallint, text, text, text, text, jsonb) to service_role;
grant execute on function public.service_mandate_attach_ref(uuid, text) to service_role;
grant execute on function public.service_provider_event_record(text, text, text, text, jsonb, text) to service_role;
grant execute on function public.service_mandate_apply_status(text, text, text, text) to service_role;
grant execute on function public.service_payout_target(uuid, uuid) to service_role;
grant execute on function public.service_payout_record(uuid, uuid, text, text) to service_role;
grant execute on function public.service_collections_due(integer) to service_role;
grant execute on function public.service_collection_record(text, text, text, text, integer, text) to service_role;

-- Trigger helpers are never called directly.
revoke execute on function private.enforce_one_open_loan() from public, anon, authenticated;
revoke execute on function private.lock_offer_terms() from public, anon, authenticated;
revoke execute on function private.guard_debit_mandate() from public, anon, authenticated;
revoke execute on function private.guard_disbursement() from public, anon, authenticated;
revoke execute on function private.forbid_evidence_change() from public, anon, authenticated;

-- Live updates on the student dashboard.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'debit_mandates') then
    alter publication supabase_realtime add table public.debit_mandates;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'loan_collections') then
    alter publication supabase_realtime add table public.loan_collections;
  end if;
end
$$;
