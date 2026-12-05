// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');

const DEFAULT_STALE_MS = 30 * 60 * 1000;

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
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

  const denied = { acquired: false, reclaimedStale: false, reason: 'already running' };
  const candidate = `${lockPath}.${pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(candidate, JSON.stringify({ pid, startedAt: now }), { flag: 'wx', mode: 0o600 });
  const tryCreate = () => {
    try {
      fs.linkSync(candidate, lockPath);
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return false;
    }
  };
  const canReclaim = () => {
    let existing;
    try {
      const saved = fs.readFileSync(lockPath, 'utf8');
      const legacy = /^(\d+):(\d+)$/.exec(saved);
      existing = legacy ? { pid: Number(legacy[1]), startedAt: Number(legacy[2]) } : JSON.parse(saved);
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      if (!(error instanceof SyntaxError)) throw error;
    }
    const lastSeen = existing?.heartbeatAt || existing?.startedAt || fs.statSync(lockPath, { throwIfNoEntry: false })?.mtimeMs;
    return lastSeen !== undefined && now - lastSeen > staleMs && !isPidAlive(existing?.pid);
  };

  try {
    if (tryCreate()) return { acquired: true, reclaimedStale: false };
    if (!canReclaim()) return denied;
    const reclaimPath = `${lockPath}.reclaim`;
    try {
      fs.mkdirSync(reclaimPath);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return denied;
    }
    // Re-read under the reclaim guard so a second contender cannot unlink a replacement.
    try {
      if (!canReclaim()) return denied;
      fs.unlinkSync(lockPath);
      return tryCreate() ? { acquired: true, reclaimedStale: true } : denied;
    } finally {
      fs.rmdirSync(reclaimPath);
    }
  } finally {
    fs.unlinkSync(candidate);
  }
}

function startLockHeartbeat(lockPath, intervalMs = 15_000) {
  const timer = setInterval(() => {
    try {
      if (!fs.existsSync(lockPath)) return;
      const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (cur && cur.pid === process.pid) {
        cur.heartbeatAt = Date.now();
        require('./reliability').atomicWriteFile(lockPath, JSON.stringify(cur));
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
