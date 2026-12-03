// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { loadConfig } = require('./config');
const { checkKillSwitch } = require('./killswitch');
const { acquireLock, releaseLock } = require('./waker');
const { atomicWriteFile } = require('./reliability');
const { git } = require('./rollback');
const { policyDigest, handoverStatus } = require('./handover');
const { listIncidents, probeHealth, saveIncident, assertCompletedRepairChecks } = require('./incident-maintenance');

const exec = promisify(execFile);
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

async function runRollout(root, { actor, id, revision, recover = false }) {
  root = fs.realpathSync(root);
  const lock = path.join(root, '.bit', 'bit.lock');
  if (!acquireLock(lock, { staleMs: 5000 }).acquired) throw new Error('Bit is busy.');
  const file = path.join(root, '.bit', 'rollout.json');
  const write = (state) => atomicWriteFile(file, JSON.stringify(state, null, 2));
  try {
    const { config, valid } = loadConfig(root);
    if (!valid || !config.maintenance?.rollout || !config.maintenance.healthUrl || !config.approvers.includes(actor)) {
      throw new Error('Rollout requires a valid enabled rollout configuration and an approved operator.');
    }
    const policy = policyDigest(config);
    const url = new URL(config.maintenance.healthUrl);
    const assertEnabled = () => {
      const current = loadConfig(root);
      const stop = checkKillSwitch(root, current.config);
      if (!current.valid || policyDigest(current.config) !== policy || stop.disabled || stop.killed) {
        throw new Error('Rollout paused because Bit policy changed or Bit stopped.');
      }
    };
    assertEnabled();
    const adapter = process.env[config.maintenance.rollout.adapterEnv];
    if (!adapter || !path.isAbsolute(adapter) || !/\.[cm]?js$/i.test(adapter)) {
      throw new Error('Set the rollout adapter environment variable to an absolute Node script path.');
    }
    const adapterPath = fs.realpathSync(adapter);
    const relative = path.relative(root, adapterPath);
    if ((!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) || !fs.statSync(adapterPath).isFile()) {
      throw new Error('Keep the operator-owned adapter outside the application checkout.');
    }
    const digestAdapter = () => createHash('sha256').update(fs.readFileSync(adapterPath)).digest('hex');
    const adapterDigest = digestAdapter();
    const swap = async (expected, desired) => {
      assertEnabled();
      if (digestAdapter() !== adapterDigest) throw new Error('Release adapter changed.');
      await exec(process.execPath, [adapterPath, expected, desired], {
        cwd: path.dirname(adapterPath), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        timeout: 60_000, windowsHide: true, maxBuffer: 128 * 1024,
      });
    };
    const waitHealthy = async (expected) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        assertEnabled();
        const state = await probeHealth(url);
        if (state.status === 'healthy' && state.revision === expected) return state;
        if (attempt < 2) await delay(config.maintenance.rollout.probeDelayMs ?? 1000);
      }
      return null;
    };
    const saveOutcome = (state, health = null) => {
      const incident = listIncidents(root).find((item) => item.id === state.id);
      if (!incident) return;
      incident.rollout = { status: state.status, startedAt: state.startedAt, finishedAt: state.finishedAt ?? null };
      if (state.status === 'deployed' && health) {
        incident.deployment = { ...health, healthUrl: url.href, revision: state.revision };
      }
      saveIncident(root, incident);
    };

    const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    const pending = previous && !['deployed', 'rolled-back'].includes(previous.status);
    let state;
    if (recover) {
      if (!pending || previous.policy !== policy || previous.adapter !== adapterPath || previous.adapterDigest !== adapterDigest
          || !sha.test(previous.baseline) || !sha.test(previous.revision) || previous.baseline === previous.revision) {
        throw new Error('No interrupted rollout matches this policy and adapter.');
      }
      state = previous;
    } else {
      if (pending) throw new Error('Recover the interrupted rollout before starting a new one.');
      if (!sha.test(revision)) throw new Error('Provide a full verified candidate commit SHA.');
      if (config.maintenance.requireHandover && !handoverStatus(root, config).accepted) {
        throw new Error('Accept the current Brain-to-Bit handover before rollout.');
      }
      const incident = listIncidents(root).find((item) => item.id === id);
      if (incident?.status !== 'verified' || incident.verificationPolicyDigest !== policy
          || git(root, ['rev-parse', '--verify', `${revision}^{tree}`]) !== incident.candidateTree) {
        throw new Error('The candidate must match an incident verified under the current Bit policy.');
      }
      assertCompletedRepairChecks(incident);
      require('./handover').assertIndependentRepairEvidence(root, config, incident);
      if (git(root, ['rev-parse', '--verify', `${revision}^{commit}`]) !== revision) throw new Error('Candidate SHA must identify a commit.');
      const baseline = await probeHealth(url);
      if (baseline.status !== 'healthy' || !sha.test(baseline.revision)) throw new Error('The current release is not a healthy, identified rollback target.');
      if (baseline.revision === revision) throw new Error('The verified candidate is already active.');
      git(root, ['rev-parse', '--verify', `${baseline.revision}^{commit}`]);
      state = { id, revision, baseline: baseline.revision, adapter: adapterPath, adapterDigest, policy,
        status: 'deploying', startedAt: new Date().toISOString() };
      write(state);
      let health;
      try {
        await swap(state.baseline, state.revision);
        health = await waitHealthy(state.revision);
        if (!health) state.reason = 'Candidate did not pass revision and health checks.';
      } catch {
        state.reason = 'Deployment or post-deployment verification did not complete.';
      }
      if (health) {
        state.status = 'deployed';
        state.finishedAt = new Date().toISOString();
        write(state);
        saveOutcome(state, health);
        return state;
      }
    }

    state.status = 'rolling-back';
    write(state);
    try {
      const active = await probeHealth(url);
      // The adapter must settle outstanding release operations before acknowledging this no-op.
      // A healthy baseline response alone can race a timed-out rollout still running at the provider.
      await swap(active.revision === state.baseline ? state.baseline : state.revision, state.baseline);
      if (!await waitHealthy(state.baseline)) throw new Error('Rollback verification did not pass.');
    } catch {
      state.status = 'recovery-required';
      write(state);
      saveOutcome(state);
      throw new Error('Rollback could not be verified. Check the release target and run rollout-recover.');
    }
    state.status = 'rolled-back';
    state.finishedAt = new Date().toISOString();
    write(state);
    saveOutcome(state);
    return state;
  } finally {
    releaseLock(lock);
  }
}

module.exports = { runRollout };
