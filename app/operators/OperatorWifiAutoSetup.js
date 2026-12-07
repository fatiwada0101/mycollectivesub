'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import {
  applyOperatorConfigOverWifi,
  detectLocalWifiTransport,
  probeRouterOverWifi,
} from '../../lib/operator-local-wifi';
import {
  CheckIcon,
  CpuIcon,
  RefreshIcon,
  ShieldIcon,
  TicketIcon,
  WifiIcon,
} from '../components/Icons';
import { haptic } from '../../lib/haptics';

const COMMON_ROUTER_IPS = ['192.168.88.1', '192.168.0.1', '10.5.50.1'];
const TRIAL_PRESETS = ['3m', '5m', '10m', '15m', '30m', '1h'];

function trialMinutesValue(token) {
  const s = String(token || '').trim().toLowerCase();
  const m = /^(\d+)m$/.exec(s);
  if (m) return m[1];
  const h = /^(\d+)h$/.exec(s);
  if (h) return String(Number(h[1]) * 60);
  return /^\d+$/.test(s) ? s : '';
}

export default function OperatorWifiAutoSetup({
  locations = [],
  targetRouter = null,
  onClearTargetRouter = () => {},
  onSwitchToOneLine = () => {},
  onSuccess = async () => {},
  onOpenVouchers = () => {},
}) {
  const [transport, setTransport] = useState({
    available: false,
    isNativeApp: false,
    wifiConnected: false,
    gatewayIp: '192.168.88.1',
    detectedGateway: false,
    reachablePorts: [],
    transport: 'checking',
    label: 'Checking Wi-Fi…',
  });
  const [checkingBridge, setCheckingBridge] = useState(true);
  const ipEditedByUser = useRef(false);

  const [form, setForm] = useState({
    router_name: targetRouter?.name || '',
    local_ip: '192.168.88.1',
    local_username: 'admin',
    local_password: '',
    location_id: targetRouter?.location_id || '',
    dns_name: targetRouter?.dns_name || 'hotspot.africannetwork.net',
    dns_servers: '1.1.1.1,8.8.8.8',
    setup_preset: 'quick_ticket',
    enable_trial: false,
    trial_uptime: '3m',
    block_sharing: true,
  });
  const [showExtra, setShowExtra] = useState(false);
  const [showPcTip, setShowPcTip] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [showHardwareGuide, setShowHardwareGuide] = useState(false);

  const [probing, setProbing] = useState(false);
  const [detectedRouter, setDetectedRouter] = useState(null);
  const [applying, setApplying] = useState(false);
  const [steps, setSteps] = useState([]);
  const [appliedResult, setAppliedResult] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (targetRouter) {
      setForm((prev) => ({
        ...prev,
        router_name: targetRouter.name || prev.router_name,
        location_id: targetRouter.location_id || prev.location_id,
        dns_name: targetRouter.dns_name || prev.dns_name,
      }));
      setAppliedResult(null);
      setSteps([]);
      setError('');
    }
  }, [targetRouter]);

  const checkBridge = useCallback(async () => {
    setCheckingBridge(true);
    try {
      const info = await detectLocalWifiTransport();
      setTransport(info);
      if (info.detectedGateway && info.gatewayIp && !ipEditedByUser.current) {
        setForm((prev) => ({ ...prev, local_ip: info.gatewayIp }));
      }
    } finally {
      setCheckingBridge(false);
    }
  }, []);

  useEffect(() => {
    checkBridge();
    const retryTimer = setTimeout(checkBridge, 450);
    const onResume = () => {
      if (typeof document === 'undefined' || !document.hidden) checkBridge();
    };
    window.addEventListener('focus', onResume);
    window.addEventListener('online', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      clearTimeout(retryTimer);
      window.removeEventListener('focus', onResume);
      window.removeEventListener('online', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [checkBridge]);

  async function handleProbeRouter() {
    if (probing || applying) return;
    haptic();
    setProbing(true);
    setError('');
    setDetectedRouter(null);
    try {
      const info = await probeRouterOverWifi({
        localIp: form.local_ip,
        localUsername: form.local_username,
        localPassword: form.local_password,
      });
      setDetectedRouter(info);
      haptic('success');
      if (!form.router_name.trim() && info.identity) {
        setForm((prev) => ({ ...prev, router_name: info.identity }));
      }
    } catch (err) {
      haptic('error');
      setError(err.message || 'Could not reach MikroTik on local Wi-Fi.');
    } finally {
      setProbing(false);
    }
  }

  async function handleApplyConfig(event) {
    event.preventDefault();
    if (applying) return;

    haptic();
    setApplying(true);
    setError('');
    setSteps([]);
    setAppliedResult(null);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error('Sign in to your operator account first.');
      }

      const result = await applyOperatorConfigOverWifi({
        localIp: form.local_ip,
        localUsername: form.local_username || 'admin',
        localPassword: form.local_password || '',
        routerName: form.router_name.trim(),
        routerId: targetRouter?.id || null,
        locationId: form.location_id || null,
        dnsName: form.dns_name.trim() || 'hotspot.africannetwork.net',
        dnsServers: form.dns_servers.trim() || '1.1.1.1,8.8.8.8',
        setupPreset: form.setup_preset,
        enableTrial: Boolean(form.enable_trial),
        trialUptime: form.trial_uptime || '3m',
        blockSharing: form.block_sharing !== false,
        alreadyConfigured: form.setup_preset === 'existing',
        cloudUrl: window.location.origin,
        authToken: session.access_token,
        onStep: (ev) => {
          setSteps((prev) => {
            const idx = prev.findIndex((item) => item.step === ev.step);
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = ev;
              return copy;
            }
            return [...prev, ev];
          });
        },
      });

      haptic('success');
      setAppliedResult(result);
      await onSuccess(result);
    } catch (err) {
      haptic('error');
      setError(err.message || 'Could not connect router over Wi-Fi.');
    } finally {
      setApplying(false);
    }
  }

  const isReady = transport.available;
  const wifiConnected = transport.isNativeApp ? transport.wifiConnected : transport.available;
  const hasOpenPort = Array.isArray(transport.reachablePorts) && transport.reachablePorts.length > 0;

  return (
    <div className="mt-stack">
      {/* Compact Live Wi-Fi Status Strip */}
      <div className={`mt-wifi-strip${isReady && wifiConnected ? ' mt-wifi-strip-ok' : ''}`}>
        <div className="mt-wifi-strip-left">
          <span className={`mt-status-dot ${checkingBridge ? 'mt-dot-waiting' : isReady && wifiConnected ? 'mt-dot-online' : 'mt-dot-waiting'}`} />
          <div style={{ minWidth: 0 }}>
            <strong className="mt-wifi-strip-title">
              {checkingBridge
                ? 'Checking MikroTik Wi-Fi…'
                : transport.isNativeApp
                  ? (wifiConnected
                      ? `Wi-Fi Connected (${transport.gatewayIp})`
                      : 'Join MikroTik Wi-Fi first')
                  : isReady
                    ? 'PC Wi-Fi Bridge Ready'
                    : 'Wi-Fi Direct needs Android App or PC Bridge'}
            </strong>
            {!checkingBridge && (
              <span className="mt-wifi-strip-sub">
                {transport.isNativeApp
                  ? (wifiConnected
                      ? (hasOpenPort
                          ? `Router port ${transport.reachablePorts[0]} reachable — ready to link to Cloud VPS.`
                          : 'Keep Mobile Data on if router has no internet yet.')
                      : 'Connect phone to the MikroTik Wi-Fi, keep Mobile Data on, then tap Refresh.')
                  : isReady
                    ? 'Connected to your laptop Wi-Fi bridge (127.0.0.1:4782).'
                    : 'Use the Android App on your phone, or switch to 1-Line WinBox.'}
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="mt-icon-btn"
          title="Refresh Wi-Fi status"
          aria-label="Refresh Wi-Fi status"
          disabled={checkingBridge}
          onClick={checkBridge}
        >
          <RefreshIcon size={16} />
        </button>
      </div>

      {/* Browser-only fallback strip (NEVER shown inside Android App) */}
      {!checkingBridge && !transport.available && !transport.isNativeApp && (
        <div className="mt-browser-fallback">
          <div className="an-actions" style={{ gap: 8 }}>
            <button type="button" className="an-button an-button-primary" style={{ flex: 1 }} onClick={onSwitchToOneLine}>
              Use 1-Line WinBox Setup
            </button>
            <button
              type="button"
              className="an-button an-button-secondary"
              onClick={() => setShowPcTip((v) => !v)}
            >
              {showPcTip ? 'Hide PC guide' : 'Using a PC?'}
            </button>
          </div>
          {showPcTip && (
            <p style={{ margin: '10px 0 0', fontSize: '.8rem', color: 'var(--an-muted)', lineHeight: 1.5 }}>
              Connect your laptop to the MikroTik Wi-Fi, run <code>npm run connector</code> (or <code>Launch-Router-Connector.bat</code>), then tap the refresh icon above.
            </p>
          )}
        </div>
      )}

      {targetRouter && (
        <div className="mt-target-banner">
          <span>Reconnecting <strong>{targetRouter.name}</strong> to Cloud VPS</span>
          <button
            type="button"
            className="an-text-link"
            style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: '.8rem' }}
            onClick={onClearTargetRouter}
          >
            New router
          </button>
        </div>
      )}

      {/* Optional 2-Step Hardware Checklist (ether1 cable + factory sticker credentials) */}
      <div>
        <button
          type="button"
          className="an-text-link"
          style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: '.78rem' }}
          onClick={() => setShowHardwareGuide((v) => !v)}
        >
          {showHardwareGuide ? '▾ Hide new router checklist' : '▸ First time? Where to plug internet cable & find router password'}
        </button>
        {showHardwareGuide && (
          <div className="mt-bento-two" style={{ marginTop: 8, gap: 8 }}>
            <div className="mt-wifi-radio-card">
              <strong style={{ fontSize: '.82rem', color: 'var(--an-ink)' }}>1. Connect internet to ether1</strong>
              <p style={{ margin: 0, fontSize: '.75rem', color: 'var(--an-muted)', lineHeight: 1.45 }}>
                Plug the cable from your ISP / Starlink modem into <strong>port 1 (ether1)</strong> on your MikroTik until it clicks.
              </p>
            </div>
            <div className="mt-wifi-radio-card">
              <strong style={{ fontSize: '.82rem', color: 'var(--an-ink)' }}>2. Check back sticker credentials</strong>
              <p style={{ margin: 0, fontSize: '.75rem', color: 'var(--an-muted)', lineHeight: 1.45 }}>
                On newer MikroTik routers (e.g. hAP ax²), check the rear sticker for <code>admin</code>, factory password, and serial number.
              </p>
            </div>
          </div>
        )}
      </div>

      {error && <p role="alert" className="an-form-error">{error}</p>}

      {appliedResult ? (
        <div className="mt-success-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="mt-success-badge"><CheckIcon size={18} /></span>
            <div>
              <strong style={{ display: 'block', fontSize: '.98rem' }}>
                {appliedResult.reconnected
                  ? `${appliedResult.router?.name || 'Router'} reconnected!`
                  : `${appliedResult.router?.name || 'Router'} is configured!`}
              </strong>
              <span style={{ fontSize: '.82rem', color: 'var(--an-muted)' }}>
                {appliedResult.autoSetupOk
                  ? 'Verified live & online through Cloud VPS. You can generate vouchers now.'
                  : 'WireGuard tunnel & HTTPS API applied on router. Make sure the router has internet (WAN) and tap Check Online in ~10 seconds.'}
              </span>
            </div>
          </div>

          <button
            type="button"
            className="mt-cta-primary"
            onClick={() => onOpenVouchers(appliedResult.router?.id)}
          >
            <TicketIcon size={17} /> Generate Vouchers Now
          </button>

          <button
            type="button"
            className="an-button an-button-secondary"
            onClick={() => {
              setAppliedResult(null);
              setDetectedRouter(null);
              setSteps([]);
              onClearTargetRouter();
              setForm((p) => ({ ...p, router_name: '', local_password: '' }));
            }}
          >
            Connect Another Router
          </button>
        </div>
      ) : (
        <form onSubmit={handleApplyConfig} className="mt-stack">
          <div className="mt-field-grid">
            <label>
              Router Wi-Fi IP
              <input
                type="text"
                inputMode="decimal"
                value={form.local_ip}
                onChange={(e) => {
                  ipEditedByUser.current = true;
                  setForm((p) => ({ ...p, local_ip: e.target.value }));
                }}
                placeholder="192.168.88.1"
                required
              />
            </label>
            <label>
              Router Name <span className="an-optional">optional</span>
              <input
                type="text"
                value={form.router_name}
                onChange={(e) => setForm((p) => ({ ...p, router_name: e.target.value }))}
                placeholder="Auto from router"
                maxLength={100}
              />
            </label>
          </div>

          <div className="mt-ip-chips">
            {COMMON_ROUTER_IPS.map((ip) => (
              <button
                key={ip}
                type="button"
                className={`mt-router-chip${form.local_ip === ip ? ' mt-chip-online' : ''}`}
                style={{ border: '1px solid var(--an-border)', cursor: 'pointer' }}
                onClick={() => {
                  ipEditedByUser.current = true;
                  setForm((p) => ({ ...p, local_ip: ip }));
                }}
              >
                {ip}
              </button>
            ))}
          </div>

          <div className="mt-field-grid">
            <label>
              MikroTik Username
              <input
                type="text"
                autoCapitalize="none"
                autoCorrect="off"
                value={form.local_username}
                onChange={(e) => setForm((p) => ({ ...p, local_username: e.target.value }))}
                placeholder="admin"
                required
              />
            </label>
            <label>
              MikroTik Password
              <div style={{ position: 'relative' }}>
                <input
                  type={showPass ? 'text' : 'password'}
                  value={form.local_password}
                  onChange={(e) => setForm((p) => ({ ...p, local_password: e.target.value }))}
                  placeholder="Blank if default"
                  style={{ width: '100%', paddingRight: 58 }}
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  style={{
                    position: 'absolute',
                    right: 10,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'none',
                    border: 0,
                    color: 'var(--an-muted)',
                    fontSize: '.75rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {showPass ? 'Hide' : 'Show'}
                </button>
              </div>
            </label>
          </div>

          {detectedRouter && (
            <div className="mt-detected-pill">
              <span className="mt-router-chip mt-chip-online">
                <CpuIcon size={12} /> {detectedRouter.model}
              </span>
              <span className="mt-router-chip">v{detectedRouter.version}</span>
              <span className="mt-router-chip">{detectedRouter.identity}</span>
              {!detectedRouter.ros_supported && (
                <span className="mt-router-chip mt-chip-offline">Needs RouterOS 7.12+</span>
              )}
            </div>
          )}

          {/* Router Configuration Preset Selector */}
          <div style={{ display: 'grid', gap: 6 }}>
            <span style={{ fontSize: '.8rem', fontWeight: 750, color: 'var(--an-muted)' }}>
              Configuration Preset
            </span>
            <div className="mt-radio-row" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))' }}>
              <label className={`mt-radio-card${form.setup_preset === 'quick_ticket' ? ' mt-radio-card-active' : ''}`} style={{ alignItems: 'flex-start' }}>
                <input
                  type="radio"
                  name="wifi_setup_preset"
                  checked={form.setup_preset === 'quick_ticket'}
                  onChange={() => setForm((p) => ({ ...p, setup_preset: 'quick_ticket' }))}
                  style={{ width: 16, minHeight: 0, marginTop: 2 }}
                />
                <span style={{ display: 'grid', gap: 3 }}>
                  <span>MikroTicket Style</span>
                  <span className="mt-rec-badge">Recommended</span>
                </span>
              </label>
              <label className={`mt-radio-card${form.setup_preset === 'african_network' ? ' mt-radio-card-active' : ''}`}>
                <input
                  type="radio"
                  name="wifi_setup_preset"
                  checked={form.setup_preset === 'african_network'}
                  onChange={() => setForm((p) => ({ ...p, setup_preset: 'african_network' }))}
                  style={{ width: 16, minHeight: 0 }}
                />
                <span>African Network</span>
              </label>
              <label className={`mt-radio-card${form.setup_preset === 'existing' ? ' mt-radio-card-active' : ''}`}>
                <input
                  type="radio"
                  name="wifi_setup_preset"
                  checked={form.setup_preset === 'existing'}
                  onChange={() => setForm((p) => ({ ...p, setup_preset: 'existing' }))}
                  style={{ width: 16, minHeight: 0 }}
                />
                <span>Keep Existing</span>
              </label>
            </div>
          </div>

          <p className="mt-safe-hint">
            <ShieldIcon size={15} />
            <span>
              {form.setup_preset === 'quick_ticket'
                ? 'MikroTicket Style (Recommended): works on fresh OR already-configured routers — safely migrates DNS, disables FastTrack, turns Hotspot Sharing OFF (TTL=1), frees port 80, updates HotSpot & installs Clean PIN + User portal without breaking Cloud VPN or vouchers.'
                : form.setup_preset === 'african_network'
                  ? 'African Network Preset: full HotSpot + DNS setup with Hotspot Sharing OFF (TTL=1), branded African Network portal & Online Buy button (works on fresh or existing routers).'
                  : 'Keep Existing: leaves your current HotSpot, DNS & portal completely untouched — only links the router to Cloud VPS.'}
            </span>
          </p>

          {form.setup_preset !== 'existing' && (
            <div className="mt-stack">
              <div className="mt-field-grid">
                <label>
                  Hotspot Login DNS
                  <input
                    type="text"
                    value={form.dns_name}
                    onChange={(e) => setForm((p) => ({ ...p, dns_name: e.target.value }))}
                    placeholder="hotspot.africannetwork.net"
                  />
                </label>
                <label>
                  Upstream DNS Servers
                  <input
                    type="text"
                    value={form.dns_servers}
                    onChange={(e) => setForm((p) => ({ ...p, dns_servers: e.target.value }))}
                    placeholder="1.1.1.1,8.8.8.8"
                  />
                </label>
              </div>
              <label className="an-checkbox">
                <input
                  type="checkbox"
                  checked={!form.block_sharing}
                  onChange={(e) => setForm((p) => ({ ...p, block_sharing: !e.target.checked }))}
                />
                <span>Allow Hotspot Sharing via phone Wi-Fi/Bluetooth (Off by default — Recommended)</span>
              </label>
              <label className="an-checkbox">
                <input
                  type="checkbox"
                  checked={Boolean(form.enable_trial)}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      enable_trial: e.target.checked,
                      trial_uptime: p.trial_uptime || '3m',
                    }))
                  }
                />
                <span>Enable Free Trial link on login portal (3 min default)</span>
              </label>
              {form.enable_trial && (
                <div className="mt-stack" style={{ gap: 8, padding: '10px 12px', borderRadius: 12, border: '1px solid var(--an-border)', background: 'rgba(14, 95, 216, 0.06)' }}>
                  <div className="mt-plan-chips">
                    {TRIAL_PRESETS.map((u) => (
                      <button
                        key={u}
                        type="button"
                        className={`mt-plan-chip${form.trial_uptime === u ? ' mt-plan-chip-active' : ''}`}
                        onClick={() => setForm((p) => ({ ...p, trial_uptime: u }))}
                      >
                        {u}
                      </button>
                    ))}
                  </div>
                  <label>
                    Custom Trial Time (minutes)
                    <input
                      type="number"
                      inputMode="numeric"
                      min="1"
                      max="1440"
                      value={trialMinutesValue(form.trial_uptime)}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, '');
                        setForm((p) => ({
                          ...p,
                          trial_uptime: digits ? `${Math.min(Math.max(Number(digits), 1), 1440)}m` : '',
                        }));
                      }}
                      placeholder="3"
                    />
                  </label>
                </div>
              )}
            </div>
          )}

          {locations.length > 0 && (
            <div>
              <button
                type="button"
                className="an-text-link"
                style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: '.8rem' }}
                onClick={() => setShowExtra((v) => !v)}
              >
                {showExtra ? '▾ Hide Site / Location' : '▸ Assign Site / Location (optional)'}
              </button>
              {showExtra && (
                <div style={{ marginTop: 10 }}>
                  <label>
                    Site / Location
                    <select
                      value={form.location_id}
                      onChange={(e) => setForm((p) => ({ ...p, location_id: e.target.value }))}
                    >
                      <option value="">None</option>
                      {locations.map((loc) => (
                        <option key={loc.id} value={loc.id}>{loc.name}</option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
            </div>
          )}

          <button
            type="submit"
            className="mt-cta-primary"
            disabled={!isReady || applying}
          >
            {applying ? 'Connecting to Cloud VPS…' : targetRouter ? 'Reconnect to Cloud VPS' : 'Connect to Cloud VPS'}
          </button>

          {isReady && (
            <button
              type="button"
              className="an-button an-button-secondary"
              disabled={probing || applying}
              onClick={handleProbeRouter}
            >
              <WifiIcon size={15} /> {probing ? 'Testing Wi-Fi…' : 'Test Router Wi-Fi First'}
            </button>
          )}

          {steps.length > 0 && (
            <div className="mt-progress-list">
              {steps.map((s) => (
                <div key={s.step} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {s.status === 'done' ? <CheckIcon size={14} /> : <ShieldIcon size={14} />}
                  <span>{s.detail}</span>
                </div>
              ))}
            </div>
          )}
        </form>
      )}
    </div>
  );
}
