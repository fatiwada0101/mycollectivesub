'use client';

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { createPaymentHeaders } from '../../lib/payment-client';
import { monthlyFee } from '../components/operatorRegistration';

export async function managementRequest(params, body, signal) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Sign in to open this workspace.');
  const response = await fetch(`/api/operators/management?${new URLSearchParams(params)}`, {
    signal, headers: createPaymentHeaders(session.access_token),
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Operator management is unavailable.');
  return result;
}

const daysAgo = days => new Date(Date.now() - days * 86400000 + 3600000).toISOString().slice(0, 10);

export function OperatorSalesReport({ registration, active }) {
  const [start, setStart] = useState(() => daysAgo(29));
  const [end, setEnd] = useState(() => daysAgo(0));
  const [dateRange, setDateRange] = useState(() => ({ start: daysAgo(29), end: daysAgo(0) }));
  const [rows, setRows] = useState(null);
  const [plan, setPlan] = useState('');
  const [staff, setStaff] = useState('');
  const [channel, setChannel] = useState('');
  const [error, setError] = useState('');
  const format = amount => monthlyFee(registration.country, Number(amount));
  const shown = (rows || []).filter(row => (!plan || row.plan === plan) && (!staff || row.staff === staff) && (!channel || row.channel === channel));
  const gross = shown.reduce((sum, row) => sum + Number(row.gross), 0);
  const orders = shown.reduce((sum, row) => sum + Number(row.orders), 0);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setError('');
    setRows(null);
    managementRequest({ router: registration.id, ...dateRange }, null, controller.signal)
      .then(result => { if (!controller.signal.aborted) setRows(result.rows); })
      .catch(problem => { if (!controller.signal.aborted) setError(problem.message); });
    return () => controller.abort();
  }, [active, registration.id, dateRange]);

  async function exportReport() {
    try {
      const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
      const doc = new jsPDF();
      const currency = registration.country === 'NE' ? 'XOF' : 'NGN';
      doc.text('African Network voucher sales', 14, 16);
      doc.setFontSize(10);
      doc.text(`${dateRange.start} to ${dateRange.end} | ${orders} vouchers | ${gross} ${currency}`, 14, 23);
      autoTable(doc, { startY: 28, head: [['Sale date','Offer','Voucher issuer','Channel','Vouchers',`Gross (${currency})`]], body: shown.map(row => [row.day,row.plan,row.staff,row.channel === 'offline' ? 'Offline' : 'Public market',row.orders,row.gross]) });
      doc.save(`african-network-sales-${dateRange.start}.pdf`);
    } catch { setError('Could not create the sales PDF.'); }
  }

  function chooseRange(from, to = daysAgo(0)) {
    setStart(from);
    setEnd(to);
    setPlan('');
    setStaff('');
    setChannel('');
    setDateRange({ start:from,end:to });
  }

  return <section className="an-card an-form-card" aria-labelledby="owner-report-title">
    <div><h2 id="owner-report-title">Voucher sales report</h2><p>Public-market payments and recorded cash, bank, or mobile-transfer sales by date, offer, and voucher issuer. Older and imported stock may be unassigned.</p></div>
    <div className="an-actions" aria-label="Quick sales report date ranges">
      <button type="button" className="an-button an-button-secondary" onClick={() => chooseRange(daysAgo(0))}>Today</button>
      <button type="button" className="an-button an-button-secondary" onClick={() => chooseRange(`${daysAgo(0).slice(0,7)}-01`)}>This month</button>
      <button type="button" className="an-button an-button-secondary" onClick={() => chooseRange(daysAgo(6))}>7 days</button>
      <button type="button" className="an-button an-button-secondary" onClick={() => chooseRange(daysAgo(29))}>30 days</button>
    </div>
    <form className="an-form-card" onSubmit={event => { event.preventDefault(); setPlan(''); setStaff(''); setChannel(''); setDateRange({ start,end }); }}>
      <div className="an-grid an-grid-two"><label>Start date<input type="date" required value={start} onChange={event => setStart(event.target.value)} /></label><label>End date<input type="date" required value={end} onChange={event => setEnd(event.target.value)} /></label></div>
      <div><button className="an-button an-button-secondary">Apply date range</button></div>
    </form>
    {error && <p role="alert" className="an-form-error">{error}</p>}
    {rows && <>
      <div className="an-grid an-grid-two"><label>Offer<select value={plan} onChange={event => setPlan(event.target.value)}><option value="">All offers</option>{[...new Set(rows.map(row => row.plan))].map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Voucher issuer<select value={staff} onChange={event => setStaff(event.target.value)}><option value="">All issuers</option>{[...new Set(rows.map(row => row.staff))].map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Sales channel<select value={channel} onChange={event => setChannel(event.target.value)}><option value="">All channels</option><option value="public_market">Public market</option><option value="offline">Offline sales</option></select></label></div>
      <div className="an-checkout-total"><strong>{format(gross)}</strong><span>{orders} vouchers sold</span></div>
      {shown.length ? <><div><button type="button" className="an-button an-button-primary" onClick={exportReport}>Download sales PDF</button></div>
        <div className="an-operator-report">{shown.map(row => <div key={`${row.day}:${row.plan}:${row.staff}:${row.channel}`} className="an-owner-payment"><div><strong>{row.plan}</strong><p>{row.day} · {row.staff} · {row.channel === 'offline' ? 'Offline' : 'Public market'}</p></div><div><strong>{format(row.gross)}</strong><p>{row.orders} vouchers sold</p></div></div>)}</div></> : <p>No sales in this selection.</p>}
    </>}
  </section>;
}

export function OperatorStaff({ registration, active }) {
  const [members, setMembers] = useState(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('seller');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const params = { type:'staff', router:registration.id };

  useEffect(() => {
    if (!active) return;
    const stop = new AbortController();
    managementRequest({ type:'staff', router:registration.id }, null, stop.signal).then(result => { if (!stop.signal.aborted) setMembers(result.staff); })
      .catch(problem => { if (!stop.signal.aborted) setError(problem.message); });
    return () => stop.abort();
  }, [active, registration.id]);

  async function saveMember(address, permission) {
    setBusy(true);
    setError('');
    try {
      await managementRequest(params, { router: registration.id, email: address, role: permission });
      setMembers((await managementRequest(params)).staff);
      setEmail('');
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  return <section className="an-card an-form-card" id="router-staff">
    <div><h2>Router staff</h2><p>Use the email of an existing verified African Network account. Staff will see this router in their dashboard.</p></div>
    <form className="an-form-card" onSubmit={event => { event.preventDefault(); saveMember(email,role); }}>
      <div className="an-grid an-grid-two"><label>Staff email<input type="email" value={email} required maxLength={254} onChange={event => setEmail(event.target.value)} /></label>
        <label>Permission<select value={role} onChange={event => setRole(event.target.value)}><option value="seller">Seller</option><option value="viewer">Report viewer</option></select></label></div>
      <p>Sellers create and print vouchers and view reports. Viewers can see voucher activity and reports. Billing, market settings, and revocation stay with the owner.</p>
      <div><button className="an-button an-button-primary" disabled={busy}>Save staff access</button></div>
    </form>
    {error && <p role="alert" className="an-form-error">{error}</p>}
    {members?.map(member => <div className="an-owner-payment" key={member.email}><div><strong>{member.email}</strong><p>{member.role === 'seller' ? 'Seller' : 'Report viewer'}</p></div>
      <button type="button" className="an-button an-button-secondary" disabled={busy} onClick={() => { if (window.confirm(`Remove access for ${member.email}?`)) saveMember(member.email,'remove'); }}>Remove access</button></div>)}
  </section>;
}
