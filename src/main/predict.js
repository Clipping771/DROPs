// @ts-check
// Predictive Coding Engine (L0-L3): collects signals from event-bus, codegraph, git, plans,
// and Dream Mode/lessons; ranks candidate next tasks; manages local .drops/predict-profile.json.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const BUILTIN_PATTERNS = [
  { id: 'model_to_route', trigger: /\b(model|schema|entity)\b/i, task: 'Create CRUD API routes for the new model', baseWeight: 0.82, category: 'boilerplate_route' },
  { id: 'route_to_test', trigger: /\b(route|endpoint|controller|api)\b/i, task: 'Add unit & integration tests for the API route', baseWeight: 0.85, category: 'unit_test' },
  { id: 'fix_to_regression', trigger: /\b(fix|bug|error|crash|null)\b/i, task: 'Write a regression test covering this bug fix', baseWeight: 0.86, category: 'unit_test' },
  { id: 'component_to_style', trigger: /\b(component|page|modal|card|panel)\b/i, task: 'Add responsive styles and theme tokens for the UI component', baseWeight: 0.74, category: 'boilerplate_route' },
  { id: 'func_to_unit_test', trigger: /\b(function|module|helper|service|util)\b/i, task: 'Add unit tests for the new module functions', baseWeight: 0.80, category: 'unit_test' },
  { id: 'feature_to_docs', trigger: /\b(feature|cli|command|flag|ipc)\b/i, task: 'Update README / architecture docs for the new feature', baseWeight: 0.68, category: 'boilerplate_route' },
  { id: 'form_to_validation', trigger: /\b(form|input|submit|payload)\b/i, task: 'Add input validation & error state handling', baseWeight: 0.77, category: 'null_guard' },
  { id: 'fetch_to_retry', trigger: /\b(fetch|http|webhook|client|request)\b/i, task: 'Add timeout & retry/backoff handling for network calls', baseWeight: 0.73, category: 'timeout_retry' },
  { id: 'env_to_default', trigger: /\b(env|config|settings)\b/i, task: 'Add safe default fallback and startup validation for config', baseWeight: 0.72, category: 'env_default' },
  { id: 'cache_to_invalidate', trigger: /\b(cache|memo|lru)\b/i, task: 'Add cache invalidation hook on write/update', baseWeight: 0.75, category: 'cache_invalidation' },
  { id: 'auth_to_reset', trigger: /\b(signup|register|login)\b/i, task: 'Add password reset & session expiry tests', baseWeight: 0.65, category: 'unit_test' },
  { id: 'test_fail_to_fix', trigger: /\b(fail|failing|broken|assertion)\b/i, task: 'Diagnose and patch the failing test root cause', baseWeight: 0.84, category: 'null_guard' },
  { id: 'migration_to_seed', trigger: /\b(table|column|index)\b/i, task: 'Update seed/fixture data to match schema changes', baseWeight: 0.66, category: 'boilerplate_route' },
  { id: 'api_to_types', trigger: /\b(interface|dto|type|contract)\b/i, task: 'Sync TypeScript/JSDoc types across callers', baseWeight: 0.76, category: 'missing_import' },
  { id: 'pr_to_verify', trigger: /\b(commit|pr|ship|release)\b/i, task: 'Run full lint, typecheck, and test verification suite', baseWeight: 0.88, category: 'unit_test' },
];

const sessionDismissed = new Map(); // sessionId -> Set<patternId>

function profilePath(projectDir) {
  return path.join(projectDir, '.drops', 'predict-profile.json');
}

function loadProfile(projectDir) {
  const fallback = { version: 1, patterns: {}, stats: { shown: 0, accepted: 0, edited: 0, dismissed: 0, expired: 0, wastedBuilds: 0, timeSavedSec: 0 } };
  if (!projectDir) return fallback;
  const f = profilePath(projectDir);
  if (!fs.existsSync(f)) return fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
    return {
      version: 1,
      patterns: parsed?.patterns && typeof parsed.patterns === 'object' ? parsed.patterns : {},
      stats: { ...fallback.stats, ...(parsed?.stats || {}) },
    };
  } catch {
    return fallback;
  }
}

function saveProfile(projectDir, profile) {
  if (!projectDir) return;
  const f = profilePath(projectDir);
  require('./store').writeJson(f, profile, { pretty: true, backup: true });
  // Counters of this computer are no work of the user: they do not show up as a new file in "git status".
  const ignore = path.join(path.dirname(f), '.gitignore');
  if (!fs.existsSync(ignore)) try { fs.writeFileSync(ignore, 'predict-profile.json*\n.gitignore\n'); } catch { /* a read-only project */ }
}

function scoreCandidate({ patternWeight, hasCodegraphProof, matchesSession, matchesSpec, acceptRate }) {
  const score = (
    0.30 * Math.max(0, Math.min(1, patternWeight)) +
    0.25 * (hasCodegraphProof ? 1 : 0.2) +
    0.20 * (matchesSession ? 1 : 0.3) +
    0.15 * (matchesSpec ? 1 : 0.25) +
    0.10 * Math.max(0, Math.min(1, acceptRate))
  );
  return Math.round(score * 1000) / 1000;
}

