// @ts-check
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AgentSession } = require('../src/main/agent');
const schedule = require('../src/main/schedule');

function makeDeps(mcp = null) {
  return {
    send: () => {},
    save: () => {},
    getSettings: () => ({
      defaultModel: 'claude-sonnet-4-20250514',
      effort: 'medium',
      mode: 'ask',
      autoVerify: false,
      completionAudit: false,
    }),
    getApiKey: () => 'sk-ant-test',
    getGeminiKey: () => '',
    getProviderKey: () => '',
    mcp,
  };
}

function makeSession(mode, extraData = {}, mcp = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-modes-'));
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(1);\n', 'utf8');
  const data = {
    id: `mode-test-${mode}-${Date.now()}`,
    title: 'Mode test',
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
  const session = new AgentSession(data, makeDeps(mcp));
  return { session, dir };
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
  const { LoopGuard } = require('../src/main/guards');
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
    verify: [],
  };
}

test('plan mode blocks generate_wiki, verify_build, and non-readOnly trusted MCP tools', async () => {
  const trustedMcp = {
    find: () => ({
      server: { name: 'trustedSrv', config: { trust: true } },
      tool: { name: 'write_thing', annotations: { readOnlyHint: false } },
    }),
    call: async () => ({ text: 'should not run', isError: false }),
  };
  const { session, dir } = makeSession('plan', {}, trustedMcp);
  try {
    const ctx = makeCtx(session);
    const run = makeRun();

    const opts = { model: session.data.model, mode: session.data.mode };
    const wikiRes = await session.runOne({ id: 't1', name: 'generate_wiki', input: {} }, ctx, opts, run);
    assert.equal(wikiRes.is_error, true);
    assert.ok(!fs.existsSync(path.join(dir, '.drops', 'wiki', 'ARCHITECTURE.md')), 'wiki must not be written in plan mode');

    const verifyRes = await session.runOne({ id: 't2', name: 'verify_build', input: {} }, ctx, opts, run);
    assert.equal(verifyRes.is_error, true);

    const mcpRes = await session.runOne({ id: 't3', name: 'mcp__trustedSrv__write_thing', input: {} }, ctx, opts, run);
    assert.equal(mcpRes.is_error, true);
    assert.match(mcpRes.content, /read-only/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('spec mode locks edits, generate_wiki, verify_build, and non-readOnly MCP until specApproved is true', async () => {
  const trustedMcp = {
    find: () => ({
      server: { name: 'trustedSrv', config: { trust: true } },
      tool: { name: 'write_thing', annotations: { readOnlyHint: false } },
    }),
    call: async () => ({ text: 'ran ok', isError: false }),
  };
  const { session, dir } = makeSession('spec', { specApproved: false }, trustedMcp);
  try {
    const ctx = makeCtx(session);
    const run = makeRun();

    const opts = { model: session.data.model, mode: session.data.mode };
    const writeRes = await session.runOne({ id: 's1', name: 'write_file', input: { path: 'a.txt', content: 'hi' } }, ctx, opts, run);
    assert.equal(writeRes.is_error, true);
    assert.match(writeRes.content, /Spec-First/i);

    const wikiRes = await session.runOne({ id: 's2', name: 'generate_wiki', input: {} }, ctx, opts, run);
    assert.equal(wikiRes.is_error, true);

    const mcpRes = await session.runOne({ id: 's3', name: 'mcp__trustedSrv__write_thing', input: {} }, ctx, opts, run);
    assert.equal(mcpRes.is_error, true);

    // Approve spec -> unlocks writes
    session.data.specApproved = true;
    session.data.mode = 'auto-edit';
    const unlockedRes = await session.runOne({ id: 's4', name: 'write_file', input: { path: 'a.txt', content: 'hi' } }, ctx, { model: session.data.model, mode: 'auto-edit' }, run);
    assert.ok(!unlockedRes.is_error);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'hi');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auto-edit asks on shell commands and Full auto runs routine commands without asking', async () => {
  const { session: autoEdit, dir: dir1 } = makeSession('auto-edit');
  const { session: yolo, dir: dir2 } = makeSession('yolo');
  try {
    const prompts1 = [];
    autoEdit.askPermission = async (u, prep, dangerous) => {
      prompts1.push({ tool: u.name, kind: prep.kind, dangerous });
      return { decision: 'deny', feedback: 'denied in test' };
    };
    const editRes = await autoEdit.runOne({ id: 'ae1', name: 'write_file', input: { path: 'b.txt', content: 'ok' } }, makeCtx(autoEdit), { model: autoEdit.data.model, mode: 'auto-edit' }, makeRun());
    assert.ok(!editRes.is_error);
    assert.equal(prompts1.length, 0, 'auto-edit does not ask for edits');

    await autoEdit.runOne({ id: 'ae2', name: 'shell', input: { command: 'node -e "console.log(1)"' } }, makeCtx(autoEdit), { model: autoEdit.data.model, mode: 'auto-edit' }, makeRun());
    assert.equal(prompts1.length, 1, 'auto-edit asks for non-safe shell command');

    const prompts2 = [];
    yolo.askPermission = async (u, prep, dangerous) => {
      prompts2.push({ tool: u.name, kind: prep.kind, dangerous });
      return { decision: 'deny', feedback: 'denied in test' };
    };
    const routine = await yolo.runOne({ id: 'y0', name: 'shell', input: { command: 'node -e "console.log(123)"' } }, makeCtx(yolo), { model: yolo.data.model, mode: 'yolo' }, makeRun());
    assert.ok(!routine.is_error);
    assert.match(routine.content, /123/);
    const risky = await yolo.runOne({ id: 'y1', name: 'shell', input: { command: 'rm -rf build' } }, makeCtx(yolo), { model: yolo.data.model, mode: 'yolo' }, makeRun());
    assert.equal(prompts2.length, 0);
    assert.match(risky.content, /Full auto blocked/);
    assert.match(risky.content, /The action did not run/);
    assert.match(risky.content, /Do not suggest that the user run the blocked command/);
    assert.equal(yolo.data.toolMeta.y1.status, 'denied');
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('schedule.normalize defaults to ask, allows spec, and rejects yolo', () => {
  const def = schedule.normalize({ name: 'Nightly', prompt: 'Check tests', projectDir: process.cwd() });
  assert.equal(def.mode, 'ask');

  const specSched = schedule.normalize({ name: 'Spec', prompt: 'Plan first', projectDir: process.cwd(), mode: 'spec' });
  assert.equal(specSched.mode, 'spec');

  const yoloSched = schedule.normalize({ name: 'Unsafe', prompt: 'Run', projectDir: process.cwd(), mode: 'yolo' });
  assert.equal(yoloSched.mode, 'ask');
});

test('Full Auto desktop access needs native consent in the foreground and respects cancellation', async () => {
  const { session, dir } = makeSession('yolo');
  const tool = { id: 'desktop-test' };
  let requests = 0;
  try {
    assert.equal(await session.approveDesktopAction(tool, 'Use Paint', false, '', undefined), false);
    session.deps.confirmDesktop = async (project, summary) => {
      requests++;
      assert.equal(project, dir);
      assert.equal(summary, 'Use Paint');
      return true;
    };
    assert.equal(await session.approveDesktopAction(tool, 'Use Paint', false, '', undefined), true);
    session.data.isBackground = true;
    assert.equal(await session.approveDesktopAction(tool, 'Use Paint', false, '', undefined), false);
    session.data.isBackground = false;
    session.data.scheduleId = 'nightly';
    assert.equal(await session.approveDesktopAction(tool, 'Use Paint', false, '', undefined), false);
    delete session.data.scheduleId;
    assert.equal(requests, 1);
    const controller = new AbortController();
    session.deps.confirmDesktop = async () => { controller.abort(); return true; };
    assert.equal(await session.approveDesktopAction(tool, 'Use Paint', false, '', controller.signal), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
