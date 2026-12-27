'use strict';
// The findings of the audit of 2026-12-27 after the first five: harmless mentions, small talk, MCP servers that talk
// too much or not at all, long MCP work, one look, the Bangla window and the functions that had no door.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('a dangerous word that is only written down or searched for blocks nothing; a real one still does', () => {
  const { assessCommand } = require('../src/main/shell'), root = path.join(os.tmpdir(), 'proj');
  for (const c of ['git commit -m "remove old rm -rf script"', 'grep "DROP TABLE" db.sql', 'rg -n "git push --force" docs', 'cat shutdown.md', 'echo "git push --force is bad"', 'cd app && git commit -am "drop table users"'])
    assert.equal(assessCommand(c, root).dangerous, false, c);
  for (const c of ['git commit -m "x" && rm -rf /', 'echo "rm -rf /" | sh', 'echo "rm -rf /" > run.sh', 'grep "a" b; rm -rf /', 'git commit -m "$(rm -rf /)"', 'git commit -m "`rm -rf /`"', 'shutdown -s', 'echo "a" "b" && rm -rf ~',
    'rg "x" --pre "rm -rf /"', 'echo "x" & rm -rf /', 'echo "x"\nrm -rf /', 'bash -c "rm -rf /"', 'echo "a\\" && rm -rf / && echo "b"', "echo 'it' ; rm -rf /"])
    assert.equal(assessCommand(c, root).dangerous, true, c);
});

test('a page whose name holds the word test still gets a design idea', () => {
  const { isLookWork } = require('../src/main/design-idea');
  assert.equal(isLookWork('build a test dashboard page for teachers'), true);
  assert.equal(isLookWork('make a test for the dashboard page'), false);
  assert.equal(isLookWork('write tests for the cart page'), false);
});

test('only a pure greeting counts as small talk', () => {
  const { isPureGreeting } = require('../src/main/agent-prompt');
  assert.equal(!!isPureGreeting('hi'), true);
  for (const t of ['hi, fix the login', 'hello world app banao', 'fix it']) assert.equal(!!isPureGreeting(t), false, t);
});

test('"hi" is sent without the tool descriptions; the next request, and any other first one, has them', async () => {
  const providers = require('../src/main/providers'), { AgentSession } = require('../src/main/agent'), real = providers.callModel;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-hi-')), sent = [];
  providers.callModel = async (o) => { if (/^hi$|^what is/m.test(JSON.stringify(o.messages).replace(/\\n|"/g, '\n'))) sent.push(o.tools.length); return { content: [{ type: 'text', text: 'Hello.' }], stop_reason: 'end_turn', usage: {} }; };
  const first = async (...texts) => {
    const data = { id: 's', title: 'x', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: {} };
    const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false, completionAudit: false, uiCheck: false, evidenceCheck: false }), getApiKey: () => 'k', getProviderKey: () => 'k' });
    try { for (const text of texts) { sent.length = 0; await agent.send(text, { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' }); } } finally { agent.dispose(); }
    return Math.max(...sent);
  };
  try {
    assert.equal(await first('hi'), 0);
    assert.ok(await first('what is in this project?') > 10);
    assert.ok(await first('hi', 'what is in this project?') > 10);
  } finally { providers.callModel = real; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

const server = (dir, name, before, onCall) => {
  const file = path.join(dir, `${name}.js`);
  fs.writeFileSync(file, `${before}
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);
  if (m.method === 'initialize') return out({ id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } } });
  if (m.method === 'tools/list') return out({ id: m.id, result: { tools: [{ name: 'a', description: 'd', inputSchema: { type: 'object', properties: {} } }] } });
  if (m.method === 'tools/call') { ${onCall} } });`);
  return { command: process.execPath, args: [file] };
};

test('an MCP server may print a banner, tells its progress, and says why it did not start', async () => {
  const { McpManager } = require('../src/main/mcp');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-mcp-rest-')), mcp = new McpManager({});
  try {
    await mcp.sync({
      banner: server(dir, 'banner', "console.log('Server starting...');", "const token = m.params._meta && m.params._meta.progressToken; out({ method: 'notifications/progress', params: { progressToken: token, progress: 1, total: 4, message: 'first part' } }); setTimeout(() => out({ id: m.id, result: { content: [{ type: 'text', text: 'ok' }] } }), 50);"),
      dies: server(dir, 'dies', "console.error('Missing setting: MY_FOLDER'); process.exit(1);", ''),
      absent: { command: 'no-such-program-xyz' },
    });
    const at = (name) => mcp.status().find((s) => s.name === name);
    assert.equal(at('banner').status, 'connected');
    const told = [];
    assert.equal((await mcp.call('mcp__banner__a', {}, undefined, { onProgress: (t) => told.push(t) })).text, 'ok');
    assert.deepEqual(told, ['25% first part']);
    assert.match(at('dies').error, /ended right after its start.*Missing setting: MY_FOLDER/);
    assert.match(at('absent').error, /"no-such-program-xyz" was not found on this computer/);
  } finally { await mcp.closeAll(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test('every page uses the letters and the black of Home and Settings, without blue', () => {
  const css = read('src/renderer/shell.css'), all = css + read('src/renderer/styles.css');
  assert.doesNotMatch(all, /Segoe UI Variable/);
  const tokens = css.slice(css.indexOf(':root {'), css.indexOf('/* A colour the user chose'));
  for (const blue of ['#78abff', '#2a68ea', '#1a58cf', '#1f5fe0', '#1e2c45', '#e2ecfe']) assert.ok(!tokens.includes(blue), blue);
});

test('every sentence of Settings has Bangla words', () => {
  const ui = read('src/renderer/settings-ui.js'), window = {};
  new Function('window', read('src/renderer/words-bn.js'))(window);
  const missing = [];
  for (const m of ui.matchAll(/say\(([`'])([\s\S]*?)\1(?:, '((?:[^'\\]|\\.)*)')?[,)]/g)) {
    let n = 0;
    const key = m[2].replace(/\$\{(?:pick|flip|field)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\}/g, () => `{${n++}}`);
    if (key.includes('${') || key.startsWith('<b>') || !/ /.test(key)) continue;
    if (!Object.hasOwn(window.WORDS_BN, key)) missing.push(key);
    if (m[3] && !m[3].startsWith('<span') && !Object.hasOwn(window.WORDS_BN, m[3])) missing.push(m[3]);
  }
  assert.deepEqual(missing, []);
  for (const [en, bn] of Object.entries(window.WORDS_BN)) assert.deepEqual((bn.match(/\{\d\}/g) || []).sort(), (en.match(/\{\d\}/g) || []).sort(), en);
});

test('functions without a door have one now', () => {
  const preload = read('src/main/preload.js'), pages = read('src/renderer/shell.js') + read('src/renderer/panels.js') + read('src/renderer/composer.js');
  for (const name of ['timelineList', 'securityCheck', 'shareSession', 'shareList', 'shareWithdraw', 'lessonsPin', 'lessonsDisable', 'lessonsExport', 'lessonsImport']) {
    assert.match(preload, new RegExp(`\\b${name}:`)); assert.match(pages, new RegExp(`api\\.${name}\\(`), name);
  }
});
