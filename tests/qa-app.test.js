'use strict';
// Found with a small model on 27 December 2026: a small web app that did everything its spec asked got 0 of 7
// requirements verified in 15 minutes. QA looked on the wrong port, guessed the field names, took the app's own data
// file for a change of the code and its refusal of a wrong date for a fault.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const browser = require('../src/main/browser');
const { writeQaChecks, runCheckRequirement, reverifyStale } = require('../src/main/agent-qa');
const { specFacts, sourceState, sourceFingerprint, appDataWritten } = require('../src/main/agent-evidence');

/** The app: lists bookings, keeps them in data.json of the project, refuses a past date with 400. */
async function app(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-qa-app-')), db = path.join(dir, 'data.json');
  fs.writeFileSync(path.join(dir, 'server.js'), '// v1\n'); fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  const list = () => { try { return JSON.parse(fs.readFileSync(db, 'utf8')); } catch { return []; } };
  const srv = http.createServer((q, r) => {
    let body = ''; q.on('data', (c) => { body += c; }).on('end', () => {
      const f = new URLSearchParams(body), past = q.method === 'POST' && f.get('date') < '2030';
      if (q.method === 'POST' && !past) fs.writeFileSync(db, JSON.stringify([...list(), f.get('who')]));
      r.writeHead(past ? 400 : 200, { 'content-type': 'text/html' });
      r.end(`<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><title>B</title>${past ? '<p>Date is in the past</p>' : ''}<ul>${list().map((n) => `<li>${n}</li>`).join('')}</ul><form method="post"><label>People <input name="who"></label><label>Day <input name="date" value="2031-01-01"></label><button>Enter booking</button></form>`);
    });
  });
  await new Promise((r) => srv.listen(0, () => r()));
  t.after(() => { srv.close(); srv.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  return { dir, url: `http://localhost:${/** @type {any} */ (srv.address()).port}` };
}
function qa(dir, replies, url) {
  const asked = [];
  const session = {
    _devServerUrl: url, alwaysAllow: new Set(), data: { projectDir: dir, mode: 'yolo', requirements: ['FR-1', 'FR-2', 'FR-3'].map((id) => ({ id, text: id, status: 'unverified' })) },
    procs: {}, deps: {}, save() {}, emit() {}, async emitFrame() {},
    requestModel: async (_r, o) => { asked.push(o.messages[0].content[0].text); return { content: [{ type: 'text', text: JSON.stringify(replies.shift() || []) }] }; },
  };
  const run = { model: 'x', editedFiles: new Set(['server.js']), verify: null }, ctx = { signal: new AbortController().signal };
  return { session, asked, run, ctx, check: async (id) => (await runCheckRequirement(session, { id: 'u', input: { id, use_qa: true } }, {}, ctx, run)).content, req: (id) => session.data.requirements.find((r) => r.id === id) };
}
const booking = (base, day) => [{ action: 'open', url: `${base}/` }, { action: 'fill', target: 'People', value: 'Rahim' }, ...(day ? [{ action: 'fill', target: 'Day', value: day }] : []), { action: 'click', target: 'Enter booking' }];

test('an app that keeps its data in the project can be verified, and its refusal is no fault', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const { dir, url } = await app(t);
  const q = qa(dir, [[
    { id: 'FR-1', kind: 'http', url: `${url}/`, expect: 'Enter booking' },
    { id: 'FR-2', kind: 'browser', steps: booking(url), expect: 'Rahim' },
    { id: 'FR-3', kind: 'browser', steps: booking(url, '2020-01-01'), expect: 'Date is in the past' },
  ]], url);
  await writeQaChecks(q.session, '# Bookings\n- FR-1: the page lists bookings\n- FR-2: a form adds one\n- FR-3: a past date is refused\n', 'x');
  assert.match(q.asked[0], new RegExp(`Base URL: ${url}\\n`), 'the port on which the app really runs');
  assert.match(q.asked[0], /input\[text\] label="People"[\s\S]*button "Enter booking"/, 'the names the page uses');
  assert.doesNotMatch(q.asked[0], /2031-01-01/, 'names, not contents');
  for (const id of ['FR-1', 'FR-2', 'FR-3']) assert.match(await q.check(id), new RegExp(`${id} VERIFIED`));
  assert.deepEqual(q.session.data.appData, ['data.json']);
  assert.equal(await reverifyStale(q.session, q.ctx, q.run), 0, 'the proof of FR-1 still stands after FR-2 wrote data');
  assert.equal(q.req('FR-1').status, 'verified');
  fs.writeFileSync(path.join(dir, 'server.js'), '// v2\n');
  assert.ok(await reverifyStale(q.session, q.ctx, q.run) > 0, 'a change of the code still asks for a new proof');
});

test('a refusal that does not show what the spec asks for is still a problem', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const { dir, url } = await app(t);
  const q = qa(dir, [[{ id: 'FR-3', kind: 'browser', steps: booking(url, '2020-01-01'), expect: 'Booked, thank you' }]], url);
  await writeQaChecks(q.session, 'The page: a form', 'x');
  assert.match(await q.check('FR-3'), /NOT verified[\s\S]*HTTP 400/);
});

