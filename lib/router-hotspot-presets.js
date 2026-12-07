/**
 * Clean-room RouterOS HotSpot Preset Engine & Portal Templates for African Network.
 *
 * Provides:
 *  1. Setup Presets for fresh/reset routers:
 *     - 'existing'        : Keep existing HotSpot, profiles, DNS & users untouched (link to Cloud VPS only)
 *     - 'quick_ticket'    : Full automated HotSpot setup (IP pool, NAT masquerade, FastTrack disabled so
 *                           speed limits work, www moved to port 87 so port 80 is free for captive portal,
 *                           custom DNS + allow-remote-requests, HotSpot server + profile with MAC-cookie,
 *                           and clean PIN + User captive portal HTML)
 *     - 'african_network' : Full automated HotSpot setup + branded African Network portal with online buy link
 *  2. Self-contained Clean PIN + User Portal Templates (login.html, status.html, logout.html, alogin.html)
 *     supporting single-field PIN-only vouchers, 2-field Username + Password login, CHAP MD5, and Free Trial.
 */

const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESC[ch]);

export const SETUP_PRESETS = {
  EXISTING: 'existing',
  QUICK_TICKET: 'quick_ticket',
  AFRICAN_NETWORK: 'african_network',
};

export const PORTAL_THEMES = {
  CLEAN_PIN_USER: 'clean_pin_user',
  AFRICAN_NETWORK: 'african_network',
  CAFE_LOUNGE: 'cafe_lounge',
};

export function sanitizeDnsHostname(raw, fallback = 'hotspot.africannetwork.net') {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/[^a-z0-9.-]/g, '');
  return clean && clean.includes('.') ? clean : fallback;
}

export function sanitizeDnsServers(raw) {
  const list = String(raw || '')
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter((ip) => /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(ip));
  return [...new Set(list)].slice(0, 4).join(',');
}

export function sanitizeHexColor(raw, fallback = '#035EC8') {
  const clean = String(raw || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(clean) ? clean : fallback;
}

/**
 * Normalizes a Free Trial duration into a safe RouterOS duration token.
 * Bare numbers (e.g. `3`, `"7"`, `"15"`) are treated as minutes (`"3m"`, `"7m"`, `"15m"`)
 * so custom minute inputs never become seconds on MikroTik RouterOS.
 * Also normalizes RouterOS `HH:MM:SS` strings (e.g. `"00:03:00"` -> `"3m"`).
 */
export function sanitizeTrialUptime(raw, fallback = '3m') {
  const str = String(raw ?? '').trim().toLowerCase();
  if (!str) return fallback;
  if (/^\d+$/.test(str)) {
    const mins = Math.min(Math.max(Number(str), 1), 1440);
    return `${mins}m`;
  }
  const hms = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(str);
  if (hms) {
    const h = Number(hms[1]);
    const m = Number(hms[2]);
    const s = Number(hms[3]);
    const totalSecs = h * 3600 + m * 60 + s;
    if (totalSecs <= 0) return fallback;
    if (s === 0 && m === 0 && h > 0) return `${h}h`;
    if (s === 0) return `${h * 60 + m}m`;
    return `${h ? `${h}h` : ''}${m ? `${m}m` : ''}${s ? `${s}s` : ''}`;
  }
  const clean = str.replace(/[^0-9wdhms:]/g, '');
  if (!clean || clean.length > 20) return fallback;
  if (/^\d+$/.test(clean)) {
    const mins = Math.min(Math.max(Number(clean), 1), 1440);
    return `${mins}m`;
  }
  return clean;
}

export function deriveSubnetDefaults(lanIp = '192.168.88.1') {
  const clean = String(lanIp || '192.168.88.1').trim().split('/')[0];
  const parts = clean.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return {
      gateway: '192.168.88.1',
      subnet: '192.168.88.0/24',
      poolRange: '192.168.88.2-192.168.88.254',
    };
  }
  const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
  return {
    gateway: clean,
    subnet: `${prefix}.0/24`,
    poolRange: `${prefix}.2-${prefix}.254`,
  };
}

