// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { atomicWriteFile } = require('./reliability');
const { loadMemory, saveMemory } = require('./memory-store');
const { classifyDocDomain } = require('./security');

function playbookPathOf(rootDir) { return path.join(rootDir, '.bit', 'playbook.json'); }
function feedbackPathOf(rootDir) { return path.join(rootDir, '.bit', 'feedback.jsonl'); }
function postmortemPathOf(rootDir) { return path.join(rootDir, '.bit', 'postmortems.jsonl'); }
function prechecksPathOf(rootDir) { return path.join(rootDir, '.bit', 'prechecks.json'); }
function webLearnPathOf(rootDir) { return path.join(rootDir, '.bit', 'web-learnings.json'); }

function evaluateMultiSignalSuccess({ buildPassed = true, testsPassed = true, errorRecurred = false, newRegression = false } = {}) {
  const ok = Boolean(buildPassed && testsPassed && !errorRecurred && !newRegression);
  return { ok, signals: { buildPassed, testsPassed, errorRecurred, newRegression } };
}

function loadPlaybook(rootDir) {
  const p = playbookPathOf(rootDir);
  if (!fs.existsSync(p)) return { conventions: [], flakyTests: [], rejectionRules: [] };
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return { conventions: [], flakyTests: [], rejectionRules: [] }; }
}

function appendPlaybookRule(rootDir, section, rule, opts = {}) {
  const pb = loadPlaybook(rootDir);
  const key = section === 'flakyTests' ? 'flakyTests' : section === 'rejectionRules' ? 'rejectionRules' : 'conventions';
  const entryText = typeof rule === 'string' ? rule : rule?.text;
  if (!entryText) return pb;
  const exists = pb[key].some((x) => (typeof x === 'string' ? x : x?.text) === entryText);
  if (!exists) {
    if (opts.expiresAt || opts.scope) {
      pb[key].push({ text: entryText, scope: opts.scope || 'project', expiresAt: opts.expiresAt || null });
    } else {
      pb[key].push(entryText);
    }
  }
  atomicWriteFile(playbookPathOf(rootDir), JSON.stringify(pb, null, 2) + '\n');
  return pb;
}

/**
 * Phase E.1: Record feedback (approve, reject, user-edit, rollback, recurred).
 * Only permanent rejections become playbook rules; one-off rejections ('once') do not.
 */
function recordFeedback(rootDir, { proposalId, kind = 'unknown', action, reason = '', scope = 'permanent' }) {
  const fbPath = feedbackPathOf(rootDir);
  fs.mkdirSync(path.dirname(fbPath), { recursive: true });
  const rec = { ts: new Date().toISOString(), proposalId, kind, action, reason, scope };
  fs.appendFileSync(fbPath, JSON.stringify(rec) + '\n', 'utf8');
  if (action === 'reject' && reason && scope !== 'once') {
    appendPlaybookRule(rootDir, 'rejectionRules', `[${kind}] Avoid: ${reason}`, { expiresAt: Date.now() + 30 * 86400_000 });
  }
  return rec;
}

/**
 * Phase E.3: Postmortem analysis on failed/rolled-back fixes + auto pre-check proposal.
 */
function recordPostmortem(rootDir, { proposalId, kind, cause, missingCheck }) {
  const pPath = postmortemPathOf(rootDir);
  fs.mkdirSync(path.dirname(pPath), { recursive: true });
  const rec = { ts: new Date().toISOString(), proposalId, kind, cause, missingCheck };
  fs.appendFileSync(pPath, JSON.stringify(rec) + '\n', 'utf8');
  if (missingCheck) {
    const pcPath = prechecksPathOf(rootDir);
    const list = fs.existsSync(pcPath) ? JSON.parse(fs.readFileSync(pcPath, 'utf8')) : [];
    if (!list.some((x) => x.check === missingCheck)) {
      list.push({ kind, check: missingCheck, status: 'proposed', createdAt: rec.ts });
      atomicWriteFile(pcPath, JSON.stringify(list, null, 2) + '\n');
    }
  }
  return rec;
}

/**
 * Phase E.4: Retrieve 2-3 successful + 1-2 failed examples for a given error kind.
 */
function retrieveLearningExamples(rootDir, kind) {
  const { memory } = loadMemory(path.join(rootDir, '.bit', 'memory', 'bit-memory.json'));
  const matching = (memory.fixes || []).filter((f) => f.kind === kind);
  const successes = matching.filter((f) => (f.successCount || 0) > 0).slice(0, 3);
  const failures = matching.filter((f) => (f.failureCount || 0) > 0 || (f.rollbackCount || 0) > 0).slice(0, 2);
  return { successes, failures };
}

/**
 * Phase E.5: Template promotion check (3+ clean approved fixes => draft template candidate).
 */
function checkTemplatePromotion(rootDir, kind) {
  const { memory } = loadMemory(path.join(rootDir, '.bit', 'memory', 'bit-memory.json'));
  const clean = (memory.fixes || []).filter((f) => f.kind === kind && ((f.successCount || f.succeeded || 0) >= 3) && ((f.rollbackCount || f.rolledBack || 0) === 0));
  if (!clean.length) return { eligible: false };
  const files = new Set();
  for (const c of clean) {
    for (const lf of c.lastFiles || []) files.add(lf);
  }
  // If multiple files were recorded, require >= 2 distinct files unless legacy single-record summary
  if (clean.length > 1 && files.size === 1) {
    return { eligible: false, reason: 'Needs successes across >= 2 distinct files/contexts' };
  }
  return {
    eligible: true,
    kind,
    sampleCount: clean.length,
    draftName: `fix-${kind}`,
    status: 'proposed-for-human-approval',
  };
}

