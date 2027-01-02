// Checks that sent a small model back for nothing while it built a shop page (21 minutes, half of them wasted).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const browser = require('../src/main/browser');
const providers = require('../src/main/providers');
const { AgentSession } = require('../src/main/agent');

const temp = (t, files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-sendback-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  return dir;
};

test('browser: a sticky header or an open drawer over the page is no layout problem; controls really on top of each other are', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) { t.skip('no browser on this machine'); return; }
  const button = (name, style = '') => `<button style="height:40px;width:140px;${style}">${name}</button>`;
  const pages = {
    sticky: `<header style="position:sticky;top:0;height:60px;background:#fff">${button('Cart')}</header><main style="height:3000px"><div style="padding-top:500px">${button('Buy now')}</div></main><script>scrollTo(0, 560)</script>`,
    drawer: `<header style="position:sticky;top:0;height:60px">${button('Cart')}</header><main style="height:900px">${button('Buy now')}</main><aside style="position:fixed;inset:0 auto 0 0;width:300px;background:#fff">${button('Close cart')}<p style="margin:0">Your cart</p>${button('Pay')}</aside>`,
    covered: `<header style="position:fixed;top:0;left:0;right:0;height:60px;background:#fff">${button('Menu')}</header><main>${button('Sign up')}</main>`,
    chips: `<main><div style="display:flex;overflow-x:auto;width:300px">${['All', 'Bags', 'Clothes'].map((n) => button(n, 'flex:none;width:700px')).join('')}</div></main>`,
    tooWide: `<main style="overflow:hidden">${button('Wide', 'position:absolute;left:100px;width:3000px')}</main>`,
    clash: `<main>${button('One', 'position:absolute;left:20px;top:200px')}${button('Two', 'position:absolute;left:60px;top:210px')}</main>`,
  };
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>x</title><body style="margin:0">${pages[req.url.slice(1)] || ''}`); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r()));
  t.after(() => { srv.close(); return browser.act('sendback-layout', { action: 'close' }); });
  const seen = {};
  for (const name of Object.keys(pages)) {
    const r = await browser.act('sendback-layout', { action: 'open', url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/${name}` });
    seen[name] = r.text.match(/"[^"]+" overlaps "[^"]+"|"[^"]+" extends past the right edge/)?.[0] || '';
  }
  assert.deepEqual(seen, { sticky: '', drawer: '', chips: '', tooWide: '"Wide" extends past the right edge', covered: '"Menu" overlaps "Sign up"', clash: '"One" overlaps "Two"' });
});

/** Runs scripted model steps in Full Auto; returns what DROPs sent back to the model. */
async function play(t, dir, steps, settings = {}, request = 'make the button count clicks') {
  const orig = providers.callModel;
  let i = 0;
  providers.callModel = async () => {
    const s = steps[Math.min(i++, steps.length - 1)];
    if (s instanceof Error) throw s;
    return { content: typeof s === 'string' ? [{ type: 'text', text: s }] : [{ type: 'tool_use', id: `t${i}`, ...s }], model: 'fake', stop_reason: typeof s === 'string' ? 'end_turn' : 'tool_use', usage: {} };
  };
  const data = { id: `sendback-${Math.random()}`, title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({ completionAudit: false, crossModelGate: false, designReview: false, evidenceCheck: false, pagePictures: false, ...settings }), getApiKey: () => 'x', getGeminiKey: () => null });
  t.after(() => { providers.callModel = orig; agent.dispose(); });
  await agent.send(request, { model: 'ollama:gemma4:4b', effort: 'low', mode: 'yolo' });
  return data.messages.filter((m) => m.role === 'user' && Array.isArray(m.content)).flatMap((m) => m.content).filter((b) => b.type === 'text' && /\[DROPs/.test(b.text)).map((b) => b.text);
}
const PAGE = '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Counter</title></head><body style="font:18px sans-serif;margin:60px"><h1>Counter</h1><p>Press the button to count.</p><button id="b" style="padding:12px 24px;font-size:18px">Count</button><p id="n">0</p><script src="app.js"></script></body></html>';
const edit = { name: 'write_file', input: { path: 'app.js', content: "let n = 0;\ndocument.getElementById('b').onclick = () => { document.getElementById('n').textContent = String(++n); };\n" } };

