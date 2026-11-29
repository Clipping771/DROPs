// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const { validateConfig, loadConfig } = require('../../src/bit/config');
const { BIT_STATES, POLICY_CLASSES, CAN_AUTO_ENABLE, SILENCE_IS_APPROVAL } = require('../../src/bit/types');
const { createAuditRecord, appendAudit } = require('../../src/bit/logger');
const { mapping, invokeDrops } = require('../../src/bit/drops-adapter');
const { wake } = require('../../src/bit/index');
const waker = require('../../src/bit/waker');
const watcher = require('../../src/bit/watcher');
const classifier = require('../../src/bit/classifier');
const planner = require('../../src/bit/planner');
const policy = require('../../src/bit/policy');
const testRunner = require('../../src/bit/test-runner');
const approval = require('../../src/bit/approval');
const memoryStore = require('../../src/bit/memory-store');
const rollback = require('../../src/bit/rollback');
const killswitch = require('../../src/bit/killswitch');
const scrub = require('../../src/bit/scrub');
const templates = require('../../src/bit/templates');

function cloneValidConfig() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'bit.config.json'), 'utf8'));
}

test('Phase 0 config validator: valid bit.config.json passes', () => {
  const loaded = loadConfig(ROOT);
  assert.equal(loaded.valid, true, loaded.errors.join('; '));
  assert.deepEqual(loaded.errors, []);
  assert.deepEqual(loaded.config.approvers, ['owner']);
});

test('Phase 0 config validator: rejects unknown fields (top-level and nested)', () => {
  const topBad = { ...cloneValidConfig(), unexpectedField: true };
  const r1 = validateConfig(topBad);
  assert.equal(r1.valid, false);
  assert.ok(r1.errors.some((e) => e.includes('unexpectedField')));

  const nestedBad = cloneValidConfig();
  nestedBad.budget.extraCap = 5;
  const r2 = validateConfig(nestedBad);
  assert.equal(r2.valid, false);
  assert.ok(r2.errors.some((e) => e.includes('budget.extraCap')));
});

test('Phase 0 config validator: rejects negative budgets', () => {
  for (const field of ['maxFixesPerDay', 'maxProposalsPerDay', 'maxTokensPerDay', 'maxCostPerDayUsd']) {
    const cfg = cloneValidConfig();
    cfg.budget[field] = -1;
    const res = validateConfig(cfg);
    assert.equal(res.valid, false, `expected negative budget.${field} to fail`);
    assert.ok(res.errors.some((e) => e.includes(`budget.${field}`)));
  }
});

test('Phase 0 config validator: rejects missing testCommand when apply is enabled', () => {
  const cfg = cloneValidConfig();
  cfg.host.testCommand = '';
  const res = validateConfig(cfg);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes('testCommand')));
});

test('Phase 0 config validator: rejects missing, empty, or non-string approvers', () => {
  const missing = cloneValidConfig();
  delete missing.approvers;
  assert.equal(validateConfig(missing).valid, false);

  const empty = { ...cloneValidConfig(), approvers: [] };
  assert.equal(validateConfig(empty).valid, false);

  const nonString = { ...cloneValidConfig(), approvers: [123] };
  assert.equal(validateConfig(nonString).valid, false);

  const blankString = { ...cloneValidConfig(), approvers: ['   '] };
  assert.equal(validateConfig(blankString).valid, false);
});

test('Phase 0 bit status: runs and prints SLEEPING / config-valid without touching host code', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'src/bit/cli.js'), 'status'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(out, /Bit status: SLEEPING/);
  assert.match(out, /Config: config-valid/);
  assert.match(out, /Kill-switch \(\.bit\/KILL\): absent/);
  assert.match(out, /Approvers: owner/);
});

test('Phase 0 contract: types, audit actor, adapter mapping, and policy constants', () => {
  assert.equal(BIT_STATES.SLEEPING, 'SLEEPING');
  assert.equal(BIT_STATES.WAITING_APPROVAL, 'WAITING_APPROVAL');
  assert.equal(POLICY_CLASSES.NEVER, 'NEVER');
  assert.equal(POLICY_CLASSES.REVIEW, 'REVIEW');
  assert.equal(POLICY_CLASSES.AUTO, 'AUTO');
  assert.equal(CAN_AUTO_ENABLE, false);
  assert.equal(SILENCE_IS_APPROVAL, false);

  const rec = createAuditRecord({ event: 'approval', actor: 'owner', proposalId: 'bit-1', policyClass: 'REVIEW' });
  assert.equal(rec.actor, 'owner');
  assert.equal(rec.proposalId, 'bit-1');

  assert.equal(typeof mapping.verified, 'boolean');
  for (const op of ['observe', 'propose-fix', 'verify', 'apply', 'rollback']) {
    assert.ok(mapping.operations[op], `missing mapping operation ${op}`);
  }
  assert.equal(typeof wake, 'function');
  assert.equal(typeof waker.acquireLock, 'function');
  assert.equal(typeof watcher.collectObservations, 'function');
  assert.equal(typeof classifier.classifyObservation, 'function');
  assert.equal(typeof planner.planProposal, 'function');
  assert.equal(typeof policy.evaluateGates, 'function');
  assert.equal(typeof invokeDrops, 'function');
  assert.equal(typeof testRunner.runHostTests, 'function');
  assert.equal(typeof approval.recordDecision, 'function');
  assert.equal(typeof memoryStore.loadMemory, 'function');
  assert.equal(typeof appendAudit, 'function');
  assert.equal(typeof rollback.executeRollback, 'function');
  assert.equal(typeof killswitch.isKilled, 'function');
  assert.equal(typeof scrub.scrubText, 'function');
  assert.equal(typeof templates.getTemplate, 'function');
});

test('Phase 0 hygiene: no person names appear in src/bit/, bit.config.json, or tests/bit/', () => {
  const banned = Buffer.from('aXJhandA==', 'base64').toString('utf8').slice(0, 4); // 4-char person name from spec
  const re = new RegExp(banned, 'i');
  const walk = (p) => {
    const st = fs.statSync(p);
    if (st.isDirectory()) return fs.readdirSync(p).flatMap((n) => walk(path.join(p, n)));
    return [p];
  };
  const targets = [
    path.join(ROOT, 'bit.config.json'),
    ...walk(path.join(ROOT, 'src/bit')),
    ...walk(path.join(ROOT, 'tests/bit')),
  ];
  for (const file of targets) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(re.test(content), false, `Disallowed person name found in ${path.relative(ROOT, file)}`);
  }
});
