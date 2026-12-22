// Comprehensive tests for Phases 1-4: Predictive Coding (L0-L3) & Self-Healing Production (H0-H3).
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-pred-heal-'));
process.env.DROPS_USER_DIR = path.join(tmp, 'user');
process.env.APPDATA = path.join(tmp, 'appdata');

after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

test('predict: L0 suppresses cards, L1 scores & suppresses after dismiss, and feedback updates .drops/predict-profile.json', () => {
  const predict = require('../src/main/predict');
  const proj = path.join(tmp, 'proj-pred');
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'src', 'productModel.js'), 'exports.Product = {};\n', 'utf8');

  // L0 observe only
  const l0 = predict.suggestNext({
    projectDir: proj,
    sessionId: 'sess-p1',
    lastUserText: 'Create a new product model',
    editedFiles: ['src/productModel.js'],
    level: 'L0',
  });
  assert.deepEqual(l0, []);

  // L1 returns ranked candidates with rationale
  const l1 = predict.suggestNext({
    projectDir: proj,
    sessionId: 'sess-p1',
    lastUserText: 'Create a new product model',
    editedFiles: ['src/productModel.js'],
    level: 'L1',
  });
  assert.ok(l1.length >= 1);
  assert.ok(l1[0].confidence >= 0.60);
  assert.ok(l1[0].rationale.length >= 1);

  // Dismissing suppresses that pattern for the rest of the session and lowers weight
  const dismissedPat = l1[0].patternId;
  predict.recordOutcome(proj, { sessionId: 'sess-p1', predictionId: l1[0].id, patternId: dismissedPat, outcome: 'dismissed' });
  const afterDismiss = predict.suggestNext({
    projectDir: proj,
    sessionId: 'sess-p1',
    lastUserText: 'Create a new product model',
    editedFiles: ['src/productModel.js'],
    level: 'L1',
  });
  assert.ok(!afterDismiss.some((p) => p.patternId === dismissedPat));

  // Accept increases metrics
  predict.recordOutcome(proj, { sessionId: 'sess-p2', patternId: 'route_to_test', outcome: 'accepted', estimatedSavedSec: 120 });
  const metrics = predict.getPredictMetrics(proj);
  assert.ok(metrics.accepted >= 1);
  assert.ok(metrics.timeSavedSec >= 120);
});

