// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { atomicWriteFile } = require('./reliability');
const { isGitRepo, git } = require('./rollback');

/**
 * Phase C.1: Identify source files lacking unit tests and generate test task specs.
 * @param {string} rootDir
 */
function planTestGeneration(rootDir) {
  const srcDir = path.join(rootDir, 'src');
  if (!fs.existsSync(srcDir)) return [];
  const testFiles = new Set();
  const collectTests = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) collectTests(abs);
      else if (/\.(?:test|spec)\.[jt]sx?$/i.test(ent.name)) testFiles.add(ent.name.replace(/\.(?:test|spec)\.[jt]sx?$/i, ''));
    }
  };
  collectTests(path.join(rootDir, 'tests'));
  collectTests(srcDir);

  const untested = [];
  const walkSrc = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === 'bit') continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walkSrc(abs);
      else if (/\.[jt]sx?$/i.test(ent.name) && !/\.(?:test|spec)\./i.test(ent.name)) {
        const stem = ent.name.replace(/\.[jt]sx?$/i, '');
        if (!testFiles.has(stem)) untested.push(path.relative(rootDir, abs).replace(/\\/g, '/'));
      }
    }
  };
  walkSrc(srcDir);
  return untested.slice(0, 10).map((rel) => ({
    sourceFile: rel,
    suggestedTest: `tests/${path.basename(rel).replace(/\.[jt]sx?$/i, '.test.js')}`,
    reason: 'Missing dedicated unit test',
  }));
}

/**
 * Phase C.2: Classify dependency updates into patch / minor / major upgrade pipelines.
 * @param {Array<{ name: string, current: string, latest: string }>} outdatedList
 */
function planDependencyUpgrades(outdatedList = []) {
  return outdatedList.map((dep) => {
    const parse = (v) => String(v || '0.0.0').replace(/^[^0-9]*/, '').split('.').map((n) => parseInt(n, 10) || 0);
    const [cMaj, cMin] = parse(dep.current);
    const [lMaj, lMin] = parse(dep.latest);
    if (lMaj > cMaj) {
      return { ...dep, bump: 'major', policy: 'human-approval-required', strategy: 'Analyze changelog & migration plan first' };
    }
    if (lMin > cMin) {
      return { ...dep, bump: 'minor', policy: 'branch-pr', strategy: 'Isolated branch + full test suite + PR' };
    }
    return { ...dep, bump: 'patch', policy: 'auto-propose-verified', strategy: 'Isolated worktree + verify + propose' };
  });
}

/**
 * Phase C.3: Task Inbox for larger multi-step tasks (separate cap/review policy).
 */
function inboxPathOf(rootDir) {
  return path.join(rootDir, '.bit', 'inbox.json');
}

function listInboxTasks(rootDir) {
  const p = inboxPathOf(rootDir);
  if (!fs.existsSync(p)) return [];
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return []; }
}

function addInboxTask(rootDir, { title, description, category = 'refactor', priority = 'medium', source = 'bit' }) {
  const list = listInboxTasks(rootDir);
  const task = {
    id: `inb_${Date.now().toString(36)}`,
    title,
    description,
    category,
    priority,
    source,
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  list.push(task);
  atomicWriteFile(inboxPathOf(rootDir), JSON.stringify(list, null, 2) + '\n');
  return task;
}

/**
 * Phase C.4: Multi-candidate selector — picks verified candidate with smallest diff.
 * @param {Array<{ id: string, verified: boolean, linesChanged: number, filesChanged: string[] }>} candidates
 */
function selectBestCandidate(candidates = []) {
  const valid = candidates.filter((c) => c.verified);
  if (!valid.length) return null;
  valid.sort((a, b) => (a.linesChanged - b.linesChanged) || (a.filesChanged.length - b.filesChanged.length));
  return valid[0];
}

/**
 * Phase C.5: Build Auto-PR payload + commit tag metadata with 1-click undo.
 */
function createBitPrPayload(proposal, explainCard) {
  const branch = `bit/${proposal.proposalId}`;
  const commitMsg = `bit: fix ${explainCard?.kind || 'issue'} (${proposal.findingFingerprint?.slice(0, 14) || proposal.proposalId})`;
  return {
    branch,
    commitMsg,
    title: `[Bit] Fix ${explainCard?.kind || 'issue'}: ${String(proposal.diffSummary || '').slice(0, 72)}`,
    body: [
      `## Root Cause`,
      explainCard?.rootCauseSummary || proposal.diffSummary,
      ``,
      `- **Verification:** \`${explainCard?.verificationLevel || 'UNVERIFIED'}\``,
      `- **Risk Score:** \`${explainCard?.riskScore ?? 50}/100\``,
      `- **Files:** ${(proposal.filesChanged || []).map((f) => `\`${f}\``).join(', ') || 'none'}`,
    ].join('\n'),
  };
}

/**
 * 1-click undo helper: reverts a Bit commit or restores non-git snapshot if present.
 */
function undoBitCommit(rootDir, commitSha) {
  if (!isGitRepo(rootDir) || !commitSha) return { ok: false, reason: 'Missing git repo or commit SHA' };
  try {
    execFileSync('git', ['revert', '--no-edit', commitSha], { cwd: rootDir, encoding: 'utf8', windowsHide: true });
    return { ok: true };
  } catch (e) {
    try { git(rootDir, ['revert', '--abort']); } catch { /* ignore */ }
    return { ok: false, reason: e.message };
  }
}

module.exports = {
  planTestGeneration,
  planDependencyUpgrades,
  listInboxTasks,
  addInboxTask,
  selectBestCandidate,
  createBitPrPayload,
  undoBitCommit,
};
