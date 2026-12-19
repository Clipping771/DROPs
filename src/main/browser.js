// A real browser for the agent: open pages, click, type, read what a user sees, catch console errors,
// take screenshots. Uses playwright-core with a browser already on the machine (Playwright's Chromium if
// installed, else system Chromium, Edge, or Chrome); nothing is downloaded. Headless. One page per project, reused across
// calls so a login or a filled form carries over between steps, closed after 10 idle minutes.
const fs = require('fs');
// playwright-core is large (~0.8 s to load); require it on first use so app start-up stays fast.
let pw = null, _pwTried = false;
function pwLoad() {
  if (!_pwTried) { _pwTried = true; try { pw = require('playwright-core'); } catch { pw = null; } }
  return pw;
}

const IDLE_MS = 10 * 60_000;
const ACTION_TIMEOUT = 10_000;
const MAX_BROWSER_EVENTS = 200;
let errorSink = null;
function setErrorSink(fn) { errorSink = typeof fn === 'function' ? fn : null; }
const isErrorUrl = (url) => /^chrome-error:|^about:blank$/i.test(String(url || '').trim());

// ---- which addresses the browser may reach ----
// This machine (localhost, 127.x, ::1, *.localhost) for the app being built, and the public internet.
// Not other machines on the home or office network, and not cloud-metadata addresses (169.254.169.254):
// fetch_url blocks those too. Checked for every request, so a link, redirect or script cannot get there.
const net = require('net');
const dns = require('dns').promises;
const hostVerdict = new Map(); // hostname -> { at, ok }
function isLoopbackHost(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  if (net.isIP(h) === 4) return h.startsWith('127.');
  if (net.isIP(h) === 6) {
    const mappedDec = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedDec) return mappedDec[1].startsWith('127.');
    const mappedHex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) return ((parseInt(mappedHex[1], 16) >> 8) & 0xff) === 127;
  }
  return false;
}
async function hostAllowed(host) {
  if (isLoopbackHost(host)) return true;
  const h = String(host || '').replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  const hit = hostVerdict.get(h);
  if (hit && Date.now() - hit.at < 60_000) return hit.ok;
  const { isPrivateAddress } = require('./tools');
  let ok;
  let cache = true;
  try {
    const addrs = net.isIP(h) ? [{ address: h }] : await dns.lookup(h, { all: true, verbatim: true });
    ok = addrs.length > 0 && !addrs.some((a) => isPrivateAddress(a.address));
  } catch {
    // Fail closed: a name whose address we cannot determine must not be opened (it could resolve to a
    // private address). A transient DNS error is not cached, so a retry after the blip still works.
    ok = false;
    cache = false;
  }
  if (cache) {
    const now = Date.now();
    hostVerdict.delete(h);
    hostVerdict.set(h, { at: now, ok });
    if (hostVerdict.size > 500) {
      for (const [k, v] of hostVerdict) if (now - v.at >= 60_000) hostVerdict.delete(k);
      while (hostVerdict.size > 500) hostVerdict.delete(hostVerdict.keys().next().value);
    }
  }
  return ok;
}
async function isRequestAllowed(targetHost, pageUrl = '', { isExplicitNavigation = false, frameUrl = '', redirectedFromPublic = false } = {}) {
  const h = String(targetHost || '').replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!h) return false;
  if (isLoopbackHost(h)) {
    if (redirectedFromPublic) return false;
    if (frameUrl && !/^about:blank$/i.test(frameUrl)) {
      try {
        const fh = new URL(frameUrl).hostname;
        if (!fh || !isLoopbackHost(fh)) return false;
      } catch {
        return false;
      }
    }
    if (isExplicitNavigation) return true;
    if (pageUrl) {
      try {
        const pageHost = new URL(pageUrl).hostname;
        if (pageHost && isLoopbackHost(pageHost)) return true;
      } catch { /* ignore */ }
    }
    return false;
  }
  return hostAllowed(h);
}

async function guardRequest(route, session = null) {
  let u;
  try { u = new URL(route.request().url()); } catch { return route.continue(); }
  if (!/^(https?|wss?):$/.test(u.protocol)) return route.continue(); // data:, blob: and the like
  const req = route.request();
  const isNav = typeof req.isNavigationRequest === 'function' ? req.isNavigationRequest() : req.resourceType() === 'document';
  const frame = typeof req.frame === 'function' ? req.frame() : null;
  const isMainFrame = !frame || (typeof frame.parentFrame === 'function' ? frame.parentFrame() === null : true);
  const isMainNav = isNav && isMainFrame;

  // Walk redirect chain: if any earlier hop came from a non-loopback host, block redirects to loopback.
  let redirectedFromPublic = false;
  if (typeof req.redirectedFrom === 'function') {
    let prev = req.redirectedFrom();
    while (prev) {
      try {
        const ph = new URL(prev.url()).hostname;
        if (!isLoopbackHost(ph)) { redirectedFromPublic = true; break; }
      } catch { redirectedFromPublic = true; break; }
      prev = typeof prev.redirectedFrom === 'function' ? prev.redirectedFrom() : null;
    }
  }

  // If a main-frame navigation targets a non-loopback host, revoke explicit loopback navigation permission
  // immediately so a subsequent redirect cannot bounce back into localhost.
  if (isMainNav && session && !isLoopbackHost(u.hostname)) {
    session._explicitLoopbackNav = false;
  }

  const committedPageUrl = session?.page && !session.page.isClosed() ? session.page.url() : '';
  const pageUrl = session?._activeMainFrameUrl || committedPageUrl;
  const frameUrl = !isMainFrame && frame && typeof frame.url === 'function' ? frame.url() : '';
  const explicitLoopback = !!(isMainNav && session?._explicitLoopbackNav && isLoopbackHost(u.hostname) && !redirectedFromPublic);

  if (await isRequestAllowed(u.hostname, pageUrl, { isExplicitNavigation: explicitLoopback, frameUrl, redirectedFromPublic })) {
    if (isMainNav && session) session._activeMainFrameUrl = u.href;
    return route.continue();
  }
  return route.abort('addressunreachable');
}
const sessions = new Map();
let streamHandler = null;
let colorScheme = 'dark';
function setStreamHandler(fn) { streamHandler = typeof fn === 'function' ? fn : null; }
function setColorScheme(mode) {
  colorScheme = mode === 'light' ? 'light' : 'dark';
  for (const s of sessions.values()) {
    if (s.page && !s.page.isClosed()) s.page.emulateMedia({ colorScheme }).catch(() => {});
  }
}

