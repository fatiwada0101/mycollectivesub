'use client';

import { useState } from 'react';
import { ownerPortalConfig, ownerPortalHtml, privateRouterAddress } from '../../lib/operator-portal';
import { managementRequest } from './OperatorManagement';
import { downloadOperatorFile } from './OperatorVoucherPrint';

export default function OperatorRouterTools({ registration }) {
  const [settings, setSettings] = useState(() => registration.portal_config || {
    title: registration.details.businessName || registration.details.routerName,
    welcome: 'Enter your Wi-Fi voucher code to connect.', color: '#0e533e', market: false,
    address: privateRouterAddress(registration.details.deviceAddress),
  });
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const address = privateRouterAddress(settings.address);
  const config = ownerPortalConfig(settings);
  const update = (key, value) => setSettings(current => ({ ...current, [key]: value }));

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await managementRequest({}, { action:'save-portal', router:registration.id, config });
      setNotice('Router tools settings saved.');
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  async function copy(value) {
    try { await navigator.clipboard.writeText(value); setNotice('Copied.'); }
    catch { setNotice('Select and copy the text shown here.'); }
  }

  return <form className="an-card an-form-card" id="router-tools" onSubmit={save}>
    <div><h2>Captive portal editor</h2><p>Preview your Wi-Fi sign-in page and export it for this MikroTik.</p></div>
    <div className="an-grid an-grid-two"><div className="an-form-card">
      <label>Portal title<input value={settings.title} required maxLength={70} onChange={event => update('title',event.target.value)} /></label>
      <label>Welcome text<textarea value={settings.welcome} maxLength={180} onChange={event => update('welcome',event.target.value)} /></label>
      <label>Button color<input type="color" value={settings.color} onChange={event => update('color',event.target.value)} /></label>
      <label className="an-checkbox"><input type="checkbox" checked={settings.market} onChange={event => update('market',event.target.checked)} /><span>Include a link to the public voucher market</span></label>
    </div><div className="an-recipient an-portal-preview" aria-label="Captive portal preview"><h3>{settings.title}</h3><p>{settings.welcome}</p><p>Voucher code</p><span style={{ backgroundColor: settings.color, color:'#fff' }}>Connect to Wi-Fi</span>{settings.market && <p>Find a Wi-Fi voucher</p>}</div></div>
    <div className="an-actions"><button type="button" className="an-button an-button-secondary" disabled={!config} onClick={() => downloadOperatorFile(ownerPortalHtml(config),'login.html','text/html')}>Download login.html</button></div>
    <details className="an-router-guide"><summary>Publish the portal in WinBox</summary><ol className="an-owner-setup-steps"><li>Open <strong>Files</strong> and make a backup of the HotSpot folder used by your server profile.</li><li>Upload the new <strong>login.html</strong> into that folder. Keep the existing <strong>md5.js</strong> and other HotSpot files.</li><li>Connect to the hotspot as a guest and test login before distributing vouchers.</li></ol><p>If you show the voucher market link, allow your market domain in the HotSpot walled garden.</p><a className="an-text-link" href="https://manual.mikrotik.com/docs/authentication-authorization-accounting/hotspot-captive-portal/hotspot-customisation/" target="_blank" rel="noreferrer">MikroTik HotSpot customization guide</a></details>
    <div><h2>WinBox, WebFig, and SSH</h2><p>Connect to the router’s local network, or join your private VPN before connecting remotely.</p></div>
    <label>Private router or VPN IPv4 address<input value={settings.address} onChange={event => update('address',event.target.value)} placeholder="192.168.88.1" inputMode="decimal" maxLength={15} /></label>
    {address && <div className="an-form-card"><div className="an-actions">
      <button type="button" className="an-button an-button-secondary" onClick={() => copy(address)}>Copy address for WinBox</button>
      <a className="an-button an-button-secondary" href={`https://${address}/webfig/`} target="_blank" rel="noreferrer">Open WebFig</a>
      <button type="button" className="an-button an-button-secondary" onClick={() => copy(`ssh YOUR_ROUTER_USER@${address}`)}>Copy SSH command</button>
    </div><code>ssh YOUR_ROUTER_USER@{address}</code></div>}
    <a className="an-text-link" href="https://manual.mikrotik.com/docs/virtual-private-networks/wireguard/" target="_blank" rel="noreferrer">Set up a private WireGuard connection</a>
    <div><button className="an-button an-button-primary" disabled={busy || !config}>Save router settings</button></div>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert" className="an-form-error">{error}</p>}
  </form>;
}
