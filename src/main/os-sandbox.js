// @ts-check
'use strict';
// OS-level sandbox for agent shell commands on the host (no Docker): writes only to the project and
// temp folders, network off unless allowed. Linux: bubblewrap. macOS: Seatbelt (sandbox-exec).
// Windows: an AppContainer launcher compiled from os-sandbox-win.cs. Design: docs/os-sandbox.md.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const MODES_ON_HOST = new Set(['ask', 'auto-edit', 'plan', 'spec', 'review', 'yolo']);

const PREFS = ['auto', 'always', 'off'];
/**
 * Whether a session in `mode` should run its commands in the OS sandbox. The `osSandbox` setting decides;
 * when a caller passes no setting (headless embedders, tests), DROPS_OS_SANDBOX does.
 * @param {{ osSandbox?: string, sandbox?: boolean } | null | undefined} settings
 * @param {string} mode
 * @param {Record<string, string | undefined>} [env]
 */
function wanted(settings, mode, env = process.env) {
  const s = settings || {};
  if (mode === 'sandbox' || mode === 'auto-review' || s.sandbox === true) return false; // Docker wins
  const pref = s.osSandbox !== undefined ? (PREFS.includes(s.osSandbox) ? s.osSandbox : 'auto')
    : PREFS.includes(env.DROPS_OS_SANDBOX || '') ? env.DROPS_OS_SANDBOX : 'off';
  if (pref === 'off') return false;
  if (pref === 'always') return MODES_ON_HOST.has(mode);
  return mode === 'yolo';
}

function real(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}
function contains(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

/** Folders whose contents are hidden from sandboxed commands (when they exist and hold no project). */
function secretDirs(root) {
  const home = os.homedir();
  let dataDir = null;
  try { dataDir = require('./brand').appDataDir(); } catch { /* no brand module */ }
  return ['.ssh', '.aws', '.gnupg', '.docker', '.kube', '.config/gh'].map((d) => path.join(home, d)).concat(dataDir ? [dataDir] : [])
    // The user's session bus lives here; through it a command could start a process outside the sandbox.
    .concat(process.platform === 'linux' && process.getuid ? [`/run/user/${process.getuid()}`] : [])
    .filter((d) => fs.existsSync(d)).map(real).filter((d) => !contains(d, root));
}
/** Container-engine sockets: whoever can reach one can start a container that writes anywhere. */
function engineSockets() {
  return ['/var/run/docker.sock', '/run/podman/podman.sock', '/run/containerd/containerd.sock'].filter((f) => fs.existsSync(f)).map(real);
}

/** Arguments for bwrap (Linux). Pure: everything it needs is passed in. */
function bwrapArgs({ root, tmp, cwd, network, shellFile, cmd, hide = [], block = [], systemTmp = '/tmp' }) {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'];
  if (systemTmp && fs.existsSync(systemTmp)) args.push('--bind', systemTmp, systemTmp);
  args.push('--bind', tmp, tmp, '--bind', root, root);
  for (const d of hide) args.push('--tmpfs', d);
  for (const f of block) args.push('--ro-bind', '/dev/null', f);
  if (!network) args.push('--unshare-net');
  args.push('--unshare-pid', '--die-with-parent', '--new-session', '--setenv', 'TMPDIR', tmp, '--chdir', cwd, '--', shellFile, '-lc', cmd);
  return args;
}

const sbString = (p) => '"' + String(p).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
/** Seatbelt profile (macOS). Pure. */
function seatbeltProfile({ root, tmp, network, hide = [] }) {
  const writable = [root, tmp, '/private/tmp', '/private/var/folders', '/dev'];
  const lines = ['(version 1)', '(allow default)', '(deny file-write*)',
    `(allow file-write* ${writable.map((p) => `(subpath ${sbString(p)})`).join(' ')})`];
  if (hide.length) lines.push(`(deny file-read* file-write* ${hide.map((p) => `(subpath ${sbString(p)})`).join(' ')})`);
  if (!network) lines.push('(deny network*)');
  return lines.join('\n');
}

// ---------- Windows launcher ----------
const WIN_SRC = path.join(__dirname, 'os-sandbox-win.cs');
let launcherPromise = null;
/** Compiles (once, cached with a hash check) and returns the path of the AppContainer launcher. */
function windowsLauncher() {
  if (launcherPromise) return launcherPromise;
  launcherPromise = (async () => {
    const src = fs.readFileSync(WIN_SRC, 'utf8');
    const tag = crypto.createHash('sha256').update(src, 'utf8').digest('hex').slice(0, 24);
    const dir = path.join(require('./brand').appDataDir(), 'os-sandbox');
    fs.mkdirSync(dir, { recursive: true });
    const exe = path.join(dir, `drops-sbx-${tag}.exe`);
    const shaFile = exe + '.sha256';
    const hashOf = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    try { if (fs.readFileSync(shaFile, 'utf8').trim() === hashOf(exe)) return exe; } catch { /* build it */ }
    fs.rmSync(exe, { force: true });
    const cs = path.join(dir, `drops-sbx-${tag}-${process.pid}.cs`);
    fs.writeFileSync(cs, src, 'utf8');
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const script = `$ErrorActionPreference='Stop'; Add-Type -Path ${q(cs)} -OutputAssembly ${q(exe)} -OutputType ConsoleApplication`;
    try {
      await new Promise((resolve, reject) => execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { windowsHide: true, timeout: 120000 }, (err, _o, stderr) => (err ? reject(new Error(`Could not build the Windows sandbox launcher: ${String(stderr || err.message).trim().slice(0, 400)}`)) : resolve(undefined))));
    } finally { fs.rmSync(cs, { force: true }); }
    fs.writeFileSync(shaFile, hashOf(exe));
    return exe;
  })();
  launcherPromise.catch(() => { launcherPromise = null; });
  return launcherPromise;
}

