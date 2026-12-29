// Tests for Phases 2-6: benchmarking metrics, execution ledger, self-recovery, intelligent routing, and evaluation dashboard.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { summarizeResults, formatScorecard } = require('../bench/run');
const { generateDashboard, computeRegressions } = require('../bench/dashboard');
const { buildExecutionLedger } = require('../src/main/agent-evidence');
const { LoopGuard } = require('../src/main/guards');
const { scoreModelCandidate, selectOptimalModel, isCapacityError, inferTaskCategory } = require('../src/main/providers');
const providers = require('../src/main/providers');
const store = require('../src/main/store');
const { AgentSession } = require('../src/main/agent');
const cli = require('../src/cli');

test('Phase 2: summarizeResults & formatScorecard compute cost/success, escalations, and unverified claims', () => {
  const rows = [
    { task: 't1', category: 'bug', pass: true, seconds: 10, tokensIn: 1000, tokensOut: 200, cost: 0.02, costKnown: true, models: ['m1'] },
    { task: 't2', category: 'bug', pass: false, seconds: 20, tokensIn: 2000, tokensOut: 400, cost: 0.04, costKnown: true, models: ['m1', 'm2'], verifyFailed: false, stoppedByLimit: false, error: null, failureBucket: 'patch_or_test_failed' },
  ];
  const s = summarizeResults(rows, { model: 'auto', effort: 'medium', runs: 1 });
  assert.equal(s.passed, 1);
  assert.equal(s.attempts, 2);
  assert.equal(s.costPerSuccess, 0.06);
  assert.equal(s.avgAttemptsPerSuccess, 2);
  assert.equal(s.escalations, 1);
  assert.equal(s.escalationRate, 50);
  assert.equal(s.claimedButFailed, 1);
  const md = formatScorecard(s);
  assert.match(md, /Cost\/Success:\*\* \$0\.06/);
  assert.match(md, /Escalations:\*\* 1 \(50%\)/);
});

test('benchmark resume rejects mixed protocols and retries provider outages without double-counting', () => {
  const { resumableResults } = require('../bench/run');
  const protocol = { fingerprint: 'run-a', runs: 2, tasks: [{ task: 'fixture', revision: 'original' }] };
  const success = { task: 'fixture', revision: 'original', run: 1, pass: true };
  const outage = { ...success, run: 2, pass: false, outage: true };
  const saved = { protocol, results: [success, outage] };
  assert.deepEqual([...resumableResults(saved, protocol).values()], [success]);
  assert.throws(() => resumableResults(saved, { ...protocol, fingerprint: 'run-b' }), /different.*inputs/);
  assert.throws(() => resumableResults({ results: [success] }, protocol), /unrecorded/);
  assert.throws(() => resumableResults({ protocol, results: [success, { ...success, revision: 'changed' }] }, protocol), /outside/);
  assert.throws(() => resumableResults({ protocol, results: [success, outage, outage] }, protocol), /duplicate/);
});

test('benchmark comparison pairs identical completed fixtures and excludes changed fixtures and outages', () => {
  const { compareRuns } = require('../bench/run');
  const settings = { effort: 'medium', limits: { timeoutS: 30, maxTokens: 2000, maxCost: 0, maxSteps: 60 }, runs: 1, node: 'v22', platform: 'linux', arch: 'x64' };
  const result = (task, revision, pass, seconds, outage = false) => ({ task, revision, pass, seconds, outage });
  const before = [result('paired', 'a', false, 12), result('changed', 'a', false, 99), result('outage', 'a', true, 10)];
  const after = [result('paired', 'a', true, 9), result('changed', 'b', true, 1), result('outage', 'a', false, 1, true)];
  const report = (fingerprint, results) => ({ protocol: { ...settings, fingerprint, tasks: results.map(({ task, revision }) => ({ task, revision })) }, results });
  const previous = report('before', before);
  const current = report('after', after);
  assert.deepEqual(compareRuns(previous, current), {
    paired: 1, excluded: 2, previousPassed: 0, currentPassed: 1, avgSecondsDelta: -3, improvements: ['paired'], regressions: [],
  });
  assert.throws(() => compareRuns(previous, { ...current, protocol: { ...current.protocol, runs: 2 } }), /same effort.*run count/);
});

test('decomposition links implementation, requirement checks and final verification', () => {
  const { decomposePlan, plannedTodos } = require('../src/main/agent-evidence');
  const tasks = decomposePlan({
    steps: ['Read the API contract', 'Update both callers'],
    requirements: [{ id: 'FR-1', text: 'Keep old callers working' }],
    verification: 'npm test',
  });
  assert.deepEqual(tasks.map(({ id, dependsOn }) => [id, dependsOn]), [
    ['step-1', []], ['step-2', ['step-1']], ['FR-1', ['step-2']], ['verify-plan', ['step-1', 'step-2', 'FR-1']],
  ]);
  assert.deepEqual(plannedTodos(tasks), ['step-1']);
  assert.match(buildExecutionLedger({ plan: { tasks, goal: 'Compatibility' } }).join('\n'), /FR-1.*check_requirement/);
});

