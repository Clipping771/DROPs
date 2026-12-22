// Unit tests for gap-closure features: per-action checkpoints, scalable & multi-repo codegraph,
// skills SHA-256 integrity verification, codebase wiki generation, and automated build verification.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-gaps-'));
process.env.DROPS_USER_DIR = path.join(tmp, 'user');
process.env.APPDATA = path.join(tmp, 'appdata');

after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

test('checkpoint: recordCheckpoint, listCheckpoints, and restoreCheckpoint restore & delete files', () => {
  const cp = require('../src/main/checkpoint');
  const proj = path.join(tmp, 'proj-cp');
  fs.mkdirSync(proj, { recursive: true });
  const existingFile = path.join(proj, 'index.js');
  const createdFile = path.join(proj, 'added.js');
  fs.writeFileSync(existingFile, 'const v = 1;\n', 'utf8');

  const c1 = cp.recordCheckpoint('sess-cp-1', { projectDir: proj, turnIndex: 0, toolId: 't1', toolName: 'edit_file', filePath: existingFile });
  assert.ok(c1?.id);
  fs.writeFileSync(existingFile, 'const v = 999;\n', 'utf8');

  const c2 = cp.recordCheckpoint('sess-cp-1', { projectDir: proj, turnIndex: 0, toolId: 't2', toolName: 'write_file', filePath: createdFile });
  assert.ok(c2?.id);
  fs.writeFileSync(createdFile, 'export const extra = true;\n', 'utf8');

  const list = cp.listCheckpoints('sess-cp-1');
  assert.equal(list.length, 2);
  assert.equal(list[0].id, c2.id); // newest first

  const r1 = cp.restoreCheckpoint('sess-cp-1', proj, c1.id);
  assert.equal(r1.action, 'restored');
  assert.equal(fs.readFileSync(existingFile, 'utf8'), 'const v = 1;\n');

  const r2 = cp.restoreCheckpoint('sess-cp-1', proj, c2.id);
  assert.equal(r2.action, 'deleted');
  assert.equal(fs.existsSync(createdFile), false);
});

test('codegraph: supports >5000 cap (25k default) and multi-repository buildWorkspaceGraph', () => {
  const cg = require('../src/main/codegraph');
  const repoA = path.join(tmp, 'repo-a');
  const repoB = path.join(tmp, 'repo-b');
  fs.mkdirSync(path.join(repoA, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repoB, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repoA, 'src', 'app.js'), `const helper = require('../repo-b/src/helper');\nmodule.exports = { helper };\n`, 'utf8');
  fs.writeFileSync(path.join(repoB, 'src', 'helper.js'), `module.exports = () => 'ok';\n`, 'utf8');

  const g = cg.buildWorkspaceGraph([repoA, repoB]);
  assert.ok(g.meta.maxFiles >= 25000);
  assert.ok(g.files.has('src/app.js'));
  assert.ok(g.files.has('@repo:repo-b/src/helper.js'));
  assert.ok(g.crossRepoEdges.some((e) => e.from === 'src/app.js' && e.to === '@repo:repo-b/src/helper.js'));
});

test('commands: listSkills verifies SHA-256 integrity (untrusted -> trusted -> modified)', () => {
  const cmds = require('../src/main/commands');
  const proj = path.join(tmp, 'proj-skills');
  const skillDir = path.join(proj, '.drops', 'skills', 'deploy-check');
  fs.mkdirSync(skillDir, { recursive: true });
  const skillFile = path.join(skillDir, 'SKILL.md');
  fs.writeFileSync(skillFile, '---\nname: deploy-check\ndescription: Check deploy readiness\n---\nRun checks.\n', 'utf8');

  const untrusted = cmds.listSkills(proj, null, {});
  assert.equal(untrusted[0].integrity, 'untrusted');
  assert.ok(untrusted[0].sha256);

  const trusted = cmds.listSkills(proj, null, { [path.resolve(skillFile)]: untrusted[0].sha256 });
  assert.equal(trusted[0].integrity, 'trusted');

  fs.writeFileSync(skillFile, '---\nname: deploy-check\ndescription: Tampered\n---\nRun evil.\n', 'utf8');
  const modified = cmds.listSkills(proj, null, { [path.resolve(skillFile)]: untrusted[0].sha256 });
  assert.equal(modified[0].integrity, 'modified');
});