/**
 * Generates clean, self-contained RouterOS HotSpot portal files (`login.html`, `status.html`,
 * `logout.html`, `alogin.html`) with a PIN | User tab switcher, CHAP MD5 support, optional
 * Free Trial link, and optional Buy Online link. Zero external CSS/image dependencies.
 */
export function generateCleanTicketPortalFiles({
  businessName = 'African Network Wi-Fi',
  welcomeText = 'Enter your voucher PIN to connect to high-speed Wi-Fi.',
  accentColor = '#035EC8',
  theme = PORTAL_THEMES.CLEAN_PIN_USER,
  buyUrl = 'https://www.africannetwork.com.ng/market',
  showBuyLink = false,
  contactText = '',
} = {}) {
  const safeName = escHtml(String(businessName || 'African Network Wi-Fi').trim().slice(0, 64));
  const safeWelcome = escHtml(String(welcomeText || 'Enter your voucher PIN to connect to high-speed Wi-Fi.').trim().slice(0, 180));
  const safeAccent = sanitizeHexColor(
    accentColor,
    theme === PORTAL_THEMES.AFRICAN_NETWORK
      ? '#0B7A4B'
      : theme === PORTAL_THEMES.CAFE_LOUNGE
        ? '#B45309'
        : '#1D74F5'
  );
  const safeBuyUrl = escHtml(String(buyUrl || 'https://www.africannetwork.com.ng/market').trim());
  const safeContact = escHtml(String(contactText || '').trim().slice(0, 100));
  const includeBuy = showBuyLink || theme === PORTAL_THEMES.AFRICAN_NETWORK;
  const bgGradient = theme === PORTAL_THEMES.AFRICAN_NETWORK
    ? 'linear-gradient(155deg,#051937 0%,#0b4f8c 52%,#0b7a4b 100%)'
    : theme === PORTAL_THEMES.CAFE_LOUNGE
      ? 'linear-gradient(145deg,#1c120c 0%,#451a03 52%,#78350f 100%)'
      : 'linear-gradient(145deg,#051123 0%,#0c2344 50%,#15345e 100%)';

  const baseCss = [
    '*{box-sizing:border-box;margin:0;padding:0}',
    `body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:${bgGradient};color:#0f172a}`,
    '.card{width:100%;max-width:390px;background:#fff;border-radius:20px;padding:26px 22px;box-shadow:0 20px 50px rgba(2,6,23,.28)}',
    '.brand{display:flex;flex-direction:column;align-items:center;text-align:center;margin-bottom:18px}',
    `.badge{width:54px;height:54px;border-radius:16px;background:${safeAccent};color:#fff;display:flex;align-items:center;justify-content:center;margin-bottom:10px;box-shadow:0 8px 20px rgba(3,94,200,.24)}`,
    'h1{font-size:20px;font-weight:800;letter-spacing:-.02em;color:#0f172a}',
    '.sub{font-size:13px;color:#475569;margin-top:4px;line-height:1.45}',
    '.tabs{display:grid;grid-template-columns:1fr 1fr;gap:6px;background:#f1f5f9;padding:4px;border-radius:12px;margin-bottom:16px}',
    '.tab{border:0;background:transparent;padding:9px 10px;border-radius:9px;font-size:13px;font-weight:700;color:#475569;cursor:pointer}',
    `.tab.active{background:#fff;color:${safeAccent};box-shadow:0 2px 8px rgba(15,23,42,.08)}`,
    '.alert{background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;border-radius:10px;padding:10px 12px;font-size:13px;margin-bottom:14px;text-align:center}',
    '.field{margin-bottom:12px}',
    '.field label{display:block;font-size:12px;font-weight:700;color:#334155;margin-bottom:5px}',
    '.field input{width:100%;height:46px;padding:0 14px;border:1.5px solid #cbd5e1;border-radius:11px;font-size:15px;color:#0f172a;background:#f8fafc;outline:none}',
    `.field input:focus{border-color:${safeAccent};background:#fff}`,
    '.hidden{display:none}',
    `.btn{width:100%;height:48px;border:0;border-radius:12px;background:${safeAccent};color:#fff;font-size:15px;font-weight:800;cursor:pointer;margin-top:4px}`,
    '.btn-sec{display:block;text-align:center;text-decoration:none;width:100%;padding:11px 14px;border-radius:11px;border:1.5px solid #e2e8f0;color:#0f172a;font-size:13px;font-weight:700;margin-top:10px;background:#f8fafc}',
    '.trial{display:block;text-align:center;margin-top:12px;font-size:13px;color:#0369a1;font-weight:700;text-decoration:none}',
    '.foot{margin-top:14px;text-align:center;font-size:11.5px;color:#64748b}',
    'table{width:100%;border-collapse:collapse;margin:14px 0 18px}',
    'td{padding:10px 4px;border-bottom:1px solid #e2e8f0;font-size:13.5px}',
    'td:first-child{color:#64748b;font-weight:600}td:last-child{text-align:right;font-weight:700;color:#0f172a}',
  ].join('');

  const wifiSvg = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>';

  const loginHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="pragma" content="no-cache">
<meta http-equiv="expires" content="-1">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>${safeName} — Wi-Fi Login</title>
<style>${baseCss}</style>
</head>
<body>
$(if chap-id)
<form name="sendin" action="$(link-login-only)" method="post" style="display:none">
  <input type="hidden" name="username">
  <input type="hidden" name="password">
  <input type="hidden" name="dst" value="$(link-orig)">
  <input type="hidden" name="popup" value="true">
</form>
<script src="/md5.js"></script>
<script>
function doLogin(){
  var u=document.login.username.value.trim();
  var p=document.getElementById('modeVal').value==='pin'?'':document.login.password.value;
  document.sendin.username.value=u;
  document.sendin.password.value=hexMD5('$(chap-id)'+p+'$(chap-challenge)');
  document.sendin.submit();
  return false;
}
</script>
$(endif)
<main class="card">
  <div class="brand">
    <div class="badge" aria-hidden="true">${wifiSvg}</div>
    <h1>${safeName}</h1>
    <p class="sub">${safeWelcome}</p>
  </div>
  $(if error)<div class="alert" role="alert">$(error)</div>$(endif)
  <div class="tabs" role="tablist">
    <button type="button" class="tab active" id="tabPin" onclick="setMode('pin')">Voucher PIN</button>
    <button type="button" class="tab" id="tabUser" onclick="setMode('user')">Username</button>
  </div>
  <form name="login" action="$(link-login-only)" method="post" $(if chap-id)onsubmit="return doLogin()"$(else)onsubmit="if(document.getElementById('modeVal').value==='pin'){this.password.value='';}this.username.value=this.username.value.trim();"$(endif)>
    <input type="hidden" id="modeVal" value="pin">
    <input type="hidden" name="dst" value="$(link-orig)">
    <input type="hidden" name="popup" value="true">
    <div class="field">
      <label id="userLbl" for="uInput">Voucher PIN</label>
      <input id="uInput" name="username" type="text" value="$(username)" placeholder="Enter PIN code" autocomplete="off" required>
    </div>
    <div class="field hidden" id="passWrap">
      <label for="pInput">Password</label>
      <input id="pInput" name="password" type="password" placeholder="Enter password" autocomplete="off">
    </div>
    <button class="btn" type="submit">Connect to Wi-Fi</button>
  </form>
  $(if trial == 'yes')<a class="trial" href="$(link-login-only)?dst=$(link-orig-esc)&amp;username=T-$(mac-esc)">Try Free Internet Trial</a>$(endif)
  ${includeBuy ? `<a class="btn-sec" href="${safeBuyUrl}">Buy Wi-Fi Voucher Online</a>` : ''}
  ${safeContact ? `<p class="foot">${safeContact}</p>` : '<p class="foot">Powered by African Network</p>'}
</main>
<script>
function setMode(m){
  document.getElementById('modeVal').value=m;
  document.getElementById('tabPin').className='tab'+(m==='pin'?' active':'');
  document.getElementById('tabUser').className='tab'+(m==='user'?' active':'');
  document.getElementById('userLbl').textContent=m==='pin'?'Voucher PIN':'Username';
  document.getElementById('uInput').placeholder=m==='pin'?'Enter PIN code':'Enter username';
  document.getElementById('passWrap').className='field'+(m==='pin'?' hidden':'');
  if(m==='pin'){document.getElementById('pInput').value='';}
}
(function(){
  try{
    var q=new URLSearchParams(window.location.search);
    var c=q.get('code')||q.get('pin');
    if(c){document.getElementById('uInput').value=c.trim();}
  }catch(e){}
})();
</script>
</body>
</html>`;

  const statusHtml = `<!doctype html>
<html lang="en">
<head>
$(if refresh-timeout)<meta http-equiv="refresh" content="$(refresh-timeout-secs)">$(endif)
<meta charset="utf-8">
<meta http-equiv="pragma" content="no-cache">
<meta http-equiv="expires" content="-1">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>${safeName} — Connected</title>
<style>${baseCss}</style>
</head>
<body>
<main class="card">
  <div class="brand">
    <div class="badge" aria-hidden="true">${wifiSvg}</div>
    <h1>Connected$(if login-by != 'mac'): $(username)$(endif)</h1>
    <p class="sub">Your Wi-Fi session is active on ${safeName}.</p>
  </div>
  <table>
    <tr><td>IP Address</td><td>$(ip)</td></tr>
    <tr><td>Downloaded</td><td>$(bytes-out-nice)</td></tr>
    <tr><td>Uploaded</td><td>$(bytes-in-nice)</td></tr>
    <tr><td>Time Used</td><td>$(uptime)</td></tr>
    $(if session-time-left)<tr><td>Time Remaining</td><td>$(session-time-left)</td></tr>$(endif)
    $(if remain-bytes-total-nice)<tr><td>Data Left</td><td>$(remain-bytes-total-nice)</td></tr>$(endif)
  </table>
  <form action="$(link-logout)" method="post">
    <button class="btn" type="submit">Log Out</button>
  </form>
  <p class="foot">Powered by African Network</p>
</main>
</body>
</html>`;

  const logoutHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="pragma" content="no-cache">
<meta http-equiv="expires" content="-1">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>${safeName} — Logged Out</title>
<style>${baseCss}</style>
</head>
<body>
<main class="card">
  <div class="brand">
    <div class="badge" aria-hidden="true">${wifiSvg}</div>
    <h1>Session Ended</h1>
    <p class="sub">You have logged out from ${safeName}.</p>
  </div>
  <table>
    <tr><td>Voucher</td><td>$(username)</td></tr>
    <tr><td>Time Used</td><td>$(uptime)</td></tr>
    $(if session-time-left)<tr><td>Time Left</td><td>$(session-time-left)</td></tr>$(endif)
    <tr><td>Data Used</td><td>$(bytes-in-nice) / $(bytes-out-nice)</td></tr>
  </table>
  <a class="btn-sec" href="$(link-login)">Log In Again</a>
</main>
</body>
</html>`;

  const aloginHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="1; url=$(link-redirect)">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>${safeName} — Connected</title>
<style>${baseCss}</style>
</head>
<body>
<main class="card">
  <div class="brand">
    <div class="badge" aria-hidden="true">${wifiSvg}</div>
    <h1>You Are Connected!</h1>
    <p class="sub">Redirecting you to the internet…</p>
  </div>
  <a class="btn-sec" href="$(link-redirect)">Continue</a>
</main>
</body>
</html>`;

  return {
    'hotspot/login.html': loginHtml,
    'hotspot/status.html': statusHtml,
    'hotspot/logout.html': logoutHtml,
    'hotspot/alogin.html': aloginHtml,
  };
}

/**
 * Builds RouterOS Binary/REST command batch to configure a Quick Ticket HotSpot
 * on a fresh/reset or already-configured router (matching our verified hAP ax^2 architecture):
 *  - Disables FastTrack filter rules so per-voucher speed limits work
 *  - Moves `www` off port 80 (to port 87) so captive portal owns port 80
 *  - Configures `/ip/dns` (`allow-remote-requests=yes` + optional upstream servers)
 *  - Creates HotSpot IP pool + srcnat masquerade
 *  - Updates/creates HotSpot server profile (`dns-name`, `login-by=cookie,http-chap,http-pap,mac-cookie` + optional `trial`)
 *  - Updates/creates HotSpot server on the bridge
 *  - Turns OFF hotspot sharing by default (`blockSharing = true`) via RouterOS mangle TTL=1 anti-tethering rule
 */
export function buildQuickHotspotApiBatch({
  lanIp = '192.168.88.1',
  bridgeName = 'bridge',
  dnsName = 'hotspot.africannetwork.net',
  dnsServers = '1.1.1.1,8.8.8.8',
  wwwPort = 87,
  enableTrial = false,
  trialUptime = '3m',
  trialReset = '1d',
  blockSharing = true,
  existingServices = [],
  existingFilters = [],
  existingNat = [],
  existingMangle = [],
  existingPools = [],
  existingHsProfiles = [],
  existingHsServers = [],
} = {}) {
  const { gateway, subnet, poolRange } = deriveSubnetDefaults(lanIp);
  const safeDnsName = sanitizeDnsHostname(dnsName);
  const safeDnsServers = sanitizeDnsServers(dnsServers);
  const loginBy = enableTrial
    ? 'cookie,http-chap,http-pap,mac-cookie,trial'
    : 'cookie,http-chap,http-pap,mac-cookie';

  const commands = [];

  // 1. Disable FastTrack rules so HotSpot simple-queue speed limits are enforced
  for (const rule of existingFilters) {
    if (rule?.['.id'] && rule.action === 'fasttrack-connection' && rule.disabled !== 'true' && rule.disabled !== true) {
      commands.push({
        path: '/ip/firewall/filter/set',
        params: { '.id': rule['.id'], disabled: 'yes' },
        ignoreError: true,
      });
    }
  }

  // 2. Move HTTP WebFig `www` off port 80 so HotSpot captive portal redirects cleanly on port 80
  const wwwSvc = existingServices.find((s) => s.name === 'www');
  if (wwwSvc?.['.id'] && String(wwwSvc.port) === '80') {
    commands.push({
      path: '/ip/service/set',
      params: { '.id': wwwSvc['.id'], port: String(Number(wwwPort) || 87) },
      ignoreError: true,
    });
  }

  // 3. Enable DNS remote requests & optional upstream DNS servers
  const dnsParams = { 'allow-remote-requests': 'yes' };
  if (safeDnsServers) dnsParams.servers = safeDnsServers;
  commands.push({ path: '/ip/dns/set', params: dnsParams, ignoreError: true });

  // 4. HotSpot IP Pool
  const poolName = 'an-hs-pool-1';
  const existingPool = existingPools.find((p) => p.name === poolName);
  if (!existingPool) {
    commands.push({
      path: '/ip/pool/add',
      params: { name: poolName, ranges: poolRange, comment: 'African Network HotSpot pool' },
      ignoreError: true,
    });
  }

  // 5. NAT masquerade for HotSpot subnet
  const hasSubnetNat = existingNat.some(
    (n) => n.chain === 'srcnat' && n.action === 'masquerade' && n['src-address'] === subnet
  );
  if (!hasSubnetNat) {
    commands.push({
      path: '/ip/firewall/nat/add',
      params: { chain: 'srcnat', 'src-address': subnet, action: 'masquerade', comment: 'African Network HotSpot NAT' },
      ignoreError: true,
    });
  }

  // 6. HotSpot Server Profile — safely upgrade existing active profile (even if router had a different config!) or create `an-hsp-1`
  const existingServer = existingHsServers.find((s) => s.interface === bridgeName) || existingHsServers[0];
  const boundProfile = existingServer?.profile
    ? existingHsProfiles.find((p) => p.name === existingServer.profile)
    : null;
  const existingProfile = boundProfile
    || existingHsProfiles.find((p) => p.name === 'an-hsp-1')
    || existingHsProfiles.find((p) => p.default !== 'true' && p.default !== true && p.name !== 'default');
  const profileName = existingProfile?.name || 'an-hsp-1';
  const safeTrialUptime = sanitizeTrialUptime(trialUptime, '3m');
  const profileParams = {
    'hotspot-address': gateway,
    'dns-name': safeDnsName,
    'html-directory': 'hotspot',
    'login-by': loginBy,
    'http-cookie-lifetime': '4w2d',
    ...(enableTrial ? { 'trial-uptime-limit': safeTrialUptime, 'trial-uptime-reset': trialReset || '1d' } : {}),
  };
  if (existingProfile?.['.id']) {
    commands.push({
      path: '/ip/hotspot/profile/set',
      params: { '.id': existingProfile['.id'], ...profileParams },
      ignoreError: true,
    });
  } else {
    commands.push({
      path: '/ip/hotspot/profile/add',
      params: { name: profileName, ...profileParams },
      ignoreError: true,
    });
  }

  // 7. HotSpot Server — update existing server in place so pre-configured routers migrate cleanly, or create `an-hs-1`
  if (existingServer?.['.id']) {
    commands.push({
      path: '/ip/hotspot/set',
      params: {
        '.id': existingServer['.id'],
        profile: profileName,
        'addresses-per-mac': '1',
        'idle-timeout': 'none',
        'keepalive-timeout': 'none',
        'login-timeout': 'none',
        disabled: 'no',
      },
      ignoreError: true,
    });
  } else if (!existingServer) {
    commands.push({
      path: '/ip/hotspot/add',
      params: {
        name: 'an-hs-1',
        interface: bridgeName,
        'address-pool': poolName,
        profile: profileName,
        'addresses-per-mac': '1',
        'idle-timeout': 'none',
        'keepalive-timeout': 'none',
        'login-timeout': 'none',
        disabled: 'no',
      },
      ignoreError: true,
    });
  }

  // 8. Hotspot Sharing OFF by default (Anti-Tethering mangle TTL=1 rule)
  const shouldBlockSharing = blockSharing !== false;
  const existingTtlRules = (existingMangle || []).filter(
    (m) =>
      m?.action === 'change-ttl' &&
      (String(m.comment || '').includes('Block Internet Sharing') || String(m['new-ttl'] || '').includes('1'))
  );
  if (shouldBlockSharing) {
    const anTtlRule = existingTtlRules.find((m) => String(m.comment || '').includes('Block Internet Sharing'));
    const hasActiveTtl = existingTtlRules.some((m) => m.disabled !== 'true' && m.disabled !== true);
    if (anTtlRule?.['.id']) {
      commands.push({
        path: '/ip/firewall/mangle/set',
        params: {
          '.id': anTtlRule['.id'],
          chain: 'postrouting',
          'out-interface': bridgeName,
          action: 'change-ttl',
          'new-ttl': 'set:1',
          passthrough: 'yes',
          disabled: 'no',
        },
        ignoreError: true,
      });
    } else if (!hasActiveTtl) {
      commands.push({
        path: '/ip/firewall/mangle/add',
        params: {
          chain: 'postrouting',
          'out-interface': bridgeName,
          action: 'change-ttl',
          'new-ttl': 'set:1',
          passthrough: 'yes',
          comment: 'AN Block Internet Sharing',
        },
        ignoreError: true,
      });
    }
  } else {
    for (const rule of existingTtlRules) {
      if (rule?.['.id']) {
        commands.push({
          path: '/ip/firewall/mangle/remove',
          params: { '.id': rule['.id'] },
          ignoreError: true,
        });
      }
    }
  }

  return commands;
}

/**
 * Generates RouterOS `.rsc` script lines for Quick Ticket HotSpot setup (used by 1-line bootstrap scripts).
 */
export function buildQuickHotspotRouterOsLines({
  lanIp = '192.168.88.1',
  bridgeName = 'bridge',
  dnsName = 'hotspot.africannetwork.net',
  dnsServers = '1.1.1.1,8.8.8.8',
  wwwPort = 87,
  enableTrial = false,
  trialUptime = '3m',
  trialReset = '1d',
  blockSharing = true,
} = {}) {
  const { gateway, subnet, poolRange } = deriveSubnetDefaults(lanIp);
  const safeDnsName = sanitizeDnsHostname(dnsName);
  const safeDnsServers = sanitizeDnsServers(dnsServers);
  const safeBridge = String(bridgeName || 'bridge').replace(/[^a-zA-Z0-9._-]/g, '') || 'bridge';
  const safeTrialUptime = sanitizeTrialUptime(trialUptime, '3m');
  const loginBy = enableTrial
    ? 'cookie,http-chap,http-pap,mac-cookie,trial'
    : 'cookie,http-chap,http-pap,mac-cookie';

  const lines = [
    '# Quick Ticket HotSpot Network Preset (disables FastTrack, frees port 80, sets DNS, HotSpot & blocks tethering)',
    ':do { /ip firewall filter set [find where action=fasttrack-connection] disabled=yes } on-error={}',
    `:do { :if ([/ip service get www port] = 80) do={ /ip service set www port=${Number(wwwPort) || 87} } } on-error={}`,
    safeDnsServers
      ? `:do { /ip dns set allow-remote-requests=yes servers=${safeDnsServers} } on-error={}`
      : ':do { /ip dns set allow-remote-requests=yes } on-error={}',
    `:if ([:len [/ip pool find where name="an-hs-pool-1"]] = 0) do={ :do { /ip pool add name="an-hs-pool-1" ranges=${poolRange} comment="African Network HotSpot pool" } on-error={} }`,
    `:if ([:len [/ip firewall nat find where chain=srcnat action=masquerade src-address="${subnet}"]] = 0) do={ :do { /ip firewall nat add chain=srcnat src-address=${subnet} action=masquerade comment="African Network HotSpot NAT" } on-error={} }`,
    `:if ([:len [/ip hotspot profile find where default=no]] = 0) do={ :do { /ip hotspot profile add name="an-hsp-1" hotspot-address=${gateway} dns-name="${safeDnsName}" html-directory=hotspot login-by=${loginBy} http-cookie-lifetime=4w2d${enableTrial ? ` trial-uptime-limit=${safeTrialUptime} trial-uptime-reset=${trialReset}` : ''} } on-error={} } else={ :do { /ip hotspot profile set [find where default=no] dns-name="${safeDnsName}" login-by=${loginBy} http-cookie-lifetime=4w2d${enableTrial ? ` trial-uptime-limit=${safeTrialUptime} trial-uptime-reset=${trialReset}` : ''} } on-error={} }`,
    `:if ([:len [/ip hotspot find]] = 0) do={ :do { /ip hotspot add name="an-hs-1" interface="${safeBridge}" address-pool="an-hs-pool-1" profile="an-hsp-1" addresses-per-mac=1 idle-timeout=none keepalive-timeout=none login-timeout=none disabled=no } on-error={} }`,
  ];

  if (blockSharing !== false) {
    lines.push(
      `:if ([:len [/ip firewall mangle find where comment="AN Block Internet Sharing"]] = 0) do={ :do { /ip firewall mangle add chain=postrouting out-interface="${safeBridge}" action=change-ttl new-ttl=set:1 passthrough=yes comment="AN Block Internet Sharing" } on-error={} } else={ :do { /ip firewall mangle set [find where comment="AN Block Internet Sharing"] out-interface="${safeBridge}" new-ttl=set:1 disabled=no } on-error={} }`
    );
  }

  return lines;
}
