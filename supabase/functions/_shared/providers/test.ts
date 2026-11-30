// Test provider: lets the whole flow run before Stitch or Netcash approves Buddy.
// It is refused unless BUDDY_ALLOW_TEST_PROVIDER=true, which must never be set in production.
//
// Behaviour:
//   - Account numbers ending 0000 fail the account-holder check (ID mismatch).
//   - Mandates start "requested". Approve one by posting a signed notification:
//       body {"id":"evt-1","type":"mandate.approved","mandate_ref":"TEST-..."}
//       header x-buddy-test-signature: hex HMAC-SHA256(body, BUDDY_TEST_WEBHOOK_SECRET)

import { hmacSha256Hex, timingSafeEqual } from '../crypto.ts';
import { env, requireEnv } from '../env.ts';
import type { DebitProvider, ProviderEvent, VerifiedWebhook } from './types.ts';
import { WebhookRejectedError } from './types.ts';

function assertEnabled() {
  if (env('BUDDY_ALLOW_TEST_PROVIDER') !== 'true') {
    throw new Error('The test provider is disabled. It may only be enabled in a non-production environment.');
  }
}

const mandateEvents: Record<string, ProviderEvent['mandateStatus']> = {
  'mandate.approved': 'approved', 'mandate.declined': 'declined', 'mandate.expired': 'expired', 'mandate.cancelled': 'cancelled',
};
const collectionEvents: Record<string, ProviderEvent['collectionStatus']> = {
  'collection.tracking': 'tracking', 'collection.collected': 'collected', 'collection.failed': 'failed',
  'collection.disputed': 'disputed', 'collection.reversed': 'reversed',
};

export const testProvider: DebitProvider = {
  name: 'test',

  async verifyAccountHolder({ account }) {
    assertEnabled();
    const idMatches = !account.accountNumber.endsWith('0000');
    return { name_match: true, id_match: idMatches, account_open: true, accepts_debits: true, provider_check_ref: `TEST-AHV-${crypto.randomUUID()}` };
  },

  async createMandate() {
    assertEnabled();
    return { providerMandateRef: `TEST-${crypto.randomUUID()}` };
  },

  async getMandateStatus() {
    assertEnabled();
    return 'requested';
  },

  async submitCollection({ reference }) {
    assertEnabled();
    return { collectionRef: `TEST-COL-${reference}` };
  },

  async payout({ idempotencyKey }) {
    assertEnabled();
    return { payoutRef: `TEST-PAYOUT-${idempotencyKey}` };
  },

  async verifyWebhook(request: Request, rawBody: string): Promise<VerifiedWebhook> {
    assertEnabled();
    const signature = request.headers.get('x-buddy-test-signature') ?? '';
    const expected = await hmacSha256Hex(requireEnv('BUDDY_TEST_WEBHOOK_SECRET'), rawBody);
    if (!signature || !timingSafeEqual(signature, expected)) throw new WebhookRejectedError('Invalid test signature.');
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    if (typeof body.id !== 'string' || typeof body.type !== 'string') throw new WebhookRejectedError('Malformed test event.');
    return {
      authenticity: 'signature_verified',
      events: [{
        eventId: body.id,
        type: body.type,
        mandateRef: typeof body.mandate_ref === 'string' ? body.mandate_ref : undefined,
        mandateStatus: mandateEvents[body.type],
        collectionRef: typeof body.collection_ref === 'string' ? body.collection_ref : undefined,
        collectionStatus: collectionEvents[body.type],
        amountCents: typeof body.amount_cents === 'number' ? body.amount_cents : undefined,
        detail: typeof body.detail === 'string' ? body.detail : undefined,
        payload: body,
      }],
    };
  },
};