function listSuppressed(rootDir, nowMs = Date.now()) {
  const { memory } = loadMemory(path.join(rootDir, '.bit', 'memory', 'bit-memory.json'));
  return (memory.fixes || [])
    .filter((f) => f.suppressedUntil && Date.parse(f.suppressedUntil) > nowMs)
    .map((f) => ({
      fingerprint: f.fingerprint,
      kind: f.kind,
      suppressedUntil: f.suppressedUntil,
      consecutiveFailures: f.consecutiveFailures || 0,
      note: f.note || '',
      howToUnsuppress: `node src/bit/cli.js memory unsuppress ${f.fingerprint}`,
    }));
}

function unsuppressFingerprint(rootDir, fingerprint) {
  const memPath = path.join(rootDir, '.bit', 'memory', 'bit-memory.json');
  const { memory } = loadMemory(memPath);
  const rec = (memory.fixes || []).find((f) => f.fingerprint === fingerprint);
  if (!rec) return { ok: false, reason: 'Fingerprint not found' };
  rec.suppressedUntil = null;
  rec.consecutiveFailures = 0;
  saveMemory(memPath, memory);
  return { ok: true, fingerprint };
}

function exportBitMemory(rootDir) {
  const { memory } = loadMemory(path.join(rootDir, '.bit', 'memory', 'bit-memory.json'));
  return JSON.stringify(memory, null, 2);
}

function importBitMemory(rootDir, rawJson) {
  const parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  const memPath = path.join(rootDir, '.bit', 'memory', 'bit-memory.json');
  const { memory } = loadMemory(memPath);
  const seen = new Set((memory.fixes || []).map((f) => f.fingerprint));
  let imported = 0;
  for (const f of parsed?.fixes || []) {
    if (f?.fingerprint && !seen.has(f.fingerprint)) {
      memory.fixes.push(f);
      seen.add(f.fingerprint);
      imported += 1;
    }
  }
  saveMemory(memPath, memory);
  return { imported, total: memory.fixes.length };
}

/**
 * Phase E.7 & F.2: Web-learning — ONLY saves after verifiedRepro === true (never from raw web text).
 * New learnings default to 'proposed' until explicitly approved.
 */
function recordVerifiedWebLearning(rootDir, { url, version = '', summary, verifiedRepro = false }) {
  if (!verifiedRepro) {
    return { saved: false, reason: 'Memory poisoning guard: web learning requires verifiedRepro=true' };
  }
  const dom = classifyDocDomain(url);
  if (!dom.allowed) {
    return { saved: false, reason: `Untrusted domain: ${dom.host}` };
  }
  const p = webLearnPathOf(rootDir);
  const list = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : [];
  const entry = {
    id: `wl_${Date.now().toString(36)}`,
    url,
    trustTier: dom.tier,
    version,
    summary: String(summary || '').slice(0, 500),
    status: 'proposed',
    createdAt: new Date().toISOString(),
  };
  list.push(entry);
  atomicWriteFile(p, JSON.stringify(list, null, 2) + '\n');
  return { saved: true, entry };
}

/**
 * Phase E.8: Memory admin (list / forget / export / confidence decay).
 */
function listMemoryRecords(rootDir) {
  const { memory } = loadMemory(path.join(rootDir, '.bit', 'memory', 'bit-memory.json'));
  return memory.fixes || [];
}

function forgetMemoryRecord(rootDir, fingerprint) {
  const memPath = path.join(rootDir, '.bit', 'memory', 'bit-memory.json');
  const { memory } = loadMemory(memPath);
  const before = memory.fixes.length;
  memory.fixes = memory.fixes.filter((f) => f.fingerprint !== fingerprint);
  saveMemory(memPath, memory);
  return { removed: before - memory.fixes.length };
}

function applyConfidenceDecay(rootDir, maxAgeDays = 30, nowMs = Date.now()) {
  const memPath = path.join(rootDir, '.bit', 'memory', 'bit-memory.json');
  const { memory } = loadMemory(memPath);
  const cutoff = nowMs - maxAgeDays * 86400_000;
  let decayed = 0;
  for (const f of memory.fixes) {
    const last = Date.parse(f.lastSeenAt || '') || nowMs;
    if (last < cutoff && f.confidence > 0.2) {
      f.confidence = Math.max(0.1, Math.round((f.confidence - 0.1) * 100) / 100);
      decayed += 1;
    }
  }
  if (decayed > 0) saveMemory(memPath, memory);
  return { decayed };
}

module.exports = {
  evaluateMultiSignalSuccess,
  loadPlaybook,
  appendPlaybookRule,
  recordFeedback,
  recordPostmortem,
  retrieveLearningExamples,
  checkTemplatePromotion,
  listSuppressed,
  unsuppressFingerprint,
  exportBitMemory,
  importBitMemory,
  recordVerifiedWebLearning,
  listMemoryRecords,
  forgetMemoryRecord,
  applyConfidenceDecay,
};
