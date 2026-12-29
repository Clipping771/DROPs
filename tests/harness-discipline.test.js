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

test('the model used the page itself: DROPs still looks at the phone width once and speaks only of a problem', async () => {
  const { agent, dir } = session();
  const real = discipline.lookAtStaticSite;
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Shop</h1>');
    let looks = 0, issue = null;
    discipline.lookAtStaticSite = async () => { looks++; return { url: 'http://127.0.0.1:1/', issue, errors: [], text: 'Shop', images: [] }; };
    const ask = async (run) => { const out = []; await selfCheckFindings(agent, { s: {}, run, opts: { model: 'ollama:qwen3:4b' } }, out, []); return out; };
    const run = { uiDirty: false, phoneDue: true };
    assert.deepEqual(await ask(run), [], 'a page that is fine costs no extra turn');
    assert.deepEqual([looks, run.phoneDue], [1, false]);
    await ask(run);
    assert.equal(looks, 1, 'not again until the page changes');
    issue = 'design: on a phone (375px): the page scrolls sideways on a phone';
    const bad = { uiDirty: false, phoneDue: true };
    assert.match((await ask(bad))[0], /scrolls sideways on a phone/);
    assert.equal(bad.uiIssue, issue);
    looks = 0;
    await ask({ uiDirty: false, phoneDue: true, uiIssue: 'console error' });
    await ask({ uiDirty: false, phoneDue: true, isSubagent: true });
    assert.equal(looks, 0, 'a known problem comes first');
  } finally { discipline.lookAtStaticSite = real; agent.dispose({ save: false }); }
});

