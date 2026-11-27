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
