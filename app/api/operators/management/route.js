import { supabaseAdmin } from '@/lib/supabase-server.js';
import { validateUserAuth, userUnauthorizedResponse } from '@/lib/user-auth.js';
import { operatorId, operatorReply as reply, operatorRole } from '@/lib/operator-access.js';
import { ownerPortalConfig } from '@/lib/operator-portal.js';

const day = /^\d{4}-\d{2}-\d{2}$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function GET(request) {
  const user = await validateUserAuth(request);
  if (!user?.email_confirmed_at) return userUnauthorizedResponse();
  const params = new URL(request.url).searchParams;
  const id = params.get('router');
  if (!operatorId.test(id || '')) return reply({ error: 'Choose a registered router.' }, 400);
  try {
    const role = await operatorRole(user.id, id);
    if (!role) return reply({ error: 'Router registration was not found.' }, 404);
    if (params.get('type') === 'staff') {
      if (role !== 'owner') return userUnauthorizedResponse();
      const { data, error } = await supabaseAdmin.from('operator_router_staff').select('email,role').eq('registration_id', id).order('email');
      if (error) throw error;
      return reply({ staff: data });
    }
    const start = params.get('start') || '';
    const end = params.get('end') || '';
    const range = Date.parse(end) - Date.parse(start);
    if (!day.test(start) || !day.test(end) || !Number.isFinite(range) || range < 0 || range > 92 * 86400000) return reply({ error: 'Choose a date range of up to 93 days.' }, 400);
    const { data, error } = await supabaseAdmin.rpc('operator_sales_report', { p_user: user.id, p_registration: id, p_start: start, p_end: end });
    if (error) throw error;
    return reply({ rows: data });
  } catch { return reply({ error: 'Operator management is temporarily unavailable.' }, 503); }
}

export async function POST(request) {
  const user = await validateUserAuth(request);
  if (!user?.email_confirmed_at) return userUnauthorizedResponse();
  const input = await request.json().catch(() => null);
  if (input?.action === 'save-portal') {
    const config = ownerPortalConfig(input.config);
    if (!operatorId.test(input.router || '') || !config) return reply({ error: 'Check the portal settings and use a private IPv4 address for management.' }, 400);
    const { data, error } = await supabaseAdmin.from('operator_registrations').update({ portal_config: config })
      .eq('id', input.router).eq('user_id', user.id).select('id').maybeSingle();
    if (error) return reply({ error: 'Could not save router settings.' }, 503);
    return data ? reply({ saved: true }) : userUnauthorizedResponse();
  }
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!operatorId.test(input?.router || '') || !emailPattern.test(email) || email.length > 254 || !['seller','viewer','remove'].includes(input.role)) return reply({ error: 'Enter the staff email and role.' }, 400);
  const { data, error } = await supabaseAdmin.rpc('set_operator_router_staff', {
    p_owner: user.id, p_registration: input.router, p_email: email, p_role: input.role === 'remove' ? null : input.role,
  });
  if (error) return reply({ error: 'Could not update router access.' }, 503);
  return data ? reply({ saved: true }) : reply({ error: 'Use an existing verified African Network account. Only the router owner can change access.' }, 409);
}
