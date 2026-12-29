// Minimal git service for the Source Control panel.
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function runGit(root, args, { maxBuffer, timeout, input = undefined, signal = undefined, env = {}, encoding = 'utf8' }) {
  const shell = require('./shell');
  const nullHooks = shell.IS_WIN ? 'NUL' : '/dev/null';
  const gitArgs = [
    '-C', root,
    '-c', 'core.quotepath=false',
    '-c', `core.hooksPath=${nullHooks}`,
    '-c', 'core.fsmonitor=false',
    '-c', 'core.pager=cat',
    '-c', 'protocol.ext.allow=never',
    ...args,
  ];
  const options = { windowsHide: true, env: shell.scrubEnv(env), signal };
  if (shell.IS_WIN) return new Promise((resolve, reject) => {
    const child = shell.withCapturedStdio((stdio) => spawn('git', gitArgs, { ...options, stdio }));
    const stdout = [], stderr = [];
    let stdoutBytes = 0, stderrBytes = 0;
    let failure;
    const stop = (message) => {
      if (failure) return;
      failure = new Error(message);
      shell.killTree(child);
    };
    const timer = setTimeout(() => stop('Git command timed out.'), timeout);
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBuffer) stop('Git stdout exceeded its output limit.');
      else stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes > maxBuffer) stop('Git stderr exceeded its output limit.');
      else stderr.push(chunk);
    });
    child.on('error', (error) => { failure ||= error; });
    child.stdin.on('error', (error) => { if (error.code !== 'EPIPE') stop(error.message); });
    child.once('close', (code, signalName) => {
      clearTimeout(timer);
      const errors = Buffer.concat(stderr).toString('utf8');
      if (failure || code !== 0) {
        reject(Object.assign(failure || new Error(errors.trim() || `Git exited with ${code ?? signalName}.`), { code: failure?.code ?? code, signal: signalName, stderr: errors }));
        return;
      }
      const output = Buffer.concat(stdout);
      resolve(encoding === 'buffer' ? output : output.toString(/** @type {BufferEncoding} */ (encoding)));
    });
    child.stdin.end(input);
  });
  return new Promise((resolve, reject) => {
    const child = execFile('git', gitArgs, { ...options, maxBuffer, timeout, encoding: /** @type {BufferEncoding} */ (encoding) }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; return reject(err); }
      resolve(stdout);
    });
    if (input != null) { child.stdin.write(input); child.stdin.end(); }
  });
}

function git(root, args, { maxBuffer = 20 * 1024 * 1024, timeout = 60_000, input = undefined, signal = undefined } = {}) {
  return runGit(root, args, { maxBuffer, timeout, input, signal });
}

async function status(root) {
  try {
    const out = await git(root, ['status', '--porcelain=v1', '-b', '-unormal']);
    const lines = out.split('\n').filter(Boolean);
    const head = lines.shift() || '';
    const m = head.match(/^## (?:No commits yet on )?(\S+?)(?:\.\.\.(\S+))?(?: \[(?:ahead (\d+))?(?:, )?(?:behind (\d+))?\])?$/);
    const allFiles = lines.map((l) => {
      const x = l[0], y = l[1];
      let p = l.slice(3);
      if (p.includes(' -> ')) p = p.split(' -> ')[1];
      p = p.replace(/^"|"$/g, '');
      const st = x === '?' ? 'untracked' : (x === 'A' || y === 'A') ? 'added' : (x === 'D' || y === 'D') ? 'deleted' : (x === 'R') ? 'renamed' : 'modified';
      return { path: p, status: st, staged: x !== ' ' && x !== '?' };
    }).filter((f) => !(f.status === 'untracked' && /^(?:node_modules|\.git|__pycache__|\.venv|\.next|\.cache)(?:\/|$)/.test(f.path)));
    const totalFiles = allFiles.length;
    const files = totalFiles > 1000 ? allFiles.slice(0, 1000) : allFiles;
    const [remRes, nameRes, emailRes, numRes] = await Promise.allSettled([
      git(root, ['remote']),
      git(root, ['config', 'user.name']),
      git(root, ['config', 'user.email']),
      files.length ? git(root, ['diff', '--numstat', '--no-renames', 'HEAD']) : '',
    ]);
    if (numRes.status === 'fulfilled') for (const l of numRes.value.split('\n')) {
      const [, plus, minus, name] = l.match(/^(\d+)\t(\d+)\t(.+)$/) || [], f = name && files.find((x) => x.path === name);
      if (f) { f.added = Number(plus); f.removed = Number(minus); }
    }
    const hasRemote = remRes.status === 'fulfilled' && Boolean(remRes.value.trim());
    const hasIdentity = nameRes.status === 'fulfilled' && Boolean(nameRes.value.trim())
      && emailRes.status === 'fulfilled' && Boolean(emailRes.value.trim());
    return { isRepo: true, branch: m?.[1] || 'HEAD', upstream: m?.[2] || null, ahead: Number(m?.[3] || 0), behind: Number(m?.[4] || 0), hasRemote, hasIdentity, files };
  } catch (e) {
    return { isRepo: false, error: (e.stderr || e.message || '').split('\n')[0] };
  }
}

function resolveInRepo(root, rel) {
  const raw = String(rel || '');
  if (!raw || path.isAbsolute(raw)) {
    throw new Error(`Path "${rel}" must be a relative path inside the repository root.`);
  }
  const base = path.resolve(String(root || ''));
  const target = path.resolve(base, raw);
  if (target === base || !target.startsWith(base + path.sep)) {
    throw new Error(`Path "${rel}" is outside the repository root.`);
  }
  const realBase = fs.existsSync(base) ? fs.realpathSync(base) : base;
  let probe = target;
  while (probe && !fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe)) {
    const realProbe = fs.realpathSync(probe);
    if (realProbe !== realBase && !realProbe.startsWith(realBase + path.sep)) {
      throw new Error(`Path "${rel}" escapes the repository root via symlink.`);
    }
  }
  return { abs: target, rel: path.relative(base, target).replace(/\\/g, '/') };
}

