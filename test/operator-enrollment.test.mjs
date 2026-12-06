import { readFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import vm from 'node:vm';
import { timingSafeEqual } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { operatorConnectionScript } from '../lib/operator-router-connection.js';

test('owner setup sends a private key over verified HTTPS', () => {
  const key = 'a'.repeat(64);
  const command = operatorConnectionScript('https://www.africannetwork.com.ng', key);
  assert.match(command, /https:\/\/www\.africannetwork\.com\.ng\/api\/onboarding\/operator-heartbeat/);
  assert.match(command, new RegExp(`X-Operator-Router-Key:${key}`));
  assert.match(command, /check-certificate=yes/);
  assert.match(command, /interval=2m/);
  assert.match(command, /\/ip hotspot user add name=\$code password=\$code/);
  assert.match(command, /operator-vouchers/);
  assert.match(command, /user profile set \$managedProfile on-login=/,
    'rerunning setup refreshes the managed profile hook for existing routers');
  assert.match(command, /comment~"\^AN2,\.\*,elapsed,"/,
    'elapsed expiry uses a RouterOS-compatible comment pattern');
  assert.match(command, /\$state = "expired".*\/ip hotspot user remove \$row/,
    'expired router users are cleaned up after their status is captured');
  assert.doesNotMatch(command, /:parse|\/import|\/ip firewall/);
  assert.doesNotMatch(operatorConnectionScript('https://www.africannetwork.com.ng', key, false), /operator-vouchers|\/ip hotspot user add/);
  assert.throws(() => operatorConnectionScript('http://localhost', key), /requires an HTTPS/);
  assert.throws(() => operatorConnectionScript('https://localhost', 'invalid'), /Invalid router connection key/);
});

test('operator registration, verification, and settlement preserve payment and router ownership', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE SCHEMA auth;
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE auth.users(
        id uuid PRIMARY KEY,
        email text UNIQUE DEFAULT (gen_random_uuid()::text || '@example.test'),
        email_confirmed_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.routers(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), onboarding_status text DEFAULT 'pending',
        wg_public_key text, is_active boolean DEFAULT true, status text DEFAULT 'offline',
        last_seen_at timestamptz, subscription_status text, subscription_expires_at timestamptz,
        subscription_fee numeric, updated_at timestamptz, owner_id uuid, name text, identity text,
        model text, connection_mode text, polling_secret text
      );
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261130000001_operator_enrollment.sql', import.meta.url), 'utf8'));
    for (const file of ['20261130000002_market_checkout.sql', '20261130000003_market_guest_settlement.sql', '20261130000004_market_billstack.sql', '20261130000006_operator_billstack.sql']) {
      await db.exec(await readFile(new URL(`../supabase/migrations/${file}`, import.meta.url), 'utf8'));
    }
    const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
    const user = await one('INSERT INTO auth.users(id) VALUES (gen_random_uuid()) RETURNING id');
    const router = await one('INSERT INTO routers DEFAULT VALUES RETURNING id');
    const register = country => one(`INSERT INTO operator_registrations(user_id,country,details)
      VALUES ($1,$2,jsonb_build_object('routerName',$2::text,'deviceAddress','192.168.88.1')) RETURNING id`, [user.id,country]);
    const ne = await register('NE');
    const ng = await register('NG');
    const link = (registration, device) => one('SELECT link_verified_operator_router($1,$2) AS linked', [registration.id, device.id]);
    assert.equal((await link(ne, router)).linked, false);
    const manual = () => one(`INSERT INTO operator_payments(registration_id,reference,transfer_reference,method,currency,amount)
      VALUES ($1,'NE-TEST','NE-TRANSFER','mynita','XOF',9900) RETURNING id`, [ne.id]);
    await assert.rejects(manual, /Payment is unavailable/);
    await db.query(`UPDATE routers SET status='online', onboarding_status='active', wg_public_key='key', last_seen_at=now() WHERE id=$1`, [router.id]);
    assert.equal((await link(ne, router)).linked, true);
    await assert.rejects(() => link(ng, router), /duplicate key/);
    const transfer = await manual();
    const settle = (id, method, txid = null) => one('SELECT settle_operator_payment($1,$2,$3) AS expiry', [id, method, txid]);
    assert.equal((await settle(transfer.id, 'flutterwave', '123')).expiry, null);
    const first = await settle(transfer.id, 'mynita');
    assert.ok(first.expiry > new Date());
    assert.deepEqual(await settle(transfer.id, 'mynita'), first);
    assert.deepEqual((await one('SELECT subscription_expires_at AS expiry FROM routers WHERE id=$1', [router.id])).expiry, first.expiry);
    await assert.rejects(manual, /Payment is unavailable/);
    const onlineRouter = await one(`INSERT INTO routers(onboarding_status,wg_public_key,status,last_seen_at)
      VALUES ('active','key-two','online',now()) RETURNING id`);
    const online = id => one(`INSERT INTO operator_payments(registration_id,reference,method,currency,amount)
      VALUES ($1,'AN-OP-BILLSTACK','billstack','NGN',9900) RETURNING id`, [id]);
    await assert.rejects(() => online(ng.id), /Payment is unavailable/);
    assert.equal((await link(ng, onlineRouter)).linked, true);
    await assert.rejects(() => online(ne.id), /Payment is unavailable/);
    const order = await online(ng.id);
    await db.query(`INSERT INTO market_billstack_accounts(operator_payment_id,account_reference,account_number,account_name,bank_name)
      VALUES ($1,'R-OPERATOR','0123456789','Operator test','9PSB')`, [order.id]);
    const apply = (number, session, amount) => one(`SELECT apply_billstack_operator_transfer('R-OPERATOR',$1,$2,$3) AS result`, [number, session, amount]);
    assert.equal((await apply('0123456788', 'wrong-account', 990000)).result, 'unknown');
    assert.equal((await apply('0123456789', 'underpaid', 989999)).result, 'amount_mismatch');
    assert.equal((await one('SELECT paid_until FROM operator_registrations WHERE id=$1', [ng.id])).paid_until, null);
    assert.equal((await apply('0123456789', 'correct-payment', 990000)).result, 'applied');
    const subscribedUntil = (await one('SELECT subscription_expires_at FROM routers WHERE id=$1', [onlineRouter.id])).subscription_expires_at;
    assert.ok(subscribedUntil > new Date());
    assert.equal((await apply('0123456789', 'correct-payment', 990000)).result, 'duplicate');
    assert.equal((await apply('0123456789', 'extra-payment', 990000)).result, 'extra_payment');
    assert.deepEqual((await one('SELECT paid_until FROM operator_registrations WHERE id=$1', [ng.id])).paid_until, subscribedUntil);

    await db.exec(await readFile(new URL('../supabase/migrations/20261130000007_operator_billstack_prepayment.sql', import.meta.url), 'utf8'));
    const prepaidOwner = await one('INSERT INTO auth.users(id) VALUES (gen_random_uuid()) RETURNING id');
    const prepaid = await one(`INSERT INTO operator_registrations(user_id,country,details)
      VALUES ($1,'NG','{"routerName":"Prepaid router","deviceAddress":"192.168.88.2"}') RETURNING id`, [prepaidOwner.id]);
    const startPrepayment = (reference, method) => one(`INSERT INTO operator_payments(registration_id,reference,method,currency,amount)
      VALUES ($1,$2,$3,'NGN',9900) RETURNING id`, [prepaid.id, reference, method]);
    await assert.rejects(() => startPrepayment('PREPAID-FLUTTERWAVE', 'flutterwave'), /Payment is unavailable/);
    const prepayment = await startPrepayment('PREPAID-BILLSTACK', 'billstack');
    await db.query(`INSERT INTO market_billstack_accounts(operator_payment_id,account_reference,account_number,account_name,bank_name)
      VALUES ($1,'R-PREPAID','1123456789','Operator test','9PSB')`, [prepayment.id]);
    const settlePrepayment = (session, amount = 990000) => one(`SELECT apply_billstack_operator_transfer('R-PREPAID','1123456789',$1,$2) AS result`, [session, amount]);
    assert.equal((await settlePrepayment('prepay-underpaid', 989999)).result, 'amount_mismatch');
    assert.equal((await settlePrepayment('prepay-exact')).result, 'applied');
    assert.equal((await settlePrepayment('prepay-exact')).result, 'duplicate');
    assert.equal((await one('SELECT status FROM operator_payments WHERE id=$1', [prepayment.id])).status, 'paid');
    assert.deepEqual(await one('SELECT paid_until,router_id FROM operator_registrations WHERE id=$1', [prepaid.id]), { paid_until: null, router_id: null });
    await assert.rejects(() => startPrepayment('PREPAID-SECOND', 'billstack'), /Payment is unavailable/);
    const prepaidRouter = await one(`INSERT INTO routers(onboarding_status,wg_public_key,status,last_seen_at)
      VALUES ('active','key-three','online',now()) RETURNING id`);
    assert.equal((await link(prepaid, prepaidRouter)).linked, true);
    const active = await one(`SELECT r.subscription_expires_at = o.verified_at + interval '30 days' AS starts_on_verification
      FROM routers r JOIN operator_registrations o ON o.router_id=r.id WHERE o.id=$1 AND r.subscription_expires_at=o.paid_until`, [prepaid.id]);
    assert.equal(active.starts_on_verification, true);
    assert.equal((await link(prepaid, prepaidRouter)).linked, false);

    await db.exec(await readFile(new URL('../supabase/migrations/20261130000008_operator_self_service_connection.sql', import.meta.url), 'utf8'));
    const ownerRegistration = await one(`INSERT INTO operator_registrations(user_id,country,details)
      VALUES ($1,'NG','{"routerName":"Self-service router","deviceAddress":"192.168.88.3","model":"hAP ax3"}') RETURNING id`, [prepaidOwner.id]);
    const ownerPayment = await one(`INSERT INTO operator_payments(registration_id,reference,method,currency,amount)
      VALUES ($1,'SELF-SERVICE','billstack','NGN',9900) RETURNING id`, [ownerRegistration.id]);
    await db.query(`INSERT INTO market_billstack_accounts(operator_payment_id,account_reference,account_number,account_name,bank_name)
      VALUES ($1,'R-OWNER','2123456789','Operator test','9PSB')`, [ownerPayment.id]);
    assert.equal((await one(`SELECT apply_billstack_operator_transfer('R-OWNER','2123456789','owner-exact',990000) AS result`)).result, 'applied');
    const key = 'a'.repeat(64);
    const prepare = (owner, registration, hash = key) => one('SELECT prepare_operator_connection($1,$2,$3) AS ok', [owner.id, registration.id, hash]);
    const heartbeat = hash => one('SELECT record_operator_router_heartbeat($1) AS ok', [hash]);
    assert.equal((await prepare(user, ownerRegistration)).ok, false);
    assert.equal((await prepare(user, ng)).ok, false);
    assert.equal((await heartbeat(key)).ok, false);
    assert.equal((await prepare(prepaidOwner, ownerRegistration)).ok, true);
    assert.equal((await one('SELECT router_id FROM operator_registrations WHERE id=$1', [ownerRegistration.id])).router_id, null);
    assert.equal((await heartbeat(key)).ok, true);
    const ownDevice = () => one(`SELECT r.id, r.owner_id, r.model, r.status, r.connection_mode, r.polling_secret,
      o.paid_until, r.subscription_expires_at = o.verified_at + interval '30 days' AND o.paid_until = r.subscription_expires_at AS activated
      FROM operator_registrations o JOIN routers r ON r.id = o.router_id WHERE o.id = $1`, [ownerRegistration.id]);
    const device = await ownDevice();
    assert.deepEqual([device.owner_id, device.model, device.status, device.connection_mode, device.polling_secret, device.activated],
      [prepaidOwner.id, 'hAP ax3', 'online', 'polling', null, true]);
    const replacement = 'b'.repeat(64);
    assert.equal((await prepare(prepaidOwner, ownerRegistration, replacement)).ok, true);
    assert.equal((await heartbeat(key)).ok, false);
    assert.equal((await heartbeat(replacement)).ok, true);
    assert.deepEqual(await ownDevice(), device);
    assert.equal((await one('SELECT count(*)::int AS count FROM routers WHERE owner_id=$1', [prepaidOwner.id])).count, 1);

    await db.exec(await readFile(new URL('../supabase/migrations/20261203000001_operator_voucher_workspace.sql', import.meta.url), 'utf8'));
    const batch = 'f0000000-0000-4000-8000-000000000001';
    const nextCode = 'AN0123456789AB';
    const queueBatch = (owner, codes = [nextCode]) => one(`SELECT queue_operator_vouchers($1,$2,$3,'One hour',3600,1000000,$4) AS queued`,
      [owner.id, ownerRegistration.id, batch, codes]);
    const sync = (hash, id = null, result = null) => one('SELECT sync_operator_vouchers($1,$2,$3) AS batch', [hash, id, result]);
    assert.equal((await queueBatch(prepaidOwner)).queued, false);
    assert.deepEqual((await sync(replacement)).batch, {});
    assert.equal((await queueBatch(user)).queued, false);
    assert.equal((await queueBatch(prepaidOwner)).queued, true);
    assert.equal((await queueBatch(prepaidOwner)).queued, true);
    assert.equal((await sync(key, batch, 'ready')).batch, null);
    assert.deepEqual((await sync(replacement)).batch, { id: batch, codes: [nextCode], bytes: 1000000, seconds: 3600 });
    assert.deepEqual((await sync(replacement, batch, 'hotspot_required')).batch, {});
    assert.equal((await one('SELECT status FROM operator_voucher_batches WHERE id=$1', [batch])).status, 'failed');
    assert.equal((await queueBatch(user, null)).queued, false);
    assert.equal((await queueBatch(prepaidOwner, null)).queued, true);
    assert.deepEqual((await sync(replacement)).batch.codes, [nextCode]);
    assert.deepEqual((await sync(replacement, batch, 'ready')).batch, {});
    assert.deepEqual((await sync(replacement, batch, 'voucher_failed')).batch, {});
    assert.deepEqual(await one('SELECT status, failure FROM operator_voucher_batches WHERE id=$1', [batch]), { status: 'ready', failure: null });
    assert.deepEqual((await sync(replacement)).batch, {});
    assert.equal((await queueBatch(prepaidOwner, null)).queued, false);

    const awaiting = await one(`INSERT INTO operator_registrations(user_id,country,details)
      VALUES ($1,'NE','{"routerName":"Awaiting payment","deviceAddress":"192.168.88.4"}') RETURNING id`, [prepaidOwner.id]);
    const oldCommand = 'c'.repeat(64);
    assert.equal((await prepare(prepaidOwner, awaiting, oldCommand)).ok, true);
    await db.exec(await readFile(new URL('../supabase/migrations/20261203000002_operator_payment_before_router.sql', import.meta.url), 'utf8'));
    const pendingManual = await one(`INSERT INTO operator_payments(registration_id,reference,transfer_reference,method,currency,amount)
      VALUES ($1,'NE-FIRST','NE-FIRST-TRANSFER','amanata','XOF',9900) RETURNING id`, [awaiting.id]);
    const idleRouter = await one(`INSERT INTO routers(onboarding_status,wg_public_key,status,last_seen_at)
      VALUES ('active','new-router','online',now()) RETURNING id`);
    assert.equal((await prepare(prepaidOwner, awaiting, oldCommand)).ok, false);
    assert.equal((await heartbeat(oldCommand)).ok, false);
    assert.equal((await link(awaiting, idleRouter)).linked, false);
    await db.query(`UPDATE operator_payments SET status = 'rejected' WHERE id = $1`, [pendingManual.id]);
    assert.equal((await settle(pendingManual.id, 'amanata')).expiry, null);
    assert.equal((await heartbeat(oldCommand)).ok, false);
    const approvedManual = await one(`INSERT INTO operator_payments(registration_id,reference,transfer_reference,method,currency,amount)
      VALUES ($1,'NE-SECOND','NE-SECOND-TRANSFER','amanata','XOF',9900) RETURNING id`, [awaiting.id]);
    assert.ok((await settle(approvedManual.id, 'amanata')).expiry);
    assert.equal((await one('SELECT paid_until FROM operator_registrations WHERE id=$1', [awaiting.id])).paid_until, null);
    assert.equal((await prepare(prepaidOwner, awaiting, oldCommand)).ok, true);
    assert.equal((await heartbeat(oldCommand)).ok, true);
    assert.equal((await one(`SELECT paid_until = verified_at + interval '30 days' AS started FROM operator_registrations WHERE id=$1`, [awaiting.id])).started, true);
    const firstFlutterwave = await one(`INSERT INTO operator_registrations(user_id,country,details)
      VALUES ($1,'NG','{"routerName":"Flutterwave first payment","deviceAddress":"192.168.88.5"}') RETURNING id`, [prepaidOwner.id]);
    const failedFlutterwave = await one(`INSERT INTO operator_payments(registration_id,reference,method,currency,amount,provider_failed_at)
      VALUES ($1,'FW-FIRST','flutterwave','NGN',9900,now()) RETURNING id`, [firstFlutterwave.id]);
    assert.equal((await link(firstFlutterwave, idleRouter)).linked, false);
    assert.ok((await settle(failedFlutterwave.id, 'flutterwave', '5241')).expiry);
    assert.equal((await link(firstFlutterwave, idleRouter)).linked, true);
    assert.equal((await heartbeat(replacement)).ok, true);
    await db.exec(await readFile(new URL('../supabase/migrations/20261203000003_market_stock_integrity.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261203000006_operator_management.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261203000007_operator_offline_sales.sql', import.meta.url), 'utf8'));
    const seller = await one("INSERT INTO auth.users(id,email) VALUES (gen_random_uuid(),'seller@example.test') RETURNING id");
    const viewer = await one("INSERT INTO auth.users(id,email) VALUES (gen_random_uuid(),'viewer@example.test') RETURNING id");
    const assign = (member, permission) => one(`SELECT set_operator_router_staff($1,$2,$3,$4) AS saved`,
      [prepaidOwner.id, ownerRegistration.id, member === seller.id ? 'seller@example.test' : 'viewer@example.test', permission]);
    assert.equal((await assign(seller.id, 'seller')).saved, true);
    assert.equal((await assign(viewer.id, 'viewer')).saved, true);
    assert.equal((await one('SELECT operator_router_role($1,$2) AS role', [prepaidOwner.id, ownerRegistration.id])).role, 'owner');
    assert.equal((await one('SELECT operator_router_role($1,$2) AS role', [seller.id, ownerRegistration.id])).role, 'seller');
    assert.equal((await one('SELECT operator_router_role($1,$2) AS role', [viewer.id, ownerRegistration.id])).role, 'viewer');

    const elapsedId = 'f0000000-0000-4000-8000-000000000010';
    const elapsedCode = 'ANFEDCBA987654';
    const queueV2 = (actor, id, codes, mode = 'connected') => one(
      'SELECT queue_operator_vouchers_v2($1,$2,$3,$4,$5,$6,$7,$8) AS queued',
      [actor, ownerRegistration.id, id, 'Reusable evening plan', 1800, 0, codes, mode]);
    assert.equal((await queueV2(prepaidOwner.id, elapsedId, [elapsedCode], 'elapsed')).queued, false,
      'elapsed plans stay disabled until the updated router reports in');
    await db.query('UPDATE operator_registrations SET voucher_tools_at=now() WHERE id=$1', [ownerRegistration.id]);
    assert.equal((await queueV2(viewer.id, elapsedId, [elapsedCode], 'elapsed')).queued, false,
      'report viewers cannot create vouchers');
    assert.equal((await queueV2(seller.id, elapsedId, [elapsedCode], 'elapsed')).queued, true);
    await db.query(`INSERT INTO operator_voucher_plans(registration_id,title,duration_seconds,data_bytes,time_mode)
      VALUES ($1,'Evening',1800,0,'elapsed')`, [ownerRegistration.id]);
    const v2Sync = (id, result, observations = []) => one(
      'SELECT sync_operator_vouchers_v2($1,$2,$3,$4) AS result', [replacement, id, result, observations]);
    assert.deepEqual((await v2Sync(null, null)).result.batch, {
      id: elapsedId, codes: [elapsedCode], seconds: 1800, bytes: 0, mode: 'elapsed',
    });
    assert.deepEqual((await v2Sync(elapsedId, 'ready')).result, {});
    const firstSeen = Math.floor(Date.now() / 1000) - 60;
    assert.deepEqual((await v2Sync(null, null, [
      { code: elapsedCode, state: 'active', first_seen: firstSeen, seconds: 120, bytes: 4096 },
    ])).result, {});
    assert.deepEqual(await one(`SELECT usage_status,connected_seconds,bytes_used,first_used_at IS NOT NULL AS first_used
      FROM operator_voucher_tickets WHERE registration_id=$1 AND code=$2`, [ownerRegistration.id, elapsedCode]),
    { usage_status: 'active', connected_seconds: 120, bytes_used: 4096, first_used: true });

    const revokeCode = 'ANABCDEF123456';
    const paidCode = 'ANABCDEF123457';
    const offlineCode = 'ANABCDEF123458';
    const mixedId = 'f0000000-0000-4000-8000-000000000011';
    assert.equal((await queueV2(seller.id, mixedId, [revokeCode, paidCode, offlineCode])).queued, true);
    assert.deepEqual((await v2Sync(null, null)).result.batch.codes, [revokeCode, paidCode, offlineCode]);
    await v2Sync(mixedId, 'ready');
    await v2Sync(null, null, [revokeCode, paidCode, offlineCode].map(code => ({
      code,state:'unused',first_seen:0,seconds:0,bytes:0,
    })));
    await db.query(`INSERT INTO market_offers(registration_id,title,price,enabled) VALUES ($1,'Evening pass',500,true)`, [ownerRegistration.id]);
    const soldStock = await one(`INSERT INTO market_voucher_stock(offer_id,code) VALUES ($1,$2) RETURNING id`, [ownerRegistration.id, paidCode]);
    await db.query(`INSERT INTO market_orders(reference,buyer_id,voucher_id,amount,title,network,city,status)
      VALUES ('AN-MKT-MANAGEMENT-SOLD',$1,$2,500,'Evening pass','African Network','Lagos','paid')`, [user.id, soldStock.id]);
    const queueActions = (codes, action) => one('SELECT queue_operator_voucher_actions($1,$2,$3,$4) AS queued',
      [prepaidOwner.id, ownerRegistration.id, codes, action]);
    const recordSale = (actor, codes, amount, method = 'cash') => one(
      'SELECT record_operator_voucher_sale($1,$2,$3,$4,$5,$6) AS recorded',
      [actor, ownerRegistration.id, codes, amount, method, 'TEST-SALE-1']);
    assert.equal((await recordSale(viewer.id, [offlineCode], 400)).recorded, false,
      'report viewers cannot record sales');
    assert.equal((await queueActions([paidCode], 'revoke')).queued, false,
      'a paid market voucher cannot be revoked or deleted');
    assert.equal((await queueActions([revokeCode], 'revoke')).queued, true);
    await v2Sync(null, null, [{ code: revokeCode, state: 'revoked', first_seen: 0, seconds: 0, bytes: 0 }]);
    assert.deepEqual(await one(`SELECT usage_status,requested_action FROM operator_voucher_tickets WHERE registration_id=$1 AND code=$2`,
      [ownerRegistration.id, revokeCode]), { usage_status: 'revoked', requested_action: null });
    assert.equal((await recordSale(seller.id,[offlineCode],400,'transfer')).recorded,true);
    assert.equal((await recordSale(seller.id,[offlineCode],400,'transfer')).recorded,false,
      'a voucher cannot be recorded as sold twice');
    assert.equal((await queueActions([offlineCode],'delete')).queued,false,
      'sold offline vouchers cannot later be revoked or deleted');
    const reportDate = await one("SELECT (now() AT TIME ZONE 'Africa/Lagos')::date AS day");
    const reportRows = (await db.query('SELECT * FROM operator_sales_report($1,$2,$3,$3) ORDER BY channel', [seller.id, ownerRegistration.id, reportDate.day])).rows;
    assert.deepEqual(reportRows.map(report => ({ channel:report.channel,plan:report.plan,staff:report.staff,orders:Number(report.orders),gross:Number(report.gross) })), [
      { channel:'offline',plan:'Reusable evening plan',staff:'seller@example.test',orders:1,gross:400 },
      { channel:'public_market',plan:'Evening pass',staff:'seller@example.test',orders:1,gross:500 },
    ]);

    await db.exec('SET ROLE authenticated');
    await assert.rejects(() => db.query('SELECT * FROM operator_registrations'), /permission denied/);
    await assert.rejects(() => settle(transfer.id, 'mynita'), /permission denied/);
    await assert.rejects(() => apply('0123456789', 'unauthorized', 990000), /permission denied/);
    await assert.rejects(() => prepare(prepaidOwner, ownerRegistration), /permission denied/);
    await assert.rejects(() => heartbeat(replacement), /permission denied/);
    await assert.rejects(() => sync(replacement), /permission denied/);
    await assert.rejects(() => db.query('SELECT * FROM operator_voucher_batches'), /permission denied/);
  } finally {
    await db.close();
  }
});

