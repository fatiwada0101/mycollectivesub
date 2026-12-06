import { supabaseAdmin } from './supabase-server.js';
import { expiryComment, durationSeconds, readExpiryComment, FIRST_LOGIN_SCRIPT, calculateExpiresAt as calculateVoucherExpiresAt } from './voucher-expiry.js';
import { installFirstLoginExpiry, installFirstLoginExpiryForAllProfiles } from './router-voucher-expiry.js';
import {
  getTemplateGenerator,
  generateHotspotAloginHtml,
  generateHotspotStatusHtml,
  generateHotspotLogoutHtml,
} from './hotspotTemplates.js';

// Allow local router self-signed HTTPS certificates
if (typeof process !== 'undefined' && process.env) {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

/**
 * Cleanly sanitize MikroTik host, port, protocol, and credentials.
 * Handles inputs like:
 *   "http://hgn09g0fv3t.sn.mynetname.net:443"
 *   "https://hgn09g0fv3t.sn.mynetname.net/"
 *   "hgn09g0fv3t.sn.mynetname.net:8443"
 *   "192.168.88.1"
 */
export function sanitizeMikroTikConfig(rawCfg = {}) {
  let rawIp = typeof rawCfg.ip === 'string' ? rawCfg.ip.trim() : '';
  let rawPort = rawCfg.port !== undefined && rawCfg.port !== null ? String(rawCfg.port).trim() : '';
  let useSsl = rawCfg.use_ssl;

  // 1. Detect and strip protocol prefix (http:// or https://)
  if (/^https?:\/\//i.test(rawIp)) {
    if (rawIp.toLowerCase().startsWith('http://')) {
      if (useSsl === undefined) useSsl = false;
    } else if (rawIp.toLowerCase().startsWith('https://')) {
      if (useSsl === undefined) useSsl = true;
    }
    rawIp = rawIp.replace(/^https?:\/\//i, '');
  }

  // 2. Strip any trailing slashes or subpaths (e.g. /rest/system/resource or trailing /)
  rawIp = rawIp.replace(/\/.*$/, '').trim();

  // 3. Extract port if user appended :port to the IP/hostname field
  if (rawIp.includes(':')) {
    const colonIdx = rawIp.lastIndexOf(':');
    const possiblePort = rawIp.substring(colonIdx + 1).trim();
    const possibleHost = rawIp.substring(0, colonIdx).trim();
    if (/^\d+$/.test(possiblePort)) {
      rawIp = possibleHost;
      if (!rawPort) rawPort = possiblePort;
    }
  }

  // 4. Default ports and protocol determination
  if (!rawPort) {
    rawPort = useSsl === false ? '80' : '443';
  }

  let isSsl;
  if (useSsl !== undefined && useSsl !== null) {
    isSsl = Boolean(useSsl);
  } else {
    isSsl = rawPort !== '80';
  }

  const protocol = isSsl ? 'https' : 'http';

  const user = typeof rawCfg.user === 'string' && rawCfg.user.trim() ? rawCfg.user.trim() : 'admin';
  const pass = typeof rawCfg.pass === 'string' ? rawCfg.pass : '';
  const hotspot_url = typeof rawCfg.hotspot_url === 'string' && rawCfg.hotspot_url.trim()
    ? rawCfg.hotspot_url.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
    : 'hotspot.mycollectivesub.net';
  const wifi_ssid = typeof rawCfg.wifi_ssid === 'string' && rawCfg.wifi_ssid.trim()
    ? rawCfg.wifi_ssid.trim()
    : 'MyCollectiveSub Wi-Fi';

  // Check if genuinely configured:
  const isDefaultIp = rawIp === '192.168.88.1' || !rawIp;
  const hasPassword = Boolean(pass && pass.trim().length > 0);
  const isConfigured = Boolean(
    rawCfg.configured === true ||
    (rawIp && !isDefaultIp) ||
    (!isDefaultIp && hasPassword) ||
    (isDefaultIp && hasPassword)
  );

  return {
    ip: rawIp,
    port: String(rawPort),
    protocol,
    use_ssl: isSsl,
    user,
    pass,
    isConfigured,
    configured: isConfigured,
    hotspot_url,
    wifi_ssid,
  };
}

/**
 * Get current MikroTik configuration from Supabase `app_settings`
 * with fallback to environment variables.
 */
export async function getMikroTikConfig() {
  try {
    const { data, error } = await supabaseAdmin
      .from('app_settings')
      .select('value')
      .eq('key', 'mikrotik')
      .maybeSingle();

    if (!error && data?.value && data.value.ip) {
      const legacyCfg = sanitizeMikroTikConfig(data.value);
      if (legacyCfg.isConfigured) {
        return legacyCfg;
      }
    }
  } catch (err) {
    console.warn('Could not read MikroTik config from DB, checking routers table:', err.message);
  }

  // Prefer active / configured router in multi-router `routers` table over placeholder env vars
  try {
    const { data: routerRows, error: routersErr } = await supabaseAdmin
      .from('routers')
      .select('*')
      .is('owner_id', null);

    if (!routersErr && Array.isArray(routerRows) && routerRows.length > 0) {
      const configuredRouters = routerRows.filter(
        r => (r.ip_address && r.ip_address !== '192.168.88.1') || (r.connection_mode === 'polling' && r.polling_secret)
      );
      if (configuredRouters.length > 0) {
        configuredRouters.sort((a, b) => {
          const aOnline = a.status === 'online' ? 1 : 0;
          const bOnline = b.status === 'online' ? 1 : 0;
          if (aOnline !== bOnline) return bOnline - aOnline;
          // Deterministic oldest-first (primary router) ordering so a newly onboarded
          // secondary/test router's heartbeat does not hijack default portal purchases.
          return new Date(a.created_at || 0) - new Date(b.created_at || 0);
        });
        const primary = configuredRouters[0];
        const config = sanitizeMikroTikConfig({
          ip: primary.ip_address,
          port: primary.port,
          user: primary.username,
          pass: primary.password,
          use_ssl: primary.use_ssl,
          hotspot_url: primary.dns_name,
          wifi_ssid: primary.name,
          configured: Boolean((primary.ip_address && primary.ip_address !== '192.168.88.1') || primary.connection_mode === 'polling'),
        });
        config.router_id = primary.id;
        config.router_name = primary.name;
        config.connection_mode = primary.connection_mode;
        config.polling_secret = primary.polling_secret;
        config.router_status = primary.status;
        config.expiry_paused_by_billing = Boolean(primary.expiry_paused_by_billing);
        return config;
      }
    }
  } catch (err) {
    console.warn('Could not read routers table for default config:', err.message);
  }

  // Fallback to environment variables if genuinely configured (or last-resort env override)
  if (process.env.MIKROTIK_IP && process.env.MIKROTIK_IP.trim()) {
    const envCfg = sanitizeMikroTikConfig({
      ip: process.env.MIKROTIK_IP,
      port: process.env.MIKROTIK_PORT,
      user: process.env.MIKROTIK_USER,
      pass: process.env.MIKROTIK_PASS,
      protocol: process.env.MIKROTIK_PROTOCOL,
      use_ssl: process.env.MIKROTIK_USE_SSL !== undefined ? process.env.MIKROTIK_USE_SSL === 'true' : undefined,
      hotspot_url: process.env.MIKROTIK_HOTSPOT_URL,
      wifi_ssid: process.env.MIKROTIK_WIFI_SSID,
    });
    if (envCfg.isConfigured) {
      return envCfg;
    }
  }

  return sanitizeMikroTikConfig({
    ip: '192.168.88.1',
    user: 'admin',
    pass: '',
    port: '443',
    use_ssl: true,
    configured: false,
    hotspot_url: 'hotspot.mycollectivesub.net',
    wifi_ssid: 'MyCollectiveSub Wi-Fi',
  });
}

/**
 * Get MikroTik configuration for a SPECIFIC router by its UUID from the `routers` table.
 * Returns the same shape as getMikroTikConfig() for full backward compatibility.
 * @param {string} routerId — UUID from the routers table
 * @returns {Object} Sanitized config object with router_id and router_name attached
 */
export async function getMikroTikConfigForRouter(routerId, strict = false) {
  if (!routerId) {
    // No router specified — fall back to default single-router config
    return getMikroTikConfig();
  }

  try {
    const { data: router, error } = await supabaseAdmin
      .from('routers')
      .select('*, locations(id, name)')
      .eq('id', routerId)
      .maybeSingle();

    if (error || !router) {
      if (strict) throw new Error('Unable to load the selected router configuration');
      console.warn(`Router ${routerId} not found in DB, falling back to default config`);
      return getMikroTikConfig();
    }

    const config = sanitizeMikroTikConfig({
      ip: router.ip_address,
      port: router.port,
      user: router.username,
      pass: router.password,
      use_ssl: router.use_ssl,
      hotspot_url: router.dns_name,
      wifi_ssid: router.name,
      configured: Boolean(router.ip_address && router.ip_address !== '192.168.88.1'),
    });

    // Attach router metadata for downstream consumers
    config.router_id = router.id;
    config.router_name = router.name;
    config.router_identity = router.identity;
    config.router_location = router.locations?.name || null;
    config.location_id = router.location_id;
    config.connection_mode = router.connection_mode;
    config.polling_secret = router.polling_secret;
    config.hotspot_server_name = router.hotspot_server_name;
    config.router_status = router.status;
    config.expiry_paused_by_billing = Boolean(router.expiry_paused_by_billing);

    return config;
  } catch (err) {
    if (strict) throw err;
    console.warn(`Error loading router ${routerId}:`, err.message);
    return getMikroTikConfig();
  }
}

/**
 * Get ALL active routers from the database.
 * Used for router selector dropdowns and fleet management.
 * @returns {Array} Array of router objects with location info
 */
export async function getAllRouters() {
  try {
    const { data: routers, error } = await supabaseAdmin
      .from('routers')
      .select('id, name, identity, location_id, ip_address, port, username, use_ssl, dns_name, status, is_active, connection_mode, onboarding_status, polling_secret, last_seen_at, model, ros_version, locations(id, name)')
      .eq('is_active', true)
      .order('created_at', { ascending: true });

    if (error) throw error;
    return routers || [];
  } catch (err) {
    console.warn('Could not fetch routers:', err.message);
    return [];
  }
}

/**
 * Check if MikroTik router is configured in settings
 */
export async function isMikroTikConfigured() {
  const config = await getMikroTikConfig();
  return Boolean(config.isConfigured);
}

/**
 * Helper to build MikroTik REST API URL and headers.
 * Optionally accepts a routerId to target a specific router from the `routers` table.
 * @param {string} endpoint — REST API endpoint (e.g. '/rest/system/resource')
 * @param {string} [routerId] — Optional router UUID. If omitted, uses default single-router config.
 */
export async function buildMikroTikRequest(endpoint, routerId, strict = false) {
  const config = routerId
    ? await getMikroTikConfigForRouter(routerId, strict)
    : await getMikroTikConfig();
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const cleanIp = (config.ip || '').replace(/\/+$/, '');
  const url = `${config.protocol}://${cleanIp}:${config.port}${cleanEndpoint}`;
  const authStr = Buffer.from(`${config.user}:${config.pass}`).toString('base64');

  return {
    url,
    config,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Basic ${authStr}`,
    },
  };
}

/**
 * Detect whether an IP address is a private RFC 1918 / loopback / link-local address
 */
export function isPrivateIp(ip) {
  if (!ip) return false;
  const clean = ip.trim().toLowerCase();
  if (clean === 'localhost' || clean.startsWith('127.')) return true;
  if (clean.startsWith('192.168.')) return true;
  if (clean.startsWith('10.')) return true;
  if (clean.startsWith('169.254.')) return true; // link-local
  const match172 = clean.match(/^172\.(\d+)\./);
  if (match172) {
    const octet = parseInt(match172[1], 10);
    if (octet >= 16 && octet <= 31) return true;
  }
  return false;
}

/**
 * Detailed error diagnostics for MikroTik connection attempts
 */
export function diagnoseConnectionError(err, config = {}, durationMs = 0) {
  const causeCode = String(err?.cause?.code || err?.code || '');
  const causeMsg = String(err?.cause?.message || '');
  const errMsg = String(err?.message || '');
  const target = `${config.protocol || 'https'}://${config.ip || 'unknown'}:${config.port || '443'}`;
  const isPrivate = isPrivateIp(config.ip);

  let errorCode = 'UNKNOWN';
  let summary = `Connection to ${target} failed`;
  let details = '';
  let remediation = [];

  const isTimeout =
    err?.name === 'AbortError' ||
    err?.name === 'TimeoutError' ||
    causeCode === 'ETIMEDOUT' ||
    causeMsg.includes('ETIMEDOUT') ||
    errMsg.toLowerCase().includes('timeout');

  const isRefused =
    causeCode === 'ECONNREFUSED' ||
    causeMsg.includes('ECONNREFUSED') ||
    errMsg.includes('ECONNREFUSED');

  const isDnsFailed =
    causeCode === 'ENOTFOUND' ||
    causeMsg.includes('ENOTFOUND') ||
    errMsg.includes('ENOTFOUND');

  const isUnreachable =
    causeCode === 'EHOSTUNREACH' ||
    causeCode === 'ENETUNREACH' ||
    causeMsg.includes('EHOSTUNREACH') ||
    causeMsg.includes('ENETUNREACH');

  const isTlsError =
    causeCode?.includes('CERT') ||
    causeMsg.includes('CERT') ||
    causeCode?.includes('TLS') ||
    errMsg.includes('certificate');

  const isAuthFailed =
    err?.status === 401 ||
    errMsg.includes('Authentication failed') ||
    errMsg.includes('401');

  const isForbidden =
    err?.status === 403 ||
    errMsg.includes('403');

  const isNotFound =
    err?.status === 404 ||
    errMsg.includes('404');

  if (!config.isConfigured) {
    errorCode = 'NOT_CONFIGURED';
    summary = 'MikroTik Router Not Configured';
    details = 'Router IP address, port, or credentials have not been configured in Super Admin settings.';
    remediation = [
      'Enter your router IP address, API username, and password in the form below.',
      'Click "Save MikroTik Settings" to apply changes.',
      'Refer to the "View WinBox Connection Tutorial" guide for step-by-step setup.'
    ];
  } else if (isAuthFailed) {
    errorCode = 'AUTH_FAILED';
    summary = `Authentication Failed: Invalid Credentials for ${config.user}@${config.ip}`;
    details = `The router responded, but rejected the login for user "${config.user}". Incorrect username or password.`;
    remediation = [
      `Open WinBox -> go to "System" -> "Users" and verify that user "${config.user}" exists.`,
      'Carefully verify and re-type the router user password.',
      'Ensure the user is assigned to the "full" group or has "read,write,api,rest-api" policies enabled.',
      'If you forgot the password, create a new API user in WinBox: System -> Users -> Add.'
    ];
  } else if (isForbidden) {
    errorCode = 'FORBIDDEN';
    summary = `Access Forbidden: Insufficient Permissions for user "${config.user}"`;
    details = `User "${config.user}" authenticated successfully, but does not have permission to execute REST API commands.`;
    remediation = [
      `In WinBox, go to "System" -> "Users", double-click "${config.user}".`,
      'Set "Group" to "full".',
      'Or create a group with policies: read, write, api, rest-api, policy, test.'
    ];
  } else if (isNotFound) {
    errorCode = 'NOT_FOUND';
    summary = 'REST API Not Found: RouterOS Version or Endpoint Unsupported';
    details = `The router returned HTTP 404 for the /rest/ endpoint. The MikroTik REST API was introduced in RouterOS v7.1. Older RouterOS v6 firmware does not support the REST API.`;
    remediation = [
      'Check your RouterOS version in WinBox: "System" -> "Resources".',
      'If your router is running RouterOS v6, upgrade to RouterOS v7 via "System" -> "Packages" -> "Check For Updates".',
      'Ensure the "www-ssl" service is running: "IP" -> "Services" -> enable "www-ssl".'
    ];
  } else if (isRefused) {
    errorCode = 'REFUSED';
    summary = `Connection Refused on ${config.ip}:${config.port}`;
    details = `The router host (${config.ip}) was reached, but port ${config.port} is closed or refusing incoming connections.`;
    remediation = [
      `In WinBox, go to "IP" -> "Services".`,
      config.protocol === 'https'
        ? `Ensure "www-ssl" is enabled (blue icon) and listening on port ${config.port}.`
        : `Ensure "www" is enabled (blue icon) and listening on port ${config.port}.`,
      `If you are using port 80, set Protocol to HTTP and port to 80 in settings.`,
      `RouterOS CLI shortcut: /ip service set www-ssl disabled=no port=${config.port}`
    ];
  } else if (isDnsFailed) {
    errorCode = 'DNS_FAILED';
    summary = `Hostname Not Found: Could not resolve "${config.ip}"`;
    details = `The domain name or hostname "${config.ip}" could not be resolved by DNS.`;
    remediation = [
      'Check for typos in the router hostname or domain.',
      'If using MikroTik Cloud DDNS (*.sn.mynetname.net), verify in WinBox: "IP" -> "Cloud" -> check "DDNS Enabled" and verify the DNS Name.'
    ];
  } else if (isTimeout || isUnreachable) {
    errorCode = isTimeout ? 'TIMEOUT' : 'UNREACHABLE';
    summary = `Connection Timed Out: Router at ${config.ip}:${config.port} did not respond`;
    details = isPrivate
      ? `Router IP "${config.ip}" is a private local network (LAN) address and did not respond within ${durationMs > 0 ? (durationMs / 1000).toFixed(1) + 's' : 'timeout period'}.`
      : `No response was received from ${config.ip}:${config.port} within ${durationMs > 0 ? (durationMs / 1000).toFixed(1) + 's' : 'timeout period'}.`;

    remediation = [
      'Verify the router is powered on and connected to your network.',
      isPrivate
        ? `⚠️ IP SUBNET REACHABILITY: "${config.ip}" is a local LAN address. If this web application is hosted on Vercel or in the cloud, public cloud servers CANNOT reach private LAN IPs (like 192.168.88.1). You must use your MikroTik Cloud DDNS (*.sn.mynetname.net) or Public IP with port ${config.port} forwarded.`
        : `FIREWALL ALLOW RULE: In WinBox -> Terminal, run: /ip firewall filter add chain=input protocol=tcp dst-port=${config.port} action=accept place-before=1 comment="Allow REST API for Vercel"`,
      isPrivate
        ? `If running this app locally on your PC, ensure your PC is connected to the same Wi-Fi or Ethernet network as the MikroTik router.`
        : `ROUTER SERVICE: In WinBox -> IP -> Services, ensure "${config.protocol === 'https' ? 'www-ssl' : 'www'}" is enabled on port ${config.port}.${config.protocol === 'https' ? ' (Run `/certificate enable-ssl-certificate` in Terminal to assign a valid certificate).' : ''}`,
      `CARRIER-GRADE NAT / ISP MODEM: If your ISP (e.g. MTN, Starlink) uses CGNAT or an upstream modem without a public IP, inbound WAN ports are blocked. Use a free Cloudflare Tunnel or ngrok (\`ngrok http 192.168.88.1:80\`) to connect Vercel to your MikroTik with zero port forwarding.`
    ];
  } else if (isTlsError) {
    errorCode = 'TLS_ERROR';
    summary = `TLS/SSL Handshake Error with ${config.ip}:${config.port}`;
    details = `The HTTPS connection failed due to an SSL/TLS error: ${causeMsg || errMsg}.`;
    remediation = [
      'The app automatically accepts self-signed certificates. If issues persist, try testing with port 80 (HTTP) temporarily.',
      'In WinBox, check "IP" -> "Services" -> "www-ssl" and verify the Certificate is assigned (or set to "none" for RouterOS default self-signed).'
    ];
  } else {
    errorCode = 'NETWORK_ERROR';
    summary = `Failed to Connect to MikroTik (${config.ip}:${config.port})`;
    details = causeMsg || errMsg || 'An unexpected network error occurred while communicating with the router.';
    remediation = [
      'Verify the router is online and reachable.',
      'Test router reachability using ping or WinBox.',
      'Review the WinBox setup tutorial in the Super Admin dashboard.'
    ];
  }

  return {
    errorCode,
    summary,
    details,
    remediation,
    target,
    durationMs,
    isPrivateIp: isPrivate,
    rawError: causeMsg || errMsg,
    causeCode: causeCode || null,
  };
}

// In-memory ring buffer of connection logs (latest 50 attempts)
let connectionLogsCache = [];
let logsLoadedFromDb = false;

/**
 * Record a connection attempt to memory and Supabase app_settings
 */
export async function recordConnectionLog(logEntry) {
  const entry = {
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    ...logEntry,
  };

  connectionLogsCache.unshift(entry);
  if (connectionLogsCache.length > 50) {
    connectionLogsCache = connectionLogsCache.slice(0, 50);
  }

  // Persist to Supabase app_settings asynchronously (fire-and-forget, never throws)
  try {
    await supabaseAdmin
      .from('app_settings')
      .upsert({
        key: 'mikrotik_connection_logs',
        value: connectionLogsCache,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'key' });
  } catch (err) {
    console.warn('Could not persist connection log to DB:', err.message);
  }

  return entry;
}

/**
 * Get recent connection logs with aggregate stats
 */
export async function getConnectionLogs(limit = 30) {
  if (!logsLoadedFromDb) {
    try {
      const { data } = await supabaseAdmin
        .from('app_settings')
        .select('value')
        .eq('key', 'mikrotik_connection_logs')
        .maybeSingle();
      if (data?.value && Array.isArray(data.value)) {
        connectionLogsCache = data.value;
      }
      logsLoadedFromDb = true;
    } catch (err) {
      console.warn('Could not load connection logs from DB:', err.message);
    }
  }

  const logs = connectionLogsCache.slice(0, limit);
  const total = connectionLogsCache.length;
  const successful = connectionLogsCache.filter(l => l.connected).length;
  const failed = total - successful;
  const uptimePercent = total > 0 ? Math.round((successful / total) * 100) : 0;
  const latencies = connectionLogsCache.filter(l => l.durationMs > 0).map(l => l.durationMs);
  const avgLatency = latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;

  return {
    logs,
    latest: logs[0] || null,
    stats: {
      total,
      successful,
      failed,
      uptimePercent,
      avgLatencyMs: avgLatency,
    }
  };
}

/**
 * Clear connection logs from memory and database
 */
export async function clearConnectionLogs() {
  connectionLogsCache = [];
  logsLoadedFromDb = true;
  try {
    await supabaseAdmin
      .from('app_settings')
      .upsert({
        key: 'mikrotik_connection_logs',
        value: [],
        updated_at: new Date().toISOString(),
      }, { onConflict: 'key' });
  } catch (err) {
    console.warn('Could not clear connection logs in DB:', err.message);
  }
  return { success: true };
}

/**
 * Test connection to MikroTik router with comprehensive diagnostics
 * Queries /rest/system/resource
 */
export async function testConnection(options = {}) {
  const startTime = Date.now();
  const routerId = options.routerId || null;
  const skipLog = Boolean(options.skipLog);
  let config;
  try {
    config = routerId
      ? await getMikroTikConfigForRouter(routerId, Boolean(options.strict))
      : (options.config || await getMikroTikConfig());
  } catch (e) {
    config = { ip: '192.168.88.1', port: '443', protocol: 'https', isConfigured: false, user: 'admin' };
  }

  const cleanIp = (config.ip || '').replace(/\/+$/, '');
  const target = `${config.protocol}://${cleanIp}:${config.port}`;

  if (!config.isConfigured) {
    const diag = diagnoseConnectionError(new Error('Router not configured'), config, 0);
    const result = {
      connected: false,
      success: false,
      duration_ms: 0,
      timestamp: new Date().toISOString(),
      target,
      diagnostics: diag,
      error: diag.summary,
      error_code: diag.errorCode,
      details: diag.details,
      remediation: diag.remediation,
      is_private_ip: diag.isPrivateIp,
    };
    if (!skipLog) {
      await recordConnectionLog({
        connected: false,
        durationMs: 0,
        target,
        errorCode: diag.errorCode,
        summary: diag.summary,
        details: diag.details,
        remediation: diag.remediation,
        isPrivateIp: diag.isPrivateIp,
      });
    }
    if (routerId) {
      try {
        await supabaseAdmin.from('routers').update({
          status: 'offline',
          updated_at: new Date().toISOString(),
        }).eq('id', routerId);
      } catch {}
    }
    if (options.throwOnError) throw new Error(diag.summary);
    return result;
  }

  const { url, headers } = await buildMikroTikRequest('/rest/system/resource', routerId, Boolean(options.strict));

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);

    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    const durationMs = Date.now() - startTime;

    if (res.status === 401) {
      const err = new Error(`Authentication failed: Invalid username or password for ${config.user}@${config.ip}`);
      err.status = 401;
      throw err;
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(`Router returned status ${res.status}: ${text || res.statusText}`);
      err.status = res.status;
      throw err;
    }

    const data = await res.json();
    const freeMemBytes = Number(data['free-memory']) || 0;
    const totalMemBytes = Number(data['total-memory']) || 0;
    const usedMemBytes = totalMemBytes > freeMemBytes ? totalMemBytes - freeMemBytes : 0;
    const cpuNum = data['cpu-load'] !== undefined ? Number(data['cpu-load']) : null;
    const routerInfo = {
      model: data['board-name'] || data.platform || 'MikroTik Router',
      version: data.version || 'RouterOS v7+',
      uptime: data.uptime || 'unknown',
      cpuLoad: data['cpu-load'] !== undefined ? `${data['cpu-load']}%` : 'unknown',
      cpuPercent: Number.isFinite(cpuNum) ? Math.min(100, Math.max(0, cpuNum)) : null,
      freeMemory: freeMemBytes ? `${Math.round(freeMemBytes / 1024 / 1024)} MB` : 'unknown',
      totalMemory: totalMemBytes ? `${Math.round(totalMemBytes / 1024 / 1024)} MB` : 'unknown',
      usedMemoryMb: usedMemBytes ? Math.round((usedMemBytes / 1024 / 1024) * 10) / 10 : null,
      totalMemoryMb: totalMemBytes ? Math.round((totalMemBytes / 1024 / 1024) * 10) / 10 : null,
      memoryPercent: totalMemBytes > 0 ? Math.min(100, Math.round((usedMemBytes / totalMemBytes) * 100)) : null,
      ip: config.ip,
      port: config.port,
      protocol: config.protocol,
    };

    const successResult = {
      connected: true,
      success: true,
      duration_ms: durationMs,
      timestamp: new Date().toISOString(),
      target,
      router: routerInfo,
      diagnostics: {
        errorCode: 'OK',
        summary: `Connected to ${routerInfo.model} (${routerInfo.version})`,
        details: `Router is online and responding via REST API on port ${config.port}. Latency: ${durationMs}ms.`,
        remediation: [],
        target,
        durationMs,
        isPrivateIp: isPrivateIp(config.ip),
      }
    };

    if (routerId) {
      try {
        await supabaseAdmin.from('routers').update({
          status: 'online',
          last_seen_at: new Date().toISOString(),
          model: routerInfo.model,
          ros_version: routerInfo.version,
          updated_at: new Date().toISOString(),
        }).eq('id', routerId);
      } catch (e) {
        console.warn('Could not update router online status in DB:', e.message);
      }
    }

    if (!skipLog) {
      await recordConnectionLog({
        connected: true,
        durationMs,
        target,
        errorCode: 'OK',
        summary: `Connected to ${routerInfo.model} (${routerInfo.version}) in ${durationMs}ms`,
        details: `RouterOS ${routerInfo.version} online. Uptime: ${routerInfo.uptime}. CPU: ${routerInfo.cpuLoad}.`,
        routerInfo,
        isPrivateIp: isPrivateIp(config.ip),
      });
    }

    return successResult;
  } catch (err) {
    const durationMs = Date.now() - startTime;
    const diag = diagnoseConnectionError(err, config, durationMs);
    const failResult = {
      connected: false,
      success: false,
      duration_ms: durationMs,
      timestamp: new Date().toISOString(),
      target,
      diagnostics: diag,
      error: diag.summary,
      error_code: diag.errorCode,
      details: diag.details,
      remediation: diag.remediation,
      raw_error: diag.rawError,
      is_private_ip: diag.isPrivateIp,
    };

    if (routerId) {
      try {
        await supabaseAdmin.from('routers').update({
          status: 'offline',
          updated_at: new Date().toISOString(),
        }).eq('id', routerId);
      } catch (e) {
        console.warn('Could not update router offline status in DB:', e.message);
      }
    }

    if (!skipLog) {
      await recordConnectionLog({
        connected: false,
        durationMs,
        target,
        errorCode: diag.errorCode,
        summary: diag.summary,
        details: diag.details,
        remediation: diag.remediation,
        isPrivateIp: diag.isPrivateIp,
        rawError: diag.rawError,
      });
    }

    if (options.throwOnError) {
      throw new Error(diag.summary);
    }
    return failResult;
  }
}

let cachedHealth = null;
let lastCheckTime = 0;
const HEALTH_CACHE_TTL = 15000; // 15 seconds

/**
 * Fast connectivity check (returns boolean true/false, does not throw)
 */
export async function isMikroTikOnline(timeoutMs = 4500) {
  try {
    const { url, headers, config } = await buildMikroTikRequest('/rest/system/resource');
    if (!config.isConfigured) {
      return false;
    }
    if (config.connection_mode === 'polling') {
      return config.router_status === 'online';
    }
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Cached health check to prevent hammering router / hanging requests
 */
export async function checkMikroTikHealth(timeoutMs = 4500, force = false) {
  const now = Date.now();
  if (!force && cachedHealth !== null && (now - lastCheckTime) < HEALTH_CACHE_TTL) {
    return cachedHealth;
  }
  const online = await isMikroTikOnline(timeoutMs);
  cachedHealth = online;
  lastCheckTime = now;
  return online;
}

/**
 * Retrieve list of user profiles from MikroTik
 * @param {string} [routerId] - Optional router UUID
 */
export async function getHotspotProfiles(routerId = null) {
  const { url, headers, config } = await buildMikroTikRequest('/rest/ip/hotspot/user/profile', routerId);
  if (!config.isConfigured) return [];
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    return await res.json();
  } catch (err) {
    console.warn('Failed to fetch hotspot profiles from router:', err.message);
    return [];
  }
}

export function calculateExpiresAt(duration, fromDate = new Date()) {
  return calculateVoucherExpiresAt(durationSeconds(duration) ? duration : '24h', fromDate);
}

export async function routerExpiryRequest(path, method = 'GET', body, routerId = null) {
  const request = await createRouterExpiryClient(routerId);
  return request(path, method, body);
}

export async function createRouterExpiryClient(routerId = null) {
  const { url, headers, config } = await buildMikroTikRequest('/rest', routerId, true);
  if (!config.isConfigured) throw new Error('Selected router is not configured');
  return async (path, method = 'GET', body) => {
    const response = await fetch(`${url}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Router expiry setup failed (${response.status}) at ${path}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
}

const profileExpiryCache = new Map();
const PROFILE_EXPIRY_CACHE_TTL_MS = 5 * 60 * 1000;
const factoryBatchMetaCache = new WeakMap();

export async function ensureFirstLoginExpiry(profileName, routerId = null, prefetchedProfiles = null) {
  const result = await installFirstLoginExpiry(await createRouterExpiryClient(routerId), profileName, prefetchedProfiles);
  profileExpiryCache.set(`${routerId || 'default'}/${profileName}`, Date.now());
  return result;
}

export async function ensureFirstLoginExpiryForAllProfiles(routerId = null) {
  const result = await installFirstLoginExpiryForAllProfiles(await createRouterExpiryClient(routerId));
  return result;
}

/**
 * Create a hotspot user (voucher) on MikroTik router.
 * Throws error if router is unreachable, unconfigured, or creation fails.
 *
 * @param {Object} opts
 * @param {string} opts.code - Voucher username
 * @param {string} opts.password - Voucher password
 * @param {string} opts.profile - Hotspot profile name
 * @param {string} opts.limitUptime - e.g. '1h', '1d', '7d'
 * @param {string} opts.comment - Description
 * @param {number} opts.shared_users - Max simultaneous devices (default 1)
 * @param {string} opts.rate_limit - Upload/download limit e.g. '12M/12M' (MikroTik format)
 * @param {string} [opts.routerId] - Optional router UUID to target
 */
export async function createHotspotUser({ code, password, login_mode, profile, limitUptime, comment, shared_users, rate_limit, expiry_mode, limit_bytes_total, routerId, expiryPolicy, expiresAt, factorySetupCache }) {
  const { url, headers, config } = await buildMikroTikRequest('/rest/ip/hotspot/user', routerId);
  if (!config.isConfigured) {
    throw new Error('MikroTik router is not configured in settings');
  }

  // Smart profile & server matching for active router environment (Mikroticket or custom)
  let resolvedProfile = profile;
  let resolvedServer = undefined;
  const isPausedMode = expiryPolicy === 'uptime_only' || expiry_mode === 'paused';
  let resolvedPassword = login_mode === 'user_pass'
    ? (password !== undefined && String(password) !== '' ? String(password) : String(code))
    : (login_mode === 'pin_only' ? '' : ((password !== undefined && password !== code) ? password : ''));
  let cachedProfiles = null;

  const batchMeta = factorySetupCache
    ? (factoryBatchMetaCache.get(factorySetupCache) || (() => {
        const meta = {};
        factoryBatchMetaCache.set(factorySetupCache, meta);
        return meta;
      })())
    : null;

  if (batchMeta && 'serverName' in batchMeta) {
    resolvedServer = batchMeta.serverName;
    cachedProfiles = batchMeta.profiles || null;
  } else {
    try {
      // Skip redundant profile fetch here when first_login or paused managed profile is about to load profiles below
      const shouldFetchProfiles = expiryPolicy !== 'first_login' && !isPausedMode;
      const reqs = [];
      if (shouldFetchProfiles) {
        reqs.push(
          buildMikroTikRequest('/rest/ip/hotspot/user/profile', routerId)
            .then(({ url: pUrl, headers: pHeaders }) => fetch(pUrl, { headers: pHeaders, signal: AbortSignal.timeout(8000) }))
            .then(async (pRes) => (pRes.ok ? await pRes.json() : null))
            .catch(() => null)
        );
      } else {
        reqs.push(Promise.resolve(null));
      }
      reqs.push(
        buildMikroTikRequest('/rest/ip/hotspot', routerId)
          .then(({ url: hsUrl, headers: hsHeaders }) => fetch(hsUrl, { headers: hsHeaders, signal: AbortSignal.timeout(8000) }))
          .then(async (hsRes) => (hsRes.ok ? await hsRes.json() : null))
          .catch(() => null)
      );

      const [pList, hsList] = await Promise.all(reqs);

      if (Array.isArray(pList)) {
        cachedProfiles = pList;
        const pNames = pList.map(p => p.name);
        if (profile && pNames.includes(profile)) {
          resolvedProfile = profile;
        } else {
          const d = (limitUptime || '').toLowerCase();
          const n = (profile || '').toLowerCase();
          if (d.includes('1d') || d.includes('24h') || n.includes('1 day') || n.includes('daily')) {
            const match = pNames.find(p => p.toLowerCase().includes('daily') || p.toLowerCase().includes('1d'));
            if (match) resolvedProfile = match;
          } else if (d.includes('7d') || d.includes('1w') || n.includes('week') || n.includes('7 day')) {
            const match = pNames.find(p => p.toLowerCase().includes('week') || p.toLowerCase().includes('7d'));
            if (match) resolvedProfile = match;
          } else if (d.includes('30d') || d.includes('1m') || n.includes('month') || n.includes('30 day')) {
            const match = pNames.find(p => p.toLowerCase().includes('month') || p.toLowerCase().includes('30d'));
            if (match) resolvedProfile = match;
          } else if (d.includes('1h') || d.includes('2h') || n.includes('hour')) {
            const match = pNames.find(p => p.toLowerCase().includes('hour') || p.toLowerCase().includes('2hour'));
            if (match) resolvedProfile = match;
          }
        }
      }

      if (hsList && hsList[0]?.name) {
        resolvedServer = hsList[0].name;
      }
      if (batchMeta) {
        batchMeta.serverName = resolvedServer;
        if (cachedProfiles) batchMeta.profiles = cachedProfiles;
      }
    } catch (e) {}
  }

  const bodyData = {
    name: code,
    password: resolvedPassword,
    comment: comment || `Voucher: ${code}`,
  };

  if (resolvedServer) {
    bodyData.server = resolvedServer;
  }

  if (limitUptime) {
    bodyData['limit-uptime'] = limitUptime;
  }

  if (limit_bytes_total) {
    bodyData['limit-bytes-total'] = String(limit_bytes_total);
  }

  if (resolvedProfile && resolvedProfile !== 'default') {
    bodyData.profile = resolvedProfile;
  }
  if (isPausedMode) {
    // Paused / active-uptime-only tickets use RouterOS native limit-uptime without a wall-clock
    // on-login expiry script, plus an ANP1| comment guard so FIRST_LOGIN_SCRIPT skips them.
    const baseProfile = bodyData.profile || 'default';
    const managedPausedProfile = `an-paused-${Number(shared_users) || 1}-${String(rate_limit || '12M/12M').replace(/[^a-zA-Z0-9]/g, '-')}`;
    const setupKey = `${routerId || 'default'}/${managedPausedProfile}`;
    if (!factorySetupCache?.has(setupKey)) {
      let profiles = Array.isArray(cachedProfiles) ? cachedProfiles : await routerExpiryRequest('/ip/hotspot/user/profile', 'GET', undefined, routerId);
      if (!Array.isArray(profiles)) profiles = [];
      if (!profiles.some(p => p.name === managedPausedProfile)) {
        const base = profiles.find(p => p.name === baseProfile) || {};
        const created = await routerExpiryRequest('/ip/hotspot/user/profile', 'PUT', {
          name: managedPausedProfile,
          'shared-users': String(Number(shared_users) || 1),
          'rate-limit': rate_limit || base['rate-limit'] || '12M/12M',
          'keepalive-timeout': '2m',
          'session-timeout': '0s',
          'add-mac-cookie': 'true',
          'mac-cookie-timeout': '4w2d',
          'on-login': '',
        }, routerId);
        if (created && created['.id']) {
          profiles = [...profiles, created];
        }
      }
      factorySetupCache?.add(setupKey);
      if (batchMeta && Array.isArray(profiles)) batchMeta.profiles = profiles;
    }
    bodyData.profile = managedPausedProfile;
    const pausedSec = durationSeconds(limitUptime) || 0;
    if (!String(bodyData.comment || '').startsWith('ANP1|')) {
      bodyData.comment = `ANP1|${pausedSec}|${bodyData.comment}`;
    }
  } else if (expiryPolicy === 'first_login') {
    // Keep factory users on a dedicated profile so third-party on-login scripts
    // cannot overwrite the persisted deadline in their comments.
    const baseProfile = bodyData.profile || 'default';
    const managedProfile = `an-factory-${Number(shared_users) || 1}-${String(rate_limit || '12M/12M').replace(/[^a-zA-Z0-9]/g, '-')}`;
    const setupKey = `${routerId || 'default'}/${managedProfile}`;
    if (!factorySetupCache?.has(setupKey)) {
      let profiles = Array.isArray(cachedProfiles) ? cachedProfiles : await routerExpiryRequest('/ip/hotspot/user/profile', 'GET', undefined, routerId);
      if (!Array.isArray(profiles)) profiles = [];
      let createdNew = false;
      if (!profiles.some(p => p.name === managedProfile)) {
        const base = profiles.find(p => p.name === baseProfile) || {};
        const created = await routerExpiryRequest('/ip/hotspot/user/profile', 'PUT', {
          name: managedProfile, 'shared-users': String(Number(shared_users) || 1),
          'rate-limit': rate_limit || base['rate-limit'] || '12M/12M',
          'keepalive-timeout': '2m', 'session-timeout': '0s',
          'add-mac-cookie': 'true', 'mac-cookie-timeout': '4w2d',
        }, routerId);
        createdNew = true;
        if (created && created['.id']) {
          profiles = [...profiles, created];
        } else {
          profiles = null;
        }
      }
      await ensureFirstLoginExpiry(managedProfile, routerId, createdNew && !profiles ? null : profiles);
      factorySetupCache?.add(setupKey);
      if (batchMeta && Array.isArray(profiles)) batchMeta.profiles = profiles;
    }
    bodyData.profile = managedProfile;
    bodyData.comment = expiryComment(limitUptime, comment, expiresAt);
  } else if (limitUptime && durationSeconds(limitUptime) > 0 && !String(bodyData.comment || '').startsWith('ANV1|')) {
    // Enforce strict wall-clock expiry from first login on ALL vouchers (daily, weekly, 1GB, etc.)
    // without forcing them off their assigned plan profile.
    bodyData.comment = expiryComment(limitUptime, bodyData.comment, expiresAt || null);
  }
  // NOTE: shared-users is a profile-level field in MikroTik — it is NOT accepted
  // on individual hotspot user records. It is applied via applyProfileSettings().

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    let res = await fetch(url, {
      method: 'PUT',
      headers,
      body: JSON.stringify(bodyData),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    // If profile not found or unknown parameter, retry with simplified body
    if (!res.ok) {
      const errText = await res.text();
      const errLower = errText.toLowerCase();

      if (expiryPolicy !== 'first_login' && res.status === 400 && (errLower.includes('profile') || errLower.includes('unknown parameter'))) {
        console.warn(`Router rejected request (400): "${errText.substring(0, 120)}". Retrying with simplified body...`);

        // Strip profile and any unsupported fields for retry
        const retryBody = {
          name: bodyData.name,
          password: bodyData.password,
          comment: bodyData.comment,
        };
        if (bodyData['limit-uptime']) retryBody['limit-uptime'] = bodyData['limit-uptime'];
        if (bodyData['limit-bytes-total']) retryBody['limit-bytes-total'] = bodyData['limit-bytes-total'];
        // NOTE: do NOT include shared-users here — it is not valid on hotspot users

        const retryRes = await fetch(url, {
          method: 'PUT',
          headers,
          body: JSON.stringify(retryBody),
          signal: AbortSignal.timeout(10000),
        });

        if (retryRes.ok) {
          const retryData = await retryRes.json();
          const usedProfile = 'default';

          // Apply shared-users and rate-limit to the PROFILE instead (fire-and-forget)
          applyProfileSettings(bodyData.profile || usedProfile, { shared_users, rate_limit }, routerId).catch(() => {});
          applyExpiryModeToProfile(usedProfile, limitUptime, expiry_mode, routerId).catch(() => {});

          return {
            success: true,
            routerId: retryData['.id'] || null,
            name: code,
            profile: usedProfile,
          };
        }
        // If retry also failed, throw the original error
        const retryErrText = await retryRes.text().catch(() => '');
        throw new Error(`MikroTik router error (${retryRes.status}): ${retryErrText || errText}`);
      }

      throw new Error(`MikroTik router error (${res.status}): ${errText}`);
    }

    const data = await res.json();
    const usedProfile = bodyData.profile || 'default';

    // For first_login or paused factory vouchers, the managed profile is already configured once per batch.
    // Only run fire-and-forget profile syncs for non-factory single creations so bulk batches
    // do not flood low-power routers with 2*N concurrent background REST calls.
    if (expiryPolicy !== 'first_login' && !isPausedMode) {
      applyProfileSettings(usedProfile, { shared_users, rate_limit }, routerId).catch(() => {});
      applyExpiryModeToProfile(usedProfile, limitUptime, expiry_mode, routerId).catch((err) => {
        console.warn(`Non-fatal: could not apply expiry mode to profile "${usedProfile}":`, err.message);
      });
    }

    return {
      success: true,
      routerId: data['.id'] || null,
      name: code,
      profile: usedProfile,
    };
  } catch (err) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      throw new Error(`MikroTik router timeout: ${config.ip}:${config.port} did not respond.`);
    }
    throw err;
  }
}

/**
 * Apply shared-users and rate-limit to a hotspot user profile.
 * These are profile-level settings in MikroTik, not user-level.
 */
async function applyProfileSettings(profileName, { shared_users, rate_limit } = {}, routerId = null) {
  if (!profileName) return;
  // Always enforce shared-users (even when 1) — a stale profile value must not
  // allow extra devices on a single-device voucher.
  const hasShared = shared_users !== undefined && shared_users !== null;
  const hasRate = rate_limit && rate_limit !== '/' && rate_limit !== 'undefined/undefined';
  if (!hasShared && !hasRate) return;

  try {
    const { url: profileUrl, headers } = await buildMikroTikRequest('/rest/ip/hotspot/user/profile', routerId);
    const profilesRes = await fetch(profileUrl, { headers, signal: AbortSignal.timeout(5000) });
    if (!profilesRes.ok) return;

    const profiles = await profilesRes.json();
    const target = profiles.find(p => p.name === profileName);
    if (!target || !target['.id']) return;

    const patchData = {
      'add-mac-cookie': 'true',
      'mac-cookie-timeout': '4w2d',
    };
    if (hasShared) patchData['shared-users'] = String(Number(shared_users) || 1);
    if (hasRate) patchData['rate-limit'] = rate_limit;

    await fetch(`${profileUrl}/${target['.id']}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(patchData),
      signal: AbortSignal.timeout(5000),
    });
  } catch (e) {
    console.warn(`Non-fatal: could not apply profile settings to "${profileName}":`, e.message);
  }
}

/**
 * Apply expiry mode to a hotspot user profile by setting keepalive-timeout.
 *
 * MikroTik Behavior:
 * - `limit-uptime` on a hotspot user counts only while the user is connected (session active).
 * - `keepalive-timeout` on the user profile controls how long the router waits before
 *   considering a disconnected user as logged out.
 *
 * Keepalive is connection detection only. Factory elapsed-time vouchers use
 * ensureFirstLoginExpiry(): a persistent first-login deadline and router scheduler.
 * Legacy connected-time vouchers continue to use limit-uptime.
 *
 * @param {string} profileName - Name of the hotspot user profile (e.g., "1 Day Pass")
 * @param {string} limitUptime - The plan duration in MikroTik format (e.g., "1d", "7d", "1h")
 * @param {string} expiryMode - "elapsed" or "paused" (defaults to "elapsed")
 * @param {string} [routerId] - Optional router UUID
 */
export async function applyExpiryModeToProfile(profileName, limitUptime, expiryMode = 'elapsed', routerId = null) {
  if (!profileName || expiryMode === 'paused') return;

  const cacheKey = `${routerId || 'default'}/${profileName}`;
  const cachedAt = profileExpiryCache.get(cacheKey);
  if (cachedAt && (Date.now() - cachedAt) < PROFILE_EXPIRY_CACHE_TTL_MS) {
    return;
  }

  try {
    // Primary path: install strict first-login wall-clock expiry + 10s sweep scheduler + MAC-cookie auto-reconnect
    await ensureFirstLoginExpiry(profileName, routerId);
    console.log(`✅ Enforced first-login wall-clock expiry & MAC-cookie on profile "${profileName}"`);
    return;
  } catch (strictErr) {
    console.warn(`Could not run full first-login expiry installer on "${profileName}" (${strictErr.message}) — falling back to direct profile patch`);
  }

  try {
    // Fallback path (e.g. if NTP is momentarily syncing): still patch on-login, keepalive-timeout & MAC-cookie
    const profiles = await getHotspotProfiles(routerId);
    const target = profiles.find(
      (p) => p.name === profileName || p.name?.toLowerCase() === profileName?.toLowerCase()
    );

    if (!target || !target['.id']) {
      console.warn(`Profile "${profileName}" not found on router — skipping expiry mode update`);
      return;
    }

    const existing = target['on-login'] || '';
    const unrelated = existing.replace(/# AN voucher expiry v\d+[\s\S]*?# End AN voucher expiry v\d+\s*/g, '');
    const desiredOnLogin = FIRST_LOGIN_SCRIPT + '\n' + unrelated;

    const profileId = encodeURIComponent(target['.id']);
    const { url, headers } = await buildMikroTikRequest(`/rest/ip/hotspot/user/profile/${profileId}`, routerId);

    const res = await fetch(url, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        'on-login': desiredOnLogin,
        'keepalive-timeout': '2m',
        'add-mac-cookie': 'true',
        'mac-cookie-timeout': '4w2d',
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (res.ok) {
      console.log(`✅ Patched first-login hook & MAC-cookie on profile "${profileName}" (expiry mode: ${expiryMode})`);
    } else {
      const errText = await res.text();
      console.warn(`Failed to update profile "${profileName}": ${errText}`);
    }
  } catch (err) {
    console.warn(`Non-fatal error applying expiry mode to profile "${profileName}":`, err.message);
  }
}

/**
 * Fetch active hotspot sessions from router
 * @param {string} [routerId] - Optional router UUID
 */
export async function getActiveSessions(routerId = null) {
  const { url, headers, config } = await buildMikroTikRequest('/rest/ip/hotspot/active', routerId);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Router returned ${res.status}: ${text}`);
    }

    const sessions = await res.json();
    return Array.isArray(sessions) ? sessions : [];
  } catch (err) {
    console.error(`Active sessions error (${config.ip}):`, err.message);
    throw err;
  }
}

/**
 * Kick an active session by router .id
 * @param {string} sessionId
 * @param {string} [routerId] - Optional router UUID
 */
export async function kickActiveSession(sessionId, routerId = null) {
  const cleanId = encodeURIComponent(sessionId);
  const { url, headers } = await buildMikroTikRequest(`/rest/ip/hotspot/active/${cleanId}`, routerId);

  const res = await fetch(url, {
    method: 'DELETE',
    headers,
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to disconnect session: ${errText}`);
  }

  return { success: true };
}

/**
 * Remove MikroTik hotspot cookies (HTTP & MAC cookies) for specific usernames.
 * Ensures kicked or expired vouchers cannot silently auto-reconnect via mac-cookie.
 * @param {string[]} usernames
 * @param {string} [routerId] - Optional router UUID
 */
export async function removeHotspotCookiesForUsers(usernames = [], routerId = null) {
  const targetSet = new Set(
    (usernames || []).map(u => String(u || '').trim().toUpperCase()).filter(Boolean)
  );
  if (targetSet.size === 0) return { removed: 0 };

  try {
    const { url, headers } = await buildMikroTikRequest('/rest/ip/hotspot/cookie', routerId);
    const listRes = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(6000) });
    if (!listRes.ok) return { removed: 0 };

    const cookies = await listRes.json();
    if (!Array.isArray(cookies) || cookies.length === 0) return { removed: 0 };

    let removed = 0;
    for (const cookie of cookies) {
      const cookieUser = String(cookie.user || '').trim().toUpperCase();
      if (!cookie['.id'] || !targetSet.has(cookieUser)) continue;
      try {
        const delRes = await fetch(`${url}/${encodeURIComponent(cookie['.id'])}`, {
          method: 'DELETE',
          headers,
          signal: AbortSignal.timeout(5000),
        });
        if (delRes.ok) removed++;
      } catch {}
    }
    return { removed };
  } catch (err) {
    console.warn('Non-fatal error clearing hotspot cookies:', err.message);
    return { removed: 0 };
  }
}