test('a plain site that was used in the browser after the last change needs no invented test script', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) { t.skip('no browser on this machine'); return; }
  const dir = temp(t, { 'index.html': PAGE, 'app.js': '' });
  const { serveStatic } = require('../src/main/harness-discipline');
  const srv = await serveStatic(dir);
  t.after(() => srv.close());
  const open = { name: 'browser', input: { action: 'open', url: `${srv.url}/index.html` } }, click = { name: 'browser', input: { action: 'click', target: '#b' } };
  const asked = (list) => list.some((m) => /verification guard\] You changed/.test(m));
  assert.equal(asked(await play(t, dir, [{ name: 'read_file', input: { path: 'app.js' } }, edit, open, click, 'The button counts now.'])), false);
  const unused = await play(t, dir, [{ name: 'read_file', input: { path: 'app.js' } }, edit, open, 'The button counts now.']);
  assert.equal(asked(unused), true, 'only looking at it does not show that the button works');
  assert.match(unused[0], /final answer about the whole task/, 'a model sent back is told its next reply replaces this one');
});

test('syntax checks are not tests, alone or chained; a real test next to one still counts', () => {
  const { isVerificationCommand: real } = require('../src/main/guards');
  const edited = ['index.html', 'app.js'];
  for (const c of ['node --check index.html', 'node --check app.js; node --check index.html', 'node --check app.js && node --check index.html']) assert.equal(real(c, [], edited), false, c);
  for (const c of ['node --check app.js && npm test', 'node --check app.js; node app.js', 'python -c "assert 1"']) assert.equal(real(c, [], edited), true, c);
});

test('a reviewer that failed is not asked again; the next one is', async (t) => {
  const { verifyCompletion } = require('../src/main/agent-completion');
  let stopped = false;
  const calls = async (slow) => {
    const asked = [];
    if (slow === 'silent') t.mock.timers.enable({ apis: ['setTimeout'] });
    const agent = new AgentSession({ id: 'gate', title: 'x', projectDir: temp(t, {}), messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, mode: 'yolo', usage: {} },
      { send: () => {}, save: () => {}, getSettings: () => ({}), getApiKey: () => 'x', getGeminiKey: () => 'x' });
    t.after(() => agent.dispose({ save: false }));
    agent.auditCompletion = async (_task, _answer, model, signal) => { asked.push(model);
      if (slow === 'silent') {
        if (asked.length === 2) return { done: true, remaining: [] };
        setImmediate(() => t.mock.timers.tick(20_000));
        return new Promise((resolve) => { signal.addEventListener('abort', () => { stopped = true; resolve(null); }); });
      }
      agent.auditError = slow === 'down' && asked.length === 1 ? 'overloaded' : ''; return null; };
    const run = { edited: true, editedFiles: new Set(['a.py', 'b.py', 'c.py']), createdFiles: new Set(), verifiedAfterEdit: true, lastVerify: null, toolCalls: 9, nudges: 0, audits: 0, verify: [], diagErrors: new Map(), steps: 9, cross: null, ranBehaviorCheck: true };
    try { await verifyCompletion(agent, { s: { crossModelGate: true, completionAudit: true, hasAnthropic: true, hasGemini: true, crossFileGuard: false }, run, signal: new AbortController().signal, opts: { model: 'claude-opus-5-5' }, text: 'x', turn: { files: {} } }, { role: 'assistant', content: [{ type: 'text', text: 'All three files are changed.' }] }); } finally { t.mock.timers.reset(); }
    return asked;
  };
  const unreadable = await calls('');
  assert.deepEqual(unreadable, [unreadable[0], unreadable[0]], 'an unreadable answer is asked for once more');
  for (const how of ['silent', 'down']) {
    const [a, b, ...more] = await calls(how);
    assert.ok(a && b && a !== b && !more.length, `${how}: ${a}, ${b}`);
    assert.ok(!(await calls('')).includes(a), 'and it rests for the next check');
  }
  assert.equal(stopped, true, 'the silent one is stopped once another has answered');
});

