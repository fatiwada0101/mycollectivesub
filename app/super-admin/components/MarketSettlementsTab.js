'use client';

import { useEffect, useState } from 'react';
import { monthlyFee } from '../../components/operatorRegistration';

const methods = { bank_transfer: 'Bank transfer', amanata: 'Amanata', mynita: 'MyNITA' };
const display = (amount, currency) => monthlyFee(currency === 'XOF' ? 'NE' : 'NG', amount);

export default function MarketSettlementsTab({ adminHeaders }) {
  const [queue, setQueue] = useState(null);
  const [revision, setRevision] = useState(0);
  const [references, setReferences] = useState({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/super-admin/market', { headers: adminHeaders(), signal: abort.signal }).then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not load market settlements.');
      if (!abort.signal.aborted) setQueue(result);
    }).catch(problem => { if (!abort.signal.aborted) setError(problem.message); });
    return () => abort.abort();
  }, [adminHeaders, revision]);

  async function apply(action, id, providerReference, prompt) {
    if (busy || (prompt && !window.confirm(prompt))) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/super-admin/market', { method: 'POST', headers: adminHeaders(),
        body: JSON.stringify({ action, id, providerReference }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not update settlement.');
      setNotice('Settlement updated.');
      setRevision(value => value + 1);
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  return <div className="an-admin-operator">
    <div className="an-actions"><button className="an-button an-button-secondary" type="button" onClick={() => { setError(''); setRevision(value => value + 1); }}>Refresh market settlements</button></div>
    {error && <p role="alert" className="an-form-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!queue && !error && <p role="status">Loading market settlements…</p>}
    {queue && <>
      <section className="an-card an-form-card">
        <div><h2>Amanata buyer payments</h2><p>Match the reference and amount with the African Network Amanata statement before releasing a voucher.</p></div>
        {!queue.transfers.length && <p className="an-empty">No buyer transfers awaiting review.</p>}
        {queue.transfers.map(order => <article className="an-card an-form-card an-admin-registration" key={order.reference}>
          <h3>{order.network} · {order.title}</h3>
          <p>{display(order.amount, order.currency)} · Amanata reference <strong>{order.transfer_reference}</strong></p>
          <div className="an-actions">
            <button className="an-button an-button-primary" disabled={busy} onClick={() => apply('approve-transfer', order.reference, order.transfer_reference, 'Release this voucher after confirming the exact transfer in your Amanata statement?')}>Confirm and release voucher</button>
            <button className="an-button an-button-secondary" disabled={busy} onClick={() => apply('reject-transfer', order.reference, order.transfer_reference, 'Decline this transfer and release its reserved stock?')}>Decline transfer</button>
          </div>
        </article>)}
      </section>
      {queue.billstack?.length > 0 && <section className="an-card an-form-card">
        <div><h2>BillStack transfers to reconcile</h2><p>Check these transfers in BillStack. Extra payments and payments with a different amount do not release a voucher or credit the operator.</p></div>
        {queue.billstack.map(payment => <article className="an-card an-form-card an-admin-registration" key={payment.session_id}>
          <h3>{payment.market_orders?.network || 'Voucher order'} · {payment.disposition === 'extra_payment' ? 'Extra payment' : 'Amount mismatch'}</h3>
          <p>Received <strong>{display(payment.amount_kobo / 100, 'NGN')}</strong> · Order total {display(payment.market_orders?.amount, 'NGN')}</p>
          <p>BillStack session {payment.session_id}</p><p>Order {payment.order_reference}</p>
        </article>)}
      </section>}
      <section className="an-card an-form-card">
        <div><h2>Operator payouts</h2><p>Start a payout, send the funds using the listed provider, then record its receipt reference.</p></div>
        {!queue.payouts.length && <p className="an-empty">No open payout requests.</p>}
        {queue.payouts.map(payout => <article className="an-card an-form-card an-admin-registration" key={payout.id}>
          <h3>{payout.operator_registrations?.details?.businessName || 'Operator'} · {payout.operator_registrations?.details?.routerName || 'Router'}</h3>
          <p>{display(payout.amount, payout.currency)} · {methods[payout.method]} · {payout.status}</p>
          <p>Destination <strong>{payout.destination}</strong></p>
          {payout.status === 'pending' ? <div className="an-actions">
            <button className="an-button an-button-primary" disabled={busy} onClick={() => apply('begin-payout', payout.id, '', 'Start this payout and reserve it for processing?')}>Start payout</button>
            <button className="an-button an-button-secondary" disabled={busy} onClick={() => apply('reject-payout', payout.id, '', 'Decline this payout request and return the funds to the available balance?')}>Decline request</button>
          </div> : <form className="an-form-card" onSubmit={event => {
            event.preventDefault();
            apply('complete-payout', payout.id, references[payout.id], 'Record this payout as paid? Confirm that the transfer has already been sent.');
          }}>
            <label>Payout receipt reference<input value={references[payout.id] || ''} onChange={event => setReferences(current => ({ ...current, [payout.id]: event.target.value }))} minLength={3} maxLength={100} required /></label>
            <div className="an-actions">
              <button className="an-button an-button-primary" disabled={busy}>Mark paid</button>
              <button type="button" className="an-button an-button-secondary" disabled={busy} onClick={() => apply('cancel-payout', payout.id, '', 'Confirm in the provider statement that no funds were sent before returning this payout to the available balance.')}>Cancel failed payout</button>
            </div>
          </form>}
        </article>)}
      </section>
    </>}
  </div>;
}