const available = () => !!pwLoad();

// A headless browser draws WebGL on the CPU unless told otherwise: an open 3D page took 7 to 10 cores at 11 frames a
// second, and 0.2 cores at 60 on the graphics card.
const graphicsArgs = (platform = process.platform) => (platform === 'win32' ? ['--use-angle=d3d11', '--enable-gpu'] : []);

let graphicsWork = true; // until a launch on this PC shows otherwise

/** On a PC without a usable card these options leave no WebGL at all, so a 3D page would stay empty: look first. */
async function draws3d(browser) {
  const page = await browser.newPage();
  try { return await page.evaluate(() => !!document.createElement('canvas').getContext('webgl')); } finally { await page.close(); }
}

async function launch(graphics = graphicsWork ? graphicsArgs() : []) {
  /** @type {{ executablePath?: string, channel?: string }[]} */
  const tries = [{}];
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/chromium')) {
    tries.push({ executablePath: '/usr/bin/chromium' });
  }
  tries.push({ channel: 'msedge' }, { channel: 'chrome' });
  let last;
  for (const t of tries) {
    if (graphics.length) {
      let browser = null;
      try {
        browser = await pwLoad().chromium.launch({ headless: true, ...t, args: graphics });
        if (await draws3d(browser)) return browser;
        graphicsWork = false;
      } catch { /* the plain start below says what is wrong */ }
      await browser?.close().catch(() => {});
    }
    try { return await pwLoad().chromium.launch({ headless: true, ...t }); } catch (e) { last = e; }
  }
  throw new Error(`No browser could be started (${String(last?.message || last).split('\n')[0]}). Install Chrome or Edge, or run \`npx playwright install chromium\`.`);
}

class BrowserSession {
  constructor(key) { this.key = key; this.browser = null; this.page = null; this.cdp = null; this.streaming = false; this.lastEmitAt = 0; this._lastTitle = ''; this._frameListener = null; this.events = []; this.api = []; this.inflight = new Set(); this.timer = null; this.lastStatus = null; this._lock = Promise.resolve(); }

  /** Serializes AI `act()` and user `interact()` on the same Playwright page so they never race. */
  withLock(fn) {
    const run = this._lock.then(fn, fn);
    this._lock = run.catch(() => {});
    return run;
  }

  async ensure(viewport) {
    this.touch();
    if (this.page && !this.page.isClosed()) {
      if (viewport) await this.page.setViewportSize(viewport);
      return this.page;
    }
    if (this.app) {
      // An Electron app: its first window is the page (a closed window means the app has quit).
      const w = this.app.windows().find((p) => !p.isClosed());
      if (!w) throw new Error('The app has no open window (it may have quit). Launch it again.');
      this.page = w;
      if (viewport) await this.page.setViewportSize(viewport).catch(() => {});
      return this.page;
    }
    if (!this.browser || !this.browser.isConnected()) this.browser = await launch();
    const context = await this.browser.newContext({ viewport: viewport || { width: 1280, height: 840 }, colorScheme });
    await context.route('**/*', (route) => guardRequest(route, this));
    this.page = await context.newPage();
    this.attach(this.page);
    return this.page;
  }

  async gotoExplicit(page, url, opts = { waitUntil: 'domcontentloaded', timeout: 30000 }) {
    let targetIsLoopback = false;
    try { targetIsLoopback = isLoopbackHost(new URL(url).hostname); } catch { targetIsLoopback = false; }
    this._explicitLoopbackNav = targetIsLoopback;
    try {
      return await page.goto(url, opts);
    } finally {
      this._explicitLoopbackNav = false;
    }
  }

  /**
   * Starts an Electron app from its folder, with its own throwaway data folder (APPDATA, where Electron
   * keeps an app's settings) so it never reads or changes the user's real ones. The home folder and
   * LOCALAPPDATA stay real: Electron does not start with a replaced home folder.
   */
  async launchApp(dir, { timeout = 60_000 } = {}) {
    if (!pwLoad()?._electron) throw new Error('Desktop app testing is not available (playwright-core with Electron support is missing).');
    const path = require('path'), os = require('os');
    let packageDir;
    try {
      packageDir = path.dirname(require.resolve('electron/package.json', { paths: [dir] }));
    } catch { throw new Error(`No Electron in ${dir}: run npm install there first (the app needs the "electron" package).`); }
    const binary = process.platform === 'win32' ? 'electron.exe'
      : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron';
    const exe = path.join(packageDir, 'dist', binary);
    if (typeof exe !== 'string' || !fs.existsSync(exe)) throw new Error('The electron package is installed but its program is missing: run npm install again.');
    await this.close();
    sessions.set(this.key, this);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-app-'));
    fs.mkdirSync(path.join(tmp, 'appdata'));
    const env = require('./shell').scrubEnv({ APPDATA: path.join(tmp, 'appdata') });
    delete env.ELECTRON_RUN_AS_NODE; // launch as Electron even when invoked from an Electron-hosted terminal
    this.appTmp = tmp;
    const launchOpts = { executablePath: exe, args: [dir], cwd: dir, env, timeout };
    try {
      this.app = await pwLoad()._electron.launch(launchOpts);
      this.app.process()?.stdout?.on('data', (d) => { const t = String(d).trim(); if (/error|exception/i.test(t)) this.pushEvent(`app output: ${t.slice(0, 300)}`); });
      this.page = await this.app.firstWindow({ timeout });
    } catch (e) {
      if (this.app) { try { await this.app.close(); } catch { /* ignore */ } this.app = null; }
      this.page = null;
      throw e;
    }
    this.attach(this.page);
    await this.page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
    this.touch();
    return this.page;
  }

