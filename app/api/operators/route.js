import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { validateUserAuth, userUnauthorizedResponse } from '@/lib/user-auth.js';
import { operatorBilling, operatorRegistration } from '@/app/components/operatorRegistration.js';
import { operatorFlutterwaveKey, operatorPaymentCallback, operatorPaymentFields, operatorReferencePrefix, recordFlutterwaveOperatorFailure, settleFlutterwaveOperatorPayment, verifyOperatorFlutterwave } from '@/lib/operator-billing.js';
import { billstackBank, billstackCustomer, billstackCustomerFromName, billstackSecret, normalizeBillstackPhone } from '@/lib/billstack.js';
import { marketBillstackBankFields, saveBillstackAccount } from '@/lib/market-billstack.js';
import { operatorConnectionScript } from '@/lib/operator-router-connection.js';
import { generateBootstrapToken, hashBootstrapToken, resolvePublicBaseUrl } from '@/lib/zero-touch-onboarding.js';

const registrationFields = 'id,country,details,opted_in,verified_at,paid_until,created_at';
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const billstackEnabled = () => process.env.BILLSTACK_OPERATOR_ENABLED === 'true' && Boolean(billstackSecret() && billstackBank());

async function operatorContact(user) {
  const { data, error } = await supabaseAdmin.from('profiles').select('full_name,phone').eq('id', user.id).maybeSingle();
  if (error) throw error;
  const metadataName = typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name.trim() : '';
  const fullName = data?.full_name?.trim() || metadataName;
  const phone = normalizeBillstackPhone(data?.phone) || normalizeBillstackPhone(user.phone)
    || normalizeBillstackPhone(user.user_metadata?.phone) || data?.phone || '';
  return { fullName, phone, ready: Boolean(billstackCustomerFromName(fullName, phone, user.email)) };
}

export async function GET(request) {
  const user = await validateUserAuth(request);
  if (!user) return userUnauthorizedResponse();
  const [{ data, error }, shared] = await Promise.all([
    supabaseAdmin.from('operator_registrations')
      .select(`${registrationFields},voucher_sync_at,voucher_tools_at,portal_config,connection_key_hash,router:routers(status,last_seen_at,onboarding_status),operator_payments(${operatorPaymentFields},bank_account:market_billstack_accounts(${marketBillstackBankFields}),operator_billstack_transfers(disposition)),market_offers(title,price,enabled)`)
      .eq('user_id', user.id).order('created_at', { ascending: false }),
    supabaseAdmin.from('operator_router_staff')
      .select('role,registration:operator_registrations(id,country,details,verified_at,paid_until,voucher_sync_at,voucher_tools_at,router:routers(status,last_seen_at,onboarding_status))')
      .eq('user_id', user.id),
  ]);
  if (error) return reply({ error: 'Could not load registrations.' }, 503);
  if (shared.error) return reply({ error: 'Could not load shared routers.' }, 503);
  const methods = [];
  if (billstackEnabled()) methods.push('billstack');
  if (operatorPaymentCallback() && await operatorFlutterwaveKey()) methods.push('flutterwave');
  const billingContact = methods.includes('billstack') ? await operatorContact(user).catch(() => null) : null;
  const registrations = data.map(({ connection_key_hash, ...row }) => ({ ...row, role: 'owner', connectionPrepared: Boolean(connection_key_hash) }));
  for (const { role, registration } of shared.data) {
    if (!registration) continue;
    const { details, ...router } = registration;
    registrations.push({ ...router, role, details: { routerName: details.routerName, businessName: details.businessName, city: details.city } });
  }
  return reply({ registrations, methods, billingContact });
}

