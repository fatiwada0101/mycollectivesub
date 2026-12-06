import { supabaseAdmin } from '@/lib/supabase-server.js';
import { hashBootstrapToken } from '@/lib/zero-touch-onboarding.js';

const reply = (status) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request) {
  const key = request.headers.get('X-Operator-Router-Key') || '';
  if (!/^[a-f0-9]{64}$/.test(key)) return reply(401);
  try {
    const { data, error } = await supabaseAdmin.rpc('record_operator_router_heartbeat', { p_hash: hashBootstrapToken(key) });
    if (error) return reply(503);
    return reply(data ? 204 : 401);
  } catch { return reply(503); }
}
