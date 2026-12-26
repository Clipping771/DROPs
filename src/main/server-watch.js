// @ts-check
// "npm run dev" as a plain command never ends: the model waited two minutes for a timeout that did not say why.
// A command that starts a server, says where it listens and then falls silent is stopped, and the model is told how to
// start it so that it stays.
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
  const last = (segments(String(command || '')) || []).at(-1)?.text.replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, '') || '';
  return STARTS.test(last);
}

// A script of the project may print an address and then work in silence for a while: it gets more time.
const OWN_SCRIPT = /\b(?:node|tsx|bun|python[\d.]*|py)\s+(?:-\S+\s+)*[\w./\\-]+\.(?:[cm]?[jt]s|py)\b/i;
const RIGHT_WAY = 'A server never ends by itself, so it does not belong in a plain command. Start it with start_process (it stays running and you get its output), then open or test it.';

/**
 * Watches one run. `signal` ends it, `seen()` takes the output, `found` is where the server listens once it was stopped.
 * @param {string} command
 * @param {{ quietMs?: number }} [opts] how long the server must be silent: a script that ends by itself does so sooner
 */
function watchForServer(command, { quietMs = OWN_SCRIPT.test(String(command)) ? 20000 : 8000 } = {}) {
  const stop = new AbortController();
  let text = '', timer = null;
  const watch = {
    signal: stop.signal, found: '',
    seen(chunk) {
      if (stop.signal.aborted) return;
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

module.exports = { watchForServer, startsServer, RIGHT_WAY };
