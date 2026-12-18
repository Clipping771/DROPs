// @ts-check
// Interactive host terminal manager with node-pty (ConPTY / POSIX pty) and automatic child_process pipe fallback.
// Enforces environment sanitization (scrubEnv), multi-chunk secret redaction (createStreamRedactor),
// bounded history ring buffer, dynamic terminal resizing, and complete process-tree cleanup.
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const { detectHostShell, withCapturedStdio, scrubEnv, createStreamRedactor, redact, stripAnsi, killTree, killPosixTree } = require('./shell');

let _ptyMod = undefined;
function ensureMacSpawnHelperExecutable() {
  if (process.platform !== 'darwin') return;
  const fs = require('fs');
  try {
    const pkgDir = path.dirname(require.resolve('node-pty/package.json'));
    const candidates = [
      path.join(pkgDir, 'build', 'Release', 'spawn-helper'),
      path.join(pkgDir, 'prebuilds', `darwin-${process.arch}`, 'spawn-helper'),
      path.join(pkgDir, 'prebuilds', 'darwin-arm64', 'spawn-helper'),
      path.join(pkgDir, 'prebuilds', 'darwin-x64', 'spawn-helper'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        const mode = fs.statSync(p).mode;
        if ((mode & 0o111) === 0) fs.chmodSync(p, 0o755);
      }
    }
  } catch { /* best effort */ }
}
function loadNodePty() {
  if (_ptyMod !== undefined) return _ptyMod;
  try {
    ensureMacSpawnHelperExecutable();
    _ptyMod = require('node-pty');
  } catch {
    _ptyMod = null;
  }
  return _ptyMod;
}

const MAX_BUFFER_CHARS = 100_000;
const TRIM_BUFFER_CHARS = 80_000;
const clampCols = (c) => Math.max(20, Math.min(400, Math.floor(Number(c) || 100)));
const clampRows = (r) => Math.max(5, Math.min(200, Math.floor(Number(r) || 28)));
const pathKey = (p) => {
  const r = path.resolve(String(p || ''));
  return process.platform === 'win32' ? r.toLowerCase() : r;
};

class PtyTerminalManager {
  /**
   * @param {{ onData?: (chunk: string) => void, onExit?: (code: number) => void, flushMs?: number }} [opts]
   */
  constructor(opts = {}) {
    this.defaultOnData = opts.onData || null;
    this.defaultOnExit = opts.onExit || null;
    this.flushMs = opts.flushMs ?? 25;
    /** @type {any} */
    this.proc = null;
    /** @type {'pty' | 'pipe' | null} */
    this.backend = null;
    this.cwd = null;
    this.label = 'Shell';
    this.shellKind = '';
    this.pid = null;
    this.cols = 100;
    this.rows = 28;
    this.buffer = '';
    /** @type {{ push: (chunk: string | Buffer) => void, flush: () => void } | null} */
    this._redactor = null;
    this._stopping = false;
    this._seq = 0;
  }

  get running() {
    return !!(this.proc && !this._stopping);
  }

