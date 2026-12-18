// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadConfig } = require('./config');
const { isGitRepo } = require('./rollback');
const { detectVerifyProfile } = require('./verifier');

// On Windows a file that another process has open (a reader of the same status file) cannot be replaced for a
// moment: rename and read fail with EPERM/EBUSY/EACCES. Both sides retry briefly instead of failing.
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/**
 * Runs fn, retrying for up to about half a second while the file is busy on Windows.
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
function retryBusy(fn) {
  for (let attempt = 0; ; attempt++) {
    try { return fn(); } catch (error) {
      if (attempt >= 10 || !BUSY_CODES.has(/** @type {any} */ (error)?.code)) throw error;
      pause(10 + attempt * 5);
    }
  }
}

/**
 * Atomic file write using temp file + fsync + rename.
 * @param {string} filePath
 * @param {string} content
 */
function atomicWriteFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomUUID()}`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content, 'utf8');
      try { fs.fsyncSync(fd); } catch { /* ignore on unsupported fs */ }
    } finally {
      fs.closeSync(fd);
    }
    retryBusy(() => fs.renameSync(tmp, filePath));
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* preserve the original write error */ }
    throw error;
  }
}

/**
 * Write-Ahead Journal (.bit/journal.jsonl) for crash-safe state transitions.
 * @param {string} journalPath
 * @param {{ traceId: string, phase: string, status: 'begin'|'commit'|'rollback', details?: Record<string, unknown> }} entry
 */
function appendJournal(journalPath, entry) {
  fs.mkdirSync(path.dirname(journalPath), { recursive: true });
  const rec = require('./scrub').scrubValue({ ts: new Date().toISOString(), ...entry });
  fs.appendFileSync(journalPath, JSON.stringify(rec) + '\n', 'utf8');
  if (entry.status !== 'begin' && fs.statSync(journalPath).size > 512 * 1024) {
    const pending = readIncompleteJournals(journalPath);
    atomicWriteFile(journalPath, pending.map((record) => JSON.stringify(record) + '\n').join(''));
  }
  return rec;
}

/**
 * Return traceIds that began a pass/phase without a matching commit or rollback.
 * @param {string} journalPath
 */
function readIncompleteJournals(journalPath) {
  if (!fs.existsSync(journalPath)) return [];
  const active = new Map();
  for (const line of fs.readFileSync(journalPath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try {
      const rec = JSON.parse(t);
      if (rec.status === 'begin') active.set(rec.traceId, rec);
      else if (rec.status === 'commit' || rec.status === 'rollback') active.delete(rec.traceId);
    } catch { /* ignore corrupt journal line */ }
  }
  return [...active.values()];
}

function computeBitHashes(rootDir) {
  /** @type {Record<string, string>} */
  const hashes = {};
  const cfgPath = path.join(rootDir, 'bit.config.json');
  if (fs.existsSync(cfgPath)) {
    hashes['bit.config.json'] = crypto.createHash('sha256').update(fs.readFileSync(cfgPath)).digest('hex');
  }
  const bitDir = path.join(rootDir, 'src', 'bit');
  if (fs.lstatSync(path.dirname(bitDir), { throwIfNoEntry: false })?.isDirectory()
      && fs.lstatSync(bitDir, { throwIfNoEntry: false })?.isDirectory()) {
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(abs);
        else if (ent.isFile() && /\.js$/i.test(ent.name)) {
          const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
          hashes[rel] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
        }
      }
    };
    walk(bitDir);
  }
  return hashes;
}

function snapshotBitIntegrity(rootDir) {
  const integrityPath = path.join(rootDir, '.bit', 'integrity.json');
  const hashes = computeBitHashes(rootDir);
  atomicWriteFile(integrityPath, JSON.stringify({ updatedAt: new Date().toISOString(), hashes }, null, 2) + '\n');
  return integrityPath;
}

function verifyBitIntegrity(rootDir, { checkConfig = true } = {}) {
  const integrityPath = path.join(rootDir, '.bit', 'integrity.json');
  if (!fs.existsSync(integrityPath)) {
    snapshotBitIntegrity(rootDir);
    return { ok: true, initialized: true, tampered: [] };
  }
  try {
    const saved = JSON.parse(fs.readFileSync(integrityPath, 'utf8'));
    const expected = saved?.hashes;
    if (!expected || typeof expected !== 'object' || Array.isArray(expected)) throw new Error('Invalid integrity manifest');
    const actual = computeBitHashes(rootDir);
    const tampered = [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
      .filter((file) => (checkConfig || file !== 'bit.config.json') && actual[file] !== expected[file]);
    return { ok: tampered.length === 0, initialized: false, tampered };
  } catch {
    return { ok: false, initialized: false, tampered: ['integrity.json'] };
  }
}

function recordUsage(memory, { tokens = 0, costUsd = 0 } = {}) {
  if (!memory || !memory.daily) return;
  memory.daily.tokensUsed = (memory.daily.tokensUsed || 0) + Math.max(0, Number(tokens) || 0);
  memory.daily.costUsd = Math.round(((memory.daily.costUsd || 0) + Math.max(0, Number(costUsd) || 0)) * 10000) / 10000;
}

function repairAllowance(config, memory) {
  const budget = config.budget || {};
  const tokensPerDay = budget.maxTokensPerDay ?? 50_000;
  const costPerDay = budget.maxCostPerDayUsd ?? 1;
  const repairSlots = Math.max(1, Math.ceil(budget.maxFixesPerDay ?? 3));
  const remainingTokens = Math.max(0, Math.floor(tokensPerDay - (memory.daily.tokensUsed || 0)));
  const remainingCost = Math.max(0, costPerDay - (memory.daily.costUsd || 0));
  return {
    maxTokens: Math.min(remainingTokens, Math.ceil(tokensPerDay / repairSlots)),
    maxCostUsd: Math.min(remainingCost, Math.ceil(costPerDay * 10000 / repairSlots) / 10000),
  };
}

function repairUsage(usage, maxTokens, maxCostUsd) {
  // A run that never attempted a provider request cannot have consumed model quota.
  if (usage?.requestsStarted === 0 && !usage.requests) {
    return { tokens: 0, costUsd: 0, tokensEstimated: false, costEstimated: false };
  }
  const reportedTokens = ['input', 'output', 'cacheRead', 'cacheWrite']
    .reduce((sum, field) => sum + Math.max(0, Number(usage?.[field]) || 0), 0);
  const incomplete = Number(usage?.requestsStarted) > (Number(usage?.requests) || 0) || Number(usage?.unmeteredRequests) > 0;
  const priced = !incomplete && !usage?.costUnknown && Number.isFinite(usage?.cost) && (reportedTokens > 0 || usage.cost > 0);
  return {
    tokens: !incomplete && reportedTokens ? reportedTokens : Math.max(reportedTokens, maxTokens),
    costUsd: priced ? usage.cost : Math.max(Number(usage?.cost) || 0, maxCostUsd),
    tokensEstimated: incomplete || !reportedTokens,
    costEstimated: !priced,
  };
}

function runBitDoctor(rootDir = process.cwd()) {
  const loaded = loadConfig(rootDir);
  const gitOk = isGitRepo(rootDir);
  const lockPath = path.join(rootDir, '.bit', 'bit.lock');
  const memPath = path.join(rootDir, loaded.config.memory?.path || '.bit/memory/bit-memory.json');
  const journalPath = path.join(rootDir, '.bit', 'journal.jsonl');
  const incomplete = readIncompleteJournals(journalPath);
  const verify = loaded.config.verify || detectVerifyProfile(rootDir);
  const integrity = verifyBitIntegrity(rootDir);

  const checks = [
    { name: 'config', ok: loaded.valid, detail: loaded.valid ? 'valid' : loaded.errors.join('; ') },
    { name: 'git', ok: gitOk, detail: gitOk ? 'git repository detected' : 'not a git repository (non-git sandbox fallback)' },
    { name: 'lock', ok: !fs.existsSync(lockPath), detail: fs.existsSync(lockPath) ? 'lockfile present' : 'clean' },
    { name: 'memory', ok: !fs.existsSync(memPath) || (() => { try { JSON.parse(fs.readFileSync(memPath, 'utf8')); return true; } catch { return false; } })(), detail: fs.existsSync(memPath) ? 'readable' : 'not yet created' },
    { name: 'journal', ok: incomplete.length === 0, detail: incomplete.length ? `${incomplete.length} incomplete pass(es)` : 'clean' },
    { name: 'verifyProfile', ok: (verify.steps || []).length > 0, detail: `${(verify.steps || []).length} step(s) detected` },
    { name: 'integrity', ok: integrity.ok, detail: integrity.ok ? 'verified' : `tampered: ${integrity.tampered.join(', ')}` },
  ];

  return {
    ok: checks.every((c) => c.ok || c.name === 'git'),
    checks,
  };
}

module.exports = { retryBusy,
  atomicWriteFile,
  appendJournal,
  readIncompleteJournals,
  snapshotBitIntegrity,
  verifyBitIntegrity,
  recordUsage,
  repairAllowance,
  repairUsage,
  runBitDoctor,
};
