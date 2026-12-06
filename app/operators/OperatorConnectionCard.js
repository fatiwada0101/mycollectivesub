'use client';

import { useState } from 'react';
import { NetworkIcon } from '../components/Icons';
import { haptic } from '../../lib/haptics';

export default function OperatorConnectionCard({ registration, online, prepaid, prepare, refresh }) {
  const [script, setScript] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const selfService = registration.router?.onboarding_status === 'operator_polling';
  const canPrepare = (!registration.verified_at && prepaid) || selfService;
  const needsUpdate = selfService && online && !registration.voucher_tools_at;

  async function createSetup(voucherSync = true) {
    haptic();
    setBusy(true);
    setError('');
    setMessage('');
    try { setScript((await prepare(voucherSync)).script); }
    catch (problem) { haptic('error'); setError(problem.message); }
    finally { setBusy(false); }
  }

  return <section className="an-card an-form-card" id="connection" aria-labelledby="owner-connection-title">
    <div className="an-card-heading an-owner-section-heading">
      <span className="an-icon-tile"><NetworkIcon size={21} /></span>
      <div><h2 id="owner-connection-title">Router connection</h2><p>{registration.details.routerName}</p></div>
      <span className={`an-owner-status${online ? ' an-owner-status-good' : ''}`}>{online ? 'Online' : registration.verified_at ? 'Offline' : registration.connectionPrepared ? 'Waiting for router' : 'Not connected'}</span>
    </div>
    {registration.router?.last_seen_at && <p>Last seen {new Date(registration.router.last_seen_at).toLocaleString()}.</p>}
    {!registration.verified_at && !prepaid && <div className="an-note"><div><strong>Confirm your subscription payment first</strong><p>Once Billing shows your payment is confirmed, return here to get your setup command.</p><a className="an-text-link" href="#subscription">Open billing</a></div></div>}
    <details className="an-router-guide" open={canPrepare && !registration.verified_at ? true : undefined}>
      <summary>Setup guide</summary>
      <ol className="an-owner-setup-steps">
        <li><strong>Get your router ready.</strong> Connect your computer to the MikroTik and sign in through WinBox. If the router is new, first set up internet access and a HotSpot. <a className="an-text-link" href="https://manual.mikrotik.com/docs/getting-started/first-time-configuration/" target="_blank" rel="noreferrer">MikroTik first-time setup</a></li>
        <li><strong>Paste one command.</strong> In WinBox, choose <strong>New Terminal</strong>. Click <strong>Connect this router</strong> here, copy the private command, paste it in the terminal, and press Enter.</li>
        <li><strong>Wait for Online.</strong> Return here and check the status. Open <strong>Vouchers</strong> when the router is online and voucher sync is ready.</li>
      </ol>
      <p>Voucher sync requires RouterOS 7.16 or later and an enabled HotSpot. If HTTPS fails, check the router’s internet connection, clock, and trusted certificates.</p>
    </details>
    {canPrepare && <>
      {!script && (!online || needsUpdate) && <p>{needsUpdate ? 'Run the updated setup command once to enable usage reports, elapsed plans, and voucher management.' : 'Connect from WinBox to check the connection and sync voucher batches. Your existing hotspot and firewall settings stay in place.'}</p>}
      <div className="an-actions">
        {!script && (!online || needsUpdate) && <button type="button" className="an-button an-button-primary" disabled={busy} onClick={() => createSetup()}>{busy ? 'Preparing setup…' : needsUpdate ? 'Enable voucher sync' : registration.connectionPrepared ? 'Generate new setup command' : 'Connect this router'}</button>}
        <button type="button" className="an-button an-button-secondary" onClick={refresh}>Check connection</button>
      </div>
      {!script && !registration.verified_at && <details><summary>Using an older RouterOS 7 release?</summary><p>Connect now for online status. Upgrade to RouterOS 7.16 or later when you’re ready to sync vouchers.</p><button type="button" className="an-button an-button-secondary" disabled={busy} onClick={() => createSetup(false)}>Connect for status only</button></details>}
      {script && <div className="an-form-card">
        <button type="button" className="an-button an-button-primary" onClick={async () => {
          try { await navigator.clipboard.writeText(script); haptic('success'); setMessage('Copied. Paste it into New Terminal in WinBox and press Enter.'); }
          catch { setMessage('Select and copy the command below.'); }
        }}>Copy setup command</button>
        <pre tabIndex={0} className="an-owner-script" aria-label="Private MikroTik setup command">{script}</pre>
        <p className="an-note">Keep this setup command private.</p>
      </div>}
    </>}
    {message && <p role="status">{message}</p>}
    {error && <p className="an-form-error" role="alert">{error}</p>}
  </section>;
}
