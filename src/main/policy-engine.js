// @ts-check
// Deterministic Policy Engine for Predictive Coding & Self-Healing Production.
// Classifies changes strictly by file paths, diff size, operations, and safety prerequisites
// (NEVER is hard-enforced deterministically, never by model opinion).

const NEVER_PATH_RE = /(?:^|[/\\._-])(auth|login|oauth|sso|session|token|jwt|secret|credential|encrypt|decrypt|crypto|kms|payment|billing|stripe|checkout|invoice|migration|migrate|schema|prisma|\.env)(?:[/\\._-]|$)/i;
const NEVER_OPS = new Set(['network', 'install', 'migration', 'schema_change', 'secret_write', 'auth_change']);
const AUTO_CATEGORIES = new Set(['null_guard', 'missing_import', 'typo', 'timeout_retry', 'env_default', 'cache_invalidation', 'off_by_one', 'boilerplate_route', 'unit_test']);

/**
 * @param {{
 *   files?: string[],
 *   diffLines?: number,
 *   category?: string,
 *   operations?: string[],
 *   hasTests?: boolean,
 *   hasFlag?: boolean,
 *   hasWatchdog?: boolean,
 *   hasTtlFlagStore?: boolean,
 * }} input
 */
function classifyChange(input = {}) {
  const files = Array.isArray(input.files) ? input.files.map((f) => String(f || '').replace(/\\/g, '/')) : [];
  const ops = Array.isArray(input.operations) ? input.operations.map((o) => String(o || '').toLowerCase()) : [];
  const diffLines = Number(input.diffLines) || 0;
  const reasons = [];

  for (const f of files) {
    if (NEVER_PATH_RE.test(f)) {
      reasons.push(`Protected path matches NEVER policy: ${f}`);
    }
  }
  for (const op of ops) {
    if (NEVER_OPS.has(op)) {
      reasons.push(`Blocked operation in NEVER policy: ${op}`);
    }
  }
  if (reasons.length) {
    return { tier: 'NEVER', reasons };
  }

  if (files.length > 3) reasons.push(`Diff touches ${files.length} files (AUTO limit is 3)`);
  if (diffLines > 80) reasons.push(`Diff modifies ${diffLines} lines (AUTO limit is 80)`);
  if (input.hasTests === false) reasons.push('Target project has no existing test suite (downgraded to REVIEW)');
  if (input.hasFlag === false) reasons.push('Fix is not gated behind a runtime feature flag');
  if (input.hasWatchdog === false) reasons.push('No server/edge heal-watchdog configured');
  if (input.hasTtlFlagStore === false) reasons.push('Flag store lacks server-side TTL support for Dead-Man Switch');

  const cat = String(input.category || '').toLowerCase();
  if (cat && !AUTO_CATEGORIES.has(cat)) {
    reasons.push(`Category "${cat}" requires human review`);
  }

  if (reasons.length) {
    return { tier: 'REVIEW', reasons };
  }
  return { tier: 'AUTO', reasons: ['Eligible for guarded automation within policy bounds'] };
}

/**
 * Evaluates deterministic canary rollback triggers.
 * @param {{
 *   errorRate?: number,
 *   baselineErrorRate?: number,
 *   p95Ms?: number,
 *   baselineP95Ms?: number,
 *   consecutiveHealthFails?: number,
 *   latencySourceAvailable?: boolean,
 * }} m
 */
function evaluateKillSwitch(m = {}) {
  const triggers = [];
  const err = Number(m.errorRate) || 0;
  const baseErr = Number(m.baselineErrorRate) || 0;
  if ((baseErr > 0 && err >= baseErr * 2) || (err - baseErr >= 1.0)) {
    triggers.push(`Error rate spiked (${err}% vs baseline ${baseErr}%)`);
  }
  if (m.latencySourceAvailable !== false && Number(m.baselineP95Ms) > 0 && Number(m.p95Ms) > Number(m.baselineP95Ms) * 1.3) {
    triggers.push(`p95 latency exceeded +30% (${m.p95Ms}ms vs baseline ${m.baselineP95Ms}ms)`);
  }
  if ((Number(m.consecutiveHealthFails) || 0) >= 3) {
    triggers.push(`Health check failed ${m.consecutiveHealthFails} consecutive times`);
  }
  return { shouldRollback: triggers.length > 0, triggers };
}

/** Auto-ON after a rollback is permanently forbidden; human approval is required. */
function canAutoEnable() {
  return false;
}

module.exports = { classifyChange, evaluateKillSwitch, canAutoEnable, NEVER_PATH_RE, AUTO_CATEGORIES };
