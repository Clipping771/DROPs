'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  defaultAuditPath,
  inspectMcpServerConfig,
  recordConnectorAudit,
  readConnectorAudit,
} = require('../src/main/connector-policy');
const { McpManager, untrustedRows } = require('../src/main/mcp');

test('inspectMcpServerConfig flags unpinned npx -y, broad scope, and remote http://', () => {
  const unpinned = inspectMcpServerConfig('blender', {
    command: 'npx',
    args: ['-y', 'blender-mcp'],
  });
  assert.equal(unpinned.ok, true);
  assert.equal(unpinned.sourceKind, 'stdio');
  assert.equal(unpinned.permissionScope, 'broad');
  assert.ok(unpinned.warnings.some((w) => /Unpinned package/i.test(w)));
  assert.ok(unpinned.warnings.some((w) => /No allowTools/i.test(w)));

  const remoteHttp = inspectMcpServerConfig('remote', {
    url: 'http://example.com/mcp',
    allowTools: ['read_*'],
  });
  assert.equal(remoteHttp.sourceKind, 'http');
  assert.equal(remoteHttp.permissionScope, 'scoped');
  assert.ok(remoteHttp.warnings.some((w) => /unencrypted http:\/\//i.test(w)));

  const cleanLocal = inspectMcpServerConfig('figma', {
    url: 'http://127.0.0.1:3845/mcp',
    allowTools: ['get_file'],
  });
  assert.equal(cleanLocal.ok, true);
  assert.equal(cleanLocal.permissionScope, 'scoped');
  assert.deepEqual(cleanLocal.warnings, []);
});

test('recordConnectorAudit and readConnectorAudit persist redacted JSONL entries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-conn-audit-'));
  const auditFile = path.join(dir, 'audit.jsonl');
  try {
    assert.equal(recordConnectorAudit({
      tier: 1,
      connector: 'blender',
      action: 'delete_object',
      outcome: 'denied',
      destructive: true,
      approvedBy: 'denied',
      details: 'Authorization sk-ant-api03-123456789012345678901234567890',
    }, auditFile), true);

    assert.equal(recordConnectorAudit({
      tier: 2,
      connector: 'ffmpeg',
      action: 'transcode',
      outcome: 'ok',
      destructive: false,
    }, auditFile), true);

    const all = readConnectorAudit({ auditPath: auditFile, limit: 10 });
    assert.equal(all.length, 2);
    assert.equal(all[0].connector, 'ffmpeg');
    assert.equal(all[1].connector, 'blender');
    assert.equal(all[1].destructive, true);
    assert.equal(all[1].outcome, 'denied');
    assert.ok(!String(all[1].details || '').includes('sk-ant-api03-1234567890'));

    const onlyBlender = readConnectorAudit({ auditPath: auditFile, connector: 'blender' });
    assert.equal(onlyBlender.length, 1);
    assert.equal(onlyBlender[0].action, 'delete_object');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('McpManager.call records Tier 1 connector audit entries', async () => {
  const auditFile = defaultAuditPath();
  try { fs.rmSync(auditFile, { force: true }); } catch { /* ignore */ }

  const mgr = new McpManager();
  mgr.servers.set('demo', {
    name: 'demo',
    status: 'connected',
    config: { command: 'node', allowTools: ['ping'] },
    tools: [{ name: 'ping', inputSchema: { type: 'object', properties: {} } }],
    client: {
      callTool: async () => ({ content: [{ type: 'text', text: 'pong' }], isError: false }),
    },
  });

  const res = await mgr.call('mcp__demo__ping', {});
  assert.equal(res.text, 'pong');

  const st = mgr.status();
  assert.equal(st[0].policy.permissionScope, 'scoped');
  assert.deepEqual(st[0].policy.warnings, []);

  const untrusted = untrustedRows({ ext: { command: 'npx', args: ['-y', 'some-mcp'] } });
  assert.equal(untrusted[0].policy.permissionScope, 'broad');
  assert.ok(untrusted[0].policy.warnings.length >= 2);

  const entries = readConnectorAudit({ connector: 'demo', limit: 5 });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].tier, 1);
  assert.equal(entries[0].action, 'ping');
  assert.equal(entries[0].outcome, 'ok');
  assert.equal(entries[0].destructive, false);

  try { fs.rmSync(auditFile, { force: true }); } catch { /* ignore */ }
});

