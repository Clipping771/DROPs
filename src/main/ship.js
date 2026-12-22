// Deterministic PR Steward & Policy Approvals engine ("DROPs Ship").
// Evaluates git branch/conflict state, leftover conflict markers, diff size, touched sensitive paths,
// test accompaniment, security findings in changed files, team policy (.drops/ship-policy.json),
// and GitHub PR / CI check status via `gh`.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const audit = require('./audit');

const DEFAULT_POLICY = {
  maxLinesChanged: 800,
  maxFilesChanged: 25,
  requireTestsForSourceChanges: true,
  blockOnHighSecurityFindings: true,
  allowAutoApprove: false,
  sensitivePaths: [
    '.github/workflows/',
    'migrations/',
    'prisma/',
    'auth',
    'security',
    'crypto',
    'Dockerfile',
    'docker-compose',
    '.env',
  ],
};

function runCmd(cmd, args, cwd, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, {
      cwd,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      encoding: 'utf8',
      env: require('./shell').scrubEnv(),
    }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (err.code ?? 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || err?.message || ''),
      });
    });
  });
}

function loadPolicy(root) {
  const candidates = [
    path.join(root, '.drops', 'ship-policy.json'),
    path.join(root, '.h2o', 'ship-policy.json'),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object') {
        return {
          ...DEFAULT_POLICY,
          ...raw,
          sensitivePaths: Array.isArray(raw.sensitivePaths) ? raw.sensitivePaths.map(String) : DEFAULT_POLICY.sensitivePaths,
          source: path.relative(root, file).replace(/\\/g, '/'),
        };
      }
    } catch {
      return { ...DEFAULT_POLICY, source: path.relative(root, file).replace(/\\/g, '/'), parseError: true };
    }
  }
  return { ...DEFAULT_POLICY, source: 'default' };
}

function hasConflictMarkers(absPath) {
  try {
    const st = fs.statSync(absPath);
    if (!st.isFile() || st.size > 1_000_000) return false;
    const text = fs.readFileSync(absPath, 'utf8');
    return /^<{7} .+\r?\n[\s\S]*?^={7}\r?\n[\s\S]*?^>{7} /m.test(text);
  } catch {
    return false;
  }
}

async function resolveBaseRef(root, explicitBase) {
  if (explicitBase) return explicitBase;
  for (const ref of ['origin/main', 'origin/master', 'main', 'master']) {
    const r = await runCmd('git', ['rev-parse', '--verify', ref], root);
    if (r.ok) return ref;
  }
  const headParent = await runCmd('git', ['rev-parse', '--verify', 'HEAD~1'], root);
  return headParent.ok ? 'HEAD~1' : 'HEAD';
}

async function inspectGitState(root, explicitBase) {
  const rev = await runCmd('git', ['rev-parse', '--is-inside-work-tree'], root);
  if (!rev.ok) return { isRepo: false, branch: null, baseRef: null, uncommitted: [], conflictFiles: [], markerFiles: [], changedFiles: [], additions: 0, deletions: 0 };

  const br = await runCmd('git', ['branch', '--show-current'], root);
  const branch = br.stdout.trim() || 'HEAD';
  const baseRef = await resolveBaseRef(root, explicitBase);

  const statusOut = await runCmd('git', ['status', '--porcelain=v1', '-uall'], root);
  const uncommitted = [];
  const conflictSet = new Set();
  for (const line of statusOut.stdout.split(/\r?\n/).filter(Boolean)) {
    const xy = line.slice(0, 2);
    let rel = line.slice(3).trim();
    if (rel.includes(' -> ')) rel = rel.split(' -> ')[1];
    rel = rel.replace(/^"|"$/g, '').replace(/\\/g, '/');
    uncommitted.push({ status: xy.trim(), path: rel });
    if (xy.includes('U') || xy === 'AA' || xy === 'DD') conflictSet.add(rel);
  }

  const unmerged = await runCmd('git', ['diff', '--name-only', '--diff-filter=U'], root);
  for (const f of unmerged.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
    conflictSet.add(f.replace(/\\/g, '/'));
  }

  // Merge-base diff against baseRef (plus uncommitted working tree changes).
  const mb = await runCmd('git', ['merge-base', baseRef, 'HEAD'], root);
  const diffTarget = mb.ok && mb.stdout.trim() ? mb.stdout.trim() : baseRef;
  const numstat = await runCmd('git', ['diff', '--numstat', diffTarget], root);
  let additions = 0;
  let deletions = 0;
  const changedSet = new Set();
  for (const line of numstat.stdout.split(/\r?\n/).filter(Boolean)) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const a = Number(parts[0]);
    const d = Number(parts[1]);
    if (Number.isFinite(a)) additions += a;
    if (Number.isFinite(d)) deletions += d;
    let rel = parts.slice(2).join('\t').trim();
    if (rel.includes(' => ')) rel = rel.replace(/.*\{([^}]*) => ([^}]*)\}/, '$2').split(' => ').pop().trim();
    changedSet.add(rel.replace(/\\/g, '/'));
  }
  for (const u of uncommitted) changedSet.add(u.path);

  const changedFiles = [...changedSet].sort();
  const markerFiles = [];
  for (const rel of changedFiles) {
    const abs = path.join(root, rel);
    if (hasConflictMarkers(abs)) markerFiles.push(rel);
  }

  return {
    isRepo: true,
    branch,
    baseRef,
    uncommitted,
    conflictFiles: [...conflictSet].sort(),
    markerFiles,
    changedFiles,
    additions,
    deletions,
  };
}

