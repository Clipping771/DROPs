// @ts-check
'use strict';

const path = require('path');
const { POLICY_CLASSES, CAN_AUTO_ENABLE, SILENCE_IS_APPROVAL } = require('./types');

const HARD_NEVER_ACTIONS = new Set([
  'payment', 'purchase', 'refund', 'delete-production-data', 'drop-table',
  'message-customers', 'publish', 'change-own-policy', 'disable-tests',
  'disable-killswitch', 'disable-audit',
]);

const AUTO_ACTIONS = new Set([
  'observe', 'classify', 'write-audit-log', 'update-memory', 'propose',
]);

const REVIEW_ACTIONS = new Set([
  'apply-template-fix', 'drops-code-change', 'dependency-patch',
  'theme-change', 'config-change', 'run-tests',
]);

const FORBIDDEN_PATHS = [
  /^bit\.config\.json$/i,
  /^src\/bit\//i,
  /^\.bit\/KILL$/i,
];

/**
 * Classify an action into NEVER / REVIEW / AUTO per Spec Section 8.
 * @param {string} action
 * @param {{ allowedActions?: string[], forbiddenActions?: string[] }} [config]
 * @returns {import('./types').PolicyClass}
 */
function classifyAction(action, config = {}) {
  if (!action || HARD_NEVER_ACTIONS.has(action)) return POLICY_CLASSES.NEVER;
  if (Array.isArray(config.forbiddenActions) && config.forbiddenActions.includes(action)) {
    return POLICY_CLASSES.NEVER;
  }
  if (AUTO_ACTIONS.has(action)) return POLICY_CLASSES.AUTO;
  if (Array.isArray(config.allowedActions) && !config.allowedActions.includes(action)) {
    return POLICY_CLASSES.NEVER;
  }
  if (REVIEW_ACTIONS.has(action)) return POLICY_CLASSES.REVIEW;
  return POLICY_CLASSES.NEVER;
}

/**
 * Check daily budgets and 24-hour rolling rollback circuit breaker.
 * @param {{ budget?: Record<string, number>, circuitBreaker?: { maxRollbacksPer24h?: number } }} config
 * @param {{ daily?: Record<string, any>, rollbackTimestamps?: number[] }} memory
 * @param {number} [nowMs]
 */
function checkBudgetAndBreaker(config, memory, nowMs = Date.now()) {
  const b = config?.budget || {};
  const d = memory?.daily || {};
  const maxRollbacks = config?.circuitBreaker?.maxRollbacksPer24h ?? 3;
  const dayAgo = nowMs - 24 * 60 * 60 * 1000;
  const recentRollbacks = (memory?.rollbackTimestamps || []).filter((ts) => ts >= dayAgo).length;

  const reasons = [];
  if (recentRollbacks >= maxRollbacks) reasons.push(`Circuit breaker tripped (${recentRollbacks}/${maxRollbacks} rollbacks in 24h)`);
  if ((d.fixesApplied || 0) >= (b.maxFixesPerDay ?? 3)) reasons.push('Daily fix budget exhausted');
  if ((d.proposalsCreated || 0) >= (b.maxProposalsPerDay ?? 10)) reasons.push('Daily proposal budget exhausted');
  if ((d.tokensUsed || 0) >= (b.maxTokensPerDay ?? 50000)) reasons.push('Daily token budget exhausted');
  if ((d.costUsd || 0) >= (b.maxCostPerDayUsd ?? 1.0)) reasons.push('Daily cost budget exhausted');

  return {
    ok: reasons.length === 0,
    breakerTripped: recentRollbacks >= maxRollbacks,
    recentRollbacks,
    reasons,
  };
}

