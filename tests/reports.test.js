// Benchmark reports, the second-model check, and two gaps in the shell guard and the secret filter.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

test('a task that passes less often is reported, compared with the last run of the same model', () => {
  const { computeRegressions } = require('../bench/dashboard');
  const run = (file, model, passes) => ({ file, date: file, model, results: passes.map((pass) => ({ task: 'login', pass })) });
  const change = (...runs) => computeRegressions(runs).map((e) => [e.regressed, e.fixed, e.counts.login]);
  assert.deepEqual(change(run('1', 'm', [true, true, false]), run('2', 'm', [false, false, false])), [[['login'], [], '2/3 → 0/3']]);
  assert.deepEqual(change(run('1', 'm', [true, true, false]), run('2', 'm', [false, false, true])), [[['login'], [], '2/3 → 1/3']]);
  assert.deepEqual(change(run('1', 'm', [false, true]), run('2', 'm', [true, true])), [[[], ['login'], '1/2 → 2/2']]);
  assert.deepEqual(change(run('1', 'm', [true]), run('2', 'other', [false]), run('3', 'm', [true])), [], 'two models are no regression');
});

test('a second result of the same day does not replace the first', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-reports-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { saveResults, summarizeResults } = require('../evals/run');
  for (const model of ['one', 'two', 'three']) saveResults(summarizeResults([], { date: '2026-12-26', commit: 'abc', model }), dir);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).model).sort(), ['one', 'three', 'two']);
});

test('commands that throw work away are known; a password in a sentence or in code is hidden', () => {
  const { assessCommand, redact } = require('../src/main/shell');
  for (const command of ['git stash drop', 'git stash clear', 'git checkout .', 'git checkout -- .', 'git restore .']) assert.ok(assessCommand(command).dangerous, command);
  for (const command of ['git stash', 'git stash pop', 'git checkout main', 'git restore --staged .', 'git checkout .github/x.yml']) assert.ok(!assessCommand(command).dangerous, command);
  for (const text of ['my password is hunter22x', 'amar password holo hunter22x', 'const dbPassword = "Zk81mqP0x";']) assert.ok(!/hunter22x|Zk81mqP0x/.test(redact(text).text), text);
  for (const text of ['The password is required', 'const password = "test-pass-1";', 'const passed = 12345678;', "const passLabel = 'Password';", 'password is at least 8 characters']) assert.equal(redact(text).text, text);
});
