// @ts-check
// Structured rotating JSONL logger and sanitized diagnostics exporter.
// Enforces pre-persistence secret redaction, home-directory masking, size and file-count retention limits,
// cross-process lock serialization, and restrictive NTFS/POSIX permissions.
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MB per JSONL file
const DEFAULT_MAX_FILES = 5; // drops.jsonl + drops.1.jsonl .. drops.4.jsonl
const SENSITIVE_KEY_RE = /(?:api[_-]?key|gemini[_-]?key|provider[_-]?key|access[_-]?key|private[_-]?key|secret|token|password|passwd|authorization|auth[_-]?header|cookie|credential)/i;
const SAFE_TOKEN_COUNT_KEY_RE = /^(?:max_?tokens(?:_?per_?task)?|input_?tokens|output_?tokens|prompt_?tokens(?:_?details)?|completion_?tokens(?:_?details)?|cached_?tokens|cache_?read_?input_?tokens|cache_?creation_?input_?tokens|total_?tokens|thoughts_?token_?count|candidates_?token_?count|prompt_?token_?count|cached_?content_?token_?count|token_?count|token_?limit|token_?budget)$/i;

function redactAndMaskHome(text) {
  let t = String(text ?? '');
  try {
    t = require('./shell').redact(t).text;
  } catch { /* fallback if shell is not loaded */ }
  const home = os.homedir();
  if (home) {
    const forward = home.replace(/\\/g, '/');
    const escaped = home.replace(/\\/g, '\\\\');
    for (const h of new Set([home, escaped, forward])) {
      if (h) t = t.split(h).join('~');
    }
  }
  return t;
}

/**
 * Deeply sanitizes arbitrary values for logs and diagnostics bundles:
 * - Redacts secrets via `shell.redact()`
 * - Masks `os.homedir()` as `~`
 * - Replaces values of sensitive keys (`apiKey`, `token`, `secret`, `password`, etc.) with `'[REDACTED]'`
 * - Handles circular references, throwing getters, Error instances, and depth/length limits safely.
 */
function sanitizeValue(val, depth = 0, seen = new WeakSet(), maxStringLen = 4000) {
  if (val == null || typeof val === 'boolean') return val;
  if (typeof val === 'number') return Number.isFinite(val) ? val : String(val);
  if (typeof val === 'bigint') return String(val);
  if (typeof val === 'string') return redactAndMaskHome(val).slice(0, maxStringLen);
  if (typeof val === 'symbol' || typeof val === 'function') return String(val);
  if (depth >= 7) return '[MaxDepth]';
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    return redactAndMaskHome(Buffer.from(val).toString('utf8')).slice(0, maxStringLen);
  }
  if (seen.has(val)) return '[Circular]';
  seen.add(val);
  try {
    if (val instanceof Error) {
      const errObj = /** @type {any} */ (val);
      return {
        name: String(val.name || 'Error'),
        message: redactAndMaskHome(val.message || '').slice(0, maxStringLen),
        ...(val.stack ? { stack: redactAndMaskHome(val.stack).slice(0, maxStringLen * 2) } : {}),
        ...(errObj.code !== undefined ? { code: String(errObj.code) } : {}),
      };
    }
    if (val instanceof Set) {
      return [...val].slice(0, 100).map((item) => sanitizeValue(item, depth + 1, seen, maxStringLen));
    }
    if (Array.isArray(val)) {
      return val.slice(0, 100).map((item) => sanitizeValue(item, depth + 1, seen, maxStringLen));
    }
    const targetObj = val instanceof Map ? Object.fromEntries(val) : val;
    const out = {};
    let keys;
    try { keys = Object.keys(targetObj); } catch { return '[Unreadable]'; }
    for (const k of keys.slice(0, 80)) {
      const cleanKey = redactAndMaskHome(k).slice(0, 120);
      if (SENSITIVE_KEY_RE.test(k) && !SAFE_TOKEN_COUNT_KEY_RE.test(k)) {
        out[cleanKey] = '[REDACTED]';
        continue;
      }
      let v;
      try { v = targetObj[k]; } catch { v = '[GetterError]'; }
      if (k === 'env' && v && typeof v === 'object' && !Array.isArray(v)) {
        const envOut = {};
        for (const ek of Object.keys(v).slice(0, 60)) {
          envOut[redactAndMaskHome(ek).slice(0, 120)] = '[REDACTED]';
        }
        out[cleanKey] = envOut;
      } else {
        out[cleanKey] = sanitizeValue(v, depth + 1, seen, maxStringLen);
      }
    }
    return out;
  } catch {
    return '[Unserializable]';
  } finally {
    seen.delete(val);
  }
}

