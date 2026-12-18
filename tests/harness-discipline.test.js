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

// A small web app the way a Vite/React project looks to DROPs: a web framework in package.json, installed
// dependencies, and a dev script that prints its localhost address like Vite does.
function devApp(dir, { page = '<!doctype html><title>Shop</title><h1>Cart</h1><script>Cart.render()</script>', dev = 'node server.js' } = {}) {
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'shop', private: true, scripts: { dev }, devDependencies: { vite: '^6.0.0' } }));
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.js'), `const http = require('http');
const s = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(${JSON.stringify(page)}); });
s.listen(0, '127.0.0.1', () => console.log('  VITE v6.0.0  ready in 120 ms\\n  ➜  Local:   http://localhost:' + s.address().port + '/'));`);
}

test('DROPs knows which projects it can run itself, and never installs packages to do it', () => {
  const { agent, dir } = session();
  try {
    assert.equal(discipline.devServerCommand(dir), null, 'no package.json');
    devApp(dir);
    assert.deepEqual(discipline.devServerCommand(dir), { command: 'npm run dev', script: 'dev' });
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), '');
    assert.equal(discipline.devServerCommand(dir).command, 'pnpm run dev', 'the project\'s own package manager');
    fs.rmSync(path.join(dir, 'node_modules'), { recursive: true });
    assert.equal(discipline.devServerCommand(dir), null, 'dependencies not installed: DROPs does not install them itself');
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'electron .' }, devDependencies: { electron: '1', react: '1' } }));
    assert.equal(discipline.devServerCommand(dir), null, 'an Electron app is checked with the app tool, not a browser');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'node cli.js' }, dependencies: { chalk: '1' } }));
    assert.equal(discipline.devServerCommand(dir), null, 'not a web app');
  } finally { agent.dispose({ save: false }); }
});

test('outside full auto DROPs runs nothing of the project without asking, and a "no" means it does not look', async () => {
  const { agent, dir } = session();
  try {
    devApp(dir);
    agent.data.mode = 'auto-edit';
    let asked = null;
    agent.askPermission = async (u, meta) => { asked = meta.summary; return { decision: 'deny' }; };
    const fakeBrowser = { available: () => true, act: async () => { throw new Error('must not open anything'); } };
    const look = await discipline.lookAtDevApp(agent, undefined, { browser: fakeBrowser });
    assert.equal(look, null);
    assert.match(asked, /npm run dev[\s\S]*DROPs starts the app/);
    assert.equal(agent.procs.list().length, 0, 'nothing was started');

    // In the default modes (UI check not on) the completion check does not even ask.
    const real = discipline.lookAtDevApp;
    let called = false;
    discipline.lookAtDevApp = async () => { called = true; return null; };
    try {
      await selfCheckFindings(agent, { s: {}, run: { uiDirty: true }, opts: {} }, [], []);
      assert.equal(called, false, 'no new prompt in the default modes');
    } finally { discipline.lookAtDevApp = real; }
  } finally { agent.dispose({ save: false }); }
});

test('real browser: DROPs starts a web app\'s dev server itself, sees the runtime error, and stops the server', { timeout: 120_000 }, async (t) => {
  if (!require('../src/main/browser').available()) { t.skip('no browser on this machine'); return; }
  const { agent, dir } = session();
  try {
    devApp(dir);
    agent.data.mode = 'yolo';
    agent.data.lastUserGoal = { text: 'build the shop cart page', at: Date.now() };
    const findings = [], images = [];
    const run = { uiDirty: true };
    await selfCheckFindings(agent, { s: {}, run, opts: { model: 'gemini-3.5-flash-lite' } }, findings, images);
    assert.equal(findings.length, 1, 'DROPs looked itself');
    assert.match(findings[0], /\[DROPs checked the page itself\][\s\S]*http:\/\/localhost:\d+/);
    assert.match(findings[0], /Cart/, 'what the page shows');
    assert.match(`${findings[0]} ${run.uiIssue}`, /Cart is not defined|Cart/);
    assert.ok(run.uiIssue || /error/i.test(findings[0]), 'the runtime error is reported');
    assert.equal(images.length, 1, 'with the screenshot');
    assert.ok(agent.procs.list().every((p) => !agent.procs.get(p.id)?.running), 'the server DROPs started is stopped again');
    const url = findings[0].match(/http:\/\/localhost:\d+\//)[0];
    const alive = await new Promise((r) => { const q = require('node:http').get(url, { timeout: 1500 }, (res) => { res.resume(); r(true); }); q.on('error', () => r(false)); q.on('timeout', () => { q.destroy(); r(false); }); });
    assert.equal(alive, false, 'and nothing of it is left listening (npm\'s child node process too)');
  } finally { agent.dispose({ save: false }); await require('../src/main/browser').closeAll(); }
});

test('a dev server that crashes is itself the problem DROPs reports (no false "done")', { timeout: 60_000 }, async () => {
  const { agent, dir } = session();
  try {
    devApp(dir, { dev: 'node -e "console.error(\'Error: Cannot find module ./App\'); process.exit(1)"' });
    agent.data.mode = 'yolo';
    const fakeBrowser = { available: () => true, act: async () => { throw new Error('nothing to open'); } };
    const look = await discipline.lookAtDevApp(agent, undefined, { browser: fakeBrowser, readyMs: 20000 });
    assert.ok(look);
    assert.match(look.issue, /stopped \(exit code \d+\) before the app came up[\s\S]*Cannot find module/);
  } finally { agent.dispose({ save: false }); }
});

test('a dev server the model already started is reused, not started twice', { timeout: 60_000 }, async () => {
  const { agent, dir } = session();
  try {
    devApp(dir);
    agent.data.mode = 'yolo';
    const p = await agent.procs.start('node server.js', 'dev');
    for (let i = 0; i < 100 && !/Local:/.test(p.output); i++) await new Promise((r) => setTimeout(r, 100));
    const opened = [];
    const fakeBrowser = { available: () => true, act: async (key, input) => { if (input.action === 'open') opened.push(input.url); return { text: '', images: [] }; } };
    await discipline.lookAtDevApp(agent, undefined, { browser: fakeBrowser, settleMs: 0 });
    assert.equal(opened.length, 1);
    assert.match(opened[0], /^http:\/\/localhost:\d+\/$/);
    assert.equal(agent.procs.list().length, 1, 'no second server');
    assert.equal(agent.procs.get(p.id).running, true, 'the model\'s own server is left running');
  } finally { agent.dispose({ save: false }); }
});

test('plan follow-up: steps ticked with no work, naming an untouched file, or deleted undone are caught', () => {
  const run = { editedFiles: new Set(), createdFiles: new Set() };
  const plan = (todos) => { discipline.notePlan(run, [], todos); };
  plan([{ content: 'Rewrite chess.js with a 3D board', status: 'pending' }, { content: 'Add lighting and shadows in scene.js', status: 'pending' },
    { content: 'Add move animations', status: 'pending' }, { content: 'Check it in the browser', status: 'pending' }]);
  // Ticked everything straight away, with nothing done.
  plan([{ content: 'Rewrite chess.js with a 3D board', status: 'completed' }, { content: 'Add lighting and shadows in scene.js', status: 'completed' },
    { content: 'Add move animations', status: 'completed' }, { content: 'Check it in the browser', status: 'completed' }]);
  assert.equal(discipline.planProblems(run).unbacked.length, 4, 'no work at all since the plan: every tick is empty');

  // Now it really edits chess.js (the real chess session), but still claims scene.js and drops a step.
  discipline.noteWork(run, 'read_file', false);
  assert.equal(discipline.planProblems(run).unbacked.length, 4, 'reading is not work');
  discipline.noteWork(run, 'write_file', true);
  assert.equal(discipline.planProblems(run).unbacked.length, 4, 'a failed edit is not work');
  discipline.noteWork(run, 'write_file', false);
  run.editedFiles.add('C:/proj/chess.js');
  plan([{ content: 'Rewrite chess.js with a 3D board', status: 'completed' }, { content: 'Add lighting and shadows in scene.js', status: 'completed' },
    { content: 'Check it in the browser', status: 'completed' }]);
  const p = discipline.planProblems(run);
  assert.deepEqual(p.unbacked, ['Add lighting and shadows in scene.js (scene.js was never changed)']);
  assert.deepEqual(p.dropped, [], '"Add move animations" was completed before it vanished, so it is not dropped');
});

test('plan follow-up: a step removed undone is dropped; a reworded or blocked step is not', () => {
  const run = { work: 0, editedFiles: new Set(), createdFiles: new Set() };
  discipline.notePlan(run, [], [{ content: 'Build the login form', status: 'in_progress' }, { content: 'Add the export button to the dashboard', status: 'pending' },
    { content: 'Write unit tests for the parser', status: 'pending' }, { id: 'follow-up-1', content: 'User follow-up', status: 'pending' }]);
  discipline.noteWork(run, 'edit_file', false);
  discipline.notePlan(run, [], [
    { content: 'Build the login form', status: 'completed' },
    { content: 'Add an export button to the dashboard page', status: 'pending' }, // reworded, same step
    // "Write unit tests for the parser" silently removed
  ]);
  assert.deepEqual(discipline.planProblems(run).dropped, ['Write unit tests for the parser']);
  assert.equal([...run.plan.steps.values()].some((s) => s.content === 'User follow-up'), false, 'the user\'s own follow-ups are not the model\'s plan');

  discipline.notePlan(run, [], [{ content: 'Build the login form', status: 'completed' }, { content: 'Add an export button to the dashboard page', status: 'completed' },
    { content: 'Write unit tests for the parser', status: 'blocked', blocker: 'no test runner in this project' }]);
  assert.deepEqual(discipline.planProblems(run), { unbacked: [], dropped: [] }, 'marked blocked with a reason is honest, not dropped');
});

test('plan follow-up: the finish check sends back twice, then labels the reply instead of letting it pass', () => {
  const { planFollowUpFindings, planFollowUpLabel } = require('../src/main/agent-completion');
  const { agent } = session();
  try {
    const run = { editedFiles: new Set(), createdFiles: new Set() };
    discipline.notePlan(run, [], [{ content: 'Add sound effects', status: 'completed' }]);
    const t = { s: {}, run, opts: {} };
    for (let i = 0; i < 2; i++) {
      const f = [];
      planFollowUpFindings(agent, t, f);
      assert.match(f[0] || '', /\[DROPs plan check\][\s\S]*"Add sound effects"[\s\S]*Do not tell the user it is done/, `send back ${i + 1}`);
    }
    const f = [];
    planFollowUpFindings(agent, t, f);
    assert.equal(f.length, 0, 'never more than twice: the run is not stalled');
    const message = { content: [{ type: 'text', text: 'Added sound effects.' }] };
    planFollowUpLabel(agent, t, message);
    assert.match(message.content[1].text, /\*\*DROPs:\*\* these plan steps were not done: "Add sound effects"/);
    planFollowUpLabel(agent, t, message);
    assert.equal(message.content.length, 2, 'labeled once');
  } finally { agent.dispose({ save: false }); }
});

test('plan follow-up: a plan written after the work, as a log of it, is not an empty tick', () => {
  const run = { editedFiles: new Set(['C:/p/app.js']), createdFiles: new Set() };
  discipline.noteWork(run, 'edit_file', false);
  discipline.notePlan(run, [], [{ content: 'Fix the crash in app.js', status: 'completed' }, { content: 'Run the tests', status: 'completed' }]);
  assert.deepEqual(discipline.planProblems(run), { unbacked: [], dropped: [] });
  discipline.notePlan(run, [], [{ content: 'Fix the crash in app.js', status: 'completed' }, { content: 'Run the tests', status: 'completed' }, { content: 'Style header.css', status: 'completed' }]);
  assert.deepEqual(discipline.planProblems(run).unbacked, ['Style header.css (header.css was never changed)'], 'a named file still has to have changed');
});
