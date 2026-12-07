import { NextResponse } from 'next/server.js';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { validateUserAuth, userUnauthorizedResponse } from '@/lib/user-auth.js';
import {
  buildMikroTikRequest,
  detectHotspotDirectory,
  writeRouterTextFile,
  ensureFirstLoginExpiry,
  ensureFirstLoginExpiryForAllProfiles,
} from '@/lib/mikrotik.js';
import {
  UUID_RE,
  authenticateOperatorRequest,
  getAuthorizedOperatorRouter,
  assertResolvedHostIsPublic,
  loadVpsBlockedIps,
} from '@/lib/operator-routers.js';
import {
  SETUP_PRESETS,
  PORTAL_THEMES,
  sanitizeDnsHostname,
  sanitizeDnsServers,
  sanitizeHexColor,
  sanitizeTrialUptime,
  generateCleanTicketPortalFiles,
  buildQuickHotspotApiBatch,
} from '@/lib/router-hotspot-presets.js';

const reply = (body, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

async function routerRest(routerId, endpoint, method = 'GET', body = undefined) {
  const { url, headers } = await buildMikroTikRequest(endpoint, routerId, true);
  const res = await fetch(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`RouterOS ${endpoint} returned ${res.status}: ${errText.slice(0, 180)}`);
  }
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function assertRouterDirectlyConfigurable(router) {
  if (router.connection_mode === 'polling') {
    const err = new Error('Live router configuration requires a direct or Cloud VPN tunnel connection (not polling mode).');
    err.status = 400;
    throw err;
  }
  if (!router.ip_address || ['pending_bootstrap', 'awaiting_vps'].includes(router.onboarding_status)) {
    const err = new Error('Router is not linked yet. Complete Wi-Fi Auto-Setup or paste the 1-line command first.');
    err.status = 409;
    throw err;
  }
  if (!router.vps_hub_id) {
    const blockedIps = await loadVpsBlockedIps();
    await assertResolvedHostIsPublic(router.ip_address, { port: router.port || 443, blockedIps });
  }
}

function pickPrimaryHotspotProfile(hsProfiles = [], hsServers = []) {
  const activeProfileName = hsServers[0]?.profile;
  if (activeProfileName) {
    const byName = hsProfiles.find((p) => p.name === activeProfileName);
    if (byName) return byName;
  }
  return (
    hsProfiles.find((p) => p.default !== 'true' && p.default !== true && p.name !== 'default') ||
    hsProfiles[0] ||
    null
  );
}

function detectLanInfo(addresses = [], hsProfiles = [], hsServers = []) {
  const primaryProf = pickPrimaryHotspotProfile(hsProfiles, hsServers);
  let lanIp = primaryProf?.['hotspot-address'];
  if (!lanIp || lanIp === '0.0.0.0') {
    const lanAddr = (addresses || []).find((a) => {
      const ip = String(a?.address || '').split('/')[0];
      const iface = String(a?.interface || '').toLowerCase();
      if (!ip || ip.startsWith('10.100.') || iface.startsWith('wg')) return false;
      return iface === 'bridge' || iface.startsWith('bridge') || ip.startsWith('192.168.') || ip.startsWith('10.5.50.');
    });
    lanIp = lanAddr?.address ? String(lanAddr.address).split('/')[0] : '192.168.88.1';
  }
  const bridgeName =
    hsServers[0]?.interface ||
    (addresses || []).find((a) => String(a?.address || '').startsWith(`${lanIp}/`))?.interface ||
    'bridge';
  return { lanIp, bridgeName };
}

function sanitizeDurationToken(raw, fallback) {
  const clean = String(raw || '').trim().toLowerCase().replace(/[^0-9wdhms:]/g, '');
  return clean && clean.length <= 20 ? clean : fallback;
}

function sanitizeProfileName(raw) {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9 _.-]/g, '')
    .slice(0, 48);
}

function sanitizeRateLimit(raw) {
  const clean = String(raw || '').trim().replace(/[^0-9kKmMgG/]/g, '');
  if (!clean) return '';
  if (clean.includes('/')) return clean;
  return `${clean}/${clean}`;
}