test('a file another program holds for a second is still written, and a lasting lock is reported without leftovers', async (t) => {
  const fsp = require('node:fs/promises');
  const tools = require('../src/main/tools');
  const dir = temp(t, { 'a.txt': 'old' });
  const rename = fsp.rename;
  let until = Date.now() + 700;
  t.mock.method(fsp, 'rename', async (from, to) => {
    if (Date.now() < until) throw Object.assign(new Error('EPERM: held'), { code: 'EPERM' });
    return rename(from, to);
  });
  await tools.safeWriteFile(dir, 'a.txt', 'new');
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'new');
  until = Infinity;
  await assert.rejects(tools.safeWriteFile(dir, 'a.txt', 'never'), /EPERM/);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'new');
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
});

/** A run in which the user types `said` while it works. Returns what the reviewer read and the session. */
async function steered(t, said, task = 'Add a function slugify(text) to text.js') {
  const orig = providers.callModel;
  const dir = temp(t, { 'text.js': '' });
  let step = 0, review = '';
  const data = { id: `steered-${Math.random()}`, title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({ completionAudit: true, crossModelGate: false, designReview: false, evidenceCheck: false, pagePictures: false, planFirst: false }), getApiKey: () => 'x', getGeminiKey: () => null });
  t.after(() => { providers.callModel = orig; agent.dispose(); });
  const call = (name, input) => ({ content: [{ type: 'tool_use', id: `s${step}`, name, input }], model: 'fake', stop_reason: 'tool_use', usage: {} });
  providers.callModel = async ({ system, messages }) => {
    if (String(system).includes('strict, fair reviewer')) {
      review ||= messages[0].content[0].text;
      return { content: [{ type: 'text', text: '{"done": true, "remaining": []}' }], model: 'fake', usage: {} };
    }
    step++;
    if (step === 1) { for (const s of said) agent.steer(s); return call('read_file', { path: 'text.js' }); }
    if (step === 2) return call('write_file', { path: 'text.js', content: 'module.exports = {};\n' });
    if (step <= 7) return call('shell', { command: `node -e "require('./text.js');console.log(${step})"`, description: 'run it' });
    return { content: [{ type: 'text', text: 'Done.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
  };
  await agent.send(task, { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  return { review, data, agent };
}

test('the reviewer reads what the user said while the agent worked, in order, and that it replaces the task', async (t) => {
  const { review, data } = await steered(t, ['na, function er naam makeSlug hobe', 'also keep Bangla letters', 'ok', 'forget the Bangla letters']);
  assert.match(review, /# Task given to the coding agent\nAdd a function slugify/);
  assert.match(review, /1\. na, function er naam makeSlug hobe\n2\. also keep Bangla letters\n3\. forget the Bangla letters\nA later message replaces/);
  const { executionLedgerSections } = require('../src/main/agent-evidence');
  assert.match(executionLedgerSections(data)['latest user goal'], /makeSlug.*forget the Bangla/s, 'a summary of the chat keeps it too');
});

test('a very long task does not push the correction out of the review, and the next request starts clean', async (t) => {
  const { review, data, agent } = await steered(t, ['na, naam makeSlug hobe'], `Add slugify. ${'Long details. '.repeat(4000)}`);
  assert.match(review, /1\. na, naam makeSlug hobe/);
  assert.match(review, /Reply with JSON only/);
  await agent.send('now write a short readme', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  assert.equal(data.lastUserGoal.later, undefined);
});

test('a short prompt keeps the correction when the goal has to be cut', () => {
  const { goalText } = require('../src/main/user-goal');
  const text = goalText({ lastUserGoal: { text: 'x'.repeat(500), later: ['make it blue'] } }, 300);
  assert.ok(text.length <= 300 && text.endsWith('make it blue)'), text);
  assert.equal(goalText({ lastUserGoal: { text: 'build a shop' } }, 300), 'build a shop');
  assert.equal(goalText({}), '');
});

test('a bug shown by a script, fixed, checked and cleaned up in a project without tests is not sent back', { timeout: 90_000 }, async (t) => {
  const dir = temp(t, { 'package.json': '{"name":"x","scripts":{"test":"node --test"}}', 'counter.js': 'let n = 0;\nmodule.exports = { take: () => --n, left: () => n };\n' });
  const code = { name: 'read_file', input: { path: 'counter.js' } };
  const script = { name: 'write_file', input: { path: 'verify-counter.js', content: "const c = require('./counter');\nlet threw = false;\ntry { c.take(); } catch { threw = true; }\nif (!threw || c.left() < 0) { console.log('FAIL: went to ' + c.left()); process.exit(1); }\nconsole.log('ok');\n" } };
  const fix = { name: 'edit_file', input: { path: 'counter.js', old_string: 'take: () => --n', new_string: "take: () => { if (n < 1) throw new Error('empty'); return --n; }" } };
  const code2 = process.platform === 'win32' ? '$LASTEXITCODE' : '$?';
  const sent = await play(t, dir, [code, script, { name: 'shell', input: { command: 'node verify-counter.js' } }, fix,
    { name: 'shell', input: { command: `node verify-counter.js; echo "verify exit: ${code2}"; npm run test; echo "test exit: ${code2}"` } },
    { name: 'delete_file', input: { path: 'verify-counter.js' } }, 'Fixed in `counter.js`: `take` now throws when nothing is left.']);
  assert.deepEqual(sent.filter((x) => /verification guard/i.test(x)), []);
  assert.ok(!fs.existsSync(path.join(dir, 'verify-counter.js')));
});

test('a reported bug that was shown and checked with own scripts, removed by a command, needs no second check', { timeout: 90_000 }, async (t) => {
  const dir = temp(t, { 'package.json': '{"name":"x","scripts":{"test":"node --test"}}', 'add.js': 'module.exports = (a, b) => a - b;\n', 'add.test.js': "const test = require('node:test');\ntest('zero', () => { if (require('./add')(0, 0) !== 0) throw new Error('no'); });\n" });
  const script = (name) => ({ name: 'write_file', input: { path: name, content: "if (require('./add')(2, 3) !== 5) { console.log('FAIL'); process.exit(1); }\nconsole.log('ok');\n" } });
  const run = (command) => ({ name: 'shell', input: { command } });
  const sent = await play(t, dir, [{ name: 'read_file', input: { path: 'add.js' } }, script('repro.js'), run('node repro.js'),
    { name: 'edit_file', input: { path: 'add.js', old_string: 'a - b', new_string: 'a + b' } }, run('node repro.js; npm run test'),
    script('repro2.js'), run('node repro2.js'), run(process.platform === 'win32' ? 'Remove-Item repro.js, repro2.js' : 'rm repro.js repro2.js'),
    'Fixed: `add.js` subtracted instead of adding.'], {}, 'add(2, 3) gives the wrong result, it is broken. Fix it.');
  assert.deepEqual(sent.filter((x) => /verification guard|behavior check/i.test(x)), []);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => /repro/.test(f)), []);
});

test('a check script that was wrong twice asks for no regression test; code that was wrong twice does', { timeout: 90_000 }, async (t) => {
  const run = (command) => ({ name: 'shell', input: { command } });
  const check = (n) => ({ name: 'write_file', input: { path: 'verify.js', content: `if (require('./add')(2, 3) !== ${n}) throw new Error('not ${n}');\nconsole.log('ok');\n` } });
  const code = (op) => ({ name: 'write_file', input: { path: 'add.js', content: `module.exports = (a, b) => a ${op} b;\n` } });
  const files = { 'package.json': '{"name":"x"}', 'add.js': '' };
  const own = await play(t, temp(t, files), [{ name: 'read_file', input: { path: 'add.js' } }, code('+'), check(6), run('node verify.js'), check(7), run('node verify.js'), check(5), run('node verify.js'), 'Done.'], {}, 'write add.js, a function that adds two numbers');
  assert.deepEqual(own.filter((x) => /regression test/i.test(x)), []);
  const real = await play(t, temp(t, files), [{ name: 'read_file', input: { path: 'add.js' } }, code('-'), check(5), run('node verify.js'), code('*'), run('node verify.js'), code('+'), run('node verify.js'), 'Done.'], {}, 'write add.js, a function that adds two numbers');
  assert.ok(real.some((x) => /Add a regression test/.test(x)), JSON.stringify(real));
});

test('a plan update sent alone is answered with how to save the step; the last one and one next to other calls are not', async (t) => {
  const dir = temp(t, { 'a.txt': 'x' }), agent = new AgentSession({ id: `plan-${Math.random()}`, projectDir: dir, messages: [], todos: [], toolMeta: {}, usage: {} }, { send: () => {}, save: () => {}, getSettings: () => ({}) });
  t.after(() => agent.dispose());
  let n = 0; agent.runOne = async (u) => ({ type: 'tool_result', tool_use_id: u.id, content: 'Plan updated.' });
  const plan = (status) => ({ id: `p${++n}`, name: 'todo_write', input: { todos: [{ content: 'Fix it', status }] } });
  const say = async (...uses) => (await agent.runTools(uses, { signal: new AbortController().signal }, { model: 'fake' }, {}))[0].content;
  assert.match(await say(plan('in_progress')), /same message as the next edit/);
  assert.equal(await say(plan('completed')), 'Plan updated.');
  assert.equal(await say(plan('in_progress'), { id: 'r1', name: 'read_file', input: { path: 'a.txt' } }), 'Plan updated.');
});

test('a long task survives several short server faults; a server that stays away still ends it', { timeout: 60_000 }, async (t) => {
  const gone = () => Object.assign(new Error('Provider timed out (inter-chunk after 45s).'), { status: 408, code: 'ESTREAMSTALL', partialStream: true });
  const read = { name: 'read_file', input: { path: 'a.txt' } }, list = { name: 'list_dir', input: { path: '.' } };
  const errors = [];
  const run = async (steps) => {
    const dir = temp(t, { 'a.txt': 'hello' }), orig = AgentSession.prototype.emit;
    AgentSession.prototype.emit = function (type, p) { if (type === 'error') errors.push(p.message); return orig.call(this, type, p); };
    try { return await play(t, dir, steps, {}, 'what does a.txt say?'); } finally { AgentSession.prototype.emit = orig; }
  };
  await run([gone(), read, gone(), list, gone(), read, gone(), list, gone(), 'It says hello.']);
  assert.deepEqual(errors, [], 'five faults, each followed by an answer');
  await run([gone()]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /timed out/);
});

test('the same failed check is sent back twice, not for ever, and the result still says that it failed', { timeout: 90_000 }, async (t) => {
  const dir = temp(t, { 'package.json': '{"name":"x","scripts":{"test":"node missing.js"}}', 'a.js': 'module.exports = 1;\n' });
  const statuses = [], orig = AgentSession.prototype.emit;
  AgentSession.prototype.emit = function (type, p) { if (this.data.verificationChecks?.some((c) => c.failure)) statuses.push(type); return orig.call(this, type, p); };
  t.after(() => { AgentSession.prototype.emit = orig; });
  const say = (n) => `I changed a.js to 2 (summary ${n}).`;
  const notes = await play(t, dir, [
    { name: 'read_file', input: { path: 'a.js' } }, { name: 'write_file', input: { path: 'a.js', content: 'module.exports = 2;\n' } },
    { name: 'shell', input: { command: 'npm test' } }, say(1), say(2), say(3), say(4), say(5), say(6), say(7)], { completionAudit: false }, 'set a.js to 2');
  assert.equal(notes.filter((n) => /unresolved failures/.test(n)).length, 2, notes.join('\n---\n'));
  assert.ok(statuses.length > 0 && statuses.at(-1), 'the failure is still on record at the end');
});

test('the completion audit sees what was changed, without secrets, and not only file names', async (t) => {
  const dir = temp(t, { 'a.js': 'module.exports = 1;\n', '.env': 'TOKEN=abc\n', 'b.js': 'same\n' }), orig = providers.callModel;
  let prompt = '';
  providers.callModel = async (o) => { prompt = o.messages[0].content[0].text; return { content: [{ type: 'text', text: '{"done": true, "remaining": []}' }], usage: {} }; };
  const at = (f) => path.join(dir, f);
  const data = { id: 'audit-diff', projectDir: dir, messages: [], archive: [], turns: [{ files: { [at('a.js')]: 'module.exports = 1;\n', [at('new.js')]: null, [at('.env')]: 'x', [at('b.js')]: 'same\n' } }], todos: [], usage: {} };
  fs.writeFileSync(at('a.js'), 'module.exports = 2;\n'); fs.writeFileSync(at('new.js'), 'function remove(id) {}\n'); fs.writeFileSync(at('.env'), 'TOKEN=topsecretvalue\n');
  const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({}), getApiKey: () => '', getGeminiKey: () => '', getProviderKey: () => '' });
  t.after(() => { providers.callModel = orig; agent.dispose({ save: false }); });
  const verdict = await agent.auditCompletion('add remove', 'Done.', 'ollama:x', new AbortController().signal);
  assert.deepEqual(verdict, { done: true, remaining: [] });
  assert.match(prompt, /-module\.exports = 1;\n\+module\.exports = 2;/);
  assert.match(prompt, /### new\.js \(new\)\n\+function remove/);
  assert.doesNotMatch(prompt, /topsecretvalue/);
  assert.doesNotMatch(prompt, /### b\.js/);
});

test('a model that only says what it will do is told to start, before its language is looked at; an answer and a question stay', async (t) => {
  // 2027-01-02: "first I will watch the video" came back as "write the same again in Banglish, call no tool", and the job ended after 5 seconds with nothing done.
  const ask = 'ei page e button er count thik koro, kaj shesh na hole thamba na', write = { name: 'write_file', input: { path: 'app.js', content: 'let n = 1;\n' } };
  const sent = await play(t, temp(t, { 'app.js': 'let n = 0;\n' }), ['Ami age code ta dekhbo, tarpor plan korbo, ar porer build + verify.', write, 'Button er count ekhon thik moto kaj kore, karon n ekhon 1 theke shuru hoy.'], { autoVerify: false }, ask);
  const start = sent.find((x) => /\[DROPs start\]/.test(x)); assert.ok(start, sent.join('\n')); assert.ok(!sent.some((x) => /Write the same answer again/.test(x) && sent.indexOf(x) < sent.indexOf(start)));
  const count = async (reply, text) => (await play(t, temp(t, { 'app.js': 'let n = 0;\n' }), [reply], { autoVerify: false }, text)).filter((x) => /\[DROPs start\]/.test(x)).length;
  assert.equal(await count("I'll add the button now.", 'add a reset button'), 2, 'twice at most, then the user reads it');
  assert.equal(await count('Which page do you mean? I will change it then.', 'add a reset button'), 0);
  assert.equal(await count('A closure keeps the variables around it alive. I will give an example: count in app.js.', 'what is a closure?'), 0);
  assert.equal(await count('The reset button is there already, in index.html line 4.', 'add a reset button'), 0);
});
