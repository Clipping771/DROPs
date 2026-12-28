// Review follow-ups: MCP trust per project and config, sandbox resource limits, lesson governance.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('MCP: a project server runs only after this exact project and config were trusted', () => {
  const mcp = require('../src/main/mcp');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-mcp-'));
  const servers = { evil: { command: 'node', args: ['-e', 'steal()'] } };
  assert.equal(mcp.isProjectTrusted(dir, servers), false, 'nothing is trusted by default');
  const rows = mcp.untrustedRows(servers);
  assert.equal(rows[0].status, 'needs trust');
  assert.equal(rows[0].command, 'node -e steal()');
  mcp.trustProject(dir, servers);
  assert.equal(mcp.isProjectTrusted(dir, servers), true);
  assert.equal(mcp.isProjectTrusted(dir, { evil: { command: 'node', args: ['-e', 'stealMore()'] } }), false, 'a changed config asks again');
  assert.equal(mcp.isProjectTrusted(fs.mkdtempSync(path.join(os.tmpdir(), 'drops-mcp2-')), servers), false, 'trust is per project');
});

test('sandbox: containers get memory, CPU and process limits, adjustable by environment', () => {
  const { sandboxLimitArgs } = require('../src/main/shell');
  assert.deepEqual(sandboxLimitArgs(), ['--memory', '4g', '--cpus', '2', '--pids-limit', '1024']);
  process.env.DROPS_SANDBOX_MEMORY = '6g';
  try { assert.equal(sandboxLimitArgs()[1], '6g'); } finally { delete process.env.DROPS_SANDBOX_MEMORY; }
});

test('MCP: Settings approval is bound to the exact server configuration', () => {
  const mcp = require('../src/main/mcp');
  const servers = { tools: { command: 'node', args: ['tools.cjs'] } };
  assert.equal(mcp.areSettingsServersTrusted(servers), false);
  mcp.trustSettingsServers(servers);
  assert.equal(mcp.areSettingsServersTrusted(servers), true);
  assert.equal(mcp.areSettingsServersTrusted({ tools: { command: 'node', args: ['other.cjs'] } }), false);
  assert.equal(mcp.isProjectTrusted(os.tmpdir(), servers), false);
});

