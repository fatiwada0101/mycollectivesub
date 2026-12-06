'use client';

import { ArrowUpRightIcon, NetworkIcon, TicketIcon, UsersIcon, WalletIcon } from '../../components/Icons';

const quickActions = [
  { id: 'locations', title: 'Connect a router', description: 'Pair MikroTik and manage locations', icon: NetworkIcon },
  { id: 'vouchers', title: 'Generate vouchers', description: 'Create a batch for your router', icon: TicketIcon },
  { id: 'operator-settings', title: 'Review operator registrations', description: 'Check devices and payment references', icon: WalletIcon },
];


export default function DashboardTab({
  stats = { dailySales: [], planDistribution: [], recentVouchers: [] },
  formatPrice = (p) => `₦${p}`,
  routerUsers = [],
  maxDayRevenue = 100,
  plans = [],
  setActiveTab = () => {},
  sessions = [],
  formatBytes = (b) => `${b} B`,
  kickUser = () => {},
  handleTestMikrotik = () => {},
  testLoading = false,
  testResult = null,
  mikrotikForm = {},
  flutterwaveForm = {},
  copyCode = () => {},
  copiedPin = '',
  selectedRouterId = '',
  setSelectedRouterId = () => {},
  routersList = [],
}) {
  return (
          <div className="sa-tab-body">
            <div className="sa-kpi-grid">
              <div className="sa-kpi-card sa-kpi-hero">
                <div className="sa-kpi-top">
                  <span className="sa-kpi-label">Total Revenue</span>
                  {stats.trendPct !== undefined && (
                    <span className={`sa-kpi-badge-trend ${stats.trendPct < 0 ? 'negative' : ''}`}>
                      {stats.trendPct >= 0 ? '+' : ''}{stats.trendPct}%
                    </span>
                  )}
                </div>
                <div className="sa-kpi-value">{formatPrice(stats.revenue)}</div>
                <div className="sa-kpi-footer">Passes: {formatPrice(stats.revenue)} • Deposits: {formatPrice(stats.totalDeposits || 0)}</div>
              </div>
              <div className="sa-kpi-card">
                <div className="sa-kpi-top">
                  <span className="sa-kpi-label">Vouchers Sold</span>
                  <div className="sa-kpi-icon-mini"><TicketIcon size={16} color="#176B50" /></div>
                </div>
                <div className="sa-kpi-value">{stats.vouchers}</div>
                <div className="sa-kpi-footer">{stats.totalGenerated || stats.vouchers} total generated</div>
              </div>
              <div className="sa-kpi-card">
                <div className="sa-kpi-top">
                  <span className="sa-kpi-label">Active Users</span>
                  <span className="sa-live-pulse-indicator"><span className="sa-live-pulse-dot" />LIVE</span>
                </div>
                <div className="sa-kpi-value sa-color-green">{stats.activeSessions}</div>
                <div className="sa-kpi-footer">MikroTik hotspot sessions</div>
              </div>
              <div className="sa-kpi-card">
                <div className="sa-kpi-top">
                  <span className="sa-kpi-label">Router Users</span>
                  <div className="sa-kpi-icon-mini"><UsersIcon size={16} color="#0B4533" /></div>
                </div>
                <div className="sa-kpi-value">{routerUsers.length}</div>
                <div className="sa-kpi-footer">Provisioned on router</div>
              </div>
            </div>

            <div className="sa-analytics-row-2 sa-overview-primary">
              <div className="sa-glass-card">
                <div className="sa-card-header">
                  <div>
                    <h3 className="sa-card-title">Recent Vouchers</h3>
                    <p className="sa-card-sub">Latest issued PINs</p>
                  </div>
                  <span className="sa-badge">{stats.recentVouchers.length} Recent</span>
                </div>
                {stats.recentVouchers.length === 0 ? (
                  <div className="sa-empty-state">No vouchers purchased yet.</div>
                ) : (
                  <div className="sa-table-responsive">
                    <table className="sa-modern-table">
                      <thead><tr><th>PIN</th><th>PACKAGE</th><th>AMOUNT</th><th>ISSUED</th><th>STATUS</th></tr></thead>
                      <tbody>
                        {stats.recentVouchers.map(v => (
                          <tr key={v.id}>
                            <td>
                              <button type="button" className="sa-pin-chip" onClick={() => copyCode(v.voucher_code)} title="Copy">
                                <code>{v.voucher_code}</code>
                                <span className="sa-copy-icon">{copiedPin === v.voucher_code ? '✓' : '📋'}</span>
                              </button>
                            </td>
                            <td className="sa-font-bold">{v.profile_name || 'Standard'}</td>
                            <td>{formatPrice(v.price)}</td>
                            <td className="sa-color-muted">{v.created_at ? new Date(v.created_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Recent'}</td>
                            <td><span className="sa-badge sa-badge-success">Active</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="sa-glass-card">
                <div className="sa-card-header">
                  <h3 className="sa-card-title">Quick actions</h3>
                </div>
                <div className="sa-quick-actions">
                  {quickActions.map(({ id, title, description, icon: Icon }) => (
                    <button type="button" key={id} onClick={() => setActiveTab(id)}>
                      <span className="an-icon-tile"><Icon size={19} /></span>
                      <span><strong>{title}</strong><small>{description}</small></span>
                      <ArrowUpRightIcon size={15} />
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Revenue Chart + Distribution */}
            <div className="sa-analytics-row-2">
              <div className="sa-glass-card sa-chart-card">
                <div className="sa-card-header">
                  <div>
                    <h3 className="sa-card-title">7-Day Sales Velocity</h3>
                    <p className="sa-card-sub">Daily hotspot voucher revenue</p>
                  </div>
                  <span className="sa-badge sa-badge-purple">Weekly</span>
                </div>
                <div className="sa-velocity-bars-container">
                  {stats.dailySales.map(d => {
                    const pct = Math.max(12, Math.round((d.revenue / maxDayRevenue) * 100));
                    return (
                      <div key={d.date} className="sa-velocity-bar-col">
                        <div className="sa-velocity-bar-track">
                          <div className={`sa-velocity-bar-fill ${d.isToday ? 'today' : ''}`}
                            style={{ height: `${pct}%` }}
                            title={`${d.day}: ${formatPrice(d.revenue)} (${d.count} vouchers)`}>
                            <span className="sa-bar-tooltip">{formatPrice(d.revenue)}</span>
                          </div>
                        </div>
                        <span className={`sa-velocity-bar-label ${d.isToday ? 'active' : ''}`}>{d.day}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="sa-glass-card sa-distribution-card">
                <div className="sa-card-header">
                  <div>
                    <h3 className="sa-card-title">Package Distribution</h3>
                    <p className="sa-card-sub">Market share of each pass</p>
                  </div>
                  <span className="sa-badge">{stats.planDistribution.length} Pkgs</span>
                </div>
                <div className="sa-distribution-list">
                  {stats.planDistribution.length === 0 ? (
                    <div className="sa-empty-state-mini">No sales yet</div>
                  ) : stats.planDistribution.map((item, idx) => (
                    <div key={item.name} className="sa-dist-row">
                      <div className="sa-dist-meta">
                        <span className="sa-dist-name">{item.name}</span>
                        <span className="sa-dist-count">{item.count} sold ({item.percentage}%) • {formatPrice(item.revenue)}</span>
                      </div>
                      <div className="sa-dist-track">
                        <div className="sa-dist-fill" style={{ width: `${item.percentage}%`, background: ['#176B50','#0B4533','#17664C','#10B981','#3B82F6'][idx % 5] }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Router Health + Services */}
            <div className="sa-analytics-row-2">
              <div className="sa-glass-card">
                <div className="sa-card-header">
                  <div>
                    <h3 className="sa-card-title">
                      Router Hardware Health
                      {selectedRouterId ? (
                        <span className="sa-badge sa-badge-purple" style={{ marginLeft: 8, fontSize: 11 }}>
                          {routersList.find(r => r.id === selectedRouterId)?.name || 'Target Router'}
                        </span>
                      ) : (
                        <span className="sa-badge sa-badge-muted" style={{ marginLeft: 8, fontSize: 11 }}>
                          Primary / All
                        </span>
                      )}
                    </h3>
                    <p className="sa-card-sub">Live RouterOS telemetry</p>
                  </div>
                  <button className="sa-btn-pill-small" onClick={() => handleTestMikrotik(false)} disabled={testLoading}>
                    {testLoading ? 'Checking...' : '⚡ Test'}
                  </button>
                </div>
                {testResult?.connected ? (
                  <div className="sa-health-grid">
                    <div className="sa-health-item">
                      <span className="sa-health-label">Model</span>
                      <span className="sa-health-val">{testResult.router?.model || 'MikroTik'}</span>
                    </div>
                    <div className="sa-health-item">
                      <span className="sa-health-label">RouterOS</span>
                      <span className="sa-health-val">{testResult.router?.version || 'v7+'}</span>
                    </div>
                    <div className="sa-health-item">
                      <span className="sa-health-label">Uptime</span>
                      <span className="sa-health-val">{testResult.router?.uptime || 'Active'}</span>
                    </div>
                    <div className="sa-health-item">
                      <span className="sa-health-label">CPU</span>
                      <span className="sa-health-val">{testResult.router?.cpuLoad || 'Optimal'}</span>
                    </div>
                    <div className="sa-health-item sa-health-wide">
                      <span className="sa-health-label">Free Memory</span>
                      <span className="sa-health-val">{testResult.router?.freeMemory || 'Optimal'}</span>
                    </div>
                  </div>
                ) : (
                  <div className="sa-health-offline-banner">
                    <div className="sa-offline-icon">⚠️</div>
                    <div style={{ flex: 1 }}>
                      <strong>{routersList.find(r => r.id === selectedRouterId)?.name || 'Router'} unreachable at {routersList.find(r => r.id === selectedRouterId)?.ip_address || mikrotikForm.ip}:{routersList.find(r => r.id === selectedRouterId)?.port || mikrotikForm.port}</strong>
                      <p style={{ marginTop: '2px', fontSize: '12px', color: '#A1A1AA' }}>
                        {routersList.find(r => r.id === selectedRouterId)?.connection_mode === 'polling'
                          ? 'Awaiting polling agent heartbeat. Check power and router internet connection.'
                          : 'Checking WireGuard tunnel & REST API. When power cuts off, the router auto-recovers once rebooted.'}
                      </p>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '11px', color: '#F59E0B', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: '#F59E0B', animation: 'pulse 1.5s ease-in-out infinite' }} />
                          Auto-recovery active — checking every 30 seconds...
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveTab('mikrotik')}
                          style={{
                            background: '#E7F1E8',
                            border: '1px solid #D2E4D6',
                            color: '#0E533E',
                            borderRadius: '6px',
                            padding: '3px 10px',
                            fontSize: '11px',
                            cursor: 'pointer',
                            fontWeight: 700,
                          }}
                        >
                          Power-Cut Auto-Recovery Setup →
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="sa-glass-card">
                <div className="sa-card-header">
                  <div>
                    <h3 className="sa-card-title">Infrastructure Services</h3>
                    <p className="sa-card-sub">Core subsystems</p>
                  </div>
                  <span className="sa-badge sa-badge-success">Operational</span>
                </div>
                <div className="sa-services-list">
                  <div className="sa-service-row">
                    <div className="sa-service-info"><strong>Supabase</strong><span>Auth, Wallets, Vouchers</span></div>
                    <span className="sa-badge sa-badge-success">● Active</span>
                  </div>
                  <div className="sa-service-row">
                    <div className="sa-service-info">
                      <strong>MikroTik REST</strong>
                      <span>
                        {routersList.find(r => r.id === selectedRouterId)?.ip_address || mikrotikForm.ip}:
                        {routersList.find(r => r.id === selectedRouterId)?.port || mikrotikForm.port}
                        {routersList.find(r => r.id === selectedRouterId)?.name ? ` (${routersList.find(r => r.id === selectedRouterId).name})` : ''}
                      </span>
                    </div>
                    <span className={`sa-badge ${testResult?.connected ? 'sa-badge-success' : 'sa-badge-danger'}`}>
                      {testResult?.connected ? '● Connected' : '○ Offline'}
                    </span>
                  </div>
                  <div className="sa-service-row">
                    <div className="sa-service-info"><strong>Flutterwave</strong><span>Payment processing</span></div>
                    <span className={`sa-badge ${flutterwaveForm.enabled ? 'sa-badge-success' : 'sa-badge-warn'}`}>
                      {flutterwaveForm.enabled ? '● Enabled' : '○ Disabled'}
                    </span>
                  </div>
                </div>
              </div>
            </div>

          </div>

  );
}
