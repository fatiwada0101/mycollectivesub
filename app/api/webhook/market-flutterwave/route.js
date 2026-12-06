import { timingSafeEqual } from 'node:crypto';
import { confirmMarketOrder, marketReference } from '@/lib/market-checkout.js';

export async function POST(request) {
  const secret = process.env.MARKET_FLUTTERWAVE_WEBHOOK_SECRET?.trim();
  const signature = Buffer.from(request.headers.get('verif-hash') || '');
  if (!secret) return Response.json({ error: 'Webhook unavailable' }, { status: 503 });
  const expected = Buffer.from(secret);
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const event = await request.json().catch(() => null);
  const reference = event?.data?.tx_ref;
  if (event?.event !== 'charge.completed' || event.data?.status !== 'successful' || !marketReference.test(reference || '')) {
    return Response.json({ ignored: true });
  }
  try {
    return await confirmMarketOrder(reference) ? Response.json({ paid: true }) : Response.json({ pending: true }, { status: 503 });
  } catch {
    return Response.json({ pending: true }, { status: 503 });
  }
}
