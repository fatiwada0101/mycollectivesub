import { NextResponse } from 'next/server.js';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { validateUserAuth, userUnauthorizedResponse } from '@/lib/user-auth.js';
import { testConnection, getHotspotProfiles, getActiveSessions, getHotspotUsers } from '@/lib/mikrotik.js';
import {
  UUID_RE,
  getAuthorizedOperatorRouter,
  assertResolvedHostIsPublic,
  loadVpsBlockedIps,
} from '@/lib/operator-routers.js';

const reply = (body, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * GET /api/operators/routers/test-connection?router_id=<uuid>
 * Pings the individual operator's own MikroTik router (over WireGuard VPS tunnel or public REST/polling)
 * and updates live status, last_seen_at, model, and RouterOS version.
 */
export async function GET(request) {
  try {
    const user = await validateUserAuth(request);
    if (!user) return userUnauthorizedResponse('Sign in to check your router.');

    const routerId = String(new URL(request.url).searchParams.get('router_id') || '').trim();
    if (!UUID_RE.test(routerId)) {
      return reply({ connected: false, success: false, error: 'Choose one of your routers first.' }, 400);
    }

    const authz = await getAuthorizedOperatorRouter(user.id, routerId, {
      allowStaffRoles: ['owner', 'seller', 'viewer'],
    });
    if (!authz) {
      return reply({ connected: false, success: false, error: 'Router not found on your account.' }, 404);
    }

    const router = authz.router;

    if (router.connection_mode === 'polling') {
      const lastSeenMs = router.last_seen_at ? Date.parse(router.last_seen_at) : 0;
      const connected = Boolean(lastSeenMs && Date.now() - lastSeenMs < 5 * 60 * 1000);
      const nextStatus = connected ? 'online' : 'offline';
      if (router.status !== nextStatus) {
        await supabaseAdmin
          .from('routers')
          .update({ status: nextStatus, updated_at: new Date().toISOString() })
          .eq('id', router.id);
      }
      return reply({
        connected,
        success: true,
        connection_mode: 'polling',
        router_id: router.id,
        router_name: router.name,
        status: nextStatus,
        last_seen_at: router.last_seen_at,
        profiles: [],
        error: connected ? undefined : 'No recent heartbeat in the last 5 minutes.',
      });
    }

    if (!router.ip_address || ['pending_bootstrap', 'awaiting_vps'].includes(router.onboarding_status)) {
      return reply({
        connected: false,
        success: false,
        router_id: router.id,
        router_name: router.name,
        status: router.status || 'offline',
        error: 'Not online yet — paste the 1-line setup command in your MikroTik Terminal and wait ~10 seconds.',
      });
    }

    // For user-supplied manual direct routers (not managed by a platform VPS hub), verify host is still public
    if (!router.vps_hub_id) {
      const blockedIps = await loadVpsBlockedIps();
      try {
        await assertResolvedHostIsPublic(router.ip_address, { port: router.port || 443, blockedIps });
      } catch (ssrfErr) {
        return reply({ connected: false, success: false, error: ssrfErr.message }, 400);
      }
    }

    const result = await testConnection({ routerId: router.id, strict: true, skipLog: true });
    let profiles = [];
    let activeSessionsCount = null;
    let vouchersCount = null;
    if (result.connected) {
      if (['pending_bootstrap', 'pending_apply'].includes(router.onboarding_status)) {
        try {
          await supabaseAdmin
            .from('routers')
            .update({ onboarding_status: 'active', updated_at: new Date().toISOString() })
            .eq('id', router.id);
        } catch {}
      }
      const [pList, activeList, usersList] = await Promise.all([
        getHotspotProfiles(router.id).catch(() => null),
        getActiveSessions(router.id).catch(() => null),
        getHotspotUsers(router.id).catch(() => null),
      ]);
      if (Array.isArray(pList)) {
        profiles = pList.map((p) => p.name).filter(Boolean);
      }
      if (Array.isArray(activeList)) {
        activeSessionsCount = activeList.length;
      }
      if (Array.isArray(usersList)) {
        vouchersCount = usersList.filter((u) => u && u.name && u.name !== 'default-trial').length;
      }
    }

    return reply({
      ...result,
      router_id: router.id,
      router_name: router.name,
      connection_mode: router.connection_mode,
      profiles,
      plans_count: profiles.length,
      active_sessions_count: activeSessionsCount,
      vouchers_count: vouchersCount,
    });
  } catch (err) {
    return reply({ connected: false, success: false, error: err.message || 'Connection check failed.' }, 500);
  }
}
