// Phase 3B-3D Monster Architecture tests:
// Red-Team Arena, Speculative Multiverse (real git worktrees), Causal Digital Twin,
// Self-Healing Monitor, Synthetic User Swarm, Visual Time-Machine, and Dream Mode.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('child_process');

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-monster-'));
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'calc.js'), 'exports.add = (a, b) => a + b;\n');
  fs.writeFileSync(path.join(dir, 'calc.test.js'), 'const assert = require("assert"); const { add } = require("./src/calc"); assert.strictEqual(add(2, 3), 5);\n');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

test('Phase 3B (Red-Team Arena): detects injection, XSS, and unhandled JSON.parse while passing clean code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-redteam-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'vuln.js'), [
    'const { exec } = require("child_process");',
    'function run(req, res) {',
    '  exec(`echo ${req.query.name}`);',
    '  document.body.innerHTML = req.query.html;',
    '  const data = JSON.parse(req.body);',
    '  return data;',
    '}',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'src', 'safe.js'), [
    'function parseSafe(raw) {',
    '  try { return JSON.parse(raw); } catch { return null; }',
    '}',
    'module.exports = { parseSafe };',
  ].join('\n'));

  const redteam = require('../src/main/redteam');
  const vulnRes = redteam.attackFiles(dir, ['src/vuln.js']);
  assert.equal(vulnRes.survived, false);
  assert.ok(vulnRes.findings.some((f) => f.id === 'command_injection'));
  assert.ok(vulnRes.findings.some((f) => f.id === 'dom_xss_sink'));
  assert.ok(vulnRes.findings.some((f) => f.id === 'unhandled_json_parse'));
  assert.match(redteam.formatReport(vulnRes), /finding\(s\)/);

  const safeRes = redteam.attackFiles(dir, ['src/safe.js']);
  assert.equal(safeRes.survived, true);
  assert.equal(safeRes.score, 100);
});

test('Phase 3B (Speculative Multiverse): evaluates parallel git worktree timelines, picks winner, promotes, and cleans up', async () => {
  const dir = makeTempGitRepo();
  const { runMultiverse } = require('../src/main/multiverse');

  const res = await runMultiverse(dir, [
    {
      id: 'broken',
      label: 'Broken Attempt',
      apply: async (wtDir) => {
        fs.writeFileSync(path.join(wtDir, 'src', 'calc.js'), 'exports.add = (a, b) => a - b;\n');
        return ['src/calc.js'];
      },
    },
    {
      id: 'clean',
      label: 'Clean Validated Fix',
      apply: async (wtDir) => {
        fs.writeFileSync(path.join(wtDir, 'src', 'calc.js'), 'exports.add = (a, b) => Number(a) + Number(b);\n');
        return ['src/calc.js'];
      },
    },
  ], {
    verifyCommand: 'node calc.test.js',
    keepWinner: true,
  });

  assert.equal(res.winnerId, 'clean');
  assert.equal(res.promoted, true);
  assert.equal(res.timelines.length, 2);
  assert.equal(res.timelines[0].verifyOk, true);
  assert.equal(res.timelines[1].verifyOk, false);
  assert.match(fs.readFileSync(path.join(dir, 'src', 'calc.js'), 'utf8'), /Number\(a\) \+ Number\(b\)/);

  // Verify temporary worktrees were cleaned up
  const wtList = execFileSync('git', ['worktree', 'list'], { cwd: dir, encoding: 'utf8' });
  assert.ok(!wtList.includes('mv-broken') && !wtList.includes('mv-clean'));
});

