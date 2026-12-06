import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createHmac } from 'node:crypto';
import vm from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { billstackCustomerFromName, normalizeBillstackPhone, parseBillstackPayment, verifyBillstackWebhook } from '../lib/billstack.js';

test('BillStack reuses a saved owner name and accepts common Nigerian phone formats', () => {
  for (const phone of ['08012345678', '2348012345678', '+234 (0) 801 234 5678', '0801-234-5678', '002348012345678', '8012345678']) {
    assert.equal(normalizeBillstackPhone(phone), '08012345678');
  }
  assert.equal(normalizeBillstackPhone('080123'), null);
  assert.deepEqual(billstackCustomerFromName('  Ada   Nwosu-Okafor ', '+2348012345678', 'fixture@example.invalid'), {
    firstName: 'Ada', lastName: 'Nwosu-Okafor', phone: '08012345678', email: 'fixture@example.invalid',
  });
  assert.equal(billstackCustomerFromName('Ada', '08012345678', 'fixture@example.invalid'), null);
});

test('BillStack signatures bind the original body and transaction lookup must match the order account', () => {
  const now = 1796230000000;
  const timestamp = String(now / 1000);
  const raw = Buffer.from('{ "event": "PAYMENT_NOTIFICATION" }');
  const key = 'test-secret';
  const signature = createHmac('sha256', key).update(`${timestamp}.`).update(raw).digest('hex');
  const headers = new Headers({ 'x-wiaxy-timestamp': timestamp, 'x-wiaxy-signature-256': signature });
  assert.equal(verifyBillstackWebhook(raw, headers, key, now), true);
  assert.equal(verifyBillstackWebhook(Buffer.from('{}'), headers, key, now), false);
  assert.equal(verifyBillstackWebhook(raw, headers, key, now + 301000), false);
  headers.delete('x-wiaxy-signature-256');
  headers.set('x-wiaxy-signature', signature);
  assert.equal(verifyBillstackWebhook(raw, headers, key, now), false);
  const account = { account_reference: 'R-ACCOUNT', account_number: '0123456789' };
  const payment = { status: 'SUCCESS', method: 'TRANSFER', reference: 'R-ACCOUNT', nuban: '0123456789',
    session_id: 'session-1', transaction_ref: 'session-1', amount: '499.99' };
  assert.equal(parseBillstackPayment(payment, account, 'session-1').p_amount_kobo, 49999);
  for (const change of [{ reference: 'R-OTHER' }, { nuban: '1111111111' }, { session_id: 'session-2' },
    { status: 'PENDING' }, { currency: 'USD' }, { amount: '500.001' }]) {
    assert.equal(parseBillstackPayment({ ...payment, ...change }, account, 'session-1'), null);
  }
});

test('BillStack notifications retry until a known order’s virtual account can be recovered', async () => {
  const source = await readFile(new URL('../app/api/webhook/billstack/route.js', import.meta.url), 'utf8');
  const merchantReference = 'AN-MKT-22222222-2222-4222-8222-222222222222';
  const account = { account_reference: 'R-TEST', account_number: '0123456789' };
  let mapped = false;
  let providerAvailable = false;
  let settlements = 0;
  const run = vm.runInNewContext(source.replace(/^import .*;\r?\n/gm, '').replaceAll('export ', '') + '\nPOST;', {
    Response, Buffer, billstackSecret: () => 'fixture', verifyBillstackWebhook: () => true, parseBillstackPayment,
    billstackRequest: async () => ({ status: 'SUCCESS', method: 'TRANSFER', reference: account.account_reference,
      nuban: account.account_number, session_id: 'fixture-tx', transaction_ref: 'fixture-tx', amount: '500' }),
    saveBillstackAccount: async reference => {
      assert.equal(reference, merchantReference);
      if (!providerAvailable) throw new Error('Provider temporarily unavailable');
      mapped = true;
    },
    supabaseAdmin: {
      from(table) {
        return { select() { return this; }, eq() { return this; }, async maybeSingle() {
          return { data: table === 'market_billstack_accounts' ? (mapped ? account : null) : { reference: merchantReference } };
        } };
      },
      async rpc(name, args) {
        assert.equal(name, 'apply_billstack_market_transfer');
        assert.equal(args.p_amount_kobo, 50000);
        settlements++;
        return { data: 'applied' };
      },
    },
  });
  const request = () => new Request('https://example.invalid/webhook', { method: 'POST', body: JSON.stringify({ event: 'PAYMENT_NOTIFICATION',
    data: { type: 'RESERVED_ACCOUNT_TRANSACTION', reference: 'R-TEST', transaction_ref: 'fixture-tx', merchant_reference: merchantReference } }) });
  assert.equal((await run(request())).status, 503);
  assert.equal(settlements, 0);
  providerAvailable = true;
  assert.equal((await run(request())).status, 200);
  assert.equal(settlements, 1);
});

