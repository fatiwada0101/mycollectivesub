import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { durationSeconds } from '../lib/voucher-expiry.js';
import {
  escapeRouterOsString,
  generateApiPassword,
  generateBootstrapToken,
  hashBootstrapToken,
  resolvePublicBaseUrl,
} from '../lib/zero-touch-onboarding.js';
import { operatorRegistration } from '../app/components/operatorRegistration.js';

const read = (file) => fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8');

function stripImports(source) {
  return source.replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\r?\n/gm, '');
}

async function loadOperatorRoutersModule({
  dnsLookup = async () => [{ address: '197.210.45.10', family: 4 }],
  supabaseAdmin = { from() { throw new Error('unexpected db call'); } },
  validateUserAuth = async () => null,
  operatorRole = async () => null,
} = {}) {
  const source = stripImports(await read('lib/operator-routers.js'))
    .replace(/export\s+const\s+/g, 'const ')
    .replace(/export\s+(async\s+)?function\s+/g, '$1function ');

  return vm.runInNewContext(
    `${source}\n({ UUID_RE, RESERVED_ROUTER_PORTS, isReservedOrPrivateIp, assertSafePublicRouterHost, assertResolvedHostIsPublic, authenticateOperatorRequest, ensureOperatorProfile, sanitizeOperatorRouter, listUserRouters, getAuthorizedOperatorRouter, resolveOperatorBaseUrl, buildOperatorPollingScript });`,
    {
      dns: { lookup: dnsLookup },
      supabaseAdmin,
      validateUserAuth,
      operatorRole,
      resolvePublicBaseUrl,
      escapeRouterOsString,
      URL,
      Set,
      Map,
      Array,
      Number,
      String,
      Boolean,
      Error,
      RegExp,
      Promise,
      encodeURIComponent,
    }
  );
}

test('operator router SSRF guards block private/local/VPS hosts, DNS rebinding, and reserved ports while permitting public hosts', async () => {
  let mockedDnsRecords = [{ address: '197.210.45.10', family: 4 }];
  const mod = await loadOperatorRoutersModule({
    dnsLookup: async () => mockedDnsRecords,
  });

  for (const priv of ['192.168.88.1', '10.0.0.1', '172.16.4.20', '172.31.255.1', '127.0.0.1', '169.254.169.254', '100.64.0.5', '::1', 'fe80::1', '::ffff:192.168.1.1']) {
    assert.equal(mod.isReservedOrPrivateIp(priv), true, `${priv} should be detected as reserved/private`);
  }
  assert.equal(mod.isReservedOrPrivateIp('197.210.45.10'), false);
  assert.equal(mod.isReservedOrPrivateIp('8.8.8.8'), false);

  for (const badHost of ['192.168.88.1', '10.1.2.3', '127.0.0.1', 'localhost', 'router.local', '169.254.169.254', 'badhost']) {
    assert.throws(() => mod.assertSafePublicRouterHost(badHost, { port: 443 }));
  }

  // Platform VPS hub IP blocked
  assert.throws(
    () => mod.assertSafePublicRouterHost('203.0.113.50', { port: 443, blockedIps: ['203.0.113.50'] }),
    /managed platform cloud server/i
  );

  // Reserved infrastructure ports blocked
  for (const badPort of [22, 23, 25, 53, 5432, 6379, 9443, 51820, 0, 70000]) {
    assert.throws(() => mod.assertSafePublicRouterHost('197.210.45.10', { port: badPort }), /not allowed/i);
  }

  // Valid public endpoints allowed
  assert.equal(mod.assertSafePublicRouterHost('https://197.210.45.10:8443/rest', { port: 8443 }), '197.210.45.10');
  assert.equal(mod.assertSafePublicRouterHost('myrouter.sn.mynetname.net', { port: 443 }), 'myrouter.sn.mynetname.net');

  // DNS rebinding guard resolves domain and rejects private answers
  assert.equal(await mod.assertResolvedHostIsPublic('myrouter.sn.mynetname.net', { port: 443 }), 'myrouter.sn.mynetname.net');
  mockedDnsRecords = [{ address: '127.0.0.1', family: 4 }];
  await assert.rejects(
    () => mod.assertResolvedHostIsPublic('rebind.example.com', { port: 443 }),
    /resolves to a private or reserved address/i
  );

  // Polling script builder emits HTTPS heartbeat + polling URLs and escapes names
  const script = mod.buildOperatorPollingScript('https://www.africannetwork.com.ng', {
    name: 'Kano "Hub"',
    identity: 'Kano Hub',
    polling_secret: 'secret-token-123',
  });
  assert.match(script, /\/api\/mikrotik\/heartbeat\?secret=secret-token-123/);
  assert.match(script, /\/api\/mikrotik\/polling\?secret=secret-token-123/);
});

test('sanitizeOperatorRouter strips secrets and exposes safe booleans', async () => {
  const mod = await loadOperatorRoutersModule();
  const sanitized = mod.sanitizeOperatorRouter(
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Wuse Hub',
      ip_address: '198.51.100.10',
      password: 'top-secret-router-password',
      polling_secret: 'polling-secret-value',
      bootstrap_token_hash: 'sha256-hash',
      bootstrap_expires_at: '2026-12-03T19:00:00Z',
      vps_hub_id: '22222222-2222-4222-8222-222222222222',
      status: 'online',
    },
    { role: 'owner', registration_id: '33333333-3333-4333-8333-333333333333' }
  );

  assert.equal(sanitized.password, undefined);
  assert.equal(sanitized.polling_secret, undefined);
  assert.equal(sanitized.bootstrap_token_hash, undefined);
  assert.equal(sanitized.bootstrap_expires_at, undefined);
  assert.equal(sanitized.has_password, true);
  assert.equal(sanitized.is_vps_tunnel, true);
  assert.equal(sanitized.role, 'owner');
  assert.equal(sanitized.registration_id, '33333333-3333-4333-8333-333333333333');
});

test('voucher factory inserts router-scoped stock with rollback and enforces ownership on list/delete', async () => {
  const source = stripImports(await read('lib/voucher-factory.js'))
    .replace(/export\s+const\s+/g, 'const ')
    .replace(/export\s+(async\s+)?function\s+/g, '$1function ');

  const routerOwned = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Gwarinpa Cafe',
    dns_name: 'wifi.gwarinpa.ng',
    connection_mode: 'direct',
    ip_address: '198.51.100.22',
    location_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    onboarding_status: 'active',
  };
  const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const unownedRouterId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  const dbRows = [];
  const createdOnMikrotik = [];
  const deletedFromMikrotik = [];
  let failDbInsertOnce = false;
  let simulateMissingIssuedByOnce = true;

  const supabaseStub = {
    from(table) {
      assert.equal(table, 'vouchers');
      let eqFilters = {};
      let inFilter = null;
      let notNullCol = null;
      let mode = 'select';
      let insertData = null;

      const execQuery = async () => {
        if (mode === 'insert') {
          if (simulateMissingIssuedByOnce && 'issued_by' in insertData) {
            simulateMissingIssuedByOnce = false;
            return { data: null, error: { message: 'column "issued_by" of relation "vouchers" does not exist' } };
          }
          if (failDbInsertOnce) {
            failDbInsertOnce = false;
            return { data: null, error: { code: '23505', message: 'duplicate key value' } };
          }
          const newId = `eeeeeeee-0000-4000-8000-00000000000${dbRows.length + 1}`;
          const row = { id: newId, created_at: new Date().toISOString(), ...insertData };
          dbRows.push(row);
          return { data: { id: newId }, error: null };
        }

        const matched = dbRows.filter((row) => {
          for (const [k, v] of Object.entries(eqFilters)) {
            if (row[k] !== v) return false;
          }
          if (notNullCol && row[notNullCol] == null) return false;
          if (inFilter && !inFilter.values.includes(row[inFilter.col])) return false;
          return true;
        });

        if (mode === 'delete') {
          const idSet = new Set(matched.map((r) => r.id));
          for (let i = dbRows.length - 1; i >= 0; i--) {
            if (idSet.has(dbRows[i].id)) dbRows.splice(i, 1);
          }
          return { data: matched.map((r) => ({ id: r.id })), error: null };
        }

        return { data: matched, error: null };
      };

      const chain = {
        insert(payload) { mode = 'insert'; insertData = payload; return this; },
        select() { return this; },
        delete() { mode = 'delete'; return this; },
        eq(k, v) { eqFilters[k] = v; return this; },
        in(col, values) { inFilter = { col, values }; return this; },
        not(col) { notNullCol = col; return this; },
        order() { return this; },
        limit() { return this; },
        single() { return execQuery(); },
        then(resolve, reject) { return execQuery().then(resolve, reject); },
      };
      return chain;
    },
  };

  const factory = vm.runInNewContext(
    `${source}\n({ parseFactoryDataLimit, provisionRouterVoucherBatch, listRouterVoucherBatches, deleteRouterVoucherOrBatch });`,
    {
      supabaseAdmin: supabaseStub,
      durationSeconds,
      createOrQueueHotspotUser: async (opts) => {
        createdOnMikrotik.push(opts);
        return { routerId: `*MK-${createdOnMikrotik.length}`, profile: opts.profile || 'default', queued: false };
      },
      deleteHotspotUser: async (mkId, targetRouterId) => {
        deletedFromMikrotik.push({ mkId, targetRouterId });
      },
      getHotspotUsers: async () => createdOnMikrotik.map((u, idx) => ({ '.id': `*MK-${idx + 1}`, name: u.code })),
      Math,
      Date,
      Set,
      Map,
      Array,
      Number,
      String,
      Boolean,
      Error,
      encodeURIComponent,
      parseFloat,
      isNaN,
    }
  );

  // parseFactoryDataLimit checks
  assert.equal(factory.parseFactoryDataLimit('unlimited').bytes, null);
  assert.equal(factory.parseFactoryDataLimit('unlimited').label, 'unlimited');
  assert.equal(factory.parseFactoryDataLimit('2GB').bytes, 2 * 1024 * 1024 * 1024);
  assert.equal(factory.parseFactoryDataLimit('2GB').label, '2GB');
  assert.equal(factory.parseFactoryDataLimit('500MB').bytes, 500 * 1024 * 1024);
  assert.equal(factory.parseFactoryDataLimit('500MB').label, '500MB');

  // Batch generation writes to MikroTik & Supabase without user_id (does not pollute customer inventory)
  const batchRes = await factory.provisionRouterVoucherBatch({
    router: routerOwned,
    userId,
    body: {
      quantity: 2,
      prefix: 'VIP-',
      code_format: 'alphanumeric',
      code_length: 6,
      expiry_type: 'daily',
      data_limit: '2GB',
      price: 500,
      plan_name: '1 Day VIP',
      devices: 2,
      upload_speed: '10M',
      download_speed: '20M',
    },
  });

  assert.equal(batchRes.success, true);
  assert.equal(batchRes.generated, 2);
  assert.equal(batchRes.router_id, routerOwned.id);
  assert.equal(createdOnMikrotik.length, 2);
  assert.equal(createdOnMikrotik[0].routerId, routerOwned.id);
  assert.equal(createdOnMikrotik[0].expiryPolicy, 'first_login');
  assert.equal(createdOnMikrotik[0].expiry_mode, 'elapsed');
  assert.equal(createdOnMikrotik[0].limit_bytes_total, 2 * 1024 * 1024 * 1024);
  assert.equal(createdOnMikrotik[0].shared_users, 2);
  assert.equal(dbRows.length, 2);
  assert.equal(dbRows[0].last_router_id, routerOwned.id);
  assert.equal(dbRows[0].origin_location_id, routerOwned.location_id);
  assert.equal(dbRows[0].user_id, undefined);
  assert.match(batchRes.vouchers[0].qr_url, /^http:\/\/wifi\.gwarinpa\.ng\/login\?code=VIP-/);

  // DB failure rolls back MikroTik user creation
  failDbInsertOnce = true;
  const failRes = await factory.provisionRouterVoucherBatch({
    router: routerOwned,
    userId,
    body: { quantity: 1, expiry_type: '1h', price: 100 },
  });
  assert.equal(failRes.generated, 0);
  assert.equal(deletedFromMikrotik.length, 1);
  assert.equal(deletedFromMikrotik[0].targetRouterId, routerOwned.id);

  // Ownership filtering on batch list & deletion
  const unownedBatches = await factory.listRouterVoucherBatches({
    allowedRouterIds: [routerOwned.id],
    filterRouterId: unownedRouterId,
  });
  assert.equal(unownedBatches.batches.length, 0);

  const deniedDelete = await factory.deleteRouterVoucherOrBatch({
    allowedRouterIds: [unownedRouterId],
    batchId: batchRes.batch_id,
  });
  assert.equal(deniedDelete.status, 404);
  assert.equal(dbRows.length, 2);

  const okDelete = await factory.deleteRouterVoucherOrBatch({
    allowedRouterIds: [routerOwned.id],
    batchId: batchRes.batch_id,
  });
  assert.equal(okDelete.success, true);
  assert.equal(okDelete.deleted, 2);
  assert.equal(okDelete.router_removed, 2);
  assert.equal(dbRows.length, 0);
});

