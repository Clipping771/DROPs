'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadTasks, evaluateTaskChecks, summarizeResults, saveResults, isInfraError, runSuite, parseArgs } = require('../evals/run');

test('evals suite has 20-30 valid golden tasks covering all 6 reliability categories', () => {
  const tasks = loadTasks();
  assert.ok(tasks.length >= 20 && tasks.length <= 30, `expected 20-30 tasks, got ${tasks.length}`);
  const categories = new Set(tasks.map((t) => t.category));
  for (const required of ['bug-fix', 'small-feature', 'refactor', 'test-writing', 'multi-file-edit', 'error-recovery']) {
    assert.ok(categories.has(required), `missing eval category: ${required}`);
  }
  for (const t of tasks) {
    assert.ok(typeof t.prompt === 'string' && t.prompt.length > 10, `${t.id} needs prompt`);
    assert.ok(typeof t.check === 'string' && t.check.length > 0, `${t.id} needs check command`);
    assert.ok(fs.existsSync(t.repoDir), `${t.id} needs repo/ fixture`);
  }
});

test('evals runner evaluates automated checks, summarizes metrics, and writes date+commit results', () => {
  const tasks = loadTasks();
  const bugTask = tasks.find((t) => t.id === 'bug-off-by-one-slice');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-eval-unit-'));
  try {
    fs.cpSync(bugTask.repoDir, tmp, { recursive: true });
    const before = evaluateTaskChecks(tmp, bugTask);
    assert.equal(before.passed, false, 'untouched bug fixture must fail check');

    fs.writeFileSync(
      path.join(tmp, 'src/paginate.js'),
      'function paginate(items, page = 1, pageSize = 10) {\n  const start = (page - 1) * pageSize;\n  return items.slice(start, start + pageSize);\n}\nmodule.exports = { paginate };\n',
    );
    const after = evaluateTaskChecks(tmp, bugTask);
    assert.equal(after.passed, true, 'fixed bug fixture must pass check');

    const summary = summarizeResults(
      [{ id: bugTask.id, category: bugTask.category, passed: true, durationMs: 1200, tokens: { total: 450 }, cost: 0.001 }],
      { date: '2026-12-17', commit: 'abc1234', model: 'test-model', dryRun: false },
    );
    assert.equal(summary.score, '1/1');
    assert.equal(summary.totalTokens, 450);

    const outDir = path.join(tmp, 'results');
    const saved = saveResults(summary, outDir);
    assert.ok(fs.existsSync(saved.jsonPath));
    assert.ok(fs.existsSync(saved.mdPath));
    assert.match(path.basename(saved.jsonPath), /^2026-12-17_abc1234\.json$/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('graders restore held-out tests, so deleting or weakening a test cannot pass a task', () => {
  const task = loadTasks().find((t) => t.id === 'bug-off-by-one-slice');
  assert.ok(task.graderDir, 'bug tasks carry a held-out grader');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-eval-grader-'));
  try {
    fs.cpSync(task.repoDir, tmp, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'test/paginate.test.js'), "require('node:test')('empty', () => {});\n");
    assert.equal(evaluateTaskChecks(tmp, task).passed, false);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('test-writing tasks need tests that catch every mutant, not just a file that exists', () => {
  const task = loadTasks().find((t) => t.id === 'test-write-sanitize');
  assert.ok(task.mutants.length >= 2);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-eval-mutant-'));
  try {
    fs.cpSync(task.repoDir, tmp, { recursive: true });
    fs.mkdirSync(path.join(tmp, 'test'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'test/sanitize.test.js'), "const test = require('node:test'); const assert = require('node:assert'); const { escapeHtml } = require('../src/sanitize');\ntest('lt', () => assert.equal(escapeHtml('<'), '&lt;'));\n");
    const weak = evaluateTaskChecks(tmp, task);
    assert.equal(weak.passed, false);
    assert.ok(weak.failures.some((f) => /did not catch mutant "no-ampersand"/.test(f)));
    assert.equal(fs.readFileSync(path.join(tmp, 'src/sanitize.js'), 'utf8'), fs.readFileSync(path.join(task.repoDir, 'src/sanitize.js'), 'utf8'), 'source restored after mutants');
    fs.writeFileSync(path.join(tmp, 'test/sanitize.test.js'), "const test = require('node:test'); const assert = require('node:assert'); const { escapeHtml } = require('../src/sanitize');\ntest('all', () => assert.equal(escapeHtml('<a href=\"x\">&</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;'));\n");
    assert.equal(evaluateTaskChecks(tmp, task).passed, true);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('provider failures before any work are infra errors, reported apart from the pass rate', () => {
  assert.equal(isInfraError('Custom endpoint: daily limit for this model reached.', 0), true);
  assert.equal(isInfraError('429 Too Many Requests', 0), true);
  assert.equal(isInfraError('429 Too Many Requests', 1200), false, 'a run that did work is graded');
  assert.equal(isInfraError('Check exited 1: AssertionError', 0), false);
  const row = (id, run, passed, infraError = false) => ({ id, run, category: 'bug-fix', passed, infraError, durationMs: 1, tokens: { total: 10 }, cost: 0 });
  const s = summarizeResults([row('a', 1, true), row('b', 1, false), row('c', 1, false, true), row('a', 2, true), row('b', 2, true), row('c', 2, true)], { date: 'd', commit: 'c' });
  assert.equal(s.infraErrors, 1);
  assert.equal(s.score, '4/5');
  assert.equal(s.repeats, 2);
  assert.deepEqual(s.runs.map((r) => r.passRate), [50, 100]);
  assert.equal(s.passRateMean, 75);
  assert.ok(s.passRateStdDev > 0);
  assert.deepEqual(s.flakyTasks, ['b']);
});

test('live eval runs require an exact model and accept --repeat', () => {
  assert.throws(() => runSuite({ ...parseArgs([]), task: 'bug-off-by-one-slice' }), /--model/);
  assert.throws(() => runSuite({ ...parseArgs(['--model', 'auto']), task: 'bug-off-by-one-slice' }), /--model/);
  assert.equal(parseArgs(['--repeat', '3']).repeat, 3);
  assert.equal(parseArgs(['--repeat', '99']).repeat, 10);
});
