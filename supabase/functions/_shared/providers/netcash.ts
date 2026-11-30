// Netcash adapter (https://netcash.co.za). DebiCheck via Netcash web services.
//
// Netcash postbacks are not signed, so this adapter never trusts their content: every
// notification only tells Buddy which mandate to re-check, and the status is then read back
// from the Netcash API (DebiCheckAuthenticationCurrentStatus). That satisfies rule 3.
//
// TO FILL IN from https://api.netcash.co.za (DebiCheck section) and a Netcash test account:
//   verifyAccountHolder (Netcash account verification service), createMandate
//   (DebiCheckAuthenticate, tracking days 1-10), getMandateStatus
//   (DebiCheckAuthenticationCurrentStatus), submitCollection (DebiCheck batch with mandate
//   reference + tracking days), payout (Netcash creditor payments).
// Secrets: NETCASH_DEBIT_ORDER_SERVICE_KEY, NETCASH_ACCOUNT_SERVICE_KEY, NETCASH_CREDITOR_SERVICE_KEY,
//   NETCASH_POSTBACK_TOKEN (a random value you put in the postback URL so strangers can't trigger re-checks).

import { timingSafeEqual } from '../crypto.ts';
import { requireEnv } from '../env.ts';
import type { DebitProvider, ProviderEvent, VerifiedWebhook } from './types.ts';
import { ProviderNotReadyError, WebhookRejectedError } from './types.ts';

export const netcashProvider: DebitProvider = {
  name: 'netcash',
  async verifyAccountHolder() { throw new ProviderNotReadyError('netcash', 'verifyAccountHolder'); },
  async createMandate() { throw new ProviderNotReadyError('netcash', 'createMandate'); },
  async getMandateStatus() { throw new ProviderNotReadyError('netcash', 'getMandateStatus'); },
  async submitCollection() { throw new ProviderNotReadyError('netcash', 'submitCollection'); },
  async payout() { throw new ProviderNotReadyError('netcash', 'payout'); },

  async verifyWebhook(request: Request, rawBody: string): Promise<VerifiedWebhook> {
    const token = new URL(request.url).searchParams.get('token') ?? '';
    if (!timingSafeEqual(token, requireEnv('NETCASH_POSTBACK_TOKEN'))) throw new WebhookRejectedError('Invalid postback token.');
    const fields = new URLSearchParams(rawBody);
    const mandateRef = fields.get('MandateReference') ?? fields.get('Reference') ?? undefined;
    if (!mandateRef) throw new WebhookRejectedError('Postback has no mandate reference.');
    // Never trust the postback's status: read it back from Netcash.
    const confirmed = await netcashProvider.getMandateStatus(mandateRef);
    const event: ProviderEvent = {
      eventId: `netcash:${mandateRef}:${confirmed}`,
      type: 'mandate.status_confirmed',
      mandateRef,
      mandateStatus: confirmed === 'requested' ? undefined : confirmed,
      payload: Object.fromEntries(fields),
    };
    return { authenticity: 'confirmed_by_provider_api', events: [event] };
  },
};
