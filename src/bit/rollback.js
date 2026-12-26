// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { withCapturedStdio } = require('./subprocess');
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

function isGitRepo(rootDir) {
  return fs.existsSync(path.join(rootDir, '.git'));
}

function git(cwd, args) {
  return withCapturedStdio((stdio) => execFileSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER, timeout: 30_000, windowsHide: true, stdio,
  }), ['ignore', 'pipe', 'pipe']).trim();
}

/**
 * Create an isolated git worktree on a bit/ branch.
 * @param {string} rootDir
 * @param {string} branchName
 * @param {string} worktreeDir
 */
function createWorktree(rootDir, branchName, worktreeDir) {
  if (!isGitRepo(rootDir)) throw new Error('Not a git repository');
  fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });
  const baseHead = git(rootDir, ['rev-parse', 'HEAD']);
  git(rootDir, ['worktree', 'add', '-b', branchName, worktreeDir, baseHead]);
  return { baseHead, branchName, worktreeDir };
}

/**
 * Stage the installed dependencies for an unchanged checkout. Copy-on-write is used where the
 * filesystem supports it. Tests can write caches or reinstall without mutating the host install.
 */
async function prepareWorktreeDependencies(rootDir, worktreeDir) {
  const source = path.join(rootDir, 'node_modules');
  const target = path.join(worktreeDir, 'node_modules');
  const targetStat = await fs.promises.lstat(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (targetStat?.isSymbolicLink()) throw new Error('Bit cannot verify with a linked worktree node_modules directory.');
  if (targetStat) throw new Error('Bit cannot reuse an existing worktree node_modules directory. Start with a fresh worktree.');
  if (!fs.existsSync(source)) return;
  const manifests = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
  for (const manifest of manifests) {
    const read = (dir) => fs.promises.readFile(path.join(dir, manifest)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    const [host, checkout] = await Promise.all([read(rootDir), read(worktreeDir)]);
    if (host === null && checkout === null) continue;
    const matches = host && checkout && (host.equals(checkout) ||
      (manifest !== 'bun.lockb' && host.toString('utf8').replace(/\r\n/g, '\n') === checkout.toString('utf8').replace(/\r\n/g, '\n')));
    if (!matches) {
      throw new Error('Installed dependencies do not match the Bit worktree manifests.');
    }
  }
  const installed = await fs.promises.realpath(source);
  const staging = await fs.promises.mkdtemp(path.join(worktreeDir, '.bit-dependencies-'));
  const stagedModules = path.join(staging, 'node_modules');
  try {
    await fs.promises.cp(installed, stagedModules, {
      recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE,
      filter: async (entry) => {
        if (!(await fs.promises.lstat(entry)).isSymbolicLink()) return true;
        const link = await fs.promises.readlink(entry);
        const destination = path.join(target, path.relative(installed, entry));
        const relative = path.relative(worktreeDir, path.resolve(path.dirname(destination), link));
        if (path.isAbsolute(link) || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
          throw new Error(`Bit cannot isolate the dependency link ${path.relative(installed, entry)}.`);
        }
        return true;
      },
    });
    await fs.promises.rename(stagedModules, target);
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true });
  }
}

/**
 * Independently read modified/untracked files inside a worktree.
 * @param {string} worktreeDir
 * @returns {string[]}
 */
function readWorktreeChangedFiles(worktreeDir) {
  const out = withCapturedStdio((stdio) => execFileSync('git', ['status', '--porcelain', '--no-renames', '--untracked-files=all', '-z'], {
    cwd: worktreeDir, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER, timeout: 30_000, windowsHide: true, stdio,
  }), ['ignore', 'pipe', 'pipe']);
  return out.split('\0').filter(Boolean).map((line) => line.slice(3));
}

/**
 * Discard a worktree and optionally delete its temporary branch.
 * @param {string} rootDir
 * @param {string} worktreeDir
 * @param {string|null} [branchName]
 */
