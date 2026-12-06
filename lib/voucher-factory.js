import { supabaseAdmin } from './supabase-server.js';
import { createOrQueueHotspotUser, deleteHotspotUser, getHotspotUsers } from './mikrotik.js';
import { durationSeconds } from './voucher-expiry.js';

export const FACTORY_EXPIRY_MAP = {
  '1h': { uptime: '1h', label: '1 Hour' },
  '3h': { uptime: '3h', label: '3 Hours' },
  '5h': { uptime: '5h', label: '5 Hours' },
  '6h': { uptime: '6h', label: '6 Hours' },
  '12h': { uptime: '12h', label: '12 Hours' },
  'daily': { uptime: '1d', label: '1 Day' },
  'weekly': { uptime: '7d', label: '7 Days' },
  'monthly': { uptime: '30d', label: '30 Days' },
};

export function parseFactoryDataLimit(limit) {
  if (!limit) return { bytes: null, label: 'unlimited' };
  const raw = String(limit).trim();
  if (!raw || raw.toLowerCase() === 'unlimited' || raw === '0') {
    return { bytes: null, label: 'unlimited' };
  }
  const match = raw.match(/^(\d+(?:\.\d+)?)\s*(TB|T|GB|G|MB|M|KB|K|B)?$/i);
  if (!match) {
    const num = parseFloat(raw);
    if (isNaN(num) || num <= 0) return { bytes: null, label: 'unlimited' };
    const upper = raw.toUpperCase();
    if (upper.includes('TB') || upper.includes('T')) return { bytes: Math.round(num * 1024 * 1024 * 1024 * 1024), label: `${num}TB` };
    if (upper.includes('GB') || upper.includes('G')) return { bytes: Math.round(num * 1024 * 1024 * 1024), label: `${num}GB` };
    if (upper.includes('MB') || upper.includes('M')) return { bytes: Math.round(num * 1024 * 1024), label: `${num}MB` };
    if (upper.includes('KB') || upper.includes('K')) return { bytes: Math.round(num * 1024), label: `${num}KB` };
    return { bytes: Math.round(num * 1024 * 1024 * 1024), label: `${num}GB` };
  }

  const num = parseFloat(match[1]);
  const unit = (match[2] || '').toUpperCase();
  if (!Number.isFinite(num) || num <= 0) return { bytes: null, label: 'unlimited' };

  if (unit === 'TB' || unit === 'T') return { bytes: Math.round(num * 1024 * 1024 * 1024 * 1024), label: `${num}TB` };
  if (unit === 'GB' || unit === 'G') return { bytes: Math.round(num * 1024 * 1024 * 1024), label: `${num}GB` };
  if (unit === 'MB' || unit === 'M') return { bytes: Math.round(num * 1024 * 1024), label: `${num}MB` };
  if (unit === 'KB' || unit === 'K') return { bytes: Math.round(num * 1024), label: `${num}KB` };
  if (unit === 'B') {
    if (num < 1024 * 1024) return { bytes: Math.round(num * 1024 * 1024 * 1024), label: `${num}GB` };
    return { bytes: Math.round(num), label: `${Math.round(num / (1024 * 1024))}MB` };
  }

  if (num <= 1024) return { bytes: Math.round(num * 1024 * 1024 * 1024), label: `${num}GB` };
  if (num < 1024 * 1024) return { bytes: Math.round(num * 1024 * 1024), label: `${num}MB` };
  return { bytes: Math.round(num), label: `${Math.round(num / (1024 * 1024))}MB` };
}

