// Stitch adapter (https://stitch.money). DebiCheck mandates, account checks and payouts.
//
// READY: webhook authentication. Stitch delivers webhooks through Svix; every message is
// verified against STITCH_WEBHOOK_SECRET (whsec_...) and rejected if older than 5 minutes.
//
// TO FILL IN from Stitch's developer docs and sandbox (do not guess request formats):
//   verifyAccountHolder, createMandate, getMandateStatus, submitCollection, payout,
//   and the exact event names/fields in mapStitchEvent below.
// Secrets: STITCH_CLIENT_ID, STITCH_CLIENT_SECRET, STITCH_WEBHOOK_SECRET.

import { fromBase64, hmacSha256Base64, timingSafeEqual } from '../crypto.ts';
import { requireEnv } from '../env.ts';
import type { DebitProvider, ProviderEvent, VerifiedWebhook } from './types.ts';
import { ProviderNotReadyError, WebhookRejectedError } from './types.ts';

const TOLERANCE_SECONDS = 5 * 60;

export async function verifySvixSignature(headers: Headers, rawBody: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)) {
  const id = headers.get('svix-id');
  const timestamp = headers.get('svix-timestamp');
  const signatures = headers.get('svix-signature');
  if (!id || !timestamp || !signatures) throw new WebhookRejectedError('Missing Svix signature headers.');
  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt) || Math.abs(nowSeconds - sentAt) > TOLERANCE_SECONDS) {
    throw new WebhookRejectedError('Webhook timestamp outside the allowed window.');
  }
  const secretBytes = fromBase64(secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret);
  const expected = await hmacSha256Base64(secretBytes, `${id}.${timestamp}.${rawBody}`);
  const valid = signatures.split(' ').some(entry => {
    const [version, signature] = entry.split(',');
    return version === 'v1' && typeof signature === 'string' && timingSafeEqual(signature, expected);
  });
  if (!valid) throw new WebhookRejectedError('Invalid Stitch webhook signature.');
  return id;
}

// Maps a verified Stitch event onto Buddy's statuses. Unknown events are still stored as
// evidence but change nothing. Confirm names and fields against Stitch's docs before go-live.
function mapStitchEvent(messageId: string, body: Record<string, unknown>): ProviderEvent {
  const type = String(body.type ?? body.eventType ?? 'unknown');
  // deno-lint-ignore no-explicit-any
  const data = (body.data ?? body) as Record<string, any>;
  const status = String(data.status ?? data.state ?? '').toUpperCase();
  const mandateRef = typeof data.id === 'string' && /consent|mandate/i.test(type) ? data.id : undefined;
  const mandateStatus = mandateRef
    ? ({ GRANTED: 'approved', AUTHORISED: 'approved', FAILED: 'declined', DECLINED: 'declined', EXPIRED: 'expired', REVOKED: 'cancelled', CANCELLED: 'cancelled' } as const)[status as 'GRANTED']
    : undefined;
  return { eventId: messageId, type, mandateRef, mandateStatus, detail: status || undefined, payload: body };
}

export const stitchProvider: DebitProvider = {
  name: 'stitch',
  async verifyAccountHolder() { throw new ProviderNotReadyError('stitch', 'verifyAccountHolder'); },
  async createMandate() { throw new ProviderNotReadyError('stitch', 'createMandate'); },
  async getMandateStatus() { throw new ProviderNotReadyError('stitch', 'getMandateStatus'); },
  async submitCollection() { throw new ProviderNotReadyError('stitch', 'submitCollection'); },
  async payout() { throw new ProviderNotReadyError('stitch', 'payout'); },

  async verifyWebhook(request: Request, rawBody: string): Promise<VerifiedWebhook> {
    const messageId = await verifySvixSignature(request.headers, rawBody, requireEnv('STITCH_WEBHOOK_SECRET'));
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    return { authenticity: 'signature_verified', events: [mapStitchEvent(messageId, body)] };
  },
};
