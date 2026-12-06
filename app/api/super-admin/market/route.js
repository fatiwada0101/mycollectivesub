import { validateAdminAuth, unauthorizedResponse } from '@/lib/admin-auth.js';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { marketReference, marketTransferReference } from '@/lib/market-checkout.js';

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const reply = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  if (!(await validateAdminAuth(request))) return unauthorizedResponse();
  const [transfers, payouts, billstack] = await Promise.all([
    supabaseAdmin.from('market_orders').select('reference,title,network,city,amount,currency,transfer_reference,created_at')
      .eq('method', 'amanata').eq('status', 'pending').not('transfer_reference', 'is', null).order('created_at').limit(50),
    supabaseAdmin.from('market_payouts').select('id,amount,currency,method,destination,status,created_at,operator_registrations(details)')
      .in('status', ['pending','processing']).order('created_at').limit(50),
    supabaseAdmin.from('market_billstack_transfers').select('session_id,order_reference,amount_kobo,disposition,market_orders(amount,network)')
      .neq('disposition', 'applied').order('recorded_at', { ascending: false }).limit(50),
  ]);
  if (transfers.error || payouts.error || (billstack.error && !['PGRST205', '42P01'].includes(billstack.error.code))) {
    return reply({ error: 'Could not load market review.' }, 503);
  }
  return reply({ transfers: transfers.data, payouts: payouts.data, billstack: billstack.data || [] });
}

export async function POST(request) {
  if (!(await validateAdminAuth(request))) return unauthorizedResponse();
  const body = await request.json().catch(() => null);
  if (!body) return reply({ error: 'Invalid request.' }, 400);
  const reference = String(body.providerReference || '').trim().toUpperCase();
  let result;
  if (['approve-transfer', 'reject-transfer'].includes(body.action)) {
    if (!marketReference.test(body.id || '') || !marketTransferReference.test(reference)) return reply({ error: 'Check the transfer reference first.' }, 400);
    result = await supabaseAdmin.from('market_orders').update({ status: body.action === 'approve-transfer' ? 'paid' : 'rejected' })
      .eq('reference', body.id).eq('status', 'pending').eq('method', 'amanata').eq('transfer_reference', reference).select('reference').maybeSingle();
  } else {
    if (!uuid.test(body.id || '')) return reply({ error: 'Invalid payout.' }, 400);
    if (body.action === 'complete-payout' && marketTransferReference.test(reference)) {
      result = await supabaseAdmin.from('market_payouts')
        .update({ status: 'paid', provider_reference: reference, paid_at: new Date().toISOString() })
        .eq('id', body.id).eq('status', 'processing').select('id').maybeSingle();
    } else if (['begin-payout','reject-payout','cancel-payout'].includes(body.action)) {
      result = await supabaseAdmin.from('market_payouts').update({ status: body.action === 'begin-payout' ? 'processing' : 'rejected' })
        .eq('id', body.id).eq('status', body.action === 'cancel-payout' ? 'processing' : 'pending').select('id').maybeSingle();
    } else {
      return reply({ error: 'Choose a payout action and enter the provider reference when completing it.' }, 400);
    }
  }
  if (result.error?.code === '23505') return reply({ error: 'This reference has already been used.' }, 409);
  if (result.error) return reply({ error: 'Could not update this settlement.' }, 503);
  return result.data ? reply({ saved: true }) : reply({ error: 'The order or payout has already changed. Refresh before continuing.' }, 409);
}