export async function provisionRouterVoucherBatch({ router, userId, body }) {
  if (!router?.id) {
    throw new Error('Target router is required');
  }
  if (router.connection_mode === 'direct' && (!router.ip_address || ['pending_bootstrap', 'awaiting_vps'].includes(router.onboarding_status))) {
    const err = new Error('This router has not completed its setup command yet. Paste the 1-line setup command on your MikroTik first.');
    err.status = 409;
    throw err;
  }

  const {
    quantity = 1,
    prefix = '',
    code_format = 'numbers_only',
    code_length = 6,
    login_mode = 'pin_only',
    password_length,
    expiry_mode = 'elapsed',
    profile = 'default',
    expiry_type = 'daily',
    custom_duration,
    duration_days,
    duration_hours,
    duration_minutes,
    data_limit = 'unlimited',
    price = 0,
    plan_name = 'Generated Voucher',
    devices = 1,
    upload_speed = '12M',
    download_speed = '12M',
  } = body;

  const count = Math.min(Math.max(Number(quantity) || 1, 1), 100);
  const codeLen = Math.min(Math.max(Number(code_length) || 6, 4), 12);
  const passLen = Math.min(Math.max(Number(password_length) || codeLen, 4), 12);
  const effectiveLoginMode = login_mode === 'user_pass' ? 'user_pass' : 'pin_only';
  const effectiveExpiryMode = expiry_mode === 'paused' ? 'paused' : 'elapsed';
  const effectiveExpiryPolicy = effectiveExpiryMode === 'paused' ? 'uptime_only' : 'first_login';
  const cleanPrefix = typeof prefix === 'string'
    ? prefix.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12)
    : '';

  const mapped = FACTORY_EXPIRY_MAP[expiry_type];
  const hasDhm = expiry_type === 'custom'
    && (duration_days !== undefined || duration_hours !== undefined || duration_minutes !== undefined);
  const dhmDays = Math.max(0, Math.min(365, Math.floor(Number(duration_days) || 0)));
  const dhmHours = Math.max(0, Math.min(23, Math.floor(Number(duration_hours) || 0)));
  const dhmMinutes = Math.max(0, Math.min(59, Math.floor(Number(duration_minutes) || 0)));
  const dhmSeconds = (dhmDays * 86400) + (dhmHours * 3600) + (dhmMinutes * 60);

  const rawDuration = expiry_type === 'custom'
    ? (hasDhm && dhmSeconds > 0 ? `${dhmSeconds}s` : (custom_duration || '1d'))
    : mapped?.uptime;
  const durationSec = durationSeconds(rawDuration);
  if (!durationSec || durationSec > 366 * 86400) {
    const err = new Error('Choose a valid duration, for example 1h, 5h, 24h, 2d, 7d or 30d (maximum 366 days).');
    err.status = 400;
    throw err;
  }
  const limitUptime = durationSec % 86400 === 0
    ? `${durationSec / 86400}d`
    : durationSec % 3600 === 0
      ? `${durationSec / 3600}h`
      : durationSec % 60 === 0
        ? `${durationSec / 60}m`
        : `${durationSec}s`;

  const formatDhmLabel = () => {
    const parts = [];
    if (dhmDays > 0) parts.push(`${dhmDays}d`);
    if (dhmHours > 0) parts.push(`${dhmHours}h`);
    if (dhmMinutes > 0) parts.push(`${dhmMinutes}m`);
    return parts.join(' ') || custom_duration || 'Custom';
  };
  const expiryLabel = expiry_type === 'custom'
    ? (hasDhm && dhmSeconds > 0 ? formatDhmLabel() : (custom_duration || 'Custom'))
    : (mapped?.label || expiry_type);

  const parsedDataLimit = parseFactoryDataLimit(data_limit);
  const limitBytesTotal = parsedDataLimit.bytes;
  const normalizedDataLimit = parsedDataLimit.label;
  const effectiveDevices = Math.min(Math.max(Number(devices) || 1, 1), 100);
  const hotspotUrl = router.dns_name
    ? router.dns_name.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
    : 'hotspot.mycollectivesub.net';

  let charSet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  if (code_format === 'numbers_only') {
    charSet = '0123456789';
  } else if (code_format === 'letters_only' || code_format === 'alpha_only') {
    charSet = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  }

  const usedCodes = new Set();
  const generateCode = () => {
    let code;
    let attempts = 0;
    do {
      code = cleanPrefix;
      for (let i = 0; i < codeLen; i++) {
        code += charSet.charAt(Math.floor(Math.random() * charSet.length));
      }
      attempts++;
    } while (usedCodes.has(code) && attempts < 40);
    usedCodes.add(code);
    return code;
  };
  const generatePassword = () => {
    let pass = '';
    for (let i = 0; i < passLen; i++) {
      pass += charSet.charAt(Math.floor(Math.random() * charSet.length));
    }
    return pass;
  };

  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randTag = Math.random().toString(36).substring(2, 6).toUpperCase();
  const batchId = `BATCH-${dateStr}-${randTag}`;

  const results = [];
  const errors = [];
  const factorySetupCache = new Set();

  for (let i = 0; i < count; i++) {
    const code = generateCode();
    const voucherPassword = effectiveLoginMode === 'user_pass' ? generatePassword() : '';
    const serialNum = i + 1;
    const cleanDataLabel = normalizedDataLimit && normalizedDataLimit !== 'unlimited' ? ` • ${normalizedDataLimit}` : '';
    const timerTag = effectiveExpiryMode === 'paused' ? 'Paused' : 'Elapsed';

    try {
      const routerResult = await createOrQueueHotspotUser({
        code,
        password: voucherPassword,
        login_mode: effectiveLoginMode,
        profile: profile !== 'default' ? profile : undefined,
        limitUptime,
        comment: `Batch: ${plan_name} (${expiryLabel} · ${timerTag}${cleanDataLabel}) [${batchId} #${serialNum}] — ₦${price}`,
        shared_users: effectiveDevices,
        rate_limit: `${upload_speed}/${download_speed}`,
        expiry_mode: effectiveExpiryMode,
        limit_bytes_total: limitBytesTotal,
        routerId: router.id,
        expiryPolicy: effectiveExpiryPolicy,
        factorySetupCache,
      });

      const insertPayload = {
        voucher_code: code,
        profile_name: plan_name,
        price: Number(price),
        is_used: false,
        duration: limitUptime,
        expiry_policy: effectiveExpiryPolicy,
        activated_at: null,
        expires_at: null,
        status: 'active',
        batch_id: batchId,
        data_limit: normalizedDataLimit || 'unlimited',
        serial_number: serialNum,
        last_router_id: router.id,
        origin_location_id: router.location_id || null,
        ...(userId ? { issued_by: userId } : {}),
      };

      let { data: insertedVoucher, error: insertError } = await supabaseAdmin
        .from('vouchers')
        .insert(insertPayload)
        .select('id')
        .single();

      // Graceful fallback if issued_by column migration has not been pushed yet
      if (insertError && /issued_by/i.test(insertError.message || '')) {
        const { issued_by: _omit, ...legacyPayload } = insertPayload;
        const retry = await supabaseAdmin.from('vouchers').insert(legacyPayload).select('id').single();
        insertedVoucher = retry.data;
        insertError = retry.error;
      }

      if (insertError) {
        if (routerResult.routerId) {
          await deleteHotspotUser(routerResult.routerId, router.id).catch(() => {});
        }
        throw new Error(
          insertError.code === '23505'
            ? 'Generated code collided with an existing voucher. Try increasing code length or adding a prefix.'
            : 'Voucher could not be saved in the database. Router rollback was attempted.'
        );
      }

      const qrUrl = `http://${hotspotUrl}/login?code=${encodeURIComponent(code)}`;
      results.push({
        id: insertedVoucher?.id || null,
        code,
        password: voucherPassword || undefined,
        login_mode: effectiveLoginMode,
        expiry_mode: effectiveExpiryMode,
        serial_number: serialNum,
        router_id: routerResult.routerId || null,
        target_router_id: router.id,
        queued: Boolean(routerResult.queued),
        profile: routerResult.profile,
        expiry: expiryLabel,
        data_limit: normalizedDataLimit === 'unlimited' ? 'Unlimited' : normalizedDataLimit,
        price: Number(price),
        batch_id: batchId,
        qr_url: qrUrl,
      });
    } catch (err) {
      errors.push({ code, serial_number: serialNum, error: err.message });
      const isConnErr =
        err.name === 'AbortError' ||
        err.name === 'TimeoutError' ||
        err.message?.includes('timeout') ||
        err.message?.includes('fetch failed') ||
        err.message?.includes('ECONNREFUSED');
      if (isConnErr) {
        break;
      }
    }
  }

  return {
    success: results.length > 0,
    ...(results.length === 0 ? { error: errors[0]?.error ? `Router error: ${errors[0].error}` : 'No vouchers were created' } : {}),
    batch_id: batchId,
    router_id: router.id,
    router_name: router.name,
    queued: router.connection_mode === 'polling',
    generated: results.length,
    failed: count - results.length,
    vouchers: results,
    errors: errors.length > 0 ? errors : undefined,
    expiry_type,
    expiry_label: expiryLabel,
    expiry_mode: effectiveExpiryMode,
    login_mode: effectiveLoginMode,
    limit_uptime: limitUptime,
    expiry_policy: effectiveExpiryPolicy,
    data_limit: normalizedDataLimit === 'unlimited' ? 'Unlimited' : normalizedDataLimit,
    hotspot_url: hotspotUrl,
  };
}

