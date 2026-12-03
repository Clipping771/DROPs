// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { runNodeTests } = require('./test-runner');

function contained(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function acceptanceFile(root, name) {
  const configured = process.env.DROPS_ACCEPTANCE_DIR;
  if (!configured || !path.isAbsolute(configured)) throw new Error('Set DROPS_ACCEPTANCE_DIR to an absolute reviewer-owned directory.');
  const folder = fs.realpathSync(configured);
  if (contained(fs.realpathSync(root), folder)) throw new Error('The acceptance directory must be outside the project.');
  if (typeof name !== 'string' || !/^[\w.-][\w. /-]*\.(?:test|spec)\.[cm]?js$/.test(name)
    || name.split('/').some((part) => part === '.' || part === '..' || !part)) {
    throw new Error('Use a relative reviewer-owned Node acceptance test filename.');
  }
  const expected = path.join(folder, name);
  const file = fs.realpathSync(expected);
  const stat = fs.lstatSync(file);
  if (file !== expected || !contained(folder, file) || contained(fs.realpathSync(root), file)
    || !stat.isFile() || stat.size > 256 * 1024) {
    throw new Error('Acceptance tests must be regular files under 256 KiB in the reviewer directory and outside the project.');
  }
  const sha256 = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return { file, sha256 };
}

async function runAcceptance(root, evidence, { cwd = root, timeoutMs = 45_000 } = {}) {
  const read = () => acceptanceFile(root, evidence.test);
  const input = read();
  if (input.sha256 !== evidence.sha256) throw new Error('The reviewer acceptance test changed. Prepare a new handover.');
  const result = await runNodeTests(cwd, [input.file], timeoutMs);
  if (read().sha256 !== evidence.sha256) throw new Error('The reviewer acceptance test changed during verification.');
  return result;
}

const acceptancePassed = (result) => result.completed && result.exitCode === 0
  && result.passed > 0 && !result.failed && !result.skipped && !result.cancelled;

module.exports = { acceptanceFile, runAcceptance, acceptancePassed };