test('checks written for a port nobody named go to where the app runs', { timeout: 60_000 }, async (t) => {
  const { dir, url } = await app(t);
  const q = qa(dir, [[{ id: 'FR-1', kind: 'http', url: 'http://localhost:3000/', expect: 'Enter booking' }]], '');
  await writeQaChecks(q.session, 'The page lists bookings', 'x');
  q.session._devServerUrl = url; q.session.data.qaBase = 'http://localhost:1'; q.req('FR-1').qa.url = 'http://localhost:1/';
  assert.match(await q.check('FR-1'), /FR-1 VERIFIED/);
  q.session.data.qaPortNamed = true; q.session.data.qaBase = 'http://localhost:1'; q.req('FR-1').qa.url = 'http://localhost:1/';
  assert.match(await q.check('FR-1'), /app is not running at http:\/\/localhost:1/, 'a port the spec names is kept');
});

test('the port of a spec, and what counts as data of the app', () => {
  assert.equal(specFacts('server.js, port 4601.').base, 'http://localhost:4601');
  assert.equal(specFacts('It listens on port: 8080').base, 'http://localhost:8080');
  assert.equal(specFacts('Export a report of 2024').portNamed, false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-state-'));
  try {
    const put = (f, x) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), x); };
    put('a.js', '1'); put('data.json', '[]');
    let at = sourceState(dir);
    const step = (f, x) => { const old = at; put(f, x); at = sourceState(dir); return appDataWritten(old, at); };
    assert.deepEqual(step('data.json', '[1]'), ['data.json']);
    assert.deepEqual(step('uploads/x.png', 'p'), ['uploads/x.png']);
    for (const f of ['a.js', 'package.json', 'tsconfig.build.json', 'style.css', '.env', 'src/new.py']) assert.equal(step(f, `x${f}`), null, f);
    assert.equal(sourceFingerprint(dir, null, ['data.json']), (put('data.json', '[2]'), sourceFingerprint(dir, null, ['data.json'])));
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

// A second run on the same day: 106 requests, 0 of 7, and every "failure" was a fault of the checker.
test('QA says what a failed check wanted, and reads a page the way a user does', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-qa-read-'));
  fs.writeFileSync(path.join(dir, 'server.js'), '// v1\n');
  const types = [];
  const srv = http.createServer((q, r) => {
    let body = ''; q.on('data', (c) => { body += c; }).on('end', () => {
      if (q.method === 'POST') types.push(q.headers['content-type']);
      const full = q.method === 'POST' && new URLSearchParams(body).get('n') === '1';
      r.writeHead(full ? 400 : 200, { 'content-type': 'text/html' });
      r.end(`<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><style>button{text-transform:uppercase}</style><title>B</title>${full ? '<p>Fully booked</p>' : ''}<form method="post"><label>N <input name="n"></label><button>Cancel it</button></form>${'<p>A line of the list</p>'.repeat(300)}<table><tr><td>Bob</td><td>2 people</td></tr></table>`);
    });
  });
  await new Promise((r) => srv.listen(0, () => r()));
  t.after(() => { srv.close(); srv.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const url = `http://localhost:${/** @type {any} */ (srv.address()).port}`, open = { action: 'open', url: `${url}/` };
  const send = [{ action: 'fill', target: 'N', value: '1' }, { action: 'click', target: 'Cancel it' }];
  const q = qa(dir, [], url), judge = (check) => { q.req('FR-1').qa = check; return q.check('FR-1'); };
  assert.match(await judge({ kind: 'browser', steps: [open], expect: 'Cancel it' }), /FR-1 VERIFIED/, 'capitals made by CSS');
  assert.match(await judge({ kind: 'browser', steps: [open], expect: 'Bob 2 people' }), /FR-1 VERIFIED/, 'the end of a long page, two cells of a table');
  assert.match(await judge({ kind: 'browser', steps: [open, ...send, ...send], expect: 'Fully booked' }), /FR-1 VERIFIED/, 'the same answer twice is an answer');
  assert.match(await judge({ kind: 'http', method: 'POST', url: `${url}/`, body: 'n=1', expect: 'Fully booked' }), /FR-1 VERIFIED/, 'a form, sent as a form');
  assert.equal(types.at(-1), 'application/x-www-form-urlencoded');
  const said = await judge({ kind: 'browser', steps: [open, ...send], expect: 'Sold out' });
  assert.match(said, /NOT verified[\s\S]*fill N = 1; click Cancel it\. Then it must show "Sold out"/);
  assert.match(await judge({ kind: 'http', url: `${url}/nothing`, expect: 'Sold out' }), /NOT verified \(QA http\): HTTP 200, expected text NOT found\n(?!.*<)/, 'words, not the style sheet');
  assert.match(await judge({ kind: 'http', method: 'POST', url: `${url}/`, body: 'n=1', expect: 'Welcome' }), /NOT verified/, 'a refusal without the words of the spec stays a failure');
});

test('a button that does nothing is still a fault', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const { dir, url } = await app(t), q = qa(dir, [], url);
  const dead = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><title>D</title><p>Saved</p><button type="button">Save</button>'); });
  await new Promise((r) => dead.listen(0, () => r()));
  t.after(() => { dead.close(); dead.closeAllConnections(); });
  q.req('FR-1').qa = { kind: 'browser', steps: [{ action: 'open', url: `http://localhost:${/** @type {any} */ (dead.address()).port}/` }, { action: 'click', target: 'Save' }], expect: 'Saved' };
  assert.match(await q.check('FR-1'), /NOT verified[\s\S]*changed nothing/);
});

test('a check that describes the page in a sentence is made to look for the text on it', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const { dir, url } = await app(t);
  const q = qa(dir, [[
    { id: 'FR-1', kind: 'http', url: `${url}/`, expect: 'The home page lists all bookings with name, date and number of people.' },
    { id: 'FR-2', kind: 'browser', steps: booking(url), expect: 'The page shows the new booking for "Rahim" in the list.' },
    { id: 'FR-3', kind: 'browser', steps: booking(url, '2020-01-01'), expect: 'The page says "Date is in the past" and no booking for \'Past Guest\' is added.' },
  ], [], [{ id: 'FR-1', kind: 'http', url: `${url}/`, expect: 'Enter booking' }, { id: 'FR-2', kind: 'http', url: `${url}/`, expect: 'not asked for' }]], url);
  await writeQaChecks(q.session, '# Bookings\n- FR-1: the page lists bookings\n- FR-2: a form adds one\n- FR-3: a past date is refused and the page says "Date is in the past"\n', 'x');
  assert.equal(q.asked.length, 3, 'only the sentence that quotes nothing is written again');
  assert.equal(q.req('FR-2').qa.kind, 'browser', 'a check that was fine is not replaced');
  assert.deepEqual([q.req('FR-3').qa.expect, q.req('FR-3').qa.forbid], ['Date is in the past', 'Past Guest']);
  for (const id of ['FR-1', 'FR-2', 'FR-3']) assert.match(await q.check(id), new RegExp(`^${id} VERIFIED`), id);
});

