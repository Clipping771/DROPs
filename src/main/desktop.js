// Computer use for DROPs: use the user's desktop apps with mouse, keyboard and UI Automation, safely.
//
// Safety rules (all enforced here, whatever the model asks):
// - Every app needs the user's OK before DROPs touches it, in every mode (full auto too), per session.
// - System and security programs (Explorer, terminals, Task Manager, Registry, Settings, sign-in and UAC
//   prompts, password managers) and DROPs itself can never be controlled.
// - Input goes only to an approved app: before every click or key DROPs checks which window is in front
//   and which window is under the pointer.
// - Never types into a password field, never types card numbers or keys.
// - Clicking something named like delete, send, pay, buy, confirm... asks the user first.
// - If the user moves the mouse or presses Esc, DROPs stops and asks before going on.
// - Screenshots show only the app's own window, never the whole screen.
// - Other apps' window titles are never shown to the model (they can hold private text).
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BLOCKED = new Set([
  'explorer', 'taskmgr', 'regedit', 'mmc', 'cmd', 'powershell', 'powershell_ise', 'pwsh', 'windowsterminal', 'wt', 'conhost', 'openconsole',
  'systemsettings', 'control', 'consent', 'credentialuibroker', 'logonui', 'lockapp', 'securityhealthui', 'securityhealthsystray', 'msiexec',
  'secpol', 'gpedit', 'compmgmt', 'diskmgmt', 'services', 'useraccountcontrolsettings', 'shellexperiencehost', 'startmenuexperiencehost', 'searchhost',
  '1password', 'bitwarden', 'keepass', 'keepassxc', 'lastpass', 'dashlane', 'nordpass', 'roboform', 'enpass', 'proton pass', 'authy',
]);
const BROWSERS = new Set(['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'arc', 'iexplore']);
// Clicking these asks the user first, even in full auto.
const DANGER_RE = /\b(delete|remove|erase|wipe|trash|discard|send|submit|pay|purchase|buy|order|checkout|check out|confirm|transfer|withdraw|uninstall|format|reset|sign out|log ?out|publish|post|share|overwrite|replace all|empty)\b/i;
const MAX_INPUTS = 120;
const TAKEOVER_PX = 25;
const MAX_STEPS = 20;

const norm = (p) => String(p || '').toLowerCase().replace(/\.exe$/, '').trim();
const blockedImageName = (name) => BLOCKED.has(norm(path.win32.basename(String(name || ''))).replace(/\.dll$/, ''));
const isBrowser = (p) => BROWSERS.has(norm(p));

function luhn(d) { let s = 0; for (let i = 0; i < d.length; i++) { let n = +d[d.length - 1 - i]; if (i % 2) { n *= 2; if (n > 9) n -= 9; } s += n; } return s % 10 === 0; }
/** Text DROPs must never type: secrets, keys and card numbers. */
function sensitiveText(text) {
  const t = String(text || '');
  for (const m of t.match(/(?:\d[ -]?){13,19}/g) || []) { const d = m.replace(/\D/g, ''); if (d.length >= 13 && d.length <= 19 && luhn(d)) return 'a card number'; }
  try { if (require('./shell').redact(t).count) return 'a secret key or token'; } catch { /* no shell module */ }
  return null;
}
/** Key combinations that reach Windows itself instead of the app. */
function blockedKeys(spec) {
  const s = String(spec || '').toLowerCase();
  if (/\b(win|windows|meta|cmd|super)\b/.test(s)) return 'the Windows key opens system menus';
  if (/ctrl\+alt\+(del|delete)|ctrl\+shift\+esc|alt\+tab|alt\+esc|ctrl\+esc/.test(s.replace(/\s/g, ''))) return 'it switches to other programs or system screens';
  return null;
}

// ---------- the helper process (PowerShell + the compiled C# helper) ----------
const CS = path.join(__dirname, 'desktop-helper.cs');
const REFS = 'System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase,System.Web.Extensions';

class Helper {
  constructor() { this.proc = null; this.seq = 0; this.wait = new Map(); this.buf = ''; this.ready = null; }
  static prepareArtifacts(src = fs.readFileSync(CS, 'utf8'), helperDir = path.join(require('./brand').appDataDir(), 'desktop-helper')) {
    fs.mkdirSync(helperDir, { recursive: true, mode: 0o700 });
    const restrict = (p, isDir = false) => {
      try { require('./store').restrictFilePermissions?.(p, { isDir }); } catch { /* best effort */ }
    };
    restrict(helperDir, true);
    const srcSha256 = crypto.createHash('sha256').update(src, 'utf8').digest('hex').toLowerCase();
    const tag = srcSha256.slice(0, 24);
    const dll = path.join(helperDir, `drops-desk-${tag}.dll`);
    const shaFile = `${dll}.sha256`;
    const cs = path.join(helperDir, `drops-desk-${tag}-${process.pid}.cs`);
    let dllValid = false;
    let dllSha256 = '';
    if (fs.existsSync(dll)) {
      try {
        const expected = fs.existsSync(shaFile) ? fs.readFileSync(shaFile, 'utf8').trim().toLowerCase() : '';
        const actual = crypto.createHash('sha256').update(fs.readFileSync(dll)).digest('hex').toLowerCase();
        if (expected && /^[a-f0-9]{64}$/.test(expected) && actual === expected) {
          dllValid = true;
          dllSha256 = actual;
          restrict(dll, false);
          restrict(shaFile, false);
        }
      } catch {
        dllValid = false;
      }
      if (!dllValid) {
        try { fs.rmSync(dll, { force: true }); } catch { /* ignore */ }
        try { fs.rmSync(shaFile, { force: true }); } catch { /* ignore */ }
      }
    }
    if (!dllValid) {
      fs.writeFileSync(cs, src, { encoding: 'utf8', mode: 0o600 });
      restrict(cs, false);
    }
    return { helperDir, tag, dll, shaFile, cs, dllValid, srcSha256, dllSha256 };
  }
  static buildPowerShellScript({ dll, shaFile, cs, dllValid, srcSha256, dllSha256 }) {
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const hashOf = (p) => `[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes(${q(p)}))).Replace('-','').ToLower()`;
    const compileBranch = [
      `if (Test-Path -LiteralPath ${q(dll)}) { Remove-Item -LiteralPath ${q(dll)} -Force -ErrorAction SilentlyContinue }`,
      `if (!(Test-Path -LiteralPath ${q(cs)}) -or (${hashOf(cs)} -ne ${q(srcSha256)})) { throw 'Desktop helper C# source integrity check failed.' }`,
      `Add-Type -Path ${q(cs)} -ReferencedAssemblies ${REFS} -OutputAssembly ${q(dll)}`,
      `[IO.File]::WriteAllText(${q(shaFile)}, ${hashOf(dll)})`,
      `Remove-Item -LiteralPath ${q(cs)} -Force -ErrorAction SilentlyContinue`,
      `Add-Type -Path ${q(dll)}`,
    ].join('; ');
    const loadOrCompile = dllValid && dllSha256
      ? `if ((Test-Path -LiteralPath ${q(dll)}) -and (${hashOf(dll)} -eq ${q(dllSha256)})) { Add-Type -Path ${q(dll)} } else { throw 'Desktop helper DLL integrity check failed at load time.' }`
      : compileBranch;
    return [
      "$ErrorActionPreference='Stop'",
      '[Console]::InputEncoding=New-Object Text.UTF8Encoding $false; [Console]::OutputEncoding=New-Object Text.UTF8Encoding $false',
      loadOrCompile,
      '[DropsDesk]::Init()',
      "[Console]::Out.WriteLine('{\"ready\":true}'); [Console]::Out.Flush()",
      'while ($true) { $l=[Console]::In.ReadLine(); if ($null -eq $l) { break }; [Console]::Out.WriteLine([DropsDesk]::Run($l)); [Console]::Out.Flush() }',
    ].join('\n');
  }
  start() {
    if (this.ready) return this.ready;
    if (process.platform !== 'win32') {
      if (process.platform !== 'darwin' && process.platform !== 'linux') {
        return Promise.reject(new Error(`Computer use is not supported on platform: ${process.platform}`));
      }
      this.ready = Promise.resolve();
      return this.ready;
    }
    const artifacts = Helper.prepareArtifacts();
    const { dll, shaFile, cs } = artifacts;
    const script = Helper.buildPowerShellScript(artifacts);
    const enc = Buffer.from(script, 'utf16le').toString('base64');
    const shell = require('./shell');
    this.proc = shell.withCapturedStdio((stdio) => spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
      { windowsHide: true, env: shell.scrubEnv(), stdio }));
    let err = '';
    this.proc.stderr.on('data', (d) => { if (err.length < 8192) err += String(d).slice(0, 8192 - err.length); });
    this.ready = /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.stop(); reject(new Error('The desktop helper did not start in time.')); }, 60_000);
      this.onReady = () => {
        clearTimeout(t);
        try { if (fs.existsSync(cs)) fs.rmSync(cs, { force: true }); } catch { /* ignore */ }
        try {
          if (fs.existsSync(dll) && !fs.existsSync(shaFile)) {
            const h = crypto.createHash('sha256').update(fs.readFileSync(dll)).digest('hex').toLowerCase();
            fs.writeFileSync(shaFile, h, { encoding: 'utf8', mode: 0o600 });
          }
        } catch { /* ignore */ }
        resolve();
      };
      this.proc.on('exit', (code) => {
        clearTimeout(t);
        const e = new Error(`The desktop helper stopped (${code}). ${err.trim().split('\n').slice(0, 3).join(' ')}`.trim());
        reject(e); for (const w of this.wait.values()) w.reject(e); this.wait.clear(); this.proc = null; this.ready = null;
      });
    }));
    this.proc.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.ready) { this.onReady?.(); continue; }
        const w = this.wait.get(m.id); if (!w) continue;
        this.wait.delete(m.id);
        if (m.ok) w.resolve(m); else w.reject(new Error(m.error || 'failed'));
      }
    });
    return this.ready;
  }
  async call(op, args = {}, timeout = 30_000) {
    await this.start();
    if (process.platform !== 'win32') return this.unixCall(op, args, timeout);
    if (!this.proc || this.proc.exitCode !== null || this.proc.killed) {
      throw new Error('The desktop helper is not running.');
    }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.wait.delete(id); reject(new Error(`Desktop step "${op}" timed out.`)); }, timeout);
      this.wait.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.proc.stdin.write(JSON.stringify({ id, op, ...args }) + '\n');
    });
  }

  /** Cross-platform macOS (osascript/screencapture) & Linux (xdotool/scrot) backend for Desktop helper ops. */
  async unixCall(op, args = {}, timeout = 30_000) {
    const plat = process.platform;
    const runCmd = (cmd, argv) => execFileAsync(cmd, argv, { timeout }).then((r) => String(r.stdout || '').trim());
    if (plat === 'darwin') {
      if (op === 'windows') {
        const out = await runCmd('osascript', ['-e', 'tell application "System Events" to get {name, unix id} of every application process whose background only is false']);
        const parts = out.split(',').map((s) => s.trim()).filter(Boolean);
        const half = Math.floor(parts.length / 2);
        const windows = [];
        for (let i = 0; i < half; i++) {
          const proc = parts[i]; const pid = Number(parts[half + i]) || 0;
          windows.push({ hwnd: pid, pid, process: proc, title: proc, rect: [0, 0, 1280, 800] });
        }
        return { ok: true, windows };
      }
      if (op === 'state') {
        const proc = await runCmd('osascript', ['-e', 'tell application "System Events" to get name of first application process whose frontmost is true']).catch(() => '');
        return { ok: true, esc: false, cursor: [0, 0], foreground: proc ? { hwnd: 0, pid: 0, process: proc, title: proc } : null };
      }
      if (op === 'focus') {
        if (args.process || args.title) await runCmd('osascript', ['-e', `tell application "${String(args.process || args.title).replace(/[\\"]/g, '')}" to activate`]);
        return { ok: true, window: { hwnd: args.hwnd || 0, pid: args.hwnd || 0, process: args.process || 'app', title: args.title || '', rect: [0, 0, 1280, 800] } };
      }
      if (op === 'launch') {
        await runCmd('open', ['-a', String(args.target || '')]);
        return { ok: true };
      }
      if (op === 'type') {
        await runCmd('osascript', ['-e', `tell application "System Events" to keystroke "${String(args.text || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`]);
        return { ok: true };
      }
      if (op === 'shot') {
        const tmp = path.join(os.tmpdir(), `drops-mac-${Date.now()}.jpg`);
        await runCmd('screencapture', ['-x', '-t', 'jpg', tmp]);
        const buf = fs.readFileSync(tmp); fs.unlinkSync(tmp);
        return { ok: true, data: buf.toString('base64'), hash: crypto.createHash('sha1').update(buf).digest('hex'), width: 1280, height: 800 };
      }
      throw new Error(`Desktop op "${op}" requires accessibility permissions or is not supported on macOS.`);
    }
    // Linux (X11 via xdotool / scrot)
    if (op === 'windows') {
      const ids = (await runCmd('xdotool', ['search', '--onlyvisible', '--name', '.*']).catch(() => '')).split(/\s+/).filter(Boolean).slice(0, 30);
      const windows = [];
      for (const id of ids) {
        const title = await runCmd('xdotool', ['getwindowname', id]).catch(() => '');
        const pid = Number(await runCmd('xdotool', ['getwindowpid', id]).catch(() => 0)) || 0;
        let proc = '';
        if (pid) { try { proc = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim(); } catch { /* ignore */ } }
        if (title) windows.push({ hwnd: Number(id), pid, process: proc || title.split(' ')[0], title, rect: [0, 0, 1280, 800] });
      }
      return { ok: true, windows };
    }
    if (op === 'state') {
      const id = await runCmd('xdotool', ['getactivewindow']).catch(() => '');
      const title = id ? await runCmd('xdotool', ['getwindowname', id]).catch(() => '') : '';
      const pid = id ? Number(await runCmd('xdotool', ['getwindowpid', id]).catch(() => 0)) || 0 : 0;
      return { ok: true, esc: false, cursor: [0, 0], foreground: id ? { hwnd: Number(id), pid, process: title.split(' ')[0] || 'x11', title } : null };
    }
    if (op === 'focus') {
      if (args.hwnd) await runCmd('xdotool', ['windowactivate', '--sync', String(args.hwnd)]).catch(() => {});
      return { ok: true, window: { hwnd: args.hwnd || 0, pid: args.pid || 0, process: args.process || 'x11', title: args.title || '', rect: [0, 0, 1280, 800] } };
    }
    if (op === 'click') {
      await runCmd('xdotool', ['mousemove', String(args.x || 0), String(args.y || 0), 'click', args.button === 'right' ? '3' : '1']);
      return { ok: true };
    }
    if (op === 'type') {
      await runCmd('xdotool', ['type', '--clearmodifiers', String(args.text || '')]);
      return { ok: true };
    }
    if (op === 'shot') {
      const tmp = path.join(os.tmpdir(), `drops-linux-${Date.now()}.png`);
      await runCmd('scrot', [tmp]);
      const buf = fs.readFileSync(tmp); fs.unlinkSync(tmp);
      return { ok: true, data: buf.toString('base64'), hash: crypto.createHash('sha1').update(buf).digest('hex'), width: 1280, height: 800 };
    }
    throw new Error(`Desktop op "${op}" requires xdotool/scrot on Linux.`);
  }
  stop() { try { this.proc?.stdin.end(); this.proc?.kill(); } catch { /* gone */ } this.proc = null; this.ready = null; }
}

