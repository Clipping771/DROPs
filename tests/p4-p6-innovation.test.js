// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { verifyProof } = require('../src/main/proof-engine');
const { registerFailureRule, checkContentViolations, loadRules } = require('../src/main/never-again');
const { generatePostmortem } = require('../src/main/postmortem');

test('P4 Proof Engine: validates static & test verification layers', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-proof-test-'));

  fs.writeFileSync(path.join(tmpDir, 'baseline.test.js'),
    "require('node:test')('baseline', () => require('node:assert/strict').equal(1 + 1, 2));");
  const res = await verifyProof(tmpDir, {
    requirements: [{ id: 'REQ-BASE', text: 'Baseline check', category: 'functional' }],
    mappings: [{ reqId: 'REQ-BASE', kind: 'test', target: 'baseline.test.js' }],
  });
  assert.equal(res.overallStatus, 'PASS');
  assert.equal(res.overallVerified, true);
  assert.ok(res.requirements.length > 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('P5 Never-Again Engine: intercepts recurrent forbidden patterns and produces regression tests', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-never-again-test-'));

  const rule = registerFailureRule(tmpDir, {
    pattern: 'eval\\(',
    reason: 'eval() is dangerous and violates security invariants',
    failingSnippet: 'const x = eval(code);',
    filePath: 'app.js',
    approved: true,
  });

  assert.equal(rule.id, 'NAR-001');
  assert.ok(rule.regressionTestPath);
  assert.ok(fs.existsSync(path.join(tmpDir, rule.regressionTestPath)));

  const loaded = loadRules(tmpDir);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].pattern, 'eval\\(');

  // Content violation check
  const badCheck = checkContentViolations(tmpDir, 'app.js', 'function run(code) { return eval(code); }');
  assert.equal(badCheck.ok, false);
  assert.equal(badCheck.violation?.id, 'NAR-001');

  const goodCheck = checkContentViolations(tmpDir, 'app.js', 'function run(code) { return JSON.parse(code); }');
  assert.equal(goodCheck.ok, true);
  const runTest = () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    return require('node:child_process').spawnSync(process.execPath, ['--test', '--', path.join(tmpDir, rule.regressionTestPath)], { cwd: tmpDir, env, encoding: 'utf8' });
  };
  fs.writeFileSync(path.join(tmpDir, 'app.js'), 'const value = eval(code);');
  assert.equal(runTest().status, 1);
  assert.match(require('../src/main/proof-engine').checkInvariants(tmpDir).neverAgainViolations[0], /NAR-001/);
  fs.writeFileSync(path.join(tmpDir, 'app.js'), 'const value = JSON.parse(code);');
  const passed = runTest();
  assert.equal(passed.status, 0);
  assert.match(passed.stdout, /NAR-001/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('P6 Postmortem Engine: generates detailed incident root-cause document', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-pm-test-'));

  const pmPath = generatePostmortem(tmpDir, {
    incidentId: 'INC-99',
    fingerprint: 'fp-auth-failure',
    failuresCount: 3,
    errorSummary: 'Authentication token expiration failed to refresh',
    attemptedFixes: ['Retry with stale token', 'Force reset session'],
    suggestedStrategy: 'Upgrade OAuth provider SDK and handle HTTP 401 cleanly',
  });

  assert.ok(fs.existsSync(path.join(tmpDir, pmPath)));
  const content = fs.readFileSync(path.join(tmpDir, pmPath), 'utf8');
  assert.ok(content.includes('INC-99'));
  assert.ok(content.includes('fp-auth-failure'));
  assert.ok(content.includes('3'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
