-- Rule tests for 202611300003_debicheck_mandates.sql.
-- Run AFTER the migration, inside a transaction. The final RAISE reports results and rolls
-- everything back, so this never leaves data behind. Usage (psql or SQL editor):
--   begin; \i migration; \i this file;   -- the error at the end is the report
do $$
declare
  results text[] := '{}';
  uid uuid := gen_random_uuid();
  staff uuid := gen_random_uuid();
  app_id uuid; offer_id uuid; m public.debit_mandates%rowtype; fp text := repeat('a', 64);
  good_check jsonb := '{"name_match":true,"id_match":true,"account_open":true,"accepts_debits":true}';
  event_id bigint; lock_key uuid; app_status text;
  procedure_ok boolean;
begin
  insert into auth.users(id, email, email_confirmed_at, aud, role) values
    (uid, 'rule-test-' || uid || '@spu.ac.za', now(), 'authenticated', 'authenticated'),
    (staff, 'rule-staff-' || staff || '@example.com', now(), 'authenticated', 'authenticated');
  insert into public.student_loan_applications(user_id, requested_amount, current_step, status)
    values (uid, 400, 4, 'approved') returning id into app_id;
  insert into public.buddy_application_offers(application_id, user_id, principal_amount, interest_amount, initiation_fee,
    service_fee, total_repayment, repayment_date, created_by)
    values (app_id, uid, 400, 20, 60, 60, 540, current_date + 20, staff) returning id into offer_id;

  -- Rule 1: no debit order before acceptance
  begin
    perform public.service_mandate_create(offer_id, uid, 'test', 10::smallint, 'Capitec', '1234', repeat('x', 40), fp, good_check);
    results := results || 'FAIL rule1 mandate before acceptance allowed';
  exception when others then results := results || ('PASS rule1 blocked before acceptance: ' || sqlerrm); end;

  update public.buddy_application_offers set offer_status = 'accepted', accepted_at = now() where id = offer_id;

  -- Rule 1: offer terms locked after acceptance
  begin
    update public.buddy_application_offers set total_repayment = 400, service_fee = 0, initiation_fee = 0, interest_amount = 0 where id = offer_id;
    results := results || 'FAIL rule1 offer terms changed after acceptance';
  exception when others then results := results || ('PASS rule1 offer terms locked: ' || sqlerrm); end;

  -- Rule 2: account must belong to the borrower
  begin
    perform public.service_mandate_create(offer_id, uid, 'test', 10::smallint, 'Capitec', '1234', repeat('x', 40), fp,
      '{"name_match":true,"id_match":false,"account_open":true,"accepts_debits":true}');
    results := results || 'FAIL rule2 mismatched ID accepted';
  exception when others then results := results || ('PASS rule2 ID mismatch rejected: ' || sqlerrm); end;

  m := public.service_mandate_create(offer_id, uid, 'test', 10::smallint, 'Capitec', '1234', repeat('x', 40), fp, good_check);
  results := results || (case when m.amount_cents = 54000 and m.collection_date = current_date + 20 and m.tracking_days = 10
    then 'PASS rule1 mandate equals offer (54000 cents, due date, tracking 10)' else 'FAIL rule1 mandate terms wrong' end);

  -- Rule 1: mandate terms cannot be edited
  begin
    update public.debit_mandates set amount_cents = 100 where id = m.id;
    results := results || 'FAIL rule1 mandate amount edited';
  exception when others then results := results || ('PASS rule1 mandate amount locked: ' || sqlerrm); end;

  -- Rule 3: no payout before provider approval
  begin
    insert into public.buddy_loan_disbursements(user_id, application_id, principal_amount, disbursed_at, mandate_id, destination_fingerprint, provider_payout_ref)
      values (uid, app_id, 400, now(), m.id, fp, 'PAY-1');
    results := results || 'FAIL rule3 payout before approval';
  exception when others then results := results || ('PASS rule3 payout blocked before approval: ' || sqlerrm); end;

  perform public.service_mandate_attach_ref(m.id, 'TEST-MANDATE-1');

  -- Rule 4b: evidence is recorded once and cannot be altered
  event_id := public.service_provider_event_record('test', 'evt-1', 'mandate.approved', 'TEST-MANDATE-1', '{"bank_auth":"ok"}', 'signature_verified');
  results := results || (case when public.service_provider_event_record('test', 'evt-1', 'mandate.approved', 'TEST-MANDATE-1', '{}', 'signature_verified') is null
    then 'PASS rule4 duplicate provider event ignored' else 'FAIL rule4 duplicate event stored twice' end);
  begin
    update private.debit_provider_events set payload = '{}' where id = event_id;
    results := results || 'FAIL rule4 evidence edited';
  exception when others then results := results || ('PASS rule4 evidence append-only: ' || sqlerrm); end;
  begin
    delete from private.debit_provider_events where id = event_id;
    results := results || 'FAIL rule4 evidence deleted';
  exception when others then results := results || 'PASS rule4 evidence cannot be deleted'; end;

  perform public.service_mandate_apply_status('test', 'TEST-MANDATE-1', 'approved', null);

  -- Rule 3: status cannot go backwards
  begin
    update public.debit_mandates set status = 'requested', approved_at = null where id = m.id;
    results := results || 'FAIL rule3 approved mandate moved back to requested';
  exception when others then results := results || 'PASS rule3 status only moves forward'; end;

  -- Rule 2: payout to any other account is refused
  insert into private.payout_locks(application_id, mandate_id, requested_by) values (app_id, m.id, staff) returning idempotency_key into lock_key;
  begin
    perform public.service_payout_record(m.id, lock_key, 'PAY-1', repeat('b', 64));
    results := results || 'FAIL rule2 payout to different account';
  exception when others then results := results || ('PASS rule2 different account refused: ' || sqlerrm); end;

  perform public.service_payout_record(m.id, lock_key, 'PAY-1', fp);
  select status into app_status from public.student_loan_applications where id = app_id;
  results := results || (case when app_status = 'disbursed' then 'PASS payout to verified account recorded, application disbursed' else 'FAIL payout status ' || app_status end);

  begin
    perform public.service_payout_record(m.id, lock_key, 'PAY-2', fp);
    results := results || 'FAIL double payout';
  exception when others then results := results || 'PASS double payout refused'; end;

  -- Rule 4a: one open loan per student
  begin
    insert into public.student_loan_applications(user_id, requested_amount, current_step, status) values (uid, 200, 1, 'draft');
    results := results || 'FAIL rule4 second open application allowed';
  exception when others then results := results || ('PASS rule4 second application blocked: ' || sqlerrm); end;

  perform public.service_collection_record('test', 'TEST-MANDATE-1', 'COL-1', 'collected', 54000, null);
  select status into app_status from public.student_loan_applications where id = app_id;
  results := results || (case when app_status = 'repaid' then 'PASS full collection marks loan repaid' else 'FAIL after collection status ' || app_status end);

  begin
    insert into public.student_loan_applications(user_id, requested_amount, current_step, status) values (uid, 200, 2, 'draft');
    results := results || 'PASS new application allowed after repayment';
  exception when others then results := results || ('FAIL new application after repayment: ' || sqlerrm); end;

  -- Access: only the service role may call service functions
  results := results || (case when not has_function_privilege('authenticated', 'public.service_mandate_apply_status(text,text,text,text)', 'execute')
      and not has_function_privilege('anon', 'public.service_payout_record(uuid,uuid,text,text)', 'execute')
      and not has_table_privilege('authenticated', 'public.debit_mandates', 'UPDATE')
      and not has_table_privilege('authenticated', 'public.debit_mandates', 'INSERT')
    then 'PASS students and anonymous users cannot approve, pay out or write debit orders' else 'FAIL access too broad' end);
  results := results || (case when not exists (select 1 from pg_proc where proname in ('student_submit_mandate_reference','buddy_admin_review_mandate','buddy_admin_record_disbursement'))
    then 'PASS manual reference/verification/payout functions removed' else 'FAIL manual path still exists' end);

  raise exception E'TEST REPORT (rolled back)\n%', array_to_string(results, E'\n');
end
$$;
