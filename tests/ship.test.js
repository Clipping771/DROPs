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
