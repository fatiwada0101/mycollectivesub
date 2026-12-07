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

export const LOCAL_BRIDGE_URL = 'http://127.0.0.1:4782';

export function isPrivateLanIpv4(host) {
  const clean = String(host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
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

export function getCapacitorMikroTikPlugin() {
  return globalThis?.Capacitor?.Plugins?.MikroTikLocal || null;
}

export function isNativeMobileApp() {
  try {
    if (getCapacitorMikroTikPlugin()) return true;
    if (typeof globalThis?.Capacitor?.isNativePlatform === 'function') {
      return Boolean(globalThis.Capacitor.isNativePlatform());
    }
  } catch {}
  return false;
}

/**
 * Detects how the Operator Dashboard can push configuration directly over local MikroTik Wi-Fi:
 *  1. Android Capacitor Native Plugin (`MikroTikLocal`: auto-detects Wi-Fi gateway IP & ports 8728/443/80/8729)
 *  2. Local Laptop/PC Wi-Fi Bridge (`http://127.0.0.1:4782`)
 */
export async function detectLocalWifiTransport({ bridgeUrl = LOCAL_BRIDGE_URL, timeoutMs = 1500 } = {}) {
  const nativePlugin = getCapacitorMikroTikPlugin();
  if (nativePlugin) {
    let wifiInfo = {
      wifiConnected: true,
      gatewayIp: '192.168.88.1',
      detectedGateway: false,
      localIp: '',
      reachablePorts: [],
    };
    if (typeof nativePlugin.getWifiInfo === 'function') {
      try {
        const raw = await nativePlugin.getWifiInfo();
        if (raw && typeof raw === 'object') {
          wifiInfo = {
            wifiConnected: Boolean(raw.wifiConnected),
            gatewayIp: isPrivateLanIpv4(raw.gatewayIp) ? raw.gatewayIp : '192.168.88.1',
            detectedGateway: Boolean(raw.detectedGateway),
            localIp: String(raw.localIp || ''),
            reachablePorts: Array.isArray(raw.reachablePorts) ? raw.reachablePorts : [],
          };
        }
      } catch {}
    }

    return {
      available: true,
      isNativeApp: true,
      transport: 'capacitor_android',
      wifiConnected: wifiInfo.wifiConnected,
      gatewayIp: wifiInfo.gatewayIp,
      detectedGateway: wifiInfo.detectedGateway,
      localIp: wifiInfo.localIp,
      reachablePorts: wifiInfo.reachablePorts,
      label: wifiInfo.wifiConnected
        ? `Wi-Fi Ready (${wifiInfo.gatewayIp})`
        : 'Connect phone to MikroTik Wi-Fi',
      bridgeUrl: null,
    };
  }

  const nativeShell = isNativeMobileApp();
  if (nativeShell) {
    return {
      available: false,
      isNativeApp: true,
      transport: 'none',
      wifiConnected: false,
      gatewayIp: '192.168.88.1',
      detectedGateway: false,
      localIp: '',
      reachablePorts: [],
      label: 'Update Android APK to enable Direct Wi-Fi',
      bridgeUrl: null,
    };
  }

  try {
    const res = await fetch(`${bridgeUrl}/api/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) {
      return {
        available: true,
        isNativeApp: false,
        transport: 'local_bridge',
        wifiConnected: true,
        gatewayIp: '192.168.88.1',
        detectedGateway: false,
        localIp: '',
        reachablePorts: [],
        label: `PC Wi-Fi Bridge Ready`,
        bridgeUrl,
        version: data.version || '2.0',
      };
    }
  } catch {}

  return {
    available: false,
    isNativeApp: false,
    transport: 'none',
    wifiConnected: false,
    gatewayIp: '192.168.88.1',
    detectedGateway: false,
    localIp: '',
    reachablePorts: [],
    label: 'Not detected on this browser',
    bridgeUrl,
  };
}

/**
 * Probes a MikroTik router reachable on the current Wi-Fi/LAN (auto-trying 8728 -> 443 -> 80 -> 8729)
 * and returns its board model, RouterOS version, identity, and hotspot servers.
 */
export async function probeRouterOverWifi({
  localIp = '192.168.88.1',
  localUsername = 'admin',
  localPassword = '',
  bridgeUrl = LOCAL_BRIDGE_URL,
} = {}) {
  const cleanHost = String(localIp || '192.168.88.1').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!isPrivateLanIpv4(cleanHost)) {
    throw new Error('Enter a local MikroTik Wi-Fi IP such as 192.168.88.1.');
  }

  const nativePlugin = getCapacitorMikroTikPlugin();
  if (nativePlugin) {
    const res = await nativePlugin.executeBatch({
      host: cleanHost,
      port: 0,
      username: localUsername || 'admin',
      password: localPassword || '',
      commands: [
        { path: '/system/resource/print' },
        { path: '/system/identity/print', ignoreError: true },
        { path: '/ip/hotspot/print', ignoreError: true },
      ],
    });
    const resource = res?.results?.[0]?.[0] || {};
    const identity = res?.results?.[1]?.[0]?.name || resource['board-name'] || 'MikroTik';
    const hotspotServers = (res?.results?.[2] || []).map((h) => h.name).filter(Boolean);
    const version = String(resource.version || '');
    const [major, minor] = version.split('.').map(Number);
    return {
      success: true,
      host: cleanHost,
      transport: res?.transport || 'android-api:8728',
      model: resource['board-name'] || 'MikroTik',
      version: version || 'unknown',
      identity,
      uptime: resource.uptime || '',
      cpu_load: resource['cpu-load'] ? `${resource['cpu-load']}%` : null,
      hotspot_servers: hotspotServers,
      ros_supported: Boolean(major > 7 || (major === 7 && minor >= 12)),
    };
  }

  const response = await fetch(`${bridgeUrl}/api/probe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      localIp: cleanHost,
      localUsername: localUsername || 'admin',
      localPassword: localPassword || '',
    }),
    signal: AbortSignal.timeout(15000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.success) {
    throw new Error(payload.error || 'Could not reach MikroTik router on local Wi-Fi.');
  }
  return payload;
}

function isValidRouterCert(c) {
  if (!c || c.expired === 'true' || c.expired === true || c.invalid === 'true' || c.invalid === true) return false;
  const pk = String(c['private-key'] ?? '').toLowerCase();
  if (pk === 'false' || pk === 'no') return false;
  if (pk === 'true' || pk === 'yes' || String(c.flags || '').includes('K')) return true;
  // Fallback if a RouterOS build omits `private-key`: require actual signed X.509 metadata (never an unsigned template)
  return Boolean(c.fingerprint || c.issuer);
}

const CERT_REPAIR_SCRIPT_NAME = 'an-cert-repair';
// Idempotent: creates & self-signs mcs-api-cert in place (using single item ID via :pick) when missing, then binds www-ssl.
const CERT_REPAIR_SCRIPT_SOURCE = [
  ':if ([:len [/certificate find where name="mcs-api-cert" private-key=yes !expired]] = 0) do={',
  '  :do { /certificate remove [find where name="mcs-api-cert"] } on-error={}',
  '  :do { /certificate remove [find where name="mcs-api-tpl"] } on-error={}',
  '  :do {',
  '    /certificate add name="mcs-api-cert" common-name="mycollectivesub-router" key-size=2048 days-valid=1095 key-usage=digital-signature,key-encipherment,tls-server,key-cert-sign,crl-sign digest-algorithm=sha256',
  '    :local cIds [/certificate find where name="mcs-api-cert"]',
  '    :if ([:len $cIds] > 0) do={ /certificate sign [:pick $cIds 0] }',
  '  } on-error={}',
  '  :do { /certificate set [find where name="mcs-api-cert"] trusted=yes } on-error={}',
  '}',
  ':if ([:len [/certificate find where name="mcs-api-cert" private-key=yes !expired]] > 0) do={',
  '  :do { /ip service set www-ssl certificate="mcs-api-cert" port=443 address="" disabled=no } on-error={}',
  '}',
].join('\n');
const HTTPS_REPAIR_POLICY = 'ftp,read,write,policy,test,sensitive';
const HTTPS_REPAIR_SCHEDULER_NAME = 'an-https-repair';

/**
 * Ensures the router has a valid self-signed HTTPS certificate (`mcs-api-cert`) before
 * binding `www-ssl`. Creates `mcs-api-cert` in place (avoiding the RouterOS API `name=`
 * trap on `/certificate/sign`), tries Binary API (`number`/`numbers`/`.id`) + REST forms,
 * and falls back to a `sensitive`-policy RouterOS CLI script invoked by `.id` AND `number`.
 */
async function ensureRouterHttpsCertificate(nativePlugin, {
  host,
  port,
  username,
  password,
  certs = [],
  wwwSsl = null,
  sysScripts = [],
}) {
  const curCertName = wwwSsl?.certificate && wwwSsl.certificate !== 'none' ? wwwSsl.certificate : '';
  if (curCertName && isValidRouterCert(certs.find((c) => c.name === curCertName))) {
    return { chosenCert: curCertName, hadValidCert: true };
  }
  const existingMcs = certs.find((c) => c.name === 'mcs-api-cert');
  if (isValidRouterCert(existingMcs)) {
    return { chosenCert: 'mcs-api-cert', hadValidCert: true };
  }
  const anyValid = certs.find((c) => isValidRouterCert(c));
  if (anyValid?.name) {
    return { chosenCert: anyValid.name, hadValidCert: true };
  }

  // Zero valid certs on router (factory-reset / brand-new): create mcs-api-cert template in place & read its .id
  const prepCmds = [];
  for (const stale of certs.filter((c) => c.name === 'mcs-api-cert' || c.name === 'mcs-api-tpl')) {
    if (stale['.id']) {
      prepCmds.push({ path: '/certificate/remove', params: { '.id': stale['.id'] }, ignoreError: true });
    }
  }
  prepCmds.push(
    {
      path: '/certificate/add',
      params: {
        name: 'mcs-api-cert',
        'common-name': 'mycollectivesub-router',
        'key-size': '2048',
        'days-valid': '1095',
        'key-usage': 'digital-signature,key-encipherment,tls-server,key-cert-sign,crl-sign',
        'digest-algorithm': 'sha256',
      },
      ignoreError: true,
    },
    {
      path: '/certificate/add',
      params: {
        name: 'mcs-api-cert',
        'common-name': 'mycollectivesub-router',
        'key-size': '2048',
        'days-valid': '1095',
        'key-usage': 'digital-signature,key-encipherment,tls-server,key-cert-sign,crl-sign',
      },
      ignoreError: true,
    },
    { path: '/certificate/print', ignoreError: true }
  );

  let certRows = [];
  try {
    const prepRes = await nativePlugin.executeBatch({ host, port, username, password, commands: prepCmds });
    certRows = prepRes?.results?.[prepRes.results.length - 1] || [];
  } catch {}

  const tpl = certRows.find((c) => c.name === 'mcs-api-cert');
  const tplTarget = tpl?.['.id'] || 'mcs-api-cert';

  // Sign IN PLACE via `number` (verified on RouterOS 7.19 Binary API 8728 & REST; key-cert-sign allows self-signing)
  let signedRows = [];
  try {
    const signRes = await nativePlugin.executeBatch({
      host,
      port,
      username,
      password,
      commands: [
        { path: '/certificate/sign', params: { number: tplTarget }, ignoreError: true },
        { path: '/certificate/print', ignoreError: true },
      ],
    });
    signedRows = signRes?.results?.[signRes.results.length - 1] || [];
    if (!signedRows.some((c) => c.name === 'mcs-api-cert' && isValidRouterCert(c))) {
      const retrySign = await nativePlugin.executeBatch({
        host,
        port,
        username,
        password,
        commands: [
          { path: '/certificate/sign', params: { '.id': tplTarget }, ignoreError: true },
          { path: '/certificate/sign', params: { number: 'mcs-api-cert' }, ignoreError: true },
          { path: '/certificate/print', ignoreError: true },
        ],
      });
      signedRows = retrySign?.results?.[retrySign.results.length - 1] || signedRows;
    }
  } catch {}

  // Key generation can finish a few seconds after the sign call returns — poll before giving up
  for (let i = 0; i < 5 && !signedRows.some((c) => c.name === 'mcs-api-cert' && isValidRouterCert(c)); i++) {
    await new Promise((r) => setTimeout(r, 2500));
    try {
      const poll = await nativePlugin.executeBatch({
        host, port, username, password,
        commands: [{ path: '/certificate/print', ignoreError: true }],
      });
      signedRows = poll?.results?.[0] || [];
    } catch {}
  }

  const signedMcs = signedRows.find((c) => c.name === 'mcs-api-cert' && isValidRouterCert(c));
  if (signedMcs?.name) {
    return { chosenCert: 'mcs-api-cert', hadValidCert: false, certId: signedMcs['.id'] || '' };
  }
  const signedAny = signedRows.find((c) => isValidRouterCert(c));
  if (signedAny?.name) {
    return { chosenCert: signedAny.name, hadValidCert: false, certId: signedAny['.id'] || '' };
  }

  // Fallback: execute RouterOS CLI script (`an-cert-repair`) with `sensitive` policy, invoked by `.id` (Binary API) AND `number` (REST)
  try {
    const existingRepair = sysScripts.find((s) => s.name === CERT_REPAIR_SCRIPT_NAME);
    const addRes = await nativePlugin.executeBatch({
      host,
      port,
      username,
      password,
      commands: [
        existingRepair?.['.id']
          ? {
              path: '/system/script/set',
              params: {
                '.id': existingRepair['.id'],
                source: CERT_REPAIR_SCRIPT_SOURCE,
                policy: HTTPS_REPAIR_POLICY,
                'dont-require-permissions': 'yes',
              },
              ignoreError: true,
            }
          : {
              path: '/system/script/add',
              params: {
                name: CERT_REPAIR_SCRIPT_NAME,
                source: CERT_REPAIR_SCRIPT_SOURCE,
                policy: HTTPS_REPAIR_POLICY,
                'dont-require-permissions': 'yes',
              },
              ignoreError: true,
            },
        { path: '/system/script/print', ignoreError: true },
      ],
    });
    const scriptsAfterAdd = addRes?.results?.[1] || [];
    const createdScript = scriptsAfterAdd.find((s) => s.name === CERT_REPAIR_SCRIPT_NAME);
    const scriptId = createdScript?.['.id'] || existingRepair?.['.id'] || '';

    const runCmds = [];
    if (scriptId) {
      runCmds.push({ path: '/system/script/run', params: { '.id': scriptId }, ignoreError: true });
    }
    runCmds.push(
      { path: '/system/script/run', params: { number: CERT_REPAIR_SCRIPT_NAME }, ignoreError: true },
      { path: '/certificate/print', ignoreError: true }
    );
    const repairRes = await nativePlugin.executeBatch({ host, port, username, password, commands: runCmds });
    let postCerts = repairRes?.results?.[repairRes.results.length - 1] || [];
    for (let i = 0; i < 3 && !postCerts.some((c) => c.name === 'mcs-api-cert' && isValidRouterCert(c)); i++) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const poll = await nativePlugin.executeBatch({
          host, port, username, password,
          commands: [{ path: '/certificate/print', ignoreError: true }],
        });
        postCerts = poll?.results?.[0] || [];
      } catch {}
    }

    if (scriptId) {
      await nativePlugin
        .executeBatch({
          host,
          port,
          username,
          password,
          commands: [{ path: '/system/script/remove', params: { '.id': scriptId }, ignoreError: true }],
        })
        .catch(() => {});
    }
    const cliMcs = postCerts.find((c) => c.name === 'mcs-api-cert' && isValidRouterCert(c));
    if (cliMcs?.name) {
      return { chosenCert: 'mcs-api-cert', hadValidCert: false, certId: cliMcs['.id'] || '' };
    }
    const cliAny = postCerts.find((c) => isValidRouterCert(c));
    if (cliAny?.name) {
      return { chosenCert: cliAny.name, hadValidCert: false, certId: cliAny['.id'] || '' };
    }
  } catch {}

  return { chosenCert: '', hadValidCert: false, certId: '' };
}

