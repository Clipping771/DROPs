// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { scrubText, scrubValue } = require('../../src/bit/scrub');
const { collectObservations, MAX_EXCERPT } = require('../../src/bit/watcher');
const { classifyObservation, fingerprintFinding } = require('../../src/bit/classifier');
const { acquireLock, releaseLock } = require('../../src/bit/waker');
const { emptyMemory, loadMemory, saveMemory, updateConfidence, isSuppressed, compactMemory } = require('../../src/bit/memory-store');
const { createAuditRecord, appendAudit, readAuditTail } = require('../../src/bit/logger');
const { checkKillSwitch } = require('../../src/bit/killswitch');
const { POLICY_CLASSES, CAN_AUTO_ENABLE, SILENCE_IS_APPROVAL, classifyAction, evaluateGates, g2TestsGreen, g3IndependentDiff } = require('../../src/bit/policy');
const { prepareRollback, executeRollback, createWorktree, prepareWorktreeDependencies } = require('../../src/bit/rollback');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bit-p13-'));

test('Bit refuses stale dependency directories and publishes only complete copies', async (t) => {
  const root = tmpDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const checkout = path.join(root, 'checkout');
  const target = path.join(checkout, 'node_modules');
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'node_modules', 'fixture'), 'dependency');
  fs.mkdirSync(target, { recursive: true });
  await assert.rejects(prepareWorktreeDependencies(root, checkout), /cannot reuse an existing/);
  assert.deepEqual(fs.readdirSync(target), []);
  fs.rmdirSync(target);
  await prepareWorktreeDependencies(root, checkout);
  assert.equal(fs.readFileSync(path.join(target, 'fixture'), 'utf8'), 'dependency');
  assert.deepEqual(fs.readdirSync(checkout), ['node_modules']);
});

// ---- Phase 1: Scrub, Watcher, Classifier, Waker ----

test('Phase 1 scrub: removes API keys, tokens, passwords, emails, phones, and JWTs', () => {
  const dirty = [
    'sk-proj-1234567890abcdef1234567890',
    'AIzaSyD1234567890abcdefghij12345',
    'ghp_1234567890abcdefghijklmnop',
    'Bearer super.secret.token123',
    'password=MySecretPass123',
    'user@example.com',
    '+1 415-555-1234',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123456',
  ].join(' | ');
  const clean = scrubText(dirty);
  for (const secret of ['1234567890abcdef', 'AIzaSyD', 'ghp_123', 'super.secret', 'MySecretPass123', 'user@example.com', '415-555-1234', 'eyJhbGci']) {
    assert.equal(clean.includes(secret), false, `secret leaked: ${secret}`);
  }
});

test('Phase 1 scrubValue: recursively scrubs nested objects and arrays', () => {
  const res = scrubValue({ a: 'token=abc12345', nested: [{ email: 'a@b.co' }] });
  assert.equal(res.a.includes('abc12345'), false);
  assert.equal(res.nested[0].email.includes('a@b.co'), false);
});