test('a taken text still fails an app that does not show it', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const { dir, url } = await app(t);
  const q = qa(dir, [[
    { id: 'FR-1', kind: 'browser', steps: booking(url), expect: 'The page shows "Rahim" and "2 people" in the list.' },
    { id: 'FR-2', kind: 'browser', steps: booking(url), expect: 'The page says "Saved" and no booking for "Rahim" is shown.' },
    { id: 'FR-3', kind: 'http', url: `${url}/`, expect: 'The page shows every booking of the day.' },
  ]], url);
  await writeQaChecks(q.session, '# Bookings\n- FR-1: a\n- FR-2: b\n- FR-3: c\n', 'x');
  assert.match(await q.check('FR-1'), /NOT verified[\s\S]*must show "Rahim" and "2 people"/);
  assert.match(await q.check('FR-2'), /NOT verified/);
  assert.equal(q.req('FR-3').qa, undefined, 'a sentence nobody corrected is no check, and proves nothing');
});

test('text that only looks like a sentence is left as it is', () => {
  const { isDescription, withPageText } = require('../src/main/qa-expect');
  for (const text of ['Date is in the past', 'Fully booked', 'Marta & Jules', 'Your order was saved', 'No bookings yet', 'Welcome back, Rahim!', 'The end', '2026-12-30']) assert.equal(isDescription(text), false, text);
  assert.equal(isDescription('The list is empty and no items are shown', 'then the page says "The list is empty and no items are shown"'), false, 'the specification quotes it');
  assert.equal(withPageText({ expect: 'The page shows the list of users.' }), null);
  assert.equal(withPageText({ expect: "The page does not show Ben's note 'top secret'.", negative: true }).forbid, 'top secret');
});

