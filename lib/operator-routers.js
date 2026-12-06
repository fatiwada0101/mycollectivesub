import dns from 'node:dns/promises';
import { supabaseAdmin } from './supabase-server.js';
import { validateUserAuth } from './user-auth.js';
import { operatorRole } from './operator-access.js';
import { resolvePublicBaseUrl, escapeRouterOsString } from './zero-touch-onboarding.js';

export const UUID_RE = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export const RESERVED_ROUTER_PORTS = new Set([22, 23, 25, 53, 5432, 6379, 9443, 51820]);

/**
 * Checks whether an IPv4 or IPv6 literal belongs to loopback, private RFC1918,
 * link-local/metadata, CGNAT, or multicast ranges.
 */
export function isReservedOrPrivateIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  if (ip.includes(':')) {
    if (
      ip === '::' ||
      ip === '::1' ||
      /^(fe[89ab]|fc|fd|ff)/i.test(ip) ||
      /^::ffff:(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i.test(ip)
    ) {
      return true;
    }
    return false;
  }

  const ipv4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const [a, b, c, d] = ipv4.slice(1).map(Number);
  if ([a, b, c, d].some((oct) => !Number.isInteger(oct) || oct < 0 || oct > 255)) return true;

  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

/**
 * Validates that a user-supplied direct router host/port is a public endpoint
 * (blocks SSRF against private LANs, loopback, cloud metadata, and platform VPS hubs).
 */
export function assertSafePublicRouterHost(rawHost, { port = 443, blockedIps = [] } = {}) {
  const trimmed = String(rawHost || '').trim();
  if (!trimmed) {
    throw new Error('Router IP or hostname is required');
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    // Allow callers passing sanitized hostnames, but reject non-HTTP schemes cleanly
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error('Router address must be a public IPv4 or domain name');
    }
  }
  const cleanHost = trimmed
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

  if (
    !cleanHost ||
    cleanHost === 'localhost' ||
    cleanHost.endsWith('.localhost') ||
    cleanHost.endsWith('.local') ||
    cleanHost.endsWith('.internal') ||
    /[\s/\\?#@]/.test(cleanHost)
  ) {
    throw new Error('Private or local hostnames cannot be connected directly from the cloud. Use the 1-Line WireGuard Setup instead.');
  }

  if (!cleanHost.includes('.') && !cleanHost.includes(':')) {
    throw new Error('Enter a valid public IP address or domain name (e.g. myrouter.sn.mynetname.net).');
  }

  if (isReservedOrPrivateIp(cleanHost)) {
    throw new Error(`Private IP address (${cleanHost}) cannot be reached directly from the cloud. Use the 1-Line WireGuard Setup instead.`);
  }

  const blocked = new Set((blockedIps || []).filter(Boolean).map((v) => String(v).trim().toLowerCase()));
  if (blocked.has(cleanHost)) {
    throw new Error('That IP belongs to a managed platform cloud server. Use the 1-Line WireGuard Setup to connect through it.');
  }

  const numPort = Number(port);
  if (!Number.isInteger(numPort) || numPort < 1 || numPort > 65535 || RESERVED_ROUTER_PORTS.has(numPort)) {
    throw new Error(`Port ${port} is not allowed for direct router connections.`);
  }

  return cleanHost;
}

/**
 * Resolves hostnames via DNS and verifies none of the resolved IPs are private or blocked (DNS rebinding guard).
 */
export async function assertResolvedHostIsPublic(rawHost, { port = 443, blockedIps = [] } = {}) {
  const host = assertSafePublicRouterHost(rawHost, { port, blockedIps });
  const isIpLiteral = /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':');
  if (isIpLiteral) return host;

  let records;
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`Could not resolve router hostname "${host}"`);
  }
  const blocked = new Set((blockedIps || []).filter(Boolean).map((v) => String(v).trim().toLowerCase()));
  if (!records || records.length === 0) {
    throw new Error(`Could not resolve router hostname "${host}"`);
  }
  for (const rec of records) {
    if (isReservedOrPrivateIp(rec.address) || blocked.has(String(rec.address).toLowerCase())) {
      throw new Error(`Hostname "${host}" resolves to a private or reserved address and cannot be reached directly.`);
    }
  }
  return host;
}

export async function loadVpsBlockedIps() {
  try {
    const { data } = await supabaseAdmin.from('vps_hubs').select('public_ip');
    return (data || []).map((h) => h.public_ip).filter(Boolean);
  } catch {
    return [];
  }
}

export async function authenticateOperatorRequest(request, { requireVerifiedEmail = true } = {}) {
  const user = await validateUserAuth(request);
  if (!user) return { user: null, error: 'Sign in to manage your routers.' };
  if (requireVerifiedEmail && (!user.email || !user.email_confirmed_at)) {
    return { user: null, error: 'Confirm your account email before managing routers or vouchers.' };
  }
  return { user, error: null };
}

export async function ensureOperatorProfile(user) {
  if (!user?.id) return;
  const fullName = typeof user.user_metadata?.full_name === 'string'
    ? user.user_metadata.full_name.trim()
    : null;
  await supabaseAdmin
    .from('profiles')
    .upsert({ id: user.id, ...(fullName ? { full_name: fullName } : {}) }, { onConflict: 'id', ignoreDuplicates: true });
}

export function sanitizeOperatorRouter(router, extras = {}) {
  if (!router) return null;
  const {
    password,
    polling_secret,
    bootstrap_token_hash,
    bootstrap_expires_at,
    ...safe
  } = router;
  return {
    ...safe,
    has_password: Boolean(password),
    is_vps_tunnel: Boolean(router.vps_hub_id),
    role: extras.role || 'owner',
    registration_id: extras.registration_id || null,
  };
}

