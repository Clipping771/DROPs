// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWriteFile } = require('./reliability');

const PRIORITY_MAP = {
  'build-error': 100,
  'broken-import': 90,
  'api-5xx': 85,
  'db-error': 85,
  'api-404': 75,
  'test-failure': 70,
  'runtime-error': 60,
  'null-guard': 55,
  'auth-error': 50,
  'cors-error': 45,
  'hydration-mismatch': 45,
  'env-missing': 40,
  'dependency-patch': 20,
  warning: 10,
};

function queuePathOf(rootDir) {
  return path.join(rootDir, '.bit', 'queue.jsonl');
}

function loadQueue(rootDir) {
  const qFile = queuePathOf(rootDir);
  if (!fs.existsSync(qFile)) return [];
  const items = [];
  for (const line of fs.readFileSync(qFile, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try { items.push(JSON.parse(t)); } catch { /* ignore */ }
  }
  return items;
}

function saveQueue(rootDir, items) {
  const qFile = queuePathOf(rootDir);
  const content = items.map((x) => JSON.stringify(x)).join('\n') + (items.length ? '\n' : '');
  atomicWriteFile(qFile, content);
}

/**
 * Enqueue a Bit trigger event with priority, dedupe, and rate-limiting.
 * @param {string} rootDir
 * @param {{ source: string, text: string, kind?: string, nowMs?: number }} ev
 */
function enqueueEvent(rootDir, ev) {
  const now = ev.nowMs ?? Date.now();
  const key = crypto.createHash('sha256').update(`${ev.source}|${String(ev.text || '').slice(0, 200)}`).digest('hex').slice(0, 16);
  const items = loadQueue(rootDir);

  const existing = items.find((x) => x.key === key && x.status === 'queued');
  if (existing) {
    existing.count = (existing.count || 1) + 1;
    existing.lastSeenAt = now;
    saveQueue(rootDir, items);
    return { enqueued: false, deduplicated: true, item: existing };
  }

  // Cap queue size at 100 items, dropping lowest-priority oldest entries
  const priority = PRIORITY_MAP[ev.kind || 'runtime-error'] ?? 30;
  const item = {
    id: `q_${now.toString(36)}_${key.slice(0, 6)}`,
    key,
    source: ev.source || 'runtime',
    kind: ev.kind || 'runtime-error',
    text: String(ev.text || '').slice(0, 2000),
    priority,
    count: 1,
    attempts: 0,
    nextAttemptAt: now,
    status: 'queued',
    createdAt: now,
    lastSeenAt: now,
  };
  items.push(item);
  if (items.length > 100) {
    items.sort((a, b) => (b.priority - a.priority) || (b.lastSeenAt - a.lastSeenAt));
    items.length = 100;
  }
  saveQueue(rootDir, items);
  return { enqueued: true, deduplicated: false, item };
}

/**
 * Dequeue up to `limit` ready events sorted by priority (desc).
 * @param {string} rootDir
 * @param {number} [limit]
 * @param {number} [nowMs]
 */
function dequeueBatch(rootDir, limit = 5, nowMs = Date.now()) {
  const items = loadQueue(rootDir);
  const ready = items
    .filter((x) => x.status === 'queued' && (x.nextAttemptAt || 0) <= nowMs)
    .sort((a, b) => (b.priority - a.priority) || (a.createdAt - b.createdAt))
    .slice(0, limit);

  const pickedIds = new Set(ready.map((x) => x.id));
  const remaining = items.filter((x) => !pickedIds.has(x.id));
  saveQueue(rootDir, remaining);
  return ready;
}

module.exports = { enqueueEvent, dequeueBatch, loadQueue, PRIORITY_MAP };
