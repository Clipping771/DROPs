// What keeps the agent's model working at full strength: reachable tools with their full instructions, a
// weak-model rule based on real size, routing that understands Bangla and Banglish, local context sized to
// the machine, and old failures that do not haunt later tasks.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-smart-test-'));
const providers = require('../src/main/providers');
const ollama = require('../src/main/ollama');
const { AgentSession } = require('../src/main/agent');
const { EARLY_TOOL_HANDLERS } = require('../src/main/agent-tool-dispatch');
const { recordVerification, pruneStaleChecks } = require('../src/main/agent-evidence');
const guards = require('../src/main/guards');

function session(settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-smart-'));
  const data = { id: 's', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, {
    send: () => {}, save: () => {},
    getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false, ...settings }),
    getApiKey: () => 'x', getGeminiKey: () => 'x',
  });
  return { agent, data, dir };
}
const names = (defs) => new Set(defs.map((d) => d.name));

test('code-intelligence tools are always offered, with their full descriptions', () => {
  const { agent } = session();
  try {
    const defs = agent.toolDefs('claude-opus-5-5');
    const set = names(defs);
    for (const name of ['code_search', 'find_references', 'type_check', 'multi_edit', 'rename_symbol', 'search_tools']) {
      assert.ok(set.has(name), `${name} is offered`);
    }
    const edit = defs.find((d) => d.name === 'edit_file');
    const source = require('../src/main/tools').definitions().find((d) => d.name === 'edit_file');
    assert.equal(edit.description, source.description, 'edit_file keeps its whole description');
  } finally { agent.dispose({ save: false }); }
});

test('search_tools loads a built-in opt-in tool for the next call, but never a tool gated by a setting', async () => {
  const { agent } = session();
  try {
    const run = { guard: new guards.LoopGuard(3) };
    const call = (query) => EARLY_TOOL_HANDLERS.search_tools(agent, {
      u: { id: `t-${query}`, name: 'search_tools', input: { query } }, meta: {}, run,
      fail: (msg) => ({ type: 'tool_result', is_error: true, content: msg }),
    });
    assert.equal(names(agent.toolDefs('claude-opus-5-5')).has('apply_patch'), false, 'apply_patch is opt-in');
    const found = await call('apply_patch');
    assert.match(found.content, /apply_patch/);
    assert.ok(names(agent.toolDefs('claude-opus-5-5', run.loadedMcp)).has('apply_patch'), 'loaded for the next call');

    const gated = await call('computer');
    assert.doesNotMatch(gated.content, /Tools available on the next call: .*\bcomputer\b/);
    assert.equal(names(agent.toolDefs('claude-opus-5-5', run.loadedMcp)).has('computer'), false, 'computer stays behind its setting');
  } finally { agent.dispose({ save: false }); }
});

test('the reduced toolset is for genuinely small models, not for names like haiku, flash or mini', () => {
  const { agent } = session();
  try {
    for (const model of ['claude-haiku-5-5', 'gemini-3.6-flash', 'openai:gpt-4.1-mini']) {
      assert.ok(names(agent.toolDefs(model)).has('task'), `${model} gets the full toolset`);
    }
    assert.equal(names(agent.toolDefs('ollama:qwen3:4b')).has('task'), false, 'a local 4B model gets the reduced toolset');
  } finally { agent.dispose({ save: false }); }
});

test('Auto routing understands Bangla and Banglish requests', () => {
  assert.equal(providers.inferTaskCategory('ei bug ta thik koro'), 'bugfix');
  assert.equal(providers.inferTaskCategory('এই বাগটা ঠিক করো'), 'bugfix');
  assert.equal(providers.inferTaskCategory('ekta chess game banao'), 'feature');
  assert.equal(providers.initialTier('pura project refactor koro'), 2);
  assert.equal(providers.initialTier('ei bug ta thik koro'), 1, 'a fix is never sent to the smallest model');
  assert.equal(providers.initialTier('how does auth flow across all modules?'), 1, 'a question across modules is not trivial');
  assert.equal(providers.initialTier('what does the cart module do?'), 0);
});

