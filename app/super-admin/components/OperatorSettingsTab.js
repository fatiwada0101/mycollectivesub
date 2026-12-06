'use client';

import { useEffect, useState } from 'react';
import { monthlyFee, operatorBilling } from '../../components/operatorRegistration';

export default function OperatorSettingsTab({ navigate, adminHeaders, routers }) {
  const [registrations, setRegistrations] = useState([]);
  const [selectedRouters, setSelectedRouters] = useState({});
  const [page, setPage] = useState(0);
  const [country, setCountry] = useState('');
  const [status, setStatus] = useState('');
  const [count, setCount] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setLoading(true);
    const params = new URLSearchParams({ page: String(page), country, status });
    fetch(`/api/super-admin/operators?${params}`, { headers: adminHeaders(), signal: controller.signal })
      .then(async response => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not load registrations.');
        if (controller.signal.aborted) return;
        setRegistrations(result.registrations);
        setCount(result.count);
      }).catch(problem => { if (!controller.signal.aborted) { setError(problem.message); setRegistrations([]); setCount(0); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [adminHeaders, country, page, refresh, status]);

  async function apply(action, id, routerId) {
    if (busy || loading) return;
    if (action === 'approve-transfer' && !window.confirm('Confirm that the provider statement matches this transfer and amount?')) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/super-admin/operators', { method: 'POST', headers: adminHeaders(),
        body: JSON.stringify({ action, id, routerId }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save the change.');
      setNotice(action === 'verify-router' ? 'Router verified.' : action === 'approve-transfer' ? 'Transfer confirmed.' : 'Transfer declined.');
      setRefresh(value => value + 1);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="an-admin-operator">
      <section className="an-card an-form-card an-admin-rates">
        <div><p className="an-eyebrow">Billing</p><h2>Regional payments</h2></div>
        <div className="an-grid an-grid-two">
          <div className="an-recipient"><strong>Nigeria · BillStack bank transfer</strong><b>{monthlyFee('NG')} / 30 days</b><span>Automatic payment confirmation</span></div>
          <div className="an-recipient"><strong>Niger · Manual review</strong><b>{monthlyFee('NE')} / 30 days</b>
            {operatorBilling.NE.recipients.map(recipient => <span key={recipient.method}>{recipient.method} · {recipient.number} · {recipient.name}</span>)}
          </div>
        </div>
      </section>
      <section className="an-card an-form-card">
        <div className="an-admin-queue-heading"><h2>Operator registrations</h2>{!loading && !error && <span className="an-tag">{count} total</span>}</div>
        <p>Owners can connect from their dashboard. To link a staff-managed device, compare its identity with the registration in Locations &amp; Fleet.</p>
        <div className="an-actions">
          <button type="button" className="an-button an-button-secondary" onClick={() => navigate('locations')}>Open Locations &amp; Fleet</button>
          <button type="button" className="an-button an-button-secondary" onClick={() => setRefresh(value => value + 1)}>Refresh registrations</button>
        </div>
        <div className="an-grid an-grid-two an-admin-filters">
          <label>Country<select aria-label="Country" value={country} onChange={event => { setCountry(event.target.value); setPage(0); }}>
            <option value="">All countries</option><option value="NG">Nigeria</option><option value="NE">Niger</option>
          </select></label>
          <label>Device status<select aria-label="Device status" value={status} onChange={event => { setStatus(event.target.value); setPage(0); }}>
            <option value="">All devices</option><option value="unverified">Awaiting verification</option><option value="verified">Verified</option>
          </select></label>
        </div>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert" className="an-form-error">{error}</p>}
        {loading && <p role="status" className="an-empty">Loading operator registrations…</p>}
        {!loading && !error && !registrations.length && <p className="an-empty">No registrations on this page.</p>}
        {!loading && registrations.map(registration => {
          const pending = registration.operator_payments?.find(payment => payment.status === 'pending');
          const latestPaid = registration.operator_payments?.filter(payment => payment.status === 'paid')
            .sort((first, second) => Date.parse(second.settled_at) - Date.parse(first.settled_at))[0];
          const linkedRouter = routers.find(router => router.id === registration.router_id);
          const paid = Date.parse(registration.paid_until) > Date.now();
          const prepaid = !registration.verified_at && Boolean(latestPaid);
          const subscriptionStatus = paid ? 'Subscription active' : registration.paid_until ? 'Subscription expired' : 'Subscription unpaid';
          const statusLabel = prepaid ? 'Paid · awaiting router setup'
            : ['mynita','amanata'].includes(pending?.method) ? 'Transfer to review'
              : pending?.provider_failed_at ? 'Payment attempt failed'
                : pending ? 'Payment pending' : subscriptionStatus;
          return (
            <article className="an-card an-form-card an-admin-registration" key={registration.id}>
              <header className="an-admin-queue-heading">
                <div><h3>{registration.details.businessName} · {registration.details.routerName}</h3>
                  <p>{registration.details.email} · {registration.details.city}, {operatorBilling[registration.country].country}</p></div>
                <span className="an-tag">{statusLabel}</span>
              </header>
              <p>Submitted device {[registration.details.deviceAddress, registration.details.model].filter(Boolean).join(' ')}{registration.details.serial && ` · Serial ${registration.details.serial}`}</p>
              <p>{registration.opted_in ? 'Marketplace opt-in requested.' : 'Private operator.'} {registration.paid_until && `Paid until ${new Date(registration.paid_until).toLocaleDateString()}.`}</p>
              {registration.verified_at ? <p>Linked device <strong>{linkedRouter?.name || registration.details.routerName}</strong></p> : prepaid ? <>
                <label>Onboarded router
                  <select value={selectedRouters[registration.id] || ''} onChange={event => setSelectedRouters(current => ({ ...current, [registration.id]: event.target.value }))}>
                    <option value="">Select the matched device</option>
                    {routers.filter(router => router.status === 'online' && router.onboarding_status === 'active').map(router => <option key={router.id} value={router.id}>{router.name} {router.identity && `(${router.identity})`}</option>)}
                  </select>
                </label>
                <button type="button" className="an-button an-button-primary" disabled={busy || !selectedRouters[registration.id]}
                  onClick={() => apply('verify-router', registration.id, selectedRouters[registration.id])}>Link verified router</button>
              </> : <p>Router linking unlocks after the subscription payment is confirmed.</p>}
              {latestPaid && <p>Latest confirmed payment <strong>{monthlyFee(registration.country, latestPaid.amount)}</strong> · {latestPaid.reference} · {new Date(latestPaid.settled_at).toLocaleDateString()}</p>}
              {pending && (pending.method === 'billstack' || pending.method === 'flutterwave' ? <p>Awaiting {pending.method === 'billstack' ? 'BillStack' : 'Flutterwave'} confirmation for {pending.reference}.</p> : (
                <div className="an-manual-review">
                  <p>Verify {monthlyFee('NE', pending.amount)} in the {pending.method === 'mynita' ? 'MyNITA' : 'Amanata'} statement for reference <strong>{pending.transfer_reference}</strong>.</p>
                  <div className="an-actions">
                    <button type="button" className="an-button an-button-primary" disabled={busy} onClick={() => apply('approve-transfer', pending.id)}>Confirm transfer</button>
                    <button type="button" className="an-button an-button-secondary" disabled={busy} onClick={() => apply('reject-transfer', pending.id)}>Decline transfer</button>
                  </div>
                </div>
              ))}
              {registration.operator_payments?.flatMap(payment => (payment.operator_billstack_transfers || []).filter(transfer => transfer.disposition !== 'applied').map(transfer => (
                <p className="an-note" key={transfer.session_id}>Reconcile {monthlyFee('NG', transfer.amount_kobo / 100)} in BillStack for {payment.reference}. Session {transfer.session_id} · {transfer.disposition === 'amount_mismatch' ? 'Amount mismatch' : 'Extra payment'}.</p>
              )))}
            </article>
          );
        })}
        {(page > 0 || count > 25) && <div className="an-actions">
          <button type="button" className="an-button an-button-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous page</button>
          <button type="button" className="an-button an-button-secondary" disabled={(page + 1) * 25 >= count} onClick={() => setPage(page + 1)}>Next page</button>
        </div>}
      </section>
    </div>
  );
}
