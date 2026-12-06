import { randomBytes } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { validateUserAuth, userUnauthorizedResponse } from '@/lib/user-auth.js';
import { operatorCode, operatorId as uuid, operatorReply as reply, operatorRole, voucherPlan } from '@/lib/operator-access.js';

const fields = 'id,title,duration_seconds,data_bytes,time_mode,codes,status,failure,created_at,operator_voucher_tickets(code,first_used_at,connected_seconds,bytes_used,usage_status,observed_at,requested_action,sold_at,sale_amount,sold_by_label,sale_method)';

export async function GET(request) {
  const user = await validateUserAuth(request);
  if (!user?.email_confirmed_at) return userUnauthorizedResponse();
  const id = new URL(request.url).searchParams.get('router') || '';
  if (!uuid.test(id)) return reply({ error: 'Choose a router.' }, 400);
  const role = await operatorRole(user.id, id).catch(() => 'unavailable');
  if (role === 'unavailable') return reply({ error: 'Voucher history is temporarily unavailable.' }, 503);
  if (!role) return reply({ error: 'Router registration was not found.' }, 404);
  const { data, error } = await supabaseAdmin.from('operator_registrations').select('id,voucher_sync_at,voucher_tools_at').eq('id', id).maybeSingle();
  if (error) return reply({ error: 'Voucher history is temporarily unavailable.' }, 503);
  if (!data) return reply({ error: 'Router registration was not found.' }, 404);
  const page = Math.max(0, Math.min(1000, Number.parseInt(new URL(request.url).searchParams.get('page'), 10) || 0));
  const [batches, plans] = await Promise.all([
    supabaseAdmin.from('operator_voucher_batches').select(fields).eq('registration_id', id).order('created_at', { ascending: false }).order('id').range(page * 20, page * 20 + 20),
    supabaseAdmin.from('operator_voucher_plans').select('id,title,duration_seconds,data_bytes,time_mode').eq('registration_id', id).order('title').limit(100),
  ]);
  if (batches.error || plans.error) return reply({ error: 'Voucher history is temporarily unavailable.' }, 503);
  return reply({ syncAt: data.voucher_sync_at, toolsAt: data.voucher_tools_at, role, plans: plans.data, more: batches.data.length > 20,
    batches: batches.data.slice(0, 20).map(({ codes, operator_voucher_tickets: tickets, ...batch }) => ({
    ...batch, count: codes.length, ...(batch.status === 'ready' ? {
      ...(role !== 'viewer' ? { codes: codes.filter(code => !tickets.some(t => t.code === code && (t.sold_at || t.requested_action || ['active','used','expired','revoked','deleted','missing'].includes(t.usage_status)))) } : {}),
      tickets: tickets.map(({ code, ...metrics }, index) => ({ ...metrics, code: role === 'viewer' ? `Voucher ${index + 1}` : code })),
    } : {}),
  })) });
}

export async function POST(request) {
  const user = await validateUserAuth(request);
  if (!user?.email_confirmed_at) return userUnauthorizedResponse();
  const input = await request.json().catch(() => null);
  if (!uuid.test(input?.router || '')) return reply({ error: 'Choose a router.' }, 400);
  if (input.action === 'record-sale') {
    const codes = Array.isArray(input.codes) ? [...new Set(input.codes)] : [];
    const amount = input.amount;
    const method = input.method;
    const reference = typeof input.reference === 'string' ? input.reference.trim() : null;
    if (codes.length < 1 || codes.length > 25 || codes.some(code => typeof code !== 'string' || !operatorCode.test(code))
      || !Number.isSafeInteger(amount) || amount < 0 || amount > 1000000000 || !['cash','transfer','other'].includes(method)
      || (reference !== null && reference.length > 80)) {
      return reply({ error: 'Choose unused vouchers, a valid amount, and a payment method.' }, 400);
    }
    const { data, error } = await supabaseAdmin.rpc('record_operator_voucher_sale', {
      p_user: user.id, p_registration: input.router, p_codes: codes, p_amount: amount, p_method: method, p_reference: reference,
    });
    if (error) return reply({ error: 'Could not record this voucher sale.' }, 503);
    return data ? reply({ recorded: true }, 201) : reply({ error: 'These vouchers are stale, used, already sold, or reserved in the public market. Refresh and try unused vouchers.' }, 409);
  }
  if (['revoke','delete'].includes(input.action)) {
    const codes = Array.isArray(input.codes) ? [...new Set(input.codes)] : [];
    if (codes.length < 1 || codes.length > 25 || codes.some(code => typeof code !== 'string' || !operatorCode.test(code))) return reply({ error: 'Select up to 25 vouchers.' }, 400);
    const { data, error } = await supabaseAdmin.rpc('queue_operator_voucher_actions', { p_owner: user.id, p_registration: input.router, p_codes: codes, p_action: input.action });
    if (error) return reply({ error: 'Could not queue the voucher change.' }, 503);
    return data ? reply({ queued: true }, 202) : reply({ error: 'Only the owner can change these vouchers. Check router sync and any pending market orders.' }, 409);
  }
  if (['save-plan','remove-plan'].includes(input.action)) {
    const role = await operatorRole(user.id, input.router).catch(() => 'unavailable');
    if (role === 'unavailable') return reply({ error: 'Saved plans are temporarily unavailable.' }, 503);
    if (role !== 'owner') return userUnauthorizedResponse();
    const plan = voucherPlan(input);
    if (input.action === 'save-plan' && !plan || input.action === 'remove-plan' && !uuid.test(input.plan || '')) return reply({ error: 'Enter a valid plan.' }, 400);
    const table = supabaseAdmin.from('operator_voucher_plans');
    const result = input.action === 'save-plan' ? await table.upsert({ ...plan, registration_id: input.router }, { onConflict: 'registration_id,title' })
      : await table.delete().eq('registration_id', input.router).eq('id', input.plan);
    return result.error ? reply({ error: 'Could not save your plans.' }, 503) : reply({ saved: true });
  }
  const plan = voucherPlan(input);
  const retry = input?.action === 'retry';
  if (!uuid.test(input.batch || '') || (!retry && (!plan || !Number.isInteger(input.count) || input.count < 1 || input.count > 25))) {
    return reply({ error: 'Enter a name, a duration between 5 minutes and 30 days, and 1–25 vouchers.' }, 400);
  }
  const codes = retry ? null : Array.from({ length: input.count }, () => `AN${randomBytes(6).toString('hex').toUpperCase()}`);
  const { data, error } = await supabaseAdmin.rpc('queue_operator_vouchers_v2', {
    p_user: user.id, p_registration: input.router, p_id: input.batch, p_title: plan?.title ?? null,
    p_duration: plan?.duration_seconds ?? null, p_bytes: plan?.data_bytes ?? null, p_codes: codes, p_mode: plan?.time_mode ?? 'connected',
  });
  if (error?.code === '23505') return reply({ error: 'This batch reference is already in use.' }, 409);
  if (error) return reply({ error: 'Could not queue the vouchers. Try again.' }, 503);
  if (data) return reply({ queued: true }, 202);
  return reply({ error: retry ? 'This batch can’t be retried. Check its status and your subscription.'
    : 'Use your connected router with an active subscription. A router can hold up to ten queued batches.' }, 409);
}
