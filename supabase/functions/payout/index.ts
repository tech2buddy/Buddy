// Staff: send the loan to the student (rules 2 and 3).
// 1. The database authorises the caller (staff role + MFA + fresh session), checks the offer is
//    accepted and the debit order is APPROVED by the provider, and takes a payout lock.
// 2. The destination is read from the debit-order record. Staff cannot choose an account.
// 3. The account is decrypted and its fingerprint re-checked before money moves.
// 4. The provider pays out with an idempotency key, and the database records it. The database
//    refuses any payout whose fingerprint differs from the debit-order account.

import { accountFingerprint, decryptAccount, timingSafeEqual } from '../_shared/crypto.ts';
import { requireEnv } from '../_shared/env.ts';
import { callerClient, corsHeaders, json, publicMessage, serviceClient } from '../_shared/http.ts';
import { getProvider, isProviderName } from '../_shared/providers/index.ts';
import { isUuid } from '../_shared/validation.ts';

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders(request) });
  if (request.method !== 'POST') return json(request, 405, { error: 'Method not allowed.' });

  const body = await request.json().catch(() => null) as { offer_id?: unknown } | null;
  if (!isUuid(body?.offer_id)) return json(request, 400, { error: 'Missing offer.' });

  const { data: authorised, error: authError } = await callerClient(request).rpc('buddy_admin_payout_authorize', { p_offer_id: body!.offer_id });
  if (authError || !authorised) return json(request, 403, { error: publicMessage(authError, 'You are not authorised to send this payout.') });

  const service = serviceClient();
  const { data: target, error: targetError } = await service.rpc('service_payout_target', {
    p_mandate_id: authorised.mandate_id, p_idempotency_key: authorised.idempotency_key,
  });
  if (targetError || !target || !isProviderName(target.provider)) return json(request, 409, { error: 'This payout is not ready.' });

  const account = await decryptAccount(target.account_ciphertext, requireEnv('BUDDY_ACCOUNT_ENCRYPTION_KEY'));
  const fingerprint = await accountFingerprint(account, requireEnv('BUDDY_ACCOUNT_FINGERPRINT_KEY'));
  if (!timingSafeEqual(fingerprint, target.account_fingerprint)) {
    console.error('payout blocked: account fingerprint mismatch', authorised.mandate_id);
    return json(request, 409, { error: 'The stored bank account failed an integrity check. No money was sent.' });
  }

  const provider = getProvider(target.provider);
  let payoutRef: string;
  try {
    ({ payoutRef } = await provider.payout({
      account, amountCents: target.amount_cents,
      reference: `BUDDY-${String(target.application_id).slice(0, 8).toUpperCase()}`,
      idempotencyKey: authorised.idempotency_key,
    }));
  } catch (error) {
    console.error('payout failed', provider.name, (error as Error).name);
    return json(request, 502, { error: 'The payment provider did not confirm the payout. Check the provider dashboard before retrying.' });
  }

  const { error: recordError } = await service.rpc('service_payout_record', {
    p_mandate_id: authorised.mandate_id, p_idempotency_key: authorised.idempotency_key,
    p_provider_payout_ref: payoutRef, p_destination_fingerprint: fingerprint,
  });
  if (recordError) {
    // Money may have moved. Retrying reuses the same idempotency key, so the provider won't pay twice.
    console.error('payout sent but not recorded', authorised.mandate_id, recordError.code);
    return json(request, 500, { error: 'The payout was sent but not recorded. Do not pay again; retry recording or contact the owner admin.' });
  }
  return json(request, 200, { status: 'disbursed', payout_ref: payoutRef });
});