test('operator router onboard, test-connection, and factory-vouchers enforce auth and ownership isolation', async () => {
  const mod = await loadOperatorRoutersModule();
  const ownerId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const strangerId = 'bbbbbbbb-2222-4222-8222-222222222222';
  const ownedRouterId = 'cccccccc-3333-4333-8333-333333333333';
  const strangerRouterId = 'dddddddd-4444-4444-8444-444444444444';

  const makeAuthMock = (currentUser) => ({
    validateUserAuth: async () => currentUser,
    userUnauthorizedResponse: (msg = 'Unauthorized') => Response.json({ error: msg }, { status: 401 }),
    authenticateOperatorRequest: async () => {
      if (!currentUser) return { user: null, error: 'Sign in required' };
      if (!currentUser.email_confirmed_at) return { user: null, error: 'Confirm email' };
      return { user: currentUser, error: null };
    },
  });

  // 1. Test /api/operators/routers/onboard
  const onboardSrc = stripImports(await read('app/api/operators/routers/onboard/route.js'))
    .replace('export async function POST', 'async function POST');

  let activeUser = null;
  const onboardPost = vm.runInNewContext(`${onboardSrc}\nPOST;`, {
    NextResponse: { json: (body, init) => Response.json(body, init) },
    DEFAULT_WG_SUBNET: '10.100.0.0/24',
    UUID_RE: mod.UUID_RE,
    resolveOperatorBaseUrl: () => 'https://www.africannetwork.com.ng',
    generateApiPassword,
    generateBootstrapToken,
    hashBootstrapToken,
    sanitizeOperatorRouter: mod.sanitizeOperatorRouter,
    ensureOperatorProfile: async () => {},
    selectVpsHubWithCapacity: async () => ({
      hub: { id: 'hub-1', name: 'Lagos Hub', public_ip: '2.25.15.1', wg_public_key: 'wg-pub-key', wg_subnet: '10.100.0.0/24' },
    }),
    allocateRouterSlotForHub: async () => ({ wg_tunnel_ip: '10.100.0.15', external_port: 8455 }),
    registerRouterPeerOnVps: async () => ({ success: true }),
    removeRouterPeerFromVps: async () => ({ success: true }),
    isValidWgPublicKey: (k) => /^[A-Za-z0-9+/]{43}=$/.test(String(k || '').trim()),
    testVpsHubConnection: async () => ({ wgPublicKey: 'wg-pub-key' }),
    getAuthorizedOperatorRouter: async (uid, rid) =>
      uid === ownerId && rid === ownedRouterId ? { role: 'owner', router: { id: rid, name: 'Owned', owner_id: ownerId } } : null,
    logger: { info: () => {}, error: () => {} },
    supabaseAdmin: {
      from() {
        return {
          insert(row) {
            return {
              select() {
                return {
                  single: async () => ({ data: { id: ownedRouterId, ...row }, error: null }),
                };
              },
            };
          },
          update(patch) {
            return {
              eq() { return this; },
              select() {
                return {
                  single: async () => ({ data: { id: ownedRouterId, ...patch }, error: null }),
                };
              },
            };
          },
        };
      },
    },
    authenticateOperatorRequest: async (req) => makeAuthMock(activeUser).authenticateOperatorRequest(req),
    userUnauthorizedResponse: (m) => makeAuthMock(activeUser).userUnauthorizedResponse(m),
    Date,
    String,
    Number,
    Boolean,
  });

  // Unauthenticated blocked
  assert.equal((await onboardPost(new Request('https://example.invalid/api/operators/routers/onboard', { method: 'POST', body: '{}' }))).status, 401);

  // Unconfirmed email blocked
  activeUser = { id: ownerId, email: 'op@example.com', email_confirmed_at: null };
  assert.equal((await onboardPost(new Request('https://example.invalid/api/operators/routers/onboard', { method: 'POST', body: '{}' }))).status, 401);

  // Stranger cannot refresh someone else's router_id
  activeUser = { id: strangerId, email: 'stranger@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' };
  const refreshDenied = await onboardPost(new Request('https://example.invalid/api/operators/routers/onboard', {
    method: 'POST',
    body: JSON.stringify({ router_id: ownedRouterId }),
  }));
  assert.equal(refreshDenied.status, 404);

  // Owner creates a new router and gets 1-line WireGuard setup command without leaking secret fields
  activeUser = { id: ownerId, email: 'op@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' };
  const createdRes = await onboardPost(new Request('https://example.invalid/api/operators/routers/onboard', {
    method: 'POST',
    body: JSON.stringify({ router_name: 'Kano Branch 1' }),
  }));
  assert.equal(createdRes.status, 201);
  const createdBody = await createdRes.json();
  assert.equal(createdBody.success, true);
  assert.equal(createdBody.router.password, undefined);
  assert.equal(createdBody.router.polling_secret, undefined);
  assert.equal(createdBody.router.bootstrap_token_hash, undefined);
  assert.match(createdBody.bootstrap.one_line_command, /\/tool fetch url="https:\/\/www\.africannetwork\.com\.ng\/api\/onboarding\/bootstrap\?token=/);

  // 2. Test /api/operators/routers/test-connection
  const testConnSrc = stripImports(await read('app/api/operators/routers/test-connection/route.js'))
    .replace('export async function GET', 'async function GET');

  let testConnCallArgs = null;
  let currentTestUser = null;
  const testConnGet = vm.runInNewContext(`${testConnSrc}\nGET;`, {
    NextResponse: { json: (body, init) => Response.json(body, init) },
    UUID_RE: mod.UUID_RE,
    URL,
    Date,
    Array,
    String,
    validateUserAuth: async () => currentTestUser,
    userUnauthorizedResponse: (m) => Response.json({ error: m }, { status: 401 }),
    getAuthorizedOperatorRouter: async (uid, rid) => {
      if (uid === ownerId && rid === ownedRouterId) {
        return {
          role: 'owner',
          router: {
            id: ownedRouterId,
            name: 'Owned Tunnel Router',
            connection_mode: 'direct',
            ip_address: '2.25.15.1',
            port: 8455,
            vps_hub_id: 'hub-1',
            onboarding_status: 'active',
          },
        };
      }
      if (uid === ownerId && rid === strangerRouterId) return null;
      return null;
    },
    loadVpsBlockedIps: async () => ['2.25.15.1'],
    assertResolvedHostIsPublic: async (host) => host,
    testConnection: async (opts) => {
      testConnCallArgs = opts;
      return { connected: true, success: true, status: 'online', model: 'RB750Gr3', version: '7.16' };
    },
    getHotspotProfiles: async () => [{ name: 'default' }, { name: 'hs-1day' }],
    getActiveSessions: async () => [{ user: '123456' }],
    getHotspotUsers: async () => [{ name: '123456' }, { name: '654321' }, { name: 'default-trial' }],
    Promise,
    supabaseAdmin: { from() { return { update() { return { eq: async () => ({ error: null }) }; } }; } },
  });

  assert.equal((await testConnGet(new Request(`https://example.invalid/api/operators/routers/test-connection?router_id=${ownedRouterId}`))).status, 401);
  currentTestUser = { id: strangerId, email_confirmed_at: '2026-01-01Z' };
  assert.equal((await testConnGet(new Request(`https://example.invalid/api/operators/routers/test-connection?router_id=${ownedRouterId}`))).status, 404);

  currentTestUser = { id: ownerId, email_confirmed_at: '2026-01-01Z' };
  assert.equal((await testConnGet(new Request('https://example.invalid/api/operators/routers/test-connection?router_id=not-uuid'))).status, 400);

  const okConnRes = await testConnGet(new Request(`https://example.invalid/api/operators/routers/test-connection?router_id=${ownedRouterId}`));
  assert.equal(okConnRes.status, 200);
  const okConnBody = await okConnRes.json();
  assert.equal(okConnBody.connected, true);
  assert.deepEqual(Array.from(okConnBody.profiles), ['default', 'hs-1day']);
  assert.equal(okConnBody.plans_count, 2);
  assert.equal(okConnBody.active_sessions_count, 1);
  assert.equal(okConnBody.vouchers_count, 2);
  assert.equal(testConnCallArgs.routerId, ownedRouterId);
  assert.equal(testConnCallArgs.strict, true);
  assert.equal(testConnCallArgs.skipLog, true);

  // 3. Test /api/operators/factory-vouchers POST isolation & SSRF check
  const factorySrc = stripImports(await read('app/api/operators/factory-vouchers/route.js'))
    .replace(/export\s+async\s+function\s+(GET|POST|DELETE)/g, 'async function $1');

  let factoryUser = null;
  let provisionedRouterId = null;
  const factoryPost = vm.runInNewContext(`${factorySrc}\nPOST;`, {
    NextResponse: { json: (body, init) => Response.json(body, init) },
    UUID_RE: mod.UUID_RE,
    voucherGenerateSchema: {},
    validateBody: async (_schema, req) => ({ data: await req.json(), error: null }),
    authenticateOperatorRequest: async () => makeAuthMock(factoryUser).authenticateOperatorRequest(),
    validateUserAuth: async () => factoryUser,
    userUnauthorizedResponse: (m) => makeAuthMock(factoryUser).userUnauthorizedResponse(m),
    listUserRouters: async () => [],
    getAuthorizedOperatorRouter: async (uid, rid) => {
      if (uid === ownerId && rid === ownedRouterId) {
        return { role: 'owner', router: { id: ownedRouterId, name: 'Owned Direct', connection_mode: 'direct', ip_address: '192.168.88.1', port: 443, vps_hub_id: null } };
      }
      return null;
    },
    loadVpsBlockedIps: async () => [],
    assertResolvedHostIsPublic: async (host) => {
      mod.assertSafePublicRouterHost(host);
      return host;
    },
    provisionRouterVoucherBatch: async ({ router }) => {
      provisionedRouterId = router.id;
      return { success: true, generated: 5, router_id: router.id };
    },
    listRouterVoucherBatches: async () => ({ success: true, batches: [] }),
    deleteRouterVoucherOrBatch: async () => ({ success: true }),
    URL,
  });

  // Unauthenticated
  assert.equal((await factoryPost(new Request('https://example.invalid/api/operators/factory-vouchers', { method: 'POST', body: '{}' }))).status, 401);

  // Stranger trying to mint vouchers on owner's router
  factoryUser = { id: strangerId, email: 's@example.com', email_confirmed_at: '2026-01-01Z' };
  const deniedMint = await factoryPost(new Request('https://example.invalid/api/operators/factory-vouchers', {
    method: 'POST',
    body: JSON.stringify({ router_id: ownedRouterId, quantity: 5 }),
  }));
  assert.equal(deniedMint.status, 404);
  assert.equal(provisionedRouterId, null);

  // SSRF safety triggers if an un-tunneled router holds a private IP
  factoryUser = { id: ownerId, email: 'op@example.com', email_confirmed_at: '2026-01-01Z' };
  const ssrfBlocked = await factoryPost(new Request('https://example.invalid/api/operators/factory-vouchers', {
    method: 'POST',
    body: JSON.stringify({ router_id: ownedRouterId, quantity: 5 }),
  }));
  assert.equal(ssrfBlocked.status, 400);
  assert.equal(provisionedRouterId, null);
});

test('platform fleet queries remain isolated from individual operator routers and migration is idempotent', async () => {
  const mikrotikSrc = await read('lib/mikrotik.js');
  const roamingSrc = await read('lib/roaming.js');

  assert.match(mikrotikSrc, /export\s+async\s+function\s+getMikroTikConfig[\s\S]{0,1200}\.is\('owner_id',\s*null\)/,
    'Platform default getMikroTikConfig must exclude individual owner routers');
  assert.match(mikrotikSrc, /export\s+async\s+function\s+syncPortalTemplateToOnlineRouters[\s\S]{0,1200}\.is\('owner_id',\s*null\)/,
    'Portal template broadcast must exclude individual owner routers');
  assert.match(mikrotikSrc, /export\s+async\s+function\s+syncPlanProfileToOnlineRouters[\s\S]{0,2000}\.is\('owner_id',\s*null\)/,
    'Plan profile broadcast must exclude individual owner routers');
  assert.match(roamingSrc, /from\('routers'\)[\s\S]{0,200}\.is\('owner_id',\s*null\)/,
    'Roaming lookup must not route global customers onto individual private routers');

  const db = new PGlite();
  try {
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id UUID PRIMARY KEY);
      CREATE TABLE public.profiles (id UUID PRIMARY KEY);
      CREATE TABLE public.locations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT);
      CREATE TABLE public.routers (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL);
      CREATE TABLE public.vouchers (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), last_router_id UUID, batch_id TEXT);
    `);

    const migrationSql = await read('supabase/migrations/20261203000008_operator_fleet_and_factory.sql');
    await db.exec(migrationSql);
    await db.exec(migrationSql); // Safe re-run

    const cols = (await db.query(`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND ((table_name IN ('routers', 'locations') AND column_name = 'owner_id')
          OR (table_name = 'vouchers' AND column_name = 'issued_by'))
    `)).rows;
    assert.equal(cols.length, 3);
  } finally {
    await db.close();
  }
});

test('operator registration allows omitting hidden Device address while still validating non-empty addresses', async () => {
  const withoutAddress = operatorRegistration({
    country: 'NG',
    businessName: 'Ikeja Fiber',
    email: 'owner@example.com',
    city: 'Lagos',
    routerName: 'Ikeja Office',
  });
  assert.equal(withoutAddress.deviceAddress, '');
  assert.equal(withoutAddress.routerName, 'Ikeja Office');

  const withValidAddress = operatorRegistration({
    country: 'NG',
    businessName: 'Ikeja Fiber',
    email: 'owner@example.com',
    city: 'Lagos',
    routerName: 'Ikeja Office 2',
    deviceAddress: '192.168.88.1',
  });
  assert.equal(withValidAddress.deviceAddress, '192.168.88.1');

  assert.throws(() => operatorRegistration({
    country: 'NG',
    businessName: 'Ikeja Fiber',
    email: 'owner@example.com',
    city: 'Lagos',
    routerName: 'Bad',
    deviceAddress: 'http://192.168.88.1:8080/bad',
  }), /IP address or hostname/i);

  const pageSrc = await read('app/operators/page.js');
  assert.doesNotMatch(pageSrc, /Device address/i);
});

test('allocateRouterSlotForHub skips live VPS peers and super-admin onboard supports migrating an existing router_id', async () => {
  const vpsHubSrc = stripImports(await read('lib/vps-hub.js'))
    .replace(/export\s+const\s+/g, 'const ')
    .replace(/export\s+(async\s+)?function\s+/g, '$1function ');

  const fakeHub = {
    id: '9625b4db-0a49-4950-bebe-e086243ef6fa',
    name: 'Hostinger Hub 1',
    public_ip: '2.25.15.1',
    provisioner_url: 'https://2.25.15.1:9443',
    api_secret: 'secret-val',
    wg_port: 51820,
    wg_subnet: '10.100.0.1/24',
    port_range_start: 8445,
    port_range_end: 18442,
    max_routers: 1000,
  };

  const vpsHubMod = vm.runInNewContext(
    `${vpsHubSrc}\n({ allocateRouterSlotForHub });`,
    {
      Agent: class Agent {},
      undiciFetch: async (url) => {
        if (String(url).endsWith('/api/peers')) {
          return new Response(
            JSON.stringify({
              success: true,
              peers: [
                { publicKey: 'CjuDBjD0kGuc2ACe19yqOx0cXgnpohbGtnJL0nOo7z0=', allowedIps: '10.100.0.2/32' },
                { publicKey: 'R/JrbQsSC+J1z38yIBjxx57vIeC8tbbvlS5N+F3fIwU=', allowedIps: '10.100.0.3/32' },
              ],
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected URL ${url}`);
      },
      supabaseAdmin: {
        rpc: async () => ({
          // Simulate RPC returning .2/8443 when DB lacks peers from another environment
          data: { wg_tunnel_ip: '10.100.0.2', external_port: 8443 },
          error: null,
        }),
        from() {
          return {
            select: async () => ({ data: [], error: null }),
          };
        },
      },
      AbortSignal,
      JSON,
      Date,
      URL,
      Set,
      Map,
      Array,
      Number,
      String,
      Boolean,
      Error,
      Math,
      RegExp,
      Promise,
    }
  );

  const safeSlot = await vpsHubMod.allocateRouterSlotForHub(fakeHub);
  assert.equal(safeSlot.wg_tunnel_ip, '10.100.0.4');
  assert.equal(safeSlot.external_port, 8445);

  // Verify POST /api/super-admin/routers/onboard updates existing Moscow row without inserting a duplicate
  const adminOnboardSrc = stripImports(await read('app/api/super-admin/routers/onboard/route.js'))
    .replace('export async function POST', 'async function POST');

  const moscowRow = {
    id: '744d1b60-ec87-4180-85c2-1c2e8b018d4e',
    name: 'Moscow 24 Hours',
    identity: 'Branch Router 3',
    location_id: '94b6a6ed-046f-4e60-838f-44fe8c6e46ce',
    dns_name: 'hotspot.moscow.net',
    hotspot_server_name: 'hotspot1',
    username: 'api-user',
    password: 'old-password',
    polling_secret: 'existing-secret-hex-0123456789abcdef0123456789ab',
  };

  let inserted = 0;
  let updatedPatch = null;
  const adminOnboardPost = vm.runInNewContext(`${adminOnboardSrc}\nPOST;`, {
    NextResponse: { json: (body, init) => Response.json(body, init) },
    DEFAULT_WG_SUBNET: '10.100.0.0/16',
    validateAdminAuth: async () => true,
    adminUnauthorizedResponse: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
    selectVpsHubWithCapacity: async () => ({ hub: { ...fakeHub, wg_public_key: 'sJICAg2sAoKevnL+UrWpT2bLro8mK1bdRmOZXo2E6wM=' } }),
    allocateRouterSlotForHub: async () => safeSlot,
    registerRouterPeerOnVps: async () => ({}),
    removeRouterPeerFromVps: async () => ({}),
    testVpsHubConnection: async () => ({ ok: true }),
    isValidWgPublicKey: () => true,
    generateApiPassword,
    generateBootstrapToken,
    hashBootstrapToken,
    resolvePublicBaseUrl: () => 'https://www.africannetwork.com.ng',
    logger: { info: () => {}, error: () => {} },
    supabaseAdmin: {
      from() {
        return {
          select() {
            return {
              eq(_col, val) {
                return {
                  maybeSingle: async () => ({ data: val === moscowRow.id ? moscowRow : null, error: null }),
                };
              },
            };
          },
          insert() {
            inserted++;
            throw new Error('Should update existing row instead of inserting');
          },
          update(patch) {
            updatedPatch = patch;
            return {
              eq() { return this; },
              select() {
                return {
                  single: async () => ({ data: { ...moscowRow, ...patch }, error: null }),
                };
              },
            };
          },
        };
      },
    },
    Date,
    String,
    Number,
    Boolean,
  });

  const migRes = await adminOnboardPost(new Request('https://www.africannetwork.com.ng/api/super-admin/routers/onboard', {
    method: 'POST',
    body: JSON.stringify({ router_id: moscowRow.id, mode: 'bootstrap_script', preserve_existing: true }),
  }));
  assert.equal(migRes.status, 200);
  const migBody = await migRes.json();
  assert.equal(migBody.success, true);
  assert.equal(inserted, 0);
  assert.equal(updatedPatch.ip_address, '2.25.15.1');
  assert.equal(updatedPatch.port, 8445);
  assert.equal(updatedPatch.wg_tunnel_ip, '10.100.0.4');
  assert.equal(updatedPatch.polling_secret, moscowRow.polling_secret);
  assert.equal(updatedPatch.dns_name, 'hotspot.moscow.net');
  assert.match(migBody.bootstrap.one_line_command, /https:\/\/www\.africannetwork\.com\.ng\/api\/onboarding\/bootstrap\?token=/);
});