async function inspectPrAndCi(root, { execGh = undefined } = {}) {
  const runner = execGh || ((args) => runCmd('gh', args, root));
  const ver = await runner(['--version']);
  if (!ver.ok) return { ghAvailable: false, authenticated: false, hasPr: false, pr: null, failingChecks: [], pendingChecks: [], passedChecks: [] };

  const auth = await runner(['auth', 'status']);
  if (!auth.ok) return { ghAvailable: true, authenticated: false, hasPr: false, pr: null, failingChecks: [], pendingChecks: [], passedChecks: [] };

  const prView = await runner(['pr', 'view', '--json', 'number,url,state,mergeStateStatus,reviewDecision,baseRefName,headRefName,title']);
  if (!prView.ok) return { ghAvailable: true, authenticated: true, hasPr: false, pr: null, failingChecks: [], pendingChecks: [], passedChecks: [] };

  let pr = null;
  try { pr = JSON.parse(prView.stdout); } catch { pr = null; }
  if (!pr) return { ghAvailable: true, authenticated: true, hasPr: false, pr: null, failingChecks: [], pendingChecks: [], passedChecks: [] };

  const checksRes = await runner(['pr', 'checks', '--json', 'name,state,bucket,link']);
  let checks = [];
  // `gh pr checks` may end with an error code just because a check failed or still runs: read what it printed.
  try { checks = JSON.parse(checksRes.stdout) || []; } catch { checks = []; }
  const failingChecks = [];
  const pendingChecks = [];
  const passedChecks = [];
  for (const c of checks) {
    const bucket = String(c.bucket || c.state || '').toLowerCase();
    if (bucket === 'fail' || bucket === 'cancel' || /fail|error|timed_out|action_required/.test(bucket)) failingChecks.push(c);
    else if (bucket === 'pending' || /pending|queued|in_progress/.test(bucket)) pendingChecks.push(c);
    else passedChecks.push(c);
  }

  return { ghAvailable: true, authenticated: true, hasPr: true, pr, failingChecks, pendingChecks, passedChecks };
}

const isTestPath = (f) => /(^|\/)(tests?|__tests__|spec|e2e)\/|\.(test|spec)\.[a-z0-9]+$/i.test(f);
const isSourcePath = (f) => /\.(js|jsx|ts|tsx|mjs|cjs|py|go|rs|java|cs|rb|php|vue|svelte)$/i.test(f) && !isTestPath(f);

function matchesSensitive(rel, patterns) {
  const norm = rel.toLowerCase();
  return patterns.some((p) => norm.includes(String(p).toLowerCase()));
}

