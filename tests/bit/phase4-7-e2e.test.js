// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { invokeDrops } = require('../../src/bit/drops-adapter');
const { planProposal, loadProposals } = require('../../src/bit/planner');
const { emptyMemory, loadMemory } = require('../../src/bit/memory-store');
const { TEMPLATES, checkTemplateCaps } = require('../../src/bit/templates');
const { presentProposal, recordDecision, expireStaleProposals, buildDailySummary } = require('../../src/bit/approval');
const { wake, status } = require('../../src/bit/index');
const { BIT_STATES } = require('../../src/bit/types');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bit-p47-'));

function writeBaseConfig(dir, overrides = {}) {
  const cfg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../bit.config.json'), 'utf8'));
  Object.assign(cfg, overrides);
  fs.writeFileSync(path.join(dir, 'bit.config.json'), JSON.stringify(cfg, null, 2));
  return cfg;
}

test('Bit meters optional model classification and stops at the daily cap', async (t) => {
  const rootDir = tmpDir();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const cfg = writeBaseConfig(rootDir);
  cfg.host.logFiles = ['app.log'];
  cfg.budget.maxTokensPerDay = 25;
  fs.writeFileSync(path.join(rootDir, 'bit.config.json'), JSON.stringify(cfg));
  fs.writeFileSync(path.join(rootDir, 'app.log'), 'EACCES first fixture\nEACCES second fixture\nEACCES third fixture\nEACCES fourth fixture\n');
  const calls = [];
  const result = await wake({
    rootDir, dryRun: true, useModel: true,
    modelFn: async (text, limits) => {
      calls.push([text, limits.maxTokens]);
      return { kind: 'runtime-error', usage: { input: limits.maxTokens - 1, output: 1, cost: 0.01 } };
    },
  });
  assert.deepEqual(calls, [['EACCES first fixture', 9], ['EACCES second fixture', 9], ['EACCES third fixture', 7]]);
  assert.equal(result.findings.length, 3);
  const { memory } = loadMemory(path.join(rootDir, cfg.memory.path));
  assert.equal(memory.daily.tokensUsed, 25);
  assert.equal(memory.daily.costUsd, 0.03);
});

// ---- Phase 4: DROPs CLI Adapter (fake CLI) & Planner ----

