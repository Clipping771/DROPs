// @ts-check
// Crash reports, kept on this computer only (nothing is uploaded).
// - errors in the main process and the window, and a window or helper that died, become a JSON
//   report in <DROPs data>/crashes (secret values removed, the home folder shown as ~);
// - Electron's native crash dumps stay in its own folder (uploadToServer: false);
// - a run that ended without quitting normally is noticed at the next start, and the window says so.
const fs = require('fs');
const os = require('os');
const path = require('path');

const KEEP = 30;
let dir = null, version = '?';
const recentKeys = new Map(); // key -> timestamp

function clean(text) {
  let t = String(text ?? '');
  try { t = require('./shell').redact(t).text; } catch { /* no redaction module */ }
  const home = os.homedir();
  if (home) {
    const forward = home.replace(/\\/g, '/');
    const escaped = home.replace(/\\/g, '\\\\');
    for (const h of new Set([home, escaped, forward])) {
      if (h) t = t.split(h).join('~');
    }
  }
  return t.slice(0, 20000);
}

function safeCleanDetails(val, depth = 0, seen = new WeakSet()) {
  if (val == null || typeof val === 'boolean' || typeof val === 'number') return val;
  if (typeof val === 'bigint') return String(val);
  if (typeof val === 'string') return clean(val).slice(0, 2000);
  if (typeof val === 'symbol' || typeof val === 'function') return String(val);
  if (depth >= 6) return '[MaxDepth]';
  if (seen.has(val)) return '[Circular]';
  seen.add(val);
  try {
    if (val instanceof Error) {
      return { name: String(val.name || 'Error'), message: clean(val.message), ...(val.stack ? { stack: clean(val.stack) } : {}) };
    }
    if (Array.isArray(val)) return val.slice(0, 50).map((item) => safeCleanDetails(item, depth + 1, seen));
    const out = {};
    let keys;
    try { keys = Object.keys(val); } catch { return '[Unreadable]'; }
    for (const k of keys.slice(0, 40)) {
      let v;
      try { v = val[k]; } catch { v = '[GetterError]'; }
      out[clean(k).slice(0, 120)] = safeCleanDetails(v, depth + 1, seen);
    }
    return out;
  } catch {
    return '[Unserializable]';
  } finally {
    seen.delete(val);
  }
}

/** Writes one report. Repeats of the same error within a minute are skipped. */
function record(kind, info = {}) {
  try {
    if (!dir) return null;
    const message = clean(info?.message || info?.reason || kind);
    const key = `${kind}:${message.slice(0, 200)}`;
    const now = Date.now();
    const prev = recentKeys.get(key) || 0;
    if (now - prev < 60_000) return null;
    if (recentKeys.size > 100) {
      for (const [k, at] of recentKeys) if (now - at >= 60_000) recentKeys.delete(k);
      if (recentKeys.size > 100) recentKeys.clear();
    }
    recentKeys.set(key, now);
    const report = {
      at: new Date(now).toISOString(), kind, message, stack: info?.stack ? clean(info.stack) : undefined,
      details: info?.details !== undefined ? safeCleanDetails(info.details) : undefined,
      version, electron: process.versions.electron, node: process.versions.node, platform: `${process.platform} ${os.release()} ${process.arch}`,
    };
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${report.at.replace(/[:.]/g, '-')}-${kind}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(report, null, 2));
    try { fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw e; }
    try {
      require('./logger').error('crash', `${kind}: ${message}`, { kind, file: path.basename(file) });
    } catch { /* ignore logger error */ }
    // Keep the newest reports only.
    const all = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    for (const f of all.slice(0, Math.max(0, all.length - KEEP))) fs.rmSync(path.join(dir, f), { force: true });
    return file;
  } catch { return null; }
}

/** Reports newer than `since` (ms), newest first. */
function list(since = 0) {
  if (!dir) return [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().reverse(); } catch { return []; }
  return files.map((f) => { try { return { file: path.join(dir, f), ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }; } catch { return null; } })
    .filter((r) => r && Date.parse(r.at) > since);
}

const flagFile = () => path.join(dir, 'running.flag');

/**
 * Starts crash reporting. `app` is Electron's app (or null in tests). Returns the report about an
 * unclean end of the previous run, if there was one.
 */
function init({ dataDir, appVersion, app = null, crashReporter = null, hookProcess = true }) {
  dir = path.join(dataDir, 'crashes'); version = appVersion || '?';
  fs.mkdirSync(dir, { recursive: true });
  try {
    require('./logger').init({ dataDir, appVersion });
  } catch { /* ignore logger init error */ }
  let previous = null;
  if (fs.existsSync(flagFile())) {
    let since = 0; try { since = +fs.readFileSync(flagFile(), 'utf8') || 0; } catch { /* unreadable */ }
    previous = record('unclean-exit', { message: 'DROPs did not close normally last time (it crashed, was killed, or the computer shut down).', details: { startedAt: since ? new Date(since).toISOString() : undefined } });
  }
  fs.writeFileSync(flagFile(), String(Date.now()));
  try { crashReporter?.start({ uploadToServer: false, compress: true }); } catch { /* not available */ }
  if (hookProcess) {
    process.on('uncaughtException', (e) => { record('main-error', { message: e?.message || String(e), stack: e?.stack }); });
    process.on('unhandledRejection', (e) => { const err = /** @type {any} */ (e); record('main-rejection', { message: err?.message || String(e), stack: err?.stack }); });
  }
  if (app) {
    app.on('render-process-gone', (_e, _wc, d) => record('window-gone', { message: `The window's process ended: ${d.reason}`, details: d }));
    app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit' && d.reason !== 'killed') record('helper-gone', { message: `A ${d.type} process ended: ${d.reason}`, details: d }); });
    app.on('will-quit', cleanExit);
  }
  return previous;
}

const TOO_OFTEN = 3, WITHIN = 60_000;
/**
 * A window whose process ended stays on the screen, dead. This loads it again; the work in the main process goes on
 * meanwhile. A window that keeps ending is not loaded for ever: then `giveUp` asks the user.
 * @param {{ isDestroyed(): boolean, webContents: { on: Function, reload(): void } }} win
 * @param {{ giveUp: (again: () => void) => void, leaving?: () => boolean, now?: () => number }} options
 */
function reviveWindow(win, { giveUp, leaving = () => false, now = Date.now }) {
  let ends = [];
  const again = () => { if (!win.isDestroyed() && !leaving()) win.webContents.reload(); };
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details?.reason === 'clean-exit' || leaving() || win.isDestroyed()) return;
    ends = [...ends.filter((at) => now() - at < WITHIN), now()];
    // Not inside the event itself: Electron is still taking the old process down.
    if (ends.length < TOO_OFTEN) setTimeout(again, 200);
    else { ends = []; giveUp(again); }
  });
}

/** A normal quit: the next start must not report a crash. */
function cleanExit() { try { if (dir) fs.rmSync(flagFile(), { force: true }); } catch { /* gone */ } }

module.exports = { init, reviveWindow, record, list, cleanExit, clean, dir: () => dir };