class StructuredLogger {
  /**
   * @param {{ logDir?: string, fileName?: string, maxBytes?: number, maxFiles?: number, version?: string }} [opts]
   */
  constructor(opts = {}) {
    this.logDir = opts.logDir || null;
    this.fileName = opts.fileName || 'drops.jsonl';
    this.maxBytes = Math.max(1024, Number(opts.maxBytes) || DEFAULT_MAX_BYTES);
    this.maxFiles = Math.max(1, Math.min(20, Math.floor(Number(opts.maxFiles) || DEFAULT_MAX_FILES)));
    this.version = opts.version || '?';
    this._dirReady = false;
    this._currentBytes = -1;
  }

  /**
   * @param {{ dataDir?: string, logDir?: string, appVersion?: string, maxBytes?: number, maxFiles?: number }} [opts]
   */
  init({ dataDir, logDir, appVersion, maxBytes, maxFiles } = {}) {
    if (logDir) this.logDir = logDir;
    else if (dataDir) this.logDir = path.join(dataDir, 'logs');
    if (appVersion) this.version = appVersion;
    if (maxBytes !== undefined) this.maxBytes = Math.max(1024, Number(maxBytes) || DEFAULT_MAX_BYTES);
    if (maxFiles !== undefined) this.maxFiles = Math.max(1, Math.min(20, Math.floor(Number(maxFiles) || DEFAULT_MAX_FILES)));
    this._dirReady = false;
    this._currentBytes = -1;
    this._ensureDir();
    return this;
  }

  get activeFile() {
    return this.logDir ? path.join(this.logDir, this.fileName) : null;
  }

  rotatedFile(index) {
    if (!this.logDir) return null;
    if (index <= 0) return this.activeFile;
    const ext = path.extname(this.fileName) || '.jsonl';
    const base = this.fileName.slice(0, this.fileName.length - ext.length);
    return path.join(this.logDir, `${base}.${index}${ext}`);
  }

  _ensureDir() {
    if (!this.logDir) return false;
    if (!this._dirReady || !fs.existsSync(this.logDir)) {
      fs.mkdirSync(this.logDir, { recursive: true });
      try {
        require('./store').restrictFilePermissions(this.logDir, { isDir: true });
      } catch { /* best-effort during bootstrap */ }
      this._dirReady = true;
    }
    return true;
  }

  _withLock(fn) {
    const file = this.activeFile;
    if (!file) return null;
    return require('./store').withFileLockSync(file, fn);
  }

  _rotateIfNeeded(incomingBytes) {
    const file = this.activeFile;
    if (!file) return;
    if (this._currentBytes < 0) {
      try {
        if (fs.existsSync(file)) {
          const st = fs.statSync(file);
          this._currentBytes = st.size;
          // Heal an interrupted trailing line (missing trailing '\n') on startup recovery
          if (st.size > 0) {
            const fd = fs.openSync(file, 'r');
            try {
              const lastByte = Buffer.alloc(1);
              fs.readSync(fd, lastByte, 0, 1, st.size - 1);
              if (lastByte[0] !== 0x0a) {
                fs.appendFileSync(file, '\n', { encoding: 'utf8' });
                this._currentBytes += 1;
              }
            } finally {
              fs.closeSync(fd);
            }
          }
        } else {
          this._currentBytes = 0;
        }
      } catch {
        this._currentBytes = 0;
      }
    }
    if (this._currentBytes === 0 || this._currentBytes + incomingBytes <= this.maxBytes) return;

    // Delete or shift older rotated files so total files <= maxFiles
    const maxRotations = this.maxFiles - 1;
    if (maxRotations <= 0) {
      try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
      this._currentBytes = 0;
      return;
    }

    const oldest = this.rotatedFile(maxRotations);
    if (oldest && fs.existsSync(oldest)) {
      try { fs.rmSync(oldest, { force: true }); } catch { /* ignore */ }
    }

    for (let i = maxRotations - 1; i >= 1; i--) {
      const src = this.rotatedFile(i);
      const dst = this.rotatedFile(i + 1);
      if (src && dst && fs.existsSync(src)) {
        try { fs.renameSync(src, dst); } catch { /* ignore */ }
      }
    }

    const firstBackup = this.rotatedFile(1);
    if (firstBackup) {
      try { fs.renameSync(file, firstBackup); } catch { /* ignore */ }
    }

    // Prune any stray rotated files > maxRotations
    for (let i = maxRotations + 1; i <= 20; i++) {
      const extra = this.rotatedFile(i);
      if (extra && fs.existsSync(extra)) {
        try { fs.rmSync(extra, { force: true }); } catch { /* ignore */ }
      }
    }
    this._currentBytes = 0;
  }

