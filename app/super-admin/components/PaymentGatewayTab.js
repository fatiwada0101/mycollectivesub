'use client';

import { useEffect, useState } from 'react';

export default function PaymentGatewayTab({
  adminHeaders,
  activeGateway,
  setActiveGateway,
  saveActiveGateway,
  flutterwaveForm,
  setFlutterwaveForm,
  saveFlutterwave,
  monnifyForm,
  setMonnifyForm,
  saveMonnify,
  webhookCopied,
  setWebhookCopied,
  showToast,
}) {
  const [billstack, setBillstack] = useState(null);
  const [billstackEnabled, setBillstackEnabled] = useState(false);
  const [billstackSaving, setBillstackSaving] = useState(false);
  const [billstackError, setBillstackError] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('/api/webhook/billstack');

  useEffect(() => {
    const abort = new AbortController();
    setWebhookUrl(`${window.location.origin}/api/webhook/billstack`);
    fetch('/api/super-admin/billstack', { headers: adminHeaders(), signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error('Could not load BillStack settings.');
      const settings = await response.json();
      if (abort.signal.aborted) return;
      setBillstack(settings);
      setBillstackEnabled(settings.enabled);
      setBillstackError('');
    }).catch(error => { if (!abort.signal.aborted) setBillstackError(error.message); });
    return () => abort.abort();
  }, [adminHeaders]);

  async function saveBillstack() {
    setBillstackSaving(true);
    setBillstackError('');
    try {
      const response = await fetch('/api/super-admin/billstack', {
        method: 'POST', headers: adminHeaders(), body: JSON.stringify({ enabled: billstackEnabled }),
      });
      const settings = await response.json();
      if (!response.ok) throw new Error(settings.error || 'Could not save BillStack settings.');
      setBillstack(settings);
      setBillstackEnabled(settings.enabled);
      showToast(`BillStack checkout ${settings.enabled ? 'enabled' : 'disabled'}.`);
    } catch (error) { setBillstackError(error.message); }
    finally { setBillstackSaving(false); }
  }

  return (
    <div className="sa-tab-body">

      {/* ═══ ACTIVE GATEWAY SELECTOR ═══ */}
      <div className="sa-glass-card">
        <div className="sa-card-header">
          <div>
            <h3 className="sa-card-title">Active Payment Gateway</h3>
            <p className="sa-card-sub">Select the primary payment gateway for customer transactions</p>
          </div>
          <span className="sa-badge sa-badge-green">Active</span>
        </div>

        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '8px' }}>
          {/* Flutterwave Option */}
          <div
            onClick={() => setActiveGateway('flutterwave')}
            style={{
              flex: '1 1 200px',
              padding: '18px 16px',
              borderRadius: '16px',
              border: `2px solid ${activeGateway === 'flutterwave' ? '#F5A623' : 'rgba(255,255,255,0.06)'}`,
              background: activeGateway === 'flutterwave' ? 'rgba(245, 166, 35, 0.08)' : 'rgba(255,255,255,0.02)',
              cursor: 'pointer',
              transition: 'all 0.2s ease',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: '28px', marginBottom: '8px' }}>🦋</div>
            <div style={{ fontWeight: 800, fontSize: '15px', color: activeGateway === 'flutterwave' ? '#F5A623' : 'inherit' }}>
              Flutterwave
            </div>
            <div style={{ fontSize: '11px', opacity: 0.6, marginTop: '4px' }}>
              Card, Bank Transfer, USSD
            </div>
            {activeGateway === 'flutterwave' && (
              <div style={{
                marginTop: '8px', fontSize: '11px', fontWeight: 700,
                color: '#F5A623', background: 'rgba(245, 166, 35, 0.12)',
                padding: '4px 10px', borderRadius: '8px', display: 'inline-block',
              }}>✓ Active</div>
            )}
          </div>

          {/* Monnify Option */}
          <div
            onClick={() => setActiveGateway('monnify')}
            style={{
              flex: '1 1 200px',
              padding: '18px 16px',
              borderRadius: '16px',
              border: `2px solid ${activeGateway === 'monnify' ? '#0066F5' : 'rgba(255,255,255,0.06)'}`,
              background: activeGateway === 'monnify' ? 'rgba(0, 102, 245, 0.08)' : 'rgba(255,255,255,0.02)',
              cursor: 'pointer',
              transition: 'all 0.2s ease',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: '28px', marginBottom: '8px' }}>🏦</div>
            <div style={{ fontWeight: 800, fontSize: '15px', color: activeGateway === 'monnify' ? '#0066F5' : 'inherit' }}>
              Monnify
            </div>
            <div style={{ fontSize: '11px', opacity: 0.6, marginTop: '4px' }}>
              Bank Transfer, Card, USSD, Phone
            </div>
            {activeGateway === 'monnify' && (
              <div style={{
                marginTop: '8px', fontSize: '11px', fontWeight: 700,
                color: '#0066F5', background: 'rgba(0, 102, 245, 0.12)',
                padding: '4px 10px', borderRadius: '8px', display: 'inline-block',
              }}>✓ Active</div>
            )}
          </div>
        </div>

        <div style={{ marginTop: 16 }}>
          <button className="sa-btn-primary" onClick={saveActiveGateway}>
            Save Active Gateway
          </button>
        </div>
      </div>

      <section className="sa-glass-card" style={{ marginTop: 24 }} aria-labelledby="sa-billstack-title">
        <div className="sa-card-header">
          <div>
            <h3 id="sa-billstack-title" className="sa-card-title">BillStack Integration</h3>
            <p className="sa-card-sub">Bank transfers for Nigerian voucher purchases in the public market</p>
          </div>
          {billstack && <span className={`sa-badge ${billstack.enabled ? 'sa-badge-green' : 'sa-badge-purple'}`}>
            {billstack.enabled ? 'Enabled' : 'Disabled'}
          </span>}
        </div>
        {billstackError && <p role="alert" className="an-form-error">{billstackError}</p>}
        {!billstack && !billstackError && <p role="status" className="sa-card-sub">Loading BillStack settings…</p>}
        {billstack && <>
          <p className="sa-card-sub">{billstack.configured ? `Server credentials configured · Bank ${billstack.bank}` : 'Configure the BillStack secret and supported bank in the server environment.'}</p>
          <label className="an-checkbox" style={{ marginTop: 12 }}>
            <input type="checkbox" checked={billstackEnabled} onChange={event => setBillstackEnabled(event.target.checked)} disabled={!billstack.configured || billstackSaving} />
            <span>Enable BillStack for Nigerian voucher checkout</span>
          </label>
          <button type="button" className="sa-btn-primary" style={{ marginTop: 12 }} disabled={!billstack.configured || billstackSaving || billstackEnabled === billstack.enabled} onClick={saveBillstack}>Save BillStack settings</button>
        </>}
        <div style={{ marginTop: 16 }}>
          <div className="sa-card-sub">Webhook URL for BillStack → Developer → Webhooks</div>
          <div className="sa-webhook-url-box">
            <code>{webhookUrl}</code>
            <button type="button" className="sa-webhook-copy-btn" onClick={async () => {
              try { await navigator.clipboard.writeText(webhookUrl); showToast('BillStack webhook URL copied.'); }
              catch { showToast('Copy the BillStack webhook URL from the field.'); }
            }}>Copy</button>
          </div>
        </div>
      </section>

      {/* ═══ FLUTTERWAVE CONFIGURATION ═══ */}
      <div className="sa-glass-card" style={{ marginTop: 24 }}>
        <div className="sa-card-header">
          <div>
            <h3 className="sa-card-title">Flutterwave Integration</h3>
            <p className="sa-card-sub">Enable online card payments and webhook verification</p>
          </div>
          <span className="sa-badge sa-badge-purple">Payments</span>
        </div>

        <div className="sa-form-grid-3">
          <div className="sa-field-box">
            <label>Public Key *</label>
            <input
              value={flutterwaveForm.public_key}
              onChange={e => setFlutterwaveForm({ ...flutterwaveForm, public_key: e.target.value })}
              placeholder="FLWPUBK_TEST-xxx"
            />
          </div>
          <div className="sa-field-box">
            <label>Secret Key *</label>
            <input
              type="password"
              value={flutterwaveForm.secret_key}
              onChange={e => setFlutterwaveForm({ ...flutterwaveForm, secret_key: e.target.value })}
              placeholder="FLWSECK_TEST-xxx"
            />
          </div>
          <div className="sa-field-box">
            <label>Webhook Secret Hash</label>
            <input
              value={flutterwaveForm.webhook_secret}
              onChange={e => setFlutterwaveForm({ ...flutterwaveForm, webhook_secret: e.target.value })}
              placeholder="Your webhook verification hash"
            />
          </div>
        </div>

        <div className="sa-ssl-check-row" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '12px' }}>
          <label className="sa-checkbox-label">
            <input
              type="checkbox"
              checked={!!flutterwaveForm.enabled}
              onChange={e => setFlutterwaveForm({ ...flutterwaveForm, enabled: e.target.checked })}
            />
            <span>Enable Live Flutterwave Checkout</span>
          </label>

          <label className="sa-checkbox-label">
            <input
              type="checkbox"
              checked={!!flutterwaveForm.pass_fee_to_customer}
              onChange={e => setFlutterwaveForm({
                ...flutterwaveForm,
                pass_fee_to_customer: e.target.checked,
                fee_percent: flutterwaveForm.fee_percent ?? 2.15,
              })}
            />
            <span>Pass Flutterwave processing fee to customer (auto-add ~2.15% fee at checkout so you receive full plan/deposit amount)</span>
          </label>

          {flutterwaveForm.pass_fee_to_customer ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', padding: '10px 14px', borderRadius: '12px', background: 'rgba(23, 107, 80, 0.08)', border: '1px solid rgba(23, 107, 80, 0.25)', fontSize: '12px' }}>
              <span style={{ fontWeight: 700 }}>Gateway Fee % (incl. 7.5% VAT):</span>
              <input
                type="number"
                min="0"
                max="10"
                step="0.05"
                value={flutterwaveForm.fee_percent ?? 2.15}
                onChange={e => setFlutterwaveForm({ ...flutterwaveForm, fee_percent: parseFloat(e.target.value) || 0 })}
                style={{ width: '90px', padding: '6px 10px', borderRadius: '8px', border: '1px solid rgba(23, 107, 80,0.35)', fontWeight: 700 }}
              />
              <span style={{ opacity: 0.8 }}>
                Example: ₦100 plan → customer pays ₦{100 + Math.min(Math.ceil(100 / (1 - Math.min(10, Math.max(0, Number(flutterwaveForm.fee_percent ?? 2.15))) / 100)) - 100, 2150)} and receives full ₦100 pass/wallet credit.
              </span>
            </div>
          ) : (
            <div style={{ padding: '10px 14px', borderRadius: '12px', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', fontSize: '12px', opacity: 0.9 }}>
              ✓ <strong>Merchant absorbs fee (default):</strong> Guests and logged-in users pay the exact plan or deposit price (e.g. ₦100) and always receive their full voucher or full ₦100 wallet credit even after Flutterwave deducts its ~₦2.15–₦3 fee.
            </div>
          )}
        </div>

        <div style={{ marginTop: 20 }}>
          <button className="sa-btn-primary" onClick={saveFlutterwave}>Save Flutterwave Configuration</button>
        </div>
      </div>

      {/* ═══ MONNIFY CONFIGURATION ═══ */}
      <div className="sa-glass-card" style={{ marginTop: 24 }}>
        <div className="sa-card-header">
          <div>
            <h3 className="sa-card-title">Monnify Integration</h3>
            <p className="sa-card-sub">Accept bank transfers, card, USSD and phone payments via Monnify</p>
          </div>
          <span className="sa-badge sa-badge-blue" style={{ background: 'rgba(0, 102, 245, 0.15)', color: '#0066F5' }}>Monnify</span>
        </div>

        <div className="sa-form-grid-3">
          <div className="sa-field-box">
            <label>API Key *</label>
            <input
              value={monnifyForm.api_key}
              onChange={e => setMonnifyForm({ ...monnifyForm, api_key: e.target.value })}
              placeholder="MK_TEST_xxx or MK_PROD_xxx"
            />
          </div>
          <div className="sa-field-box">
            <label>Secret Key *</label>
            <input
              type="password"
              value={monnifyForm.secret_key}
              onChange={e => setMonnifyForm({ ...monnifyForm, secret_key: e.target.value })}
              placeholder="Your Monnify secret key"
            />
          </div>
          <div className="sa-field-box">
            <label>Contract Code *</label>
            <input
              value={monnifyForm.contract_code}
              onChange={e => setMonnifyForm({ ...monnifyForm, contract_code: e.target.value })}
              placeholder="e.g. 626609763141"
            />
          </div>
        </div>

        <div className="sa-form-grid-3" style={{ marginTop: 12 }}>
          <div className="sa-field-box">
            <label>Client Secret (required for live webhooks)</label>
            <input
              type="password"
              value={monnifyForm.client_secret}
              onChange={e => setMonnifyForm({ ...monnifyForm, client_secret: e.target.value })}
              placeholder="Used to verify webhook HMAC-SHA512 signature"
            />
          </div>
        </div>

        <div className="sa-ssl-check-row" style={{ gap: '16px', flexWrap: 'wrap' }}>
          <label className="sa-checkbox-label">
            <input
              type="checkbox"
              checked={monnifyForm.enabled}
              onChange={e => setMonnifyForm({ ...monnifyForm, enabled: e.target.checked })}
            />
            <span>Enable Monnify Checkout</span>
          </label>
          <label className="sa-checkbox-label">
            <input
              type="checkbox"
              checked={monnifyForm.is_test}
              onChange={e => setMonnifyForm({ ...monnifyForm, is_test: e.target.checked })}
            />
            <span>Sandbox/Test Mode</span>
          </label>
        </div>

        <div style={{ marginTop: 20 }}>
          <button className="sa-btn-primary" onClick={saveMonnify}>Save Monnify Configuration</button>
        </div>
      </div>

      {/* ═══ WEBHOOK URLS ═══ */}
      <div className="sa-glass-card" style={{ marginTop: 24 }}>
        <div className="sa-card-header">
          <div>
            <h3 className="sa-card-title">Webhook Configuration</h3>
            <p className="sa-card-sub">Set these URLs in your payment provider dashboard</p>
          </div>
        </div>

        {/* Flutterwave Webhook */}
        <div style={{ marginBottom: '16px' }}>
          <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '6px', color: '#F5A623' }}>Flutterwave Webhook URL</div>
          <div className="sa-webhook-url-box">
            <code>{typeof window !== 'undefined' ? `${window.location.origin}/api/webhook/flutterwave` : '/api/webhook/flutterwave'}</code>
            <button className="sa-webhook-copy-btn" onClick={() => {
              if (typeof window !== 'undefined') {
                navigator.clipboard.writeText(`${window.location.origin}/api/webhook/flutterwave`);
                setWebhookCopied('flw');
                showToast('Flutterwave webhook URL copied!');
                setTimeout(() => setWebhookCopied(false), 2000);
              }
            }}>{webhookCopied === 'flw' ? '✓ Copied' : '📋 Copy'}</button>
          </div>
          <div className="sa-card-sub" style={{ padding: '0 4px', marginTop: 4, fontSize: '11px' }}>
            Paste in Flutterwave Dashboard → Settings → Webhooks
          </div>
        </div>

        {/* Monnify Webhook */}
        <div>
          <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '6px', color: '#0066F5' }}>Monnify Webhook URL (Transaction Completion)</div>
          <div className="sa-webhook-url-box">
            <code>{typeof window !== 'undefined' ? `${window.location.origin}/api/webhook/monnify` : '/api/webhook/monnify'}</code>
            <button className="sa-webhook-copy-btn" onClick={() => {
              if (typeof window !== 'undefined') {
                navigator.clipboard.writeText(`${window.location.origin}/api/webhook/monnify`);
                setWebhookCopied('mnf');
                showToast('Monnify webhook URL copied!');
                setTimeout(() => setWebhookCopied(false), 2000);
              }
            }}>{webhookCopied === 'mnf' ? '✓ Copied' : '📋 Copy'}</button>
          </div>
          <div className="sa-card-sub" style={{ padding: '0 4px', marginTop: 4, fontSize: '11px' }}>
            Paste in Monnify Dashboard → Developer → Webhook URLs → Transaction Completion. Whitelist IP: <strong>35.242.133.146</strong>
          </div>
        </div>
      </div>
    </div>
  );
}
