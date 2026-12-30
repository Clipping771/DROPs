const test = require('node:test');
const assert = require('node:assert');
const { withStepCodes, stepCodes, testCounts, commandParts, verdict, settledBy } = require('../src/main/check-verdict');
const { recordVerification } = require('../src/main/agent-evidence');
const { notePlan, planProblems } = require('../src/main/harness-discipline');
const guards = require('../src/main/guards');

const TAP = (pass, fail) => `TAP version 13\n1..${pass + fail}\n# tests ${pass + fail}\n# pass ${pass}\n# fail ${fail}\n`;
const run = (command, output, isError = false) => verdict({ command, output, isError, isCheck: (p) => guards.isVerificationCommand(p) });

test('test summaries of the common runners', () => {
  assert.deepStrictEqual(testCounts(TAP(6, 3)), { pass: 6, fail: 3 });
  assert.deepStrictEqual(testCounts('ℹ tests 2\nℹ pass 2\nℹ fail 0\n'), { pass: 2, fail: 0 });
  assert.deepStrictEqual(testCounts('Tests:       1 failed, 4 passed, 5 total'), { pass: 4, fail: 1 });
  assert.deepStrictEqual(testCounts('      Tests  2 failed | 9 passed (11)'), { pass: 9, fail: 2 });
  assert.deepStrictEqual(testCounts('=== 1 failed, 7 passed in 0.31s ==='), { pass: 7, fail: 1 });
  assert.deepStrictEqual(testCounts('  5 passing (20ms)\n  1 failing'), { pass: 5, fail: 1 });
  assert.strictEqual(testCounts('built in 3s'), null);
});

test('a command line is split outside of quotes only', () => {
  assert.deepStrictEqual(commandParts('npm test; node -e "a; b && c" && echo x').map((p) => p.text), ['npm test', 'node -e "a; b && c"', 'echo x']);
});

test('failed tests are a failure, whatever the last command of the line returned', () => {
  const v = run('node --test test/a.test.js 2>&1 | Select-Object -Last 40; Write-Host "EXIT=$LASTEXITCODE"', TAP(6, 3) + 'EXIT=1\n');
  assert.strictEqual(v.passed, false);
  assert.strictEqual(v.hiddenFail, true);
  assert.deepStrictEqual(v.checks, ['node --test test/a.test.js']);
});

test('a printed exit code shows that a build in the middle of the line failed', () => {
  const v = run('npm run build; echo build_exit:$LASTEXITCODE', 'x\nbuild_exit:1\n');
  assert.deepStrictEqual([v.passed, v.hiddenFail], [false, true]);
  assert.strictEqual(run('npm run build; echo build_exit:$LASTEXITCODE', 'x\nbuild_exit:0\n').passed, true);
});

test('passed tests stay passed when another command of the line fails', () => {
  assert.strictEqual(run('npm run test; git show HEAD:nope.js', TAP(4, 0) + 'fatal: bad path', true).passed, true);
  assert.strictEqual(run('npm run test; npm run build', TAP(4, 0) + 'build error', true).passed, false, 'the build is a check too');
  assert.strictEqual(run('npm run test', TAP(4, 0) + 'crash after the tests', true).passed, false);
  for (const rest of ['exit 1', './deploy.sh', 'node migrate.js', 'git push', 'git status; exit 1'])
    assert.strictEqual(run(`npm run test; ${rest}`, TAP(4, 0), true).passed, false, `${rest} may be the failure`);
});

test('a failed check is settled by a later pass of the same check, not by another one', () => {
  assert.ok(settledBy(['npm run test'], ['npm run test']));
  assert.ok(settledBy(['node --test test/a.test.js'], ['npm run test']), 'the whole suite covers one file');
  assert.ok(!settledBy(['npm run test'], ['node --test test/a.test.js']), 'one file does not cover the suite');
  assert.ok(!settledBy(['npm run build'], ['npm run test']));
  assert.ok(!settledBy([], ['npm run test']));
});