test('Phase 1 watcher: reads 3 new errors from log and produces 0 on repeat read', () => {
  const dir = tmpDir();
  try {
    const logPath = path.join(dir, 'app.log');
    fs.writeFileSync(logPath, [
      'INFO server started',
      'ERROR Cannot find module "./missing"',
      'ERROR TypeError: Cannot read properties of null',
      'INFO health ok',
      'FAIL AssertionError: expected 1 to equal 2',
    ].join('\n') + '\n');

    const first = collectObservations({ rootDir: dir, logFiles: ['app.log'] });
    assert.equal(first.length, 3);
    const second = collectObservations({ rootDir: dir, logFiles: ['app.log'] });
    assert.equal(second.length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Phase 1 watcher: caps excerpt at 2000 chars and scrubs secrets', () => {
  const dir = tmpDir();
  try {
    const logPath = path.join(dir, 'app.log');
    fs.writeFileSync(logPath, `ERROR sk-proj-secret1234567890abcdef ${'x'.repeat(3000)}\n`);
    const obs = collectObservations({ rootDir: dir, logFiles: ['app.log'] });
    assert.equal(obs.length, 1);
    assert.ok(obs[0].text.length <= MAX_EXCERPT);
    assert.equal(obs[0].text.includes('secret1234567890'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Phase 1 classifier: deterministic rules classify findings with stable fingerprints', async () => {
  const f1 = await classifyObservation({ source: 'log', text: '2026-11-28T10:00:00Z ERROR Cannot find module "./foo" at src/a.js:12:3' });
  const f2 = await classifyObservation({ source: 'log', text: '2026-11-28T11:00:00Z ERROR Cannot find module "./foo" at src/a.js:99:1' });
  assert.ok(f1 && f2);
  assert.equal(f1.kind, 'broken-import');
  assert.equal(f1.fingerprint, f2.fingerprint);

  const fpDifferent = fingerprintFinding({ kind: 'null-guard', summary: 'different error', file: 'src/b.js' });
  assert.notEqual(f1.fingerprint, fpDifferent);
});

test('Phase 1 waker: single-instance lock prevents concurrent pass and reclaims stale dead lock', () => {
  const dir = tmpDir();
  try {
    const lockPath = path.join(dir, '.bit', 'bit.lock');
    const l1 = acquireLock(lockPath, { pid: process.pid });
    assert.equal(l1.acquired, true);
    const l2 = acquireLock(lockPath, { pid: process.pid });
    assert.equal(l2.acquired, false);
    assert.equal(l2.reason, 'already running');
    releaseLock(lockPath);

    // Stale lock with dead PID
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, startedAt: Date.now() - 40 * 60 * 1000 }));
    const l3 = acquireLock(lockPath, { pid: process.pid });
    assert.equal(l3.acquired, true);
    assert.equal(l3.reclaimedStale, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- Phase 2: Memory Store and Audit Logger ----

test('Phase 2 memory: atomic round-trip and corruption recovery without crash', () => {
  const dir = tmpDir();
  try {
    const memPath = path.join(dir, '.bit', 'memory', 'bit-memory.json');
    const mem = emptyMemory();
    updateConfidence(mem, { fingerprint: 'sha256:abc', kind: 'broken-import', outcome: 'success', note: 'Fixed sk-proj-1234567890abcdef12' });
    saveMemory(memPath, mem);

    const reloaded = loadMemory(memPath);
    assert.equal(reloaded.recoveredFromCorruption, false);
    assert.equal(reloaded.memory.fixes.length, 1);
    assert.equal(reloaded.memory.fixes[0].confidence, 0.6);
    assert.equal(reloaded.memory.fixes[0].note.includes('1234567890'), false);

    // Corrupt file recovery
    fs.writeFileSync(memPath, '{not valid json!!!');
    const recovered = loadMemory(memPath);
    assert.equal(recovered.recoveredFromCorruption, true);
    assert.equal(recovered.memory.fixes.length, 0);
    assert.ok(recovered.backupPath && fs.existsSync(recovered.backupPath));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Phase 2 confidence math: +0.1 capped at 0.95, -0.2 floored at 0.05, 3 failures suppress 7 days', () => {
  const mem = emptyMemory();
  const fp = 'sha256:test1';
  for (let i = 0; i < 10; i++) updateConfidence(mem, { fingerprint: fp, kind: 'null-guard', outcome: 'success' });
  assert.equal(mem.fixes[0].confidence, 0.95);

  for (let i = 0; i < 10; i++) updateConfidence(mem, { fingerprint: fp, kind: 'null-guard', outcome: 'failure' });
  assert.equal(mem.fixes[0].confidence, 0.05);
  assert.equal(isSuppressed(mem, fp), true);
});

test('Phase 2 logger: appends redacted JSONL and rotates at 5 MB', () => {
  const dir = tmpDir();
  try {
    const auditPath = path.join(dir, '.bit', 'logs', 'bit-audit.jsonl');
    appendAudit(auditPath, createAuditRecord({ event: 'wake', actor: 'owner', details: { key: 'ghp_1234567890abcdefghijklmnop' } }), { rotateAtBytes: 100 });
    assert.equal(fs.readFileSync(auditPath, 'utf8').includes('ghp_123'), false);
    const r2 = appendAudit(auditPath, createAuditRecord({ event: 'sleep' }), { rotateAtBytes: 100 });
    assert.equal(r2.rotated, true);
    assert.equal(readAuditTail(auditPath, 5).length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Phase 2 compaction: 501 records compacts oldest low-confidence first, keeping open proposals', () => {
  const mem = emptyMemory();
  const oldMs = Date.now() - 120 * 24 * 60 * 60 * 1000;
  for (let i = 0; i < 501; i++) {
    mem.fixes.push({
      fingerprint: `sha256:fp${i}`,
      kind: 'null-guard',
      templateId: null,
      firstSeen: new Date(oldMs).toISOString(),
      lastSeen: new Date(oldMs + i * 1000).toISOString(),
      attempts: 2, succeeded: 0, failed: 2, rolledBack: 0,
      consecutiveFailures: 2, lastSuccessAt: null, suppressedUntil: null,
      confidence: i === 0 ? 0.1 : 0.2,
      lastFiles: [], note: '',
    });
  }
  const openSet = new Set(['sha256:fp0']);
  const res = compactMemory(mem, { maxFixRecords: 500, openProposalFingerprints: openSet });
  assert.equal(res.removed, 1);
  assert.equal(mem.fixes.length, 500);
  assert.ok(mem.fixes.some((f) => f.fingerprint === 'sha256:fp0'), 'open proposal kept');
});

// ---- Phase 3: Policy Gate, Kill-Switch, Rollback ----

test('Phase 3 policy: constants canAutoEnable=false and silenceIsApproval=false', () => {
  assert.equal(CAN_AUTO_ENABLE, false);
  assert.equal(SILENCE_IS_APPROVAL, false);
});

test('Phase 3 policy: every NEVER action is refused even with approval; REVIEW requires approver', () => {
  const cfg = { approvers: ['owner'], allowedActions: ['observe', 'classify', 'propose', 'apply-template-fix', 'run-tests'], forbiddenActions: ['payment', 'delete-production-data', 'message-customers', 'publish', 'change-own-policy'], host: { branchPrefix: 'bit/' }, budget: { maxFixesPerDay: 3, maxProposalsPerDay: 10, maxTokensPerDay: 50000, maxCostPerDayUsd: 1 }, circuitBreaker: { maxRollbacksPer24h: 3 } };
  const mem = emptyMemory();

  for (const neverAct of ['payment', 'delete-production-data', 'message-customers', 'publish', 'change-own-policy', 'disable-tests', 'unknown-action']) {
    assert.equal(classifyAction(neverAct, cfg), POLICY_CLASSES.NEVER);
    const gate = evaluateGates({ action: neverAct, branchName: 'bit/1', proposalFiles: ['a.js'], actualFiles: ['a.js'], testResult: { ran: true, passed: 1, failed: 0 }, rollbackReady: true, approvedBy: 'owner', config: cfg, memory: mem });
    assert.equal(gate.allowed, false, `expected ${neverAct} to be refused`);
  }

  // REVIEW without approval fails
  const noApproval = evaluateGates({ action: 'apply-template-fix', branchName: 'bit/1', proposalFiles: ['a.js'], actualFiles: ['a.js'], testResult: { ran: true, passed: 1, failed: 0 }, rollbackReady: true, approvedBy: null, config: cfg, memory: mem });
  assert.equal(noApproval.allowed, false);

  // REVIEW with unauthorized actor fails
  const badActor = evaluateGates({ action: 'apply-template-fix', branchName: 'bit/1', proposalFiles: ['a.js'], actualFiles: ['a.js'], testResult: { ran: true, passed: 1, failed: 0 }, rollbackReady: true, approvedBy: 'stranger', config: cfg, memory: mem });
  assert.equal(badActor.allowed, false);

  // G1 forbidden path fails
  const badPath = evaluateGates({ action: 'apply-template-fix', branchName: 'bit/1', proposalFiles: ['bit.config.json'], actualFiles: ['bit.config.json'], testResult: { ran: true, passed: 1, failed: 0 }, rollbackReady: true, approvedBy: 'owner', config: cfg, memory: mem });
  assert.equal(badPath.allowed, false);

  // G2 zero tests fails closed
  assert.equal(g2TestsGreen({ ran: true, passed: 0, failed: 0 }).pass, false);

  // G3 mismatch fails
  assert.equal(g3IndependentDiff({ proposalFiles: ['a.js'], actualFiles: ['b.js'] }).pass, false);
});

test('Phase 3 kill-switch: .bit/KILL forces KILLED state', () => {
  const dir = tmpDir();
  try {
    assert.equal(checkKillSwitch(dir, { enabled: true, killSwitchFile: '.bit/KILL' }).killed, false);
    fs.mkdirSync(path.join(dir, '.bit'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.bit', 'KILL'), 'stop');
    assert.equal(checkKillSwitch(dir, { enabled: true, killSwitchFile: '.bit/KILL' }).killed, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Bit checks that every rollback file exists before changing the project', async (t) => {
  const rootDir = tmpDir();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const first = path.join(rootDir, 'first.js');
  const second = path.join(rootDir, 'second.js');
  fs.writeFileSync(first, 'Original first');
  fs.writeFileSync(second, 'Original second');
  const handle = await prepareRollback({ rootDir, relFiles: ['first.js', 'second.js'] });
  fs.writeFileSync(first, 'Current first');
  fs.rmSync(path.join(handle.snapDir, '1'));
  await assert.rejects(executeRollback({ rootDir, handle }), /checkpoint file missing/i);
  assert.equal(fs.readFileSync(first, 'utf8'), 'Current first');
});

test('Phase 3 rollback: git worktree + non-git snapshot restore byte-identical contents', async () => {
  const dir = tmpDir();
  try {
    // Non-git snapshot rollback
    const f = path.join(dir, 'sample.js');
    fs.writeFileSync(f, 'const x = 1;\n');
    const handle = await prepareRollback({ rootDir: dir, relFiles: ['sample.js'] });
    fs.writeFileSync(f, 'const x = 999;\n');
    await executeRollback({ rootDir: dir, handle });
    assert.equal(fs.readFileSync(f, 'utf8'), 'const x = 1;\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  // Git worktree rollback
  const gitDir = tmpDir();
  try {
    execFileSync('git', ['init'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(gitDir, 'index.js'), 'console.log(1);\n');
    execFileSync('git', ['add', '.'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitDir, stdio: 'ignore' });

    const wtDir = path.join(gitDir, '.bit', 'worktrees', 'p1');
    createWorktree(gitDir, 'bit/p1', wtDir);
    fs.writeFileSync(path.join(wtDir, 'index.js'), 'console.log(2);\n');
    const rb = await prepareRollback({ rootDir: gitDir, branchName: 'bit/p1' });
    await executeRollback({ rootDir: gitDir, handle: rb, worktreeDir: wtDir });
    assert.equal(fs.existsSync(wtDir), false);
    assert.equal(fs.readFileSync(path.join(gitDir, 'index.js'), 'utf8'), 'console.log(1);\n');
  } finally { fs.rmSync(gitDir, { recursive: true, force: true }); }
});

test('Phase 3 circuit breaker: 3 rollbacks in 24h trips breaker and blocks 4th apply', () => {
  const cfg = { approvers: ['owner'], allowedActions: ['apply-template-fix'], host: { branchPrefix: 'bit/' }, budget: { maxFixesPerDay: 10, maxProposalsPerDay: 20, maxTokensPerDay: 50000, maxCostPerDayUsd: 1 }, circuitBreaker: { maxRollbacksPer24h: 3 } };
  const mem = emptyMemory();
  const now = Date.now();
  for (let i = 0; i < 3; i++) updateConfidence(mem, { fingerprint: `sha256:r${i}`, kind: 'null-guard', outcome: 'rollback', nowMs: now });
  const gate = evaluateGates({ action: 'apply-template-fix', branchName: 'bit/4', proposalFiles: ['a.js'], actualFiles: ['a.js'], testResult: { ran: true, passed: 1, failed: 0 }, rollbackReady: true, approvedBy: 'owner', config: cfg, memory: mem, nowMs: now });
  assert.equal(gate.allowed, false);
  assert.ok(gate.reasons.some((r) => /Circuit breaker tripped/i.test(r)));
});

test('Bit template policy refuses interrupted or partial verification even with passing counts', () => {
  const config = { approvers: ['owner'], allowedActions: ['apply-template-fix'], host: { branchPrefix: 'bit/' }, budget: { maxFixesPerDay: 10, maxProposalsPerDay: 20, maxTokensPerDay: 50000, maxCostPerDayUsd: 1 } };
  const clean = { ran: true, completed: true, exitCode: 0, passed: 4, failed: 0 };
  const verify = (testResult) => evaluateGates({ action: 'apply-template-fix', branchName: 'bit/1', proposalFiles: ['a.js'], actualFiles: ['a.js'], testResult, rollbackReady: true, approvedBy: 'owner', config, memory: emptyMemory() });
  assert.equal(verify(clean).gates.G2.pass, true);
  for (const partial of [{ completed: false }, { exitCode: 1 }, { cancelled: 1 }, { skipped: 1 }]) {
    const gate = verify({ ...clean, ...partial });
    assert.equal(gate.gates.G2.pass, false);
    assert.equal(gate.allowed, false);
  }
});

test('Bit watcher reads a replacement log of the same size', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-bit-rotation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'app.log');
  const scan = () => collectObservations({ rootDir: dir, logFiles: ['app.log'] });
  fs.writeFileSync(log, 'ERROR first\n');
  assert.equal(scan().length, 1);
  fs.renameSync(log, path.join(dir, 'app.old.log'));
  fs.writeFileSync(log, 'ERROR other\n');
  assert.deepEqual(scan().map((item) => item.text), ['ERROR other']);
  assert.equal(scan().length, 0);
});