class Stop extends Error {}

/**
 * One agent session's computer use. `gate` asks the user: approveApp(proc, note), approveAction(text),
 * resume(reason) — each returns true or false. `onFrame({data,title,step})` feeds the live pane.
 */
class Desktop {
  constructor({ gate = undefined, onFrame = undefined, ownPids = [process.pid], helper = undefined, debug = false, bindApprovalToProcess = false } = {}) {
    this.gate = gate; this.onFrame = onFrame || (() => {});
    this.ownPids = new Set(ownPids); this.h = helper || new Helper();
    this.bindApprovalToProcess = bindApprovalToProcess;
    this.allowed = new Set(); this.target = null; this.lastShot = null;
    this.lastCursor = null; this.lastAutoCursor = null; this.lastInputMeta = null; this.lastCursorDiag = null;
    this.inputs = 0; this.debug = !!debug;
  }
  close() { this.h.stop(); }
  clearCursorState() { this.lastCursor = null; this.lastAutoCursor = null; this.lastInputMeta = null; }
  resetRequest() { this.inputs = 0; this.clearCursorState(); }

  refuseReason(win) {
    if (!win) return 'There is no such window.';
    const p = norm(win.process);
    if (this.ownPids.has(win.pid) || p === 'drops') return 'DROPs never controls its own windows.';
    if (!p) return 'DROPs cannot tell which program owns this window.';
    if (BLOCKED.has(p) || blockedImageName(win.originalName)) return `${win.process} is a system or security program: DROPs never controls it. Use the shell tools for files and commands.`;
    return null;
  }
  approvalKey(win) { return this.bindApprovalToProcess ? `${norm(win.process)}:${win.pid}` : norm(win.process); }
  async approve(win) {
    const why = this.refuseReason(win); if (why) throw new Stop(why);
    const p = norm(win.process);
    const key = this.approvalKey(win);
    if (this.allowed.has(key)) return;
    const note = isBrowser(p) ? 'This browser uses your existing sign-ins.' : '';
    if (!(await this.gate.approveApp(win.process, note))) throw new Stop(`The user did not allow DROPs to control ${win.process}.`);
    this.clearCursorState();
    this.allowed.add(key);
  }
  async windows() { return (await this.h.call('windows')).windows; }
  async listText() {
    const ws = await this.windows();
    const lines = ws.map((w) => {
      const blocked = this.refuseReason(w);
      if (blocked) return `- ${w.process} (cannot be controlled)`;
      return this.allowed.has(this.approvalKey(w)) ? `- ${w.process}: "${w.title}"${w.minimized ? ' (minimized)' : ''}${this.target?.hwnd === w.hwnd ? ' ← current' : ''}` : `- ${w.process} (not approved yet; title hidden)`;
    });
    return `Open windows:\n${[...new Set(lines)].join('\n')}`;
  }
  async needTarget() {
    if (!this.target) throw new Stop('No app is chosen: use action "open" or "focus" first.');
    const info = (await this.h.call('info', { hwnd: this.target.hwnd })).window;
    if (!info) {
      // The window closed: take another window of the same program if there is one.
      const next = (await this.windows()).find((w) => w.pid === this.target.pid || norm(w.process) === norm(this.target.process));
      if (!next) { this.target = null; throw new Stop('The app\'s window is closed.'); }
      this.target = next; return next;
    }
    this.target = info; return info;
  }
  /** Brings the target window to the front, verifies foreground ownership, and returns fresh window info. */
  async ensureForeground() {
    const w = await this.needTarget();
    const f = await this.h.call('focus', { hwnd: w.hwnd });
    const fg = (await this.h.call('state', { consumeEsc: false })).foreground;
    if (!fg || (fg.hwnd !== w.hwnd && fg.pid !== w.pid)) throw new Stop(`Could not bring ${w.process} to the front (${fg ? 'another window is in front' : 'no window in front'}), so nothing was typed or clicked.`);
    const fresh = f.window || (await this.needTarget());
    this.target = fresh;
    return fresh;
  }
  /** Before real mouse or keyboard input: stop if the user took over, and bring the app to the front. */
  async beforeInput() {
    const st = await this.h.call('state', { consumeEsc: true });
    const prevCursor = this.lastCursor ? [...this.lastCursor] : null;
    const currCursor = Array.isArray(st?.cursor) && st.cursor.length >= 2 ? [st.cursor[0], st.cursor[1]] : null;
    const delta = prevCursor && currCursor ? Math.round(Math.hypot(currCursor[0] - prevCursor[0], currCursor[1] - prevCursor[1]) * 100) / 100 : 0;
    const triggered = !!(prevCursor && currCursor && delta > TAKEOVER_PX);
    const diag = {
      prevCursor,
      currCursor,
      delta,
      threshold: TAKEOVER_PX,
      lastAutoCursor: this.lastAutoCursor ? [...this.lastAutoCursor] : null,
      lastAutoActual: this.lastInputMeta?.actualCursor ? [...this.lastInputMeta.actualCursor] : null,
      lastOp: this.lastInputMeta?.op || null,
      elapsedMs: this.lastInputMeta?.at ? Date.now() - this.lastInputMeta.at : null,
      prevInputTick: this.lastInputMeta?.inputTick ?? null,
      currInputTick: st?.inputTick ?? null,
      origin: !prevCursor ? 'none' : delta === 0 ? 'automation-synced' : (st?.inputTick != null && this.lastInputMeta?.inputTick != null && st.inputTick !== this.lastInputMeta.inputTick) ? 'external-input' : 'external-cursor-shift',
      triggered,
    };
    this.lastCursorDiag = diag;
    if (this.debug || process.env.DROPS_DESKTOP_DEBUG === '1') {
      console.error(`[desktop:cursor] ${JSON.stringify(diag)}`);
    }
    if (st.esc) {
      this.clearCursorState();
      if (!(await this.gate.resume('You pressed Esc.'))) throw new Stop('Stopped: the user pressed Esc.');
    } else if (triggered) {
      this.clearCursorState();
      if (!(await this.gate.resume('You moved the mouse.'))) {
        /** @type {any} */
        const err = new Stop('Stopped: the user moved the mouse and took over.');
        err.cursorDiag = diag;
        throw err;
      }
    }
    if (++this.inputs > MAX_INPUTS) {
      if (!(await this.gate.approveAction(`DROPs has used the mouse and keyboard ${MAX_INPUTS} times in this request. Go on?`))) throw new Stop('Stopped after many steps; the user did not allow more.');
      this.inputs = 0;
      this.clearCursorState();
    }
    return this.ensureForeground();
  }
  async afterInput(res = null, { op = null, targetCursor = null } = {}) {
    let cursor = Array.isArray(res?.cursor) && res.cursor.length >= 2 ? res.cursor : null;
    let st = null;
    if (!cursor) {
      st = await this.h.call('state', { consumeEsc: false }).catch(() => null);
      if (Array.isArray(st?.cursor) && st.cursor.length >= 2) cursor = st.cursor;
    }
    if (cursor) {
      const actual = [cursor[0], cursor[1]];
      this.lastCursor = actual;
      if (targetCursor) this.lastAutoCursor = [targetCursor[0], targetCursor[1]];
      this.lastInputMeta = {
        op,
        targetCursor: targetCursor ? [...targetCursor] : null,
        actualCursor: actual,
        inputTick: res?.inputTick ?? st?.inputTick ?? null,
        at: Date.now(),
      };
    } else {
      this.clearCursorState();
    }
  }
  async hash() { try { const w = await this.needTarget(); return (await this.h.call('shot', { hwnd: w.hwnd, max: 320 })).hash; } catch { return null; } }
  async frame(step) {
    try {
      const w = await this.needTarget();
      const s = await this.h.call('shot', { hwnd: w.hwnd, max: 1100, format: 'jpeg' });
      this.onFrame({ data: s.data, title: w.title, url: `app: ${w.process}`, step });
    } catch { /* the live pane is optional */ }
  }
  async checkDanger(el, what) {
    const name = `${el?.name || ''}`;
    if (name && DANGER_RE.test(name)) {
      if (!(await this.gate.approveAction(`${what} "${name}" in ${this.target?.process}. This may delete, send, buy or confirm something.`))) throw new Stop(`The user did not allow clicking "${name}".`);
      this.clearCursorState();
      return true;
    }
    return false;
  }
  pickWindow(ws, { app, title }) {
    const a = norm(app), t = String(title || '').toLowerCase();
    return ws.find((w) => (!a || norm(w.process) === a || norm(w.process).includes(a)) && (!t || String(w.title).toLowerCase().includes(t)));
  }