test('design second opinion: a model that can see reviews the screenshot, also for a small local worker', async () => {
  const { agent, dir } = session();
  const real = discipline.lookAtStaticSite;
  const realReq = agent.requestModel;
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Shop</h1>');
    agent.data.lastUserGoal = { text: 'make the shop page look premium', at: Date.now() };
    const png = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } };
    discipline.lookAtStaticSite = async () => ({ url: 'http://127.0.0.1:1/', issue: null, errors: [], text: 'Shop', images: [png] });
    const calls = [];
    agent.requestModel = async (label, req) => {
      calls.push({ label, req });
      return { content: [{ type: 'text', text: '{"defects": ["The Buy button text is cut off on the right", "Large blank area below the header"]}' }], usage: {} };
    };

    // A small local worker cannot see; a configured Gemini model reviews for it.
    const findings = [], images = [];
    const t = { s: { hasGemini: true }, run: { uiDirty: true }, opts: { model: 'ollama:qwen3:4b' }, signal: new AbortController().signal };
    await selfCheckFindings(agent, t, findings, images);
    assert.equal(calls.length, 1, 'one review call');
    assert.match(calls[0].req.model, /^gemini/, 'the reviewer is a model that can see');
    assert.equal(calls[0].req.messages[0].content[0], png, 'it is shown the screenshot');
    assert.match(calls[0].req.messages[0].content[1].text, /look premium/, 'and the request');
    assert.equal(images.length, 0, 'the small worker itself still gets text, not the image');
    const review = findings.find((f) => f.startsWith('[DROPs design review]'));
    assert.ok(review, 'the defects go back to the worker');
    assert.match(review, /Buy button text is cut off[\s\S]*blank area/);

    // At most twice per run.
    await selfCheckFindings(agent, { ...t, run: t.run }, [], []);
    t.run.uiDirty = true; await selfCheckFindings(agent, t, [], []);
    assert.equal(calls.length, 2, 'two reviews at most per request');

    // No model that can see: no call. Turned off: no call. A page with errors: fix those first, no review.
    calls.length = 0;
    await selfCheckFindings(agent, { s: {}, run: { uiDirty: true }, opts: { model: 'ollama:qwen3:4b' }, signal: t.signal }, [], []);
    await selfCheckFindings(agent, { s: { designReview: false }, run: { uiDirty: true }, opts: { model: 'gemini-3.5-flash-lite' }, signal: t.signal }, [], []);
    discipline.lookAtStaticSite = async () => ({ url: 'http://127.0.0.1:1/', issue: null, errors: ['TypeError: x is undefined'], text: '', images: [png] });
    await selfCheckFindings(agent, { s: {}, run: { uiDirty: true }, opts: { model: 'gemini-3.5-flash-lite' }, signal: t.signal }, [], []);
    assert.equal(calls.length, 0);

    // An overloaded reviewer: the next model that can see is asked at once, without waiting for retries.
    discipline.lookAtStaticSite = async () => ({ url: 'http://127.0.0.1:1/', issue: null, errors: [], text: 'Shop', images: [png] });
    const asked = [], notices = [];
    const realEmit = agent.emit;
    agent.emit = (type, p) => { if (type === 'notice') notices.push(p.message); };
    agent.requestModel = async (_label, req) => {
      asked.push(req.model);
      assert.deepEqual(req.retryDelays, [], 'no waiting on a busy model');
      if (asked.length === 1) throw new Error('overloaded');
      return { content: [{ type: 'text', text: '{"defects": ["The cards overlap"]}' }], usage: {} };
    };
    const f1 = [];
    const busy = { s: { hasGemini: true }, run: { uiDirty: true }, opts: { model: 'ollama:qwen3:4b' }, signal: t.signal };
    await selfCheckFindings(agent, busy, f1, []);
    assert.equal(asked.length, 2);
    assert.notEqual(asked[0], asked[1]);
    busy.run.uiDirty = true;
    await selfCheckFindings(agent, busy, [], []);
    assert.deepEqual(asked.slice(2), [asked[1]], 'the busy model is not waited for again in this run');
    assert.ok(f1.some((f) => f.startsWith('[DROPs design review]') && f.includes(asked[1]) && f.includes('cards overlap')));
    // None could answer: the user is told, so a missing review is not taken for a good one.
    agent.requestModel = async () => { throw new Error('overloaded'); };
    notices.length = 0;
    await selfCheckFindings(agent, { s: { hasGemini: true }, run: { uiDirty: true }, opts: { model: 'ollama:qwen3:4b' }, signal: t.signal }, [], []);
    assert.ok(notices.some((n) => /Design review skipped/.test(n)), notices.join('; '));
    agent.emit = realEmit;

    // A reply that is not the JSON asked for, or a failed call, adds nothing and does not break the finish.
    discipline.lookAtStaticSite = async () => ({ url: 'http://127.0.0.1:1/', issue: null, errors: [], text: 'Shop', images: [png] });
    agent.requestModel = async () => { throw new Error('network down'); };
    const f2 = [];
    await selfCheckFindings(agent, { s: {}, run: { uiDirty: true }, opts: { model: 'gemini-3.5-flash-lite' }, signal: t.signal }, f2, []);
    assert.equal(f2.filter((f) => f.startsWith('[DROPs design review]')).length, 0);
    assert.deepEqual(discipline.parseDesignReview('looks fine to me'), null);
    assert.deepEqual(discipline.parseDesignReview('{"defects": []}'), []);
  } finally { discipline.lookAtStaticSite = real; agent.requestModel = realReq; agent.dispose({ save: false }); }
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

    // In the default modes the completion check looks too (asking first, as above): a React/Vite page changed in
    // "Ask first" is no longer left unseen. Only the uiCheck setting turned off keeps it from asking.
    const real = discipline.lookAtDevApp;
    let called = 0;
    discipline.lookAtDevApp = async () => { called++; return null; };
    try {
      if (require('../src/main/browser').available()) {
        await selfCheckFindings(agent, { s: {}, run: { uiDirty: true }, opts: {} }, [], []);
        assert.equal(called, 1, 'the default modes look at the page (lookAtDevApp asks before starting anything)');
      }
      await selfCheckFindings(agent, { s: { uiCheck: false }, run: { uiDirty: true }, opts: {} }, [], []);
      assert.equal(called, require('../src/main/browser').available() ? 1 : 0, 'with the UI check turned off it does not ask');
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

test('a dev server that takes long to stop is waited for: its port is free when the look is over', async () => {
  const { agent, dir } = session(), real = agent.procs;
  try {
    devApp(dir); agent.data.mode = 'yolo';
    const p = { id: 'p1', running: true, output: '' };
    agent.procs = { list: () => [], get: () => p, start: async () => p, stop: () => { setTimeout(() => { p.running = false; }, 5600); return true; } };
    await discipline.lookAtDevApp(agent, undefined, { browser: { available: () => true }, readyMs: 1 });
    assert.equal(p.running, false);
  } finally { agent.procs = real; agent.dispose({ save: false }); }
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

// A PNG the way the browser writes one (8-bit RGBA, filter 0 rows), for the screenshot measurements.
function png(width, height, pixel) {
  const zlib = require('node:zlib');
  const rows = [];
  for (let y = 0; y < height; y++) { const row = Buffer.alloc(1 + width * 4); for (let x = 0; x < width; x++) row.set(pixel(x, y), 1 + x * 4); rows.push(row); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test('design: the screenshot is measured (flat colour, a dark scene) and turned into findings', () => {
  const black = discipline.screenStats(png(60, 40, () => [4, 4, 6, 255]));
  assert.ok(black.flat > 0.97 && black.brightness < 10);
  const scene = discipline.screenStats(png(60, 40, (x, y) => [(x * 4) % 256, (y * 6) % 256, ((x + y) * 3) % 256, 255]));
  assert.ok(scene.flat < 0.5 && scene.colors > 12);
  assert.equal(discipline.screenStats(Buffer.from('not a png')), null);

  assert.match(discipline.designFindings({ issues: [], canvasPage: true }, black).map((i) => i.text).join(), /one flat colour/);
  const dark = discipline.designFindings({ issues: [], canvasPage: true }, { brightness: 15, flat: 0.6, colors: 40 });
  assert.equal(dark[0].severe, true);
  assert.match(dark[0].text, /very dark[\s\S]*lighting/);
  assert.deepEqual(discipline.designFindings({ issues: [], canvasPage: false }, { brightness: 15, flat: 0.6, colors: 40 }), [], 'a dark theme on a normal page is a choice, not a fault');
  assert.deepEqual(discipline.designFindings({ issues: [], canvasPage: false }, { brightness: 250, flat: 0.99, colors: 6 }), [], 'a clean page with white space is not "flat"');
});

test('real browser: a cheap page gets measured design problems; a finished one gets none', { timeout: 120_000 }, async (t) => {
  const browser = require('../src/main/browser');
  if (!browser.available()) { t.skip('no browser on this machine'); return; }
  const cheap = session(), good = session(), game = session();
  try {
    fs.writeFileSync(path.join(cheap.dir, 'index.html'), `<!doctype html><title>Shop</title>
<h1>My Shop</h1><p style="color:#c8c8c8">Welcome to the best shop with the best products for everyone who likes products.</p>
<p style="color:#d0d0d0">Free shipping</p><p style="color:#cfcfcf">Call us any time</p>
<img src="missing.png" width="80" height="80"><button>🛒</button>`);
    fs.writeFileSync(path.join(good.dir, 'index.html'), `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Shop</title>
<style>body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#0f172a;background:#fff;line-height:1.6}
main{max-width:65ch;margin:0 auto;padding:48px 24px}h1{font-size:40px;margin:0 0 16px}p{font-size:18px;color:#334155}
button{font:inherit;padding:12px 20px;border:0;border-radius:10px;background:#1d4ed8;color:#fff}</style></head>
<body><main><h1>My Shop</h1><p>Welcome to the best shop with the best products.</p><button>Add to cart</button></main></body></html>`);
    fs.writeFileSync(path.join(game.dir, 'index.html'), `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Chess</title>
<style>html,body{margin:0;height:100%;background:#000}canvas{display:block;width:100vw;height:100vh}</style><canvas></canvas>
<script>const c=document.querySelector('canvas');c.width=innerWidth;c.height=innerHeight;const g=c.getContext('2d');g.fillStyle='#050506';g.fillRect(0,0,c.width,c.height);</script>`);

    const bad = await discipline.lookAtStaticSite(cheap.agent, undefined, { settleMs: 200 });
    const text = bad.design.map((d) => d.text).join('\n');
    assert.match(text, /no styling at all/);
    assert.match(text, /hard to read \(contrast below 4\.5:1\)/);
    assert.match(text, /image\(s\) are broken/);
    assert.match(text, /emoji as the icon/);
    assert.match(text, /on a phone \(375px\): no <meta name="viewport">/);
    assert.ok(bad.issue, 'there is a problem to fix (here the broken image\'s 404 comes first; the game page below shows a design problem alone)');
    const msg = discipline.selfCheckMessage(bad, 'build a shop page', true);
    assert.match(msg, /Design problems DROPs measured[\s\S]*\[must fix\] the page has no styling/);

    const fine = await discipline.lookAtStaticSite(good.agent, undefined, { settleMs: 200 });
    assert.deepEqual(fine.design, [], `a finished page is not flagged: ${JSON.stringify(fine.design)}`);
    assert.equal(fine.issue, null);

    const dark = await discipline.lookAtStaticSite(game.agent, undefined, { settleMs: 200 });
    assert.match(dark.design.map((d) => d.text).join('\n'), /one flat colour|very dark/);
    assert.match(dark.issue, /^design: /, 'a severe design problem alone is a problem to fix, not a note');
  } finally {
    for (const x of [cheap, good, game]) x.agent.dispose({ save: false });
    await browser.closeAll();
  }
});

test('last check: comes with the ticked plan, before the final answer is written', () => {
  const { earlyLastCheck, lastCheck } = require('../src/main/agent-completion');
  const session = { data: { mode: 'yolo', requirements: [], verificationChecks: [{ display: 'npm run test', failure: null, checkedAt: 5 }] }, emit: () => {} };
  const turn = (s = {}) => ({ text: 'every name must work', s, run: { edited: true, verifiedAfterEdit: true, lastVerify: 'pass', startedAt: 1, editedFiles: new Set(['src/a.js']) } });
  const plan = (...status) => [{ name: 'todo_write', input: { todos: status.map((x) => ({ content: x, status: x })) } }];
  assert.equal(earlyLastCheck(session, turn(), plan('completed', 'in_progress')), null, 'still working');
  assert.equal(earlyLastCheck(session, turn(), [{ name: 'shell', input: {} }]), null);
  assert.equal(earlyLastCheck(session, turn({ autoVerify: false }), plan('completed')), null, 'checks are switched off');
  const t = turn();
  assert.match(earlyLastCheck(session, t, plan('completed', 'completed')) || '', /DROPs last check/);
  assert.equal(lastCheck(session, t), null, 'not a second time after the answer');
});

test('last check: "same results" is measured against the old code, also in a project without tests', () => {
  const { lastCheck } = require('../src/main/agent-completion');
  const session = (checks = [{ display: 'node bench.js', failure: null, checkedAt: 5 }]) => ({ data: { requirements: [], verificationChecks: checks }, emit: () => {} });
  const turn = (text) => ({ text, run: { edited: true, verifiedAfterEdit: true, lastVerify: 'pass', startedAt: 1, editedFiles: new Set(['search.js']) } });
  for (const text of ['search.js takes 20 seconds. Make it fast, same results.', 'eta fast koro, result jeno ager moto thake']) {
    const note = lastCheck(session(), turn(text)) || '';
    assert.match(note, /the code from before your change/, text);
    assert.match(note, /the same item twice/, 'the inputs where a fast version differs');
    assert.doesNotMatch(note, /The tests pass/, 'there were none');
  }
  assert.equal(lastCheck(session(), turn('Every link must work')), null, 'any other rule still wants real tests first');
  const tested = session([{ display: 'npm test', failure: null, checkedAt: 5, tests: 3 }]);
  assert.match(lastCheck(tested, turn('Add slug(title): lower case, words joined by -, nothing else kept. With a test.')) || '', /quotes and symbols/);
});

test('last check: once per run, after passing tests, for a rule that covers more than the tests', () => {
  const { lastCheck } = require('../src/main/agent-completion');
  const notices = [];
  const session = { data: { requirements: [], verificationChecks: [{ display: 'npm run test', failure: null, checkedAt: 5 }] }, emit: (type, p) => notices.push(p.message) };
  const turn = (text, over = {}) => ({ text, run: { edited: true, verifiedAfterEdit: true, lastVerify: 'pass', startedAt: 1, editedFiles: new Set(['src/a.js', 'tests/a.test.js']), ...over } });
  const t = turn('Whatever the list shows must work as a target');
  assert.match(lastCheck(session, t), /^\[DROPs last check\][\s\S]*tmp-check\.js/);
  assert.equal(lastCheck(session, t), null, 'once');
  assert.equal(notices.length, 1);
  assert.ok(lastCheck(session, turn('jekono naam dile jeno kaj kore')));
  for (const rule of ['names are unique without regard to case', 'a case-insensitive search', 'compare them ignoring upper case'])
    assert.match(lastCheck(session, turn(rule)) || '', /letters outside English/, rule);
  assert.equal(lastCheck(session, turn('make the button blue')), null, 'no covering rule');
  // Situations a normal test never meets: together, cut off in the middle, past a number.
  const together = lastCheck(session, turn('Notes disappear when two people save at the same time.')) || '';
  assert.match(together, /2 real processes/);
  assert.doesNotMatch(together, /letters outside English|goes past each number/, 'only what the request is about');
  assert.match(lastCheck(session, turn('The list is empty after the program crashed while saving.')) || '', /leave half of it in the file/);
  for (const text of ['Refactor the date helpers.', 'Add a currency option, and the old callers must not notice.', 'Split it into files without changing the behaviour.', 'ager moto kaj korbe, shudhu code guchao']) {
    assert.match(lastCheck(session, turn(text)) || '', /the code from before your change/, text);
  }
  assert.equal(lastCheck(session, turn('Add a page for old orders')), null, 'an old order is no old caller');
  assert.match(lastCheck(session, turn('The list page gets slower every day.')) || '', /40,000 items/);
  assert.match(lastCheck(session, turn(`Build a small tool. ${'It has a command with its own output. '.repeat(30)}`)) || '', /from its first sentence to its last/);
  assert.doesNotMatch(lastCheck(session, turn('Every name must work')) || '', /from its first sentence/);
  const past = lastCheck(session, turn('Lock the account after 5 wrong passwords, for every user.')) || '';
  assert.match(past, /goes past each number/);
  assert.match(past, /letters outside English/, 'and the covering rule as before');
  assert.equal(lastCheck(session, turn('every link must work', { verifiedAfterEdit: false })), null, 'tests first');
  assert.equal(lastCheck(session, turn('every link must work', { startedAt: 9 })), null, 'tests from an earlier run');
  assert.equal(lastCheck({ ...session, data: { verificationChecks: [{ display: 'npm run build', checkedAt: 5 }] } }, turn('every link must work')), null, 'a build is not a test');
  assert.equal(lastCheck(session, turn('every heading bold', { editedFiles: new Set(['a.css', 'tests/a.test.js']) })), null, 'no code changed');
  const big = lastCheck(session, turn('every item works', {
    editedFiles: new Set(['src/a.js', 'src/b.js', 'src/c.js', 'src/d.js', 'src/e.js', 'src/f.js', 'tests/a.test.js']),
  }));
  assert.match(big, /\+1 more/);
  assert.match(big, /at most 8 representative inputs/);
  assert.match(big, /15-second total cap/);
  assert.match(big, /only tests\/a\.test\.js/);
});

test('an error on a site that was only looked at is not our unfinished work', () => {
  const { pageProblem } = require('../src/main/agent-tool-exec');
  const seen = (url, edited = false) => pageProblem({ uiIssue: 'console error on /', url }, { edited });
  assert.equal(seen('https://example.com/page'), null);
  for (const url of ['http://localhost:3000/', 'http://127.0.0.1:8080/x', 'http://shop.localhost/', 'http://[::1]:5173/', undefined]) assert.equal(seen(url), 'console error on /', String(url));
  assert.equal(seen('https://my-shop.example.com/', true), 'console error on /', 'after a change it may be the deployed result');
  assert.equal(pageProblem('text', {}), null);
});

test('F4: design review compares against a reference good example when present and includes craft criteria', () => {
  const { findDesignReferenceImage, designReviewPrompt } = require('../src/main/harness-discipline');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-f4-ref-'));
  try {
    assert.equal(findDesignReferenceImage(tmp), null);
    assert.match(designReviewPrompt('Build a pricing page', false), /high-craft production web app/);
    fs.mkdirSync(path.join(tmp, '.drops'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.drops', 'design-reference.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const ref = findDesignReferenceImage(tmp);
    assert.equal(ref?.type, 'image');
    assert.equal(ref?.source?.media_type, 'image/png');
    assert.match(designReviewPrompt('Build a pricing page', true), /Image 2 is the reference good example/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the plan rule holds for old plans, commands, workers and edits sent together', () => {
  const { agent, data } = session();
  try {
    const run = (more) => ({ planRequired: true, goesOn: false, startedAt: Date.now() + 1000, edited: false, steps: 1, ...more });
    data.todos = [{ id: 't1', content: 'Fix the login bug', status: 'pending' }];
    assert.match(discipline.planGate(agent, run(), 'write_file'), /plan first/i, 'an unfinished plan of another request does not count');
    assert.equal(discipline.planGate(agent, run({ goesOn: true }), 'write_file'), null, 'going on with that plan does');
    assert.equal(discipline.goesOn('continue with the remaining pages'), true);
    assert.equal(discipline.goesOn('Build a chess app with a board, a clock and a settings page'), false);
    data.todos = [];
    for (const command of ['Set-Content chess.js "x"', 'cat > app/chess.js <<EOF', 'echo x >> notes.md', 'node -e "fs.writeFileSync(\'a.js\', 1)"', 'New-Item -ItemType File a.js']) {
      assert.match(discipline.planGate(agent, run(), 'shell', { command }) || '', /plan first/i, command);
    }
    for (const command of ['npm test 2>&1', 'node -e "[1].map(x=>x.a)"', 'node a.js > $null', 'git status', 'ls 2>/dev/null', 'if (1 -gt 0) { 1 }', 'node -v 2> $null']) {
      assert.equal(discipline.planGate(agent, run(), 'shell', { command }), null, command);
    }
    assert.match(discipline.planGate(agent, run(), 'task', { mode: 'edit' }), /plan first/i);
    assert.equal(discipline.planGate(agent, run(), 'task', { mode: 'research' }), null);
    const together = run();
    assert.ok(discipline.planGate(agent, together, 'write_file'));
    assert.ok(discipline.planGate(agent, together, 'write_file'), 'the second edit of the same step is refused too');
    together.steps = 2;
    assert.equal(discipline.planGate(agent, together, 'write_file'), null, 'an agent that insists still gets to work');
  } finally { agent.dispose({ save: false }); }
});

test('calls that all fail are stopped even when every one is different', () => {
  const { LoopGuard } = require('../src/main/guards');
  const g = new LoopGuard(3);
  for (let i = 0; i < 10; i++) { assert.equal(g.check('read_file', { path: `ghost${i}.js` }), null); g.record('read_file', { path: `ghost${i}.js` }, false, 'not found'); }
  assert.match(g.check('read_file', { path: 'ghost10.js' }), /Stop guessing/);
  assert.equal(g.check('list_dir', { path: '.' }), null, 'looking around is allowed');
  g.record('list_dir', { path: '.' }, true);
  assert.equal(g.check('read_file', { path: 'real.js' }), null, 'one success and it goes on');
});

test('the last plan step is ticked by DROPs when it is a check that has just passed, and only then', () => {
  const tick = (last, { run = {}, uses = [{ name: 'shell', input: { command: 'npm test' } }], first = 'completed', status = 'in_progress' } = {}) => {
    const session = { data: { todos: [{ id: 'a', content: 'Write src/a.js', status: first }, { id: 'b', content: last, status }] }, updateTodos(t) { this.data.todos = t; } };
    const note = discipline.tickPassedCheck(session, { edited: true, verifiedAfterEdit: true, lastVerify: 'pass', editedFiles: new Set(['src/a.js', 'test/a.test.js']), ...run }, uses);
    assert.equal(!!note, session.data.todos[1].status === 'completed', last);
    return !!note;
  };
  for (const yes of ['Verify edge cases', 'Run the tests', 'Add and run tests for ordering', 'Write tests']) assert.ok(tick(yes), yes);
  for (const no of ['Update README', 'Fix the parser and test it', 'Verify flows in the browser', 'Check the page on mobile', 'Run migration and update docs']) assert.ok(!tick(no), no);
  assert.ok(!tick('Run the tests', { run: { lastVerify: 'fail' } }));
  assert.ok(!tick('Run the tests', { run: { verifiedAfterEdit: false } }), 'edited after the check');
  assert.ok(!tick('Run the tests', { first: 'in_progress' }), 'another step is open');
  assert.ok(!tick('Run the tests', { status: 'blocked' }));
  assert.ok(!tick('Add tests', { run: { editedFiles: new Set(['src/a.js']) } }), 'no test was written');
  assert.ok(!tick('Run the tests', { uses: [{ name: 'read_file', input: {} }] }));
  assert.ok(!tick('Verify the server by hand', { uses: [{ name: 'shell', input: { command: 'netstat -ano | findstr :3456' } }] }), 'a command that only looks');
});

test('a plan that names the step before by its number is understood', () => {
  const { repairTaskIds, plannedTodos } = require('../src/main/agent-evidence');
  const plan = [{ content: 'A', status: 'in_progress', acceptance: 'x' }, { content: 'B', status: 'pending', dependsOn: ['1'] }];
  repairTaskIds(plan);
  assert.deepEqual(plan[1].dependsOn, ['step-1']);
  assert.ok(plannedTodos(plan));
});

test('a plan step that names the data file of the program is not "never changed"', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-data-step-'));
  try {
    fs.writeFileSync(path.join(root, 'tally.js'), "require('fs').writeFileSync('tally.json', '[]');\n");
    const step = (content) => [{ id: 'a', content, status: 'in_progress' }], run = { editedFiles: new Set(['tally.js']) };
    const said = (content) => { const r = /** @type {any} */ ({ ...run }); discipline.notePlan(r, [], step(content)); r.work = (r.work || 0) + 1; discipline.notePlan(r, [], step(content).map((t) => ({ ...t, status: 'completed' }))); return discipline.planProblems(r, root).unbacked.length; };
    assert.equal(said('Make add store the expense in tally.json'), 0);
    assert.equal(said('Add the limits to limits.json'), 1, 'a file nothing mentions was to be edited');
    assert.equal(said('Add the export to report.js'), 1, 'code is edited, not written by the program');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// 28 December 2026: DROPs asked for tmp-check.js, removed it after its good run, and then twice sent the agent back because
// "tmp-check.js was never changed"; finished work was called unfinished.
test('a throwaway script that was written, run and removed counts as written in the plan', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { trackEdit } = require('../src/main/agent-tool-exec');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-own-script-'));
  try {
    const run = /** @type {any} */ ({ editedFiles: new Set(['db.js']), createdFiles: new Set(), diagErrors: new Map(), work: 0 });
    const step = (status) => [{ id: 'p', content: 'Write a probe tmp-check.js', status }], session = { data: { projectDir: root, verificationChecks: [] } };
    discipline.notePlan(run, [], step('in_progress')); run.work++;
    discipline.notePlan(run, [], step('completed'));
    assert.equal(discipline.planProblems(run, root).unbacked.length, 1, 'not written yet');
    trackEdit(session, { u: { name: 'delete_file', input: { path: 'tmp-check.js' } }, run }, { madeHere: true }, ['tmp-check.js'], false, '');
    assert.deepEqual(discipline.planProblems(run, root).unbacked, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a library in a plan step is no file that was forgotten; a file of that name is', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-lib-'));
  try {
    const run = (content) => ({ work: 3, editedFiles: new Set(['index.html']), plan: { startWork: 0, steps: new Map([['a', { content, status: 'completed' }]]) } });
    for (const step of ['Build 3D driving game (Three.js, single page)', 'Create the page with Vue.js and Chart.js']) assert.deepEqual(discipline.planProblems(run(step), dir).unbacked, [], step);
    assert.equal(discipline.planProblems(run('Update cart.js with the total'), dir).unbacked.length, 1, 'an ordinary file name still counts');
    fs.writeFileSync(path.join(dir, 'chart.js'), '');
    assert.equal(discipline.planProblems(run('Update chart.js with the new colours'), dir).unbacked.length, 1, 'the project has a chart.js of its own');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a fault that came with the page is gone when the changed page comes without it; one of a click is not', async () => {
  const { trackBrowser } = require('../src/main/agent-tool-exec');
  const { agent } = session();
  agent.emitFrame = async () => {};
  try {
    const url = 'http://localhost:8137/', run = { edited: true, editedFiles: new Set(['index.html']), diagErrors: new Map(), cross: { gen: 1 } };
    const step = (action, uiIssue = null, at = url) => trackBrowser(agent, { u: { name: 'browser', input: { action, url: at } }, run, ctx: {} }, { uiIssue, url: at }, false, 'URL');
    await step('open', 'console error on /: a script was refused');
    await step('reload');
    assert.ok(run.uiIssue, 'nothing was changed: it may come back');
    run.cross.gen++;
    await step('open', null, `${url}other.html`);
    assert.ok(run.uiIssue, 'another page proves nothing');
    await step('open', null, `${url}?fresh=1`);
    assert.equal(run.uiIssue, null);
    await step('click', 'console error on /: total is not defined');
    run.cross.gen++;
    await step('reload');
    assert.ok(run.uiIssue, 'only the click shows whether the click works');
  } finally { agent.dispose({ save: false }); }
});
