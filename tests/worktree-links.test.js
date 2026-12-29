// Removing a worktree must not delete what a linked folder in it points to.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const git = require('../src/main/git');

test('a worktree with linked folders is removed, the real folders stay whole', async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'drops-wt-links-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
  const repo = path.join(base, 'app'); fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo, stdio: 'pipe' });
  g('init', '-q'); fs.writeFileSync(path.join(repo, 'a.txt'), 'a'); fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n'); g('add', '.'); g('commit', '-qm', 'one');
  for (const d of ['node_modules/left', 'packages/web/node_modules/right']) { fs.mkdirSync(path.join(base, 'real', d), { recursive: true }); fs.writeFileSync(path.join(base, 'real', d, 'index.js'), 'kept'); }
  const wt = await git.worktreeAdd(repo, 'links');
  fs.symlinkSync(path.join(base, 'real', 'node_modules'), path.join(wt.worktree, 'node_modules'), 'junction');
  fs.mkdirSync(path.join(wt.worktree, 'packages', 'web'), { recursive: true });
  fs.symlinkSync(path.join(base, 'real', 'packages', 'web', 'node_modules'), path.join(wt.worktree, 'packages', 'web', 'node_modules'), 'junction');
  await git.worktreeRemove(wt);
  assert.equal(fs.existsSync(wt.worktree), false);
  assert.equal(fs.readFileSync(path.join(base, 'real', 'node_modules', 'left', 'index.js'), 'utf8'), 'kept');
  assert.equal(fs.readFileSync(path.join(base, 'real', 'packages', 'web', 'node_modules', 'right', 'index.js'), 'utf8'), 'kept');
});
