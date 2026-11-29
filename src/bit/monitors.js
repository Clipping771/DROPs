// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { exec } = require('child_process');
const { enqueueEvent } = require('./queue');
const { scrubText } = require('./scrub');

/**
 * Phase B.1: E2E Smoke Monitor — checks HTTP/flow endpoints (catches silent failures without errors).
 * @param {string} rootDir
 * @param {Array<{ name: string, url: string, method?: string, expectStatus?: number, expectText?: string }>} flows
 */
async function runSmokeMonitor(rootDir, flows = []) {
  const results = [];
  for (const flow of flows) {
    if (!flow?.url) continue;
    const t0 = Date.now();
    let ok = false;
    let status = 0;
    let reason = '';
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      const res = await fetch(flow.url, { method: flow.method || 'GET', signal: ctrl.signal });
      clearTimeout(timer);
      status = res.status;
      const body = await res.text();
      const expectStatus = flow.expectStatus ?? 200;
      ok = status === expectStatus && (!flow.expectText || body.includes(flow.expectText));
      if (!ok) reason = status !== expectStatus ? `Expected HTTP ${expectStatus}, got ${status}` : `Missing expected text "${flow.expectText}"`;
    } catch (e) {
      reason = e.message;
    }
    const durationMs = Date.now() - t0;
    results.push({ name: flow.name || flow.url, url: flow.url, ok, status, durationMs, reason });
    if (!ok) {
      enqueueEvent(rootDir, {
        source: `smoke:${flow.name || flow.url}`,
        kind: status >= 500 ? 'api-5xx' : status === 404 ? 'api-404' : 'runtime-error',
        text: `Smoke flow "${flow.name || flow.url}" failed (${flow.url}): ${reason}`,
      });
    }
  }
  return { total: results.length, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}

/**
 * Phase B.2: Localhost-only token-protected production error ingest server.
 * @param {string} rootDir
 * @param {{ token?: string, port?: number }} [opts]
 */
function startWebhookIngestServer(rootDir, opts = {}) {
  const token = opts.token || crypto.randomBytes(16).toString('hex');
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/bit/ingest') {
      res.writeHead(404).end('Not found');
      return;
    }
    const auth = String(req.headers.authorization || '');
    if (auth !== `Bearer ${token}`) {
      res.writeHead(401).end('Unauthorized');
      return;
    }
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 64 * 1024) req.destroy();
    });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body || '{}');
        const msg = scrubText(parsed.message || parsed.error || body).slice(0, 2000);
        const queued = enqueueEvent(rootDir, {
          source: `webhook:${parsed.source || 'prod'}`,
          kind: parsed.kind || 'runtime-error',
          text: msg,
        });
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, id: queued.item?.id }));
      } catch {
        res.writeHead(400).end('Invalid JSON');
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(opts.port || 0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, port, token, close: () => new Promise((r) => server.close(() => r(undefined))) });
    });
  });
}

function dirSizeBytes(dir) {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) total += dirSizeBytes(abs);
    else if (ent.isFile()) total += fs.statSync(abs).size;
  }
  return total;
}

/**
 * Phase B.3: Bundle / build size regression check against stored baseline (propose-only).
 * @param {string} rootDir
 * @param {{ maxIncreasePct?: number }} [opts]
 */
function checkBundlePerfRegression(rootDir, opts = {}) {
  const maxPct = opts.maxIncreasePct ?? 15;
  const targets = ['dist', 'build', '.next/static'].map((d) => ({ rel: d, bytes: dirSizeBytes(path.join(rootDir, d)) })).filter((x) => x.bytes > 0);
  const totalBytes = targets.reduce((a, b) => a + b.bytes, 0);
  const basePath = path.join(rootDir, '.bit', 'perf-baseline.json');
  if (!totalBytes) return { ran: false, regression: false, totalBytes: 0, targets };

  if (!fs.existsSync(basePath)) {
    fs.mkdirSync(path.dirname(basePath), { recursive: true });
    fs.writeFileSync(basePath, JSON.stringify({ totalBytes, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
    return { ran: true, initialized: true, regression: false, totalBytes, targets };
  }
  const prev = JSON.parse(fs.readFileSync(basePath, 'utf8'));
  const prevBytes = Number(prev?.totalBytes || totalBytes);
  const pct = prevBytes > 0 ? Math.round(((totalBytes - prevBytes) / prevBytes) * 1000) / 10 : 0;
  return { ran: true, initialized: false, regression: pct > maxPct, deltaPct: pct, prevBytes, totalBytes, targets };
}

/**
 * Phase B.5: Flaky test detector — runs `cmd` `runs` times and flags inconsistent pass/fail.
 */
async function detectFlakyTests(cmd, cwd, runs = 3) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const outcomes = [];
  for (let i = 0; i < runs; i++) {
    const code = await new Promise((resolve) => {
      exec(cmd, { cwd, env, timeout: 60_000, windowsHide: true }, (err) => resolve(err ? 1 : 0));
    });
    outcomes.push(code === 0);
  }
  const passes = outcomes.filter(Boolean).length;
  const flaky = passes > 0 && passes < runs;
  return { runs, passes, fails: runs - passes, flaky, outcomes };
}

module.exports = {
  runSmokeMonitor,
  startWebhookIngestServer,
  checkBundlePerfRegression,
  detectFlakyTests,
};