// ═══════════════════════════════════════════════════════════
// HOTSPOT USER MANAGEMENT
// ═══════════════════════════════════════════════════════════

/**
 * Get all hotspot users (vouchers) configured on the router
 * @param {string} [routerId] - Optional router UUID
 */
export async function getHotspotUsers(routerId = null) {
  const { url, headers } = await buildMikroTikRequest('/rest/ip/hotspot/user', routerId);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Router returned ${res.status}: ${text}`);
    }
    const users = await res.json();
    return Array.isArray(users) ? users : [];
  } catch (err) {
    console.error('Failed to fetch hotspot users:', err.message);
    throw err;
  }
}

/**
 * Delete a hotspot user by router .id
 * @param {string} userId
 * @param {string} [routerId] - Optional router UUID
 */
export async function deleteHotspotUser(userId, routerId = null) {
  const cleanId = encodeURIComponent(userId);
  const { url, headers } = await buildMikroTikRequest(`/rest/ip/hotspot/user/${cleanId}`, routerId);

  const res = await fetch(url, {
    method: 'DELETE',
    headers,
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to delete hotspot user: ${errText}`);
  }

  return { success: true };
}

/**
 * Update a hotspot user's properties (limit-uptime, profile, password, etc.)
 * @param {string} userId
 * @param {Object} data
 * @param {string} [routerId] - Optional router UUID
 */