export async function listRouterVoucherBatches({ allowedRouterIds = [], filterRouterId = '', batchId = '' }) {
  if (!allowedRouterIds.length) {
    return batchId ? { success: true, batch_id: batchId, vouchers: [] } : { success: true, batches: [] };
  }

  if (filterRouterId && !allowedRouterIds.includes(filterRouterId)) {
    return batchId ? { success: true, batch_id: batchId, vouchers: [] } : { success: true, batches: [] };
  }

  const targetIds = filterRouterId ? [filterRouterId] : allowedRouterIds;

  if (batchId) {
    const { data: vouchers, error } = await supabaseAdmin
      .from('vouchers')
      .select('*')
      .eq('batch_id', batchId)
      .in('last_router_id', targetIds)
      .order('serial_number', { ascending: true });
    if (error) throw error;
    return { success: true, batch_id: batchId, vouchers: vouchers || [] };
  }

  const { data: rows, error } = await supabaseAdmin
    .from('vouchers')
    .select('batch_id, profile_name, price, data_limit, duration, created_at, is_used, status, last_router_id, origin_location_id')
    .not('batch_id', 'is', null)
    .in('last_router_id', targetIds)
    .order('created_at', { ascending: false })
    .limit(600);

  if (error) throw error;

  const batchMap = new Map();
  for (const v of rows || []) {
    if (!batchMap.has(v.batch_id)) {
      batchMap.set(v.batch_id, {
        batch_id: v.batch_id,
        plan_name: v.profile_name,
        price: Number(v.price) || 0,
        data_limit: v.data_limit || 'Unlimited',
        duration: v.duration || '',
        created_at: v.created_at,
        router_id: v.last_router_id || null,
        location_id: v.origin_location_id || null,
        total: 0,
        used: 0,
        available: 0,
      });
    }
    const b = batchMap.get(v.batch_id);
    b.total++;
    if (v.is_used || v.status === 'expired') b.used++;
    else b.available++;
  }

  return { success: true, batches: Array.from(batchMap.values()).slice(0, 30) };
}