test('the run ends verified after the same check passed on another command line', () => {
  const data = {}, r = { startedAt: Date.now() - 5 };
  const step = (command, output, isError) => { const v = run(command, output, isError); recordVerification(data, r, { command, output, passed: v.passed, parts: v.checks }); return r.lastVerify; };
  assert.strictEqual(step('npm run test; git status --short', TAP(3, 1), false), 'fail');
  assert.strictEqual(step('npm run lint', 'ok', false), 'fail', 'lint says nothing about the tests');
  assert.strictEqual(step('npm run test 2>&1 | Select-Object -Last 5', TAP(4, 0), false), 'pass');
  assert.deepStrictEqual(data.unresolvedIssues, []);
});

test('an empty test suite is named as such and settled by any later check that passes', () => {
  const data = {}, r = { startedAt: Date.now() - 5 };
  recordVerification(data, r, { command: 'npm run test', output: TAP(0, 0), passed: false, parts: ['npm run test'], empty: true });
  assert.match(data.unresolvedIssues[0], /no tests at all/);
  recordVerification(data, r, { command: 'node verify.js', output: 'all ok', passed: true, parts: ['node verify.js'] });
  assert.strictEqual(r.lastVerify, 'pass');
});

test('"# fail 0" is never quoted as the reason of a failure', () => {
  const data = {}, r = {};
  recordVerification(data, r, { command: 'npm run build', output: '# fail 0\nError: no such module', passed: false });
  assert.match(data.unresolvedIssues[0], /no such module/);
});

test('a plan step that gets an ID later, or loses it, is still the same step', () => {
  const r = { work: 3, editedFiles: new Set(['src/cart.js']) };
  const say = (...todos) => notePlan(r, [], todos);
  say({ content: 'Fix cart total', status: 'in_progress', id: 'step-1' }, { content: 'Add tests', status: 'pending', id: 'step-2' });
  r.work++;
  say({ content: 'Fix cart total', status: 'completed' }, { content: 'Add tests', status: 'completed' });
  assert.deepStrictEqual(planProblems(r).dropped, []);
  say({ content: 'Fix cart total', status: 'completed', id: 'fix' });
  assert.deepStrictEqual(planProblems(r).dropped, []);
});

test('a step that is really removed without being done is still reported', () => {
  const r = { work: 1 };
  notePlan(r, [], [{ content: 'Write parser', status: 'completed', id: 'a' }, { content: 'Handle nested quotes', status: 'pending', id: 'b' }]);
  notePlan(r, [], [{ content: 'Write parser', status: 'completed', id: 'a' }]);
  assert.deepStrictEqual(planProblems(r).dropped, ['Handle nested quotes']);
});

test('a project without tests: its empty test run says nothing, the other check of the line does', () => {
  const line = (command, output) => verdict({ command, output, isError: false, empty: true, isCheck: (p) => guards.isVerificationCommand(p, [], ['check.js']) });
  const both = line('node check.js; echo "check exit: $LASTEXITCODE"; npm run test', 'fine\ncheck exit: 0\n' + TAP(0, 0));
  assert.deepStrictEqual([both.passed, both.checks], [true, ['node check.js']]);
  assert.strictEqual(line('node check.js; echo "check exit: $LASTEXITCODE"; npm run test', 'bad\ncheck exit: 1\n' + TAP(0, 0)).passed, false);
  assert.strictEqual(line('npm run test', TAP(0, 0)).passed, false, 'alone it proves nothing');
});

test('a script that showed the bug before the fix and was deleted does not stay a failed check', () => {
  const data = { projectDir: __dirname }, r = { startedAt: Date.now() - 5 };
  recordVerification(data, r, { command: 'node reproduce-bug.js', output: 'FAIL: went to -1', passed: false, parts: ['node reproduce-bug.js'] });
  recordVerification(data, r, { command: 'node check-verdict.test.js', output: 'Error', passed: false, parts: ['node check-verdict.test.js'] });
  assert.strictEqual(r.lastVerify, 'fail');
  recordVerification(data, r, { command: 'node other.js', output: 'ok', passed: true, parts: ['node other.js'] });
  assert.deepStrictEqual(data.verificationChecks.filter((c) => c.failure).map((c) => c.display), ['node check-verdict.test.js'], 'a script that is still there must pass');
});