  pushEvent(msg) {
    this.events.push(msg);
    while (this.events.length > MAX_BROWSER_EVENTS) this.events.shift();
    if (errorSink && !/^dialog\b/i.test(msg)) {
      try { errorSink(this.key, msg); } catch { /* ignore */ }
    }
  }

  /** Listens to a page's console, errors, requests and dialogs (browser pages and app windows alike). */
  attach(page) {
    this.page = page;
    this.page.setDefaultTimeout(ACTION_TIMEOUT);
    this.page.on('console', (m) => { if (m.type() === 'error') this.pushEvent(`console error: ${m.text().slice(0, 300)}`); });
    this.page.on('pageerror', (e) => this.pushEvent(`page error: ${String(e.message || e).slice(0, 300)}`));
    this.page.on('request', (q) => { if (['document', 'fetch', 'xhr'].includes(q.resourceType())) this.inflight.add(q); });
    this.page.on('requestfinished', (q) => this.inflight.delete(q));
    this.page.on('response', (r) => {
      const t = r.request().resourceType();
      // The app's own API calls (what a click really did on the server), not page loads or prefetches.
      if (['fetch', 'xhr'].includes(t) && !/[?&]_rsc=/.test(r.url())) {
        try { const u = new URL(r.url()); this.api.push(`${r.request().method()} ${u.pathname}${u.search.length > 1 && u.search.length < 60 ? u.search : ''} → ${r.status()}`); } catch { /* ignore */ }
        if (this.api.length > 30) this.api.shift();
      }
      if (r.status() >= 400 && ['document', 'fetch', 'xhr'].includes(t)) this.pushEvent(`HTTP ${r.status()} ${r.request().method()} ${r.url().slice(0, 200)}`);
      // The page's own code or styles missing: buttons and forms will not work. Usual cause: the app
      // was rebuilt while the old server kept running.
      else if (r.status() >= 400 && ['script', 'stylesheet'].includes(t)) this.pushEvent(`HTTP ${r.status()} for the page's ${t === 'script' ? 'JavaScript' : 'CSS'} ${r.url().slice(0, 160)}: the page's code did not load, so its buttons and forms will not work. If you rebuilt the app, stop the running server and start it again.`);
    });
    this.page.on('requestfailed', (q) => {
      this.inflight.delete(q);
      // A request the browser itself cancelled (a navigation replacing a prefetch, as Next.js does
      // with its ?_rsc= requests) is normal, not a broken app.
      if (/ERR_ABORTED|NS_BINDING_ABORTED|cancelled/i.test(q.failure()?.errorText || '')) return;
      if (['document', 'fetch', 'xhr', 'script'].includes(q.resourceType())) this.pushEvent(`request failed: ${q.method()} ${q.url().slice(0, 160)} (${q.failure()?.errorText || 'error'})`);
    });
    this.page.on('dialog', (d) => {
      const dismiss = d.type() === 'confirm' || d.type() === 'prompt' || d.type() === 'beforeunload';
      this.pushEvent(`dialog (${d.type()}): ${d.message().slice(0, 200)} → ${dismiss ? 'dismissed' : 'accepted'}`);
      (dismiss ? d.dismiss() : d.accept()).catch(() => {});
    });
    this.page.on('load', () => { this.page?.title().then((t) => { this._lastTitle = t || ''; }).catch(() => {}); });
    return this.page;
  }

  async startStream(opts = {}) {
    if (!this.page || this.page.isClosed() || this.app) return false;
    if (opts.width && opts.height) {
      const w = Math.max(480, Math.min(1600, Math.round(Number(opts.width))));
      const h = Math.max(420, Math.min(1200, Math.round(Number(opts.height))));
      const cur = this.page.viewportSize();
      if (!cur || Math.abs(cur.width - w) > 36 || Math.abs(cur.height - h) > 36) {
        await this.page.setViewportSize({ width: w, height: h }).catch(() => {});
      }
    }
    if (this.streaming) return true;
    try {
      this.cdp = this.cdp || (await this.page.context().newCDPSession(this.page));
      if (!this._frameListener) {
        this._frameListener = ({ data, metadata, sessionId }) => {
          this.cdp?.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
          const now = Date.now();
          if (now - this.lastEmitAt < 50) return;
          this.lastEmitAt = now;
          if (!streamHandler || !this.page || this.page.isClosed()) return;
          const curUrl = this.page.url();
          if (isErrorUrl(curUrl)) return;
          streamHandler({
            type: 'frame',
            key: this.key,
            data,
            url: curUrl,
            title: this._lastTitle || '',
            width: metadata?.deviceWidth || 1280,
            height: metadata?.deviceHeight || 840,
          });
        };
        this.cdp.on('Page.screencastFrame', this._frameListener);
      }
      await this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 82, maxWidth: 1280, maxHeight: 900, everyNthFrame: 1 });
      this.streaming = true;
      return true;
    } catch {
      this.streaming = false;
      return false;
    }
  }

  async stopStream() {
    this.streaming = false;
    if (this.cdp) {
      try { await this.cdp.send('Page.stopScreencast'); } catch { /* ignore */ }
    }
  }

  touch() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(), IDLE_MS);
    this.timer.unref?.();
  }

  async close() {
    clearTimeout(this.timer);
    await this.stopStream();
    if (this.cdp) {
      try {
        if (this._frameListener) this.cdp.off('Page.screencastFrame', this._frameListener);
        await this.cdp.detach();
      } catch { /* ignore */ }
      this.cdp = null;
      this._frameListener = null;
    }
    const b = this.browser, app = this.app, tmp = this.appTmp;
    this.browser = null; this.page = null; this.app = null; this.appTmp = null;
    sessions.delete(this.key);
    try { require('./tools').clearBrowserHost?.(this.key); } catch { /* ignore */ }
    await b?.close().catch(() => {});
    if (app) {
      // Never leave a window behind: close it, and end the process if it does not quit.
      const proc = app.process();
      await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
      try { if (proc && proc.exitCode === null) require('./shell').killTree(proc); } catch { /* already gone */ }
      if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* files still locked: left in temp */ } }
    }
  }

  takeEvents() { const e = this.events; this.events = []; return e; }
  takeApi() { const a = this.api; this.api = []; return a; }
}

