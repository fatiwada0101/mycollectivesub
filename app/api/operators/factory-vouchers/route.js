import { NextResponse } from 'next/server.js';
import { validateUserAuth, userUnauthorizedResponse } from '@/lib/user-auth.js';
import { validateBody, voucherGenerateSchema } from '@/lib/schemas.js';
import {
  UUID_RE,
  authenticateOperatorRequest,
  listUserRouters,
  getAuthorizedOperatorRouter,
  assertResolvedHostIsPublic,
  loadVpsBlockedIps,
} from '@/lib/operator-routers.js';
import {
  provisionRouterVoucherBatch,
  listRouterVoucherBatches,
  deleteRouterVoucherOrBatch,
} from '@/lib/voucher-factory.js';

const reply = (body, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * GET /api/operators/factory-vouchers?batch_id=...&router_id=...
 * Lists voucher batches or batch details strictly scoped to the signed-in operator's routers.
 */
export async function GET(request) {
  try {
    const user = await validateUserAuth(request);
    if (!user) return userUnauthorizedResponse('Sign in to view voucher batches.');

    const { searchParams } = new URL(request.url);
    const batchId = searchParams.get('batch_id')?.trim() || '';
    const filterRouterId = searchParams.get('router_id')?.trim() || '';

    const userRouters = await listUserRouters(user.id);
    const allowedRouterIds = userRouters.map((r) => r.id);

    const result = await listRouterVoucherBatches({
      allowedRouterIds,
      filterRouterId,
      batchId,
    });
    return reply(result);
  } catch (err) {
    return reply({ success: false, error: err.message || 'Could not load voucher batches.' }, 500);
  }
}

/**
 * POST /api/operators/factory-vouchers
 * Provisions a Voucher Factory batch directly onto the individual operator's selected MikroTik router.
 */
export async function POST(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const { data: body, error: validationError } = await validateBody(voucherGenerateSchema, request);
    if (validationError) return validationError;

    const routerId = body.router_id;
    if (!routerId || !UUID_RE.test(routerId)) {
      return reply({ success: false, error: 'Select one of your connected routers first.' }, 400);
    }

    const authz = await getAuthorizedOperatorRouter(user.id, routerId, {
      allowStaffRoles: ['owner', 'seller'],
    });
    if (!authz) {
      return reply({ success: false, error: 'Selected router was not found on your account.' }, 404);
    }

    const router = authz.router;
    if (router.connection_mode === 'direct' && router.ip_address && !router.vps_hub_id) {
      const blockedIps = await loadVpsBlockedIps();
      try {
        await assertResolvedHostIsPublic(router.ip_address, { port: router.port || 443, blockedIps });
      } catch (ssrfErr) {
        return reply({ success: false, error: ssrfErr.message }, 400);
      }
    }

    const result = await provisionRouterVoucherBatch({
      router,
      userId: user.id,
      body,
    });

    return reply(result, result.generated > 0 ? 200 : 502);
  } catch (err) {
    const status = err.status || 502;
    return reply({ success: false, error: err.message || 'Failed to generate vouchers.' }, status);
  }
}

/**
 * DELETE /api/operators/factory-vouchers
 * Removes a generated voucher or batch from both the operator's MikroTik router and Supabase.
 */
export async function DELETE(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const body = await request.json().catch(() => ({}));
    const voucherId = body.voucher_id && UUID_RE.test(body.voucher_id) ? body.voucher_id : null;
    const batchId = typeof body.batch_id === 'string' && body.batch_id.trim() ? body.batch_id.trim() : null;

    if (!voucherId && !batchId) {
      return reply({ success: false, error: 'Either voucher_id or batch_id is required.' }, 400);
    }

    const userRouters = await listUserRouters(user.id);
    const ownedRouterIds = userRouters.filter((r) => r.role === 'owner').map((r) => r.id);

    const result = await deleteRouterVoucherOrBatch({
      allowedRouterIds: ownedRouterIds,
      voucherId,
      batchId,
    });

    if (!result.success) {
      return reply({ success: false, error: result.error }, result.status || 404);
    }
    return reply(result);
  } catch (err) {
    return reply({ success: false, error: err.message || 'Failed to delete vouchers.' }, 500);
  }
}