test('loop guard: deleting and writing a check script again is not going in circles', () => {
  const g = new guards.LoopGuard(), file = { path: 'verify.js', content: 'x' };
  for (let i = 0; i < 3; i++) {
    for (const [name, input] of [['write_file', file], ['delete_file', { path: 'verify.js' }]]) {
      assert.strictEqual(g.check(name, input), null, `${name} round ${i}`);
      g.record(name, input, true);
      g.record('shell', { command: `npm test ${i}` }, false, 'failed');
    }
  }
  const h = new guards.LoopGuard(), edit = { path: 'a.js', old_string: 'a', new_string: 'b' };
  h.record('edit_file', edit, true); h.record('shell', { command: 'npm test' }, false, 'failed');
  assert.match(h.check('edit_file', edit) || '', /already tried this exact edit/);
});

test('checks that printed exit code 0 passed, although a command behind them that only looks failed', () => {
  const isCheck = (p) => /^node (?:cli|bad)\.js/.test(p);
  const line = 'node cli.js repair; echo "exit=$LASTEXITCODE"; node cli.js list; echo "list_exit=$LASTEXITCODE"; Get-FileHash data\\* -Recurse | Select-Object Path';
  const ok = verdict({ command: line, output: 'recovered 7\nexit=0\n1 n1\nlist_exit=0\nGet-FileHash : A parameter cannot be found', isError: true, isCheck });
  assert.equal(ok.passed, true);
  assert.deepEqual(ok.checks, ['node cli.js repair', 'node cli.js list']);
  assert.equal(verdict({ command: line, output: 'exit=0\nboom\nlist_exit=1\n', isError: true, isCheck }).passed, false);
  assert.equal(verdict({ command: 'node cli.js list; echo "exit=$LASTEXITCODE"; node deploy.js', output: 'exit=0\nboom', isError: true, isCheck }).passed, false, 'a script behind it may be the point');
  assert.equal(verdict({ command: 'node cli.js list; Get-FileHash x', output: 'boom', isError: true, isCheck }).passed, false, 'no exit code was seen: nothing is known');
  // Only the part that failed has to pass again.
  const mixed = verdict({ command: 'node cli.js list; echo "a=$LASTEXITCODE"; node bad.js; echo "b=$LASTEXITCODE"', output: 'a=0\nb=1', isError: false, isCheck });
  assert.equal(mixed.passed, false);
  assert.deepEqual(mixed.checks, ['node bad.js']);
});

test('a bare $LASTEXITCODE shows the exit code of the command before it', () => {
  const r = verdict({ command: 'node check.js; $LASTEXITCODE', output: 'nothing to see\n1\n', isError: false, isCheck: (p) => /check\.js/.test(p) });
  assert.equal(r.passed, false);
  assert.equal(verdict({ command: 'node check.js; $LASTEXITCODE', output: 'fine\n0\n', isError: false, isCheck: (p) => /check\.js/.test(p) }).passed, true);
});

test('a number at the start of a line of test output is no exit code', () => {
  const r = verdict({ command: 'npm run test; $LASTEXITCODE', output: `TAP version 13\n1..11\n# pass 11\n# fail 0\n0\n`, isError: false, isCheck: () => false });
  assert.equal(r.passed, true);
  assert.equal(verdict({ command: 'node check.js; echo $LASTEXITCODE', output: '1..3 done\n0\n', isError: false, isCheck: (p) => /^node/.test(p) }).passed, true);
});

test('programs in the middle of a plain PowerShell line print their exit code; anything unusual stays untouched', () => {
  const w = withStepCodes('node a.js; npm run test; echo "x;y"');
  assert.deepEqual(w.steps, ['node a.js']);
  assert.match(w.command, /node a\.js; Write-Host .*npm run test; echo "x;y"$/);
  for (const same of ['npm test', 'node a.js; echo $LASTEXITCODE', 'node a.js; if ($?) { npm test }', 'for ($i=0;$i -lt 3;$i++) { node a.js }', 'node a.js && node b.js; ls', "@'\nnode a.js; x\n'@ | node", 'node -e "a \\"b; c\\""; npm test', 'node "a.js; ls'])
    assert.equal(withStepCodes(same).command, same, same);
});

