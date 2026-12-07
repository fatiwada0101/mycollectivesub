'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { createPaymentHeaders } from '../../lib/payment-client';
import {
  CheckIcon,
  ClockIcon,
  GlobeIcon,
  NetworkIcon,
  PlusIcon,
  RefreshIcon,
  ShieldIcon,
  TrashIcon,
  WifiIcon,
} from '../components/Icons';
import { haptic } from '../../lib/haptics';

const ACCENT_SWATCHES = ['#1D74F5', '#0B7A4B', '#B45309', '#7C3AED', '#E11D48', '#0F172A'];
const DNS_PRESETS = [
  { label: 'Cloudflare + Google', value: '1.1.1.1,8.8.8.8' },
  { label: 'Google DNS', value: '8.8.8.8,8.8.4.4' },
  { label: 'Quad9 Security', value: '9.9.9.9,149.112.112.112' },
];
const TRIAL_UPTIMES = ['3m', '5m', '10m', '15m', '30m', '1h'];
const TRIAL_RESETS = ['12h', '1d', '7d'];

function trialMinutesInput(token) {
  const str = String(token || '').trim().toLowerCase();
  if (!str) return '';
  const mMatch = /^(\d+)m$/.exec(str);
  if (mMatch) return mMatch[1];
  const hMatch = /^(\d+)h$/.exec(str);
  if (hMatch) return String(Number(hMatch[1]) * 60);
  const hms = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(str);
  if (hms) return String(Number(hms[1]) * 60 + Number(hms[2]));
  if (/^\d+$/.test(str)) return str;
  return '';
}

const PORTAL_LIBRARY = [
  {
    id: 'clean_pin_user',
    name: 'MikroTicket Style (PIN + User)',
    category: 'MikroTicket Style · Fast PIN',
    accent: '#1D74F5',
    showBuy: false,
    gradient: 'linear-gradient(145deg,#051123 0%,#0c2344 52%,#15345e 100%)',
  },
  {
    id: 'african_network',
    name: 'African Network Branded',
    category: 'ISP · Online Buy',
    accent: '#0B7A4B',
    showBuy: true,
    gradient: 'linear-gradient(155deg,#051937 0%,#0b4f8c 52%,#0b7a4b 100%)',
  },
  {
    id: 'cafe_lounge',
    name: 'Cafe & Lounge Warm',
    category: 'Coffee Shop · Hotel',
    accent: '#B45309',
    showBuy: false,
    gradient: 'linear-gradient(145deg,#1c120c 0%,#451a03 52%,#78350f 100%)',
  },
];

