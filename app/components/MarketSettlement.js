'use client';

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { createPaymentHeaders } from '../../lib/payment-client';
import { monthlyFee } from './operatorRegistration';

async function settlementRequest(id, body, signal) {
  const { data } = await supabase.auth.getSession();
  const response = await fetch(`/api/market/settlement?id=${encodeURIComponent(id)}`, {
    signal, headers: createPaymentHeaders(data.session?.access_token),
    ...(body ? { method: 'POST', body: JSON.stringify({ ...body, id }) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not load settlement.');
  return result;
}

const payoutMethod = { bank_transfer: 'Bank transfer', amanata: 'Amanata', mynita: 'MyNITA' };

export default function MarketSettlement({ registration }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState(registration.country === 'NE' ? 'amanata' : 'bank_transfer');
  const [destination, setDestination] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const abort = new AbortController();
    settlementRequest(registration.id, null, abort.signal).then(result => {
      if (!abort.signal.aborted) setData(result);
    }).catch(problem => { if (!abort.signal.aborted) setError(problem.message); });
    return () => abort.abort();
  }, [registration.id]);

  async function requestPayout(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await settlementRequest(registration.id, { amount: Number(amount), method, destination });
      setNotice('Payout requested. An administrator will review it.');
      setAmount('');
      setDestination('');
      setData(await settlementRequest(registration.id));
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  const balance = data ? Number(data.earned) - Number(data.reserved) - Number(data.paid) : 0;
  const display = amount => monthlyFee(registration.country, Number(amount));
  const methods = registration.country === 'NE' ? ['amanata','mynita'] : ['bank_transfer'];

  return <section className="an-card an-form-card" id="market-settlement">
    <div><h2>Market earnings and payouts</h2><p>{registration.details.routerName}</p></div>
    {error && <p role="alert" className="an-form-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {data ? <>
      <div className="an-grid an-grid-two">
        <div className="an-recipient"><span>Confirmed online sales</span><strong>{display(data.earned)}</strong></div>
        <div className="an-recipient"><span>Available for payout</span><strong>{display(balance)}</strong></div>
        <div className="an-recipient"><span>Payouts in review</span><strong>{display(data.reserved)}</strong></div>
        <div className="an-recipient"><span>Paid out</span><strong>{display(data.paid)}</strong></div>
      </div>
      {balance > 0 && Number(data.reserved) === 0 && <form className="an-form-card" onSubmit={requestPayout}>
        <div className="an-grid an-grid-two">
          <label>Amount<input type="number" min="1" max={Math.min(balance, 2147483647)} value={amount} onChange={event => setAmount(event.target.value)} required /></label>
          <label>Payout method<select aria-label="Payout method" value={method} onChange={event => setMethod(event.target.value)}>
            {methods.map(value => <option key={value} value={value}>{payoutMethod[value]}</option>)}
          </select></label>
        </div>
        <label>{method === 'bank_transfer' ? 'Bank name, account number and account holder' : 'Wallet number and account holder'}
          <input maxLength={200} minLength={5} value={destination} onChange={event => setDestination(event.target.value)} required />
        </label>
        <button className="an-button an-button-primary" disabled={busy}>Request payout</button>
      </form>}
      {data.payouts.length > 0 && <div className="an-grid">
        {data.payouts.map(payout => <div className="an-recipient" key={payout.id}>
          <strong>{display(payout.amount)} · {payoutMethod[payout.method]}</strong><span>{payout.status}{payout.provider_reference && ` · ${payout.provider_reference}`}</span>
        </div>)}
      </div>}
    </> : !error && <p role="status">Loading settlement…</p>}
  </section>;
}
