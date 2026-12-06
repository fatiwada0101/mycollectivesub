import crypto from 'node:crypto';
import {
  EXPIRY_SCRIPT_NAME,
  FIRST_LOGIN_SCRIPT,
  EXPIRY_SWEEP_SCRIPT,
  LOGIN_MARKER,
} from './voucher-expiry.js';
import {
  SETUP_PRESETS,
  buildQuickHotspotRouterOsLines,
} from './router-hotspot-presets.js';

export function generateBootstrapToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function hashBootstrapToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

/**
 * Resolves the public HTTPS base URL for router / VPS onboarding callbacks.
 * Ignores localhost dev overrides when called from a public production origin.
 */
export function resolvePublicBaseUrl(request) {
  const reqOrigin = new URL(request.url).origin;
  const envUrl = process.env.NEXT_PUBLIC_APP_URL;
  const chosen = envUrl && !/localhost|127\.0\.0\.1/i.test(envUrl) ? envUrl : reqOrigin;
  return String(chosen || reqOrigin).replace(/\/+$/, '');
}

export function generateApiPassword(length = 20) {
  // RouterOS-friendly URL/CLI-safe password without quotes, backslashes, or $
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#_-';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

export function escapeRouterOsString(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
    .replace(/\r/g, '')
    .replace(/\n/g, '\\n');
}

/**
 * Generates a complete, idempotent RouterOS v7.12+ zero-touch onboarding script (.rsc).
 *
 * Defaults baked into EVERY onboarded router:
 *   1. Dedicated full-group REST API user + self-signed TLS cert + www-ssl (port 443)
 *   2. Outbound WireGuard tunnel (wg-vps) -> selected VPS Hub with 25s keepalive (works behind CGNAT)
 *   3. NTP clock synchronization (Africa/Lagos + Google/Cloudflare IP fallback + IP Cloud time)
 *   4. Hotspot server profiles: login-by=cookie,http-chap,http-pap,mac-cookie, http-cookie-lifetime=4w2d
 *   5. ALL Hotspot user profiles: add-mac-cookie=yes, mac-cookie-timeout=4w2d, keepalive-timeout=2m,
 *      plus strict First-Login Wall-Clock Expiry v3 (# AN voucher expiry v3) on-login hook
 *   6. 10-second startup sweep scheduler (an-voucher-expiry-v1) expiring vouchers online OR offline
 *   7. Power-cut WireGuard auto-recovery watchdog (an-power-watchdog)
 *   8. Optional HTTPS callback posting the router's newly generated WireGuard public key back to
 *      the cloud app so the VPS Hub auto-registers the peer with ZERO SSH.
 */
/**
 * Builds the 60s RouterOS watchdog script source for `an-watchdog-script` / `an-power-watchdog`.
 * Checks tunnel reachability (or missing peer when staged before VPS setup), bounces `wg-vps`,
 * and syncs WireGuard config via `/api/onboarding/vps-sync`.
 */
export function buildHttpsApiRepairLines() {
  return [
    ':do { /ip service set www-ssl address="" } on-error={}',
    ':do { /ip service set www-ssl tls-version=any } on-error={}',
    ':local curWwwCert ""',
    ':do { :set curWwwCert [/ip service get www-ssl certificate] } on-error={}',
    ':if ([:typeof $curWwwCert] != "str") do={ :set curWwwCert "" }',
    ':if (($curWwwCert = "") || ($curWwwCert = "none") || ([:len [/certificate find where name=$curWwwCert private-key=yes !expired]] = 0)) do={',
    '  :local mcsValidIds [/certificate find where name="mcs-api-cert" private-key=yes !expired]',
    '  :if ([:len $mcsValidIds] = 0) do={',
    '    :do { /certificate remove [find where name="mcs-api-cert"] } on-error={}',
    '    :do { /certificate remove [find where name="mcs-api-tpl"] } on-error={}',
    '    :do {',
    '      /certificate add name="mcs-api-cert" common-name="mycollectivesub-router" key-size=2048 days-valid=1095 key-usage=digital-signature,key-encipherment,tls-server,key-cert-sign,crl-sign digest-algorithm=sha256',
    '      :local mcsNewIds [/certificate find where name="mcs-api-cert"]',
    '      :if ([:len $mcsNewIds] > 0) do={ /certificate sign [:pick $mcsNewIds 0] }',
    '      :do { /certificate set [find where name="mcs-api-cert"] trusted=yes } on-error={}',
    '    } on-error={}',
    '    :set mcsValidIds [/certificate find where name="mcs-api-cert" private-key=yes !expired]',
    '  }',
    '  :if ([:len $mcsValidIds] > 0) do={',
    '    :do { /ip service set www-ssl certificate="mcs-api-cert" port=443 address="" disabled=no } on-error={}',
    '  } else={',
    '    :local anyValidCerts [/certificate find where private-key=yes !expired]',
    '    :if ([:len $anyValidCerts] > 0) do={',
    '      :local altCertName [/certificate get [:pick $anyValidCerts 0] name]',
    '      :do { /ip service set www-ssl certificate=$altCertName port=443 address="" disabled=no } on-error={}',
    '    } else={',
    '      :do { /ip service set www-ssl port=443 address="" disabled=no } on-error={}',
    '    }',
    '  }',
    '} else={',
    '  :do { /ip service set www-ssl port=443 address="" disabled=no } on-error={}',
    '}',
  ];
}

export function buildWgFirewallRuleLines() {
  return [
    ':if ([:len [/ip firewall filter find where comment="MCS Allow WG API"]] = 0) do={',
    '  :local mcsFwList [/ip firewall filter find]',
    '  :if ([:len $mcsFwList] > 0) do={',
    '    :local mcsFirstFw [:pick $mcsFwList 0]',
    '    :do { /ip firewall filter add chain=input in-interface="wg-vps" protocol=tcp dst-port=443 action=accept place-before=$mcsFirstFw comment="MCS Allow WG API" } on-error={ /ip firewall filter add chain=input in-interface="wg-vps" protocol=tcp dst-port=443 action=accept comment="MCS Allow WG API" }',
    '  } else={',
    '    /ip firewall filter add chain=input in-interface="wg-vps" protocol=tcp dst-port=443 action=accept comment="MCS Allow WG API"',
    '  }',
    '}',
  ];
}

export function buildWatchdogScriptSource({
  hubGatewayIp = '10.100.0.1',
  vpsSyncUrl = '',
  pollingSecret = '',
  heartbeatUrl = '',
} = {}) {
  const safeGw = escapeRouterOsString(hubGatewayIp || '10.100.0.1');
  const failoverCommands = vpsSyncUrl && pollingSecret
    ? `; :do { :local wgK [/interface wireguard get [:pick [/interface wireguard find where name=\\"wg-vps\\"] 0] public-key]; /tool fetch url=\\"${escapeRouterOsString(vpsSyncUrl)}\\" http-method=post http-header-field=\\"Content-Type: application/json\\" http-data=(\\"{\\\\\\"secret\\\\\\":\\\\\\"${escapeRouterOsString(pollingSecret)}\\\\\\",\\\\\\"wg_public_key\\\\\\":\\\\\\"\\" . \\$wgK . \\"\\\\\\"}\\") mode=https check-certificate=no keep-result=no } on-error={}; :do { /tool fetch url=\\"${escapeRouterOsString(vpsSyncUrl)}?secret=${escapeRouterOsString(pollingSecret)}\\" dst-path=\\"mcs-vps-sync.rsc\\" mode=https check-certificate=no; :delay 1s; /import mcs-vps-sync.rsc; :do { /file remove \\"mcs-vps-sync.rsc\\" } on-error={} } on-error={}`
    : '';
  const hbElse = heartbeatUrl
    ? ` else={ :do { /tool fetch url=\\"${escapeRouterOsString(heartbeatUrl)}\\" mode=https check-certificate=no keep-result=no } on-error={} }`
    : '';
  return `:if (([:len [/interface wireguard peers find where interface=\\"wg-vps\\"]] = 0) || ([/ping ${safeGw} count=2] = 0)) do={ :if ([:len [/interface wireguard peers find where interface=\\"wg-vps\\"]] > 0) do={ :do { /interface wireguard disable [find where name=\\"wg-vps\\"]; :delay 2s; /interface wireguard enable [find where name=\\"wg-vps\\"] } on-error={} }${failoverCommands} }${hbElse}`;
}

export function generateZeroTouchRouterScript({
  routerName = 'MyCollectiveSub-Router',
  apiUsername = 'mycollectivesub',
  apiPassword = '',
  vpsPublicIp = '',
  vpsWgPort = 51820,
  vpsWgPublicKey = '',
  vpsWgSubnet = '10.100.0.0/16',
  tunnelIp = '',
  dnsName = 'hotspot.mycollectivesub.net',
  dnsServers = '1.1.1.1,8.8.8.8',
  setupPreset = SETUP_PRESETS.EXISTING,
  timeZone = 'Africa/Lagos',
  preserveExistingConfig = true,
  allowDeferredVps = false,
  callbackUrl = '',
  bootstrapToken = '',
  heartbeatUrl = '',
  vpsSyncUrl = '',
  pollingSecret = '',
}) {
  const hasVpsPeer = Boolean(vpsPublicIp && vpsWgPublicKey && tunnelIp);
  if (!hasVpsPeer && !allowDeferredVps) {
    throw new Error('vpsPublicIp, vpsWgPublicKey, and tunnelIp are required to generate the zero-touch script');
  }

  const safeIdentity = escapeRouterOsString(String(routerName).replace(/[^\w .-]/g, '').trim() || 'MyCollectiveSub-Router');
  const safeApiUser = escapeRouterOsString(apiUsername || 'mycollectivesub');
  const safeApiPass = escapeRouterOsString(apiPassword || generateApiPassword());
  const safeDnsName = escapeRouterOsString(dnsName || 'hotspot.mycollectivesub.net');
  const safeTz = escapeRouterOsString(timeZone || 'Africa/Lagos');
  const [subnetIpPart, subnetMaskPart] = String(vpsWgSubnet || '10.100.0.0/16').split('/');
  const wgPrefixLen = Number(subnetMaskPart) >= 16 && Number(subnetMaskPart) <= 29 ? Number(subnetMaskPart) : 16;
  const hubGatewayIp = subnetIpPart.replace(/\.\d+$/, '.1');
  const onLoginEscaped = escapeRouterOsString(FIRST_LOGIN_SCRIPT);
  const sweepEscaped = escapeRouterOsString(EXPIRY_SWEEP_SCRIPT);
  const tunnelSummary = hasVpsPeer
    ? `Tunnel: ${tunnelIp} -> ${vpsPublicIp}:${vpsWgPort}`
    : 'Tunnel: Awaiting VPS Hub (auto-links via 60s watchdog)';

  const lines = [
    '# ============================================================================',
    `# MyCollectiveSub Zero-Touch Onboarding Script (${LOGIN_MARKER})`,
    `# Router: ${safeIdentity} | ${tunnelSummary}`,
    '# Enforces: WireGuard Cloud Tunnel + MAC-Cookie Reconnect (4w2d) +',
    '#           Strict First-Login Wall-Clock Expiry (Online & Offline, 10s sweep)',
    '# ============================================================================',
    '',
    '# 1. Identity & NTP Clock Sync (required for first-login wall-clock expiry)',
    `/system identity set name="${safeIdentity}"`,
    `/system clock set time-zone-name="${safeTz}"`,
    '/ip cloud set ddns-enabled=yes update-time=yes',
    ':do { /system ntp client set enabled=yes servers=216.239.35.0,1.1.1.1 } on-error={}',
    '',
    '# 2. Dedicated Cloud API Admin User & HTTPS REST API (www-ssl :443)',
    `:if ([:len [/user find where name="${safeApiUser}"]] = 0) do={`,
    `  /user add name="${safeApiUser}" password="${safeApiPass}" group=full comment="MyCollectiveSub Cloud API"`,
    '} else={',
    `  /user set [find where name="${safeApiUser}"] password="${safeApiPass}" group=full`,
    '}',
    ...buildHttpsApiRepairLines(),
    '',
    '# 3. Outbound WireGuard Cloud Tunnel (wg-vps -> VPS Hub)',
    ':if ([:len [/interface wireguard find where name="wg-vps"]] = 0) do={',
    '  :local wgListenPort 13231',
    '  :while ([:len [/interface wireguard find where listen-port=$wgListenPort]] > 0) do={',
    '    :set wgListenPort ($wgListenPort + 1)',
    '  }',
    '  /interface wireguard add name="wg-vps" listen-port=$wgListenPort mtu=1420',
    '}',
    ...(hasVpsPeer
      ? [
          ':do { /ip address remove [find where interface="wg-vps"] } on-error={}',
          `/ip address add address="${tunnelIp}/${wgPrefixLen}" interface="wg-vps" comment="MyCollectiveSub VPS Tunnel"`,
          ':do { /interface wireguard peers remove [find where interface="wg-vps"] } on-error={}',
          `/interface wireguard peers add interface="wg-vps" endpoint-address="${escapeRouterOsString(vpsPublicIp)}" endpoint-port=${Number(vpsWgPort) || 51820} public-key="${escapeRouterOsString(vpsWgPublicKey)}" allowed-address="${escapeRouterOsString(vpsWgSubnet)}" persistent-keepalive=25s comment="MyCollectiveSub VPS Hub"`,
        ]
      : [
          '# VPS Hub not added yet — wg-vps interface initialized; peer & IP will auto-sync within 60s once Cloud Server is added.',
        ]),
    ...buildWgFirewallRuleLines(),
    ...((setupPreset === SETUP_PRESETS.QUICK_TICKET || setupPreset === SETUP_PRESETS.AFRICAN_NETWORK)
      ? [
          '',
          ...buildQuickHotspotRouterOsLines({
            dnsName,
            dnsServers,
          }),
        ]
      : []),
    '',
    '# 4. Seamless MAC-Cookie Auto-Reconnect (All Server Profiles — preserves existing Hotspot setup)',
    ':do { /ip hotspot profile set [find] login-by=cookie,http-chap,http-pap,mac-cookie http-cookie-lifetime=4w2d } on-error={}',
    preserveExistingConfig
      ? `:do { /ip hotspot profile set [find where default=no and dns-name=""] dns-name="${safeDnsName}" } on-error={}`
      : `:do { /ip hotspot profile set [find where default=no] dns-name="${safeDnsName}" } on-error={}`,
    '',
    '# 5. Strict First-Login Wall-Clock Expiry v3 + MAC-Cookie (ALL User Profiles — preserves existing vendor hooks)',
    `:local mcsOnLogin "${onLoginEscaped}"`,
    ':foreach pId in=[/ip hotspot user profile find] do={',
    '  :local curHook [/ip hotspot user profile get $pId on-login]',
    '  :local curStr ""',
    '  :if ([:typeof $curHook] = "str") do={ :set curStr $curHook }',
    '  :if ([:typeof [:find $curStr "# AN voucher expiry v3"]] != "num") do={',
    '    :local finalHook $mcsOnLogin',
    '    :if (([:len $curStr] > 0) && ([:typeof [:find $curStr "# AN voucher expiry v"]] != "num")) do={',
    '      :set finalHook ($mcsOnLogin . "\\n" . $curStr)',
    '    }',
    '    /ip hotspot user profile set $pId on-login=$finalHook',
    '  }',
    '  /ip hotspot user profile set $pId add-mac-cookie=yes mac-cookie-timeout=4w2d keepalive-timeout=2m',
    '}',
    '',
    '# 6. 10-Second Offline/Online Expiry Sweep Script & Startup Scheduler',
    `:local mcsSweep "${sweepEscaped}"`,
    `:if ([:len [/system script find where name="${EXPIRY_SCRIPT_NAME}"]] = 0) do={`,
    `  /system script add name="${EXPIRY_SCRIPT_NAME}" policy=read,write,test source=$mcsSweep`,
    '} else={',
    `  /system script set [find where name="${EXPIRY_SCRIPT_NAME}"] policy=read,write,test source=$mcsSweep`,
    '}',
    `:if ([:len [/system scheduler find where name="${EXPIRY_SCRIPT_NAME}"]] = 0) do={`,
    `  /system scheduler add name="${EXPIRY_SCRIPT_NAME}" start-time=startup interval=10s policy=read,write,test on-event="/system script run ${EXPIRY_SCRIPT_NAME}" disabled=no`,
    '} else={',
    `  /system scheduler set [find where name="${EXPIRY_SCRIPT_NAME}"] start-time=startup interval=10s policy=read,write,test on-event="/system script run ${EXPIRY_SCRIPT_NAME}" disabled=no`,
    '}',
    '',
    '# 7. Power-Cut & Expired-VPS Auto-Recovery Watchdog (runs every 60s)',
    ':do { /system scheduler remove [find where name="an-power-watchdog"] } on-error={}',
    ':do { /system script remove [find where name="an-watchdog-script"] } on-error={}',
    `/system script add name="an-watchdog-script" policy=ftp,read,write,policy,test,sensitive source="${buildWatchdogScriptSource({ hubGatewayIp, vpsSyncUrl, pollingSecret, heartbeatUrl })}"`,
    '/system scheduler add name="an-power-watchdog" start-time=startup interval=60s policy=ftp,read,write,policy,test,sensitive on-event="/system script run an-watchdog-script" disabled=no',
  ];

  if (callbackUrl && bootstrapToken) {
    lines.push(
      '',
      '# 8. Auto-Register Router WireGuard Public Key on VPS Hub (Zero SSH)',
      ':local wgPubKey [/interface wireguard get [:pick [/interface wireguard find where name="wg-vps"] 0] public-key]',
      `:local cbPayload ("{\\"token\\":\\"${escapeRouterOsString(bootstrapToken)}\\",\\"wg_public_key\\":\\"" . $wgPubKey . "\\"}")`,
      `/tool fetch url="${escapeRouterOsString(callbackUrl)}" http-method=post http-header-field="Content-Type: application/json" http-data=$cbPayload mode=https check-certificate=no keep-result=no`
    );
  }

  lines.push(
    '',
    `:log info "MyCollectiveSub Zero-Touch Onboarding complete for ${safeIdentity}"`,
    `:put "SUCCESS: ${safeIdentity} onboarded with WireGuard + MAC-Cookie + Strict First-Login Expiry v3!"`
  );

  return lines.join('\n');
}