test('operator webhook trusts authenticated events and independently verified transaction data', async () => {
  const source = await readFile(new URL('../app/api/webhook/operator-flutterwave/route.js', import.meta.url), 'utf8');
  const reference = 'AN-OP-test';
  let verificationCalls = 0;
  let settlementCalls = 0;
  let failureCalls = 0;
  let authoritative = { tx_ref: reference, status: 'successful', amount: 9900, currency: 'NGN', id: 123 };
  const context = {
    timingSafeEqual, Buffer, Response, process: { env: { OPERATOR_FLUTTERWAVE_WEBHOOK_SECRET: 'operator-test-secret' } },
    operatorReferencePrefix: 'AN-OP-', operatorFlutterwaveKey: async () => 'test-key',
    verifyOperatorFlutterwave: async supplied => {
      verificationCalls++;
      assert.equal(supplied, reference);
      return authoritative;
    },
    settleFlutterwaveOperatorPayment: async (supplied, transaction) => {
      settlementCalls++;
      assert.equal(supplied, reference);
      assert.equal(transaction, authoritative);
      return 'settled';
    },
    recordFlutterwaveOperatorFailure: async (supplied, transaction) => {
      assert.equal(supplied, reference);
      assert.equal(transaction, authoritative);
      failureCalls++;
      return true;
    },
  };
  const run = vm.runInNewContext(source.replace(/^import .*;\r?\n/gm, '').replace('export async function POST', 'async function POST') + '\nPOST;', context);
  const event = { event: 'charge.completed', data: { tx_ref: reference, status: 'successful', amount: 1 } };
  const request = (payload, hash) => new Request('https://example.test/operator-webhook', {
    method: 'POST', body: JSON.stringify(payload), headers: { 'verif-hash': hash },
  });
  assert.equal((await run(request(event, 'incorrect'))).status, 401);
  assert.equal(verificationCalls, 0);
  assert.deepEqual(await (await run(request({ event: 'charge.completed' }, 'operator-test-secret'))).json(), { ignored: true });
  assert.deepEqual(await (await run(request(event, 'operator-test-secret'))).json(), { settled: true });
  assert.equal(verificationCalls, 1);
  assert.equal(settlementCalls, 1);
  authoritative = { ...authoritative, status: 'failed' };
  assert.equal((await run(request(event, 'operator-test-secret'))).status, 503);
  assert.equal(failureCalls, 0);
  assert.deepEqual(await (await run(request({ ...event, data: { ...event.data, status: 'failed' } }, 'operator-test-secret'))).json(), { failed: true });
  assert.equal(failureCalls, 1);
  assert.equal(settlementCalls, 1);
});