async function fileVersions(root, rel) {
  const safe = resolveInRepo(root, rel);
  const { isCredentialFile } = require('./tools');
  const target = await fs.promises.realpath(safe.abs).catch(() => safe.abs);
  if (isCredentialFile(safe.rel) || isCredentialFile(target)) {
    const hidden = '[Protected credential file]';
    return { original: hidden, modified: hidden };
  }
  let original = '';
  try { original = await git(root, ['show', `HEAD:${safe.rel}`]); } catch { original = ''; }
  let modified = '';
  try { modified = fs.readFileSync(resolveInRepo(root, safe.rel).abs, 'utf8'); } catch { modified = ''; }
  return { original, modified };
}

async function diffText(root, limit = 60000) {
  let d = '';
  try { d = await git(root, ['diff', 'HEAD', '--no-ext-diff', '--no-textconv', '--stat', '--patch', '--no-color']); } catch {
    try { d = await git(root, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--patch', '--no-color']); } catch { d = ''; }
  }
  const st = await status(root);
  const untracked = (st.files || []).filter((f) => f.status === 'untracked').map((f) => f.path);
  if (untracked.length) d += `\n\nNew untracked files:\n${untracked.slice(0, 100).join('\n')}`;
  // This text goes to the AI provider (commit message): keys and passwords in it are masked first, as in
  // every tool output.
  d = require('./shell').redact(d).text;
  return d.length > limit ? d.slice(0, limit) + '\n…(diff truncated)' : d;
}

// Unlike the panel's status list, this includes every untracked file and does
// not cap the results. NUL separators preserve unusual names.
async function commitCandidates(root) {
  const out = await git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']);
  return out.split('\0').filter(Boolean).map((entry) => ({ index: entry[0], worktree: entry[1], path: entry.slice(3) }));
}

function assertNoCredentialChanges(action, candidates) {
  const { isCredentialFile } = require('./tools');
  const secrets = candidates.filter(isCredentialFile);
  if (secrets.length) {
    throw new Error(`Not ${action}: ${secrets.slice(0, 5).join(', ')}${secrets.length > 5 ? ', …' : ''} ${secrets.length === 1 ? 'looks like a secret' : 'look like secrets'} (keys or credentials). Remove or ignore these files before continuing.`);
  }
}

async function commit(root, message) {
  const files = await commitCandidates(root);
  const staged = files.filter((f) => f.index !== ' ' && f.index !== '?');
  const hasStaged = staged.length > 0;
  assertNoCredentialChanges('committed', (hasStaged ? staged.filter((f) => f.index !== 'D') : files.filter((f) => f.worktree !== 'D')).map((f) => f.path));
  if (!hasStaged) {
    await git(root, ['add', '-A']);
  }
  const stagedPaths = await git(root, ['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=ACMRTUXB', '-z']);
  assertNoCredentialChanges('committed', stagedPaths.split('\0').filter(Boolean));
  const out = await git(root, ['commit', '-F', '-'], { input: message });
  return out.trim().split('\n')[0];
}

async function stage(root, rel) {
  if (!rel) return git(root, ['add', '-A']);
  const safe = resolveInRepo(root, rel);
  return git(root, ['add', '--', resolveInRepo(root, safe.rel).rel]);
}

async function unstage(root, rel) {
  const safe = rel ? resolveInRepo(root, rel) : null;
  const args = safe ? ['reset', 'HEAD', '--', resolveInRepo(root, safe.rel).rel] : ['reset', 'HEAD'];
  try {
    return await git(root, args);
  } catch (e) {
    // Unborn repository (no HEAD yet): remove from index with git rm --cached
    const target = safe ? [resolveInRepo(root, safe.rel).rel] : ['.'];
    return git(root, ['rm', '--cached', '-r', '--ignore-unmatch', '--', ...target]).catch(() => { throw e; });
  }
}

async function discard(root, rel) {
  if (!rel) throw new Error('A file path is required to discard changes.');
  const safe = resolveInRepo(root, rel);
  const normRel = safe.rel;
  const st = await status(root);
  const entry = (st.files || []).find((f) => f.path.replace(/\\/g, '/') === normRel);
  if (!entry || entry.status === 'untracked') {
    const fresh = resolveInRepo(root, normRel);
    fs.rmSync(fresh.abs, { recursive: true, force: true });
    return true;
  }
  if (entry.staged) await unstage(root, normRel).catch(() => {});
  if (entry.status === 'added') {
    const fresh = resolveInRepo(root, normRel);
    fs.rmSync(fresh.abs, { recursive: true, force: true });
    return true;
  }
  await git(root, ['checkout', '--', resolveInRepo(root, normRel).rel]);
  return true;
}

async function branches(root) {
  const current = await currentBranch(root).catch(() => 'HEAD');
  let local = [];
  try {
    const out = await git(root, ['branch', '--format=%(refname:short)']);
    local = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch { local = current ? [current] : []; }
  return { current, local };
}

async function checkout(root, branch, create = false) {
  const name = String(branch || '').trim();
  if (!name || /^[-\s]|\.\.|[~^:?*[\]\\\s]/.test(name)) {
    throw new Error(`Invalid branch name: "${name}"`);
  }
  const args = create ? ['checkout', '-b', name] : ['checkout', name];
  await git(root, args);
  return status(root);
}

async function log(root, n = 20) {
  try {
    const out = await git(root, ['log', `-${n}`, '--pretty=format:%h%x09%an%x09%ar%x09%s']);
    return out.split('\n').filter(Boolean).map((l) => { const [hash, author, when, subject] = l.split('\t'); return { hash, author, when, subject }; });
  } catch { return []; }
}

async function init(root) { await git(root, ['init']); return status(root); }

// ---------- worktrees: run several agents in parallel, each on its own branch ----------
const crypto = require('crypto');
const worktreeLocks = new Map(); // normalized key -> Promise tail
async function withWorktreeLock(key, fn) {
  const k = process.platform === 'win32' ? path.resolve(String(key || 'default')).toLowerCase() : path.resolve(String(key || 'default'));
  const prev = worktreeLocks.get(k) || Promise.resolve();
  let release;
  const gate = new Promise((r) => { release = r; });
  const next = prev.then(() => gate, () => gate);
  worktreeLocks.set(k, next);
  try {
    await prev.catch(() => {});
    return await fn();
  } finally {
    release();
    if (worktreeLocks.get(k) === next) worktreeLocks.delete(k);
  }
}

async function repoRoot(dir) { return (await git(dir, ['rev-parse', '--show-toplevel'])).trim().replace(/\//g, path.sep); }
async function currentBranch(dir) { return (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); }

async function defaultBranch(root) {
  try {
    const ref = (await git(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])).trim();
    const m = ref.match(/^refs\/remotes\/origin\/(.+)$/);
    if (m?.[1]) return m[1];
  } catch { /* fall through */ }
  const info = await branches(root).catch(() => ({ local: [] }));
  for (const cand of ['main', 'master']) {
    if ((info.local || []).includes(cand)) return cand;
    const remoteOk = await git(root, ['rev-parse', '--verify', '--quiet', `origin/${cand}`]).then(() => true, () => false);
    if (remoteOk) return cand;
  }
  return 'main';
}

function slugifyBranch(text, prefix = 'feat') {
  const clean = String(text || '')
    .toLowerCase()
    .replace(/^(feat|fix|chore|docs|refactor|test|ci|build|perf)(\([^)]+\))?:\s*/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const suffix = clean || `changes-${Date.now().toString(36).slice(-4)}`;
  return `${prefix}/${suffix}`;
}

async function push(root, { branch = undefined, setUpstream = true } = {}) {
  const br = branch || await currentBranch(root);
  if (!br || br === 'HEAD') throw new Error('Cannot push from detached HEAD. Switch to or create a branch first.');
  const args = setUpstream ? ['push', '-u', 'origin', br] : ['push'];
  const out = await git(root, args);
  return { ok: true, branch: br, output: out.trim() };
}

async function prDiffContext(root, baseBranch, limit = 40000) {
  const base = baseBranch || await defaultBranch(root);
  let commits = '';
  let diff = '';
  for (const ref of [`origin/${base}`, base]) {
    try {
      commits = await git(root, ['log', `${ref}..HEAD`, '--oneline', '-n', '20']);
      diff = await git(root, ['diff', `${ref}...HEAD`, '--no-ext-diff', '--no-textconv', '--stat', '--patch', '--no-color']);
      break;
    } catch { /* try next ref */ }
  }
  const workingDiff = await diffText(root, Math.floor(limit / 2));
  let combined = '';
  if (commits.trim()) combined += `Commits on branch:\n${commits.trim()}\n\n`;
  if (diff.trim()) combined += `Branch diff vs ${base}:\n${diff.trim()}\n\n`;
  if (workingDiff.trim()) combined += `Uncommitted changes:\n${workingDiff.trim()}`;
  combined = require('./shell').redact(combined).text;
  return combined.length > limit ? combined.slice(0, limit) + '\n…(diff truncated)' : combined;
}

function runGh(root, args, { input = undefined, timeout = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('gh', args, {
      cwd: root,
      windowsHide: true,
      timeout,
      maxBuffer: 10 * 1024 * 1024,
      encoding: 'utf8',
      env: require('./shell').scrubEnv(),
    }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message || 'gh command failed').trim();
        /** @type {any} */
        const wrapped = new Error(msg);
        wrapped.stderr = stderr;
        return reject(wrapped);
      }
      resolve(String(stdout || '').trim());
    });
    if (input != null) { child.stdin.write(input); child.stdin.end(); }
  });
}

