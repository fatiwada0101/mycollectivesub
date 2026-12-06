'use client';

import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { createPaymentHeaders } from '../../lib/payment-client';
import { DownloadIcon, TicketIcon } from '../components/Icons';
import OperatorVoucherPrint from './OperatorVoucherPrint';

const presets = [
  { title: '1 hour', minutes: 60, megabytes: 0 },
  { title: '24 hours', minutes: 1440, megabytes: 0 },
  { title: '1 GB pass', minutes: 10080, megabytes: 1000 },
];
const failureMessages = {
  hotspot_required: 'Enable a Hotspot on this router, then retry this batch.',
  voucher_failed: 'RouterOS stopped while adding vouchers. Check the Hotspot configuration, then retry this batch.',
};

async function voucherRequest(id, body, signal, page = 0) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Sign in to manage vouchers.');
  const response = await fetch(`/api/operators/vouchers?router=${encodeURIComponent(id)}&page=${page}`, {
    signal, headers: createPaymentHeaders(session.access_token),
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Could not load vouchers.');
  return data;
}

function downloadCodes(batch) {
  const csv = ['username,password', ...batch.codes.map(code => `${code},${code}`)].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `african-network-vouchers-${batch.id.slice(0, 8)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function printCodes(batch) {
  const printWindow = window.open('', '_blank', 'popup');
  if (!printWindow) return false;
  printWindow.opener = null;
  const doc = printWindow.document;
  doc.title = 'African Network Wi-Fi vouchers';
  const style = doc.createElement('style');
  style.textContent = 'body{font:16px system-ui;margin:26px}main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}article{border:1px dashed #63786d;border-radius:8px;padding:12px;break-inside:avoid}p{margin:5px 0}strong{font-family:monospace}';
  doc.head.append(style);
  const heading = doc.createElement('h1');
  heading.textContent = batch.title;
  const grid = doc.createElement('main');
  batch.codes.forEach(code => {
    const ticket = doc.createElement('article');
    const name = doc.createElement('p');
    const details = doc.createElement('p');
    const value = doc.createElement('strong');
    name.textContent = 'African Network Wi-Fi pass';
    details.textContent = 'Username and password';
    value.textContent = code;
    ticket.append(name, details, value);
    grid.append(ticket);
  });
  doc.body.append(heading, grid);
  printWindow.print();
  return true;
}

export default function OperatorVouchers({ registration, active, onStageForMarket }) {
  const [fields, setFields] = useState({ ...presets[0], count: 5, mode: 'connected' });
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const [requestId, setRequestId] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState([]);
  const [saleAmount, setSaleAmount] = useState('');
  const [saleMethod, setSaleMethod] = useState('cash');
  const [saleReference, setSaleReference] = useState('');
  const [activationNotice, setActivationNotice] = useState('');
  const [desktopAlerts, setDesktopAlerts] = useState(false);
  const knownActivations = useRef(new Map());
  const id = registration.id;
  const ownsRouter = !registration.role || registration.role === 'owner';
  const canQueue = data?.role !== 'viewer' && Boolean(data?.syncAt) && Date.parse(registration.paid_until) > Date.now();
  const registrationType = registration.router?.onboarding_status;
  const saleReady = ticket => ticket.usage_status === 'unused' && !ticket.first_used_at && !ticket.sold_at
    && !ticket.requested_action && Date.now() - Date.parse(ticket.observed_at) <= 5 * 60 * 1000;
  const saleEligibleCodes = new Set((data?.batches || []).flatMap(batch => (batch.tickets || []).filter(saleReady).map(ticket => ticket.code)));
  const saleAmountIsValid = saleAmount.trim() !== '' && Number.isSafeInteger(Number(saleAmount)) && Number(saleAmount) >= 0 && Number(saleAmount) <= 1000000000;
  const canRecordSelectedSale = data?.role !== 'viewer' && selected.length > 0 && saleAmountIsValid && selected.every(code => saleEligibleCodes.has(code));

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const result = await voucherRequest(id, null, controller.signal, page);
        if (!controller.signal.aborted) setData(result);
      } catch (problem) {
        if (!controller.signal.aborted) setError(problem.message);
      }
    }
    refresh();
    const timer = setInterval(refresh, 12000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [id, active, revision, page]);

  useEffect(() => {
    if (!data) return;
    let count = 0;
    for (const batch of data.batches) for (const ticket of batch.tickets || []) {
      const key = `${batch.id}:${ticket.code}`;
      if (knownActivations.current.get(key) === false && ticket.first_used_at) count++;
      knownActivations.current.set(key, Boolean(ticket.first_used_at));
    }
    if (!count) return;
    const message = `${count} ${count === 1 ? 'voucher was' : 'vouchers were'} used for the first time.`;
    setActivationNotice(message);
    if (desktopAlerts && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification('Voucher activation', { body: message }); } catch {}
    }
  }, [data, desktopAlerts]);

  function update(fieldsToApply) {
    setFields(current => ({ ...current, ...fieldsToApply }));
    setRequestId('');
  }

  async function generate(event) {
    event.preventDefault();
    if (!canQueue || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    const batch = requestId || crypto.randomUUID();
    setRequestId(batch);
    try {
      await voucherRequest(id, { router: id, batch, title: fields.title, seconds: Number(fields.minutes) * 60, megabytes: Number(fields.megabytes), count: Number(fields.count), mode: fields.mode });
      setRequestId('');
      setPage(0);
      setNotice('Batch queued. The router will pick it up during its next sync.');
      setRevision(value => value + 1);
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  async function updateWorkspace(action, payload, message) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await voucherRequest(id, { router: id, action, ...payload });
      setNotice(message);
      setRevision(value => value + 1);
      if (['revoke','delete','record-sale'].includes(action)) setSelected([]);
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  async function retryBatch(batch) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await voucherRequest(id, { action: 'retry', router: id, batch });
      setNotice('Batch queued again.');
      setRevision(value => value + 1);
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  return <div className="an-workspace-form" id="vouchers">
    <section className="an-card an-form-card" aria-labelledby="generate-vouchers-title">
      <div className="an-card-heading"><span className="an-icon-tile"><TicketIcon size={21} /></span><div>
        <h2 id="generate-vouchers-title">Create Wi-Fi vouchers</h2><p>Choose a plan and send a batch to {registration.details.routerName}.</p>
      </div></div>
      {!registration.verified_at ? <p className="an-note">First, <a href="#connection">connect your router</a>.</p>
        : registrationType !== 'operator_polling' ? <p className="an-note">This router uses staff-managed setup. Use <a href="#voucher-tools">Sales</a> to list voucher codes already configured on it.</p>
          : !data ? <p role="status">Loading voucher tools…</p>
            : !data.syncAt ? <p className="an-note">Run the latest setup command under <a href="#connection">Router</a> to enable voucher sync.</p>
              : data.role === 'viewer' ? <p className="an-note">Your role allows viewing voucher activity and reports.</p>
                : !canQueue ? <p className="an-note">An active subscription is required to create batches.</p> :
                <form className="an-form-card" onSubmit={generate}>
                  <div className="an-actions" aria-label="Plan presets">{presets.map(plan => <button type="button" key={plan.title} className="an-button an-button-secondary" disabled={busy} onClick={() => update(plan)}>{plan.title}</button>)}</div>
                  {data.plans?.length > 0 && <details className="an-router-guide"><summary>Saved plans</summary>{data.plans.map(plan => <div className="an-owner-payment" key={plan.id}><span>{plan.title} · {plan.duration_seconds / 60} min · {plan.time_mode}</span><div className="an-actions">
                    <button type="button" className="an-button an-button-secondary" onClick={() => update({ title: plan.title, minutes: plan.duration_seconds / 60, megabytes: plan.data_bytes / 1000000, mode: plan.time_mode })}>Use plan</button>
                    {ownsRouter && <button type="button" className="an-button an-button-secondary" disabled={busy} onClick={() => updateWorkspace('remove-plan', { plan: plan.id }, 'Saved plan removed.')}>Remove</button>}
                  </div></div>)}</details>}
                  <div className="an-grid an-grid-two">
                    <label>Plan name<input value={fields.title} onChange={event => update({ title: event.target.value })} required maxLength={60} /></label>
                    <label>Time starts and runs<select value={fields.mode} onChange={event => update({ mode: event.target.value })}><option value="connected">While connected</option><option value="elapsed" disabled={!data.toolsAt && fields.mode !== 'elapsed'}>From first login, including offline time</option></select></label>
                    <label>Duration (minutes)<input value={fields.minutes} onChange={event => update({ minutes: event.target.value })} type="number" min="5" max="43200" required /></label>
                    <label>Data cap in MB (0 for unlimited)<input value={fields.megabytes} onChange={event => update({ megabytes: event.target.value })} type="number" min="0" max="1000000" required /></label>
                    <label>Number of vouchers<input value={fields.count} onChange={event => update({ count: event.target.value })} type="number" min="1" max="25" required /></label>
                  </div>
                  {!data.toolsAt && <p>Run the updated Router setup command to enable elapsed plans and voucher activity.</p>}
                  <div className="an-actions"><button className="an-button an-button-primary" disabled={busy || fields.mode === 'elapsed' && !data.toolsAt}>{busy ? 'Sending…' : 'Send batch to router'}</button>
                    {ownsRouter && <button type="button" className="an-button an-button-secondary" disabled={busy} onClick={() => updateWorkspace('save-plan', { title: fields.title, seconds: Number(fields.minutes) * 60, megabytes: Number(fields.megabytes), mode: fields.mode }, 'Plan saved.')}>Save as reusable plan</button>}</div>
                </form>}
      {notice && <p role="status" className="an-form-status">{notice}</p>}{error && <p role="alert" className="an-form-error">{error}</p>}
    </section>
    <section className="an-card an-form-card" aria-labelledby="voucher-batches-title">
      <div><h2 id="voucher-batches-title">Voucher batches</h2><p>Print, download, or add ready vouchers to your market stock. Keep online stock separate from vouchers you hand out.</p></div>
      {data?.toolsAt && <div className="an-actions">
        {!desktopAlerts && <button type="button" className="an-button an-button-secondary" onClick={async () => { if (typeof Notification !== 'undefined' && await Notification.requestPermission() === 'granted') setDesktopAlerts(true); else setActivationNotice('First-use alerts will appear here while this tab is open.'); }}>Enable first-use alerts</button>}
        {ownsRouter && ['revoke','delete'].map(action => <button type="button" key={action} className="an-button an-button-secondary" disabled={!selected.length || busy} onClick={() => {
          if (window.confirm(`${action === 'delete' ? 'Delete' : 'Revoke'} ${selected.length} voucher(s)? This removes their access and prevents new sales.`)) updateWorkspace(action, { codes: selected }, 'Change queued for the router.');
        }}>{action === 'delete' ? 'Delete' : 'Revoke'} selected</button>)}
      </div>}
      {activationNotice && <p role="status">{activationNotice}</p>}
      {data?.toolsAt && data.role !== 'viewer' && <section className="an-form-card" aria-label="Record an offline voucher sale">
        <h3>Record an offline sale</h3>
        <p>Select recently verified unused vouchers below. Recording a sale removes those codes from public-market stock and attributes the sale to your account.</p>
        <div className="an-grid an-grid-two">
          <label>Amount per voucher ({registration.country === 'NE' ? 'XOF' : 'NGN'})<input type="number" min="0" max="1000000000" step="1" value={saleAmount} onChange={event => setSaleAmount(event.target.value)} required /></label>
          <label>Payment method<select value={saleMethod} onChange={event => setSaleMethod(event.target.value)}><option value="cash">Cash</option><option value="transfer">Bank or mobile transfer</option><option value="other">Other</option></select></label>
          <label>Payment reference <span className="an-optional">optional</span><input value={saleReference} maxLength={80} onChange={event => setSaleReference(event.target.value)} /></label>
        </div>
        <button type="button" className="an-button an-button-primary" disabled={busy || !canRecordSelectedSale}
          onClick={() => updateWorkspace('record-sale', { codes:selected, amount:Number(saleAmount), method:saleMethod, reference:saleReference }, `${selected.length} offline voucher sale(s) recorded.`)}>
          Record {selected.length || ''} selected as sold
        </button>
      </section>}
      {data?.batches.length === 0 && <p>No voucher batches yet.</p>}
      {data?.batches.map(batch => <article className="an-owner-payment" key={batch.id}>
        <div><strong>{batch.title}</strong><p>{batch.count} vouchers · {batch.duration_seconds / 60} min {batch.time_mode === 'elapsed' ? 'from first login' : 'connected'} · {batch.data_bytes ? `${batch.data_bytes / 1000000} MB` : 'Unlimited data'}</p>
          {batch.status === 'failed' && <p>{failureMessages[batch.failure] || failureMessages.voucher_failed}</p>}
          <div className="an-actions">
            {batch.codes?.length > 0 && <>
              {canQueue && ownsRouter && <button type="button" className="an-button an-button-primary" onClick={() => onStageForMarket(batch)}>Add to market stock</button>}
              <button type="button" className="an-button an-button-secondary" onClick={() => downloadCodes(batch)}><DownloadIcon size={16} /> Download CSV</button>
              <button type="button" className="an-button an-button-secondary" onClick={() => { if (!printCodes(batch)) setNotice('Allow pop-ups to open the printable vouchers.'); }}>Print</button>
              <button type="button" className="an-button an-button-secondary" onClick={async () => {
                try { await navigator.clipboard.writeText(batch.codes.join('\n')); setNotice('Voucher codes copied.'); }
                catch { setNotice('Use Download CSV to retrieve the codes.'); }
              }}>Copy codes</button>
            </>}
            {canQueue && batch.status === 'failed' && <button type="button" className="an-button an-button-secondary" disabled={busy} onClick={() => retryBatch(batch.id)}>Retry sync</button>}
            {canQueue && batch.status !== 'queued' && <button type="button" className="an-button an-button-secondary" disabled={busy} onClick={() => {
              update({ title: batch.title, minutes: batch.duration_seconds / 60, megabytes: batch.data_bytes / 1000000, count: batch.count, mode: batch.time_mode || 'connected' });
              document.getElementById('generate-vouchers-title')?.scrollIntoView({ block: 'center' });
            }}>Use plan again</button>}
          </div>
          {batch.codes?.length > 0 && <OperatorVoucherPrint batch={batch} />}
          {batch.tickets?.length > 0 && <details className="an-router-guide"><summary>Voucher activity</summary>{batch.tickets.map(ticket => <div key={ticket.code} className="an-owner-payment">
            <div>{data.toolsAt && !ticket.sold_at && !ticket.requested_action && (ownsRouter && ticket.usage_status !== 'deleted' || data.role === 'seller' && saleReady(ticket)) ? <label className="an-checkbox"><input type="checkbox" aria-label={`Select ${ticket.code}`} checked={selected.includes(ticket.code)} disabled={!selected.includes(ticket.code) && selected.length >= 25} onChange={event => setSelected(previous => event.target.checked ? [...previous,ticket.code] : previous.filter(code => code !== ticket.code))} /> <strong>{ticket.code}</strong></label> : <strong>{ticket.code}</strong>}
              <p>{ticket.first_used_at ? `First used ${new Date(ticket.first_used_at).toLocaleString()}` : 'No first use recorded'} · {Math.floor(ticket.connected_seconds / 60)} connected min · {(ticket.bytes_used / 1000000).toFixed(1)} MB</p></div>
            <span className="an-owner-status">{ticket.sold_at ? `Sold offline · ${ticket.sale_amount} ${registration.country === 'NE' ? 'XOF' : 'NGN'} · ${ticket.sold_by_label}` : ticket.requested_action ? `${ticket.requested_action} queued` : ticket.usage_status === 'unseen' ? 'Awaiting status' : ticket.usage_status}</span>
          </div>)}</details>}
        </div><span className={`an-owner-status${batch.status === 'ready' ? ' an-owner-status-good' : ''}`}>{batch.status === 'ready' ? 'Ready' : batch.status === 'failed' ? 'Needs attention' : 'Queued'}</span>
      </article>)}
      {(page > 0 || data?.more) && <div className="an-actions"><button type="button" disabled={!page} className="an-button an-button-secondary" onClick={() => setPage(value => value - 1)}>Previous batches</button><button type="button" disabled={!data?.more} className="an-button an-button-secondary" onClick={() => setPage(value => value + 1)}>More batches</button></div>}
    </section>
  </div>;
}
