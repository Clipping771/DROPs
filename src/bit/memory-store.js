// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { scrubText } = require('./scrub');

const todayStr = (d = new Date()) => d.toISOString().slice(0, 10);
const round2 = (n) => Math.round(n * 100) / 100;

function emptyMemory(now = new Date()) {
  return {
    version: 1,
    updatedAt: now.toISOString(),
    fixes: [],
    daily: {
      date: todayStr(now),
      fixesApplied: 0,
      proposalsCreated: 0,
      tokensUsed: 0,
      costUsd: 0,
      rollbacks: 0,
    },
    rollbackTimestamps: [],
  };
}

/**
 * Load memory atomically; on corruption, back up the bad file and return fresh empty memory.
 * @param {string} memPath
 * @returns {{ memory: ReturnType<typeof emptyMemory>, recoveredFromCorruption: boolean, backupPath?: string }}
 */
function loadMemory(memPath) {
  if (!fs.existsSync(memPath)) {
    return { memory: emptyMemory(), recoveredFromCorruption: false };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(memPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.fixes) || !parsed.daily) {
      throw new Error('Invalid memory schema');
    }
    const today = todayStr();
    if (parsed.daily.date !== today) {
      parsed.daily = { date: today, fixesApplied: 0, proposalsCreated: 0, tokensUsed: 0, costUsd: 0, rollbacks: 0 };
    }
    if (!Array.isArray(parsed.rollbackTimestamps)) parsed.rollbackTimestamps = [];
    return { memory: parsed, recoveredFromCorruption: false };
  } catch {
    const backupPath = `${memPath}.corrupt.${Date.now()}`;
    try { fs.renameSync(memPath, backupPath); } catch { /* ignore */ }
    const fresh = emptyMemory();
    saveMemory(memPath, fresh);
    return { memory: fresh, recoveredFromCorruption: true, backupPath };
  }
}

/**
 * Atomic write (temp file + rename).
 * @param {string} memPath
 * @param {ReturnType<typeof emptyMemory>} memory
 */