/**
 * Connects a MikroTik router (already configured or brand new) to the Cloud VPS automatically over local Wi-Fi
 * so the operator can start generating vouchers immediately.
 */
export async function applyOperatorConfigOverWifi({
  localIp = '192.168.88.1',
  localUsername = 'admin',
  localPassword = '',
  routerName = '',
  routerId = null,
  locationId = null,
  dnsName = 'hotspot.mycollectivesub.net',
  dnsServers = '1.1.1.1,8.8.8.8',
  setupPreset = '',
  enableTrial = false,
  trialUptime = '30m',
  trialReset = '1d',
  blockSharing = true,
  alreadyConfigured = true,
  cloudUrl,
  authToken,
  bridgeUrl = LOCAL_BRIDGE_URL,
  onStep = () => {},
} = {}) {
  const cleanHost = String(localIp || '192.168.88.1').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const cleanCloud = String(cloudUrl || (typeof window !== 'undefined' ? window.location.origin : '')).trim().replace(/\/+$/, '');
  const resolvedPreset = ['existing', 'quick_ticket', 'african_network'].includes(setupPreset)
    ? setupPreset
    : (alreadyConfigured === false ? SETUP_PRESETS.QUICK_TICKET : SETUP_PRESETS.EXISTING);
  const preserveExisting = resolvedPreset === SETUP_PRESETS.EXISTING;
  if (!isPrivateLanIpv4(cleanHost)) {
    throw new Error('Enter a local MikroTik Wi-Fi IP such as 192.168.88.1.');
  }
  if (!authToken) {
    throw new Error('Sign in to your operator account first.');
  }

  const nativePlugin = getCapacitorMikroTikPlugin();
  if (!nativePlugin) {
    onStep({ step: 'connect', status: 'running', detail: `Connecting to ${cleanHost} via Wi-Fi Bridge...` });
    const response = await fetch(`${bridgeUrl}/api/operator/onboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localIp: cleanHost,
        localUsername: localUsername || 'admin',
        localPassword: localPassword || '',
        routerName: String(routerName || '').trim(),
        routerId: routerId || null,
        locationId: locationId || null,
        dnsName: dnsName || 'hotspot.mycollectivesub.net',
        dnsServers: dnsServers || '1.1.1.1,8.8.8.8',
        setupPreset: resolvedPreset,
        enableTrial: Boolean(enableTrial),
        trialUptime: trialUptime || '30m',
        trialReset: trialReset || '1d',
        blockSharing: blockSharing !== false,
        alreadyConfigured: preserveExisting,
        cloudUrl: cleanCloud,
        authToken,
      }),
      signal: AbortSignal.timeout(90000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.success) {
      throw new Error(payload.error || 'Automatic Wi-Fi configuration failed.');
    }
    for (const s of payload.steps || []) onStep(s);
    return payload;
  }

  // Native Android Capacitor direct local Wi-Fi flow (auto-tries 8728 -> 443 -> 80 -> 8729)
  const steps = [];
  const pushStep = (step, status, detail) => {
    const ev = { step, status, detail, timestamp: new Date().toISOString() };
    steps.push(ev);
    onStep(ev);
  };

  pushStep('connect', 'running', `Connecting to ${cleanHost} over Wi-Fi...`);
  const probe = await nativePlugin.executeBatch({
    host: cleanHost,
    port: 0,
    username: localUsername || 'admin',
    password: localPassword || '',
    commands: [
      { path: '/system/resource/print' },
      { path: '/system/identity/print', ignoreError: true },
      { path: '/system/clock/set', params: { 'time-zone-name': 'Africa/Lagos' }, ignoreError: true },
      { path: '/ip/cloud/set', params: { 'ddns-enabled': 'yes', 'update-time': 'yes' }, ignoreError: true },
      { path: '/system/ntp/client/set', params: { enabled: 'yes', servers: '216.239.35.0,1.1.1.1' }, ignoreError: true },
      { path: '/interface/wireguard/print' },
      { path: '/system/routerboard/print', ignoreError: true },
    ],
  });
  const resource = probe?.results?.[0]?.[0] || {};
  const hardwareSerial = String(probe?.results?.[6]?.[0]?.['serial-number'] || '').trim().toUpperCase();
  const existingIdentity = probe?.results?.[1]?.[0]?.name || '';
  const version = String(resource.version || '');
  const [major, minor] = version.split('.').map(Number);
  if (!major || major < 7 || (major === 7 && minor < 12)) {
    throw new Error(`RouterOS ${version || 'unknown'} detected. RouterOS 7.12+ is required.`);
  }
  const safeName = String(routerName || existingIdentity || resource['board-name'] || 'My-MikroTik').trim();
  const detectedPort = probe?.transport ? Number(String(probe.transport).split(':')[1]) || 0 : 0;
  pushStep('connect', 'done', `Connected to ${resource['board-name'] || 'MikroTik'} (v${version})`);

  pushStep('wireguard_key', 'running', 'Preparing Cloud VPS WireGuard tunnel (wg-vps)...');
  const wgRows = probe?.results?.[5] || [];
  let wgPubKey = wgRows.find((w) => w.name === 'wg-vps')?.['public-key'];
  if (!wgPubKey) {
    const usedPorts = new Set(wgRows.map((w) => Number(w['listen-port'])).filter(Number.isInteger));
    let listenPort = 13231;
    while (usedPorts.has(listenPort)) listenPort += 1;
    const wgSetupCommands = [];
    if (routerName && !preserveExisting) {
      wgSetupCommands.push({ path: '/system/identity/set', params: { name: safeName }, ignoreError: true });
    }
    wgSetupCommands.push(
      { path: '/interface/wireguard/add', params: { name: 'wg-vps', 'listen-port': String(listenPort), mtu: '1420' } },
      { path: '/interface/wireguard/print' }
    );
    const createdWg = await nativePlugin.executeBatch({
      host: cleanHost,
      port: detectedPort,
      username: localUsername || 'admin',
      password: localPassword || '',
      commands: wgSetupCommands,
    });
    const lastRows = createdWg?.results?.[createdWg.results.length - 1] || [];
    wgPubKey = lastRows.find((w) => w.name === 'wg-vps')?.['public-key'];
  }
  if (!wgPubKey) throw new Error('Could not read WireGuard public key from router.');
  pushStep('wireguard_key', 'done', 'WireGuard tunnel interface ready');

  pushStep('vps_register', 'running', 'Linking router to Cloud VPS...');
  const cloudRes = await fetch(`${cleanCloud}/api/operators/routers/onboard`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
    body: JSON.stringify({
      mode: 'local_connector',
      ...(routerId ? { router_id: routerId } : {}),
      router_name: safeName,
      identity: existingIdentity || safeName,
      location_id: locationId || null,
      dns_name: dnsName || 'hotspot.mycollectivesub.net',
      dns_servers: dnsServers || '1.1.1.1,8.8.8.8',
      setup_preset: resolvedPreset,
      preserve_existing: preserveExisting,
      wg_public_key: wgPubKey,
      ...(hardwareSerial ? { hardware_serial: hardwareSerial } : {}),
    }),
  });
  const cloudData = await cloudRes.json().catch(() => ({}));
  if (!cloudRes.ok || !cloudData.success) {
    throw new Error(cloudData.error || `Cloud registration failed (HTTP ${cloudRes.status})`);
  }
  const { vps, credentials, router: savedRouter } = cloudData;
  const pollingSecret = cloudData.polling_secret || savedRouter?.polling_secret || '';
  pushStep('vps_register', 'done', `Cloud VPS slot assigned (${vps.wg_tunnel_ip})`);

  pushStep(
    'apply',
    'running',
    preserveExisting
      ? 'Applying Cloud VPS link, HTTPS API & voucher expiry...'
      : 'Applying HotSpot preset, DNS, portal design & Cloud VPS link...'
  );
  const stateCommands = [
    { path: '/ip/hotspot/profile/print', ignoreError: true },
    { path: '/ip/hotspot/user/profile/print', ignoreError: true },
    { path: '/user/print', ignoreError: true },
    { path: '/certificate/print', ignoreError: true },
    { path: '/ip/service/print', ignoreError: true },
    { path: '/ip/address/print', ignoreError: true },
    { path: '/interface/wireguard/peers/print', ignoreError: true },
    { path: '/ip/firewall/filter/print', ignoreError: true },
    { path: '/system/script/print', ignoreError: true },
    { path: '/system/scheduler/print', ignoreError: true },
  ];
  if (!preserveExisting) {
    stateCommands.push(
      { path: '/ip/firewall/nat/print', ignoreError: true },
      { path: '/ip/pool/print', ignoreError: true },
      { path: '/ip/hotspot/print', ignoreError: true },
      { path: '/file/print', ignoreError: true },
      { path: '/ip/firewall/mangle/print', ignoreError: true }
    );
  }
  const state = await nativePlugin.executeBatch({
    host: cleanHost,
    port: detectedPort,
    username: localUsername || 'admin',
    password: localPassword || '',
    commands: stateCommands,
  });

  const [
    hsServerProfs = [],
    hsUserProfs = [],
    existingUsers = [],
    certs = [],
    services = [],
    ipAddrs = [],
    wgPeers = [],
    fwRules = [],
    sysScripts = [],
    sysScheds = [],
    natRules = [],
    ipPools = [],
    hsServers = [],
    routerFiles = [],
    mangleRules = [],
  ] = state?.results || [];

  const wgSubnetStr = String(vps.wg_subnet || '10.100.0.0/16');
  const [wgNetPart, wgMaskPart] = wgSubnetStr.split('/');
  const wgPrefixLen = Number(wgMaskPart) >= 16 && Number(wgMaskPart) <= 29 ? Number(wgMaskPart) : 16;
  const hubGw = wgNetPart.replace(/\.\d+$/, '.1');

  const wwwSsl = services.find((s) => s.name === 'www-ssl');
  const certResult = await ensureRouterHttpsCertificate(nativePlugin, {
    host: cleanHost,
    port: detectedPort,
    username: localUsername || 'admin',
    password: localPassword || '',
    certs,
    wwwSsl,
    sysScripts,
  });
  const chosenCert = certResult.chosenCert;

  const applyCommands = [];

  const existingApiUser = existingUsers.find((u) => u.name === credentials.username);
  if (existingApiUser?.['.id']) {
    applyCommands.push({ path: '/user/set', params: { '.id': existingApiUser['.id'], password: credentials.password, group: 'full' } });
  } else {
    applyCommands.push({ path: '/user/add', params: { name: credentials.username, password: credentials.password, group: 'full', comment: 'MyCollectiveSub Cloud API' } });
  }

  for (const addr of ipAddrs.filter((a) => a.interface === 'wg-vps')) {
    if (addr['.id']) applyCommands.push({ path: '/ip/address/remove', params: { '.id': addr['.id'] }, ignoreError: true });
  }
  applyCommands.push({
    path: '/ip/address/add',
    params: { address: `${vps.wg_tunnel_ip}/${wgPrefixLen}`, interface: 'wg-vps', comment: 'MyCollectiveSub VPS Tunnel' },
  });

  for (const p of wgPeers.filter((x) => x.interface === 'wg-vps')) {
    if (p['.id']) applyCommands.push({ path: '/interface/wireguard/peers/remove', params: { '.id': p['.id'] }, ignoreError: true });
  }
  applyCommands.push({
    path: '/interface/wireguard/peers/add',
    params: {
      interface: 'wg-vps',
      'endpoint-address': vps.public_ip,
      'endpoint-port': String(vps.wg_port || 51820),
      'public-key': vps.wg_public_key,
      'allowed-address': wgSubnetStr,
      'persistent-keepalive': '25s',
      comment: 'MyCollectiveSub VPS Hub',
    },
  });

  if (!fwRules.some((r) => r.comment === 'MCS Allow WG API')) {
    const firstFwId = fwRules.find((r) => r['.id'])?.['.id'];
    const fwParams = { chain: 'input', 'in-interface': 'wg-vps', protocol: 'tcp', 'dst-port': '443', action: 'accept', comment: 'MCS Allow WG API' };
    if (firstFwId) fwParams['place-before'] = firstFwId;
    applyCommands.push({ path: '/ip/firewall/filter/add', params: fwParams, ignoreError: true });
  }

  // Self-healing HTTPS: a router-side scheduler (full sensitive policy) re-creates mcs-api-cert & rebinds www-ssl if ever missing
  const existingRepairScript = sysScripts.find((s) => s.name === HTTPS_REPAIR_SCHEDULER_NAME);
  const repairPolicy = HTTPS_REPAIR_POLICY;
  if (existingRepairScript?.['.id']) {
    applyCommands.push({ path: '/system/script/set', params: { '.id': existingRepairScript['.id'], source: CERT_REPAIR_SCRIPT_SOURCE, policy: repairPolicy, 'dont-require-permissions': 'yes' }, ignoreError: true });
  } else {
    applyCommands.push({ path: '/system/script/add', params: { name: HTTPS_REPAIR_SCHEDULER_NAME, source: CERT_REPAIR_SCRIPT_SOURCE, policy: repairPolicy, 'dont-require-permissions': 'yes' }, ignoreError: true });
  }
  const repairSchedParams = { 'start-time': 'startup', interval: '1m', 'on-event': `/system script run ${HTTPS_REPAIR_SCHEDULER_NAME}`, policy: repairPolicy, disabled: 'no' };
  const existingRepairSched = sysScheds.find((s) => s.name === HTTPS_REPAIR_SCHEDULER_NAME);
  if (existingRepairSched?.['.id']) {
    applyCommands.push({ path: '/system/scheduler/set', params: { '.id': existingRepairSched['.id'], ...repairSchedParams }, ignoreError: true });
  } else {
    applyCommands.push({ path: '/system/scheduler/add', params: { name: HTTPS_REPAIR_SCHEDULER_NAME, ...repairSchedParams }, ignoreError: true });
  }

  // Bind verified HTTPS cert & enable www-ssl (:443) AFTER WireGuard & firewall so SSL quirks never block the tunnel
  if (certResult.certId) {
    applyCommands.push({
      path: '/certificate/set',
      params: { '.id': certResult.certId, trusted: 'yes' },
      ignoreError: true,
    });
  }
  if (wwwSsl?.['.id']) {
    const sslParams = { '.id': wwwSsl['.id'], port: '443', address: '', disabled: 'no' };
    if (chosenCert) sslParams.certificate = chosenCert;
    applyCommands.push({
      path: '/ip/service/set',
      params: sslParams,
      ignoreError: !certResult.hadValidCert,
    });
    applyCommands.push({
      path: '/ip/service/set',
      params: { '.id': wwwSsl['.id'], 'tls-version': 'any' },
      ignoreError: true,
    });
  }

  const existingSweep = sysScripts.find((s) => s.name === EXPIRY_SCRIPT_NAME);
  if (existingSweep?.['.id']) {
    applyCommands.push({ path: '/system/script/set', params: { '.id': existingSweep['.id'], source: EXPIRY_SWEEP_SCRIPT, policy: 'read,write,test' }, ignoreError: true });
  } else {
    applyCommands.push({ path: '/system/script/add', params: { name: EXPIRY_SCRIPT_NAME, source: EXPIRY_SWEEP_SCRIPT, policy: 'read,write,test' }, ignoreError: true });
  }
  const existingExpSched = sysScheds.find((s) => s.name === EXPIRY_SCRIPT_NAME);
  const expSchedParams = { 'start-time': 'startup', interval: '10s', 'on-event': `/system script run ${EXPIRY_SCRIPT_NAME}`, policy: 'read,write,test', disabled: 'no' };
  if (existingExpSched?.['.id']) {
    applyCommands.push({ path: '/system/scheduler/set', params: { '.id': existingExpSched['.id'], ...expSchedParams }, ignoreError: true });
  } else {
    applyCommands.push({ path: '/system/scheduler/add', params: { name: EXPIRY_SCRIPT_NAME, ...expSchedParams }, ignoreError: true });
  }

  if (pollingSecret) {
    const syncUrl = `${cleanCloud}/api/onboarding/vps-sync`;
    const heartbeatUrl = `${cleanCloud}/api/mikrotik/heartbeat?secret=${encodeURIComponent(pollingSecret)}&preserve_ip=1`;
    const wdPolicy = 'ftp,read,write,policy,test,sensitive';
    const watchdogSource = `:if (([:len [/interface wireguard peers find where interface="wg-vps"]] = 0) || ([/ping ${hubGw} count=2] = 0)) do={ :do { /interface wireguard disable [find where name="wg-vps"]; :delay 2s; /interface wireguard enable [find where name="wg-vps"] } on-error={}; :do { :local wgK [/interface wireguard get [:pick [/interface wireguard find where name="wg-vps"] 0] public-key]; /tool fetch url="${syncUrl}" http-method=post http-header-field="Content-Type: application/json" http-data=("{\\"secret\\":\\"${pollingSecret}\\",\\"wg_public_key\\":\\"" . $wgK . "\\"}") mode=https check-certificate=no keep-result=no } on-error={}; :do { /tool fetch url="${syncUrl}?secret=${pollingSecret}" dst-path="mcs-vps-sync.rsc" mode=https check-certificate=no; :delay 1s; /import mcs-vps-sync.rsc; :do { /file remove "mcs-vps-sync.rsc" } on-error={} } on-error={} } else={ :do { /tool fetch url="${heartbeatUrl}" mode=https check-certificate=no keep-result=no } on-error={} }`;
    const existingWd = sysScripts.find((s) => s.name === 'an-watchdog-script');
    if (existingWd?.['.id']) {
      applyCommands.push({ path: '/system/script/set', params: { '.id': existingWd['.id'], source: watchdogSource, policy: wdPolicy }, ignoreError: true });
    } else {
      applyCommands.push({ path: '/system/script/add', params: { name: 'an-watchdog-script', source: watchdogSource, policy: wdPolicy }, ignoreError: true });
    }
    const existingWdSched = sysScheds.find((s) => s.name === 'an-power-watchdog');
    const wdSchedParams = { 'start-time': 'startup', interval: '60s', 'on-event': '/system script run an-watchdog-script', policy: wdPolicy, disabled: 'no' };
    if (existingWdSched?.['.id']) {
      applyCommands.push({ path: '/system/scheduler/set', params: { '.id': existingWdSched['.id'], ...wdSchedParams }, ignoreError: true });
    } else {
      applyCommands.push({ path: '/system/scheduler/add', params: { name: 'an-power-watchdog', ...wdSchedParams }, ignoreError: true });
    }
  }

  if (!preserveExisting) {
    const lanAddr = ipAddrs.find((a) => {
      const ip = String(a?.address || '').split('/')[0];
      const iface = String(a?.interface || '').toLowerCase();
      if (!ip || ip.startsWith('10.100.') || iface.startsWith('wg')) return false;
      return iface === 'bridge' || iface.startsWith('bridge') || ip.startsWith('192.168.') || ip.startsWith('10.5.50.');
    });
    const lanIp = lanAddr?.address ? String(lanAddr.address).split('/')[0] : cleanHost;
    const bridgeName = lanAddr?.interface || hsServers[0]?.interface || 'bridge';

    const presetCommands = buildQuickHotspotApiBatch({
      lanIp,
      bridgeName,
      dnsName: dnsName || 'hotspot.africannetwork.net',
      dnsServers: dnsServers || '1.1.1.1,8.8.8.8',
      enableTrial: Boolean(enableTrial),
      trialUptime: trialUptime || '30m',
      trialReset: trialReset || '1d',
      blockSharing: blockSharing !== false,
      existingServices: services,
      existingFilters: fwRules,
      existingNat: natRules,
      existingMangle: mangleRules,
      existingPools: ipPools,
      existingHsProfiles: hsServerProfs,
      existingHsServers: hsServers,
    });
    applyCommands.push(...presetCommands);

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
        applyCommands.push({
          path: '/file/set',
          params: { '.id': existingFile['.id'], contents: content },
          ignoreError: true,
        });
      } else {
        applyCommands.push({
          path: '/file/add',
          params: { name: targetPath, contents: content },
          ignoreError: true,
        });
      }
    }
  } else {
    for (const sp of hsServerProfs) {
      if (sp['.id']) {
        applyCommands.push({
          path: '/ip/hotspot/profile/set',
          params: { '.id': sp['.id'], 'login-by': 'cookie,http-chap,http-pap,mac-cookie', 'http-cookie-lifetime': '4w2d' },
          ignoreError: true,
        });
      }
    }
  }
  for (const up of hsUserProfs) {
    if (up['.id']) {
      const existingHook = up['on-login'] || '';
      const unrelated = existingHook.replace(/# AN voucher expiry v\d+[\s\S]*?# End AN voucher expiry v\d+\s*/g, '');
      applyCommands.push({
        path: '/ip/hotspot/user/profile/set',
        params: {
          '.id': up['.id'],
          'on-login': FIRST_LOGIN_SCRIPT + '\n' + unrelated,
          'add-mac-cookie': 'yes',
          'mac-cookie-timeout': '4w2d',
          'keepalive-timeout': '2m',
        },
        ignoreError: true,
      });
    }
  }

  await nativePlugin.executeBatch({
    host: cleanHost,
    port: detectedPort,
    username: localUsername || 'admin',
    password: localPassword || '',
    commands: applyCommands,
  });
  pushStep('apply', 'done', 'Cloud VPS tunnel & voucher expiry configured');

  // Verify HTTPS really has a usable certificate; if not, repair immediately via RouterOS CLI script (by .id AND number)
  try {
    const check = await nativePlugin.executeBatch({
      host: cleanHost,
      port: detectedPort,
      username: localUsername || 'admin',
      password: localPassword || '',
      commands: [
        { path: '/ip/service/print', ignoreError: true },
        { path: '/certificate/print', ignoreError: true },
        { path: '/system/script/print', ignoreError: true },
      ],
    });
    const postSsl = (check?.results?.[0] || []).find((s) => s.name === 'www-ssl');
    const postCerts = check?.results?.[1] || [];
    const postScripts = check?.results?.[2] || [];
    const boundName = postSsl?.certificate && postSsl.certificate !== 'none' ? postSsl.certificate : '';
    const boundOk = boundName && isValidRouterCert(postCerts.find((c) => c.name === boundName));
    if (postSsl && !boundOk) {
      pushStep('apply', 'running', 'Repairing router HTTPS certificate...');
      const ours = postCerts.find((c) => c.name === 'mcs-api-cert' && isValidRouterCert(c));
      const repairScr = postScripts.find((s) => s.name === HTTPS_REPAIR_SCHEDULER_NAME);
      const fixCmds = [];
      if (ours && postSsl['.id']) {
        fixCmds.push({ path: '/ip/service/set', params: { '.id': postSsl['.id'], certificate: 'mcs-api-cert', port: '443', address: '', disabled: 'no' }, ignoreError: true });
      }
      if (repairScr?.['.id']) {
        fixCmds.push({ path: '/system/script/run', params: { '.id': repairScr['.id'] }, ignoreError: true });
      }
      fixCmds.push({ path: '/system/script/run', params: { number: HTTPS_REPAIR_SCHEDULER_NAME }, ignoreError: true });
      await nativePlugin.executeBatch({
        host: cleanHost,
        port: detectedPort,
        username: localUsername || 'admin',
        password: localPassword || '',
        commands: fixCmds,
      });
      pushStep('apply', 'done', 'Cloud VPS tunnel, HTTPS certificate & voucher expiry configured');
    }
  } catch {}

  pushStep('cloud_sync', 'running', 'Verifying live connection through Cloud VPS...');
  let autoSetupOk = false;
  const retryDelays = [3500, 4000, 5000];
  for (let attempt = 0; attempt < retryDelays.length; attempt++) {
    await new Promise((r) => setTimeout(r, retryDelays[attempt]));
    try {
      const testRes = await fetch(`${cleanCloud}/api/operators/routers/test-connection?router_id=${encodeURIComponent(savedRouter.id)}`, {
        headers: { Authorization: `Bearer ${authToken}` },
        signal: AbortSignal.timeout(15000),
      });
      const testData = await testRes.json().catch(() => ({}));
      if (testRes.ok && Boolean(testData.connected)) {
        autoSetupOk = true;
        break;
      }
    } catch {}
  }

  if (autoSetupOk && !preserveExisting) {
    // Double-ensure portal files landed even on older RouterOS builds that prefer REST script upload
    await fetch(`${cleanCloud}/api/operators/routers/configure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: JSON.stringify({
        router_id: savedRouter.id,
        action: 'push_portal',
        theme: resolvedPreset === SETUP_PRESETS.AFRICAN_NETWORK
          ? PORTAL_THEMES.AFRICAN_NETWORK
          : PORTAL_THEMES.CLEAN_PIN_USER,
        business_name: safeName,
      }),
      signal: AbortSignal.timeout(15000),
    }).catch(() => {});
  }

  pushStep(
    'cloud_sync',
    'done',
    autoSetupOk
      ? 'Online on Cloud VPS — ready to generate vouchers!'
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
    steps,
  };
}