test('operator local Wi-Fi auto-setup registers VPS peer directly, rolls back on DB failure, and drives Android/Bridge transports', async () => {
  const mod = await loadOperatorRoutersModule();
  const onboardSrc = stripImports(await read('app/api/operators/routers/onboard/route.js'))
    .replace('export async function POST', 'async function POST');

  const ownerId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const routerId = 'cccccccc-3333-4333-8333-333333333333';
  const validWgKey = 'EZwOIjr0/nkkqLzg3kqiADbMaxd329rn5atQRuMJw3A=';
  let registeredPeers = [];
  let removedPeers = [];
  let failInsert = false;

  const onboardPost = vm.runInNewContext(`${onboardSrc}\nPOST;`, {
    NextResponse: { json: (body, init) => Response.json(body, init) },
    DEFAULT_WG_SUBNET: '10.100.0.0/24',
    UUID_RE: mod.UUID_RE,
    resolveOperatorBaseUrl: () => 'https://www.africannetwork.com.ng',
    generateApiPassword,
    generateBootstrapToken,
    hashBootstrapToken,
    sanitizeOperatorRouter: mod.sanitizeOperatorRouter,
    ensureOperatorProfile: async () => {},
    selectVpsHubWithCapacity: async () => ({
      hub: {
        id: 'hub-1',
        name: 'Hostinger Hub 1',
        public_ip: '2.25.15.1',
        wg_port: 51820,
        wg_public_key: 'sJICAg2sAoKevnL+UrWpT2bLro8mK1bdRmOZXo2E6wM=',
        wg_subnet: '10.100.0.1/24',
      },
    }),
    allocateRouterSlotForHub: async () => ({ wg_tunnel_ip: '10.100.0.6', external_port: 8447 }),
    registerRouterPeerOnVps: async (_hub, peer) => {
      registeredPeers.push(peer);
      return { success: true };
    },
    removeRouterPeerFromVps: async (_hub, peer) => {
      removedPeers.push(peer);
      return { success: true };
    },
    isValidWgPublicKey: (k) => /^[A-Za-z0-9+/]{43}=$/.test(String(k || '').trim()),
    testVpsHubConnection: async () => ({ wgPublicKey: 'sJICAg2sAoKevnL+UrWpT2bLro8mK1bdRmOZXo2E6wM=' }),
    getAuthorizedOperatorRouter: async (uid, rid) =>
      uid === ownerId && rid === routerId
        ? { role: 'owner', router: { id: rid, name: 'Existing Cafe', owner_id: ownerId, username: 'mycollectivesub', password: 'pw', polling_secret: 'sec1234567890abcdef' } }
        : null,
    authenticateOperatorRequest: async () => ({ user: { id: ownerId, email: 'op@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' }, error: null }),
    userUnauthorizedResponse: (msg = 'Unauthorized') => Response.json({ error: msg }, { status: 401 }),
    logger: { info: () => {}, error: () => {} },
    supabaseAdmin: {
      from() {
        return {
          insert(row) {
            return {
              select() {
                return {
                  single: async () =>
                    failInsert
                      ? { data: null, error: new Error('db insert boom') }
                      : { data: { id: routerId, ...row }, error: null },
                };
              },
            };
          },
          update(patch) {
            return {
              eq() { return this; },
              select() {
                return {
                  single: async () => ({ data: { id: routerId, ...patch }, error: null }),
                };
              },
            };
          },
        };
      },
    },
    Date,
    String,
    Number,
    Boolean,
  });

  // Invalid WG key rejected
  const badKeyRes = await onboardPost(new Request('https://www.africannetwork.com.ng/api/operators/routers/onboard', {
    method: 'POST',
    body: JSON.stringify({ mode: 'local_connector', router_name: 'Cafe 1', wg_public_key: 'short' }),
  }));
  assert.equal(badKeyRes.status, 400);

  // Valid local_connector onboard registers peer and returns credentials + vps info without leaking router secrets
  const okRes = await onboardPost(new Request('https://www.africannetwork.com.ng/api/operators/routers/onboard', {
    method: 'POST',
    body: JSON.stringify({ mode: 'local_connector', router_name: 'Cafe 1', wg_public_key: validWgKey }),
  }));
  assert.equal(okRes.status, 201);
  const okBody = await okRes.json();
  assert.equal(okBody.mode, 'local_connector');
  assert.equal(okBody.router.password, undefined);
  assert.equal(okBody.vps.wg_tunnel_ip, '10.100.0.6');
  assert.equal(okBody.vps.external_port, 8447);
  assert.ok(okBody.credentials.password);
  assert.ok(okBody.polling_secret);
  assert.equal(registeredPeers.length, 1);

  // DB failure rolls back the VPS peer so nothing leaks
  failInsert = true;
  const rollbackRes = await onboardPost(new Request('https://www.africannetwork.com.ng/api/operators/routers/onboard', {
    method: 'POST',
    body: JSON.stringify({ mode: 'local_connector', router_name: 'Cafe Fail', wg_public_key: validWgKey }),
  }));
  assert.equal(rollbackRes.status, 500);
  assert.equal(removedPeers.length, 1);
  assert.equal(removedPeers[0].publicKey, validWgKey);

  // Verify browser local Wi-Fi module & bridge wiring
  const wifiMod = await import('../lib/operator-local-wifi.js');
  assert.equal(wifiMod.isPrivateLanIpv4('192.168.88.1'), true);
  assert.equal(wifiMod.isPrivateLanIpv4('10.0.0.1'), true);
  assert.equal(wifiMod.isPrivateLanIpv4('172.16.10.1'), true);
  assert.equal(wifiMod.isPrivateLanIpv4('2.25.15.1'), false);
  assert.equal(wifiMod.isPrivateLanIpv4('127.0.0.1'), false);

  // Mock Android Capacitor MikroTikLocal plugin flow end-to-end (factory-reset router with zero certs on Binary API 8728)
  const executedBatches = [];
  let simCerts = [];
  const prevCap = globalThis.Capacitor;
  const prevFetch = globalThis.fetch;
  try {
    globalThis.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        MikroTikLocal: {
          async getWifiInfo() {
            return {
              wifiConnected: true,
              gatewayIp: '10.5.50.1',
              detectedGateway: true,
              localIp: '10.5.50.25',
              reachablePorts: [8728, 443],
            };
          },
          async executeBatch(payload) {
            executedBatches.push(payload);
            const firstPath = payload.commands?.[0]?.path;
            if (firstPath === '/system/resource/print') {
              return {
                transport: 'api:8728',
                results: [
                  [{ 'board-name': 'hAP ax^2', version: '7.19.6 (stable)' }],
                  [{ name: 'Existing-Cafe-Router' }],
                  [],
                  [],
                  [],
                  [{ name: 'wg-vps', 'public-key': validWgKey }],
                ],
              };
            }
            if (firstPath === '/ip/hotspot/profile/print') {
              return {
                transport: 'api:8728',
                results: [
                  [{ '.id': '*1', name: 'hsprof1' }],
                  [{ '.id': '*2', name: 'default', 'on-login': '' }],
                  [],
                  simCerts,
                  [{ '.id': '*3', name: 'www-ssl', certificate: 'none', disabled: 'true' }],
                  [],
                  [],
                  [{ '.id': '*4', chain: 'input' }],
                  [],
                  [],
                ],
              };
            }
            // Simulate RouterOS 7 Binary API 8728: /certificate/sign signs in place (rejects `name=`)
            const batchResults = [];
            for (const cmd of payload.commands || []) {
              if (cmd.path === '/certificate/add' && cmd.params?.name === 'mcs-api-cert') {
                simCerts = [{ '.id': '*C1', name: 'mcs-api-cert', 'private-key': 'false', expired: 'false' }];
                batchResults.push([]);
              } else if (cmd.path === '/certificate/sign' && !cmd.params?.name && (cmd.params?.number === '*C1' || cmd.params?.numbers === '*C1')) {
                simCerts = [{ '.id': '*C1', name: 'mcs-api-cert', 'private-key': 'true', flags: 'K', expired: 'false' }];
                batchResults.push([]);
              } else if (cmd.path === '/certificate/print') {
                batchResults.push([...simCerts]);
              } else {
                batchResults.push([]);
              }
            }
            return { transport: 'api:8728', results: batchResults };
          },
        },
      },
    };
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/operators/routers/onboard')) {
        return Response.json(okBody, { status: 201 });
      }
      if (String(url).includes('/api/operators/routers/test-connection')) {
        return Response.json({ connected: true, success: true }, { status: 200 });
      }
      throw new Error(`Unexpected fetch ${url}`);
    };

    const transport = await wifiMod.detectLocalWifiTransport();
    assert.equal(transport.available, true);
    assert.equal(transport.transport, 'capacitor_android');
    assert.equal(transport.wifiConnected, true);
    assert.equal(transport.gatewayIp, '10.5.50.1');
    assert.deepEqual(transport.reachablePorts, [8728, 443]);

    const applyRes = await wifiMod.applyOperatorConfigOverWifi({
      localIp: '10.5.50.1',
      localUsername: 'admin',
      localPassword: '',
      routerName: '',
      alreadyConfigured: true,
      cloudUrl: 'https://www.africannetwork.com.ng',
      authToken: 'op-jwt-token',
    });
    assert.equal(applyRes.success, true);
    assert.equal(applyRes.autoSetupOk, true);
    assert.equal(executedBatches[0].port, 0);
    const allCmds = executedBatches.flatMap((b) => b.commands || []);
    assert.ok(
      allCmds.some((c) => c.path === '/certificate/add' && c.params.name === 'mcs-api-cert' && String(c.params['key-usage'] || '').includes('key-cert-sign')),
      '/certificate/add must include key-cert-sign so RouterOS 7.19+ allows self-signing without an external CA'
    );
    assert.ok(allCmds.some((c) => c.path === '/certificate/sign' && c.params.number === '*C1' && !c.params.name));
    assert.ok(allCmds.every((c) => c.path !== '/certificate/sign' || !c.params.name), '/certificate/sign must never pass invalid name= param');
    const applyBatch = executedBatches.find((b) => (b.commands || []).some((c) => c.path === '/interface/wireguard/peers/add'));
    const wwwSslIdx = applyBatch.commands.findIndex((c) => c.path === '/ip/service/set');
    const wgPeerIdx = applyBatch.commands.findIndex((c) => c.path === '/interface/wireguard/peers/add');
    const wgAddrIdx = applyBatch.commands.findIndex((c) => c.path === '/ip/address/add');
    assert.ok(wgAddrIdx >= 0 && wgPeerIdx >= 0 && wgPeerIdx < wwwSslIdx, 'WireGuard tunnel must be applied BEFORE www-ssl service binding');
    const wwwSslCmd = applyBatch.commands[wwwSslIdx];
    assert.equal(wwwSslCmd.params.address, '');
    assert.equal(wwwSslCmd.params.certificate, 'mcs-api-cert');
    assert.ok(applyBatch.commands.some((c) => c.path === '/ip/firewall/filter/add' && c.params['place-before'] === '*4'));
    assert.ok(applyBatch.commands.some((c) => c.path === '/system/script/add' && c.params.name === 'an-watchdog-script' && c.params.policy === 'ftp,read,write,policy,test,sensitive'));
  } finally {
    if (prevCap === undefined) delete globalThis.Capacitor;
    else globalThis.Capacitor = prevCap;
    globalThis.fetch = prevFetch;
  }

  // Static guards for local bridge, Electron app, CSP, Capacitor config, native plugin, and Operator Dashboard UI
  const [bridgeSrc, desktopSrc, nextCfg, fleetSrc, capCfgRaw, pluginJava] = await Promise.all([
    read('router-connector/server.mjs'),
    read('desktop/main.mjs'),
    read('next.config.mjs'),
    read('app/operators/OperatorFleetTab.js'),
    read('mobile/capacitor.config.json'),
    read('mobile/android/MikroTikLocalPlugin.java'),
  ]);
  const capCfg = JSON.parse(capCfgRaw);
  assert.equal(capCfg.server.url, 'https://www.africannetwork.com.ng', 'Capacitor server.url must be pure origin without path');
  assert.equal(capCfg.server.appStartPath, '/operators/dashboard');
  assert.equal(capCfg.android.adjustMarginsForEdgeToEdge, 'force');
  assert.ok(pluginJava.includes('getWifiInfo') && pluginJava.includes('executeViaRest'));
  assert.ok(pluginJava.includes('RouterCommandException') && pluginJava.includes('45000'));
  assert.ok(bridgeSrc.includes('/api/operator/onboard') && bridgeSrc.includes('/api/probe') && bridgeSrc.includes('Access-Control-Allow-Private-Network'));
  assert.ok(desktopSrc.includes('/api/operator/onboard') && desktopSrc.includes('/api/probe'));
  assert.ok(nextCfg.includes('http://127.0.0.1:4782'));
  assert.ok(fleetSrc.includes('OperatorWifiAutoSetup') && fleetSrc.includes('Wi-Fi Auto-Setup'));
});

