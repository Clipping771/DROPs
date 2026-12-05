// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadConfig } = require('./config');
const { isGitRepo } = require('./rollback');
const { detectVerifyProfile } = require('./verifier');

/**
 * Atomic file write using temp file + fsync + rename.
 * @param {string} filePath
 * @param {string} content
 */
function atomicWriteFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, content, 'utf8');
    try { fs.fsyncSync(fd); } catch { /* ignore on unsupported fs */ }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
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

/**
 * Per-phase watchdog timeout wrapper.
 * @template T
 * @param {string} label
 * @param {number} timeoutMs
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function withWatchdog(label, timeoutMs, fn) {
  const ms = Math.max(100, Number(timeoutMs || 60_000));
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Watchdog timeout (${ms}ms) in phase "${label}"`));
    }, ms);
    timer.unref?.();
    Promise.resolve()
      .then(fn)
      .then((val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
  });
}

function computeBitHashes(rootDir) {
  /** @type {Record<string, string>} */
  const hashes = {};
  const cfgPath = path.join(rootDir, 'bit.config.json');
  if (fs.existsSync(cfgPath)) {
    hashes['bit.config.json'] = crypto.createHash('sha256').update(fs.readFileSync(cfgPath)).digest('hex');
  }
  const bitDir = path.join(rootDir, 'src', 'bit');
  if (fs.existsSync(bitDir)) {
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

function verifyBitIntegrity(rootDir) {
  const integrityPath = path.join(rootDir, '.bit', 'integrity.json');
  if (!fs.existsSync(integrityPath)) {
    snapshotBitIntegrity(rootDir);
    return { ok: true, initialized: true, tampered: [] };
  }
  try {
    const saved = JSON.parse(fs.readFileSync(integrityPath, 'utf8'));
    const expected = saved?.hashes || {};
    const actual = computeBitHashes(rootDir);
    const tampered = [];
    for (const [k, v] of Object.entries(expected)) {
      if (actual[k] !== v) tampered.push(k);
    }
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

module.exports = {
  atomicWriteFile,
  appendJournal,
  readIncompleteJournals,
  withWatchdog,
  snapshotBitIntegrity,
  verifyBitIntegrity,
  recordUsage,
  runBitDoctor,
};