async function evaluateShipReadiness(root, opts = {}) {
  const policy = loadPolicy(root);
  const gitState = await inspectGitState(root, opts.baseRef);
  const ci = opts.includeCi === false
    ? { ghAvailable: false, authenticated: false, hasPr: false, pr: null, failingChecks: [], pendingChecks: [], passedChecks: [] }
    : await inspectPrAndCi(root, { execGh: opts.execGh });

  const blockers = [];
  const warnings = [];

  if (policy.parseError) blockers.push(`Invalid JSON in ${policy.source}`);
  if (!gitState.isRepo) blockers.push('Project directory is not a Git repository');

  if (gitState.conflictFiles.length) {
    blockers.push(`Unmerged git conflict(s): ${gitState.conflictFiles.slice(0, 8).join(', ')}`);
  }
  if (gitState.markerFiles.length) {
    blockers.push(`Conflict markers (<<<<<<< / >>>>>>>) found in: ${gitState.markerFiles.slice(0, 8).join(', ')}`);
  }
  if (ci.pr?.mergeStateStatus === 'CONFLICTING' || ci.pr?.mergeStateStatus === 'DIRTY') {
    blockers.push(`Pull request #${ci.pr.number} has merge conflicts against ${ci.pr.baseRefName || 'base branch'}`);
  }
  if (ci.failingChecks.length) {
    blockers.push(`Failing CI check(s): ${ci.failingChecks.map((c) => c.name).slice(0, 8).join(', ')}`);
  }

  // Security scan scoped to touched non-test files so synthetic payloads in test suites don't cause false blocks.
  const changedSet = new Set(gitState.changedFiles);
  const secScan = changedSet.size ? audit.scan(root, { area: 'security', max: 200 }) : { findings: [] };
  const touchedFindings = secScan.findings.filter((f) => {
    const rel = String(f.where || '').split(':')[0].replace(/\\/g, '/');
    return changedSet.has(rel) && (!isTestPath(rel) || /(^|\/)\.env/i.test(rel));
  });
  const highSec = touchedFindings.filter((f) => f.severity === 'high');
  if (highSec.length && policy.blockOnHighSecurityFindings !== false) {
    blockers.push(`High-severity security finding(s) in changed files: ${highSec.slice(0, 5).map((f) => `${f.where} (${f.id})`).join(', ')}`);
  }

  const touchedSensitive = gitState.changedFiles.filter((f) => matchesSensitive(f, policy.sensitivePaths));
  if (touchedSensitive.length) {
    warnings.push(`Sensitive path(s) modified: ${touchedSensitive.slice(0, 6).join(', ')}`);
  }

  const touchedSrc = gitState.changedFiles.filter(isSourcePath);
  const touchedTests = gitState.changedFiles.filter(isTestPath);
  if (policy.requireTestsForSourceChanges && touchedSrc.length > 0 && touchedTests.length === 0) {
    warnings.push(`Source code changed (${touchedSrc.length} file${touchedSrc.length > 1 ? 's' : ''}) without any test updates`);
  }

  const totalLines = gitState.additions + gitState.deletions;
  if (totalLines > policy.maxLinesChanged) {
    warnings.push(`Diff size (${totalLines} lines) exceeds policy maxLinesChanged (${policy.maxLinesChanged})`);
  }
  if (gitState.changedFiles.length > policy.maxFilesChanged) {
    warnings.push(`Changed file count (${gitState.changedFiles.length}) exceeds policy maxFilesChanged (${policy.maxFilesChanged})`);
  }
  if (gitState.uncommitted.length) {
    warnings.push(`${gitState.uncommitted.length} uncommitted file(s) in working tree`);
  }
  if (ci.pendingChecks.length) {
    warnings.push(`${ci.pendingChecks.length} CI check(s) still pending: ${ci.pendingChecks.map((c) => c.name).slice(0, 6).join(', ')}`);
  }

  /** @type {'low' | 'medium' | 'high'} */
  let risk = 'low';
  if (blockers.length || touchedSensitive.length || highSec.length) risk = 'high';
  else if (warnings.length || touchedFindings.length) risk = 'medium';

  /** @type {'BLOCKED' | 'NEEDS_FIX' | 'NEEDS_HUMAN_REVIEW' | 'READY_TO_APPROVE'} */
  let verdict = 'READY_TO_APPROVE';
  if (!gitState.isRepo || highSec.length || policy.parseError) verdict = 'BLOCKED';
  else if (blockers.length) verdict = 'NEEDS_FIX';
  else if (risk !== 'low' || gitState.uncommitted.length || ci.pendingChecks.length) verdict = 'NEEDS_HUMAN_REVIEW';

  const autoApprovable = Boolean(
    policy.allowAutoApprove
    && verdict === 'READY_TO_APPROVE'
    && risk === 'low'
    && blockers.length === 0
    && gitState.uncommitted.length === 0
    && ci.pendingChecks.length === 0
  );

  return {
    verdict,
    risk,
    autoApprovable,
    blockers,
    warnings,
    securityFindings: touchedFindings,
    policy,
    git: gitState,
    ci,
  };
}

