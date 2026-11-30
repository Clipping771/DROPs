// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { git } = require('./rollback');
const { loadConfig } = require('./config');
const { atomicWriteFile } = require('./reliability');
const { acquireLock, releaseLock } = require('./waker');
const { parseTestCounts, runHostTests } = require('./test-runner');

const digest = (value) => createHash('sha256').update(value).digest('hex');
const policyDigest = (config) => digest(JSON.stringify(config));
const run = promisify(execFile);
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
    return { accepted: true, revision: receipt.revision, acceptedAt: receipt.acceptedAt };
  } catch {
    return { accepted: false, reason: 'A verified handover receipt for this Git history is required.' };
  }
}

async function acceptHandover(root) {
  const lockPath = path.join(root, '.bit', 'bit.lock');
  const lock = acquireLock(lockPath);
  if (!lock.acquired) throw new Error(lock.reason || 'Bit is busy.');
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
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    for (const req of requirements) {
      const file = trackedFile(root, revision, req.test);
      if (!/\.(?:test|spec)\.[cm]?js$/.test(file)) throw new Error('Use a committed Node test file.');
      const { stdout } = await run(process.execPath, ['--test', '--test-reporter=tap', '--', file], { cwd: root, env, timeout: 45_000 });
      const counts = parseTestCounts(stdout, 0);
      if (counts.passed < 1 || counts.failed) throw new Error(`Bit could not independently verify ${req.id}.`);
    }
    for (const command of [config.host.testCommand, config.maintenance.smokeCommand]) {
      const check = await runHostTests({ cwd: root, testCommand: command });
      if (!check.ran || check.exitCode !== 0 || check.failed || check.passed < 1) {
        throw new Error('Independent host tests or smoke check did not pass.');
      }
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

module.exports = { cleanRevision, trackedFile, policyDigest, writeHandover, handoverStatus, acceptHandover };