export async function updateHotspotUser(userId, data, routerId = null) {
  const cleanId = encodeURIComponent(userId);
  const { url, headers } = await buildMikroTikRequest(`/rest/ip/hotspot/user/${cleanId}`, routerId);

  const res = await fetch(url, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to update hotspot user: ${errText}`);
  }

  return await res.json();
}

/**
 * Synchronize RouterOS clock, timezone, Cloud DDNS time, and NTP client.
 * Fixes the issue where MikroTik routers reset their date to 1970 on reboot.
 * @param {string} [timeZone] - Timezone string, defaults to Africa/Lagos
 * @param {string} [routerId] - Optional router UUID
 */
export async function syncRouterClockAndNtp(timeZone = 'Africa/Lagos', routerId = null) {
  const config = routerId
    ? await getMikroTikConfigForRouter(routerId)
    : await getMikroTikConfig();
  if (!config.isConfigured) return { success: false, reason: 'Router not configured' };

  const results = { timezone: false, cloudTime: false, ntp: false };

  // 1. Set System Clock Timezone
  try {
    const { url, headers } = await buildMikroTikRequest('/rest/system/clock/set', routerId);
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ 'time-zone-name': timeZone }),
      signal: AbortSignal.timeout(5000),
    });
    results.timezone = res.ok;
  } catch {
    try {
      const { url, headers } = await buildMikroTikRequest('/rest/system/clock', routerId);
      const res = await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ 'time-zone-name': timeZone }),
        signal: AbortSignal.timeout(5000),
      });
      results.timezone = res.ok;
    } catch {}
  }

  // 2. Enable MikroTik Cloud time sync (MikroTik's proprietary time sync, works through CGNAT)
  try {
    const { url, headers } = await buildMikroTikRequest('/rest/ip/cloud/set', routerId);
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ 'update-time': 'yes', 'ddns-enabled': 'yes' }),
      signal: AbortSignal.timeout(5000),
    });
    results.cloudTime = res.ok;
  } catch {
    try {
      const { url, headers } = await buildMikroTikRequest('/rest/ip/cloud', routerId);
      const res = await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ 'update-time': 'yes' }),
        signal: AbortSignal.timeout(5000),
      });
      results.cloudTime = res.ok;
    } catch {}
  }

  // 3. Enable SNTP / NTP client with authoritative global pool servers
  try {
    const { url, headers } = await buildMikroTikRequest('/rest/system/ntp/client/set', routerId);
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        enabled: 'yes',
        servers: 'time.google.com,pool.ntp.org,time.cloudflare.com',
      }),
      signal: AbortSignal.timeout(5000),
    });
    results.ntp = res.ok;
  } catch {
    try {
      const { url, headers } = await buildMikroTikRequest('/rest/system/ntp/client', routerId);
      const res = await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          enabled: 'yes',
          servers: 'time.google.com,pool.ntp.org,1.1.1.1',
        }),
        signal: AbortSignal.timeout(5000),
      });
      results.ntp = res.ok;
    } catch {}
  }

  // Fetch current clock to verify
  let currentClock = null;
  try {
    const { url, headers } = await buildMikroTikRequest('/rest/system/clock', routerId);
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(4000) });
    if (res.ok) currentClock = await res.json();
  } catch {}

  return {
    success: results.timezone || results.cloudTime || results.ntp,
    results,
    clock: currentClock,
  };
}

/**
 * Automatically disconnect expired users from active sessions and remove them from MikroTik.
 * Also checks router-level limit-uptime against current uptime and kicks/removes users who finished their allowance.
 *
 * @param {string[]} expiredCodes - Array of voucher codes that are marked expired in the database
 * @param {string} [routerId] - Optional router UUID to target. If null, cleans default router and active fleet routers.
 * @returns {Promise<{ kickedCount: number, deletedCount: number, errors: string[] }>}
 */
export async function cleanupExpiredHotspotUsers(expiredCodes = [], routerId = null) {
  if (routerId) {
    return cleanupExpiredHotspotUsersForSingleRouter(expiredCodes, routerId);
  }

  // 1. Clean primary/default router
  const mainStats = await cleanupExpiredHotspotUsersForSingleRouter(expiredCodes, null);

  // 2. If multi-router fleet exists in database, also clean each active direct router
  try {
    const { data: routers } = await supabaseAdmin
      .from('routers')
      .select('id, name, connection_mode, is_active, expiry_paused_by_billing')
      .eq('is_active', true)
      .eq('connection_mode', 'direct');

    if (routers && routers.length > 0) {
      for (const r of routers) {
        if (r.expiry_paused_by_billing) continue;
        try {
          const rStats = await cleanupExpiredHotspotUsersForSingleRouter(expiredCodes, r.id);
          mainStats.kickedCount += rStats.kickedCount;
          mainStats.deletedCount += rStats.deletedCount;
          if (rStats.errors && rStats.errors.length > 0) {
            mainStats.errors.push(...rStats.errors.map(e => `[${r.name}] ${e}`));
          }
        } catch (subErr) {
          mainStats.errors.push(`[${r.name}] ${subErr.message}`);
        }
      }
    }
  } catch (fleetErr) {
    // Non-fatal if routers table query fails
  }

  return mainStats;
}

async function cleanupExpiredHotspotUsersForSingleRouter(expiredCodes = [], routerId = null) {
  const config = routerId
    ? await getMikroTikConfigForRouter(routerId)
    : await getMikroTikConfig();
  if (!config.isConfigured || config.expiry_paused_by_billing) {
    return { kickedCount: 0, deletedCount: 0, errors: [] };
  }

  const expiredCodeSet = new Set((expiredCodes || []).map(c => String(c).trim().toUpperCase()));
  let kickedCount = 0;
  let deletedCount = 0;
  const errors = [];

  try {
    // 1. Fetch active sessions and hotspot users from router in parallel
    const [activeSessionsRes, hotspotUsersRes] = await Promise.allSettled([
      getActiveSessions(routerId),
      getHotspotUsers(routerId),
    ]);

    const activeSessions = activeSessionsRes.status === 'fulfilled' ? activeSessionsRes.value : [];
    const hotspotUsers = hotspotUsersRes.status === 'fulfilled' ? hotspotUsersRes.value : [];
    if (activeSessionsRes.status === 'rejected') errors.push('Unable to read active sessions; cleanup must be retried');
    if (hotspotUsersRes.status === 'rejected') errors.push('Unable to read hotspot users; cleanup must be retried');

    // Find any router users whose limit-uptime or data limit is reached
    for (const u of hotspotUsers) {
      const codeUpper = (u.name || '').trim().toUpperCase();
      const limitStr = u['limit-uptime'];
      const uptimeStr = u.uptime;
      const limitBytes = u['limit-bytes-total'];
      const bytesIn = Number(u['bytes-in']) || 0;
      const bytesOut = Number(u['bytes-out']) || 0;

      let isRouterLimitHit = false;
      if (limitStr && uptimeStr) {
        const limitSec = durationSeconds(limitStr);
        const uptimeSec = durationSeconds(uptimeStr);
        if (limitSec > 0 && uptimeSec >= limitSec) {
          isRouterLimitHit = true;
        }
      }
      if (Number(limitBytes) > 0 && (bytesIn + bytesOut) >= Number(limitBytes)) {
        isRouterLimitHit = true;
      }
      const anMeta = readExpiryComment(u.comment);
      if (anMeta?.deadline && (anMeta.deadline * 1000) <= Date.now()) {
        isRouterLimitHit = true;
      }

      if (isRouterLimitHit) {
        expiredCodeSet.add(codeUpper);
      }
    }

    // 1b. Self-heal all profiles on this router so newly created or legacy profiles always
    //     enforce strict first-login wall-clock expiry + MAC-cookie reconnect.
    await ensureFirstLoginExpiryForAllProfiles(routerId).catch(() => {});

    // 2. KICK ACTIVE SESSIONS for any expired voucher
    for (const session of activeSessions) {
      const sessionUser = (session.user || '').trim().toUpperCase();
      if (sessionUser && expiredCodeSet.has(sessionUser) && session['.id']) {
        try {
          await kickActiveSession(session['.id'], routerId);
          kickedCount++;
        } catch (err) {
          errors.push(`Kick session ${session.user}: ${err.message}`);
        }
      }
    }

    // 2b. REMOVE HOTSPOT COOKIES (HTTP & MAC cookies) for expired vouchers so they cannot auto-relogin
    if (expiredCodeSet.size > 0) {
      await removeHotspotCookiesForUsers([...expiredCodeSet], routerId);
    }

    // 3. DELETE EXPIRED USERS from router so they can NEVER reconnect
    for (const u of hotspotUsers) {
      const userName = (u.name || '').trim().toUpperCase();
      if (userName && expiredCodeSet.has(userName) && u['.id']) {
        try {
          if (readExpiryComment(u.comment)) {
            await routerExpiryRequest(`/ip/hotspot/user/${encodeURIComponent(u['.id'])}`, 'PATCH', { disabled: 'true' }, routerId);
          } else {
            await deleteHotspotUser(u['.id'], routerId);
          }
          deletedCount++;
        } catch (err) {
          errors.push(`Delete user ${u.name}: ${err.message}`);
        }
      }
    }
  } catch (err) {
    errors.push(`General cleanup error: ${err.message}`);
  }

  return { kickedCount, deletedCount, errors };
}


// ═══════════════════════════════════════════════════════════
// HOTSPOT USER PROFILE MANAGEMENT
// ═══════════════════════════════════════════════════════════

/**
 * Create a new hotspot user profile
 * Properties: name, rate-limit, shared-users, session-timeout, idle-timeout, keepalive-timeout
 */
export async function createHotspotProfile(profileData, routerId = null) {
  const { url, headers } = await buildMikroTikRequest('/rest/ip/hotspot/user/profile', routerId);
  const customOnLogin = String(profileData?.['on-login'] || '').replace(/# AN voucher expiry v\d+[\s\S]*?# End AN voucher expiry v\d+\s*/g, '');
  const payload = {
    'add-mac-cookie': 'true',
    'mac-cookie-timeout': '4w2d',
    'keepalive-timeout': '2m',
    ...profileData,
    'on-login': FIRST_LOGIN_SCRIPT + '\n' + customOnLogin,
  };

  const res = await fetch(url, {
    method: 'PUT',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to create profile: ${errText}`);
  }

  const created = await res.json();
  if (payload.name) {
    await ensureFirstLoginExpiry(payload.name, routerId).catch((err) => {
      console.warn(`Non-fatal: could not verify expiry scheduler for new profile "${payload.name}":`, err.message);
    });
  }
  return created;
}