async function shipReport(root, opts = {}) {
  const r = await evaluateShipReadiness(root, opts);
  const lines = [
    `Ship Readiness: ${r.verdict} (Risk: ${r.risk.toUpperCase()}, Policy: ${r.policy.source}${r.autoApprovable ? ', Auto-Approve: YES' : ''})`,
    `Branch: ${r.git.branch || '(none)'} vs ${r.git.baseRef || '(none)'} · ${r.git.changedFiles.length} changed file(s) (+${r.git.additions} / -${r.git.deletions})${r.git.uncommitted.length ? ` · ${r.git.uncommitted.length} uncommitted` : ''}`,
  ];
  if (r.ci.hasPr && r.ci.pr) {
    lines.push(`PR #${r.ci.pr.number}: ${r.ci.pr.url} (${r.ci.pr.state}, merge=${r.ci.pr.mergeStateStatus || 'UNKNOWN'}, CI: ${r.ci.passedChecks.length} passed, ${r.ci.failingChecks.length} failed, ${r.ci.pendingChecks.length} pending)`);
  } else if (r.ci.ghAvailable && !r.ci.authenticated) {
    lines.push('GitHub CLI: installed, not signed in (`gh auth login` needed for PR/CI checks).');
  } else if (r.ci.ghAvailable) {
    lines.push('PR: no open pull request found for this branch yet.');
  }
  if (r.blockers.length) {
    lines.push('Blockers (MUST fix before shipping):\n' + r.blockers.map((b) => `- [BLOCKER] ${b}`).join('\n'));
  }
  if (r.warnings.length) {
    lines.push('Policy warnings:\n' + r.warnings.map((w) => `- [WARN] ${w}`).join('\n'));
  }
  if (!r.blockers.length && !r.warnings.length) {
    lines.push('All deterministic ship policy checks passed cleanly.');
  }
  return lines.join('\n');
}

/** Inspects a specific PR's CI checks, merge conflicts, and review comments for PR watching (A7). */
async function inspectPrWatchState(root, prNumber, opts = {}) {
  const runner = opts.execGh || ((args) => runCmd('gh', args, root));
  const prArg = prNumber ? [String(prNumber)] : [];
  const prView = await runner(['pr', 'view', ...prArg, '--json', 'number,url,state,mergeStateStatus,reviewDecision,comments,reviews']);
  // No answer (offline, not signed in) is not the same as no pull request: a watcher must not give up on it.
  if (!prView.ok) return { hasPr: false, unknown: !/no pull requests? found|could not resolve to a pullrequest/i.test(String(prView.stderr || '')), pr: null, failingChecks: [], pendingChecks: [], passedChecks: [], hasConflict: false, comments: [] };
  let pr = null;
  try { pr = JSON.parse(prView.stdout); } catch { pr = null; }
  if (!pr) return { hasPr: false, pr: null, failingChecks: [], pendingChecks: [], passedChecks: [], hasConflict: false, comments: [] };

  const checksRes = await runner(['pr', 'checks', ...prArg, '--json', 'name,state,bucket,link']);
  let checks = [];
  // `gh pr checks` may end with an error code just because a check failed or still runs: read what it printed.
  try { checks = JSON.parse(checksRes.stdout) || []; } catch { checks = []; }
  const failingChecks = [], pendingChecks = [], passedChecks = [];
  for (const c of checks) {
    const bucket = String(c.bucket || c.state || '').toLowerCase();
    if (bucket === 'fail' || bucket === 'cancel' || /fail|error|timed_out|action_required/.test(bucket)) failingChecks.push(c);
    else if (bucket === 'pending' || /pending|queued|in_progress/.test(bucket)) pendingChecks.push(c);
    else passedChecks.push(c);
  }

  const comments = [];
  // Anyone can write on a public pull request. Only people of the project may give the agent work.
  const outsider = (x) => !!x?.authorAssociation && !['OWNER', 'MEMBER', 'COLLABORATOR'].includes(x.authorAssociation);
  const authorOf = (x) => (typeof x?.author === 'string' ? x.author : (x?.author?.login || ''));
  for (const c of pr.comments || []) {
    if (c?.body && !outsider(c)) comments.push({ id: c.id || `c:${comments.length}`, author: authorOf(c), body: c.body });
  }
  for (const r of pr.reviews || []) {
    if (r?.body && !outsider(r) && /CHANGES_REQUESTED|COMMENTED/i.test(String(r.state || ''))) {
      comments.push({ id: r.id || `r:${comments.length}`, author: authorOf(r), body: r.body });
    }
  }
  const hasConflict = pr.mergeStateStatus === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY';
  return { hasPr: true, pr, failingChecks, pendingChecks, passedChecks, hasConflict, comments };
}