test('wiki: generateCodebaseWiki produces .drops/wiki/ARCHITECTURE.md', () => {
  const wiki = require('../src/main/wiki');
  const proj = path.join(tmp, 'proj-wiki');
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'demo-app', version: '1.0.0', scripts: { test: 'node -v' } }), 'utf8');
  fs.writeFileSync(path.join(proj, 'src', 'core.js'), 'exports.x = 1;\n', 'utf8');
  fs.writeFileSync(path.join(proj, 'src', 'index.js'), 'require("./core");\n', 'utf8');

  const res = wiki.generateCodebaseWiki(proj);
  assert.equal(res.ok, true);
  assert.equal(res.path, '.drops/wiki/ARCHITECTURE.md');
  const md = fs.readFileSync(path.join(proj, res.path), 'utf8');
  assert.match(md, /demo-app — Architecture Wiki/);
  assert.match(md, /Core Dependency Hubs/);
  assert.match(md, /src\/core\.js/);
});

test('verify: detectVerificationStages and runBuildVerification run multi-iteration checks', async () => {
  const verify = require('../src/main/verify');
  const proj = path.join(tmp, 'proj-verify');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({
    name: 'verify-demo',
    scripts: {
      lint: 'node -e "process.exit(0)"',
      test: 'node -e "process.exit(0)"',
    },
  }), 'utf8');

  const stages = verify.detectVerificationStages(proj);
  assert.deepEqual(stages.map((s) => s.name), ['lint', 'test']);

  const res = await verify.runBuildVerification(proj, { runs: 2 });
  assert.equal(res.ok, true);
  assert.equal(res.runs, 2);
  assert.deepEqual(res.flaky, []);
  assert.equal(res.stages[0].passed, 2);
});

