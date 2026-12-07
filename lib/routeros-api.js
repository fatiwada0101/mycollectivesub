/**
 * Pure Node.js MikroTik RouterOS Local Client (Zero npm dependencies).
 *
 * Supports BOTH:
 *   1. RouterOS Binary API (TCP port 8728 / TLS port 8729) — enabled by default
 *      on brand-new factory MikroTik routers even before SSL/REST is configured.
 *   2. RouterOS REST API (HTTPS 443 / HTTP 80) — automatic fallback when Binary
 *      API is closed or unavailable.
 *
 * Used by the Local Plug & Play Router Connector (`router-connector/`) to deliver
 * true Mikroticket-style zero-touch onboarding when connected to the router's Wi-Fi.
 */

import net from 'node:net';
import tls from 'node:tls';
import { Agent, fetch as undiciFetch } from 'undici';
import {
  EXPIRY_SCRIPT_NAME,
  FIRST_LOGIN_SCRIPT,
  EXPIRY_SWEEP_SCRIPT,
} from './voucher-expiry.js';
import {
  SETUP_PRESETS,
  PORTAL_THEMES,
  buildQuickHotspotApiBatch,
  generateCleanTicketPortalFiles,
} from './router-hotspot-presets.js';

const localTlsAgent = new Agent({ connect: { rejectUnauthorized: false } });

// ── RouterOS Binary API Word-Length Encoding / Decoding ────────────────────

export function encodeWordLength(len) {
  if (len < 0) throw new Error('Word length cannot be negative');
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x4000) return Buffer.from([(len >> 8) | 0x80, len & 0xff]);
  if (len < 0x200000) return Buffer.from([(len >> 16) | 0xc0, (len >> 8) & 0xff, len & 0xff]);
  if (len < 0x10000000) {
    return Buffer.from([(len >> 24) | 0xe0, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  }
  return Buffer.from([0xf0, (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff]);
}

export function decodeWordLength(buf, offset = 0) {
  if (offset >= buf.length) return null;
  const b0 = buf[offset];
  if ((b0 & 0x80) === 0x00) {
    return { length: b0, bytesRead: 1 };
  }
  if ((b0 & 0xc0) === 0x80) {
    if (offset + 2 > buf.length) return null;
    return { length: ((b0 & 0x3f) << 8) | buf[offset + 1], bytesRead: 2 };
  }
  if ((b0 & 0xe0) === 0xc0) {
    if (offset + 3 > buf.length) return null;
    return {
      length: ((b0 & 0x1f) << 16) | (buf[offset + 1] << 8) | buf[offset + 2],
      bytesRead: 3,
    };
  }
  if ((b0 & 0xf0) === 0xe0) {
    if (offset + 4 > buf.length) return null;
    return {
      length: ((b0 & 0x0f) << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3],
      bytesRead: 4,
    };
  }
  if (b0 === 0xf0) {
    if (offset + 5 > buf.length) return null;
    const length =
      ((buf[offset + 1] << 24) >>> 0) +
      (buf[offset + 2] << 16) +
      (buf[offset + 3] << 8) +
      buf[offset + 4];
    return { length, bytesRead: 5 };
  }
  throw new Error(`Invalid RouterOS API length prefix byte: 0x${b0.toString(16)}`);
}

export function encodeSentence(words) {
  const parts = [];
  for (const w of words) {
    const wordBuf = Buffer.from(String(w), 'utf8');
    parts.push(encodeWordLength(wordBuf.length), wordBuf);
  }
  parts.push(Buffer.from([0x00])); // Sentence terminator
  return Buffer.concat(parts);
}

export function parseSentences(buffer) {
  const sentences = [];
  let current = [];
  let offset = 0;

  while (offset < buffer.length) {
    const lenInfo = decodeWordLength(buffer, offset);
    if (!lenInfo) break;
    const { length, bytesRead } = lenInfo;
    if (offset + bytesRead + length > buffer.length) break;

    if (length === 0) {
      if (current.length > 0) sentences.push(current);
      current = [];
      offset += bytesRead;
    } else {
      const word = buffer.subarray(offset + bytesRead, offset + bytesRead + length).toString('utf8');
      current.push(word);
      offset += bytesRead + length;
    }
  }

  return {
    sentences,
    remaining: current.length > 0 ? buffer.subarray(findLastSentenceEnd(buffer, offset)) : buffer.subarray(offset),
  };
}

function findLastSentenceEnd(buffer, currentOffset) {
  // Replay cleanly from start to find exact byte offset after the last complete sentence
  let offset = 0;
  let lastComplete = 0;
  while (offset < currentOffset) {
    const lenInfo = decodeWordLength(buffer, offset);
    if (!lenInfo) break;
    const { length, bytesRead } = lenInfo;
    if (offset + bytesRead + length > buffer.length) break;
    offset += bytesRead + length;
    if (length === 0) lastComplete = offset;
  }
  return lastComplete;
}

function sentenceToObject(words) {
  const type = words[0] || '';
  const data = {};
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (w.startsWith('=')) {
      const idx = w.indexOf('=', 1);
      if (idx > 0) {
        data[w.slice(1, idx)] = w.slice(idx + 1);
      } else {
        data[w.slice(1)] = '';
      }
    }
  }
  return { type, data };
}

// ── Binary API Client (Port 8728 / 8729) ───────────────────────────────────

export class RouterOsBinaryClient {
  constructor({ host, port = 8728, useTls = false, timeoutMs = 8000 }) {
    this.host = host;
    this.port = Number(port) || 8728;
    this.useTls = Boolean(useTls);
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.rxBuffer = Buffer.alloc(0);
    this.pending = null;
  }

  async connect() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { this.socket?.destroy(); } catch {}
        reject(new Error(`Timeout connecting to MikroTik API ${this.host}:${this.port}`));
      }, this.timeoutMs);

      const onConnect = () => {
        clearTimeout(timer);
        resolve();
      };

      const onError = (err) => {
        clearTimeout(timer);
        if (this.pending) {
          const p = this.pending;
          this.pending = null;
          p.reject(err);
        } else {
          reject(err);
        }
      };

      this.socket = this.useTls
        ? tls.connect({ host: this.host, port: this.port, rejectUnauthorized: false }, onConnect)
        : net.createConnection({ host: this.host, port: this.port }, onConnect);

      this.socket.on('error', onError);
      this.socket.on('data', (chunk) => this._onData(chunk));
      this.socket.on('close', () => {
        if (this.pending) {
          const p = this.pending;
          this.pending = null;
          p.reject(new Error('RouterOS API socket closed unexpectedly'));
        }
      });
    });
  }

  _onData(chunk) {
    this.rxBuffer = Buffer.concat([this.rxBuffer, chunk]);
    const { sentences, remaining } = parseSentences(this.rxBuffer);
    this.rxBuffer = remaining;

    if (!this.pending) return;
    for (const words of sentences) {
      const { type, data } = sentenceToObject(words);
      if (type === '!re') {
        this.pending.rows.push(data);
      } else if (type === '!trap' || type === '!fatal') {
        this.pending.traps.push(data.message || 'RouterOS command failed');
      } else if (type === '!done') {
        const p = this.pending;
        this.pending = null;
        clearTimeout(p.timer);
        if (p.traps.length > 0) {
          p.reject(new Error(p.traps.join('; ')));
        } else {
          p.resolve({ rows: p.rows, done: data });
        }
      }
    }
  }

  async command(cmd, params = {}) {
    if (!this.socket) throw new Error('RouterOS client is not connected');
    if (this.pending) throw new Error('Concurrent RouterOS commands not supported on single socket');

    const words = [cmd];
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      // In RouterOS Binary API, query words start with '?' and only '.tag' omits the leading '='.
      // Attribute words including '.id' MUST be prefixed with '=' (e.g. '=.id=*1').
      if (k.startsWith('?') || k === '.tag') {
        words.push(`${k}=${v}`);
      } else {
        words.push(`=${k}=${v}`);
      }
    }

    const effectiveTimeout = (cmd === '/certificate/sign' || cmd === '/system/script/run')
      ? Math.max(this.timeoutMs, 45000)
      : this.timeoutMs;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        reject(new Error(`RouterOS command "${cmd}" timed out`));
      }, effectiveTimeout);

      this.pending = { rows: [], traps: [], resolve, reject, timer };
      this.socket.write(encodeSentence(words));
    });
  }

  async login(username, password) {
    await this.command('/login', { name: username, password: password || '' });
  }

  close() {
    try { this.socket?.end(); this.socket?.destroy(); } catch {}
    this.socket = null;
  }
}