/** Quotes one argument for a Windows command line (CommandLineToArgvW rules). */
function winQuote(arg) {
  const s = String(arg);
  if (s && !/[\s"]/.test(s)) return s;
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    let slashes = 0;
    while (s[i] === '\\') { slashes++; i++; }
    if (i === s.length) { out += '\\'.repeat(slashes * 2); break; }
    if (s[i] === '"') out += '\\'.repeat(slashes * 2 + 1) + '"';
    else out += '\\'.repeat(slashes) + s[i];
  }
  return out + '"';
}

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
/** The PowerShell script that runs `cmd` from a DROPS: drive mapped to the project (see design note). */
function windowsScript({ root, cwd, cmd }) {
  const rel = path.relative(root, cwd);
  return [
    "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'",
    `$null = New-PSDrive -Name DROPS -PSProvider FileSystem -Root ${psQuote(root)} -Scope Global`,
    `Set-Location -LiteralPath ${psQuote('DROPS:\\' + rel)}`,
    cmd,
  ].join('\n');
}

const run = (file, args, opts = {}) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, timeout: 120000, ...opts }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || '') + String(stderr || '') }));
});

class HostSandbox {
  /** @param {string} root @param {{ network?: boolean }} [opts] */
  constructor(root, { network = false } = {}) {
    this.root = real(root);
    this.network = !!network;
    this.kind = process.platform === 'linux' ? 'bubblewrap' : process.platform === 'darwin' ? 'seatbelt' : process.platform === 'win32' ? 'appcontainer' : 'none';
    const id = crypto.createHash('sha1').update(this.root.toLowerCase()).digest('hex').slice(0, 20);
    this.containerName = `drops.sbx.${id}`;
    this.tmp = path.join(real(os.tmpdir()), `drops-sbx-${id}`);
    /** @type {Promise<boolean> | null} */
    this.ready = null;
    this.launcher = null;
    this.bwrap = null;
    /** @type {string[]} */
    this.warnings = [];
  }
  get label() {
    return { bubblewrap: 'bubblewrap', seatbelt: 'macOS Seatbelt', appcontainer: 'Windows AppContainer' }[this.kind] || this.kind;
  }
  /** One line for the system prompt: what this sandbox changes for the model. */
  get promptNote() {
    const closed = !this.network || this.kind === 'appcontainer';
    return ` Commands run inside an OS sandbox (${this.label}): they write only in the project and temp${this.network ? '' : ' and have no network, so installs and downloads fail: say so instead of retrying'}${closed ? '. The browser cannot open a server you start here' : ''}.`;
  }
  /** Checks the sandbox can start here; rejects with a message that says how to fix it. */
  ensure() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      if (!fs.statSync(this.root).isDirectory()) throw new Error('The OS sandbox needs a project folder.');
      if (contains(this.root, os.homedir()) || this.root === path.parse(this.root).root) throw new Error('The OS sandbox will not make your home folder or a drive root writable. Open a project folder.');
      fs.mkdirSync(this.tmp, { recursive: true });
      if (this.kind === 'bubblewrap') {
        this.bwrap = ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'].find((f) => fs.existsSync(f)) || null;
        if (!this.bwrap) throw new Error('OS sandbox: bubblewrap (bwrap) is not installed. Install the "bubblewrap" package, or set osSandbox to "off" in Settings.');
      } else if (this.kind === 'seatbelt') {
        if (!fs.existsSync('/usr/bin/sandbox-exec')) throw new Error('OS sandbox: /usr/bin/sandbox-exec is missing.');
      } else if (this.kind === 'appcontainer') {
        this.launcher = await windowsLauncher();
      } else throw new Error(`OS sandbox is not supported on ${process.platform}.`);
      // A real start, so a broken setup (e.g. user namespaces disabled) fails here, not mid-task.
      const [file, args, env] = this.wrap(this.kind === 'appcontainer' ? '$null' : 'exit 0', this.root);
      const r = await run(file, args, { env: { ...process.env, ...env }, cwd: this.root, timeout: 600000 });
      if (!r.ok) {
        const hint = this.kind === 'bubblewrap' && /namespace|permission|Operation not permitted/i.test(r.out)
          ? ' Unprivileged user namespaces look disabled (on Ubuntu: sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0).' : '';
        throw new Error(`OS sandbox (${this.label}) could not start: ${r.out.trim().slice(0, 300)}${hint} Or set osSandbox to "off" in Settings.`);
      }
      if (this.kind === 'appcontainer') await this.probeToolchains();
      return true;
    })();
    this.ready.catch(() => { this.ready = null; });
    return this.ready;
  }
  /**
   * Windows: finds common tools on PATH that the AppContainer cannot read (for example the Node.js MSI
   * folder) and records a warning with the one-time fix. Commands still run sandboxed.
   */
  async probeToolchains() {
    this.warnings = [];
    const found = new Map();
    for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
      for (const exe of ['node.exe', 'git.exe', 'python.exe', 'dotnet.exe', 'cargo.exe', 'go.exe']) {
        if (!found.has(exe) && fs.existsSync(path.join(dir, exe))) found.set(exe, dir);
      }
    }
    if (!found.size) return;
    const checks = [...found].map(([exe, dir]) => `if (-not (Test-Path -LiteralPath ${psQuote(path.join(dir, exe))})) { 'UNREADABLE|' + ${psQuote(dir)} }`).join('\n');
    const [file, args, env] = this.wrap(checks, this.root);
    const r = await run(file, args, { env: { ...process.env, ...env }, cwd: this.root, timeout: 120000 });
    const dirs = [...new Set([...r.out.matchAll(/^UNREADABLE\|(.+?)\s*$/gm)].map((m) => m[1]))];
    if (dirs.length) {
      this.warnings.push(`The Windows sandbox cannot read ${dirs.join(', ')}, so commands that need tools there will fail. Fix once in an administrator PowerShell: ${dirs.map((d) => `icacls "${d}" /grant "*S-1-15-2-1:(OI)(CI)RX"`).join('; ')} — or set osSandbox to "off" in Settings.`);
    }
  }
  /** Environment for sandboxed commands: temp and tool caches point at the private temp folder. */
  env() {
    const e = { TMPDIR: this.tmp, npm_config_cache: path.join(this.tmp, 'npm-cache'), XDG_CACHE_HOME: path.join(this.tmp, 'cache'), PIP_CACHE_DIR: path.join(this.tmp, 'pip-cache'), DROPS_OS_SANDBOX: this.kind };
    if (this.kind === 'appcontainer') Object.assign(e, { TEMP: this.tmp, TMP: this.tmp });
    return e;
  }
  /**
   * The program, arguments and extra environment that run `cmd` in the sandbox from `cwd`.
   * @param {string} cmd @param {string} [cwd]
   * @returns {[string, string[], Record<string, string>]}
   */
  wrap(cmd, cwd = this.root) {
    const dir = real(cwd);
    if (!contains(this.root, dir)) throw new Error('Sandbox working directory is outside the project.');
    if (this.kind === 'bubblewrap') {
      const shellFile = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
      return [this.bwrap || 'bwrap', bwrapArgs({ root: this.root, tmp: this.tmp, cwd: dir, network: this.network, shellFile, cmd, hide: secretDirs(this.root), block: engineSockets() }), this.env()];
    }
    if (this.kind === 'seatbelt') {
      const shellFile = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
      const profile = seatbeltProfile({ root: this.root, tmp: this.tmp, network: this.network, hide: secretDirs(this.root) });
      return ['/usr/bin/sandbox-exec', ['-p', profile, shellFile, '-lc', cmd], this.env()];
    }
    if (this.kind === 'appcontainer') {
      const ps = require('./shell').detectHostShell();
      const script = windowsScript({ root: this.root, cwd: dir, cmd: ps.label.includes('5.1') ? require('./shell').normalizePowerShell51Chaining(cmd) : cmd });
      // -Command, not -EncodedCommand: with redirected output the latter turns errors into CLIXML.
      const cmdline = [ps.file, '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script].map(winQuote).join(' ');
      return [this.launcher || 'drops-sbx.exe', [this.containerName, this.network ? '1' : '0', dir, `${this.root}|${this.tmp}`, Buffer.from(cmdline, 'utf8').toString('base64')], this.env()];
    }
    throw new Error(`OS sandbox is not supported on ${process.platform}.`);
  }
  /** A one-line hint for a failure that the sandbox itself probably caused, or ''. */
  explain(output) {
    const out = String(output || '');
    if (this.kind === 'appcontainer' && /is not recognized as (?:the name of a cmdlet|an internal or external command)/i.test(out)) {
      return '\n[OS sandbox] The program may be installed in a folder the Windows sandbox cannot read. As administrator, run once: icacls "<install folder>" /grant "*S-1-15-2-1:(OI)(CI)RX" — or set osSandbox to "off" in Settings.';
    }
    if (!this.network && /(?:ENOTFOUND|EAI_AGAIN|getaddrinfo|Could not resolve host|Temporary failure in name resolution|Network is unreachable|remote name could not be resolved)/i.test(out)) {
      return '\n[OS sandbox] Network access is off for commands. Turn on osSandboxNetwork in Settings if this command needs the internet.';
    }
    if (/(?:Read-only file system|Operation not permitted|Access (?:to the path .* )?is denied)/i.test(out)) {
      return '\n[OS sandbox] Commands can write only inside the project folder and temp.';
    }
    return '';
  }
  /** Removes the private temp folder (and on Windows, with removeProfile, the AppContainer profile). */
  async destroy({ removeProfile = false } = {}) {
    this.ready = null;
    try { fs.rmSync(this.tmp, { recursive: true, force: true }); } catch { /* in use */ }
    if (removeProfile && this.kind === 'appcontainer' && this.launcher) await run(this.launcher, ['--delete', this.containerName], { timeout: 30000 });
  }
}

module.exports = { HostSandbox, wanted, bwrapArgs, seatbeltProfile, windowsScript, windowsLauncher, winQuote };
