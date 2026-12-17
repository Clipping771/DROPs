'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadTasks, evaluateTaskChecks, summarizeResults, saveResults } = require('../evals/run');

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