  /**
   * Starts or reuses an interactive terminal session in `cwd`.
   * @param {{ cwd: string, cols?: number, rows?: number, onData?: (chunk: string) => void, onExit?: (code: number) => void, forcePipe?: boolean }} opts
   */
  start(opts) {
    const dir = path.resolve(String(opts?.cwd || process.cwd()));
    const cols = clampCols(opts?.cols ?? this.cols);
    const rows = clampRows(opts?.rows ?? this.rows);
    const onData = opts?.onData || this.defaultOnData;
    const onExit = opts?.onExit || this.defaultOnExit;
    const sh = detectHostShell();

    if (this.running && this.cwd && pathKey(this.cwd) === pathKey(dir)) {
      if (opts?.cols || opts?.rows) this.resize(cols, rows);
      return {
        running: true,
        backend: this.backend,
        label: this.label,
        cwd: this.cwd,
        pid: this.pid,
        cols: this.cols,
        rows: this.rows,
      };
    }

    this.stop();

    const mySeq = ++this._seq;
    this._stopping = false;
    this.cwd = dir;
    this.label = sh.label;
    this.shellKind = sh.kind;
    this.cols = cols;
    this.rows = rows;

    const env = {
      ...scrubEnv(),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    };

    const emitRedacted = (text) => {
      if (!text || mySeq !== this._seq) return;
      this.buffer += text;
      let toEmit = text;
      // Re-redact the rolling tail of the buffer so secrets split across slow timed flushes
      // or ANSI cursor movement sequences cannot reassemble unredacted in the buffer or live stream.
      if (this.buffer.length > 0) {
        const tailStart = Math.max(0, this.buffer.length - 1024);
        const head = this.buffer.slice(0, tailStart);
        let tail = this.buffer.slice(tailStart);
        const rTail = redact(tail);
        const plainTail = stripAnsi(tail);
        const rPlain = plainTail !== tail ? redact(plainTail) : { text: tail, count: 0 };
        if (rPlain.count > rTail.count || (rPlain.count > 0 && rPlain.text.length < stripAnsi(rTail.text).length)) {
          tail = rPlain.text;
          toEmit = '[REDACTED]';
        } else if (rTail.count > 0) {
          tail = rTail.text;
          toEmit = redact(text).count > 0 ? redact(text).text : '[REDACTED]';
        }
        this.buffer = head + tail;
      }
      if (this.buffer.length > MAX_BUFFER_CHARS) {
        this.buffer = this.buffer.slice(-TRIM_BUFFER_CHARS);
      }
      try { onData?.(toEmit); } catch { /* ignore listener errors */ }
    };

    const redactor = createStreamRedactor(emitRedacted, { flushMs: this.flushMs, maxHold: 512 });
    this._redactor = redactor;

    const handleExit = (code) => {
      if (mySeq !== this._seq) return;
      try { redactor.flush(); } catch { /* ignore */ }
      this._cleanupConptyHandles(this.proc);
      this.proc = null;
      this.backend = null;
      this.pid = null;
      this._redactor = null;
      const exitCode = typeof code === 'number' && Number.isFinite(code) ? code : 0;
      const exitMsg = `\r\n[terminal exited: ${exitCode}]\r\n`;
      this.buffer += exitMsg;
      if (this.buffer.length > MAX_BUFFER_CHARS) this.buffer = this.buffer.slice(-TRIM_BUFFER_CHARS);
      try { onData?.(exitMsg); } catch { /* ignore */ }
      try { onExit?.(exitCode); } catch { /* ignore */ }
    };

    const pty = opts?.forcePipe ? null : loadNodePty();
    if (pty && typeof pty.spawn === 'function') {
      try {
        const ptyArgs = sh.kind === 'powershell' ? ['-NoLogo', '-NoProfile'] : sh.kind === 'cmd' ? ['/D', '/Q'] : ['-i'];
        const ptyProc = pty.spawn(sh.file, ptyArgs, {
          name: 'xterm-256color',
          cols,
          rows,
          cwd: dir,
          env,
          useConpty: true,
        });
        // Prevent node-pty WindowsPtyAgent from forking conpty_console_list_agent.js (which crashes with
        // AttachConsole failed and stalls 5s in headless/sandboxed consoles); we use killTree(pid) instead.
        // Also guard _outSocket and _inSocket with error listeners so immediate stop()-after-start() never
        // throws an unhandled ENOENT/EPIPE socket error.
        if (ptyProc._agent) {
          ptyProc._agent._outSocket?.on?.('error', () => {});
          ptyProc._agent._inSocket?.on?.('error', () => {});
          // ConPTY output runs through a worker thread that pipes it to a socket. When the terminal stops or
          // restarts, that pipe can be written after its far end closed: the worker throws EPIPE ("socket has
          // been ended by the other party"), and a worker error with no listener is an uncaught exception in
          // the main process. The terminal is going away at that point, so the error is expected and harmless.
          ptyProc._agent._conoutSocketWorker?._worker?.on?.('error', () => {});
          if (typeof ptyProc._agent._getConsoleProcessList === 'function') {
            ptyProc._agent._getConsoleProcessList = () => Promise.resolve([ptyProc.pid]);
          }
        }
        ptyProc._socket?.on?.('error', () => {});
        this.proc = ptyProc;
        this.backend = 'pty';
        this.pid = ptyProc.pid || null;
        ptyProc.onData((chunk) => {
          if (mySeq !== this._seq) return;
          redactor.push(String(chunk || ''));
        });
        ptyProc.onExit(({ exitCode }) => handleExit(exitCode));
        return {
          running: true,
          backend: 'pty',
          label: this.label,
          cwd: this.cwd,
          pid: this.pid,
          cols: this.cols,
          rows: this.rows,
        };
      } catch {
        // Fall through to stdio pipe fallback if ConPTY / pty allocation fails in restricted environments.
      }
    }

    const pipeArgs = sh.kind === 'powershell'
      ? ['-NoLogo', '-NoProfile', '-NoExit', '-Command', '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8']
      : sh.kind === 'cmd'
        ? ['/D', '/Q']
        : ['-i'];
    const child = withCapturedStdio((stdio) => spawn(sh.file, pipeArgs, {
      cwd: dir,
      stdio,
      windowsHide: true,
      detached: process.platform !== 'win32',
      env,
    }));
    this.proc = child;
    this.backend = 'pipe';
    this.pid = child.pid || null;
    const onPipeChunk = (d) => {
      if (mySeq !== this._seq) return;
      redactor.push(String(d || ''));
    };
    child.stdin?.on('error', () => {});
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});
    child.stdout?.on('data', onPipeChunk);
    child.stderr?.on('data', onPipeChunk);
    child.on('close', (code, sig) => handleExit(code ?? (sig ? 1 : 0)));
    child.on('error', () => handleExit(1));

    return {
      running: true,
      backend: 'pipe',
      label: this.label,
      cwd: this.cwd,
      pid: this.pid,
      cols: this.cols,
      rows: this.rows,
    };
  }

  /**
   * Writes raw terminal keystrokes or pasted text to the running shell.
   * @param {string} raw
   */
  write(raw) {
    if (!this.running || !this.proc) throw new Error('Terminal is not running.');
    const str = String(raw ?? '');
    if (!str) return true;
    if (this.backend === 'pty') {
      this.proc.write(str);
    } else {
      // In pipe mode, translate standalone carriage return from xterm Enter to platform newline.
      const normalized = str.replace(/\r(?!\n)/g, '\n');
      this.proc.stdin?.write(normalized);
    }
    return true;
  }

  /**
   * Writes a single command line followed by Enter (backward-compatible with `term:input`).
   * @param {string} line
   */
  inputLine(line) {
    if (!this.running || !this.proc) throw new Error('Terminal is not running.');
    const cmd = String(line ?? '');
    if (this.backend === 'pty') {
      this.proc.write(cmd + (process.platform === 'win32' ? '\r' : '\n'));
    } else {
      this.proc.stdin?.write(cmd + '\n');
    }
    return true;
  }

  /**
   * Resizes the active PTY terminal.
   * @param {number} cols
   * @param {number} rows
   */
  resize(cols, rows) {
    this.cols = clampCols(cols);
    this.rows = clampRows(rows);
    if (!this.running || !this.proc) return false;
    if (this.backend === 'pty' && typeof this.proc.resize === 'function') {
      try {
        this.proc.resize(this.cols, this.rows);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  /**
   * Sends Ctrl+C (\x03) interrupt to the active terminal.
   */
  interrupt() {
    if (!this.running || !this.proc) return false;
    try {
      if (this.backend === 'pty') this.proc.write('\x03');
      else this.proc.stdin?.write('\x03');
      return true;
    } catch {
      return false;
    }
  }

  status() {
    return {
      running: this.running,
      backend: this.backend,
      label: this.running ? this.label : detectHostShell().label,
      cwd: this.cwd,
      pid: this.pid,
      cols: this.cols,
      rows: this.rows,
    };
  }

  /**
   * Returns recent terminal output (with ANSI stripped when `plain: true`).
   */
  getOutput({ plain = false, maxChars = 20_000 } = {}) {
    const slice = this.buffer.slice(-Math.max(1, maxChars));
    return plain ? stripAnsi(slice) : slice;
  }

  _cleanupConptyHandles(proc) {
    if (!proc || !proc._agent) return;
    const agent = proc._agent;
    try { agent._outSocket?.on?.('error', () => {}); } catch { /* ignore */ }
    try { agent._inSocket?.on?.('error', () => {}); } catch { /* ignore */ }
    try { if (agent._closeTimeout) clearTimeout(agent._closeTimeout); } catch { /* ignore */ }
    try { agent._inSocket?.destroy?.(); } catch { /* ignore */ }
    try { agent._outSocket?.destroy?.(); } catch { /* ignore */ }
    try {
      const cw = agent._conoutSocketWorker;
      if (cw) {
        cw.dispose?.();
        cw._drainTimeout?.unref?.();
        cw._worker?.unref?.();
      }
    } catch { /* ignore */ }
  }

  _killProcessTreeSync(pid) {
    if (!pid || typeof pid !== 'number' || pid <= 0) return;
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 4000,
        });
      } catch {
        try { process.kill(pid); } catch { /* ignore */ }
      }
    } else {
      killPosixTree(pid);
    }
  }

  /**
   * Terminates the active terminal and its entire process tree immediately.
   */
  stop() {
    if (!this.proc) {
      this._stopping = false;
      return true;
    }
    this._stopping = true;
    this._seq++;
    const proc = this.proc;
    const backend = this.backend;
    const pid = this.pid || proc.pid;
    const redactor = this._redactor;

    this.proc = null;
    this.backend = null;
    this.pid = null;
    this.cwd = null;
    this._redactor = null;

    try { redactor?.flush(); } catch { /* ignore */ }

    if (backend === 'pty') {
      try {
        if (proc._agent && typeof proc._agent._getConsoleProcessList === 'function') {
          proc._agent._getConsoleProcessList = () => Promise.resolve([]);
        }
        // Kill the entire process tree synchronously BEFORE proc.kill() closes the ConPTY parent handle,
        // otherwise proc.kill() terminates the parent PID first and taskkill /T cannot find its children.
        if (pid) this._killProcessTreeSync(pid);
      } catch { /* ignore */ }
      try { proc.kill(); } catch { /* ignore */ }
      this._cleanupConptyHandles(proc);
    } else {
      if (pid) this._killProcessTreeSync(pid);
      try { killTree(proc); } catch { /* ignore */ }
    }

    this._stopping = false;
    return true;
  }
}

module.exports = {
  PtyTerminalManager,
  loadNodePty,
  clampCols,
  clampRows,
};