export async function deleteRouterVoucherOrBatch({ allowedRouterIds = [], voucherId = null, batchId = null }) {
  if (!allowedRouterIds.length) {
    return { success: false, status: 404, error: 'No matching voucher found for your routers' };
  }

  let rows = [];
  if (batchId) {
    const { data, error } = await supabaseAdmin
      .from('vouchers')
      .select('id, voucher_code, last_router_id')
      .eq('batch_id', batchId)
      .in('last_router_id', allowedRouterIds);
    if (error) throw error;
    rows = data || [];
  } else if (voucherId) {
    const { data, error } = await supabaseAdmin
      .from('vouchers')
      .select('id, voucher_code, last_router_id')
      .eq('id', voucherId)
      .in('last_router_id', allowedRouterIds);
    if (error) throw error;
    rows = data || [];
  }

  if (rows.length === 0) {
    return { success: false, status: 404, error: 'Voucher or batch not found on your routers' };
  }

  const targetRouterId = rows[0].last_router_id;
  const codes = rows.map((r) => r.voucher_code).filter(Boolean);
  let routerRemoved = 0;

  if (codes.length > 0 && targetRouterId) {
    try {
      const routerUsers = await getHotspotUsers(targetRouterId);
      for (const code of codes) {
        const match = (routerUsers || []).find((u) => u.name === code);
        if (match?.['.id']) {
          try {
            await deleteHotspotUser(match['.id'], targetRouterId);
            routerRemoved++;
          } catch {}
        }
      }
    } catch {}
  }

  const ids = rows.map((r) => r.id);
  const { data: deleted, error: delErr } = await supabaseAdmin
    .from('vouchers')
    .delete()
    .in('id', ids)
    .select('id');
  if (delErr) throw delErr;

  return {
    success: true,
    deleted: deleted?.length || 0,
    router_removed: routerRemoved,
    batch_id: batchId || undefined,
    voucher_id: voucherId || undefined,
  };
}
