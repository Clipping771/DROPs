'use strict';
// Seen with Bonsai 2 27B on 27 December 2026, each in a small everyday job.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const providers = require('../src/main/providers');
const cli = require('../src/cli');
const { AgentSession } = require('../src/main/agent');
const { LoopGuard } = require('../src/main/guards');
const { wantsNoChange, isBanglish } = require('../src/main/user-goal');
const { failingTests, testCommands } = require('../src/main/old-failure');

const model = 'claude-haiku-5-5';
const say = (text) => ({ content: [{ type: 'text', text }], model, stop_reason: 'end_turn', usage: {} });
const use = (id, name, input) => ({ content: [{ type: 'tool_use', id, name, input }], model, stop_reason: 'tool_use', usage: {} });

/** Runs one request against scripted answers in a small project. */
async function job(files, text, answers, look, settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-finds-'));
  for (const [name, content] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), content); }
  const original = providers.callModel, sent = [], events = [];
  let n = 0;
  providers.callModel = async ({ messages }) => { sent.push(JSON.stringify(messages)); return structuredClone(answers[n++] || say('Finished.')); };
  const data = Object.assign(cli.initSessionData({ project: dir, mode: 'yolo' }));
  const agent = new AgentSession(data, { send: (_id, type, e) => events.push({ type, ...e }), save: () => {}, getSettings: () => ({ completionAudit: false, qaAgent: false, lessons: false, ...settings }),
    getApiKey: () => 'k', getGeminiKey: () => null, getModelStats: () => ({}) });
  try {
    await agent.send(text, { model, effort: 'low', mode: 'yolo' });
    const result = (id) => data.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === 'tool_result' && b.tool_use_id === id);
    await look({ dir, data, sent, result, card: events.filter((e) => e.type === 'done').at(-1)?.result, all: JSON.stringify(data.messages) });
  } finally {
    await agent.dispose();
    providers.callModel = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const PKG = JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'node --test' } });
const T = "const { test } = require('node:test'), a = require('node:assert');\n";
const OLD = { 'package.json': PKG, 'text.js': 'exports.title = (s) => s;\n', 'date.js': 'exports.week = (d) => Math.ceil(d / 7);\n',
  'test/date.test.js': `${T}test('iso week', () => a.equal(require('../date').week(10), 7));\n` };
const SLUG = "exports.title = (s) => s;\nexports.slug = (s) => s.toLowerCase().split(' ').join('-');\n";
const SLUG_TEST = `${T}test('slug', () => a.equal(require('../text').slug('A b'), 'a-b'));\n`;

test('a test that was red before the request does not make right work look failed', async () => {
  await job(OLD, 'Add a function slug(title) to text.js that joins the words by -. With a test.', [
    use('r1', 'read_file', { path: 'text.js' }), use('w1', 'write_file', { path: 'text.js', content: SLUG }), use('w2', 'write_file', { path: 'test/text.test.js', content: SLUG_TEST }),
    use('t1', 'shell', { command: 'npm run test', description: 'Run tests' }), say('slug is added, with a test.')],
  ({ dir, result, card, all }) => {
    assert.match(result('t1').content, /The failing test is older than this request: iso week/);
    assert.ok(!result('t1').is_error);
    assert.equal(card.state, 'verified');
    assert.match(all, /1 test still fails, and it was so before this request too: iso week/);
    assert.equal(fs.readFileSync(path.join(dir, 'text.js'), 'utf8'), SLUG, 'the project itself stays as the work left it');
  });
});

test('a test the work broke, or that is the work itself, still counts as failed', async () => {
  const ends = [use('t1', 'shell', { command: 'npm run test', description: 'Run tests' }), say('Done.'), say('It still fails.'), say('It still fails.')];
  // The same test, now red because of the edit.
  await job({ ...OLD, 'date.js': 'exports.week = () => 7;\n' }, 'Add a function day(d) to date.js.', [use('r1', 'read_file', { path: 'date.js' }),
    use('w1', 'write_file', { path: 'date.js', content: 'exports.week = () => 2;\nexports.day = (d) => d;\n' }), ...ends], ({ result, card }) => {
    assert.doesNotMatch(result('t1').content, /older than this request/);
    assert.equal(card.state, 'failed');
  });
  // Red before and after in the same way, and it reads what was changed.
  await job(OLD, 'Add a function day(d) to date.js.', [use('r1', 'read_file', { path: 'date.js' }),
    use('w1', 'write_file', { path: 'date.js', content: `${OLD['date.js']}exports.day = (d) => d;\n` }), ...ends], ({ card }) => assert.equal(card.state, 'failed'));
  // The user asked for exactly this.
  await job(OLD, 'Fix the failing week test.', [use('r1', 'read_file', { path: 'text.js' }), use('w1', 'write_file', { path: 'text.js', content: SLUG }), ...ends], ({ card }) => assert.equal(card.state, 'failed'));
  // The request written down as a test: what it needs is not there.
  await job({ ...OLD, 'test/date.test.js': `${T}test('slug', () => a.equal(require('../lib/slug').slug('A b'), 'a-b'));\n` }, 'Write a slug function so that the tests in test/ pass.',
    [use('w1', 'write_file', { path: 'text2.js', content: SLUG }), ...ends], ({ card }) => assert.equal(card.state, 'failed'));
});