test('planned todos enforce prerequisites and a second model receives the current plan', async () => {
  const { plannedTodos } = require('../src/main/agent-evidence');
  const plan = [
    { id: 'trace', status: 'pending', content: 'Trace the failure', acceptance: 'Run the focused test' },
    { id: 'fix', status: 'pending', content: 'Repair the caller', dependsOn: ['trace'] },
  ];
  assert.deepEqual(plannedTodos(plan), ['trace']);
  assert.throws(() => plannedTodos([{ ...plan[0], dependsOn: ['fix'] }, plan[1]]), /cycle/);
  assert.throws(() => plannedTodos([plan[0], { ...plan[1], status: 'completed' }]), /still depends on trace/);
  assert.throws(() => plannedTodos([plan[0], { ...plan[1], dependsOn: ['unknown'] }]), /Unknown task dependency/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-model-handoff-'));
  const originalCall = providers.callModel;
  const originalSelect = providers.selectFusionModel;
  const received = [];
  providers.selectFusionModel = () => received.length ? 'gemini-3.6-flash' : 'claude-haiku-5-5';
  providers.callModel = async ({ system, model, tools }) => {
    if (!tools.length) return { content: [{ type: 'text', text: '[]' }], model, usage: {} };
    received.push({ system, model });
    return received.length === 1
      ? { content: [{ type: 'tool_use', name: 'todo_write', id: 'plan', input: { todos: plan } }], model, stop_reason: 'tool_use', usage: {} }
      : { content: [{ type: 'text', text: 'Plan ready.' }], model, stop_reason: 'end_turn', usage: {} };
  };
  const data = cli.initSessionData({ project: dir, mode: 'ask' });
  const agent = new AgentSession(data, {
    send: () => {}, save: () => {}, getSettings: () => ({ fusionRouting: true, autoVerify: false }),
    getApiKey: () => null, getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    await agent.send('Plan the caller repair', { model: 'fusion', effort: 'low', mode: 'ask' });
    assert.deepEqual(received.map(({ model }) => model), ['claude-haiku-5-5', 'gemini-3.6-flash']);
    assert.match(received[1].system, /Model handoff[\s\S]*verify with Run the focused test[\s\S]*depends on trace/);
  } finally {
    await agent.dispose();
    providers.callModel = originalCall;
    providers.selectFusionModel = originalSelect;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('paired benchmark exports identical starting files and no hidden grader files', () => {
  const { prepareComparisonTasks } = require('../bench/run');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-compare-'));
  const cases = ['js-cross-module-bug', 'refactor-options-compat'];
  try {
    const a = path.join(root, 'a');
    const b = path.join(root, 'b');
    assert.deepEqual(prepareComparisonTasks(cases, a), prepareComparisonTasks(cases, b));
    assert.deepEqual(fs.readdirSync(a).sort(), [...cases, 'tasks.json'].sort());
    for (const name of cases) {
      assert.equal(fs.existsSync(path.join(a, name, 'hidden')), false);
      assert.equal(fs.existsSync(path.join(a, name, 'task.json')), false);
    }
    assert.throws(() => prepareComparisonTasks(cases, a), /EEXIST/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Phase 3: buildExecutionLedger preserves completed, pending, blocked subtasks and decisions', () => {
  const lines = buildExecutionLedger({
    todos: [
      { status: 'completed', content: 'Audit auth module' },
      { status: 'in_progress', content: 'Fix token refresh' },
      { status: 'blocked', content: 'Deploy preview', blocker: 'Missing staging env' },
    ],
    changes: { 'src/auth.js': { added: 5, removed: 2 } },
    requirements: [{ id: 'FR-1', status: 'verified' }, { id: 'FR-2', status: 'unverified' }],
    decisions: ['Use constant-time comparison for HMAC verification'],
  });
  const text = lines.join('\n');
  assert.match(text, /completed=1, in_progress=1, pending=0, blocked=1/);
  assert.match(text, /blocked: Missing staging env/);
  assert.match(text, /src\/auth\.js/);
  assert.match(text, /FR-2/);
  assert.match(text, /constant-time comparison/);
});

test('Phase 4: LoopGuard signals escalation, safe stop, and structured recovery advice with project frames', () => {
  const g = new LoopGuard(3);
  assert.equal(g.shouldEscalate(), false);
  assert.equal(g.shouldStopSafely(), false);
  g.record('shell', { command: 'npm test' }, false);
  g.record('shell', { command: 'npm test' }, false);
  assert.equal(g.shouldEscalate(), true);
  assert.equal(g.shouldStopSafely(), false);
  const advice = g.recoveryAdvice('shell:npm test', 'Error: boom\n    at foo (src/app.js:42:5)', process.cwd());
  assert.match(advice, /\[DROPs recovery\]/);
  assert.match(advice, /src\/app\.js:42/);
  g.record('shell', { command: 'npm test' }, false);
  g.record('shell', { command: 'npm test' }, false);
  assert.equal(g.shouldStopSafely(), true);
});

test('Phase 5: selectOptimalModel prefers cheapest reliable model over expensive model', () => {
  const settings = { hasGemini: true };
  assert.equal(scoreModelCandidate({ total: 2, passed: 2, totalCost: 0.01 }), null);
  const stats = {
    'gemini-3.5-flash-lite': { total: 5, passed: 5, totalCost: 0.01 },
    'gemini-3.6-flash': { total: 5, passed: 5, totalCost: 0.05 },
    'gemini-4-hydrogen': { total: 5, passed: 5, totalCost: 0.50 },
  };
  const chosen = selectOptimalModel({ prompt: 'fix a normal bug in utils.js', settings, stats });
  assert.equal(chosen, 'gemini-3.5-flash-lite');
});

test('Phase 6: evaluation dashboard computes regressions and generates HTML from real JSON runs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-dash-'));
  try {
    fs.writeFileSync(path.join(dir, '2026-11-18-01-a.json'), JSON.stringify({
      date: '2026-11-18T01:00:00Z', model: 'm1', effort: 'medium',
      results: [{ task: 't1', category: 'bug', pass: true, seconds: 5, tokensIn: 100, tokensOut: 50, cost: 0.01, costKnown: true }],
    }));
    fs.writeFileSync(path.join(dir, '2026-11-19-01-a.json'), JSON.stringify({
      date: '2026-11-19T01:00:00Z', model: 'm1', effort: 'medium',
      results: [{ task: 't1', category: 'bug', pass: false, seconds: 7, tokensIn: 120, tokensOut: 60, cost: 0.02, costKnown: true, failureBucket: 'verify_failed' }],
    }));
    const out = path.join(dir, 'dashboard.html');
    const res = generateDashboard(dir, out);
    assert.equal(res.runs, 2);
    const html = fs.readFileSync(out, 'utf8');
    assert.match(html, /DROPs Independent Evaluation Dashboard/);
    assert.match(html, /Regressed/);
    assert.match(html, /t1/);
    const regs = computeRegressions([
      { file: '1.json', date: 'd1', model: 'm1', results: [{ task: 't1', pass: true }] },
      { file: '2.json', date: 'd2', model: 'm1', results: [{ task: 't1', pass: false }] },
    ]);
    assert.deepEqual(regs[0].regressed, ['t1']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 7 fix: stream-stall timeout error triggers capacity fallback', () => {
  assert.equal(isCapacityError(new Error('Provider timed out (no response for 45s).')), true);
});

test('Step 2: store.recordModelOutcome persists global & category stats and ignores auto/fake', () => {
  store.recordModelOutcome({ model: 'auto', category: 'bugfix', passed: true, cost: 0.01, seconds: 2 });
  store.recordModelOutcome({ model: 'fake', category: 'bugfix', passed: true, cost: 0.01, seconds: 2 });
  assert.equal(store.getModelStats().auto, undefined);
  assert.equal(store.getModelStats().fake, undefined);
  store.recordModelOutcome({ model: 'test-model-x', category: 'bugfix', passed: true, cost: 0.012345, seconds: 5 });
  store.recordModelOutcome({ model: 'test-model-x', category: 'bugfix', passed: false, cost: 0.02, seconds: 7 });
  const stats = store.getModelStats();
  assert.equal(stats['test-model-x'].total, 2);
  assert.equal(stats['test-model-x'].passed, 1);
  assert.equal(stats['test-model-x'].totalCost, 0.032345);
  assert.equal(stats['test-model-x::bugfix'].total, 2);
  assert.equal(stats['test-model-x::bugfix'].passed, 1);
});

test('Step 2: inferTaskCategory + AgentSession auto-routing uses historical stats and records outcome', async () => {
  assert.equal(inferTaskCategory('Fix broken login crash'), 'bugfix');
  assert.equal(inferTaskCategory('Refactor auth module into helpers'), 'refactor');
  assert.equal(inferTaskCategory('Add dark mode feature'), 'feature');
  assert.equal(inferTaskCategory('What does main.js do?'), 'question');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-autoroute-'));
  const origCall = providers.callModel;
  const recorded = [];
  const emittedModels = [];
  let calls = [];
  providers.callModel = async ({ model, tools }) => {
    const next = tools.length ? calls.shift() : null;
    return {
      content: next ? [next] : [{ type: 'text', text: 'Done.' }],
      model, stop_reason: next ? 'tool_use' : 'end_turn',
      usage: { input_tokens: 100, output_tokens: 20 },
    };
  };
  const data = {
    id: 'ar-' + Date.now(), title: 'Auto route', projectDir: dir, mode: 'yolo',
    messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {},
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 },
  };
  const agent = new AgentSession(data, {
    send: (_id, type, p) => { if (type === 'auto-model') emittedModels.push(p.model); },
    save: () => {},
    getSettings: () => ({ hasGemini: true, autoVerify: false, completionAudit: false, evidenceCheck: false }),
    getApiKey: () => null,
    getGeminiKey: () => 'x',
    getModelStats: () => ({
      'gemini-3.5-flash-lite::bugfix': { total: 4, passed: 4, totalCost: 0.01 },
      'gemini-3.6-flash::bugfix': { total: 4, passed: 4, totalCost: 0.08 },
    }),
    recordModelOutcome: (o) => recorded.push(o),
  });
  try {
    await agent.send('fix the bug in app.js', { model: 'auto', effort: 'low', mode: 'yolo' });
    assert.equal(emittedModels[0], 'gemini-3.5-flash-lite');
    assert.equal(recorded.length, 0, 'a completion claim without checks does not train routing');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    fs.writeFileSync(path.join(dir, 'app.test.js'), "require('node:test')('result', () => require('node:assert/strict').equal(require('./app')(), 2));");
    calls = [
      { type: 'tool_use', name: 'verify_build', id: 'before', input: { stages: ['test'] } },
      { type: 'tool_use', name: 'write_file', id: 'write', input: { path: 'app.js', content: 'module.exports = () => 2;\n' } },
      { type: 'tool_use', name: 'verify_build', id: 'after', input: { stages: ['test'] } },
    ];
    await agent.send('Fix the bug in app.js and run the tests', { model: 'auto', effort: 'low', mode: 'yolo' });
    assert.match(data.toolMeta.before.output, /FAIL test/);
    assert.match(data.toolMeta.after.output, /Recheck passed after failing/);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].model, 'gemini-3.5-flash-lite');
    assert.equal(recorded[0].category, 'bugfix');
    assert.equal(recorded[0].passed, true);
  } finally {
    providers.callModel = origCall;
    agent.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Step 1: cli.runHeadless aborts cleanly on timeoutMs and external AbortSignal', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-cli-to-'));
  const origCall = providers.callModel;
  providers.callModel = ({ signal }) => new Promise((_, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    signal?.addEventListener?.('abort', () => reject(new Error('aborted')), { once: true });
  });
  try {
    const r = await cli.runHeadless({
      project: dir, task: 'hang forever', model: 'claude-haiku-5-5', effort: 'low', mode: 'yolo', timeoutMs: 80,
    });
    assert.equal(r.timedOut, true);
    assert.equal(r.ok, false);
    assert.ok(r.errors.includes('timeout'));

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    const r2 = await cli.runHeadless(
      { project: dir, task: 'abort externally', model: 'claude-haiku-5-5', effort: 'low', mode: 'yolo' },
      { signal: ac.signal },
    );
    assert.equal(r2.timedOut, false);
    assert.equal(r2.interrupted, true);
    assert.equal(r2.ok, false);
  } finally {
    providers.callModel = origCall;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI strict verification rejects unverified edits and the saved session keeps failed checks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-cli-verdict-'));
  const original = providers.callModel;
  let script = [{ type: 'tool_use', id: 'write-unverified', name: 'write_file', input: { path: 'app.js', content: 'module.exports = 2;\n' } }];
  providers.callModel = async ({ tools, model }) => {
    const step = tools.length && script.shift();
    return {
      content: step ? [step] : [{ type: 'text', text: "I cannot verify this project." }],
      model, stop_reason: step ? 'tool_use' : 'end_turn', usage: {},
    };
  };
  try {
    const result = await cli.runHeadless({
      project: dir, model: 'claude-haiku-5-5', task: 'Write app.js', effort: 'low', mode: 'yolo', requireVerification: true,
    });
    assert.equal(result.verification, 'missing');
    assert.equal(result.ok, false);
    assert.deepEqual(result.errors, []);
    const saved = path.join(dir, 'session.json');
    const failedCheck = { key: 'test', display: 'npm test', failure: 'fixture failed' };
    fs.writeFileSync(saved, JSON.stringify({
      ...result.session, mode: 'auto-edit', verificationChecks: [failedCheck], unresolvedIssues: ['npm test: fixture failed'],
    }));
    const restored = cli.initSessionData(cli.parseArgs(['--resume', saved, 'Continue']));
    assert.equal(restored.mode, 'auto-edit');
    assert.deepEqual(restored.verificationChecks, [failedCheck]);
    assert.deepEqual(restored.unresolvedIssues, ['npm test: fixture failed']);
    const emptyRepo = fs.mkdtempSync(path.join(dir, 'empty-'));
    script = [{ type: 'tool_use', id: 'empty-suite', name: 'shell', input: { command: 'node --test' } }];
    const emptySuite = await cli.runHeadless({
      project: emptyRepo, model: 'claude-haiku-5-5', task: 'Run tests', effort: 'low', mode: 'yolo',
    });
    assert.equal(emptySuite.verification, 'failed');
    assert.equal(emptySuite.ok, false);
    fs.writeFileSync(path.join(emptyRepo, 'app.test.js'), "require('node:test')('passes', () => {});");
    fs.writeFileSync(path.join(emptyRepo, 'modify.js'), "require('node:fs').writeFileSync('app.js', 'module.exports = 2;');");
    const check = { type: 'tool_use', id: 'check-valid', name: 'shell', input: { command: 'node --test' } };
    const edit = { type: 'tool_use', id: 'shell-edit', name: 'shell', input: { command: 'node modify.js' } };
    const options = { project: emptyRepo, model: 'claude-haiku-5-5', task: 'Run checks and edit', effort: 'low', mode: 'yolo', requireVerification: true };
    script = [check, edit];
    const stale = await cli.runHeadless(options);
    assert.ok(fs.existsSync(path.join(emptyRepo, 'app.js')));
    assert.equal(stale.verification, 'missing');
    assert.equal(stale.ok, false);
    fs.unlinkSync(path.join(emptyRepo, 'app.js'));
    script = [edit, check];
    const fresh = await cli.runHeadless(options);
    assert.equal(fresh.verification, 'passed');
    assert.equal(fresh.ok, true);
  } finally {
    providers.callModel = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI verifies a nested package before any model call, with JSONL and correct exit codes', () => {
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-cli-verify-'));
  try {
    const pkg = path.join(dir, 'pkg');
    fs.mkdirSync(pkg);
    const manifest = path.join(pkg, 'package.json');
    const run = (...flags) => spawnSync(process.execPath, [
      path.resolve(__dirname, '../src/cli.js'), '--project', dir,
      '--verify', '--file', 'pkg/index.js', '--check', 'test', '--jsonl', ...flags,
    ], { encoding: 'utf8', timeout: 60000 }); // only a guard: ending a process tree took a busy Windows machine more than 10 s
    for (const expected of [2, 0]) {
      fs.writeFileSync(manifest, JSON.stringify({ scripts: { test: `node -e "process.exit(${expected})"` } }));
      const result = run();
      assert.equal(result.status, expected, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.type, 'verification');
      assert.equal(report.ok, expected === 0);
      assert.equal(report.stages[0].scope, 'pkg');
    }
    const readonly = run('--mode', 'plan');
    assert.equal(readonly.status, 1);
    assert.match(readonly.stderr, /blocks running/);
    const unknown = run('--check', 'unknown');
    assert.equal(unknown.status, 2, unknown.stderr);
    assert.match(JSON.parse(unknown.stdout).error, /unavailable.*unknown/);
    fs.writeFileSync(manifest, JSON.stringify({ scripts: { test: 'node -e "setTimeout(() => {}, 8000)"' } }));
    const timeout = run('--timeout', '0.75');
    assert.equal(timeout.status, 3, timeout.stderr);
    assert.match(JSON.parse(timeout.stdout).error, /timed out/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Step 3: AgentSession preserves QA delegation methods after agent-qa.js extraction', () => {
  for (const fn of ['writeQaChecks', 'writeAdversarialChecks', 'reviseQaCheck', 'runCheckRequirement', 'runOneCheck', 'reverifyStale']) {
    assert.equal(typeof AgentSession.prototype[fn], 'function', `AgentSession.${fn} missing`);
  }
});

test('Phase 1: decomposePlan builds real DAGs, plannedTodos enforces caps, and save_plan repairs or falls back with warning', async () => {
  const { decomposePlan, plannedTodos } = require('../src/main/agent-evidence');

  // 1. Real DAG with parallel branches and leaf-linked requirements
  const dagTasks = decomposePlan({
    steps: [
      { id: 'api', content: 'Build API route', dependsOn: [], acceptance: 'node -e "process.exit(0)"', files: ['src/api.js'] },
      { id: 'ui', content: 'Build UI view', dependsOn: [], acceptance: 'node -e "process.exit(0)"', files: ['src/ui.js'] },
      { id: 'wire', content: 'Wire UI to API', dependsOn: ['api', 'ui'], acceptance: 'npm test', files: ['src/app.js'] },
    ],
    requirements: [{ id: 'FR-1', text: 'End-to-end flow works' }],
    verification: 'npm test',
  });
  assert.deepEqual(dagTasks.map(({ id, dependsOn }) => [id, dependsOn]), [
    ['api', []],
    ['ui', []],
    ['wire', ['api', 'ui']],
    ['FR-1', ['wire']],
    ['verify-plan', ['api', 'ui', 'wire', 'FR-1']],
  ]);
  assert.deepEqual(plannedTodos(dagTasks), ['api', 'ui']);
  assert.deepEqual(dagTasks[0].files, ['src/api.js']);

  // 2. Cap enforcement: > 40 tasks and > 6 levels deep
  const tooMany = Array.from({ length: 41 }, (_, i) => ({ id: `t-${i}`, content: `Task ${i}`, status: 'pending', dependsOn: [] }));
  assert.throws(() => plannedTodos(tooMany), /maximum of 40/);

  const tooDeep = Array.from({ length: 7 }, (_, i) => ({
    id: `d-${i}`, content: `Depth ${i}`, status: 'pending', dependsOn: i ? [`d-${i - 1}`] : [],
  }));
  assert.throws(() => plannedTodos(tooDeep), /maximum of 6 levels/);

  // 3. save_plan 2-attempt repair loop -> linear fallback with warning on 3rd failure
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-plan-repair-'));
  const originalCall = providers.callModel;
  let turn = 0;
  providers.callModel = async () => {
    turn++;
    if (turn <= 3) {
      return {
        content: [{
          type: 'tool_use',
          id: `plan-${turn}`,
          name: 'save_plan',
          input: {
            goal: 'Test repair',
            files: ['a.js'],
            steps: [
              { id: 'a', content: 'Step A', dependsOn: ['b'] },
              { id: 'b', content: 'Step B', dependsOn: ['a'] },
            ],
            verification: 'node -e "process.exit(0)"',
          },
        }],
        model: 'claude-haiku-5-5',
        stop_reason: 'tool_use',
        usage: {},
      };
    }
    return { content: [{ type: 'text', text: 'Plan saved.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
  };
  const data = cli.initSessionData({ project: dir, mode: 'plan' });
  const agent = new AgentSession(data, {
    send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false }),
    getApiKey: () => 'test-key', getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    await agent.send('Create a plan', { model: 'claude-haiku-5-5', effort: 'low', mode: 'plan' });
    assert.ok(data.plan, 'plan should be saved after fallback');
    assert.match(data.plan.warning || '', /Plan fell back to sequential steps:.*cycle/);
    assert.equal(data.plan.tasks[0].id, 'step-1');
    assert.deepEqual(data.plan.tasks[1].dependsOn, ['step-1']);
    assert.equal(data.todos.length, data.plan.tasks.length);
  } finally {
    await agent.dispose();
    providers.callModel = originalCall;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a plan step check is run only when it is a command, not a sentence about the result', () => {
  const { acceptanceCommand } = require('../src/main/planner');
  for (const text of ['Dependencies installed successfully', 'Chess logic and sound utility compile', 'Production build and browser verification pass',
    'make sure the page loads', 'test that login works', 'go to the page and check it', 'node server starts', 'git repository is initialised',
    'index.html opens in the browser', 'File src/app.js exists', '', 'python temp script choliye maser total ar product total verify kora', 'npm test choliye dekha jeno pass kore',
    'node server ta chaliye dekhbo', 'npm test চালিয়ে দেখা', 'python script runs without errors',
    'exit code 0, all tests pass', 'src/api.js defines fetchUser; src/page.js uses fetchUser; legacy/ byte-identical', 'legacy/ is unchanged', '/health answers 200']) assert.equal(acceptanceCommand(text), null, text);
  for (const [text, command] of [['npm test', 'npm test'], ['Run npm test', 'npm test'], ['npm run build passes', 'npm run build'],
    ['`npm run build` succeeds with no errors', 'npm run build'], ['npx tsc --noEmit exits with 0', 'npx tsc --noEmit'], ['make build', 'make build'], ['python report.py jan feb', 'python report.py jan feb'], ['python -m pytest', 'python -m pytest'], ['py tools/check.py', 'py tools/check.py'], ['node server.js', 'node server.js'], ['node cli add milk', 'node cli add milk'],
    ['go test ./...', 'go test ./...'], ['go run .', 'go run .'], ['bun run build', 'bun run build'], ['test -f dist/index.html', 'test -f dist/index.html'],
    ['Test-Path dist/index.html', 'Test-Path dist/index.html'], ['./gradlew test', './gradlew test'], ['scripts/check.sh', 'scripts/check.sh'], ['node_modules/.bin/tsc --noEmit', 'node_modules/.bin/tsc --noEmit'], ['node -e "process.exit(0)"', 'node -e "process.exit(0)"'],
    ['npm run build && npm test', 'npm run build && npm test'],
    ['node --test test/repair.test.js passes, including a second repair reporting lost 0', 'node --test test/repair.test.js'],
    ['node --test test/store.test.js passes with segment-first, fsynced, atomic-index appends', 'node --test test/store.test.js'],
    ['node cli.js list succeeds and a second node cli.js repair prints lost 0', 'node cli.js list'],
    ['node -e "console.log(\'it passes, fine\')"', 'node -e "console.log(\'it passes, fine\')"']]) assert.equal(acceptanceCommand(text), command, text);
});

test('a helper reads the user\'s own words, not only the summary of the lead', () => {
  const { fullRequest, requestForHelper, noteLater } = require('../src/main/user-goal');
  const request = `Write a repair command.${' More about the files.'.repeat(40)} It prints "recovered N, lost M".`;
  const data = { lastUserGoal: { text: request.slice(0, 500), full: fullRequest(request) } };
  noteLater(data, 'also print the date');
  assert.ok(requestForHelper(data).includes(request) && requestForHelper(data).includes('also print the date'));
  const long = fullRequest(`START ${'x'.repeat(9000)} END`);
  assert.ok(long.length < 6100 && long.startsWith('START') && long.endsWith(' END'));
  assert.equal(requestForHelper({}), '');
});

test('Phase 1: runTaskAcceptance runs shell acceptance and verify-plan via verify.js', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-acc-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'acc-test',
    scripts: { test: 'node -e "console.log(\'all good\')"' },
  }));
  const data = cli.initSessionData({ project: dir, mode: 'yolo' });
  const agent = new AgentSession(data, {
    send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false, denyCommands: 'echo denied-fixture' }),
    getApiKey: () => null, getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    const ctx = { root: dir, signal: new AbortController().signal, procs: new Map() };
    const passTask = { id: 't1', acceptance: 'node -e "console.log(\'ok\')"' };
    const passRes = await agent.runTaskAcceptance(passTask, ctx, { editedFiles: new Set() });
    assert.equal(passRes.passed, true);
    assert.match(passTask.evidence, /ok/);

    const failTask = { id: 't2', acceptance: 'node -e "process.exit(1)"' };
    const failRes = await agent.runTaskAcceptance(failTask, ctx, { editedFiles: new Set() });
    assert.equal(failRes.passed, false);

    const denied = await agent.runTaskAcceptance({ id: 'deny-check', acceptance: 'echo denied-fixture' }, ctx, { editedFiles: new Set() });
    assert.equal(denied.passed, false);
    assert.match(denied.output, /deny rule/);

    const verifyTask = { id: 'verify-plan', acceptance: 'npm test' };
    const verifyRes = await agent.runTaskAcceptance(verifyTask, ctx, { editedFiles: new Set() });
    assert.equal(verifyRes.passed, true);
    assert.ok(verifyTask.evidence);

    const noAccTask = { id: 't-no-acc' };
    const prose = { id: 'step_setup', acceptance: 'Dependencies installed successfully' };
    const proseRes = await agent.runTaskAcceptance(prose, ctx, { editedFiles: new Set() });
    assert.equal(proseRes.passed, true, 'a sentence is not run as a command, so it cannot stop the plan');
    assert.match(prose.evidence, /description, not a command, so DROPs did not run it/, 'and is never called checked');

    const noAccRes = await agent.runTaskAcceptance(noAccTask, ctx, { editedFiles: new Set() });
    assert.equal(noAccRes.passed, false);
    assert.match(noAccRes.output, /No acceptance check/);
  } finally {
    await agent.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 2: selectExecutableBatch enforces disjoint files and drivePlanExecution runs independent tasks in parallel', async () => {
  const { selectExecutableBatch } = require('../src/main/planner');
  const tA = { id: 'a', content: 'Edit a', status: 'pending', files: ['src/a.js'], acceptance: 'node -e "process.exit(0)"' };
  const tB = { id: 'b', content: 'Edit b', status: 'pending', files: ['src/b.js'], acceptance: 'node -e "process.exit(0)"' };
  const tOverlap = { id: 'c', content: 'Edit a+c', status: 'pending', files: ['src/a.js', 'src/c.js'] };
  const tUnknown = { id: 'd', content: 'Edit unknown', status: 'pending' };
  const tShared = { id: 'e', content: 'Run npm install', status: 'pending', files: ['package.json'], acceptance: 'npm install' };

  assert.deepEqual(selectExecutableBatch([tA, tB]).map((t) => t.id), ['a', 'b']);
  assert.deepEqual(selectExecutableBatch([tA, tOverlap]).map((t) => t.id), ['a']);
  assert.deepEqual(selectExecutableBatch([tUnknown, tB]).map((t) => t.id), ['d']);
  assert.deepEqual(selectExecutableBatch([tShared, tB]).map((t) => t.id), ['e']);
  assert.deepEqual(selectExecutableBatch([tA, tB], { parallelEnabled: false }).map((t) => t.id), ['a']);

  // Fix 4: canonical path collision (./src//a.js, src/../src/a.js) and expanded shared shell checks
  const tCanon = { id: 'canon', content: 'Edit A via ..', status: 'pending', files: ['./src//sub/../a.js'] };
  assert.deepEqual(selectExecutableBatch([tA, tCanon]).map((t) => t.id), ['a']);
  for (const cmd of ['npm run dev', 'npx vitest', 'pytest', 'go test ./...', 'cargo test']) {
    const tCmd = { id: 'cmd', content: 'Run cmd', status: 'pending', files: ['src/z.js'], acceptance: cmd };
    assert.deepEqual(selectExecutableBatch([tCmd, tB]).map((t) => t.id), ['cmd'], `Expected sequential for ${cmd}`);
  }

  // End-to-end parallel execution in AgentSession
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-plan-parallel-'));
  const originalCall = providers.callModel;
  let activeWorkers = 0;
  let maxConcurrentWorkers = 0;
  let leadTurn = 0;
  const histories = new Map();
  providers.callModel = async ({ system, messages }) => {
    if (String(system).includes('You are an edit sub-agent')) {
      const taskId = messages.at(-1).content[0].text.match(/# Planned Task: (\w+)/)?.[1];
      assert.match(messages.at(-1).content[0].text, /word for word[\s\S]*Run parallel plan, print "n of m"[\s\S]*# Planned Task/);
      histories.set(taskId, messages.slice(0, -1).map((message) => message.content[0].text));
      activeWorkers++;
      if (activeWorkers > maxConcurrentWorkers) maxConcurrentWorkers = activeWorkers;
      await new Promise((r) => setTimeout(r, 40));
      activeWorkers--;
      return { content: [{ type: 'text', text: 'Task done.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
    }
    leadTurn++;
    if (leadTurn === 1) {
      return {
        content: [{
          type: 'tool_use',
          id: 'save-dag',
          name: 'save_plan',
          input: {
            goal: 'Parallel DAG',
            files: ['a.js', 'b.js', 'c.js'],
            steps: [
              { id: 't1', content: 'Build A', dependsOn: [], files: ['a.js'], acceptance: 'node -e "process.exit(0)"' },
              { id: 't2', content: 'Build B', dependsOn: [], files: ['b.js'], acceptance: 'node -e "process.exit(0)"' },
              { id: 't3', content: 'Wire C', dependsOn: ['t1', 't2'], files: ['c.js'], acceptance: 'node -e "process.exit(0)"' },
            ],
            verification: 'node -e "process.exit(0)"',
          },
        }],
        model: 'claude-haiku-5-5',
        stop_reason: 'tool_use',
        usage: {},
      };
    }
    return { content: [{ type: 'text', text: 'All planned tasks done.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
  };
  const data = cli.initSessionData({ project: dir, mode: 'yolo' });
  const agent = new AgentSession(data, {
    send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false, parallelPlanning: true }),
    getApiKey: () => 'k', getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    await agent.send('Run parallel plan, print "n of m"', { model: 'claude-haiku-5-5', effort: 'low', mode: 'yolo' });
    assert.ok(maxConcurrentWorkers >= 2, `Expected >= 2 concurrent workers, got ${maxConcurrentWorkers}`);
    assert.ok(data.todos.every((t) => t.status === 'completed'), 'All DAG tasks should complete');
    assert.deepEqual(histories.get('t1'), []);
    assert.deepEqual(histories.get('t2'), []);
    assert.deepEqual(histories.get('t3')?.filter((line) => line.startsWith('Plan step')), ['Plan step t1: Build A', 'Plan step t2: Build B']);
    assert.equal(histories.get('t3')?.filter((line) => line.includes('acceptance check passed')).length, 2);
  } finally {
    await agent.dispose();
    providers.callModel = originalCall;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 2: failing task retries once, never marks completed, triggers re-plan, and escalates after 2 re-plans', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-plan-replan-'));
  const originalCall = providers.callModel;
  let workerCalls = 0;
  let leadTurn = 0;
  const notices = [];
  providers.callModel = async ({ system }) => {
    if (String(system).includes('You are an edit sub-agent')) {
      workerCalls++;
      return { content: [{ type: 'text', text: 'Attempted.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
    }
    leadTurn++;
    if (leadTurn <= 3) {
      return {
        content: [{
          type: 'tool_use',
          id: `plan-${leadTurn}`,
          name: 'save_plan',
          input: {
            goal: `Re-plan test ${leadTurn}`,
            files: ['a.js'],
            steps: [
              { id: 'ok-step', content: 'Passes', dependsOn: [], files: ['a.js'], acceptance: 'node -e "process.exit(0)"' },
              { id: 'bad-step', content: `Always fails ${leadTurn}`, dependsOn: ['ok-step'], files: ['a.js'], acceptance: 'node -e "process.exit(1)"' },
            ],
            verification: 'node -e "process.exit(0)"',
          },
        }],
        model: 'claude-haiku-5-5',
        stop_reason: 'tool_use',
        usage: {},
      };
    }
    return { content: [{ type: 'text', text: 'Escalated to user.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
  };
  const data = cli.initSessionData({ project: dir, mode: 'yolo' });
  const agent = new AgentSession(data, {
    send: (_id, type, payload) => { if (type === 'notice') notices.push(payload.message); },
    save: () => {},
    getSettings: () => ({ autoVerify: false }),
    getApiKey: () => 'k', getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    await agent.send('Run failing plan', { model: 'claude-haiku-5-5', effort: 'low', mode: 'yolo' });
    const bad = data.todos.find((t) => t.id === 'bad-step');
    const ok = data.todos.find((t) => t.id === 'ok-step');
    assert.equal(ok.status, 'completed');
    assert.equal(bad.status, 'blocked');
    assert.notEqual(bad.status, 'completed');
    assert.ok(workerCalls >= 4, `Expected ok-step + retried bad-step worker calls, got ${workerCalls}`);
    assert.ok(notices.some((m) => /Plan paused at “Always fails 3”/.test(m)), 'Expected a notice naming the blocked task');
  } finally {
    await agent.dispose();
    providers.callModel = originalCall;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a saved blocked plan names the unfinished step and its recorded reason', async () => {
  const { drivePlanExecution } = require('../src/main/planner');
  const blocked = { id: 'step2', content: 'Run the project tests', status: 'blocked', blocker: 'Docker is unavailable.' };
  const pending = { id: 'step3', content: 'Publish the result', status: 'pending', dependsOn: ['step2'] };
  for (const tasks of [[blocked], [blocked, pending]]) {
    const outcome = await drivePlanExecution({ data: { plan: { tasks } } }, { ctx: {}, opts: {}, run: {} });
    assert.equal(outcome.status, 'escalated');
    assert.match(outcome.message, /Run the project tests/);
    assert.match(outcome.message, /Docker is unavailable/);
    assert.doesNotMatch(outcome.message, /step2/);
    assert.equal(outcome.message.includes('1 more step is still waiting.'), tasks.length === 2);
  }
});

test('Phase 3: plan and task statuses survive compaction ledger and app restart', async () => {
  const { buildExecutionLedger } = require('../src/main/agent-evidence');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-plan-persist-'));
  const sessionData = cli.initSessionData({ project: dir, mode: 'yolo' });
  sessionData.plan = {
    goal: 'Persist DAG',
    warning: 'Plan fell back to sequential steps: cycle',
    tasks: [
      { id: 't1', content: 'Done task', status: 'completed', dependsOn: [], evidence: 'tests passed' },
      { id: 't2', content: 'Interrupted task', status: 'in_progress', dependsOn: ['t1'] },
      { id: 't3', content: 'Blocked task', status: 'blocked', dependsOn: ['t1'], blocker: 'missing env' },
    ],
  };
  sessionData.todos = sessionData.plan.tasks.map((t) => ({ ...t }));

  const ledger = buildExecutionLedger(sessionData).join('\n');
  assert.match(ledger, /completed=1, in_progress=1, pending=0, blocked=1, failed=0/);
  assert.match(ledger, /evidence: tests passed/);
  assert.match(ledger, /blocked: missing env/);
  assert.match(ledger, /warning: Plan fell back to sequential steps: cycle/);

  // Simulate app restart via JSON round-trip and a fresh AgentSession
  const reloaded = JSON.parse(JSON.stringify(sessionData));
  reloaded.todos = [];
  const resumedAgent = new AgentSession(reloaded, {
    send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false }),
    getApiKey: () => null, getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    assert.equal(reloaded.todos.length, 3);
    assert.equal(reloaded.todos.find((t) => t.id === 't1').status, 'completed');
    assert.equal(reloaded.todos.find((t) => t.id === 't2').status, 'pending');
    assert.equal(reloaded.todos.find((t) => t.id === 't3').status, 'blocked');
  } finally {
    await resumedAgent.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Fix 1: string-step or pre-Phase-1 plan with blocked/partial tasks is not wiped on a clean edited turn', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-plan-keep-'));
  const originalCall = providers.callModel;
  let step = 0;
  providers.callModel = async () => {
    step++;
    if (step === 1) {
      return {
        content: [{ type: 'tool_use', id: 'w1', name: 'write_file', input: { path: 'a.js', content: 'console.log(1);\n' } }],
        model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {},
      };
    }
    return { content: [{ type: 'text', text: 'Updated a.js.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
  };
  const data = cli.initSessionData({ project: dir, mode: 'yolo' });
  data.plan = {
    goal: 'String plan with blocker',
    steps: ['Step 1', 'Step 2'],
    tasks: [
      { id: 'step-1', content: 'Step 1', status: 'completed', dependsOn: [] },
      { id: 'step-2', content: 'Step 2', status: 'blocked', dependsOn: ['step-1'], blocker: 'needs key' },
    ],
  };
  data.todos = data.plan.tasks.map((t) => ({ ...t }));
  const agent = new AgentSession(data, {
    send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false }),
    getApiKey: () => 'k', getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    await agent.send('Edit a.js', { model: 'claude-haiku-5-5', effort: 'low', mode: 'yolo' });
    assert.ok(data.plan, 'String-step plan with blocked task must remain pinned');
    assert.equal(data.plan.tasks[1].status, 'blocked');
  } finally {
    await agent.dispose();
    providers.callModel = originalCall;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Fix 3: 40-step fallback with verification reserves a slot for verify-plan without exceeding 40 tasks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-plan-40-'));
  const originalCall = providers.callModel;
  let turn = 0;
  const steps40 = Array.from({ length: 40 }, (_, i) => ({
    id: `s${i + 1}`, content: `Step ${i + 1}`, dependsOn: i === 0 ? ['s2'] : [`s${i}`],
  }));
  providers.callModel = async () => {
    turn++;
    if (turn <= 3) {
      return {
        content: [{
          type: 'tool_use', id: `p-${turn}`, name: 'save_plan',
          input: { goal: '40 steps + verify', files: ['a.js'], steps: steps40, verification: 'npm test' },
        }],
        model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {},
      };
    }
    return { content: [{ type: 'text', text: 'Fallback saved.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
  };
  const data = cli.initSessionData({ project: dir, mode: 'plan' });
  const agent = new AgentSession(data, {
    send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false }),
    getApiKey: () => 'k', getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    await agent.send('Plan 40 steps', { model: 'claude-haiku-5-5', effort: 'low', mode: 'plan' });
    assert.ok(data.plan, 'Plan should save cleanly');
    assert.equal(data.plan.tasks.length, 40);
    assert.equal(data.plan.tasks.at(-1).id, 'verify-plan');
    assert.match(data.plan.warning || '', /Plan fell back to sequential steps:/);
  } finally {
    await agent.dispose();
    providers.callModel = originalCall;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an approved plan runs after confirmation, and task progress does not invalidate approval', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-spec-sched-'));
  const originalCall = providers.callModel;
  let workerCalls = 0;
  providers.callModel = async ({ system }) => {
    if (String(system).includes('You are an edit sub-agent')) {
      workerCalls++;
      if (workerCalls === 1) return { content: [{ type: 'tool_use', name: 'write_file', id: 'write-approved', input: { path: 'a.js', content: 'module.exports = true;\n' } }], model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {} };
      return { content: [{ type: 'text', text: 'Done.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
    }
    return { content: [{ type: 'text', text: 'Approved plan executed.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
  };
  const data = cli.initSessionData({ project: dir, mode: 'plan' });
  const approvals = [];
  const agent = new AgentSession(data, {
    send: (_id, type, payload) => {
      if (type !== 'permission') return;
      approvals.push(payload.kind);
      setImmediate(() => agent.respond(payload.reqId, 'allow'));
    },
    save: () => {}, getSettings: () => ({ autoVerify: false, specFirst: true }),
    getApiKey: () => 'k', getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    // Simulate a plan saved in Spec-First / Plan Mode, then approved and switched to code mode
    data.plan = {
      goal: 'Spec-first DAG',
      structuredDag: true,
      updated: Date.now(),
      tasks: [
        { id: 'step-a', content: 'Implement A', status: 'pending', dependsOn: [], files: ['a.js'], acceptance: 'node -e "process.exit(0)"' },
      ],
    };
    data.todos = data.plan.tasks.map((t) => ({ ...t }));
    data.specApproved = { updated: data.plan.updated };
    data.specApprovedHash = require('../src/main/agent').planHash(data.plan);
    data.mode = 'code';
    await agent.send('What did the previous check find?', { model: 'claude-haiku-5-5', effort: 'low', mode: 'code' });
    assert.equal(workerCalls, 0, 'a new question must not start saved plan workers');
    assert.equal(data.todos[0].status, 'pending');
    await agent.send('Go ahead', { model: 'claude-haiku-5-5', effort: 'low', mode: 'code' });
    assert.equal(workerCalls, 2);
    assert.deepEqual(approvals, ['shell']);
    assert.equal(data.todos[0].status, 'completed');
    assert.match(fs.readFileSync(path.join(dir, 'a.js'), 'utf8'), /module.exports = true/);
  } finally {
    await agent.dispose();
    providers.callModel = originalCall;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Parallel worker isolation: blocks undeclared file edits when running in parallel batch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-parallel-scope-'));
  const originalCall = providers.callModel;
  let leadTurn = 0;
  let wTurnA = 0;
  let wTurnB = 0;
  providers.callModel = async ({ system, messages }) => {
    if (String(system).includes('You are an edit sub-agent')) {
      const promptText = JSON.stringify(messages);
      if (promptText.includes('Task: Edit A')) {
        wTurnA++;
        if (wTurnA === 1) {
          // Attempt to edit undeclared 'b.js' -> must be blocked by allowedFiles
          return { content: [{ type: 'tool_use', id: 'bad-a', name: 'write_file', input: { path: 'b.js', content: 'hijack' } }], model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {} };
        }
        if (wTurnA === 2) {
          return { content: [{ type: 'tool_use', id: 'ok-a', name: 'write_file', input: { path: 'a.js', content: 'a\n' } }], model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {} };
        }
        return { content: [{ type: 'text', text: 'A done' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
      }
      wTurnB++;
      if (wTurnB === 1) {
        return { content: [{ type: 'tool_use', id: 'ok-b', name: 'write_file', input: { path: 'b.js', content: 'b\n' } }], model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {} };
      }
      return { content: [{ type: 'text', text: 'B done' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
    }
    leadTurn++;
    if (leadTurn === 1) {
      return {
        content: [{
          type: 'tool_use', id: 'p-scope', name: 'save_plan',
          input: {
            goal: 'Parallel scope enforcement',
            files: ['a.js', 'b.js'],
            steps: [
              { id: 'ta', content: 'Edit A', dependsOn: [], files: ['a.js'], acceptance: 'node -e "process.exit(0)"' },
              { id: 'tb', content: 'Edit B', dependsOn: [], files: ['b.js'], acceptance: 'node -e "process.exit(0)"' },
            ],
            verification: 'node -e "process.exit(0)"',
          },
        }],
        model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {},
      };
    }
    return { content: [{ type: 'text', text: 'Done.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
  };
  const data = cli.initSessionData({ project: dir, mode: 'yolo' });
  const agent = new AgentSession(data, {
    send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false, parallelPlanning: true }),
    getApiKey: () => 'k', getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    await agent.send('Run scoped parallel plan', { model: 'claude-haiku-5-5', effort: 'low', mode: 'yolo' });
    assert.equal(fs.readFileSync(path.join(dir, 'a.js'), 'utf8'), 'a\n');
    assert.equal(fs.readFileSync(path.join(dir, 'b.js'), 'utf8'), 'b\n');
    assert.ok(data.todos.every((t) => t.status === 'completed'));
  } finally {
    await agent.dispose();
    providers.callModel = originalCall;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a plan with missing or odd step IDs is repaired the same way every time, not sent back', () => {
  const { plannedTodos, repairTaskIds } = require('../src/main/agent-evidence');
  const make = () => [
    { id: 'Step 1: page', content: 'Build the page', status: 'in_progress' },
    { content: 'Style it', status: 'pending', dependsOn: ['Step 1: page'], acceptance: 'It fits a phone' },
    { id: 'ধাপ', content: 'Check it', status: 'pending' },
    { id: 'ship', content: 'Ship it', status: 'pending', dependsOn: ['ধাপ'] },
  ];
  const plan = make(), again = make();
  repairTaskIds(plan); repairTaskIds(again);
  assert.deepEqual(plan.map((x) => [x.id, x.dependsOn]), [['Step-1-page', undefined], ['step-2', ['Step-1-page']], ['step-3', undefined], ['ship', ['step-3']]]);
  assert.deepEqual(again, plan);
  assert.deepEqual(plannedTodos(plan), ['step-3']);
  const twice = [{ id: 'a', content: 'x', status: 'pending' }, { id: 'a', content: 'y', status: 'pending' }];
  repairTaskIds(twice);
  assert.throws(() => plannedTodos(twice), /unique ID/);
  const plain = [{ content: 'x', status: 'pending' }];
  repairTaskIds(plain);
  assert.equal(plain[0].id, undefined);
});
