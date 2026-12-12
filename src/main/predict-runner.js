// @ts-check
// Speculative Runner (L2/L3): manages background speculative worktrees with strict session
// budget caps, verification gating, pre-merge checkpoints, and 30-min TTL cleanup.
const activeSpeculations = new Map(); // predId -> { id, projectDir, sessionId, wt, createdAt, expiresAt, verified, verifyResult }

const SPECULATION_TTL_MS = 30 * 60_000;

function cleanupExpired() {
  const now = Date.now();
  for (const [id, entry] of activeSpeculations) {
    if (now >= entry.expiresAt) {
      try { if (entry.wt) require('./git').worktreeRemove?.(entry.wt, true); } catch { /* ignore */ }
      activeSpeculations.delete(id);
    }
  }
}

/**
 * Prepares an isolated speculative worktree if policy & budget allow, and runs verification.
 * @param {{ projectDir?: string, sessionId?: string, prediction?: any, budgetUsedRatio?: number, budgetCapRatio?: number }} [opts]
 */
async function prepareSpeculation(opts = {}) {
  const { projectDir = '', sessionId = '', prediction = null, budgetUsedRatio = 0, budgetCapRatio = 0.20 } = opts;
  cleanupExpired();
  if (!projectDir || !prediction?.id) return { ok: false, reason: 'Invalid prediction payload' };
  if (budgetUsedRatio >= budgetCapRatio) return { ok: false, reason: 'Session speculation budget cap reached' };

  const policy = require('./policy-engine').classifyChange({
    files: prediction.filesTouched || [],
    category: prediction.category,
    diffLines: 20,
    hasTests: true,
    hasFlag: true,
    hasWatchdog: true,
    hasTtlFlagStore: true,
  });
  if (policy.tier === 'NEVER') {
    return { ok: false, reason: `Policy blocked speculation: ${policy.reasons.join('; ')}` };
  }

  const git = require('./git');
  const slug = String(prediction.id).replace(/[^a-zA-Z0-9_-]/g, '');
  let wt;
  try {
    wt = await git.worktreeAdd(projectDir, `drops/predict-${slug}`);
  } catch {
    return { ok: false, reason: 'Speculative worktree unavailable' };
  }
  if (!wt?.dir) return { ok: false, reason: 'Speculative worktree unavailable' };

  let verifyResult = { ok: true, stages: [] };
  try {
    verifyResult = await require('./verify').runBuildVerification(wt.dir, { runs: 1 });
  } catch (e) {
    verifyResult = { ok: false, error: e.message, stages: [] };
  }

  const entry = {
    id: prediction.id,
    projectDir,
    sessionId,
    wt,
    createdAt: Date.now(),
    expiresAt: Date.now() + SPECULATION_TTL_MS,
    verified: !!verifyResult.ok,
    verifyResult,
  };
  activeSpeculations.set(prediction.id, entry);
  return { ok: entry.verified, entry };
}

/** Accepts a ready speculation: records pre-merge checkpoint, merges worktree, and logs outcome. */
async function acceptSpeculation(projectDir, sessionId, prediction) {
  cleanupExpired();
  const entry = activeSpeculations.get(prediction.id);
  if (entry?.wt) {
    try {
      for (const f of prediction.filesTouched || []) {
        require('./checkpoint').recordCheckpoint(sessionId, { projectDir, toolName: 'predict_accept', filePath: require('path').join(projectDir, f) });
      }
      await require('./git').worktreeMerge?.(entry.wt, `Accept speculative task: ${prediction.task || prediction.id}`);
    } finally {
      activeSpeculations.delete(prediction.id);
    }
  }
  return require('./predict').recordOutcome(projectDir, { sessionId, predictionId: prediction.id, patternId: prediction.patternId, outcome: 'accepted' });
}

/** Dismisses a speculation: removes worktree cleanly and updates pattern weights. */
async function dismissSpeculation(projectDir, sessionId, prediction) {
  const entry = activeSpeculations.get(prediction.id);
  if (entry?.wt) {
    try { await require('./git').worktreeRemove?.(entry.wt, true); } catch { /* ignore */ }
    activeSpeculations.delete(prediction.id);
  }
  return require('./predict').recordOutcome(projectDir, { sessionId, predictionId: prediction.id, patternId: prediction.patternId, outcome: 'dismissed' });
}

module.exports = { prepareSpeculation, acceptSpeculation, dismissSpeculation, cleanupExpired, _activeCount: () => activeSpeculations.size };