export async function listUserRouters(userId) {
  const [ownedRes, regRes, staffRes] = await Promise.all([
    supabaseAdmin
      .from('routers')
      .select('*, locations(id, name, address, latitude, longitude)')
      .eq('owner_id', userId)
      .eq('is_active', true)
      .order('created_at', { ascending: false }),
    supabaseAdmin
      .from('operator_registrations')
      .select('id, router_id, details, paid_until, verified_at')
      .eq('user_id', userId)
      .not('router_id', 'is', null),
    supabaseAdmin
      .from('operator_router_staff')
      .select('role, registration:operator_registrations(id, router_id, details, paid_until, verified_at)')
      .eq('user_id', userId),
  ]);

  if (ownedRes.error) throw ownedRes.error;

  const regByRouter = new Map();
  for (const reg of regRes.data || []) {
    if (reg.router_id) {
      regByRouter.set(reg.router_id, { registration_id: reg.id, role: 'owner' });
    }
  }

  const sharedRouterRoles = new Map();
  for (const row of staffRes.data || []) {
    const reg = row.registration;
    if (reg?.router_id && !regByRouter.has(reg.router_id)) {
      sharedRouterRoles.set(reg.router_id, { registration_id: reg.id, role: row.role });
    }
  }

  const byId = new Map();
  for (const r of ownedRes.data || []) {
    const meta = regByRouter.get(r.id) || { role: 'owner', registration_id: null };
    byId.set(r.id, sanitizeOperatorRouter(r, meta));
  }

  const missingSharedIds = [...sharedRouterRoles.keys()].filter((id) => !byId.has(id));
  if (missingSharedIds.length > 0) {
    const { data: sharedRouters } = await supabaseAdmin
      .from('routers')
      .select('*, locations(id, name, address, latitude, longitude)')
      .in('id', missingSharedIds)
      .eq('is_active', true);

    for (const r of sharedRouters || []) {
      const meta = sharedRouterRoles.get(r.id) || { role: 'viewer', registration_id: null };
      byId.set(r.id, sanitizeOperatorRouter(r, meta));
    }
  }

  return Array.from(byId.values());
}

/**
 * Verifies that `routerId` is owned by `userId` (or shared with an allowed staff role).
 * Returns `{ router, role }` or `null`. Never falls back to any platform default router.
 */
export async function getAuthorizedOperatorRouter(userId, routerId, { allowStaffRoles = [] } = {}) {
  if (!userId || !UUID_RE.test(String(routerId || ''))) return null;

  const { data: router, error } = await supabaseAdmin
    .from('routers')
    .select('*, locations(id, name, address, latitude, longitude)')
    .eq('id', routerId)
    .eq('is_active', true)
    .maybeSingle();

  if (error) throw error;
  if (!router) return null;

  if (router.owner_id === userId) {
    return { router, role: 'owner' };
  }

  if (allowStaffRoles.length > 0) {
    const { data: reg } = await supabaseAdmin
      .from('operator_registrations')
      .select('id')
      .eq('router_id', routerId)
      .maybeSingle();

    if (reg?.id) {
      const role = await operatorRole(userId, reg.id).catch(() => null);
      if (role && allowStaffRoles.includes(role)) {
        return { router, role, registrationId: reg.id };
      }
    }
  }

  return null;
}

export function resolveOperatorBaseUrl(request) {
  const host = new URL(request.url).hostname;
  if (['africannetwork.com.ng', 'www.africannetwork.com.ng'].includes(host)) {
    return 'https://www.africannetwork.com.ng';
  }
  return resolvePublicBaseUrl(request);
}

export function buildOperatorPollingScript(baseUrl, router) {
  const secret = router.polling_secret;
  if (!secret) throw new Error('Router polling secret is missing');
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  const hbUrl = escapeRouterOsString(`${cleanBase}/api/mikrotik/heartbeat?secret=${encodeURIComponent(secret)}&preserve_ip=1`);
  const pollUrl = escapeRouterOsString(`${cleanBase}/api/mikrotik/polling?secret=${encodeURIComponent(secret)}`);

  return [
    `# African Network Polling Agent — ${escapeRouterOsString(router.name || 'MikroTik')}`,
    `# Paste into WinBox -> New Terminal`,
    `/system identity set name="${escapeRouterOsString(router.identity || router.name || 'MikroTik')}"`,
    '/ip cloud set ddns-enabled=yes update-time=yes',
    ':do { /system ntp client set enabled=yes servers=216.239.35.0,1.1.1.1 } on-error={}',
    ':do { /system scheduler remove [find where name="an-polling-agent"] } on-error={}',
    ':do { /system script remove [find where name="an-polling-agent"] } on-error={}',
    `/system script add name="an-polling-agent" policy=read,write,test,ftp source={`,
    `  :do { /tool fetch url="${hbUrl}" mode=https check-certificate=no keep-result=no } on-error={}`,
    `  :do { /tool fetch url="${pollUrl}" dst-path="an-poll-task.rsc" mode=https check-certificate=no; :delay 1s; /import an-poll-task.rsc; :do { /file remove "an-poll-task.rsc" } on-error={} } on-error={}`,
    `}`,
    `/system scheduler add name="an-polling-agent" start-time=startup interval=1m on-event="/system script run an-polling-agent" policy=read,write,test,ftp disabled=no`,
    `/system script run an-polling-agent`,
  ].join('\n');
}