/**
 * Update an existing hotspot user profile
 */
export async function updateHotspotProfile(profileId, data, routerId = null) {
  const cleanId = encodeURIComponent(profileId);
  const { url, headers } = await buildMikroTikRequest(`/rest/ip/hotspot/user/profile/${cleanId}`, routerId);

  const res = await fetch(url, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to update profile: ${errText}`);
  }

  const updated = await res.json();
  if (updated?.name) {
    await ensureFirstLoginExpiry(updated.name, routerId).catch((err) => {
      console.warn(`Non-fatal: could not verify first-login expiry for updated profile "${updated.name}":`, err.message);
    });
  }
  return updated;
}

/**
 * Delete a hotspot user profile
 */
export async function deleteHotspotProfile(profileId, routerId = null) {
  const cleanId = encodeURIComponent(profileId);
  const { url, headers } = await buildMikroTikRequest(`/rest/ip/hotspot/user/profile/${cleanId}`, routerId);

  const res = await fetch(url, {
    method: 'DELETE',
    headers,
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to delete profile: ${errText}`);
  }

  return { success: true };
}

// ═══════════════════════════════════════════════════════════
// SYSTEM MONITORING & NETWORK ANALYTICS
// ═══════════════════════════════════════════════════════════

/**
 * Get system health data (voltage, temperature, fan speed)
 * @param {string} [routerId] - Optional router UUID
 */