test('the printed codes are the real ones, and the exit code of the line stays', { skip: process.platform !== 'win32', timeout: 60_000 }, async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), tools = require('../src/main/tools');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-steps-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'ok.js'), 'console.log("fine")'); fs.writeFileSync(path.join(root, 'bad.js'), 'process.exit(3)');
  const ctx = { root, readFiles: new Map(), procs: {} };
  const run = async (command) => (await tools.prepare(ctx, 'shell', { command })).run(() => {});
  const r = await run('node ok.js; node bad.js; node ok.js');
  assert.deepEqual(r.steps.map((x) => x.code), [0, 3]);
  assert.equal(r.isError, false);
  assert.equal((await run('node ok.js; node bad.js')).isError, true);
  // A program that is not there must not inherit the 0 of the one before it.
  const none = await run('node ok.js; pytest x; echo end');
  assert.deepEqual(none.steps.filter((x) => /pytest/.test(x.text) && x.code === 0), []);
  const line = 'node bad.js; npm run test; echo done';
  const v = verdict({ command: line, output: '# tests 0', isError: false, empty: true, isCheck: (p) => /^node/.test(p), steps: [{ text: 'node bad.js', code: 3 }] });
  assert.equal(v.passed, false);
  assert.equal(verdict({ command: line, output: '# tests 0', isError: false, empty: true, isCheck: (p) => /^node/.test(p), steps: [{ text: 'node bad.js', code: 0 }] }).passed, true);
  assert.deepEqual(stepCodes(['node a.js'], 'x\n[step 1: exit code 0]\r\ny'), [{ text: 'node a.js', code: 0 }]);
});

test('an error shown on purpose in the middle of a line does not undo tests that passed', () => {
  const isCheck = (p) => /^node/.test(p), line = 'npm run test; node cli.js remove 99; node cli.js list', out = '# pass 2\n# fail 0\nNo note 99\n';
  const v = verdict({ command: line, output: out, isError: false, isCheck, steps: [{ text: 'npm run test', code: 0 }, { text: 'node cli.js remove 99', code: 1 }] });
  assert.deepEqual([v.passed, v.hiddenFail, v.checks], [true, false, ['npm run test', 'node cli.js list']]);
  assert.equal(verdict({ command: 'node check.js; node cli.js list', output: 'boom', isError: false, isCheck, steps: [{ text: 'node check.js', code: 1 }] }).passed, false, 'without tests it is a failure');
  assert.equal(verdict({ command: 'npm test; node a.js; echo $LASTEXITCODE', output: '# pass 2\n# fail 0\n1\n', isError: false, isCheck }).passed, false, 'the model looked at this code itself');
});

test('a program that refuses a wrong input with its own message is no failed check, and no passed one', () => {
  const isCheck = (p) => /^node/.test(p);
  const v = (command, output, x = {}) => { const r = verdict({ command, output, isError: false, isCheck, ...x }); return r.passed ? 'passed' : r.shown ? 'shown' : 'failed'; };
  assert.equal(v('node cli.js remove 99; echo "exit=$LASTEXITCODE"', 'No note 99\nexit=1\n'), 'shown');
  assert.equal(v('node cli.js remove 99', 'No note 99\n', { isError: true }), 'shown', 'alone on the line');
  assert.equal(v('npm test; node cli.js remove 99; echo "exit=$LASTEXITCODE"', '# pass 2\n# fail 0\nNo note 99\nexit=1\n'), 'passed', 'the tests decide');
  assert.equal(v('npm test; node cli.js remove 99', '# pass 2\n# fail 0\nNo note 99\n', { isError: true }), 'passed');
  // Everything that may be a real fault stays one.
  assert.equal(v('npm test; node cli.js remove 99', '# pass 1\n# fail 1\nNo note 99\n', { isError: true }), 'failed', 'a test failed');
  assert.equal(v('node cli.js remove 99', "cli.js:4\nTypeError: x is not a function\n    at run (C:\\p\\cli.js:4:9)\n", { isError: true }), 'failed', 'it crashed');
  assert.equal(v('python cli.py x', 'Traceback (most recent call last):\nKeyError: 1', { isError: true, isCheck: () => true }), 'failed');
  assert.equal(v('node cli.js add milk', '', { isError: true }), 'failed', 'it said nothing');
  assert.equal(v('node main.js', 'something is wrong', { isError: true }), 'failed', 'no input was given');
  assert.equal(v('node tmp-check.js all', '2 names are wrong', { isError: true }), 'failed', 'a check script');
  assert.equal(v('node src/verify.js a', 'bad total', { isError: true }), 'failed');
  assert.equal(v('node -e "process.exit(1)" x', 'wrong', { isError: true }), 'failed');
  assert.equal(v('node cli.js run', 'FAIL two of three', { isError: true }), 'failed');
  assert.equal(v('npm test; node cli.js remove 99', '[command stopped by user]\n> node --test\n', { isError: true }), 'failed', 'stopped in the tests');
  assert.equal(v('npm test; node cli.js remove 99', 'No note 99\n', { isError: true }), 'failed', 'the tests gave no result');
  assert.equal(v('node check.js; echo $LASTEXITCODE; node cli.js remove 99; echo $LASTEXITCODE', 'oh\n1\nNo note 99\n1\n'), 'failed', 'a real one beside it');
});