async function createPullRequest(root, { title = '', body = '', base = undefined, head = undefined, draft = false } = {}) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error('A pull request title is required.');
  const args = ['pr', 'create', '--title', cleanTitle, '--body-file', '-'];
  if (base) args.push('--base', String(base).trim());
  if (head) args.push('--head', String(head).trim());
  if (draft) args.push('--draft');
  const out = await runGh(root, args, { input: String(body || '') });
  const urlMatch = out.match(/https?:\/\/\S+/);
  const url = urlMatch ? urlMatch[0] : out;
  const numMatch = url.match(/\/pull\/(\d+)/);
  return { ok: true, url, number: numMatch ? Number(numMatch[1]) : null, output: out };
}

// Creates <repo>/../.drops-worktrees/<repo>/<slug> on a new branch drops/<slug>, based on the current branch or startRef.
async function worktreeAdd(projectDir, label, startRef = 'HEAD') {
  const top = await repoRoot(projectDir);
  const head = (await git(top, ['rev-parse', '--verify', '-q', startRef || 'HEAD']).catch(() => '')).trim();
  if (!head) throw new Error('The repository has no commits yet. Commit once before creating a worktree.');
  const base = await currentBranch(top);
  const slug = (label || 'task').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'task';
  const id = `${slug}-${Date.now().toString(36).slice(-4)}-${crypto.randomBytes(2).toString('hex')}`;
  const dir = path.join(path.dirname(top), '.drops-worktrees', path.basename(top), id);
  const branch = `drops/${id}`;
  await git(top, ['worktree', 'add', '-b', branch, dir, startRef || 'HEAD']);
  // Same relative sub-folder as the original project, if it was inside the repo.
  const rel = path.relative(top, projectDir);
  return { dir: rel && !rel.startsWith('..') ? path.join(dir, rel) : dir, worktree: dir, branch, base, repo: top };
}

