// The result card's facts: the state comes from what ran and what changed, never from the model's words.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { turnResult, checkName, passedTests, notePoints } = require('../src/main/turn-result');

const turn = { at: 1000, files: { 'a.js': {} } };
const run = (o = {}) => ({ edited: true, verifiedAfterEdit: true, diagErrors: new Map(), ...o });
const pass = { display: 'npm run test', failure: null, checkedAt: 2000, toolId: 't1', tests: 12 };
const fail = { display: 'npm run build', failure: 'error TS1', checkedAt: 2000, toolId: 't2' };
const state = (o) => turnResult({ turn, run: run(), checks: [], ...o })?.state;

test('verified needs a check that passed in this turn, after the last change, with nothing left open', () => {
  assert.deepEqual(turnResult({ turn, run: run(), checks: [pass] }), { state: 'verified', files: 1, checks: [{ text: 'npm run test', name: 'Tests', ok: true, toolId: 't1', tests: 12 }], open: [] });
  assert.equal(state({}), 'untested');
  assert.equal(state({ checks: [{ ...pass, checkedAt: 500 }] }), 'untested', 'a check from an earlier turn proves nothing');
  const old = turnResult({ turn, run: run({ verifiedAfterEdit: false }), checks: [pass] });
  assert.equal(old.state, 'untested');
  assert.equal(old.checks[0].old, true, 'it ran before the last change');
  assert.equal(state({ checks: [pass], notes: ['\n\n> **DROPs:** not done or not checked:\n> - the page was never opened\n>\n> Care.'] }), 'untested');
  assert.equal(state({ checks: [pass], requirements: [{ status: 'verified', evidence: { at: 1500 } }, { status: 'unverified' }] }), 'untested');
  assert.equal(state({ requirements: [{ status: 'verified', evidence: { at: 1500 } }] }), 'verified');
});

test('a failure, missing work and a stop are each said plainly', () => {
  assert.equal(state({ checks: [pass, fail] }), 'failed');
  assert.equal(turnResult({ turn, run: run(), checks: [pass, fail] }).checks[0].ok, false, 'the failure comes first');
  assert.equal(state({ checks: [pass], run: run({ diagErrors: new Map([['a.js', 'x']]) }) }), 'failed');
  assert.equal(state({ checks: [pass], run: run({ uiIssue: 'blank page' }) }), 'unfinished');
  assert.equal(state({ checks: [pass], run: run({ planLabeled: true }) }), 'unfinished');
  assert.equal(state({ checks: [pass], error: true }), 'unfinished');
  assert.equal(state({ checks: [pass], stopped: true }), 'stopped');
  assert.equal(turnResult({ turn: { at: 1000, files: {} }, run: run({ edited: false }), checks: [fail] }).state, 'failed', 'also when no file changed');
});

test('unfinished work names the next open step and how many are left', () => {
  const todos = [{ content: 'Rules', status: 'completed' }, { content: 'Lighting', status: 'pending' }, { content: 'Text sizes', status: 'in_progress' }];
  assert.equal(turnResult({ turn, run: run(), checks: [pass], error: true, why: 'The model server did not answer.\nat line 3', todos }).why, 'The model server did not answer.', 'the card can say what went wrong');
  assert.equal(turnResult({ turn, run: run(), checks: [pass], why: 'old', todos }).why, undefined, 'only for work that an error ended');
  const r = turnResult({ turn, run: run(), checks: [pass], error: true, todos });
  assert.deepEqual([r.state, r.left, r.error], ['unfinished', { done: 1, total: 3, next: 'Text sizes' }, true]);
  assert.equal(turnResult({ turn, run: run(), checks: [pass], todos }).left, undefined, 'a verified turn does not list old plan steps');
});

test('each requirement is listed with its state, the open ones first', () => {
  const r = turnResult({ turn, run: run(), checks: [pass], requirements: [{ id: 'a', text: 'Saves', status: 'verified', evidence: { at: 1500 } },
    { id: 'b', text: 'Loads', status: 'unverified' }, { id: 'c', status: 'failed' }] });
  assert.deepEqual(r.requirements, { verified: 1, total: 3, items: [{ text: 'Loads', status: 'open' }, { text: 'c', status: 'failed' }, { text: 'Saves', status: 'verified' }] });
});

test('a plain answer, an error or a stop with nothing to show gets no card', () => {
  const empty = { turn: { at: 1000, files: {} }, run: run({ edited: false }) };
  assert.equal(turnResult(empty), null);
  assert.equal(turnResult({ ...empty, stopped: true }), null);
  assert.equal(turnResult({ ...empty, error: true, notes: ['x'] }), null);
  assert.equal(turnResult({ ...empty, run: run({ edited: false, noChangeLabeled: true }), notes: ['\n\n> **DROPs:** no file was changed in this reply.'] }).state, 'unfinished');
  assert.equal(turnResult(), null);
});

test('a check is named by what it checked, not by the shell around it', () => {
  const names = { '$e0=$error.Count; node scripts/sim-ai.mjs 2>&1 | Select-Object -First 20; Write-Output $?': 'sim-ai.mjs',
    'Remove-Item -Force -ErrorAction SilentlyContinue exp-log.txt; $t0=Get-Date; node exp-pipe.mjs': 'exp-pipe.mjs',
    "foreach($f in @('a.mjs','b.mjs')){ foreach($n in @(3,5)){ node $f $n } }": 'Quick script', 'npm test': 'Tests', 'cd web && npm run test:unit -- --run': 'Tests',
    'node --test tests/a.test.js': 'Tests', 'python -m pytest -q': 'Tests', 'npx tsc --noEmit': 'Type check', 'npm run lint': 'Lint', 'npm run build 2>&1': 'Build', 'npm run sim': 'sim',
    'node build.mjs': 'build.mjs', 'node -e "1"': 'Quick script', 'Remove-Item build': 'Command', 'Get-Content node.txt': 'Command', '': 'Command' };
  for (const [command, name] of Object.entries(names)) assert.equal(checkName(command), name, command);
});

