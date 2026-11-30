// Shared HTTP helpers for Buddy's Edge Functions.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2';
import { env, requireEnv } from './env.ts';

// Only Buddy's own site may call the browser-facing functions.
export function corsHeaders(request: Request): Record<string, string> {
  const allowed = (env('BUDDY_SITE_ORIGINS') ?? '').split(',').map(origin => origin.trim()).filter(Boolean);
  const origin = request.headers.get('origin') ?? '';
  return {
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : (allowed[0] ?? 'null'),
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

export function json(request: Request, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export function serviceClient(): SupabaseClient {
  return createClient(requireEnv('SUPABASE_URL'), requireEnv('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// A client that acts as the signed-in caller, so database role and MFA checks apply to them.
export function callerClient(request: Request): SupabaseClient {
  return createClient(requireEnv('SUPABASE_URL'), requireEnv('SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: request.headers.get('authorization') ?? '' } },
  });
}

export async function requireUser(request: Request, service: SupabaseClient) {
  const token = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data, error } = await service.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}

// Database errors carry the friendly messages written in the SQL; anything else stays generic.
export function publicMessage(error: unknown, fallback: string): string {
  const err = error as { code?: string; message?: string } | null;
  if (err?.code && ['23505', '23514', '42501', 'P0002'].includes(err.code) && err.message) return err.message;
  return fallback;
}
