// @ts-check
// PR Watcher (A7): off by default, per PR, wakes up on CI failures, new review comments, or merge conflicts, with a try cap.
'use strict';

const ship = require('./ship');

const DEFAULT_MAX_TRIES = 3;
const DEFAULT_INTERVAL_MS = 60_000;

/** @type {Map<string, any>} */
const watches = new Map();
const keyOf = (root, prNumber) => `${String(root || '')}#${Number(prNumber)}`;

function buildWakePrompt({ prNumber, prUrl, tries, maxTries, issues }) {
  const lines = [`PR #${prNumber}${prUrl ? ` (${prUrl})` : ''} needs attention (auto-watch try ${tries}/${maxTries}):`];
  if (issues.failingChecks.length) {
    lines.push(`- Failing CI checks: ${issues.failingChecks.map((c) => c.name || c).join(', ')}`);
  }
  if (issues.hasConflict) {
    lines.push('- Merge conflict detected against base branch. Merge/rebase and resolve conflicts cleanly.');
  }
  if (issues.comments.length) {
    lines.push('- New review comments:');
    for (const c of issues.comments.slice(0, 8)) {
      const loc = c.path ? `${c.path}${c.line ? `:${c.line}` : ''} — ` : '';
      lines.push(`  * ${c.author || 'reviewer'}: ${loc}${String(c.body || '').slice(0, 240)}`);
    }
  }
  lines.push('Fix these issues, verify all tests pass, and push to the PR branch.');
  return lines.join('\n');
}

/** Runs one poll cycle for a watched PR. */
async function pollOnce(root, prNumber) {
  const k = keyOf(root, prNumber);
  const w = watches.get(k);
  if (!w || !w.active) return { status: 'stopped' };

  const state = await ship.inspectPrWatchState(root, prNumber, { execGh: w.execGh });
  if (!state.hasPr || state.pr?.state === 'MERGED' || state.pr?.state === 'CLOSED') {
    stopWatch(root, prNumber);
    return { status: 'closed', pr: state.pr || null };
  }

  const failingChecks = state.failingChecks || [];
  const hasConflict = !!state.hasConflict;
  const newComments = (state.comments || []).filter((c) => !w.seenComments.has(String(c.id || c.body)));
  const sig = JSON.stringify({
    checks: failingChecks.map((c) => c.name).sort(),
    hasConflict,
    comments: newComments.map((c) => c.id || c.body),
  });

  if (!failingChecks.length && !hasConflict && !newComments.length) {
    w.lastSig = '';
    return { status: 'clean', tries: w.tries, maxTries: w.maxTries };
  }
  if (sig === w.lastSig) {
    return { status: 'unchanged', tries: w.tries, maxTries: w.maxTries };
  }
  if (w.tries >= w.maxTries) {
    stopWatch(root, prNumber);
    return { status: 'limit_reached', tries: w.tries, maxTries: w.maxTries };
  }

  w.tries++;
  w.lastSig = sig;
  for (const c of newComments) w.seenComments.add(String(c.id || c.body));
  const issues = { failingChecks, hasConflict, comments: newComments };
  const prompt = buildWakePrompt({ prNumber, prUrl: state.pr?.url, tries: w.tries, maxTries: w.maxTries, issues });
  if (typeof w.onWake === 'function') {
    await w.onWake({ root, prNumber, tries: w.tries, maxTries: w.maxTries, prompt, issues });
  }
  return { status: 'woke', tries: w.tries, maxTries: w.maxTries, prompt, issues };
}

/** Starts watching a PR (off by default until explicitly called). */
function startWatch({ root, prNumber, maxTries = DEFAULT_MAX_TRIES, intervalMs = DEFAULT_INTERVAL_MS, execGh, onWake }) {
  const num = Number(prNumber);
  if (!Number.isInteger(num) || num <= 0) throw new Error('startWatch needs a valid positive PR number.');
  const k = keyOf(root, num);
  stopWatch(root, num);
  const entry = {
    root,
    prNumber: num,
    maxTries: Math.max(1, Math.min(10, Number(maxTries) || DEFAULT_MAX_TRIES)),
    tries: 0,
    active: true,
    lastSig: '',
    seenComments: new Set(),
    execGh,
    onWake,
    timer: null,
  };
  if (intervalMs > 0) {
    entry.timer = setInterval(() => { pollOnce(root, num).catch(() => {}); }, intervalMs);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
  }
  watches.set(k, entry);
  return { prNumber: num, maxTries: entry.maxTries, tries: 0, active: true };
}

function stopWatch(root, prNumber) {
  const k = keyOf(root, prNumber);
  const w = watches.get(k);
  if (!w) return false;
  w.active = false;
  if (w.timer) clearInterval(w.timer);
  watches.delete(k);
  return true;
}

function listWatches(root) {
  const out = [];
  for (const w of watches.values()) {
    if (!root || w.root === root) out.push({ prNumber: w.prNumber, tries: w.tries, maxTries: w.maxTries, active: w.active });
  }
  return out;
}

module.exports = { startWatch, stopWatch, listWatches, pollOnce, DEFAULT_MAX_TRIES };
