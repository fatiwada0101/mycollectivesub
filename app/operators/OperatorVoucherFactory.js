'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { createPaymentHeaders } from '../../lib/payment-client';
import {
  CheckIcon,
  ClockIcon,
  DownloadIcon,
  NetworkIcon,
  PlusIcon,
  PrinterIcon,
  SearchIcon,
  TicketIcon,
  TrashIcon,
} from '../components/Icons';
import VoucherPrintModal from '../super-admin/components/VoucherPrintModal';

const PRESETS = [
  { label: '1h', expiry_type: '1h', plan_name: '1 Hour Pass', price: 100 },
  { label: '3h', expiry_type: '3h', plan_name: '3 Hours Pass', price: 200 },
  { label: '5h', expiry_type: '5h', plan_name: '5 Hours Pass', price: 300 },
  { label: '12h', expiry_type: '12h', plan_name: '12 Hours Pass', price: 400 },
  { label: '1 Day', expiry_type: 'daily', plan_name: '1 Day Pass', price: 500 },
  { label: '7 Days', expiry_type: 'weekly', plan_name: '7 Days Weekly', price: 2000 },
  { label: '30 Days', expiry_type: 'monthly', plan_name: '30 Days Monthly', price: 6000 },
  { label: 'Custom', expiry_type: 'custom', plan_name: 'Custom Pass', price: 500 },
];

