// Discipline the harness enforces itself, so a small model cannot skip it: a plan before the first edit of a
// multi-part request, and DROPs looking at a changed static page itself before the agent may finish.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-discipline-test-'));
const discipline = require('../src/main/harness-discipline');
const { selfCheckFindings } = require('../src/main/agent-completion');
const { AgentSession } = require('../src/main/agent');

function session(settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-discipline-'));
  const data = { id: 's', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, {
    send: () => {}, save: () => {},
    getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false, ...settings }),
    getApiKey: () => 'x', getGeminiKey: () => 'x',
  });
  return { agent, data, dir };
}

test('multi-part requests need a plan; small edits, questions and "start it" do not', () => {
  for (const ask of [
    'create a 3D chess game in the browser',
    'make 3D model way better',
    'aro unnoto koro AAA type game',
    'game tar lighting nai fetures nai',
    'build a dashboard with login, charts and export',
    '1. add a header\n2. add a footer\n3. dark mode',
    'একটা দাবা গেম বানাও',
    'make the 3D chess game AAA quality',
  ]) assert.equal(discipline.needsPlan(ask), true, ask);
  for (const ask of [
    'start the game',
    'make the shop page',
    'what does chess.js do?',
    'fix the typo in README',
    'rename foo to bar in utils.js',
    'hi',
  ]) assert.equal(discipline.needsPlan(ask), false, ask);
});

test('the first edit of a multi-part request is refused until a todo_write plan exists', () => {
  const { agent, data } = session();
  try {
    const run = { planRequired: true, startedAt: Date.now() - 10, edited: false };
    assert.equal(discipline.planGate(agent, run, 'read_file'), null, 'reading is never blocked');
    assert.equal(discipline.planGate(agent, run, 'shell'), null, 'commands are not blocked');
    assert.match(discipline.planGate(agent, run, 'write_file'), /plan first.*todo_write/is);

    agent.updateTodos([
      { id: 't1', content: 'Board and pieces', status: 'in_progress' },
      { id: 't2', content: 'Lighting', status: 'pending' },
      { id: 't3', content: 'Open it and check it like the user', status: 'pending' },
    ]);
    assert.ok(data.todosUpdatedAt >= run.startedAt);
    assert.equal(discipline.planGate(agent, run, 'write_file'), null, 'with a plan, the edit goes through');

    const small = { planRequired: false, startedAt: Date.now(), edited: false };
    assert.equal(discipline.planGate(agent, small, 'edit_file'), null, 'a small request is never blocked');
  } finally { agent.dispose({ save: false }); }
});

test('a model that insists without a plan is refused once, then allowed to work (never stalled)', () => {
  const { agent } = session();
  try {
    const run = { planRequired: true, startedAt: Date.now(), edited: false };
    assert.ok(discipline.planGate(agent, run, 'edit_file'));
    assert.equal(discipline.planGate(agent, run, 'edit_file'), null);
  } finally { agent.dispose({ save: false }); }
});

test('the self-check server serves the project and nothing outside it or hidden', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-serve-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Chess</h1>');
  fs.writeFileSync(path.join(dir, 'chess.js'), 'console.log(1)');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(path.dirname(dir), 'outside-secret.txt'), 'no');
  const srv = await discipline.serveStatic(dir);
  try {
    assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const home = await fetch(srv.url + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Chess/);
    assert.match((await fetch(srv.url + '/chess.js')).headers.get('content-type'), /javascript/);
    assert.equal((await fetch(srv.url + '/.env')).status, 404, 'dotfiles are never served');
    assert.equal((await fetch(srv.url + '/..%2Foutside-secret.txt')).status, 404, 'nothing outside the project');
  } finally { await srv.close(); }
});

test('finishing after a static page changed: DROPs looks itself and hands the model the problem and the screenshot', async () => {
  const { agent, dir } = session();
  const real = discipline.lookAtStaticSite;
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), '<script src="chess.js"></script>');
    agent.data.lastUserGoal = { text: 'make the chess game AAA quality', at: Date.now() };
    const png = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } };
    discipline.lookAtStaticSite = async () => ({ url: 'http://127.0.0.1:1/', issue: 'console error on /: THREE is not defined', errors: [], text: '', images: [png] });

    const findings = [], images = [];
    const t = { s: {}, run: { uiDirty: true }, opts: { model: 'gemini-3.5-flash-lite' } };
    await selfCheckFindings(agent, t, findings, images);
    assert.equal(t.run.uiDirty, false, 'DROPs looked, so the page is no longer unseen');
    assert.equal(t.run.uiIssue, 'console error on /: THREE is not defined', 'the problem stays open until fixed');
    assert.match(findings[0], /\[DROPs checked the page itself\][\s\S]*THREE is not defined[\s\S]*AAA quality/);
    assert.deepEqual(images, [png], 'a model that can see gets the screenshot');

    const local = [], localImages = [];
    await selfCheckFindings(agent, { s: {}, run: { uiDirty: true }, opts: { model: 'ollama:qwen3:4b' } }, local, localImages);
    assert.equal(localImages.length, 0, 'a small local model gets the text, not an image it cannot read');
    assert.doesNotMatch(local[0], /screenshot DROPs took is attached/);

    const off = [];
    await selfCheckFindings(agent, { s: { uiCheck: false }, run: { uiDirty: true }, opts: {} }, off, []);
    assert.equal(off.length, 0, 'the uiCheck setting can turn it off');
  } finally { discipline.lookAtStaticSite = real; agent.dispose({ save: false }); }
});

test('real browser: DROPs opens a broken static page and sees the error and a screenshot', { timeout: 90_000 }, async (t) => {
  if (!require('../src/main/browser').available()) { t.skip('no browser on this machine'); return; }
  const { agent, dir } = session();
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>Chess</title><h1>Board</h1><script src="chess.js"></script>');
    fs.writeFileSync(path.join(dir, 'chess.js'), 'THREE.Scene();');
    const look = await discipline.lookAtStaticSite(agent, undefined, { settleMs: 300 });
    assert.ok(look, 'DROPs could look');
    assert.match(look.text, /Board/);
    assert.match(`${look.issue} ${look.errors.join(' ')}`, /THREE/);
    assert.equal(look.images.length, 1);
  } finally { agent.dispose({ save: false }); await require('../src/main/browser').closeAll(); }
});