test('predict: a new page without a test does not get "covering this bug fix"', () => {
  const predict = require('../src/main/predict');
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-pred-new-'));
  try {
    fs.writeFileSync(path.join(proj, 'app.js'), 'exports.a = 1;\n');
    const seen = predict.suggestNext({ projectDir: proj, sessionId: 'sess-new', lastUserText: 'Make a habit tracker', editedFiles: ['app.js'], level: 'L2' });
    assert.ok(seen.every((p) => p.patternId !== 'fix_to_regression'), JSON.stringify(seen.map((p) => p.task)));
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('predict-runner: respects budget cap and blocks NEVER-tier speculation', async () => {
  const runner = require('../src/main/predict-runner');
  const proj = path.join(tmp, 'proj-runner');
  fs.mkdirSync(proj, { recursive: true });

  const overBudget = await runner.prepareSpeculation({
    projectDir: proj,
    sessionId: 'sess-r1',
    prediction: { id: 'pred_b1', patternId: 'route_to_test', category: 'unit_test', filesTouched: ['src/app.js'] },
    budgetUsedRatio: 0.25,
    budgetCapRatio: 0.20,
  });
  assert.equal(overBudget.ok, false);
  assert.match(overBudget.reason, /budget cap/i);

  const neverBlocked = await runner.prepareSpeculation({
    projectDir: proj,
    sessionId: 'sess-r2',
    prediction: { id: 'pred_n1', patternId: 'auth_to_reset', category: 'unit_test', filesTouched: ['src/auth/login.js'] },
    budgetUsedRatio: 0.05,
    budgetCapRatio: 0.20,
  });
  assert.equal(neverBlocked.ok, false);
  assert.match(neverBlocked.reason, /NEVER/i);
});

test('predict-runner: verification requires an isolated worktree', async (t) => {
  const runner = require('../src/main/predict-runner');
  const proj = path.join(tmp, 'proj-no-worktree');
  fs.mkdirSync(proj);
  t.mock.method(require('../src/main/git'), 'worktreeAdd', async () => { throw new Error('Worktree creation failed'); });
  const verify = t.mock.method(require('../src/main/verify'), 'runBuildVerification', async () => ({ ok: true, stages: [] }));
  const result = await runner.prepareSpeculation({
    projectDir: proj,
    sessionId: 'sess-no-worktree',
    prediction: { id: 'pred_no_worktree', category: 'unit_test', filesTouched: ['src/app.js'] },
  });
  assert.deepEqual(result, { ok: false, reason: 'Speculative worktree unavailable' });
  assert.equal(verify.mock.callCount(), 0);
});

test('heal: Pull-on-Wake polling, No-Test fallback downgrade, 3-rollback circuit breaker, and 20 synthetic drills (>=90%)', async () => {
  const heal = require('../src/main/heal');
  const proj = path.join(tmp, 'proj-heal');
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'src', 'cart.js'), 'exports.total = (x) => x.price;\n', 'utf8');

  // 1. Pull-on-Wake polling with mock Sentry JSON
  const polled = await heal.pollRemoteErrors(proj, {
    url: 'https://sentry.local/api/issues',
    fetchFn: async () => ({
      ok: true,
      json: async () => ([
        { title: 'TypeError: cannot read price of undefined', culprit: 'src/cart.js', count: 12, userCount: 5 },
        { title: 'TypeError: cannot read price of undefined', culprit: 'src/cart.js', count: 1, userCount: 1 },
      ]),
    }),
  });
  assert.equal(polled.polled, 2);
  assert.equal(polled.ingested, 1, 'duplicate error within 1h is deduplicated');

  // 2. No-Test-Suite fallback downgrades AUTO -> REVIEW
  const noTestInc = heal.ingestIncident(proj, { error: 'NullPointer in helper', file: 'src/helper.js', category: 'null_guard' });
  const noTestRes = await heal.verifyAndPromoteCanary(proj, noTestInc.incident.id, {
    reproPassed: true,
    hasTests: false,
    files: ['src/helper.js'],
    diffLines: 4,
    category: 'null_guard',
  });
  assert.equal(noTestRes.status, 'awaiting_review');

  // 3. 3-rollback circuit breaker + postmortem .md creation
  for (let i = 0; i < 3; i++) {
    const inc = heal.ingestIncident(proj, { error: `Timeout failure #${i}`, file: `src/svc${i}.js`, category: 'timeout_retry' });
    const prom = await heal.verifyAndPromoteCanary(proj, inc.incident.id, {
      reproPassed: true,
      hasTests: true,
      hasFlag: true,
      hasWatchdog: true,
      hasTtlFlagStore: true,
      files: [`src/svc${i}.js`],
      diffLines: 5,
      category: 'timeout_retry',
      runSuiteFn: async () => ({ ok: true }),
    });
    assert.equal(prom.status, 'canary_active');
    const rb = heal.checkCanaryHealth(proj, inc.incident.id, { errorRate: 5.0, baselineErrorRate: 0.5 });
    assert.equal(rb.rolledBack, true);
    assert.ok(fs.existsSync(path.join(proj, '.drops', 'incidents', `${inc.incident.id}.md`)));
  }
  assert.equal(heal.getHealMetrics(proj).circuitOpen, true);
  heal.resetCircuitBreaker(proj);
  assert.equal(heal.getHealMetrics(proj).circuitOpen, false);

  // 4. 20 synthetic chaos drills benchmark H1->H2 (>=90%)
  const drills = await heal.runSyntheticDrills(proj);
  assert.equal(drills.total, 20);
  assert.ok(drills.accuracy >= 90, `expected >=90% accuracy, got ${drills.accuracy}%`);
  assert.equal(drills.meetsH2Gate, true);
});

test('predict: its own counters do not show up as new files in the git status of the project', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'predict-git-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => require('node:child_process').execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  require('../src/main/predict').recordOutcome(dir, { sessionId: 's', predictionId: 'p', patternId: 'api_to_types', outcome: 'dismissed' });
  assert.ok(fs.existsSync(path.join(dir, '.drops', 'predict-profile.json')));
  assert.equal(git('status', '--short', '-uall'), '');
});
