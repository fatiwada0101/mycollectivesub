import { billstackRequest, billstackSecret, parseBillstackPayment, verifyBillstackWebhook } from '@/lib/billstack.js';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { saveBillstackAccount } from '@/lib/market-billstack.js';

const accepted = () => Response.json({ status: true, message: 'successful' });
const unavailable = () => Response.json({ status: false, message: 'Payment verification unavailable' }, { status: 503 });
const orderReference = /^AN-(?:OP|MKT)-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

async function lookupAccount(reference) {
  const { data, error } = await supabaseAdmin.from('market_billstack_accounts').select('account_reference,account_number,operator_payment_id')
    .eq('account_reference', reference).maybeSingle();
  if (error) throw error;
  return data;
}

async function recoverAccount(reference, merchantReference) {
  if (typeof merchantReference !== 'string' || !orderReference.test(merchantReference)) return null;
  const operator = merchantReference.startsWith('AN-OP-');
  const { data, error } = await supabaseAdmin.from(operator ? 'operator_payments' : 'market_orders')
    .select(operator ? 'id' : 'reference').eq('reference', merchantReference).eq('method', 'billstack').maybeSingle();
  if (error) throw error;
  if (!data) return null;
  await saveBillstackAccount(merchantReference, null, operator ? { operator_payment_id: data.id } : { order_reference: data.reference });
  const account = await lookupAccount(reference);
  if (!account) throw new Error('BillStack account is not mapped to this transfer.');
  return account;
}

// BillStack's dashboard uses a GET request to check the registered URL.
export function GET() {
  return new Response(null, { status: billstackSecret() ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request) {
  const secret = billstackSecret();
  if (!secret) return unavailable();
  if (Number(request.headers.get('content-length')) > 32768) return new Response(null, { status: 413 });
  const raw = Buffer.from(await request.arrayBuffer());
  if (raw.length > 32768) return new Response(null, { status: 413 });
  if (!verifyBillstackWebhook(raw, request.headers, secret)) return new Response(null, { status: 401 });
  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch { return new Response(null, { status: 400 }); }
  if (event?.event !== 'PAYMENT_NOTIFICATION' || event.data?.type !== 'RESERVED_ACCOUNT_TRANSACTION') return accepted();
  const { reference, merchant_reference, transaction_ref, wiaxy_ref } = event.data;
  const session = transaction_ref || wiaxy_ref;
  if (typeof session !== 'string' || !/^[A-Za-z0-9_.:/-]{3,128}$/.test(session)
    || (transaction_ref && wiaxy_ref && transaction_ref !== wiaxy_ref)
    || typeof reference !== 'string' || !/^[A-Za-z0-9_-]{3,150}$/.test(reference)) return new Response(null, { status: 400 });

  try {
    const account = await lookupAccount(reference) || await recoverAccount(reference, merchant_reference);
    if (!account) return accepted();
    const payment = await billstackRequest('getTransaction', { session_id: session });
    const match = parseBillstackPayment(payment, account, session);
    if (!match) return unavailable();
    const settlement = account.operator_payment_id ? 'apply_billstack_operator_transfer' : 'apply_billstack_market_transfer';
    const result = await supabaseAdmin.rpc(settlement, match);
    return result.error || result.data === 'unknown' ? unavailable() : accepted();
  } catch {
    return unavailable();
  }
}
