import { NextResponse } from 'next/server.js';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { userUnauthorizedResponse } from '@/lib/user-auth.js';
import {
  selectVpsHubWithCapacity,
  allocateRouterSlotForHub,
  registerRouterPeerOnVps,
  removeRouterPeerFromVps,
  testVpsHubConnection,
  isValidWgPublicKey,
  DEFAULT_WG_SUBNET,
} from '@/lib/vps-hub.js';
import {
  generateApiPassword,
  generateBootstrapToken,
  hashBootstrapToken,
} from '@/lib/zero-touch-onboarding.js';
import {
  UUID_RE,
  authenticateOperatorRequest,
  ensureOperatorProfile,
  getAuthorizedOperatorRouter,
  sanitizeOperatorRouter,
  resolveOperatorBaseUrl,
} from '@/lib/operator-routers.js';
import { logger } from '@/lib/logger.js';

const reply = (body, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

async function ensureHubWgKey(hub) {
  if (!hub || hub.wg_public_key) return hub;
  const health = await testVpsHubConnection(hub);
  if (!health.wgPublicKey) {
    throw new Error(`Cloud server "${hub.name}" did not return a WireGuard public key.`);
  }
  const updatedHub = {
    ...hub,
    wg_public_key: health.wgPublicKey,
    wg_port: health.wgPort || hub.wg_port,
    wg_subnet: health.wgSubnet || hub.wg_subnet,
  };
  await supabaseAdmin
    .from('vps_hubs')
    .update({ wg_public_key: health.wgPublicKey, status: 'online', last_health_at: new Date().toISOString() })
    .eq('id', hub.id);
  return updatedHub;
}

async function resolveHubAndSlot() {
  let hub = null;
  let slot = null;
  try {
    const selection = await selectVpsHubWithCapacity(null, { allowOverflow: true });
    hub = await ensureHubWgKey(selection.hub);
    slot = await allocateRouterSlotForHub(hub);
  } catch (hubErr) {
    if (/No active VPS hub/i.test(hubErr.message || '')) {
      hub = null;
      slot = null;
    } else {
      throw hubErr;
    }
  }
  return { hub, slot };
}

/**
 * Finds the SAME physical router already owned by this operator.
 * Matching is by stable identity ONLY (never by name) so a new router can never overwrite another:
 *   1. Hardware serial number (survives factory reset)
 *   2. WireGuard public key (same router retrying setup)
 */
async function findOwnedRouterToReconnect(ownerId, { wgPublicKey = '', hardwareSerial = '' } = {}) {
  try {
    const table = supabaseAdmin.from('routers');
    if (typeof table?.select !== 'function') return null;
    const query = table.select('*');
    if (typeof query?.eq !== 'function') return null;
    const { data: ownedRouters, error } = await query.eq('owner_id', ownerId);
    if (error || !Array.isArray(ownedRouters) || ownedRouters.length === 0) return null;

    const serial = String(hardwareSerial || '').trim().toUpperCase();
    if (serial) {
      const bySerial = ownedRouters.find((r) => r && r.hardware_serial && String(r.hardware_serial).toUpperCase() === serial);
      if (bySerial) return bySerial;
    }
    const cleanKey = String(wgPublicKey || '').trim();
    if (cleanKey) {
      const byKey = ownedRouters.find((r) => r && r.wg_public_key && r.wg_public_key === cleanKey);
      if (byKey) return byKey;
    }
    return null;
  } catch {
    return null;
  }
}

const DEFAULTS_APPLIED = {
  expiry_policy: 'first_login',
  offline_wall_clock_expiry: true,
  mac_cookie_auto_reconnect: true,
  mac_cookie_timeout: '4w2d',
  sweep_interval: '10s',
};

/**
 * POST /api/operators/routers/onboard
 * Individual self-service Zero-Touch Router Onboarding supporting BOTH flows:
 *   1. mode = "local_connector": MikroTicket-style direct Wi-Fi setup (from Android APK
 *      or Local Wi-Fi Bridge) — registers router WireGuard public key directly on the VPS Hub
 *      (ZERO SSH) and returns `{ router, vps, credentials, polling_secret }`.
 *   2. mode = "bootstrap_script" (default): Single-use 60-minute 1-line `/tool fetch` script.
 */
export async function POST(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const body = await request.json().catch(() => ({}));
    const mode = body.mode === 'local_connector' ? 'local_connector' : 'bootstrap_script';
    const existingRouterId = body.router_id && UUID_RE.test(body.router_id) ? body.router_id : null;
    const rawPreset = String(body.setup_preset || '').trim();
    const setupPreset = ['existing', 'quick_ticket', 'african_network'].includes(rawPreset)
      ? rawPreset
      : (body.preserve_existing === false ? 'quick_ticket' : 'existing');
    const preserveExisting = setupPreset === 'existing' && body.preserve_existing !== false;
    const cleanDnsServers = typeof body.dns_servers === 'string'
      ? body.dns_servers
          .split(/[\s,;]+/)
          .map((s) => s.trim())
          .filter((ip) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip))
          .slice(0, 4)
          .join(',')
      : '';
    const presetQuery = [
      preserveExisting ? '' : 'preserve=0',
      setupPreset !== 'existing' ? `preset=${setupPreset}` : '',
      cleanDnsServers && setupPreset !== 'existing' ? `dns=${cleanDnsServers}` : '',
    ].filter(Boolean).join('&');
    const baseUrl = resolveOperatorBaseUrl(request);
    const nowIso = new Date().toISOString();

    // ── MODE A: MikroTicket-Style Local Wi-Fi Auto-Setup (Zero WinBox, Zero SSH) ──
    if (mode === 'local_connector') {
      const wgPublicKey = String(body.wg_public_key || '').trim();
      if (!isValidWgPublicKey(wgPublicKey)) {
        return reply(
          { success: false, error: 'Valid 44-character WireGuard public key is required for local Wi-Fi setup.' },
          400
        );
      }

      const rawDns = body.dns_name !== undefined
        ? String(body.dns_name || 'hotspot.mycollectivesub.net').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '') || 'hotspot.mycollectivesub.net'
        : null;
      const requestedName = String(body.router_name || body.name || '').trim().slice(0, 100);
      const hardwareSerial = /^[A-Za-z0-9-]{4,40}$/.test(String(body.hardware_serial || '').trim())
        ? String(body.hardware_serial).trim().toUpperCase()
        : '';

      let existing = null;
      let autoReconnected = false;
      if (existingRouterId) {
        const authz = await getAuthorizedOperatorRouter(user.id, existingRouterId);
        if (!authz || authz.role !== 'owner') {
          return reply({ success: false, error: 'Router not found on your account.' }, 404);
        }
        existing = authz.router;
      } else {
        const matched = await findOwnedRouterToReconnect(user.id, {
          wgPublicKey,
          hardwareSerial,
        });
        if (matched) {
          existing = matched;
          autoReconnected = true;
        }
      }

      if (existing) {
        let hub = null;
        let tunnelIp = existing.wg_tunnel_ip || null;
        let externalPort = Number(existing.port) || null;

        if (existing.vps_hub_id && tunnelIp && externalPort && externalPort !== 443) {
          const { data: assignedHub } = await supabaseAdmin
            .from('vps_hubs')
            .select('*')
            .eq('id', existing.vps_hub_id)
            .maybeSingle();
          if (assignedHub?.is_active) {
            hub = await ensureHubWgKey(assignedHub);
          }
        }

        if (!hub) {
          const resolved = await resolveHubAndSlot();
          hub = resolved.hub;
          if (hub && resolved.slot) {
            tunnelIp = resolved.slot.wg_tunnel_ip;
            externalPort = Number(resolved.slot.external_port);
          }
        }

        if (!hub || !tunnelIp || !externalPort) {
          return reply(
            { success: false, error: 'No active Cloud VPS hub is available right now. Please try again shortly.' },
            503
          );
        }

        const resolvedName = requestedName || existing.name;
        const apiUsername = existing.username || 'mycollectivesub';
        const apiPassword = existing.password || generateApiPassword(20);
        const pollingSecret = existing.polling_secret || generateBootstrapToken().slice(0, 48);

        await registerRouterPeerOnVps(hub, {
          publicKey: wgPublicKey,
          tunnelIp,
          externalPort,
          targetPort: 443,
          routerName: resolvedName,
        });

        const updateBase = {
            name: resolvedName,
            identity: String(body.identity || existing.identity || resolvedName).trim().slice(0, 100),
            ...(rawDns ? { dns_name: rawDns } : {}),
            connection_mode: 'direct',
            vps_hub_id: hub.id,
            ip_address: hub.public_ip,
            port: externalPort,
            wg_tunnel_ip: tunnelIp,
            wg_public_key: wgPublicKey,
            username: apiUsername,
            password: apiPassword,
            use_ssl: true,
            polling_secret: pollingSecret,
            onboarding_status: 'pending_apply',
            status: 'offline',
            bootstrap_token_hash: null,
            bootstrap_expires_at: null,
            updated_at: nowIso,
        };
        const runUpdate = (patch) => supabaseAdmin
          .from('routers')
          .update(patch)
          .eq('id', existing.id)
          .eq('owner_id', user.id)
          .select('*, locations(id, name, address, latitude, longitude)')
          .single();
        let { data: updatedRouter, error: updateErr } = await runUpdate(
          hardwareSerial ? { ...updateBase, hardware_serial: hardwareSerial } : updateBase
        );
        if (updateErr && hardwareSerial && /hardware_serial/i.test(String(updateErr.message || ''))) {
          // Column not migrated yet: keep working (WireGuard-key matching only)
          ({ data: updatedRouter, error: updateErr } = await runUpdate(updateBase));
        }

        if (updateErr) {
          await removeRouterPeerFromVps(hub, {
            publicKey: wgPublicKey,
            tunnelIp,
            externalPort,
            targetPort: 443,
          }).catch(() => {});
          throw updateErr;
        }

        if (existing.wg_public_key && existing.wg_public_key !== wgPublicKey && existing.vps_hub_id === hub.id) {
          await removeRouterPeerFromVps(hub, {
            publicKey: existing.wg_public_key,
            tunnelIp: existing.wg_tunnel_ip || tunnelIp,
            externalPort: Number(existing.port) || externalPort,
            targetPort: 443,
          }).catch(() => {});
        }

        return reply({
          success: true,
          mode: 'local_connector',
          reconnected: true,
          auto_reconnected: autoReconnected,
          router: sanitizeOperatorRouter(updatedRouter),
          vps: {
            id: hub.id,
            name: hub.name,
            public_ip: hub.public_ip,
            wg_port: Number(hub.wg_port) || 51820,
            wg_public_key: hub.wg_public_key,
            wg_subnet: hub.wg_subnet || DEFAULT_WG_SUBNET,
            wg_tunnel_ip: tunnelIp,
            external_port: externalPort,
          },
          credentials: { username: apiUsername, password: apiPassword },
          polling_secret: pollingSecret,
          defaults_applied: DEFAULTS_APPLIED,
        });
      }

      const routerName = requestedName;
      const identity = String(body.identity || routerName).trim().slice(0, 100);
      const locationId = body.location_id && UUID_RE.test(body.location_id) ? body.location_id : null;
      const dnsName = rawDns || 'hotspot.mycollectivesub.net';

      if (!routerName) {
        return reply({ success: false, error: 'Router name is required.' }, 400);
      }

      if (locationId) {
        const { data: loc } = await supabaseAdmin
          .from('locations')
          .select('id')
          .eq('id', locationId)
          .eq('owner_id', user.id)
          .maybeSingle();
        if (!loc) {
          return reply({ success: false, error: 'Selected location does not belong to your account.' }, 403);
        }
      }

      await ensureOperatorProfile(user);
      const { hub, slot } = await resolveHubAndSlot();
      if (!hub || !slot) {
        return reply(
          { success: false, error: 'No active Cloud VPS hub is available right now. Please try again shortly.' },
          503
        );
      }

      const apiUsername = 'mycollectivesub';
      const apiPassword = generateApiPassword(20);
      const pollingSecret = generateBootstrapToken().slice(0, 48);

      await registerRouterPeerOnVps(hub, {
        publicKey: wgPublicKey,
        tunnelIp: slot.wg_tunnel_ip,
        externalPort: slot.external_port,
        targetPort: 443,
        routerName,
      });

      const insertBase = {
          owner_id: user.id,
          name: routerName,
          identity,
          location_id: locationId,
          connection_mode: 'direct',
          ip_address: hub.public_ip,
          port: Number(slot.external_port),
          username: apiUsername,
          password: apiPassword,
          use_ssl: true,
          dns_name: dnsName,
          hotspot_server_name: 'hotspot1',
          status: 'offline',
          is_active: true,
          vps_hub_id: hub.id,
          wg_tunnel_ip: slot.wg_tunnel_ip,
          wg_public_key: wgPublicKey,
          polling_secret: pollingSecret,
          onboarding_status: 'pending_apply',
      };
      const runInsert = (row) => supabaseAdmin
        .from('routers')
        .insert(row)
        .select('*, locations(id, name, address, latitude, longitude)')
        .single();
      let { data: savedRouter, error: insertErr } = await runInsert(
        hardwareSerial ? { ...insertBase, hardware_serial: hardwareSerial } : insertBase
      );
      if (insertErr && hardwareSerial && /hardware_serial/i.test(String(insertErr.message || ''))) {
        ({ data: savedRouter, error: insertErr } = await runInsert(insertBase));
      }

      if (insertErr) {
        await removeRouterPeerFromVps(hub, {
          publicKey: wgPublicKey,
          tunnelIp: slot.wg_tunnel_ip,
          externalPort: slot.external_port,
          targetPort: 443,
        }).catch(() => {});
        throw insertErr;
      }

      return reply({
        success: true,
        mode: 'local_connector',
        reconnected: false,
        router: sanitizeOperatorRouter(savedRouter),
        vps: {
          id: hub.id,
          name: hub.name,
          public_ip: hub.public_ip,
          wg_port: Number(hub.wg_port) || 51820,
          wg_public_key: hub.wg_public_key,
          wg_subnet: hub.wg_subnet || DEFAULT_WG_SUBNET,
          wg_tunnel_ip: slot.wg_tunnel_ip,
          external_port: Number(slot.external_port),
        },
        credentials: { username: apiUsername, password: apiPassword },
        polling_secret: pollingSecret,
        defaults_applied: DEFAULTS_APPLIED,
      }, 201);
    }

    // ── MODE B: 1-Line Cloud Bootstrap Script ──
    const rawToken = generateBootstrapToken();
    const tokenHash = hashBootstrapToken(rawToken);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    // Refresh setup command for an existing owned router (explicit router_id or matching offline/same-name router)
    const bootstrapRequestedName = String(body.router_name || body.name || '').trim().slice(0, 100);
    let bootstrapExisting = null;
    if (existingRouterId) {
      const authz = await getAuthorizedOperatorRouter(user.id, existingRouterId);
      if (!authz || authz.role !== 'owner') {
        return reply({ success: false, error: 'Router not found on your account.' }, 404);
      }
      bootstrapExisting = authz.router;
    }

    if (bootstrapExisting) {
      const existing = bootstrapExisting;
      let hub = null;
      let slotUpdates = {};

      if (existing.vps_hub_id) {
        const { data: assignedHub } = await supabaseAdmin
          .from('vps_hubs')
          .select('id, name, public_ip, wg_subnet, is_active')
          .eq('id', existing.vps_hub_id)
          .maybeSingle();
        if (assignedHub?.is_active) hub = assignedHub;
      }

      if (!hub) {
        const resolved = await resolveHubAndSlot();
        hub = resolved.hub;
        if (hub && resolved.slot) {
          slotUpdates = {
            vps_hub_id: hub.id,
            ip_address: hub.public_ip,
            port: Number(resolved.slot.external_port),
            wg_tunnel_ip: resolved.slot.wg_tunnel_ip,
          };
        }
      }

      const apiUsername = existing.username || 'mycollectivesub';
      const apiPassword = existing.password || generateApiPassword(20);
      const pollingSecret = existing.polling_secret || generateBootstrapToken().slice(0, 48);

      const { data: updatedRouter, error: updateErr } = await supabaseAdmin
        .from('routers')
        .update({
          connection_mode: 'direct',
          username: apiUsername,
          password: apiPassword,
          use_ssl: true,
          polling_secret: pollingSecret,
          onboarding_status: 'pending_bootstrap',
          bootstrap_token_hash: tokenHash,
          bootstrap_expires_at: expiresAt,
          updated_at: new Date().toISOString(),
          ...slotUpdates,
        })
        .eq('id', existing.id)
        .eq('owner_id', user.id)
        .select('*, locations(id, name, address, latitude, longitude)')
        .single();

      if (updateErr) throw updateErr;

      const scriptUrl = `${baseUrl}/api/onboarding/bootstrap?token=${rawToken}${presetQuery ? `&${presetQuery}` : ''}`;
      const oneLineCommand = `/tool fetch url="${scriptUrl}" dst-path="mcs-onboard.rsc" mode=https check-certificate=no; /import mcs-onboard.rsc; /file remove mcs-onboard.rsc`;

      return reply({
        success: true,
        mode: 'bootstrap_script',
        awaiting_vps: !hub,
        router: sanitizeOperatorRouter(updatedRouter),
        vps: hub
          ? {
              name: hub.name,
              wg_subnet: hub.wg_subnet || DEFAULT_WG_SUBNET,
              wg_tunnel_ip: updatedRouter.wg_tunnel_ip,
              external_port: Number(updatedRouter.port),
            }
          : null,
        bootstrap: {
          expires_at: expiresAt,
          script_url: scriptUrl,
          one_line_command: oneLineCommand,
        },
      });
    }

    // Create a brand new owned router
    const routerName = String(body.router_name || body.name || '').trim().slice(0, 100);
    const identity = String(body.identity || routerName).trim().slice(0, 100);
    const locationId = body.location_id && UUID_RE.test(body.location_id) ? body.location_id : null;
    const dnsName =
      String(body.dns_name || 'hotspot.mycollectivesub.net')
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '') || 'hotspot.mycollectivesub.net';

    if (!routerName) {
      return reply({ success: false, error: 'Router name is required.' }, 400);
    }

    if (locationId) {
      const { data: loc } = await supabaseAdmin
        .from('locations')
        .select('id')
        .eq('id', locationId)
        .eq('owner_id', user.id)
        .maybeSingle();
      if (!loc) {
        return reply({ success: false, error: 'Selected location does not belong to your account.' }, 403);
      }
    }

    await ensureOperatorProfile(user);
    const { hub, slot } = await resolveHubAndSlot();

    const apiUsername = 'mycollectivesub';
    const apiPassword = generateApiPassword(20);
    const pollingSecret = generateBootstrapToken().slice(0, 48);

    const { data: pendingRouter, error: pendingErr } = await supabaseAdmin
      .from('routers')
      .insert({
        owner_id: user.id,
        name: routerName,
        identity,
        location_id: locationId,
        connection_mode: 'direct',
        ip_address: hub?.public_ip || null,
        port: Number(slot?.external_port) || 443,
        username: apiUsername,
        password: apiPassword,
        use_ssl: true,
        dns_name: dnsName,
        hotspot_server_name: 'hotspot1',
        status: 'offline',
        is_active: true,
        vps_hub_id: hub?.id || null,
        wg_tunnel_ip: slot?.wg_tunnel_ip || null,
        polling_secret: pollingSecret,
        onboarding_status: 'pending_bootstrap',
        bootstrap_token_hash: tokenHash,
        bootstrap_expires_at: expiresAt,
      })
      .select('*, locations(id, name, address, latitude, longitude)')
      .single();

    if (pendingErr) throw pendingErr;

    const scriptUrl = `${baseUrl}/api/onboarding/bootstrap?token=${rawToken}${preserveExisting ? '' : '&preserve=0'}`;
    const oneLineCommand = `/tool fetch url="${scriptUrl}" dst-path="mcs-onboard.rsc" mode=https check-certificate=no; /import mcs-onboard.rsc; /file remove mcs-onboard.rsc`;

    return reply({
      success: true,
      mode: 'bootstrap_script',
      awaiting_vps: !hub,
      router: sanitizeOperatorRouter(pendingRouter),
      vps: hub
        ? {
            name: hub.name,
            wg_subnet: hub.wg_subnet || DEFAULT_WG_SUBNET,
            wg_tunnel_ip: slot.wg_tunnel_ip,
            external_port: Number(slot.external_port),
          }
        : null,
      bootstrap: {
        expires_at: expiresAt,
        script_url: scriptUrl,
        one_line_command: oneLineCommand,
      },
      defaults_applied: {
        expiry_policy: 'first_login',
        offline_wall_clock_expiry: true,
        mac_cookie_auto_reconnect: true,
        mac_cookie_timeout: '4w2d',
        sweep_interval: '10s',
      },
    }, 201);
  } catch (err) {
    logger.error('POST /api/operators/routers/onboard error:', { error: err.message });
    return reply({ success: false, error: err.message || 'Could not generate router setup command.' }, 500);
  }
}