test('a wish written as a step joins what the last page must show', () => {
  const { withPageText } = require('../src/main/qa-expect');
  const open = { action: 'open', url: 'http://localhost:1/' }, click = { action: 'click', target: 'Add' };
  const c = withPageText({ steps: [open, click, { action: 'expectVisible', target: 'text=Fully booked' }], expect: 'Bookings' });
  assert.deepEqual([c.steps, c.expect, c.also], [[open, click], 'Bookings', ['Fully booked']]);
  assert.deepEqual(withPageText({ steps: [open, { action: 'assertText', text: 'Draft' }, click], expect: 'Bookings' }).steps, [open, click], 'one in the middle says nothing about the last page');
  for (const step of [{ action: 'teleport', target: 'Add' }, { action: 'expectNotVisible', target: 'text=Rahim' }, { action: 'expectVisible', target: '#row' }]) assert.equal(withPageText({ steps: [open, step], expect: 'Bookings' }), null, step.action);
});

test('the sentences a small model really wrote give the text that was meant', () => {
  const { withPageText } = require('../src/main/qa-expect'), of = (expect) => { const c = withPageText({ expect }); return c && [c.expect, c.forbid]; };
  assert.equal(of('The home page lists all bookings, each showing a name, a date and a number of people.'), null);
  assert.deepEqual(of('The booking "QA Party" with date 2099-01-01 and 4 people appears in the list of bookings after reload.'), ['QA Party', undefined]);
  assert.deepEqual(of('The page shows "Date is in the past" and no booking named "Past Party" is added.'), ['Date is in the past', 'Past Party']);
  assert.deepEqual(of('The page shows "Date is in the past", and separately, no booking named "Past Party" is added (conditions checked independently, not as one literal sentence).'), ['Date is in the past', 'Past Party']);
  assert.deepEqual(of('The second booking is refused and the page shows "Fully booked".'), ['Fully booked', undefined]);
  assert.deepEqual(of('The page shows "Fully booked" and no booking named "Big Group B" appears in the list.'), ['Fully booked', 'Big Group B']);
});

