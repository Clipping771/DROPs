'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  BRIDGE_PROTOCOL_VERSION,
  DropsBridge,
  verifyAndCacheAdapter,
  getCachedAdapter,
} = require('../src/main/drops-bridge');
const { defaultAuditPath, readConnectorAudit } = require('../src/main/connector-policy');

function makeBlenderAdapter() {
  const objects = [];
  return {
    name: 'blender',
    version: '1.2.0',
    smokeTest: async () => ({ ok: true }),
    actions: [
      {
        name: 'add_cube',
        description: 'Create a cube in the active scene',
        version: '1.0.0',
        destructive: false,
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string' }, size: { type: 'number' } },
          required: ['name'],
        },
        handler: async ({ name, size = 1 }) => {
          objects.push({ name, size });
          return { created: name, size };
        },
      },
      {
        name: 'clear_scene',
        description: 'Delete all objects in the scene',
        version: '1.0.0',
        destructive: true,
        inputSchema: { type: 'object', properties: {} },
        handler: async () => {
          const count = objects.length;
          objects.length = 0;
          return { cleared: count };
        },
      },
    ],
  };
}

test('DropsBridge exposes versioned list_actions with JSON Schema and generates typed SDK', () => {
  const bridge = new DropsBridge();
  bridge.registerAdapter(makeBlenderAdapter());

  const listed = bridge.listActions('blender');
  assert.equal(listed.protocolVersion, BRIDGE_PROTOCOL_VERSION);
  assert.equal(listed.adapter, 'blender');
  assert.equal(listed.adapterVersion, '1.2.0');
  assert.equal(listed.actions.length, 2);
  assert.equal(listed.actions[0].inputSchema.type, 'object');
  assert.equal(listed.actions[1].destructive, true);

  const sdkCode = bridge.generateTypedSdk('blender');
  assert.ok(sdkCode.includes('async add_cube(params = {})'));
  assert.ok(sdkCode.includes('async clear_scene(params = {})'));
});

test('DropsBridge enforces JSON Schema, destructive approval, code mode, and audit log', async () => {
  const auditFile = defaultAuditPath();
  try { fs.rmSync(auditFile, { force: true }); } catch { /* ignore */ }

  const bridge = new DropsBridge();
  bridge.registerAdapter(makeBlenderAdapter());

  // Schema rejection
  await assert.rejects(() => bridge.invoke('blender', 'add_cube', { size: 2 }), /JSON Schema/);

  // Destructive action blocked without human approval
  await assert.rejects(() => bridge.invoke('blender', 'clear_scene', {}, { approved: false }), /Approval required/);

  // Code mode executes multi-step typed sdk calls in isolated VM
  const cm = await bridge.runCodeMode('blender', `
    const c = await sdk.add_cube({ name: 'HeroBox', size: 3 });
    log('created', c.created);
    return c;
  `);
  assert.equal(cm.ok, true);
  assert.deepEqual(cm.result, { created: 'HeroBox', size: 3 });
  assert.deepEqual(cm.logs, ['created HeroBox']);

  // Destructive action succeeds when approved
  const cleared = await bridge.invoke('blender', 'clear_scene', {}, { approved: true });
  assert.deepEqual(cleared, { cleared: 1 });

  const entries = readConnectorAudit({ connector: 'blender', limit: 10 });
  assert.ok(entries.some((e) => e.tier === 3 && e.action === 'clear_scene' && e.outcome === 'denied'));
  assert.ok(entries.some((e) => e.tier === 3 && e.action === 'clear_scene' && e.outcome === 'ok' && e.approvedBy === 'user'));

  try { fs.rmSync(auditFile, { force: true }); } catch { /* ignore */ }
});

test('verifyAndCacheAdapter caches only test-verified adapters and rejects failing smokeTest', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-adapter-cache-'));
  const cacheFile = path.join(dir, 'cache.json');
  try {
    const bad = await verifyAndCacheAdapter({
      name: 'broken',
      version: '1.0.0',
      actions: [],
      smokeTest: async () => ({ ok: false, details: 'connection refused' }),
    }, cacheFile);
    assert.equal(bad.verified, false);
    assert.equal(getCachedAdapter('broken', '1.0.0', cacheFile), null);

    const good = await verifyAndCacheAdapter(makeBlenderAdapter(), cacheFile);
    assert.equal(good.verified, true);
    const cached = getCachedAdapter('blender', '1.2.0', cacheFile);
    assert.ok(cached);
    assert.equal(cached.verified, true);
    assert.equal(cached.actions.length, 2);
    assert.equal(getCachedAdapter('blender', '9.9.9', cacheFile), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
