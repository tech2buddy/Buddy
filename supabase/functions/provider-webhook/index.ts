// Provider notifications: the ONLY way a debit order becomes approved (rule 3).
// URL: /functions/v1/provider-webhook?provider=stitch|netcash|test   (deploy with --no-verify-jwt)
// Every message is authenticated by the provider adapter (signature, or re-read from the
// provider's API), stored append-only as dispute evidence (rule 4), then applied. A provider
// can only change debit orders it created, because statuses are matched on (provider, ref).

import { serviceClient } from '../_shared/http.ts';
import { getProvider, isProviderName, WebhookRejectedError } from '../_shared/providers/index.ts';

const MAX_BODY_BYTES = 256 * 1024;

Deno.serve(async request => {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const providerName = new URL(request.url).searchParams.get('provider');
  if (!isProviderName(providerName)) return new Response('Unknown provider', { status: 404 });

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) return new Response('Too large', { status: 413 });

  const provider = getProvider(providerName);
  let verified;
  try {
    verified = await provider.verifyWebhook(request, rawBody);
  } catch (error) {
    const rejected = error instanceof WebhookRejectedError;
    console.warn('webhook not accepted', providerName, (error as Error).name);
    return new Response(rejected ? 'Unauthorized' : 'Not processed', { status: rejected ? 401 : 503 });
  }

  const service = serviceClient();
  for (const event of verified.events) {
    const { data: storedId, error: storeError } = await service.rpc('service_provider_event_record', {
      p_provider: provider.name, p_provider_event_id: event.eventId, p_event_type: event.type,
      p_provider_mandate_ref: event.mandateRef ?? null, p_payload: event.payload, p_authenticity: verified.authenticity,
    });
    if (storeError) {
      console.error('evidence store failed', providerName, storeError.code);
      return new Response('Retry later', { status: 500 }); // provider retries; nothing applied yet
    }
    if (storedId === null) continue; // already processed this exact message

    if (event.mandateRef && event.mandateStatus) {
      const { error } = await service.rpc('service_mandate_apply_status', {
        p_provider: provider.name, p_provider_mandate_ref: event.mandateRef, p_status: event.mandateStatus, p_detail: event.detail ?? null,
      });
      if (error) console.error('mandate status not applied', providerName, error.code);
    }
    if (event.mandateRef && event.collectionRef && event.collectionStatus) {
      const { error } = await service.rpc('service_collection_record', {
        p_provider: provider.name, p_provider_mandate_ref: event.mandateRef, p_provider_collection_ref: event.collectionRef,
        p_status: event.collectionStatus, p_amount_cents: event.amountCents ?? null, p_detail: event.detail ?? null,
      });
      if (error) console.error('collection not applied', providerName, error.code);
    }
  }
  return new Response('ok', { status: 200 });
});
