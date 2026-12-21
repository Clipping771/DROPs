// SSH remote workspace bridge (A3): runs files, shell, git, and tests on a remote machine using the system ssh binary & SSH agent.
const { execFile } = require('child_process');
const path = require('path');

const SAFE_HOST_RE = /^[a-zA-Z0-9._-]+$/;
const SAFE_USER_RE = /^[a-zA-Z0-9._-]+$/;

function shellQuote(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

/** Parses and validates an SSH target ('ssh://user@host:port/remote/path' or object). Keys stay in system ssh-agent. */
function parseSshTarget(input) {
  let host = '', user = '', port = 22, remotePath = '';
  if (typeof input === 'string') {
    const m = input.trim().match(/^ssh:\/\/(?:([^@/\s]+)@)?([^:/\s]+)(?::(\d+))?(\/.*)?$/i);
    if (!m) throw new Error('SSH target must be ssh://[user@]host[:port]/path');
    user = m[1] || '';
    host = m[2] || '';
    port = m[3] ? Number(m[3]) : 22;
    remotePath = m[4] || '/';
  } else if (input && typeof input === 'object') {
    host = String(input.host || '').trim();
    user = String(input.user || '').trim();
    port = input.port ? Number(input.port) : 22;
    remotePath = String(input.remotePath || '/').trim();
  }
  if (!host || host.startsWith('-') || !SAFE_HOST_RE.test(host)) {
    throw new Error(`Invalid SSH host: "${host}"`);
  }
  if (user && (user.startsWith('-') || !SAFE_USER_RE.test(user))) {
    throw new Error(`Invalid SSH user: "${user}"`);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid SSH port: ${port}`);
  }
  if (!remotePath.startsWith('/')) throw new Error('Remote project path must be an absolute POSIX path.');
  const destination = user ? `${user}@${host}` : host;
  return { host, user, port, remotePath: path.posix.normalize(remotePath), destination };
}

function resolveRemotePath(remoteRoot, rel = '.') {
  const normRoot = path.posix.normalize(remoteRoot);
  const cleanRel = String(rel || '.').replace(/\\/g, '/');
  if (path.posix.isAbsolute(cleanRel)) throw new Error('Path must be relative to the remote project root.');
  const joined = path.posix.normalize(path.posix.join(normRoot, cleanRel));
  if (joined !== normRoot && !joined.startsWith(normRoot === '/' ? '/' : normRoot + '/')) {
    throw new Error(`Path escapes remote project root: ${rel}`);
  }
  return joined;
}

function runSshCmd(args, { stdin = undefined, timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    const child = execFile('ssh', args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
    if (stdin !== undefined && child.stdin) {
      child.stdin.write(stdin);
      child.stdin.end();
    }
  });
}

function buildSshArgs(parsed, remoteShellCmd) {
  const args = [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
  ];
  if (parsed.port !== 22) args.push('-p', String(parsed.port));
  args.push('--', parsed.destination, remoteShellCmd);
  return args;
}

async function testConnection(target, opts = {}) {
  const parsed = parseSshTarget(target);
  const execCmd = opts.execCmd || runSshCmd;
  const cmd = `cd ${shellQuote(parsed.remotePath)} && pwd`;
  const res = await execCmd(buildSshArgs(parsed, cmd), { timeoutMs: opts.timeoutMs || 15000 });
  return { ok: res.ok, host: parsed.host, remotePath: parsed.remotePath, stdout: res.stdout.trim(), error: res.ok ? '' : res.stderr.trim() };
}

async function execRemote(target, command, opts = {}) {
  const parsed = parseSshTarget(target);
  const cwd = opts.cwd ? resolveRemotePath(parsed.remotePath, opts.cwd) : parsed.remotePath;
  const execCmd = opts.execCmd || runSshCmd;
  const cmd = `cd ${shellQuote(cwd)} && ${String(command || '')}`;
  return execCmd(buildSshArgs(parsed, cmd), { timeoutMs: opts.timeoutMs || 30000 });
}

async function readRemoteFile(target, relPath, opts = {}) {
  const parsed = parseSshTarget(target);
  const abs = resolveRemotePath(parsed.remotePath, relPath);
  const execCmd = opts.execCmd || runSshCmd;
  const res = await execCmd(buildSshArgs(parsed, `cat -- ${shellQuote(abs)}`), { timeoutMs: opts.timeoutMs || 15000 });
  if (!res.ok) throw new Error(res.stderr.trim() || `Failed to read ${relPath}`);
  return res.stdout;
}

async function writeRemoteFile(target, relPath, content, opts = {}) {
  const parsed = parseSshTarget(target);
  const abs = resolveRemotePath(parsed.remotePath, relPath);
  const dir = path.posix.dirname(abs);
  const execCmd = opts.execCmd || runSshCmd;
  const res = await execCmd(
    buildSshArgs(parsed, `mkdir -p -- ${shellQuote(dir)} && cat > ${shellQuote(abs)}`),
    { stdin: String(content ?? ''), timeoutMs: opts.timeoutMs || 15000 },
  );
  if (!res.ok) throw new Error(res.stderr.trim() || `Failed to write ${relPath}`);
  return { ok: true, path: abs };
}

async function listRemoteDir(target, relPath = '.', opts = {}) {
  const parsed = parseSshTarget(target);
  const abs = resolveRemotePath(parsed.remotePath, relPath);
  const execCmd = opts.execCmd || runSshCmd;
  const res = await execCmd(buildSshArgs(parsed, `ls -1A -- ${shellQuote(abs)}`), { timeoutMs: opts.timeoutMs || 15000 });
  if (!res.ok) throw new Error(res.stderr.trim() || `Failed to list ${relPath}`);
  return res.stdout.split(/\r?\n/).filter(Boolean);
}

async function gitStatusRemote(target, opts = {}) {
  return execRemote(target, 'git status --porcelain=v1 -b', opts);
}

module.exports = {
  parseSshTarget,
  resolveRemotePath,
  buildSshArgs,
  testConnection,
  execRemote,
  readRemoteFile,
  writeRemoteFile,
  listRemoteDir,
  gitStatusRemote,
};