/** Creates an isolated child worktree & branch from an existing worktree, copying any uncommitted changes. */
async function worktreeFork(wt, label = 'fork') {
  if (!wt || !wt.repo || !wt.worktree) throw new Error('Source session has no valid worktree.');
  const forked = await worktreeAdd(wt.dir || wt.worktree, label, wt.branch || 'HEAD');
  if (wt.base) forked.base = wt.base;
  // Replicate uncommitted modified/untracked files from source worktree (excluding .git).
  const { isSensitiveFile } = require('./tools');
  const st = await status(wt.worktree);
  for (const f of st.files || []) {
    const rel = f.path;
    if (isSensitiveFile(rel)) continue;
    const srcSafe = resolveInRepo(wt.worktree, rel);
    const dstSafe = resolveInRepo(forked.worktree, rel);
    if (f.status === 'deleted') {
      fs.rmSync(resolveInRepo(forked.worktree, dstSafe.rel).abs, { force: true });
    } else if (fs.existsSync(srcSafe.abs)) {
      const freshDst = resolveInRepo(forked.worktree, dstSafe.rel);
      fs.mkdirSync(path.dirname(freshDst.abs), { recursive: true });
      const freshSrc = resolveInRepo(wt.worktree, srcSafe.rel);
      const finalDst = resolveInRepo(forked.worktree, dstSafe.rel);
      if (fs.existsSync(freshSrc.abs) && !fs.lstatSync(freshSrc.abs).isSymbolicLink()) {
        fs.copyFileSync(freshSrc.abs, finalDst.abs);
      }
    }
  }
  return forked;
}

