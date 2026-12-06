import { supabaseAdmin } from './supabase-server.js';

export const operatorId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export const operatorCode = /^AN[A-F0-9]{12}$/;
export const operatorReply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function operatorRole(user, registration) {
  const { data, error } = await supabaseAdmin.rpc('operator_router_role', { p_user: user, p_registration: registration });
  if (error) throw error;
  return data;
}

export function voucherPlan(input) {
  const title = typeof input?.title === 'string' ? input.title.trim() : '';
  const { seconds, megabytes, mode = 'connected' } = input || {};
  if (!title || title.length > 60 || !Number.isInteger(seconds) || seconds < 300 || seconds > 2592000
    || !Number.isInteger(megabytes) || megabytes < 0 || megabytes > 1000000 || !['connected','elapsed'].includes(mode)) return null;
  return { title, duration_seconds: seconds, data_bytes: megabytes * 1000000, time_mode: mode };
}
