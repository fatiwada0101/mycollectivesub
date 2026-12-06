'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { PlatformHeader, PlatformFooter } from '../../components/PlatformShell';
import { monthlyFee, operatorBilling } from '../../components/operatorRegistration';
import { supabase } from '../../../lib/supabase';
import { createPaymentHeaders } from '../../../lib/payment-client';
import { cachedMarketOrders, marketGuestToken, rememberMarketOrders } from '../guest-storage';
import { LockIcon, ReceiptIcon, TicketIcon } from '../../components/Icons';
import { haptic } from '../../../lib/haptics';

const amanata = operatorBilling.NE.recipients.find(item => item.method === 'Amanata');
const priceLabel = (amount, currency) => monthlyFee(currency === 'XOF' ? 'NE' : 'NG', amount);
const paymentLabels = { amanata: 'Amanata', flutterwave: 'Flutterwave', billstack: 'Bank transfer (BillStack)' };
const paymentActions = { amanata: 'Continue with Amanata', flutterwave: 'Pay with Flutterwave', billstack: 'Get bank transfer details' };
const paymentDescriptions = { amanata: 'Send a transfer and submit your receipt reference', flutterwave: 'Continue to Flutterwave’s secure checkout', billstack: 'Transfer the exact total to an account for this order' };

