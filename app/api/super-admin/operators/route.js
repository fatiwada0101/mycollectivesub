import { validateAdminAuth, unauthorizedResponse } from '@/lib/admin-auth.js';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { operatorPaymentFields, settleOperatorPayment } from '@/lib/operator-billing.js';

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  if (!(await validateAdminAuth(request))) return unauthorizedResponse();
  const params = new URL(request.url).searchParams;
  const page = Math.min(100000, Math.max(0, Number.parseInt(params.get('page'), 10) || 0));
  const country = params.get('country');
  const status = params.get('status');
  let registrations = supabaseAdmin.from('operator_registrations')
    .select(`id,details,country,opted_in,router_id,verified_at,paid_until,operator_payments(${operatorPaymentFields},operator_billstack_transfers(session_id,amount_kobo,disposition))`, { count: 'exact' });
  if (['NG', 'NE'].includes(country)) registrations = registrations.eq('country', country);
  if (status === 'unverified') registrations = registrations.is('verified_at', null);
  if (status === 'verified') registrations = registrations.not('verified_at', 'is', null);
  const result = await registrations
    .order('created_at', { ascending: false }).order('id').range(page * 25, page * 25 + 24);
  if (result.error) return reply({ error: 'Could not load operator registrations.' }, 503);
  return reply({ registrations: result.data, count: result.count });
}

export async function POST(request) {
  if (!(await validateAdminAuth(request))) return unauthorizedResponse();
  const body = await request.json().catch(() => null);
  if (!body || !uuid.test(body.id || '')) return reply({ error: 'Invalid request.' }, 400);
  try {
    if (body.action === 'verify-router' && uuid.test(body.routerId || '')) {
      const { data, error } = await supabaseAdmin.rpc('link_verified_operator_router', {
        p_registration: body.id, p_router: body.routerId,
      });
      if (error?.code === '23505') return reply({ error: 'This router is linked to another registration.' }, 409);
      if (error) throw error;
      return data ? reply({ verified: true }) : reply({ error: 'Link an online WireGuard router to an unlinked registration with a confirmed payment.' }, 409);
    }
    if (!['approve-transfer', 'reject-transfer'].includes(body.action)) return reply({ error: 'Invalid action.' }, 400);
    const { data: payment, error } = await supabaseAdmin.from('operator_payments').select(operatorPaymentFields)
      .eq('id', body.id).in('method', ['mynita', 'amanata']).maybeSingle();
    if (error) throw error;
    if (!payment) return reply({ error: 'Transfer not found.' }, 404);
    if (body.action === 'approve-transfer') {
      const expiry = await settleOperatorPayment(payment);
      return expiry ? reply({ confirmed: true }) : reply({ error: 'This transfer is no longer pending.' }, 409);
    }
    const rejected = await supabaseAdmin.from('operator_payments').update({ status: 'rejected' })
      .eq('id', payment.id).eq('status', 'pending').select('id').maybeSingle();
    if (rejected.error) throw rejected.error;
    return rejected.data ? reply({ rejected: true }) : reply({ error: 'This transfer is no longer pending.' }, 409);
  } catch (error) {
    if (error.code === '23505') return reply({ error: 'This transfer has already been credited.' }, 409);
    return reply({ error: 'Could not update operator registration.' }, 503);
  }
}