async function pushPortalFilesToRouter({ routerId, theme, businessName, welcomeText, accentColor, contactText, showBuyLink, buyUrl }) {
  const files = await routerRest(routerId, '/rest/file').catch(() => []);
  const fileList = Array.isArray(files) ? files : [];
  const targetDir = detectHotspotDirectory(fileList);
  const resolvedTheme = Object.values(PORTAL_THEMES).includes(theme) ? theme : PORTAL_THEMES.CLEAN_PIN_USER;
  const generated = generateCleanTicketPortalFiles({
    theme: resolvedTheme,
    businessName,
    welcomeText,
    accentColor,
    contactText,
    showBuyLink,
    buyUrl,
  });

  const dirs = targetDir === 'flash/hotspot' ? ['flash/hotspot', 'hotspot'] : [targetDir];
  const written = [];
  for (const dir of dirs) {
    for (const [relPath, content] of Object.entries(generated)) {
      const baseName = relPath.replace(/^hotspot\//, '');
      const fullPath = `${dir}/${baseName}`;
      await writeRouterTextFile(fullPath, content, routerId, fileList);
      written.push(fullPath);
    }
  }

  // Ensure HotSpot server profiles point to the target html-directory
  const hsProfiles = await routerRest(routerId, '/rest/ip/hotspot/profile').catch(() => []);
  for (const prof of Array.isArray(hsProfiles) ? hsProfiles : []) {
    if (prof?.['.id'] && prof['html-directory'] !== targetDir) {
      await routerRest(routerId, '/rest/ip/hotspot/profile/set', 'POST', {
        '.id': prof['.id'],
        'html-directory': targetDir,
      }).catch(() => {});
    }
  }

  return { targetDir, filesWritten: written };
}

/**
 * GET /api/operators/routers/configure?router_id=<uuid>
 * Reads live DNS, HotSpot, Free Trial, FastTrack, and Plan Profiles from the operator's router.
 */
export async function GET(request) {
  try {
    const user = await validateUserAuth(request);
    if (!user) return userUnauthorizedResponse('Sign in to inspect router settings.');

    const routerId = String(new URL(request.url).searchParams.get('router_id') || '').trim();
    if (!UUID_RE.test(routerId)) {
      return reply({ success: false, error: 'Valid router_id is required.' }, 400);
    }

    const authz = await getAuthorizedOperatorRouter(user.id, routerId, {
      allowStaffRoles: ['owner', 'seller', 'viewer'],
    });
    if (!authz) {
      return reply({ success: false, error: 'Router not found on your account.' }, 404);
    }

    const router = authz.router;
    try {
      await assertRouterDirectlyConfigurable(router);
    } catch (cfgErr) {
      return reply({ success: false, error: cfgErr.message }, cfgErr.status || 400);
    }

    const [dnsRaw, hsServersRaw, hsProfilesRaw, userProfilesRaw, filtersRaw, servicesRaw, addressesRaw, mangleRaw, bindingsRaw, wifi6Raw, legacyWifiRaw, bridgesRaw, schedulersRaw] =
      await Promise.all([
        routerRest(router.id, '/rest/ip/dns').catch(() => null),
        routerRest(router.id, '/rest/ip/hotspot').catch(() => []),
        routerRest(router.id, '/rest/ip/hotspot/profile').catch(() => []),
        routerRest(router.id, '/rest/ip/hotspot/user/profile').catch(() => []),
        routerRest(router.id, '/rest/ip/firewall/filter').catch(() => []),
        routerRest(router.id, '/rest/ip/service').catch(() => []),
        routerRest(router.id, '/rest/ip/address').catch(() => []),
        routerRest(router.id, '/rest/ip/firewall/mangle').catch(() => []),
        routerRest(router.id, '/rest/ip/hotspot/ip-binding').catch(() => []),
        routerRest(router.id, '/rest/interface/wifi').catch(() => []),
        routerRest(router.id, '/rest/interface/wireless').catch(() => []),
        routerRest(router.id, '/rest/interface/bridge').catch(() => []),
        routerRest(router.id, '/rest/system/scheduler').catch(() => []),
      ]);

    const hsServers = Array.isArray(hsServersRaw) ? hsServersRaw : [];
    const hsProfiles = Array.isArray(hsProfilesRaw) ? hsProfilesRaw : [];
    const userProfiles = Array.isArray(userProfilesRaw) ? userProfilesRaw : [];
    const filters = Array.isArray(filtersRaw) ? filtersRaw : [];
    const services = Array.isArray(servicesRaw) ? servicesRaw : [];
    const addresses = Array.isArray(addressesRaw) ? addressesRaw : [];
    const mangleRules = Array.isArray(mangleRaw) ? mangleRaw : [];
    const ipBindings = Array.isArray(bindingsRaw) ? bindingsRaw : [];
    const wifi6List = Array.isArray(wifi6Raw) ? wifi6Raw : [];
    const legacyWifiList = Array.isArray(legacyWifiRaw) ? legacyWifiRaw : [];
    const bridgeList = Array.isArray(bridgesRaw) ? bridgesRaw : [];
    const schedulerList = Array.isArray(schedulersRaw) ? schedulersRaw : [];
    const expirySched = schedulerList.find((s) => s?.name === 'an-voucher-expiry-v1');
    const availableInterfaces = [
      ...new Set([
        ...bridgeList.map((b) => b?.name).filter(Boolean),
        ...addresses.map((a) => a?.interface).filter((i) => i && !String(i).startsWith('wg')),
        'bridge',
      ]),
    ];

    const primaryProf = pickPrimaryHotspotProfile(hsProfiles, hsServers);
    const { lanIp, bridgeName } = detectLanInfo(addresses, hsProfiles, hsServers);
    const fastTrackRules = filters.filter((f) => f?.action === 'fasttrack-connection');
    const fastTrackEnabled = fastTrackRules.some((f) => f.disabled !== 'true' && f.disabled !== true);
    const wwwSvc = services.find((s) => s?.name === 'www');
    const loginByList = String(primaryProf?.['login-by'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const sharingBlocked = mangleRules.some(
      (m) =>
        m?.action === 'change-ttl' &&
        (String(m['new-ttl'] || '').includes('1')) &&
        m.disabled !== 'true' &&
        m.disabled !== true
    );

    const wirelessInterfaces = wifi6List.length > 0
      ? wifi6List.map((w) => ({
          id: w['.id'],
          name: w.name,
          band: w['configuration.mode'] === 'ap' ? (w.name || 'wifi') : (w.name || 'wifi'),
          ssid: w['configuration.ssid'] || w.ssid || '',
          driver: 'wifi',
          disabled: w.disabled === 'true' || w.disabled === true,
        }))
      : legacyWifiList.map((w) => ({
          id: w['.id'],
          name: w.name,
          band: w.band || w.name || 'wireless',
          ssid: w.ssid || '',
          driver: 'wireless',
          disabled: w.disabled === 'true' || w.disabled === true,
        }));

    return reply({
      success: true,
      router: {
        id: router.id,
        name: router.name,
        dns_name: primaryProf?.['dns-name'] || router.dns_name || 'hotspot.africannetwork.net',
        hotspot_server_name: hsServers[0]?.name || router.hotspot_server_name || 'hotspot1',
      },
      dns: {
        servers: dnsRaw?.servers || '',
        dynamic_servers: dnsRaw?.['dynamic-servers'] || '',
        allow_remote_requests: dnsRaw?.['allow-remote-requests'] === 'true' || dnsRaw?.['allow-remote-requests'] === true,
        hotspot_dns_name: primaryProf?.['dns-name'] || router.dns_name || 'hotspot.africannetwork.net',
      },
      hotspot: {
        configured: hsServers.length > 0,
        server_name: hsServers[0]?.name || '',
        interface: hsServers[0]?.interface || bridgeName,
        profile_name: primaryProf?.name || '',
        hotspot_address: primaryProf?.['hotspot-address'] || lanIp,
        html_directory: primaryProf?.['html-directory'] || 'hotspot',
        login_by: primaryProf?.['login-by'] || 'cookie,http-chap,http-pap,mac-cookie',
      },
      trial: (() => {
        const enabled = loginByList.includes('trial');
        const rawLimit = primaryProf?.['trial-uptime-limit'] || '';
        const normalizedLimit = sanitizeTrialUptime(rawLimit, '3m');
        // RouterOS factory default on a disabled profile is 30m — default to 3m until explicitly enabled
        const effectiveLimit = !enabled && (!rawLimit || normalizedLimit === '30m') ? '3m' : normalizedLimit;
        return {
          enabled,
          uptime_limit: effectiveLimit,
          uptime_reset: primaryProf?.['trial-uptime-reset'] || '1d',
          user_profile: primaryProf?.['trial-user-profile'] || 'default',
        };
      })(),
      sharing: {
        blocked: sharingBlocked,
      },
      ip_bindings: ipBindings.map((b) => ({
        id: b['.id'],
        mac_address: b['mac-address'] || '',
        address: b.address || '',
        type: b.type || 'regular',
        server: b.server || 'all',
        comment: b.comment || '',
      })),
      wireless: wirelessInterfaces,
      cutoff: {
        interval: expirySched?.interval || '10s',
      },
      network: {
        fasttrack_enabled: fastTrackEnabled,
        fasttrack_rule_count: fastTrackRules.length,
        www_port: wwwSvc?.port ? Number(wwwSvc.port) : 80,
        lan_ip: lanIp,
        bridge_name: bridgeName,
        interfaces: availableInterfaces,
      },
      plans: userProfiles.map((p) => ({
        id: p['.id'],
        name: p.name,
        shared_users: p['shared-users'] || '1',
        rate_limit: p['rate-limit'] || '',
        keepalive_timeout: p['keepalive-timeout'] || '2m',
        add_mac_cookie: p['add-mac-cookie'] === 'true' || p['add-mac-cookie'] === true,
        has_first_login_script: String(p['on-login'] || '').includes('AN voucher expiry'),
      })),
    });
  } catch (err) {
    return reply({ success: false, error: err.message || 'Could not load router settings.' }, 502);
  }
}

/**
 * POST /api/operators/routers/configure
 * Applies DNS, Free Trial, Portal Theme, Quick Ticket HotSpot Preset, or Plan Profile changes to an owned router.
 */
export async function POST(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const body = await request.json().catch(() => ({}));
    const routerId = String(body.router_id || '').trim();
    const action = String(body.action || '').trim();

    if (!UUID_RE.test(routerId)) {
      return reply({ success: false, error: 'Valid router_id is required.' }, 400);
    }

    const authz = await getAuthorizedOperatorRouter(user.id, routerId, {
      allowStaffRoles: ['owner'],
    });
    if (!authz) {
      return reply({ success: false, error: 'Only the router owner can modify router configuration.' }, 404);
    }

    const router = authz.router;
    try {
      await assertRouterDirectlyConfigurable(router);
    } catch (cfgErr) {
      return reply({ success: false, error: cfgErr.message }, cfgErr.status || 400);
    }

    if (action === 'update_dns') {
      const safeDnsName = sanitizeDnsHostname(body.dns_name, router.dns_name || 'hotspot.africannetwork.net');
      const safeDnsServers = body.dns_servers !== undefined ? sanitizeDnsServers(body.dns_servers) : undefined;
      const allowRemote = body.allow_remote_requests !== false;

      const dnsPatch = { 'allow-remote-requests': allowRemote ? 'yes' : 'no' };
      if (safeDnsServers !== undefined) {
        dnsPatch.servers = safeDnsServers;
      }
      await routerRest(router.id, '/rest/ip/dns/set', 'POST', dnsPatch);

      // Update HotSpot profile dns-name
      const hsProfiles = await routerRest(router.id, '/rest/ip/hotspot/profile').catch(() => []);
      const hsServers = await routerRest(router.id, '/rest/ip/hotspot').catch(() => []);
      const targetProf = pickPrimaryHotspotProfile(
        Array.isArray(hsProfiles) ? hsProfiles : [],
        Array.isArray(hsServers) ? hsServers : []
      );
      if (targetProf?.['.id']) {
        await routerRest(router.id, '/rest/ip/hotspot/profile/set', 'POST', {
          '.id': targetProf['.id'],
          'dns-name': safeDnsName,
        });
      }

      // Optional FastTrack toggle (recommended disabled so per-voucher speed limits work)
      if (typeof body.disable_fasttrack === 'boolean') {
        const filters = await routerRest(router.id, '/rest/ip/firewall/filter').catch(() => []);
        for (const rule of Array.isArray(filters) ? filters : []) {
          if (rule?.['.id'] && rule.action === 'fasttrack-connection') {
            await routerRest(router.id, '/rest/ip/firewall/filter/set', 'POST', {
              '.id': rule['.id'],
              disabled: body.disable_fasttrack ? 'yes' : 'no',
            }).catch(() => {});
          }
        }
      }

      await supabaseAdmin
        .from('routers')
        .update({ dns_name: safeDnsName, updated_at: new Date().toISOString() })
        .eq('id', router.id);

      return reply({
        success: true,
        action,
        dns_name: safeDnsName,
        dns_servers: safeDnsServers ?? '',
        allow_remote_requests: allowRemote,
        message: `DNS settings updated on "${router.name}".`,
      });
    }

    if (action === 'update_trial') {
      const enableTrial = Boolean(body.enable_trial);
      const trialUptime = sanitizeTrialUptime(body.trial_uptime, '3m');
      const trialReset = sanitizeDurationToken(body.trial_reset, '1d');
      const trialProfile = sanitizeProfileName(body.trial_profile) || 'default';

      const hsProfiles = await routerRest(router.id, '/rest/ip/hotspot/profile');
      const hsServers = await routerRest(router.id, '/rest/ip/hotspot').catch(() => []);
      const targetProf = pickPrimaryHotspotProfile(
        Array.isArray(hsProfiles) ? hsProfiles : [],
        Array.isArray(hsServers) ? hsServers : []
      );
      if (!targetProf?.['.id']) {
        return reply({ success: false, error: 'No HotSpot server profile found on this router. Apply a HotSpot Preset first.' }, 400);
      }

      const currentMethods = String(targetProf['login-by'] || 'cookie,http-chap,http-pap,mac-cookie')
        .split(',')
        .map((m) => m.trim())
        .filter((m) => m && m !== 'trial');
      if (enableTrial) currentMethods.push('trial');

      await routerRest(router.id, '/rest/ip/hotspot/profile/set', 'POST', {
        '.id': targetProf['.id'],
        'login-by': currentMethods.join(','),
        'trial-uptime-limit': trialUptime,
        'trial-uptime-reset': trialReset,
        'trial-user-profile': trialProfile,
      });

      return reply({
        success: true,
        action,
        trial: { enabled: enableTrial, uptime_limit: trialUptime, uptime_reset: trialReset, user_profile: trialProfile },
        message: enableTrial
          ? `Free Trial enabled (${trialUptime} every ${trialReset}) on "${router.name}".`
          : `Free Trial disabled on "${router.name}".`,
      });
    }

    if (action === 'push_portal') {
      const theme = Object.values(PORTAL_THEMES).includes(body.theme)
        ? body.theme
        : PORTAL_THEMES.CLEAN_PIN_USER;
      const businessName = String(body.business_name || router.name || 'African Network Wi-Fi').trim().slice(0, 64);
      const welcomeText = String(body.welcome_text || 'Enter your voucher PIN to connect to high-speed Wi-Fi.').trim().slice(0, 180);
      const defaultColor = theme === PORTAL_THEMES.AFRICAN_NETWORK
        ? '#0B7A4B'
        : theme === PORTAL_THEMES.CAFE_LOUNGE
          ? '#B45309'
          : '#1D74F5';
      const accentColor = sanitizeHexColor(body.accent_color, defaultColor);
      const contactText = String(body.contact_text || '').trim().slice(0, 100);
      const showBuyLink = Boolean(body.show_buy_link || theme === PORTAL_THEMES.AFRICAN_NETWORK);

      const portalRes = await pushPortalFilesToRouter({
        routerId: router.id,
        theme,
        businessName,
        welcomeText,
        accentColor,
        contactText,
        showBuyLink,
        buyUrl: body.buy_url || 'https://www.africannetwork.com.ng/market',
      });

      return reply({
        success: true,
        action,
        theme,
        ...portalRes,
        message: `Portal design pushed to "${router.name}" (${portalRes.targetDir}).`,
      });
    }

    if (action === 'update_sharing') {
      const blockSharing = Boolean(body.block_sharing);
      const [mangleRaw, hsServersRaw, addressesRaw, hsProfilesRaw] = await Promise.all([
        routerRest(router.id, '/rest/ip/firewall/mangle').catch(() => []),
        routerRest(router.id, '/rest/ip/hotspot').catch(() => []),
        routerRest(router.id, '/rest/ip/address').catch(() => []),
        routerRest(router.id, '/rest/ip/hotspot/profile').catch(() => []),
      ]);
      const mangleRules = Array.isArray(mangleRaw) ? mangleRaw : [];
      const { bridgeName } = detectLanInfo(
        Array.isArray(addressesRaw) ? addressesRaw : [],
        Array.isArray(hsProfilesRaw) ? hsProfilesRaw : [],
        Array.isArray(hsServersRaw) ? hsServersRaw : []
      );
      const existingTtlRules = mangleRules.filter(
        (m) =>
          m?.action === 'change-ttl' &&
          (String(m.comment || '').includes('Block Internet Sharing') || String(m['new-ttl'] || '').includes('1'))
      );

      if (blockSharing) {
        if (existingTtlRules.length === 0) {
          await routerRest(router.id, '/rest/ip/firewall/mangle/add', 'POST', {
            chain: 'postrouting',
            'out-interface': bridgeName || 'bridge',
            action: 'change-ttl',
            'new-ttl': 'set:1',
            passthrough: 'yes',
            comment: 'AN Block Internet Sharing',
          });
        } else {
          for (const rule of existingTtlRules) {
            if (rule['.id']) {
              await routerRest(router.id, '/rest/ip/firewall/mangle/set', 'POST', {
                '.id': rule['.id'],
                disabled: 'no',
                'out-interface': bridgeName || 'bridge',
                'new-ttl': 'set:1',
              });
            }
          }
        }
      } else {
        for (const rule of existingTtlRules) {
          if (rule['.id']) {
            await routerRest(router.id, `/rest/ip/firewall/mangle/${encodeURIComponent(rule['.id'])}`, 'DELETE').catch(() => {});
          }
        }
      }

      return reply({
        success: true,
        action,
        sharing: { blocked: blockSharing },
        message: blockSharing
          ? `Hotspot sharing turned OFF (TTL=1 anti-tethering active) on "${router.name}".`
          : `Hotspot sharing turned ON (tethering allowed) on "${router.name}".`,
      });
    }

    if (action === 'ip_binding_add') {
      const mac = String(body.mac_address || '').trim().toUpperCase();
      const address = String(body.address || '').trim();
      const type = ['bypassed', 'blocked', 'regular'].includes(body.type) ? body.type : 'bypassed';
      const comment = String(body.comment || '').trim().slice(0, 100);
      const server = String(body.server || 'all').trim().slice(0, 48) || 'all';
      if (!mac && !address) {
        return reply({ success: false, error: 'Enter a MAC address or IP address for the IP binding.' }, 400);
      }
      if (mac && !/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) {
        return reply({ success: false, error: 'MAC address must look like AA:BB:CC:DD:EE:FF.' }, 400);
      }
      if (address && !/^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(address)) {
        return reply({ success: false, error: 'Enter a valid IPv4 address.' }, 400);
      }
      const payload = { type, server };
      if (mac) payload['mac-address'] = mac;
      if (address) payload.address = address;
      if (comment) payload.comment = comment;

      await routerRest(router.id, '/rest/ip/hotspot/ip-binding/add', 'POST', payload);
      return reply({
        success: true,
        action,
        message: `Added ${type} IP binding (${mac || address}) on "${router.name}".`,
      });
    }

    if (action === 'ip_binding_delete') {
      const bindingId = String(body.binding_id || '').trim();
      if (!bindingId) {
        return reply({ success: false, error: 'binding_id is required.' }, 400);
      }
      await routerRest(router.id, `/rest/ip/hotspot/ip-binding/${encodeURIComponent(bindingId)}`, 'DELETE');
      return reply({ success: true, action, message: `Removed IP binding from "${router.name}".` });
    }

    if (action === 'update_wifi_ssid') {
      const ifaceId = String(body.interface_id || '').trim();
      const driver = body.driver === 'wireless' ? 'wireless' : 'wifi';
      const ssid = String(body.ssid || '').trim().slice(0, 32);
      if (!ifaceId || !ssid) {
        return reply({ success: false, error: 'Select a wireless interface and enter a Wi-Fi name (1–32 chars).' }, 400);
      }
      if (driver === 'wifi') {
        await routerRest(router.id, '/rest/interface/wifi/set', 'POST', {
          '.id': ifaceId,
          'configuration.ssid': ssid,
        });
      } else {
        await routerRest(router.id, '/rest/interface/wireless/set', 'POST', {
          '.id': ifaceId,
          ssid,
        });
      }
      return reply({ success: true, action, message: `Wi-Fi network renamed to "${ssid}".` });
    }

    if (action === 'update_cutoff') {
      const allowedIntervals = new Set(['10s', '30s', '1m', '2m', '3m']);
      const interval = allowedIntervals.has(String(body.interval || '').trim())
        ? String(body.interval).trim()
        : '10s';
      const scheds = await routerRest(router.id, '/rest/system/scheduler').catch(() => []);
      const expirySched = (Array.isArray(scheds) ? scheds : []).find((s) => s?.name === 'an-voucher-expiry-v1');
      if (expirySched?.['.id']) {
        await routerRest(router.id, '/rest/system/scheduler/set', 'POST', {
          '.id': expirySched['.id'],
          interval,
          disabled: 'no',
        });
      } else {
        await ensureFirstLoginExpiryForAllProfiles(router.id).catch(() => {});
        const after = await routerRest(router.id, '/rest/system/scheduler').catch(() => []);
        const created = (Array.isArray(after) ? after : []).find((s) => s?.name === 'an-voucher-expiry-v1');
        if (created?.['.id']) {
          await routerRest(router.id, '/rest/system/scheduler/set', 'POST', {
            '.id': created['.id'],
            interval,
            disabled: 'no',
          }).catch(() => {});
        }
      }
      return reply({
        success: true,
        action,
        cutoff: { interval },
        message: `Automatic cut-off interval updated to ${interval} on "${router.name}".`,
      });
    }

    if (action === 'reboot') {
      await routerRest(router.id, '/rest/system/reboot', 'POST', {}).catch(() => {});
      return reply({
        success: true,
        action,
        message: `Reboot command sent to "${router.name}". Cloud VPN reconnects automatically in ~45 seconds.`,
      });
    }

    if (action === 'apply_preset') {
      const preset = body.preset === SETUP_PRESETS.AFRICAN_NETWORK
        ? SETUP_PRESETS.AFRICAN_NETWORK
        : SETUP_PRESETS.QUICK_TICKET;
      const safeDnsName = sanitizeDnsHostname(body.dns_name, router.dns_name || 'hotspot.africannetwork.net');
      const safeDnsServers = sanitizeDnsServers(body.dns_servers || '1.1.1.1,8.8.8.8') || '1.1.1.1,8.8.8.8';
      const enableTrial = Boolean(body.enable_trial);
      const trialUptime = sanitizeTrialUptime(body.trial_uptime, '3m');
      const trialReset = sanitizeDurationToken(body.trial_reset, '1d');
      const blockSharing = body.block_sharing !== false;

      const [services, filters, nat, mangle, pools, hsProfiles, hsServers, addresses] = await Promise.all([
        routerRest(router.id, '/rest/ip/service').catch(() => []),
        routerRest(router.id, '/rest/ip/firewall/filter').catch(() => []),
        routerRest(router.id, '/rest/ip/firewall/nat').catch(() => []),
        routerRest(router.id, '/rest/ip/firewall/mangle').catch(() => []),
        routerRest(router.id, '/rest/ip/pool').catch(() => []),
        routerRest(router.id, '/rest/ip/hotspot/profile').catch(() => []),
        routerRest(router.id, '/rest/ip/hotspot').catch(() => []),
        routerRest(router.id, '/rest/ip/address').catch(() => []),
      ]);

      const detected = detectLanInfo(
        Array.isArray(addresses) ? addresses : [],
        Array.isArray(hsProfiles) ? hsProfiles : [],
        Array.isArray(hsServers) ? hsServers : []
      );
      const customLan = String(body.lan_network || body.lan_ip || '').trim().split('/')[0];
      const lanIp = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(customLan)
        ? customLan
        : detected.lanIp;
      const customIface = String(body.interface_name || '').trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 48);
      const bridgeName = customIface || detected.bridgeName;

      const commands = buildQuickHotspotApiBatch({
        lanIp,
        bridgeName,
        dnsName: safeDnsName,
        dnsServers: safeDnsServers,
        enableTrial,
        trialUptime,
        trialReset,
        blockSharing,
        existingServices: Array.isArray(services) ? services : [],
        existingFilters: Array.isArray(filters) ? filters : [],
        existingNat: Array.isArray(nat) ? nat : [],
        existingMangle: Array.isArray(mangle) ? mangle : [],
        existingPools: Array.isArray(pools) ? pools : [],
        existingHsProfiles: Array.isArray(hsProfiles) ? hsProfiles : [],
        existingHsServers: Array.isArray(hsServers) ? hsServers : [],
      });

      const applied = [];
      for (const cmd of commands) {
        try {
          await routerRest(router.id, `/rest${cmd.path}`, 'POST', cmd.params);
          applied.push(cmd.path);
        } catch (cmdErr) {
          if (!cmd.ignoreError) throw cmdErr;
        }
      }

      const theme = preset === SETUP_PRESETS.AFRICAN_NETWORK
        ? PORTAL_THEMES.AFRICAN_NETWORK
        : PORTAL_THEMES.CLEAN_PIN_USER;
      const portalRes = await pushPortalFilesToRouter({
        routerId: router.id,
        theme,
        businessName: String(body.business_name || router.name || 'African Network Wi-Fi').trim().slice(0, 64),
        welcomeText: String(body.welcome_text || 'Enter your voucher PIN to connect to high-speed Wi-Fi.').trim().slice(0, 180),
        accentColor: sanitizeHexColor(body.accent_color, theme === PORTAL_THEMES.AFRICAN_NETWORK ? '#0B7A4B' : '#035EC8'),
        contactText: String(body.contact_text || '').trim().slice(0, 100),
        showBuyLink: preset === SETUP_PRESETS.AFRICAN_NETWORK || Boolean(body.show_buy_link),
      });

      await ensureFirstLoginExpiryForAllProfiles(router.id).catch(() => {});

      const updatedServers = await routerRest(router.id, '/rest/ip/hotspot').catch(() => []);
      const serverName = Array.isArray(updatedServers) && updatedServers[0]?.name
        ? updatedServers[0].name
        : (router.hotspot_server_name || 'an-hs-1');

      await supabaseAdmin
        .from('routers')
        .update({
          dns_name: safeDnsName,
          hotspot_server_name: serverName,
          updated_at: new Date().toISOString(),
        })
        .eq('id', router.id);

      return reply({
        success: true,
        action,
        preset,
        dns_name: safeDnsName,
        dns_servers: safeDnsServers,
        hotspot_server_name: serverName,
        sharing: { blocked: blockSharing },
        applied_commands: applied.length,
        portal: portalRes,
        message: `Applied ${preset === SETUP_PRESETS.AFRICAN_NETWORK ? 'African Network' : 'MikroTicket Style (Recommended)'} HotSpot preset & portal to "${router.name}"${blockSharing ? ' (Hotspot sharing OFF)' : ''}.`,
      });
    }

    if (action === 'save_plan') {
      const name = sanitizeProfileName(body.name);
      if (!name || name.toLowerCase() === 'default') {
        return reply({ success: false, error: 'Provide a valid plan profile name (not "default").' }, 400);
      }
      const sharedUsers = String(Math.min(Math.max(Number(body.shared_users) || 1, 1), 100));
      const rateLimit = sanitizeRateLimit(body.rate_limit || '10M/10M');
      const expiryMode = body.expiry_mode === 'paused' ? 'paused' : 'elapsed';

      const existingProfiles = await routerRest(router.id, '/rest/ip/hotspot/user/profile').catch(() => []);
      const existing = (Array.isArray(existingProfiles) ? existingProfiles : []).find((p) => p.name === name);
      const profilePayload = {
        'shared-users': sharedUsers,
        'rate-limit': rateLimit,
        'keepalive-timeout': '2m',
        'add-mac-cookie': 'true',
        'mac-cookie-timeout': '4w2d',
        ...(expiryMode === 'paused' ? { 'on-login': '' } : {}),
      };

      if (existing?.['.id']) {
        await routerRest(router.id, '/rest/ip/hotspot/user/profile/set', 'POST', {
          '.id': existing['.id'],
          ...profilePayload,
        });
      } else {
        await routerRest(router.id, '/rest/ip/hotspot/user/profile/add', 'POST', {
          name,
          ...profilePayload,
        });
      }

      if (expiryMode === 'elapsed') {
        await ensureFirstLoginExpiry(name, router.id).catch(() => {});
      }

      return reply({
        success: true,
        action,
        plan: { name, shared_users: sharedUsers, rate_limit: rateLimit, expiry_mode: expiryMode },
        message: `Saved router plan profile "${name}".`,
      });
    }

    if (action === 'delete_plan') {
      const profileId = String(body.profile_id || '').trim();
      const profileName = String(body.name || '').trim();
      if (!profileId || profileName.toLowerCase() === 'default') {
        return reply({ success: false, error: 'Choose a non-default plan profile to delete.' }, 400);
      }
      await routerRest(router.id, `/rest/ip/hotspot/user/profile/${encodeURIComponent(profileId)}`, 'DELETE');
      return reply({ success: true, action, message: `Deleted plan profile "${profileName || profileId}".` });
    }

    return reply({ success: false, error: `Unsupported action "${action}".` }, 400);
  } catch (err) {
    return reply({ success: false, error: err.message || 'Could not update router configuration.' }, err.status || 502);
  }
}