test('market settings and voucher reservations are isolated by owner, offer and buyer', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE routers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), is_active boolean DEFAULT true);
      CREATE TABLE operator_registrations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid,
        country text, details jsonb, opted_in boolean DEFAULT false, verified_at timestamptz, paid_until timestamptz, router_id uuid);
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261130000002_market_checkout.sql', import.meta.url), 'utf8'));
    const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
    const owner = (await one('INSERT INTO auth.users DEFAULT VALUES RETURNING id')).id;
    const buyer = (await one('INSERT INTO auth.users DEFAULT VALUES RETURNING id')).id;
    const buyerTwo = (await one('INSERT INTO auth.users DEFAULT VALUES RETURNING id')).id;
    const enroll = async (name, city) => {
      const router = await one('INSERT INTO routers DEFAULT VALUES RETURNING id');
      return (await one(`INSERT INTO operator_registrations(user_id,country,details,verified_at,paid_until,router_id)
        VALUES ($1,'NG',jsonb_build_object('businessName',$2::text,'city',$3::text,'email','private@test.invalid'),now(),now()+interval '1 day',$4) RETURNING id`,
      [owner, name, city, router.id])).id;
    };
    const first = await enroll('Network One', 'Lagos');
    const second = await enroll('Network Two', 'Kano');
    const save = (seller, id, enabled, stock) => one('SELECT save_market_offer($1,$2,$3,500,$4,$5) AS saved', [seller,id,'Day pass',enabled,stock]);
    const list = async (city = '') => (await db.query("SELECT * FROM list_market_offers('NG',$1)", [city])).rows;
    const reserve = (customer, offer, reference, expected = 500) => one('SELECT reserve_market_voucher($1,$2,$3,$4) AS price', [customer,offer,reference,expected]);
    assert.equal((await save(buyer,first,true,['NOPE'])).saved,false);
    assert.equal((await save(owner,first,false,['STOCK_A'])).saved,true);
    assert.equal((await list()).length,0);
    await save(owner,first,true,[]);
    await save(owner,second,true,['STOCK_B']);
    const offers = await list('lagos');
    assert.equal(offers.length,1);
    assert.equal(offers[0].network,'Network One');
    assert.equal(offers[0].email,undefined);
    assert.equal(offers[0].code,undefined);
    assert.equal((await reserve(owner,first,'AN-MKT-self')).price,null);
    assert.equal((await reserve(buyer,first,'AN-MKT-wrong-price',499)).price,null);
    assert.equal((await reserve(buyer,first,'AN-MKT-first')).price,500);
    assert.equal((await reserve(buyerTwo,first,'AN-MKT-out-of-stock')).price,null);
    await assert.rejects(() => reserve(buyer,second,'AN-MKT-duplicate-pending'), /duplicate key/);
    assert.equal((await reserve(buyerTwo,second,'AN-MKT-second')).price,500);
    const result = await one("SELECT code FROM market_orders o JOIN market_voucher_stock v ON v.id=o.voucher_id WHERE o.reference='AN-MKT-second'");
    assert.equal(result.code,'STOCK_B');
    await save(owner,second,false,['STOCK_C']);
    assert.equal((await list()).length,0);
    await db.exec('SET ROLE authenticated');
    await assert.rejects(() => db.query('SELECT * FROM market_voucher_stock'), /permission denied/);
    await assert.rejects(() => list(), /permission denied/);
  } finally {
    await db.close();
  }
});

