// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { git } = require('./rollback');
const { loadConfig } = require('./config');
const { atomicWriteFile } = require('./reliability');
const { acquireLock, releaseLock } = require('./waker');
const { runNodeTests, runHostTests } = require('./test-runner');
const { acceptanceFile, runAcceptance, acceptancePassed } = require('./acceptance');

const digest = (value) => createHash('sha256').update(value).digest('hex');
const policyDigest = (config) => digest(JSON.stringify(config));
const manifestName = 'handover.json';
const receiptName = 'handover-accepted.json';

function handoverFile(root, name) {
  const folder = path.join(root, '.bit');
  if (fs.existsSync(folder) && !fs.lstatSync(folder).isDirectory()) throw new Error('.bit must be a local directory.');
  const target = path.join(folder, name);
  if (fs.existsSync(target) && !fs.lstatSync(target).isFile()) throw new Error('Handover records must be regular files.');
  return target;
}

function readHandover(root) {
  const file = handoverFile(root, manifestName);
  if (fs.statSync(file).size > 256 * 1024) throw new Error('Handover manifest exceeds the size limit.');
  const raw = fs.readFileSync(file, 'utf8');
  return { manifest: JSON.parse(raw), manifestDigest: digest(raw) };
}

function cleanRevision(root) {
  if (git(root, ['status', '--porcelain', '--untracked-files=all'])) {
    throw new Error('Handover requires a clean Git checkout so approval is tied to committed files.');
  }
  return git(root, ['rev-parse', 'HEAD']);
}

function independentChecks(manifest, config) {
  const requirements = manifest.requirements;
  if (!Array.isArray(requirements) || !requirements.length || requirements.length > 30) throw new Error('Invalid handover requirements.');
  if (!config.maintenance?.requireIndependentAcceptance && !requirements.some((req) => req.acceptance !== undefined)) return [];
  if (requirements.some((req) => typeof req.acceptance?.test !== 'string' || !/^[a-f0-9]{64}$/.test(req.acceptance.sha256))) {
    throw new Error('Each requirement needs a digest-bound reviewer acceptance test.');
  }
  return requirements.map(({ id, acceptance }) => ({ id, ...acceptance }));
}

function assertIndependentRepairEvidence(root, config, incident) {
  if (!config.maintenance?.requireHandover) return;
  const { manifest, manifestDigest } = readHandover(root);
  const checks = independentChecks(manifest, config);
  if (!checks.length) return;
  if (incident.acceptanceManifestDigest !== manifestDigest || !Array.isArray(incident.acceptance)
    || checks.some(({ id }) => !incident.acceptance.some((check) => check.id === id
      && check.passed === true && check.testsPassed > 0 && check.testsFailed === 0))) {
    throw new Error('Re-verify this repair against the accepted reviewer tests before publishing or deploying.');
  }
}

function trackedFile(root, revision, name) {
  if (typeof name !== 'string' || !/^[\w.-][\w. /-]*$/.test(name)
    || name.startsWith('-') || name.split('/').some((part) => !part || part === '..' || part === '.')) {
    throw new Error('Use a relative path to a tracked project file.');
  }
  const mode = git(root, ['ls-tree', revision, '--', name]).split(' ')[0];
  if (!['100644', '100755'].includes(mode) || !fs.lstatSync(path.join(root, name)).isFile()) {
    throw new Error(`Handover file is not a tracked regular file: ${name}`);
  }
  const base = fs.realpathSync(root);
  const actual = fs.realpathSync(path.join(root, name));
  if (actual !== path.join(base, name)) throw new Error(`Handover file traverses a link: ${name}`);
  return name;
}

function writeHandover(root, manifest) {
  try {
    for (const name of [manifestName, receiptName]) git(root, ['check-ignore', '--quiet', '--', `.bit/${name}`]);
  } catch { throw new Error('Add .bit/ to the project Git ignore rules before preparing a handover.'); }
  atomicWriteFile(handoverFile(root, manifestName), JSON.stringify(manifest, null, 2) + '\n');
}

