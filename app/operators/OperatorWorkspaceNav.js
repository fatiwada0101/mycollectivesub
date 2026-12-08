import Link from 'next/link';
import TutorialVideoCard from '../components/TutorialVideoCard';
import {
  ClockIcon,
  CpuIcon,
  GlobeIcon,
  HomeIcon,
  NetworkIcon,
  PlusIcon,
  ReceiptIcon,
  RefreshIcon,
  ShieldIcon,
  TicketIcon,
  UsersIcon,
  WifiIcon,
} from '../components/Icons';

const destinations = [
  { id: 'overview', label: 'Home', Icon: HomeIcon },
  { id: 'connection', label: 'Routers', Icon: NetworkIcon },
  { id: 'vouchers', label: 'Vouchers', Icon: TicketIcon },
  { id: 'voucher-tools', label: 'Sales', Icon: GlobeIcon },
  { id: 'subscription', label: 'Billing', Icon: ReceiptIcon },
];

export function workspaceSection(hash) {
  const id = String(hash || '').replace(/^#/, '');
  if (['payments', 'owner-contact'].includes(id)) return 'subscription';
  if (id === 'checkout-settings') return 'voucher-tools';
  if (['routers', 'fleet', 'locations', 'setup'].includes(id)) return 'connection';
  if (['factory', 'plans', 'tickets'].includes(id)) return 'vouchers';
  return destinations.some(destination => destination.id === id) ? id : 'overview';
}

function formatShortSeen(ts) {
  if (!ts) return 'Never seen';
  const parsed = Date.parse(ts);
  if (Number.isNaN(parsed)) return 'Never seen';
  const diffMs = Date.now() - parsed;
  if (diffMs < 60_000) return 'Just now';
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`;
  if (diffMs < 86_400_000) return `${Math.floor(diffMs / 3_600_000)}h ago`;
  return new Date(parsed).toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatRouterClock(ts) {
  const d = ts ? new Date(ts) : new Date();
  if (Number.isNaN(d.getTime())) return 'Not synced yet';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}  ${hh}:${min}`;
}

export function OperatorWorkspaceNav({
  section,
  selectedValue = '',
  routerOptions = [],
  registrations = [],
  selected = '',
  changeRouter = () => {},
  onSelectItem,
  isOwner = true,
  hasRegistration = false,
}) {
  const visibleDestinations = !hasRegistration
    ? destinations.filter(({ id }) => ['overview', 'connection', 'vouchers'].includes(id))
    : isOwner
      ? destinations
      : destinations.filter(({ id }) => ['overview', 'vouchers', 'voucher-tools'].includes(id));

  const effectiveOptions = routerOptions.length > 0
    ? routerOptions
    : registrations.map(item => ({
      value: item.id,
      label: item.details?.routerName || 'Router',
      group: 'registration',
    }));

  const currentVal = selectedValue || selected || effectiveOptions[0]?.value || '';
  const handleSelect = value => {
    if (typeof onSelectItem === 'function') {
      onSelectItem(value);
    } else {
      changeRouter(value);
    }
  };

  const fleetOptions = effectiveOptions.filter(o => o.group === 'fleet');
  const regOptions = effectiveOptions.filter(o => o.group !== 'fleet');
  const hasMultipleRouters = effectiveOptions.length > 1;

  return <aside className={`an-workbench-nav an-card${hasMultipleRouters ? '' : ' an-workbench-nav-minimal'}`}>
    <div className={`an-workbench-switcher${hasMultipleRouters ? '' : ' an-desktop-only'}`}>
      {effectiveOptions.length > 0 ? (
        <label>Active router<select value={currentVal} onChange={event => handleSelect(event.target.value)}>
          {fleetOptions.length > 0 && regOptions.length > 0 ? <>
            <optgroup label="My Routers">
              {fleetOptions.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </optgroup>
            <optgroup label="Business Listings">
              {regOptions.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </optgroup>
          </> : effectiveOptions.map(item => (
            <option key={item.value} value={item.value}>{item.label}</option>
          ))}
        </select></label>
      ) : (
        <div>
          <p style={{ margin: 0, fontSize: 12, fontWeight: 700, color: 'var(--an-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Active router</p>
          <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--an-ink)', fontWeight: 600 }}>No router connected</p>
        </div>
      )}
    </div>

    <nav className={visibleDestinations.length <= 3 ? 'an-shared-nav' : undefined} aria-label="Operator workspace">
      {visibleDestinations.map(({ id, label, Icon }) => <a key={id} href={`#${id}`} aria-current={section === id ? 'location' : undefined}>
        <Icon size={20} /><span>{label}</span>
      </a>)}
    </nav>

    <div className="an-desktop-only" style={{ display: 'grid', gap: 6 }}>
      <a href="#connection" className="an-text-link">+ Add router</a>
      <Link href="/operators#registration" className="an-text-link">
        {hasRegistration ? 'Register another listing' : 'List hotspot on market'}
      </Link>
    </div>
  </aside>;
}

export function OperatorOverview({
  routers = [],
  locations = [],
  activeRouter = null,
  activeTelemetry = null,
  pingingRouterId = '',
  onPingRouter = null,
  operatorName = 'Operator',
  registration = null,
  online = false,
  pending = false,
  prepaid = false,
  isOwner = true,
  onSelectRouter = () => {},
  onOpenRouterConfig = null,
  studioTheme = 'midnight',
  onToggleTheme = null,
}) {
  const totalRouters = routers.length;
  const onlineCount = routers.filter(r => r.status === 'online').length;
  const paid = registration ? Date.parse(registration.paid_until) > Date.now() : false;
  const syncing = Boolean(registration?.voucher_sync_at);
  const latest = registration
    ? [...(registration.operator_payments || [])].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0]
    : null;

  // Case 1: Individual operator has one or more routers (MikroTicket Router Dashboard)
  if (activeRouter) {
    const isOnline = activeRouter.status === 'online';
    const isWaiting = activeRouter.onboarding_status === 'pending_bootstrap' || activeRouter.onboarding_status === 'awaiting_vps';
    const isPinging = pingingRouterId === activeRouter.id;
    const modelLabel = activeTelemetry?.model || activeRouter.board_name || activeRouter.model || 'MikroTik Router';
    const versionLabel = activeTelemetry?.version || activeRouter.ros_version || '';
    const cpuPct = activeTelemetry?.cpuPercent ?? (
      typeof activeTelemetry?.cpuLoad === 'string' && /^\d+/.test(activeTelemetry.cpuLoad)
        ? Number.parseInt(activeTelemetry.cpuLoad, 10)
        : null
    );
    const memPct = activeTelemetry?.memoryPercent ?? null;
    const memText = activeTelemetry?.usedMemoryMb != null && activeTelemetry?.totalMemoryMb != null
      ? `${activeTelemetry.usedMemoryMb} / ${activeTelemetry.totalMemoryMb} MB`
      : activeTelemetry?.freeMemory && activeTelemetry.freeMemory !== 'unknown'
        ? `${activeTelemetry.freeMemory} free`
        : 'Not checked';
    const activeCount = activeTelemetry?.active_sessions_count;
    const vouchersCount = activeTelemetry?.vouchers_count;
    const plansCount = activeTelemetry?.plans_count ?? (activeTelemetry?.profiles?.length || 7);
    const initials = (activeRouter.name || 'MT').trim().slice(0, 2).toUpperCase();

    return <section className="mt-stack" id="overview" aria-label="Router overview">
      {/* MikroTicket Top Header Bar */}
      <div className="mt-topbar">
        <div className="mt-topbar-left">
          <div className="mt-avatar-ring" aria-hidden="true">
            <div className="mt-avatar-inner">{initials}</div>
          </div>
          <div style={{ minWidth: 0 }}>
            <h2 className="mt-topbar-title">{activeRouter.name}</h2>
            <p className="mt-topbar-sub">
              {activeRouter.locations?.name || activeRouter.identity || 'MikroTik Hotspot'}
              {activeRouter.is_vps_tunnel ? ' · Cloud WireGuard' : activeRouter.connection_mode === 'polling' ? ' · Polling' : ' · Direct'}
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className={`mt-router-chip ${isOnline ? 'mt-chip-online' : isWaiting ? 'mt-chip-waiting' : 'mt-chip-offline'}`}>
            <span className={`mt-status-dot ${isOnline ? 'mt-dot-online' : isWaiting ? 'mt-dot-waiting' : 'mt-dot-offline'}`} />
            {isOnline ? 'Online' : isWaiting ? 'Setup needed' : 'Offline'}
          </span>
          {onToggleTheme && (
            <button
              type="button"
              className="mt-icon-btn"
              title={studioTheme === 'midnight' ? 'Switch to Daylight theme' : 'Switch to Midnight theme'}
              aria-label="Toggle studio theme"
              onClick={onToggleTheme}
              style={{ fontSize: '.9rem' }}
            >
              {studioTheme === 'midnight' ? '☀' : '☾'}
            </button>
          )}
          {onPingRouter && (
            <button
              type="button"
              className="mt-icon-btn"
              title="Refresh live router status"
              aria-label="Refresh live router status"
              disabled={isPinging}
              onClick={() => onPingRouter(activeRouter.id, activeRouter.name)}
            >
              <RefreshIcon size={18} />
            </button>
          )}
        </div>
      </div>

      {/* Offline / Waiting Warning Card */}
      {!isOnline && (
        <div className="mt-warn-card" role="status">
          <div style={{ flex: '1 1 220px' }}>
            <strong>{isWaiting ? 'Finish setup on your MikroTik' : 'Router is currently offline'}</strong>
            <p>
              {isWaiting
                ? 'Connect via Wi-Fi Auto-Setup or paste the 1-line command in WinBox Terminal, then tap Check.'
                : 'Make sure your MikroTik has internet access, or refresh the connection to sync status.'}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {onPingRouter && (
              <button
                type="button"
                className="an-button an-button-secondary"
                disabled={isPinging}
                onClick={() => onPingRouter(activeRouter.id, activeRouter.name)}
              >
                {isPinging ? 'Checking…' : 'Check now'}
              </button>
            )}
            <a href="#connection" className="an-button an-button-primary">
              {isWaiting ? 'Open setup' : 'Troubleshoot'}
            </a>
          </div>
        </div>
      )}

      {/* Responsive Desktop Bento / Mobile Stack */}
      <div className="mt-bento-two">
        <div className="mt-stack">
          {/* Router Information Hero Card */}
          <div className="mt-card">
            <span style={{ fontSize: '.76rem', fontWeight: 700, color: 'var(--an-muted)' }}>Router information</span>
            <div className="mt-router-meta">
              <span className="mt-router-model">{modelLabel}</span>
              {activeRouter.hardware_serial && <span className="mt-router-chip" style={{ fontFamily: 'monospace' }}>{activeRouter.hardware_serial}</span>}
              {activeRouter.identity && <span className="mt-router-chip">{activeRouter.identity}</span>}
              {versionLabel && <span className="mt-router-chip">{versionLabel}</span>}
              {activeTelemetry?.uptime && activeTelemetry.uptime !== 'unknown' && (
                <span className="mt-router-chip">Up {activeTelemetry.uptime}</span>
              )}
            </div>
            <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span className={`mt-router-chip ${isOnline ? 'mt-chip-online' : 'mt-chip-waiting'}`}>
                <WifiIcon size={14} />
                Cloud Remote Access: <strong>{isOnline ? 'Active' : isWaiting ? 'Waiting for setup' : 'Disconnected'}</strong>
                {activeTelemetry?.duration_ms ? ` · ${activeTelemetry.duration_ms}ms` : ''}
              </span>
              {onOpenRouterConfig ? (
                <button
                  type="button"
                  className="an-text-link"
                  style={{ fontSize: '.82rem' }}
                  onClick={() => onOpenRouterConfig(activeRouter.id)}
                >
                  Router Settings →
                </button>
              ) : (
                <a href="#connection" className="an-text-link" style={{ fontSize: '.82rem' }}>
                  Manage routers →
                </a>
              )}
            </div>
          </div>

          {/* Processor & Memory Telemetry Card */}
          <div className="mt-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: '.8rem', fontWeight: 750, color: 'var(--an-muted)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <CpuIcon size={16} /> Processor &amp; memory
              </span>
              {onPingRouter && (
                <button
                  type="button"
                  className="an-text-link"
                  style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: '.8rem' }}
                  disabled={isPinging}
                  onClick={() => onPingRouter(activeRouter.id, activeRouter.name)}
                >
                  {isPinging ? 'Checking router…' : activeTelemetry ? 'Refresh live telemetry' : 'Load live stats'}
                </button>
              )}
            </div>
            <div className="mt-meter-grid">
              <div className="mt-meter-box">
                <div className="mt-meter-head">
                  <strong>CPU {cpuPct != null ? `${cpuPct}%` : '—'}</strong>
                  <span>{activeTelemetry ? 'Live' : 'Tap refresh'}</span>
                </div>
                <div className="mt-meter-track">
                  <div className="mt-meter-fill" style={{ width: `${cpuPct != null ? Math.max(4, cpuPct) : 0}%` }} />
                </div>
              </div>
              <div className="mt-meter-box">
                <div className="mt-meter-head">
                  <strong>Memory {memPct != null ? `${memPct}%` : ''}</strong>
                  <span>{memText}</span>
                </div>
                <div className="mt-meter-track">
                  <div className="mt-meter-fill mt-meter-fill-mem" style={{ width: `${memPct != null ? Math.max(6, memPct) : 0}%` }} />
                </div>
              </div>
            </div>
          </div>

          {/* Router Date / Last Contact Card */}
          <div className="mt-card mt-card-tight">
            <span style={{ fontSize: '.76rem', fontWeight: 700, color: 'var(--an-muted)' }}>Router clock &amp; last heartbeat</span>
            <div className="mt-time-row" style={{ marginTop: 6 }}>
              <div className="mt-time-value">
                <ClockIcon size={18} />
                <span>{activeRouter.last_seen_at ? formatRouterClock(activeRouter.last_seen_at) : 'Awaiting first contact'}</span>
                <span style={{ fontSize: '.78rem', fontWeight: 600, color: 'var(--an-muted)' }}>
                  ({formatShortSeen(activeRouter.last_seen_at)})
                </span>
              </div>
              {onPingRouter && (
                <button
                  type="button"
                  className="mt-icon-btn"
                  title="Ping router now"
                  disabled={isPinging}
                  onClick={() => onPingRouter(activeRouter.id, activeRouter.name)}
                >
                  <RefreshIcon size={16} />
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="mt-stack">
          {/* 4-Tile KPI Action Grid */}
          <div className="mt-stat-row mt-stat-row-4">
            <a href="#connection" className="mt-stat-tile">
              <span className="mt-stat-icon-green"><UsersIcon size={21} /></span>
              <strong>{activeCount != null ? activeCount : '—'}</strong>
              <span>Active</span>
            </a>
            <a href="#vouchers" className="mt-stat-tile">
              <span className="mt-stat-icon-ink"><TicketIcon size={21} /></span>
              <strong>{vouchersCount != null ? vouchersCount : '—'}</strong>
              <span>Tickets</span>
            </a>
            <a href="#vouchers" className="mt-stat-tile">
              <span className="mt-stat-icon-teal"><ClockIcon size={21} /></span>
              <strong>{plansCount}</strong>
              <span>Plans</span>
            </a>
            <button
              type="button"
              className="mt-stat-tile"
              style={{ cursor: 'pointer', font: 'inherit' }}
              onClick={() => (onOpenRouterConfig ? onOpenRouterConfig(activeRouter.id) : null)}
            >
              <span className="mt-stat-icon-ink"><GlobeIcon size={21} /></span>
              <strong style={{ fontSize: '.95rem', marginTop: 4 }}>Portal</strong>
              <span>DNS &amp; Wi-Fi</span>
            </button>
          </div>

          {/* Quick Router Controls Shortcut Card (MikroTicket Settings + 1-Tap Recommended Setup) */}
          {onOpenRouterConfig && (
            <div className="mt-menu-list">
              <button type="button" className="mt-menu-item" onClick={() => onOpenRouterConfig(activeRouter.id, 'setup')}>
                <span className="mt-menu-item-left">
                  <span className="mt-menu-icon"><ShieldIcon size={17} /></span>
                  <span>
                    <span className="mt-menu-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      Apply MikroTicket Setup <span className="mt-rec-badge">Recommended</span>
                    </span>
                    <span className="mt-menu-sub">Safe 2-step HotSpot, DNS &amp; portal setup (works on fresh or existing routers)</span>
                  </span>
                </span>
                <span className="mt-menu-chevron">›</span>
              </button>
              <button type="button" className="mt-menu-item" onClick={() => onOpenRouterConfig(activeRouter.id, 'menu')}>
                <span className="mt-menu-item-left">
                  <span className="mt-menu-icon"><GlobeIcon size={17} /></span>
                  <span>
                    <span className="mt-menu-title">Router Settings &amp; Captive Portal</span>
                    <span className="mt-menu-sub">Anti-Sharing, Free Trial, Portal Templates, IP Bindings, Wi-Fi &amp; Cut-Off</span>
                  </span>
                </span>
                <span className="mt-menu-chevron">›</span>
              </button>
            </div>
          )}

          {/* Primary Full-Width Signature CTA */}
          <a href="#vouchers" className="mt-cta-primary">
            <PlusIcon size={18} /> Create tickets
          </a>
        </div>
      </div>

      {/* Quick Multi-Router Switcher (when operator has > 1 router) */}
      {totalRouters > 1 && (
        <div className="mt-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <strong style={{ fontSize: '.9rem' }}>Your Routers ({onlineCount}/{totalRouters} online)</strong>
            <a href="#connection" className="an-text-link" style={{ fontSize: '.82rem' }}>+ Add router</a>
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            {routers.map(item => {
              const itemOnline = item.status === 'online';
              const itemWaiting = item.onboarding_status === 'pending_bootstrap' || item.onboarding_status === 'awaiting_vps';
              const isSelected = item.id === activeRouter.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectRouter(item.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 12,
                    border: isSelected ? '1.5px solid var(--an-accent)' : '1px solid var(--an-border)',
                    background: isSelected ? 'var(--an-tint)' : 'var(--an-inset)',
                    cursor: 'pointer',
                    textAlign: 'left',
                    width: '100%',
                    font: 'inherit',
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span className={`mt-status-dot ${itemOnline ? 'mt-dot-online' : itemWaiting ? 'mt-dot-waiting' : 'mt-dot-offline'}`} />
                    <span style={{ minWidth: 0 }}>
                      <strong style={{ display: 'block', fontSize: '.88rem', color: 'var(--an-ink)' }}>{item.name}</strong>
                      <span style={{ fontSize: '.76rem', color: 'var(--an-muted)' }}>
                        {item.model || 'MikroTik'} · {formatShortSeen(item.last_seen_at)}
                      </span>
                    </span>
                  </span>
                  <span className={`mt-router-chip ${itemOnline ? 'mt-chip-online' : itemWaiting ? 'mt-chip-waiting' : 'mt-chip-offline'}`}>
                    {itemOnline ? 'Online' : itemWaiting ? 'Setup' : 'Offline'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {/* App & Router Setup Video Tutorial (Watch or Download MP4) */}
      <TutorialVideoCard variant="operator" />
    </section>;
  }

  // Case 2: Brand-new individual operator with 0 routers & 0 registrations (MikroTicket Home Hub)
  if (!registration) {
    const cleanName = String(operatorName || 'Operator').split('@')[0];
    const initials = cleanName.slice(0, 2).toUpperCase();
    return <section className="mt-stack" id="overview" aria-label="Operator home">
      <div className="mt-topbar">
        <div className="mt-topbar-left">
          <div className="mt-avatar-ring" aria-hidden="true">
            <div className="mt-avatar-inner">{initials}</div>
          </div>
          <div>
            <h2 className="mt-topbar-title">Welcome, {cleanName}</h2>
            <p className="mt-topbar-sub">MikroTik hotspot &amp; voucher studio</p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {onToggleTheme && (
            <button
              type="button"
              className="mt-icon-btn"
              title={studioTheme === 'midnight' ? 'Switch to Daylight theme' : 'Switch to Midnight theme'}
              aria-label="Toggle studio theme"
              onClick={onToggleTheme}
              style={{ fontSize: '.9rem' }}
            >
              {studioTheme === 'midnight' ? '☀' : '☾'}
            </button>
          )}
          <a href="#connection" className="an-button an-button-primary" style={{ padding: '8px 14px', fontSize: '.82rem' }}>
            <PlusIcon size={15} /> Add router
          </a>
        </div>
      </div>

      {/* 4 Compact Summary Tiles */}
      <div className="mt-stat-row mt-stat-row-4">
        <a href="#connection" className="mt-stat-tile">
          <span className="mt-stat-icon-ink"><NetworkIcon size={21} /></span>
          <strong>{totalRouters}</strong>
          <span>Routers</span>
        </a>
        <a href="#connection" className="mt-stat-tile">
          <span className="mt-stat-icon-green"><WifiIcon size={21} /></span>
          <strong>{onlineCount}</strong>
          <span>Online</span>
        </a>
        <a href="#connection" className="mt-stat-tile">
          <span className="mt-stat-icon-teal"><GlobeIcon size={21} /></span>
          <strong>{locations.length}</strong>
          <span>Sites</span>
        </a>
        <a href="#vouchers" className="mt-stat-tile">
          <span className="mt-stat-icon-ink"><TicketIcon size={21} /></span>
          <strong>7</strong>
          <span>Presets</span>
        </a>
      </div>

      {/* Remote Cloud Access Highlight Card */}
      <div className="mt-remote-card">
        <div className="mt-remote-icon"><ShieldIcon size={22} /></div>
        <div className="mt-remote-body">
          <h3>Cloud Remote Access (1-Line Setup)</h3>
          <p>Connect any MikroTik behind Starlink, 4G, or NAT — just paste 1 command in WinBox Terminal.</p>
        </div>
        <a href="#connection" className="mt-remote-action">
          Activate remote access &amp; add router
        </a>
      </div>

      {/* Hero Action Card: Tickets / Vouchers */}
      <div className="mt-hub-action-card">
        <div className="mt-hub-action-head">
          <div className="mt-hub-action-icon"><TicketIcon size={26} /></div>
          <div>
            <h3>Vouchers &amp; Tickets</h3>
            <p>Connect your router once, then create timed or data-capped Wi-Fi vouchers with printable QR cards.</p>
          </div>
        </div>
        <a href="#connection" className="mt-cta-primary">
          <PlusIcon size={18} /> Add my first router
        </a>
      </div>

      {/* App & Router Setup Video Tutorial (Watch or Download MP4) */}
      <TutorialVideoCard variant="operator" />
    </section>;
  }

  // Case 3: Legacy business registration only (keeps full existing behavior in clean styling)
  const next = !isOwner
    ? (registration.role === 'seller' ? ['Open voucher tools', 'vouchers', 'Manage vouchers'] : ['Open your reports', 'voucher-tools', 'View reports'])
    : pending ? ['Track your subscription payment', 'subscription', 'Check payment']
      : !registration.verified_at && prepaid ? ['Connect your MikroTik', 'connection', 'Connect router']
        : !paid ? ['Activate your subscription', 'subscription', 'Open billing']
          : !syncing ? ['Set up voucher sync', 'connection', 'Open router setup']
            : ['Create a voucher batch', 'vouchers', 'Create vouchers'];

  return <section className="mt-stack" id="overview" aria-label="Router overview">
    <div className="mt-topbar">
      <div className="mt-topbar-left">
        <div className="mt-avatar-ring" aria-hidden="true">
          <div className="mt-avatar-inner">{(registration.details?.routerName || 'MT').slice(0, 2).toUpperCase()}</div>
        </div>
        <div>
          <h2 className="mt-topbar-title">{registration.details?.routerName}</h2>
          <p className="mt-topbar-sub">{registration.details?.businessName} · {registration.details?.city}</p>
        </div>
      </div>
      <span className={`mt-router-chip ${online ? 'mt-chip-online' : 'mt-chip-waiting'}`}>
        <span className={`mt-status-dot ${online ? 'mt-dot-online' : 'mt-dot-waiting'}`} />
        {online ? 'Online' : registration.verified_at ? 'Offline' : 'Setup needed'}
      </span>
    </div>

    <div className="mt-hub-action-card">
      <div className="mt-hub-action-head">
        <div className="mt-hub-action-icon"><NetworkIcon size={24} /></div>
        <div>
          <h3>{next[0]}</h3>
          <p>Next step for {registration.details?.routerName}</p>
        </div>
      </div>
      <a href={`#${next[1]}`} className="mt-cta-primary">{next[2]}</a>
    </div>

    <div className="mt-stat-row">
      {isOwner ? <>
        <a href="#connection" className="mt-stat-tile">
          <span className={online ? 'mt-stat-icon-green' : 'mt-stat-icon-ink'}><NetworkIcon size={22} /></span>
          <strong style={{ fontSize: '.95rem' }}>{online ? 'Online' : registration.verified_at ? 'Offline' : 'Setup'}</strong>
          <span>Router</span>
        </a>
        <a href="#subscription" className="mt-stat-tile">
          <span className="mt-stat-icon-teal"><ReceiptIcon size={22} /></span>
          <strong style={{ fontSize: '.95rem' }}>{paid ? 'Active' : prepaid ? 'Paid' : pending ? 'Pending' : 'Due'}</strong>
          <span>Plan</span>
        </a>
        <a href="#payments" className="mt-stat-tile">
          <span className="mt-stat-icon-ink"><ReceiptIcon size={22} /></span>
          <strong style={{ fontSize: '.95rem' }}>{latest?.status === 'paid' ? 'Paid' : latest?.status === 'pending' ? 'Waiting' : 'None'}</strong>
          <span>Payment</span>
        </a>
      </> : (
        <div className="mt-stat-tile" style={{ gridColumn: '1 / -1' }}>
          <NetworkIcon size={22} />
          <strong style={{ fontSize: '.95rem' }}>{registration.role === 'seller' ? 'Seller access' : 'Viewer access'}</strong>
          <span>Shared router</span>
        </div>
      )}
    </div>

    <TutorialVideoCard variant="operator" />
  </section>;
}