  /**
   * Writes a single sanitized JSONL log entry synchronously under lock.
   * @param {'debug' | 'info' | 'warn' | 'error' | 'fatal'} level
   * @param {string} subsystem
   * @param {string} message
   * @param {any} [data]
   */
  log(level, subsystem, message, data = undefined) {
    if (!this.logDir) return null;
    const entry = {
      ts: new Date().toISOString(),
      level: String(level || 'info'),
      subsystem: redactAndMaskHome(subsystem || 'app').slice(0, 64),
      message: redactAndMaskHome(message || '').slice(0, 4000),
      ...(data !== undefined ? { data: sanitizeValue(data) } : {}),
      pid: process.pid,
      version: this.version,
    };
    return this.writeEntry(entry);
  }

  writeEntry(entry) {
    if (!this._ensureDir()) return null;
    const line = JSON.stringify(entry) + '\n';
    const byteLen = Buffer.byteLength(line, 'utf8');

    try {
      this._withLock(() => {
        this._currentBytes = -1;
        this._rotateIfNeeded(byteLen);
        const file = this.activeFile;
        if (!file) return;
        fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
        this._currentBytes = (this._currentBytes > 0 ? this._currentBytes : 0) + byteLen;
      });
      return entry;
    } catch {
      return null;
    }
  }

  debug(subsystem, message, data) { return this.log('debug', subsystem, message, data); }
  info(subsystem, message, data) { return this.log('info', subsystem, message, data); }
  warn(subsystem, message, data) { return this.log('warn', subsystem, message, data); }
  error(subsystem, message, data) { return this.log('error', subsystem, message, data); }
  fatal(subsystem, message, data) { return this.log('fatal', subsystem, message, data); }

  /**
   * Lists all existing log files in chronological order (newest first: `drops.jsonl`, `drops.1.jsonl`, ...).
   */
  listFiles() {
    if (!this.logDir || !fs.existsSync(this.logDir)) return [];
    const out = [];
    for (let i = 0; i < this.maxFiles; i++) {
      const f = this.rotatedFile(i);
      if (f && fs.existsSync(f)) out.push(f);
    }
    return out;
  }

