import { supabaseAdmin } from '@/lib/supabase-server.js';
import { hashBootstrapToken } from '@/lib/zero-touch-onboarding.js';
import { operatorCode } from '@/lib/operator-access.js';

const headers = { 'Cache-Control': 'no-store' };
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export async function POST(request) {
  const key = request.headers.get('X-Operator-Router-Key') || '';
  if (!/^[a-f0-9]{64}$/.test(key)) return new Response(null, { status: 401, headers });
  if (Number(request.headers.get('content-length')) > 16384) return new Response(null, { status: 413, headers });
  const raw = await request.text();
  if (raw.length > 16384) return new Response(null, { status: 413, headers });
  let input;
  try { input = JSON.parse(raw); } catch { return new Response(null, { status: 400, headers }); }
  if (!input || Array.isArray(input) || typeof input !== 'object' || (input.batch !== undefined
    && (!uuid.test(input.batch || '') || !['ready', 'hotspot_required', 'voucher_failed'].includes(input.result)))) {
    return new Response(null, { status: 400, headers });
  }
  const advanced = input.version === 2;
  let observations = [];
  if (advanced && input.observations !== undefined) {
    if (!Array.isArray(input.observations) || input.observations.length > 25) return new Response(null, { status: 400, headers });
    observations = input.observations.map(item => ({ code: item?.code, state: item?.state, first_seen: Number(item?.first_seen), seconds: Number(item?.seconds), bytes: Number(item?.bytes) }));
    if (observations.some(item => typeof item.code !== 'string' || !operatorCode.test(item.code)
      || !['unused','active','used','expired','revoked','deleted','missing'].includes(item.state)
      || ![item.first_seen,item.seconds,item.bytes].every(number => Number.isSafeInteger(number) && number >= 0)
      || item.seconds > 2147483647)) return new Response(null, { status: 400, headers });
  }
  try {
    const { data, error } = await supabaseAdmin.rpc(advanced ? 'sync_operator_vouchers_v2' : 'sync_operator_vouchers', {
      p_hash: hashBootstrapToken(key), p_batch: input.batch ?? null, p_result: input.result ?? null,
      ...(advanced ? { p_observations: observations } : {}),
    });
    if (error) return new Response(null, { status: 503, headers });
    if (data === null) return new Response(null, { status: 401, headers });
    return Response.json(data, { headers });
  } catch { return new Response(null, { status: 503, headers }); }
}