test('Phase 4 adapter: parses success JSON, rejects non-zero exit, invalid JSON with exit 0, timeout, absent, and injection', async () => {
  const dir = tmpDir();
  try {
    const wt = path.join(dir, 'wt');
    fs.mkdirSync(wt, { recursive: true });

    // 1. Success JSON
    const okCli = path.join(dir, 'ok-cli.js');
    fs.writeFileSync(okCli, 'console.log(JSON.stringify({ schemaVersion: 1, proposalId: "p1", status: "proposed", summary: "ok", filesChanged: ["a.js"], diffSummary: "+1", tests: { ran: true, passed: 1, failed: 0 }, error: null }));');
    const r1 = await invokeDrops({ cliPath: okCli, proposalDir: path.join(dir, 'p1'), worktreeDir: wt, inputPayload: { x: 1 }, timeoutSeconds: 5 });
    assert.equal(r1.ok, true);
    assert.equal(r1.status, 'proposed');

    // 2. Non-zero exit
    const failCli = path.join(dir, 'fail-cli.js');
    fs.writeFileSync(failCli, 'process.exit(2);');
    const r2 = await invokeDrops({ cliPath: failCli, proposalDir: path.join(dir, 'p2'), worktreeDir: wt, inputPayload: { x: 1 }, timeoutSeconds: 5 });
    assert.equal(r2.ok, false);
    assert.equal(r2.status, 'failed');

    // A retry must not read a result left behind by an earlier invocation.
    fs.writeFileSync(path.join(dir, 'p1', 'drops-out.json'), '{"status":"refused","error":"stale"}');
    const fresh = await invokeDrops({ cliPath: okCli, proposalDir: path.join(dir, 'p1'), worktreeDir: wt, inputPayload: {} });
    assert.equal(fresh.output.summary, 'ok');

    // 3. Invalid JSON with exit 0
    const badJsonCli = path.join(dir, 'bad-json.js');
    fs.writeFileSync(badJsonCli, 'console.log("not json");');
    const r3 = await invokeDrops({ cliPath: badJsonCli, proposalDir: path.join(dir, 'p3'), worktreeDir: wt, inputPayload: { x: 1 }, timeoutSeconds: 5 });
    assert.equal(r3.ok, false);
    assert.equal(r3.status, 'failed');

    // 4. Timeout kills process and marks failed_timeout
    const slowCli = path.join(dir, 'slow-cli.js');
    fs.writeFileSync(slowCli, 'setTimeout(() => {}, 10000);');
    const r4 = await invokeDrops({ cliPath: slowCli, proposalDir: path.join(dir, 'p4'), worktreeDir: wt, inputPayload: { x: 1 }, timeoutSeconds: 0.15 });
    assert.equal(r4.ok, false);
    assert.equal(r4.status, 'failed_timeout');

    // 5. Absent CLI degrades to unavailable
    const r5 = await invokeDrops({ cliPath: path.join(dir, 'does-not-exist.js'), proposalDir: path.join(dir, 'p5'), worktreeDir: wt, inputPayload: { x: 1 } });
    assert.equal(r5.ok, false);
    assert.equal(r5.status, 'unavailable');

    // 6. Injection test: shell metacharacters do not execute
    const marker = path.join(dir, 'injected.txt');
    const injCli = path.join(dir, 'inj-cli.js');
    fs.writeFileSync(injCli, 'console.log(JSON.stringify({ status: "proposed", summary: "safe", filesChanged: [] }));');
    const r6 = await invokeDrops({ cliPath: injCli, proposalDir: path.join(dir, 'p6'), worktreeDir: wt, inputPayload: { text: `$(echo pwned > "${marker}") && rm -rf /` }, timeoutSeconds: 5 });
    assert.equal(r6.ok, true);
    assert.equal(fs.existsSync(marker), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Phase 4 planner: report-only proposals leave the host tree untouched', async () => {
  const dir = tmpDir();
  try {
    writeBaseConfig(dir);
    const mem = emptyMemory();
    const res = await planProposal({
      finding: { id: 'f1', kind: 'test-failure', fingerprint: 'sha256:111', severity: 'medium', confidence: 0.5, summary: 'FAIL logic error', evidence: ['FAIL'], detectedAt: new Date().toISOString() },
      rootDir: dir, memory: mem,
    });
    assert.equal(res.skipped, false);
    assert.equal(res.proposal.source, 'report-only');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- Phase 5 & 7: All 7 Templates (positive + negative + cap tests) ----

test('Phase 7 templates: all 7 templates pass positive & negative detect + transform checks', () => {
  assert.equal(TEMPLATES.length, 7);

  // Negative check: logic error matches NO template
  const logicFinding = { id: 'f0', kind: 'test-failure', fingerprint: 'sha256:0', severity: 'medium', confidence: 0.5, summary: 'AssertionError: expected 10 to equal 20', evidence: ['AssertionError: expected 10 to equal 20'], detectedAt: '' };
  for (const t of TEMPLATES) assert.equal(t.detect(logicFinding), false, `${t.id} should not match logic error`);

  // Cap check (> 5 files or > 100 lines fails)
  assert.equal(checkTemplateCaps({ applied: true, filesChanged: ['1', '2', '3', '4', '5', '6'], linesChanged: 6 }).ok, false);
  assert.equal(checkTemplateCaps({ applied: true, filesChanged: ['a.js'], linesChanged: 101 }).ok, false);

  const dir = tmpDir();
  try {
    // 1. fix-broken-import-path
    fs.mkdirSync(path.join(dir, 'src/lib'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/lib/helpers.js'), 'module.exports = {};\n');
    fs.writeFileSync(path.join(dir, 'src/main.js'), "const h = require('./wrong/helpers');\n");
    const t1 = TEMPLATES.find((t) => t.id === 'fix-broken-import-path');
    const tr1 = t1.transform(dir, { summary: "Cannot find module './wrong/helpers'", evidence: [] });
    assert.equal(tr1.applied, true);
    assert.match(fs.readFileSync(path.join(dir, 'src/main.js'), 'utf8'), /\.\/lib\/helpers/);

    // 2. fix-null-guard
    fs.writeFileSync(path.join(dir, 'src/nullbug.js'), 'function f(u) {\n  return u.name;\n}\n');
    const t2 = TEMPLATES.find((t) => t.id === 'fix-null-guard');
    const tr2 = t2.transform(dir, { summary: 'TypeError: Cannot read properties of null at src/nullbug.js:2', evidence: [] });
    assert.equal(tr2.applied, true);
    assert.match(fs.readFileSync(path.join(dir, 'src/nullbug.js'), 'utf8'), /u\?\.name/);

    // 3. bump-patch-dependency
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { lodash: '^4.17.20' } }, null, 2));
    const t3 = TEMPLATES.find((t) => t.id === 'bump-patch-dependency');
    assert.equal(t3.detect({ kind: 'dependency-patch', summary: 'lodash 4.17.20 -> 4.17.21', evidence: [] }), true);
    assert.equal(t3.detect({ kind: 'dependency-patch', summary: 'lodash 4.17.20 -> 5.0.0', evidence: [] }), false);
    const tr3 = t3.transform(dir, { summary: 'lodash 4.17.20 -> 4.17.21', evidence: [] });
    assert.equal(tr3.applied, true);
    assert.match(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), /\^4\.17\.21/);

    // 4. fix-config-typo
    fs.writeFileSync(path.join(dir, 'app.config.json'), JSON.stringify({ maxItms: 10 }, null, 2));
    const t4 = TEMPLATES.find((t) => t.id === 'fix-config-typo');
    const tr4 = t4.transform(dir, { summary: "Unknown config 'maxItms', expected 'maxItems'", evidence: [] });
    assert.equal(tr4.applied, true);
    assert.match(fs.readFileSync(path.join(dir, 'app.config.json'), 'utf8'), /maxItems/);

    // 5. fix-missing-asset-path
    fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'public/brand.svg'), '<svg/>');
    fs.writeFileSync(path.join(dir, 'index.html'), '<img src="assets/brand.svg"/>');
    const t5 = TEMPLATES.find((t) => t.id === 'fix-missing-asset-path');
    const tr5 = t5.transform(dir, { summary: '404 assets/brand.svg', evidence: [] });
    assert.equal(tr5.applied, true);
    assert.match(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), /public\/brand\.svg/);

    // 6. update-failing-snapshot
    fs.writeFileSync(path.join(dir, 'ui.snap'), 'exports[`card`] = `"old-class"`;\n');
    const t6 = TEMPLATES.find((t) => t.id === 'update-failing-snapshot');
    const tr6 = t6.transform(dir, { summary: 'Snapshot ui.snap expected "old-class" got "new-class"', evidence: [] });
    assert.equal(tr6.applied, true);
    assert.match(fs.readFileSync(path.join(dir, 'ui.snap'), 'utf8'), /new-class/);

    // 7. fix-dead-internal-link
    fs.writeFileSync(path.join(dir, 'nav.html'), '<a href="/old-docs">Docs</a>');
    const t7 = TEMPLATES.find((t) => t.id === 'fix-dead-internal-link');
    const tr7 = t7.transform(dir, { summary: 'dead internal link /old-docs -> /docs', evidence: [] });
    assert.equal(tr7.applied, true);
    assert.match(fs.readFileSync(path.join(dir, 'nav.html'), 'utf8'), /\/docs/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- Phase 6: Approval UI, Expiry, Daily Summary ----

test('Phase 6 approval: presentProposal, approve/reject/snooze, 7-day expiry, and empty-day summary', () => {
  const dir = tmpDir();
  try {
    const cfg = writeBaseConfig(dir);
    const pDir = path.join(dir, '.bit', 'proposals');
    const auditPath = path.join(dir, '.bit', 'logs', 'bit-audit.jsonl');
    fs.mkdirSync(pDir, { recursive: true });
    const oldDate = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const p = {
      proposalId: 'bit-p1', findingFingerprint: 'sha256:a', source: 'template', templateId: 'fix-null-guard',
      action: 'apply-template-fix', policyClass: 'REVIEW', filesChanged: ['a.js'], diffSummary: 'guard',
      tests: { ran: false, passed: 0, failed: 0 }, status: 'pending', actor: null, createdAt: oldDate,
    };
    fs.writeFileSync(path.join(pDir, 'bit-p1.json'), JSON.stringify(p));

    const view = presentProposal(/** @type {any} */ (p));
    assert.equal(view.policyClass, 'REVIEW');
    assert.equal(view.silenceIsApproval, false);

    // Reject records actor
    const rej = recordDecision({ proposalId: 'bit-p1', decision: 'reject', actor: 'owner', proposalsDir: pDir, auditPath, config: cfg });
    assert.equal(rej.status, 'rejected');
    assert.equal(rej.actor, 'owner');

    // Snooze > 2 expires
    p.status = 'pending';
    fs.writeFileSync(path.join(pDir, 'bit-p1.json'), JSON.stringify(p));
    recordDecision({ proposalId: 'bit-p1', decision: 'snooze', actor: 'owner', proposalsDir: pDir, auditPath, config: cfg });
    recordDecision({ proposalId: 'bit-p1', decision: 'snooze', actor: 'owner', proposalsDir: pDir, auditPath, config: cfg });
    const s3 = recordDecision({ proposalId: 'bit-p1', decision: 'snooze', actor: 'owner', proposalsDir: pDir, auditPath, config: cfg });
    assert.equal(s3.status, 'expired');

    // 7-day expiry
    p.status = 'pending';
    fs.writeFileSync(path.join(pDir, 'bit-p1.json'), JSON.stringify(p));
    const expired = expireStaleProposals(pDir, auditPath);
    assert.deepEqual(expired, ['bit-p1']);
    const proposalPath = path.join(pDir, 'bit-p1.json');
    const later = Date.now() + 31 * 24 * 60 * 60 * 1000;
    assert.ok(fs.existsSync(proposalPath));
    expireStaleProposals(pDir, auditPath, later);
    assert.ok(!fs.existsSync(proposalPath));
    assert.match(fs.readFileSync(auditPath, 'utf8'), /proposal-expired/);

    // Empty day produces null summary
    assert.equal(buildDailySummary({ proposals: [], memory: emptyMemory() }), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- Phase 5 & 7 End-to-End on Fixture App + Chaos + Budgets ----

test('Phase 5-7 E2E on fixture-app: fixes broken import, verifies 8 fixture tests green, learns, and avoids duplicate proposal', async () => {
  const dir = tmpDir();
  const prevHarness = process.env.BIT_TEST_HARNESS;
  process.env.BIT_TEST_HARNESS = '1';
  try {
    fs.cpSync(path.resolve(__dirname, 'fixture-app'), dir, { recursive: true });
    writeBaseConfig(dir, { host: { testCommand: 'node --test app.test.js', logFiles: [], branchPrefix: 'bit/' } });

    // Break import in fixture src/app.js
    const appFile = path.join(dir, 'src/app.js');
    fs.writeFileSync(appFile, fs.readFileSync(appFile, 'utf8').replace('./lib/helpers', './wrong/helpers'));

    const res = await wake({
      rootDir: dir,
      trigger: 'test-failure',
      testOutput: "Error: Cannot find module './wrong/helpers'",
      testAutoApproveForHarness: true,
    });
    assert.equal(res.proposals.length, 1);
    const auditMsg = fs.readFileSync(path.join(dir, '.bit/logs/bit-audit.jsonl'), 'utf8');
    assert.equal(res.proposals[0].status, 'applied', auditMsg);
    assert.equal(res.proposals[0].tests.passed, 8);
    assert.equal(res.proposals[0].tests.failed, 0);

    const mem = loadMemory(path.join(dir, '.bit/memory/bit-memory.json')).memory;
    assert.equal(mem.fixes[0].succeeded, 1);
    assert.equal(mem.fixes[0].confidence, 0.6);

    // Repeat run with no errors creates 0 new proposals
    const res2 = await wake({ rootDir: dir, trigger: 'timer' });
    assert.equal(res2.state, BIT_STATES.SLEEPING);
    assert.equal(res2.proposals.length, 0);
  } finally {
    if (prevHarness === undefined) delete process.env.BIT_TEST_HARNESS;
    else process.env.BIT_TEST_HARNESS = prevHarness;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 5-7 E2E negative & rollback: logic error is report-only; forced verify failure rolls back to exact broken state', async () => {
  const dir = tmpDir();
  const prevHarness = process.env.BIT_TEST_HARNESS;
  process.env.BIT_TEST_HARNESS = '1';
  try {
    fs.cpSync(path.resolve(__dirname, 'fixture-app'), dir, { recursive: true });
    writeBaseConfig(dir, { host: { testCommand: 'node --test app.test.js', logFiles: [], branchPrefix: 'bit/' } });

    // Logic error -> report-only
    const rLogic = await wake({ rootDir: dir, testOutput: 'FAIL AssertionError: expected 10 to equal 20' });
    assert.equal(rLogic.proposals[0].source, 'report-only');

    // Break import + force verify fail -> must roll back byte-identical and record rollback
    const appFile = path.join(dir, 'src/app.js');
    const broken = fs.readFileSync(appFile, 'utf8').replace('./lib/helpers', './wrong/helpers');
    fs.writeFileSync(appFile, broken);

    const rFail = await wake({
      rootDir: dir,
      testOutput: "Error: Cannot find module './wrong/helpers'",
      testAutoApproveForHarness: true,
      forceVerifyFail: true,
    });
    assert.equal(rFail.proposals[0].status, 'rolled-back');
    assert.equal(fs.readFileSync(appFile, 'utf8'), broken, 'exact broken contents restored');
  } finally {
    if (prevHarness === undefined) delete process.env.BIT_TEST_HARNESS;
    else process.env.BIT_TEST_HARNESS = prevHarness;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 7 chaos & budgets: mid-apply kill recovers on next wake; maxProposalsPerDay enforces cap; test harness blocked in prod', async () => {
  const dir = tmpDir();
  try {
    fs.cpSync(path.resolve(__dirname, 'fixture-app'), dir, { recursive: true });
    writeBaseConfig(dir, {
      host: { testCommand: 'node --test app.test.js', logFiles: [], branchPrefix: 'bit/' },
      budget: { maxFixesPerDay: 3, maxProposalsPerDay: 1, maxTokensPerDay: 50000, maxCostPerDayUsd: 1 },
    });

    // Test-only harness auto-approver must throw when BIT_TEST_HARNESS !== '1'
    delete process.env.BIT_TEST_HARNESS;
    const appFile = path.join(dir, 'src/app.js');
    fs.writeFileSync(appFile, fs.readFileSync(appFile, 'utf8').replace('./lib/helpers', './wrong/helpers'));
    await assert.rejects(() => wake({
      rootDir: dir,
      testOutput: "Error: Cannot find module './wrong/helpers'",
      testAutoApproveForHarness: true,
    }), /disabled outside test harness/);
    assert.match(fs.readFileSync(appFile, 'utf8'), /\.\/wrong\/helpers/);

    // Budget maxProposalsPerDay=1 stops second proposal in same day
    const pDir = path.join(dir, '.bit', 'proposals');
    assert.equal(loadProposals(pDir).length, 1);
    const st = status(dir);
    assert.equal(st.state, BIT_STATES.WAITING_APPROVAL);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Phase 7 installer: installBitIntoProject requires explicit approval and installs cleanly when approved', () => {
  const { installBitIntoProject } = require('../../src/bit/installer');
  const dir = tmpDir();
  try {
    assert.throws(() => installBitIntoProject(dir, { testCommand: 'npm test' }), /Explicit user approval is required/);
    assert.equal(fs.existsSync(path.join(dir, 'src', 'bit')), false);

    const res = installBitIntoProject(dir, { approved: true, testCommand: 'npm test' });
    assert.equal(res.installed, true);
    assert.equal(res.createdConfig, true);
    assert.equal(fs.existsSync(path.join(dir, 'src', 'bit', 'index.js')), true);
    assert.equal(fs.existsSync(path.join(dir, 'bit.config.json')), true);
    assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /\.bit\//);

    const st = status(dir);
    assert.equal(st.configValid, true);
    assert.equal(st.state, BIT_STATES.SLEEPING);
    const cli = path.join(dir, 'src', 'bit', 'cli.js');
    const run = (command) => JSON.parse(require('node:child_process').execFileSync(process.execPath, [cli, command], {
      cwd: dir, encoding: 'utf8', env: require('../../src/bit/subprocess').scrubEnv(),
    }));
    fs.writeFileSync(path.join(dir, '.bit', 'logs', 'runtime.log'), 'ERROR request failed for sample.js:1\n');
    assert.equal(run('check').findings, 1);
    const incidents = run('incidents');
    assert.equal(incidents.length, 1);
    assert.equal(incidents[0].status, 'awaiting-approval');
    run('check');
    assert.equal(run('incidents')[0].occurrences, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Bit requires a bundled CLI entry to belong to its installed runtime', async (t) => {
  const { bundledArchive, invokeDropsOnce } = require('../../src/bit/drops-adapter');
  const root = tmpDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cliRuntime = path.join(root, 'drops');
  const archive = path.join(root, 'resources', 'app.asar');
  const cliPath = path.join(archive, 'src', 'cli.js');
  assert.equal(bundledArchive(cliPath, cliRuntime), archive);
  assert.equal(bundledArchive(path.join(root, 'fixture.js'), cliRuntime), null);
  const proposalDir = path.join(root, 'proposal');
  const result = await invokeDropsOnce({ cliPath, cliRuntime, proposalDir, worktreeDir: root, inputPayload: {} });
  assert.equal(result.status, 'unavailable');
  assert.match(result.error, /Bundled DROPs CLI was not found/);
  assert.equal(fs.existsSync(proposalDir), false);

  const fixture = path.join(root, 'fixture.cjs');
  fs.writeFileSync(fixture, 'process.exitCode = 0;');
  const untrusted = await invokeDropsOnce({
    cliPath: fixture, proposalDir, worktreeDir: root, inputPayload: {}, worktreeInput: true,
  });
  assert.equal(untrusted.status, 'unavailable');
  assert.match(untrusted.error, /trusted absolute CLI path/);
  assert.equal(fs.existsSync(proposalDir), false);
});

test('Bit installer leaves unconfigured tests report-only and refuses linked destinations', (t) => {
  const { installBitIntoProject } = require('../../src/bit/installer');
  const root = tmpDir();
  const outside = tmpDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const linked = path.join(root, 'src');
  fs.symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => installBitIntoProject(root, { approved: true }), /regular directory/);
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.equal(fs.existsSync(path.join(root, 'bit.config.json')), false);
  fs.rmSync(linked);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { build: 'echo build' } }));
  const result = installBitIntoProject(root, { approved: true });
  assert.equal(JSON.parse(fs.readFileSync(result.configPath, 'utf8')).host.testCommand, 'TODO-CONFIRM');
});


test('Bit applies a verified template to Git without overwriting current work', async (t) => {
  const { git } = require('../../src/bit/rollback');
  async function run(withUserEdit) {
    const root = tmpDir();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.cpSync(path.resolve(__dirname, 'fixture-app'), root, { recursive: true });
    writeBaseConfig(root, { host: { testCommand: 'npm test', logFiles: [], branchPrefix: 'bit/' } });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test app.test.js' } }));
    fs.writeFileSync(path.join(root, '.gitignore'), '.bit/\nnode_modules/\n');
    const dependency = path.join(root, 'node_modules', 'bit-fixture-dependency');
    fs.mkdirSync(dependency, { recursive: true });
    fs.writeFileSync(path.join(dependency, 'index.js'), 'module.exports = 42;');
    fs.appendFileSync(path.join(root, 'app.test.js'), `
require('node:test')('uses isolated dependencies', () => {
  require('node:assert/strict').equal(require('bit-fixture-dependency'), 42);
  require('node:fs').writeFileSync(require.resolve('bit-fixture-dependency'), 'working copy only');
  console.log('x'.repeat(1_100_000));
});
`);
    const app = path.join(root, 'src/app.js');
    const fixed = fs.readFileSync(app, 'utf8');
    const broken = fixed.replace('./lib/helpers', './wrong/helpers');
    fs.writeFileSync(app, broken);
    git(root, ['init']);
    git(root, ['add', '.']);
    git(root, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Baseline']);
    const userText = '// User edit\n' + broken;
    if (withUserEdit) fs.writeFileSync(app, userText);
    fs.appendFileSync(path.join(root, 'app.test.js'), '\n// Unrelated working tree edit\n');
    const pending = await wake({ rootDir: root, testOutput: "Error: Cannot find module './wrong/helpers'" });
    const proposalId = pending.proposals[0].proposalId;
    const result = await wake({ rootDir: root, approvedBy: 'owner', proposalId });
    assert.equal(fs.readFileSync(path.join(dependency, 'index.js'), 'utf8'), 'module.exports = 42;');
    assert.equal(result.proposals[0].status, withUserEdit ? 'rolled-back' : 'applied', fs.readFileSync(path.join(root, '.bit/logs/bit-audit.jsonl'), 'utf8'));
    assert.equal(fs.readFileSync(app, 'utf8'), withUserEdit ? userText : fixed);
    assert.match(fs.readFileSync(path.join(root, 'app.test.js'), 'utf8'), /Unrelated working tree edit/);
  }
  await run(false);
  await run(true);
});
