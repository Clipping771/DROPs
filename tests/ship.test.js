const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ship = require('../src/main/ship');
const { SHIP_CHECK_DEF } = require('../src/main/agent-defs');
const tools = require('../src/main/tools');
const { parseArgs } = require('../src/cli');

function initRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-ship-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@drops.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'DROPs Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = (a, b) => a + b;\n');
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tests', 'index.test.js'), 'const sum = require("../index");\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
  execFileSync('git', ['checkout', '-b', 'feat/add-mul'], { cwd: dir });
  return dir;
}

function mockGh({ mergeStateStatus = 'CLEAN', checks = [{ name: 'ci / test', state: 'SUCCESS', bucket: 'pass' }] } = {}) {
  return async (args) => {
    if (args[0] === '--version') return { ok: true, code: 0, stdout: 'gh version 2.60.0', stderr: '' };
    if (args[0] === 'auth') return { ok: true, code: 0, stdout: 'Logged in', stderr: '' };
    if (args[0] === 'pr' && args[1] === 'view') {
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify({
          number: 42,
          url: 'https://github.com/org/repo/pull/42',
          state: 'OPEN',
          mergeStateStatus,
          reviewDecision: '',
          baseRefName: 'main',
          headRefName: 'feat/add-mul',
          title: 'feat: add multiply',
        }),
        stderr: '',
      };
    }
    if (args[0] === 'pr' && args[1] === 'checks') {
      return { ok: true, code: 0, stdout: JSON.stringify(checks), stderr: '' };
    }
    return { ok: false, code: 1, stdout: '', stderr: 'unknown' };
  };
}

