import { NextResponse } from 'next/server.js';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { validateUserAuth, userUnauthorizedResponse } from '@/lib/user-auth.js';
import { sanitizeMikroTikConfig } from '@/lib/mikrotik.js';
import { removeRouterPeerFromVps } from '@/lib/vps-hub.js';
import { generateBootstrapToken } from '@/lib/zero-touch-onboarding.js';
import {
  UUID_RE,
  authenticateOperatorRequest,
  ensureOperatorProfile,
  listUserRouters,
  getAuthorizedOperatorRouter,
  sanitizeOperatorRouter,
  assertResolvedHostIsPublic,
  loadVpsBlockedIps,
  buildOperatorPollingScript,
  resolveOperatorBaseUrl,
} from '@/lib/operator-routers.js';
import { logger } from '@/lib/logger.js';

const reply = (body, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  try {
    const user = await validateUserAuth(request);
    if (!user) return userUnauthorizedResponse('Sign in to view your routers.');
    const routers = await listUserRouters(user.id);
    return reply({
      success: true,
      emailVerified: Boolean(user.email_confirmed_at),
      routers,
    });
  } catch (err) {
    logger.error('GET /api/operators/routers error:', { error: err.message });
    return reply({ success: false, error: 'Could not load your routers.' }, 500);
  }
}

export async function POST(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const body = await request.json().catch(() => ({}));
    const name = String(body.name || '').trim().slice(0, 100);
    const identity = String(body.identity || name).trim().slice(0, 100);
    const locationId = body.location_id && UUID_RE.test(body.location_id) ? body.location_id : null;
    const mode = body.connection_mode === 'polling' ? 'polling' : 'direct';

    if (!name || !identity) {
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

    const sanitized = sanitizeMikroTikConfig({
      ip: body.ip_address,
      port: body.port,
      user: body.username,
      pass: body.password,
      use_ssl: body.use_ssl,
      hotspot_url: body.dns_name,
    });

    const portNum = parseInt(sanitized.port, 10) || (sanitized.use_ssl ? 443 : 80);

    if (mode === 'direct') {
      const blockedIps = await loadVpsBlockedIps();
      try {
        sanitized.ip = await assertResolvedHostIsPublic(sanitized.ip, { port: portNum, blockedIps });
      } catch (ssrfErr) {
        return reply({ success: false, error: ssrfErr.message }, 400);
      }
      if (!sanitized.pass) {
        return reply({ success: false, error: 'Router API password is required for direct connections.' }, 400);
      }
    }

    await ensureOperatorProfile(user);

    const pollingSecret = generateBootstrapToken().slice(0, 48);
    const { data: saved, error } = await supabaseAdmin
      .from('routers')
      .insert({
        owner_id: user.id,
        name,
        identity,
        location_id: locationId,
        connection_mode: mode,
        ip_address: mode === 'direct' ? sanitized.ip : null,
        port: portNum,
        username: sanitized.user || 'admin',
        password: sanitized.pass || '',
        use_ssl: sanitized.use_ssl !== false,
        dns_name: sanitized.hotspot_url || 'hotspot.mycollectivesub.net',
        hotspot_server_name: String(body.hotspot_server_name || 'hotspot1').trim() || 'hotspot1',
        polling_secret: pollingSecret,
        onboarding_status: mode === 'polling' ? 'manual_polling' : 'manual',
        status: 'offline',
        is_active: true,
      })
      .select('*, locations(id, name, address, latitude, longitude)')
      .single();

    if (error) throw error;

    const pollingScript =
      mode === 'polling'
        ? buildOperatorPollingScript(resolveOperatorBaseUrl(request), saved)
        : undefined;

    return reply({
      success: true,
      router: sanitizeOperatorRouter(saved),
      ...(pollingScript ? { polling_script: pollingScript } : {}),
    }, 201);
  } catch (err) {
    logger.error('POST /api/operators/routers error:', { error: err.message });
    return reply({ success: false, error: err.message || 'Could not add router.' }, 500);
  }
}