// All seven requirements were proven again after the last change; then DROPs removed its own tmp-check.js, and the card said 0 of 7.
test('removing the throwaway script of the last check does not take back a proof', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-proof-'));
  try {
    fs.writeFileSync(path.join(dir, 'users.js'), 'exports.a = 1;\n'); fs.writeFileSync(path.join(dir, 'tmp-check.js'), 'x\n');
    const proven = sourceFingerprint(dir);
    fs.rmSync(path.join(dir, 'tmp-check.js'));
    assert.equal(sourceFingerprint(dir), proven);
    fs.writeFileSync(path.join(dir, 'users.js'), 'exports.a = 2222;\n');
    assert.notEqual(sourceFingerprint(dir), proven, 'a change of the work still does');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// All of these were really written by a free model about one right booking app, which then spent ten of its fifteen minutes on them.
test('a check that no right app can pass is written again, not held against the app', () => {
  const { withPageText } = require('../src/main/qa-expect'), base = 'http://localhost:4601';
  const spec = 'FR-5: a Cancel button removes a booking. FR-6: Bookings are kept in data.json and survive a restart.';
  const add = [{ action: 'open', url: base }, { action: 'fill', target: 'label=Name', value: 'Pat' }, { action: 'click', target: 'Add' }];
  assert.equal(withPageText({ kind: 'browser', steps: add, expect: 'Canceller', forbid: 'Canceller' }, spec), null, 'there and not there at once');
  assert.equal(withPageText({ kind: 'browser', negative: true, steps: add, expect: 'Pat', forbid: 'Pat' }, spec), null);
  const xss = withPageText({ kind: 'browser', negative: true, steps: add, expect: '<script>x=1</script>', forbid: 'x=1' }, spec);
  assert.deepEqual([xss.expect, xss.forbid], ['<script>x=1</script>', ''], 'shown as text is the proof');
  const file = { action: 'open', url: `${base}/data.json` };
  assert.deepEqual(withPageText({ kind: 'browser', steps: [...add, file], expect: 'Pat' }, spec).steps, add, 'a right app does not hand out its data file');
  assert.equal(withPageText({ kind: 'http', url: file.url, expect: 'Pat' }, spec), null);
  assert.equal(withPageText({ kind: 'browser', steps: [...add, file], expect: 'Pat' }, 'GET /data.json returns all bookings').steps.length, 4, 'unless the specification has it as an address');
  assert.equal(withPageText({ kind: 'http', negative: true, url: file.url, expect_status: 404, expect: '' }, spec).url, file.url, 'an attack may ask for it');
  const fine = { kind: 'browser', steps: add, expect: 'Date is in the past', forbid: 'Pat' };
  assert.deepEqual(withPageText(fine, spec), fine);
});

test('a forbidden name left by an earlier check is no fault, one that this check added is', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const { dir, url } = await app(t);
  fs.writeFileSync(path.join(dir, 'data.json'), '["Big Group One"]');
  const steps = (day) => booking(url, day).map((st) => (st.value === 'Rahim' ? { ...st, value: 'Big Group' } : st));
  const q = qa(dir, [], url), judge = (check) => { q.req('FR-1').qa = check; return q.check('FR-1'); };
  assert.match(await judge({ kind: 'browser', steps: steps('2020-01-01'), expect: 'Date is in the past', forbid: 'Big Group' }), /^FR-1 VERIFIED/, 'refused; the other name was there before');
  assert.match(await judge({ kind: 'browser', steps: steps('2031-01-01'), expect: 'Enter booking', forbid: 'Big Group' }), /NOT verified[\s\S]*forbidden text SHOWN/, 'this one was taken');
  assert.match(await judge({ kind: 'browser', steps: [{ action: 'open', url: `${url}/` }], expect: 'Enter booking', forbid: 'Big Group One' }), /NOT verified/, 'a text it did not type must not be there at all');
});
