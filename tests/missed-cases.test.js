const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { missedCases, parseCases, caseLines } = require('../src/main/missed-cases');
const { withMissedCases, earlyChallenge, lastCheck } = require('../src/main/agent-completion');

const REQUEST = 'Keep the stock of several warehouses. Removing more than there is fails with "insufficient stock". A warehouse nobody made is an error with the message "unknown warehouse". Totals count all warehouses together.';
const CASE = { do: 'transfer to "nowhere"', expect: 'Error: unknown warehouse', quote: 'A warehouse nobody made is an error' };

function setup(answer, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cases-'));
  fs.writeFileSync(path.join(dir, 'stock.js'), 'module.exports = { add() {} };\n');
  fs.writeFileSync(path.join(dir, 'stock.test.js'), 'test("adds", () => {});\n');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET_THING=do-not-send\n');
  const asked = [], notices = [];
  const session = {
    data: { projectDir: dir, mode: 'yolo', messages: [], requirements: [], lastUserGoal: { full: REQUEST }, verificationChecks: [{ display: 'node --test', failure: null, checkedAt: 5, tests: 1 }] },
    emit: (type, p) => notices.push(p.message),
    requestModel: async (activity, opts) => { asked.push(opts); if (answer instanceof Error) throw answer; return { content: [{ type: 'text', text: answer }], usage: {} }; },
  };
  const t = { text: REQUEST, s: {}, opts: { model: 'm' }, run: { edited: true, verifiedAfterEdit: true, lastVerify: 'pass', startedAt: 1, editedFiles: new Set(['stock.js', 'stock.test.js', '.env']) }, ...over };
  return { dir, session, t, asked, notices, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('missed cases: the answer is read strictly, cases the request backs come first, never more than six', () => {
  const cases = parseCases('Here: ' + JSON.stringify({ cases: [
    { do: 'add 1e9', expect: 'works', quote: 'this is not in the request at all' }, CASE, CASE, { do: 'no expectation' }, null,
  ] }), REQUEST);
  assert.deepEqual(cases.map((c) => [c.act, !!c.quote]), [['transfer to "nowhere"', true], ['add 1e9', false]]);
  assert.match(caseLines(cases), /The request says: "A warehouse nobody made is an error"[\s\S]*Not in the words of the request/);
  assert.equal(parseCases(JSON.stringify({ cases: Array.from({ length: 20 }, (_, i) => ({ do: `case ${i}`, expect: 'x' })) }), REQUEST).length, 6);
  for (const bad of ['', 'no JSON', '{"cases": 3}', '{"cases": [', 'null']) assert.deepEqual(parseCases(bad, REQUEST), []);
});

test('missed cases: the second reader sees request, code and tests, but no sensitive file', async () => {
  const x = setup(JSON.stringify({ cases: [CASE] }));
  try {
    assert.equal((await missedCases(x.session, x.t)).length, 1);
    const prompt = x.asked[0].messages[0].content[0].text;
    assert.match(prompt, /unknown warehouse[\s\S]*## stock\.js[\s\S]*# The tests written for it\n## stock\.test\.js/);
    assert.doesNotMatch(prompt, /do-not-send/);
    assert.deepEqual(x.asked[0].tools, []);
  } finally { x.done(); }
});

test('missed cases: joined to the last check once per run, and alone when no rule calls for one', async () => {
  const x = setup(JSON.stringify({ cases: [CASE] }));
  try {
    const alone = await withMissedCases(x.session, x.t, null);
    assert.match(alone, /^\[DROPs last check\][\s\S]*transfer to "nowhere"[\s\S]*tmp-check\.js/);
    assert.match(alone, /Never remove an error, a check or a limit/, 'a wrong case must not loosen good work');
    assert.equal(await withMissedCases(x.session, x.t, null), null, 'once');
    assert.equal(lastCheck(x.session, x.t), null, 'the run had its last check');
    assert.equal(x.asked.length, 1);
    const both = { ...x.t, run: { ...x.t.run, casesAsked: false, lastChecked: false } };
    const plan = [{ name: 'todo_write', input: { todos: [{ status: 'completed' }] } }];
    const text = await earlyChallenge(x.session, { ...both, text: `${REQUEST} Every name works.` }, plan);
    assert.match(text, /odd ones[\s\S]*transfer to "nowhere"[\s\S]*same script/);
  } finally { x.done(); }
});

test('missed cases: no call without passing tests, for a small request or a sub-agent; a failed call changes nothing', async () => {
  const x = setup(new Error('server is away'));
  try {
    const run = x.t.run;
    assert.equal(await withMissedCases(x.session, { ...x.t, run: { ...run, verifiedAfterEdit: false } }, null), null);
    assert.equal(await withMissedCases(x.session, { ...x.t, run: { ...run, isSubagent: true } }, null), null);
    assert.equal(await withMissedCases(x.session, { ...x.t, text: 'make the button blue', run: { ...run } }, null), null);
    assert.equal(x.asked.length, 0);
    assert.equal(await withMissedCases(x.session, { ...x.t, run: { ...run } }, 'the last check'), 'the last check');
    assert.equal(x.asked.length, 1);
    const ac = new AbortController(); ac.abort();
    await assert.rejects(withMissedCases(x.session, { ...x.t, signal: ac.signal, run: { ...run } }, null), 'Stop is not swallowed');
  } finally { x.done(); }
});

test('last check: a request that must keep behaviour compares the old version with the new one', () => {
  const ask = (text) => { const x = setup(''); try { return lastCheck(x.session, { ...x.t, text }) || ''; } finally { x.done(); } };
  assert.match(ask('Split cart.js into two modules, the behaviour must stay the same.'), /git show HEAD:path/);
  assert.match(ask('Clean up this file, ager moto kaj korbe.'), /compares old and new/);
  assert.doesNotMatch(ask('every link must work'), /git show/);
});
