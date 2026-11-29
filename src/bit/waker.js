// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_STALE_MS = 30 * 60 * 1000;

function isPidAlive(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Acquire single-instance lockfile. Reclaims stale lock > 30m with dead PID.
 * @param {string} lockPath
 * @param {{ staleMs?: number, pid?: number, now?: number }} [opts]
 * @returns {{ acquired: boolean, reclaimedStale: boolean, reason?: string }}
 */
function acquireLock(lockPath, opts = {}) {
  const staleMs = opts.staleMs ?? DEFAULT_STALE_MS;
  const pid = opts.pid ?? process.pid;
  const now = opts.now ?? Date.now();
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const tryCreate = () => {
    const fd = fs.openSync(lockPath, 'wx');
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid, startedAt: now, heartbeatAt: now }), 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  };

  try {
    tryCreate();
    return { acquired: true, reclaimedStale: false };
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
    let existing = null;
    try { existing = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch { /* corrupt lock */ }
    const lastSeen = existing?.heartbeatAt || existing?.startedAt || 0;
    const age = lastSeen ? now - lastSeen : staleMs + 1;
    const alive = existing?.pid ? isPidAlive(existing.pid) : false;
    if (age > staleMs && !alive) {
      try { fs.unlinkSync(lockPath); } catch { /* raced */ }
      try {
        tryCreate();
        return { acquired: true, reclaimedStale: true };
      } catch {
        return { acquired: false, reclaimedStale: false, reason: 'already running' };
      }
    }
    return { acquired: false, reclaimedStale: false, reason: 'already running' };
  }
}

function startLockHeartbeat(lockPath, intervalMs = 5000) {
  const timer = setInterval(() => {
    try {
      if (!fs.existsSync(lockPath)) return;
      const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (cur && cur.pid === process.pid) {
        cur.heartbeatAt = Date.now();
        fs.writeFileSync(lockPath, JSON.stringify(cur), 'utf8');
      }
    } catch { /* ignore */ }
  }, Math.max(200, intervalMs));
  timer.unref?.();
  return timer;
}

/**
 * Release single-instance lockfile.
 * @param {string} lockPath
 */
function releaseLock(lockPath) {
  try { fs.unlinkSync(lockPath); } catch { /* already gone */ }
}

module.exports = { acquireLock, releaseLock, startLockHeartbeat, isPidAlive, DEFAULT_STALE_MS };
