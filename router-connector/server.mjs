#!/usr/bin/env node
/**
 * MyCollectiveSub — Local Plug & Play Router Connector (Mikroticket-Style)
 *
 * Runs locally on a laptop/desktop connected to a brand-new MikroTik router's Wi-Fi/LAN.
 * Binds strictly to 127.0.0.1:4782 so only the local operator can access it.
 *
 * Start with:
 *   npm run connector
 * or double-click router-connector/Launch-Router-Connector.bat on Windows.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onboardLocalRouter, probeLocalMikroTik } from '../lib/routeros-api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.CONNECTOR_PORT || 4782);
const HOST = '127.0.0.1';

function isAllowedDashboardOrigin(origin) {
  if (!origin) return false;
  return (
    /^https:\/\/(www\.)?(africannetwork\.com\.ng|mycollectivesub\.si)$/i.test(origin) ||
    /^https:\/\/africannetwork-[a-z0-9-]+\.vercel\.app$/i.test(origin) ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
    /^capacitor:\/\/localhost$/i.test(origin)
  );
}

function corsHeadersFor(req) {
  const origin = String(req.headers.origin || '');
  const headers = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Private-Network': 'true',
  };
  if (isAllowedDashboardOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function sendJson(req, res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...corsHeadersFor(req),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeadersFor(req));
      return res.end();
    }

    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(req, res, 200, {
        ok: true,
        bridge: 'africannetwork-wifi-bridge',
        version: '2.0',
        port: PORT,
      });
    }

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    }

    if (req.method === 'POST' && url.pathname === '/api/probe') {
      const payload = await readJson(req);
      const info = await probeLocalMikroTik({
        host: payload.localIp || payload.host || '192.168.88.1',
        username: payload.localUsername || payload.username || 'admin',
        password: payload.localPassword ?? payload.password ?? '',
        port: payload.port || null,
      });
      return sendJson(req, res, 200, info);
    }

    if (req.method === 'POST' && url.pathname === '/api/operator/onboard') {
      const payload = await readJson(req);
      const steps = [];
      const result = await onboardLocalRouter({
        scope: 'operator',
        localIp: payload.localIp || '192.168.88.1',
        localUsername: payload.localUsername || 'admin',
        localPassword: payload.localPassword || '',
        routerName: payload.routerName,
        routerId: payload.routerId || null,
        cloudUrl: payload.cloudUrl,
        authToken: payload.authToken || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim(),
        locationId: payload.locationId || null,
        dnsName: payload.dnsName || 'hotspot.mycollectivesub.net',
        dnsServers: payload.dnsServers || '1.1.1.1,8.8.8.8',
        setupPreset: payload.setupPreset || '',
        enableTrial: Boolean(payload.enableTrial),
        trialUptime: payload.trialUptime || '30m',
        trialReset: payload.trialReset || '1d',
        blockSharing: payload.blockSharing !== false,
        alreadyConfigured: payload.alreadyConfigured !== false,
        onProgress: (ev) => steps.push(ev),
      });
      return sendJson(req, res, 200, { ...result, steps });
    }

    if (req.method === 'POST' && url.pathname === '/api/cloud-login') {
      const { cloudUrl, username, password } = await readJson(req);
      const cleanCloud = String(cloudUrl || '').trim().replace(/\/+$/, '');
      const adminUser = String(username || 'admin').trim();
      if (!cleanCloud || !adminUser || !password) {
        return sendJson(req, res, 400, { success: false, error: 'Cloud URL, Super Admin username, and password are required' });
      }

      const authRes = await fetch(`${cleanCloud}/api/super-admin/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: adminUser, password }),
        signal: AbortSignal.timeout(12000),
      });
      const authData = await authRes.json().catch(() => ({}));
      if (!authRes.ok || !authData.token) {
        return sendJson(req, res, authRes.status || 401, {
          success: false,
          error: authData.error || 'Super Admin login failed',
        });
      }

      const headers = { Authorization: `Bearer ${authData.token}` };
      const [hubsRes, locsRes] = await Promise.all([
        fetch(`${cleanCloud}/api/super-admin/vps-hubs`, { headers, signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch(() => ({ hubs: [] })),
        fetch(`${cleanCloud}/api/super-admin/locations`, { headers, signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch(() => ({ locations: [] })),
      ]);

      return sendJson(req, res, 200, {
        success: true,
        token: authData.token,
        hubs: hubsRes.hubs || [],
        needsMigration: Boolean(hubsRes.needs_migration),
        locations: locsRes.locations || [],
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/onboard') {
      const payload = await readJson(req);
      const steps = [];
      const result = await onboardLocalRouter({
        localIp: payload.localIp,
        localUsername: payload.localUsername || 'admin',
        localPassword: payload.localPassword || '',
        routerName: payload.routerName,
        cloudUrl: payload.cloudUrl,
        adminToken: payload.adminToken,
        vpsHubId: payload.vpsHubId || null,
        locationId: payload.locationId || null,
        dnsName: payload.dnsName || 'hotspot.mycollectivesub.net',
        dnsServers: payload.dnsServers || '1.1.1.1,8.8.8.8',
        setupPreset: payload.setupPreset || '',
        enableTrial: Boolean(payload.enableTrial),
        trialUptime: payload.trialUptime || '30m',
        trialReset: payload.trialReset || '1d',
        blockSharing: payload.blockSharing !== false,
        alreadyConfigured: payload.alreadyConfigured !== false,
        onProgress: (ev) => steps.push(ev),
      });
      return sendJson(req, res, 200, { ...result, steps });
    }

    return sendJson(req, res, 404, { success: false, error: 'Not found' });
  } catch (err) {
    return sendJson(req, res, 500, { success: false, error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n=============================================================`);
  console.log(`  MyCollectiveSub Local Router Connector Ready!`);
  console.log(`  Open in browser: http://${HOST}:${PORT}`);
  console.log(`  1. Connect your laptop to the MikroTik router's Wi-Fi/LAN`);
  console.log(`  2. Enter Router IP + Username + Password -> Click Onboard`);
  console.log(`=============================================================\n`);
});
