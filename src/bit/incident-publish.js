// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { loadConfig } = require('./config');
const { policyDigest } = require('./handover');
const { checkKillSwitch } = require('./killswitch');
const { acquireLock, releaseLock } = require('./waker');
const { listIncidents, saveIncident, verificationStages, assertCompletedRepairChecks } = require('./incident-maintenance');
const { discardWorktree } = require('./rollback');

const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const run = (program, cwd, args) => execFileSync(program, args, {
  cwd, encoding: 'utf8', timeout: 30_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' },
}).trim();

/** Published only by an explicit CLI call from a GitHub-authenticated, configured approver. */
function openIncidentPr(rootDir, id, { git = (cwd, args) => run('git', cwd, args), gh = (cwd, args) => run('gh', cwd, args) } = {}) {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('Use a valid incident ID.');
  const lockPath = path.join(rootDir, '.bit', 'bit.lock');
  const lock = acquireLock(lockPath);
  if (!lock.acquired) throw new Error(lock.reason || 'Bit is busy.');
  try {
    const { config, valid, errors } = loadConfig(rootDir);
    if (!valid) throw new Error(errors.join('; '));
    const switchState = checkKillSwitch(rootDir, config);
    if (switchState.disabled || switchState.killed) throw new Error(switchState.reason);
    if (config.maintenance?.requireHandover && !require('./handover').handoverStatus(rootDir, config).accepted) {
      throw new Error('Accept a verified Brain-to-Bit handover before publishing.');
    }
    const target = config.maintenance?.github;
    if (!target) throw new Error('Configure maintenance.github.repository and maintenance.github.base first.');
    const { repository, base } = target;
    git(rootDir, ['check-ref-format', `refs/heads/${base}`]);
    const actor = gh(rootDir, ['api', '--hostname', 'github.com', 'user', '--jq', '.login']);
    if (!actor || !config.approvers.some((name) => name.toLowerCase() === actor.toLowerCase())) {
      throw new Error('The authenticated GitHub account is not an approved Bit operator.');
    }

    const incident = listIncidents(rootDir).find((item) => item.id === id);
    if (incident?.status !== 'verified' || !sha.test(incident.baseCommit) || !sha.test(incident.candidateTree)) {
      throw new Error('The incident needs a verified patch and candidate tree.');
    }
    if (incident.verificationPolicyDigest !== policyDigest(config)) {
      throw new Error('The incident evidence must be verified under the current Bit policy before publication.');
    }
    assertCompletedRepairChecks(incident);
    require('./handover').assertIndependentRepairEvidence(rootDir, config, incident);
    const branch = `bit/incident-${id}`;
    if (base === branch) throw new Error('The incident branch cannot also be the base branch.');
    const ref = `refs/heads/${branch}`;
    const qualifiedRepo = `github.com/${repository}`;
    const expectedRemote = `https://github.com/${repository}`.toLowerCase();
    for (const args of [['remote', 'get-url', '--push', '--all', 'origin'], ['remote', 'get-url', '--all', 'origin']]) {
      const remote = git(rootDir, args).replace(/\.git$/i, '').toLowerCase();
      if (remote !== expectedRemote) throw new Error('The origin fetch and push URLs must match the configured GitHub repository over HTTPS.');
    }

    const findPr = () => {
      const all = JSON.parse(gh(rootDir, [
        'pr', 'list', '--repo', qualifiedRepo, '--head', branch, '--base', base, '--state', 'all',
        '--json', 'number,headRefOid,isCrossRepository',
      ]));
      return all.find((pr) => !pr.isCrossRepository && Number.isSafeInteger(pr.number) && pr.number > 0);
    };
    const treeFor = (commit) => {
      if (!sha.test(commit)) throw new Error('GitHub returned an invalid candidate revision.');
      return git(rootDir, ['rev-parse', '--verify', `${commit}^{tree}`]);
    };
    const remember = (pr) => {
      if (treeFor(pr.headRefOid) !== incident.candidateTree) throw new Error('The existing PR points to a different tree.');
      incident.pullRequest = {
        number: pr.number, repository, base, branch, head: pr.headRefOid,
        url: `https://github.com/${repository}/pull/${pr.number}`,
      };
      saveIncident(rootDir, incident);
      return incident.pullRequest;
    };

    const existing = findPr();
    if (existing) {
      // Support a second checkout as well as a retry after the create response was lost.
      try { treeFor(existing.headRefOid); } catch {
        git(rootDir, ['fetch', '--no-write-fetch-head', 'origin', `refs/pull/${existing.number}/head`]);
      }
      return remember(existing);
    }

    const baseLine = git(rootDir, ['ls-remote', '--heads', 'origin', `refs/heads/${base}`]);
    if (baseLine.split(/\s/)[0] !== incident.baseCommit) {
      throw new Error('The GitHub base branch changed. Verify a candidate against its current commit first.');
    }
    const remoteCommit = git(rootDir, ['ls-remote', '--heads', 'origin', ref]).split(/\s/)[0];
    if (remoteCommit) {
      git(rootDir, ['fetch', '--no-write-fetch-head', 'origin', ref]);
      if (treeFor(remoteCommit) !== incident.candidateTree) throw new Error('The remote incident branch contains a different tree.');
    } else {
      pushCandidate(rootDir, incident, ref, git);
    }

    // Send evidence counts only. Raw application logs and prompts stay in the local incident.
    const body = [
      `Verified Bit incident \`${id}\``,
      `Base commit: \`${incident.baseCommit}\``,
      ...verificationStages.map((name) => {
        const check = incident.checks[name];
        return `- ${name}: ${Number(check.passed)} passed, ${Number(check.failed)} failed`;
      }),
    ].join('\n');
    try {
      gh(rootDir, ['pr', 'create', '--repo', qualifiedRepo, '--base', base, '--head', branch,
        '--draft', '--title', `Bit: verified incident ${id.slice(0, 12)}`, '--body', body]);
    } catch (error) {
      const created = findPr();
      if (created) return remember(created);
      throw error;
    }
    const created = findPr();
    if (!created) throw new Error('GitHub has not returned a PR for this branch. Rerun to recover it.');
    return remember(created);
  } finally {
    releaseLock(lockPath);
  }
}