// Commits pending work on the worktree branch, then merges it into the base branch of the main checkout.
async function worktreeMerge(wt, message) {
  const committed = await git(wt.worktree, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=ACMRTUXB', `${wt.base}...HEAD`]);
  assertNoCredentialChanges('merged', committed.split('\0').filter(Boolean));
  const files = await commitCandidates(wt.worktree);
  if (files.length) {
    assertNoCredentialChanges('merged', files.filter((f) => f.worktree !== 'D' && !(f.worktree === ' ' && f.index === 'D')).map((f) => f.path));
    await git(wt.worktree, ['add', '-A']);
    await commit(wt.worktree, message || `DROPs: ${wt.branch}`);
  }
  const mainBranch = await currentBranch(wt.repo);
  if (mainBranch !== wt.base) throw new Error(`The main checkout is on "${mainBranch}", not "${wt.base}". Switch it back to "${wt.base}" first.`);
  const dirty = await status(wt.repo);
  if (dirty.files?.length) throw new Error(`The main checkout has uncommitted changes. Commit or stash them before merging.`);
  try { await git(wt.repo, ['merge', '--no-ff', '-m', `Merge ${wt.branch}`, wt.branch]); } catch (e) {
    await git(wt.repo, ['merge', '--abort']).catch(() => {});
    throw new Error(`Merge conflict between ${wt.branch} and ${wt.base}. Resolve it manually (git merge ${wt.branch}) or ask the agent in the worktree to rebase.`);
  }
  return `Merged ${wt.branch} into ${wt.base}.`;
}

/** Takes linked folders out of a folder that is about to be deleted: git on Windows follows a junction and empties the real one. */
function dropLinks(dir) {
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of list) {
    const at = path.join(dir, e.name);
    if (e.isSymbolicLink()) { try { fs.unlinkSync(at); } catch { fs.rmdirSync(at); } } // one that stays stops the removal
    else if (e.isDirectory() && e.name !== '.git') dropLinks(at);
  }
}

async function worktreeRemove(wt, deleteBranch = true) {
  dropLinks(wt.worktree);
  await git(wt.repo, ['worktree', 'remove', '--force', wt.worktree]);
  if (deleteBranch) await git(wt.repo, ['branch', '-D', wt.branch]).catch(() => {});
  return true;
}