test('hotspot presets, clean PIN/User portal, WiFi 6 expiry kick, paused/user-pass vouchers, and configure API work end-to-end', async () => {
  const presetsMod = await import('../lib/router-hotspot-presets.js');
  const expiryMod = await import('../lib/voucher-expiry.js');
  const onboardingMod = await import('../lib/zero-touch-onboarding.js');

  // 1. Clean PIN | User portal generation (no third-party leaks)
  const cleanFiles = presetsMod.generateCleanTicketPortalFiles({
    businessName: 'Abuja Fast Wi-Fi',
    theme: presetsMod.PORTAL_THEMES.CLEAN_PIN_USER,
    accentColor: '#035EC8',
  });
  assert.deepEqual(
    Object.keys(cleanFiles).sort(),
    ['hotspot/alogin.html', 'hotspot/login.html', 'hotspot/logout.html', 'hotspot/status.html']
  );
  assert.match(cleanFiles['hotspot/login.html'], /Voucher PIN/);
  assert.match(cleanFiles['hotspot/login.html'], /setMode\('pin'\)/);
  assert.match(cleanFiles['hotspot/login.html'], /setMode\('user'\)/);
  assert.match(cleanFiles['hotspot/login.html'], /hexMD5/);
  assert.match(cleanFiles['hotspot/login.html'], /Try Free Internet Trial/);
  assert.doesNotMatch(cleanFiles['hotspot/login.html'], /mikroticket/i);
  assert.doesNotMatch(cleanFiles['hotspot/login.html'], /Buy Wi-Fi Voucher Online/);

  const brandedFiles = presetsMod.generateCleanTicketPortalFiles({
    businessName: 'Lagos Hub',
    theme: presetsMod.PORTAL_THEMES.AFRICAN_NETWORK,
  });
  assert.match(brandedFiles['hotspot/login.html'], /Buy Wi-Fi Voucher Online/);

  // 2. Quick Ticket HotSpot API batch disables FastTrack, moves www off port 80, sets DNS & HotSpot
  const cmds = presetsMod.buildQuickHotspotApiBatch({
    lanIp: '192.168.88.1',
    bridgeName: 'bridge',
    dnsName: 'wifi.abuja.ng',
    dnsServers: '1.1.1.1, 8.8.8.8',
    enableTrial: true,
    trialUptime: '30m',
    trialReset: '1d',
    existingFilters: [{ '.id': '*F1', action: 'fasttrack-connection', disabled: 'false' }],
    existingServices: [{ '.id': '*S1', name: 'www', port: '80' }],
    existingNat: [],
    existingPools: [],
    existingHsProfiles: [],
    existingHsServers: [],
  });
  assert.ok(cmds.some((c) => c.path === '/ip/firewall/filter/set' && c.params['.id'] === '*F1' && c.params.disabled === 'yes'));
  assert.ok(cmds.some((c) => c.path === '/ip/service/set' && c.params['.id'] === '*S1' && c.params.port === '87'));
  assert.ok(cmds.some((c) => c.path === '/ip/dns/set' && c.params['allow-remote-requests'] === 'yes' && c.params.servers === '1.1.1.1,8.8.8.8'));
  assert.ok(cmds.some((c) => c.path === '/ip/pool/add' && c.params.ranges === '192.168.88.2-192.168.88.254'));
  assert.ok(cmds.some((c) => c.path === '/ip/firewall/nat/add' && c.params['src-address'] === '192.168.88.0/24'));
  assert.ok(cmds.some((c) => c.path === '/ip/hotspot/profile/add' && c.params['dns-name'] === 'wifi.abuja.ng' && c.params['login-by'].includes('trial')));
  assert.ok(cmds.some((c) => c.path === '/ip/hotspot/add' && c.params.interface === 'bridge'));

  // 3. Zero-touch script embeds preset lines ONLY when setupPreset !== 'existing'
  const rscExisting = onboardingMod.generateZeroTouchRouterScript({
    routerName: 'Existing',
    vpsPublicIp: '2.25.15.1',
    vpsWgPublicKey: 'sJICAg2sAoKevnL+UrWpT2bLro8mK1bdRmOZXo2E6wM=',
    tunnelIp: '10.100.0.10',
    setupPreset: 'existing',
  });
  assert.doesNotMatch(rscExisting, /action=fasttrack-connection/);

  const rscQuick = onboardingMod.generateZeroTouchRouterScript({
    routerName: 'Fresh',
    vpsPublicIp: '2.25.15.1',
    vpsWgPublicKey: 'sJICAg2sAoKevnL+UrWpT2bLro8mK1bdRmOZXo2E6wM=',
    tunnelIp: '10.100.0.11',
    dnsName: 'wifi.fresh.ng',
    dnsServers: '1.1.1.1,8.8.8.8',
    setupPreset: 'quick_ticket',
  });
  assert.match(rscQuick, /action=fasttrack-connection/);
  assert.match(rscQuick, /allow-remote-requests=yes servers=1\.1\.1\.1,8\.8\.8\.8/);
  assert.match(rscQuick, /dns-name="wifi\.fresh\.ng"/);

  // 4. Expiry hooks: ANP1| paused guard + dual legacy/WiFi 6 registration-table MAC kick + uptime_only deadline
  assert.match(expiryMod.FIRST_LOGIN_SCRIPT, /"ANP1\|"/);
  assert.match(expiryMod.EXPIRY_SWEEP_SCRIPT, /\/interface wireless registration-table remove/);
  assert.match(expiryMod.EXPIRY_SWEEP_SCRIPT, /\/interface wifi registration-table remove/);
  assert.equal(expiryMod.voucherDeadline({ expiry_policy: 'uptime_only', duration: '1d', created_at: '2026-01-01T00:00:00Z' }), null);

  // 5. Voucher factory: PIN-only vs User+Pass, Paused vs Elapsed, and Days/Hours/Minutes custom duration
  const factorySrc = stripImports(await read('lib/voucher-factory.js'))
    .replace(/export\s+const\s+/g, 'const ')
    .replace(/export\s+(async\s+)?function\s+/g, '$1function ');
  const mkCalls = [];
  const savedRows = [];
  const factoryVm = vm.runInNewContext(`${factorySrc}\n({ provisionRouterVoucherBatch });`, {
    supabaseAdmin: {
      from() {
        return {
          insert(row) {
            savedRows.push(row);
            return { select() { return { single: async () => ({ data: { id: `v-${savedRows.length}` }, error: null }) }; } };
          },
        };
      },
    },
    durationSeconds,
    createOrQueueHotspotUser: async (opts) => {
      mkCalls.push(opts);
      return { routerId: `*U${mkCalls.length}`, profile: 'an-paused-1-10M-10M', queued: false };
    },
    deleteHotspotUser: async () => {},
    getHotspotUsers: async () => [],
    Math, Date, Set, Map, Array, Number, String, Boolean, Error, encodeURIComponent, parseFloat, isNaN,
  });

  const pausedUserPassRes = await factoryVm.provisionRouterVoucherBatch({
    router: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Cafe', dns_name: 'wifi.cafe.ng', connection_mode: 'direct', ip_address: '2.25.15.1', onboarding_status: 'active' },
    userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    body: {
      quantity: 1,
      code_format: 'numbers_only',
      code_length: 7,
      login_mode: 'user_pass',
      password_length: 6,
      expiry_mode: 'paused',
      expiry_type: 'custom',
      duration_days: 1,
      duration_hours: 2,
      duration_minutes: 30,
      upload_speed: '10M',
      download_speed: '10M',
      price: 750,
      plan_name: 'Custom Paused',
    },
  });
  assert.equal(pausedUserPassRes.success, true);
  assert.equal(pausedUserPassRes.login_mode, 'user_pass');
  assert.equal(pausedUserPassRes.expiry_mode, 'paused');
  assert.equal(pausedUserPassRes.expiry_policy, 'uptime_only');
  assert.equal(pausedUserPassRes.limit_uptime, '1590m');
  assert.equal(pausedUserPassRes.expiry_label, '1d 2h 30m');
  assert.equal(mkCalls[0].login_mode, 'user_pass');
  assert.equal(mkCalls[0].expiryPolicy, 'uptime_only');
  assert.equal(mkCalls[0].code.length, 7);
  assert.equal(mkCalls[0].password.length, 6);
  assert.equal(pausedUserPassRes.vouchers[0].password, mkCalls[0].password);
  assert.equal(savedRows[0].expiry_policy, 'uptime_only');

  // 6. Configure API route enforces owner-only auth and updates DNS / Trial / Portal
  const cfgSrc = stripImports(await read('app/api/operators/routers/configure/route.js'))
    .replace(/export\s+async\s+function\s+(GET|POST)/g, 'async function $1');
  const ownerId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const routerId = 'cccccccc-3333-4333-8333-333333333333';
  const restWrites = [];
  const fileWrites = [];
  let dbDnsPatch = null;
  let activeCfgUser = null;

  const cfgApi = vm.runInNewContext(`${cfgSrc}\n({ GET, POST });`, {
    NextResponse: { json: (body, init) => Response.json(body, init) },
    UUID_RE: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    SETUP_PRESETS: presetsMod.SETUP_PRESETS,
    PORTAL_THEMES: presetsMod.PORTAL_THEMES,
    sanitizeDnsHostname: presetsMod.sanitizeDnsHostname,
    sanitizeDnsServers: presetsMod.sanitizeDnsServers,
    sanitizeHexColor: presetsMod.sanitizeHexColor,
    sanitizeTrialUptime: presetsMod.sanitizeTrialUptime,
    generateCleanTicketPortalFiles: presetsMod.generateCleanTicketPortalFiles,
    buildQuickHotspotApiBatch: presetsMod.buildQuickHotspotApiBatch,
    validateUserAuth: async () => activeCfgUser,
    authenticateOperatorRequest: async () => activeCfgUser ? { user: activeCfgUser, error: null } : { user: null, error: 'Sign in' },
    userUnauthorizedResponse: (m) => Response.json({ error: m }, { status: 401 }),
    getAuthorizedOperatorRouter: async (uid, rid, opts) => {
      if (uid === ownerId && rid === routerId) {
        return {
          role: 'owner',
          router: { id: routerId, name: 'Kano Hub', dns_name: 'hotspot.old.ng', connection_mode: 'direct', ip_address: '2.25.15.1', port: 8450, vps_hub_id: 'hub-1', onboarding_status: 'active' },
        };
      }
      if (opts?.allowStaffRoles?.includes('owner') && uid !== ownerId) return null;
      return null;
    },
    loadVpsBlockedIps: async () => [],
    assertResolvedHostIsPublic: async (h) => h,
    buildMikroTikRequest: async (endpoint) => ({ url: `https://mock-router${endpoint}`, headers: {} }),
    detectHotspotDirectory: () => 'hotspot',
    writeRouterTextFile: async (path, content) => { fileWrites.push({ path, len: content.length }); return true; },
    ensureFirstLoginExpiry: async () => {},
    ensureFirstLoginExpiryForAllProfiles: async () => {},
    supabaseAdmin: {
      from() {
        return {
          update(patch) {
            dbDnsPatch = patch;
            return { eq: async () => ({ error: null }) };
          },
        };
      },
    },
    fetch: async (url, init = {}) => {
      const path = new URL(url).pathname;
      if (init.method === 'POST') {
        restWrites.push({ path, body: JSON.parse(init.body || '{}') });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (path === '/rest/ip/dns') return new Response(JSON.stringify({ servers: '1.1.1.1,8.8.8.8', 'allow-remote-requests': 'true' }), { status: 200 });
      if (path === '/rest/ip/hotspot') return new Response(JSON.stringify([{ '.id': '*H1', name: 'an-hs-1', interface: 'bridge', profile: 'an-hsp-1' }]), { status: 200 });
      if (path === '/rest/ip/hotspot/profile') return new Response(JSON.stringify([{ '.id': '*P1', name: 'an-hsp-1', 'dns-name': 'hotspot.old.ng', 'login-by': 'cookie,http-chap,http-pap,mac-cookie', 'trial-uptime-limit': '00:30:00', 'html-directory': 'hotspot' }]), { status: 200 });
      if (path === '/rest/ip/firewall/filter') return new Response(JSON.stringify([{ '.id': '*F1', action: 'fasttrack-connection', disabled: 'false' }]), { status: 200 });
      if (path === '/rest/system/scheduler') return new Response(JSON.stringify([{ '.id': '*SC1', name: 'an-voucher-expiry-v1', interval: '10s' }]), { status: 200 });
      return new Response(JSON.stringify([]), { status: 200 });
    },
    AbortSignal, URL, Date, Array, Object, Set, String, Number, Boolean, Error, Promise, JSON, encodeURIComponent,
  });

  // Unauthenticated blocked
  assert.equal((await cfgApi.GET(new Request(`https://example.invalid/api/operators/routers/configure?router_id=${routerId}`))).status, 401);

  // Authenticated owner reads live config
  activeCfgUser = { id: ownerId, email: 'owner@example.com', email_confirmed_at: '2026-01-01Z' };
  const getRes = await cfgApi.GET(new Request(`https://example.invalid/api/operators/routers/configure?router_id=${routerId}`));
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.dns.servers, '1.1.1.1,8.8.8.8');
  assert.equal(getBody.network.fasttrack_enabled, true);
  assert.equal(getBody.trial.enabled, false);
  assert.equal(getBody.trial.uptime_limit, '3m');

  // Owner updates DNS + disables FastTrack
  const dnsRes = await cfgApi.POST(new Request('https://example.invalid/api/operators/routers/configure', {
    method: 'POST',
    body: JSON.stringify({ router_id: routerId, action: 'update_dns', dns_name: 'wifi.kano.ng', dns_servers: '9.9.9.9,1.1.1.1', disable_fasttrack: true }),
  }));
  assert.equal(dnsRes.status, 200);
  assert.equal(dbDnsPatch.dns_name, 'wifi.kano.ng');
  assert.ok(restWrites.some((w) => w.path === '/rest/ip/dns/set' && w.body.servers === '9.9.9.9,1.1.1.1'));
  assert.ok(restWrites.some((w) => w.path === '/rest/ip/firewall/filter/set' && w.body.disabled === 'yes'));

  // Owner pushes Clean PIN + User portal files
  const portalRes = await cfgApi.POST(new Request('https://example.invalid/api/operators/routers/configure', {
    method: 'POST',
    body: JSON.stringify({ router_id: routerId, action: 'push_portal', theme: 'cafe_lounge', business_name: 'Kano Cafe Wi-Fi' }),
  }));
  assert.equal(portalRes.status, 200);
  assert.equal(fileWrites.length, 4);
  assert.ok(fileWrites.some((f) => f.path === 'hotspot/login.html' && f.len > 1000));

  // Owner blocks internet sharing (TTL=1 anti-tethering mangle rule)
  const shareRes = await cfgApi.POST(new Request('https://example.invalid/api/operators/routers/configure', {
    method: 'POST',
    body: JSON.stringify({ router_id: routerId, action: 'update_sharing', block_sharing: true }),
  }));
  assert.equal(shareRes.status, 200);
  assert.ok(restWrites.some((w) => w.path === '/rest/ip/firewall/mangle/add' && w.body['new-ttl'] === 'set:1'));

  // Owner adds bypassed IP binding & validates bad MAC rejection
  const badMacRes = await cfgApi.POST(new Request('https://example.invalid/api/operators/routers/configure', {
    method: 'POST',
    body: JSON.stringify({ router_id: routerId, action: 'ip_binding_add', mac_address: 'not-a-mac', type: 'bypassed' }),
  }));
  assert.equal(badMacRes.status, 400);

  const okBindRes = await cfgApi.POST(new Request('https://example.invalid/api/operators/routers/configure', {
    method: 'POST',
    body: JSON.stringify({ router_id: routerId, action: 'ip_binding_add', mac_address: 'AA:BB:CC:DD:EE:FF', type: 'bypassed', comment: 'Lobby AP' }),
  }));
  assert.equal(okBindRes.status, 200);
  assert.ok(restWrites.some((w) => w.path === '/rest/ip/hotspot/ip-binding/add' && w.body['mac-address'] === 'AA:BB:CC:DD:EE:FF' && w.body.type === 'bypassed'));

  // Owner renames Wi-Fi 6 SSID
  const ssidRes = await cfgApi.POST(new Request('https://example.invalid/api/operators/routers/configure', {
    method: 'POST',
    body: JSON.stringify({ router_id: routerId, action: 'update_wifi_ssid', interface_id: '*W1', driver: 'wifi', ssid: 'Kano-Fast-5G' }),
  }));
  assert.equal(ssidRes.status, 200);
  assert.ok(restWrites.some((w) => w.path === '/rest/interface/wifi/set' && w.body['configuration.ssid'] === 'Kano-Fast-5G'));

  // Owner updates Automatic Cut-Off interval
  const cutoffRes = await cfgApi.POST(new Request('https://example.invalid/api/operators/routers/configure', {
    method: 'POST',
    body: JSON.stringify({ router_id: routerId, action: 'update_cutoff', interval: '2m' }),
  }));
  assert.equal(cutoffRes.status, 200);
  assert.ok(restWrites.some((w) => w.path === '/rest/system/scheduler/set' && w.body['.id'] === '*SC1' && w.body.interval === '2m'));

  // Safe migration of an already-configured router with a different HotSpot server & profile + Hotspot Sharing OFF by default (TTL=1)
  const migrateCmds = presetsMod.buildQuickHotspotApiBatch({
    lanIp: '10.5.50.1',
    bridgeName: 'bridge-guest',
    dnsName: 'wifi.migrated.ng',
    dnsServers: '1.1.1.1,8.8.8.8',
    existingHsServers: [{ '.id': '*HS9', name: 'legacy-hs', interface: 'bridge-guest', profile: 'legacy-prof', disabled: 'true' }],
    existingHsProfiles: [{ '.id': '*HP9', name: 'legacy-prof', 'dns-name': 'old.local' }],
  });
  assert.ok(migrateCmds.some((c) => c.path === '/ip/hotspot/profile/set' && c.params['.id'] === '*HP9' && c.params['dns-name'] === 'wifi.migrated.ng'));
  assert.ok(migrateCmds.some((c) => c.path === '/ip/hotspot/set' && c.params['.id'] === '*HS9' && c.params.profile === 'legacy-prof' && c.params.disabled === 'no'));
  assert.ok(!migrateCmds.some((c) => c.path === '/ip/hotspot/add'), 'must update existing HotSpot server in place without creating duplicates');
  assert.ok(migrateCmds.some((c) => c.path === '/ip/firewall/mangle/add' && c.params.action === 'change-ttl' && c.params['new-ttl'] === 'set:1' && c.params['out-interface'] === 'bridge-guest'), 'must turn hotspot sharing OFF (TTL=1) by default');

  const rscLines = presetsMod.buildQuickHotspotRouterOsLines({ bridgeName: 'bridge', dnsName: 'wifi.kano.ng' });
  assert.ok(rscLines.some((line) => line.includes('action=change-ttl') && line.includes('new-ttl=set:1')), '1-line bootstrap preset must disable hotspot sharing (TTL=1) by default');

  const allowSharingCmds = presetsMod.buildQuickHotspotApiBatch({
    lanIp: '192.168.88.1',
    bridgeName: 'bridge',
    blockSharing: false,
    existingMangle: [{ '.id': '*M1', action: 'change-ttl', 'new-ttl': 'set:1', comment: 'AN Block Internet Sharing' }],
  });
  assert.ok(allowSharingCmds.some((c) => c.path === '/ip/firewall/mangle/remove' && c.params['.id'] === '*M1'), 'explicitly allowing hotspot sharing must remove TTL=1 mangle rule');

  // apply_preset endpoint must turn hotspot sharing OFF by default and default free trial to 3m
  const presetRes = await cfgApi.POST(new Request('https://example.invalid/api/operators/routers/configure', {
    method: 'POST',
    body: JSON.stringify({ router_id: routerId, action: 'apply_preset', preset: 'quick_ticket', dns_name: 'wifi.kano.ng', enable_trial: true }),
  }));
  assert.equal(presetRes.status, 200);
  const presetBody = await presetRes.json();
  assert.equal(presetBody.sharing?.blocked, true);

  // Internet Free Trial defaults to 3m and treats custom bare numbers as minutes (never seconds)
  assert.equal(presetsMod.sanitizeTrialUptime('', '3m'), '3m');
  assert.equal(presetsMod.sanitizeTrialUptime('7', '3m'), '7m');
  assert.equal(presetsMod.sanitizeTrialUptime(12, '3m'), '12m');
  assert.equal(presetsMod.sanitizeTrialUptime('00:03:00', '3m'), '3m');
  const defaultTrialCmds = presetsMod.buildQuickHotspotApiBatch({ lanIp: '192.168.88.1', bridgeName: 'bridge', enableTrial: true });
  assert.ok(defaultTrialCmds.some((c) => c.path === '/ip/hotspot/profile/add' && c.params['trial-uptime-limit'] === '3m'), 'default trial uptime must be 3m');
  const customTrialRes = await cfgApi.POST(new Request('https://example.invalid/api/operators/routers/configure', {
    method: 'POST',
    body: JSON.stringify({ router_id: routerId, action: 'update_trial', enable_trial: true, trial_uptime: '7' }),
  }));
  assert.equal(customTrialRes.status, 200);
  const customTrialBody = await customTrialRes.json();
  assert.equal(customTrialBody.trial?.uptime_limit, '7m');
  assert.ok(restWrites.some((w) => w.path === '/rest/ip/hotspot/profile/set' && w.body['trial-uptime-limit'] === '7m'));

  // Verify MikroTicket visual design system, Recommended default preset, Hotspot Sharing OFF, 3m Trial & Tutorial Video guards
  const [cssSrc, wifiSetupSrc, cfgPanelSrc, voucherFactorySrc, landingSrc, navSrc, fleetSrc, tutorialCardSrc, swSrc] = await Promise.all([
    read('app/platform.css'),
    read('app/operators/OperatorWifiAutoSetup.js'),
    read('app/operators/OperatorRouterConfigPanel.js'),
    read('app/operators/OperatorVoucherFactory.js'),
    read('app/landing/page.js'),
    read('app/operators/OperatorWorkspaceNav.js'),
    read('app/operators/OperatorFleetTab.js'),
    read('app/components/TutorialVideoCard.js'),
    read('public/sw.js'),
  ]);
  assert.ok(cssSrc.includes('#d81b53') && cssSrc.includes('.mt-underline-tabs') && cssSrc.includes('.mt-cutoff-group'));
  assert.ok(wifiSetupSrc.includes("setup_preset: 'quick_ticket'") && wifiSetupSrc.includes('Recommended') && wifiSetupSrc.includes('block_sharing: true') && wifiSetupSrc.includes("trial_uptime: '3m'"));
  assert.ok(cfgPanelSrc.includes('Hotspot Setup (') && cfgPanelSrc.includes('Automatic Cut-Off') && cfgPanelSrc.includes('useState(true)') && cfgPanelSrc.includes('Hotspot Sharing:') && cfgPanelSrc.includes("trial_uptime: '3m'") && cfgPanelSrc.includes('Custom Trial Time (minutes)'));
  assert.ok(voucherFactorySrc.includes('Preview of the ticket') && voucherFactorySrc.includes('Output Format'));
  assert.ok(tutorialCardSrc.includes('/tutorials/african-network-app-tutorial.mp4') && tutorialCardSrc.includes('Download Tutorial Video (MP4)'));
  assert.ok(landingSrc.includes('TutorialVideoCard') && navSrc.includes('TutorialVideoCard') && fleetSrc.includes('TutorialVideoCard'));
  assert.ok(swSrc.includes("'/tutorials/'") && swSrc.includes("'.mp4'"));
});