export async function PUT(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const body = await request.json().catch(() => ({}));
    const id = String(body.id || '').trim();
    if (!UUID_RE.test(id)) {
      return reply({ success: false, error: 'Valid router ID is required.' }, 400);
    }

    const authz = await getAuthorizedOperatorRouter(user.id, id);
    if (!authz || authz.role !== 'owner') {
      return reply({ success: false, error: 'Router not found on your account.' }, 404);
    }
    const existing = authz.router;

    const updates = { updated_at: new Date().toISOString() };
    if (body.name !== undefined) {
      const cleanName = String(body.name || '').trim().slice(0, 100);
      if (!cleanName) return reply({ success: false, error: 'Router name cannot be empty.' }, 400);
      updates.name = cleanName;
    }
    if (body.identity !== undefined) {
      const cleanId = String(body.identity || '').trim().slice(0, 100);
      if (cleanId) updates.identity = cleanId;
    }
    if (body.location_id !== undefined) {
      if (!body.location_id) {
        updates.location_id = null;
      } else if (UUID_RE.test(body.location_id)) {
        const { data: loc } = await supabaseAdmin
          .from('locations')
          .select('id')
          .eq('id', body.location_id)
          .eq('owner_id', user.id)
          .maybeSingle();
        if (!loc) return reply({ success: false, error: 'Location does not belong to your account.' }, 403);
        updates.location_id = body.location_id;
      }
    }
    if (body.dns_name !== undefined) {
      updates.dns_name = String(body.dns_name || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '') || 'hotspot.mycollectivesub.net';
    }
    if (body.hotspot_server_name !== undefined) {
      updates.hotspot_server_name = String(body.hotspot_server_name || '').trim() || 'hotspot1';
    }

    // Managed WireGuard tunnel endpoints cannot have their VPS IP/port overridden by the user
    if (!existing.vps_hub_id) {
      if (body.connection_mode !== undefined) {
        updates.connection_mode = body.connection_mode === 'polling' ? 'polling' : 'direct';
      }
      const nextMode = updates.connection_mode || existing.connection_mode;
      if (body.ip_address !== undefined || body.port !== undefined || body.use_ssl !== undefined) {
        const sanitized = sanitizeMikroTikConfig({
          ip: body.ip_address !== undefined ? body.ip_address : existing.ip_address,
          port: body.port !== undefined ? body.port : existing.port,
          use_ssl: body.use_ssl !== undefined ? body.use_ssl : existing.use_ssl,
          hotspot_url: updates.dns_name || existing.dns_name,
        });
        const nextPort = parseInt(sanitized.port, 10) || 443;
        if (nextMode === 'direct' && sanitized.ip) {
          const blockedIps = await loadVpsBlockedIps();
          try {
            sanitized.ip = await assertResolvedHostIsPublic(sanitized.ip, { port: nextPort, blockedIps });
          } catch (ssrfErr) {
            return reply({ success: false, error: ssrfErr.message }, 400);
          }
        }
        updates.ip_address = nextMode === 'direct' ? (sanitized.ip || null) : null;
        updates.port = nextPort;
        updates.use_ssl = sanitized.use_ssl !== false;
      }
      if (body.username !== undefined) updates.username = String(body.username || '').trim() || 'admin';
      if (typeof body.password === 'string' && body.password.trim()) updates.password = body.password.trim();
    }

    const { data: updated, error } = await supabaseAdmin
      .from('routers')
      .update(updates)
      .eq('id', id)
      .eq('owner_id', user.id)
      .select('*, locations(id, name, address, latitude, longitude)')
      .single();

    if (error) throw error;
    return reply({ success: true, router: sanitizeOperatorRouter(updated) });
  } catch (err) {
    logger.error('PUT /api/operators/routers error:', { error: err.message });
    return reply({ success: false, error: err.message || 'Could not update router.' }, 500);
  }
}

export async function DELETE(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const id = String(new URL(request.url).searchParams.get('id') || '').trim();
    if (!UUID_RE.test(id)) {
      return reply({ success: false, error: 'Valid router ID is required.' }, 400);
    }

    const authz = await getAuthorizedOperatorRouter(user.id, id);
    if (!authz || authz.role !== 'owner') {
      return reply({ success: false, error: 'Router not found on your account.' }, 404);
    }
    const existing = authz.router;

    // Prevent deleting a router still referenced by an operator_registration unless unlinked cleanly
    const { data: linkedReg } = await supabaseAdmin
      .from('operator_registrations')
      .select('id')
      .eq('router_id', id)
      .maybeSingle();
    if (linkedReg) {
      return reply({
        success: false,
        error: 'This router is linked to an operator business registration and cannot be deleted directly.',
      }, 409);
    }

    if (existing.vps_hub_id && existing.wg_public_key) {
      try {
        const { data: hub } = await supabaseAdmin
          .from('vps_hubs')
          .select('*')
          .eq('id', existing.vps_hub_id)
          .maybeSingle();
        if (hub) {
          await removeRouterPeerFromVps(hub, {
            publicKey: existing.wg_public_key,
            tunnelIp: existing.wg_tunnel_ip,
            externalPort: existing.port,
          });
        }
      } catch (vpsErr) {
        logger.warn('Non-fatal VPS peer cleanup warning on operator router delete:', { error: vpsErr.message });
      }
    }

    const { error } = await supabaseAdmin
      .from('routers')
      .delete()
      .eq('id', id)
      .eq('owner_id', user.id);

    if (error) throw error;
    return reply({ success: true });
  } catch (err) {
    logger.error('DELETE /api/operators/routers error:', { error: err.message });
    return reply({ success: false, error: err.message || 'Could not remove router.' }, 500);
  }
}