function g1Scope({ branchName = '', filesChanged = [], config }) {
  const prefix = config?.host?.branchPrefix || 'bit/';
  if (!String(branchName).startsWith(prefix)) {
    return { pass: false, reason: `Branch "${branchName}" does not start with "${prefix}"` };
  }
  for (const f of filesChanged) {
    const norm = String(f).replace(/\\/g, '/').replace(/^\.\//, '');
    if (path.isAbsolute(f) || norm.startsWith('..') || FORBIDDEN_PATHS.some((re) => re.test(norm))) {
      return { pass: false, reason: `Forbidden path touched: ${f}` };
    }
  }
  return { pass: true };
}

function g2TestsGreen(testResult) {
  if (!testResult || !testResult.ran) return { pass: false, reason: 'Tests were not run' };
  if (testResult.failed > 0) return { pass: false, reason: `${testResult.failed} test(s) failed` };
  if (testResult.completed !== true || testResult.exitCode !== 0 || testResult.cancelled) {
    return { pass: false, reason: 'The test runner did not complete successfully' };
  }
  if (testResult.skipped) {
    const names = testResult.skippedNames?.join(', ');
    return { pass: false, reason: `The test runner skipped ${testResult.skipped} check(s)${names ? `: ${names}` : ''}` };
  }
  if ((testResult.passed || 0) <= 0) return { pass: false, reason: 'No passing tests for touched area (G2 fails closed)' };
  return { pass: true };
}

function g3IndependentDiff({ proposalFiles = [], actualFiles = [] }) {
  if (!actualFiles.length) return { pass: false, reason: 'No changed files found in worktree' };
  const norm = (arr) => [...new Set(arr.map((f) => String(f).replace(/\\/g, '/')))].sort();
  const a = norm(proposalFiles);
  const b = norm(actualFiles);
  if (a.length !== b.length || a.some((v, i) => v !== b[i])) {
    return { pass: false, reason: `Worktree diff mismatch (expected [${a.join(', ')}], actual [${b.join(', ')}])` };
  }
  return { pass: true };
}

function g4BudgetHealthy(config, memory, nowMs) {
  const res = checkBudgetAndBreaker(config, memory, nowMs);
  return res.ok ? { pass: true } : { pass: false, reason: res.reasons.join('; ') };
}

function g5RollbackReady(rollbackReady) {
  return rollbackReady ? { pass: true } : { pass: false, reason: 'Rollback path is not prepared' };
}

/**
 * Evaluate policy class and Gates G1-G5 before applying any change.
 * @param {{ action: string, branchName?: string, proposalFiles?: string[], actualFiles?: string[], testResult?: { ran: boolean, passed: number, failed: number, completed?: boolean, exitCode?: number, cancelled?: number, skipped?: number }, rollbackReady?: boolean, approvedBy?: string|null, config: any, memory: any, nowMs?: number }} opts
 */
function evaluateGates(opts) {
  const { action, config, memory, approvedBy = null, nowMs = Date.now() } = opts;
  const policyClass = classifyAction(action, config);

  if (policyClass === POLICY_CLASSES.NEVER) {
    return { allowed: false, policyClass, gates: {}, reasons: [`Action "${action}" is NEVER allowed`] };
  }

  if (policyClass === POLICY_CLASSES.REVIEW) {
    const validApprovers = Array.isArray(config?.approvers) ? config.approvers : [];
    if (!approvedBy || !validApprovers.includes(approvedBy)) {
      return { allowed: false, policyClass, gates: {}, reasons: ['Approval by an authorized approver is required (silence is not approval)'] };
    }
  }

  const gates = {
    G1: g1Scope({ branchName: opts.branchName, filesChanged: opts.actualFiles || opts.proposalFiles || [], config }),
    G2: g2TestsGreen(opts.testResult),
    G3: g3IndependentDiff({ proposalFiles: opts.proposalFiles, actualFiles: opts.actualFiles }),
    G4: g4BudgetHealthy(config, memory, nowMs),
    G5: g5RollbackReady(opts.rollbackReady),
  };

  const reasons = Object.entries(gates).filter(([, v]) => !v.pass).map(([k, v]) => `${k}: ${v.reason}`);
  return { allowed: reasons.length === 0, policyClass, gates, reasons };
}

module.exports = {
  POLICY_CLASSES,
  CAN_AUTO_ENABLE,
  SILENCE_IS_APPROVAL,
  classifyAction,
  checkBudgetAndBreaker,
  evaluateGates,
  g1Scope,
  g2TestsGreen,
  g3IndependentDiff,
  g4BudgetHealthy,
  g5RollbackReady,
};
