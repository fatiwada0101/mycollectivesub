import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ownerPortalConfig, ownerPortalHtml, privateRouterAddress } from '../lib/operator-portal.js';

test('owner portal export keeps MikroTik login placeholders and escapes editable text', () => {
  const config = ownerPortalConfig({
    title: '<script>alert(1)</script>',
    welcome: '</p><img src=x onerror=alert(1)>',
    color: '#123abc', market: true, address: '192.168.88.1',
  });
  assert.ok(config);
  const html = ownerPortalHtml(config);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;\/p&gt;&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /\$\(link-login-only\)/);
  assert.match(html, /\$\(chap-id\)/);
  assert.match(html, /https:\/\/www\.africannetwork\.com\.ng\/market/);
});

test('router management accepts private network and VPN IPv4 addresses only', () => {
  assert.equal(privateRouterAddress('192.168.88.1'), '192.168.88.1');
  assert.equal(privateRouterAddress('10.1.2.3'), '10.1.2.3');
  assert.equal(privateRouterAddress('172.31.255.254'), '172.31.255.254');
  for (const address of ['8.8.8.8', '172.32.0.1', '192.168.999.1', 'router.local', '127.0.0.1']) {
    assert.equal(privateRouterAddress(address), '', `${address} must not become a remote management link`);
  }
  assert.equal(ownerPortalConfig({ title: 'Wi-Fi', welcome: 'Welcome', color: '#123abc', address: '8.8.8.8' }), null);
});