// ---------- working-folder snapshots (for rewinding what shell commands changed) ----------
// A snapshot is a git tree of every non-ignored file in the folder as it is now. It is built with a
// throwaway index (seeded from the real one, so unchanged files are not re-hashed): the user's staging
// area, branches and history are never touched. Unreferenced objects are cleaned up by git's own gc.
const os = require('os');
function gitEnv(root, args, env, { encoding = 'utf8', maxBuffer = 50 * 1024 * 1024, timeout = 30_000, signal = undefined, input = undefined } = {}) {
  return runGit(root, args, { encoding, maxBuffer, timeout, signal, input, env });
}
/** Tree id of the folder's current files, or null when it is not in a git repository (or git fails). */
async function snapshot(root, { signal = undefined } = {}) {
  try {
    const realIndex = path.resolve(root, (await git(root, ['rev-parse', '--git-path', 'index'], { signal })).trim());
    const tmp = path.join(os.tmpdir(), `drops-snap-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try {
      // Git re-reads a file whose time is not older than the index's own time, since such a file may have changed
      // after it was added without its time (kept in seconds) or size showing it. A fresh copy has a newer time,
      // so git trusted the old record and the snapshot kept the old content. The copy keeps the original's time;
      // it is read before copying, so an index replaced meanwhile only makes git check more.
      const indexStat = await fs.promises.stat(realIndex).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (indexStat) {
        await fs.promises.copyFile(realIndex, tmp);
        await fs.promises.utimes(tmp, indexStat.atime, indexStat.mtime);
      }
      const env = { GIT_INDEX_FILE: tmp };
      const { isCredentialFile } = require('./tools');
      const changed = await gitEnv(root, ['ls-files', '--modified', '--deleted', '--others', '--exclude-standard', '-z', '--', '.'], env, { timeout: 60_000, signal });
      const paths = [...new Set(changed.split('\0').filter((file) => file && !isCredentialFile(file)))];
      if (paths.length) {
        await gitEnv(root, ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], env,
          { timeout: 60_000, signal, input: paths.join('\0') + '\0' });
      }
      return (await gitEnv(root, ['write-tree'], env, { signal })).trim() || null;
    } finally { await fs.promises.rm(tmp, { force: true }); }
  } catch { return null; }
}
/** Paths (relative to root) that differ between two snapshots of root. */
async function snapshotDiff(root, a, b) {
  const out = await git(root, ['diff-tree', '-r', '--no-renames', '--relative', '--name-only', '-z', a, b]);
  return out.split('\0').filter(Boolean);
}
const treePath = (rel) => './' + rel.replace(/\\/g, '/');
/** Blob id of rel in a snapshot, or null when the file is not in it. */
async function snapshotBlob(root, tree, rel) {
  try { return (await git(root, ['rev-parse', '--verify', '--quiet', `${tree}:${treePath(rel)}`])).trim() || null; } catch { return null; }
}
/** Blob id the file has now (as git would store it), or null when it does not exist. */
async function currentBlob(root, rel) {
  const safe = resolveInRepo(root, rel);
  if (!fs.existsSync(safe.abs)) return null;
  try { return (await git(root, ['hash-object', '--', safe.rel])).trim(); } catch { return null; }
}
/** Puts rel back as it was in the snapshot (deletes it when it was not there). */
async function restoreFromSnapshot(root, tree, rel) {
  const safe = resolveInRepo(root, rel);
  const blob = await snapshotBlob(root, tree, safe.rel);
  if (!blob) {
    const fresh = resolveInRepo(root, safe.rel);
    try {
      if (fs.existsSync(fresh.abs) && fs.lstatSync(fresh.abs).isSymbolicLink()) fs.unlinkSync(fresh.abs);
      else fs.rmSync(fresh.abs, { force: true });
    } catch { fs.rmSync(fresh.abs, { force: true }); }
    return 'deleted';
  }
  // --filters applies the checkout conversions (line endings, filters), as `git checkout` would.
  const buf = await gitEnv(root, ['cat-file', '--filters', `${tree}:${treePath(safe.rel)}`], {}, { encoding: 'buffer' });
  const fresh = resolveInRepo(root, safe.rel);
  fs.mkdirSync(path.dirname(fresh.abs), { recursive: true });
  const freshWrite = resolveInRepo(root, safe.rel);
  if (fs.existsSync(freshWrite.abs) && fs.lstatSync(freshWrite.abs).isSymbolicLink()) {
    throw new Error(`Refusing to overwrite symlink "${safe.rel}".`);
  }
  fs.writeFileSync(freshWrite.abs, buf);
  return 'restored';
}

module.exports = { git, snapshot, snapshotDiff, snapshotBlob, currentBlob, restoreFromSnapshot, status, fileVersions, diffText, commit, stage, unstage, discard, branches, checkout, log, init, push, defaultBranch, slugifyBranch, prDiffContext, createPullRequest, worktreeAdd, worktreeFork, worktreeMerge, worktreeRemove, withWorktreeLock, repoRoot };
