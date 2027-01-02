// @ts-check
// Shell execution for every platform, an optional Docker sandbox, and command/secret security.
const fs = require('fs');
const os = require('node:os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');
const { scrubEnv, withCapturedStdio } = require('../bit/subprocess');
/** For DROPs' own look at Python files: what Python compiles goes to the temp folder, not into the project. */
const PY_ASIDE = { PYTHONPYCACHEPREFIX: require('path').join(require('os').tmpdir(), 'drops-pycache') };

const IS_WIN = process.platform === 'win32';
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '');

// ---------- host shell ----------
let hostShell = null;
function detectHostShell() {
  if (hostShell) return hostShell;
  if (IS_WIN) {
    const pwsh = (process.env.ProgramFiles || 'C:\\Program Files') + '\\PowerShell\\7\\pwsh.exe';
    hostShell = { kind: 'powershell', file: fs.existsSync(pwsh) ? pwsh : 'powershell.exe', label: fs.existsSync(pwsh) ? 'PowerShell 7' : 'Windows PowerShell 5.1' };
  } else {
    const sh = process.env.SHELL && /bash|zsh/.test(process.env.SHELL) ? process.env.SHELL : (fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh');
    hostShell = { kind: 'bash', file: sh, label: path.basename(sh) };
  }
  return hostShell;
}
function normalizePowerShell51Chaining(cmd) {
  const s = String(cmd || '');
  if (!s.includes('&&')) return s;
  const parts = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < s.length) { cur += ch + s[++i]; continue; }
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === '&' && s[i + 1] === '&') {
      parts.push(cur.trim());
      cur = '';
      i++;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  if (parts.length <= 1) return s;
  let out = parts[parts.length - 1];
  for (let i = parts.length - 2; i >= 0; i--) {
    out = `${parts[i]}; if ($?) { ${out} }`;
  }
  return out;
}

// Text goes out as UTF-8. Without the last part Windows PowerShell writes "command > file" as UTF-16, and a source file
// made that way ("git show HEAD:a.js > a.js") cannot be run or read any more.
const PS_PRELUDE = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; $PSDefaultParameterValues['Out-File:Encoding']='utf8'";

/** "grep", "head" and "touch" come with Git for Windows but stand on nobody's path. Last on it, they replace nothing. */
let gitTools;
function withGitTools(env) {
  if (!IS_WIN) return env;
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'Path', dirs = String(env[key] || '').split(';').filter(Boolean);
  if (gitTools === undefined) {
    const git = dirs.find((dir) => /[\\/]git[\\/](?:cmd|bin)[\\/]?$/i.test(dir) && fs.existsSync(path.join(dir, 'git.exe')));
    const tools = git && path.join(git, '..', 'usr', 'bin');
    gitTools = tools && fs.existsSync(path.join(tools, 'grep.exe')) ? tools : '';
  }
  return gitTools && !dirs.some((dir) => path.resolve(dir).toLowerCase() === gitTools.toLowerCase()) ? { ...env, [key]: [...dirs, gitTools].join(';') } : env;
}

function hostArgs(cmd) {
  const s = detectHostShell();
  if (s.kind === 'powershell') {
    const old = s.label === 'Windows PowerShell 5.1', plain = require('./powershell-line').forPowerShell(cmd, { chains: !old });
    const normalized = old ? normalizePowerShell51Chaining(plain) : plain;
    return [s.file, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `${PS_PRELUDE}; ${normalized}`]];
  }
  return [s.file, ['-lc', cmd]];
}

// ---------- Docker sandbox ----------
const SANDBOX_PORTS = [3000, 3001, 4173, 4321, 5000, 5173, 8000, 8080];
function sandboxLimitArgs() {
  const env = require('./brand').env;
  return ['--memory', env('SANDBOX_MEMORY') || '4g', '--cpus', env('SANDBOX_CPUS') || '2', '--pids-limit', env('SANDBOX_PIDS') || '1024'];
}
const activeSandboxes = new Set();

// One long-lived container per project; the project folder is mounted at /workspace.
function docker(args, timeout = 120000) {
  return new Promise((resolve) => {
    execFile('docker', args, { windowsHide: true, timeout, maxBuffer: 20 * 1024 * 1024, env: scrubEnv() }, (err, stdout, stderr) => resolve({ ok: !err, out: (stdout || '') + (stderr || ''), err }));
  });
}
class Sandbox {
  constructor(root, { image = 'node:22-bookworm', network = false } = {}) {
    if (!require('./mcp-sandbox').validSandboxImage(image)) {
      throw new Error(`Invalid sandbox image "${image}".`);
    }
    this.root = root; this.image = image; this.network = network;
    this.name = 'drops-' + crypto.createHash('sha1').update(`${root.toLowerCase()}:${image}`).digest('hex').slice(0, 10) + '-' + crypto.randomBytes(3).toString('hex');
    this.ready = null;
  }
  ensure() {
    if (this.ready) return this.ready;
    activeSandboxes.add(this);
    this.ready = (async () => {
      const v = await docker(['version', '--format', '{{.Server.Version}}'], 15000);
      if (!v.ok) throw new Error('Docker sandbox is enabled but Docker is not running. Start Docker Desktop, or turn the sandbox off in Settings.');
      const st = await docker(['inspect', '-f', '{{.State.Running}}', this.name], 15000);
      const seedGolden = () => docker(['exec', this.name, 'bash', '-c',
        'if [ -d /golden/node_modules ] && [ ! -d /workspace/node_modules/.bin ]; then cp -a /golden/node_modules/. /workspace/node_modules/; fi'], 60000);
      // A container from before ports were published cannot get them later: recreate it (the project
      // folder is a mount, so nothing in it is lost).
      // Containers from before ports and resource limits existed cannot get them later: recreate them.
      const labels = (await docker(['inspect', '-f', '{{index .Config.Labels "drops.ports"}}/{{index .Config.Labels "drops.limits"}}', this.name], 15000)).out.trim();
      const hasPorts = (!this.network || labels.startsWith('1/')) && labels.endsWith('/1');
      if (st.ok && !hasPorts) { await docker(['rm', '-f', this.name], 60000); }
      else if (st.ok && st.out.trim() === 'true') { await seedGolden(); await this.readPorts(); return true; }
      else if (st.ok) { const s = await docker(['start', this.name]); if (s.ok) { await seedGolden(); await this.readPorts(); return true; } await docker(['rm', '-f', this.name]); }
      const args = ['run', '-d', '--name', this.name, '-v', `${this.root}:/workspace`, '-w', '/workspace', '--label', 'drops.sandbox=1',
        // Resource limits + kernel hardening so runaway/hostile code cannot escalate privileges.
        '--label', 'drops.limits=1', '--cap-drop=ALL', '--security-opt=no-new-privileges', ...sandboxLimitArgs()];
      if (fs.existsSync(path.join(this.root, 'package.json')) && !fs.existsSync(path.join(this.root, 'node_modules'))) args.push('-v', '/workspace/node_modules', '-v', '/workspace/.next');
      if (!this.network) args.push('--network', 'none');
      // Common dev-server ports, published on random free ports of this machine (localhost only), so
      // the agent's browser can open an app that runs inside the sandbox.
      else { args.push('--label', 'drops.ports=1'); for (const p of SANDBOX_PORTS) args.push('-p', `127.0.0.1::${p}`); }
      args.push(this.image, 'sleep', 'infinity');
      const r = await docker(args, 600000);
      if (!r.ok) { this.ready = null; throw new Error(`Could not start the sandbox container (${this.image}): ${r.out.trim().slice(0, 400)}`); }
      await seedGolden();
      await this.readPorts();
      return true;
    })();
    this.ready.catch(() => { this.ready = null; activeSandboxes.delete(this); });
    return this.ready;
  }
  /** Reads which machine port each published sandbox port landed on. */
  async readPorts() {
    this.ports = {};
    if (!this.network) return;
    const r = await docker(['port', this.name], 15000);
    for (const m of r.out.matchAll(/^(\d+)\/tcp -> (?:127\.0\.0\.1|0\.0\.0\.0|\[::\]):(\d+)/gm)) this.ports[m[1]] = Number(m[2]);
  }
  /** Rewrites localhost:<sandbox port> to the port published on this machine (other URLs unchanged). */
  mapUrl(url) {
    try {
      const u = new URL(url);
      const port = u.port || (u.protocol === 'https:' ? '443' : '80');
      if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i.test(u.hostname) && this.ports?.[port]) { u.hostname = '127.0.0.1'; u.port = String(this.ports[port]); return u.toString(); }
    } catch { /* not a URL */ }
    return url;
  }
  args(cmd, cwd = this.root) {
    const rel = path.relative(fs.realpathSync(this.root), fs.realpathSync(cwd));
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('Sandbox working directory is outside the project.');
    const workdir = path.posix.join('/workspace', ...rel.split(path.sep));
    return ['docker', ['exec', '-i', '-w', workdir, this.name, 'bash', '-lc', cmd]];
  }
  async destroy() {
    try { await docker(['rm', '-f', this.name], 30000); }
    finally { this.ready = null; activeSandboxes.delete(this); }
  }
}

