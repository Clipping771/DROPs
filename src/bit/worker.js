// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { loadConfig } = require('./config');
const { atomicWriteFile } = require('./reliability');
const { acquireLock, releaseLock, isPidAlive } = require('./waker');
const { scrubText } = require('./scrub');

const heartbeatMs = 5000;
const statePath = (rootDir) => path.join(rootDir, '.bit', 'worker.json');

function readWorkerStatus(rootDir) {
  let state;
  try {
    state = JSON.parse(fs.readFileSync(statePath(rootDir), 'utf8'));
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'not-started' : 'unreadable' };
  }
  if (!state || typeof state !== 'object') return { status: 'unreadable' };
  if (state.status === 'stopped') return state;
  const age = Date.now() - Date.parse(state.heartbeatAt);
  if (!Number.isFinite(age) || age > heartbeatMs * 3 || !isPidAlive(state.pid)) {
    return { ...state, status: 'stale' };
  }
  return state;
}

function sampleHost(rootDir) {
  let filesystem = null;
  try {
    const stats = fs.statfsSync(rootDir);
    filesystem = { totalBytes: stats.blocks * stats.bsize, availableBytes: stats.bavail * stats.bsize };
  } catch { /* filesystems can omit capacity information */ }
  return {
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    loadAverage: process.platform === 'win32' ? null : os.loadavg(),
    projectFilesystem: filesystem,
  };
}

async function runWorker(rootDir, signal) {
  const { wake } = require('./index');
  const lockPath = path.join(rootDir, '.bit', 'worker.lock');
  if (!acquireLock(lockPath, { staleMs: 0 }).acquired) throw new Error('Bit worker already running for this project.');

  const previous = readWorkerStatus(rootDir);
  const state = {
    pid: process.pid,
    status: 'running',
    startedAt: new Date().toISOString(),
    heartbeatAt: null,
    lastSuccessAt: previous.lastSuccessAt || null,
    lastResult: previous.lastResult || null,
    lastError: null,
    nextCheckAt: null,
    host: null,
  };
  const publish = () => {
    state.heartbeatAt = new Date().toISOString();
    atomicWriteFile(statePath(rootDir), JSON.stringify(state, null, 2));
  };

  const heartbeat = setInterval(() => {
    try { publish(); } catch (error) { console.error(scrubText(error.message).slice(0, 500)); }
  }, heartbeatMs);
  heartbeat.unref();
  let failures = 0;
  try {
    while (!signal.aborted) {
      state.status = 'checking';
      state.nextCheckAt = null;
      publish();
      let delayMs;
      try {
        const { config, valid, errors } = loadConfig(rootDir);
        if (!valid) throw new Error(errors.join('; '));
        delayMs = Math.min(2_147_483_647, config.wakeIntervalMinutes * 60_000);
        state.host = sampleHost(rootDir);
        const result = await wake({ rootDir, trigger: 'worker', observeOnly: true });
        failures = 0;
        state.lastError = null;
        state.lastResult = {
          state: result.state,
          findings: result.findings.length,
          incidents: result.incidents?.length ?? 0,
          serviceHealth: result.serviceHealth ?? null,
          reason: result.reason ? scrubText(result.reason).slice(0, 500) : null,
        };
        if (!result.reason) state.lastSuccessAt = new Date().toISOString();
        if (result.reason === 'already running') delayMs = heartbeatMs;
        // Check disabled or killed workers regularly so an operator can explicitly resume them.
        if (['KILLED', 'PAUSED'].includes(result.state)) delayMs = Math.min(delayMs, 30_000);
        state.status = 'waiting';
      } catch (error) {
        failures += 1;
        delayMs = Math.min(300_000, heartbeatMs * 2 ** Math.min(failures - 1, 6));
        state.lastError = scrubText(error.message).slice(0, 500);
        state.status = 'retrying';
      }
      state.nextCheckAt = new Date(Date.now() + delayMs).toISOString();
      publish();
      await sleep(delayMs, undefined, { signal }).catch((error) => {
        if (error.name !== 'AbortError') throw error;
      });
    }
  } finally {
    clearInterval(heartbeat);
    state.status = 'stopped';
    state.nextCheckAt = null;
    try { publish(); } finally { releaseLock(lockPath); }
  }
}

module.exports = { readWorkerStatus, runWorker };
