'use client';

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { createPaymentHeaders } from '../../lib/payment-client';

export default function MarketCheckoutSettings({ registration, stagedBatch, onStagedBatchSaved }) {
  const offer = registration.market_offers;
  const [title, setTitle] = useState(offer?.title || '');
  const [savedTitle, setSavedTitle] = useState(offer?.title || '');
  const [replaceStock, setReplaceStock] = useState(false);
  const [price, setPrice] = useState(offer?.price || '');
  const [enabled, setEnabled] = useState(Boolean(offer?.enabled));
  const [codes, setCodes] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const eligible = registration.verified_at && Date.parse(registration.paid_until) > Date.now();
  const changedOffer = savedTitle && title.trim().toLowerCase() !== savedTitle.toLowerCase();

  useEffect(() => {
    if (!stagedBatch) return;
    setTitle(current => current || stagedBatch.title);
    setCodes(current => [...new Set([...current.split(/\s+/).filter(Boolean), ...stagedBatch.codes])].join('\n'));
    setMessage('Batch added to the form. Review the offer and save to update your market stock.');
  }, [stagedBatch]);

  async function save() {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const { data } = await supabase.auth.getSession();
      const response = await fetch('/api/market', {
        method: 'POST', headers: createPaymentHeaders(data.session?.access_token),
        body: JSON.stringify({ action: 'settings', id: registration.id, title, price, enabled: Boolean(enabled && eligible), codes, replaceStock: Boolean(changedOffer && replaceStock) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setCodes('');
      setSavedTitle(title.trim());
      setReplaceStock(false);
      onStagedBatchSaved?.();
      setMessage(enabled && eligible ? 'Checkout enabled for this offer. It appears in the market when stock and payments are available.' : 'Checkout is off for this offer.');
    } catch (problem) {
      setError(problem.message || 'Could not save checkout settings.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="an-card an-form-card" id="checkout-settings">
    <div><h2>Public market checkout</h2><p>{registration.details.routerName}</p></div>
      <p>Publish a single voucher offer for this router. Upload unused codes already configured on the device, using the same code as username and password. Upload only vouchers matching this offer.</p>
      <p>Guest checkout uses {registration.country === 'NE' ? 'Amanata with manual review in Niger' : 'the payment methods African Network enables for Nigeria'}.</p>
      {!eligible && <p className="an-note">Verify the router and activate its subscription before enabling checkout.</p>}
      <div className="an-grid an-grid-two">
        <label>Offer name<input value={title} onChange={event => { setTitle(event.target.value); setReplaceStock(false); }} maxLength={80} placeholder="e.g. 24-hour Wi-Fi pass" /></label>
        <label>Price ({registration.country === 'NE' ? 'XOF' : 'NGN'})<input type="number" min="50" max="100000" step="1" value={price} onChange={event => setPrice(event.target.value)} /></label>
      </div>
      <label>New voucher codes<textarea value={codes} onChange={event => setCodes(event.target.value)} rows={3} maxLength={7000} placeholder="Enter one unused code per line" /></label>
      {changedOffer && <label className="an-checkbox"><input type="checkbox" checked={replaceStock} onChange={event => setReplaceStock(event.target.checked)} /><span><strong>Replace stock for this offer</strong><small>Previous codes will stop being sold under the new offer. Orders already placed keep the codes reserved for them.</small></span></label>}
      <label className="an-checkbox"><input type="checkbox" checked={enabled && !!eligible} disabled={!eligible} onChange={event => setEnabled(event.target.checked)} />
        <span><strong>Enable checkout in the public market</strong><small>Your business name, city and offer will be visible. Turning checkout off stops new orders.</small></span></label>
      <div className="an-actions"><button type="button" className="an-button an-button-primary" disabled={busy || !title.trim() || !price} onClick={() => save()}>Save checkout settings</button></div>
      {message && <p role="status">{message}</p>}{error && <p role="alert" className="an-form-error">{error}</p>}
  </section>;
}
