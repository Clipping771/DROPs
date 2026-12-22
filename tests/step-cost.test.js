// What DROPs itself does on every model step: it ran git and icacls each time, and the window stood still meanwhile.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-step-'));
const before = { APPDATA: process.env.APPDATA, DROPS_USER_DIR: process.env.DROPS_USER_DIR };
process.env.APPDATA = path.join(tmp, 'appdata');
process.env.DROPS_USER_DIR = path.join(tmp, 'user');
test.after(() => {
  for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the branch read from .git/HEAD is the one git reports', () => {
  const { gitBranch, projectProfile } = require('../src/main/context');
  const repo = path.join(tmp, 'repo'), git = (dir, ...a) => cp.execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  fs.mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  assert.equal(gitBranch(repo), 'main', 'before the first commit');
  fs.writeFileSync(path.join(repo, 'src', 'deep', 'a.js'), '1');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'x');
  const same = (dir) => assert.equal(gitBranch(dir), git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), dir);
  same(repo); same(path.join(repo, 'src', 'deep'));
  git(repo, 'checkout', '-qb', 'feature/a.b-c'); same(repo);
  assert.match(projectProfile(repo).text, /branch `feature\/a\.b-c`/);
  git(repo, 'worktree', 'add', '-q', '-b', 'other', path.join(tmp, 'tree')); same(path.join(tmp, 'tree'));
  git(repo, 'checkout', '-q', '--detach'); same(repo);
  const none = path.join(tmp, 'none'); fs.mkdirSync(none);
  assert.throws(() => gitBranch(none));
  assert.match(projectProfile(none).text, /Not a git repository/);
});

test('checkpoints and chats stay readable for the owner only, without one icacls process for each file', { skip: process.platform !== 'win32' }, () => {
  const real = cp.execFileSync, calls = [];
  // store.js takes execFileSync when it is loaded: it has to meet this one.
  cp.execFileSync = /** @type {any} */ ((file, args, opts) => { if (/icacls/i.test(file)) calls.push(args[0]); return real(file, args, opts); });
  for (const m of ['../src/main/store', '../src/main/checkpoint']) delete require.cache[require.resolve(m)];
  try {
    const store = require('../src/main/store'), checkpoint = require('../src/main/checkpoint');
    const project = path.join(tmp, 'project'), a = path.join(project, 'a.txt');
    fs.mkdirSync(project, { recursive: true }); fs.writeFileSync(a, 'one');
    // A file from an older version that anyone may read.
    const folder = path.join(require('../src/main/brand').appDataDir(), 'checkpoints');
    fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'old.json'), '{"version":1,"items":[]}');
    real('icacls.exe', [folder, '/grant', '*S-1-1-0:(OI)(CI)R'], { stdio: 'ignore' });
    for (let i = 0; i < 5; i++) checkpoint.recordCheckpoint('s1', { projectDir: project, filePath: a, toolName: 'edit_file' });
    assert.equal(checkpoint.listCheckpoints('s1').length, 5);
    const data = store.newSession ? store.newSession(project, 'fake') : null;
    if (data) { store.saveSession(data); store.saveSession(data); }
    assert.ok(calls.length <= 3, `icacls ran ${calls.length} times: ${calls.join(', ')}`);
    const files = [folder, path.dirname(store.sessionFile?.(data?.id) || path.join(folder, 'x'))].flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d).map((f) => path.join(d, f)) : [])).filter((f) => fs.statSync(f).isFile());
    assert.ok(files.some((f) => /s1\.json$/.test(f)) && files.some((f) => /s1\.json\.bak$/.test(f)) && files.some((f) => /old\.json$/.test(f)));
    const list = files.map((f) => `'${f.replace(/'/g, "''")}'`).join(',');
    const sddl = real('powershell.exe', ['-NoProfile', '-Command', `foreach ($f in ${list}) { (Get-Acl -LiteralPath $f).Sddl }`], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/);
    assert.equal(sddl.length, files.length);
    sddl.forEach((acl, n) => {
      assert.equal((acl.match(/\(A;/g) || []).length, 3, `${files[n]}: the owner, SYSTEM and administrators only: ${acl}`);
      assert.ok(!/;;;(?:WD|BU|AU)\)/.test(acl), `${files[n]}: not for everyone or all users: ${acl}`);
    });
  } finally {
    cp.execFileSync = real;
    for (const m of ['../src/main/store', '../src/main/checkpoint']) delete require.cache[require.resolve(m)];
  }
});