async function destroyAllSandboxes() {
  const list = [...activeSandboxes];
  activeSandboxes.clear();
  await Promise.allSettled(list.map((s) => s.destroy()));
}

// ---------- spawning ----------
/**
 * Starts `cmd` in the Docker sandbox, the OS sandbox (os-sandbox.js), or directly on the host.
 * @param {string} cmd
 * @param {{ cwd?: string, sandbox?: any, hostSandbox?: any, env?: Record<string, string> }} opts
 */
async function spawnShell(cmd, { cwd, sandbox = undefined, hostSandbox = undefined, env = {} }) {
  let file, args, extraEnv = {};
  if (sandbox) { await sandbox.ensure();[file, args] = sandbox.args(cmd, cwd); }
  else if (hostSandbox) { await hostSandbox.ensure();[file, args, extraEnv] = hostSandbox.wrap(cmd, cwd); }
  else[file, args] = hostArgs(cmd);
  return withCapturedStdio((stdio) => spawn(file, args, {
    cwd, stdio, windowsHide: true, detached: !IS_WIN,
    env: (sandbox || hostSandbox ? (x) => x : withGitTools)(scrubEnv({ NO_COLOR: '1', FORCE_COLOR: '0', GIT_PAGER: 'cat', PAGER: 'cat', ...env, ...extraEnv })),
  }));
}
function listPosixDescendants(rootPid) {
  try {
    const out = execFileSync('ps', ['-eo', 'pid=,ppid=,pgid='], {
      encoding: 'utf8',
      timeout: 2000,
    });
    const childrenByParent = new Map();
    const pgidByPid = new Map();
    for (const line of out.split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
      if (!m) continue;
      const pid = Number(m[1]), ppid = Number(m[2]), pgid = Number(m[3]);
      pgidByPid.set(pid, pgid);
      if (!childrenByParent.has(ppid)) childrenByParent.set(ppid, []);
      childrenByParent.get(ppid).push(pid);
    }
    const descendants = [];
    const pgids = new Set();
    const queue = [rootPid];
    const seen = new Set([rootPid]);
    while (queue.length) {
      const cur = queue.shift();
      for (const k of (childrenByParent.get(cur) || [])) {
        if (seen.has(k) || k <= 1 || k === process.pid) continue;
        seen.add(k);
        descendants.push(k);
        const g = pgidByPid.get(k);
        if (g && g > 1 && g !== process.pid) pgids.add(g);
        queue.push(k);
      }
    }
    return { descendants, pgids };
  } catch {
    return { descendants: [], pgids: new Set() };
  }
}

function killPosixTree(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 1 || pid === process.pid) return;
  const { descendants, pgids } = listPosixDescendants(pid);
  for (const d of descendants.reverse()) {
    try { process.kill(d, 'SIGKILL'); } catch { /* already exited */ }
  }
  for (const g of pgids) {
    try { process.kill(-g, 'SIGKILL'); } catch { /* already exited */ }
  }
  try { process.kill(-pid, 'SIGKILL'); } catch { /* already exited */ }
  try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
}

// Ends a tree on Windows. taskkill lists the tree once and ends it half a second later; a process born in between (npm,
// when a command is stopped right after it starts) lost its parent and ran on unseen. Here every process is suspended
// as soon as it is listed, so it can start nothing more, until a new list shows nothing new. Then all of them end.
// A child is younger than its parent: that keeps a process ID that Windows has used before from pointing at somebody
// else's program.
const END_TREE = String.raw`
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class DropsTree {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Entry { public int size, usage, pid; public IntPtr heap; public int module, threads, parent, priority, flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string exe; }
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(int flags, int pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr list, ref Entry e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr list, ref Entry e);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr p, out long born, out long ended, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr p, int code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr p);
  class Found { public long Born; public IntPtr Handle; }
  static Found Open(int pid) {
    IntPtr h = OpenProcess(0x1801, false, pid); long born, ended, kernel, user; // suspend, end, read the times
    if (h == IntPtr.Zero) return null;
    if (!GetProcessTimes(h, out born, out ended, out kernel, out user) || ended != 0) { CloseHandle(h); return null; }
    return new Found { Born = born, Handle = h };
  }
  // Returns an object: Windows PowerShell 5.1 fails on an int here ("not compatible with the result type 'System.Object'").
  public static object End(int root, int self) {
    var tree = new Dictionary<int, Found>();
    // The first process may be gone already: then only what was born about now can be its child.
    tree[root] = Open(root) ?? new Found { Born = DateTime.UtcNow.AddSeconds(-5).ToFileTimeUtc() };
    if (tree[root].Handle != IntPtr.Zero) NtSuspendProcess(tree[root].Handle);
    for (bool grew = true; grew;) {
      grew = false;
      var e = new Entry(); e.size = Marshal.SizeOf(typeof(Entry));
      IntPtr list = CreateToolhelp32Snapshot(2, 0);
      for (bool more = Process32FirstW(list, ref e); more; more = Process32NextW(list, ref e)) {
        if (tree.ContainsKey(e.pid) || !tree.ContainsKey(e.parent) || e.pid == self || e.pid <= 4) continue;
        Found child = Open(e.pid);
        if (child == null) continue;
        if (child.Born < tree[e.parent].Born) { CloseHandle(child.Handle); continue; }
        NtSuspendProcess(child.Handle); tree[e.pid] = child; grew = true;
      }
      CloseHandle(list);
    }
    int failed = 0;
    foreach (Found f in tree.Values) if (f.Handle != IntPtr.Zero) { if (!TerminateProcess(f.Handle, 1)) failed++; CloseHandle(f.Handle); }
    return failed;
  }
}`;

const activeKills = new Set();
/** Resolves when every stop under way is done. Windows ends the helper together with DROPs, so quitting waits for it. */
async function killsSettled() {
  while (activeKills.size) await Promise.allSettled([...activeKills]);
}

