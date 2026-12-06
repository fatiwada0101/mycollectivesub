import { supabaseAdmin } from '@/lib/supabase-server.js';
import { validateUserAuth, userUnauthorizedResponse } from '@/lib/user-auth.js';

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const reply = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  const user = await validateUserAuth(request);
  if (!user) return userUnauthorizedResponse();
  const id = new URL(request.url).searchParams.get('id');
  if (!uuid.test(id || '')) return reply({ error: 'Select a registered router.' }, 400);
  const registration = await supabaseAdmin.from('operator_registrations').select('id,country').eq('id', id).eq('user_id', user.id).maybeSingle();
  if (registration.error) return reply({ error: 'Settlement is temporarily unavailable.' }, 503);
  if (!registration.data) return reply({ error: 'Router not found.' }, 404);
  const [totals, payouts] = await Promise.all([
    supabaseAdmin.rpc('market_settlement_totals', { p_registration: id }).single(),
    supabaseAdmin.from('market_payouts').select('id,currency,amount,method,status,provider_reference,created_at,paid_at')
      .eq('registration_id', id).order('created_at', { ascending: false }).limit(20),
  ]);
  if (totals.error || payouts.error) return reply({ error: 'Settlement is temporarily unavailable.' }, 503);
  return reply({ ...totals.data, payouts: payouts.data });
}

export async function POST(request) {
  const user = await validateUserAuth(request);
  if (!user?.email_confirmed_at) return userUnauthorizedResponse();
  const input = await request.json().catch(() => null);
  const destination = typeof input?.destination === 'string' ? input.destination.trim() : '';
  if (!uuid.test(input?.id || '') || !Number.isInteger(input.amount) || input.amount < 1 || input.amount > 2147483647
    || !['bank_transfer','amanata','mynita'].includes(input.method) || destination.length < 5 || destination.length > 200) {
    return reply({ error: 'Enter a valid withdrawal amount, method and destination.' }, 400);
  }
  const result = await supabaseAdmin.rpc('request_market_payout', {
    p_owner: user.id, p_registration: input.id, p_amount: input.amount, p_method: input.method, p_destination: destination,
  });
  if (result.error?.code === '23505') return reply({ error: 'This router already has an open payout request.' }, 409);
  if (result.error) return reply({ error: 'Could not request payout.' }, 503);
  return result.data ? reply({ id: result.data }, 201) : reply({ error: 'Check the available balance and payout method for this router.' }, 409);
}