function saveMemory(memPath, memory) {
  fs.mkdirSync(path.dirname(memPath), { recursive: true });
  memory.updatedAt = new Date().toISOString();
  const tmp = `${memPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(memory, null, 2), 'utf8');
  fs.renameSync(tmp, memPath);
}

/**
 * Update confidence & counters for a fingerprint.
 * Success: +0.1 capped at 0.95. Failure/rollback: -0.2 floored at 0.05.
 * @param {ReturnType<typeof emptyMemory>} memory
 * @param {{ fingerprint: string, kind: string, templateId?: string|null, outcome: 'seen'|'success'|'failure'|'rollback', files?: string[], note?: string, nowMs?: number }} opts
 */
function updateConfidence(memory, { fingerprint, kind, templateId = null, outcome, files = [], note = '', nowMs = Date.now() }) {
  const nowIso = new Date(nowMs).toISOString();
  let rec = memory.fixes.find((f) => f.fingerprint === fingerprint);
  if (!rec) {
    rec = {
      fingerprint,
      kind,
      templateId,
      firstSeen: nowIso,
      lastSeen: nowIso,
      attempts: 0,
      succeeded: 0,
      failed: 0,
      rolledBack: 0,
      consecutiveFailures: 0,
      lastSuccessAt: null,
      suppressedUntil: null,
      confidence: 0.5,
      lastFiles: [],
      note: '',
    };
    memory.fixes.push(rec);
  }
  rec.lastSeen = nowIso;
  if (templateId) rec.templateId = templateId;
  if (files.length) rec.lastFiles = files.slice(0, 10);
  if (note) rec.note = scrubText(note).slice(0, 200);

  if (outcome === 'success') {
    rec.attempts += 1;
    rec.succeeded += 1;
    rec.consecutiveFailures = 0;
    rec.suppressedUntil = null;
    rec.lastSuccessAt = nowIso;
    rec.confidence = Math.min(0.95, round2(rec.confidence + 0.1));
  } else if (outcome === 'failure' || outcome === 'rollback') {
    rec.attempts += 1;
    if (outcome === 'rollback') {
      rec.rolledBack += 1;
      memory.daily.rollbacks += 1;
      memory.rollbackTimestamps.push(nowMs);
    } else {
      rec.failed += 1;
    }
    rec.consecutiveFailures = (rec.consecutiveFailures || 0) + 1;
    rec.confidence = Math.max(0.05, round2(rec.confidence - 0.2));
    if (rec.consecutiveFailures >= 3) {
      rec.suppressedUntil = new Date(nowMs + 7 * 24 * 60 * 60 * 1000).toISOString();
    }
  }
  return rec;
}

function isSuppressed(memory, fingerprint, nowMs = Date.now()) {
  const rec = memory.fixes.find((f) => f.fingerprint === fingerprint);
  if (!rec || !rec.suppressedUntil) return false;
  return Date.parse(rec.suppressedUntil) > nowMs;
}

function captureEnvSignature(rootDir) {
  const crypto = require('crypto');
  const nodeMajor = process.version.split('.')[0];
  let lockHash = '';
  for (const lf of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']) {
    const p = path.join(rootDir, lf);
    if (fs.existsSync(p)) {
      lockHash = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);
      break;
    }
  }
  return { nodeMajor, lockHash };
}

function invalidateOnEnvChange(memPath, rootDir) {
  const { memory } = loadMemory(memPath);
  const cur = captureEnvSignature(rootDir);
  const prev = /** @type {any} */ (memory).envSignature;
  if (!prev) {
    /** @type {any} */ (memory).envSignature = cur;
    saveMemory(memPath, memory);
    return { invalidated: 0, env: cur };
  }
  if (prev.nodeMajor === cur.nodeMajor && prev.lockHash === cur.lockHash) {
    return { invalidated: 0, env: cur };
  }
  let invalidated = 0;
  for (const f of memory.fixes) {
    if (f.confidence > 0.5) {
      f.confidence = 0.5;
      invalidated += 1;
    }
  }
  /** @type {any} */ (memory).envSignature = cur;
  saveMemory(memPath, memory);
  return { invalidated, env: cur, prev };
}

/**
 * Compact memory when exceeding maxBytes or maxFixRecords.
 * Removes oldest low-confidence (< 0.3) records with no success in 90 days first,
 * never removing records tied to open proposals or today's daily counters.
 * @param {ReturnType<typeof emptyMemory>} memory
 * @param {{ maxBytes?: number, maxFixRecords?: number, openProposalFingerprints?: Set<string>, nowMs?: number }} [opts]
 * @returns {{ removed: number }}
 */
function compactMemory(memory, opts = {}) {
  const maxBytes = opts.maxBytes ?? 524288;
  const maxFixRecords = opts.maxFixRecords ?? 500;
  const openSet = opts.openProposalFingerprints || new Set();
  const nowMs = opts.nowMs ?? Date.now();
  const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
  let removed = 0;

  const overLimit = () => memory.fixes.length > maxFixRecords || Buffer.byteLength(JSON.stringify(memory), 'utf8') > maxBytes;
  if (!overLimit()) return { removed: 0 };

  const eligibleLow = memory.fixes
    .map((f, idx) => ({ f, idx }))
    .filter(({ f }) => !openSet.has(f.fingerprint) && f.confidence < 0.3 && (!f.lastSuccessAt || (nowMs - Date.parse(f.lastSuccessAt)) > ninetyDaysMs))
    .sort((a, b) => Date.parse(a.f.lastSeen || '0') - Date.parse(b.f.lastSeen || '0'));

  const dropSet = new Set();
  for (const item of eligibleLow) {
    if (memory.fixes.length - dropSet.size <= maxFixRecords && Buffer.byteLength(JSON.stringify({ ...memory, fixes: memory.fixes.filter((_, i) => !dropSet.has(i)) }), 'utf8') <= maxBytes) break;
    dropSet.add(item.idx);
    removed++;
  }
  if (dropSet.size) memory.fixes = memory.fixes.filter((_, i) => !dropSet.has(i));

  // If still over limit, remove oldest non-open records
  if (overLimit()) {
    const rest = memory.fixes
      .map((f, idx) => ({ f, idx }))
      .filter(({ f }) => !openSet.has(f.fingerprint))
      .sort((a, b) => Date.parse(a.f.lastSeen || '0') - Date.parse(b.f.lastSeen || '0'));
    const drop2 = new Set();
    for (const item of rest) {
      if (memory.fixes.length - drop2.size <= maxFixRecords && Buffer.byteLength(JSON.stringify({ ...memory, fixes: memory.fixes.filter((_, i) => !drop2.has(i)) }), 'utf8') <= maxBytes) break;
      drop2.add(item.idx);
      removed++;
    }
    if (drop2.size) memory.fixes = memory.fixes.filter((_, i) => !drop2.has(i));
  }

  return { removed };
}

module.exports = {
  emptyMemory,
  loadMemory,
  saveMemory,
  updateConfidence,
  isSuppressed,
  captureEnvSignature,
  invalidateOnEnvChange,
  compactMemory,
};