test('a check whose exit code nobody saw is neither passed nor failed', () => {
  const isCheck = (p) => guards.isVerificationCommand(p, [], ['a.js']);
  const v = (command, output = 'x', o = {}) => { const r = verdict({ command, output, isError: false, isCheck, ...o }); return r.passed ? 'passed' : r.unknown ? 'unknown' : 'failed'; };
  for (const c of ['npm test | Out-Null; echo done', 'cmd /c "npm test & exit 0"', 'npm test; if ($?) { echo yes } else { echo no }', '$r = npm test; echo $r', 'npm test || true', 'bash -c "npm test; true"',
    'npx tsc --noEmit; echo done', 'npm run test 2>&1 | findstr x', 'npm test; npm run lint', 'node a.js; ls'])
    assert.equal(v(c), 'unknown', c);
  for (const c of ['npm test', 'cmd /c "cd web && npm test"', 'cmd /c npm test', 'npm test && echo ok', 'cd web; npm test', 'npm run build 2>&1 | Select-Object -Last 3', 'echo y | npm test'])
    assert.equal(v(c), 'passed', c);
  assert.deepEqual(verdict({ command: 'npm run lint; npm run build', output: 'x', isError: false, isCheck }).checks, ['npm run build'], 'only what was seen is proven');
  assert.equal(v('npm test | Out-Null; echo done', 'x', { steps: [{ text: 'npm test | Out-Null', code: 0 }] }), 'passed', 'its code was printed');
  // The runner's own summary is as good as an exit code, and a Unix pipe hides the code.
  assert.equal(v('npm test | tail -3', '# pass 2\n# fail 0\n', { pipesHide: true }), 'passed');
  assert.equal(v('npm run build | tail -3', 'x', { pipesHide: true }), 'unknown');
  assert.equal(v('npm test; npm run lint', 'x', { steps: [{ text: 'npm test', code: 1 }] }), 'failed');
});

test('in bash the parts of a plain line print their codes too; pipes, loops and "&" stay untouched', () => {
  const w = withStepCodes('node a.js; npm run test; echo done', 'bash');
  assert.deepEqual(w.steps, ['node a.js', 'npm run test']);
  assert.match(w.command, /^node a\.js; printf .*npm run test; printf .*; echo done$/);
  for (const same of ['npm test', 'node a.js; echo $?', 'node a.js | tail -1; ls', 'node s.js & sleep 1; ls', 'for i in 1 2; do node a.js; done', 'if true; then node a.js; fi', 'find . -exec node {} \\; ; ls', 'set -e; node a.js; ls'])
    assert.equal(withStepCodes(same, 'bash').command, same, same);
});

test('bash prints the real codes and keeps the exit code of the line', { skip: process.platform === 'win32' }, () => {
  const w = withStepCodes('node -e "process.exit(0)"; node -e "process.exit(3)"; node -e "process.exit(4)"', 'bash');
  const r = require('node:child_process').spawnSync('/bin/sh', ['-c', w.command], { encoding: 'utf8' });
  assert.deepEqual(stepCodes(w.steps, r.stdout).map((x) => x.code), [0, 3]);
  assert.equal(r.status, 4);
});