test('MCP resource-only server lists allowed URIs, bounds reads and audits requests', async (t) => {
  const manager = new McpManager();
  t.after(() => manager.closeAll());
  const name = 'resource-fixture';
  const config = { command: process.execPath, args: [path.join(__dirname, 'fixtures', 'mcp-resource-server.js')],
    allowResources: ['docs://manual', 'docs://private'], denyResources: ['docs://private'], trust: true,
  };
  const [status] = await manager.sync({ [name]: config });
  assert.equal(status.status, 'connected', status.error);
  assert.deepEqual(manager.resourceServers(), [name]);
  assert.deepEqual(status.tools, []);
  await assert.rejects(manager.resourceRequest(name, { uri: 'docs://manual' }), /List resources first/);
  const listed = JSON.parse(await manager.resourceRequest(name, {}));
  assert.deepEqual(listed.resources.map(({ uri }) => uri), ['docs://manual']);
  await assert.rejects(manager.resourceRequest(name, { uri: 'docs://private' }), /allowed resource URI/);
  const output = await manager.resourceRequest(name, { uri: 'docs://manual' });
  assert.equal(output, 'a'.repeat(60000) + '\n…(truncated)');
  const events = readConnectorAudit({ connector: name });
  assert.deepEqual(events.map(({ action, outcome }) => [action, outcome]), [
    ['resources/read', 'ok'], ['resources/read', 'denied'], ['resources/list', 'ok'], ['resources/read', 'denied'],
  ]);
  await manager.sync({ [name]: { ...config, allowResources: undefined, allowTools: ['get_ticket'] } });
  assert.deepEqual(JSON.parse(await manager.resourceRequest(name, {})).resources, []);
});

test('MCP loopback access needs a settings grant and is confined to that origin', async (t) => {
  const { createServer } = require('node:http');
  const { ssrfSafeFetch } = require('../src/main/mcp');
  const listen = async (handler) => {
    const server = createServer(handler);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${server.address().port}`;
  };
  let otherRequests = 0;
  const other = await listen((_req, res) => { otherRequests++; res.end('other'); });
  let localRequests = 0;
  const origin = await listen(async (req, res) => {
    localRequests++;
    if (req.url === '/other') { res.writeHead(302, { Location: `${other}/` }).end(); return; }
    if (req.url === '/same') { res.writeHead(302, { Location: '/health' }).end(); return; }
    if (req.url === '/health') { res.end('ready'); return; }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks));
    if (message.id === undefined) { res.writeHead(202).end(); return; }
    const result = message.method === 'initialize'
      ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'loopback', version: '1' } }
      : { tools: [] };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  const manager = new McpManager();
  t.after(() => manager.closeAll());
  const config = { local: { url: `${origin}/mcp`, allowLocal: true, trust: true } };
  const [project] = await manager.sync(config);
  assert.match(project.error, /local or private/);
  assert.equal(localRequests, 0);
  const [settings] = await manager.sync(config, new Set(['local']));
  assert.equal(settings.status, 'connected', settings.error);
  assert.equal(await (await ssrfSafeFetch(`${origin}/same`, {}, origin)).text(), 'ready');
  await assert.rejects(ssrfSafeFetch(`${origin}/other`, {}, origin), /local or private/);
  assert.equal(otherRequests, 0);
  const [revoked] = await manager.sync(config);
  assert.equal(revoked.status, 'error');
  assert.match(revoked.error, /local or private/);
});
