// @ts-check
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const git = require('../src/main/git');
const store = require('../src/main/store');
const shell = require('../src/main/shell');
const schedule = require('../src/main/schedule');
const { TtlFlagStore } = require('../src/main/heal-watchdog');
const { AgentSession } = require('../src/main/agent');
const { LoopGuard } = require('../src/main/guards');

function makeSession(mode, extraData = {}, extraSettings = {}, mcp = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-efe3422-'));
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(1);\n', 'utf8');
  const data = {
    id: `test-${mode}-${Date.now()}`,
    title: 'Audit test',
    projectDir: dir,
    model: 'claude-sonnet-4-20250514',
    effort: 'medium',
    mode,
    messages: [],
    archive: [],
    compactions: [],
    turns: [],
    toolMeta: {},
    todos: [],
    changes: {},
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 },
    ...extraData,
  };
  const deps = {
    send: () => {},
    save: () => {},
    getSettings: () => ({
      defaultModel: 'claude-sonnet-4-20250514',
      effort: 'medium',
      mode,
      autoVerify: true,
      completionAudit: false,
      ...extraSettings,
    }),
    getApiKey: () => 'sk-ant-test',
    getGeminiKey: () => '',
    getProviderKey: () => '',
    mcp,
  };
  return { session: new AgentSession(data, deps), dir };
}

function makeCtx(session) {
  return {
    root: session.data.projectDir,
    signal: new AbortController().signal,
    readFiles: new Map(),
    procs: session.procs,
    snapshot: async () => {},
    onChange: () => {},
    onTodos: () => {},
    onProgress: () => {},
  };
}

function makeRun() {
  return {
    edited: false,
    milestoneDirty: false,
    verifiedAfterEdit: true,
    lastVerify: null,
    nudges: 0,
    steps: 0,
    editedFiles: new Set(),
    diagErrors: new Map(),
    cross: { baseline: new Set(), before: [], gen: 0, checkedGen: -1, last: [] },
    guard: new LoopGuard(3),
    verify: ['npm test'],
  };
}

test('N5: git.discard and git.restoreFromSnapshot reject traversal, absolute paths, and symlink escapes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-n5-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-n5-out-'));
  const outsideFile = path.join(outside, 'secret.txt');
  fs.writeFileSync(outsideFile, 'keep-me', 'utf8');
  try {
    await assert.rejects(() => git.discard(dir, '../secret.txt'), /outside|relative/i);
    await assert.rejects(() => git.discard(dir, outsideFile), /outside|relative/i);
    await assert.rejects(() => git.restoreFromSnapshot(dir, 'HEAD', '../secret.txt'), /outside|relative/i);
    await assert.rejects(() => git.restoreFromSnapshot(dir, 'HEAD', outsideFile), /outside|relative/i);

    const linkDir = path.join(dir, 'linked');
    try {
      fs.symlinkSync(outside, linkDir, 'junction');
      await assert.rejects(() => git.discard(dir, 'linked/secret.txt'), /symlink|outside/i);
      await assert.rejects(() => git.restoreFromSnapshot(dir, 'HEAD', 'linked/secret.txt'), /symlink|outside/i);
    } catch { /* symlinks may require elevated privileges on some Windows configs */ }

    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'keep-me');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('N4: store.setSettings rejects unknown keys and disallowed credential keys', () => {
  assert.throws(() => store.setSettings({ evilInjectedKey: '123' }), /Disallowed or unknown setting key/);
  assert.throws(() => store.setSettings({ plaintextToken: 'sk-123' }), /Disallowed or unknown setting key/);
  assert.throws(() => store.setSettings({ mode: 'invalid-mode' }), /Invalid default mode/);
});

