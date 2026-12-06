import { supabaseAdmin } from './supabase-server.js';

export const operatorReferencePrefix = 'AN-OP-';
export const operatorPaymentFields = 'id,registration_id,reference,transfer_reference,method,currency,amount,status,checkout_url,created_at,settled_at,provider_failed_at';

export async function settleOperatorPayment(payment, transaction = null) {
  const result = await supabaseAdmin.rpc('settle_operator_payment', {
    p_payment: payment.id, p_method: payment.method, p_transaction: transaction,
  });
  if (result.error) throw result.error;
  return result.data;
}

export async function settleFlutterwaveOperatorPayment(reference, verified) {
  const { data: payment, error } = await supabaseAdmin.from('operator_payments')
    .select(operatorPaymentFields).eq('reference', reference).eq('method', 'flutterwave').maybeSingle();
  if (error) throw error;
  if (!payment || verified?.tx_ref !== payment.reference || verified.status !== 'successful'
    || verified.currency !== payment.currency || Number(verified.amount) !== payment.amount
    || !/^\d+$/.test(String(verified.id ?? ''))) return null;
  return settleOperatorPayment(payment, String(verified.id));
}

export async function recordFlutterwaveOperatorFailure(reference, verified) {
  if (verified?.tx_ref !== reference || verified.status !== 'failed' || verified.currency !== 'NGN'
    || !Number.isSafeInteger(Number(verified.amount)) || Number(verified.amount) <= 0
    || !/^\d+$/.test(String(verified.id ?? ''))) return false;
  const { error } = await supabaseAdmin.from('operator_payments').update({ provider_failed_at: new Date().toISOString() })
    .eq('reference', reference).eq('method', 'flutterwave').eq('amount', Number(verified.amount))
    .eq('status', 'pending').is('provider_failed_at', null);
  if (error) throw error;
  return true;
}

export async function operatorFlutterwaveKey() {
  return (process.env.OPERATOR_FLUTTERWAVE_SECRET_KEY || '').trim();
}

export async function verifyOperatorFlutterwave(reference, key) {
  const url = new URL('https://api.flutterwave.com/v3/transactions/verify_by_reference');
  url.searchParams.set('tx_ref', reference);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${key}` }, cache: 'no-store', signal: AbortSignal.timeout(12000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok && response.status !== 404 && response.status !== 400) throw new Error('Flutterwave verification unavailable');
  return response.ok && payload?.status === 'success' ? payload.data : null;
}

export function operatorPaymentCallback() {
  try {
    const url = new URL('/operators/dashboard', new URL(process.env.NEXT_PUBLIC_APP_URL));
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}