test('Multiverse keeps credential files and deletions out of automatic promotion', async (t) => {
  const dir = makeTempGitRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { runMultiverse } = require('../src/main/multiverse');
  const original = fs.readFileSync(path.join(dir, 'src', 'calc.js'), 'utf8');
  for (const [name, edit, reason] of [
    ['secret', (wt) => fs.writeFileSync(path.join(wt, '.env'), 'EXAMPLE=fixture'), /credential|sensitive/i],
    ['deletion', (wt) => fs.rmSync(path.join(wt, 'src', 'calc.js')), /deletes files/i],
  ]) {
    const result = await runMultiverse(dir, [{ id: name, apply: async (wt) => edit(wt) }], { keepWinner: true });
    assert.equal(result.promoted, false);
    assert.match(result.promotionError, reason);
    assert.equal(fs.readFileSync(path.join(dir, 'src', 'calc.js'), 'utf8'), original);
    assert.equal(fs.existsSync(path.join(dir, '.env')), false);
  }
});

test('Phase 3C (Causal Digital Twin + Self-Healing + Synthetic User Swarm)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-causal-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'api.js'), 'exports.checkoutHandler = () => ({ ok: true });\n');
  fs.writeFileSync(path.join(dir, 'src', 'ui.js'), 'const api = require("./api");\ndocument.querySelector("#payBtn").onclick = () => api.checkoutHandler();\n');

  const { traceCausalChain, SelfHealingMonitor } = require('../src/main/causal-twin');
  const chain = traceCausalChain(dir, 'checkoutHandler');
  assert.ok(chain.entryMatches.length >= 2);
  assert.ok(chain.impactedFiles.includes('src/api.js'));
  assert.ok(chain.impactedFiles.includes('src/ui.js'));

  const monitor = new SelfHealingMonitor(dir);
  const t1 = monitor.recordRuntimeError({
    source: 'browser',
    message: 'TypeError: Cannot read properties of undefined at /checkout',
    stack: `at ${path.join(dir, 'src', 'api.js')}:1:1`,
  });
  const t2 = monitor.recordRuntimeError({
    source: 'browser',
    message: 'TypeError: Cannot read properties of undefined at /checkout',
  });
  assert.equal(t1.id, t2.id, 'duplicate runtime errors coalesce into one ticket');
  assert.equal(t2.count, 2);
  assert.ok(monitor.markResolved(t1.id));

  const { runUserSwarm } = require('../src/main/user-swarm');
  await assert.rejects(runUserSwarm('https://example.com'), /localhost|127\.0\.0\.1/);
  const swarm = await runUserSwarm('http://127.0.0.1:4173', {
    driver: async (persona, action) => {
      if (persona.id === 'impatient-clicker' && action.kind === 'double-click-primary') {
        return { ok: false, deadClick: true, consoleErrors: ['Uncaught 500 on /pay'], failedRequests: ['/pay -> 500'] };
      }
      return { ok: true, consoleErrors: [], failedRequests: [] };
    },
  });
  assert.equal(swarm.personasRun, 5);
  assert.equal(swarm.totals.deadClicks, 1);
  assert.equal(swarm.totals.consoleErrors, 1);
  assert.equal(swarm.failedCount, 1);
  // An action nobody carried out proves nothing: the persona is neither passed nor failed.
  const partly = await runUserSwarm('http://127.0.0.1:4173', { driver: async (_p, action) => (action.kind === 'open' || action.kind === 'press' ? { ok: true } : { skipped: true, detail: 'Not done' }) });
  assert.deepEqual([partly.passedCount, partly.failedCount, partly.inconclusiveCount], [1, 0, 4]);
});

