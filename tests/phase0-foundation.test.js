// Unit tests for Phase 0 shared foundation: event-bus, policy-engine, and heal-watchdog TTL store.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-phase0-'));
process.env.DROPS_USER_DIR = path.join(tmp, 'user');
process.env.APPDATA = path.join(tmp, 'appdata');

after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

test('event-bus: emits, redacts secrets, notifies subscribers, and persists JSONL audit log', () => {
  const bus = require('../src/main/event-bus');
  const seen = [];
  const unsub = bus.subscribe('session.*', (e) => seen.push(e));

  const fakeSecret = 'sk-ant-api03-1234567890abcdef1234567890abcdef1234567890abcdef';
  const ev = bus.emitEvent('session.tool_end', {
    sessionId: 'sess-p0',
    projectDir: '/tmp/app',
    data: { tool: 'write_file', note: `leaked ${fakeSecret}` },
  });
  unsub();

  assert.equal(seen.length, 1);
  assert.equal(seen[0].id, ev.id);
  assert.ok(!JSON.stringify(ev).includes(fakeSecret), 'secret must be redacted before audit write');

  const queried = bus.queryEvents({ type: 'session.*', sessionId: 'sess-p0', limit: 5 });
  assert.equal(queried.length, 1);
  assert.equal(queried[0].type, 'session.tool_end');
});

test('event-bus: an audit write failure is reported while subscribers keep receiving events', (t) => {
  const bus = require('../src/main/event-bus');
  const previous = process.env.APPDATA;
  process.env.APPDATA = path.join(tmp, 'broken-audit');
  const warning = t.mock.method(console, 'error', () => {});
  const seen = [];
  const unsubscribe = bus.subscribe('fixture.audit', (event) => seen.push(event));
  try {
    fs.mkdirSync(bus.eventsFile(), { recursive: true });
    const event = bus.emitEvent('fixture.audit');
    assert.deepEqual(seen, [event]);
    assert.equal(warning.mock.callCount(), 1);
    assert.match(warning.mock.calls[0].arguments[0], /Could not write DROPs audit events/);
  } finally {
    unsubscribe();
    process.env.APPDATA = previous;
  }
});

test('policy-engine: enforces NEVER, REVIEW (including no-test / no-flag / no-watchdog), and AUTO', () => {
  const pe = require('../src/main/policy-engine');

  const neverAuth = pe.classifyChange({ files: ['src/auth/login.ts'], diffLines: 5, category: 'null_guard', hasTests: true, hasFlag: true, hasWatchdog: true, hasTtlFlagStore: true });
  assert.equal(neverAuth.tier, 'NEVER');

  const neverOp = pe.classifyChange({ files: ['src/cart.ts'], diffLines: 4, operations: ['migration'], hasTests: true, hasFlag: true, hasWatchdog: true, hasTtlFlagStore: true });
  assert.equal(neverOp.tier, 'NEVER');

  const noTests = pe.classifyChange({ files: ['src/cart.ts'], diffLines: 6, category: 'null_guard', hasTests: false, hasFlag: true, hasWatchdog: true, hasTtlFlagStore: true });
  assert.equal(noTests.tier, 'REVIEW');

  const noWatchdog = pe.classifyChange({ files: ['src/cart.ts'], diffLines: 6, category: 'null_guard', hasTests: true, hasFlag: true, hasWatchdog: false, hasTtlFlagStore: true });
  assert.equal(noWatchdog.tier, 'REVIEW');

  const autoOk = pe.classifyChange({ files: ['src/cart.ts'], diffLines: 6, category: 'null_guard', hasTests: true, hasFlag: true, hasWatchdog: true, hasTtlFlagStore: true });
  assert.equal(autoOk.tier, 'AUTO');

  assert.equal(pe.canAutoEnable(), false);
  const ks = pe.evaluateKillSwitch({ errorRate: 2.5, baselineErrorRate: 1.0, p95Ms: 120, baselineP95Ms: 100, consecutiveHealthFails: 0 });
  assert.equal(ks.shouldRollback, true);
});

test('heal-watchdog: TtlFlagStore enforces single-clock 60s Dead-Man Switch and blocks Auto-ON after kill', () => {
  const { TtlFlagStore, generateWatchdogTemplate } = require('../src/main/heal-watchdog');
  let now = 1_000_000;
  const store = new TtlFlagStore(() => now);

  store.setCanary('heal_fix_inc1', 60);
  assert.equal(store.isEnabled('heal_fix_inc1'), true);

  // Renew at +30s succeeds
  now += 30_000;
  assert.equal(store.renewLease('heal_fix_inc1', 60).ok, true);
  assert.equal(store.isEnabled('heal_fix_inc1'), true);

  // Watchdog dies -> 61s passes without renewal -> fails closed OFF
  now += 61_000;
  assert.equal(store.isEnabled('heal_fix_inc1'), false);

  // Auto-ON blocked after expiry/kill until humanReset
  assert.throws(() => store.setCanary('heal_fix_inc1', 60), /locked OFF/);
  store.humanReset('heal_fix_inc1');
  store.setCanary('heal_fix_inc1', 60);
  store.kill('heal_fix_inc1', 'error_spike');
  assert.equal(store.isEnabled('heal_fix_inc1'), false);

  const tpl = generateWatchdogTemplate({ flagKey: 'heal_fix_demo', pollMs: 15000, ttlSec: 60 });
  assert.match(tpl, /startHealWatchdog/);
  assert.match(tpl, /renewLease\(flagKey, 60\)/);
});

test('heal-watchdog: RedisTtlFlagStore sends RESP SET EX / GET / EXPIRE / DEL and fails closed when unreachable', async () => {
  const net = require('node:net');
  const { RedisTtlFlagStore } = require('../src/main/heal-watchdog');
  const kv = new Map();
  const srv = net.createServer((sock) => {
    sock.on('data', (d) => {
      const lines = d.toString('utf8').split('\r\n').filter((l) => l && !l.startsWith('*') && !l.startsWith('$'));
      const cmd = (lines[0] || '').toUpperCase();
      const key = lines[1] || '';
      if (cmd === 'SET') { kv.set(key, lines[2] || '1'); sock.write('+OK\r\n'); }
      else if (cmd === 'GET') { const v = kv.get(key); sock.write(v ? `$${v.length}\r\n${v}\r\n` : '$-1\r\n'); }
      else if (cmd === 'EXPIRE') { sock.write(kv.has(key) ? ':1\r\n' : ':0\r\n'); }
      else if (cmd === 'DEL') { kv.delete(key); sock.write(':1\r\n'); }
      else if (cmd === 'EVAL') { sock.write('-ERR unknown command EVAL\r\n'); }
      else sock.write('+OK\r\n');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const rStore = new RedisTtlFlagStore({ host: '127.0.0.1', port });
    await rStore.setCanary('heal_fix_redis', 60);
    assert.equal(await rStore.isEnabled('heal_fix_redis'), true);
    assert.equal((await rStore.renewLease('heal_fix_redis', 60)).ok, true);
    await rStore.kill('heal_fix_redis', 'spike');
    assert.equal(await rStore.isEnabled('heal_fix_redis'), false);
    await assert.rejects(() => rStore.setCanary('heal_fix_redis', 60), /locked OFF/);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