test('verify keeps same-named stages distinct across changed packages and detects a changed approved plan', async () => {
  const { planVerification, runBuildVerification } = require('../src/main/verify');
  const { Sandbox } = require('../src/main/shell');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-monorepo-'));
  try {
    const child = path.join(root, 'packages', 'core');
    fs.mkdirSync(child, { recursive: true });
    const writePkg = (dir, script) => fs.writeFileSync(path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: script } }));
    const good = 'node -e "process.exit(0)"';
    const bad = 'node -e "throw Error(12345)"';
    writePkg(root, good);
    writePkg(child, bad);
    const opts = { stages: ['test'], files: ['packages/core/file.js'] };
    const sandbox = new Sandbox(root, { network: false });
    assert.ok(sandbox.args('npm run test', child)[1].includes('/workspace/packages/core'));
    const plan = planVerification(root, opts);
    const result = await runBuildVerification(root, { plan });
    assert.deepEqual(result.stages.map(({ scope, passed, failed }) => [scope, passed, failed]),
      [['.', 1, 0], ['packages/core', 0, 1]]);
    assert.match(result.stages[1].lastFailure, /Error: 12345/);
    writePkg(child, good);
    await assert.rejects(runBuildVerification(root, { plan }), /scope changed/);
    assert.equal((await runBuildVerification(root, opts)).ok, true);
    writePkg(child, 'node --test');
    const empty = await runBuildVerification(root, opts);
    assert.equal(empty.ok, false);
    assert.match(empty.stages[1].lastFailure, /no passing tests/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('verification history clears only the matching check and records the reproduction', () => {
  const { recordVerification, buildExecutionLedger } = require('../src/main/agent-evidence');
  const data = {}, run = {};
  recordVerification(data, run, { command: 'npm test', passed: false, output: 'AssertionError: totals differ' });
  recordVerification(data, run, { command: 'npm run test', scope: 'packages/core', passed: true });
  recordVerification(data, run, { command: 'npm run lint', passed: true });
  assert.equal(run.lastVerify, 'fail');
  assert.deepEqual(data.unresolvedIssues, ['npm test: AssertionError: totals differ']);
  assert.match(recordVerification(data, run, { command: 'npm run test', passed: true }), /Recheck passed/);
  assert.deepEqual(data.unresolvedIssues, []);
  assert.equal(run.lastVerify, 'pass');
  assert.match(buildExecutionLedger(data).join('\n'), /previously failed with: AssertionError: totals differ/);
});

test('a failed check of a deleted throwaway file is not asked for again; other failures are', () => {
  const { recordVerification, dropScratchFailures } = require('../src/main/agent-evidence');
  const root = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'drops-scratch-'));
  const go = (failed, { made = ['tmp-check.js'], thenPass = true } = {}) => {
    const data = {}, run = { startedAt: 1, scratchFiles: new Set(made) };
    recordVerification(data, run, { command: failed, passed: false, output: 'AssertionError' });
    if (thenPass) recordVerification(data, run, { command: 'npm run test', passed: true });
    dropScratchFailures(data, run, root);
    return [run.lastVerify, data.unresolvedIssues.length];
  };
  assert.deepEqual(go('node tmp-check.js; echo "exit: $LASTEXITCODE"'), ['pass', 0]);
  assert.deepEqual(go('node tmp-check.js', { thenPass: false }), ['fail', 1], 'nothing passed after it');
  assert.deepEqual(go('node other.js'), ['fail', 1], 'not made by this task');
  assert.deepEqual(go('node --test test/a.test.js', { made: ['test/a.test.js'] }), ['fail', 1], 'a deleted test is not forgiven');
  assert.deepEqual(go('node tmp-check.js; node --test src/real.js'), ['fail', 1], 'it also ran a real file');
  require('node:fs').writeFileSync(require('node:path').join(root, 'tmp-check.js'), '');
  assert.deepEqual(go('node tmp-check.js'), ['fail', 1], 'the file is still there');
});

test('a program shown to fail on a deleted demo file is not asked for again once the tests passed', () => {
  const { recordVerification, dropScratchFailures } = require('../src/main/agent-evidence');
  const root = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'drops-demo-'));
  const partsOf = (command) => command.split(';').map((x) => x.trim().toLowerCase());
  const go = (failed, { after = 'node --test test/kli.test.js', tests = '# pass 20\n# fail 0', made = ['demo.kli'] } = {}) => {
    const data = {}, run = { startedAt: 1, scratchFiles: new Set(made) };
    recordVerification(data, run, { command: failed, passed: false, output: 'Error in line 4: division by zero', parts: partsOf(failed) });
    if (after) recordVerification(data, run, { command: after, passed: true, output: tests, parts: partsOf(after) });
    dropScratchFailures(data, run, root);
    return [run.lastVerify, data.unresolvedIssues.length];
  };
  assert.deepEqual(go('node kli.js demo.kli; node -e "require(\'./src/index.js\')"'), ['pass', 0]);
  assert.deepEqual(go('node kli.js demo.kli; node --test test/kli.test.js'), ['pass', 0], 'the tests on the same line passed later');
  assert.deepEqual(go('node kli.js demo.kli; node --test test/other.test.js'), ['fail', 1], 'other tests on that line did not');
  assert.deepEqual(go('node kli.js demo.kli', { after: 'node -e "1"', tests: '' }), ['fail', 1], 'no real tests after it');
  assert.deepEqual(go('node kli.js demo.kli', { after: '' }), ['fail', 1]);
  assert.deepEqual(go('node kli.js input.kli'), ['fail', 1], 'the file was not made by this task');
});