  /**
   * Reads the most recent structured log entries across active and rotated JSONL files (newest last).
   * @param {{ limit?: number, level?: string, subsystem?: string }} [opts]
   */
  readRecent(opts = {}) {
    const limit = Math.max(1, Math.min(2000, Number(opts.limit) || 200));
    const files = this.listFiles(); // [drops.jsonl, drops.1.jsonl, ...]
    const collected = [];
    for (const f of files) {
      let raw = '';
      try { raw = fs.readFileSync(f, 'utf8'); } catch { continue; }
      const lines = raw.split(/\r?\n/).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (opts.level && parsed.level !== opts.level) continue;
          if (opts.subsystem && parsed.subsystem !== opts.subsystem) continue;
          collected.push(parsed);
          if (collected.length >= limit) break;
        } catch { /* skip malformed line */ }
      }
      if (collected.length >= limit) break;
    }
    return collected.reverse();
  }

  /**
   * Builds and optionally writes a sanitized diagnostics bundle JSON file.
   * All secrets, tokens, keys, and home-directory paths are scrubbed before persistence.
   * @param {{ destPath?: string | null, settings?: any, sessions?: any[], tasks?: any[], crashes?: any[], mcpStatus?: any[], maxLogEntries?: number }} [opts]
   */
  exportDiagnostics({ destPath = null, settings = {}, sessions = [], tasks = [], crashes = [], mcpStatus = [], maxLogEntries = 500 } = {}) {
    const bundle = {
      schema: 'drops-diagnostics-v1',
      generatedAt: new Date().toISOString(),
      app: {
        name: 'DROPs',
        version: this.version,
        platform: process.platform,
        release: os.release(),
        arch: process.arch,
        node: process.versions.node,
        electron: process.versions.electron || null,
        pid: process.pid,
        uptimeSec: Math.round(process.uptime()),
        memory: process.memoryUsage(),
      },
      settings: sanitizeValue(settings),
      mcpStatus: sanitizeValue(mcpStatus),
      sessionsSummary: (Array.isArray(sessions) ? sessions : []).slice(0, 100).map((s) => sanitizeValue({
        id: s?.id,
        title: s?.title,
        model: s?.model,
        mode: s?.mode,
        updated: s?.updated,
        pinned: !!s?.pinned,
        worktree: s?.worktree ? { branch: s.worktree.branch } : null,
        cost: s?.cost ?? s?.usage?.cost ?? 0,
      })),
      tasksSummary: (Array.isArray(tasks) ? tasks : []).slice(0, 100).map((t) => sanitizeValue({
        task_id: t?.task_id,
        session_id: t?.session_id,
        status: t?.status,
        created_at: t?.created_at,
        started_at: t?.started_at,
        completed_at: t?.completed_at,
        prompt: String(t?.prompt || '').slice(0, 240),
        error: t?.error || null,
      })),
      crashes: sanitizeValue((Array.isArray(crashes) ? crashes : []).slice(0, 30)),
      logs: sanitizeValue(this.readRecent({ limit: maxLogEntries })),
    };

    if (destPath) {
      const absDest = path.resolve(String(destPath));
      fs.mkdirSync(path.dirname(absDest), { recursive: true });
      const tmp = `${absDest}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(bundle, null, 2), { encoding: 'utf8', mode: 0o600 });
      try {
        fs.renameSync(tmp, absDest);
      } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
        throw e;
      }
      try {
        require('./store').restrictFilePermissions(absDest, { isDir: false, force: true });
      } catch { /* best-effort */ }
    }

    return bundle;
  }
}

const defaultLogger = new StructuredLogger();
const storage = require('./storage-queue');
const writeEntry = defaultLogger.writeEntry.bind(defaultLogger);
defaultLogger.writeEntry = (entry) => {
  if (!storage.enabled()) return writeEntry(entry);
  storage.run('writeEntry', entry).catch((error) => console.error('Could not write DROPs log:', error.message));
  return entry;
};
const flush = () => storage.enabled() ? storage.run('barrier') : Promise.resolve();


/**
 * For a failure DROPs carries on past (best-effort work): note it in the log instead of dropping it silently.
 * Use as `.catch(quiet('mcp', 'sync servers'))` or `catch (e) { quiet('tasks', 'restore task')(e); }`. Each spot logs
 * its first 3 failures, then every 100th, so a failure that repeats in a loop cannot flood the log.
 */
const quietCounts = new Map();
function quiet(subsystem, where) {
  return (err) => {
    try {
      const key = `${subsystem}:${where}`;
      const n = (quietCounts.get(key) || 0) + 1;
      quietCounts.set(key, n);
      if (n <= 3 || n % 100 === 0) defaultLogger.log('debug', subsystem, `${where} failed; carried on${n > 3 ? ` (${n} times)` : ''}`, { error: err });
    } catch { /* logging must never throw from an error handler */ }
  };
}

module.exports = {
  quiet,
  flush,
  StructuredLogger,
  logger: defaultLogger,
  sanitizeValue,
  redactAndMaskHome,
   init: (opts) => defaultLogger.init(opts),
  log: (level, sub, msg, data) => defaultLogger.log(level, sub, msg, data),
  debug: (sub, msg, data) => defaultLogger.debug(sub, msg, data),
  info: (sub, msg, data) => defaultLogger.info(sub, msg, data),
  warn: (sub, msg, data) => defaultLogger.warn(sub, msg, data),
  error: (sub, msg, data) => defaultLogger.error(sub, msg, data),
  fatal: (sub, msg, data) => defaultLogger.fatal(sub, msg, data),
  readRecent: (opts) => defaultLogger.readRecent(opts),
  listFiles: () => defaultLogger.listFiles(),
  exportDiagnostics: (opts) => defaultLogger.exportDiagnostics(opts),
  dir: () => defaultLogger.logDir,
};
