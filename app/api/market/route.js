import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { validateUserAuth, userUnauthorizedResponse } from '@/lib/user-auth.js';
import { confirmMarketOrder, marketMethods, marketCallback, marketGuestHash, marketKey, marketOrderFields, marketReference, marketTransferReference } from '@/lib/market-checkout.js';
import { billstackCustomer } from '@/lib/billstack.js';
import { marketBillstackBankFields, saveBillstackAccount } from '@/lib/market-billstack.js';

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const reply = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

async function listOrders(guestHash, buyerId) {
  const load = (key, value) => supabaseAdmin.from('market_orders').select(`${marketOrderFields},created_at,guest_hash,market_voucher_stock(code)`)
    .eq(key, value).order('created_at', { ascending: false }).limit(20);
  const reads = await Promise.all([...(guestHash ? [load('guest_hash', guestHash)] : []), ...(buyerId ? [load('buyer_id', buyerId)] : [])]);
  for (const result of reads) if (result.error) throw result.error;
  const orders = reads.flatMap(result => result.data).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 20)
    .map(({ market_voucher_stock: stock, guest_hash, ...order }) => ({
      ...order, browser_order: Boolean(guest_hash), code: order.status === 'paid' ? stock?.code : undefined,
    }));
  const billstack = orders.find(order => order.method === 'billstack' && order.status === 'pending');
  if (billstack) {
    const [account, mismatch] = await Promise.all([
      supabaseAdmin.from('market_billstack_accounts').select(marketBillstackBankFields)
        .eq('order_reference', billstack.reference).maybeSingle(),
      supabaseAdmin.from('market_billstack_transfers').select('session_id')
        .eq('order_reference', billstack.reference).eq('disposition', 'amount_mismatch').limit(1),
    ]);
    if (account.error || mismatch.error) throw account.error || mismatch.error;
    billstack.bank_account = account.data;
    billstack.amount_mismatch = mismatch.data.length > 0;
  }
  return orders;
}

async function existingBuyer(request) {
  return request.headers.has('authorization') ? await validateUserAuth(request) : null;
}

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    if (params.has('orders')) return reply({ orders: await listOrders(marketGuestHash(request), (await existingBuyer(request))?.id) });
    const country = params.get('country') === 'NE' ? 'NE' : 'NG';
    const methods = await marketMethods(country);
    if (!methods.length) return reply({ offers: [], available: false, methods });
    const result = await supabaseAdmin.rpc('list_market_offers', {
      p_country: country, p_city: (params.get('city') || '').trim().slice(0, 90),
      p_offer: uuid.test(params.get('offer') || '') ? params.get('offer') : null,
    });
    if (result.error) throw result.error;
    return reply({ offers: result.data, available: true, methods });
  } catch {
    return reply({ error: 'The voucher market is temporarily unavailable.' }, 503);
  }
}

async function settings(request, input) {
  const user = await validateUserAuth(request);
  if (!user?.email_confirmed_at) return userUnauthorizedResponse('Sign in with a verified email.');
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const price = Number(input.price);
  const codes = typeof input.codes === 'string' && input.codes.length <= 7000 ? input.codes.split(/\s+/).filter(Boolean) : null;
  if (!uuid.test(input.id || '') || !title || title.length > 80 || !Number.isInteger(price) || price < 50 || price > 100000 || !codes
    || codes.length > 100 || codes.some(code => !/^[A-Z0-9_-]{4,64}$/.test(code))) {
    return reply({ error: 'Enter an offer name, a price from 50 to 100,000, and up to 100 existing codes.' }, 400);
  }
  const result = await supabaseAdmin.rpc('update_market_offer_stock', {
    p_owner: user.id, p_offer: input.id, p_price: price, p_title: title, p_enabled: input.enabled === true, p_codes: codes,
    p_replace_stock: input.replaceStock === true,
  });
  if (result.error) throw result.error;
  if (result.data === 'stock_conflict') return reply({ error: 'This offer still has stock. Confirm that you want to retire it before changing the offer.' }, 409);
  return result.data === 'saved' ? reply({ saved: true }) : reply({ error: 'Choose your own verified router with an active subscription.' }, 409);
}