function sessionFor(key) {
  let s = sessions.get(key);
  if (!s) { s = new BrowserSession(key); sessions.set(key, s); }
  return s;
}

/**
 * An element named the way DROPs lists it: `button "Home"`, `input[search] label="Find"`, `a "Shop" → /shop`,
 * `button testid=save "Save"`. Small models copy the line, and each copy used to cost 20 seconds of waiting.
 */
async function fromList(page, t, purpose) {
  const m = t.match(/^(a|button|input|select|textarea|div|span|li)(?:\[([a-z-]+)\])?(?:\s+testid=(\S+))?(?:\s+(?:label=)?"([^"]+)")?(?:\s+(?:value="|→|\(disabled\)|options=).*)?$/i);
  if (!m || !(m[2] || m[3] || m[4])) return null;
  const [, tag, type, testid, name] = m;
  if (testid) return page.locator(`[data-testid="${testid}"]`).first();
  if (type && tag.toLowerCase() !== 'input') return null; // a[href] is CSS
  const typed = type ? (type.toLowerCase() === 'text' ? 'input:is([type="text"], :not([type]))' : `input[type="${type}"]`) : tag;
  const same = page.locator(`${typed}:visible`);
  const field = /^(?:input|select|textarea)$/i.test(tag);
  const options = !name ? [same]
    : field ? [same.and(page.getByLabel(name)), same.and(page.getByPlaceholder(name)), same.and(page.locator(`[name=${JSON.stringify(name)}]`))]
      : [same.filter({ hasText: new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\s*$`) }), same.filter({ hasText: name })];
  for (const option of options) if (await option.count().catch(() => 0)) return option.first();
  return name ? locate(page, name, purpose) : null;
}

/** Turns what the model wrote into a locator: data-testid, CSS, Playwright selectors, or plain visible text. */
async function locate(page, target, purpose) {
  const t = String(target || '').trim();
  if (!t) throw new Error('Say which element: its visible text, label, data-testid ("testid=save") or a CSS selector.');
  if (/^testid=/i.test(t)) return page.locator(`[data-testid="${t.slice(7).trim()}"]`).first();
  const listed = await fromList(page, t, purpose);
  if (listed) return listed;
  // Selector syntax only when the text has selector characters; plain words ("Log in") are visible text.
  const plainWords = /^[\p{L}\p{N}\s'’&,!?()-]+$/u.test(t);
  if (/^(css=|text=|role=|xpath=|id=|#|\.|\[|\/\/)/.test(t) || (!plainWords && /[[\]#.>:=]/.test(t))) return page.locator(t).first();
  // Plain words: the element a user would recognise by that text, in order of what they most likely
  // mean (a button before a link before any text; a labelled field before a placeholder). Exact
  // matches win over partial ones.
  const candidates = purpose === 'fill'
    ? [page.getByLabel(t, { exact: true }), page.getByPlaceholder(t, { exact: true }), page.getByLabel(t), page.getByPlaceholder(t)]
    : [page.getByRole('button', { name: t, exact: true }), page.getByRole('link', { name: t, exact: true }), page.getByRole('button', { name: t }), page.getByRole('link', { name: t }),
      page.getByRole('checkbox', { name: t }), page.getByRole('tab', { name: t }), page.getByText(t, { exact: true }), page.getByText(t)];
  for (const c of candidates) if (await c.count().catch(() => 0)) return c.first();
  return candidates[candidates.length - 1].first(); // waits, then reports a clear "not found"
}

/** What the page looks like now, in text a model can act on. */
async function snapshot(page, s, { full = false } = {}) {
  const info = await page.evaluate((maxText) => {
    const visible = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
    const label = (el) => {
      const id = el.getAttribute('id');
      const l = (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)) || el.closest('label');
      return (el.getAttribute('aria-label') || (l && l.textContent) || el.getAttribute('placeholder') || el.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    };
    const items = [];
    for (const el of /** @type {any[]} */ ([...document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [data-testid]')])) {
      if (!visible(el) || items.length >= 70) continue;
      const tag = el.tagName.toLowerCase();
      const tid = el.getAttribute('data-testid');
      const text = (el.innerText || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      let d = tag === 'input' ? `input[${el.type}]` : tag;
      if (tid) d += ` testid=${tid}`;
      if (['input', 'select', 'textarea'].includes(tag)) d += ` label="${label(el)}"${el.value ? ` value="${String(el.value).slice(0, 40)}"` : ''}`;
      else if (text) d += ` "${text}"`;
      if (tag === 'a') d += ` → ${el.getAttribute('href')}`;
      if (el.disabled) d += ' (disabled)';
      if (tag === 'select') d += ` options=[${[...el.options].slice(0, 8).map((o) => o.textContent.trim()).join(' | ')}]`;
      items.push(d);
    }
    const alerts = [...document.querySelectorAll('[role="alert"], .error, [data-testid*="error"]')].filter(visible).map((e) => /** @type {any} */ (e).innerText.trim()).filter(Boolean).slice(0, 5);
    // A test id rendered in two different places (e.g. a desktop and a mobile menu, one hidden) breaks
    // automated tests that expect one element. Repeats inside one list (rows) are normal.
    const byId = new Map();
    for (const el of document.querySelectorAll('[data-testid]')) { const k = el.getAttribute('data-testid'); if (!byId.has(k)) byId.set(k, []); byId.get(k).push(el); }
    // Items of one list share the same structure above them; the same id in two different places does not.
    const shape = (el) => { const parts = []; for (let n = el.parentElement, i = 0; n && n !== document.body && i < 6; n = n.parentElement, i++) parts.push(n.tagName + '.' + [...n.classList].sort().join('.')); return parts.join('>'); };
    const dupes = [...byId.entries()].filter(([, els]) => els.length > 1 && new Set(els.map(shape)).size > 1).map(([k, els]) => `${k} ×${els.length}`).slice(0, 8);
    const text = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
    const layoutIssues = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) layoutIssues.push('the page scrolls sideways at this width');
    const boxes = [];
    // A sticky header with the page scrolling under it, or an open drawer over the page, is meant to cover things.
    // Only a fixed bar that hides what is at the top before any scrolling is a mistake (the page needs room for it).
    const layerOf = (el) => { for (let n = el; n && n !== document.body; n = n.parentElement) if (/fixed|sticky/.test(getComputedStyle(n).position)) return n; return null; };
    // A row made to be swiped sideways (category chips on a phone) holds items past the edge on purpose.
    const inSideScroller = (el) => { for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowX) && n.scrollWidth > n.clientWidth + 1 && n.getBoundingClientRect().right <= window.innerWidth + 2) return true; return false; };
    const meantToCover = (a, b) => {
      if (a.layer === b.layer) return false;
      if (a.layer && b.layer) return true;
      const bar = (a.layer || b.layer).getBoundingClientRect();
      return window.scrollY > 0 || bar.top > 1 || bar.height > window.innerHeight * 0.4;
    };
    for (const el of /** @type {any[]} */ ([...document.querySelectorAll('a[href], button, input, select, textarea, [role="button"]')])) {
      if (!visible(el) || boxes.length >= 60) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const name = (el.getAttribute('aria-label') || el.innerText || el.value || el.id || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 32);
      if (r.right > window.innerWidth + 2 && layoutIssues.length < 6 && !inSideScroller(el)) layoutIssues.push(`"${name}" extends past the right edge of the viewport`);
      boxes.push({ el, r, name, layer: layerOf(el) });
    }
    for (let i = 0; i < boxes.length && layoutIssues.length < 6; i++) {
      for (let j = i + 1; j < boxes.length && layoutIssues.length < 6; j++) {
        const a = boxes[i], b = boxes[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const ox = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const oy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (ox >= 4 && oy >= 4 && !meantToCover(a, b)) layoutIssues.push(`"${a.name}" overlaps "${b.name}" (fix CSS wrapping/spacing)`);
      }
    }
    return { title: document.title, text: text.length > maxText ? text.slice(0, maxText) + `\n[… ${text.length - maxText} more characters; use action "read" with full=true]` : text, items, alerts, dupes, layoutIssues };
  }, full ? 20000 : 3000);
  const events = s.takeEvents();
  s.lastEvents = events;
  const api = s.takeApi();
  const url = page.url();
  const text = [
    `URL: ${url}${s.lastStatus ? ` (HTTP ${s.lastStatus})` : ''}`,
    `Title: ${info.title || '(none)'}`,
    info.alerts.length ? `Messages shown: ${info.alerts.join(' | ')}` : '',
    info.layoutIssues?.length ? `Layout issues: ${info.layoutIssues.join('; ')}.` : '',
    info.dupes?.length ? `Duplicate test ids (the same id in different places, e.g. a desktop and a mobile menu): ${info.dupes.join(', ')}. Automated tests that look for one of these will fail: render each once, or give the copies different ids.` : '',
    events.length ? `Problems since the last step:\n- ${events.slice(0, 12).join('\n- ')}` : 'Problems since the last step: none',
    api.length ? `API calls since the last step: ${api.slice(-10).join('; ')}` : '',
    `Interactive elements (${info.items.length}):\n${info.items.map((i) => '- ' + i).join('\n') || '(none)'}`,
    `Visible text:\n${info.text || '(empty page)'}`,
  ].filter(Boolean).join('\n');
  return { text, url, visibleText: info.text };
}

/**
 * Measures how finished a page looks, in the page itself: things a person sees at a glance as "cheap" that a
 * small model will not notice in a screenshot. Returns { issues: [{ severe, text }], canvasPage }.
 */
async function designAudit(page) {
  return page.evaluate(() => {
    const issues = [];
    const add = (severe, text) => { if (issues.length < 12) issues.push({ severe, text }); };
    const W = window.innerWidth, H = window.innerHeight;
    const shown = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05; };
    const rgba = (c) => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    // The colour behind an element: the first ancestor with an opaque background (null over images/gradients).
    const behind = (el) => {
      for (let n = el; n; n = n.parentElement) {
        const st = getComputedStyle(n);
        if (st.backgroundImage && st.backgroundImage !== 'none') return null;
        const c = rgba(st.backgroundColor);
        if (c && c.a > 0.9) return c;
      }
      return { r: 255, g: 255, b: 255, a: 1 };
    };
    // Elements that carry text of their own.
    const texts = [];
    for (const el of /** @type {any[]} */ ([...document.body.querySelectorAll('*')])) {
      if (texts.length >= 300) break;
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'CANVAS'].includes(el.tagName)) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
      if (own && shown(el)) texts.push(el);
    }
    const canvases = [...document.querySelectorAll('canvas')].filter(shown);
    const canvasPage = canvases.some((c) => { const r = c.getBoundingClientRect(); return r.width * r.height > W * H * 0.4; });

    // No styling at all: the browser's own font and no stylesheet rules.
    let rules = 0;
    for (const sh of [...document.styleSheets]) { try { rules += sh.cssRules.length; } catch { rules += 1; } }
    const bodyFont = getComputedStyle(document.body).fontFamily.toLowerCase();
    const defaultFont = /^("?times new roman"?|times|serif)$/.test(bodyFont.split(',')[0].trim()) || bodyFont.trim() === '';
    if (!rules && texts.length && !canvasPage) add(true, 'the page has no styling at all (no CSS: browser default font, colours and spacing)');
    else if (defaultFont && texts.length > 3 && !canvasPage) add(false, 'body text uses the browser\'s default serif font (Times): set a deliberate font stack');

    // Contrast (WCAG): 4.5:1, or 3:1 for large text.
    const low = [];
    for (const el of texts) {
      const st = getComputedStyle(el);
      // Disabled controls are allowed to look faded (WCAG exempts them).
      if (el.closest(':disabled, [aria-disabled="true"]')) continue;
      const fg = rgba(st.color), bg = behind(el);
      if (!fg || !bg || fg.a < 0.5) continue;
      const size = parseFloat(st.fontSize), bold = Number(st.fontWeight) >= 700;
      const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
      const r = ratio(fg, bg);
      if (r < need) low.push({ t: el.textContent.trim().replace(/\s+/g, ' ').slice(0, 30), r });
    }
    if (low.length) {
      low.sort((a, b) => a.r - b.r);
      add(low.length >= Math.max(3, texts.length * 0.2), `${low.length} text element(s) are hard to read (contrast below 4.5:1), e.g. ${low.slice(0, 3).map((x) => `"${x.t}" ${x.r.toFixed(1)}:1`).join(', ')}`);
    }

    // Typography: tiny text, too many families and sizes, lines too long to read.
    const tiny = texts.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 12);
    if (tiny.length) add(tiny.length > 5, `${tiny.length} text element(s) are smaller than 12px`);
    const fams = new Set(texts.map((el) => getComputedStyle(el).fontFamily.split(',')[0].trim().replace(/["']/g, '').toLowerCase()));
    if (fams.size > 3) add(false, `${fams.size} different fonts (${[...fams].slice(0, 5).join(', ')}): use one or two`);
    const sizes = new Set(texts.map((el) => Math.round(parseFloat(getComputedStyle(el).fontSize))));
    if (sizes.size > 9) add(false, `${sizes.size} different text sizes: use a small type scale`);
    const longLines = texts.filter((el) => el.textContent.trim().length > 160 && el.getBoundingClientRect().width / parseFloat(getComputedStyle(el).fontSize) > 48);
    if (longLines.length) add(false, `${longLines.length} paragraph(s) run wider than ~90 characters a line: limit text width (max-width ~65ch)`);

    // Layout: text jammed against the window edge on a wide screen.
    if (W >= 700) {
      const edge = texts.filter((el) => { const r = el.getBoundingClientRect(); return r.left < 6 && r.width > 40; });
      if (edge.length >= 3) add(false, `${edge.length} text element(s) touch the left edge of the window: add page margins`);
    }

    // Icons, images, targets.
    const emojiOnly = [...document.querySelectorAll('button, a, [role="button"]')].filter(shown)
      .filter((el) => { const t = el.textContent.trim(); return t && t.length <= 4 && /\p{Extended_Pictographic}/u.test(t) && !el.querySelector('svg, img'); });
    if (emojiOnly.length) add(false, `${emojiOnly.length} button(s) use an emoji as the icon: use real SVG icons`);
    const broken = [...document.images].filter((im) => im.complete && im.naturalWidth === 0 && shown(im));
    if (broken.length) add(true, `${broken.length} image(s) are broken (did not load): ${broken.slice(0, 3).map((im) => im.getAttribute('src')).join(', ')}`);
    const smallTargets = [...document.querySelectorAll('button, a[href], input, select, [role="button"]')].filter(shown)
      .filter((el) => { const r = el.getBoundingClientRect(); return r.height < 24 || r.width < 24; });
    if (smallTargets.length > 2 && W < 700) add(false, `${smallTargets.length} buttons or links are smaller than 24px: hard to tap`);
    if (W < 700 && !document.querySelector('meta[name="viewport"]')) add(true, 'no <meta name="viewport">: on a phone the page shows zoomed out and tiny');
    if (document.documentElement.scrollWidth > W + 1 && W < 700) add(true, 'the page scrolls sideways on a phone');
    if (!texts.length && !canvases.length && !document.querySelector('img, svg, video')) add(true, 'the page is empty: nothing is drawn');
    return { issues, canvasPage };
  });
}

/**
 * Runs one browser action. `mapUrl` rewrites addresses (e.g. localhost:3000 inside the Docker sandbox
 * to the port published on this machine). Returns text, plus an image for screenshots.
 */
async function act(key, input, { mapUrl = (u) => u, signal = undefined } = {}) {
  if (!pwLoad()) throw new Error('The browser is not available (playwright-core is not installed).');
  const s = sessionFor(key);
  return s.withLock(() => actInner(s, input, { mapUrl, signal }));
}
async function actInner(s, input, { mapUrl = (u) => u, signal = undefined } = {}) {
  signal?.throwIfAborted();
  const action = input.action;
  if (action === 'close') { const wasApp = !!s.app; await s.close(); return { text: wasApp ? 'App closed.' : 'Browser closed.' }; }
  if (action === 'launch') { await s.launchApp(input.path); }
  const viewport = input.width ? { width: Math.max(320, Math.min(input.width, 2560)), height: Math.max(480, Math.min(input.height || 900, 2000)) } : null;
  const page = await s.ensure(viewport);
  const settle = async () => { await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {}); await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {}); };
  // Playwright's networkidle latch resolves in 0 ms once the initial page load has settled, so a
  // click/Enter that triggers an async fetch() + router.push() needs to wait for any requests it
  // started (plus the post-fetch navigation/DOM update) before we snapshot or judge s.unchanged.
  const afterInteract = async (before) => {
    await page.waitForTimeout(50).catch(() => {});
    const deadline = Date.now() + 4000;
    const idleLimit = Date.now() + 900;
    while (Date.now() < deadline) {
      if (s.inflight.size > 0) {
        await page.waitForTimeout(80).catch(() => {});
        if (s.inflight.size === 0) await page.waitForTimeout(80).catch(() => {});
        continue;
      }
      if ((await fingerprint(page)) !== before) break;
      if (Date.now() >= idleLimit) break;
      await page.waitForTimeout(80).catch(() => {});
    }
    await settle();
    return (await fingerprint(page)) === before;
  };
  if (signal?.aborted) throw new Error('Stopped.');
  if (streamHandler && !s.app && !s.streaming) await s.startStream().catch(() => {});

  const emitCursor = (active, label = '', xRatio = 0.5, yRatio = 0.5) => {
    if (!streamHandler || s.app) return;
    streamHandler({ type: 'cursor', key: s.key, active, label: String(label || '').slice(0, 72), xRatio, yRatio });
  };
  const aimLocator = async (el, label) => {
    try {
      const box = await el.boundingBox({ timeout: 1000 }); // only moves the shown cursor: the action itself does the waiting
      const vp = page.viewportSize() || { width: 1280, height: 840 };
      if (box && vp.width && vp.height) {
        const xr = Math.max(0.03, Math.min(0.97, (box.x + box.width / 2) / vp.width));
        const yr = Math.max(0.03, Math.min(0.97, (box.y + box.height / 2) / vp.height));
        emitCursor(true, label, xr, yr);
        return;
      }
    } catch { /* ignore */ }
    emitCursor(true, label, 0.5, 0.45);
  };

  try {
    switch (action) {
      case 'open': {
        if (!input.url) throw new Error('open needs a url.');
        const url = mapUrl(String(input.url));
        if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) addresses can be opened.');
        if (!(await hostAllowed(new URL(url).hostname))) throw new Error(`${new URL(url).hostname} is on a private network. The browser opens this computer (localhost) and the public internet only.`);
        emitCursor(true, 'Opening ' + String(input.url).replace(/^https?:\/\//i, '').slice(0, 38), 0.52, 0.44);
        const r = await s.gotoExplicit(page, url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e) => { throw new Error(`Could not open ${input.url}: ${String(e.message).split('\n')[0]}. Is the app running (start_process) and listening on that port?`); });
        s.lastStatus = r?.status() ?? null;
        s._lastTitle = await page.title().catch(() => '');
        await settle();
        break;
      }
      case 'click': { const before = await fingerprint(page); s.inflight.clear(); const el = await locate(page, input.target, 'click'); await aimLocator(el, 'Click ' + input.target); await el.click(); s.lastStatus = null; s.unchanged = await afterInteract(before); break; }
      case 'fill': { const el = await locate(page, input.target, 'fill'); await aimLocator(el, 'Type into ' + input.target); await el.fill(String(input.value ?? '')); break; }
      case 'select': { const el = await locate(page, input.target, 'fill'); await aimLocator(el, 'Select ' + input.target); await el.selectOption({ label: String(input.value ?? '') }).catch(() => el.selectOption(String(input.value ?? ''))); await settle(); break; }
      case 'check': { const el = await locate(page, input.target, 'fill'); await aimLocator(el, 'Check ' + input.target); await el.check(); break; }
      case 'press': {
        const before = await fingerprint(page);
        s.inflight.clear();
        if (input.target) { const el = await locate(page, input.target, 'fill'); await aimLocator(el, 'Press ' + (input.key || 'Enter')); await el.press(input.key || 'Enter'); }
        else { emitCursor(true, 'Press ' + (input.key || 'Enter'), 0.5, 0.5); await page.keyboard.press(input.key || 'Enter'); }
        const same = await afterInteract(before);
        s.unchanged = /^(Enter|NumpadEnter)$/.test(input.key || 'Enter') && same;
        break;
      }
      case 'wait': {
        emitCursor(true, input.target ? 'Waiting for ' + input.target : 'Waiting on page', 0.5, 0.45);
        if (input.target) await (await locate(page, input.target, 'click')).waitFor({ state: 'visible', timeout: Math.min((input.seconds || 10) * 1000, 30000) });
        else await require('node:timers/promises').setTimeout(Math.min((input.seconds || 2) * 1000, 15000), undefined, { signal });
        break;
      }
      case 'back': emitCursor(true, 'Going back', 0.45, 0.45); await page.goBack().catch(() => {}); await settle(); break;
      // Reload: does what was saved survive a fresh load (it is in the database, not only on screen)?
      case 'reload': { emitCursor(true, 'Reloading page', 0.5, 0.45); const r = await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => null); s.lastStatus = r ? r.status() : null; await settle(); break; }
      case 'read': emitCursor(true, 'Inspecting elements & accessibility', 0.52, 0.46); break;
      case 'launch': await settle(); break; // the app was started above
      case 'screenshot': {
        emitCursor(true, 'Capturing visual snapshot', 0.5, 0.5);
        // A slow machine (no GPU, software rendering) can need longer than one action's timeout. A desktop
        // app that still does not answer is captured by Electron itself, which does not wait for fonts.
        let png;
        try { png = await page.screenshot({ fullPage: !!input.full, type: 'png', timeout: 30_000 }); } catch (e) {
          if (!s.app) throw e;
          const b64 = await s.app.evaluate(async ({ BrowserWindow }) => {
            const w = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
            return w ? (await w.capturePage()).toPNG().toString('base64') : null;
          });
          if (!b64) throw e;
          png = Buffer.from(b64, 'base64');
        }
        const view = await snapshot(page, s);
        return { ...view, text: `${view.text}\n\n[screenshot of ${view.url}: shown below]`, images: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }] };
      }
      case 'design': {
        // Measured look of the page (contrast, fonts, spacing, broken images…), for DROPs' own page check.
        const d = await designAudit(page);
        const view = await snapshot(page, s);
        return { ...view, design: d };
      }
      default: throw new Error(`Unknown browser action "${action}". Use open, click, fill, select, check, press, wait, back, reload, read, screenshot or close.`);
    }
  } finally {
    emitCursor(false);
  }
  const view = await snapshot(page, s, { full: !!input.full });
  const { text } = view;
  // Problems a user would hit, for the agent's UI check: errors since this step, or a click/Enter that
  // changed nothing at all (a submit that did not submit, a link that did not go anywhere).
  const unchanged = s.unchanged && ['click', 'press'].includes(action);
  s.unchanged = false;
  const errors = (s.lastEvents || []).filter((e) => !/^dialog/.test(e));
  const layoutLine = text.split('\n').find((l) => l.startsWith('Layout issues:'));
  const issue = unchanged ? `${action === 'click' ? `clicking "${input.target}"` : `pressing ${input.key || 'Enter'}`} changed nothing on ${new URL(page.url()).pathname}`
    : errors.length ? `${errors[0].split(':')[0]} on ${new URL(page.url()).pathname}: ${errors[0].slice(0, 160)}`
    : layoutLine ? `${layoutLine.slice(0, 180)} on ${new URL(page.url()).pathname}` : null;
  return { ...view, text: unchanged ? `${text}
Note: nothing on the page changed after this step (same address, same text). If it was meant to submit, save or navigate, it did not work: find out why (failed request? page code not loaded? validation?) and fix it.` : text, issue };
}

/** A cheap signature of what the user sees: address plus visible text and form/dialog state. */
async function fingerprint(page) {
  try {
    return page.url() + '|' + (await page.evaluate(() => {
      if (!document.body) return '';
      const vals = /** @type {any[]} */ ([...document.querySelectorAll('input,select,textarea')]).map((e) => (e.type === 'checkbox' || e.type === 'radio' ? e.checked : e.value)).join('\x1f');
      return document.body.innerText + '|' + vals + '|' + document.querySelectorAll('[role="dialog"],dialog[open]').length;
    }));
  } catch { return page.url(); }
}

async function closeAll() { await Promise.all([...sessions.values()].map((s) => s.close())); }
/** Closes one session (an app or a browser) if it is open. */
async function closeKey(key) { await sessions.get(key)?.close(); }
const isOpen = (key) => !!sessions.get(key)?.page;

/** A small picture of what a browser session shows now, for the live pane (never sent to the model). */
async function frame(key) {
  const s = sessions.get(key);
  if (!s?.page || s.page.isClosed()) return null;
  try {
    const url = s.page.url();
    if (isErrorUrl(url)) return { url, title: '', data: null, errorPage: true };
    const png = await s.page.screenshot({ type: 'jpeg', quality: 82, timeout: 15000 });
    return { url, title: await s.page.title().catch(() => ''), data: png.toString('base64') };
  } catch { return null; }
}

/** Starts, stops or resizes the CDP live screencast for a browser session. */
async function streamControl(key, cmd, opts = {}) {
  const s = sessions.get(key);
  if (!s || !s.page || s.page.isClosed()) return { ok: false };
  if (cmd === 'stop') { await s.stopStream(); return { ok: true }; }
  if (cmd === 'resize') {
    return s.withLock(async () => {
      const w = Math.max(480, Math.min(1600, Math.round(Number(opts.width || 1280))));
      const h = Math.max(420, Math.min(1200, Math.round(Number(opts.height || 840))));
      const cur = s.page.viewportSize();
      if (!cur || Math.abs(cur.width - w) > 36 || Math.abs(cur.height - h) > 36) {
        await s.page.setViewportSize({ width: w, height: h }).catch(() => {});
      }
      if (s.streaming) return { ok: true, frame: await frame(key) };
      return { ok: true };
    });
  }
  if (cmd === 'start') {
    const ok = await s.startStream(opts);
    return { ok, frame: await frame(key) };
  }
  return { ok: false };
}

/** Interactive controls for the user's Live Browser Pane (shares the same Playwright session). */
async function interact(key, action, payload = {}) {
  if (!pwLoad()) throw new Error('The browser is not available (playwright-core is not installed).');
  const s = sessionFor(key);
  if (action === 'stop') {
    if (s.page && !s.page.isClosed()) await s.page.evaluate(() => window.stop()).catch(() => {});
    return frame(key);
  }
  return s.withLock(async () => {
    const page = await s.ensure();
    if (streamHandler && !s.app && !s.streaming) await s.startStream().catch(() => {});
    const vp = page.viewportSize() || { width: 1280, height: 840 };
    const toPx = (xr, yr) => [
      Math.max(0, Math.min(vp.width - 1, Math.round(Number(xr || 0) * vp.width))),
      Math.max(0, Math.min(vp.height - 1, Math.round(Number(yr || 0) * vp.height))),
    ];
    if (action === 'open') {
      const raw = String(payload.url || '').trim();
      if (!raw) return frame(key);
      const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      let u;
      try { u = new URL(url); } catch { throw new Error(`Invalid URL: ${raw}`); }
      if (!/^https?:$/.test(u.protocol)) throw new Error('Only http:// and https:// URLs are allowed.');
      if (!(await hostAllowed(u.hostname))) throw new Error(`${u.hostname} is on a private network.`);
      await s.gotoExplicit(page, u.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
    } else if (action === 'back') {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
    } else if (action === 'forward') {
      await page.goForward({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
    } else if (action === 'reload') {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    } else if (action === 'move') {
      const [x, y] = toPx(payload.xRatio, payload.yRatio);
      await page.mouse.move(x, y);
      return null;
    } else if (action === 'drag') {
      const [x1, y1] = toPx(payload.x1, payload.y1);
      const [x2, y2] = toPx(payload.x2, payload.y2);
      await page.mouse.move(x1, y1);
      await page.mouse.down();
      await page.mouse.move(x2, y2, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(100).catch(() => {});
    } else if (action === 'clickAt') {
      const [x, y] = toPx(payload.xRatio, payload.yRatio);
      await page.mouse.click(x, y);
      await page.waitForTimeout(180).catch(() => {});
    } else if (action === 'scroll') {
      await page.mouse.wheel(0, Number(payload.deltaY) || 300);
      await page.waitForTimeout(100).catch(() => {});
    } else if (action === 'type') {
      if (payload.key) await page.keyboard.press(String(payload.key));
      else if (payload.text) await page.keyboard.type(String(payload.text));
      await page.waitForTimeout(120).catch(() => {});
    }
    return frame(key);
  });
}

/** Loads or reloads a local preview URL inside the live browser session and captures a fresh frame. */
async function previewSync(key, url, { reload = false } = {}) {
  if (!pwLoad() || !url) return null;
  const s = sessionFor(key);
  return s.withLock(async () => {
    const page = await s.ensure();
    const curUrl = page.url();
    if (reload && curUrl === url) {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    } else {
      await s.gotoExplicit(page, url, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    }
    if (streamHandler && !s.app && !s.streaming) await s.startStream().catch(() => {});
    await page.waitForTimeout(140).catch(() => {});
    return frame(key);
  });
}

module.exports = { available, graphicsArgs, launch, act, interact, closeAll, closeKey, isOpen, locate, frame, hostAllowed, isLoopbackHost, isRequestAllowed, guardRequest, setStreamHandler, setErrorSink, setColorScheme, streamControl, previewSync };