async function configApi(url, options = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Sign in to configure your router.');
  const response = await fetch(url, {
    ...options,
    headers: {
      ...createPaymentHeaders(session.access_token),
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success === false) {
    throw new Error(payload.error || 'Router configuration request failed.');
  }
  return payload;
}

function ToggleSwitch({ checked, onChange, label, sublabel }) {
  return (
    <label className="mt-switch-row">
      <span>
        {label}
        {sublabel && <small>{sublabel}</small>}
      </span>
      <span className={`mt-switch${checked ? ' mt-switch-on' : ''}`}>
        <input type="checkbox" checked={Boolean(checked)} onChange={(e) => onChange(e.target.checked)} />
      </span>
    </label>
  );
}

export default function OperatorRouterConfigPanel({
  router,
  initialView = 'menu',
  onClose = () => {},
  onUpdated = () => {},
}) {
  // 'menu' | 'setup' | 'dns' | 'portal' | 'sharing' | 'trial' | 'bindings' | 'wifi' | 'cutoff'
  const [view, setView] = useState(initialView || 'menu');
  const [setupStep, setSetupStep] = useState(1); // 1 | 2
  const [setupWizard, setSetupWizard] = useState({
    interface_name: 'bridge',
    lan_network: '192.168.88.1/24',
    preset: 'quick_ticket',
    block_sharing: true,
  });
  const [cutoffInterval, setCutoffInterval] = useState('10s');
  const [portalFilter, setPortalFilter] = useState('all');
  const [showRebootModal, setShowRebootModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [liveState, setLiveState] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [dnsForm, setDnsForm] = useState({
    dns_name: router?.dns_name || 'hotspot.africannetwork.net',
    dns_servers: '1.1.1.1,8.8.8.8',
    allow_remote_requests: true,
    disable_fasttrack: true,
  });

  const [portalForm, setPortalForm] = useState({
    theme: 'clean_pin_user',
    business_name: router?.name || 'African Network Wi-Fi',
    welcome_text: 'Enter your voucher PIN to connect to high-speed Wi-Fi.',
    accent_color: '#1D74F5',
    contact_text: '',
    show_buy_link: false,
  });

  const [trialForm, setTrialForm] = useState({
    enable_trial: false,
    trial_uptime: '3m',
    trial_reset: '1d',
    trial_profile: 'default',
  });

  const [blockSharing, setBlockSharing] = useState(true);
  const [bindingForm, setBindingForm] = useState({
    mac_address: '',
    address: '',
    type: 'bypassed',
    comment: '',
  });
  const [ssidEdits, setSsidEdits] = useState({});
  const [previewMode, setPreviewMode] = useState('pin');

  const loadRouterConfig = useCallback(async () => {
    if (!router?.id) return;
    setLoading(true);
    setError('');
    try {
      const data = await configApi(`/api/operators/routers/configure?router_id=${encodeURIComponent(router.id)}`);
      setLiveState(data);
      setDnsForm({
        dns_name: data.dns?.hotspot_dns_name || router.dns_name || 'hotspot.africannetwork.net',
        dns_servers: data.dns?.servers || '1.1.1.1,8.8.8.8',
        allow_remote_requests: data.dns?.allow_remote_requests !== false,
        disable_fasttrack: !data.network?.fasttrack_enabled,
      });
      setTrialForm({
        enable_trial: Boolean(data.trial?.enabled),
        trial_uptime: data.trial?.uptime_limit || '3m',
        trial_reset: data.trial?.uptime_reset || '1d',
        trial_profile: data.trial?.user_profile || 'default',
      });
      setBlockSharing(Boolean(data.sharing?.blocked));
      setCutoffInterval(data.cutoff?.interval || '10s');
      setSetupWizard((prev) => ({
        ...prev,
        interface_name: data.hotspot?.interface || data.network?.bridge_name || prev.interface_name,
        lan_network: data.network?.lan_ip ? `${data.network.lan_ip}/24` : prev.lan_network,
      }));
      const nextSsids = {};
      for (const w of data.wireless || []) {
        if (w?.id) nextSsids[w.id] = w.ssid || '';
      }
      setSsidEdits(nextSsids);
      setPortalForm((prev) => ({
        ...prev,
        business_name: prev.business_name || data.router?.name || router.name || 'African Network Wi-Fi',
      }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [router?.id, router?.dns_name, router?.name]);

  useEffect(() => {
    setView(initialView || 'menu');
  }, [initialView, router?.id]);

  useEffect(() => {
    loadRouterConfig();
  }, [loadRouterConfig]);

  async function submitAction(payload, { skipReload = false } = {}) {
    if (!router?.id || saving) return;
    haptic();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await configApi('/api/operators/routers/configure', {
        method: 'POST',
        body: JSON.stringify({ router_id: router.id, ...payload }),
      });
      haptic('success');
      setNotice(res.message || 'Router configuration saved.');
      if (!skipReload) {
        await loadRouterConfig();
      }
      await onUpdated();
    } catch (err) {
      haptic('error');
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  if (!router) return null;

  const activeTemplateMeta = PORTAL_LIBRARY.find((t) => t.id === portalForm.theme) || PORTAL_LIBRARY[0];
  const viewTitles = {
    menu: `Router Settings · ${router.name}`,
    setup: `MikroTicket Setup (${setupStep} of 2)`,
    dns: 'Hotspot DNS & Setup Preset',
    portal: 'Captive Portal Templates',
    sharing: 'Hotspot Sharing (Anti-Tethering)',
    trial: 'Internet Free Trial',
    bindings: 'IP Bindings (Bypass / Block)',
    wifi: 'Wireless Wi-Fi Names (SSID)',
    cutoff: 'Automatic Cut-Off',
  };

  const filteredPortals = portalFilter === 'all'
    ? PORTAL_LIBRARY
    : PORTAL_LIBRARY.filter((t) =>
        portalFilter === 'mikroticket'
          ? t.id === 'clean_pin_user'
          : portalFilter === 'branded'
            ? t.id === 'african_network'
            : t.id === 'cafe_lounge'
      );

  return (
    <section className="mt-card mt-stack" aria-label={`Router settings for ${router.name}`} style={{ borderColor: 'rgba(244, 63, 116, 0.45)' }}>
      {/* Clean Top Bar with Back Arrow */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          {view !== 'menu' && (
            <button
              type="button"
              className="mt-icon-btn"
              aria-label="Back to settings menu"
              onClick={() => { setView('menu'); setError(''); }}
              style={{ width: 34, height: 34, fontSize: '1rem' }}
            >
              ←
            </button>
          )}
          <div style={{ minWidth: 0 }}>
            <strong style={{ display: 'block', fontSize: '1rem', color: 'var(--an-ink)' }}>
              {viewTitles[view]}
            </strong>
            <span style={{ fontSize: '.76rem', color: 'var(--an-muted)' }}>
              {liveState?.hotspot?.server_name ? `${liveState.hotspot.server_name} · ${liveState.dns?.hotspot_dns_name}` : router.name}
            </span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="mt-icon-btn"
            title="Reload live router settings"
            aria-label="Reload live router settings"
            disabled={loading}
            onClick={loadRouterConfig}
          >
            <RefreshIcon size={15} />
          </button>
          <button
            type="button"
            className="an-button an-button-secondary"
            style={{ padding: '6px 12px', fontSize: '.8rem' }}
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>

      {notice && <p role="status" className="an-form-status">{notice}</p>}
      {error && <p role="alert" className="an-form-error">{error}</p>}

      {liveState && (
        <div className="mt-detected-pill">
          <span className={`mt-router-chip ${liveState.hotspot?.configured ? 'mt-chip-online' : 'mt-chip-waiting'}`}>
            HotSpot: {liveState.hotspot?.configured ? liveState.hotspot.server_name : 'Not configured'}
          </span>
          <span className={`mt-router-chip ${liveState.network?.fasttrack_enabled ? 'mt-chip-waiting' : 'mt-chip-online'}`}>
            FastTrack: {liveState.network?.fasttrack_enabled ? 'On' : 'Off (Speed OK)'}
          </span>
          <span className={`mt-router-chip ${liveState.sharing?.blocked ? 'mt-chip-online' : 'mt-chip-waiting'}`}>
            Hotspot Sharing: {liveState.sharing?.blocked ? 'Off (Blocked)' : 'On (Allowed)'}
          </span>
          <span className={`mt-router-chip ${liveState.trial?.enabled ? 'mt-chip-online' : ''}`}>
            Trial: {liveState.trial?.enabled ? liveState.trial.uptime_limit : 'Off'}
          </span>
        </div>
      )}

      {loading && !liveState ? (
        <p style={{ margin: 0, fontSize: '.86rem', color: 'var(--an-muted)' }}>Reading live configuration from {router.name}…</p>
      ) : view === 'menu' ? (
        <div className="mt-stack">
          {/* Featured 1-Tap MikroTicket Style Setup Card (works on fresh OR already-configured routers) */}
          <div className="mt-featured-setup-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'grid', gap: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: '.96rem', color: 'var(--an-ink)' }}>MikroTicket Style Setup</strong>
                  <span className="mt-rec-badge">Recommended</span>
                </div>
                <span style={{ fontSize: '.78rem', color: 'var(--an-muted)', lineHeight: 1.45 }}>
                  {liveState?.hotspot?.configured
                    ? `Safe 2-step migration even with existing "${liveState.hotspot.server_name}" config — updates DNS, disables FastTrack, frees port 80 & pushes clean PIN + User portal without breaking Cloud VPN or vouchers.`
                    : 'No HotSpot server detected yet. Run the 2-step MikroTicket Style setup to configure HotSpot, DNS & clean PIN + User portal automatically.'}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="mt-cta-primary"
              style={{ minHeight: 44 }}
              onClick={() => { setSetupStep(1); setView('setup'); }}
            >
              <ShieldIcon size={16} /> {liveState?.hotspot?.configured ? 'Apply / Migrate to MikroTicket Style' : 'Start Hotspot Setup (2 Steps)'}
            </button>
          </div>

          <div className="mt-menu-list">
            <button type="button" className="mt-menu-item" onClick={() => setView('sharing')}>
              <span className="mt-menu-item-left">
                <span className="mt-menu-icon"><ShieldIcon size={18} /></span>
                <span>
                  <span className="mt-menu-title">Hotspot Sharing</span>
                  <span className="mt-menu-sub">{blockSharing ? 'Off (Recommended) — blocked via TTL=1' : 'On — clients can share via hotspot/Bluetooth'}</span>
                </span>
              </span>
              <span className="mt-menu-chevron">›</span>
            </button>

            <button type="button" className="mt-menu-item" onClick={() => setView('trial')}>
              <span className="mt-menu-item-left">
                <span className="mt-menu-icon"><ClockIcon size={18} /></span>
                <span>
                  <span className="mt-menu-title">Internet Free Trial</span>
                  <span className="mt-menu-sub">{trialForm.enable_trial ? `Enabled (${trialForm.trial_uptime} every ${trialForm.trial_reset})` : 'Disabled'}</span>
                </span>
              </span>
              <span className="mt-menu-chevron">›</span>
            </button>

            <button type="button" className="mt-menu-item" onClick={() => setView('portal')}>
              <span className="mt-menu-item-left">
                <span className="mt-menu-icon"><WifiIcon size={18} /></span>
                <span>
                  <span className="mt-menu-title">Captive Portal Templates</span>
                  <span className="mt-menu-sub">MikroTicket Style (PIN + User), African Network Branded, Cafe &amp; Lounge</span>
                </span>
              </span>
              <span className="mt-menu-chevron">›</span>
            </button>

            <button type="button" className="mt-menu-item" onClick={() => setView('dns')}>
              <span className="mt-menu-item-left">
                <span className="mt-menu-icon"><GlobeIcon size={18} /></span>
                <span>
                  <span className="mt-menu-title">Hotspot DNS Name</span>
                  <span className="mt-menu-sub">{dnsForm.dns_name} · Upstream {dnsForm.dns_servers || 'ISP'}</span>
                </span>
              </span>
              <span className="mt-menu-chevron">›</span>
            </button>

            <button type="button" className="mt-menu-item" onClick={() => setView('bindings')}>
              <span className="mt-menu-item-left">
                <span className="mt-menu-icon"><NetworkIcon size={18} /></span>
                <span>
                  <span className="mt-menu-title">IP Bindings (Bypass APs / Block MAC)</span>
                  <span className="mt-menu-sub">{(liveState?.ip_bindings || []).length} binding{(liveState?.ip_bindings || []).length === 1 ? '' : 's'} configured</span>
                </span>
              </span>
              <span className="mt-menu-chevron">›</span>
            </button>

            <button type="button" className="mt-menu-item" onClick={() => setView('wifi')}>
              <span className="mt-menu-item-left">
                <span className="mt-menu-icon"><WifiIcon size={18} /></span>
                <span>
                  <span className="mt-menu-title">Wireless Wi-Fi Names (2.4GHz / 5GHz)</span>
                  <span className="mt-menu-sub">
                    {(liveState?.wireless || []).length > 0
                      ? (liveState.wireless.map((w) => w.ssid || w.name).join(' · '))
                      : 'Rename router broadcast SSIDs'}
                  </span>
                </span>
              </span>
              <span className="mt-menu-chevron">›</span>
            </button>

            <button type="button" className="mt-menu-item" onClick={() => setView('cutoff')}>
              <span className="mt-menu-item-left">
                <span className="mt-menu-icon"><ClockIcon size={18} /></span>
                <span>
                  <span className="mt-menu-title">Automatic Cut-Off</span>
                  <span className="mt-menu-sub">Expired voucher check interval · Currently {cutoffInterval}</span>
                </span>
              </span>
              <span className="mt-menu-chevron">›</span>
            </button>

            <button
              type="button"
              className="mt-menu-item"
              disabled={saving}
              onClick={() => setShowRebootModal(true)}
            >
              <span className="mt-menu-item-left">
                <span className="mt-menu-icon" style={{ color: '#fb7185', background: 'rgba(216,27,83,0.16)' }}><RefreshIcon size={18} /></span>
                <span>
                  <span className="mt-menu-title">Restart the Router</span>
                  <span className="mt-menu-sub">Safe remote reboot · Cloud VPN auto-reconnects</span>
                </span>
              </span>
              <span className="mt-menu-chevron">›</span>
            </button>
          </div>
        </div>
      ) : view === 'setup' ? (
        <div className="mt-stack">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <strong style={{ fontSize: '1.05rem', color: 'var(--an-ink)' }}>
              Hotspot Setup ({setupStep} of 2)
            </strong>
            <span className="mt-rec-badge">MikroTicket Style · Recommended</span>
          </div>

          {setupStep === 1 ? (
            <div className="mt-stack">
              <label>
                Hotspot Interface (Recommended: bridge)
                <select
                  value={setupWizard.interface_name}
                  onChange={(e) => setSetupWizard((p) => ({ ...p, interface_name: e.target.value }))}
                >
                  {(liveState?.network?.interfaces || ['bridge']).map((iface) => (
                    <option key={iface} value={iface}>{iface}</option>
                  ))}
                </select>
              </label>

              <label>
                Local address of network (Recommended: 192.168.88.1/24)
                <input
                  type="text"
                  value={setupWizard.lan_network}
                  onChange={(e) => setSetupWizard((p) => ({ ...p, lan_network: e.target.value }))}
                  placeholder="192.168.88.1/24"
                />
              </label>

              <div className="an-note">
                <ShieldIcon size={17} />
                <p>
                  <strong>Safe on already-configured routers:</strong> updates your existing HotSpot profile in place, disables FastTrack so speed limits work, moves WebFig to port 87, and keeps your Cloud VPN tunnel &amp; active vouchers intact.
                </p>
              </div>

              <button
                type="button"
                className="mt-cta-primary"
                onClick={() => setSetupStep(2)}
              >
                Next →
              </button>
            </div>
          ) : (
            <div className="mt-stack">
              <label>
                DNS name of local hotspot server
                <input
                  type="text"
                  value={dnsForm.dns_name}
                  onChange={(e) => setDnsForm((p) => ({ ...p, dns_name: e.target.value }))}
                  placeholder="hotspot.africannetwork.net"
                />
              </label>

              <label>
                Upstream DNS Servers
                <input
                  type="text"
                  value={dnsForm.dns_servers}
                  onChange={(e) => setDnsForm((p) => ({ ...p, dns_servers: e.target.value }))}
                  placeholder="1.1.1.1,8.8.8.8"
                />
              </label>

              <div className="mt-radio-row" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
                <label className={`mt-radio-card${setupWizard.preset === 'quick_ticket' ? ' mt-radio-card-active' : ''}`} style={{ alignItems: 'flex-start' }}>
                  <input
                    type="radio"
                    name="wizard_preset"
                    checked={setupWizard.preset === 'quick_ticket'}
                    onChange={() => setSetupWizard((p) => ({ ...p, preset: 'quick_ticket' }))}
                    style={{ width: 16, minHeight: 0, marginTop: 2 }}
                  />
                  <span style={{ display: 'grid', gap: 3 }}>
                    <span>MikroTicket Style</span>
                    <span className="mt-rec-badge">Recommended</span>
                  </span>
                </label>
                <label className={`mt-radio-card${setupWizard.preset === 'african_network' ? ' mt-radio-card-active' : ''}`}>
                  <input
                    type="radio"
                    name="wizard_preset"
                    checked={setupWizard.preset === 'african_network'}
                    onChange={() => setSetupWizard((p) => ({ ...p, preset: 'african_network' }))}
                    style={{ width: 16, minHeight: 0 }}
                  />
                  <span>African Network</span>
                </label>
              </div>

              <ToggleSwitch
                checked={!setupWizard.block_sharing}
                onChange={(allow) => setSetupWizard((p) => ({ ...p, block_sharing: !allow }))}
                label="Allow Hotspot Sharing"
                sublabel="Off by default (Recommended) — blocks phone Wi-Fi/Bluetooth tethering using TTL=1"
              />

              <ToggleSwitch
                checked={trialForm.enable_trial}
                onChange={(val) =>
                  setTrialForm((p) => ({
                    ...p,
                    enable_trial: val,
                    trial_uptime: p.trial_uptime || '3m',
                  }))
                }
                label="Enable Internet Free Trial"
                sublabel="Default: 3 min · Shows a free trial button on the Wi-Fi login page"
              />

              {trialForm.enable_trial && (
                <div className="mt-stack" style={{ gap: 8, padding: '10px 12px', borderRadius: 12, border: '1px solid var(--an-border)', background: 'rgba(14, 95, 216, 0.06)' }}>
                  <div className="mt-plan-chips">
                    {TRIAL_UPTIMES.map((u) => (
                      <button
                        key={u}
                        type="button"
                        className={`mt-plan-chip${trialForm.trial_uptime === u ? ' mt-plan-chip-active' : ''}`}
                        onClick={() => setTrialForm((p) => ({ ...p, trial_uptime: u }))}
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
                      value={trialMinutesInput(trialForm.trial_uptime)}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, '');
                        setTrialForm((p) => ({
                          ...p,
                          trial_uptime: digits ? `${Math.min(Math.max(Number(digits), 1), 1440)}m` : '',
                        }));
                      }}
                      placeholder="3"
                    />
                  </label>
                </div>
              )}

              <div className="an-actions" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="an-button an-button-secondary"
                  onClick={() => setSetupStep(1)}
                >
                  ← Back
                </button>
                <button
                  type="button"
                  className="mt-cta-primary"
                  style={{ flex: 1 }}
                  disabled={saving}
                  onClick={() =>
                    submitAction({
                      action: 'apply_preset',
                      preset: setupWizard.preset,
                      interface_name: setupWizard.interface_name,
                      lan_network: setupWizard.lan_network,
                      dns_name: dnsForm.dns_name,
                      dns_servers: dnsForm.dns_servers,
                      enable_trial: trialForm.enable_trial,
                      trial_uptime: trialForm.trial_uptime || '3m',
                      trial_reset: trialForm.trial_reset,
                      block_sharing: setupWizard.block_sharing !== false,
                      business_name: portalForm.business_name,
                      show_buy_link: setupWizard.preset === 'african_network',
                    })
                  }
                >
                  {saving ? 'Applying Setup…' : 'Apply MikroTicket Setup'}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : view === 'cutoff' ? (
        <div className="mt-stack">
          <span style={{ fontSize: '.86rem', color: 'var(--an-ink)', fontWeight: 700 }}>
            Time interval for automatic cut-offs
          </span>
          <p style={{ margin: 0, fontSize: '.78rem', color: 'var(--an-muted)', lineHeight: 1.45 }}>
            Controls how frequently your router checks and disconnects expired vouchers (even when devices reconnect later).
          </p>
          <div className="mt-cutoff-group" role="radiogroup" aria-label="Automatic cut-off interval">
            {[
              { value: '10s', label: '10s (Best)' },
              { value: '1m', label: '1 minute' },
              { value: '2m', label: '2 minutes' },
              { value: '3m', label: '3 minutes' },
            ].map((opt) => {
              const active = cutoffInterval === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`mt-cutoff-seg${active ? ' mt-cutoff-seg-active' : ''}`}
                  onClick={() => setCutoffInterval(opt.value)}
                >
                  {active && <CheckIcon size={13} />} {opt.label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="mt-cta-primary"
            disabled={saving}
            onClick={() => submitAction({ action: 'update_cutoff', interval: cutoffInterval })}
          >
            {saving ? 'Updating…' : 'Update'}
          </button>
        </div>
      ) : view === 'dns' ? (
        <div className="mt-stack">
          <div className="an-grid an-grid-two">
            <label>
              Hotspot Login DNS
              <input
                type="text"
                value={dnsForm.dns_name}
                onChange={(e) => setDnsForm((p) => ({ ...p, dns_name: e.target.value }))}
                placeholder="hotspot.africannetwork.net"
              />
            </label>
            <label>
              Upstream DNS Servers
              <input
                type="text"
                value={dnsForm.dns_servers}
                onChange={(e) => setDnsForm((p) => ({ ...p, dns_servers: e.target.value }))}
                placeholder="1.1.1.1,8.8.8.8"
              />
            </label>
          </div>

          <div className="mt-ip-chips">
            {DNS_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                className={`mt-plan-chip${dnsForm.dns_servers === preset.value ? ' mt-plan-chip-active' : ''}`}
                onClick={() => setDnsForm((p) => ({ ...p, dns_servers: preset.value }))}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <ToggleSwitch
            checked={dnsForm.allow_remote_requests}
            onChange={(val) => setDnsForm((p) => ({ ...p, allow_remote_requests: val }))}
            label="Allow remote DNS requests"
            sublabel="Required for captive portal login redirect on iOS & Android"
          />

          <ToggleSwitch
            checked={dnsForm.disable_fasttrack}
            onChange={(val) => setDnsForm((p) => ({ ...p, disable_fasttrack: val }))}
            label="Disable FastTrack rule (Recommended)"
            sublabel="Ensures per-voucher upload/download speed limits are strictly enforced"
          />

          <button
            type="button"
            className="mt-cta-primary"
            disabled={saving}
            onClick={() => submitAction({ action: 'update_dns', ...dnsForm })}
          >
            {saving ? 'Saving DNS…' : 'Save DNS & Network Settings'}
          </button>

          <div style={{ paddingTop: 12, borderTop: '1px solid var(--an-border)', display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: '.86rem' }}>1-Tap Full HotSpot Preset (Fresh or Existing Router)</strong>
              <span className="mt-rec-badge">MikroTicket Recommended</span>
            </div>
            <p style={{ margin: 0, fontSize: '.78rem', color: 'var(--an-muted)', lineHeight: 1.45 }}>
              Safely migrates even routers that already have a different config — disables FastTrack, moves WebFig to port 87, configures DNS, updates HotSpot profile &amp; pushes the captive portal.
            </p>
            <div className="an-actions" style={{ gap: 8 }}>
              <button
                type="button"
                className="an-button an-button-primary"
                style={{ flex: 1, fontSize: '.82rem' }}
                disabled={saving}
                onClick={() =>
                  submitAction({
                    action: 'apply_preset',
                    preset: 'quick_ticket',
                    dns_name: dnsForm.dns_name,
                    dns_servers: dnsForm.dns_servers,
                    enable_trial: trialForm.enable_trial,
                    trial_uptime: trialForm.trial_uptime,
                    trial_reset: trialForm.trial_reset,
                    block_sharing: true,
                    business_name: portalForm.business_name,
                  })
                }
              >
                <ShieldIcon size={14} /> MikroTicket Style (Recommended)
              </button>
              <button
                type="button"
                className="an-button an-button-secondary"
                style={{ flex: 1, fontSize: '.82rem' }}
                disabled={saving}
                onClick={() =>
                  submitAction({
                    action: 'apply_preset',
                    preset: 'african_network',
                    dns_name: dnsForm.dns_name,
                    dns_servers: dnsForm.dns_servers,
                    enable_trial: trialForm.enable_trial,
                    trial_uptime: trialForm.trial_uptime,
                    trial_reset: trialForm.trial_reset,
                    block_sharing: true,
                    business_name: portalForm.business_name,
                    show_buy_link: true,
                  })
                }
              >
                <WifiIcon size={14} /> African Network Preset
              </button>
            </div>
          </div>
        </div>
      ) : view === 'portal' ? (
        <div className="mt-stack">
          {/* Category Filter Pills (MikroTicket Hotspot Templates Library) */}
          <div className="mt-plan-chips">
            {[
              { id: 'all', label: 'All' },
              { id: 'mikroticket', label: 'MikroTicket Style' },
              { id: 'branded', label: 'Branded ISP' },
              { id: 'cafe', label: 'Coffee Shop' },
            ].map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`mt-plan-chip${portalFilter === cat.id ? ' mt-plan-chip-active' : ''}`}
                onClick={() => setPortalFilter(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Template Gallery Cards */}
          <div className="mt-template-grid">
            {filteredPortals.map((tpl) => {
              const selected = portalForm.theme === tpl.id;
              return (
                <div key={tpl.id} className={`mt-template-card${selected ? ' mt-template-card-active' : ''}`}>
                  <div className="mt-template-thumb" style={{ background: tpl.gradient }}>
                    <span style={{ width: 36, height: 36, borderRadius: 11, background: tpl.accent, display: 'grid', placeItems: 'center', marginBottom: 6 }}>
                      <WifiIcon size={18} />
                    </span>
                    <span style={{ fontSize: '.78rem', fontWeight: 800 }}>{tpl.name}</span>
                  </div>
                  <div className="mt-template-body">
                    <span style={{ fontSize: '.73rem', color: 'var(--an-muted)' }}>{tpl.category}</span>
                    <button
                      type="button"
                      className={`an-button ${selected ? 'an-button-primary' : 'an-button-secondary'}`}
                      style={{ minHeight: 34, padding: '6px 10px', fontSize: '.78rem' }}
                      onClick={() =>
                        setPortalForm((p) => ({
                          ...p,
                          theme: tpl.id,
                          accent_color: tpl.accent,
                          show_buy_link: tpl.showBuy,
                        }))
                      }
                    >
                      {selected ? 'Selected' : 'Use design'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-bento-two">
            <div className="mt-stack">
              <label>
                Hotspot Name / Title
                <input
                  type="text"
                  value={portalForm.business_name}
                  onChange={(e) => setPortalForm((p) => ({ ...p, business_name: e.target.value }))}
                  maxLength={64}
                />
              </label>
              <label>
                Welcome Message
                <input
                  type="text"
                  value={portalForm.welcome_text}
                  onChange={(e) => setPortalForm((p) => ({ ...p, welcome_text: e.target.value }))}
                  maxLength={180}
                />
              </label>
              <label>
                Support Phone / Footer <span className="an-optional">optional</span>
                <input
                  type="text"
                  value={portalForm.contact_text}
                  onChange={(e) => setPortalForm((p) => ({ ...p, contact_text: e.target.value }))}
                  placeholder="e.g. Call 0803 000 0000 for help"
                  maxLength={100}
                />
              </label>
              <div>
                <span style={{ display: 'block', fontSize: '.8rem', fontWeight: 700, color: 'var(--an-muted)', marginBottom: 6 }}>
                  Accent Color
                </span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {ACCENT_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Select color ${hex}`}
                      onClick={() => setPortalForm((p) => ({ ...p, accent_color: hex }))}
                      style={{
                        width: 30,
                        height: 30,
                        borderRadius: 999,
                        background: hex,
                        border: portalForm.accent_color === hex ? '3px solid #38bdf8' : '2px solid rgba(255,255,255,0.45)',
                        cursor: 'pointer',
                      }}
                    />
                  ))}
                </div>
              </div>
              <ToggleSwitch
                checked={portalForm.show_buy_link}
                onChange={(val) => setPortalForm((p) => ({ ...p, show_buy_link: val }))}
                label="Show Online Buy button"
                sublabel="Links portal users to buy Wi-Fi vouchers online"
              />
            </div>

            {/* Interactive Captive Portal Live Preview */}
            <div style={{ borderRadius: 16, padding: 16, background: activeTemplateMeta.gradient }}>
              <div style={{ background: '#fff', borderRadius: 14, padding: 15, maxWidth: 270, margin: '0 auto', color: '#0f172a' }}>
                <div style={{ textAlign: 'center', marginBottom: 10 }}>
                  <div style={{ width: 38, height: 38, borderRadius: 11, background: portalForm.accent_color, color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', marginBottom: 6 }}>
                    <WifiIcon size={18} />
                  </div>
                  <strong style={{ display: 'block', fontSize: '.92rem' }}>{portalForm.business_name || 'Wi-Fi Hotspot'}</strong>
                  <span style={{ fontSize: '.72rem', color: '#475569' }}>{portalForm.welcome_text}</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, background: '#f1f5f9', padding: 3, borderRadius: 8, marginBottom: 8 }}>
                  <button
                    type="button"
                    onClick={() => setPreviewMode('pin')}
                    style={{
                      border: 0, padding: '6px', borderRadius: 6, fontSize: '.72rem', fontWeight: 700, cursor: 'pointer',
                      background: previewMode === 'pin' ? '#fff' : 'transparent',
                      color: previewMode === 'pin' ? portalForm.accent_color : '#475569',
                    }}
                  >
                    Voucher PIN
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode('user')}
                    style={{
                      border: 0, padding: '6px', borderRadius: 6, fontSize: '.72rem', fontWeight: 700, cursor: 'pointer',
                      background: previewMode === 'user' ? '#fff' : 'transparent',
                      color: previewMode === 'user' ? portalForm.accent_color : '#475569',
                    }}
                  >
                    Username
                  </button>
                </div>
                <div style={{ fontSize: '.73rem', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', color: '#94a3b8', marginBottom: 6 }}>
                  {previewMode === 'pin' ? 'Enter 7-digit PIN' : 'Enter username'}
                </div>
                {previewMode === 'user' && (
                  <div style={{ fontSize: '.73rem', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', color: '#94a3b8', marginBottom: 6 }}>
                    Enter password
                  </div>
                )}
                <div style={{ textAlign: 'center', padding: '9px 10px', borderRadius: 9, background: portalForm.accent_color, color: '#fff', fontSize: '.78rem', fontWeight: 800 }}>
                  Connect to Wi-Fi
                </div>
                {portalForm.show_buy_link && (
                  <div style={{ textAlign: 'center', padding: '7px', borderRadius: 8, border: '1px solid #cbd5e1', color: '#0f172a', fontSize: '.72rem', fontWeight: 700, marginTop: 7 }}>
                    Buy Wi-Fi Voucher Online
                  </div>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            className="mt-cta-primary"
            disabled={saving}
            onClick={() => submitAction({ action: 'push_portal', ...portalForm })}
          >
            <CheckIcon size={16} /> {saving ? 'Uploading Portal Files…' : 'Push Portal to Router'}
          </button>
        </div>
      ) : view === 'sharing' ? (
        <div className="mt-stack">
          <div className={`mt-sharing-diagram${blockSharing ? ' mt-sharing-diagram-safe' : ''}`}>
            <div className="mt-sharing-nodes">
              <div className="mt-sharing-node"><WifiIcon size={20} /></div>
              <span
                className="mt-sharing-pill"
                style={{
                  background: blockSharing ? 'rgba(16,185,129,0.22)' : 'rgba(245,158,11,0.22)',
                  color: blockSharing ? '#34d399' : '#fbbf24',
                }}
              >
                {blockSharing ? 'Hotspot Sharing: OFF (TTL=1)' : 'Hotspot Sharing: ON (Allowed)'}
              </span>
              <div className="mt-sharing-node"><NetworkIcon size={20} /></div>
            </div>
            <p style={{ margin: 0, fontSize: '.82rem', color: 'var(--an-ink)' }}>
              {blockSharing
                ? 'Hotspot sharing is OFF — clients CANNOT share their paid ticket via phone Wi-Fi hotspot or Bluetooth tethering.'
                : 'Hotspot sharing is ON — clients CAN share their internet connection with other devices via Wi-Fi or Bluetooth.'}
            </p>
          </div>

          <div className="mt-stack" style={{ gap: 8 }}>
            <label className={`mt-radio-card${blockSharing ? ' mt-radio-card-active' : ''}`} style={{ padding: '13px 14px', alignItems: 'flex-start' }}>
              <input type="radio" name="sharing_mode" checked={blockSharing} onChange={() => setBlockSharing(true)} style={{ width: 16, minHeight: 0, marginTop: 3 }} />
              <span>
                <strong style={{ display: 'block', color: 'var(--an-ink)' }}>Turn Off Hotspot Sharing (Recommended)</strong>
                <small style={{ color: 'var(--an-muted)', fontWeight: 500 }}>Applies a RouterOS mangle TTL=1 rule so tethered devices cannot piggyback on 1 ticket.</small>
              </span>
            </label>
            <label className={`mt-radio-card${!blockSharing ? ' mt-radio-card-active' : ''}`} style={{ padding: '13px 14px', alignItems: 'flex-start' }}>
              <input type="radio" name="sharing_mode" checked={!blockSharing} onChange={() => setBlockSharing(false)} style={{ width: 16, minHeight: 0, marginTop: 3 }} />
              <span>
                <strong style={{ display: 'block', color: 'var(--an-ink)' }}>Turn On Hotspot Sharing</strong>
                <small style={{ color: 'var(--an-muted)', fontWeight: 500 }}>Removes the TTL=1 mangle rule so connected clients can tether freely.</small>
              </span>
            </label>
          </div>

          <div className="mt-warn-card">
            <div>
              <strong>Bridge Mode Access Points</strong>
              <p>If you have external Access Points connected in bridge mode, add their MAC addresses in IP Bindings with type <strong>Bypassed</strong>.</p>
            </div>
            <button type="button" className="an-button an-button-secondary" style={{ fontSize: '.8rem' }} onClick={() => setView('bindings')}>
              Go to IP Bindings →
            </button>
          </div>

          <button
            type="button"
            className="mt-cta-primary"
            disabled={saving}
            onClick={() => submitAction({ action: 'update_sharing', block_sharing: blockSharing })}
          >
            {saving ? 'Applying Rule…' : 'Save Sharing Security'}
          </button>
        </div>
      ) : view === 'trial' ? (
        <div className="mt-stack">
          <ToggleSwitch
            checked={trialForm.enable_trial}
            onChange={(val) =>
              setTrialForm((p) => ({
                ...p,
                enable_trial: val,
                trial_uptime: p.trial_uptime || '3m',
              }))
            }
            label="Enable Internet Free Trial"
            sublabel="Default: 3 min · Shows a 'Try Free Internet Trial' link directly on the captive portal login card"
          />

          <div className="an-grid an-grid-two">
            <label>
              Trial Duration (minutes — custom number)
              <input
                type="number"
                inputMode="numeric"
                min="1"
                max="1440"
                value={trialMinutesInput(trialForm.trial_uptime)}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, '');
                  setTrialForm((p) => ({
                    ...p,
                    trial_uptime: digits ? `${Math.min(Math.max(Number(digits), 1), 1440)}m` : '',
                  }));
                }}
                placeholder="3"
              />
            </label>
            <label>
              Reset Window (per device MAC)
              <input
                type="text"
                value={trialForm.trial_reset}
                onChange={(e) => setTrialForm((p) => ({ ...p, trial_reset: e.target.value }))}
                placeholder="1d"
              />
            </label>
          </div>

          <div className="mt-plan-chips">
            {TRIAL_UPTIMES.map((u) => (
              <button
                key={u}
                type="button"
                className={`mt-plan-chip${trialForm.trial_uptime === u ? ' mt-plan-chip-active' : ''}`}
                onClick={() => setTrialForm((p) => ({ ...p, trial_uptime: u }))}
              >
                {u}
              </button>
            ))}
            {TRIAL_RESETS.map((r) => (
              <button
                key={r}
                type="button"
                className={`mt-plan-chip${trialForm.trial_reset === r ? ' mt-plan-chip-active' : ''}`}
                onClick={() => setTrialForm((p) => ({ ...p, trial_reset: r }))}
              >
                Reset {r}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="mt-cta-primary"
            disabled={saving}
            onClick={() => submitAction({ action: 'update_trial', ...trialForm, trial_uptime: trialForm.trial_uptime || '3m' })}
          >
            {saving ? 'Saving Trial…' : 'Save Free Trial Settings'}
          </button>
        </div>
      ) : view === 'bindings' ? (
        <div className="mt-stack">
          <div className="an-grid an-grid-two">
            <label>
              Binding Type
              <select value={bindingForm.type} onChange={(e) => setBindingForm((p) => ({ ...p, type: e.target.value }))}>
                <option value="bypassed">Bypassed (No voucher needed — APs/Staff)</option>
                <option value="blocked">Blocked (Deny internet)</option>
                <option value="regular">Regular (Standard portal)</option>
              </select>
            </label>
            <label>
              MAC Address
              <input
                type="text"
                value={bindingForm.mac_address}
                onChange={(e) => setBindingForm((p) => ({ ...p, mac_address: e.target.value.toUpperCase() }))}
                placeholder="AA:BB:CC:DD:EE:FF"
              />
            </label>
            <label>
              IP Address <span className="an-optional">optional</span>
              <input
                type="text"
                value={bindingForm.address}
                onChange={(e) => setBindingForm((p) => ({ ...p, address: e.target.value }))}
                placeholder="192.168.88.50"
              />
            </label>
            <label>
              Comment <span className="an-optional">optional</span>
              <input
                type="text"
                value={bindingForm.comment}
                onChange={(e) => setBindingForm((p) => ({ ...p, comment: e.target.value }))}
                placeholder="e.g. Lobby Access Point"
              />
            </label>
          </div>

          <button
            type="button"
            className="mt-cta-primary"
            disabled={saving || (!bindingForm.mac_address.trim() && !bindingForm.address.trim())}
            onClick={async () => {
              await submitAction({ action: 'ip_binding_add', ...bindingForm });
              setBindingForm({ mac_address: '', address: '', type: 'bypassed', comment: '' });
            }}
          >
            <PlusIcon size={16} /> {saving ? 'Adding Binding…' : 'Save IP Binding'}
          </button>

          {(liveState?.ip_bindings || []).length > 0 && (
            <div className="mt-stack" style={{ gap: 8 }}>
              <strong style={{ fontSize: '.84rem', color: 'var(--an-muted)' }}>Active IP Bindings ({liveState.ip_bindings.length})</strong>
              {liveState.ip_bindings.map((b) => (
                <div key={b.id} className="mt-ticket-card" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className={`mt-router-chip ${b.type === 'bypassed' ? 'mt-chip-online' : b.type === 'blocked' ? 'mt-chip-offline' : ''}`}>
                        {b.type}
                      </span>
                      <strong style={{ fontSize: '.86rem', fontFamily: 'monospace' }}>{b.mac_address || b.address}</strong>
                    </div>
                    <div className="mt-ticket-meta">
                      {b.address && b.mac_address && <span>{b.address}</span>}
                      {b.comment && <span>· {b.comment}</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="mt-icon-btn"
                    style={{ width: 34, height: 34, color: '#fb7185' }}
                    aria-label="Delete IP binding"
                    disabled={saving}
                    onClick={() => submitAction({ action: 'ip_binding_delete', binding_id: b.id })}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-stack">
          {(liveState?.wireless || []).length === 0 ? (
            <p style={{ margin: 0, fontSize: '.85rem', color: 'var(--an-muted)' }}>
              No built-in Wi-Fi radios detected on this router (wired-only MikroTik or external APs).
            </p>
          ) : (
            <div className="mt-wifi-radios">
              {liveState.wireless.map((w) => (
                <div key={w.id} className="mt-wifi-radio-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <strong style={{ fontSize: '.86rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <WifiIcon size={15} /> {w.name}
                    </strong>
                    <span className="mt-router-chip">{w.driver === 'wifi' ? 'Wi-Fi 6' : 'Wireless'}</span>
                  </div>
                  <input
                    type="text"
                    value={ssidEdits[w.id] ?? w.ssid ?? ''}
                    onChange={(e) => setSsidEdits((p) => ({ ...p, [w.id]: e.target.value }))}
                    placeholder="Wi-Fi network name"
                    maxLength={32}
                  />
                  <button
                    type="button"
                    className="an-button an-button-primary"
                    style={{ minHeight: 38, fontSize: '.8rem' }}
                    disabled={saving || !String(ssidEdits[w.id] || '').trim()}
                    onClick={() =>
                      submitAction({
                        action: 'update_wifi_ssid',
                        interface_id: w.id,
                        driver: w.driver,
                        ssid: ssidEdits[w.id],
                      })
                    }
                  >
                    Save Wi-Fi Name
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Sleek Reboot Confirmation Modal (MikroTicket Reboot Sheet) */}
      {showRebootModal && (
        <div className="mt-modal-backdrop" role="dialog" aria-modal="true" aria-label="Confirm router reboot">
          <div className="mt-modal-card" style={{ textAlign: 'center', justifyItems: 'center' }}>
            <div style={{ width: 64, height: 64, borderRadius: 999, background: 'rgba(216, 27, 83, 0.16)', color: '#fb3f74', display: 'grid', placeItems: 'center' }}>
              <RefreshIcon size={30} />
            </div>
            <strong style={{ fontSize: '1.15rem' }}>Restart {router.name}?</strong>
            <p style={{ margin: 0, fontSize: '.84rem', color: 'var(--an-muted)', lineHeight: 1.5 }}>
              Connected Wi-Fi users will briefly disconnect while the router reboots. Cloud VPN reconnects automatically in ~45 seconds.
            </p>
            <button
              type="button"
              className="mt-cta-primary"
              style={{ width: '100%' }}
              disabled={saving}
              onClick={async () => {
                setShowRebootModal(false);
                await submitAction({ action: 'reboot' }, { skipReload: true });
              }}
            >
              {saving ? 'Rebooting…' : 'Reboot'}
            </button>
            <button
              type="button"
              className="an-text-link"
              style={{ background: 'none', border: 0, padding: '6px 12px', cursor: 'pointer', fontSize: '.86rem' }}
              onClick={() => setShowRebootModal(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