async function start(input, guestHash) {
  const country = input.country;
  const method = input.method ?? (country === 'NE' ? 'amanata' : 'flutterwave');
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!['NG', 'NE'].includes(country) || !uuid.test(input.id || '') || !Number.isInteger(input.price) || input.price < 50 || input.price > 100000
    || (country === 'NG' && (email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))) {
    return reply({ error: 'Choose a valid offer and enter a receipt email for Nigerian payments.' }, 400);
  }
  if (!(await marketMethods(country)).includes(method)) return reply({ error: 'This payment method is unavailable.' }, 503);
  const customer = method === 'billstack' ? billstackCustomer(input, email) : null;
  if (method === 'billstack' && !customer) return reply({ error: 'Enter your name and a valid Nigerian mobile number for bank transfer.' }, 400);
  const reference = `AN-MKT-${randomUUID()}`;
  const reservation = { p_guest: guestHash, p_offer: input.id, p_reference: reference, p_expected_price: input.price };
  const reserved = method === 'billstack' ? await supabaseAdmin.rpc('reserve_billstack_market_voucher', reservation)
    : await supabaseAdmin.rpc('reserve_guest_market_voucher', { ...reservation, p_country: country });
  if (reserved.error?.code === '23505') return reply({ error: 'You already have a pending order. Use your market orders below.' }, 409);
  if (reserved.error) throw reserved.error;
  if (!reserved.data) return reply({ error: 'This offer is unavailable or its price has changed.' }, 409);
  if (method === 'billstack') {
    try { await saveBillstackAccount(reference, customer); }
    catch (error) {
      // These responses definitively reject the create request. Leave uncertain outcomes recoverable by order reference.
      if ([401, 403, 422].includes(error.status)) {
        await supabaseAdmin.from('market_orders').update({ status: 'rejected' }).eq('reference', reference).eq('status', 'pending');
      }
      return reply({ error: 'The transfer account is unavailable. Check your market orders before retrying.' }, 502);
    }
  }
  if (method !== 'flutterwave') return reply({ orders: await listOrders(guestHash) }, 201);
  const key = await marketKey();
  const response = await fetch('https://api.flutterwave.com/v3/payments', {
    method: 'POST', signal: AbortSignal.timeout(12000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tx_ref: reference, amount: reserved.data, currency: 'NGN', redirect_url: marketCallback(),
      customer: { email }, meta: { type: 'market_voucher' }, customizations: { title: 'African Network voucher market' } }),
  });
  const result = await response.json().catch(() => null);
  const link = result?.data?.link;
  if (!response.ok || result?.status !== 'success' || typeof link !== 'string' || !link.startsWith('https://checkout.flutterwave.com/')) {
    if ([400, 401, 403, 422].includes(response.status) && result?.status === 'error') {
      await supabaseAdmin.from('market_orders').update({ status: 'rejected' }).eq('reference', reference).eq('status', 'pending');
    }
    return reply({ error: 'Payment link unavailable. Check your market orders before retrying.' }, 502);
  }
  const saved = await supabaseAdmin.from('market_orders').update({ checkout_url: link }).eq('reference', reference);
  if (saved.error) throw saved.error;
  return reply({ checkoutUrl: link });
}

export async function POST(request) {
  const input = await request.json().catch(() => null);
  if (!input) return reply({ error: 'Invalid request.' }, 400);
  try {
    if (input.action === 'settings') return await settings(request, input);
    const guestHash = marketGuestHash(request);
    if (!guestHash) return reply({ error: 'Enable browser storage to recover your guest checkout.' }, 400);
    if (input.action === 'buy') return await start(input, guestHash);
    if (!marketReference.test(input.reference || '')) return reply({ error: 'Invalid order.' }, 400);
    if (input.action === 'billstack-recover') {
      const orders = await listOrders(guestHash);
      const order = orders.find(item => item.reference === input.reference && item.method === 'billstack' && item.status === 'pending');
      if (!order) return reply({ orders });
      if (!order.bank_account) await saveBillstackAccount(order.reference);
      return reply({ orders: await listOrders(guestHash) });
    }
    if (input.action === 'verify') {
      const legacy = await existingBuyer(request);
      const order = await confirmMarketOrder(input.reference, { guestHash })
        || (legacy && await confirmMarketOrder(input.reference, { buyerId: legacy.id }));
      return order ? reply({ orders: await listOrders(guestHash, legacy?.id) }) : reply({ error: 'Payment has not been confirmed.' }, 409);
    }
    if (input.action === 'cancel') {
      const result = await supabaseAdmin.from('market_orders').update({ status: 'rejected' })
        .eq('reference', input.reference).eq('guest_hash', guestHash).eq('method', 'amanata').eq('status', 'pending')
        .is('transfer_reference', null).select('reference').maybeSingle();
      if (result.error) throw result.error;
      return result.data ? reply({ orders: await listOrders(guestHash) }) : reply({ error: 'This order cannot be cancelled.' }, 409);
    }
    if (input.action !== 'transfer') return reply({ error: 'Invalid action.' }, 400);
    const reference = String(input.transferReference || '').trim().toUpperCase();
    if (!marketTransferReference.test(reference)) return reply({ error: 'Enter the Amanata transfer reference.' }, 400);
    const result = await supabaseAdmin.from('market_orders').update({ transfer_reference: reference })
      .eq('reference', input.reference).eq('guest_hash', guestHash).eq('method', 'amanata').eq('status', 'pending')
      .is('transfer_reference', null).select('reference').maybeSingle();
    if (result.error) throw result.error;
    const orders = await listOrders(guestHash);
    if (!result.data && orders.find(order => order.reference === input.reference)?.transfer_reference !== reference) {
      return reply({ error: 'This order is unavailable for transfer submission.' }, 409);
    }
    return reply({ orders });
  } catch {
    return reply({ error: 'Could not complete the request. Check your market orders before retrying.' }, 503);
  }
}
