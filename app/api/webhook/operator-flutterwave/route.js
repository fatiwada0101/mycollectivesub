import { timingSafeEqual } from 'node:crypto';
import { operatorFlutterwaveKey, operatorReferencePrefix, recordFlutterwaveOperatorFailure, settleFlutterwaveOperatorPayment, verifyOperatorFlutterwave } from '@/lib/operator-billing.js';

export async function POST(request) {
  const secret = process.env.OPERATOR_FLUTTERWAVE_WEBHOOK_SECRET?.trim();
  const key = await operatorFlutterwaveKey();
  if (!secret || !key) return Response.json({ error: 'Webhook unavailable.' }, { status: 503 });
  const received = Buffer.from(request.headers.get('verif-hash') || '');
  const expected = Buffer.from(secret);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return Response.json({ error: 'Invalid webhook signature.' }, { status: 401 });
  }
  const event = await request.json().catch(() => null);
  const reference = event?.data?.tx_ref;
  if (event?.event !== 'charge.completed' || !['successful', 'failed'].includes(event.data?.status)
    || typeof reference !== 'string' || !reference.startsWith(operatorReferencePrefix)) return Response.json({ ignored: true });
  try {
    const transaction = await verifyOperatorFlutterwave(reference, key);
    if (!transaction) return Response.json({ error: 'Awaiting transaction verification.' }, { status: 503 });
    if (transaction.status === 'failed') {
      if (event.data.status === 'successful') return Response.json({ error: 'Awaiting successful transaction verification.' }, { status: 503 });
      return Response.json({ failed: await recordFlutterwaveOperatorFailure(reference, transaction) });
    }
    const paidUntil = await settleFlutterwaveOperatorPayment(reference, transaction);
    return Response.json({ settled: Boolean(paidUntil) });
  } catch {
    return Response.json({ error: 'Settlement temporarily unavailable.' }, { status: 503 });
  }
}
