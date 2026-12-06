import { NextResponse } from 'next/server.js';
import { userUnauthorizedResponse } from '@/lib/user-auth.js';
import {
  UUID_RE,
  authenticateOperatorRequest,
  getAuthorizedOperatorRouter,
  buildOperatorPollingScript,
  resolveOperatorBaseUrl,
} from '@/lib/operator-routers.js';

export async function GET(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const routerId = String(new URL(request.url).searchParams.get('router_id') || '').trim();
    if (!UUID_RE.test(routerId)) {
      return NextResponse.json({ success: false, error: 'Valid router_id is required.' }, { status: 400 });
    }

    const authz = await getAuthorizedOperatorRouter(user.id, routerId);
    if (!authz || authz.role !== 'owner') {
      return NextResponse.json({ success: false, error: 'Router not found on your account.' }, { status: 404 });
    }

    const script = buildOperatorPollingScript(resolveOperatorBaseUrl(request), authz.router);
    return NextResponse.json({ success: true, script }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}