// ── REST API Adapter (Port 443 / 80 Fallback) ──────────────────────────────

class RouterOsRestAdapter {
  constructor({ host, port = 443, protocol = 'https', username, password, timeoutMs = 8000 }) {
    this.baseUrl = `${protocol}://${host}:${port}/rest`;
    this.headers = {
      Authorization: 'Basic ' + Buffer.from(`${username}:${password || ''}`).toString('base64'),
      'Content-Type': 'application/json',
    };
    this.isHttps = protocol === 'https';
    this.timeoutMs = timeoutMs;
    this.transport = `rest-${protocol}:${port}`;
  }

  async command(path, params = {}) {
    // Convert Binary API style path like '/ip/hotspot/user/profile/print' into REST call
    const cleanPath = String(path).replace(/^\/+/, '');
    const segments = cleanPath.split('/');
    const action = segments[segments.length - 1];
    const resourcePath = '/' + segments.slice(0, -1).join('/');

    let method = 'POST';
    let url = `${this.baseUrl}/${cleanPath}`;
    let body = params;

    if (action === 'print') {
      method = 'GET';
      url = `${this.baseUrl}${resourcePath}`;
      body = undefined;
    } else if (action === 'set' && params['.id']) {
      method = 'PATCH';
      const { ['.id']: id, ...rest } = params;
      url = `${this.baseUrl}${resourcePath}/${encodeURIComponent(id)}`;
      body = rest;
    } else if (action === 'add') {
      method = 'PUT';
      url = `${this.baseUrl}${resourcePath}`;
      body = params;
    } else if (action === 'remove' && params['.id']) {
      method = 'DELETE';
      url = `${this.baseUrl}${resourcePath}/${encodeURIComponent(params['.id'])}`;
      body = undefined;
    }

    const effectiveTimeout = (cleanPath === 'certificate/sign' || cleanPath === 'system/script/run')
      ? Math.max(this.timeoutMs, 45000)
      : this.timeoutMs;

    const res = await undiciFetch(url, {
      method,
      headers: this.headers,
      body: body ? JSON.stringify(body) : undefined,
      dispatcher: this.isHttps ? localTlsAgent : undefined,
      signal: AbortSignal.timeout(effectiveTimeout),
    });

    const text = await res.text();
    if (!res.ok) throw new Error(`REST ${cleanPath} failed (${res.status}): ${text.slice(0, 180)}`);
    const json = text ? JSON.parse(text) : null;
    return {
      rows: Array.isArray(json) ? json : (json ? [json] : []),
      done: Array.isArray(json) ? {} : (json || {}),
    };
  }