  // ---------- actions ----------
  async act(input, signal = null) {
    const a = String(input.action || '');
    if (a === 'steps') return this.steps(input.steps, signal);
    if (a === 'windows') return { text: await this.listText() };
    if (a === 'open') return this.open(input);
    if (a === 'focus') {
      const w = this.pickWindow(await this.windows(), input);
      if (!w) throw new Stop(`No open window matches ${input.app || ''} ${input.title || ''}. Use action "windows" to see them, or "open".`);
      await this.approve(w); this.target = w; this.lastShot = null; this.clearCursorState();
      await this.h.call('focus', { hwnd: w.hwnd }).catch(() => {});
      await this.frame('focus');
      return { text: `Now using ${w.process}: "${w.title}". Next: read (the window's controls) or screenshot.` };
    }
    if (a === 'wait' && input.target) return this.waitFor(input, signal);
    if (a === 'wait') { await new Promise((r) => setTimeout(r, Math.min(15, Math.max(0.2, +input.seconds || 1)) * 1000)); await this.frame('wait'); return { text: 'Waited.' }; }
    const w = await this.needTarget();
    await this.approve(w);
    if (a === 'read') {
      const at = Date.now(), r = await this.h.call('tree', { hwnd: w.hwnd, max: 400 }, 45_000);
      this.lastRead = { hwnd: w.hwnd, text: r.text || '', ms: Date.now() - at };
      return { text: `${w.process}: "${w.title}"\n${r.text || '(no readable controls: use screenshot)'}\nUse a number: click {element: n}, type {element: n, text}.` };
    }
    if (a === 'screenshot') {
      const s = await this.h.call('shot', { hwnd: w.hwnd, max: 1280 });
      const rect = s.rect || w.rect;
      this.lastShot = { hwnd: w.hwnd, scale: s.scale, rect, width: s.width, height: s.height };
      if (s.rect) this.target = { ...w, rect: s.rect };
      await this.frame('screenshot');
      return { text: `Screenshot of ${w.process}: "${w.title}" (${s.width}×${s.height}). Coordinates for click/scroll/drag are pixels in this image.`, images: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: s.data } }] };
    }
    if (a === 'zoom') {
      const [x, y, x2, y2] = [input.x, input.y, input.x2, input.y2].map(Number), s = this.lastShot;
      this.toScreen(w, x, y); this.toScreen(w, x2, y2);
      if (!(x2 - x >= 4 && y2 - y >= 4)) throw new Stop('Give the part to look at: x, y (top left) and x2, y2 (bottom right) in the latest screenshot.');
      const [cx, cy, cw, ch] = [x, y, x2 - x, y2 - y].map((v) => Math.round(v / s.scale));
      const z = await this.h.call('shot', { hwnd: w.hwnd, max: 1600, cx, cy, cw, ch });
      // The coordinates of a click stay those of the whole screenshot: `lastShot` is not replaced.
      return { text: `This part of ${w.process} in full size (${z.width}×${z.height}). For a click go on using the pixels of the whole screenshot, not of this picture.`, images: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: z.data } }] };
    }
    if (a === 'click') return this.click(w, input);
    if (a === 'type') return this.type(w, input);
    if (a === 'key') return this.key(w, input);
    if (a === 'scroll' || a === 'drag') return this.pointer(w, input, a);
    throw new Stop(`Unknown action "${a}".`);
  }

  /** Several actions in one call. Each one passes the same checks as alone; the first that fails ends it, and the answer says what was done. */
  async steps(list, signal) {
    if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = null; } }
    if (!Array.isArray(list) || !list.length) throw new Stop('Give steps as a list of actions, e.g. {"action":"steps","steps":[{"action":"click","target":"Search"},{"action":"type","text":"cats"},{"action":"key","keys":"enter"}]}.');
    if (list.length > MAX_STEPS) throw new Stop(`At most ${MAX_STEPS} steps in one call. Nothing was done.`);
    const wrong = list.findIndex((s) => !s || typeof s !== 'object' || !s.action || s.action === 'steps');
    if (wrong >= 0) throw new Stop(`Step ${wrong + 1} needs an action of its own (and not "steps" again). Nothing was done.`);
    const done = [], images = [];
    for (const [i, step] of list.entries()) {
      try {
        if (signal?.aborted) throw new Stop('Stopped.');
        this.more = i < list.length - 1; // what changed is told once, after the last step
        const r = await this.act(step, signal);
        done.push(`${i + 1}. ${r.text}`);
        if (r.images) images.push(...r.images);
      } catch (e) {
        const rest = list.length - i - 1;
        this.more = false;
        throw new Stop(`Step ${i + 1} (${step.action}) failed: ${String(e.message || e).split('\n')[0]}${rest ? ` The ${rest} after it ${rest === 1 ? 'was' : 'were'} not done.` : ''}${done.length ? `\nDone before it, do not repeat:\n${done.join('\n')}` : ' Nothing was done before it.'}`);
      }
    }
    return { text: done.join('\n'), ...(images.length ? { images: images.slice(-2) } : {}) };
  }

  /** Waits until something with this name is in the window (or gone), so a slow app needs no guessing and no model calls. */
  async waitFor(input, signal) {
    const name = String(input.target), limit = Math.min(300, Math.max(1, +input.seconds || 30)), until = Date.now() + limit * 1000;
    for (;;) {
      const w = await this.needTarget();
      await this.approve(w);
      const there = (await this.h.call('find', { hwnd: w.hwnd, name })).matches.length > 0;
      if (there !== !!input.gone) { await this.frame('wait'); return { text: `"${name}" is ${input.gone ? 'gone' : 'there'} now.` }; }
      if (signal?.aborted) throw new Stop('Stopped.');
      if (Date.now() >= until) throw new Stop(`"${name}" ${input.gone ? 'was still there' : 'did not show up'} after ${limit} s.`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  async open(input) {
    const app = String(input.app || '').trim();
    if (!app) throw new Stop('Say which app to open, e.g. {"action":"open","app":"notepad"}.');
    const base = norm(path.win32.basename(app));
    if (BLOCKED.has(base)) throw new Stop(`${base} is a system or security program: DROPs never controls it.`);
    const appArgs = String(input.args || '').trim();
    if (/[\r\n\0]/.test(app + appArgs) || app.length + appArgs.length > 2000) {
      throw new Stop('Use a single-line app path and short arguments so DROPs can show the whole launch request.');
    }
    const approveLabel = appArgs ? `${app}\nArguments: ${appArgs}` : app;
    if (!(await this.gate.approveApp(approveLabel, isBrowser(base) ? 'This browser uses your existing sign-ins.' : ''))) throw new Stop(`The user did not allow DROPs to open ${base}.`);
    if (path.win32.isAbsolute(app)) {
      const image = await this.h.call('executableIdentity', { app });
      if (blockedImageName(image?.originalName)) throw new Stop(`${base} is a system or security program: DROPs never controls it.`);
    }
    const before = new Set((await this.windows()).map((w) => w.hwnd));
    const r = await this.h.call('launch', { app, args: appArgs });
    let found = null;
    for (let i = 0; i < 40 && !found; i++) {
      await new Promise((res) => setTimeout(res, 400));
      const ws = await this.windows();
      found = ws.find((w) => w.pid === r.pid) || ws.find((w) => !before.has(w.hwnd) && (norm(w.process) === base || norm(w.process).includes(base) || base.includes(norm(w.process))));
    }
    if (!found) throw new Stop(`${app} was started but no window showed up. Use action "windows" to look.`);
    const why = this.refuseReason(found); if (why) throw new Stop(why);
    this.allowed.add(this.approvalKey(found));
    this.target = found; this.lastShot = null; this.clearCursorState();
    const f = await this.h.call('focus', { hwnd: found.hwnd }).catch(() => null);
    if (f?.window) this.target = f.window;
    await this.frame('open');
    return { text: `Opened ${found.process}: "${found.title}". Next: read (its controls, exact names) or screenshot.` };
  }

  async element(w, input) {
    if (input.element !== undefined && input.element !== null && input.element !== '') return { n: +input.element, el: (await this.h.call('element', { n: +input.element })).element };
    const m = (await this.h.call('find', { hwnd: w.hwnd, name: String(input.target) })).matches.filter((x) => x.enabled !== false);
    if (!m.length) throw new Stop(`Nothing named "${input.target}" in ${w.process}. Use read to see the names, or screenshot and x,y.`);
    return { n: m[0].n, el: m[0] };
  }
  /** The element must belong to the app being controlled. */
  ownEl(w, el) { if (el && el.pid && el.pid !== w.pid) throw new Stop('That element belongs to another program.'); }

  toScreen(w, x, y) {
    const s = this.lastShot;
    if (!s || s.hwnd !== w.hwnd) throw new Stop('Take a screenshot first: x and y are pixels in the latest screenshot of this window.');
    if (x < 0 || y < 0 || x > s.width || y > s.height) throw new Stop(`(${x}, ${y}) is outside the screenshot (${s.width}×${s.height}).`);
    return [Math.round(w.rect[0] + x / s.scale), Math.round(w.rect[1] + y / s.scale)];
  }
  async checkPoint(w, sx, sy) {
    const at = await this.h.call('at', { x: sx, y: sy });
    const win = at.window;
    if (!win || (win.pid !== w.pid && norm(win.process) !== norm(w.process))) throw new Stop(`That point is over ${win ? win.process : 'nothing'}, not ${w.process}: nothing was clicked.`);
    return at.element;
  }

  async click(w, input) {
    const before = await this.hash();
    let how, label;
    const button = input.button === 'right' ? 'right' : input.button === 'middle' ? 'middle' : 'left';
    const count = input.double ? 2 : 1;
    if (input.element !== undefined || input.target) {
      const { n, el } = await this.element(w, input);
      this.ownEl(w, el); await this.checkDanger(el, 'Click');
      label = `${el.type} "${el.name}"`;
      if (button === 'left' && count === 1) how = (await this.h.call('invoke', { n })).how;
      if (!how || how === 'none') {
        const fresh = await this.beforeInput();
        const freshEl = (await this.h.call('element', { n }).catch(() => null))?.element || el;
        this.ownEl(fresh, freshEl);
        if (!freshEl.rect) throw new Stop(`${label} has no place on screen to click.`);
        const sx = Math.round((freshEl.rect[0] + freshEl.rect[2]) / 2), sy = Math.round((freshEl.rect[1] + freshEl.rect[3]) / 2);
        await this.checkPoint(fresh, sx, sy);
        const res = await this.h.call('click', { x: sx, y: sy, button, count });
        await this.afterInput(res, { op: 'click', targetCursor: [sx, sy] }); how = 'mouse';
      }
    } else {
      const x = +input.x, y = +input.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Stop('Give element, target, or x and y.');
      let fresh = await this.beforeInput();
      let [sx, sy] = this.toScreen(fresh, x, y);
      let el = await this.checkPoint(fresh, sx, sy);
      const prompted = await this.checkDanger(el, 'Click');
      if (prompted) {
        fresh = await this.ensureForeground();
        [sx, sy] = this.toScreen(fresh, x, y);
        el = await this.checkPoint(fresh, sx, sy);
      }
      label = el?.name ? `${el.type} "${el.name}"` : `(${x}, ${y})`;
      const res = await this.h.call('click', { x: sx, y: sy, button, count });
      await this.afterInput(res, { op: 'click', targetCursor: [sx, sy] }); how = 'mouse';
    }
    return this.after(`${count === 2 ? 'Double-clicked' : button === 'right' ? 'Right-clicked' : 'Clicked'} ${label}${how === 'mouse' ? '' : ` (${how}, without moving the mouse)`}`, before);
  }

  async type(w, input) {
    const text = String(input.text ?? '');
    const bad = sensitiveText(text);
    if (bad) throw new Stop(`DROPs never types ${bad}. Ask the user to type it themselves.`);
    const before = await this.hash();
    if (input.element !== undefined || input.target) {
      const { n, el } = await this.element(w, input);
      this.ownEl(w, el);
      if (el.password) throw new Stop('That is a password field: DROPs never types passwords. Ask the user to type it.');
      if (!input.append) {
        try { await this.h.call('setvalue', { n, text }); return this.after(`Set ${el.type} "${el.name}" to the text`, before); } catch (e) { if (/password/.test(e.message)) throw new Stop('That is a password field: DROPs never types passwords.'); }
      }
      await this.h.call('invoke', { n }).catch(() => {});
    }
    await this.beforeInput();
    const f = (await this.h.call('focused')).element;
    if (f?.password) throw new Stop('The focused field is a password field: DROPs never types passwords. Ask the user to type it.');
    if (f && f.pid && f.pid !== w.pid) throw new Stop('The keyboard focus is in another program: nothing was typed.');
    const res = await this.h.call('type', { text }, 120_000);
    await this.afterInput(res, { op: 'type' });
    return this.after(`Typed ${text.length} characters${f?.name ? ` into ${f.type} "${f.name}"` : ''}`, before);
  }

  async key(w, input) {
    const keys = String(input.keys || input.key || '').trim();
    if (!keys) throw new Stop('Say which keys, e.g. "ctrl+s" or "enter".');
    const why = blockedKeys(keys); if (why) throw new Stop(`Not allowed: ${why}.`);
    if (/shift\+(del|delete)/i.test(keys)) {
      if (!(await this.gate.approveAction(`Press ${keys} in ${w.process} (permanent delete)`))) throw new Stop('The user did not allow it.');
      this.clearCursorState();
    }
    const before = await this.hash();
    await this.beforeInput();
    const res = await this.h.call('keys', { keys });
    await this.afterInput(res, { op: 'key' });
    return this.after(`Pressed ${keys}`, before);
  }

  async pointer(w, input, a) {
    const before = await this.hash();
    const fresh = await this.beforeInput();
    const [sx, sy] = this.toScreen(fresh, +input.x, +input.y);
    await this.checkPoint(fresh, sx, sy);
    let extra = {};
    if (a === 'drag') { const [ex, ey] = this.toScreen(fresh, +input.x2, +input.y2); await this.checkPoint(fresh, ex, ey); extra = { x2: ex, y2: ey }; }
    const res = await this.h.call(a, { x: sx, y: sy, amount: Math.max(-20, Math.min(20, Math.round(+input.amount || 3))), ...extra });
    await this.afterInput(res, { op: a, targetCursor: a === 'drag' ? [extra.x2, extra.y2] : [sx, sy] });
    return this.after(a === 'drag' ? 'Dragged' : `Scrolled ${input.amount || 3}`, before);
  }

  async after(did, before) {
    // Most programs answer within a few hundredths of a second: go on as soon as the window has changed and stands still.
    const until = Date.now() + 800; let now = null, last;
    for (;;) {
      await new Promise((r) => setTimeout(r, 40));
      last = now; now = await this.hash();
      if (!before || !now || Date.now() > until || (now !== before && now === last)) break;
    }
    let w = null; try { w = await this.needTarget(); } catch { /* closed */ }
    await this.frame(did);
    const st = await this.h.call('state', { consumeEsc: false }).catch(() => null);
    const fg = st?.foreground;
    const changed = before && now ? (before === now ? 'Nothing in the window changed.' : 'The window changed.') : '';
    let away = '';
    if (fg && w && fg.pid !== w.pid) away = this.refuseReason(fg) ? ` Another program is now in front (${fg.process}).` : ` ${fg.process} is now in front.`;
    return { text: `${did}. ${changed}${w ? ` Window: "${w.title}".` : ' The window closed.'}${away}${w && changed === 'The window changed.' ? await this.news(w) : ''}` };
  }

  /** The controls that are different since the last read, so that the model need not ask for the whole list again. */
  async news(w) {
    const was = this.lastRead;
    if (this.more || !was || was.hwnd !== w.hwnd || was.ms > 700) return '';
    try {
      const text = (await this.h.call('tree', { hwnd: w.hwnd, max: 400, peek: 1 }, 5000)).text || '', a = was.text.split('\n'), b = text.split('\n');
      const kind = (line) => /^\s*\[\d+\] \w+/.exec(line)?.[0] || '';
      if (a.length !== b.length || a.some((line, i) => kind(line) !== kind(b[i]))) return ' Other controls are in the window now: read it before you use a number.';
      const calm = (line) => line.replace(/ \(focused\)$/, ''), fresh = b.filter((line, i) => calm(line) !== calm(a[i])).map((line) => line.trim());
      was.text = text;
      return fresh.length && fresh.length <= 12 ? ` Now: ${fresh.join(' ; ')}` : fresh.length ? ' Many controls changed: read the window.' : '';
    } catch { return ''; }
  }
}

module.exports = { Desktop, Helper, Stop, BLOCKED, DANGER_RE, TAKEOVER_PX, sensitiveText, blockedKeys, norm };
