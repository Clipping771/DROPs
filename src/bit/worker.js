// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { loadConfig } = require('./config');
const { atomicWriteFile, retryBusy } = require('./reliability');
const { acquireLock, releaseLock, isPidAlive } = require('./waker');
const { scrubText } = require('./scrub');

const heartbeatMs = 15_000;
const statePath = (rootDir) => path.join(rootDir, '.bit', 'worker.json');

function readWorkerStatus(rootDir) {
  let state;
  try {
    // Read while the worker replaces the file (Windows): retry instead of calling a live worker unreadable.
    state = JSON.parse(retryBusy(() => fs.readFileSync(statePath(rootDir), 'utf8')));
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'not-started' : 'unreadable' };
  }
  if (!state || typeof state !== 'object' || Array.isArray(state)) return { status: 'unreadable' };
  if (state.status === 'stopped') return state;
  const age = Date.now() - Date.parse(state.heartbeatAt);
  if (!Number.isFinite(age) || age > heartbeatMs * 3 || !isPidAlive(state.pid)) {
    return { ...state, status: 'stale' };
  }
  return state;
}

function workerHealth(rootDir, now = Date.now()) {
  const state = readWorkerStatus(rootDir);
  const unhealthy = (reason) => ({ healthy: false, reason, status: state.status });
  if (state.status !== 'waiting' && state.status !== 'checking') return unhealthy('Worker is not making scheduled progress.');
  let config;
  try {
    const loaded = loadConfig(rootDir);
    if (!loaded.valid) return unhealthy('Invalid Bit configuration.');
    config = loaded.config;
  } catch { return unhealthy('Bit configuration could not be read.'); }
  const stop = require('./killswitch').checkKillSwitch(rootDir, config);
  if (stop.disabled || stop.killed) return unhealthy('Bit monitoring is disabled or stopped.');
  const intervalMs = Math.min(2_147_483_647, config.wakeIntervalMinutes * 60_000);
  const maxPassMs = config.passTimeoutMinutes * 60_000;
  const lastSuccess = Date.parse(state.lastSuccessAt);
  if (!Number.isFinite(lastSuccess) || now < lastSuccess || now - lastSuccess > intervalMs + maxPassMs + 2 * heartbeatMs) {
    return unhealthy('No recent successful observation pass.');
  }
  if (state.status === 'checking') {
    const started = Date.parse(state.checkStartedAt);
    if (!Number.isFinite(started) || now < started || now - started > maxPassMs) return unhealthy('Observation pass exceeded its time budget.');
  } else if (state.lastResult?.reason || state.lastError) {
    return unhealthy('Last observation pass did not complete successfully.');
  }
  return { healthy: true, reason: null, status: state.status };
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
    checkStartedAt: null,
    lastSuccessAt: previous.lastSuccessAt || null,
    lastResult: previous.lastResult || null,
    lastError: null,
    historyError: null,
    nextCheckAt: null,
    host: null,
  };
  const publish = () => {
    state.heartbeatAt = new Date().toISOString();
    atomicWriteFile(statePath(rootDir), JSON.stringify(state, null, 2));
  };

  // A status write that fails (the file busy on Windows even after retries) must not stop the monitoring itself.
  const tryPublish = () => {
    try { publish(); } catch (error) { console.error(scrubText(error.message).slice(0, 500)); }
  };
  const heartbeat = setInterval(tryPublish, heartbeatMs);
  heartbeat.unref();
  let failures = 0;
  let checkedRuntime = false;
  try {
    publish();
    if (process.connected) process.send?.({ type: 'bit-worker-ready' }, (error) => {
      if (error && process.connected) console.error(scrubText(error.message).slice(0, 500));
    });
    while (!signal.aborted) {
      state.status = 'checking';
      state.checkStartedAt = new Date().toISOString();
      state.nextCheckAt = null;
      tryPublish();
      let delayMs;
      try {
        const { config, valid, errors } = loadConfig(rootDir);
        if (!valid) throw new Error(errors.join('; '));
        if (!checkedRuntime) {
          const integrity = require('./reliability').verifyBitIntegrity(rootDir, { checkConfig: false });
          if (!integrity.ok) throw new Error(`Bit runtime differs from its integrity manifest: ${integrity.tampered.slice(0, 8).join(', ')}`);
          checkedRuntime = true;
        }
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
          telemetry: result.telemetry ?? [],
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
      try {
        require('./monitoring-history').recordObservationPass(rootDir,
          state.status === 'waiting' && !state.lastResult?.reason && !['KILLED', 'PAUSED'].includes(state.lastResult?.state));
        state.historyError = null;
      } catch {
        state.historyError = 'Observation history could not be saved.';
      }
      state.nextCheckAt = new Date(Date.now() + delayMs).toISOString();
      tryPublish();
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

module.exports = { readWorkerStatus, workerHealth, runWorker };