/**
 * Generates up to 3 ranked next-task predictions for the current session & project.
 * Respects L0-L3 level, session dismissals, Dream/incident hotspots, and thresholds.
 * @param {{
 *   projectDir?: string,
 *   sessionId?: string,
 *   lastUserText?: string,
 *   editedFiles?: string[],
 *   plan?: any,
 *   level?: string,
 *   thresholds?: { show?: number, speculate?: number },
 *   hotspots?: string[],
 * }} [opts]
 */
function suggestNext(opts = {}) {
  const {
    projectDir = '',
    sessionId = '',
    lastUserText = '',
    editedFiles = [],
    plan = null,
    level = 'L1',
    thresholds = { show: 0.60, speculate: 0.85 },
    hotspots = [],
  } = opts;
  if (!projectDir || !fs.existsSync(projectDir)) return [];
  const profile = loadProfile(projectDir);
  const dismissed = sessionDismissed.get(sessionId) || new Set();

  // Gather Dream Mode & codegraph signals safely
  let dreamText = '';
  try { dreamText = require('./dream').latestBrief(projectDir)?.text || ''; } catch { /* optional */ }
  let graph = null;
  try { graph = require('./codegraph').buildGraph(projectDir, { cache: true }); } catch { /* optional */ }

  const existingEdited = (editedFiles || []).filter((f) => fs.existsSync(path.join(projectDir, f)));
  const primaryFile = existingEdited[0] ? path.basename(existingEdited[0]) : '';
  const allEditedAreTests = existingEdited.length > 0 && existingEdited.every((f) => /\.(test|spec)\./i.test(f));
  const hasUiFile = existingEdited.some((f) => /\.(tsx|jsx|vue|svelte|html|css)$/i.test(f));
  const contextText = [lastUserText, ...existingEdited, dreamText].join('\n');
  const planRemaining = Array.isArray(plan?.steps) ? plan.steps.join(' ') : '';
  const candidates = [];

  for (const pat of BUILTIN_PATTERNS) {
    if (dismissed.has(pat.id)) continue;
    if (pat.category === 'unit_test' && allEditedAreTests) continue;
    if (pat.id === 'component_to_style' && existingEdited.length > 0 && !hasUiFile) continue;

    const matchesSession = pat.trigger.test(contextText);
    const matchesSpec = planRemaining ? pat.trigger.test(planRemaining) : false;

    // Codegraph proof: e.g. edited file has no corresponding test file or has dependents
    let hasCodegraphProof = false;
    let dependentCount = 0;
    if (graph && existingEdited.length) {
      hasCodegraphProof = existingEdited.some((f) => {
        const base = path.basename(f).replace(/\.[^.]+$/, '');
        const hasTest = Array.from(graph.files || []).some((gf) => gf.includes(base) && /\.(test|spec)\./i.test(gf));
        const depSize = graph.importedBy?.get?.(f)?.size || 0;
        if (depSize > dependentCount) dependentCount = depSize;
        return pat.category === 'unit_test' ? !hasTest : depSize > 0;
      });
    }

    if (!matchesSession && !matchesSpec && !hasCodegraphProof) continue;
    // "this bug fix" needs a fix: a file without a test is no sign of one.
    if (pat.id === 'fix_to_regression' && !matchesSpec && !pat.trigger.test(lastUserText || '')) continue;
    // Avoid noisy generic code suggestions on pure Q&A turns with no edited files or pending plan.
    if (!existingEdited.length && !matchesSpec && !hasCodegraphProof && pat.id !== 'pr_to_verify') continue;

    const pState = profile.patterns[pat.id] || { weight: pat.baseWeight, accepted: 0, dismissed: 0, shown: 0 };
    const acceptRate = pState.shown > 0 ? pState.accepted / pState.shown : 0.6;
    const confidence = scoreCandidate({
      patternWeight: pState.weight ?? pat.baseWeight,
      hasCodegraphProof,
      matchesSession,
      matchesSpec,
      acceptRate,
    });

    if (confidence < (thresholds.show ?? 0.60)) continue;

    const isHotspot = Array.isArray(hotspots) && existingEdited.some((f) => hotspots.includes(f));
    const rationale = [
      matchesSession ? `session-signal: matched "${pat.id}"` : null,
      hasCodegraphProof ? (pat.category === 'unit_test' ? `codegraph-gap: no test found for ${primaryFile || 'edited file'}` : `codegraph-impact: ${dependentCount} dependent file(s)`) : null,
      matchesSpec ? 'spec-match: aligns with pending plan step' : null,
      isHotspot ? 'heal-hotspot: module had recent production incidents' : null,
    ].filter(Boolean);

    let taskText = pat.task;
    if (primaryFile) {
      if (pat.id === 'fix_to_regression') taskText = `Write a regression test for ${primaryFile} covering this bug fix`;
      else if (pat.id === 'func_to_unit_test') taskText = `Add unit tests for ${primaryFile}`;
      else if (pat.id === 'api_to_types' && dependentCount > 0) taskText = `Verify types across ${dependentCount} dependent file(s) of ${primaryFile}`;
      else if (pat.id === 'component_to_style') taskText = `Refine responsive layout & theme tokens in ${primaryFile}`;
    }
    if (isHotspot && pat.category === 'unit_test') taskText = `${taskText} (hotspot module)`;

    candidates.push({
      id: `pred_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      patternId: pat.id,
      category: pat.category,
      sessionId,
      task: taskText,
      rationale,
      signals: [
        ...(matchesSession ? ['session-sequence'] : []),
        ...(hasCodegraphProof ? ['codegraph-gap'] : []),
        ...(matchesSpec ? ['spec-step'] : []),
        ...(isHotspot ? ['heal-hotspot'] : []),
      ],
      confidence,
      level: confidence >= (thresholds.speculate ?? 0.85) && (level === 'L2' || level === 'L3') ? level : 'L1',
      filesTouched: existingEdited.slice(0, 3),
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      outcome: null,
    });
  }

  candidates.sort((a, b) => b.confidence - a.confidence);
  const top = candidates.slice(0, 3);

  if (top.length && level !== 'L0') {
    profile.stats.shown += 1;
    const p0 = (profile.patterns[top[0].patternId] ||= { weight: 0.75, accepted: 0, dismissed: 0, shown: 0 });
    p0.shown += 1;
    saveProfile(projectDir, profile);
    try {
      require('./event-bus').emitEvent('predict.shown', {
        sessionId,
        projectDir,
        data: { id: top[0].id, patternId: top[0].patternId, confidence: top[0].confidence, level: top[0].level },
      });
    } catch { /* non-fatal */ }
  }

  return level === 'L0' ? [] : top;
}

/**
 * Feedback learning loop: updates .drops/predict-profile.json weights based on user decision.
 * @param {string} projectDir
 * @param {{ sessionId?: string, predictionId?: string, patternId: string, outcome: 'accepted'|'edited'|'dismissed'|'expired', estimatedSavedSec?: number }} info
 */
function recordOutcome(projectDir, info) {
  const profile = loadProfile(projectDir);
  const pat = BUILTIN_PATTERNS.find((p) => p.id === info.patternId);
  const pState = (profile.patterns[info.patternId] ||= { weight: pat?.baseWeight || 0.75, accepted: 0, dismissed: 0, shown: 1 });

  if (info.outcome === 'accepted') {
    profile.stats.accepted += 1;
    profile.stats.timeSavedSec += Number(info.estimatedSavedSec) || 90;
    pState.accepted += 1;
    pState.weight = Math.min(0.98, Math.round((pState.weight + 0.04) * 1000) / 1000);
  } else if (info.outcome === 'edited') {
    profile.stats.edited += 1;
    profile.stats.timeSavedSec += Number(info.estimatedSavedSec) || 60;
    pState.accepted += 1;
    pState.weight = Math.min(0.95, Math.round((pState.weight + 0.02) * 1000) / 1000);
  } else if (info.outcome === 'dismissed') {
    profile.stats.dismissed += 1;
    pState.dismissed += 1;
    pState.weight = Math.max(0.15, Math.round((pState.weight - 0.08) * 1000) / 1000);
    if (info.sessionId) {
      if (!sessionDismissed.has(info.sessionId)) sessionDismissed.set(info.sessionId, new Set());
      sessionDismissed.get(info.sessionId).add(info.patternId);
      while (sessionDismissed.size > 100) sessionDismissed.delete(sessionDismissed.keys().next().value);
    }
  } else if (info.outcome === 'expired') {
    profile.stats.expired += 1;
    pState.weight = Math.max(0.20, Math.round((pState.weight - 0.02) * 1000) / 1000);
  }

  saveProfile(projectDir, profile);
  try {
    require('./event-bus').emitEvent('predict.outcome', {
      sessionId: info.sessionId,
      projectDir,
      data: { predictionId: info.predictionId, patternId: info.patternId, outcome: info.outcome, newWeight: pState.weight },
    });
  } catch { /* non-fatal */ }

  return profile;
}

function getPredictMetrics(projectDir) {
  const { stats } = loadProfile(projectDir);
  const shown = Math.max(1, stats.shown);
  const acceptedTotal = stats.accepted + stats.edited;
  return {
    ...stats,
    acceptRate: Math.round((acceptedTotal / shown) * 1000) / 10,
    dismissRate: Math.round((stats.dismissed / shown) * 1000) / 10,
  };
}

function resetProfile(projectDir) {
  const f = profilePath(projectDir);
  if (fs.existsSync(f)) fs.rmSync(f, { force: true });
  return loadProfile(projectDir);
}

module.exports = { BUILTIN_PATTERNS, suggestNext, recordOutcome, getPredictMetrics, loadProfile, resetProfile, scoreCandidate };