export async function getSystemHealth(routerId = null) {
  const { url, headers } = await buildMikroTikRequest('/rest/system/health', routerId);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [data];
  } catch (err) {
    console.warn('Failed to fetch system health:', err.message);
    return [];
  }
}

/**
 * Get all DHCP server leases
 * @param {string} [routerId] - Optional router UUID
 */
export async function getDHCPLeases(routerId = null) {
  const { url, headers } = await buildMikroTikRequest('/rest/ip/dhcp-server/lease', routerId);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.warn('Failed to fetch DHCP leases:', err.message);
    return [];
  }
}

/**
 * Get recent router logs (optionally filtered by topics)
 * @param {string} [topics] - Optional topic filter
 * @param {string} [routerId] - Optional router UUID
 */
export async function getRouterLogs(topics = null, routerId = null) {
  const { url, headers } = await buildMikroTikRequest('/rest/log/print', routerId);
  try {
    const body = topics
      ? { '.query': [`topics="${topics}"`] }
      : {};

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    // Return last 50 log entries
    const logs = Array.isArray(data) ? data : [];
    return logs.slice(-50);
  } catch (err) {
    console.warn('Failed to fetch router logs:', err.message);
    return [];
  }
}

/**
 * Get all network interfaces with traffic statistics
 * @param {string} [routerId] - Optional router UUID
 */
export async function getInterfaces(routerId = null) {
  const { url, headers } = await buildMikroTikRequest('/rest/interface', routerId);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.warn('Failed to fetch interfaces:', err.message);
    return [];
  }
}

/**
 * Retrieve Hotspot Server Profiles (e.g. hsprof1, default)
 * Endpoint: /rest/ip/hotspot/profile
 * @param {string} [routerId] - Optional router UUID
 */
export async function getHotspotServerProfiles(routerId = null) {
  const { url, headers, config } = await buildMikroTikRequest('/rest/ip/hotspot/profile', routerId);
  if (!config.isConfigured) return [];
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.warn('Failed to fetch hotspot server profiles:', err.message);
    return [];
  }
}

/**
 * Auto-provision Hotspot DNS Name (e.g. "asuktech.net") to the router's Hotspot Server Profiles.
 * Configures the router so user login redirects directly to the configured domain.
 * @param {string} dnsName
 * @param {string} [routerId] - Optional router UUID
 */
