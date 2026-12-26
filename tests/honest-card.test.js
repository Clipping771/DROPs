// The whole agent with a scripted model: a check that failed out of sight, or was only named, gives no "verified" card.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), os = require('node:os'), path = require('node:path');
const { AgentSession } = require('../src/main/agent');

const chunk = (delta, end = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: end }] })}\n\n`;
const END = `data: ${JSON.stringify({ id: 'x', choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\ndata: [DONE]\n\n`;
let calls = 0;
const use = (name, input) => chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `c${++calls}`, type: 'function', function: { name, arguments: JSON.stringify(input) } }] }) + chunk({}, 'tool_calls') + END;
const say = (text) => chunk({ role: 'assistant', content: text }) + chunk({}, 'stop') + END;

/** Plays the scripted answers against a real session; the last one repeats. */
async function play(t, files, request, steps) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-card-')), asked = [];
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  let i = 0;
  const server = http.createServer((req, res) => {
    const body = [];
    req.on('data', (c) => body.push(c)).on('end', () => {
      if (!req.url.endsWith('/chat/completions')) { res.writeHead(404); return res.end(); }
      const sent = JSON.parse(Buffer.concat(body).toString());
      asked.push(sent);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(sent.tools?.length ? steps[Math.min(i++, steps.length - 1)] : say('{"done":true,"remaining":[]}'));
    });
  });
  await new Promise((ready) => { server.listen(0, '127.0.0.1', () => ready(undefined)); });
  const settings = { effort: 'medium', mode: 'yolo', shellCheckpoints: false, lessons: false, skillSearch: false, mcpServers: {}, learnedContext: {},
    customProviders: [{ id: 'cp', label: 'P', baseURL: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/v1`, models: [] }] };
  const data = { id: 's', title: 't', projectDir: dir, mode: 'yolo', messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {},
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const session = new AgentSession(data, { save() {}, getSettings: () => settings, getApiKey: () => '', getGeminiKey: () => '', getProviderKey: () => 'none', getModelStats: () => ({}), recordModelOutcome() {},
    send: (_id, type, e) => { if (type === 'question' || type === 'permission') setImmediate(() => session.respond(e.reqId, 'deny', '')); } });
  t.after(() => { session.stop(); session.procs?.stopAll(); server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  await session.send(request, { model: 'cp:m', effort: 'medium', mode: 'yolo' });
  return { card: data.turns.at(-1).result, asked, text: JSON.stringify(data.messages) };
}

const BROKEN = { 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'node broken.js' } }), 'broken.js': "console.log('3 of 5 cases are wrong'); process.exit(1);\n" };
const write = use('write_file', { path: 'b.js', content: 'module.exports = 2;\n' });

test('a failing test that is hidden or only named never gives a verified card', { timeout: 60_000 }, async (t) => {
  const commands = ['echo "npm test"', 'npm test --help', ...(process.platform === 'win32'
    ? ['npm test | Out-Null; echo done', 'cmd /c "npm test & exit 0"', '$r = npm test; echo $r'] : ['npm test | cat', 'npm test || true', 'npm test; echo done'])];
  const states = await Promise.all(commands.map(async (command) => {
    const { card } = await play(t, BROKEN, 'Write b.js.', [write, use('shell', { command }), say('Done. All tests pass.')]);
    return [command, card.state];
  }));
  assert.deepEqual(states.filter(([, state]) => state === 'verified'), []);
});

test('a real passing test still gives a verified card', { timeout: 60_000 }, async (t) => {
  const { card } = await play(t, { ...BROKEN, 'broken.js': "console.log('fine');\n" }, 'Write b.js.', [write, use('shell', { command: 'npm test' }), say('b.js is written; the test passes.')]);
  assert.equal(card.state, 'verified');
});