export async function POST(request) {
  const user = await validateUserAuth(request);
  if (!user || !user.email || !user.email_confirmed_at) return userUnauthorizedResponse('Sign in with a verified email to continue.');
  const body = await request.json().catch(() => null);
  if (!body) return reply({ error: 'Invalid request.' }, 400);
  try {
    if (body.action === 'save-billing-contact') {
      const fullName = typeof body.fullName === 'string' ? body.fullName.trim().replace(/\s+/gu, ' ') : '';
      const customer = billstackCustomerFromName(fullName, body.phone, user.email);
      if (!customer) return reply({ error: 'Enter a first and last name and a valid mobile number, such as 08012345678 or +2348012345678.' }, 400);
      const { error } = await supabaseAdmin.from('profiles').upsert({ id: user.id, full_name: fullName, phone: customer.phone }, { onConflict: 'id' });
      if (error) throw error;
      return reply({ billingContact: { fullName, phone: customer.phone, ready: true } });
    }
    if (body.action === 'prepare-router-connection') {
      if (!uuid.test(body.id || '')) return reply({ error: 'Choose one of your registered routers.' }, 400);
      const key = generateBootstrapToken();
      const host = new URL(request.url).hostname;
      const base = ['africannetwork.com.ng', 'www.africannetwork.com.ng'].includes(host)
        ? 'https://www.africannetwork.com.ng'
        : resolvePublicBaseUrl(request);
      const script = operatorConnectionScript(base, key, body.voucherSync !== false);
      const { data, error } = await supabaseAdmin.rpc('prepare_operator_connection', {
        p_owner: user.id, p_registration: body.id, p_hash: hashBootstrapToken(key),
      });
      if (error) throw error;
      return data ? reply({ script }) : reply({ error: 'This registration needs a confirmed payment and an eligible router before it can connect.' }, 409);
    }
    if (body.action === 'register') {
      let input;
      try { input = operatorRegistration({ ...body.registration, email: user.email }); }
      catch (error) { return reply({ error: error.message }, 400); }
      const { country, optedIn, ...details } = input;
      const { data, error } = await supabaseAdmin.from('operator_registrations')
        .insert({ user_id: user.id, country, opted_in: optedIn, details }).select(registrationFields).single();
      if (error?.code === '23505') return reply({ error: 'This device is already registered on your account.' }, 409);
      if (error) throw error;
      return reply({ registration: data }, 201);
    }

    if (!['start-payment', 'verify-payment', 'record-transfer', 'recover-billstack'].includes(body.action) || !uuid.test(body.id || '')) {
      return reply({ error: 'Invalid registration or action.' }, 400);
    }
    const { data: registration, error } = await supabaseAdmin.from('operator_registrations')
      .select(registrationFields).eq('id', body.id).eq('user_id', user.id).maybeSingle();
    if (error) throw error;
    if (!registration) return reply({ error: 'Registration not found.' }, 404);
    if (body.action === 'verify-payment') {
      const reference = String(body.reference || '');
      const { data: payment, error: lookupError } = await supabaseAdmin.from('operator_payments')
        .select(operatorPaymentFields).eq('registration_id', registration.id).eq('reference', reference)
        .eq('method', 'flutterwave').maybeSingle();
      if (lookupError) throw lookupError;
      if (!payment) return reply({ error: 'Payment not found.' }, 404);
      if (payment.status === 'paid') return reply({ confirmed: true, paidUntil: registration.paid_until });
      const key = await operatorFlutterwaveKey();
      if (!key) return reply({ error: 'Flutterwave is not configured.' }, 503);
      const verified = await verifyOperatorFlutterwave(reference, key);
      if (await recordFlutterwaveOperatorFailure(reference, verified)) return reply({ error: 'Flutterwave reported a failed attempt. Resume checkout to try again.' }, 409);
      const confirmed = await settleFlutterwaveOperatorPayment(reference, verified);
      return confirmed ? reply({ confirmed: true, paidUntil: registration.verified_at ? confirmed : null })
        : reply({ error: 'Flutterwave has not confirmed this payment yet.' }, 409);
    }

    const existing = await supabaseAdmin.from('operator_payments').select(operatorPaymentFields)
      .eq('registration_id', registration.id).eq('status', 'pending').maybeSingle();
    if (existing.error) throw existing.error;
    if (body.action === 'recover-billstack') {
      const payment = existing.data;
      if (payment?.method !== 'billstack') return reply({ error: 'No BillStack payment is waiting for account details.' }, 409);
      await saveBillstackAccount(payment.reference, null, { operator_payment_id: payment.id });
      return reply({ payment });
    }
    if (existing.data) return reply({ payment: existing.data });
    if (!registration.verified_at) {
      const { data, error: paidError } = await supabaseAdmin.from('operator_payments').select('id')
        .eq('registration_id', registration.id).eq('status', 'paid').limit(1);
      if (paidError) throw paidError;
      if (data.length) return reply({ error: 'Your payment was received. The subscription starts when the router is verified.' }, 409);
    }
    if (registration.paid_until && Date.parse(registration.paid_until) > Date.now() + 7 * 86400000) {
      return reply({ error: 'Renewal opens seven days before your current plan expires.' }, 409);
    }

    const manual = body.action === 'record-transfer';
    if (manual !== (registration.country === 'NE')) return reply({ error: 'Payment method is unavailable for this country.' }, 400);
    const method = manual ? body.method : body.method ?? 'flutterwave';
    if (!manual && !['flutterwave', 'billstack'].includes(method)) return reply({ error: 'Choose a supported payment method.' }, 400);
    const transfer = manual ? String(body.transferReference || '').trim().toUpperCase() : null;
    if (manual && (!['mynita', 'amanata'].includes(method) || !/^[A-Z0-9][A-Z0-9._/-]{2,99}$/.test(transfer))) {
      return reply({ error: 'Choose the transfer provider and enter its transaction reference.' }, 400);
    }
    if (method === 'billstack' && !billstackEnabled()) return reply({ error: 'BillStack subscriptions are unavailable.' }, 503);
    let customer;
    if (method === 'billstack') {
      const contact = await operatorContact(user);
      customer = billstackCustomerFromName(contact.fullName, contact.phone, user.email) || billstackCustomer(body, user.email);
      if (!customer) return reply({ error: 'Save your owner contact details once, then pay with BillStack.' }, 409);
    }
    const key = method === 'flutterwave' ? await operatorFlutterwaveKey() : null;
    const callback = method === 'flutterwave' ? operatorPaymentCallback() : null;
    if (method === 'flutterwave' && (!key || !callback)) return reply({ error: 'Operator Flutterwave checkout is not configured.' }, 503);
    const region = operatorBilling[registration.country];
    const reference = `${operatorReferencePrefix}${randomUUID()}`;
    const inserted = await supabaseAdmin.from('operator_payments').insert({
      registration_id: registration.id, reference, transfer_reference: transfer, method, currency: region.currency, amount: region.amount,
    }).select(operatorPaymentFields).single();
    if (inserted.error?.code === '23505') return reply({ error: 'A payment is already being prepared. Refresh to see its status.' }, 409);
    if (inserted.error?.code === '23514') return reply({ error: 'Payment is unavailable for this registration. Refresh to see its status.' }, 409);
    if (inserted.error) throw inserted.error;
    if (manual) return reply({ payment: inserted.data }, 201);
    if (method === 'billstack') {
      try { await saveBillstackAccount(reference, customer, { operator_payment_id: inserted.data.id }); }
      catch (error) {
        if ([401, 403, 422].includes(error.status)) {
          await supabaseAdmin.from('operator_payments').update({ status: 'rejected' }).eq('id', inserted.data.id).eq('status', 'pending');
        }
        return reply({ error: 'BillStack did not return the account details. Refresh your dashboard to recover the payment.' }, 502);
      }
      return reply({ payment: inserted.data }, 201);
    }

    const gateway = await fetch('https://api.flutterwave.com/v3/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({ tx_ref: reference, amount: region.amount, currency: region.currency, redirect_url: callback,
        customer: { email: user.email, name: registration.details.businessName }, meta: { type: 'operator_subscription' },
        customizations: { title: 'African Network router subscription' } }),
    });
    const checkout = await gateway.json().catch(() => null);
    const link = checkout?.data?.link;
    if (!gateway.ok || checkout?.status !== 'success' || typeof link !== 'string' || !link.startsWith('https://checkout.flutterwave.com/')) {
      if ([400, 401, 403, 422].includes(gateway.status) && checkout?.status === 'error') {
        await supabaseAdmin.from('operator_payments').update({ status: 'rejected' }).eq('id', inserted.data.id).eq('status', 'pending');
      }
      return reply({ error: 'Checkout could not be opened. Refresh before trying again.' }, 502);
    }
    const saved = await supabaseAdmin.from('operator_payments').update({ checkout_url: link })
      .eq('id', inserted.data.id).select(operatorPaymentFields).single();
    if (saved.error) throw saved.error;
    return reply({ payment: saved.data }, 201);
  } catch {
    return reply({ error: 'The operator service could not complete the request. Refresh to check its status.' }, 503);
  }
}
