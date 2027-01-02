// @ts-check
// "npm run dev" as a plain command never ends: the model waited two minutes for a timeout that did not say why.
// A command that starts a server, says where it listens and then falls silent is stopped, and the model is told how to
// start it so that it stays.
const fs = require('node:fs');
const path = require('node:path');
const { segments } = require('./powershell-line');

const STARTS = new RegExp([
  String.raw`^(?:npm|pnpm|yarn|bun)\s+(?:--\S+\s+\S+\s+)?(?:run\s+)?(?:start|dev|serve|preview|develop)\b`,
  String.raw`^(?:npx\s+(?:-y\s+|--yes\s+)?|pnpm\s+(?:exec|dlx)\s+|bunx\s+)?(?:vite(?!\s+(?:build|optimize))|next\s+(?:dev|start)|nuxt\s+dev|astro\s+(?:dev|preview)|ng\s+serve|serve|http-server|live-server|nodemon|webpack(?:-dev-server|\s+serve)|json-server)\b`,
  String.raw`^(?:python[\d.]*|py)\s+(?:-m\s+(?:http\.server|flask|uvicorn|gunicorn|streamlit)\b|\S*manage\.py\s+runserver\b|[\w./\\-]+\.py\b)`,
  String.raw`^(?:flask\s+run|uvicorn|gunicorn|streamlit\s+run|php\s+(?:-S\b|artisan\s+serve)|(?:bundle\s+exec\s+)?rails\s+s(?:erver)?\b|dotnet\s+(?:run|watch)|go\s+run|deno\s+(?:run|serve))`,
  String.raw`^(?:node|tsx|bun)\s+(?:--(?!test)\S+\s+)*[\w./\\-]+\.[cm]?[jt]s\b`,
].join('|'), 'i');
const LISTENS = /(?:https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?\S*|\b(?:listening|running|serving|started)\b[^\n]*\bport\b\D{0,4}\d{2,5})/i;

/** Whether the line ends in a program that usually stays open. */
function startsServer(command) {
  return STARTS.test(lastPart(command));
}

// A script of the project may print an address and then work in silence for a while: it gets more time.
const OWN_SCRIPT = /\b(?:node|tsx|bun|python[\d.]*|py)\s+(?:-\S+\s+)*[\w./\\-]+\.(?:[cm]?[jt]s|py)\b/i;
// These do nothing but serve. Python keeps its lines back when nobody reads along, so no address is ever seen.
const ONLY_SERVES = /^(?:(?:python[\d.]*|py)\s+-m\s+(?:http\.server|uvicorn|gunicorn)\b|php\s+-S\b|(?:npx\s+(?:-y\s+|--yes\s+)?)?(?:serve|http-server|live-server)\b)(?!.*\s(?:-h|--help|--version)\b)/i;
const lastPart = (command) => (segments(String(command || '')) || []).at(-1)?.text.replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, '') || '';

/** How long a command may say nothing at all before it is taken for a silent server; 0 when it may be other work. */
function silence(command, root) {
  const last = lastPart(command);
  if (ONLY_SERVES.test(last)) return 10_000;
  const script = /^(?:node|tsx|bun|python[\d.]*|py)\s+([\w./\\-]+\.(?:[cm]?[jt]s|py))\s*$/i.exec(last)?.[1];
  if (!script || !root || /test|spec|check|verif|bench/i.test(script)) return 0;
  try { return /\.listen\(|\bserve_forever\(|\bapp\.run\(/.test(fs.readFileSync(path.resolve(root, script), 'utf8')) ? 30_000 : 0; } catch { return 0; }
}
const RIGHT_WAY = 'A server never ends by itself, so it does not belong in a plain command. Start it with start_process (it stays running and you get its output), then open or test it.';

/**
 * Watches one run. `signal` ends it, `seen()` takes the output, `found` is where the server listens once it was stopped.
 * @param {string} command
 * @param {{ quietMs?: number, root?: string }} [opts] how long the server must be silent: a script that ends by itself does so sooner
 */
function watchForServer(command, { quietMs = OWN_SCRIPT.test(String(command)) ? 20000 : 8000, root = '' } = {}) {
  const stop = new AbortController(), silentMs = startsServer(command) ? silence(command, root) : 0;
  let text = '', timer = silentMs ? setTimeout(() => { watch.found = 'it printed nothing'; stop.abort(); }, Math.min(silentMs, quietMs < 8000 ? quietMs : silentMs)) : null;
  const watch = {
    signal: stop.signal, found: '',
    seen(chunk) {
      if (stop.signal.aborted) return;
      if (!text) clearTimeout(timer);
      text = (text + chunk).slice(-4000);
      const at = text.replace(/\u001b\[[0-9;]*m/g, '').match(LISTENS)?.[0];
      if (!at) return;
      clearTimeout(timer);
      timer = setTimeout(() => { watch.found = at.replace(/[\s),.;'"]+$/, ''); stop.abort(); }, quietMs);
    },
    end() { clearTimeout(timer); },
  };
  return startsServer(command) ? watch : null;
}

const parts = (command) => (segments(String(command || '')) || []).map((s) => s.text.trim());
/** The line does nothing else than start one server (a change of folder before it is fine), so it can be started again as a process. */
const onlyStarts = (command) => { const all = parts(command); return !!all.length && startsServer(command) && all.slice(0, -1).every((p) => /^(?:cd|Set-Location|pushd)\s+\S/i.test(p)); };
/** Known beforehand to stay open, without waiting for it. */
const staysOpen = (command) => onlyStarts(command) && ONLY_SERVES.test(lastPart(command));

module.exports = { watchForServer, startsServer, onlyStarts, staysOpen, RIGHT_WAY };