function killWindowsTree(pid, onFail) {
  const script = `$ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition @'\n${END_TREE}\n'@\n$left = [DropsTree]::End(${Number(pid)}, $PID)\nexit [int]$left`;
  // On a PC that a runaway program keeps busy, a stop at normal priority took half a minute.
  const hurry = (helper) => { try { os.setPriority(helper.pid, os.constants.priority.PRIORITY_HIGH); } catch { /* already gone */ } };
  const work = new Promise((resolve) => {
    hurry(execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 60000 }, (failed) => {
      if (!failed) { resolve(undefined); return; }
      hurry(execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, (err) => { if (err) onFail(); resolve(undefined); }));
    }));
  }).finally(() => activeKills.delete(work));
  activeKills.add(work);
}

// Ends a process and everything it started. On Windows the children are found through the parent, so a caller
// must not also kill the parent: it would be gone first, and its children (npm test, a dev server) would run on.
function killTree(child) {
  const pid = typeof child === 'number' ? child : child?.pid;
  if (!pid) return;
  const killParent = () => { try { child?.kill?.('SIGKILL'); } catch { /* gone */ } };
  try {
    if (!IS_WIN) { killPosixTree(pid); return; }
    killWindowsTree(pid, killParent);
  } catch { killParent(); }
}

const projectLocks = new Map();
async function withProjectLock(cwd, fn) {
  if (!cwd) return fn();
  let key;
  try { key = require('fs').realpathSync(cwd); } catch { key = require('path').resolve(String(cwd)); }
  const prev = projectLocks.get(key) || Promise.resolve();
  let release;
  const next = new Promise((r) => { release = r; });
  projectLocks.set(key, next);
  try {
    await prev.catch(() => {});
    return await fn();
  } finally {
    release();
    if (projectLocks.get(key) === next) projectLocks.delete(key);
  }
}

// Runs a command to completion with timeout/abort, streaming output.
async function run(cmd, { cwd, sandbox = undefined, hostSandbox = undefined, signal = undefined, timeoutMs = 120000, onChunk = undefined, env = undefined }) {
  return withProjectLock(cwd, async () => {
  if (signal?.aborted) return { code: -1, output: '', killed: 'aborted' };
  let child;
  try { child = await spawnShell(cmd, { cwd, sandbox, hostSandbox: sandbox ? undefined : hostSandbox, env }); } catch (e) { return { code: -1, output: e.message, killed: null }; }
  return new Promise((resolve) => {
    let output = '', killed = null, settled = false, abortTimer = null;
    // A letter such as "ব" is three bytes long and may arrive in two pieces.
    const reader = () => { const text = new (require('string_decoder').StringDecoder)('utf8'); return (d) => add(text.write(d)); };
    const add = (s) => { if (!s) return; output += s; if (output.length > 2_000_000) output = output.slice(-1_000_000); onChunk?.(stripAnsi(s)); };
    child.stdout.on('data', reader());
    child.stderr.on('data', reader());
    child.stdin.end();
    const done = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(abortTimer);
      signal?.removeEventListener('abort', onAbort);
      if (code !== 0 && hostSandbox && !sandbox) output += hostSandbox.explain?.(output) || '';
      resolve({ code, output, killed });
    };
    const timer = setTimeout(() => { killed = 'timeout'; killTree(child); }, timeoutMs);
    const onAbort = () => {
      killed = 'aborted';
      killTree(child);
      // 'close' comes as soon as the tree is gone: about a second on Windows, more on a busy PC. Do not wait forever for it.
      abortTimer = setTimeout(() => done(-1), IS_WIN ? 6000 : 250);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('close', (code) => done(code ?? -1));
    child.on('error', (e) => { output += String(e); done(-1); });
    if (signal?.aborted) onAbort();
  });
  });
}