function pushCandidate(rootDir, incident, ref, git) {
  const patchPath = path.join(rootDir, '.bit', 'incidents', incident.id, 'fix.patch');
  const stat = fs.lstatSync(patchPath);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('The verified patch is unavailable or too large.');
  const patch = fs.readFileSync(patchPath);
  if (createHash('sha256').update(patch).digest('hex') !== incident.patchSha256) throw new Error('The verified patch changed.');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-bit-pr-'));
  const worktree = path.join(temp, 'checkout');
  const stagedPatch = path.join(temp, 'fix.patch');
  try {
    fs.writeFileSync(stagedPatch, patch, { mode: 0o600, flag: 'wx' });
    git(rootDir, ['-c', `core.hooksPath=${temp}`, 'worktree', 'add', '--detach', worktree, incident.baseCommit]);
    git(worktree, ['apply', '--index', stagedPatch]);
    if (git(worktree, ['write-tree']) !== incident.candidateTree) throw new Error('The staged tree differs from the verified candidate.');
    git(worktree, ['-c', `core.hooksPath=${temp}`, 'commit', '--no-gpg-sign', '-m', `Bit: verified incident ${incident.id.slice(0, 12)}`]);
    if (git(worktree, ['rev-parse', 'HEAD^{tree}']) !== incident.candidateTree) throw new Error('The committed tree differs from the verified candidate.');
    git(worktree, ['push', 'origin', `HEAD:${ref}`]);
  } finally {
    if (fs.existsSync(worktree)) discardWorktree(rootDir, worktree);
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

module.exports = { openIncidentPr };
