'use client';

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { createPaymentHeaders } from '../../lib/payment-client';
import {
  CheckIcon,
  CpuIcon,
  EditPencilIcon,
  GlobeIcon,
  NetworkIcon,
  PlusIcon,
  RefreshIcon,
  ShieldIcon,
  TicketIcon,
  TrashIcon,
  WifiIcon,
} from '../components/Icons';
import { haptic } from '../../lib/haptics';
import OperatorWifiAutoSetup from './OperatorWifiAutoSetup';
import OperatorRouterConfigPanel from './OperatorRouterConfigPanel';
import TutorialVideoCard from '../components/TutorialVideoCard';

function formatLastSeen(ts) {
  if (!ts) return 'Never seen';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return 'Never seen';
  const diffMs = Date.now() - d.getTime();
  if (diffMs < 60000) return 'Just now';
  if (diffMs < 3600000) return `${Math.floor(diffMs / 60000)}m ago`;
  if (diffMs < 86400000) return `${Math.floor(diffMs / 3600000)}h ago`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function operatorApi(url, options = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Sign in to manage your routers.');
  const response = await fetch(url, {
    ...options,
    headers: {
      ...createPaymentHeaders(session.access_token),
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Request failed.');
  return payload;
}

export default function OperatorFleetTab({
  routers = [],
  locations = [],
  selectedRouterId = '',
  initialConfigRouterId = '',
  initialConfigView = 'menu',
  onClearInitialConfig = () => {},
  onSelectRouter = () => {},
  onRefreshAll = () => {},
  onOpenVouchers = () => {},
  onTestResult = () => {},
}) {
  const [setupOpen, setSetupOpen] = useState(routers.length === 0);
  const [setupMode, setSetupMode] = useState('wifi'); // 'wifi' | 'zerotouch' | 'manual'
  const [wifiTargetRouter, setWifiTargetRouter] = useState(null);
  const [configuringRouter, setConfiguringRouter] = useState(null);
  const [configuringView, setConfiguringView] = useState('menu');
  const [showMoreOptions, setShowMoreOptions] = useState(false);

  // Zero-touch 1-line onboarding form
  const [onboardForm, setOnboardForm] = useState({
    router_name: '',
    location_id: '',
    setup_preset: 'quick_ticket',
    dns_name: 'hotspot.africannetwork.net',
    dns_servers: '1.1.1.1,8.8.8.8',
  });
  const [onboardBusy, setOnboardBusy] = useState(false);
  const [bootstrapResult, setBootstrapResult] = useState(null);
  const [checkingRouterId, setCheckingRouterId] = useState('');
  const [verifiedOnline, setVerifiedOnline] = useState(false);
  const [liveTelemetry, setLiveTelemetry] = useState({});

  // Manual router add/edit form
  const [editingRouter, setEditingRouter] = useState(null);
  const [manualForm, setManualForm] = useState({
    name: '',
    identity: '',
    location_id: '',
    connection_mode: 'direct',
    ip_address: '',
    port: 443,
    username: 'admin',
    password: '',
    use_ssl: true,
    dns_name: 'hotspot.mycollectivesub.net',
    hotspot_server_name: 'hotspot1',
  });
  const [manualBusy, setManualBusy] = useState(false);
  const [pollingScript, setPollingScript] = useState('');

  // Location add/edit form
  const [locationsOpen, setLocationsOpen] = useState(false);
  const [showLocationForm, setShowLocationForm] = useState(false);
  const [editingLocation, setEditingLocation] = useState(null);
  const [locForm, setLocForm] = useState({
    name: '',
    address: '',
    latitude: '6.5243793',
    longitude: '3.3792057',
    coverage_radius_meters: 150,
  });
  const [gpsDetecting, setGpsDetecting] = useState(false);
  const [locBusy, setLocBusy] = useState(false);

  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (routers.length === 0) setSetupOpen(true);
  }, [routers.length]);

  useEffect(() => {
    if (initialConfigRouterId && routers.length > 0) {
      const target = routers.find((r) => r.id === initialConfigRouterId);
      if (target) {
        setConfiguringRouter(target);
        setConfiguringView(initialConfigView || 'menu');
        setSetupOpen(false);
        onClearInitialConfig();
      }
    }
  }, [initialConfigRouterId, initialConfigView, routers, onClearInitialConfig]);

  // Auto-poll router status while waiting for the user to paste the 1-line command
  useEffect(() => {
    const waitingId = bootstrapResult?.router?.id;
    if (!waitingId || verifiedOnline) return;
    const matched = routers.find((r) => r.id === waitingId);
    if (matched?.status === 'online' && matched?.onboarding_status === 'active') {
      setVerifiedOnline(true);
      return;
    }
    const timer = setInterval(() => {
      onRefreshAll();
    }, 6000);
    return () => clearInterval(timer);
  }, [bootstrapResult?.router?.id, verifiedOnline, routers, onRefreshAll]);

  async function copyText(value, label) {
    try {
      await navigator.clipboard.writeText(value);
      haptic('success');
      setNotice(`Copied ${label}.`);
      setError('');
    } catch {
      setNotice(`Select and copy the ${label} shown below.`);
    }
  }

  async function handleGenerateBootstrap(event) {
    event.preventDefault();
    if (!onboardForm.router_name.trim() || onboardBusy) return;
    setOnboardBusy(true);
    setError('');
    setNotice('');
    setVerifiedOnline(false);
    try {
      const result = await operatorApi('/api/operators/routers/onboard', {
        method: 'POST',
        body: JSON.stringify({
          router_name: onboardForm.router_name.trim(),
          location_id: onboardForm.location_id || null,
          dns_name: onboardForm.dns_name.trim() || 'hotspot.africannetwork.net',
          dns_servers: onboardForm.dns_servers.trim() || '1.1.1.1,8.8.8.8',
          setup_preset: onboardForm.setup_preset,
          preserve_existing: onboardForm.setup_preset === 'existing',
        }),
      });
      setBootstrapResult(result);
      setNotice(`1-line command ready for "${result.router.name}".`);
      if (result.router?.id) onSelectRouter(result.router.id);
      await onRefreshAll();
    } catch (err) {
      haptic('error');
      setError(err.message);
    } finally {
      setOnboardBusy(false);
    }
  }

  async function handleRefreshBootstrapForRouter(router) {
    setError('');
    setNotice('');
    setSetupOpen(true);
    setSetupMode('zerotouch');
    setVerifiedOnline(false);
    setOnboardBusy(true);
    try {
      const result = await operatorApi('/api/operators/routers/onboard', {
        method: 'POST',
        body: JSON.stringify({
          router_id: router.id,
          preserve_existing: true,
        }),
      });
      setBootstrapResult(result);
      setNotice(`Fresh setup command ready for "${router.name}".`);
      await onRefreshAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setOnboardBusy(false);
    }
  }

  async function handleShowPollingScript(router) {
    setError('');
    setNotice('');
    try {
      const result = await operatorApi(`/api/operators/routers/polling-script?router_id=${encodeURIComponent(router.id)}`);
      setSetupOpen(true);
      setSetupMode('manual');
      setPollingScript(result.script || '');
      setNotice(`Polling script loaded for "${router.name}".`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleCheckConnection(routerId, routerName = 'Router') {
    if (!routerId) return;
    setCheckingRouterId(routerId);
    setError('');
    setNotice('');
    try {
      const data = await operatorApi(`/api/operators/routers/test-connection?router_id=${encodeURIComponent(routerId)}`);
      onTestResult(routerId, data);
      if (data.connected) {
        haptic('success');
        if (bootstrapResult?.router?.id === routerId) setVerifiedOnline(true);
        if (data.router) {
          setLiveTelemetry((prev) => ({
            ...prev,
            [routerId]: {
              ...data.router,
              duration_ms: data.duration_ms,
              profiles: data.profiles || [],
              active_sessions_count: data.active_sessions_count ?? null,
              vouchers_count: data.vouchers_count ?? null,
              plans_count: data.plans_count ?? (data.profiles?.length || 0),
              checkedAt: Date.now(),
            },
          }));
        }
        setNotice(
          data.router
            ? `${routerName} is online (${data.router.model}, RouterOS ${data.router.version}, ${data.duration_ms}ms).`
            : `${routerName} is online.`
        );
      } else {
        haptic('error');
        setError(data.error || `${routerName} is offline or not reachable yet.`);
      }
      await onRefreshAll();
    } catch (err) {
      haptic('error');
      setError(err.message);
    } finally {
      setCheckingRouterId('');
    }
  }

  async function handleSaveManualRouter(event) {
    event.preventDefault();
    if (manualBusy) return;
    setManualBusy(true);
    setError('');
    setNotice('');
    setPollingScript('');
    try {
      const isEdit = Boolean(editingRouter);
      const payload = isEdit ? { id: editingRouter.id, ...manualForm } : manualForm;
      const result = await operatorApi('/api/operators/routers', {
        method: isEdit ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      haptic('success');
      setNotice(isEdit ? `Updated "${result.router.name}".` : `Added "${result.router.name}".`);
      if (result.polling_script) {
        setPollingScript(result.polling_script);
      } else {
        setEditingRouter(null);
        setSetupOpen(false);
        setManualForm({
          name: '',
          identity: '',
          location_id: locations[0]?.id || '',
          connection_mode: 'direct',
          ip_address: '',
          port: 443,
          username: 'admin',
          password: '',
          use_ssl: true,
          dns_name: 'hotspot.mycollectivesub.net',
          hotspot_server_name: 'hotspot1',
        });
      }
      if (result.router?.id) onSelectRouter(result.router.id);
      await onRefreshAll();
    } catch (err) {
      haptic('error');
      setError(err.message);
    } finally {
      setManualBusy(false);
    }
  }

  async function handleDeleteRouter(router) {
    if (!window.confirm(`Remove router "${router.name}"? This also removes its cloud tunnel registration.`)) return;
    setError('');
    setNotice('');
    try {
      await operatorApi(`/api/operators/routers?id=${encodeURIComponent(router.id)}`, { method: 'DELETE' });
      if (bootstrapResult?.router?.id === router.id) setBootstrapResult(null);
      setNotice(`Removed "${router.name}".`);
      await onRefreshAll();
    } catch (err) {
      setError(err.message);
    }
  }

  function handleDetectGps() {
    if (!navigator.geolocation) {
      setError('Geolocation is not supported by your browser.');
      return;
    }
    setGpsDetecting(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocForm((prev) => ({
          ...prev,
          latitude: pos.coords.latitude.toFixed(7),
          longitude: pos.coords.longitude.toFixed(7),
        }));
        setGpsDetecting(false);
        setNotice('GPS coordinates detected.');
      },
      (err) => {
        setGpsDetecting(false);
        setError(`Could not get GPS coordinates: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function handleSaveLocation(event) {
    event.preventDefault();
    if (locBusy) return;
    setLocBusy(true);
    setError('');
    setNotice('');
    try {
      const isEdit = Boolean(editingLocation);
      const payload = isEdit ? { id: editingLocation.id, ...locForm } : locForm;
      await operatorApi('/api/operators/locations', {
        method: isEdit ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      setShowLocationForm(false);
      setEditingLocation(null);
      setNotice(isEdit ? 'Location updated.' : 'Location created.');
      await onRefreshAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setLocBusy(false);
    }
  }

  async function handleDeleteLocation(loc) {
    if (!window.confirm(`Delete location "${loc.name}"? Assigned routers will be unlinked.`)) return;
    setError('');
    setNotice('');
    try {
      await operatorApi(`/api/operators/locations?id=${encodeURIComponent(loc.id)}`, { method: 'DELETE' });
      setNotice(`Deleted location "${loc.name}".`);
      await onRefreshAll();
    } catch (err) {
      setError(err.message);
    }
  }

  const onlineCount = routers.filter((r) => r.status === 'online').length;

  return (
    <div className="mt-stack" id="connection">
      {/* MikroTicket Routers Header */}
      <div className="mt-topbar">
        <div className="mt-topbar-left">
          <div className="mt-avatar-ring" aria-hidden="true">
            <div className="mt-avatar-inner"><NetworkIcon size={18} /></div>
          </div>
          <div>
            <h2 className="mt-topbar-title">Routers</h2>
            <p className="mt-topbar-sub">
              {routers.length === 0
                ? 'Connect your first MikroTik in 1 step'
                : `${onlineCount} of ${routers.length} online`}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="an-button an-button-primary"
          style={{ padding: '8px 14px', fontSize: '.84rem' }}
          onClick={() => {
            setEditingRouter(null);
            setWifiTargetRouter(null);
            setBootstrapResult(null);
            setSetupMode('wifi');
            setSetupOpen((v) => !v);
          }}
        >
          <PlusIcon size={15} /> {setupOpen ? 'Close' : 'Add router'}
        </button>
      </div>

      {notice && <p role="status" className="an-form-status">{notice}</p>}
      {error && <p role="alert" className="an-form-error">{error}</p>}

      {/* Simplified Add / Connect Router Card */}
      {setupOpen && (
        <section className="mt-card an-form-card" aria-labelledby="easy-router-setup-title">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <h3 id="easy-router-setup-title" style={{ margin: 0, fontSize: '1.02rem' }}>
                {editingRouter ? `Edit ${editingRouter.name}` : 'Connect a MikroTik Router'}
              </h3>
              <p style={{ margin: '3px 0 0', fontSize: '.82rem', color: 'var(--an-muted)' }}>
                {setupMode === 'wifi'
                  ? 'Connected to the MikroTik Wi-Fi? Apply cloud tunnel, SSL, MAC-cookie & expiry automatically.'
                  : setupMode === 'zerotouch'
                    ? 'No static IP needed — works behind Starlink, 4G/5G, and ISP NAT.'
                    : 'Connect directly via Public IP / DDNS or Polling script.'}
              </p>
            </div>
          </div>

          {/* Clean 2-Tab Switch: Connect via Wi-Fi | 1-Line WinBox */}
          {!editingRouter && (
            <>
              <TutorialVideoCard variant="compact" />
              <div className="mt-seg-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={setupMode === 'wifi'}
                  className={`mt-seg-tab${setupMode === 'wifi' ? ' mt-seg-tab-active' : ''}`}
                  onClick={() => { setSetupMode('wifi'); setPollingScript(''); setBootstrapResult(null); }}
                >
                  Wi-Fi Auto-Setup
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={setupMode === 'zerotouch'}
                  className={`mt-seg-tab${setupMode === 'zerotouch' ? ' mt-seg-tab-active' : ''}`}
                  onClick={() => { setSetupMode('zerotouch'); setPollingScript(''); }}
                >
                  1-Line WinBox
                </button>
              </div>
            </>
          )}

          {/* MikroTicket-Style Direct Wi-Fi Auto-Setup */}
          {setupMode === 'wifi' && !editingRouter && (
            <OperatorWifiAutoSetup
              locations={locations}
              targetRouter={wifiTargetRouter}
              onClearTargetRouter={() => setWifiTargetRouter(null)}
              onSwitchToOneLine={() => setSetupMode('zerotouch')}
              onOpenVouchers={onOpenVouchers}
              onSuccess={async (result) => {
                if (result?.router?.id) onSelectRouter(result.router.id);
                setNotice(
                  result?.autoSetupOk
                    ? `"${result?.router?.name || 'Router'}" ${result?.reconnected ? 'reconnected' : 'connected'} and verified online!`
                    : `"${result?.router?.name || 'Router'}" configured over Wi-Fi — tap Check Online once the router has internet.`
                );
                await onRefreshAll();
              }}
            />
          )}

          {/* Zero-Touch 1-Line Cloud Setup */}
          {setupMode === 'zerotouch' && (
            bootstrapResult ? (
              <div className="mt-stack">
                {verifiedOnline ? (
                  <div className="an-form-status" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                    <span><strong>{bootstrapResult.router?.name}</strong> is online and ready!</span>
                    <button
                      type="button"
                      className="an-button an-button-primary"
                      onClick={() => onOpenVouchers(bootstrapResult.router?.id)}
                    >
                      <TicketIcon size={16} /> Create vouchers
                    </button>
                  </div>
                ) : (
                  <div className="an-note">
                    <ShieldIcon size={18} />
                    <p>
                      {bootstrapResult.awaiting_vps
                        ? 'Router saved and waiting for a Cloud VPS hub. You can still paste this command once the hub is ready.'
                        : <>Waiting for <strong>{bootstrapResult.router?.name}</strong> to check in (auto-refreshing every 6s)…</>}
                    </p>
                  </div>
                )}

                <ol className="mt-step-list">
                  <li className="mt-step-item">
                    <span className="mt-step-num">1</span>
                    <span>Open <strong>WinBox</strong> on your MikroTik and click <strong>New Terminal</strong>.</span>
                  </li>
                  <li className="mt-step-item">
                    <span className="mt-step-num">2</span>
                    <span>Copy the 1-line command below, paste it into Terminal, and press <strong>Enter</strong>.</span>
                  </li>
                  <li className="mt-step-item">
                    <span className="mt-step-num">3</span>
                    <span>Wait ~10 seconds, then tap <strong>Check If Online</strong>.</span>
                  </li>
                </ol>

                <pre className="an-owner-script">{bootstrapResult.bootstrap?.one_line_command}</pre>

                <button
                  type="button"
                  className="mt-cta-primary"
                  onClick={() => copyText(bootstrapResult.bootstrap?.one_line_command || '', '1-line setup command')}
                >
                  Copy 1-Line Setup Command
                </button>

                <div className="an-actions">
                  <button
                    type="button"
                    className="an-button an-button-secondary"
                    disabled={checkingRouterId === bootstrapResult.router?.id}
                    onClick={() => handleCheckConnection(bootstrapResult.router?.id, bootstrapResult.router?.name)}
                  >
                    <RefreshIcon size={15} />{' '}
                    {checkingRouterId === bootstrapResult.router?.id ? 'Checking…' : 'Check If Online'}
                  </button>
                  <button
                    type="button"
                    className="an-button an-button-secondary"
                    onClick={() => {
                      setBootstrapResult(null);
                      setVerifiedOnline(false);
                      setOnboardForm((p) => ({ ...p, router_name: '' }));
                    }}
                  >
                    Add Another Router
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleGenerateBootstrap} className="mt-stack">
                <label>
                  Router Name
                  <input
                    type="text"
                    value={onboardForm.router_name}
                    onChange={(e) => setOnboardForm((p) => ({ ...p, router_name: e.target.value }))}
                    placeholder="e.g. Ikeja Cafe or Main Hotspot"
                    maxLength={100}
                    required
                  />
                </label>

                <div>
                  <button
                    type="button"
                    className="an-text-link"
                    style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: '.82rem' }}
                    onClick={() => setShowMoreOptions((v) => !v)}
                  >
                    {showMoreOptions ? '▾ Hide extra options' : '▸ Extra options (Site, Existing vs Brand-New, DNS)'}
                  </button>
                  {showMoreOptions && (
                    <div className="mt-stack" style={{ marginTop: 12 }}>
                      <div className="an-grid an-grid-two">
                        <label>
                          Site / Location (optional)
                          <select
                            value={onboardForm.location_id}
                            onChange={(e) => setOnboardForm((p) => ({ ...p, location_id: e.target.value }))}
                          >
                            <option value="">No location assigned</option>
                            {locations.map((loc) => (
                              <option key={loc.id} value={loc.id}>{loc.name}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Hotspot Login DNS
                          <input
                            type="text"
                            value={onboardForm.dns_name}
                            onChange={(e) => setOnboardForm((p) => ({ ...p, dns_name: e.target.value }))}
                            placeholder="hotspot.mycollectivesub.net"
                          />
                        </label>
                      </div>

                      <div className="mt-radio-row" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))' }}>
                        <label className={`mt-radio-card${onboardForm.setup_preset === 'quick_ticket' ? ' mt-radio-card-active' : ''}`} style={{ alignItems: 'flex-start' }}>
                          <input
                            type="radio"
                            name="router_setup_preset"
                            checked={onboardForm.setup_preset === 'quick_ticket'}
                            onChange={() => setOnboardForm((p) => ({ ...p, setup_preset: 'quick_ticket' }))}
                            style={{ width: 16, minHeight: 0, marginTop: 2 }}
                          />
                          <span style={{ display: 'grid', gap: 3 }}>
                            <span>MikroTicket Style</span>
                            <span className="mt-rec-badge">Recommended</span>
                          </span>
                        </label>
                        <label className={`mt-radio-card${onboardForm.setup_preset === 'african_network' ? ' mt-radio-card-active' : ''}`}>
                          <input
                            type="radio"
                            name="router_setup_preset"
                            checked={onboardForm.setup_preset === 'african_network'}
                            onChange={() => setOnboardForm((p) => ({ ...p, setup_preset: 'african_network' }))}
                            style={{ width: 16, minHeight: 0 }}
                          />
                          <span>African Network</span>
                        </label>
                        <label className={`mt-radio-card${onboardForm.setup_preset === 'existing' ? ' mt-radio-card-active' : ''}`}>
                          <input
                            type="radio"
                            name="router_setup_preset"
                            checked={onboardForm.setup_preset === 'existing'}
                            onChange={() => setOnboardForm((p) => ({ ...p, setup_preset: 'existing' }))}
                            style={{ width: 16, minHeight: 0 }}
                          />
                          <span>Keep existing</span>
                        </label>
                      </div>
                      {onboardForm.setup_preset !== 'existing' && (
                        <label>
                          Upstream DNS Servers
                          <input
                            type="text"
                            value={onboardForm.dns_servers}
                            onChange={(e) => setOnboardForm((p) => ({ ...p, dns_servers: e.target.value }))}
                            placeholder="1.1.1.1,8.8.8.8"
                          />
                        </label>
                      )}
                    </div>
                  )}
                </div>

                <button type="submit" className="mt-cta-primary" disabled={onboardBusy}>
                  {onboardBusy ? 'Generating command…' : 'Get 1-Line Setup Command'}
                </button>
              </form>
            )
          )}

          {!editingRouter && setupMode !== 'manual' && (
            <div style={{ textAlign: 'center', paddingTop: 2 }}>
              <button
                type="button"
                className="an-text-link"
                style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: '.78rem', color: 'var(--an-muted)' }}
                onClick={() => { setSetupMode('manual'); setBootstrapResult(null); }}
              >
                Advanced: Connect via Public IP / Polling instead
              </button>
            </div>
          )}

          {/* Manual Direct / Polling Form */}
          {setupMode === 'manual' && (
            <form onSubmit={handleSaveManualRouter} className="mt-stack">
              <div className="an-grid an-grid-two">
                <label>
                  Router Name
                  <input
                    value={manualForm.name}
                    onChange={(e) => setManualForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="e.g. Office MikroTik"
                    required
                  />
                </label>
                <label>
                  MikroTik Identity
                  <input
                    value={manualForm.identity}
                    onChange={(e) => setManualForm((p) => ({ ...p, identity: e.target.value }))}
                    placeholder="e.g. Office-R1"
                    required
                  />
                </label>
                <label>
                  Site / Location
                  <select
                    value={manualForm.location_id}
                    onChange={(e) => setManualForm((p) => ({ ...p, location_id: e.target.value }))}
                  >
                    <option value="">Unassigned</option>
                    {locations.map((loc) => (
                      <option key={loc.id} value={loc.id}>{loc.name}</option>
                    ))}
                  </select>
                </label>
                {!editingRouter?.is_vps_tunnel && (
                  <label>
                    Connection Mode
                    <select
                      value={manualForm.connection_mode}
                      onChange={(e) => setManualForm((p) => ({ ...p, connection_mode: e.target.value }))}
                    >
                      <option value="direct">Direct REST API (Public IP / DDNS)</option>
                      <option value="polling">Polling Agent (Behind NAT)</option>
                    </select>
                  </label>
                )}
                {!editingRouter?.is_vps_tunnel && manualForm.connection_mode === 'direct' && (
                  <>
                    <label>
                      Public IP or DDNS
                      <input
                        value={manualForm.ip_address}
                        onChange={(e) => setManualForm((p) => ({ ...p, ip_address: e.target.value }))}
                        placeholder="e.g. myrouter.sn.mynetname.net"
                        required
                      />
                    </label>
                    <label>
                      REST Port
                      <input
                        type="number"
                        value={manualForm.port}
                        onChange={(e) => setManualForm((p) => ({ ...p, port: Number(e.target.value) || 443 }))}
                      />
                    </label>
                    <label>
                      API Username
                      <input
                        value={manualForm.username}
                        onChange={(e) => setManualForm((p) => ({ ...p, username: e.target.value }))}
                        required
                      />
                    </label>
                    <label>
                      API Password
                      <input
                        type="password"
                        value={manualForm.password}
                        onChange={(e) => setManualForm((p) => ({ ...p, password: e.target.value }))}
                        placeholder={editingRouter ? 'Leave blank to keep existing' : 'Enter RouterOS password'}
                        required={!editingRouter}
                      />
                    </label>
                  </>
                )}
                <label>
                  Hotspot DNS Name
                  <input
                    value={manualForm.dns_name}
                    onChange={(e) => setManualForm((p) => ({ ...p, dns_name: e.target.value }))}
                  />
                </label>
                <label>
                  Hotspot Server Name
                  <input
                    value={manualForm.hotspot_server_name}
                    onChange={(e) => setManualForm((p) => ({ ...p, hotspot_server_name: e.target.value }))}
                  />
                </label>
              </div>

              {!editingRouter?.is_vps_tunnel && manualForm.connection_mode === 'direct' && (
                <label className="an-checkbox">
                  <input
                    type="checkbox"
                    checked={Boolean(manualForm.use_ssl)}
                    onChange={(e) => setManualForm((p) => ({ ...p, use_ssl: e.target.checked }))}
                  />
                  <span>Use HTTPS REST API (<code>www-ssl</code>)</span>
                </label>
              )}

              <div className="an-actions">
                <button type="submit" className="mt-cta-primary" style={{ flex: 1 }} disabled={manualBusy}>
                  {manualBusy ? 'Saving…' : editingRouter ? 'Save Changes' : 'Add Router'}
                </button>
                {editingRouter && (
                  <button
                    type="button"
                    className="an-button an-button-secondary"
                    onClick={() => {
                      setEditingRouter(null);
                      setSetupOpen(false);
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>

              {pollingScript && (
                <div className="mt-stack">
                  <strong style={{ fontSize: '.86rem' }}>Polling Script (Paste into WinBox Terminal)</strong>
                  <pre className="an-owner-script">{pollingScript}</pre>
                  <button
                    type="button"
                    className="an-button an-button-secondary"
                    onClick={() => copyText(pollingScript, 'polling script')}
                  >
                    Copy Polling Script
                  </button>
                </div>
              )}
            </form>
          )}
        </section>
      )}

      {/* Live DNS, HotSpot Preset, Portal & Free Trial Configuration Drawer */}
      {configuringRouter && (
        <OperatorRouterConfigPanel
          key={`${configuringRouter.id}:${configuringView}`}
          router={configuringRouter}
          initialView={configuringView}
          onClose={() => { setConfiguringRouter(null); setConfiguringView('menu'); }}
          onUpdated={onRefreshAll}
        />
      )}

      {/* MikroTicket Router Cards List */}
      {routers.length === 0 ? (
        <div className="mt-card" style={{ textAlign: 'center', padding: '24px 18px' }}>
          <p style={{ margin: 0, color: 'var(--an-muted)', fontSize: '.9rem' }}>
            No routers connected yet. Enter a name above to get your 1-line setup command.
          </p>
        </div>
      ) : (
        <div className="mt-stack">
          {routers.map((r) => {
            const isOnline = r.status === 'online';
            const isPending = r.onboarding_status === 'pending_bootstrap' || r.onboarding_status === 'awaiting_vps';
            const isSelected = r.id === selectedRouterId;
            const tele = liveTelemetry[r.id];
            const isChecking = checkingRouterId === r.id;
            const canEdit = r.role === 'owner';

            return (
              <article
                key={r.id}
                className={`mt-router-card${isSelected ? ' mt-router-card-selected' : ''}`}
              >
                <div className="mt-router-row">
                  <div className="mt-router-left">
                    <span
                      className={`mt-ring-status ${isOnline ? 'mt-ring-online' : isPending ? 'mt-ring-waiting' : 'mt-ring-offline'}`}
                      style={{ marginTop: 3 }}
                      aria-hidden="true"
                    >
                      <span className="mt-ring-core" />
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: '1.02rem', color: 'var(--an-ink)' }}>{r.name}</strong>
                        <span className={`mt-router-chip ${isOnline ? 'mt-chip-online' : isPending ? 'mt-chip-waiting' : 'mt-chip-offline'}`}>
                          {isOnline ? 'Online' : isPending ? 'Waiting for setup' : 'Offline'}
                        </span>
                      </div>
                      <div className="mt-ticket-meta" style={{ marginTop: 4 }}>
                        <span>{tele?.model || r.model || 'MikroTik'}</span>
                        {(tele?.version || r.ros_version) && <span>· v{tele?.version || r.ros_version}</span>}
                        {r.hardware_serial && <span style={{ fontFamily: 'monospace' }}>· {r.hardware_serial}</span>}
                        {r.locations?.name && <span>· {r.locations.name}</span>}
                        <span>· {formatLastSeen(r.last_seen_at)}</span>
                      </div>
                      {tele && (
                        <div className="mt-ticket-meta" style={{ marginTop: 6 }}>
                          <span className="mt-router-chip mt-chip-online">
                            <CpuIcon size={12} /> CPU {tele.cpuLoad}
                          </span>
                          <span className="mt-router-chip">RAM {tele.freeMemory} free</span>
                          {tele.active_sessions_count != null && (
                            <span className="mt-router-chip">{tele.active_sessions_count} active</span>
                          )}
                          {tele.duration_ms && <span className="mt-router-chip">{tele.duration_ms}ms</span>}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="an-actions" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="an-button an-button-primary"
                    style={{ flex: '1 1 130px', padding: '9px 12px', fontSize: '.84rem' }}
                    onClick={() => onOpenVouchers(r.id)}
                  >
                    <TicketIcon size={15} /> Create vouchers
                  </button>
                  <button
                    type="button"
                    className="an-button an-button-secondary"
                    style={{ flex: '1 1 115px', padding: '9px 12px', fontSize: '.84rem' }}
                    disabled={isChecking}
                    onClick={() => handleCheckConnection(r.id, r.name)}
                  >
                    <RefreshIcon size={15} /> {isChecking ? 'Checking…' : 'Check Online'}
                  </button>
                </div>

                {canEdit && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, paddingTop: 8, borderTop: '1px solid var(--an-border)', fontSize: '.8rem', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="an-text-link"
                      style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 800 }}
                      onClick={() => {
                        setConfiguringRouter(r);
                        setConfiguringView('setup');
                      }}
                    >
                      <ShieldIcon size={13} /> MikroTicket Setup
                    </button>
                    <button
                      type="button"
                      className="an-text-link"
                      style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      onClick={() => {
                        setConfiguringRouter((prev) => (prev?.id === r.id && configuringView === 'menu' ? null : r));
                        setConfiguringView('menu');
                      }}
                    >
                      <GlobeIcon size={13} /> Router Settings
                    </button>
                    <button
                      type="button"
                      className="an-text-link"
                      style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      onClick={() => {
                        setEditingRouter(null);
                        setWifiTargetRouter(r);
                        setSetupOpen(true);
                        setSetupMode('wifi');
                      }}
                    >
                      <WifiIcon size={13} /> Apply via Wi-Fi
                    </button>
                    {r.connection_mode === 'polling' && r.onboarding_status !== 'operator_polling' ? (
                      <button type="button" className="an-text-link" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer' }} onClick={() => handleShowPollingScript(r)}>
                        Polling Script
                      </button>
                    ) : r.onboarding_status !== 'operator_polling' && (r.is_vps_tunnel || isPending) ? (
                      <button type="button" className="an-text-link" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer' }} onClick={() => handleRefreshBootstrapForRouter(r)}>
                        Setup Command
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="an-text-link"
                      style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      onClick={() => {
                        setEditingRouter(r);
                        setManualForm({
                          name: r.name || '',
                          identity: r.identity || '',
                          location_id: r.location_id || '',
                          connection_mode: r.connection_mode || 'direct',
                          ip_address: r.ip_address || '',
                          port: r.port || 443,
                          username: r.username || 'admin',
                          password: '',
                          use_ssl: r.use_ssl !== false,
                          dns_name: r.dns_name || 'hotspot.mycollectivesub.net',
                          hotspot_server_name: r.hotspot_server_name || 'hotspot1',
                        });
                        setSetupOpen(true);
                        setSetupMode('manual');
                      }}
                    >
                      <EditPencilIcon size={13} /> Edit
                    </button>
                    {!isSelected && (
                      <button
                        type="button"
                        className="an-text-link"
                        style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        onClick={() => onSelectRouter(r.id)}
                      >
                        <CheckIcon size={13} /> Set active
                      </button>
                    )}
                    {!r.registration_id && (
                      <button
                        type="button"
                        className="an-text-link"
                        style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: '#dc2626', marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        onClick={() => handleDeleteRouter(r)}
                      >
                        <TrashIcon size={13} /> Remove
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Collapsible Hotspot Locations Card */}
      <section className="mt-card" aria-labelledby="operator-locations-title">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            style={{
              background: 'none',
              border: 0,
              padding: 0,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              font: 'inherit',
              fontWeight: 800,
              color: 'var(--an-ink)',
            }}
            onClick={() => setLocationsOpen((v) => !v)}
          >
            <GlobeIcon size={18} />
            <span id="operator-locations-title">Hotspot Sites ({locations.length})</span>
            <span style={{ fontSize: '.78rem', color: 'var(--an-muted)', fontWeight: 600 }}>
              {locationsOpen ? '▾' : '▸'}
            </span>
          </button>
          <button
            type="button"
            className="an-button an-button-secondary"
            style={{ padding: '6px 12px', fontSize: '.8rem' }}
            onClick={() => {
              setLocationsOpen(true);
              setEditingLocation(null);
              setLocForm({
                name: '',
                address: '',
                latitude: '6.5243793',
                longitude: '3.3792057',
                coverage_radius_meters: 150,
              });
              setShowLocationForm((v) => !v);
            }}
          >
            <PlusIcon size={14} /> Add site
          </button>
        </div>

        {locationsOpen && (
          <div className="mt-stack" style={{ marginTop: 14 }}>
            {showLocationForm && (
              <form onSubmit={handleSaveLocation} className="mt-stack" style={{ padding: 12, borderRadius: 12, background: 'var(--an-inset)', border: '1px solid var(--an-border)' }}>
                <div className="an-grid an-grid-two">
                  <label>
                    Site Name
                    <input
                      value={locForm.name}
                      onChange={(e) => setLocForm((p) => ({ ...p, name: e.target.value }))}
                      placeholder="e.g. Wuse Market Branch"
                      required
                    />
                  </label>
                  <label>
                    Address
                    <input
                      value={locForm.address}
                      onChange={(e) => setLocForm((p) => ({ ...p, address: e.target.value }))}
                      placeholder="Street / neighborhood"
                    />
                  </label>
                  <label>
                    Latitude
                    <input
                      value={locForm.latitude}
                      onChange={(e) => setLocForm((p) => ({ ...p, latitude: e.target.value }))}
                      required
                    />
                  </label>
                  <label>
                    Longitude
                    <input
                      value={locForm.longitude}
                      onChange={(e) => setLocForm((p) => ({ ...p, longitude: e.target.value }))}
                      required
                    />
                  </label>
                </div>
                <div className="an-actions">
                  <button type="button" className="an-button an-button-secondary" onClick={handleDetectGps} disabled={gpsDetecting}>
                    {gpsDetecting ? 'Detecting…' : 'Detect GPS'}
                  </button>
                  <button type="submit" className="an-button an-button-primary" disabled={locBusy}>
                    {locBusy ? 'Saving…' : editingLocation ? 'Update Site' : 'Save Site'}
                  </button>
                  <button type="button" className="an-button an-button-secondary" onClick={() => { setShowLocationForm(false); setEditingLocation(null); }}>
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {locations.length === 0 ? (
              <p style={{ margin: 0, fontSize: '.84rem', color: 'var(--an-muted)' }}>
                No hotspot sites yet. Sites are optional and help group multiple routers.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {locations.map((loc) => (
                  <div
                    key={loc.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      padding: '10px 12px',
                      borderRadius: 12,
                      background: 'var(--an-inset)',
                      border: '1px solid var(--an-border)',
                    }}
                  >
                    <div>
                      <strong style={{ fontSize: '.88rem' }}>{loc.name}</strong>
                      {loc.address && <div style={{ fontSize: '.78rem', color: 'var(--an-muted)' }}>{loc.address}</div>}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="an-text-link"
                        style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: '.8rem' }}
                        onClick={() => {
                          setEditingLocation(loc);
                          setLocForm({
                            name: loc.name || '',
                            address: loc.address || '',
                            latitude: String(loc.latitude ?? '6.5243793'),
                            longitude: String(loc.longitude ?? '3.3792057'),
                            coverage_radius_meters: Number(loc.coverage_radius_meters) || 150,
                          });
                          setShowLocationForm(true);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="an-text-link"
                        style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: '.8rem', color: '#dc2626' }}
                        onClick={() => handleDeleteLocation(loc)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