async function requestMarket(body, signal) {
  const token = await marketGuestToken();
  const { data } = await supabase.auth.getSession();
  const response = await fetch(body ? '/api/market' : '/api/market?orders=1', {
    signal, headers: { ...createPaymentHeaders(data.session?.access_token), 'X-Market-Guest': token },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Market checkout is unavailable.');
  if (result.orders) await rememberMarketOrders(result.orders);
  return result;
}

export default function MarketCheckout() {
  const [offerId, setOfferId] = useState('');
  const [reference, setReference] = useState('');
  const [offer, setOffer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState([]);
  const [connected, setConnected] = useState(false);
  const [email, setEmail] = useState('');
  const [methods, setMethods] = useState([]);
  const [method, setMethod] = useState('');
  const [customer, setCustomer] = useState({ firstName: '', lastName: '', phone: '' });
  const [transfer, setTransfer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const knownStates = useRef(new Map());

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('offer') || '';
    const country = params.get('country') === 'NE' ? 'NE' : 'NG';
    setOfferId(id);
    setReference(params.get('tx_ref') || '');
    const abort = new AbortController();
    cachedMarketOrders().then(cached => {
      if (!abort.signal.aborted) setOrders(cached);
      return requestMarket(null, abort.signal);
    }).then(result => { if (!abort.signal.aborted) { setOrders(result.orders); setConnected(true); } })
      .catch(problem => { if (!abort.signal.aborted) setError(problem.message); });
    if (!id) { setLoading(false); return () => abort.abort(); }
    fetch(`/api/market?country=${country}&offer=${encodeURIComponent(id)}`, { signal: abort.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Could not load this offer.');
        return response.json();
      }).then(data => {
        if (abort.signal.aborted) return;
        setOffer(data.offers.find(item => item.id === id) || null);
        const available = data.methods ?? [country === 'NE' ? 'amanata' : 'flutterwave'];
        setMethods(available);
        setMethod(available[0] || '');
      })
      .catch(problem => { if (!abort.signal.aborted) setError(problem.message); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, []);

  async function act(body) {
    if (busy) return;
    haptic();
    setBusy(true);
    setError('');
    try {
      const result = await requestMarket(body);
      if (result.checkoutUrl) window.location.assign(result.checkoutUrl);
      else { setOrders(result.orders); setConnected(true); }
      if (body?.action === 'transfer') setTransfer('');
    } catch (problem) {
      haptic('error');
      setError(problem.message);
      if (body?.action === 'buy') {
        try { setOrders((await requestMarket()).orders); } catch {}
      }
    } finally { setBusy(false); }
  }

  const pending = orders.some(order => order.status === 'pending');
  useEffect(() => {
    if (!pending || busy) return;
    const stop = new AbortController();
    const timer = setInterval(() => {
      if (document.hidden) return;
      requestMarket(null, stop.signal).then(result => {
        if (!stop.signal.aborted) { setOrders(result.orders); setConnected(true); }
      }).catch(() => {});
    }, 12000);
    return () => { stop.abort(); clearInterval(timer); };
  }, [pending, busy]);

  useEffect(() => {
    for (const order of orders) {
      const state = order.amount_mismatch ? 'amount mismatch' : order.status;
      const previous = knownStates.current.get(order.reference);
      if (previous && previous !== 'paid' && state === 'paid') haptic('success');
      if (previous === 'pending' && ['amount mismatch', 'rejected'].includes(state)) haptic('error');
      knownStates.current.set(order.reference, state);
    }
  }, [orders]);

  async function copy(value, label) {
    try { await navigator.clipboard.writeText(value); haptic('success'); setFeedback(`${label} copied.`); }
    catch { setFeedback(`Select and copy the ${label.toLowerCase()} above.`); }
  }

  return <div className="an-site">
    <PlatformHeader />
    <main className="an-container an-inner-page an-simple-checkout an-native-checkout">
      <Link href="/market" className="an-text-link">← Back to voucher market</Link>
      <section className="an-card an-form-card">
        <div className="an-card-heading"><span className="an-icon-tile">{offerId ? <LockIcon size={21} /> : <ReceiptIcon size={21} />}</span><h1>{offerId ? 'Voucher checkout' : 'My market orders'}</h1></div>
        <p>Your order and voucher are saved in this browser. Use the same browser to return after payment.</p>
        {loading && <p role="status">Loading offer…</p>}
        {offer ? <>
          <div className="an-checkout-total"><div><h2>{offer.title}</h2><p>{offer.network} · {offer.city}</p></div><div><small>Total to pay</small><strong>{priceLabel(offer.price, offer.currency)}</strong></div></div>
          <p>Check coverage for the listed network before paying.</p>
          {connected && !pending && method && <form className="an-form-card" onSubmit={event => {
            event.preventDefault();
            act({ action: 'buy', id: offer.id, price: offer.price, country: offer.country, method, email,
              ...(method === 'billstack' ? customer : {}) });
          }}>
            <fieldset className="an-payment-choices"><legend>Payment method</legend>
              {methods.map(value => <label className="an-payment-choice" key={value}>
                <input type="radio" name="market-payment" checked={method === value} onChange={() => { haptic(); setMethod(value); }} />
                <span><strong>{paymentLabels[value]}</strong><small>{paymentDescriptions[value]}</small></span>
              </label>)}
            </fieldset>
            {offer.country === 'NG' && <label>Receipt email<input type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} maxLength={160} required /></label>}
            {method === 'billstack' && <>
              <div className="an-grid an-grid-two">
                <label>First name<input autoComplete="given-name" value={customer.firstName} onChange={event => setCustomer({ ...customer, firstName: event.target.value })} maxLength={60} required /></label>
                <label>Last name<input autoComplete="family-name" value={customer.lastName} onChange={event => setCustomer({ ...customer, lastName: event.target.value })} maxLength={60} required /></label>
              </div>
              <label>Nigerian mobile number<input type="tel" autoComplete="tel" value={customer.phone} onChange={event => setCustomer({ ...customer, phone: event.target.value })} maxLength={22} required /></label>
              <p>BillStack uses your name, email and phone number to create the bank account for this order.</p>
            </>}
            <div className="an-checkout-cta"><span><small>Total</small><strong>{priceLabel(offer.price, offer.currency)}</strong></span><button className="an-button an-button-primary" disabled={busy}>{busy ? 'Working…' : paymentActions[method]}</button></div>
          </form>}
          {pending && <p>Complete or review your pending order below.</p>}
        </> : offerId && !loading && <p>This offer is currently unavailable.</p>}
        {error && <p role="alert" className="an-form-error">{error}</p>}
        {feedback && <p role="status" className="an-form-status">{feedback}</p>}
        <button type="button" className="an-button an-button-secondary" disabled={busy} onClick={() => act(null)}>Refresh orders</button>
      </section>
      {orders.length > 0 && <section className="an-card an-form-card">
        <h2>Your voucher purchases</h2>
        {[...orders].sort((a, b) => Number(b.reference === reference) - Number(a.reference === reference)).map(order => (
          <article className="an-checkout-order" key={order.reference}>
            <div className="an-market-order-heading"><span className="an-icon-tile"><TicketIcon size={20} /></span><div><h3>{order.title}</h3><p>{order.network} · {order.city} · {priceLabel(order.amount, order.currency)}</p></div></div>
            <div className="an-order-state" data-state={order.status === 'paid' ? 'confirmed' : order.status === 'rejected' ? 'declined' : order.amount_mismatch ? 'amount mismatch' : 'awaiting confirmation'}><strong>{order.status === 'paid' ? 'Voucher ready' : order.status === 'rejected' ? 'Order closed' : order.amount_mismatch ? 'Amount mismatch' : 'Awaiting confirmation'}</strong><span>{order.reference}</span></div>
            {order.status === 'paid' ? <div className="an-recipient"><span>Wi-Fi code</span><strong>{order.code}</strong><button type="button" className="an-button an-button-secondary" onClick={() => copy(order.code, 'Wi-Fi code')}>Copy Wi-Fi code</button></div> : order.status === 'rejected' ? null : !connected ? <p>Refresh to check your latest payment status.</p> : order.method === 'amanata' ? (
              order.transfer_reference ? <p>Amanata reference {order.transfer_reference} is awaiting admin verification.</p> :
              <form className="an-form-card" onSubmit={event => {
                event.preventDefault();
                act({ action: 'transfer', reference: order.reference, transferReference: transfer });
              }}>
                <p>Send exactly {priceLabel(order.amount, order.currency)} via Amanata to <strong>{amanata.number}</strong>, {amanata.name}. Submit the reference from your receipt for admin verification.</p>
                <label>Amanata transfer reference<input value={transfer} onChange={event => setTransfer(event.target.value)} minLength={3} maxLength={100} required /></label>
                <div className="an-actions">
                  <button className="an-button an-button-primary" disabled={busy}>Submit transfer</button>
                  <button type="button" className="an-button an-button-secondary" disabled={busy} onClick={() => {
                    if (window.confirm('Cancel this order? Continue only if you have not sent a transfer.')) act({ action: 'cancel', reference: order.reference });
                  }}>Cancel unpaid order</button>
                </div>
              </form>
            ) : order.method === 'billstack' ? (
              order.bank_account ? <div className="an-form-card">
                {order.amount_mismatch ? <p className="an-note">We received a different amount. Contact African Network support with your transfer receipt and order reference {order.reference}.</p> : <>
                  <p>Send exactly <strong>{priceLabel(order.amount, order.currency)}</strong> in one transfer. We’ll check for confirmation while this page is open.</p>
                  <div className="an-recipient"><span>{order.bank_account.bank_name} · {order.bank_account.account_name}</span><strong>{order.bank_account.account_number}</strong><button type="button" className="an-button an-button-secondary" onClick={() => copy(order.bank_account.account_number, 'Account number')}>Copy account number</button></div>
                </>}
                <button className="an-button an-button-secondary" disabled={busy} onClick={() => act(null)}>Check transfer status</button>
              </div> : <button className="an-button an-button-secondary" disabled={busy} onClick={() => act({ action: 'billstack-recover', reference: order.reference })}>Recover bank transfer details</button>
            ) : <div className="an-actions">
              {order.checkout_url && <a className="an-button an-button-secondary" href={order.checkout_url}>Resume payment</a>}
              <button className="an-button an-button-secondary" disabled={busy} onClick={() => act({ action: 'verify', reference: order.reference })}>Check payment</button>
            </div>}
          </article>
        ))}
      </section>}
    </main>
    <PlatformFooter />
  </div>;
}
