const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { parseArgs } = require('../src/cli');
const { AgentSession } = require('../src/main/agent');

test('CLI parseArgs supports --autonomous, --no-auto-commit, and --max-steps 0', () => {
  const a = parseArgs(['--autonomous', 'long task']);
  assert.equal(a.autonomous, true);
  assert.equal(a.maxSteps, null);
  assert.equal(a.task, 'long task');

  const b = parseArgs(['--autonomous', '--no-auto-commit', '--max-steps', '0', 'unlimited']);
  assert.equal(b.autonomous, true);
  assert.equal(b.autoCommit, false);
  assert.equal(b.maxSteps, 0);
});

test('AgentSession.maybeMilestoneCommit commits verified changes and skips when untracked secrets exist', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-auto-git-'));
  try {
    execFileSync('git', ['init'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@drops.local'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'DROPs Test'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1);\n');
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });

    fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(2);\n');
    const notices = [];
    const session = new AgentSession({
      id: 'auto-1',
      projectDir: dir,
      messages: [],
      turns: [],
      todos: [{ text: 'Step 1', status: 'completed' }],
      changes: {},
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 },
    }, {
      getSettings: () => ({ autonomousMode: true, milestoneCommit: true }),
      save: () => {},
      send: (_id, type, p) => { if (type === 'notice') notices.push(p.message); },
    });

    const run = { edited: true, milestoneDirty: true, diagErrors: new Map(), uiIssue: null };
    const committed = await session.maybeMilestoneCommit(run, 'npm test');
    assert.equal(committed, true);
    assert.equal(run.milestoneDirty, false);
    assert.ok(notices.some((n) => n.includes('Milestone checkpoint committed:')));
    const log = execFileSync('git', ['log', '-1', '--pretty=%s'], { cwd: dir, encoding: 'utf8' }).trim();
    assert.equal(log, 'chore(drops-checkpoint): npm test');

    // Secret file guard
    fs.writeFileSync(path.join(dir, '.env'), 'OPENAI_API_KEY=sk-secret123\n');
    run.milestoneDirty = true;
    const skipped = await session.maybeMilestoneCommit(run, 'npm test');
    assert.equal(skipped, false);
    assert.ok(notices.some((n) => /secret/i.test(n)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
