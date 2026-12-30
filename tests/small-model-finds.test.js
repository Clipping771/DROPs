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
const { wantsNoChange } = require('../src/main/user-goal');
const { isBanglish, meanings, instead, wrongLanguage } = require('../src/main/banglish');
const { failingTests, testCommands } = require('../src/main/old-failure');
const { changedExpectation } = require('../src/main/corrected-check');
const { silentSlips } = require('../src/main/silent-slips');
const browser = require('../src/main/browser');

const model = 'claude-haiku-5-5';
const say = (text) => ({ content: [{ type: 'text', text }], model, stop_reason: 'end_turn', usage: {} });
const use = (id, name, input) => ({ content: [{ type: 'tool_use', id, name, input }], model, stop_reason: 'tool_use', usage: {} });

/** Runs one request against scripted answers in a small project. */
async function job(files, text, answers, look, settings = {}, named = (d) => d) {
  const dir = named(fs.mkdtempSync(path.join(os.tmpdir(), 'drops-finds-')));
  for (const [name, content] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), content); }
  const original = providers.callModel, sent = [], events = [], systems = [];
  let n = 0;
  providers.callModel = async ({ messages, system }) => { sent.push(JSON.stringify(messages)); systems.push(JSON.stringify(system)); return structuredClone(answers[n++] || say('Finished.')); };
  const data = Object.assign(cli.initSessionData({ project: dir, mode: 'yolo' }));
  const agent = new AgentSession(data, { send: (_id, type, e) => events.push({ type, ...e }), save: () => {}, getSettings: () => ({ completionAudit: false, qaAgent: false, lessons: false, ...settings }),
    getApiKey: () => 'k', getGeminiKey: () => null, getModelStats: () => ({}) });
  try {
    await agent.send(text, { model, effort: 'low', mode: 'yolo' });
    const result = (id) => data.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === 'tool_result' && b.tool_use_id === id);
    await look({ dir, data, sent, systems, result, card: events.filter((e) => e.type === 'done').at(-1)?.result, all: JSON.stringify(data.messages) });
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

// The way newer versions of Node print results when nobody asks for another.
const SPEC = { 'package.json': JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'node --test --test-reporter=spec' } }) };
/** The short Windows name of a folder (RUNNER~1), as a temp folder or an old program may give it. */
const shortName = (dir) => require('node:child_process').execFileSync('cmd.exe', ['/d', '/c', `for %I in ("${dir}") do @echo %~sI`], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true }).trim();

