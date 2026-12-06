import { supabaseAdmin } from './supabase-server.js';
import { verifyOperatorFlutterwave } from './operator-billing.js';
import { getFlutterwaveSecretKey } from './flutterwave-fulfill.js';
import { createHash } from 'node:crypto';
import { billstackAvailable } from './market-billstack.js';

export const marketKey = getFlutterwaveSecretKey;
export const marketReference = /^AN-MKT-[\da-f-]{36}$/i;
export const marketOrderFields = 'reference,status,title,network,city,amount,currency,method,transfer_reference,checkout_url';
export const marketTransferReference = /^[A-Z0-9][A-Z0-9._/-]{2,99}$/;

export function marketGuestHash(request) {
  const token = request.headers.get('X-Market-Guest') || '';
  return /^[a-f\d]{64}$/.test(token) ? createHash('sha256').update(token).digest('hex') : null;
}

export function marketCallback() {
  try {
    const url = new URL('/market/checkout', process.env.NEXT_PUBLIC_APP_URL);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export async function marketMethods(country) {
  const marketEnabled = process.env.MARKET_CHECKOUT_ENABLED === 'true';
  if (country === 'NE') return marketEnabled ? ['amanata'] : [];
  const methods = await billstackAvailable() ? ['billstack'] : [];
  if (marketEnabled && marketCallback() && await marketKey()) methods.unshift('flutterwave');
  return methods;
}

export async function confirmMarketOrder(reference, { buyerId, guestHash, verified: authoritative } = {}) {
  let query = supabaseAdmin.from('market_orders').select(`${marketOrderFields},buyer_id`).eq('reference', reference).eq('method', 'flutterwave');
  if (guestHash) query = query.eq('guest_hash', guestHash);
  if (buyerId) query = query.eq('buyer_id', buyerId);
  const { data: order, error } = await query.maybeSingle();
  if (error) throw error;
  if (!order || order.status === 'rejected') return null;
  if (order.status === 'paid') return order;
  let verified = authoritative;
  if (!verified) {
    const key = await marketKey();
    const legacyKey = order.buyer_id && process.env.MARKET_FLUTTERWAVE_SECRET_KEY?.trim();
    if (!key && !legacyKey) throw new Error('Market verification unavailable');
    verified = key ? await verifyOperatorFlutterwave(reference, key) : null;
    if (!verified && legacyKey && legacyKey !== key) verified = await verifyOperatorFlutterwave(reference, legacyKey);
  }
  if (verified?.tx_ref !== reference || verified.status !== 'successful' || verified.currency !== 'NGN'
    || Number(verified.amount) !== order.amount || !/^\d+$/.test(String(verified.id ?? ''))) return null;
  const saved = await supabaseAdmin.from('market_orders')
    .update({ status: 'paid', provider_id: String(verified.id) }).eq('reference', reference).eq('status', 'pending')
    .select(marketOrderFields).maybeSingle();
  if (saved.error) throw saved.error;
  if (saved.data) return saved.data;
  const replay = await supabaseAdmin.from('market_orders').select(marketOrderFields).eq('reference', reference).eq('status', 'paid').maybeSingle();
  if (replay.error) throw replay.error;
  return replay.data;
}