async function factoryApi(url, options = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Sign in to generate vouchers.');
  const response = await fetch(url, {
    ...options,
    headers: {
      ...createPaymentHeaders(session.access_token),
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok && !payload.generated) {
    throw new Error(payload.error || 'Voucher request failed.');
  }
  return { ok: response.ok, payload };
}

export default function OperatorVoucherFactory({
  routers = [],
  selectedRouterId = '',
  onSelectRouter = () => {},
  onGoToFleet = () => {},
  onStageForMarket = null,
  availableProfilesByRouter = {},
  businessName = 'African Network Wi-Fi',
}) {
  const [subTab, setSubTab] = useState('generator'); // 'generator' | 'batches'
  const [configTab, setConfigTab] = useState('simple'); // 'simple' | 'advanced'
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'unused' | 'used'
  const [form, setForm] = useState({
    router_id: selectedRouterId || routers[0]?.id || '',
    quantity: 10,
    prefix: '',
    code_format: 'numbers_only',
    code_length: 7,
    login_mode: 'pin_only',
    password_length: 6,
    expiry_mode: 'elapsed',
    profile: 'default',
    expiry_type: 'daily',
    custom_duration: '2d',
    duration_days: 1,
    duration_hours: 0,
    duration_minutes: 0,
    data_limit: 'unlimited',
    custom_data_limit: '',
    price: 500,
    plan_name: '1 Day Pass',
    devices: 1,
    upload_speed: '10M',
    download_speed: '10M',
  });

  useEffect(() => {
    if (selectedRouterId && routers.some((r) => r.id === selectedRouterId)) {
      setForm((prev) => ({ ...prev, router_id: selectedRouterId }));
    } else if (routers.length > 0 && !routers.some((r) => r.id === form.router_id)) {
      setForm((prev) => ({ ...prev, router_id: routers[0].id }));
    }
  }, [selectedRouterId, routers, form.router_id]);

  const activeRouter = routers.find((r) => r.id === form.router_id) || routers[0] || null;
  const routerProfiles = (activeRouter && availableProfilesByRouter[activeRouter.id]) || [];

  const [genBusy, setGenBusy] = useState(false);
  const [genResult, setGenResult] = useState(null);
  const [generatedVouchers, setGeneratedVouchers] = useState([]);
  const [batchHistory, setBatchHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [showTicketSettings, setShowTicketSettings] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [outputMode, setOutputMode] = useState('screen'); // 'screen' | 'thermal' | 'pdf_a4' | 'pdf_a3'
  const [ticketPrefs, setTicketPrefs] = useState({
    showEnterprise: true,
    enterpriseName: '',
    showWifiName: true,
    wifiSsid: '',
    showPrice: true,
    currency: '₦',
    showSerial: true,
    showQr: true,
    showPlanName: true,
    showTimestamp: true,
    showDns: true,
    showPoweredBy: true,
    showPreviewBeforeCreate: true,
    showNote: true,
    noteText: 'Keep the ticket during the service',
  });
  const [copiedCode, setCopiedCode] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem('an_ticket_prefs');
      if (raw) setTicketPrefs((prev) => ({ ...prev, ...JSON.parse(raw) }));
    } catch {}
  }, []);

  function updateTicketPref(key, value) {
    setTicketPrefs((prev) => {
      const next = { ...prev, [key]: value };
      try { window.localStorage.setItem('an_ticket_prefs', JSON.stringify(next)); } catch {}
      return next;
    });
  }

  const loadBatchHistory = useCallback(async () => {
    if (routers.length === 0) {
      setBatchHistory([]);
      return;
    }
    setHistoryLoading(true);
    try {
      const { payload } = await factoryApi('/api/operators/factory-vouchers');
      setBatchHistory(payload.batches || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setHistoryLoading(false);
    }
  }, [routers.length]);

  useEffect(() => {
    loadBatchHistory();
  }, [loadBatchHistory]);

  async function executeGenerate() {
    if (!activeRouter || genBusy) return;
    setShowPreviewModal(false);
    setGenBusy(true);
    setError('');
    setNotice('');
    setGenResult(null);
    setGeneratedVouchers([]);
    setPage(1);

    const effectiveDataLimit =
      form.data_limit === 'custom'
        ? (form.custom_data_limit?.trim() || 'unlimited')
        : form.data_limit;

    try {
      const { ok, payload } = await factoryApi('/api/operators/factory-vouchers', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          router_id: activeRouter.id,
          data_limit: effectiveDataLimit,
        }),
      });
      if (!ok || !payload.success) {
        throw new Error(payload.error || 'Voucher generation failed.');
      }
      setGenResult(payload);
      setGeneratedVouchers(payload.vouchers || []);
      setNotice(
        payload.queued
          ? `Queued ${payload.generated} vouchers for "${activeRouter.name}".`
          : `Created ${payload.generated} vouchers on "${activeRouter.name}".`
      );
      if (outputMode !== 'screen' && (payload.vouchers || []).length > 0) {
        setShowPrintModal(true);
      }
      await loadBatchHistory();
    } catch (err) {
      setError(err.message);
    } finally {
      setGenBusy(false);
    }
  }

  function handleGenerate(event) {
    event.preventDefault();
    if (!activeRouter || genBusy) return;
    if (ticketPrefs.showPreviewBeforeCreate) {
      setShowPreviewModal(true);
      return;
    }
    executeGenerate();
  }

  async function handleLoadBatch(batch) {
    setError('');
    setNotice('');
    setGenBusy(true);
    try {
      const { payload } = await factoryApi(
        `/api/operators/factory-vouchers?batch_id=${encodeURIComponent(batch.batch_id)}`
      );
      const list = payload.vouchers || [];
      setGenResult({
        batch_id: batch.batch_id,
        generated: list.length,
        failed: 0,
        expiry_label: list[0]?.duration || batch.duration || 'Custom',
        limit_uptime: list[0]?.duration || batch.duration || '1d',
        data_limit: list[0]?.data_limit || batch.data_limit || 'Unlimited',
      });
      setGeneratedVouchers(list);
      if (list[0]) {
        setForm((prev) => ({
          ...prev,
          plan_name: list[0].profile_name || prev.plan_name,
          price: list[0].price !== undefined ? list[0].price : prev.price,
          data_limit: list[0].data_limit || prev.data_limit,
        }));
      }
      setSubTab('generator');
      setNotice(`Loaded batch ${batch.batch_id} (${list.length} vouchers).`);
    } catch (err) {
      setError(err.message);
    } finally {
      setGenBusy(false);
    }
  }

  async function handleDeleteSingle(voucher) {
    const code = voucher.code || voucher.voucher_code;
    if (!window.confirm(`Delete voucher "${code}" from both the router and database?`)) return;
    setError('');
    setNotice('');
    try {
      await factoryApi('/api/operators/factory-vouchers', {
        method: 'DELETE',
        body: JSON.stringify({ voucher_id: voucher.id }),
      });
      setGeneratedVouchers((prev) => prev.filter((v) => v.id !== voucher.id));
      setNotice(`Deleted voucher ${code}.`);
      await loadBatchHistory();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDeleteBatch(batchId, count) {
    if (!window.confirm(`Delete all ${count || ''} vouchers in batch ${batchId}? This removes them from the router too.`)) return;
    setError('');
    setNotice('');
    try {
      await factoryApi('/api/operators/factory-vouchers', {
        method: 'DELETE',
        body: JSON.stringify({ batch_id: batchId }),
      });
      if (genResult?.batch_id === batchId) {
        setGenResult(null);
        setGeneratedVouchers([]);
      }
      setNotice(`Deleted batch ${batchId}.`);
      await loadBatchHistory();
    } catch (err) {
      setError(err.message);
    }
  }

  const processedVouchers = useMemo(() => {
    let list = [...generatedVouchers];
    if (statusFilter === 'unused') {
      list = list.filter((v) => !v.is_used && v.status !== 'expired');
    } else if (statusFilter === 'used') {
      list = list.filter((v) => v.is_used || v.status === 'expired');
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter((v) =>
        (v.code || v.voucher_code || '').toLowerCase().includes(q) ||
        (v.expiry || v.duration || '').toLowerCase().includes(q)
      );
    }
    return list;
  }, [generatedVouchers, search, statusFilter]);

  const size = pageSize === 'all' ? Math.max(1, processedVouchers.length) : Number(pageSize) || 20;
  const totalPages = Math.max(1, Math.ceil(processedVouchers.length / size));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const paginatedVouchers =
    pageSize === 'all'
      ? processedVouchers
      : processedVouchers.slice((currentPage - 1) * size, currentPage * size);

  function exportCsv() {
    if (!processedVouchers.length) return;
    const hasPasswords = processedVouchers.some((v) => Boolean(v.password));
    const headers = hasPasswords
      ? ['Serial', 'Username', 'Password', 'Timer Mode', 'Plan Name', 'Price', 'Duration', 'Data Limit', 'Batch ID']
      : ['Serial', 'Voucher PIN', 'Timer Mode', 'Plan Name', 'Price', 'Duration', 'Data Limit', 'Batch ID'];
    const rows = processedVouchers.map((v, i) => {
      const timerMode = (v.expiry_mode || genResult?.expiry_mode || form.expiry_mode) === 'paused' ? 'Paused' : 'Elapsed';
      const base = [
        v.serial_number || i + 1,
        `"${v.code || v.voucher_code || ''}"`,
        ...(hasPasswords ? [`"${v.password || ''}"`] : []),
        `"${timerMode}"`,
        `"${v.plan_name || v.profile_name || form.plan_name || ''}"`,
        v.price !== undefined ? v.price : form.price,
        `"${v.expiry || genResult?.expiry_label || v.duration || ''}"`,
        `"${v.data_limit || form.data_limit || 'unlimited'}"`,
        `"${v.batch_id || genResult?.batch_id || ''}"`,
      ];
      return base;
    });
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `vouchers-${genResult?.batch_id || 'export'}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    setNotice(`Exported ${processedVouchers.length} vouchers to CSV.`);
  }

  async function copyCode(code, password = '') {
    const payload = password ? `User: ${code} / Pass: ${password}` : code;
    try {
      await navigator.clipboard.writeText(payload);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode((prev) => (prev === code ? '' : prev)), 1500);
    } catch {
      setNotice(`Code: ${payload}`);
    }
  }

  async function copyAllCodes() {
    if (!processedVouchers.length) return;
    const text = processedVouchers
      .map((v) => {
        const code = v.code || v.voucher_code;
        if (!code) return '';
        return v.password ? `${code} / ${v.password}` : code;
      })
      .filter(Boolean)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`Copied ${processedVouchers.length} voucher codes.`);
    } catch {
      setNotice('Could not copy automatically. Use Export CSV instead.');
    }
  }

  // Empty state: no router added yet
  if (routers.length === 0) {
    return (
      <section className="mt-stack" id="vouchers">
        <div className="mt-topbar">
          <div className="mt-topbar-left">
            <div className="mt-avatar-ring" aria-hidden="true">
              <div className="mt-avatar-inner"><TicketIcon size={18} /></div>
            </div>
            <div>
              <h2 className="mt-topbar-title">Vouchers</h2>
              <p className="mt-topbar-sub">Connect a router first to create tickets</p>
            </div>
          </div>
        </div>
        <div className="mt-hub-action-card">
          <div className="mt-hub-action-head">
            <div className="mt-hub-action-icon"><NetworkIcon size={24} /></div>
            <div>
              <h3>Connect your MikroTik first</h3>
              <p>Paste the 1-line setup command on your router, then come right back to generate and print vouchers.</p>
            </div>
          </div>
          <button type="button" className="mt-cta-primary" onClick={onGoToFleet}>
            <PlusIcon size={18} /> Add my router
          </button>
        </div>
      </section>
    );
  }

  const activeIsPending = activeRouter && ['pending_bootstrap', 'awaiting_vps'].includes(activeRouter.onboarding_status);

  return (
    <div className="mt-stack" id="vouchers">
      {/* MikroTicket Top Header Bar */}
      <div className="mt-topbar">
        <div className="mt-topbar-left">
          <div className="mt-avatar-ring" aria-hidden="true">
            <div className="mt-avatar-inner"><TicketIcon size={18} /></div>
          </div>
          <div style={{ minWidth: 0 }}>
            <h2 className="mt-topbar-title">Vouchers</h2>
            <p className="mt-topbar-sub">
              {activeRouter?.name || 'Select router'} · {activeRouter?.status === 'online' ? 'Online' : 'Offline'}
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className={`an-button ${subTab === 'generator' ? 'an-button-primary' : 'an-button-secondary'}`}
            style={{ padding: '7px 12px', fontSize: '.82rem' }}
            onClick={() => setSubTab('generator')}
          >
            Create
          </button>
          <button
            type="button"
            className={`an-button ${subTab === 'batches' ? 'an-button-primary' : 'an-button-secondary'}`}
            style={{ padding: '7px 12px', fontSize: '.82rem' }}
            onClick={() => setSubTab('batches')}
          >
            History ({batchHistory.length})
          </button>
        </div>
      </div>

      {notice && <p role="status" className="an-form-status">{notice}</p>}
      {error && <p role="alert" className="an-form-error">{error}</p>}

      {subTab === 'generator' && (
        <>
          <div className="mt-bento-two">
          <form onSubmit={handleGenerate} className="mt-card an-form-card">
            {/* Target Router Selector (when > 1 router) */}
            {routers.length > 1 && (
              <label>
                Target Router
                <select
                  value={form.router_id}
                  onChange={(e) => {
                    setForm((p) => ({ ...p, router_id: e.target.value }));
                    onSelectRouter(e.target.value);
                  }}
                >
                  {routers.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.status === 'online' ? 'Online' : 'Offline'})
                    </option>
                  ))}
                </select>
              </label>
            )}

            {activeIsPending && (
              <div className="mt-warn-card">
                <div>
                  <strong>Finish connecting {activeRouter.name} first</strong>
                  <p>Paste the 1-line setup command in WinBox Terminal before creating vouchers on this router.</p>
                </div>
                <button type="button" className="an-button an-button-primary" onClick={onGoToFleet}>
                  Open Setup
                </button>
              </div>
            )}

            {/* MikroTicket Underline Simple | Advanced Tabs */}
            <div className="mt-underline-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={configTab === 'simple'}
                className={`mt-underline-tab${configTab === 'simple' ? ' mt-underline-tab-active' : ''}`}
                onClick={() => setConfigTab('simple')}
              >
                Simple
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={configTab === 'advanced'}
                className={`mt-underline-tab${configTab === 'advanced' ? ' mt-underline-tab-active' : ''}`}
                onClick={() => setConfigTab('advanced')}
              >
                Advanced
              </button>
            </div>

            {configTab === 'simple' ? (
              <div className="mt-stack">
                {/* 1-Tap Plan Presets */}
                <div>
                  <span style={{ display: 'block', fontSize: '.8rem', fontWeight: 750, color: 'var(--an-muted)', marginBottom: 8 }}>
                    Quick duration preset
                  </span>
                  <div className="mt-plan-chips">
                    {PRESETS.map((preset) => (
                      <button
                        key={preset.expiry_type}
                        type="button"
                        className={`mt-plan-chip${form.expiry_type === preset.expiry_type ? ' mt-plan-chip-active' : ''}`}
                        onClick={() =>
                          setForm((p) => ({
                            ...p,
                            expiry_type: preset.expiry_type,
                            plan_name: preset.plan_name,
                            price: preset.price,
                          }))
                        }
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {form.expiry_type === 'custom' && (
                  <div className="an-grid an-grid-three">
                    <label>
                      Days
                      <input
                        type="number"
                        min={0}
                        max={365}
                        value={form.duration_days}
                        onChange={(e) => setForm((p) => ({ ...p, duration_days: Math.max(0, Math.min(365, Number(e.target.value) || 0)) }))}
                      />
                    </label>
                    <label>
                      Hours
                      <input
                        type="number"
                        min={0}
                        max={23}
                        value={form.duration_hours}
                        onChange={(e) => setForm((p) => ({ ...p, duration_hours: Math.max(0, Math.min(23, Number(e.target.value) || 0)) }))}
                      />
                    </label>
                    <label>
                      Minutes
                      <input
                        type="number"
                        min={0}
                        max={59}
                        value={form.duration_minutes}
                        onChange={(e) => setForm((p) => ({ ...p, duration_minutes: Math.max(0, Math.min(59, Number(e.target.value) || 0)) }))}
                      />
                    </label>
                  </div>
                )}

                {/* Timer Mode & Login Type (MikroTicket-style quick pills) */}
                <div className="an-grid an-grid-two">
                  <div>
                    <span style={{ display: 'block', fontSize: '.8rem', fontWeight: 750, color: 'var(--an-muted)', marginBottom: 6 }}>
                      Timer Mode
                    </span>
                    <div className="mt-seg-tabs" role="radiogroup" aria-label="Timer mode">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={form.expiry_mode === 'elapsed'}
                        className={`mt-seg-tab${form.expiry_mode === 'elapsed' ? ' mt-seg-tab-active' : ''}`}
                        onClick={() => setForm((p) => ({ ...p, expiry_mode: 'elapsed' }))}
                      >
                        Elapsed time
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={form.expiry_mode === 'paused'}
                        className={`mt-seg-tab${form.expiry_mode === 'paused' ? ' mt-seg-tab-active' : ''}`}
                        onClick={() => setForm((p) => ({ ...p, expiry_mode: 'paused' }))}
                      >
                        Paused time
                      </button>
                    </div>
                  </div>
                  <div>
                    <span style={{ display: 'block', fontSize: '.8rem', fontWeight: 750, color: 'var(--an-muted)', marginBottom: 6 }}>
                      Ticket Login Type
                    </span>
                    <div className="mt-seg-tabs" role="radiogroup" aria-label="Ticket login type">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={form.login_mode === 'pin_only'}
                        className={`mt-seg-tab${form.login_mode === 'pin_only' ? ' mt-seg-tab-active' : ''}`}
                        onClick={() => setForm((p) => ({ ...p, login_mode: 'pin_only' }))}
                      >
                        PIN only
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={form.login_mode === 'user_pass'}
                        className={`mt-seg-tab${form.login_mode === 'user_pass' ? ' mt-seg-tab-active' : ''}`}
                        onClick={() => setForm((p) => ({ ...p, login_mode: 'user_pass' }))}
                      >
                        User + Pass
                      </button>
                    </div>
                  </div>
                </div>

                <div className="an-grid an-grid-two">
                  <label>
                    Plan Name
                    <input
                      value={form.plan_name}
                      onChange={(e) => setForm((p) => ({ ...p, plan_name: e.target.value }))}
                      placeholder="e.g. 1 Day Pass"
                      required
                    />
                  </label>
                  <label>
                    Output Format
                    <select
                      value={outputMode}
                      onChange={(e) => setOutputMode(e.target.value)}
                    >
                      <option value="screen">Ticket on screen</option>
                      <option value="thermal">Thermal printer (58mm / 80mm)</option>
                      <option value="pdf_a4">PDF file in A4 size</option>
                      <option value="pdf_a3">PDF file in A3 size</option>
                    </select>
                  </label>
                  <label>
                    Quantity (1–100)
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={form.quantity}
                      onChange={(e) => setForm((p) => ({ ...p, quantity: Math.min(100, Math.max(1, Number(e.target.value) || 1)) }))}
                      required
                    />
                  </label>
                  <label>
                    Price (₦)
                    <input
                      type="number"
                      min={0}
                      value={form.price}
                      onChange={(e) => setForm((p) => ({ ...p, price: Number(e.target.value) || 0 }))}
                    />
                  </label>
                  <label>
                    Devices per Ticket
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={form.devices}
                      onChange={(e) => setForm((p) => ({ ...p, devices: Math.max(1, Number(e.target.value) || 1) }))}
                    />
                  </label>
                  <label>
                    Speed ↑ Upload
                    <input
                      value={form.upload_speed}
                      onChange={(e) => setForm((p) => ({ ...p, upload_speed: e.target.value }))}
                      placeholder="12M"
                    />
                  </label>
                  <label>
                    Speed ↓ Download
                    <input
                      value={form.download_speed}
                      onChange={(e) => setForm((p) => ({ ...p, download_speed: e.target.value }))}
                      placeholder="12M"
                    />
                  </label>
                </div>

                <div className="an-note">
                  <ClockIcon size={17} />
                  <p>
                    {form.expiry_mode === 'paused' ? (
                      <><strong>Paused time (Active uptime):</strong> countdown only runs while connected and pauses automatically when the customer disconnects.</>
                    ) : (
                      <><strong>Elapsed time (First login):</strong> countdown starts on first login, keeps running offline, and kicks expired devices automatically.</>
                    )}
                  </p>
                </div>
              </div>
            ) : (
              <div className="mt-stack">
                <div className="an-grid an-grid-two">
                  <label>
                    Code Prefix (optional)
                    <input
                      value={form.prefix}
                      onChange={(e) => setForm((p) => ({ ...p, prefix: e.target.value.toUpperCase() }))}
                      placeholder="e.g. VIP-"
                      maxLength={12}
                    />
                  </label>
                  <label>
                    Code Format
                    <select
                      value={form.code_format}
                      onChange={(e) => setForm((p) => ({ ...p, code_format: e.target.value }))}
                    >
                      <option value="numbers_only">Numbers Only (e.g. 482910)</option>
                      <option value="alphanumeric">Alphanumeric (e.g. K7M2P9)</option>
                      <option value="letters_only">Letters Only (e.g. KMPQWX)</option>
                    </select>
                  </label>
                  <label>
                    Code Length (4–12)
                    <input
                      type="number"
                      min={4}
                      max={12}
                      value={form.code_length}
                      onChange={(e) => setForm((p) => ({ ...p, code_length: Math.min(12, Math.max(4, Number(e.target.value) || 7)) }))}
                    />
                  </label>
                  {form.login_mode === 'user_pass' && (
                    <label>
                      Password Length (4–12)
                      <input
                        type="number"
                        min={4}
                        max={12}
                        value={form.password_length}
                        onChange={(e) => setForm((p) => ({ ...p, password_length: Math.min(12, Math.max(4, Number(e.target.value) || 6)) }))}
                      />
                    </label>
                  )}
                  <label>
                    Data Cap
                    <select
                      value={form.data_limit}
                      onChange={(e) => setForm((p) => ({ ...p, data_limit: e.target.value }))}
                    >
                      <option value="unlimited">Unlimited Data</option>
                      <option value="500MB">500 MB</option>
                      <option value="1GB">1 GB</option>
                      <option value="2GB">2 GB</option>
                      <option value="5GB">5 GB</option>
                      <option value="10GB">10 GB</option>
                      <option value="custom">Custom Cap…</option>
                    </select>
                  </label>
                  {form.data_limit === 'custom' && (
                    <label>
                      Custom Data Cap (e.g. 3GB, 750MB)
                      <input
                        value={form.custom_data_limit}
                        onChange={(e) => setForm((p) => ({ ...p, custom_data_limit: e.target.value }))}
                        placeholder="e.g. 3GB"
                      />
                    </label>
                  )}
                  <label>
                    RouterOS Profile
                    <select
                      value={form.profile}
                      onChange={(e) => setForm((p) => ({ ...p, profile: e.target.value }))}
                    >
                      <option value="default">Auto / Default Profile</option>
                      {routerProfiles
                        .filter((name) => name !== 'default')
                        .map((name) => (
                          <option key={name} value={name}>{name}</option>
                        ))}
                    </select>
                  </label>
                </div>
              </div>
            )}

            <button
              type="submit"
              className="mt-cta-primary"
              disabled={genBusy || activeIsPending}
            >
              <PlusIcon size={18} />{' '}
              {genBusy
                ? `Creating ${form.quantity} tickets…`
                : `Create ${form.quantity} ticket${Number(form.quantity) === 1 ? '' : 's'}`}
            </button>
          </form>

          {/* Live White Thermal / QR Ticket Preview & Print Settings */}
          <aside className="mt-stack">
            <div className="mt-ticket-preview-shell">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
                <strong style={{ fontSize: '.86rem', color: 'var(--an-ink)' }}>Live Ticket Preview</strong>
                <button
                  type="button"
                  className="an-text-link"
                  style={{ fontSize: '.78rem' }}
                  onClick={() => setShowTicketSettings((v) => !v)}
                >
                  {showTicketSettings ? 'Hide settings' : 'Ticket settings'}
                </button>
              </div>
              <div className="mt-ticket-paper">
                {ticketPrefs.showEnterprise && (
                  <div style={{ fontSize: '.86rem', fontWeight: 800, color: '#0f172a' }}>
                    {ticketPrefs.enterpriseName || businessName || activeRouter?.name || 'African Network Wi-Fi'}
                  </div>
                )}
                {ticketPrefs.showSerial && (
                  <div style={{ fontSize: '.7rem', color: '#64748b', marginTop: 2 }}>#1</div>
                )}
                <div className="mt-ticket-pin-box">
                  {(form.prefix || '') + 'X'.repeat(Math.min(10, Math.max(4, Number(form.code_length) || 7)))}
                </div>
                {form.login_mode === 'user_pass' && (
                  <div style={{ fontSize: '.72rem', fontWeight: 700, color: '#be1245', marginTop: -4, marginBottom: 4 }}>
                    Pass: {'*'.repeat(Math.min(10, Math.max(4, Number(form.password_length) || 6)))}
                  </div>
                )}
                {ticketPrefs.showPlanName && (
                  <div style={{ fontSize: '.8rem', fontWeight: 700, color: '#1e293b' }}>
                    {form.plan_name || '1 Day Pass'} · {form.expiry_mode === 'paused' ? 'Paused' : 'Elapsed'}
                  </div>
                )}
                {ticketPrefs.showPrice && (
                  <div style={{ fontSize: '.86rem', fontWeight: 850, color: '#0f172a', marginTop: 2 }}>
                    {ticketPrefs.currency || '₦'}{Number(form.price || 0).toLocaleString()}
                  </div>
                )}
                {ticketPrefs.showWifiName && (
                  <div style={{ fontSize: '.74rem', color: '#334155', marginTop: 2 }}>
                    {ticketPrefs.wifiSsid || activeRouter?.name || 'HotSpot Wi-Fi'}
                  </div>
                )}
                {ticketPrefs.showQr && (
                  <div style={{ margin: '10px auto 6px', width: 68, height: 68, border: '1.5px solid #e2e8f0', borderRadius: 8, display: 'grid', placeItems: 'center', background: '#f8fafc' }}>
                    <svg width="52" height="52" viewBox="0 0 24 24" fill="#0f172a" aria-hidden="true">
                      <path d="M3 3h7v7H3V3zm2 2v3h3V5H5zm9-2h7v7h-7V3zm2 2v3h3V5h-3zM3 14h7v7H3v-7zm2 2v3h3v-3H5zm9 0h2v2h-2v-2zm3-2h4v2h-2v2h-2v-4zm-3 5h3v2h-3v-2zm4 0h3v2h-3v-2z" />
                    </svg>
                  </div>
                )}
                <div style={{ fontSize: '.67rem', color: '#64748b', lineHeight: 1.45 }}>
                  <div>{form.upload_speed}/{form.download_speed} · {form.devices} device{Number(form.devices) === 1 ? '' : 's'}</div>
                  {ticketPrefs.showTimestamp && <div>{new Date().toISOString().slice(0, 16).replace('T', ' ')}</div>}
                  {ticketPrefs.showDns && <div>{activeRouter?.dns_name || 'hotspot.africannetwork.net'}</div>}
                  {ticketPrefs.showNote && ticketPrefs.noteText && <div>{ticketPrefs.noteText}</div>}
                  {ticketPrefs.showPoweredBy && <div style={{ marginTop: 2, fontWeight: 700 }}>Powered by African Network</div>}
                </div>
              </div>
            </div>

            {showTicketSettings && (
              <div className="mt-card mt-stack" style={{ gap: 8 }}>
                <strong style={{ fontSize: '.9rem' }}>Ticket Settings</strong>
                <div className="an-grid an-grid-two" style={{ gap: 8 }}>
                  <label>
                    Enterprise Name
                    <input
                      type="text"
                      value={ticketPrefs.enterpriseName}
                      onChange={(e) => updateTicketPref('enterpriseName', e.target.value)}
                      placeholder={businessName || 'African Network Wi-Fi'}
                      maxLength={48}
                    />
                  </label>
                  <label>
                    Wi-Fi Name (SSID)
                    <input
                      type="text"
                      value={ticketPrefs.wifiSsid}
                      onChange={(e) => updateTicketPref('wifiSsid', e.target.value)}
                      placeholder={activeRouter?.name || 'HotSpot Wi-Fi'}
                      maxLength={32}
                    />
                  </label>
                </div>
                <label>
                  Currency Symbol
                  <input
                    type="text"
                    value={ticketPrefs.currency}
                    onChange={(e) => updateTicketPref('currency', e.target.value)}
                    placeholder="₦"
                    maxLength={6}
                  />
                </label>
                {[
                  ['showEnterprise', 'Show Enterprise Name'],
                  ['showWifiName', 'Show Wi-Fi name'],
                  ['showPrice', 'Show price'],
                  ['showSerial', 'Show ticket number (#)'],
                  ['showQr', 'Show QR Code'],
                  ['showPlanName', 'Show plan name'],
                  ['showTimestamp', 'Show creation date and time'],
                  ['showDns', 'Show "DNS"'],
                  ['showPoweredBy', 'Show "Powered by African Network"'],
                  ['showPreviewBeforeCreate', 'Preview of the ticket before creating'],
                  ['showNote', 'Show "Note"'],
                ].map(([key, label]) => (
                  <label key={key} className="mt-switch-row" style={{ padding: '9px 12px' }}>
                    <span style={{ fontSize: '.8rem' }}>{label}</span>
                    <span className={`mt-switch${ticketPrefs[key] ? ' mt-switch-on' : ''}`}>
                      <input type="checkbox" checked={Boolean(ticketPrefs[key])} onChange={(e) => updateTicketPref(key, e.target.checked)} />
                    </span>
                  </label>
                ))}
                {ticketPrefs.showNote && (
                  <label>
                    Note text
                    <input
                      type="text"
                      value={ticketPrefs.noteText}
                      onChange={(e) => updateTicketPref('noteText', e.target.value)}
                      maxLength={80}
                    />
                  </label>
                )}
              </div>
            )}
          </aside>
          </div>

          {/* Generated / Loaded Ticket Cards (MikroTicket Tickets View) */}
          {generatedVouchers.length > 0 && (
            <section className="mt-card mt-stack" aria-label="Generated vouchers">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <strong style={{ fontSize: '1rem' }}>
                    Tickets ({processedVouchers.length})
                  </strong>
                  <p style={{ margin: '2px 0 0', fontSize: '.78rem', color: 'var(--an-muted)' }}>
                    {genResult?.batch_id} · {genResult?.expiry_label || form.expiry_type} · {genResult?.data_limit || 'Unlimited'}
                  </p>
                </div>
                <div className="an-actions" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="an-button an-button-primary"
                    style={{ padding: '7px 12px', fontSize: '.82rem' }}
                    onClick={() => setShowPrintModal(true)}
                  >
                    <PrinterIcon size={14} /> Print QR
                  </button>
                  <button
                    type="button"
                    className="an-button an-button-secondary"
                    style={{ padding: '7px 12px', fontSize: '.82rem' }}
                    onClick={exportCsv}
                  >
                    <DownloadIcon size={14} /> CSV
                  </button>
                  <button
                    type="button"
                    className="an-button an-button-secondary"
                    style={{ padding: '7px 12px', fontSize: '.82rem' }}
                    onClick={copyAllCodes}
                  >
                    Copy All
                  </button>
                  {onStageForMarket && (
                    <button
                      type="button"
                      className="an-button an-button-secondary"
                      style={{ padding: '7px 12px', fontSize: '.82rem' }}
                      onClick={() =>
                        onStageForMarket({
                          title: form.plan_name,
                          price: form.price,
                          codes: processedVouchers.map((v) => v.code || v.voucher_code).filter(Boolean),
                        })
                      }
                    >
                      Sell on Market
                    </button>
                  )}
                </div>
              </div>

              {/* Search & Status Filter Pills */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <div style={{ position: 'relative', flex: '1 1 180px' }}>
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                    placeholder="Search code…"
                    aria-label="Search vouchers"
                    style={{ paddingLeft: 34 }}
                  />
                  <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--an-muted)', pointerEvents: 'none' }}>
                    <SearchIcon size={15} />
                  </span>
                </div>
                <div className="mt-plan-chips">
                  {['all', 'unused', 'used'].map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={`mt-plan-chip${statusFilter === f ? ' mt-plan-chip-active' : ''}`}
                      onClick={() => { setStatusFilter(f); setPage(1); }}
                    >
                      {f === 'all' ? 'All' : f === 'unused' ? 'Unused' : 'Used'}
                    </button>
                  ))}
                </div>
              </div>

              {/* MikroTicket Ticket Cards */}
              <div className="mt-ticket-grid">
                {paginatedVouchers.map((v, idx) => {
                  const code = v.code || v.voucher_code;
                  const isUsed = Boolean(v.is_used || v.status === 'expired');
                  const isQueued = Boolean(v.queued);
                  const isCopied = copiedCode === code;
                  return (
                    <article key={v.id || code || idx} className="mt-ticket-card">
                      <div className="mt-ticket-stub" aria-hidden="true">
                        <TicketIcon size={20} />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className={`mt-router-chip ${isUsed ? 'mt-chip-offline' : isQueued ? 'mt-chip-waiting' : 'mt-chip-online'}`}>
                            {isUsed ? 'Used' : isQueued ? 'Queued' : 'Created'}
                          </span>
                          <span style={{ fontSize: '.74rem', color: 'var(--an-muted)' }}>
                            #{v.serial_number || idx + 1}
                          </span>
                        </div>
                        <div className="mt-ticket-code" style={{ marginTop: 4 }}>{code}</div>
                        {v.password && (
                          <div style={{ fontSize: '.78rem', fontWeight: 700, color: 'var(--an-accent)', marginTop: 2 }}>
                            Pass: <code style={{ fontFamily: 'monospace' }}>{v.password}</code>
                          </div>
                        )}
                        <div className="mt-ticket-meta">
                          <span>{v.plan_name || v.profile_name || form.plan_name}</span>
                          <span>· {v.expiry || v.duration || genResult?.expiry_label}</span>
                          <span>· {(v.expiry_mode || genResult?.expiry_mode) === 'paused' ? 'Paused' : 'Elapsed'}</span>
                          <span>· ₦{Number(v.price ?? form.price).toLocaleString()}</span>
                        </div>
                      </div>
                      <div style={{ display: 'grid', gap: 6 }}>
                        <button
                          type="button"
                          className="mt-icon-btn"
                          style={{ width: 34, height: 34 }}
                          title="Copy code"
                          aria-label={`Copy ${code}`}
                          onClick={() => copyCode(code, v.password || '')}
                        >
                          {isCopied ? <CheckIcon size={15} /> : <span style={{ fontSize: '.72rem', fontWeight: 800 }}>Copy</span>}
                        </button>
                        {v.id && (
                          <button
                            type="button"
                            className="mt-icon-btn"
                            style={{ width: 34, height: 34, color: '#dc2626' }}
                            title="Delete voucher"
                            aria-label={`Delete ${code}`}
                            onClick={() => handleDeleteSingle(v)}
                          >
                            <TrashIcon size={14} />
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>

              {totalPages > 1 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <span style={{ fontSize: '.8rem', color: 'var(--an-muted)' }}>
                    Page {currentPage} of {totalPages}
                  </span>
                  <div className="an-actions" style={{ gap: 6 }}>
                    <button type="button" className="an-button an-button-secondary" style={{ padding: '6px 12px', fontSize: '.8rem' }} disabled={currentPage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                      Prev
                    </button>
                    <button type="button" className="an-button an-button-secondary" style={{ padding: '6px 12px', fontSize: '.8rem' }} disabled={currentPage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
                      Next
                    </button>
                    <button type="button" className="an-button an-button-secondary" style={{ padding: '6px 12px', fontSize: '.8rem' }} onClick={() => setPageSize((s) => (s === 'all' ? 20 : 'all'))}>
                      {pageSize === 'all' ? 'Paginate' : 'Show all'}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      )}

      {/* Batch History & Archives */}
      {subTab === 'batches' && (
        <section className="mt-stack" aria-label="Voucher batch history">
          {historyLoading ? (
            <div className="mt-card"><p style={{ margin: 0, color: 'var(--an-muted)' }}>Loading batches…</p></div>
          ) : batchHistory.length === 0 ? (
            <div className="mt-card" style={{ textAlign: 'center', padding: '24px 16px' }}>
              <p style={{ margin: '0 0 12px', color: 'var(--an-muted)' }}>No voucher batches created yet.</p>
              <button type="button" className="an-button an-button-primary" onClick={() => setSubTab('generator')}>
                <PlusIcon size={15} /> Create first batch
              </button>
            </div>
          ) : (
            batchHistory.map((batch) => {
              const routerObj = routers.find((r) => r.id === batch.router_id);
              return (
                <article key={batch.batch_id} className="mt-router-card">
                  <div className="mt-router-row">
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: '.94rem' }}>{batch.plan_name || batch.batch_id}</strong>
                        <span className="mt-router-chip mt-chip-online">
                          {batch.available} / {batch.total} unused
                        </span>
                      </div>
                      <div className="mt-ticket-meta" style={{ marginTop: 4 }}>
                        <span>{batch.batch_id}</span>
                        {routerObj && <span>· {routerObj.name}</span>}
                        <span>· ₦{Number(batch.price || 0).toLocaleString()}</span>
                        <span>· {batch.data_limit || 'Unlimited'}</span>
                        <span>· {new Date(batch.created_at).toLocaleDateString()}</span>
                      </div>
                    </div>
                  </div>
                  <div className="an-actions" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="an-button an-button-primary"
                      style={{ flex: 1, padding: '8px 12px', fontSize: '.82rem' }}
                      onClick={() => handleLoadBatch(batch)}
                    >
                      <PrinterIcon size={14} /> Open &amp; Print
                    </button>
                    {(!routerObj || routerObj.role === 'owner') && (
                      <button
                        type="button"
                        className="an-button an-button-secondary"
                        style={{ padding: '8px 12px', fontSize: '.82rem', color: '#dc2626' }}
                        onClick={() => handleDeleteBatch(batch.batch_id, batch.total)}
                      >
                        <TrashIcon size={14} /> Delete
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </section>
      )}

      {/* MikroTicket "Preview of the ticket" Modal before Creating */}
      {showPreviewModal && (
        <div className="mt-modal-backdrop" role="dialog" aria-modal="true" aria-label="Preview of the ticket">
          <div className="mt-modal-card">
            <div style={{ borderBottom: '1px solid var(--an-border)', paddingBottom: 10 }}>
              <strong style={{ fontSize: '1.12rem' }}>Preview of the ticket</strong>
            </div>
            <div className="mt-ticket-paper" style={{ margin: '0 auto' }}>
              <div className="mt-amber-tip" style={{ marginBottom: 10 }}>
                ℹ Preview the ticket, click &apos;Create tickets&apos; to complete the process
              </div>
              {ticketPrefs.showEnterprise && (
                <div style={{ fontSize: '.9rem', fontWeight: 800, color: '#0f172a' }}>
                  {ticketPrefs.enterpriseName || businessName || activeRouter?.name || 'African Network Wi-Fi'}
                </div>
              )}
              {ticketPrefs.showSerial && <div style={{ fontSize: '.72rem', color: '#64748b', marginTop: 2 }}>#1</div>}
              <div className="mt-ticket-pin-box">
                {(form.prefix || '') + 'X'.repeat(Math.min(10, Math.max(4, Number(form.code_length) || 7)))}
              </div>
              {ticketPrefs.showPlanName && (
                <div style={{ fontSize: '.82rem', fontWeight: 700, color: '#1e293b' }}>{form.plan_name || '1 Day Pass'}</div>
              )}
              {ticketPrefs.showPrice && (
                <div style={{ fontSize: '.9rem', fontWeight: 850, color: '#0f172a', marginTop: 2 }}>
                  {ticketPrefs.currency || '₦'}{Number(form.price || 0).toLocaleString()}
                </div>
              )}
              {ticketPrefs.showWifiName && (
                <div style={{ fontSize: '.76rem', color: '#334155', marginTop: 2 }}>
                  {ticketPrefs.wifiSsid || activeRouter?.name || 'HotSpot Wi-Fi'}
                </div>
              )}
              {ticketPrefs.showQr && (
                <div style={{ margin: '10px auto 6px', width: 72, height: 72, border: '1.5px solid #e2e8f0', borderRadius: 8, display: 'grid', placeItems: 'center', background: '#f8fafc' }}>
                  <svg width="54" height="54" viewBox="0 0 24 24" fill="#0f172a" aria-hidden="true">
                    <path d="M3 3h7v7H3V3zm2 2v3h3V5H5zm9-2h7v7h-7V3zm2 2v3h3V5h-3zM3 14h7v7H3v-7zm2 2v3h3v-3H5zm9 0h2v2h-2v-2zm3-2h4v2h-2v2h-2v-4zm-3 5h3v2h-3v-2zm4 0h3v2h-3v-2z" />
                  </svg>
                </div>
              )}
              <div style={{ fontSize: '.68rem', color: '#64748b', lineHeight: 1.45 }}>
                {ticketPrefs.showTimestamp && <div>{new Date().toISOString().slice(0, 19).replace('T', ' ')}</div>}
                {ticketPrefs.showDns && <div>{activeRouter?.dns_name || 'hotspot.africannetwork.net'}</div>}
                {ticketPrefs.showNote && ticketPrefs.noteText && <div>{ticketPrefs.noteText}</div>}
                {ticketPrefs.showPoweredBy && <div style={{ fontWeight: 700, marginTop: 2 }}>Powered by African Network</div>}
              </div>
            </div>

            <button
              type="button"
              className="an-text-link"
              style={{ background: 'none', border: 0, cursor: 'pointer', fontSize: '.84rem', textAlign: 'center', fontWeight: 700 }}
              onClick={() => {
                setShowPreviewModal(false);
                setShowTicketSettings(true);
              }}
            >
              Go to ticket settings
            </button>

            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: '.82rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={!ticketPrefs.showPreviewBeforeCreate}
                onChange={(e) => updateTicketPref('showPreviewBeforeCreate', !e.target.checked)}
                style={{ width: 17, height: 17 }}
              />
              <span>Do not show this window.</span>
            </label>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <button
                type="button"
                className="an-text-link"
                style={{ background: 'none', border: 0, cursor: 'pointer', fontSize: '.9rem', fontWeight: 750, padding: '8px 14px' }}
                onClick={() => setShowPreviewModal(false)}
              >
                Close
              </button>
              <button
                type="button"
                className="mt-cta-primary"
                style={{ flex: 1, minHeight: 46 }}
                disabled={genBusy}
                onClick={executeGenerate}
              >
                Create {form.quantity} ticket{Number(form.quantity) === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        </div>
      )}

      <VoucherPrintModal
        isOpen={showPrintModal}
        onClose={() => setShowPrintModal(false)}
        vouchers={paginatedVouchers}
        allVouchers={processedVouchers}
        brandName={ticketPrefs.enterpriseName || businessName || activeRouter?.name || 'African Network Wi-Fi'}
        ssid={ticketPrefs.wifiSsid || activeRouter?.name || 'African Network Wi-Fi'}
        defaultPlanName={form.plan_name}
        defaultPrice={form.price}
        defaultExpiry={genResult?.expiry_label || form.expiry_type}
        defaultDataLimit={genResult?.data_limit || form.data_limit}
        showToast={(msg) => setNotice(msg)}
      />
    </div>
  );
}