  close() {}
}

/**
 * Automatically connects to a local MikroTik router using IP + username + password.
 * Tries Binary API (8728) -> REST HTTPS (443) -> REST HTTP (80).
 */
export async function connectLocalMikroTik({ host, username = 'admin', password = '', port = null }) {
  const cleanHost = String(host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!cleanHost) throw new Error('Router IP address is required');

  const attempts = port
    ? [{ kind: Number(port) === 8728 || Number(port) === 8729 ? 'binary' : 'rest', port: Number(port), tls: Number(port) === 8729 || Number(port) === 443 }]
    : [
        { kind: 'binary', port: 8728, tls: false },
        { kind: 'rest', port: 443, tls: true },
        { kind: 'rest', port: 80, tls: false },
        { kind: 'binary', port: 8729, tls: true },
      ];

  const errors = [];
  for (const attempt of attempts) {
    try {
      if (attempt.kind === 'binary') {
        const client = new RouterOsBinaryClient({ host: cleanHost, port: attempt.port, useTls: attempt.tls, timeoutMs: 6000 });
        await client.connect();
        await client.login(username, password);
        client.transport = `${attempt.tls ? 'api-ssl' : 'api'}:${attempt.port}`;
        return client;
      } else {
        const client = new RouterOsRestAdapter({
          host: cleanHost,
          port: attempt.port,
          protocol: attempt.tls ? 'https' : 'http',
          username,
          password,
          timeoutMs: 6000,
        });
        await client.command('/system/resource/print');
        return client;
      }
    } catch (err) {
      errors.push(`${attempt.kind}:${attempt.port} (${err.message})`);
    }
  }

  throw new Error(`Could not connect to MikroTik at ${cleanHost}. Tried: ${errors.join(' | ')}`);
}

