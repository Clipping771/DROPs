// @ts-check
// Shared Event Bus & Secret-Redacted JSONL Audit Log for Predictive Coding and Self-Healing.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const storage = require('./storage-queue');
const { workerData } = require('node:worker_threads');

const MAX_BYTES = 5 * 1024 * 1024;
const subscribers = new Set(); // { pattern: string, fn: Function }
let lastWriteWarning = 0;

function reportWriteFailure(error) {
  const now = Date.now();
  if (lastWriteWarning && now - lastWriteWarning < 60_000) return;
  lastWriteWarning = now;
  const detail = redactValue(error?.message || String(error));
  console.error('Could not write DROPs audit events:', detail);
  try {
    require('./logger').logger.warn('audit', 'Audit events could not be saved.', { error: detail });
  } catch { /* stderr already carries the storage failure */ }
}

function auditDir() {
  return path.join(workerData?.dropsStorageDir || require('./brand').appDataDir(), 'audit');
}

function eventsFile() {
  return path.join(auditDir(), 'events.jsonl');
}

function redactValue(val, depth = 0) {
  if (depth > 4) return '[MaxDepth]';
  if (val == null || typeof val === 'boolean' || typeof val === 'number') return val;
  if (typeof val === 'string') {
    try { return require('./shell').redact(val).text.slice(0, 2000); } catch { return val.slice(0, 2000); }
  }
  if (Array.isArray(val)) return val.slice(0, 30).map((x) => redactValue(x, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const k of Object.keys(val).slice(0, 30)) {
      out[k] = redactValue(val[k], depth + 1);
    }
    return out;
  }
  return String(val);
}

function rotateIfNeeded(file) {
  try {
    if (!fs.existsSync(file)) return;
    const st = fs.statSync(file);
    if (st.size < MAX_BYTES) return;
    const bak = `${file}.1`;
    if (fs.existsSync(bak)) fs.rmSync(bak, { force: true });
    fs.renameSync(file, bak);
  } catch { /* best-effort rotation */ }
}

function matchPattern(pattern, type) {
  if (!pattern || pattern === '*') return true;
  if (pattern.endsWith('.*')) return type.startsWith(pattern.slice(0, -1));
  return pattern === type;
}

/**
 * Emits a typed event to subscribers and appends it to the local JSONL audit log.
 * @param {string} type
 * @param {Record<string, any>} [payload]
 */
function emitEvent(type, payload = {}) {
  const evt = {
    id: `ev_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    ts: Date.now(),
    type: String(type || 'unknown'),
    sessionId: payload.sessionId ? String(payload.sessionId) : undefined,
    projectDir: payload.projectDir ? String(payload.projectDir) : undefined,
    data: redactValue(payload.data !== undefined ? payload.data : payload),
  };
  try {
    if (storage.enabled()) storage.run('appendEvent', evt).catch(reportWriteFailure);
    else appendEvent(evt);
  } catch (error) { reportWriteFailure(error); }

  for (const sub of subscribers) {
    if (matchPattern(sub.pattern, evt.type)) {
      try { sub.fn(evt); } catch { /* isolate subscriber errors */ }
    }
  }
  return evt;
}

function appendEvent(evt) {
  const file = eventsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  require('./store').withFileLockSync(file, () => {
    rotateIfNeeded(file);
    fs.appendFileSync(file, JSON.stringify(evt) + '\n', { encoding: 'utf8', mode: 0o600 });
  });
}

/**
 * Subscribes to event bus messages (`'*'`, `'session.*'`, or exact type).
 * @param {string} pattern
 * @param {(evt: any) => void} fn
 * @returns {() => void} unsubscribe
 */
function subscribe(pattern, fn) {
  const entry = { pattern: String(pattern || '*'), fn };
  subscribers.add(entry);
  return () => subscribers.delete(entry);
}

/**
 * Queries persisted JSONL audit events (newest first).
 * @param {{ type?: string, sessionId?: string, since?: number, limit?: number }} [opts]
 */
function queryEvents(opts = {}) {
  const file = eventsFile();
  if (!fs.existsSync(file)) return [];
  const limit = Math.max(1, Math.min(500, Number(opts.limit) || 100));
  const since = Number(opts.since) || 0;
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean);
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    try {
      const ev = JSON.parse(lines[i]);
      if (since && ev.ts < since) continue;
      if (opts.type && !matchPattern(opts.type, ev.type)) continue;
      if (opts.sessionId && ev.sessionId !== opts.sessionId) continue;
      out.push(ev);
    } catch { /* skip malformed line */ }
  }
  return out;
}

module.exports = { emitEvent, subscribe, queryEvents, eventsFile, appendEvent };