test('reset-router onboarding deduplicates owned routers, starts offline until verified, and falls back to RouterOS CLI cert repair', async () => {
  const mod = await loadOperatorRoutersModule();
  const onboardSrc = stripImports(await read('app/api/operators/routers/onboard/route.js'))
    .replace('export async function POST', 'async function POST');

  const ownerId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const hubId = '9625b4db-0a49-4950-bebe-e086243ef6fa';
  const keyA = 'EZwOIjr0/nkkqLzg3kqiADbMaxd329rn5atQRuMJw3A=';
  const keyB = 'FZxPKks1/mllrM0h4lrjBEcNbye430so6buRSvNKx4B=';
  const keyC = 'GZyQLlt2/nmmsN1i5mskCFdOczf541tp7cvSTwOLy5C=';
  const keyD = 'H0zRMmu3/onntO2j6ntlDGePd0g652uq8dwTUxPMz6D=';

  const storedRouters = [];
  let nextSlotNum = 9;
  const removedPeers = [];
  const registeredPeers = [];

  const onboardPost = vm.runInNewContext(`${onboardSrc}\nPOST;`, {
    NextResponse: { json: (body, init) => Response.json(body, init) },
    DEFAULT_WG_SUBNET: '10.100.0.0/16',
    UUID_RE: mod.UUID_RE,
    resolveOperatorBaseUrl: () => 'https://www.africannetwork.com.ng',
    generateApiPassword,
    generateBootstrapToken,
    hashBootstrapToken,
    sanitizeOperatorRouter: mod.sanitizeOperatorRouter,
    ensureOperatorProfile: async () => {},
    selectVpsHubWithCapacity: async () => ({
      hub: {
        id: hubId,
        name: 'Hostinger Hub 1',
        public_ip: '2.25.15.1',
        wg_port: 51820,
        wg_public_key: 'sJICAg2sAoKevnL+UrWpT2bLro8mK1bdRmOZXo2E6wM=',
        wg_subnet: '10.100.0.0/16',
        is_active: true,
      },
    }),
    allocateRouterSlotForHub: async () => {
      const n = nextSlotNum++;
      return { wg_tunnel_ip: `10.100.0.${n}`, external_port: 8440 + n };
    },
    registerRouterPeerOnVps: async (_hub, peer) => {
      registeredPeers.push(peer);
      return { success: true };
    },
    removeRouterPeerFromVps: async (_hub, peer) => {
      removedPeers.push(peer);
      return { success: true };
    },
    isValidWgPublicKey: (k) => /^[A-Za-z0-9+/]{43}=$/.test(String(k || '').trim()),
    testVpsHubConnection: async () => ({ wgPublicKey: 'sJICAg2sAoKevnL+UrWpT2bLro8mK1bdRmOZXo2E6wM=' }),
    getAuthorizedOperatorRouter: async (uid, rid) => {
      const found = storedRouters.find((r) => r.id === rid && r.owner_id === uid);
      return found ? { role: 'owner', router: found } : null;
    },
    authenticateOperatorRequest: async () => ({
      user: { id: ownerId, email: 'op@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' },
      error: null,
    }),
    userUnauthorizedResponse: (msg = 'Unauthorized') => Response.json({ error: msg }, { status: 401 }),
    logger: { info: () => {}, error: () => {} },
    supabaseAdmin: {
      from(table) {
        if (table === 'vps_hubs') {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: {
                        id: hubId,
                        name: 'Hostinger Hub 1',
                        public_ip: '2.25.15.1',
                        wg_port: 51820,
                        wg_public_key: 'sJICAg2sAoKevnL+UrWpT2bLro8mK1bdRmOZXo2E6wM=',
                        wg_subnet: '10.100.0.0/16',
                        is_active: true,
                      },
                      error: null,
                    }),
                  };
                },
              };
            },
          };
        }
        return {
          select() {
            return {
              eq(_col, val) {
                return Promise.resolve({
                  data: storedRouters.filter((r) => r.owner_id === val),
                  error: null,
                });
              },
            };
          },
          insert(row) {
            const id = `00000000-0000-4000-8000-${String(storedRouters.length + 1).padStart(12, '0')}`;
            const saved = { id, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...row };
            storedRouters.push(saved);
            return {
              select() {
                return { single: async () => ({ data: saved, error: null }) };
              },
            };
          },
          update(patch) {
            let targetId = null;
            return {
              eq(col, val) {
                if (col === 'id') targetId = val;
                return this;
              },
              select() {
                return {
                  single: async () => {
                    const idx = storedRouters.findIndex((r) => r.id === targetId);
                    storedRouters[idx] = { ...storedRouters[idx], ...patch };
                    return { data: storedRouters[idx], error: null };
                  },
                };
              },
            };
          },
        };
      },
    },
    Date,
    String,
    Number,
    Boolean,
  });

  const post = (payload) => onboardPost(new Request('https://www.africannetwork.com.ng/api/operators/routers/onboard', {
    method: 'POST',
    body: JSON.stringify({ mode: 'local_connector', ...payload }),
  }));

  // 1. First onboard of "Rimi" inserts row as offline + pending_apply (NO false optimistic online) and stores serial
  const firstRes = await post({ router_name: 'Rimi', wg_public_key: keyA, hardware_serial: 'sn-rimi-0001' });
  assert.equal(firstRes.status, 201);
  const firstBody = await firstRes.json();
  assert.equal(firstBody.reconnected, false);
  assert.equal(firstBody.router.status, 'offline');
  assert.equal(firstBody.router.onboarding_status, 'pending_apply');
  assert.equal(storedRouters.length, 1);
  assert.equal(storedRouters[0].hardware_serial, 'SN-RIMI-0001');

  // 2. Factory reset (new WireGuard key, SAME hardware serial) reconnects the same row & rotates old keyA
  const resetRes = await post({ router_name: 'Rimi', wg_public_key: keyB, hardware_serial: 'SN-RIMI-0001' });
  assert.equal(resetRes.status, 200);
  const resetBody = await resetRes.json();
  assert.equal(resetBody.reconnected, true);
  assert.equal(resetBody.router.id, firstBody.router.id);
  assert.equal(resetBody.vps.wg_tunnel_ip, firstBody.vps.wg_tunnel_ip);
  assert.equal(storedRouters.length, 1, 'must NOT create duplicate router after factory reset');
  assert.ok(removedPeers.some((p) => p.publicKey === keyA), 'old WireGuard peer key must be cleaned up on VPS');

  // 3. A DIFFERENT physical router with the SAME name must be added as a new row and never overwrite the first
  const otherRes = await post({ router_name: 'Rimi', wg_public_key: keyC, hardware_serial: 'SN-OTHER-0002' });
  assert.equal(otherRes.status, 201);
  assert.equal((await otherRes.json()).reconnected, false);
  assert.equal(storedRouters.length, 2);
  assert.equal(storedRouters[0].wg_public_key, keyB, 'first router must be untouched');
  assert.equal(storedRouters[0].hardware_serial, 'SN-RIMI-0001');

  // 4. Several default-named "MikroTik" routers (offline or online) each become their own row
  const mk1 = await post({ router_name: 'MikroTik', wg_public_key: keyD, hardware_serial: 'SN-MK-0003' });
  assert.equal(mk1.status, 201);
  const mk2 = await post({ router_name: 'MikroTik', wg_public_key: keyA, hardware_serial: 'SN-MK-0004' });
  assert.equal(mk2.status, 201);
  const mk3 = await post({ router_name: 'MikroTik', wg_public_key: 'I1aSNnv4/pouuP3k7oumEHfQe1h763vr9exUVyQNA7E=' });
  assert.equal(mk3.status, 201, 'same name alone must never match an existing router');
  assert.equal(storedRouters.length, 5);

  // 5. Retrying the very same router (same serial or same key) reconnects instead of duplicating
  const retrySerial = await post({ router_name: 'Whatever', wg_public_key: keyC, hardware_serial: 'SN-MK-0003' });
  assert.equal(retrySerial.status, 200);
  assert.equal((await retrySerial.json()).router.id, storedRouters[2].id);
  const retryKey = await post({ router_name: 'Whatever', wg_public_key: 'I1aSNnv4/pouuP3k7oumEHfQe1h763vr9exUVyQNA7E=' });
  assert.equal(retryKey.status, 200);
  assert.equal(storedRouters.length, 5);

  // 5. Verify RouterOS CLI script fallback (`an-cert-repair`) when direct API /certificate/sign returns no cert
  const wifiMod = await import('../lib/operator-local-wifi.js');
  const cliBatches = [];
  let cliSigned = false;
  let scriptRemoved = false;
  const prevCap = globalThis.Capacitor;
  const prevFetch = globalThis.fetch;
  try {
    globalThis.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        MikroTikLocal: {
          async executeBatch(payload) {
            cliBatches.push(payload);
            const firstPath = payload.commands?.[0]?.path;
            if (firstPath === '/system/resource/print') {
              return {
                transport: 'api:8728',
                results: [
                  [{ 'board-name': 'hAP ax^2', version: '7.19.6 (stable)' }],
                  [{ name: 'MikroTik' }],
                  [], [], [],
                  [{ name: 'wg-vps', 'public-key': keyB }],
                ],
              };
            }
            if (firstPath === '/ip/hotspot/profile/print') {
              return {
                transport: 'api:8728',
                results: [
                  [], [], [], [], // ZERO certs
                  [{ '.id': '*3', name: 'www-ssl', certificate: 'none', disabled: 'true' }],
                  [], [], [], [], [],
                ],
              };
            }
            const out = [];
            for (const cmd of payload.commands || []) {
              if (cmd.path === '/system/script/add' && cmd.params?.name === 'an-cert-repair') {
                assert.match(String(cmd.params.policy || ''), /sensitive/, 'cert repair script must include sensitive policy');
                assert.equal(cmd.params['dont-require-permissions'], 'yes');
                out.push([]);
              } else if (cmd.path === '/system/script/run' && cmd.params?.['.id'] === '*SCR9') {
                // Binary API 8728 requires `.id` (not `number`) for /system/script/run
                cliSigned = true;
                out.push([]);
              } else if (cmd.path === '/system/script/remove' && cmd.params?.['.id'] === '*SCR9') {
                scriptRemoved = true;
                out.push([]);
              } else if (cmd.path === '/certificate/print') {
                out.push(cliSigned ? [{ '.id': '*C9', name: 'mcs-api-cert', 'private-key': 'true', expired: 'false' }] : []);
              } else if (cmd.path === '/system/script/print') {
                out.push([{ '.id': '*SCR9', name: 'an-cert-repair' }]);
              } else {
                out.push([]);
              }
            }
            return { transport: 'api:8728', results: out };
          },
        },
      },
    };
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/operators/routers/onboard')) {
        return Response.json(resetBody, { status: 200 });
      }
      if (String(url).includes('/api/operators/routers/test-connection')) {
        return Response.json({ connected: true, success: true }, { status: 200 });
      }
      throw new Error(`Unexpected fetch ${url}`);
    };

    const res = await wifiMod.applyOperatorConfigOverWifi({
      localIp: '192.168.88.1',
      localUsername: 'admin',
      localPassword: 'pw',
      routerName: 'Rimi',
      alreadyConfigured: true,
      cloudUrl: 'https://www.africannetwork.com.ng',
      authToken: 'op-jwt-token',
    });
    assert.equal(res.success, true);
    assert.equal(res.reconnected, true);
    assert.equal(res.autoSetupOk, true);
    assert.equal(res.router.status, 'online');
    assert.equal(cliSigned, true, 'must fall back to RouterOS CLI an-cert-repair script when direct sign yields no cert');
    assert.equal(scriptRemoved, true, 'temporary an-cert-repair script must be cleaned up');
    const finalApply = cliBatches.find((b) => (b.commands || []).some((c) => c.path === '/interface/wireguard/peers/add'));
    assert.ok(finalApply.commands.some((c) => c.path === '/ip/service/set' && c.params.certificate === 'mcs-api-cert'));
  } finally {
    if (prevCap === undefined) delete globalThis.Capacitor;
    else globalThis.Capacitor = prevCap;
    globalThis.fetch = prevFetch;
  }

  // 6. Verify test-connection accepts pending_apply and promotes onboarding_status to active
  const testConnSrc = stripImports(await read('app/api/operators/routers/test-connection/route.js'))
    .replace('export async function GET', 'async function GET');
  let promotedPatch = null;
  const testConnGet = vm.runInNewContext(`${testConnSrc}\nGET;`, {
    NextResponse: { json: (body, init) => Response.json(body, init) },
    UUID_RE: mod.UUID_RE,
    URL,
    Date,
    Array,
    String,
    validateUserAuth: async () => ({ id: ownerId }),
    userUnauthorizedResponse: (m) => Response.json({ error: m }, { status: 401 }),
    getAuthorizedOperatorRouter: async () => ({
      role: 'owner',
      router: {
        id: firstBody.router.id,
        name: 'Rimi',
        owner_id: ownerId,
        connection_mode: 'direct',
        ip_address: '2.25.15.1',
        port: 8449,
        vps_hub_id: hubId,
        onboarding_status: 'pending_apply',
        status: 'offline',
      },
    }),
    testConnection: async () => ({ connected: true, success: true, duration_ms: 95, router: { model: 'hAP ax^2', version: '7.19.6' } }),
    getHotspotProfiles: async () => [{ name: 'default' }],
    getActiveSessions: async () => [],
    getHotspotUsers: async () => [],
    assertResolvedHostIsPublic: async () => {},
    loadVpsBlockedIps: async () => [],
    supabaseAdmin: {
      from() {
        return {
          update(patch) {
            promotedPatch = patch;
            return { eq: async () => ({ error: null }) };
          },
        };
      },
    },
  });
  const tcRes = await testConnGet(new Request(`https://www.africannetwork.com.ng/api/operators/routers/test-connection?router_id=${firstBody.router.id}`));
  assert.equal(tcRes.status, 200);
  assert.equal((await tcRes.json()).connected, true);
  assert.equal(promotedPatch?.onboarding_status, 'active');
});