export function isPrivateLanIpv4(host) {
  const clean = String(host || '').trim();
  const parts = clean.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * Probes a local MikroTik router over Wi-Fi/LAN (Binary API 8728 -> REST 443/80)
 * and returns its board model, RouterOS version, identity, and hotspot servers.
 */
export async function probeLocalMikroTik({ host = '192.168.88.1', username = 'admin', password = '', port = null }) {
  const cleanHost = String(host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!isPrivateLanIpv4(cleanHost)) {
    throw new Error('Local Wi-Fi router IP must be a private LAN IPv4 address (e.g. 192.168.88.1).');
  }
  const client = await connectLocalMikroTik({ host: cleanHost, username, password, port });
  try {
    const { rows: resRows } = await client.command('/system/resource/print');
    const resource = resRows[0] || {};
    let identity = resource['board-name'] || 'MikroTik';
    try {
      const { rows: idRows } = await client.command('/system/identity/print');
      if (idRows[0]?.name) identity = idRows[0].name;
    } catch {}
    let hotspotServers = [];
    try {
      const { rows: hsRows } = await client.command('/ip/hotspot/print');
      hotspotServers = hsRows.map((h) => h.name).filter(Boolean);
    } catch {}

    const version = String(resource.version || '');
    const [major, minor] = version.split('.').map(Number);
    const rosSupported = Boolean(major > 7 || (major === 7 && minor >= 12));

    return {
      success: true,
      host: cleanHost,
      transport: client.transport,
      model: resource['board-name'] || 'MikroTik',
      version: version || 'unknown',
      identity,
      uptime: resource.uptime || '',
      cpu_load: resource['cpu-load'] ? `${resource['cpu-load']}%` : null,
      hotspot_servers: hotspotServers,
      ros_supported: rosSupported,
    };
  } finally {
    client.close();
  }
}

/**
 * High-level Mikroticket-style Local Plug & Play Router Onboarding.
 * Runs on a laptop/desktop connected to the router's local Wi-Fi/LAN.
 * Supports both Super Admin (`scope: 'super_admin'`) and Individual Operator (`scope: 'operator'`).
 */
export async function onboardLocalRouter({
  localIp,
  localUsername = 'admin',
  localPassword = '',
  routerName,
  routerId = null,
  cloudUrl,
  adminToken = '',
  authToken = '',
  scope = 'super_admin',
  vpsHubId = null,
  locationId = null,
  dnsName = 'hotspot.mycollectivesub.net',
  dnsServers = '1.1.1.1,8.8.8.8',
  setupPreset = '',
  enableTrial = false,
  trialUptime = '30m',
  trialReset = '1d',
  blockSharing = true,
  alreadyConfigured = true,
  onProgress = () => {},
}) {
  const resolvedPreset = ['existing', 'quick_ticket', 'african_network'].includes(setupPreset)
    ? setupPreset
    : (alreadyConfigured === false ? SETUP_PRESETS.QUICK_TICKET : SETUP_PRESETS.EXISTING);
  const preserveExisting = resolvedPreset === SETUP_PRESETS.EXISTING;
  const cleanCloud = String(cloudUrl || '').trim().replace(/\/+$/, '');
  const token = String(authToken || adminToken || '').trim();
  const isOperator = scope === 'operator';
  if (!cleanCloud) throw new Error('Cloud dashboard URL is required');
  if (!token) throw new Error(isOperator ? 'Operator authentication token is required' : 'Super Admin authentication token is required');
  if (!isPrivateLanIpv4(String(localIp || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, ''))) {
    throw new Error('Local Wi-Fi router IP must be a private LAN IPv4 address (e.g. 192.168.88.1).');
  }

  const onboardUrl = isOperator
    ? `${cleanCloud}/api/operators/routers/onboard`
    : `${cleanCloud}/api/super-admin/routers/onboard`;
  const testUrl = isOperator
    ? `${cleanCloud}/api/operators/routers/test-connection`
    : `${cleanCloud}/api/mikrotik/test-connection`;

  const logStep = (step, status, detail) => onProgress({ step, status, detail, timestamp: new Date().toISOString() });

  logStep('connect', 'running', `Connecting to local MikroTik at ${localIp}...`);
  const router = await connectLocalMikroTik({ host: localIp, username: localUsername, password: localPassword });

  try {
    // Step 1: Check RouterOS version
    const { rows: resRows } = await router.command('/system/resource/print');
    const resource = resRows[0] || {};
    const version = String(resource.version || '');
    const [major, minor] = version.split('.').map(Number);
    if (!major || major < 7 || (major === 7 && minor < 12)) {
      throw new Error(`RouterOS ${version || 'unknown'} detected. RouterOS 7.12+ is required for WireGuard & strict first-login expiry.`);
    }
    logStep('connect', 'done', `Connected via ${router.transport} (${resource['board-name'] || 'MikroTik'}, RouterOS ${version})`);

    // Step 2: Identity + NTP Clock Sync
    logStep('clock', 'running', 'Configuring identity & NTP clock sync (Africa/Lagos)...');
    const safeName = String(routerName || resource['board-name'] || 'MyCollectiveSub-Router').trim();
    await router.command('/system/identity/set', { name: safeName });
    await router.command('/system/clock/set', { 'time-zone-name': 'Africa/Lagos' }).catch(() => {});
    await router.command('/ip/cloud/set', { 'ddns-enabled': 'yes', 'update-time': 'yes' }).catch(() => {});
    await router.command('/system/ntp/client/set', { enabled: 'yes', servers: '216.239.35.0,1.1.1.1' }).catch(() => {});
    logStep('clock', 'done', `Identity "${safeName}" & NTP configured`);

    // Step 3: WireGuard Interface & Public Key Extraction
    logStep('wireguard_key', 'running', 'Initializing WireGuard interface (wg-vps) on router...');
    let { rows: wgRows } = await router.command('/interface/wireguard/print');
    let wgIface = wgRows.find((w) => w.name === 'wg-vps');
    if (!wgIface) {
      const usedPorts = new Set(wgRows.map((w) => Number(w['listen-port'])).filter((n) => Number.isInteger(n)));
      let listenPort = 13231;
      while (usedPorts.has(listenPort)) listenPort += 1;
      await router.command('/interface/wireguard/add', { name: 'wg-vps', 'listen-port': String(listenPort), mtu: '1420' });
      ({ rows: wgRows } = await router.command('/interface/wireguard/print'));
      wgIface = wgRows.find((w) => w.name === 'wg-vps');
    }
    let routerSerial = '';
    try {
      const { rows: rbRows } = await router.command('/system/routerboard/print');
      routerSerial = String(rbRows?.[0]?.['serial-number'] || '').trim().toUpperCase();
    } catch {}
    const routerWgPubKey = wgIface?.['public-key'];
    if (!routerWgPubKey) throw new Error('Could not read WireGuard public key from router');
    logStep('wireguard_key', 'done', `Router WireGuard key ready (${routerWgPubKey.slice(0, 12)}...)`);

    // Step 4: Register Router & Peer on Cloud + VPS Hub (Zero SSH!)
    logStep('vps_register', 'running', 'Registering router automatically on Cloud & VPS Hub (zero SSH)...');
    const cloudRes = await fetch(onboardUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        mode: 'local_connector',
        ...(routerId ? { router_id: routerId } : {}),
        router_name: safeName,
        identity: safeName,
        ...(routerSerial ? { hardware_serial: routerSerial } : {}),
        location_id: locationId || null,
        vps_hub_id: vpsHubId || null,
        dns_name: dnsName,
        dns_servers: dnsServers,
        setup_preset: resolvedPreset,
        preserve_existing: preserveExisting,
        wg_public_key: routerWgPubKey,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const cloudData = await cloudRes.json();
    if (!cloudRes.ok || !cloudData.success) {
      throw new Error(cloudData.error || `Cloud onboarding failed (HTTP ${cloudRes.status})`);
    }
    const { vps, credentials, router: savedRouter } = cloudData;
    const pollingSecret = cloudData.polling_secret || savedRouter?.polling_secret || '';
    logStep('vps_register', 'done', `Assigned ${vps.wg_tunnel_ip} -> ${vps.public_ip}:${vps.external_port}`);

    // Step 5: Dedicated Cloud API User & HTTPS REST SSL (:443)
    logStep('rest_ssl', 'running', 'Creating dedicated Cloud API user & enabling HTTPS REST (:443)...');
    const { rows: existingUsers } = await router.command('/user/print');
    const apiUser = existingUsers.find((u) => u.name === credentials.username);
    if (apiUser?.['.id']) {
      await router.command('/user/set', { '.id': apiUser['.id'], password: credentials.password, group: 'full' });
    } else {
      await router.command('/user/add', { name: credentials.username, password: credentials.password, group: 'full', comment: 'MyCollectiveSub Cloud API' });
    }

    const { rows: services } = await router.command('/ip/service/print');
    const wwwSsl = services.find((s) => s.name === 'www-ssl');
    const isValidCert = (c) => {
      if (!c || c.expired === 'true' || c.expired === true || c.invalid === 'true' || c.invalid === true) return false;
      const pk = String(c['private-key'] ?? '').toLowerCase();
      if (pk === 'false' || pk === 'no') return false;
      if (pk === 'true' || pk === 'yes' || String(c.flags || '').includes('K')) return true;
      return Boolean(c.fingerprint || c.issuer);
    };

    let { rows: certs } = await router.command('/certificate/print');
    const currentCertName = wwwSsl?.certificate && wwwSsl.certificate !== 'none' ? wwwSsl.certificate : '';
    let chosenCert = currentCertName && isValidCert(certs.find((c) => c.name === currentCertName)) ? currentCertName : '';

    if (!chosenCert) {
      const existingMcs = certs.find((c) => c.name === 'mcs-api-cert');
      if (isValidCert(existingMcs)) {
        chosenCert = 'mcs-api-cert';
      } else {
        for (const stale of certs.filter((c) => c.name === 'mcs-api-cert' || c.name === 'mcs-api-tpl')) {
          if (stale['.id']) await router.command('/certificate/remove', { '.id': stale['.id'] }).catch(() => {});
        }
        try {
          await router.command('/certificate/add', {
            name: 'mcs-api-cert',
            'common-name': 'mycollectivesub-router',
            'key-size': '2048',
            'days-valid': '1095',
            'key-usage': 'digital-signature,key-encipherment,tls-server,key-cert-sign,crl-sign',
            'digest-algorithm': 'sha256',
          }).catch(async () => {
            await router.command('/certificate/add', {
              name: 'mcs-api-cert',
              'common-name': 'mycollectivesub-router',
              'key-size': '2048',
              'days-valid': '1095',
              'key-usage': 'digital-signature,key-encipherment,tls-server,key-cert-sign,crl-sign',
            });
          });
          ({ rows: certs } = await router.command('/certificate/print'));
          const tplCert = certs.find((c) => c.name === 'mcs-api-cert');
          const tplTarget = tplCert?.['.id'] || 'mcs-api-cert';
          // Sign in place without `name=` (RouterOS 7 API rejects `name=` on /certificate/sign)
          await router.command('/certificate/sign', { number: tplTarget }).catch(async () => {
            await router.command('/certificate/sign', { numbers: tplTarget }).catch(async () => {
              await router.command('/certificate/sign', { '.id': tplTarget }).catch(async () => {
                await router.command('/certificate/sign', { number: 'mcs-api-cert' }).catch(() => {});
              });
            });
          });
          ({ rows: certs } = await router.command('/certificate/print'));
          let signedCert = certs.find((c) => c.name === 'mcs-api-cert' && isValidCert(c));
          if (!signedCert) {
            // RouterOS CLI script fallback with full `sensitive` policy, run by `.id` (Binary API) and `number` (REST)
            const repairPolicy = 'ftp,read,write,policy,test,sensitive';
            const repairSrc = [
              ':do { /certificate remove [find where name="mcs-api-cert"] } on-error={}',
              ':do { /certificate remove [find where name="mcs-api-tpl"] } on-error={}',
              '/certificate add name="mcs-api-cert" common-name="mycollectivesub-router" key-size=2048 days-valid=1095 key-usage=digital-signature,key-encipherment,tls-server,key-cert-sign,crl-sign digest-algorithm=sha256',
              ':local cIds [/certificate find where name="mcs-api-cert"]',
              ':if ([:len $cIds] > 0) do={ /certificate sign [:pick $cIds 0] }',
              ':do { /certificate set [find where name="mcs-api-cert"] trusted=yes } on-error={}',
              ':do { /ip service set www-ssl certificate="mcs-api-cert" port=443 address="" disabled=no } on-error={}',
            ].join('\n');
            const { rows: existingScripts } = await router.command('/system/script/print').catch(() => ({ rows: [] }));
            const oldRepair = existingScripts.find((s) => s.name === 'an-cert-repair');
            if (oldRepair?.['.id']) {
              await router.command('/system/script/set', { '.id': oldRepair['.id'], source: repairSrc, policy: repairPolicy, 'dont-require-permissions': 'yes' }).catch(() => {});
            } else {
              await router.command('/system/script/add', { name: 'an-cert-repair', source: repairSrc, policy: repairPolicy, 'dont-require-permissions': 'yes' }).catch(() => {});
            }
            const { rows: afterAddScripts } = await router.command('/system/script/print').catch(() => ({ rows: [] }));
            const tempRepair = afterAddScripts.find((s) => s.name === 'an-cert-repair');
            if (tempRepair?.['.id']) {
              await router.command('/system/script/run', { '.id': tempRepair['.id'] }).catch(async () => {
                await router.command('/system/script/run', { number: 'an-cert-repair' }).catch(() => {});
              });
            } else {
              await router.command('/system/script/run', { number: 'an-cert-repair' }).catch(() => {});
            }
            ({ rows: certs } = await router.command('/certificate/print').catch(() => ({ rows: [] })));
            if (tempRepair?.['.id']) {
              await router.command('/system/script/remove', { '.id': tempRepair['.id'] }).catch(() => {});
            }
            signedCert = certs.find((c) => c.name === 'mcs-api-cert' && isValidCert(c));
          }
          if (signedCert?.['.id']) {
            await router.command('/certificate/set', { '.id': signedCert['.id'], trusted: 'yes' }).catch(() => {});
            chosenCert = 'mcs-api-cert';
          }
        } catch {}
      }
    }

    if (!chosenCert) {
      const anyValid = certs.find((c) => isValidCert(c));
      if (anyValid?.name) chosenCert = anyValid.name;
    }

    if (wwwSsl?.['.id']) {
      const sslParams = { '.id': wwwSsl['.id'], port: '443', address: '', disabled: 'no' };
      if (chosenCert) sslParams.certificate = chosenCert;
      await router.command('/ip/service/set', sslParams).catch(async () => {
        await router.command('/ip/service/set', { '.id': wwwSsl['.id'], port: '443', address: '', disabled: 'no' }).catch(() => {});
      });
      await router.command('/ip/service/set', { '.id': wwwSsl['.id'], 'tls-version': 'any' }).catch(() => {});
    }
    logStep('rest_ssl', 'done', chosenCert ? `HTTPS REST API (:443) enabled with certificate "${chosenCert}"` : 'HTTPS REST API (:443) enabled');

    // Step 6: Finish WireGuard Tunnel + Firewall Allow
    logStep('wireguard_up', 'running', `Bringing up WireGuard tunnel to ${vps.public_ip}:${vps.wg_port}...`);
    const { rows: ipAddrs } = await router.command('/ip/address/print');
    for (const addr of ipAddrs.filter((a) => a.interface === 'wg-vps')) {
      if (addr['.id']) await router.command('/ip/address/remove', { '.id': addr['.id'] }).catch(() => {});
    }
    const wgSubnetStr = String(vps.wg_subnet || '10.100.0.0/16');
    const [wgNetPart, wgMaskPart] = wgSubnetStr.split('/');
    const wgPrefixLen = Number(wgMaskPart) >= 16 && Number(wgMaskPart) <= 29 ? Number(wgMaskPart) : 16;

    await router.command('/ip/address/add', {
      address: `${vps.wg_tunnel_ip}/${wgPrefixLen}`,
      interface: 'wg-vps',
      comment: 'MyCollectiveSub VPS Tunnel',
    });

    const { rows: peers } = await router.command('/interface/wireguard/peers/print');
    for (const p of peers.filter((x) => x.interface === 'wg-vps')) {
      if (p['.id']) await router.command('/interface/wireguard/peers/remove', { '.id': p['.id'] }).catch(() => {});
    }
    await router.command('/interface/wireguard/peers/add', {
      interface: 'wg-vps',
      'endpoint-address': vps.public_ip,
      'endpoint-port': String(vps.wg_port || 51820),
      'public-key': vps.wg_public_key,
      'allowed-address': wgSubnetStr,
      'persistent-keepalive': '25s',
      comment: 'MyCollectiveSub VPS Hub',
    });

    const { rows: fwRules } = await router.command('/ip/firewall/filter/print');
    if (!fwRules.some((r) => r.comment === 'MCS Allow WG API')) {
      const firstFwId = fwRules.find((r) => r['.id'])?.['.id'];
      const fwPayload = {
        chain: 'input',
        'in-interface': 'wg-vps',
        protocol: 'tcp',
        'dst-port': '443',
        action: 'accept',
        comment: 'MCS Allow WG API',
      };
      if (firstFwId) fwPayload['place-before'] = firstFwId;
      await router.command('/ip/firewall/filter/add', fwPayload).catch(() => {});
    }
    logStep('wireguard_up', 'done', 'WireGuard cloud tunnel active');

    // Step 7: Apply Quick Ticket HotSpot Preset (if selected) + MAC-Cookie + First-Login Expiry v3
    if (!preserveExisting) {
      logStep('hotspot_preset', 'running', `Applying ${resolvedPreset === SETUP_PRESETS.AFRICAN_NETWORK ? 'African Network' : 'Quick Ticket'} HotSpot preset, DNS & portal...`);
      const [natRes, mangleRes, poolRes, hsRes, hsProfRes, fileRes] = await Promise.all([
        router.command('/ip/firewall/nat/print').catch(() => ({ rows: [] })),
        router.command('/ip/firewall/mangle/print').catch(() => ({ rows: [] })),
        router.command('/ip/pool/print').catch(() => ({ rows: [] })),
        router.command('/ip/hotspot/print').catch(() => ({ rows: [] })),
        router.command('/ip/hotspot/profile/print').catch(() => ({ rows: [] })),
        router.command('/file/print').catch(() => ({ rows: [] })),
      ]);
      const lanAddr = ipAddrs.find((a) => {
        const ip = String(a?.address || '').split('/')[0];
        const iface = String(a?.interface || '').toLowerCase();
        if (!ip || ip.startsWith('10.100.') || iface.startsWith('wg')) return false;
        return iface === 'bridge' || iface.startsWith('bridge') || ip.startsWith('192.168.') || ip.startsWith('10.5.50.');
      });
      const lanIp = lanAddr?.address ? String(lanAddr.address).split('/')[0] : localIp;
      const bridgeName = lanAddr?.interface || hsRes.rows?.[0]?.interface || 'bridge';

      const presetCommands = buildQuickHotspotApiBatch({
        lanIp,
        bridgeName,
        dnsName,
        dnsServers,
        enableTrial: Boolean(enableTrial),
        trialUptime,
        trialReset,
        blockSharing: blockSharing !== false,
        existingServices: services,
        existingFilters: fwRules,
        existingNat: natRes.rows || [],
        existingMangle: mangleRes.rows || [],
        existingPools: poolRes.rows || [],
        existingHsProfiles: hsProfRes.rows || [],
        existingHsServers: hsRes.rows || [],
      });
      for (const cmd of presetCommands) {
        await router.command(cmd.path, cmd.params).catch(() => {});
      }

      const routerFiles = fileRes.rows || [];
      const hasFlash = routerFiles.some((f) => {
        const n = String(f?.name || '').toLowerCase();
        return n === 'flash' || n.startsWith('flash/');
      });
      const portalDir = hasFlash ? 'flash/hotspot' : 'hotspot';
      const portalFiles = generateCleanTicketPortalFiles({
        theme: resolvedPreset === SETUP_PRESETS.AFRICAN_NETWORK
          ? PORTAL_THEMES.AFRICAN_NETWORK
          : PORTAL_THEMES.CLEAN_PIN_USER,
        businessName: safeName,
        showBuyLink: resolvedPreset === SETUP_PRESETS.AFRICAN_NETWORK,
      });
      for (const [relPath, content] of Object.entries(portalFiles)) {
        const targetPath = `${portalDir}/${relPath.replace(/^hotspot\//, '')}`;
        const existingFile = routerFiles.find((f) => f.name === targetPath);
        if (existingFile?.['.id']) {
          await router.command('/file/set', { '.id': existingFile['.id'], contents: content }).catch(() => {});
        } else {
          await router.command('/file/add', { name: targetPath, contents: content }).catch(() => {});
        }
      }
      logStep('hotspot_preset', 'done', 'HotSpot preset, DNS & PIN/User portal installed');
    }

    logStep('expiry_defaults', 'running', 'Applying MAC-cookie reconnect (4w2d) & strict First-Login Expiry v3 to all profiles...');
    const { rows: hsServerProfs } = await router.command('/ip/hotspot/profile/print');
    if (preserveExisting) {
      for (const sp of hsServerProfs) {
        if (!sp['.id']) continue;
        await router.command('/ip/hotspot/profile/set', {
          '.id': sp['.id'],
          'login-by': 'cookie,http-chap,http-pap,mac-cookie',
          'http-cookie-lifetime': '4w2d',
        });
      }
    }

    const { rows: hsUserProfs } = await router.command('/ip/hotspot/user/profile/print');
    for (const up of hsUserProfs) {
      if (!up['.id']) continue;
      const existing = up['on-login'] || '';
      const unrelated = existing.replace(/# AN voucher expiry v\d+[\s\S]*?# End AN voucher expiry v\d+\s*/g, '');
      await router.command('/ip/hotspot/user/profile/set', {
        '.id': up['.id'],
        'on-login': FIRST_LOGIN_SCRIPT + '\n' + unrelated,
        'add-mac-cookie': 'yes',
        'mac-cookie-timeout': '4w2d',
        'keepalive-timeout': '2m',
      });
    }

    const { rows: sysScripts } = await router.command('/system/script/print');
    const existingSweep = sysScripts.find((s) => s.name === EXPIRY_SCRIPT_NAME);
    if (existingSweep?.['.id']) {
      await router.command('/system/script/set', { '.id': existingSweep['.id'], source: EXPIRY_SWEEP_SCRIPT, policy: 'read,write,test' });
    } else {
      await router.command('/system/script/add', { name: EXPIRY_SCRIPT_NAME, source: EXPIRY_SWEEP_SCRIPT, policy: 'read,write,test' });
    }

    const { rows: sysScheds } = await router.command('/system/scheduler/print');
    const existingSched = sysScheds.find((s) => s.name === EXPIRY_SCRIPT_NAME);
    const schedPayload = {
      'start-time': 'startup',
      interval: '10s',
      'on-event': `/system script run ${EXPIRY_SCRIPT_NAME}`,
      policy: 'read,write,test',
      disabled: 'no',
    };
    if (existingSched?.['.id']) {
      await router.command('/system/scheduler/set', { '.id': existingSched['.id'], ...schedPayload });
    } else {
      await router.command('/system/scheduler/add', { name: EXPIRY_SCRIPT_NAME, ...schedPayload });
    }

    // Install 60s self-healing VPS failover watchdog so replacing an expired VPS auto-reconnects this router
    if (pollingSecret) {
      const hubGw = wgNetPart.replace(/\.\d+$/, '.1');
      const syncUrl = `${cleanCloud}/api/onboarding/vps-sync`;
      const heartbeatUrl = `${cleanCloud}/api/mikrotik/heartbeat?secret=${encodeURIComponent(pollingSecret)}&preserve_ip=1`;
      const sec = pollingSecret;
      const watchdogSource = `:if (([:len [/interface wireguard peers find where interface="wg-vps"]] = 0) || ([/ping ${hubGw} count=2] = 0)) do={ :do { /interface wireguard disable [find where name="wg-vps"]; :delay 2s; /interface wireguard enable [find where name="wg-vps"] } on-error={}; :do { :local wgK [/interface wireguard get [:pick [/interface wireguard find where name="wg-vps"] 0] public-key]; /tool fetch url="${syncUrl}" http-method=post http-header-field="Content-Type: application/json" http-data=("{\\"secret\\":\\"${sec}\\",\\"wg_public_key\\":\\"" . $wgK . "\\"}") mode=https check-certificate=no keep-result=no } on-error={}; :do { /tool fetch url="${syncUrl}?secret=${sec}" dst-path="mcs-vps-sync.rsc" mode=https check-certificate=no; :delay 1s; /import mcs-vps-sync.rsc; :do { /file remove "mcs-vps-sync.rsc" } on-error={} } on-error={} } else={ :do { /tool fetch url="${heartbeatUrl}" mode=https check-certificate=no keep-result=no } on-error={} }`;
      const existingWd = sysScripts.find((s) => s.name === 'an-watchdog-script');
      const wdPolicy = 'ftp,read,write,policy,test,sensitive';
      if (existingWd?.['.id']) {
        await router.command('/system/script/set', { '.id': existingWd['.id'], source: watchdogSource, policy: wdPolicy }).catch(() => {});
      } else {
        await router.command('/system/script/add', { name: 'an-watchdog-script', source: watchdogSource, policy: wdPolicy }).catch(() => {});
      }
      const existingWdSched = sysScheds.find((s) => s.name === 'an-power-watchdog');
      const wdSchedPayload = { 'start-time': 'startup', interval: '60s', 'on-event': '/system script run an-watchdog-script', policy: wdPolicy, disabled: 'no' };
      if (existingWdSched?.['.id']) {
        await router.command('/system/scheduler/set', { '.id': existingWdSched['.id'], ...wdSchedPayload }).catch(() => {});
      } else {
        await router.command('/system/scheduler/add', { name: 'an-power-watchdog', ...wdSchedPayload }).catch(() => {});
      }
    }
    logStep('expiry_defaults', 'done', `MAC-cookie, First-Login Expiry v3 (${hsUserProfs.length} profiles, 10s sweep) & VPS Failover Watchdog installed`);

    // Step 8: Verify Cloud Tunnel (and optionally run full Auto-Setup only for brand-new unconfigured Super Admin routers)
    logStep('cloud_sync', 'running', (alreadyConfigured || isOperator)
      ? 'Waiting for WireGuard handshake & testing live cloud tunnel...'
      : 'Waiting for tunnel handshake & running full cloud auto-setup...');
    let autoSetupOk = false;
    try {
      if (alreadyConfigured || isOperator) {
        const retryDelays = [3500, 4000, 5000];
        for (let attempt = 0; attempt < retryDelays.length; attempt++) {
          await new Promise((r) => setTimeout(r, retryDelays[attempt]));
          const testRes = await fetch(`${testUrl}?router_id=${encodeURIComponent(savedRouter.id)}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(15000),
          }).catch(() => null);
          const testData = testRes ? await testRes.json().catch(() => ({})) : {};
          if (testRes?.ok && Boolean(testData.connected)) {
            autoSetupOk = true;
            break;
          }
        }
      } else {
        await new Promise((r) => setTimeout(r, 4000));
        const setupRes = await fetch(`${cleanCloud}/api/mikrotik/auto-setup`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ router_id: savedRouter.id }),
          signal: AbortSignal.timeout(45000),
        });
        autoSetupOk = setupRes.ok;
      }
    } catch {}
    logStep(
      'cloud_sync',
      'done',
      autoSetupOk
        ? (alreadyConfigured
            ? 'Cloud tunnel online! Existing Hotspot preserved — ready to generate & sell vouchers immediately.'
            : 'Cloud tunnel verified & full Hotspot + branded portal synced!')
        : 'Configured on router — waiting for router internet / WireGuard handshake'
    );

    const finalRouter = savedRouter
      ? {
          ...savedRouter,
          status: autoSetupOk ? 'online' : (savedRouter.status || 'offline'),
          onboarding_status: autoSetupOk ? 'active' : (savedRouter.onboarding_status || 'pending_apply'),
        }
      : savedRouter;

    return {
      success: true,
      router: finalRouter,
      vps,
      autoSetupOk,
      reconnected: Boolean(cloudData.reconnected),
    };
  } finally {
    router.close();
  }
}
