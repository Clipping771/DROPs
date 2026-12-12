// @ts-check
// Speculative Multiverse: forks 2-3 parallel isolated git worktrees (timelines),
// runs candidate strategies + tests + Red-Team Arena + Living Contracts on each,
// scores every timeline, and lets the user or agent promote the winning timeline cleanly.
const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');
const git = require('./git');
const redteam = require('./redteam');
const contracts = require('./contracts');

const execFileAsync = promisify(execFile);

function runVerifyCommand(cwd, command, timeoutMs = 60_000) {
  if (!command) return Promise.resolve({ ok: true, code: 0, output: '' });
  const shell = require('./shell');
  if (shell.assessCommand(command, cwd).dangerous) {
    return Promise.resolve({ ok: false, code: 1, output: 'Refused dangerous verifyCommand.' });
  }
  const isWin = process.platform === 'win32';
  const bin = isWin ? 'cmd.exe' : 'sh';
  const args = isWin ? ['/d', '/s', '/c', command] : ['-c', command];
  return execFileAsync(bin, args, { cwd, env: shell.scrubEnv(), timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 })
    .then(({ stdout, stderr }) => ({ ok: true, code: 0, output: `${stdout || ''}\n${stderr || ''}`.trim() }))
    .catch((err) => ({
      ok: false,
      code: typeof err?.code === 'number' ? err.code : 1,
      output: `${err?.stdout || ''}\n${err?.stderr || ''}\n${err?.message || ''}`.trim(),
    }));
}

function scoreTimeline({ verifyOk, redTeamRes, contractRes, changedFilesCount, changedLinesCount, durationMs }) {
  let score = 0;
  if (verifyOk) score += 50;
  score += Math.round((redTeamRes?.score ?? 100) * 0.35);
  if ((contractRes?.failed || 0) === 0) score += 15;
  // Slight preference for smaller, surgical diffs and faster execution
  const footprintPenalty = Math.min(10, Math.floor((changedFilesCount * 2 + changedLinesCount / 40)));
  const speedPenalty = Math.min(5, Math.floor((durationMs || 0) / 10_000));
  return Math.max(0, score - footprintPenalty - speedPenalty);
}

/**
 * Evaluates multiple candidate strategies in isolated git worktrees.
 * Each candidate in `candidates` has `{ id, label, apply(worktreeDir) => Promise<string[]> }`
 * where `apply` modifies files inside `worktreeDir` and returns changed relative paths.
 * `verifyCommand` is an optional shell command run in each worktree.
 */
async function runMultiverse(projectDir, candidates = [], { verifyCommand = '', keepWinner = false } = {}) {
  if (!projectDir || !fs.existsSync(projectDir)) throw new Error('Valid projectDir is required.');
  if (!Array.isArray(candidates) || !candidates.length) throw new Error('At least one timeline candidate is required.');

  const results = [];
  const createdWorktrees = [];

  try {
    for (const cand of candidates.slice(0, 4)) {
      const id = String(cand.id || `timeline-${results.length + 1}`).replace(/[^\w-]/g, '_');
      const t0 = Date.now();
      const wt = await git.worktreeAdd(projectDir, `mv-${id}-${Date.now().toString(36)}`);
      createdWorktrees.push({ id, wt });

      let changedFiles = [];
      let applyError = null;
      try {
        const applied = await cand.apply(wt.dir);
        if (Array.isArray(applied) && applied.length) {
          changedFiles = applied;
        } else {
          const st = await git.status(wt.dir);
          changedFiles = (st.files || []).map((f) => f.path);
        }
      } catch (e) {
        applyError = e?.message || String(e);
      }

      let verifyRes = { ok: false, code: 1, output: applyError || '' };
      let redTeamRes = { attacksRun: 0, survived: false, score: 0, findings: [] };
      let contractRes = { total: 0, executable: 0, passed: 0, failed: 0, violations: [] };
      let changedLinesCount = 0;

      if (!applyError) {
        verifyRes = await runVerifyCommand(wt.dir, verifyCommand);
        redTeamRes = redteam.attackFiles(wt.dir, changedFiles);
        contractRes = contracts.verifyFiles(wt.dir, changedFiles);
        try {
          const diff = await git.diffText(wt.dir);
          changedLinesCount = diff.split('\n').filter((l) => (l.startsWith('+') && !l.startsWith('+++')) || (l.startsWith('-') && !l.startsWith('---'))).length;
        } catch { /* ignore */ }
      }

      const durationMs = Date.now() - t0;
      const score = applyError ? 0 : scoreTimeline({
        verifyOk: verifyRes.ok,
        redTeamRes,
        contractRes,
        changedFilesCount: changedFiles.length,
        changedLinesCount,
        durationMs,
      });

      results.push({
        id,
        label: cand.label || id,
        worktreeDir: wt.dir,
        branch: wt.branch,
        changedFiles,
        changedLinesCount,
        verifyOk: verifyRes.ok,
        verifyOutput: verifyRes.output.slice(0, 1500),
        redTeam: redTeamRes,
        contracts: contractRes,
        durationMs,
        score,
        error: applyError,
      });
    }

    results.sort((a, b) => b.score - a.score);
    const winner = results[0] || null;
    let promoted = false;
    let promotionError;

    if (keepWinner && winner && !winner.error) {
      const { wt } = createdWorktrees.find(({ wt }) => wt.branch === winner.branch);
      try {
        if (!winner.verifyOk || winner.contracts.failed) throw new Error('The winning timeline did not pass verification.');
        promoted = await git.withWorktreeLock(wt.repo, async () => {
          const changes = await git.status(wt.worktree);
          if (!changes.isRepo) throw new Error('The timeline changes could not be read.');
          const deleted = await git.git(wt.worktree, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=D', wt.base, '--']);
          if (deleted) throw new Error('A timeline that deletes files requires manual review.');
          const committed = await git.git(wt.worktree, ['diff', '--name-only', '-z', `${wt.base}...HEAD`]);
          if (!changes.files.length && !committed) return false;
          await git.worktreeMerge(wt, 'Apply verified timeline');
          return true;
        });
      } catch (error) {
        promotionError = error.message;
      }
    }

    return {
      winnerId: winner?.id || null,
      promoted,
      ...(promotionError ? { promotionError } : {}),
      timelines: results.map(({ worktreeDir: _w, ...rest }) => rest),
    };
  } finally {
    for (const item of createdWorktrees) {
      try { await git.worktreeRemove(item.wt, true); } catch { /* best-effort cleanup */ }
    }
  }
}

module.exports = {
  runMultiverse,
  scoreTimeline,
};