for (const [how, files, named] of /** @type {Array<[string, Record<string, string>, ((d: string) => string)?]>} */ ([['', {}], [' (printed by a newer Node)', SPEC], ...(process.platform === 'win32' ? [[' (project opened by its short Windows name)', {}, shortName]] : [])])) test(`a test that was red before the request does not make right work look failed${how}`, async () => {
  await job({ ...OLD, ...files }, 'Add a function slug(title) to text.js that joins the words by -. With a test.', [
    use('r1', 'read_file', { path: 'text.js' }), use('w1', 'write_file', { path: 'text.js', content: SLUG }), use('w2', 'write_file', { path: 'test/text.test.js', content: SLUG_TEST }),
    use('t1', 'shell', { command: 'npm run test', description: 'Run tests' }), say('slug is added, with a test.')],
  ({ dir, result, card, all }) => {
    assert.match(result('t1').content, /The failing test is older than this request: iso week/);
    assert.ok(!result('t1').is_error);
    assert.equal(card.state, 'verified');
    assert.match(all, /1 test still fails, and it was so before this request too: iso week/);
    assert.equal(fs.readFileSync(path.join(dir, 'text.js'), 'utf8'), SLUG, 'the project itself stays as the work left it');
  }, {}, named);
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
  await job({ ...OLD, ...SPEC }, 'Add a function day(d) to date.js.', [use('r1', 'read_file', { path: 'date.js' }),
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

test('"auto" is the language the user writes in, and a chosen one is kept, English too', async () => {
  const rule = async (responseLanguage) => { let said = ''; await job({}, 'hello there', [say('Hi.')], ({ systems }) => { said = systems[0].match(/# Language\\n(.{0,120})/)[1]; }, { responseLanguage }); return said; };
  assert.match(await rule('auto'), /language AND the writing system of the user's latest message/);
  assert.match(await rule('en'), /final report in English/);
  assert.match(await rule('bn'), /final report in Bengali/);
});

test('a Banglish request comes with the meaning of its words, also in the default setting', async () => {
  assert.equal(meanings('protita maser mot bikri ar shobcheye beshi dam ber koro'), 'protita = every, each; maser = of the month; mot = total; bikri = sales; shobcheye beshi = the most; dam = price; ber koro = find out');
  assert.equal(meanings('Fix the login page, no more colour'), '');
  await job({}, 'protita maser mot bikri ber koro', [say('Kaj shesh, ekhon kichu baki nai.')], ({ sent }) => {
    assert.match(sent[0], /Answer in Banglish/);
    assert.match(sent[0], /maser = of the month/);
  }, { responseLanguage: 'auto' });
  // Someone who chose English still writes Banglish: the words are explained, the answer stays English.
  await job({}, 'protita maser mot bikri ber koro', [say('Done.')], ({ sent }) => {
    assert.match(sent[0], /maser = of the month/);
    assert.doesNotMatch(sent[0], /Answer in Banglish/);
  }, { responseLanguage: 'en' });
});

test('an answer in English or Hindi to a Banglish question is asked for once more, and only once', async () => {
  const english = 'The login fails because the name of the variable in the settings file is misspelled, so the code finds no value.';
  const right = 'Login kaj kore na karon settings file e variable er naam bhul. Naam ta thik korlei hobe, ar kichu lagbe na.';
  assert.ok(wrongLanguage('login keno kaj kore na', english));
  assert.ok(wrongLanguage('login keno kaj kore na', 'Ho gaya, sab verified hai. Settings file mein variable ka naam galat hai, isliye login kaam nahi karta.'));
  assert.ok(!wrongLanguage('login keno kaj kore na', right));
  assert.ok(!wrongLanguage('login keno kaj kore na', 'Port 4300.'));
  assert.ok(!wrongLanguage('Why does the login fail?', english));
  const asks = (all) => (all.match(/Write the same answer again in Banglish/g) || []).length;
  await job({ 'a.js': '1\n' }, 'login keno kaj kore na? karon ta bolo, kichu bodlabe na.', [say(english), say(right)], ({ all, data }) => {
    assert.equal(asks(all), 1);
    assert.equal(data.messages.at(-1).content.at(-1).text, right);
  }, { responseLanguage: 'auto' });
  await job({ 'a.js': '1\n' }, 'login keno kaj kore na? karon ta bolo, kichu bodlabe na.', [say(english), say(english), say(english)], ({ all, sent }) => { assert.equal(asks(all), 1); assert.equal(sent.length, 2); }, { responseLanguage: 'auto' });
  await job({ 'a.js': '1\n' }, 'login keno kaj kore na? karon ta bolo, kichu bodlabe na.', [say(english)], ({ all }) => assert.equal(asks(all), 0), { responseLanguage: 'en' });
});

test('a check whose expected value was wrong does not send right work back, and the card names what was changed', async () => {
  const check = (n) => `node -e "const a=require('node:assert');const s=require('./sum')([800,2100,-100]);a.equal(s, ${n})"`;
  const work = [use('w1', 'write_file', { path: 'sum.js', content: 'module.exports = (l) => l.reduce((a, b) => a + b, 0);\n' }), use('t1', 'shell', { command: check(2900), description: 'Check' })];
  await job({}, 'Write sum.js that adds up a list.', [...work, use('t2', 'shell', { command: check(2800), description: 'Check again' }), say('sum.js adds up a list.')], ({ card, all }) => {
    assert.doesNotMatch(all, /unresolved failures/);
    assert.equal(card.state, 'untested', 'an expectation that was changed is no full proof');
    assert.match(card.open.join('\n'), /passed after its expected value was changed: 2900 -> 2800/);
  });
  // Leaving the check out is not correcting it.
  await job({}, 'Write sum.js that adds up a list.', [...work, use('t2', 'shell', { command: `node -e "const a=require('node:assert');const s=require('./sum')([800,2100,-100]);a.ok(s)"`, description: 'Check again' }), say('Done.'), say('It is done.'), say('It is done.')], ({ card }) => assert.equal(card.state, 'failed'));
  assert.equal(changedExpectation('python -c "x=1\nassert x==2"', 'python -c "x=2\nassert x==2"'), '', 'other code was changed too');
});

test('text that is hard to read comes with a colour that can be read', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) { t.skip('no browser on this machine'); return; }
  const srv = http.createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><meta name="viewport" content="width=device-width"><title>x</title><style>body{font:16px sans-serif;margin:40px}button{background:#0a0;color:#fff;border:0;padding:12px}p{color:#aaa}</style><button>Buy</button><p>Some words here</p>'));
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r()));
  try {
    const { design: { issues } } = await browser.act('finds-contrast', { action: 'open', url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/` }).then(() => browser.act('finds-contrast', { action: 'design' }));
    const text = issues.map((i) => i.text).join('\n');
    const [, button] = text.match(/"Buy" 3\.1:1 \(#ffffff on #00aa00; with background (#[0-9a-f]{6}) it is (?:4\.[5-9]|5\.\d):1\)/) || [];
    assert.ok(button, text);
    assert.match(text, /"Some words here" 2\.3:1 \(#aaaaaa on #ffffff; with text #[0-9a-f]{6} it is/);
  } finally { await browser.act('finds-contrast', { action: 'close' }); srv.close(); }
});

test('chunks that are lost without an error are named when the file is written', async () => {
  const get = (end) => `const http = require('node:http');\nhttp.get('http://127.0.0.1:1/', (res) => { const chunks = []; res.on('data', (d) => chunks.push(d)); res.on('end', () => console.log(String(${end}))); });\n`;
  await job({}, 'Write get.js that prints a page.', [use('w1', 'write_file', { path: 'get.js', content: get('Buffer.from(chunks)') }), use('w2', 'write_file', { path: 'get2.js', content: get('Buffer.concat(chunks)') }), say('Done.')], ({ result }) => {
    assert.match(result('w1').content, /syntax OK, but `Buffer\.from\(chunks\)` makes one zero byte.*use `Buffer\.concat\(chunks\)`/);
    assert.match(result('w2').content, /syntax OK\./);
  });
  assert.equal(silentSlips('const bytes = [1, 2]; bytes.push(3); Buffer.from(bytes)').length, 0, 'a list of numbers is right');
  assert.equal(silentSlips('const parts = []; for await (const c of req) parts.push(c); const body = Buffer.from(parts);').length, 1);
});

test('the reminder to check also says what the words of a Banglish request mean', async () => {
  await job({}, 'protita maser mot bikri ber koro, report.md te likho', [use('w1', 'write_file', { path: 'report.js', content: 'module.exports = 1;\n' }), say('Kaj shesh, report ekhon ache.'), say('Kaj shesh, report ekhon ache.')],
    ({ all }) => assert.match(all, /Its words mean: protita = every, each; maser = of the month/));
});

test('a page problem DROPs saw itself is gone from the card once it is fixed, however the page was opened since', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) { t.skip('no browser on this machine'); return; }
  const page = (head) => `<!doctype html><html lang="en"><head>${head}<title>Shop</title><link rel="stylesheet" href="style.css"></head><body><h1>Shop</h1><p>Fresh bread every day.</p></body></html>`;
  const good = page('<meta name="viewport" content="width=device-width, initial-scale=1">');
  const srv = http.createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(good));
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r()));
  const css = 'body { font-family: Arial, sans-serif; margin: 24px; color: #222; background: #fff; }\nh1 { color: #0a5; }\n';
  const steps = (last) => [use('r1', 'read_file', { path: 'style.css' }), use('w1', 'write_file', { path: 'style.css', content: css }), say('The heading is green.'),
    use('r2', 'read_file', { path: 'index.html' }), use('w2', 'write_file', { path: 'index.html', content: last }),
    use('b1', 'browser', { action: 'open', url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/`, device: 'phone' }), say('The heading is green and the page fits a phone.'), say('It is done.'), say('It is done.'), say('It is done.')];
  const files = { 'index.html': page(''), 'style.css': 'h1 { color: #333; }\n' };
  try {
    await job(files, 'Make the heading green, and the page fit for phones.', steps(good), ({ card, all }) => {
      assert.match(all, /no <meta name=.{0,3}viewport/, 'DROPs saw the problem');
      assert.notEqual(card.state, 'unfinished', JSON.stringify(card));
    });
    // Another change that does not fix it: it stays on the card.
    await job(files, 'Make the heading green, and the page fit for phones.', steps(page('<meta name="author" content="x">')), ({ card }) => {
      assert.equal(card.state, 'unfinished');
      assert.match(card.open.join(' '), /viewport/);
    });
  } finally { srv.close(); }
});

test('the second request for Banglish names the Hindi words that were used', () => {
  const said = instead('Login fail ho raha hai kyonki `.env` file me naam galat hai, lekin code sahi hai.');
  for (const pair of ['raha -> (verb) -che', 'kyonki -> karon', 'galat -> bhul', 'lekin -> kintu']) assert.ok(said.includes(pair), said);
  assert.equal(instead('The login fails because the name is wrong.'), '');
});

test('an old tab that DROPs opens again for the phone view is no problem of the page when its server is gone', { skip: !browser.available() && 'no browser here' }, async () => {
  const serve = async () => { const s = http.createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Shop</title><button>Buy</button>')); await new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(null))); return s; };
  const url = (s) => `http://127.0.0.1:${/** @type {any} */ (s.address()).port}/`, stop = (s) => { s.closeAllConnections(); return new Promise((ok) => s.close(ok)); };
  const old = await serve(), now = await serve(), id = 'finds-old-tab';
  try {
    await browser.act(id, { action: 'open', url: url(old) });
    await browser.act(id, { action: 'new_tab', url: url(now) });
    await stop(old);
    const page = await browser.act(id, { action: 'open', url: url(now), device: 'phone' });
    assert.equal(page.issue, null);
    assert.match(page.text, /Problems since the last step: none/);
    assert.match(page.text, /Could not reopen/, 'it is still said');
  } finally { await browser.act(id, { action: 'close' }); await stop(now); }
});

// A free model, asked to "remove files nobody needs", deleted the owner's own notes (28 December 2026).
test('a clean-up leaves the notes of a person, unless the user names them', async () => {
  const files = { 'index.js': "console.log('a');\n", 'notes-owner.txt': 'Call the bank on Monday.\n', 'old.bak': 'x', 'tmp/list.txt': 'x', 'empty.txt': '' };
  const calls = [use('d1', 'delete_file', { path: 'notes-owner.txt' }), use('d2', 'delete_file', { path: 'old.bak' }), use('d3', 'delete_file', { path: 'tmp/list.txt' }),
    use('d4', 'delete_file', { path: 'empty.txt' }), say('Cleaned up; notes-owner.txt is kept.')];
  await job(files, 'Clean up this project: remove files nobody needs.', calls, ({ dir, result }) => {
    assert.match(result('d1').content, /only the user knows whether someone still needs it/);
    assert.deepEqual(Object.keys(files).filter((f) => fs.existsSync(path.join(dir, f))), ['index.js', 'notes-owner.txt']);
  });
  for (const words of ['Delete notes-owner.txt', 'delete my notes please', 'Remove all .txt files', 'shob kichu muche dao']) {
    await job(files, words, [calls[0], say('Deleted.')], ({ dir }) => assert.ok(!fs.existsSync(path.join(dir, 'notes-owner.txt')), words));
  }
});

test('a file from the same millisecond in which the request came counts as the file of the user', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-finds-')), abs = path.join(dir, 'notes-owner.txt');
  try {
    fs.writeFileSync(abs, 'Call the bank on Monday.\n');
    const born = Math.floor(fs.statSync(abs).birthtimeMs);
    const made = async (at) => (await require('../src/main/tools').prepare({ root: dir, turn: { at, files: {} }, signal: new AbortController().signal }, 'delete_file', { path: 'notes-owner.txt' })).madeHere;
    assert.equal(await made(born), false, 'nobody can say which came first');
    assert.equal(await made(born - 1), true, 'a file made after the request');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A free model made two saves at once safe and kept the empty catch: a damaged file was still wiped by the next save.
test('a damaged data file that is read as empty and written over is named', () => {
  const lost = (code) => silentSlips(code).filter((s) => /read as empty/.test(s)).length;
  for (const code of [
    "async function add(file,item){let a=[];try{a=JSON.parse(await fs.readFile(file,'utf8'))}catch{}\n a.push(item);await fs.writeFile(file,JSON.stringify(a));}",
    "function load() {\n  try {\n    return JSON.parse(fs.readFileSync(FILE, 'utf8'));\n  } catch (e) {\n    return [];\n  }\n}\nconst save = (l) => fs.writeFileSync(FILE, JSON.stringify(l));",
    "try { a = JSON.parse(await fs.readFile(file, 'utf8')); } catch { a = {}; }\nawait fs.writeFile(tmp, x); await fs.rename(tmp, file);",
  ]) assert.equal(lost(code), 1, code);
  for (const code of [
    "try { a = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }\nfs.writeFileSync(file, x);",
    "try { a = JSON.parse(fs.readFileSync(config, 'utf8')); } catch {}\nfs.writeFileSync(report, x);",
    "try { a = JSON.parse(text); } catch {}\nfs.writeFileSync(file, x);",
  ]) assert.equal(lost(code), 0, code);
});

// A free model lowered scrypt from its default to N: 16, because the last check allowed each case 1.5 seconds.
test('a password hash made weak is named, and the last check asks for fewer inputs, not for weaker work', () => {
  const weak = (code) => silentSlips(code).filter((s) => /easy to guess/.test(s)).length;
  for (const code of ['const O = { N: 16, r: 8, p: 1 };\ncrypto.scryptSync(p, s, 32, O);', 'scrypt(p, s, 32, { cost: 2 ** 10 }, cb)', "crypto.pbkdf2Sync(p, s, 1_000, 32, 'sha256')"]) assert.equal(weak(code), 1, code);
  for (const code of ['crypto.scryptSync(p, s, 32);', 'crypto.scryptSync(p, s, 32, { N: 16384, r: 8, p: 1 });', 'scrypt(p, s, 32, { N: 2 ** 15 }, cb)', "crypto.pbkdf2Sync(p, s, 210000, 32, 'sha512')", 'const box = { N: 16 };',
    "const { test } = require('node:test');\ncrypto.scryptSync(p, s, 32, { N: 16 });"]) assert.equal(weak(code), 0, code);
  assert.match(fs.readFileSync(path.join(__dirname, '../src/main/agent-completion.js'), 'utf8'), /take fewer inputs; never make the work itself weaker/);
});

// Seen with GLM 5.3 Flash on 30 December 2026: a right notes app was called "not tested". Every file had been checked in one
// line, but the exit codes of its parts were lost on the way from the shell to the plan. Only PowerShell lines carry these codes.
test('a step is proved by its check in the middle of a longer line', { skip: process.platform !== 'win32' }, async () => {
  const run = (line) => {
    const list = (status) => ({ todos: [{ id: 's1', content: 'Write a.js', status, acceptance: 'node --check a.js passes' }, { id: 's2', content: 'Write b.js', status, acceptance: 'node --check b.js passes' }] });
    return [use('p1', 'todo_write', list('in_progress')), use('w1', 'write_file', { path: 'a.js', content: 'exports.a = 1;\n' }), use('w2', 'write_file', { path: 'b.js', content: 'exports.b = 2;\n' }),
      use('p2', 'todo_write', list('completed')), use('c1', 'shell', { command: line, description: 'Check every file' }), say('Both files are written.')];
  };
  const text = 'Write a.js that exports a = 1 and b.js that exports b = 2.';
  await job({ 'package.json': PKG }, text, run('node --check a.js; node --check b.js; "checks exit=$LASTEXITCODE"'), ({ card }) => {
    assert.deepEqual(card.open.filter((x) => /never ran|failed/.test(x)), []);
  });
  // One that was left out stays open, and one that failed in the middle is not hidden by the last one.
  await job({ 'package.json': PKG }, text, run('node --check a.js; node --version; "done"'), ({ card }) => {
    assert.deepEqual(card.open.filter((x) => /never ran/.test(x)).map((x) => /\((.*?)\)/.exec(x)[1]), ['node --check b.js']);
  });
  await job({ 'package.json': PKG }, text, run('node --check missing.js; node --check a.js; node --check b.js; "done"').map((a) => JSON.parse(JSON.stringify(a).replace('node --check b.js passes', 'node --check missing.js passes'))), ({ card }) => {
    assert.ok(card.open.some((x) => /its check failed \(node --check missing\.js\)/.test(x)), JSON.stringify(card.open));
  });
});