test('a listed request that nobody worked on is asked for once, then named on the card', { timeout: 60_000 }, async (t) => {
  const fine = { ...BROKEN, 'broken.js': "console.log('fine');\n" }, request = 'Build a small site:\n- login with email\n- dark mode\n- export to PDF';
  const first = use('write_file', { path: 'login.js', content: 'exports.login = (email) => email; exports.dark = true;\n' }), check = use('shell', { command: 'npm test' });
  const { card, asked } = await play(t, fine, request, [first, check, say('The site is complete.')]);
  const sent = asked.filter((x) => JSON.stringify(x.messages.at(-1)).includes('[DROPs request check]'));
  assert.equal(sent.length, 1, 'asked once');
  assert.match(JSON.stringify(sent[0].messages.at(-1)), /export to PDF/);
  assert.equal(card.state, 'untested');
  assert.match(card.open.join(), /export to PDF/);
  const pdf = use('write_file', { path: 'export.js', content: 'exports.toPdf = () => 1;\n' });
  const good = await play(t, fine, request, [first, check, say('The site is complete.'), pdf, use('shell', { command: 'npm test' }), say('The export is in export.js; the test passes.')]);
  assert.equal(good.card.state, 'verified');
});

test('things named in passing count like a list on the card', { timeout: 60_000 }, async (t) => {
  const fine = { ...BROKEN, 'broken.js': "console.log('fine');\n" };
  const first = use('write_file', { path: 'login.js', content: 'exports.login = (email) => email; exports.dark = true;\n' });
  const { card } = await play(t, fine, 'Build a notes app with login, dark mode and export to PDF.', [first, use('shell', { command: 'npm test' }), say('The app is complete.')]);
  assert.equal(card.state, 'untested');
  assert.match(card.open.join(), /export to PDF/);
});

test('a step ticked without its own check is named; once the check has passed, the card is verified', { timeout: 60_000 }, async (t) => {
  const fine = { ...BROKEN, 'broken.js': "console.log('fine');\n", 'check.js': "require('./b.js');\n" };
  const todos = (...status) => use('todo_write', { todos: [{ content: 'Write b.js', status: status[0], acceptance: 'node check.js' }, { content: 'Tell the user', status: status[1] }] });
  const steps = [write, use('shell', { command: 'npm test' }), todos('completed', 'completed'), say('b.js is written.')];
  const ticked = await play(t, fine, 'Write b.js.', steps);
  assert.match(ticked.text, /DROPs step check[^"]*is ticked, but its check `node check.js` has not run|is ticked, but its check `node check.js` has not run/);
  assert.equal(ticked.card.state, 'untested');
  assert.match(ticked.card.open.join(), /check never ran \(node check\.js\): Write b\.js/);
  const checked = await play(t, fine, 'Write b.js.', [...steps.slice(0, 3), use('shell', { command: 'node check.js' }), say('b.js is written; node check.js passes.')]);
  assert.equal(checked.card.state, 'verified');
});

test('the history of a model follows the card: broken files or a failed page are no success, open requests are no result', () => {
  const { recordModelOutcome } = require('../src/main/agent-turn');
  const outcome = (run, state, requirements = []) => {
    const seen = [];
    recordModelOutcome({ data: { usage: {}, requirements }, deps: { recordModelOutcome: (o) => seen.push(o.passed) } },
      { run: { edited: true, verifiedAfterEdit: true, lastVerify: 'pass', ...run }, signal: {}, opts: { model: 'm' }, startingModel: 'm', u0: {}, runT0: Date.now(), turn: { result: { state } } });
    return seen;
  };
  assert.deepEqual(outcome({}, 'verified'), [true]);
  assert.deepEqual(outcome({ diagErrors: new Map([['a.js', 'x']]) }, 'failed'), [false]);
  assert.deepEqual(outcome({ uiIssue: 'blank page' }, 'unfinished'), [false]);
  assert.deepEqual(outcome({}, 'verified', [{ status: 'failed' }]), [false]);
  assert.deepEqual(outcome({ lastVerify: 'fail' }, 'failed'), [false]);
  assert.deepEqual(outcome({}, 'untested'), []);
});