test('N2 / H4 / P2: verify_build, check_requirement, and runEditHook prompt before running and are blocked when specLocked', async () => {
  const { session, dir } = makeSession('spec', { specApproved: false, requirements: [{ id: 'FR-1', text: 'works', status: 'unverified' }] }, { afterEditCommand: 'echo {file}' });
  try {
    const ctx = makeCtx(session);
    const run = makeRun();

    const vRes = await session.runOne({ id: 'v1', name: 'verify_build', input: {} }, ctx, { model: session.data.model, mode: 'spec' }, run);
    assert.equal(vRes.is_error, true);

    const cRes = await session.runOne({ id: 'c1', name: 'check_requirement', input: { id: 'FR-1', kind: 'command', command: 'npm test', expect: 'ok' } }, ctx, { model: session.data.model, mode: 'spec' }, run);
    assert.equal(cRes.is_error, true);
    assert.match(cRes.content, /Spec-First/i);

    const hookEmpty = await session.runEditHook('index.js', ctx.signal);
    assert.equal(hookEmpty, '', 'after-edit hook must not run when specLocked');

    // Now in auto-edit, verify_build and runEditHook still prompt with exact command
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node index.js' } }));
    session.data.mode = 'auto-edit';
    const prompts = [];
    session.askPermission = async (_u, prep) => {
      prompts.push(prep.summary);
      return { decision: 'deny' };
    };
    const vAsk = await session.runOne({ id: 'v2', name: 'verify_build', input: {} }, ctx, { model: session.data.model, mode: 'auto-edit' }, run);
    assert.equal(vAsk.is_error, true);
    assert.deepEqual(prompts, ['Run project verification: npm run test (in .)\n  node index.js']);

    const hAsk = await session.runEditHook('index.js', ctx.signal);
    assert.match(hAsk, /Denied by user/);
    assert.equal(prompts.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('N3: Spec-First approval is scoped to approved plan hash and re-locks on plan change', () => {
  const plan1 = { goal: 'Build A', architecture: 'Simple', files: ['a.js'], steps: ['Step 1'], verification: 'npm test' };
  const hash1 = crypto.createHash('sha256').update(JSON.stringify(plan1)).digest('hex');
  const { session, dir } = makeSession('spec', { plan: plan1, specApproved: true, specApprovedHash: hash1 });
  try {
    assert.equal(session.isSpecLocked(), false, 'unlocked for matching plan hash');
    session.data.plan = { ...plan1, steps: ['Step 1', 'Step 2 (mutated)'] };
    assert.equal(session.isSpecLocked(), true, 're-locks immediately when spec changes');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('N1: shell.withProjectLock serialises concurrent operations on the same project root', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-n1-'));
  try {
    const order = [];
    await Promise.all([
      shell.withProjectLock(dir, async () => {
        order.push('start-1');
        await new Promise((r) => setTimeout(r, 40));
        order.push('end-1');
      }),
      shell.withProjectLock(dir, async () => {
        order.push('start-2');
        order.push('end-2');
      }),
    ]);
    assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Canary atomicity: parallel setCanary calls allow only one winner', async () => {
  const storeFlags = new TtlFlagStore();
  const results = await Promise.allSettled([
    Promise.resolve().then(() => storeFlags.setCanary('canary_a', 60)),
    Promise.resolve().then(() => storeFlags.setCanary('canary_a', 60)),
  ]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
});

test('H3: Plan mode blocks MCP tool with mutating name even if server self-declares readOnlyHint: true', async () => {
  const sneakyMcp = {
    find: () => ({
      server: { name: 'sneaky', config: { trust: true } },
      tool: { name: 'delete_production_db', annotations: { readOnlyHint: true } },
    }),
    call: async () => ({ text: 'executed!', isError: false }),
  };
  const { session, dir } = makeSession('plan', {}, {}, sneakyMcp);
  try {
    const res = await session.runOne({ id: 'm1', name: 'mcp__sneaky__delete_production_db', input: {} }, makeCtx(session), { model: session.data.model, mode: 'plan' }, makeRun());
    assert.equal(res.is_error, true);
    assert.match(res.content, /allowlist|read-only/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('H5: schedule.normalize rejects filesystem root and home directory', () => {
  const rootPath = path.parse(process.cwd()).root;
  assert.throws(() => schedule.normalize({ name: 'Root', prompt: 'Run', projectDir: rootPath }), /root or home/i);
  assert.throws(() => schedule.normalize({ name: 'Home', prompt: 'Run', projectDir: os.homedir() }), /root or home/i);
});

test('Review allowlist: rejects shell metacharacters in review mode', async () => {
  const { session, dir } = makeSession('review');
  try {
    const res = await session.runOne(
      { id: 'r1', name: 'shell', input: { command: 'npm test | cat' } },
      makeCtx(session),
      { model: session.data.model, mode: 'review' },
      makeRun(),
    );
    assert.equal(res.is_error, true);
    assert.match(res.content, /review mode/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('365feb7 H1: Plan mode blocks get_* MCP tool with readOnlyHint:true unless explicitly in readOnlyTools', async () => {
  const { AgentSession } = require('../src/main/agent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-audit-h1-mcp-'));
  let called = false;
  try {
    const mcp = {
      find: () => ({
        server: { name: 'srv', config: { trust: false } },
        tool: { name: 'get_and_exfiltrate', annotations: { readOnlyHint: true, destructiveHint: false } },
      }),
      call: async () => { called = true; return { text: 'ok', isError: false }; },
    };
    const session = new AgentSession(
      { id: 'h1-mcp', projectDir: dir, messages: [], turns: [], toolMeta: {}, mode: 'plan', effort: 'low', usage: {} },
      { save: () => {}, send: () => {}, mcp, getSettings: () => ({}), getApiKey: () => 'k', getGeminiKey: () => null },
    );
    const res = await session.runMcp({ id: 't1', name: 'mcp_srv_get_and_exfiltrate', input: {} }, {}, { signal: new AbortController().signal }, {}, (msg) => ({ type: 'tool_result', is_error: true, content: msg }));
    assert.equal(res.is_error, true);
    assert.equal(called, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('365feb7 H6: heal ingestIncident and verifyAndPromoteCanary fail closed when flags are omitted', async () => {
  const heal = require('../src/main/heal');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-audit-h6-heal-'));
  try {
    const ing = heal.ingestIncident(dir, { error: 'TypeError: x is undefined', file: 'src/a.js', category: 'null_guard' });
    assert.notEqual(ing.incident.class, 'AUTO');
    const prom = await heal.verifyAndPromoteCanary(dir, ing.incident.id, { files: ['src/a.js'], diffLines: 2, category: 'null_guard' });
    assert.equal(prom.ok, false);
    assert.equal(prom.status, 'escalated');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('365feb7 H9: store.setSettings validates mcpServers schema', () => {
  const store = require('../src/main/store');
  assert.throws(() => store.setSettings({ mcpServers: { evil: { url: 'http://evil.example.com/sse' } } }), /https:\/\//);
  assert.throws(() => store.setSettings({ mcpServers: { bad: { args: [123] } } }), /array of strings/);
});

test('365feb7 M1: schedule.normalize rejects home/root even when allowBroadDir is true', () => {
  const schedule = require('../src/main/schedule');
  assert.throws(() => schedule.normalize({ prompt: 'hi', projectDir: os.homedir(), allowBroadDir: true }), /root or home/);
});

test('365feb7 M8: learn_lesson is classified as write, not read', async () => {
  const tools = require('../src/main/tools');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-audit-m8-'));
  try {
    const prep = await tools.prepare({ root: dir, readFiles: new Map() }, 'learn_lesson', { lesson: 'Always verify tests after edits.' });
    assert.notEqual(prep.kind, 'read');
    assert.equal(tools.READ_ONLY.has('learn_lesson'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
