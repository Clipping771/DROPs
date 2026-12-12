// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { loadConfig } = require('./config');
const { checkKillSwitch } = require('./killswitch');
const { classifyAction } = require('./policy');
const { acquireLock, releaseLock } = require('./waker');
const { git, discardWorktree, readWorktreeChangedFiles } = require('./rollback');
const { policyDigest, handoverStatus } = require('./handover');
const { runHostTests } = require('./test-runner');
const { atomicWriteFile } = require('./reliability');
const { withCapturedStdio } = require('./subprocess');

function npm(cwd, args, allowed = [0]) {
  const cli = process.platform === 'win32'
    ? path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : null;
  const result = withCapturedStdio((stdio) => spawnSync(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args, {
    cwd, encoding: 'utf8', timeout: 120_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, stdio,
    env: { ...process.env, npm_config_ignore_scripts: 'true', npm_config_force: 'false' },
  }), ['ignore', 'pipe', 'pipe']);
  if (result.error || !allowed.includes(result.status)) throw new Error(`npm ${args[0]} did not complete successfully.`);
  return result.stdout;
}

function advisories(output) {
  const report = JSON.parse(output);
  if (report.auditReportVersion !== 2 || !report.vulnerabilities || typeof report.vulnerabilities !== 'object'
      || Array.isArray(report.vulnerabilities) || report.error) throw new Error('npm did not return an audit report.');
  const keys = new Set();
  for (const [name, entry] of Object.entries(report.vulnerabilities)) {
    if (!Array.isArray(entry.via) || !entry.via.length) throw new Error('npm reported an unfamiliar advisory.');
    for (const source of entry.via) {
      const id = typeof source === 'string' ? source : source?.source;
      if (typeof id !== 'string' && !Number.isSafeInteger(id)) throw new Error('npm advisory has no identifier.');
      keys.add(JSON.stringify([name, id]));
    }
  }
  return keys;
}

async function prepareDependencyPatch(root, actor, { runNpm = npm, testHost = runHostTests } = {}) {
  const lock = path.join(root, '.bit', 'bit.lock');
  if (!acquireLock(lock).acquired) throw new Error('Bit is busy.');
  let temp;
  let worktree;
  try {
    const { config, valid } = loadConfig(root);
    const policy = policyDigest(config);
    const assertAuthorized = () => {
      const current = loadConfig(root);
      const stop = checkKillSwitch(root, current.config);
      if (!valid || !current.valid || !config.approvers.includes(actor) || policyDigest(current.config) !== policy
          || stop.disabled || stop.killed || classifyAction('dependency-patch', config) !== 'REVIEW'
          || classifyAction('run-tests', config) !== 'REVIEW'
          || (config.maintenance?.requireHandover && !handoverStatus(root, config).accepted)) {
        throw new Error('Dependency repair needs a current Bit policy and an approved operator.');
      }
    };
    assertAuthorized();
    const command = config.host?.testCommand;
    if (typeof command !== 'string' || !command.trim() || command === 'TODO-CONFIRM') throw new Error('Configure a real host test command.');
    const base = git(root, ['rev-parse', 'HEAD']);
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-deps-'));
    worktree = path.join(temp, 'checkout');
    git(root, ['-c', `core.hooksPath=${temp}`, 'worktree', 'add', '--detach', worktree, base]);
    for (const file of ['package.json', 'package-lock.json']) {
      if (!fs.lstatSync(path.join(worktree, file), { throwIfNoEntry: false })?.isFile()) {
        throw new Error('Dependency repair needs committed npm manifest and lockfile.');
      }
    }
    const audit = () => advisories(runNpm(worktree, ['audit', '--omit=dev', '--json'], [0, 1]));
    const before = audit();
    if (!before.size) return { status: 'clean', base, advisories: 0 };
    assertAuthorized();
    runNpm(worktree, ['audit', 'fix', '--omit=dev', '--package-lock-only', '--ignore-scripts', '--no-force'], [0, 1]);
    const capture = () => {
      const files = readWorktreeChangedFiles(worktree);
      if (files.length !== 1 || files[0] !== 'package-lock.json' || git(worktree, ['rev-parse', 'HEAD']) !== base) {
        throw new Error('Only a change to the tracked npm lockfile is eligible.');
      }
      return git(worktree, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--', 'package-lock.json']) + '\n';
    };
    const patch = capture();
    if (!patch.trim()) throw new Error('npm produced no compatible lockfile update.');
    assertAuthorized();
    runNpm(worktree, ['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
    if (capture() !== patch) throw new Error('The clean install changed the candidate lockfile.');
    const after = audit();
    if (after.size >= before.size || [...after].some((id) => !before.has(id))) {
      throw new Error('The candidate did not reduce advisories without introducing new findings.');
    }
    assertAuthorized();
    const check = await testHost({ cwd: worktree, testCommand: command });
    if (!check.completed || check.exitCode !== 0 || check.cancelled || check.failed || !check.passed) {
      throw new Error('The dependency candidate did not pass the project tests.');
    }
    assertAuthorized();
    if (capture() !== patch || git(root, ['rev-parse', 'HEAD']) !== base) throw new Error('The candidate or base changed during verification.');
    const id = randomUUID();
    const folder = path.join(root, '.bit', 'dependency-repairs', id);
    const sha256 = createHash('sha256').update(patch).digest('hex');
    const result = { id, status: 'verified', base, sha256, advisoriesBefore: before.size,
      advisoriesAfter: after.size, passingTests: check.passed, verifiedAt: new Date().toISOString() };
    atomicWriteFile(path.join(folder, 'fix.patch'), patch);
    atomicWriteFile(path.join(folder, 'receipt.json'), JSON.stringify(result, null, 2));
    return result;
  } finally {
    if (worktree && fs.existsSync(worktree)) discardWorktree(root, worktree);
    if (temp) fs.rmSync(temp, { force: true, recursive: true });
    releaseLock(lock);
  }
}

module.exports = { prepareDependencyPatch };
