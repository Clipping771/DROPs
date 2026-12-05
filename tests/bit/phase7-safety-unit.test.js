// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { validateConfig } = require('../../src/bit/config');
const { scrubText } = require('../../src/bit/scrub');
const { classifyObservation } = require('../../src/bit/classifier');
const { checkBudgetAndBreaker, g1Scope, g2TestsGreen, g4BudgetHealthy, g5RollbackReady } = require('../../src/bit/policy');
const { emptyMemory } = require('../../src/bit/memory-store');
const { checkKillSwitch } = require('../../src/bit/killswitch');
const { recoverIncompleteWorktrees, createWorktree } = require('../../src/bit/rollback');
const { wake } = require('../../src/bit/index');
const { BIT_STATES } = require('../../src/bit/types');
const { buildDailySummary, recordDecision } = require('../../src/bit/approval');
const { parseTestCounts, runHostTests } = require('../../src/bit/test-runner');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bit-p7u-'));
const baseCfg = () => JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../bit.config.json'), 'utf8'));

test('unit safety 1: scrub redacts AWS keys', () => {
  assert.equal(scrubText('AKIAIOSFODNN7EXAMPLE').includes('AKIAIOSFODNN7EXAMPLE'), false);
});
test('unit safety 2: scrub redacts Slack tokens', () => {
  assert.equal(scrubText('xoxb-1234567890-abcdef').includes('1234567890'), false);
});
test('unit safety 3: scrub redacts PEM private key blocks', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAK\n-----END RSA PRIVATE KEY-----';
  assert.equal(scrubText(pem).includes('MIIEowIBAAK'), false);
});
test('unit safety 4: config rejects wakeIntervalMinutes < 15', () => {
  const c = baseCfg(); c.wakeIntervalMinutes = 10;
  assert.equal(validateConfig(c).valid, false);
});
test('unit safety 5: config rejects passTimeoutMinutes <= 0', () => {
  const c = baseCfg(); c.passTimeoutMinutes = 0;
  assert.equal(validateConfig(c).valid, false);
});
test('unit safety 6: config rejects circuitBreaker.maxRollbacksPer24h < 1', () => {
  const c = baseCfg(); c.circuitBreaker.maxRollbacksPer24h = 0;
  assert.equal(validateConfig(c).valid, false);
});
test('unit safety 7: config rejects memory.maxBytes <= 0', () => {
  const c = baseCfg(); c.memory.maxBytes = 0;
  assert.equal(validateConfig(c).valid, false);
});
test('unit safety 8: config rejects logging.rotateAtBytes <= 0', () => {
  const c = baseCfg(); c.logging.rotateAtBytes = -5;
  assert.equal(validateConfig(c).valid, false);
});
test('unit safety 9: G1 rejects path traversal (..)', () => {
  assert.equal(g1Scope({ branchName: 'bit/1', filesChanged: ['../secret.js'], config: baseCfg() }).pass, false);
});
test('unit safety 10: G1 rejects absolute path', () => {
  assert.equal(g1Scope({ branchName: 'bit/1', filesChanged: ['/etc/passwd'], config: baseCfg() }).pass, false);
});
test('unit safety 11: G1 rejects branch without bit/ prefix', () => {
  assert.equal(g1Scope({ branchName: 'main', filesChanged: ['src/a.js'], config: baseCfg() }).pass, false);
});
test('unit safety 12: G5 rejects when rollbackReady is false', () => {
  assert.equal(g5RollbackReady(false).pass, false);
});
test('unit safety 13: budget rejects when maxFixesPerDay exhausted', () => {
  const mem = emptyMemory(); mem.daily.fixesApplied = 3;
  assert.equal(checkBudgetAndBreaker(baseCfg(), mem).ok, false);
});
test('unit safety 14: budget rejects when maxProposalsPerDay exhausted', () => {
  const mem = emptyMemory(); mem.daily.proposalsCreated = 10;
  assert.equal(checkBudgetAndBreaker(baseCfg(), mem).ok, false);
});
test('unit safety 15: budget rejects when maxTokensPerDay exhausted', () => {
  const mem = emptyMemory(); mem.daily.tokensUsed = 50000;
  assert.equal(checkBudgetAndBreaker(baseCfg(), mem).ok, false);
});
test('unit safety 16: budget rejects when maxCostPerDayUsd exhausted', () => {
  const mem = emptyMemory(); mem.daily.costUsd = 1.0;
  assert.equal(g4BudgetHealthy(baseCfg(), mem).pass, false);
});
test('unit 17: killswitch reports disabled when enabled=false', () => {
  const res = checkKillSwitch(os.tmpdir(), { enabled: false });
  assert.equal(res.disabled, true);
  assert.equal(res.killed, false);
});
test('unit 18: classifier uses frontier model fallback only when useModel=true', async () => {
  const obs = { source: 'log', text: 'weird custom failure XYZ' };
  assert.equal(await classifyObservation(obs, { useModel: false, modelFn: async () => ({ kind: 'runtime-error' }) }), null);
  const res = await classifyObservation(obs, { useModel: true, modelFn: async () => ({ kind: 'runtime-error', severity: 'high' }) });
  assert.equal(res?.kind, 'runtime-error');
  assert.equal(res?.severity, 'high');
});
test('unit 19: classifier handles modelFn rejection gracefully', async () => {
  const res = await classifyObservation({ source: 'log', text: 'unclassified blip' }, { useModel: true, modelFn: async () => { throw new Error('API down'); } });
  assert.equal(res, null);
});
test('unit 20: approval rejects unauthorized actor on approve', () => {
  const dir = tmpDir();
  try {
    const pDir = path.join(dir, 'p');
    fs.mkdirSync(pDir, { recursive: true });
    fs.writeFileSync(path.join(pDir, 'bit-1.json'), JSON.stringify({ proposalId: 'bit-1', status: 'pending', policyClass: 'REVIEW' }));
    assert.throws(() => recordDecision({ proposalId: 'bit-1', decision: 'approve', actor: 'hacker', proposalsDir: pDir, auditPath: path.join(dir, 'a.jsonl'), config: baseCfg() }), /Unauthorized/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('unit 21: buildDailySummary returns non-null when activity occurred', () => {
  const mem = emptyMemory(); mem.daily.fixesApplied = 1;
  const s = buildDailySummary({ proposals: [], memory: mem });
  assert.equal(s?.fixesApplied, 1);
});
test('unit 22: parseTestCounts parses Node 22 spec output and TAP output', () => {
  assert.deepEqual(parseTestCounts('ℹ tests 8\nℹ pass 8\nℹ fail 0', 0), { passed: 8, failed: 0 });
  assert.deepEqual(parseTestCounts('# pass 5\n# fail 1', 1), { passed: 5, failed: 1 });
  assert.deepEqual(parseTestCounts('ℹ pass 5\nℹ fail 0\nℹ cancelled 1\nℹ skipped 2\nℹ todo 1', 1),
    { passed: 5, failed: 0, cancelled: 1, skipped: 3 });
  assert.deepEqual(parseTestCounts('ok 1 - ran\nnot ok 2 - deferred # TODO\nok 3 - skipped # SKIP', 0),
    { passed: 1, failed: 0, skipped: 2 });
  assert.deepEqual(parseTestCounts('Tests: 1 failed, 1 skipped, 4 passed, 6 total', 1),
    { passed: 4, failed: 1, skipped: 1 });
  assert.deepEqual(parseTestCounts('=== 1 failed, 2 passed, 1 skipped in 0.20s ===', 1),
    { passed: 2, failed: 1, skipped: 1 });
  assert.deepEqual(parseTestCounts('test result: ok. 2 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out', 0),
    { passed: 2, failed: 0, skipped: 1 });
});
test('Bit reports which Node check was skipped and requires valid verification', async () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'checks.test.cjs'), "const test = require('node:test');\ntest('Working check', () => {});\ntest.skip('Browser unavailable', () => {});\n");
    const result = await runHostTests({ cwd: dir, testCommand: 'node --test checks.test.cjs' });
    assert.equal(result.passed, 1);
    assert.equal(result.skipped, 1);
    assert.deepEqual(g2TestsGreen(result), { pass: false, reason: 'The test runner skipped 1 check(s): Browser unavailable' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('integration 23: chaos recoverIncompleteWorktrees cleans leftover worktrees', () => {
  const gitDir = tmpDir();
  try {
    execFileSync('git', ['init'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: gitDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(gitDir, 'a.js'), '1\n');
    execFileSync('git', ['add', '.'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitDir, stdio: 'ignore' });
    const wtRoot = path.join(gitDir, '.bit', 'worktrees');
    createWorktree(gitDir, 'bit/crash1', path.join(wtRoot, 'crash1'));
    const unrelated = path.join(wtRoot, 'user-data');
    fs.mkdirSync(unrelated);
    fs.writeFileSync(path.join(unrelated, 'notes.txt'), 'keep');
    const userTree = path.join(wtRoot, 'user-work');
    createWorktree(gitDir, 'feature/user-work', userTree);
    const rec = recoverIncompleteWorktrees(gitDir, wtRoot);
    assert.equal(fs.readFileSync(path.join(unrelated, 'notes.txt'), 'utf8'), 'keep');
    assert.ok(fs.existsSync(userTree));
    assert.deepEqual(rec, ['crash1']);
    assert.equal(fs.existsSync(path.join(wtRoot, 'crash1')), false);
  } finally { fs.rmSync(gitDir, { recursive: true, force: true }); }
});
test('integration 24: wake returns KILLED immediately when .bit/KILL exists', async () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'bit.config.json'), JSON.stringify(baseCfg()));
    fs.mkdirSync(path.join(dir, '.bit'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.bit', 'KILL'), 'stop');
    const res = await wake({ rootDir: dir });
    assert.equal(res.state, BIT_STATES.KILLED);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('regression 25: git worktree rollback preserves uncommitted user changes in rootDir', async () => {
  const { executeRollback, prepareRollback } = require('../../src/bit/rollback');
  const gitDir = tmpDir();
  try {
    execFileSync('git', ['init'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: gitDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(gitDir, 'user.js'), 'const v = 1;\n');
    execFileSync('git', ['add', '.'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitDir, stdio: 'ignore' });

    // User has uncommitted edits in rootDir
    fs.writeFileSync(path.join(gitDir, 'user.js'), 'const v = 2; // uncommitted user work\n');
    const wtDir = path.join(gitDir, '.bit', 'worktrees', 'p99');
    createWorktree(gitDir, 'bit/p99', wtDir);
    fs.writeFileSync(path.join(wtDir, 'user.js'), 'const v = 999;\n');

    const rb = await prepareRollback({ rootDir: gitDir, branchName: 'bit/p99' });
    await executeRollback({ rootDir: gitDir, handle: rb, worktreeDir: wtDir });
    assert.equal(fs.readFileSync(path.join(gitDir, 'user.js'), 'utf8'), 'const v = 2; // uncommitted user work\n');
  } finally { fs.rmSync(gitDir, { recursive: true, force: true }); }
});

test('regression 26: fix-null-guard targets the failing property (reading "name") instead of console.log', () => {
  const t = require('../../src/bit/templates/fix-null-guard');
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'app.js'), 'function f(user) {\n  console.log(user.name);\n}\n');
    const tr = t.transform(dir, { summary: "TypeError: Cannot read properties of null (reading 'name') at app.js:2", evidence: [] });
    assert.equal(tr.applied, true);
    assert.equal(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'), 'function f(user) {\n  console.log(user?.name);\n}\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});


test('templates reject linked or escaping files before writing', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bit-path-audit-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const root = path.join(folder, 'project');
  fs.mkdirSync(root);
  const external = path.join(folder, 'external.snap');
  fs.writeFileSync(external, 'expected value');
  const template = require('../../src/bit/templates/update-failing-snapshot');
  const apply = (relative) => template.transform(root, {
    summary: 'Snapshot ' + relative + ' expected "expected value" got "changed"',
    evidence: [],
  });
  assert.equal(apply('../external.snap').applied, false);
  if (process.platform !== 'win32') {
    fs.symlinkSync(external, path.join(root, 'linked.snap'));
    assert.equal(apply('linked.snap').applied, false);
  }
  assert.equal(fs.readFileSync(external, 'utf8'), 'expected value');
  const { auditFinalDiff } = require('../../src/bit/guardrails');
  assert.equal(auditFinalDiff({ diffText: 'new file mode 120000', filesChanged: ['link'] }).ok, false);
});
