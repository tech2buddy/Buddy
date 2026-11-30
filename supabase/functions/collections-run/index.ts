// Daily job: submit DebiCheck collections that fall due in the next few days.
// Call once a day from Supabase Cron with header  x-buddy-cron-secret: <BUDDY_CRON_SECRET>.
// Each collection uses the approved mandate's exact amount and date, with tracking on, so the
// bank keeps trying for up to the tracking window when the allowance arrives late.

import { requireEnv } from '../_shared/env.ts';
import { timingSafeEqual } from '../_shared/crypto.ts';
import { serviceClient } from '../_shared/http.ts';
import { getProvider, isProviderName } from '../_shared/providers/index.ts';

Deno.serve(async request => {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  let cronSecret: string;
  try { cronSecret = requireEnv('BUDDY_CRON_SECRET'); } catch { return new Response('Not configured', { status: 503 }); }
  if (!timingSafeEqual(request.headers.get('x-buddy-cron-secret') ?? '', cronSecret)) {
    return new Response('Unauthorized', { status: 401 });
  }

  const service = serviceClient();
  const { data: due, error } = await service.rpc('service_collections_due', { p_within_days: 3 });
  if (error) return new Response('Could not load due collections', { status: 500 });

  let submitted = 0;
  for (const item of due ?? []) {
    if (!isProviderName(item.provider) || !item.provider_mandate_ref) continue;
    try {
      const { collectionRef } = await getProvider(item.provider).submitCollection({
        providerMandateRef: item.provider_mandate_ref, amountCents: item.amount_cents,
        collectionDate: item.collection_date, trackingDays: item.tracking_days,
        reference: `BUDDY-${String(item.mandate_id).slice(0, 8).toUpperCase()}`,
      });
      const { error: recordError } = await service.rpc('service_collection_record', {
        p_provider: item.provider, p_provider_mandate_ref: item.provider_mandate_ref, p_provider_collection_ref: collectionRef,
        p_status: 'submitted', p_amount_cents: item.amount_cents, p_detail: null,
      });
      if (!recordError) submitted++;
    } catch (submitError) {
      console.error('collection submit failed', item.provider, (submitError as Error).name);
    }
  }
  return new Response(JSON.stringify({ due: due?.length ?? 0, submitted }), { headers: { 'Content-Type': 'application/json' } });
});