test('guest market sales and payout balances stay isolated by router and payment method', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE routers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), is_active boolean DEFAULT true);
      CREATE TABLE operator_registrations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid,
        country text, details jsonb, opted_in boolean DEFAULT false, verified_at timestamptz, paid_until timestamptz, router_id uuid);
      CREATE TABLE operator_payments(transfer_reference text, method text, status text);
      INSERT INTO operator_payments VALUES ('old-ref','amanata','paid'), ('next-ref','amanata','pending');
    `);
    for (const name of ['20261130000002_market_checkout.sql', '20261130000003_market_guest_settlement.sql', '20261130000004_market_billstack.sql']) {
      await db.exec(await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8'));
    }
    const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
    const owner = (await one('INSERT INTO auth.users DEFAULT VALUES RETURNING id')).id;
    const outsider = (await one('INSERT INTO auth.users DEFAULT VALUES RETURNING id')).id;
    async function enroll(country, price, codes) {
      const router = (await one('INSERT INTO routers DEFAULT VALUES RETURNING id')).id;
      const { id } = await one(`INSERT INTO operator_registrations(user_id,country,details,verified_at,paid_until,router_id)
        VALUES ($1,$2,'{"businessName":"Test network","city":"Test city"}',now(),now()+interval '1 day',$3) RETURNING id`, [owner,country,router]);
      assert.equal((await one("SELECT save_market_offer($1,$2,'Day pass',$3,true,$4) AS enabled", [owner,id,price,codes])).enabled, true);
      return id;
    }
    const ng = await enroll('NG', 500, ['NG_CODE','BILLSTACK_ONE','BILLSTACK_TWO']);
    const ne = await enroll('NE', 750, ['NE_CODE_ONE','NE_CODE_TWO']);
    assert.equal((await one("SELECT currency FROM list_market_offers('NE','')")).currency, 'XOF');
    const guest = 'a'.repeat(64);
    const reserve = async (token, offer, ref, price, country) => (await one('SELECT reserve_guest_market_voucher($1,$2,$3,$4,$5) AS amount', [token,offer,ref,price,country])).amount;
    assert.equal(await reserve(guest, ne, 'MISMATCH', 750, 'NG'), null);
    assert.equal(await reserve(guest, ne, 'AN-MKT-ne', 750, 'NE'), 750);
    await assert.rejects(() => reserve(guest, ng, 'AN-MKT-duplicate', 500, 'NG'), /market_guest_pending/);
    const updateTransfer = (ref) => db.query("UPDATE market_orders SET transfer_reference=$1 WHERE reference='AN-MKT-ne'", [ref]);
    const confirm = () => db.query("UPDATE market_orders SET status='paid' WHERE reference='AN-MKT-ne'");
    await updateTransfer('OLD-REF');
    await assert.rejects(confirm, /duplicate key/);
    await updateTransfer('NEXT-REF');
    await confirm();
    await assert.rejects(() => db.exec("UPDATE operator_payments SET status='paid' WHERE transfer_reference='next-ref'"), /duplicate key/);
    assert.equal(await reserve(guest, ng, 'AN-MKT-ng', 500, 'NG'), 500);
    assert.deepEqual(await one("SELECT buyer_id,currency,method FROM market_orders WHERE reference='AN-MKT-ng'"), { buyer_id: null, currency: 'NGN', method: 'flutterwave' });
    const payout = async (user, offer, amount, method) => (await one("SELECT request_market_payout($1,$2,$3,$4,'Test destination') AS id", [user,offer,amount,method])).id;
    const totals = (id) => one('SELECT earned::int,reserved::int,paid::int FROM market_settlement_totals($1)', [id]);
    assert.deepEqual(await totals(ng), { earned: 0, reserved: 0, paid: 0 });
    const reserveBillstack = (token, offer, reference, price) => one('SELECT reserve_billstack_market_voucher($1,$2,$3,$4) AS price', [token,offer,reference,price]);
    const billstackOrder = 'AN-MKT-billstack';
    assert.equal((await reserveBillstack('b'.repeat(64), ne, billstackOrder, 750)).price, null);
    assert.equal((await reserveBillstack('b'.repeat(64), ng, billstackOrder, 500)).price, 500);
    await db.query("INSERT INTO market_billstack_accounts VALUES ($1,'R-ACCOUNT','0123456789','Test Buyer','Test Bank')", [billstackOrder]);
    const apply = (account, number, ref, kobo) => one('SELECT apply_billstack_market_transfer($1,$2,$3,$4) AS result', [account,number,ref,kobo]);
    assert.equal((await apply('R-ACCOUNT','0123456788','s1',50000)).result, 'unknown');
    assert.equal((await apply('R-ACCOUNT','0123456789','s1',49999)).result, 'amount_mismatch');
    assert.deepEqual(await totals(ng), { earned: 0, reserved: 0, paid: 0 });
    assert.equal((await apply('R-ACCOUNT','0123456789','s1',50000)).result, 'duplicate');
    assert.equal((await apply('R-ACCOUNT','0123456789','s2',50000)).result, 'applied');
    assert.equal((await apply('R-ACCOUNT','0123456789','s3',50000)).result, 'extra_payment');
    assert.deepEqual(await totals(ng), { earned: 500, reserved: 0, paid: 0 });
    assert.equal(await payout(outsider, ne, 100, 'amanata'), null);
    assert.equal(await payout(owner, ne, 100, 'bank_transfer'), null);
    assert.equal(await payout(owner, ne, 751, 'amanata'), null);
    const request = await payout(owner, ne, 600, 'mynita');
    assert.ok(request);
    assert.deepEqual(await totals(ne), { earned: 750, reserved: 600, paid: 0 });
    await assert.rejects(() => payout(owner, ne, 100, 'amanata'), /market_payouts_open/);
    await assert.rejects(() => db.query("UPDATE market_payouts SET status='paid' WHERE id=$1", [request]), /check constraint/);
    await db.query("UPDATE market_payouts SET status='paid',provider_reference='TEST-PAYOUT',paid_at=now() WHERE id=$1", [request]);
    assert.deepEqual(await totals(ne), { earned: 750, reserved: 0, paid: 600 });
    assert.equal(await payout(owner, ne, 151, 'amanata'), null);
    await db.exec(await readFile(new URL('../supabase/migrations/20261203000003_market_stock_integrity.sql', import.meta.url), 'utf8'));
    const replaceStock = (seller, replace) => one(`SELECT update_market_offer_stock($1,$2,'Week pass',1500,true,$3,$4) AS outcome`,
      [seller, ng, ['WEEK_PASS'], replace]);
    assert.equal((await replaceStock(outsider, true)).outcome, 'unavailable');
    assert.equal((await replaceStock(owner, false)).outcome, 'stock_conflict');
    assert.equal((await replaceStock(owner, true)).outcome, 'saved');
    assert.equal((await one(`SELECT title FROM market_orders WHERE reference = 'AN-MKT-ng'`)).title, 'Day pass');
    await db.exec(`UPDATE market_orders SET status = 'rejected' WHERE reference = 'AN-MKT-ng'`);
    assert.equal(await reserve('c'.repeat(64), ng, 'AN-MKT-new-stock', 1500, 'NG'), 1500);
    assert.equal((await one(`SELECT v.code FROM market_orders o JOIN market_voucher_stock v ON v.id = o.voucher_id WHERE o.reference = 'AN-MKT-new-stock'`)).code, 'WEEK_PASS');
    assert.equal(await reserve('d'.repeat(64), ng, 'AN-MKT-no-old-stock', 1500, 'NG'), null);
    await db.exec('SET ROLE anon');
    await assert.rejects(() => totals(ne), /permission denied/);
    await assert.rejects(() => db.query('SELECT * FROM market_orders'), /permission denied/);
    await assert.rejects(() => db.query('SELECT * FROM market_billstack_accounts'), /permission denied/);
    await assert.rejects(() => apply('R-ACCOUNT','0123456789','s4',50000), /permission denied/);
  } finally {
    await db.close();
  }
});