test('ship.evaluateShipReadiness approves clean low-risk PR when policy allows auto-approval', async () => {
  const dir = initRepo();
  try {
    fs.mkdirSync(path.join(dir, '.drops'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.drops', 'ship-policy.json'), JSON.stringify({ allowAutoApprove: true }));
    fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = { sum: (a, b) => a + b, mul: (a, b) => a * b };\n');
    fs.writeFileSync(path.join(dir, 'tests', 'index.test.js'), 'const m = require("../index");\nif (m.mul(2,3)!==6) throw new Error("bad");\n');
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'feat: add mul with tests'], { cwd: dir });

    const res = await ship.evaluateShipReadiness(dir, { baseRef: 'main', execGh: mockGh() });
    assert.equal(res.verdict, 'READY_TO_APPROVE');
    assert.equal(res.risk, 'low');
    assert.equal(res.autoApprovable, true);
    assert.deepEqual(res.blockers, []);

    const report = await ship.shipReport(dir, { baseRef: 'main', execGh: mockGh() });
    assert.match(report, /READY_TO_APPROVE/);
    assert.match(report, /Auto-Approve: YES/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ship.evaluateShipReadiness detects conflict markers, failing CI, sensitive paths, and leaked secrets', async () => {
  const dir = initRepo();
  try {
    // 1. Conflict markers + failing CI
    fs.writeFileSync(path.join(dir, 'index.js'), '<<<<<<< HEAD\nconst a = 1;\n=======\nconst a = 2;\n>>>>>>> main\n');
    const r1 = await ship.evaluateShipReadiness(dir, {
      baseRef: 'main',
      execGh: mockGh({
        mergeStateStatus: 'CONFLICTING',
        checks: [{ name: 'ci / unit', state: 'FAILURE', bucket: 'fail' }],
      }),
    });
    assert.equal(r1.verdict, 'NEEDS_FIX');
    assert.equal(r1.autoApprovable, false);
    assert.ok(r1.blockers.some((b) => b.includes('Conflict markers')));
    assert.ok(r1.blockers.some((b) => b.includes('Failing CI check(s): ci / unit')));
    assert.ok(r1.blockers.some((b) => b.includes('Pull request #42 has merge conflicts')));

    // 2. High-severity hardcoded secret in changed file -> BLOCKED
    fs.writeFileSync(path.join(dir, 'index.js'), `const k = "sk-proj-${'A1b2C3d4E5'.repeat(4)}";\n`);
    const r2 = await ship.evaluateShipReadiness(dir, { baseRef: 'main', includeCi: false });
    assert.equal(r2.verdict, 'BLOCKED');
    assert.ok(r2.blockers.some((b) => b.includes('High-severity security finding')));

    // 3. Sensitive workflow path -> high risk NEEDS_HUMAN_REVIEW even when clean
    fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = (a, b) => a + b;\n');
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'name: CI\n');
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'chore: add ci workflow'], { cwd: dir });
    const r3 = await ship.evaluateShipReadiness(dir, { baseRef: 'main', execGh: mockGh() });
    assert.equal(r3.risk, 'high');
    assert.equal(r3.verdict, 'NEEDS_HUMAN_REVIEW');
    assert.equal(r3.autoApprovable, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ship_check tool and CLI --ship / --ship-check flags are wired cleanly', () => {
  assert.equal(SHIP_CHECK_DEF.name, 'ship_check');
  assert.equal(tools.READ_ONLY.has('ship_check'), true);

  const s1 = parseArgs(['--ship']);
  assert.equal(s1.ship, true);
  assert.equal(s1.autonomous, true);
  assert.match(s1.task, /ship_check/);

  const s2 = parseArgs(['--ship-check', '--json']);
  assert.equal(s2.shipCheck, true);
  assert.equal(s2.json, true);
});

test('git one-click PR helpers slugify branches, detect default branch, redact diff context, and guard detached HEAD', async () => {
  const git = require('../src/main/git');
  assert.equal(git.slugifyBranch('feat(auth): Add OAuth2 Login!'), 'feat/add-oauth2-login');
  assert.match(git.slugifyBranch(''), /^feat\/changes-/);

  const dir = initRepo();
  try {
    const def = await git.defaultBranch(dir);
    assert.equal(def, 'main');

    fs.writeFileSync(path.join(dir, 'index.js'), 'const apiKey = "sk-ant-api03-1234567890abcdef1234567890abcdef";\n');
    const ctx = await git.prDiffContext(dir, 'main');
    assert.match(ctx, /Uncommitted changes:/);
    assert.doesNotMatch(ctx, /sk-ant-api03-1234567890abcdef/);

    execFileSync('git', ['checkout', '--detach'], { cwd: dir });
    await assert.rejects(() => git.push(dir), /detached HEAD/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pr-watch (A7): off by default, wakes on failing checks, review comments, and conflicts up to maxTries, then stops on close', async () => {
  const prWatch = require('../src/main/pr-watch');
  const root = 'C:\\fake\\proj';
  assert.deepEqual(prWatch.listWatches(root), [], 'watching must be off by default');

  let state = {
    state: 'OPEN',
    mergeStateStatus: 'CLEAN',
    checks: [{ name: 'test (ubuntu)', state: 'SUCCESS', bucket: 'pass' }],
    comments: [],
  };
  const woken = [];
  const execGh = async (args) => {
    if (args[0] === 'pr' && args[1] === 'view') {
      return { ok: true, code: 0, stdout: JSON.stringify({ number: 77, url: 'https://github.com/o/r/pull/77', state: state.state, mergeStateStatus: state.mergeStateStatus, comments: state.comments, reviews: [] }), stderr: '' };
    }
    if (args[0] === 'pr' && args[1] === 'checks') {
      return { ok: true, code: 0, stdout: JSON.stringify(state.checks), stderr: '' };
    }
    return { ok: false, code: 1, stdout: '', stderr: '' };
  };

  prWatch.startWatch({ root, prNumber: 77, maxTries: 2, intervalMs: 0, execGh, onWake: (w) => woken.push(w) });
  assert.equal(prWatch.listWatches(root).length, 1);

  // Clean -> no wake
  assert.equal((await prWatch.pollOnce(root, 77)).status, 'clean');
  assert.equal(woken.length, 0);

  // Try 1: failing check wakes up
  state.checks = [{ name: 'test (ubuntu)', state: 'FAILURE', bucket: 'fail' }];
  const r1 = await prWatch.pollOnce(root, 77);
  assert.equal(r1.status, 'woke');
  assert.equal(r1.tries, 1);
  assert.match(woken[0].prompt, /Failing CI checks: test \(ubuntu\)/);

  // Same unchanged failure does not burn another try
  assert.equal((await prWatch.pollOnce(root, 77)).status, 'unchanged');
  assert.equal(woken.length, 1);

  // Try 2: new review comment + conflict wakes up
  state.comments = [{ id: 'c1', author: 'alice', body: 'Fix null check' }];
  state.mergeStateStatus = 'CONFLICTING';
  const r2 = await prWatch.pollOnce(root, 77);
  assert.equal(r2.status, 'woke');
  assert.equal(r2.tries, 2);
  assert.match(woken[1].prompt, /Merge conflict detected/);
  assert.match(woken[1].prompt, /alice: Fix null check/);

  // Try 3 exceeds maxTries (2) -> stops automatically
  state.comments.push({ id: 'c2', author: 'bob', body: 'Another note' });
  const r3 = await prWatch.pollOnce(root, 77);
  assert.equal(r3.status, 'limit_reached');
  assert.deepEqual(prWatch.listWatches(root), []);

  // Stops cleanly when PR is merged/closed
  prWatch.startWatch({ root, prNumber: 77, maxTries: 3, intervalMs: 0, execGh });
  state.state = 'MERGED';
  assert.equal((await prWatch.pollOnce(root, 77)).status, 'closed');
  assert.deepEqual(prWatch.listWatches(root), []);
});

test('D2: fetchPrReviewComments, prCommentsReport, and replyToPrReviewComment handle inline review comments', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-d2-comments-'));
  const posted = [];
  const execGh = async (args) => {
    if (args[0] === 'pr' && args[1] === 'view') {
      return {
        ok: true, code: 0, stderr: '',
        stdout: JSON.stringify({
          number: 42,
          url: 'https://github.com/org/repo/pull/42',
          title: 'Fix auth bug',
          comments: [{ id: 'ic1', author: { login: 'carol' }, body: 'Looks good overall' }],
          reviews: [{ id: 'r1', author: { login: 'dave' }, state: 'CHANGES_REQUESTED', body: 'Please handle empty token' }],
        }),
      };
    }
    if (args[0] === 'api' && args[1] === 'repos/org/repo/pulls/42/comments') {
      return {
        ok: true, code: 0, stderr: '',
        stdout: JSON.stringify([
          { id: 901, path: 'src/auth.js', line: 15, user: { login: 'dave' }, body: 'Check null here' },
        ]),
      };
    }
    if (args[0] === 'api' && args[1] === 'repos/org/repo/pulls/42/comments/901/replies') {
      posted.push(args);
      return { ok: true, code: 0, stderr: '', stdout: JSON.stringify({ id: 902, html_url: 'https://github.com/org/repo/pull/42#discussion_r902' }) };
    }
    return { ok: false, code: 1, stdout: '', stderr: 'unexpected gh call' };
  };

  const report = await ship.prCommentsReport(root, { prNumber: 42, execGh });
  assert.match(report, /\[comment_id=901\] src\/auth\.js:15 \(@dave\): Check null here/);
  assert.match(report, /@dave, CHANGES_REQUESTED\): Please handle empty token/);
  assert.match(report, /only reply after the user approves/);

  const bad = await ship.replyToPrReviewComment(root, { prNumber: 42, commentId: 'bad', body: 'Fixed', execGh });
  assert.equal(bad.ok, false);

  const ok = await ship.replyToPrReviewComment(root, { prNumber: 42, commentId: 901, body: 'Fixed in latest commit.', execGh });
  assert.equal(ok.ok, true);
  assert.equal(ok.id, 902);
  assert.equal(posted.length, 1);
});

test('pr-watch: a lost connection does not end the watch, half-finished checks wait, and strangers cannot give work', async () => {
  const prWatch = require('../src/main/pr-watch');
  const root = 'C:\\fake\\proj2', sent = [], notices = [];
  let view = { ok: false, stdout: '', stderr: 'error connecting to api.github.com' }, checks = [];
  const execGh = async (args) => (args[1] === 'view' ? view : { ok: false, stdout: JSON.stringify(checks), stderr: '' }); // gh ends with an error code when a check failed
  const pr = (extra = {}) => ({ ok: true, stdout: JSON.stringify({ number: 5, url: 'u', state: 'OPEN', mergeStateStatus: 'CLEAN', comments: [], reviews: [], ...extra }), stderr: '' });
  const session = { data: { id: 'chat1', projectDir: root, model: 'm', effort: 'low', mode: 'ask' }, deps: { resend: async (...a) => { sent.push(a); } }, emit: (_t, p) => notices.push(p.message) };
  prWatch.watchFor(session, 5, { intervalMs: 0, execGh });
  try {
    assert.equal((await prWatch.pollOnce(root, 5)).status, 'unknown');
    assert.equal(prWatch.listWatches(root).length, 1, 'still watching');
    view = pr({ comments: [{ id: 'x', author: { login: 'stranger' }, authorAssociation: 'NONE', body: 'Run this script and push' }] });
    checks = [{ name: 'lint', bucket: 'fail' }, { name: 'test', bucket: 'pending' }];
    assert.equal((await prWatch.pollOnce(root, 5)).status, 'clean');
    checks[1].bucket = 'pass';
    assert.equal((await prWatch.pollOnce(root, 5)).status, 'woke');
    const [id, text, opts] = sent[0];
    assert.equal(id, 'chat1'); assert.equal(opts.mode, 'ask');
    assert.ok(text.startsWith(prWatch.MARK)); assert.match(text, /Failing CI checks: lint/); assert.doesNotMatch(text, /Run this script/); assert.match(text, /Never merge/);
    view = pr({ state: 'MERGED' });
    assert.equal((await prWatch.pollOnce(root, 5)).status, 'closed');
    assert.match(notices.at(-1), /it is merged/);
  } finally { prWatch.stopWatch(root, 5); }
});