function discardWorktree(rootDir, worktreeDir, branchName = null) {
  if (!isGitRepo(rootDir)) return;
  try { git(rootDir, ['worktree', 'remove', '--force', worktreeDir]); } catch {
    try { fs.rmSync(worktreeDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { git(rootDir, ['worktree', 'prune']); } catch { /* ignore */ }
  }
  if (branchName) {
    try { git(rootDir, ['branch', '-D', branchName]); } catch { /* ignore */ }
  }
}

/**
 * Snapshot files before non-git apply and restore byte-for-byte on rollback.
 * @param {string} rootDir
 * @param {string[]} relFiles
 * @param {string} snapDir
 */
function snapshotFiles(rootDir, relFiles, snapDir) {
  fs.mkdirSync(snapDir, { recursive: true });
  const manifest = [];
  for (const rel of relFiles) {
    const abs = path.join(rootDir, rel);
    const existed = fs.existsSync(abs);
    const snapFile = path.join(snapDir, String(manifest.length));
    if (existed) fs.copyFileSync(abs, snapFile);
    manifest.push({ rel, existed, snapFile: existed ? snapFile : null });
  }
  require('./reliability').atomicWriteFile(path.join(snapDir, 'manifest.json'), JSON.stringify(manifest));
  return { snapDir, manifest, autoApplyAvailable: false };
}

function restoreSnapshot(rootDir, snapDir) {
  const manifestPath = path.join(snapDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error('Snapshot manifest missing');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  for (const item of manifest) {
    if (item.existed && (!item.snapFile || !fs.statSync(item.snapFile, { throwIfNoEntry: false })?.isFile())) {
      throw new Error('Checkpoint file missing from rollback snapshot.');
    }
  }
  for (const item of manifest) {
    const abs = path.join(rootDir, item.rel);
    if (item.existed) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.copyFileSync(item.snapFile, abs);
    } else if (!item.existed && fs.existsSync(abs)) {
      fs.rmSync(abs, { force: true });
    }
  }
  return { restored: manifest.length };
}

/**
 * Prepare rollback handle before applying a change.
 * @param {{ rootDir: string, relFiles?: string[], snapDir?: string, branchName?: string }} opts
 */
async function prepareRollback(opts) {
  if (isGitRepo(opts.rootDir)) {
    const head = git(opts.rootDir, ['rev-parse', 'HEAD']);
    return { kind: 'git', head, branchName: opts.branchName || null, ready: true };
  }
  const snap = snapshotFiles(opts.rootDir, opts.relFiles || [], opts.snapDir || path.join(opts.rootDir, '.bit', 'snapshots', String(Date.now())));
  return { kind: 'snapshot', ...snap, ready: true };
}

/**
 * Execute rollback using prepared handle.
 * @param {{ rootDir: string, handle: any, worktreeDir?: string }} opts
 */
async function executeRollback({ rootDir, handle, worktreeDir }) {
  if (!handle) throw new Error('Rollback handle required');
  if (handle.kind === 'git') {
    if (worktreeDir) {
      discardWorktree(rootDir, worktreeDir, handle.branchName);
      if (fs.existsSync(worktreeDir)) throw new Error('Bit could not remove the rollback worktree.');
    }
    if (handle.commitSha) {
      git(rootDir, ['revert', '--no-edit', handle.commitSha]);
    } else if (!worktreeDir) {
      throw new Error('Git rollback requires an owned worktree or a recorded commit.');
    }
    return { rolledBack: true, kind: 'git' };
  }
  restoreSnapshot(rootDir, handle.snapDir);
  return { rolledBack: true, kind: 'snapshot' };
}

/**
 * Chaos recovery: clean up any leftover incomplete worktrees from an interrupted pass.
 * @param {string} rootDir
 * @param {string} worktreesRoot
 * @param {string} [branchPrefix]
 */
function recoverIncompleteWorktrees(rootDir, worktreesRoot, branchPrefix = 'bit/') {
  if (!isGitRepo(rootDir) || !fs.existsSync(worktreesRoot)) return [];
  const owner = fs.realpathSync.native(worktreesRoot);
  const root = fs.realpathSync.native(rootDir);
  const registered = git(rootDir, ['worktree', 'list', '--porcelain', '-z']);
  const recovered = [];
  for (const record of registered.split('\0\0')) {
    const [worktree, ...fields] = record.split('\0');
    if (!worktree.startsWith('worktree ') || fields.some((field) => /^locked(?: |$)/.test(field))) continue;
    const abs = path.normalize(worktree.slice('worktree '.length));
    const name = path.basename(abs);
    const branch = `${branchPrefix}${name}`;
    if (!fields.includes(`branch refs/heads/${branch}`)) continue;
    let real;
    try { real = fs.realpathSync.native(abs); } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      continue;
    }
    // path.relative uses case-insensitive path comparison on Windows. Git and realpath can
    // report different casing and separators for the same registered path.
    const expected = path.join(owner, name);
    if (path.relative(expected, real) !== '' || path.relative(root, real) === '') continue;
    discardWorktree(rootDir, abs, branch);
    if (!fs.existsSync(abs)) recovered.push(name);
  }
  return recovered;
}

/** Whether a repair can start from the last commit: there is one, and nothing in the project differs from it. */
function matchesCommit(rootDir) {
  if (!isGitRepo(rootDir)) return false;
  try {
    git(rootDir, ['rev-parse', '--verify', 'HEAD']);
    return !git(rootDir, ['status', '--porcelain', '--untracked-files=all', '--', '.', ':(exclude).bit']);
  } catch { return false; }
}

const COPY_SKIPS = ['node_modules', '.git', '.bit', '.next', 'coverage', '.venv', 'venv', '__pycache__'];
const COPY_LIMITS = { files: 20_000, bytes: 500 * 1024 * 1024 };
const isSecretFile = (name) => /^\.env(?:\.(?!example$|sample$).+)?$/i.test(name);

/**
 * A copy of the project as it is now, with a Git history of its own: for projects without Git, without a commit, or
 * with changes that are not committed. Neither the project nor its Git is touched. Files that Git ignores, and .env
 * files, stay out, as they do in a worktree.
 * @param {string} rootDir
 * @param {string} copyDir
 */
async function createCopy(rootDir, copyDir) {
  const parent = path.dirname(copyDir);
  await fs.promises.mkdir(parent, { recursive: true });
  // What an interrupted repair left behind: only folders this function made.
  for (const name of await fs.promises.readdir(parent)) {
    if (fs.existsSync(path.join(parent, name, '.git', 'bit-copy'))) await discardCopy(path.join(parent, name));
  }
  if (fs.existsSync(copyDir)) throw new Error('The folder for the copy is already in use.');
  let files = [];
  if (isGitRepo(rootDir)) {
    const tracked = new Set(git(rootDir, ['ls-files', '-z', '--cached']).split('\0'));
    files = [...new Set(git(rootDir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean))]
      .filter((rel) => !rel.split('/').some((part) => COPY_SKIPS.includes(part)) && (!isSecretFile(path.posix.basename(rel)) || tracked.has(rel)));
  } else {
    const walk = async (/** @type {string} */ rel) => {
      for (const entry of await fs.promises.readdir(path.join(rootDir, rel), { withFileTypes: true })) {
        if (COPY_SKIPS.includes(entry.name) || isSecretFile(entry.name)) continue;
        const next = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(next); else if (entry.isFile()) files.push(next);
        if (files.length > COPY_LIMITS.files) return;
      }
    };
    await walk('');
  }
  const tooLarge = () => new Error('This project is too large for Bit to copy.');
  if (files.length > COPY_LIMITS.files) throw tooLarge();
  try {
    await fs.promises.mkdir(path.join(copyDir, '.git'), { recursive: true });
    await fs.promises.writeFile(path.join(copyDir, '.git', 'bit-copy'), '');
    let bytes = 0;
    for (const rel of files) {
      const stat = await fs.promises.lstat(path.join(rootDir, rel)).catch(() => null);
      if (!stat?.isFile()) continue;
      bytes += stat.size;
      if (bytes > COPY_LIMITS.bytes) throw tooLarge();
      await fs.promises.mkdir(path.dirname(path.join(copyDir, rel)), { recursive: true });
      await fs.promises.copyFile(path.join(rootDir, rel), path.join(copyDir, rel), fs.constants.COPYFILE_FICLONE);
    }
    git(copyDir, ['init', '-q']);
    const info = path.join(copyDir, '.git', 'info');
    await fs.promises.mkdir(info, { recursive: true });
    await fs.promises.writeFile(path.join(info, 'attributes'), '* -text -ident -filter -working-tree-encoding\n'); // every byte stays as it is
    await fs.promises.writeFile(path.join(info, 'exclude'), COPY_SKIPS.map((name) => `${name}\n`).join(''));
    for (const [key, value] of [['core.autocrlf', 'false'], ['core.longpaths', 'true'], ['core.hooksPath', '.git/no-hooks'], ['commit.gpgSign', 'false'], ['user.name', 'Bit'], ['user.email', 'bit@localhost']]) git(copyDir, ['config', key, value]);
    git(copyDir, ['add', '-A']);
    git(copyDir, ['commit', '-q', '--no-verify', '--allow-empty', '-m', 'The project as Bit found it']);
    return { baseHead: git(copyDir, ['rev-parse', 'HEAD']) };
  } catch (error) { await discardCopy(copyDir); throw error; }
}
const discardCopy = (/** @type {string} */ copyDir) => fs.promises.rm(copyDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

/** What the changed files were in the copy, and what they are now, byte for byte. Null: there is no such file. */
function readCopyChange(copyDir, files) {
  const read = (/** @type {string} */ spec) => {
    try { git(copyDir, ['cat-file', '-e', spec]); } catch { return null; }
    return withCapturedStdio((stdio) => execFileSync('git', ['cat-file', 'blob', spec], { cwd: copyDir, maxBuffer: GIT_MAX_BUFFER, windowsHide: true, stdio }), ['ignore', 'pipe', 'pipe']);
  };
  return files.map((file) => ({ file, before: read(`HEAD:${file}`), after: read(`:${file}`) }));
}

/** Puts a change that was tested in a copy in the project. All of it goes in, or nothing. */
function applyCopyChange(rootDir, change) {
  const root = fs.realpathSync.native(rootDir);
  const targets = change.map(({ file, before, after }) => {
    const abs = path.join(root, file);
    let real = path.dirname(abs);
    while (!fs.existsSync(real)) real = path.dirname(real);
    const inside = path.relative(root, fs.realpathSync.native(real));
    if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) throw new Error('The fix would change a file outside the project.');
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error('The files changed during verification. Bit left the project as it is.');
    const now = stat ? fs.readFileSync(abs) : null;
    if (before === null ? now !== null : !now?.equals(before)) throw new Error('The files changed during verification. Bit left the project as it is.');
    return { abs, before, after };
  });
  const put = (/** @type {string} */ abs, /** @type {Buffer | null} */ content) => {
    if (content === null) { fs.rmSync(abs, { force: true }); return; }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  /** @type {typeof targets} */
  const done = [];
  try { for (const target of targets) { done.push(target); put(target.abs, target.after); } }
  catch (error) { for (const target of done) put(target.abs, target.before); throw error; }
}

function templatePatch(worktree) {
  return withCapturedStdio((stdio) => execFileSync('git', ['diff', '--binary', '--no-ext-diff', '--no-textconv', 'HEAD', '--'], {
    cwd: worktree, maxBuffer: GIT_MAX_BUFFER, windowsHide: true, stdio,
  }), ['ignore', 'pipe', 'pipe']);
}

function stagedCandidateUnchanged(worktree, { baseHead, tree, files }) {
  return git(worktree, ['rev-parse', 'HEAD']) === baseHead
    && git(worktree, ['write-tree']) === tree
    && !git(worktree, ['diff', '--name-only', '--no-ext-diff', '--no-textconv', '-z', '--'])
    && JSON.stringify(readWorktreeChangedFiles(worktree).sort()) === JSON.stringify([...files].sort());
}

function applyTemplatePatch(rootDir, { baseCommit, files, patch }) {
  if (!patch.length || git(rootDir, ['rev-parse', 'HEAD']) !== baseCommit
      || git(rootDir, ['--literal-pathspecs', 'status', '--porcelain', '--untracked-files=all', '--', ...files])) {
    throw new Error('The target revision or files changed during verification. Bit left the checkout intact.');
  }
  withCapturedStdio((stdio) => execFileSync('git', ['apply', '--whitespace=nowarn', '-'], {
    cwd: rootDir, input: patch, timeout: 30_000, windowsHide: true, stdio,
  }));
}

module.exports = { matchesCommit, createCopy, discardCopy, readCopyChange, applyCopyChange, prepareWorktreeDependencies, stagedCandidateUnchanged,
  isGitRepo,
  git,
  createWorktree,
  readWorktreeChangedFiles,
  discardWorktree,
  snapshotFiles,
  restoreSnapshot,
  prepareRollback,
  executeRollback,
  recoverIncompleteWorktrees,
  templatePatch,
  applyTemplatePatch,
};