// ---------- security ----------
// Commands that require review or are blocked by the permission profile.
const DANGEROUS = [
  // destructive file operations
  /\brm(?:\.exe|\.com)?\b[^\r\n;|&]*?(?:\s--recursive\b|\s-[a-z]*r[a-z]*\b)/i, /\bfind\b[^\r\n;|&]*\s-(?:delete|execdir)\b/i, /\b(Remove-Item|ri|rmdir|rd)(\.exe|\.com)?\b[^\n]*-r(e(c(u(r(s(e)?)?)?)?)?)?\b/i, /\b(del|erase)(\.exe|\.com)?\s+[^\n]*\/[sq]\b/i, /\b(rd|rmdir)(\.exe|\.com)?\s+\/s\b/i,
  // the same for many files at once, without a recursive flag on the deleting command itself
  /\bfind\b[^\r\n;|&]*\s-exec(?:dir)?\s+(?:\S*\/)?(?:rm|unlink|shred)\b/i, /\|\s*xargs\b[^\r\n;|&]*\s(?:\S*\/)?(?:rm|unlink|shred)\b/i, /^\s*xargs\b[^\r\n;|&]*\srm\b/i,
  /\b(?:Get-ChildItem|gci|dir|ls)\b[^\r\n;|]*\s(?:-r(?:ec\w*)?|\/s)\b[^\r\n;]*\|\s*(?:Remove-Item|ri|rm|del|erase)\b/i,
  /\bRemove-Item(\.exe|\.com)?\b[^\n]*\s[A-Za-z]:\\?\s*($|[;|])/i, /\bformat(\.com|\.exe)?\s+[a-z]:/i, /\bdiskpart(\.exe)?\b/i, /\bcipher\s+\/w/i, /\bmkfs(\.\w+)?\b/i, /\bdd\s+if=/i, /\bshred\b/i,
  // system state
  /\b(Stop-Computer|Restart-Computer|shutdown|reboot|halt)\b(?!\.(?:md|txt|js|ts|jsx|tsx|json|html|css|log)\b)/i, /\bSet-ExecutionPolicy\b/i, /\breg(\.exe)?\s+(delete|add|import)\b/i, /\b(Set|New|Remove)-ItemProperty\b[^\n]*HK(LM|CU)/i,
  /\bbcdedit\b/i, /\bvssadmin\b[^\n]*delete/i, /\bwmic\b[^\n]*delete/i, /\bnetsh\b[^\n]*(set|add|delete)/i, /\b(sc|sc\.exe)\s+(delete|config)\b/i, /\bschtasks\b[^\n]*\/create/i,
  /\b(chmod|chown)\s+-R\s+[^\n]*\s\/(\s|$)/i, /\bsudo\b/i, /\b(Add-MpPreference|Set-MpPreference)\b/i, /\bDisable-WindowsOptionalFeature\b/i,
  // remote code execution / exfiltration
  /\b(Invoke-Expression|iex)\b/i, /\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n]*\|\s*(sh|bash|iex|pwsh|powershell|python)\b/i,
  /\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|nc|ncat)\b[^\n]*(\$env:|\$\{?[A-Z_]*(KEY|TOKEN|SECRET|PASSWORD)|\.env\b|id_rsa|\.ssh|credentials)/i,
  /\b(?:curl|wget)\b[^\r\n;|&]*?(?:@-|--upload-file[=\s]+-)(?=$|\s)/i,
  /\b(?:python[\d.]*|py)(?:\.exe)?\b[^\r\n]*?\s-c\b[^\r\n]*?\b(?:subprocess\.|os\.(?:system|popen|exec\w*|spawn\w*))/i,
  // irreversible project / infra operations
  /\bgit\s+push\b[^\n]*(--force|-f\b|--mirror|--delete|:\S)/i, /\bgit\s+reset\s+--hard\b/i, /\bgit\s+clean\s+-\w*f/i, /\bgit\s+branch\s+-D\b/i, /\bgit\s+(filter-branch|filter-repo)\b/i, /\bgit\s+checkout\s+(?:--\s+)?\.(?=$|[\s;&|])/i, /\bgit\s+restore\s+(?!--staged\s+\S+\s*$)(?:[^\n;&|]*\s)?\.(?=$|[\s;&|])/i, /\bgit\s+stash\s+(?:drop|clear)\b/i,
  /\b(npm|pnpm|yarn)\s+publish\b/i, /\bcargo\s+publish\b/i, /\btwine\s+upload\b/i, /\bdotnet\s+nuget\s+push\b/i,
  /\bdocker\s+(system|volume|image)\s+prune\b/i, /\bdocker\s+rm\s+-f\b/i, /\bkubectl\s+delete\b/i, /\bterraform\s+(destroy|apply)\b/i, /\bhelm\s+(uninstall|delete)\b/i,
  /\b(drop|truncate)\s+(table|database|schema)\b/i, /\bdelete\s+from\s+["'`\[]?[\w.]+["'`\]]?\s*(;|["'`]\s*(?:$|[\s;|&)])|$)/i,
  /\bprisma\s+(?:migrate\s+reset\b|db\s+push\b[^\r\n;|&]*--force-reset\b)/i, /\b(?:artisan\s+(?:migrate:(?:fresh|reset|refresh)|db:wipe)|(?:rails|rake)\s+db:(?:drop|reset))\b/i, /\bmanage\.py\s+flush\b/i,
  // The -e of a node command that PowerShell is given to run is no encoded command.
  /\b(powershell|pwsh)(\.exe)?\b[\s\S]*?(?:^|(?<!["';|&(\n]\s*(?:node|deno|bun)(?:\.exe)?)[\s/'"])-(?:e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)\b[\s=:]*['"]?[A-Za-z0-9+/=]{4,}/i,
  /\bbase64\b[^\n]*(-d|-D|--decode)\b[^\n]*\|\s*(sh|bash|zsh|dash|pwsh|powershell|python[\d.]*|node|perl|ruby)\b/i,
  /\[(?:System\.)?Convert\]::FromBase64String\s*\(/i,
  /\[scriptblock\]::Create\s*\(/i,
  /\beval\s+["']?\$\(/i,
  /\bStart-Process\b[^\n]*-Verb\s+RunAs/i,
  /\.git[\\/]hooks[\\/]/i,
  // Inline code that deletes files or trees (node -e, python -c, perl/ruby -e) has no shell verb to see.
  /\b(node|deno|bun)(\.exe)?\b[\s\S]*?\s(-e|-p|--eval|--print)\b[\s\S]*?\b(rmSync|rmdirSync|unlinkSync|rm|rmdir|unlink|renameSync|truncateSync)\s*\(/i,
  /\bpy(thon[\d.]*)?(\.exe)?\b[\s\S]*?\s-c\b[\s\S]*?(shutil\.rmtree|os\.(remove|unlink|rmdir|removedirs|rename|replace)\b|\.unlink\(|\.rmdir\(|send2trash)/i,
  /\b(perl|ruby)\b[\s\S]*?\s-e\b[\s\S]*?\b(unlink|rmtree|rm_rf|rm_r)\b/i,
  // .NET / PowerShell object deletion, dot-sourcing / dynamic call-operator invocation, and Invoke-Command
  /\[(?:System\.)?IO\.(?:Directory|File)\]::Delete\s*\(/i,
  /\.\s*Delete\s*\(\s*(?:true|\$true)?\s*\)/i,
  /(?:^|[;|&(\s])[&.]\s*(?:\$\w+|\()/i,
  /\b(?:Invoke-Command|icm)\b/i,
  // Download-then-execute across command chains, privileged docker mounts, or recursive chmod outside project
  /\b(?:curl|wget)\b[^\n]*(?:;|&&|\|\|)[^\n]*\b(?:sh|bash|zsh|pwsh|powershell|node|python3?)\b/i,
  /\bdocker\s+run\b[^\n]*(?:--privileged\b|-v\s+\/:)/i,
];
const WRITE_VERB = /(\bRemove-Item\b|\brm\b|\bdel\b|\berase\b|\brd\b|\brmdir\b|\bMove-Item\b|\bmv\b|\bmove\b|\bCopy-Item\b|\bcp\b|\bcopy\b|\bSet-Content\b|\bsc\b|\bAdd-Content\b|\bac\b|\bOut-File\b|\bNew-Item\b|\bni\b|\bRename-Item\b|\btee\b|\bchmod\b|\bdd\b[^\n]*\bof=|\b(?:curl|wget)\b[^\n]*(?:-o|-O|--output)(?=[\s=."'/\\~]|[A-Za-z]:[\\/])|\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n]*\s-OutFile\b|>)/i;

// `node -e "keys.filter(k=>/port/i.test(k))"`: "=>/port/" is an arrow and a pattern, not output sent to the file /port/.
// Only inside the quoted code of an inline script, where the shell itself cannot redirect; paths in that code stay.
// The same for a comparison: `if (Math.abs(a-b)>1e-9) throw new Error(c+'/'+f)` writes nothing. Code that can start another
// shell, or a "$(...)" that PowerShell itself runs, keeps its ">".
const INLINE_JS = /(\b(?:node|deno|bun)(?:\.exe)?\s+(?:--[\w-]+(?:=[\w-]+)?\s+)*(?:-e|-p|-pe|--eval|--print)\s+|\b(?:python[\d.]*|py)(?:\.exe)?\s+-c\s+)("[^"]*"|'[^']*')/gi;
const STARTS_SHELL = /child_process|\bexec|\bspawn|\bsystem\b|subprocess|popen|\$\(|`|import\s*\(\s*[^'"\s]|\brequire\s*\(\s*[^'"\s]|fromCharCode|\beval\b|\bconstructor\b|\\[xu]/i;
// "2>&1" joins two outputs and "2>/dev/null" drops one: neither writes a file. Where nothing else in the line writes, an
// address such as '/carts' inside plain inline code is no folder. The rest of the line, such as a "cd" elsewhere, stays checked.
const NO_FILE = /(?<![\w>&])[12*]?>(?:&[12](?![\w.:/\\-])|\s*(?:\/dev\/null|\$null|nul)(?=$|[\s;|&)"']))/gi;
const withoutJsPatterns = (cmd) => cmd.replace(INLINE_JS, (_all, run, code) => {
  const plain = code.replace(/=>\s*!?\/(?:\\.|[^/\\\r\n"'])+\/[a-z]*\.(?:test|exec)\(/gi, '=> matches(');
  return run + (STARTS_SHELL.test(plain) ? plain : plain.replace(/>/g, ' '));
});

// Every part of the line is a command that only reads, and nothing in it can start something else: no block, no "$(...)".
const LOOKS = /^(?:(?:Get-ChildItem|gci|dir|ls|Get-Item|Test-Path|Resolve-Path|Select-Object|Sort-Object|Measure-Object|Select-String|Get-Content|gc|cat|type|echo|Write-Output|Write-Host|Format-Table|Format-List|where\.exe)(?=\s|$)|(?:ForEach-Object|%)\s+(?:Full)?Name$|[\w.-]+\s+--version$)/i;
const onlyLooks = (cmd) => !/[{}()`&<>]/.test(cmd) && cmd.split(/[;|\r\n]+/).map((part) => part.trim()).filter(Boolean).every((part) => LOOKS.test(part));

// The same with quotes, a name for a folder, and a filter such as { $_.Name -match '\.exe$' }. Every stage has to be on this list,
// and nothing may be left that runs or writes: no "(", no "$(...)", no ">", no method, no block but a plain comparison.
const READS = /^(?:"+|\$\w+\s*=\s*"+|(?:Get-(?:ChildItem|Item|ItemProperty|ItemPropertyValue|Content|Process|Service|CimInstance|ScheduledTask|ScheduledTaskInfo|NetTCPConnection|FileHash|AuthenticodeSignature|Acl|Date)|gci|dir|ls|gc|cat|type|Test-Path|Resolve-Path|Select-Object|Select-String|Sort-Object|Measure-Object|Group-Object|Where-Object|Format-(?:Table|List)|Write-(?:Output|Host)|echo|where\.exe|sc\.exe\s+(?:query|queryex|qc|qdescription)|schtasks(?:\.exe)?\s+\/query)(?=\s|$).*)$/i;
function onlyReads(command) {
  const cmd = String(command || '').replace(NO_FILE, ' ');
  if (/[`\u2018-\u201f]|--%/.test(cmd)) return false; // quotes of another kind end a text for PowerShell
  const bare = cmd.replace(/'[^'\r\n]*'|"([^"\r\n]*)"/g, (all, text) => (text && text.includes('$(') ? '(' : '"'))
    .replace(/\{\s*\$_(?:\.\w+)*(?:\s+-\w+|\s+(?:"|\d+|\$(?:_(?:\.\w+)*|true|false|null))(?=\s))*\s*\}/gi, ' ');
  return !/[{}()&<>@#%']/.test(bare) && bare.split(/[;|\r\n]+/).map((part) => part.trim()).filter(Boolean).every((part) => READS.test(part));
}

// A write-type command that names an absolute path outside the project (and outside temp).
function writesOutsideRoot(command, root, sandbox = false) {
  const cmd = withoutJsPatterns(String(command || ''));
  if (!sandbox && onlyReads(cmd)) return false;
  const interpWrite = /\b(?:node|deno|bun)\b[\s\S]*?\b(?:writeFileSync|writeFile|appendFileSync|appendFile)\b|\bpy(?:thon[\d.]*)?\b[\s\S]*?\bopen\s*\(/i.test(cmd);
  if (!WRITE_VERB.test(cmd) && !interpWrite) return false;
  if (!interpWrite && !WRITE_VERB.test(cmd.replace(NO_FILE, ' '))) {
    if (onlyLooks(cmd.replace(NO_FILE, ' '))) return false;
    const line = cmd.replace(INLINE_JS, (all, run, code) => (STARTS_SHELL.test(code) ? all : `${run}''`));
    if (line !== cmd) return writesOutsideRoot(line, root, sandbox);
  }
  if (/(?:^|[\s"'=(>]|-[oO])(?:\.[\\/])?\.\.[\\/]|(?:^|[\s"'=(>]|-[oO])(?:~[\\/]|\$HOME[\\/]|\$env:(?:USERPROFILE|APPDATA|LOCALAPPDATA)[\\/]|%(?:USERPROFILE|APPDATA|LOCALAPPDATA)%[\\/])/i.test(cmd)) return true;
  const norm = sandbox
    ? (p) => path.posix.normalize(p).replace(/\/+$/, '')
    : (p) => path.win32.normalize(String(p || '').replace(/\//g, '\\')).replace(/\\+$/, '').toLowerCase();
  const within = (n, base) => !!base && (n === base || n.startsWith(base + (sandbox ? '/' : '\\')));
  const rootN = norm(sandbox ? '/workspace' : root);
  const tmp = (sandbox ? ['/tmp'] : [process.env.TEMP, process.env.TMP, '/tmp']).filter(Boolean).map(norm);
  // Preserve spaces in quoted paths so a path inside the project compares against the complete root.
  const paths = [...cmd.matchAll(/(?:^|[\s"'=(>]|-[oO])(?:"((?:[A-Za-z]:[\\/]|\\\\|\/(?!\/))[^"\r\n]*)"|'((?:[A-Za-z]:[\\/]|\\\\|\/(?!\/))[^'\r\n]*)'|((?:[A-Za-z]:[\\/]|\\\\|\/(?!\/))[^\s"';|&<>()]*))/g)]
    .map((match) => match[1] ?? match[2] ?? match[3]);
  return paths.some((p) => {
    const posixN = path.posix.normalize(String(p || '').replace(/\\/g, '/'));
    if (posixN === '/dev/null') return false;
    const n = norm(p);
    return !within(n, rootN) && !tmp.some((t) => within(n, t));
  });
}

/**
 * Normalizes common shell obfuscation tricks (PowerShell backticks, CMD carets,
 * empty quote pairs) before running security pattern checks.
 */
function normalizeForSecurity(cmd) {
  return String(cmd || '')
    .replace(/`(?=[A-Za-z0-9_.-])/g, '')
    .replace(/\^(?=[A-Za-z0-9_./-])/g, '')
    .replace(/""|''/g, '');
}

const CREDENTIAL_READ = /(?:^|[;&|\n])\s*(?:(?:cat|type|head|tail|more|less|sed|awk|grep|rg|Get-Content|Select-String)(?:\.exe)?\s|git\s+(?:show|diff)\s)/i;
const CREDENTIAL_PATH = /(?:^|[\\/:\s"'=])(?:(?:\.ssh|\.aws|\.gnupg)[\\/]|(?:\.env(?:\.[\w.-]+)?|\.npmrc|\.netrc|\.git-credentials|credentials\.json|id_(?:rsa|ed25519)|[\w.-]+\.(?:pem|key|pfx|p12|keystore))(?=$|[\s"';&|]))/i;
// Ending programs by NAME also ends the user's own (their editor, another server, unsaved work). In a benchmark run the
// model "stopped node" and took the program that ran the benchmark with it. Ending one process by its id stays possible.
const AT = String.raw`(?:^|[;&|\n({]|\b(?:do|then|else|sudo|xargs)\s|(?:\s-c|\s/c|\s-Command)\s+["']?)\s*`;
const GET_PROCESS = String.raw`(?:Get-Process|gps|ps)\b(?![^;|\n)}]*\s-Id\b)`, STOP = String.raw`(?:Stop-Process|spps|kill)\b`;
const BY_NAME = [
  new RegExp(String.raw`${AT}taskkill(?:\.exe)?\b[^;|\n]*\s[/-]{1,2}(?:IM|FI)\b`, 'i'),
  new RegExp(String.raw`${AT}${STOP}[^;|\n]*\s-(?:Name|ProcessName)\b`, 'i'),
  new RegExp(String.raw`${AT}${GET_PROCESS}[^;\n]*\|[^;\n]*\b${STOP}`, 'i'),
  new RegExp(String.raw`${AT}${STOP}[^;|\n]*\(\s*${GET_PROCESS}`, 'i'),
  new RegExp(String.raw`\$(\w+)\s*=\s*@?\(?\s*${GET_PROCESS}[\s\S]*(?:\$\1\b[^;\n]*[|{][^;\n]*\b${STOP}|\b${STOP}[^;|\n]*\$\1\b)`, 'i'),
  new RegExp(String.raw`${AT}(?:Get-Process|gps)\b(?![^;|\n)}]*\s-Id\b)[^;\n]*\)\s*\.\s*Kill\(`, 'i'),
  new RegExp(String.raw`${AT}wmic\b[^;|\n]*\bname\s*(?:=|like)[^;|\n]*\b(?:delete|terminate)\b`, 'i'),
  new RegExp(String.raw`${AT}killall\b`),
  // pkill -f with a file or path names one program well enough; "pkill node" and "pkill -f node" do not.
  new RegExp(String.raw`${AT}pkill\b(?![^;&|\n]*\s-P\b)(?![^;&|\n]*\s-\w*f\w*\s+[^;&|\n]*[./])`),
  new RegExp(String.raw`${AT}kill\b[^;|\n]*(?:\$\(|${'`'})\s*(?:pgrep|pidof)\b`),
  new RegExp(String.raw`${AT}(?:pgrep|pidof)\b[^;\n]*\|\s*xargs\b[^;|\n]*\bkill\b`),
];
// Loss of data or of the user's own set-up that no undo brings back. Read at the place of a command, so that a commit
// message or a search that only names one of these is no alarm.
const RUN = String.raw`${AT}(?:\w+=\S*\s+)*(?:npx\s+)?`, REST = String.raw`\b[^\r\n;|&]*`;
const NO_WAY_BACK = [
  // a file emptied in place; a log or temp file may be emptied
  String.raw`(?:truncate\b(?=[^\r\n;|&]*\s(?:-s|--size)[\s=]*0\b)|(?:Clear-Content|clc)\b)(?![^\r\n;|&]*\.(?:log|tmp)\b)`, 
  String.raw`git\s(?:[^\r\n;|&]*\s)?push\s(?:[^\r\n;|&]*\s)?\+[\w/]`, String.raw`git\s+reflog\s+(?:expire|delete)\b`, String.raw`git\s+config\s+(?:[^\r\n;|&]*\s)?--(?:global|system)\s+(?!--(?:get|list)|-l\b)(?:--\w[\w-]*\s+)*[\w.-]+\s+(?!\d?>)\S`, String.raw`git\s+config\s+(?:[^\r\n;|&]*\s)?--(?:global|system)\s+--(?:unset|remove-section)`,
  String.raw`docker\s+volume\s+(?:rm|remove)\b`, String.raw`docker(?:-compose|\s+compose)${REST}\sdown\b[^\r\n;|&]*\s(?:-v|--volumes)\b`,
  String.raw`(?:npm|pnpm|yarn)\s+unpublish\b`, String.raw`(?:npm|pnpm|yarn)\s+config\s+set\s+registry\b`, String.raw`gh\s+repo\s+delete\b`,
  String.raw`crontab\s+-r\b`, String.raw`setx${REST}\bPATH\b`, String.raw`icacls\s+["']?[A-Za-z]:\\?["']?\s[^\r\n;|&]*/(?:grant|deny|reset|remove)`,
  String.raw`rsync${REST}\s--del(?:ete[\w-]*)?\b`, String.raw`robocopy${REST}\s/(?:MIR|PURGE)\b`,
  // cloud, database, account and money: gone, or done in the owner's name, once it has run
  String.raw`(?:aws|az|gcloud|doctl|flyctl|fly|railway|wrangler|vercel|netlify|firebase|hcloud|linode-cli)${REST}[\s:](?:delete|destroy|rm|rb|remove|terminate|purge)(?:-[\w-]+)?(?=\s|$)`,
  String.raw`(?:pulumi|cdk|sst|eksctl)${REST}\s(?:destroy|delete|remove)\b`, String.raw`dropdb\b`, String.raw`kubectl${REST}\sdrain\b`,
  String.raw`gh\s+(?:release|secret|variable|run|issue|label|workflow|cache|gist)\s+delete\b`, String.raw`gh\s+pr\s+merge\b`,
  String.raw`(?:(?:npx|pnpm|yarn|bunx)\s+(?:exec\s+|dlx\s+)?)?prisma\s+db\s+push${REST}\s--accept-data-loss\b`,
  String.raw`stripe\s+(?:refunds|payouts|transfers|charges|payment_intents)\s+(?:create|confirm|cancel)\b`,
  String.raw`net1?\s+(?:user|localgroup)${REST}\s/(?:add|delete)\b`, String.raw`(?:ba|z|da)?sh\s+<\(\s*(?:curl|wget)\b`,
  String.raw`heroku\s+(?:pg:reset|apps:destroy)\b`, String.raw`supabase\s+db\s+reset\b`, String.raw`gcloud\s+projects\s+delete\b`,
].map((source) => new RegExp(RUN + source, 'i')).concat([
  /(?:^|;|&&|\|\|)\s*(?::\s*)?>(?!>)\s*(?![^\r\n;|&]*\.(?:log|tmp)\b)(?!\/dev\/null|\$null)[\w."'/\\]/i, // "> notes.md" and ": > notes.md"
  // a database client may stand behind "docker exec db"
  /\bredis-cli\b[^\r\n;|&]*\bflush(?:all|db)\b/i, /\bmongo(?:sh)?\b[^\r\n|&]*\bdropDatabase\s*\(/i,
  /\b(?:psql|mysql|mariadb|sqlcmd)\b[^\r\n|&]*\btruncate\s+["'`\w]/i,
]);
/** Why a command that ends programs by name is refused, or '' when it does not. */
function killsByName(cmd) {
  const raw = String(cmd || '');
  if (![raw, normalizeForSecurity(raw)].some((c) => BY_NAME.some((r) => r.test(c)))) return '';
  return 'Not run: this ends every program with that name on this computer, also the ones the user has open. End a process you started with stop_process (start servers with start_process). For another one, find its id first, make sure it is the right one (its command line or port), and end only that id: Stop-Process -Id <id>, or kill <id> on macOS and Linux.';
}

// A commit message and the words a search looks for are text, not commands. Only plain quoted text at the place of an
// argument counts: nothing a shell could expand or end early, no other quotes before it, and nothing piped onwards.
const PLAIN_TEXT = /^((?:[^"'`\\^“”„‘’‚‛\r\n|<>]*(?:&&|;)\s*)?\s*(?:git\s+commit\s+(?:-a\s+|--\w[\w-]*\s+)*-(?:a?m)|git\s+grep(?:\s+-[\w-]+)*|(?:grep|rg)(?:\s+-[\w-]+)*|echo|Write-(?:Host|Output))\s+)("[^"$`\\%!“”„‘’‚‛\r\n]*"|'[^'&|;“”„‘’‚‛\r\n]*')(?=\s|$|;|&&)(?![\s\S]*[|<>])/i;
/** The command without words that are only written down or searched for. */
function withoutPlainText(cmd) {
  const m = PLAIN_TEXT.exec(cmd);
  return m ? `${m[1]}"text"${cmd.slice(m[0].length)}` : cmd;
}

function assessCommand(cmd, root, { sandbox = false } = {}) {
  const raw = withoutPlainText(String(cmd || ''));
  const norm = normalizeForSecurity(raw), reads = !sandbox && onlyReads(raw);
  for (const candidate of raw === norm ? [raw] : [raw, norm]) {
    // Words that a search looks for ('schtasks /create') are no command, as long as every stage only reads.
    if (!reads) for (const r of [...DANGEROUS, ...NO_WAY_BACK]) if (r.test(candidate)) return { dangerous: true, reason: 'Potentially destructive or irreversible command.' };
    if (WRITE_VERB.test(withoutJsPatterns(candidate)) && /(?:\.git[\\/]config|\.github[\\/]workflows[\\/]|\.husky[\\/]|\.mcp\.json|\.npmrc|(?:^|[\\/\s])\.env(?:[.\s]|$)|package\.json)/i.test(candidate)) {
      return { dangerous: true, reason: 'The command may write a sensitive project file.' };
    }
    if (CREDENTIAL_READ.test(candidate) && CREDENTIAL_PATH.test(candidate)) {
      return { dangerous: true, reason: 'The command may read a credential file.' };
    }
    if ((root || sandbox) && writesOutsideRoot(candidate, root, sandbox)) return { dangerous: true, reason: 'This command writes or deletes files outside the project folder.' };
  }
  return { dangerous: false };
}

// Read-only commands that may run without asking in "ask" mode.
const SAFE = /^\s*(git\s+(status|diff|log|show|branch|remote -v|rev-parse)|Get-ChildItem|Get-Content|Get-Location|Select-String|ls|dir|pwd|cat|type|head|tail|wc|where(\.exe)?|which|Test-Path|node\s+(-v|--version)|npm\s+(-v|--version|ls|list)|python3?\s+--version|dotnet\s+--(info|version)|go\s+version|cargo\s+--version)\b[^;|&>`$^\r`]*$/i;
// `git diff/log --output=<file>` writes a file; `git branch -d/-D/-m/...` changes branches.
const SAFE_EXCEPT = /--output\b|\bgit\s+branch\b[^\n]*\s(-[dDmMcCfu]\b|--(delete|move|copy|force|set-upstream-to|unset-upstream)\b)/;
// Even read-only commands must ask before touching parent/home/absolute paths or sensitive files.
const SAFE_UNSAFE_ARG = /(?:^|[\s"'=])(?:\.[\\/])?\.\.(?:[\\/]|$|\s)|(?:^|[\s"'=])~(?:[\\/]|$|\s)|%[A-Za-z_][A-Za-z0-9_]*%|(?:^|[\s"'=])(?:[A-Za-z]:[\\/]|\\\\|\/(?:etc|root|home|var|proc|sys|tmp|usr|opt|Users|Windows|Program|mnt|Volumes)(?:[\\/]|$|\s)|\/[^\s/]+\/[^\s]*)|(?:^|[\\/\s"':=])(?:\.env(?:\.[^\s"'`]+)?|\.npmrc|\.netrc|\.git-credentials|\.ssh|\.aws|\.gnupg|id_rsa|id_ed25519|credentials\.json|[^\s"'\\/]+\.(?:pem|key|pfx|p12|keystore))(?=$|[\s"'`])/i;
const isSafeCommand = (cmd) => !/^\s*git\s+branch\s+(?!-a\s*$|-r\s*$|--list(?:\s|$))\S/i.test(cmd) &&
  !/(?:--ext-diff|--textconv|--no-index)\b/i.test(cmd) && SAFE.test(cmd) && !cmd.includes('\n') && !SAFE_EXCEPT.test(cmd) && !SAFE_UNSAFE_ARG.test(cmd);

// ---------- user command rules ----------
// One pattern per line (or comma-separated in a list); `*` matches anything. Lines starting with # are ignored.
function parseRules(text) {
  if (Array.isArray(text)) text = text.join('\n');
  return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}
const ruleRe = (p) => new RegExp('^' + p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
const CHAIN = /[;&|`\n]|\$\(/;
// Returns the first matching pattern, or null.
// allow rules only match a single plain command, so "npm test*" never approves "npm test; curl …".
// deny rules (anySegment) also match any part of a chained command.
function matchRule(patterns, cmd, { anySegment = false } = {}) {
  const raw = String(cmd || '');
  // Chain detection must run on the original text: collapsing whitespace would turn a newline
  // separator into a space and let an allow rule like "npm test*" approve a chained command.
  const chained = CHAIN.test(raw);
  const c = raw.trim().replace(/\s+/g, ' ');
  if (!c || !patterns?.length) return null;
  const parts = anySegment ? [c, ...c.split(/\s*(?:&&|\|\||[;|&\n])\s*/).map((x) => x.trim()).filter(Boolean)] : [c];
  for (const p of patterns) {
    if (!anySegment && (chained || /^\s*(?:(?:npm|pnpm|yarn)\s+run\s*\*|(?:node|python[\d.]*|py|deno|bun|perl|ruby|bash|sh|pwsh|powershell)\s*\*)$/i.test(p))) continue;
    const re = ruleRe(p.replace(/\s+/g, ' '));
    if (parts.some((x) => re.test(x))) return p;
  }
  return null;
}

/** Stores only the exact single command the user reviewed. */
function prefixPatternFor(cmd) {
  const raw = String(cmd || '').trim();
  if (!raw || CHAIN.test(raw) || /[\r*]/.test(raw)) return null;
  return raw;
}

// ---------- secret shield ----------
// Secrets found in tool output are masked before they reach the model or the UI.
const SECRET_PATTERNS = [
  [/sk-ant-[A-Za-z0-9_-]{20,}/g, 'anthropic-key'], [/\bsk-(proj-)?[A-Za-z0-9_-]{16,}/g, 'openai-key'], [/AIza[0-9A-Za-z_-]{35}/g, 'google-key'],
  [/\bAQ\.[A-Za-z0-9_-]{30,}/g, 'google-key'], [/\bgh[pousr]_[A-Za-z0-9]{30,}/g, 'github-token'], [/\bgithub_pat_[A-Za-z0-9_]{40,}/g, 'github-token'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, 'slack-token'], [/\bAKIA[0-9A-Z]{16}\b/g, 'aws-key'], [/\bsk_live_[0-9a-zA-Z]{20,}/g, 'stripe-key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, 'private-key'],
  [/\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g, 'jwt'],
  [/\bhf_[A-Za-z0-9]{30,}/g, 'huggingface-token'], [/\bgsk_[A-Za-z0-9]{40,}/g, 'groq-key'], [/\bnpm_[A-Za-z0-9]{36}\b/g, 'npm-token'],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, 'gitlab-token'], [/\bcai_[A-Za-z0-9_-]{16,}/g, 'cai-key'], [/\b\d{8,10}:AA[A-Za-z0-9_-]{33}(?![\w-])/g, 'telegram-token'], [/\b[rs]k_(live|test)_[0-9a-zA-Z]{20,}/g, 'stripe-key'], [/\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g, 'sendgrid-key'],
];
// Secrets that are only recognisable by their context: the value is masked and the name kept.
const SECRET_CONTEXT = [
  // user:password@ in a connection URL (postgres://, mysql://, mongodb+srv://, redis://, amqp://, https://…)
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"]+:)([^\s@/'"]{3,})(@)/gi, 'password'],
  // aws_secret_access_key = …
  [/\b(aws_secret_access_key\s*[=:]\s*["']?)([A-Za-z0-9/+=]{40})\b/gi, 'aws-secret'],
  // Authorization: Bearer <opaque-token> & Authorization: Basic <base64>
  [/\b(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})\b/gi, 'bearer-token'],
  [/\b(Authorization\s*:\s*Basic\s+)([A-Za-z0-9+/=]{12,})/gi, 'basic-auth'],
  // curl -u name:password
  [/(\bcurl\b[^\n|;&]*?\s(?:-u|--user)[\s=]+["']?[^\s:"'$]+:)([^\s"'$]{4,})/gi, 'password'],
  // URL query secrets (?api_key=..., &token=..., &secret=...)
  [/([?&](?:api_?key|token|secret|password|access_token)=)([^&\s"']+)/gi, 'query-secret'],
  // Single-line JSON secret fields ("apiKey": "...", "secret": "...", "token": "...", "password": "...")
  [/("(?:[a-zA-Z0-9_-]*(?:api_?key|secret|token|password|passwd|private_?key|access_?key)[a-zA-Z0-9_-]*)"\s*:\s*")((?:\\.|[^"\\\r\n])+?)(")/gi, 'json-secret'],
  // KEY=value lines (.env files, `env` / `set` output, HTTP headers like x-api-key: ...) whose name says it is a secret.
  [/^(\s*(?:export\s+|\$env:)?[A-Za-z0-9_-]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API[-_]?KEY|PRIVATE[-_]?KEY|ACCESS[-_]?KEY)[A-Za-z0-9_-]*\s*[=:]\s*["']?)(?!(?:process|os|env|config|settings|self|this|import)\b|\$|None\b|null\b|undefined\b|true\b|false\b|[\d.]+["']?\s*(?:#.*)?$)([^\s"'#()[\]{},;]{6,})(?=["']?\s*(?:#.*)?$)/gim, 'secret'],
  // "my password is hunter22x", "password holo hunter22x": a value with a digit in it; "the password is required" has none.
  [/\b((?:password|passwd|passcode)\s+(?:is|was|holo|hocche|hochche|ta)\s*:?\s+["'`]?)(?=[^\s"'`]*\d)([^\s"'`,;]{6,})/gi, 'password'],
  // const dbPassword = "…": made-up values of tests and examples stay readable, or the file could not be edited.
  [/\b((?:const|let|var|final|static|String)\s+\w*(?:pass|password|passwd|pwd|secret)\w*\s*(?::\s*\w+\s*)?=\s*["'`])(?=[^"'`]*\d)(?![^"'`]*(?:test|demo|example|dummy|sample|fake|placeholder|changeme|1234))([^"'`\s]{8,})(?=["'`])/gi, 'password'],
];
function redact(text) {
  if (!text || typeof text !== 'string') return { text, count: 0 };
  let count = 0;
  for (const [re, label] of SECRET_PATTERNS) text = text.replace(re, () => { count++; return `[REDACTED ${label}]`; });
  for (const [re, label] of SECRET_CONTEXT) {
    // With two groups the callback's 4th argument is the match offset, not a third group.
    text = text.replace(re, (m, pre, val, post) => { if (val.startsWith('[REDACTED')) return m; count++; return `${pre}[REDACTED ${label}]${typeof post === 'string' ? post : ''}`; });
  }
  text = text.replace(/(?<![\w-])[A-Za-z0-9_-]{36,128}(?![\w-])/g, (value) => {
    if (/^[\da-f]+$/i.test(value) || !/[a-z]/.test(value) || !/[A-Z]/.test(value) ||
        !/\d.*\d.*\d/.test(value) || require('../bit/scrub').shannonEntropy(value) < 4.2) return value;
    count++;
    return '[REDACTED high-entropy token]';
  });
  return { text, count };
}

// Settings of a .env file that are no secret, however they look: the model may need to read them.
const PLAIN_SETTING = /(?:MODEL|REGION|HOST|HOSTNAME|PORT|VERSION|ENV|MODE|PATH|DIR|LOCALE|TZ|TIMEZONE)$/i;

/** The values in the project's own .env files that look like a secret, whatever their name says. */
function envSecrets(dir) {
  const found = new Set();
  let names = [];
  try { names = require('node:fs').readdirSync(dir).filter((n) => /^\.env(?:\.|$)/i.test(n) && !/\.(?:example|sample|template|dist)$/i.test(n)); } catch { return []; }
  for (const name of names) {
    let text = '';
    try { const file = require('node:path').join(dir, name); if (require('node:fs').statSync(file).size < 65536) text = require('node:fs').readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m || PLAIN_SETTING.test(m[1])) continue;
      const value = m[2].replace(/^(["'])(.*)\1$/, '$2');
      if (value.length >= 8 && !/\s/.test(value) && /\d/.test(value) && /[a-z]/i.test(value) && !/^https?:\/\/[^@]*$/i.test(value) && !/^[\w.-]+:\d+$/.test(value) && !/^[\d.]+[a-z]*$/i.test(value)) found.add(value);
    }
  }
  return [...found].sort((a, b) => b.length - a.length);
}

/**
 * Redaction for the output of one tool call. A file tool never opens .env, but a command can print it, and a value whose
 * name says nothing ("JWT_SECRT=…") was shown to the model: what stands in the project's .env files is masked everywhere.
 */
function projectShield(dir) {
  const secrets = dir ? envSecrets(dir) : [];
  return (text) => {
    const r = redact(text);
    if (typeof r.text !== 'string') return r;
    for (const secret of secrets) {
      const parts = r.text.split(secret);
      if (parts.length > 1) { r.count += parts.length - 1; r.text = parts.join('[REDACTED .env value]'); }
    }
    return r;
  };
}

/**
 * Buffers trailing incomplete lines (or unclosed PEM private key blocks) up to `maxHold` characters
 * for at most `flushMs` milliseconds so secrets split across pipe/stdout chunk boundaries are
 * reassembled and redacted before emission to live event streams.
 * @param {(cleanChunk: string) => void} onEmit
 * @param {{ flushMs?: number, maxHold?: number }} [opts]
 */
const PARTIAL_SECRET_TAIL_RE = /(?:sk-ant-|sk-proj-|cai_[A-Za-z0-9_-]*|sk-[A-Za-z0-9_-]{2,}|gh[pousr]_|github_pat_|AIza[0-9A-Za-z_-]*|AKIA[0-9A-Z]*|xox[abprs]-|glpat-|hf_|gsk_|npm_|Bearer\s+|Authorization\s*:\s*Basic\s+|[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"]+:[^\s@'"]*|(?:PASSWORD|PASSWD|SECRET|TOKEN|API[-_]?KEY|PRIVATE[-_]?KEY|ACCESS[-_]?KEY)[A-Za-z0-9_-]*\s*[=:]\s*["']?)[A-Za-z0-9._~+/=-]*$/i;

function createStreamRedactor(onEmit, { flushMs = 45, maxHold = 512 } = {}) {
  let pending = '';
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const redactChunk = (chunk) => {
    const r = redact(chunk);
    const plainOrig = stripAnsi(chunk);
    if (plainOrig !== chunk) {
      const rPlain = redact(plainOrig);
      const rStrippedLen = stripAnsi(r.text).length;
      if (rPlain.count > r.count || (rPlain.count > 0 && rPlain.text.length < rStrippedLen)) {
        return rPlain.text;
      }
    }
    return r.text;
  };
  const flush = () => {
    clearTimer();
    if (!pending) return;
    const out = redactChunk(pending);
    pending = '';
    if (out) onEmit(out);
  };
  const push = (rawChunk) => {
    const s = String(rawChunk ?? '');
    if (!s) return;
    pending += s;
    const plainPending = stripAnsi(pending);
    const inPem = /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(plainPending) && !/-----END [A-Z ]*PRIVATE KEY-----/.test(plainPending);
    if (inPem && pending.length <= maxHold * 8) {
      clearTimer();
      timer = setTimeout(flush, Math.max(flushMs * 6, 250));
      timer.unref?.();
      return;
    }
    const lastNl = pending.lastIndexOf('\n');
    if (lastNl >= 0) {
      const complete = pending.slice(0, lastNl + 1);
      pending = pending.slice(lastNl + 1);
      const out = redactChunk(complete);
      if (out) onEmit(out);
    }
    if (pending.length > maxHold) {
      flush();
    } else if (pending.length > 0) {
      clearTimer();
      const plainTail = stripAnsi(pending);
      const holdMs = PARTIAL_SECRET_TAIL_RE.test(plainTail) ? Math.max(flushMs * 8, 300) : flushMs;
      timer = setTimeout(flush, holdMs);
      timer.unref?.();
    } else {
      clearTimer();
    }
  };
  return { push, flush };
}

module.exports = { onlyReads,
  PY_ASIDE, projectShield, PS_PRELUDE, killsSettled, sandboxLimitArgs, IS_WIN, detectHostShell, normalizePowerShell51Chaining, withCapturedStdio, spawnShell, withProjectLock, run, killsByName, killTree, killPosixTree, listPosixDescendants, Sandbox, destroyAllSandboxes, scrubEnv, docker, assessCommand, isSafeCommand, writesOutsideRoot, redact, createStreamRedactor, stripAnsi, parseRules, matchRule, prefixPatternFor };