function handoverStatus(root, config) {
  try {
    const { manifest, manifestDigest } = readHandover(root);
    const receipt = JSON.parse(fs.readFileSync(handoverFile(root, receiptName), 'utf8'));
    if (manifest.version !== 1 || receipt.version !== 1 || manifestDigest !== receipt.manifestDigest
      || policyDigest(config) !== manifest.policyDigest || receipt.revision !== manifest.revision) {
      return { accepted: false, reason: 'The manifest or maintenance policy changed.' };
    }
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(manifest.revision)) {
      return { accepted: false, reason: 'Invalid handover revision.' };
    }
    git(root, ['merge-base', '--is-ancestor', manifest.revision, 'HEAD']);
    independentChecks(manifest, config);
    return { accepted: true, revision: receipt.revision, acceptedAt: receipt.acceptedAt };
  } catch {
    return { accepted: false, reason: 'A verified handover receipt for this Git history is required.' };
  }
}

/** A person pressed the button: the short look Bit takes at the project by itself now and then is waited for. */
async function acceptHandover(root, { waitMs = 15_000 } = {}) {
  const lockPath = path.join(root, '.bit', 'bit.lock');
  const until = Date.now() + waitMs;
  while (!acquireLock(lockPath).acquired) {
    if (Date.now() >= until) throw new Error('Bit is busy with this project. Try again in a moment.');
    await new Promise((r) => setTimeout(r, 200));
  }
  try {
    const { config, valid, errors } = loadConfig(root);
    if (!valid || !config.maintenance) throw new Error(errors.join('; ') || 'Configure Bit maintenance first.');
    const { manifest, manifestDigest } = readHandover(root);
    const revision = cleanRevision(root);
    if (manifest.version !== 1 || manifest.revision !== revision || policyDigest(config) !== manifest.policyDigest) {
      throw new Error('The handover does not match this revision and maintenance policy.');
    }
    const requirements = manifest.requirements;
    if (!Array.isArray(requirements) || !requirements.length || requirements.length > 30
      || requirements.some((req) => req.status !== 'PASS' || !(req.runCount > 0))) {
      throw new Error('Handover requires passing evidence for each requirement.');
    }
    const acceptance = independentChecks(manifest, config);
    for (const req of requirements) {
      const file = trackedFile(root, revision, req.test);
      if (!/\.(?:test|spec)\.[cm]?js$/.test(file)) throw new Error('Use a committed Node test file.');
      const result = await runNodeTests(root, [file], 45_000);
      if (!result.completed || result.exitCode !== 0 || result.passed < 1 || result.failed || result.skipped || result.cancelled) {
        throw new Error(`Bit could not independently verify ${req.id}.`);
      }
    }
    for (const command of [config.host.testCommand, config.maintenance.smokeCommand]) {
      const check = await runHostTests({ cwd: root, testCommand: command });
      if (!check.completed || check.cancelled || check.exitCode !== 0 || check.failed || check.passed < 1) {
        throw new Error('Independent host tests or smoke check did not pass.');
      }
    }
    for (const entry of acceptance) {
      if (!acceptancePassed(await runAcceptance(root, entry))) throw new Error(`Bit could not pass reviewer acceptance for ${entry.id}.`);
    }
    if (acceptance.some((entry) => acceptanceFile(root, entry.test).sha256 !== entry.sha256)) {
      throw new Error('Acceptance inputs changed during handover verification.');
    }
    if (cleanRevision(root) !== revision || readHandover(root).manifestDigest !== manifestDigest
      || policyDigest(loadConfig(root).config) !== manifest.policyDigest) {
      throw new Error('Handover inputs changed during verification.');
    }
    const receipt = { version: 1, revision, manifestDigest, acceptedAt: new Date().toISOString() };
    atomicWriteFile(handoverFile(root, receiptName), JSON.stringify(receipt, null, 2) + '\n');
    return { accepted: true, revision, acceptedAt: receipt.acceptedAt, requirements: requirements.length };
  } finally {
    releaseLock(lockPath);
  }
}

module.exports = { cleanRevision, trackedFile, policyDigest, writeHandover, handoverStatus, acceptHandover, readHandover, independentChecks, assertIndependentRepairEvidence };