test('Auto picks an installed local model, and the user\'s local default first', () => {
  providers.setInstalledOllama([
    { id: 'ollama:qwen3:32b', params: 32, tools: true, cloud: false },
    { id: 'ollama:qwen3:4b', params: 4, tools: true, cloud: false },
    { id: 'ollama:big-cloud', params: null, tools: true, cloud: true },
  ]);
  try {
    assert.equal(providers.resolveAuto({ autoProvider: 'ollama' }, 0), 'ollama:qwen3:4b');
    assert.equal(providers.resolveAuto({ autoProvider: 'ollama' }, 2), 'ollama:qwen3:32b');
    assert.equal(providers.resolveAuto({ autoProvider: 'ollama', defaultModel: 'ollama:mine:7b' }, 2), 'ollama:mine:7b');
  } finally { providers.setInstalledOllama([]); }
});

test('local context is sized to the machine when the user has not set one', () => {
  const gb = 1024 ** 3;
  assert.equal(ollama.autoCtx(8 * gb), 16384);
  assert.equal(ollama.autoCtx(16 * gb), 32768);
  assert.equal(ollama.autoCtx(64 * gb), 65536);
  assert.equal(require('../src/main/store').getSettings().ollamaCtx, 0, 'the default is Auto');
  assert.equal(providers.contextWindow('ollama:qwen3:4b', { ollamaCtx: 8192 }), 8192, 'a value the user set wins');
});

test('a failure from an earlier task does not fail a later one, and a check on a deleted file is dropped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-smart-stale-'));
  fs.writeFileSync(path.join(dir, 'chess3d.py'), 'print(1)\n');
  const data = {};
  const first = { startedAt: Date.now() - 60_000 };
  recordVerification(data, first, { command: 'timeout 3 python chess3d.py', passed: false, output: 'Error: no display' });
  assert.equal(first.lastVerify, 'fail');

  const later = { startedAt: Date.now() + 1 };
  recordVerification(data, later, { command: 'node -c chess.js', passed: true, output: '' });
  assert.equal(later.lastVerify, 'pass', 'the old failure stays listed but does not fail this task');
  assert.equal(data.unresolvedIssues.length, 1);

  assert.equal(pruneStaleChecks(data, dir), 0, 'the file still exists, so the failure stays');
  fs.rmSync(path.join(dir, 'chess3d.py'));
  assert.equal(pruneStaleChecks(data, dir), 1);
  assert.deepEqual(data.unresolvedIssues, []);
  assert.equal(data.verificationChecks.some((c) => c.failure), false);
});

test('in a static site, changing the page script (chess.js) means the page must be looked at', () => {
  const { trackEdit } = require('../src/main/agent-tool-exec');
  const { agent, dir } = session();
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), '<script src="chess.js"></script>');
    fs.writeFileSync(path.join(dir, 'chess.js'), '');
    assert.equal(agent.isStaticSite(), true);
    const run = { editedFiles: new Set(), diagErrors: new Map() };
    trackEdit(agent, { u: { name: 'write_file', input: { path: 'chess.js' } }, run }, {}, [path.join(dir, 'chess.js')], false, 'Diagnostics: syntax OK.');
    assert.equal(run.uiDirty, true, 'a script edit in a static site needs the UI check');
    assert.equal(agent.uiCheckOn({ uiCheck: true }), true);

    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    const other = { editedFiles: new Set(), diagErrors: new Map() };
    trackEdit(agent, { u: { name: 'write_file', input: { path: 'chess.js' } }, run: other }, {}, [path.join(dir, 'chess.js')], false, '');
    assert.notEqual(other.uiDirty, true, 'with a package.json, a plain .js file is not assumed to be page code');
  } finally { agent.dispose({ save: false }); }
});
