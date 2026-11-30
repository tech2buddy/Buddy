// Student: set up the DebiCheck debit order for an accepted offer.
// 1. Validate input (SA ID, account format).          (nothing leaves Buddy yet)
// 2. Provider account-holder check: name + ID must match, account open, accepts debits. (rule 2)
// 3. Store the account encrypted + fingerprinted; the database checks it equals the offer. (rule 1)
// 4. Ask the provider for a real-time (TT1) mandate with tracking on; the bank pushes the
//    approval to the student's app/USSD. Approval only arrives via provider-webhook.   (rule 3)
// Account and ID numbers are never logged and never returned.

import { accountFingerprint, encryptAccount, type StoredAccount } from '../_shared/crypto.ts';
import { env, requireEnv } from '../_shared/env.ts';
import { corsHeaders, json, publicMessage, requireUser, serviceClient } from '../_shared/http.ts';
import { activeProvider } from '../_shared/providers/index.ts';
import { parseDebitOrderInput, SA_BANKS } from '../_shared/validation.ts';

const MAX_ATTEMPTS_PER_OFFER = 5;

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders(request) });
  if (request.method !== 'POST') return json(request, 405, { error: 'Method not allowed.' });

  const service = serviceClient();
  const user = await requireUser(request, service);
  if (!user) return json(request, 401, { error: 'Sign in again to continue.' });

  const parsed = parseDebitOrderInput(await request.json().catch(() => null));
  if (!parsed.ok) return json(request, 400, { error: parsed.error });
  const input = parsed.value;

  const { data: offer } = await service.from('buddy_application_offers')
    .select('id,user_id,offer_status').eq('id', input.offerId).eq('user_id', user.id).maybeSingle();
  if (!offer || offer.offer_status !== 'accepted') return json(request, 409, { error: 'Accept the offer before setting up the debit order.' });

  const { count } = await service.from('debit_mandates').select('id', { count: 'exact', head: true }).eq('offer_id', offer.id);
  if ((count ?? 0) >= MAX_ATTEMPTS_PER_OFFER) {
    return json(request, 429, { error: 'Too many attempts for this offer. Contact Buddy to continue.' });
  }

  const { data: profile } = await service.from('profiles').select('first_name,last_name').eq('id', user.id).maybeSingle();
  if (!profile?.first_name || !profile?.last_name) return json(request, 409, { error: 'Complete your profile first.' });
  const holderName = `${profile.first_name} ${profile.last_name}`.trim();

  const bank = SA_BANKS[input.bank];
  const account: StoredAccount = {
    bank: input.bank, branchCode: bank.branchCode, accountNumber: input.accountNumber, accountType: input.accountType,
  };

  let provider;
  try {
    provider = activeProvider();
    requireEnv('BUDDY_ACCOUNT_ENCRYPTION_KEY');
    requireEnv('BUDDY_ACCOUNT_FINGERPRINT_KEY');
  } catch {
    return json(request, 503, { error: 'Debit order setup is not available yet. Buddy will let you know when it opens.' });
  }
  let holderCheck;
  try {
    holderCheck = await provider.verifyAccountHolder({ account, idNumber: input.idNumber, holderName });
  } catch (error) {
    console.error('account holder check failed', provider.name, (error as Error).name);
    return json(request, 502, { error: 'We could not verify your bank account right now. Try again shortly.' });
  }
  if (!holderCheck.name_match || !holderCheck.id_match) {
    return json(request, 422, { error: 'This account is not in your own name and ID number. Use a bank account that belongs to you.' });
  }
  if (!holderCheck.account_open || !holderCheck.accepts_debits) {
    return json(request, 422, { error: 'This account cannot accept debit orders. Use an open cheque, savings or transmission account.' });
  }

  const [ciphertext, fingerprint] = await Promise.all([
    encryptAccount(account, requireEnv('BUDDY_ACCOUNT_ENCRYPTION_KEY')),
    accountFingerprint(account, requireEnv('BUDDY_ACCOUNT_FINGERPRINT_KEY')),
  ]);

  const { data: mandate, error: createError } = await service.rpc('service_mandate_create', {
    p_offer_id: offer.id, p_user_id: user.id, p_provider: provider.name,
    p_tracking_days: Number(env('DEBICHECK_TRACKING_DAYS') ?? '10'),
    p_account_bank: bank.label, p_account_last4: input.accountNumber.slice(-4),
    p_account_ciphertext: ciphertext, p_account_fingerprint: fingerprint, p_holder_check: holderCheck,
  });
  if (createError || !mandate) return json(request, 409, { error: publicMessage(createError, 'We could not start the debit order.') });

  try {
    const { providerMandateRef } = await provider.createMandate({
      buddyMandateId: mandate.id, account, idNumber: input.idNumber, holderName,
      amountCents: mandate.amount_cents, collectionDate: mandate.collection_date,
      trackingDays: mandate.tracking_days, reference: `BUDDY-${String(mandate.id).slice(0, 8).toUpperCase()}`,
    });
    const { error: linkError } = await service.rpc('service_mandate_attach_ref', { p_mandate_id: mandate.id, p_provider_mandate_ref: providerMandateRef });
    if (linkError) throw linkError;
  } catch (error) {
    console.error('mandate request failed', provider.name, (error as Error).name);
    await service.rpc('service_mandate_fail', { p_mandate_id: mandate.id, p_detail: 'The provider request could not be completed.' });
    return json(request, 502, { error: 'Your bank could not be reached. Try again shortly.' });
  }

  return json(request, 200, { status: 'requested', bank: bank.label, account_last4: input.accountNumber.slice(-4) });
});