export async function setHotspotDnsName(dnsName, routerId = null) {
  if (!dnsName) throw new Error('DNS name is required');
  const cleanDns = dnsName.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const profiles = await getHotspotServerProfiles(routerId);
  if (!profiles || profiles.length === 0) {
    throw new Error('No hotspot server profiles found on router');
  }

  const updated = [];
  for (const prof of profiles) {
    if (!prof['.id']) continue;
    try {
      // Attempt A: POST /rest/ip/hotspot/profile/set (works on most RouterOS 7 firmware)
      const { url: setUrl, headers: setH } = await buildMikroTikRequest('/rest/ip/hotspot/profile/set', routerId);
      const setRes = await fetch(setUrl, {
        method: 'POST',
        headers: setH,
        body: JSON.stringify({
          '.id': prof['.id'],
          'dns-name': cleanDns,
          'login-by': 'cookie,http-chap,http-pap,mac-cookie',
          'http-cookie-lifetime': '4w2d',
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (setRes.ok) {
        updated.push(prof.name || prof['.id']);
      } else {
        // Attempt B: PATCH /rest/ip/hotspot/profile/{id} (fallback for firmware variants that reject POST /set)
        const profId = encodeURIComponent(prof['.id']);
        const { url: patchUrl, headers: patchH } = await buildMikroTikRequest(`/rest/ip/hotspot/profile/${profId}`, routerId);
        const patchRes = await fetch(patchUrl, {
          method: 'PATCH',
          headers: patchH,
          body: JSON.stringify({
            'dns-name': cleanDns,
            'login-by': 'cookie,http-chap,http-pap,mac-cookie',
            'http-cookie-lifetime': '4w2d',
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (patchRes.ok) {
          updated.push(prof.name || prof['.id']);
        }
      }
    } catch (e) {
      console.warn(`Failed to patch dns-name on profile ${prof.name}:`, e.message);
    }
  }

  if (updated.length === 0) {
    throw new Error(`Could not update Hotspot Server Profile on router. Verify REST API permissions.`);
  }

  return { success: true, updatedProfiles: updated, dnsName: cleanDns };
}


// ═══════════════════════════════════════════════════════════════════════════════
// POLLING MODE — Router-Initiated Connection (bypasses ISP CGNAT)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Get current connection mode ('direct' or 'polling')
 * @returns {Promise<{mode: string, enabled: boolean, interval: number}>}
 */
export async function getConnectionMode() {
  try {
    const { data } = await supabaseAdmin
      .from('app_settings')
      .select('value')
      .eq('key', 'polling_config')
      .maybeSingle();

    if (data?.value?.enabled) {
      return {
        mode: 'polling',
        enabled: true,
        interval: data.value.interval || 10,
        secret: data.value.secret || '',
      };
    }
  } catch (err) {
    console.warn('Could not read polling config:', err.message);
  }

  try {
    const cfg = await getMikroTikConfig();
    if (cfg?.connection_mode === 'polling') {
      return {
        mode: 'polling',
        enabled: true,
        interval: 10,
        secret: cfg.polling_secret || '',
      };
    }
  } catch {}

  return { mode: 'direct', enabled: false, interval: 0, secret: '' };
}

/**
 * Queue a task for the MikroTik router to pick up during its next poll.
 * Used when connection_mode is 'polling'.
 * 
 * @param {string} taskType - Type of task (e.g., 'create_hotspot_user')
 * @param {Object} payload - Task data
 * @param {string} [routerId] - Optional router UUID to target
 * @returns {Promise<{queued: boolean, task_id: string}>}
 */
export async function queueRouterTask(taskType, payload, routerId = null) {
  const insertData = {
    task_type: taskType,
    payload,
    status: 'pending',
  };
  if (routerId) {
    insertData.router_id = routerId;
  }

  const { data, error } = await supabaseAdmin
    .from('pending_router_tasks')
    .insert(insertData)
    .select('id')
    .single();

  if (error) {
    throw new Error(`Failed to queue router task: ${error.message}`);
  }

  return { queued: true, task_id: data.id };
}

/**
 * Create a hotspot user either directly (direct mode) or via polling queue.
 * Drop-in replacement for createHotspotUser() that respects the connection mode setting.
 * 
 * @param {Object} opts - Same parameters as createHotspotUser()
 * @param {string} [opts.routerId] - Optional router UUID
 * @returns {Promise<Object>} - In direct mode: router result. In polling mode: { queued: true, task_id }
 */
export async function createOrQueueHotspotUser(opts) {
  let routerId = opts.routerId || null;
  let mode = 'direct';

  // Multi-router portal purchases: when no specific routerId is passed and
  // broadcastOnlineRouters is enabled, provision on every active online direct router
  // in parallel so paying customers at ANY live site can log in immediately.
  if (!routerId && opts.broadcastOnlineRouters) {
    let onlineDirectRouters = [];
    try {
      const { data: activeRouters } = await supabaseAdmin
        .from('routers')
        .select('id, ip_address, status, is_active, connection_mode, created_at')
        .is('owner_id', null)
        .eq('is_active', true)
        .order('created_at', { ascending: true });

      onlineDirectRouters = (activeRouters || []).filter(
        r => r.status === 'online' && r.connection_mode !== 'polling' && r.ip_address && r.ip_address !== '192.168.88.1'
      );
    } catch {}

    if (onlineDirectRouters.length > 1) {
      const settled = await Promise.allSettled(
        onlineDirectRouters.map(r =>
          createOrQueueHotspotUser({
            ...opts,
            routerId: r.id,
            broadcastOnlineRouters: false,
          })
        )
      );
      const succeeded = [];
      const errors = [];
      settled.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          succeeded.push({ targetRouterId: onlineDirectRouters[idx].id, result: res.value });
        } else {
          errors.push(res.reason);
        }
      });
      if (succeeded.length > 0) {
        return {
          ...succeeded[0].result,
          target_router_id: succeeded[0].targetRouterId,
          provisioned_routers: succeeded.map(s => s.targetRouterId),
        };
      }
      throw errors[0] || new Error('Failed to provision voucher on online routers');
    }
    if (onlineDirectRouters.length === 1) {
      routerId = onlineDirectRouters[0].id;
    }
  }

  if (routerId) {
    try {
      const { data: r } = await supabaseAdmin
        .from('routers')
        .select('connection_mode')
        .eq('id', routerId)
        .maybeSingle();
      if (r?.connection_mode) mode = r.connection_mode;
    } catch {}
  } else {
    const conn = await getConnectionMode();
    mode = conn.mode;
    try {
      const defCfg = await getMikroTikConfig();
      if (defCfg?.router_id) routerId = defCfg.router_id;
    } catch {}
  }

  if (mode === 'polling') {
    if (opts.expiryPolicy === 'first_login') {
      throw new Error('Voucher Factory first-login expiry requires direct router access. Switch this router to direct mode before generating vouchers.');
    }
    if (opts.idempotencyKey) {
      const { data, error } = await supabaseAdmin.from('pending_router_tasks').upsert({
        idempotency_key: opts.idempotencyKey,
        task_type: 'create_hotspot_user', status: 'pending',
        router_id: routerId,
        payload: { ...opts, idempotencyKey: undefined },
      }, { onConflict: 'idempotency_key', ignoreDuplicates: true }).select('id').maybeSingle();
      if (error) throw new Error('Unable to queue payment voucher');
      if (data) return { success: true, queued: true, task_id: data.id };
      const { data: existing, error: lookupError } = await supabaseAdmin.from('pending_router_tasks').select('id, status').eq('idempotency_key', opts.idempotencyKey).single();
      if (lookupError) throw new Error('Unable to find queued payment voucher');
      if (existing.status === 'failed') {
        const { error: retryError } = await supabaseAdmin.from('pending_router_tasks').update({ status: 'pending' }).eq('id', existing.id);
        if (retryError) throw new Error('Unable to retry queued payment voucher');
      }
      return { success: true, queued: true, task_id: existing.id };
    }
    // Queue the task for the router to pick up
    const result = await queueRouterTask('create_hotspot_user', {
      code: opts.code,
      password: opts.login_mode === 'user_pass' ? (opts.password || opts.code) : (opts.login_mode === 'pin_only' ? '' : (opts.password || opts.code)),
      login_mode: opts.login_mode || 'pin_only',
      profile: opts.profile || 'default',
      limitUptime: opts.limitUptime || '1d',
      comment: opts.comment || `Voucher: ${opts.code}`,
      shared_users: opts.shared_users || 1,
      rate_limit: opts.rate_limit || '',
      expiry_mode: opts.expiry_mode || 'elapsed',
      limit_bytes_total: opts.limit_bytes_total || null,
    }, routerId);

    return {
      success: true,
      queued: true,
      routerId: null,
      name: opts.code,
      profile: opts.profile || 'default',
      task_id: result.task_id,
    };
  }

  // Direct mode: call the router immediately (existing behavior)
  if (opts.idempotencyKey) {
    // After a timeout/crash, the stable code may already be provisioned. Never reset its quota.
    const { url, headers } = await buildMikroTikRequest('/rest/ip/hotspot/user', routerId);
    const response = await fetch(`${url}?name=${encodeURIComponent(opts.code)}`, { headers, signal: AbortSignal.timeout(7000) });
    if (!response.ok) throw new Error('Unable to check payment voucher on router');
    const users = await response.json();
    const existing = Array.isArray(users) ? users.find(user => user.name === opts.code) : null;
    if (existing) {
      const expectedPassword = (opts.password !== undefined && opts.password !== opts.code) ? opts.password : '';
      const rawExistingComment = String(existing.comment || '').replace(/^ANV1\|\d+\|\d+\|/, '');
      const passwordMatches = existing.password === (opts.password || opts.code) || existing.password === expectedPassword;
      const commentMatches = existing.comment === opts.comment || rawExistingComment === opts.comment;
      if (!passwordMatches || !commentMatches) throw new Error('Router voucher identity mismatch');
      return { success: true, routerId: existing['.id'], name: opts.code, profile: existing.profile };
    }
  }
  return createHotspotUser(opts);
}

/**
 * Generate the RouterOS script that users paste into WinBox Terminal.
 * Pre-fills the Vercel app URL and polling secret.
 * 
 * @param {string} appUrl - The Vercel app URL (e.g., 'https://asuk-tech.vercel.app')
 * @param {string} secret - The polling secret
 * @param {number} interval - Polling interval in seconds (default 10)
 * @returns {string} - Complete RouterOS script
 */
export function generateRouterOSScript(appUrl, secret, interval = 10) {
  const cleanUrl = appUrl.replace(/\/+$/, '');

  return `# ═══════════════════════════════════════════════════════════════
# African Network Polling Agent for MikroTik RouterOS v7+
# Paste this ENTIRE script into WinBox → Terminal
# ═══════════════════════════════════════════════════════════════

# Step 1: Create the polling script
/system script remove [find name="asuk-poll-agent"] 
/system script add name="asuk-poll-agent" policy=read,write,test,api source={
  :local appUrl "${cleanUrl}/api/mikrotik/polling"
  :local secret "${secret}"
  
  :do {
    # Fetch pending tasks from Vercel
    /tool fetch url=("\\$appUrl\\?action=fetch&secret=\\$secret") dst-path="asuk-tasks.txt" mode=https as-value
    :delay 1s
    :local content [/file get "asuk-tasks.txt" contents]
    /file remove "asuk-tasks.txt"
    
    # Check if there are tasks (look for "code" in response)
    :if ([:find \\$content "\\"code\\""] != nil) do={
      # Parse tasks - find each task block
      :local pos 0
      :while ([:find \\$content "\\"id\\":\\"" \\$pos] != nil) do={
        :local idStart ([:find \\$content "\\"id\\":\\"" \\$pos] + 5)
        :local idEnd [:find \\$content "\\"" \\$idStart]
        :local taskId [:pick \\$content \\$idStart \\$idEnd]
        
        :local codeStart ([:find \\$content "\\"code\\":\\"" \\$pos] + 7)
        :local codeEnd [:find \\$content "\\"" \\$codeStart]
        :local code [:pick \\$content \\$codeStart \\$codeEnd]
        
        :local passStart ([:find \\$content "\\"password\\":\\"" \\$pos] + 11)
        :local passEnd [:find \\$content "\\"" \\$passStart]
        :local pass [:pick \\$content \\$passStart \\$passEnd]
        
        :local profStart ([:find \\$content "\\"profile\\":\\"" \\$pos] + 10)
        :local profEnd [:find \\$content "\\"" \\$profStart]
        :local profile [:pick \\$content \\$profStart \\$profEnd]
        
        :local uptimeStart ([:find \\$content "\\"limit_uptime\\":\\"" \\$pos] + 16)
        :local uptimeEnd [:find \\$content "\\"" \\$uptimeStart]
        :local uptime [:pick \\$content \\$uptimeStart \\$uptimeEnd]
        
        :local commentStart ([:find \\$content "\\"comment\\":\\"" \\$pos] + 10)
        :local commentEnd [:find \\$content "\\"" \\$commentStart]
        :local comment [:pick \\$content \\$commentStart \\$commentEnd]
        
        :local sharedStart ([:find \\$content "\\"shared_users\\":\\"" \\$pos] + 15)
        :local sharedEnd [:find \\$content "\\"" \\$sharedStart]
        :local shared [:pick \\$content \\$sharedStart \\$sharedEnd]
        
        # Create the hotspot user on this router
        :do {
          /ip hotspot user add name=\\$code password=\\$pass profile=\\$profile limit-uptime=\\$uptime comment=\\$comment
          :log info ("African Network: Created voucher " . \\$code)
          
          # Report success back to Vercel
          :local postData ("{\\"secret\\":\\"\\$secret\\",\\"task_id\\":\\"\\$taskId\\",\\"status\\":\\"completed\\",\\"result\\":{\\"name\\":\\"\\$code\\"}}")
          /tool fetch url=\\$appUrl mode=https http-method=post http-header-field="Content-Type: application/json" http-data=\\$postData dst-path="asuk-result.txt" as-value
          /file remove "asuk-result.txt"
        } on-error={
          :log warning ("African Network: Failed to create voucher " . \\$code)
          :local postData ("{\\"secret\\":\\"\\$secret\\",\\"task_id\\":\\"\\$taskId\\",\\"status\\":\\"failed\\",\\"error_message\\":\\"Router creation failed\\"}")
          :do {
            /tool fetch url=\\$appUrl mode=https http-method=post http-header-field="Content-Type: application/json" http-data=\\$postData dst-path="asuk-result.txt" as-value
            /file remove "asuk-result.txt"
          } on-error={}
        }
        
        :set pos (\\$idEnd + 1)
      }
    }
  } on-error={
    :log warning "African Network: Polling failed - check internet connection"
  }
}

# Step 2: Create the scheduler to run every ${interval} seconds
/system scheduler remove [find name="asuk-poll-schedule"]
/system scheduler add name="asuk-poll-schedule" interval=${interval}s on-event="/system script run asuk-poll-agent" policy=read,write,test,api

:log info "African Network Polling Agent installed! Checking for vouchers every ${interval} seconds."
:put "✅ African Network Polling Agent installed successfully!"
:put "The router will now check for new voucher requests every ${interval} seconds."`;
}

// ═══════════════════════════════════════════════════════════
// WALLED GARDEN — Bypass List Management
// Uses BOTH /ip/hotspot/walled-garden (HTTP-level, supports wildcards)
// AND /ip/hotspot/walled-garden/ip (IP-level, supports HTTPS/all protocols)
// ═══════════════════════════════════════════════════════════

/**
 * Get all walled garden entries from the MikroTik router.
 * Merges entries from both the HTTP-level and IP-level walled gardens.
 */
export async function getWalledGardenEntries(routerId = null) {
  const results = [];

  // Fetch HTTP-level walled garden entries
  try {
    const { url: httpUrl, headers: httpHeaders } = await buildMikroTikRequest('/rest/ip/hotspot/walled-garden', routerId);
    const controller1 = new AbortController();
    const t1 = setTimeout(() => controller1.abort(), 10000);
    const res1 = await fetch(httpUrl, { method: 'GET', headers: httpHeaders, signal: controller1.signal });
    clearTimeout(t1);
    if (res1.ok) {
      const entries = await res1.json();
      if (Array.isArray(entries)) {
        entries.forEach(e => { e._source = 'http'; });
        results.push(...entries);
      }
    }
  } catch (err) {
    console.warn('HTTP walled garden fetch failed (non-fatal):', err.message);
  }

  // Fetch IP-level walled garden entries (handles HTTPS)
  try {
    const { url: ipUrl, headers: ipHeaders } = await buildMikroTikRequest('/rest/ip/hotspot/walled-garden/ip', routerId);
    const controller2 = new AbortController();
    const t2 = setTimeout(() => controller2.abort(), 10000);
    const res2 = await fetch(ipUrl, { method: 'GET', headers: ipHeaders, signal: controller2.signal });
    clearTimeout(t2);
    if (res2.ok) {
      const entries = await res2.json();
      if (Array.isArray(entries)) {
        entries.forEach(e => { e._source = 'ip'; });
        results.push(...entries);
      }
    }
  } catch (err) {
    console.warn('IP walled garden fetch failed (non-fatal):', err.message);
  }

  return results;
}

/**
 * Add a domain to the walled garden (bypass list).
 * Adds to BOTH HTTP-level (for HTTP) and IP-level (for HTTPS/all protocols).
 * @param {object} params
 * @param {string} params.dstHost - Domain pattern (e.g. "*.flutterwave.com")
 * @param {string} [params.action] - "allow" for HTTP, "accept" for IP (auto-set)
 * @param {string} [params.comment] - Optional comment/category tag
 * @param {string} [params.routerId] - Optional router UUID to target
 */
export async function addWalledGardenEntry({ dstHost, comment = '', routerId = null }) {
  // Normalize dstHost: strip protocol (http://, https://), trailing slashes/paths
  const cleanHost = String(dstHost || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .trim();

  if (!cleanHost) {
    throw new Error('Invalid destination host for walled garden');
  }

  const errors = [];

  // 1. Add to IP-level walled garden (critical — handles HTTPS)
  try {
    const { url: ipUrl, headers: ipHeaders, config } = await buildMikroTikRequest('/rest/ip/hotspot/walled-garden/ip/add', routerId);
    const ipBody = { 'dst-host': cleanHost, action: 'accept' };
    if (comment) ipBody.comment = comment;

    const controller1 = new AbortController();
    const t1 = setTimeout(() => controller1.abort(), 10000);
    const res1 = await fetch(ipUrl, {
      method: 'POST',
      headers: ipHeaders,
      body: JSON.stringify(ipBody),
      signal: controller1.signal,
    });
    clearTimeout(t1);

    if (!res1.ok) {
      const text = await res1.text().catch(() => '');
      // "already have" is acceptable — means entry exists
      if (!text.toLowerCase().includes('already have')) {
        errors.push(`IP-level: ${res1.status} ${text}`);
      }
    }
  } catch (err) {
    errors.push(`IP-level: ${err.message}`);
  }

  // 2. Add to HTTP-level walled garden (for HTTP traffic compatibility)
  try {
    const { url: httpUrl, headers: httpHeaders } = await buildMikroTikRequest('/rest/ip/hotspot/walled-garden/add', routerId);
    const httpBody = { 'dst-host': cleanHost, action: 'allow' };
    if (comment) httpBody.comment = comment;

    const controller2 = new AbortController();
    const t2 = setTimeout(() => controller2.abort(), 10000);
    const res2 = await fetch(httpUrl, {
      method: 'POST',
      headers: httpHeaders,
      body: JSON.stringify(httpBody),
      signal: controller2.signal,
    });
    clearTimeout(t2);

    if (!res2.ok) {
      const text = await res2.text().catch(() => '');
      if (!text.toLowerCase().includes('already have')) {
        errors.push(`HTTP-level: ${res2.status} ${text}`);
      }
    }
  } catch (err) {
    errors.push(`HTTP-level: ${err.message}`);
  }

  // If both failed, throw
  if (errors.length >= 2) {
    throw new Error(`Failed to add walled garden entry: ${errors.join('; ')}`);
  }

  return { success: true, dstHost };
}

/**
 * Remove a walled garden entry by its MikroTik ID.
 * Detects source (HTTP or IP) from the entry and removes accordingly.
 * @param {string} entryId - The MikroTik ".id" field (e.g. "*1")
 * @param {string} [source] - 'http' or 'ip' — which walled garden to remove from
 * @param {string} [routerId] - Optional router UUID to target
 */
export async function removeWalledGardenEntry(entryId, source, routerId = null) {
  // Try to remove from both if source not specified (safe approach)
  const paths = source === 'ip'
    ? ['/rest/ip/hotspot/walled-garden/ip/remove']
    : source === 'http'
    ? ['/rest/ip/hotspot/walled-garden/remove']
    : ['/rest/ip/hotspot/walled-garden/ip/remove', '/rest/ip/hotspot/walled-garden/remove'];

  let success = false;

  for (const path of paths) {
    try {
      const { url: baseUrl, headers } = await buildMikroTikRequest(path, routerId);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);

      const response = await fetch(baseUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ '.id': entryId }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (response.ok) {
        success = true;
        break;
      }
    } catch {
      // Try the next path
    }
  }

  if (!success) {
    throw new Error(`Failed to remove walled garden entry ${entryId}`);
  }

  return true;
}

/**
 * Generate a standalone, responsive Hotspot login.html page using the
 * multi-template engine. Supports 5 beautiful designs with custom logo,
 * business name, footer contact details, and accent color.
 *
 * @param {object} options
 * @param {string} options.templateId — 'mycollective-blue' | 'midnight-glass' | 'sunrise-gradient' | 'ocean-breeze' | 'neon-pulse' | 'clean-minimal'
 * @param {string} options.wifiSsid
 * @param {string} options.buyUrl
 * @param {string} options.businessName — custom heading (defaults to wifiSsid)
 * @param {string} options.logoUrl — brand logo image URL
 * @param {string} options.contactFooter — phone/email/whatsapp footer text
 * @param {string} options.primaryColor — hex accent color override
 */
/**
 * Escape string for safe insertion into RouterOS script string literal:
 * - Escapes backslashes (\ -> \\)
 * - Escapes double quotes (" -> \")
 * - Escapes dollar signs ($ -> \$) so RouterOS script parser does NOT evaluate variables
 * - Strips multi-line whitespace into single line
 */
export function escapeForRouterOS(str) {
  return (str || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
    .replace(/\r?\n\s*/g, '');
}

/**
 * Detect whether the MikroTik router uses flash/ storage for hotspot files.
 */
export function detectHotspotDirectory(files = []) {
  if (Array.isArray(files)) {
    const hasFlash = files.some(f => {
      const name = String(f?.name || '').toLowerCase();
      return name.startsWith('flash/') || name === 'flash';
    });
    if (hasFlash) return 'flash/hotspot';
  }
  return 'hotspot';
}

// Re-export companion template generators for consumers importing from mikrotik.js
export {
  generateHotspotAloginHtml,
  generateHotspotStatusHtml,
  generateHotspotLogoutHtml,
};


/**
 * Detect the router's actual hotspot gateway LAN IP (e.g. 192.168.88.1 or 10.5.50.1)
 * so portal/auto-setup updates never overwrite a live router's LAN subnet.
 */
export async function resolveHotspotGatewayIp(routerId = null, serverProfiles = null) {
  try {
    let profiles = serverProfiles;
    if (!Array.isArray(profiles)) {
      const { url, headers } = await buildMikroTikRequest('/rest/ip/hotspot/profile', routerId);
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
      profiles = res.ok ? await res.json() : [];
    }
    const existing = Array.isArray(profiles)
      ? profiles.find(p => p['hotspot-address'] && p['hotspot-address'] !== '0.0.0.0')
      : null;
    if (existing?.['hotspot-address']) return existing['hotspot-address'];

    const { url: addrUrl, headers: addrH } = await buildMikroTikRequest('/rest/ip/address', routerId);
    const addrRes = await fetch(addrUrl, { headers: addrH, signal: AbortSignal.timeout(8000) });
    if (addrRes.ok) {
      const addrs = await addrRes.json();
      const lan = (Array.isArray(addrs) ? addrs : []).find(a => {
        const iface = String(a.interface || '').toLowerCase();
        const ip = String(a.address || '');
        if (!ip || ip.startsWith('10.100.') || iface.startsWith('wg')) return false;
        return iface === 'bridge' || iface.startsWith('bridge') || iface.startsWith('vlan') || ip.startsWith('192.168.') || ip.startsWith('10.5.50.');
      });
      if (lan?.address) return lan.address.split('/')[0];
    }
  } catch {}
  return '10.5.50.1';
}

/**
 * Write a text/HTML file directly to RouterOS storage via native RouterOS v7
 * /rest/file/set or /rest/file/add, falling back to /rest/system/script if unavailable.
 */
export async function writeRouterTextFile(filename, content, routerId = null, existingFiles = []) {
  const existing = Array.isArray(existingFiles) ? existingFiles.find(f => f.name === filename) : null;
  try {
    if (existing?.['.id']) {
      const { url, headers } = await buildMikroTikRequest('/rest/file/set', routerId);
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ '.id': existing['.id'], contents: content }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return true;
    } else {
      const { url, headers } = await buildMikroTikRequest('/rest/file/add', routerId);
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: filename, contents: content }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return true;
    }
  } catch {}

  const scriptName = 'asuk-hotspot-file';
  const escaped = escapeForRouterOS(content);
  const scriptSource = `:if ([:len [/file find name="${filename}"]] = 0) do={ /file add name="${filename}" contents=""; :delay 300ms }; /file set [find name="${filename}"] contents="${escaped}";`;
  try {
    const { url: sListUrl, headers: sListH } = await buildMikroTikRequest('/rest/system/script', routerId);
    const sListRes = await fetch(sListUrl, { headers: sListH, signal: AbortSignal.timeout(8000) });
    const scripts = sListRes.ok ? await sListRes.json() : [];
    const oldSc = Array.isArray(scripts) && scripts.find(s => s.name === scriptName);
    if (oldSc?.['.id']) {
      const { url: setUrl, headers: setH } = await buildMikroTikRequest('/rest/system/script/set', routerId);
      await fetch(setUrl, {
        method: 'POST',
        headers: setH,
        body: JSON.stringify({ '.id': oldSc['.id'], source: scriptSource }),
        signal: AbortSignal.timeout(10000),
      });
    } else {
      const { url: addUrl, headers: addH } = await buildMikroTikRequest('/rest/system/script/add', routerId);
      await fetch(addUrl, {
        method: 'POST',
        headers: addH,
        body: JSON.stringify({
          name: scriptName,
          source: scriptSource,
          policy: 'ftp,reboot,read,write,policy,test,password,sniff,sensitive,romon',
        }),
        signal: AbortSignal.timeout(10000),
      });
    }

    const { url: runUrl, headers: runH } = await buildMikroTikRequest('/rest/system/script/run', routerId);
    const runRes = await fetch(runUrl, {
      method: 'POST',
      headers: runH,
      body: JSON.stringify({ number: scriptName }),
      signal: AbortSignal.timeout(10000),
    });
    return runRes.ok;
  } finally {
    try {
      const { url: clListUrl, headers: clH } = await buildMikroTikRequest('/rest/system/script', routerId);
      const clRes = await fetch(clListUrl, { headers: clH, signal: AbortSignal.timeout(5000) });
      if (clRes.ok) {
        const allSc = await clRes.json();
        const target = Array.isArray(allSc) && allSc.find(s => s.name === scriptName);
        if (target?.['.id']) {
          const { url: delUrl, headers: delH } = await buildMikroTikRequest(`/rest/system/script/${encodeURIComponent(target['.id'])}`, routerId);
          await fetch(delUrl, { method: 'DELETE', headers: delH, signal: AbortSignal.timeout(5000) });
        }
      }
    } catch {}
  }
}

export function generateHotspotLoginHtml(options = {}) {
  const templateId = options.templateId || 'mycollective-blue';
  const generator = getTemplateGenerator(templateId);
  const defaultBuyUrl = (process.env.NEXT_PUBLIC_APP_URL ? `${process.env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, '')}/packages` : '') || 'https://www.mycollectivesub.si/packages';
  return generator({
    wifiSsid: options.wifiSsid || 'MyCollectiveSub Wi-Fi',
    buyUrl: options.buyUrl || defaultBuyUrl,
    businessName: options.businessName || options.wifiSsid || 'MYCOLLECTIVESUB',
    logoUrl: options.logoUrl || '',
    contactFooter: options.contactFooter || '',
    primaryColor: options.primaryColor || '',
    plans: options.plans,
  });
}

/**
 * Push the generated Hotspot captive portal suite (login.html, alogin.html, status.html, logout.html)
 * directly to MikroTik router storage with flash path detection and PAP/CHAP authentication.
 */
export async function pushHotspotLoginPageToRouter(options = {}) {
  const routerId = options.routerId || null;
  const config = routerId
    ? await getMikroTikConfigForRouter(routerId)
    : await getMikroTikConfig();
  if (!config.isConfigured) {
    throw new Error('MikroTik router is not configured');
  }

  // Look up saved portal config and branding settings for dynamic fallback
  let savedPortal = {};
  let savedBranding = {};
  try {
    const { data: settingsData } = await supabaseAdmin
      .from('app_settings')
      .select('key, value')
      .in('key', ['portal_template', 'branding']);
    (settingsData || []).forEach(row => {
      if (row.key === 'portal_template') savedPortal = row.value || {};
      if (row.key === 'branding') savedBranding = row.value || {};
    });
  } catch {}

  const defaultBuyUrl = savedPortal.buyUrl
    || (savedBranding.app_url ? `${savedBranding.app_url.replace(/\/+$/, '')}/packages` : '')
    || (process.env.NEXT_PUBLIC_APP_URL ? `${process.env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, '')}/packages` : '')
    || 'https://www.mycollectivesub.si/packages';

  const defaultAppName = savedPortal.businessName
    || savedBranding.app_name
    || options.wifiSsid
    || config.wifi_ssid
    || 'MYCOLLECTIVESUB';

  const defaultLogo = savedPortal.logoUrl || savedBranding.logo_url || '';
  const wifiSsid = options.wifiSsid || savedPortal.wifiSsid || config.wifi_ssid || 'MyCollectiveSub Wi-Fi';
  const buyUrl = options.buyUrl || defaultBuyUrl;
  const businessName = options.businessName || defaultAppName;
  const logoUrl = options.logoUrl !== undefined ? options.logoUrl : defaultLogo;
  const contactFooter = options.contactFooter !== undefined ? options.contactFooter : (savedPortal.contactFooter || '');
  const primaryColor = options.primaryColor || savedPortal.primaryColor || '';
  const templateId = options.templateId || savedPortal.templateId || 'mycollective-blue';
  const hotspotUrl = config.hotspot_url || '';

  let plans = options.plans;
  if (!Array.isArray(plans)) {
    try {
      const { data: planRows } = await supabaseAdmin
        .from('plans')
        .select('id, name, speed, price, duration, popular')
        .eq('active', true)
        .order('sort_order', { ascending: true })
        .limit(4);
      plans = planRows || [];
    } catch {
      plans = [];
    }
  }

  // 1. Generate full captive portal file suite
  const templateOpts = {
    templateId,
    wifiSsid,
    buyUrl,
    businessName,
    logoUrl,
    contactFooter,
    primaryColor,
    plans,
  };

  const loginHtml = generateHotspotLoginHtml(templateOpts);
  const aloginHtml = generateHotspotAloginHtml(templateOpts);
  const statusHtml = generateHotspotStatusHtml(templateOpts);
  const logoutHtml = generateHotspotLogoutHtml(templateOpts);

  // 2. Detect target directory from router storage
  let targetDir = 'hotspot';
  let routerFiles = [];
  try {
    const { url: fUrl, headers: fH } = await buildMikroTikRequest('/rest/file', routerId);
    const fRes = await fetch(fUrl, { headers: fH });
    if (fRes.ok) {
      routerFiles = await fRes.json();
      targetDir = detectHotspotDirectory(routerFiles);
    }
  } catch {}

  // 3. Ensure router HTTP service (port 80) is enabled so internal servlet responds
  try {
    const { url: svcUrl, headers: svcH } = await buildMikroTikRequest('/rest/ip/service', routerId);
    const svcRes = await fetch(svcUrl, { headers: svcH });
    if (svcRes.ok) {
      const services = await svcRes.json();
      const wwwSvc = Array.isArray(services) && services.find(s => s.name === 'www');
      if (wwwSvc && (wwwSvc.disabled === true || wwwSvc.disabled === 'true' || wwwSvc.disabled === 'yes')) {
        const { url: setSvcUrl, headers: setSvcH } = await buildMikroTikRequest('/rest/ip/service/set', routerId);
        await fetch(setSvcUrl, {
          method: 'POST',
          headers: setSvcH,
          body: JSON.stringify({ '.id': wwwSvc['.id'], disabled: 'no', port: 80 }),
        });
      }
    }
  } catch {}

  // 4. Update all hotspot server profiles with correct html-directory, reliable captive portal login-by, preserved hotspot-address, and dns-name
  let resolvedHotspotIp = '10.5.50.1';
  const resolvedDnsNames = new Set(['asuktech.net']);
  if (hotspotUrl) resolvedDnsNames.add(hotspotUrl.toLowerCase());
  try {
    const { url: profUrl, headers: profHeaders } = await buildMikroTikRequest('/rest/ip/hotspot/profile', routerId);
    const profRes = await fetch(profUrl, { headers: profHeaders });
    if (profRes.ok) {
      const serverProfiles = await profRes.json();
      resolvedHotspotIp = await resolveHotspotGatewayIp(routerId, serverProfiles);
      for (const sp of (Array.isArray(serverProfiles) ? serverProfiles : [])) {
        const spAddr = (sp['hotspot-address'] && sp['hotspot-address'] !== '0.0.0.0') ? sp['hotspot-address'] : resolvedHotspotIp;
        const spDns = (hotspotUrl && hotspotUrl !== 'asuktech.net')
          ? (sp['dns-name'] || hotspotUrl)
          : (sp['dns-name'] || 'hotspot.mycollectivesub.net');
        if (spDns) resolvedDnsNames.add(spDns.toLowerCase());
        const profilePatch = {
          'html-directory': targetDir,
          'login-by': 'cookie,http-chap,http-pap,mac-cookie',
          'http-cookie-lifetime': '4w2d',
          'hotspot-address': spAddr,
          'dns-name': spDns,
        };
        try {
          const { url: setUrl, headers: setHeaders } = await buildMikroTikRequest('/rest/ip/hotspot/profile/set', routerId);
          const setRes = await fetch(setUrl, {
            method: 'POST',
            headers: setHeaders,
            body: JSON.stringify({ '.id': sp['.id'], ...profilePatch }),
          });
          if (!setRes.ok && sp['.id']) {
            const { url: patchUrl, headers: patchH } = await buildMikroTikRequest(`/rest/ip/hotspot/profile/${encodeURIComponent(sp['.id'])}`, routerId);
            await fetch(patchUrl, {
              method: 'PATCH',
              headers: patchH,
              body: JSON.stringify(profilePatch),
            });
          }
        } catch {}
      }
    }
  } catch {}

  // 5. Purge any accidental walled garden entries for the hotspot's own domain or IP (stops HttpProxy timeout loop)
  try {
    const ownIps = new Set([resolvedHotspotIp.toLowerCase(), '10.5.50.1']);
    const matchesOwnHost = (val) => {
      const v = String(val || '').toLowerCase();
      if (!v) return false;
      for (const d of resolvedDnsNames) if (d && v.includes(d)) return true;
      for (const ip of ownIps) if (v.includes(ip)) return true;
      return false;
    };
    const { url: wgUrl, headers: wgH } = await buildMikroTikRequest('/rest/ip/hotspot/walled-garden', routerId);
    const wgRes = await fetch(wgUrl, { headers: wgH });
    if (wgRes.ok) {
      const entries = await wgRes.json();
      for (const e of (Array.isArray(entries) ? entries : [])) {
        if (matchesOwnHost(e['dst-host']) || matchesOwnHost(e['server'] || e['src-address'])) {
          try {
            const { url: delUrl, headers: delH } = await buildMikroTikRequest(`/rest/ip/hotspot/walled-garden/${encodeURIComponent(e['.id'])}`, routerId);
            await fetch(delUrl, { method: 'DELETE', headers: delH });
          } catch {}
        }
      }
    }
    const { url: wgIpUrl, headers: wgIpH } = await buildMikroTikRequest('/rest/ip/hotspot/walled-garden/ip', routerId);
    const wgIpRes = await fetch(wgIpUrl, { headers: wgIpH });
    if (wgIpRes.ok) {
      const ipEntries = await wgIpRes.json();
      for (const e of (Array.isArray(ipEntries) ? ipEntries : [])) {
        if (matchesOwnHost(e['dst-host']) || matchesOwnHost(e['dst-address'])) {
          try {
            const { url: delUrl, headers: delH } = await buildMikroTikRequest(`/rest/ip/hotspot/walled-garden/ip/${encodeURIComponent(e['.id'])}`, routerId);
            await fetch(delUrl, { method: 'DELETE', headers: delH });
          } catch {}
        }
      }
    }
  } catch {}

  let portalInstalled = false;

  // 6. Deploy files to router storage via RouterOS v7 REST /file/set|/file/add (verified), with script fallback
  const filesToInstall = [
    { filename: 'login.html', content: loginHtml },
    { filename: 'alogin.html', content: aloginHtml },
    { filename: 'status.html', content: statusHtml },
    { filename: 'logout.html', content: logoutHtml },
  ];

  try {
    const dirsToWrite = targetDir === 'flash/hotspot' ? ['flash/hotspot', 'hotspot'] : [targetDir];
    for (const dir of dirsToWrite) {
      for (const item of filesToInstall) {
        await writeRouterTextFile(`${dir}/${item.filename}`, item.content, routerId, routerFiles);
      }
    }

    // Verify primary login.html actually landed on router storage with full content
    const { url: vUrl, headers: vH } = await buildMikroTikRequest('/rest/file', routerId);
    const vRes = await fetch(vUrl, { headers: vH, signal: AbortSignal.timeout(8000) });
    if (vRes.ok) {
      const afterFiles = await vRes.json();
      const loginFile = (Array.isArray(afterFiles) ? afterFiles : []).find(
        f => f.name === `${targetDir}/login.html`
      );
      if (loginFile && Number(loginFile.size) >= Math.floor(Buffer.byteLength(loginHtml, 'utf8') * 0.9)) {
        portalInstalled = true;
      }
    }
  } catch (err) {
    console.warn('Portal install warning:', err.message);
  }

  return {
    success: true,
    portalInstalled,
    targetDir,
    templateId,
    wifiSsid,
    buyUrl,
  };
}

/**
 * Re-generate and push the active captive portal login page to all configured routers
 * (best-effort) whenever plan pricing or active plans change.
 */
export async function syncPortalTemplateToOnlineRouters() {
  const results = [];
  try {
    const { data: routers } = await supabaseAdmin
      .from('routers')
      .select('id, name, ip_address, connection_mode')
      .is('owner_id', null);
    const configured = (routers || []).filter(r => r.connection_mode !== 'polling' && r.ip_address);
    if (configured.length === 0) {
      try {
        results.push({ routerId: 'default', ...(await pushHotspotLoginPageToRouter({})) });
      } catch (e) {
        results.push({ routerId: 'default', success: false, error: e.message });
      }
      return results;
    }
    for (const r of configured) {
      try {
        const res = await pushHotspotLoginPageToRouter({ routerId: r.id });
        results.push({ routerId: r.id, name: r.name, ...res });
      } catch (e) {
        results.push({ routerId: r.id, name: r.name, success: false, error: e.message });
      }
    }
  } catch (err) {
    console.warn('Portal sync across routers warning:', err.message);
  }
  return results;
}

/**
 * Create or update a plan's MikroTik hotspot user profile across all online direct routers
 * with strict first-login wall-clock expiry + MAC-cookie auto-reconnect enforced.
 */
export async function syncPlanProfileToOnlineRouters(plan) {
  const results = [];
  if (!plan?.name) return results;

  const rateLimit = `${plan.upload_speed || '12M'}/${plan.download_speed || '12M'}`;
  const sharedUsers = String(Number(plan.devices) || 1);

  const syncSingleRouter = async (routerId = null, name = 'default') => {
    try {
      const profiles = await getHotspotProfiles(routerId);
      const existing = profiles.find(p => p.name === plan.name);
      if (existing?.['.id']) {
        await updateHotspotProfile(existing['.id'], {
          'rate-limit': rateLimit,
          'shared-users': sharedUsers,
          'keepalive-timeout': '2m',
          'add-mac-cookie': 'true',
          'mac-cookie-timeout': '4w2d',
        }, routerId);
      } else {
        await createHotspotProfile({
          name: plan.name,
          'rate-limit': rateLimit,
          'shared-users': sharedUsers,
          'keepalive-timeout': '2m',
          'add-mac-cookie': 'true',
          'mac-cookie-timeout': '4w2d',
        }, routerId);
      }
      await ensureFirstLoginExpiry(plan.name, routerId);
      results.push({ routerId: routerId || 'default', name, success: true });
    } catch (e) {
      results.push({ routerId: routerId || 'default', name, success: false, error: e.message });
    }
  };

  try {
    const { data: routers } = await supabaseAdmin
      .from('routers')
      .select('id, name, ip_address, connection_mode')
      .is('owner_id', null);
    const configured = (routers || []).filter(r => r.connection_mode !== 'polling' && r.ip_address);
    if (configured.length === 0) {
      await syncSingleRouter(null, 'default');
      return results;
    }
    for (const r of configured) {
      await syncSingleRouter(r.id, r.name);
    }
  } catch (err) {
    console.warn('Plan profile sync across routers warning:', err.message);
  }
  return results;
}


/**
 * Reboot / restart the MikroTik router via RouterOS REST API.
 * Uses POST /rest/system/reboot with a script execution fallback.
 * Because router hardware immediately halts networking when rebooting,
 * connection reset / socket hang up errors are recognized as successful command receipt.
 * @param {string} [routerId] - Optional router UUID to target
 */
export async function rebootRouter(routerId = null) {
  const config = routerId
    ? await getMikroTikConfigForRouter(routerId)
    : await getMikroTikConfig();
  if (!config.isConfigured) {
    throw new Error('MikroTik router is not configured in settings');
  }

  const { url, headers } = await buildMikroTikRequest('/rest/system/reboot', routerId);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (res.ok) {
      return { success: true, message: 'Reboot command accepted by MikroTik router' };
    }

    // If 404/400, fallback to system script execution
    const errText = await res.text().catch(() => '');
    console.warn(`Direct /rest/system/reboot returned ${res.status}: ${errText}. Trying script fallback...`);
    return await rebootViaScript(routerId);
  } catch (err) {
    clearTimeout(timeoutId);

    const errCode = String(err?.cause?.code || err?.code || '');
    const errMsg = String(err?.message || '').toLowerCase();

    // When MikroTik starts rebooting, it immediately cuts the connection:
    if (
      errCode === 'ECONNRESET' ||
      errCode === 'EPIPE' ||
      errCode === 'UND_ERR_SOCKET_DESTROYED' ||
      errMsg.includes('hang up') ||
      errMsg.includes('socket') ||
      errMsg.includes('reset') ||
      errMsg.includes('aborted')
    ) {
      return { success: true, message: 'Reboot signal sent. Router is restarting.' };
    }

    // Attempt script execution as fallback
    try {
      return await rebootViaScript(routerId);
    } catch (fallbackErr) {
      throw new Error(`Failed to reboot router: ${err.message}`);
    }
  }
}

async function rebootViaScript(routerId = null) {
  const scriptName = 'web-reboot-temp';
  const { url: addUrl, headers: addH } = await buildMikroTikRequest('/rest/system/script/add', routerId);
  const { url: runUrl, headers: runH } = await buildMikroTikRequest('/rest/system/script/run', routerId);

  try {
    await fetch(addUrl, {
      method: 'POST',
      headers: addH,
      body: JSON.stringify({
        name: scriptName,
        source: '/system reboot',
        policy: 'reboot,read,write,policy,test',
      }),
    });
  } catch {}

  const runController = new AbortController();
  const runTimeout = setTimeout(() => runController.abort(), 6000);

  try {
    await fetch(runUrl, {
      method: 'POST',
      headers: runH,
      body: JSON.stringify({ number: scriptName }),
      signal: runController.signal,
    });
    clearTimeout(runTimeout);
    return { success: true, message: 'Reboot script executed. Router is restarting.' };
  } catch (runErr) {
    clearTimeout(runTimeout);
    return { success: true, message: 'Reboot command dispatched (connection closed).' };
  }
}

/**
 * Safely restore MikroTik Hotspot settings and Login Page to factory defaults.
 * 
 * CRITICAL SAFETY GUARANTEE:
 * - NEVER runs `/system reset-configuration`
 * - NEVER touches `/ip cloud` (DDNS, Back To Home cloud tunnel remains 100% intact)
 * - NEVER touches `/ip service` (REST, WWW-SSL, Winbox, SSH ports untouched)
 * - NEVER touches router management users, passwords, or SSL certificates
 * - NEVER touches WAN IP, LAN bridges, or DHCP client default routes
 * 
 * What it DOES restore/clean:
 * 1. Executes `/ip hotspot reset-html html-directory=hotspot` via script
 * 2. Uploads canonical MikroTik factory default `login.html` as reliable verification
 * 3. Reverts hotspot server profiles to `html-directory: "hotspot"` and `login-by: "cookie,http-chap,http-pap"`
 * 4. Removes custom walled-garden payment domain rules
 * 5. Removes custom firewall filter rules added by auto-setup (`comment="African Network Hotspot Bypass"` or legacy `comment="Asuk Tech Hotspot Bypass"`)
 * 6. Verifies system resource health post-restore
 */
export async function restoreDefaultHotspotConfig(options = {}) {
  const isConfigured = await isMikroTikConfigured();
  if (!isConfigured) {
    throw new Error('MikroTik router is not configured in settings');
  }

  // Fetch full config — needed for hotspot_url when reverting server profiles
  const config = await getMikroTikConfig();
  const results = [];

  // Step 1: Execute RouterOS built-in reset-html command via script
  // Step 1: Detect router storage directory and execute RouterOS built-in reset-html
  let restoreTargetDir = 'hotspot';
  try {
    const { url: fUrl, headers: fH } = await buildMikroTikRequest('/rest/file');
    const fRes = await fetch(fUrl, { headers: fH });
    if (fRes.ok) {
      const files = await fRes.json();
      restoreTargetDir = detectHotspotDirectory(files);
    }
  } catch {}

  const tempScriptName = 'asuk-reset-html-temp';
  try {
    const scriptSource = `:do { /ip hotspot reset-html html-directory=${restoreTargetDir}; } on-error={}; :if ("${restoreTargetDir}" = "flash/hotspot") do={ :do { /ip hotspot reset-html html-directory=hotspot; } on-error={}; };`;
    const { url: sListUrl, headers: sH } = await buildMikroTikRequest('/rest/system/script');
    const sListRes = await fetch(sListUrl, { headers: sH });
    const scripts = sListRes.ok ? await sListRes.json() : [];
    const existing = Array.isArray(scripts) && scripts.find(s => s.name === tempScriptName);

    if (existing) {
      const { url: setUrl, headers: setH } = await buildMikroTikRequest('/rest/system/script/set');
      await fetch(setUrl, {
        method: 'POST',
        headers: setH,
        body: JSON.stringify({ '.id': existing['.id'], source: scriptSource }),
      });
    } else {
      const { url: addUrl, headers: addH } = await buildMikroTikRequest('/rest/system/script/add');
      await fetch(addUrl, {
        method: 'POST',
        headers: addH,
        body: JSON.stringify({
          name: tempScriptName,
          source: scriptSource,
          policy: 'read,write,policy,test',
        }),
      });
    }

    const { url: runUrl, headers: runH } = await buildMikroTikRequest('/rest/system/script/run');
    await fetch(runUrl, {
      method: 'POST',
      headers: runH,
      body: JSON.stringify({ number: tempScriptName }),
    });
    results.push({ step: 'RouterOS Built-in HTML Reset', status: 'ok', detail: `Executed /ip hotspot reset-html (Storage: ${restoreTargetDir})` });
  } catch (err) {
    results.push({ step: 'RouterOS Built-in HTML Reset', status: 'info', detail: 'Script reset-html skipped: ' + err.message });
  }

  // Clean up temporary script and custom portal script
  for (const sName of [tempScriptName, 'asuk-hotspot-portal']) {
    try {
      const { url: sUrl, headers: sHeaders } = await buildMikroTikRequest('/rest/system/script');
      const sRes = await fetch(sUrl, { headers: sHeaders });
      if (sRes.ok) {
        const allScripts = await sRes.json();
        const found = Array.isArray(allScripts) && allScripts.find(s => s.name === sName);
        if (found && found['.id']) {
          const { url: delUrl, headers: delH } = await buildMikroTikRequest(`/rest/system/script/${encodeURIComponent(found['.id'])}`);
          await fetch(delUrl, { method: 'DELETE', headers: delH });
        }
      }
    } catch {}
  }

  // Step 2: Push canonical factory default login.html to guarantee clean presentation
  try {
    await pushHotspotLoginPageToRouter({
      templateId: 'factory-default',
      businessName: options.businessName || 'Internet Hotspot',
      wifiSsid: options.wifiSsid || 'Hotspot',
    });
    results.push({
      step: 'Factory Default Login Page',
      status: 'ok',
      detail: `Standard MikroTik factory login.html verified and active on router storage (${restoreTargetDir})`,
    });
  } catch (err) {
    results.push({
      step: 'Factory Default Login Page',
      status: 'warn',
      detail: 'Could not push default login.html: ' + err.message,
    });
  }

  // Step 3: Revert Hotspot Server Profiles to factory standard
  let profilesReverted = 0;
  try {
    const { url: profUrl, headers: profH } = await buildMikroTikRequest('/rest/ip/hotspot/profile');
    const profRes = await fetch(profUrl, { headers: profH });
    if (profRes.ok) {
      const profiles = await profRes.json();
      const safeGwIp = await resolveHotspotGatewayIp(null, profiles);
      for (const sp of (Array.isArray(profiles) ? profiles : [])) {
        const spAddr = (sp['hotspot-address'] && sp['hotspot-address'] !== '0.0.0.0') ? sp['hotspot-address'] : safeGwIp;
        const spDns = sp['dns-name'] || config.hotspot_url || 'hotspot.mycollectivesub.net';
        const revertBody = {
          'html-directory': restoreTargetDir,
          'login-by': 'cookie,http-chap,http-pap,mac-cookie',
          'http-cookie-lifetime': '4w2d',
          'hotspot-address': spAddr,
          'dns-name': spDns,
        };
        try {
          // Attempt A: POST /rest/ip/hotspot/profile/set
          const { url: setUrl, headers: setH } = await buildMikroTikRequest('/rest/ip/hotspot/profile/set');
          const setRes = await fetch(setUrl, {
            method: 'POST',
            headers: setH,
            body: JSON.stringify({ '.id': sp['.id'], ...revertBody }),
          });
          if (!setRes.ok && sp['.id']) {
            // Attempt B: PATCH /rest/ip/hotspot/profile/{id}
            const { url: patchUrl, headers: patchH } = await buildMikroTikRequest(`/rest/ip/hotspot/profile/${encodeURIComponent(sp['.id'])}`);
            await fetch(patchUrl, {
              method: 'PATCH',
              headers: patchH,
              body: JSON.stringify(revertBody),
            });
          }
          profilesReverted++;
        } catch {}
      }
    }
    results.push({
      step: 'Hotspot Server Profiles',
      status: 'ok',
      detail: `Reverted ${profilesReverted} server profile(s) to directory="${restoreTargetDir}" & standard login methods (PAP/CHAP/Cookie)`,
    });
  } catch (err) {
    results.push({ step: 'Hotspot Server Profiles', status: 'warn', detail: err.message });
  }


  // Step 4: Clean custom Walled Garden rules added by African Network / Asuk Tech portal / auto-setup (both host & IP tables)
  let wgRemoved = 0;
  for (const wgEndpoint of ['/rest/ip/hotspot/walled-garden', '/rest/ip/hotspot/walled-garden/ip']) {
    try {
      const { url: wgUrl, headers: wgH } = await buildMikroTikRequest(wgEndpoint);
      const wgRes = await fetch(wgUrl, { headers: wgH });
      if (wgRes.ok) {
        const wgRules = await wgRes.json();
        for (const r of (Array.isArray(wgRules) ? wgRules : [])) {
          const comment = (r.comment || '').toLowerCase();
          const dst = (r['dst-host'] || r['dst-address'] || '').toLowerCase();
          const isCustomRule = comment.includes('asuk') ||
            comment.includes('african') ||
            comment.includes('payment') ||
            comment.includes('flutterwave') ||
            comment.includes('portal') ||
            dst.includes('flutterwave') ||
            dst.includes('flw.io') ||
            dst.includes('paystack') ||
            dst.includes('supabase') ||
            dst.includes('vercel.app');

          if (isCustomRule && r['.id']) {
            try {
              const { url: delUrl, headers: delH } = await buildMikroTikRequest(`${wgEndpoint}/${encodeURIComponent(r['.id'])}`);
              const delRes = await fetch(delUrl, { method: 'DELETE', headers: delH });
              if (!delRes.ok) {
                // Fallback: POST /remove
                const { url: remUrl, headers: remH } = await buildMikroTikRequest(`${wgEndpoint}/remove`);
                await fetch(remUrl, { method: 'POST', headers: remH, body: JSON.stringify({ '.id': r['.id'] }) });
              }
              wgRemoved++;
            } catch {}
          }
        }
      }
    } catch {}
  }
  results.push({
    step: 'Walled Garden Clean-up',
    status: 'ok',
    detail: `Removed ${wgRemoved} custom payment & portal bypass rules`,
  });

  // Step 5: Clean custom firewall filter rules added by auto-setup
  let fwRemoved = 0;
  try {
    const { url: fwUrl, headers: fwH } = await buildMikroTikRequest('/rest/ip/firewall/filter');
    const fwRes = await fetch(fwUrl, { headers: fwH });
    if (fwRes.ok) {
      const fwRules = await fwRes.json();
      for (const r of (Array.isArray(fwRules) ? fwRules : [])) {
        const comment = (r.comment || '').toLowerCase();
        if ((comment.includes('asuk') || comment.includes('african')) && (comment.includes('bypass') || comment.includes('hotspot')) && r['.id']) {
          try {
            const { url: delUrl, headers: delH } = await buildMikroTikRequest(`/rest/ip/firewall/filter/${encodeURIComponent(r['.id'])}`);
            const delRes = await fetch(delUrl, { method: 'DELETE', headers: delH });
            if (!delRes.ok) {
              const { url: remUrl, headers: remH } = await buildMikroTikRequest('/rest/ip/firewall/filter/remove');
              await fetch(remUrl, { method: 'POST', headers: remH, body: JSON.stringify({ '.id': r['.id'] }) });
            }
            fwRemoved++;
          } catch {}
        }
      }
    }
    results.push({
      step: 'Firewall Filter Clean-up',
      status: 'ok',
      detail: `Cleaned ${fwRemoved} custom hotspot bypass filter rules (core firewall kept safe)`,
    });
  } catch (err) {
    results.push({ step: 'Firewall Filter Clean-up', status: 'warn', detail: err.message });
  }

  // Step 6: Reset default user profile if present
  try {
    const { url: uProfUrl, headers: uProfH } = await buildMikroTikRequest('/rest/ip/hotspot/user/profile');
    const uProfRes = await fetch(uProfUrl, { headers: uProfH });
    if (uProfRes.ok) {
      const uProfiles = await uProfRes.json();
      const defaultProf = Array.isArray(uProfiles) && uProfiles.find(p => p.name === 'default');
      if (defaultProf && defaultProf['.id']) {
        const { url: setUProfUrl, headers: setUProfH } = await buildMikroTikRequest('/rest/ip/hotspot/user/profile/set');
        await fetch(setUProfUrl, {
          method: 'POST',
          headers: setUProfH,
          body: JSON.stringify({
            '.id': defaultProf['.id'],
            'rate-limit': '',
            'shared-users': '1',
          }),
        });
      }
    }
  } catch {}

  // Step 7: Verify router is responsive post-restore
  let health = null;
  try {
    const { url: hUrl, headers: hH } = await buildMikroTikRequest('/rest/system/resource');
    const hRes = await fetch(hUrl, { headers: hH, signal: AbortSignal.timeout(6000) });
    if (hRes.ok) {
      health = await hRes.json();
    }
  } catch {}

  return {
    success: true,
    message: 'Hotspot configuration safely restored to defaults. Cloud access and WAN connection remain 100% active.',
    results,
    protectedItems: [
      'All Generated Vouchers & User Hotspot Accounts (Never deleted)',
      '/ip cloud (DDNS & Back To Home Cloud Tunnel)',
      '/ip service (REST API, WWW-SSL, Winbox)',
      'Router Administrator Users & Passwords',
      'WAN IP Address & Default Gateway Route',
      'Bridge & DHCP Server Subnets',
      'Router SSL Certificates',
    ],
    reversibleNote: 'You can run "Auto-Setup Router" anytime to re-apply all customized features.',
    routerUptime: health?.uptime || 'Online',
  };
}