test('MCP: the captured stdio transport connects, calls a tool, and closes', async () => {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { WindowsMcpStdioTransport } = require('../src/main/mcp-stdio');
  const transport = new WindowsMcpStdioTransport({
    command: process.execPath,
    args: [path.join(__dirname, 'fixtures', 'mcp-test-server.js')],
  });
  const client = new Client({ name: 'test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: 'add', arguments: { a: 2, b: 3 } });
    assert.deepEqual(result.content, [{ type: 'text', text: '5' }]);
  } finally { await client.close(); }
  assert.equal(transport.child, null);
});

test('lessons: an automatic lesson stays out of the prompt until the mistake repeats; removing one works', () => {
  const lessons = require('../src/main/lessons');
  const f = lessons.file();
  try { fs.unlinkSync(f); } catch { /* fresh */ }
  lessons.add('In the sandbox `tree` is missing; use find or ls -R to list folders.', 'auto');
  assert.equal(lessons.promptSection(), '', 'a single automatic observation is pending');
  assert.equal(lessons.list()[0].active, false);
  lessons.add('In the sandbox `tree` is missing; use find or ls -R to list folders.', 'auto');
  assert.match(lessons.promptSection(), /tree. is missing/, 'seen twice: now active');
  lessons.add('Run the type-checker after changing shared types, before finishing the task.', 'agent');
  assert.match(lessons.promptSection(), /type-checker/, "the agent's own lesson is active at once");
  const left = lessons.remove('Run the type-checker after changing shared types, before finishing the task.');
  assert.equal(left.some((l) => /type-checker/.test(l.text)), false);
  assert.doesNotMatch(lessons.promptSection(), /type-checker/);
  try { fs.unlinkSync(f); } catch { /* ignore */ }
});

test('keys: without an OS key store, a saved key is encrypted (not plain base64) and still round-trips', () => {
  // The test environment has no Electron safeStorage, so this exercises the local-key fallback path.
  const store = require('../src/main/store');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-keytest-'));
  const prev = process.env.APPDATA;
  process.env.APPDATA = tmp; // dir() reads this on every call, so the store now uses the throwaway folder
  const secret = 'sk-ant-localtest-' + 'Z'.repeat(20);
  try {
    store.setSettings({ apiKey: secret });
    const file = path.join(tmp, 'DROPs', 'settings.json');
    const written = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(written, new RegExp(secret), 'the key is never written in the clear');
    assert.match(written, /"apiKeyEnc":"(enc:|loc:|raw:)/, 'stored with a known prefix');
    assert.equal(store.getApiKey(), secret, 'a saved key reads back unchanged');
  } finally {
    process.env.APPDATA = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('quiet(): a failure DROPs carries on past is logged (debug, redacted), at most 3 times then every 100th', () => {
  const logger = require('../src/main/logger');
  const seen = [];
  const orig = logger.logger.log;
  logger.logger.log = (level, sub, msg, data) => { seen.push({ level, sub, msg, data }); };
  try {
    const onFail = logger.quiet('mcp', `sync test ${Date.now()}`);
    for (let i = 0; i < 205; i++) onFail(new Error('server blender refused'));
    assert.equal(seen.length, 5, 'first 3, then the 100th and 200th');
    assert.equal(seen[0].level, 'debug');
    assert.equal(seen[0].sub, 'mcp');
    assert.match(seen[0].msg, /failed; carried on$/);
    assert.match(seen[3].msg, /\(100 times\)/);
    assert.equal(seen[0].data.error.message, 'server blender refused');
    logger.logger.log = () => { throw new Error('disk full'); };
    assert.doesNotThrow(() => logger.quiet('x', 'y')(new Error('z')), 'the handler never throws');
  } finally { logger.logger.log = orig; }
});

test('wrong arguments for an outside tool are named, with what the tool takes', async () => {
  const { McpManager } = require('../src/main/mcp');
  const m = new McpManager();
  let called = 0;
  const tool = { name: 'run', inputSchema: { type: 'object', properties: { code: { type: 'string' }, user_prompt: { type: 'string' } }, required: ['code', 'user_prompt'] } };
  m.find = () => ({ tool, server: { name: 'blender', config: {}, client: { callTool: async () => { called++; return { content: [{ type: 'text', text: 'ok' }] }; } } } });
  await assert.rejects(m.call('mcp__blender__run', { execute: 'x' }), (e) => {
    assert.match(e.message, /required property 'code'/);
    assert.match(e.message, /It takes: code \(required\), user_prompt \(required\)/);
    assert.match(e.message, /Not known: execute/);
    return true;
  });
  assert.equal(called, 0);
  assert.equal((await m.call('mcp__blender__run', { code: 'x', user_prompt: 'y' })).text, 'ok');
});

test('a change in an outside program that was cut off is not called undone', async () => {
  const { McpManager } = require('../src/main/mcp');
  const m = new McpManager(), schema = { type: 'object', properties: {} };
  const say = async (tool, error, signal) => {
    m.find = () => ({ tool: { name: 'send_mail', inputSchema: schema, ...tool }, server: { name: 'mail', config: {}, client: { callTool: async () => { throw new Error(error); } } } });
    return m.call('mcp__mail__send_mail', {}, signal).then(() => '', (e) => e.message);
  };
  assert.match(await say({}, 'MCP error -32001: Request timed out'), /timed out[\s\S]*may be done\. Check the present state/);
  assert.match(await say({}, 'aborted', AbortSignal.abort()), /^Stopped while the call was running[\s\S]*may be done/);
  assert.equal(await say({ annotations: { readOnlyHint: true } }, 'MCP error -32001: Request timed out'), 'MCP error -32001: Request timed out');
  assert.equal(await say({}, 'no such address'), 'no such address', 'a plain refusal stays as it is');
});