/** Reads inline review comments and general PR comments for a GitHub PR (D2). */
async function fetchPrReviewComments(root, { prNumber = undefined, execGh = undefined } = {}) {
  const runner = execGh || ((args) => runCmd('gh', args, root));
  const prArg = prNumber ? [String(prNumber)] : [];
  const prView = await runner(['pr', 'view', ...prArg, '--json', 'number,url,title,comments,reviews']);
  if (!prView.ok) return { ok: false, error: prView.stderr || 'No open PR found for current branch.', reviewComments: [], issueComments: [] };
  let pr = null;
  try { pr = JSON.parse(prView.stdout); } catch { pr = null; }
  if (!pr?.number) return { ok: false, error: 'Could not parse PR details.', reviewComments: [], issueComments: [] };

  let ownerRepo = '';
  const m = String(pr.url || '').match(/github\.com\/([^/]+\/[^/]+)\/pull\//i);
  if (m) ownerRepo = m[1];
  let reviewComments = [];
  if (ownerRepo) {
    const inline = await runner(['api', `repos/${ownerRepo}/pulls/${pr.number}/comments`]);
    if (inline.ok) {
      try {
        const arr = JSON.parse(inline.stdout) || [];
        reviewComments = arr.map((c) => ({
          id: c.id,
          path: c.path || '',
          line: c.line || c.original_line || null,
          author: c.user?.login || '',
          body: String(c.body || '').trim(),
          inReplyToId: c.in_reply_to_id || null,
        }));
      } catch { reviewComments = []; }
    }
  }
  const authorOf = (x) => (typeof x?.author === 'string' ? x.author : (x?.author?.login || ''));
  const issueComments = [
    ...(pr.comments || []).map((c) => ({ id: c.id, author: authorOf(c), body: String(c.body || '').trim() })),
    ...(pr.reviews || []).filter((r) => r?.body).map((r) => ({ id: r.id, author: authorOf(r), state: r.state, body: String(r.body || '').trim() })),
  ].filter((c) => c.body);
  return { ok: true, prNumber: pr.number, url: pr.url, title: pr.title || '', reviewComments, issueComments };
}

/** Formats PR review comments for the model. */
async function prCommentsReport(root, opts = {}) {
  const res = await fetchPrReviewComments(root, opts);
  if (!res.ok) return `PR comments: ${res.error}`;
  const lines = [`PR #${res.prNumber}: ${res.title} (${res.url})`];
  if (!res.reviewComments.length && !res.issueComments.length) {
    lines.push('No review comments found.');
    return lines.join('\n');
  }
  if (res.reviewComments.length) {
    lines.push('Inline review comments:');
    for (const c of res.reviewComments) {
      lines.push(`- [comment_id=${c.id}] ${c.path}${c.line ? `:${c.line}` : ''} (@${c.author}): ${c.body}`);
    }
  }
  if (res.issueComments.length) {
    lines.push('General PR comments:');
    for (const c of res.issueComments) {
      lines.push(`- (@${c.author}${c.state ? `, ${c.state}` : ''}): ${c.body}`);
    }
  }
  lines.push('Note: Fix the code first, and only reply after the user approves.');
  return lines.join('\n');
}

/** Posts a reply to a GitHub PR inline review comment (D2). */
async function replyToPrReviewComment(root, { prNumber = undefined, commentId = '', body = '', execGh = undefined } = {}) {
  const cid = String(commentId || '').trim();
  const text = String(body || '').trim();
  if (!/^\d+$/.test(cid)) return { ok: false, error: 'comment_id must be a positive numeric review comment ID.' };
  if (!text) return { ok: false, error: 'reply_body must be non-empty.' };
  const runner = execGh || ((args) => runCmd('gh', args, root));
  const prArg = prNumber ? [String(prNumber)] : [];
  const prView = await runner(['pr', 'view', ...prArg, '--json', 'number,url']);
  if (!prView.ok) return { ok: false, error: prView.stderr || 'No open PR found.' };
  let pr = null;
  try { pr = JSON.parse(prView.stdout); } catch { pr = null; }
  const m = String(pr?.url || '').match(/github\.com\/([^/]+\/[^/]+)\/pull\//i);
  if (!m || !pr?.number) return { ok: false, error: 'Could not determine GitHub repository from PR URL.' };
  const res = await runner(['api', `repos/${m[1]}/pulls/${pr.number}/comments/${cid}/replies`, '-f', `body=${text}`]);
  if (!res.ok) return { ok: false, error: res.stderr || 'Failed to post review reply.' };
  let posted = {};
  try { posted = JSON.parse(res.stdout || '{}'); } catch { posted = {}; }
  return { ok: true, id: posted.id || Number(cid), url: posted.html_url || pr.url, prNumber: pr.number };
}

module.exports = {
  DEFAULT_POLICY,
  loadPolicy,
  hasConflictMarkers,
  inspectGitState,
  inspectPrAndCi,
  inspectPrWatchState,
  fetchPrReviewComments,
  prCommentsReport,
  replyToPrReviewComment,
  evaluateShipReadiness,
  shipReport,
};