test('Phase 3D (Visual Time-Machine + Night-Shift Dream Mode)', async () => {
  const dir = makeTempGitRepo();
  const timeline = require('../src/main/timeline');
  const s1 = timeline.recordSnapshot(dir, {
    sessionId: 's1',
    label: 'Initial baseline',
    changedFiles: ['src/calc.js'],
    testStatus: 'ok',
    redTeamScore: 100,
    reasoning: 'Added sk-ant-api03-secret12345678901234567890 check',
  });
  assert.doesNotMatch(s1.reasoning, /sk-ant-api03-secret/);
  const s2 = timeline.recordSnapshot(dir, {
    sessionId: 's1',
    label: 'Added test file',
    changedFiles: ['src/calc.js', 'calc.test.js'],
    testStatus: 'ok',
    redTeamScore: 100,
  });
  const cmp = timeline.compareSnapshots(dir, s1.id, s2.id);
  assert.deepEqual(cmp.addedFiles, ['calc.test.js']);
  assert.equal(timeline.listSnapshots(dir).length, 2);

  const dream = require('../src/main/dream');
  const brief = await dream.runDreamCycle(dir, {
    flakeCommand: 'node calc.test.js',
    flakeRuns: 2,
    mutation: {
      relFile: 'src/calc.js',
      target: 'a + b',
      replacement: 'a - b',
      verifyCommand: 'node calc.test.js',
    },
  });
  assert.equal(brief.flakeReport.passed, 2);
  assert.equal(brief.flakeReport.flaky, false);
  assert.equal(brief.mutationReport.caught, true, 'mutation test must detect that calc.test.js catches a+b -> a-b bug');
  assert.ok(dream.latestBrief(dir));
});

test('Dream uses locally saved probes headlessly and respects active agents and the cooldown', async (t) => {
  const dir = makeTempGitRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { execFile } = require('node:child_process');
  const exec = require('node:util').promisify(execFile);
  const dream = require('../src/main/dream');
  const cli = path.join(__dirname, '../src/cli.js');
  const config = path.join(dir, 'probes.json');
  fs.writeFileSync(path.join(dir, 'probe.cjs'), "require('node:fs').writeFileSync('probe-output', 'fixture');\n");
  fs.writeFileSync(config, JSON.stringify({ flakeCommand: 'node probe.cjs', flakeRuns: 2 }));
  const env = require('../src/main/shell').scrubEnv({ APPDATA: process.env.APPDATA });
  const call = (...args) => exec(process.execPath, [cli, '--project', dir, ...args], { env });
  await call('--dream-config', config);

  dream.markAgentBusy('fixture', true);
  try {
    const busy = JSON.parse((await call('--dream')).stdout);
    assert.match(busy.reason, /agent is running/);
  } finally {
    dream.markAgentBusy('fixture', false);
  }
  const brief = JSON.parse((await call('--dream')).stdout);
  assert.equal(brief.flakeReport.passed, 2);
  assert.equal(fs.existsSync(path.join(dir, 'probe-output')), false);
  assert.equal(dream.latestBrief(dir).ts, brief.ts);
  assert.match(JSON.parse((await call('--dream')).stdout).reason, /within six hours/);
});

test('Dream registers and removes a project-specific Linux user timer', { skip: process.platform !== 'linux' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-schedule-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "Project with $ and %");
  fs.mkdirSync(project);
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(root, 'schedule.log');
  const systemctl = path.join(bin, 'systemctl');
  fs.writeFileSync(systemctl, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$DREAM_TEST_LOG"\n', { mode: 0o700 });
  const config = path.join(root, 'config');
  const env = require('../src/main/shell').scrubEnv({
    PATH: bin + path.delimiter + process.env.PATH, XDG_CONFIG_HOME: config, DREAM_TEST_LOG: log,
  });
  const cli = path.join(__dirname, '../src/cli.js');
  const exec = require('node:util').promisify(require('node:child_process').execFile);
  const schedule = async (action) => JSON.parse((await exec(process.execPath, [
    cli, '--project', project, '--dream-schedule', action,
  ], { env })).stdout);
  assert.equal((await schedule('enable')).enabled, true);
  const units = path.join(config, 'systemd', 'user');
  const files = fs.readdirSync(units);
  assert.equal(files.length, 2);
  const service = fs.readFileSync(path.join(units, files.find((file) => file.endsWith('.service'))), 'utf8');
  assert.match(service, /"--dream" "--project".*Project with \$\$ and %%/);
  assert.equal((await schedule('disable')).enabled, false);
  assert.deepEqual(fs.readdirSync(units), []);
  assert.match(fs.readFileSync(log, 'utf8'), /enable --now dev\.drops\.dream\./);
  assert.match(fs.readFileSync(log, 'utf8'), /disable --now dev\.drops\.dream\./);
});