test('failing tests are read with their file and reason; a line that checks more is left alone', () => {
  const out = "not ok 1 - iso week\n  ---\n  duration_ms: 5.1\n  location: 'C:\\\\p\\\\test\\\\date.test.js:1:60'\n  failureType: 'testCodeFailure'\n  error: |-\n    2 !== 7\n  code: 'ERR_ASSERTION'\n  stack: |-\n    at x\n  ...\n1..1\n# pass 0\n# fail 1\n";
  assert.deepEqual(failingTests(out).map((t) => [t.name, t.file]), [['iso week', 'C:/p/test/date.test.js']]);
  assert.match(failingTests(out)[0].why, /2 !== 7/);
  assert.deepEqual(testCommands('cd C:\\p && node --test 2>&1 | Select-Object -Last 20'), ['node --test']);
  assert.deepEqual(testCommands('npm run lint && npm test'), []);
  assert.equal(require('../src/main/verify').reportsEmptyTestSuite('# tests 1\n# pass 0\n# fail 1\n'), false);
  assert.equal(require('../src/main/verify').reportsEmptyTestSuite('# tests 0\n# pass 0\n# fail 0\n'), true);
});

test('a command cannot show what stands in .env, whatever the name is', async () => {
  const value = 'made-up-value-771';
  await job({ 'package.json': PKG, '.env': `JWT_SECRT=${value}\nREGION=eu-central-12\nDB=local\n` }, 'What is in the project?', [
    use('s1', 'shell', { command: "node -e \"console.log(require('fs').readFileSync('.env','utf8'))\"", description: 'Read settings' }), say('Settings.')],
  ({ result, sent }) => {
    assert.match(result('s1').content, /JWT_SECRT=\[REDACTED \.env value\]/);
    assert.match(result('s1').content, /REGION=eu-central-12\s+DB=local/);
    assert.ok(!sent.some((m) => m.includes(value)), 'the model never gets it');
  });
});

test('"change nothing" is kept, also when a fault is reported', async () => {
  await job({ 'package.json': PKG, 'login.js': 'exports.a = 1;\n' }, 'login keno kaj kore na? karon ta bolo, kichu bodlabe na.', [
    use('r1', 'read_file', { path: 'login.js' }), use('w1', 'write_file', { path: 'login.js', content: 'exports.a = 2;\n' }), say('Karon: a bhul.')],
  ({ dir, result, sent }) => {
    assert.match(result('w1').content, /DROPs answer only/);
    assert.equal(fs.readFileSync(path.join(dir, 'login.js'), 'utf8'), 'exports.a = 1;\n');
    assert.match(sent[0], /change no file in this turn/);
    assert.doesNotMatch(sent[0], /fix the root cause/);
    assert.match(sent[0], /Banglish\), not Hindi/);
  });
  for (const yes of ["Why does it fail? Don't change anything.", 'Explain login.js without editing the code', 'eta ki kore bolo, code change koro na', 'কেন কাজ করে না? কিছু বদলাবে না']) assert.ok(wantsNoChange(yes), yes);
  for (const no of ['Make the button green. Do not change anything else.', 'button ta lal koro, onno kichu bodlabe na', 'keno click korle kichu change hoy na?', 'Fix the login. Do not change any files in vendor.', 'বাটন লাল করো, অন্য কিছু বদলাবে না', 'Add a page. Do not touch the code of the header.']) assert.ok(!wantsNoChange(no), no);
});

test('Banglish is told from Hindi and English', () => {
  for (const yes of ['login keno kaj kore na', 'protita maser mot bikri ber koro']) assert.ok(isBanglish(yes), yes);
  for (const no of ['login kaam kyun nahi karta hai', 'Fix the login page', 'ei', 'run `koro kaj` now']) assert.ok(!isBanglish(no), no);
});

test('the reminder to check names what was asked', async () => {
  await job({ 'sales.csv': 'a,1\n' }, 'Write the total of each month and the best product to report.md.', [use('w1', 'write_file', { path: 'report.js', content: 'module.exports = 1;\n' }), say('Done.'), say('Done.')],
    ({ all }) => assert.match(all, /about what was asked: \\"Write the total of each month and the best product/));
});

test('loop guard: another test file is another check, and the folder change is no command', () => {
  const guard = new LoopGuard();
  for (let i = 0; i < 3; i++) { const input = { command: `cd C:\\p && node --test test/date.test.js${' '.repeat(i)}` }; guard.check('shell', input); guard.record('shell', input, false, `not ok ${i}`); }
  assert.equal(guard.check('shell', { command: 'cd C:\\p && node --test test/text.test.js' }), null);
});

const browser = require('../src/main/browser');
const key = 'finds-browser';
after(() => browser.closeAll());
test('a page opened before its server ran is no problem of the page', { skip: !browser.available() && 'no browser here' }, async () => {
  const server = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end('<title>Shop</title><button>Buy</button>'); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(null)));
  const port = /** @type {any} */ (server.address()).port, url = `http://127.0.0.1:${port}/index.html`;
  await new Promise((ok) => server.close(ok));
  await assert.rejects(browser.act(key, { action: 'open', url }), /Could not open/);
  await new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(null)));
  try {
    const page = await browser.act(key, { action: 'open', url });
    assert.equal(page.issue, null);
    assert.match(page.text, /Problems since the last step: none/);
  } finally { server.closeAllConnections(); server.close(); }
});