test('text is short and redacted, and test counts come from real runner output', () => {
  const r = turnResult({ turn, run: run(), checks: [{ ...fail, display: `x ${'y'.repeat(200)}`, failure: 'password=hunter2secret '.repeat(30) }] });
  assert.ok(r.checks[0].text.length <= 80 && r.checks[0].why.length <= 160);
  assert.deepEqual(notePoints('> **DROPs:** no file was changed.'), ['no file was changed.']);
  assert.equal(passedTests('# tests 13\n# pass 12\n# fail 1'), 12);
  assert.equal(passedTests('\u2139 tests 4\n\u2139 pass 4'), 4);
  assert.equal(passedTests('Test Suites: 2 passed, 2 total\nTests:       1 skipped, 9 passed, 10 total'), 9);
  assert.equal(passedTests(' Test Files  3 passed (3)\n      Tests  21 passed (21)'), 21);
  assert.equal(passedTests('===== 7 passed in 0.12s ====='), 7);
  assert.equal(passedTests('  5 passing (20ms)'), 5);
  assert.equal(passedTests('built in 2s'), 0);
});

test('work that this turn planned, was asked for or never ran is not called verified', () => {
  const steps = (status) => run({ plan: { steps: new Map([['a', { content: 'Write the export', status }]]) } });
  const open = turnResult({ turn, run: steps('in_progress'), checks: [pass] });
  assert.deepEqual([open.state, open.open], ['untested', ['plan step still open: Write the export']]);
  assert.equal(state({ checks: [pass], run: steps('completed') }), 'verified');
  const three = [1, 2, 3].map((id) => ({ id: `FR-${id}`, text: `r${id}`, status: 'unverified' }));
  const spec = turnResult({ turn, run: run({ specAsked: true }), checks: [pass], requirements: three });
  assert.deepEqual([spec.state, spec.requirements.verified, spec.requirements.total], ['untested', 0, 3]);
  assert.equal(state({ checks: [pass], requirements: three }), 'verified', 'a small change later on is not held to the whole old list');
  assert.equal(state({ checks: [pass], run: run({ unseenAsks: ['export to PDF'] }) }), 'untested');
  assert.equal(state({ checks: [{ ...pass, display: 'npm run lint' }] }), 'untested', 'a clean lint is no proof of behaviour');
  assert.equal(state({ checks: [{ ...pass, display: 'npm run lint' }, pass] }), 'verified');
});

test('a page that was used after the last change is "tried", not "not tested", and never "verified"', () => {
  const used = { ranBehaviorCheck: true, lookedInBrowser: true, played: true };
  const card = (o, more = {}) => turnResult({ turn, run: run({ verifiedAfterEdit: false, ...used, ...o }), checks: [], ...more });
  assert.deepEqual([card({}).state, card({}).tried], ['untested', true]);
  assert.equal(card({ played: false }).tried, undefined, 'opened is not used');
  assert.equal(card({ lookedInBrowser: false }).tried, undefined, 'changed after it was used');
  assert.equal(card({}, { notes: ['\n\n> **DROPs:** not done or not checked:\n> - the plan has 2 unfinished steps\n'] }).tried, undefined);
  assert.equal(card({ uiIssue: 'HTTP 500 on /' }).tried, undefined);
});

test('a line whose test command found no tests is not shown as "Tests"', () => {
  const { recordVerification } = require('../src/main/agent-evidence');
  const data = /** @type {any} */ ({}), state = {}, command = `node -e "if (require('./greet')('a') !== 'A') process.exit(1)"; npm run test`;
  recordVerification(data, state, { command, passed: true, output: 'TAP version 13\n1..0\n# tests 0\n# pass 0\n[exit code 0]' });
  const card = () => turnResult({ turn: { at: 1, files: {} }, run: run(), checks: data.verificationChecks }).checks[0].name;
  assert.equal(card(), 'Quick script');
  recordVerification(data, state, { command, passed: true, output: '# tests 2\n# pass 2\n# fail 0' });
  assert.equal(card(), 'Tests');
});

test('a question is not "failed" because the project has no tests; a change still is', () => {
  const none = { display: 'node -v; npm run test', failure: 'the test command found no tests at all', empty: true, checkedAt: 2000, toolId: 't9' };
  const asked = { turn: { at: 1000, files: {} }, run: run({ edited: false }) };
  assert.equal(turnResult({ ...asked, checks: [none] }), null);
  assert.equal(turnResult({ ...asked, checks: [none, fail] }).state, 'failed', 'a real failure still shows');
  assert.equal(state({ checks: [none] }), 'failed');
});

test('a helper file that was made and deleted again is not counted as a changed file', () => {
  const files = { 'style.css': 'old', [__filename]: null, 'C:/nowhere/gone.tmp.js': null };
  assert.equal(turnResult({ turn: { at: 1000, files }, run: run(), checks: [pass] }).files, 2, 'the changed one and the new one that is still there');
});
