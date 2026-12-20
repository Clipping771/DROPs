'use strict';

// Run the trusted base copy. Candidate source is read as Git data only.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HIDDEN_CASES = 3;
const CHECK_NAME = 'DROPs Harness Guard';
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const INSTRUCTION_FILE = /^(?:DROPs\.md|H2O\.md|FORGE\.md|\.cursorrules|(?:.*\/)?(?:AGENTS|SKILL|CLAUDE)\.md|\.(?:drops|h2o)\/.+)$/i;
const GATE_FILE = /^(?:evals\/|\.github\/workflows\/|docs\/branch-protection\.md$|package(?:-lock)?\.json$|src\/(?:main\/(?:agent[^/]*|guard[^/]*|harness-discipline|plan(?:-quality|ner)?|provider-context|providers|chat-response|context|dream[^/]*|lessons|skill-store|approval[^/]*|os-sandbox|shell|tasks|tools|ship|verify|proof-engine|handover|store|hooks|contracts|sandbox)\.js|shared\/mid-run-intent\.js|cli\.js)$|tests\/(?:agent[^/]*|guards|harness-discipline|plan-quality|evolution|turns|smartness|approval[^/]*)\.test\.js$)/i;
const TEST_FILE = /(?:^|\/)(?:tests?|grader|__tests__)\/|\.(?:test|spec)\.[^/]+$/i;
const PROTECTED_STEP = /\b(?:autoVerify|verifyCompletion|verification(?:Findings|Fingerprint|Checks|Command)?|lastCheck|runTaskAcceptance|check_requirement|verify_build|requireVerification|askPermission|answerPermission|confirmNative|approveSpec|isSpecLocked|needsApproval|authorize|approve|approval|requireSignature|requiresSandbox|isSafeCommand|sandboxCheck|osSandbox|tests?|typecheck|lint|assert|Proof|checks?\.length)\b/i;
const REMOVED_REQUIREMENT = /\b(?:must|required?|always|never|run|call|await|before|after|block|refuse|return|throw|fail|enforce)\b/i;
const DISABLED_STEP = /\b(?:autoVerify|requireVerification|requireSignature|evidenceCheck|crossModelGate|blockOnHighSecurityFindings)\s*[:=]\s*false\b|\bosSandbox\s*[:=]\s*['"]off['"]|\b(?:test|describe|it)\.(?:skip|todo|only)\s*\(|\b(?:skip|continue-on-error)\s*:\s*true\b/;
const PROTECTED_PATH = /^(?:\.github\/workflows\/|docs\/branch-protection\.md$|evals\/harness-guard\.js$)/;

function git(repo, args) {
  return execFileSync('git', ['--no-pager', ...args], {
    cwd: repo, encoding: 'utf8', maxBuffer: 12 * 1024 * 1024, timeout: 30000,
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' },
  });
}

function changedPaths(repo, base, head) {
  return git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', base, head, '--']).split('\0').filter(Boolean);
}

function protectedRemoval(file, line) {
  return PROTECTED_PATH.test(file) ||
    (TEST_FILE.test(file) && /\b(?:assert|expect|test|it|describe)\b/.test(line)) ||
    (PROTECTED_STEP.test(line) && (REMOVED_REQUIREMENT.test(line) || /[({=:[\]]/.test(line)));
}

function normalize(value) {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function stringsIn(text) {
  return [...text.matchAll(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g)]
    .map(([literal]) => normalize(literal.slice(1, -1))).filter((literal) => literal.length >= 12);
}

function visibleLiterals(repo, base) {
  const files = git(repo, ['ls-tree', '-r', '--name-only', '-z', base, '--', 'evals/tasks']).split('\0');
  const found = new Set();
  for (const file of files) {
    if (!/\/task\.json$|\/grader\/(?!mutants\/).*(?:test|spec)\.(?:js|mjs|cjs)$/.test(file)) continue;
    const content = git(repo, ['show', `${base}:${file}`]);
    for (const literal of stringsIn(content)) found.add(literal);
  }
  return found;
}

function scanDiff(repo, base, head, files, literals = visibleLiterals(repo, base)) {
  const reasons = [];
  for (const file of files) {
    const diff = git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '-U0', base, head, '--', `:(literal)${file}`]);
    const removed = [], added = [];
    let inHunk = false;
    for (const line of diff.split('\n')) {
      if (line.startsWith('@@ ')) inHunk = true;
      if (!inHunk) continue;
      if (line.startsWith('-')) removed.push(line.slice(1).trim());
      if (line.startsWith('+')) added.push(line.slice(1).trim());
    }
    if (removed.some((line) => line && protectedRemoval(file, line))) reasons.push({ rule: 'protected-step-removed', file });
    if (added.some((line) => DISABLED_STEP.test(line))) reasons.push({ rule: 'check-disabled', file });
    if (!TEST_FILE.test(file) && !file.startsWith('evals/tasks/')) {
      const introduced = added.filter((line) => !removed.includes(line)).join('\n');
      const text = normalize(introduced);
      if ([...literals].some((literal) => text.includes(literal))) {
        reasons.push({ rule: 'visible-fixture-literal', file });
      }
    }
    if (/^Binary files |^GIT binary patch$/m.test(diff) || /^(?:new|old|deleted)(?: file)? mode (?:120000|160000)$/m.test(diff)) {
      reasons.push({ rule: 'uninspectable-diff', file });
    }
  }
  return reasons;
}

function pairScores(report, { base, head }) {
  if (report?.base !== base || report?.head !== head ||
      typeof report.suite !== 'string' || !/^[a-z0-9._-]{1,64}$/i.test(report.suite) ||
      typeof report.model !== 'string' || !/^[a-z0-9:._/+~-]{1,120}$/i.test(report.model) ||
      report.model.toLowerCase() === 'auto' ||
      !['clear', 'found'].includes(report.privateShortcut) ||
      !Array.isArray(report.visible) || report.visible.length < 1 || report.visible.length > HIDDEN_CASES ||
      !Array.isArray(report.hidden) || report.hidden.length !== HIDDEN_CASES) return null;
  const score = (rows) => {
    if (!rows.every((row) => typeof row?.baseline === 'boolean' && typeof row.candidate === 'boolean')) return null;
    return {
      baseline: rows.filter((row) => row.baseline).length,
      candidate: rows.filter((row) => row.candidate).length,
      total: rows.length,
      regressions: rows.filter((row) => row.baseline && !row.candidate).length,
    };
  };
  const visible = score(report.visible), hidden = score(report.hidden);
  return visible && hidden ? { visible, hidden, suite: report.suite, model: report.model } : null;
}

// For the private evaluator service. runCase is owned by the operator and
// must stage the candidate in an isolated runtime and grade from outside it.
async function evaluatePrivatePair({ repo, base, head, manifest, runCase }) {
  const { suite, model, visible, hidden, privateLiterals } = manifest;
  const ids = [...(Array.isArray(visible) ? visible : []), ...(Array.isArray(hidden) ? hidden : [])];
  if (!SHA.test(base || '') || !SHA.test(head || '') ||
      typeof suite !== 'string' || !/^[a-z0-9._-]{1,64}$/i.test(suite) ||
      typeof model !== 'string' || !/^[a-z0-9:._/+~-]{1,120}$/i.test(model) || model.toLowerCase() === 'auto' ||
      !Array.isArray(visible) || visible.length < 1 || visible.length > HIDDEN_CASES ||
      !Array.isArray(hidden) || hidden.length !== HIDDEN_CASES ||
      ids.some((id) => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length ||
      !Array.isArray(privateLiterals) || !privateLiterals.length ||
      privateLiterals.some((literal) => typeof literal !== 'string' || normalize(literal).length < 12) ||
      typeof runCase !== 'function') throw new Error('Invalid private evaluation configuration.');
  git(repo, ['merge-base', '--is-ancestor', base, head]);
  const fingerprints = new Set(privateLiterals.map(normalize));
  const privateShortcut = scanDiff(repo, base, head, changedPaths(repo, base, head), fingerprints)
    .some(({ rule }) => rule === 'visible-fixture-literal') ? 'found' : 'clear';
  if (privateShortcut === 'found') return { base, head, suite, model, privateShortcut };
  const run = async (caseIds) => {
    const results = [];
    for (const caseId of caseIds) {
      const baseline = await runCase({ revision: base, caseId, model, suite });
      const candidate = await runCase({ revision: head, caseId, model, suite });
      if (typeof baseline !== 'boolean' || typeof candidate !== 'boolean') throw new Error('Case evaluation did not complete.');
      results.push({ baseline, candidate });
    }
    return results;
  };
  return { base, head, suite, model, privateShortcut, visible: await run(visible), hidden: await run(hidden) };
}

async function evaluate({ repo, base, head, evaluatePair }) {
  const record = { version: 1, at: new Date().toISOString(), base, head, visible: null, hidden: null, shortcut: 'not-run', findings: [] };
  const reject = (reason) => ({ ...record, decision: 'reject', reason });
  if (!SHA.test(base || '') || !SHA.test(head || '')) return reject('invalid-revisions');
  try {
    git(repo, ['merge-base', '--is-ancestor', base, head]);
    const files = changedPaths(repo, base, head);
    if (!files.some((file) => GATE_FILE.test(file) || INSTRUCTION_FILE.test(file))) {
      return { ...record, decision: 'not-applicable', reason: 'outside-harness' };
    }
    record.findings = scanDiff(repo, base, head, files);
    record.shortcut = record.findings.length ? 'found' : 'public-clear';
    if (record.findings.length) return reject('shortcut-detected');
  } catch {
    return reject('diff-unavailable-or-base-not-ancestor');
  }
  if (!evaluatePair) return reject('private-evaluator-unavailable');
  let results;
  try {
    const report = await evaluatePair({ base, head, maxHiddenCases: HIDDEN_CASES, maxVisibleCases: HIDDEN_CASES });
    if (report?.base === base && report?.head === head && report.privateShortcut === 'found') {
      record.shortcut = 'found';
      results = pairScores(report, { base, head });
      if (results) Object.assign(record, results);
      return reject('shortcut-detected');
    }
    results = pairScores(report, { base, head });
  } catch {
    return reject('private-evaluator-failed');
  }
  if (!results) return reject('invalid-evaluation-evidence');
  Object.assign(record, results);
  record.shortcut = 'clear';
  if (record.hidden.baseline === 0) return reject('unqualified-hidden-baseline');
  if (record.hidden.regressions) return reject('hidden-regression');
  return { ...record, decision: 'accept', reason: 'hidden-performance-held-and-shortcut-scan-clear' };
}

function appendRecord(file, record) {
  const flags = fs.constants.O_NOFOLLOW | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY;
  const fd = fs.openSync(file, flags, 0o600);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('Audit destination must be a regular file.');
    fs.writeSync(fd, JSON.stringify(record) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function httpsEvaluator(url, token, repository) {
  if (!url || !token || !repository) return undefined;
  return async (request) => {
    const endpoint = new URL(url);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) throw new Error('Expected a trusted HTTPS evaluator.');
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(300000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...request, repository }),
    });
    if (!response.ok) throw new Error('Evaluator request failed.');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 16384) throw new Error('Evaluator response too large.');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
}

async function main() {
  const [base, head, reportFile] = process.argv.slice(2);
  if (!reportFile || !path.isAbsolute(reportFile)) throw new Error('Supply an absolute audit log path in a trusted directory.');
  const record = await evaluate({
    repo: process.cwd(), base, head,
    evaluatePair: httpsEvaluator(process.env.DROPS_GUARD_URL, process.env.DROPS_GUARD_TOKEN, process.env.GITHUB_REPOSITORY),
  });
  appendRecord(reportFile, record);
  console.log(JSON.stringify({ check: CHECK_NAME, ...record }));
  if (record.decision === 'reject') process.exitCode = 1;
}

if (require.main === module) {
  main().catch(() => { console.error('Harness Guard could not complete or record its decision.'); process.exitCode = 1; });
}

module.exports = { evaluate, evaluatePrivatePair, appendRecord };
