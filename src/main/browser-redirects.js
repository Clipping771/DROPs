// @ts-check
// A page on the internet must not reach this computer or the local network through a redirect. The request guard in
// browser.js sees only the address a page asks for: Playwright follows the redirects of that request by itself. Chrome
// reports every hop to a session on the whole browser, so frames, pop-ups and workers are covered from their first request.

/** What was opened on purpose, per browser: the local ports a sign-in elsewhere may return to. */
const opened = new WeakMap();
const portOf = (u) => u.port || (u.protocol === 'https:' ? '443' : '80');
const MAX_CHAINS = 5000;

/**
 * @param {any} browser a Playwright Chromium browser
 * @param {{ isLoopback: (host: string) => boolean, hostAllowed: (host: string) => Promise<boolean> }} rules
 */
async function guardRedirects(browser, { isLoopback, hostAllowed }) {
  const ports = new Set();
  opened.set(browser, ports);
  const cdp = await browser.newBrowserCDPSession();
  /** Requests under way: did any address of the chain so far lie outside this computer? */
  const chains = new Map();

  /** The page itself (not a frame in it) comes back to an app that was opened on purpose, as after "Sign in with ...". */
  async function returnsToOpenedApp(p, url) {
    if (p.resourceType !== 'Document' || p.request.method !== 'GET' || !ports.has(portOf(url))) return false;
    const { targetInfos } = await cdp.send('Target.getTargets');
    return targetInfos.some((t) => t.type === 'page' && t.targetId === p.frameId);
  }

  async function allowed(p) {
    let url;
    try { url = new URL(p.request.url); } catch { return true; }
    if (!/^https?:$/.test(url.protocol)) return true;
    const local = isLoopback(url.hostname);
    // A fetch to another site goes on as a new interception, with no redirectedRequestId: only its network id stays.
    const key = p.networkId || p.redirectedRequestId || p.requestId;
    const known = chains.has(key);
    // A chain that was forgotten counts as one from outside.
    const outside = known ? chains.get(key) : !!p.redirectedRequestId;
    chains.delete(key);
    chains.set(key, outside || !local);
    if (chains.size > MAX_CHAINS) chains.delete(chains.keys().next().value);
    if (!known && !p.redirectedRequestId) return true; // the first address is judged by guardRequest, which knows the page
    return local ? !outside || await returnsToOpenedApp(p, url) : await hostAllowed(url.hostname);
  }

  cdp.on('Fetch.requestPaused', async (p) => {
    const ok = await allowed(p).catch(() => false);
    // The request may be gone by now (page closed): nothing to answer then.
    await (ok ? cdp.send('Fetch.continueRequest', { requestId: p.requestId })
      : cdp.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' })).catch(() => {});
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
}

const isLoopbackHost = (h) => /^(?:127(?:\.\d{1,3}){3}|localhost|\[?::1\]?|0\.0\.0\.0)$/i.test(String(h || ''));

/** Remembers a local address that the user or the agent opened, so that a sign-in elsewhere can return to it. */
function rememberOpened(browser, address) {
  try {
    const u = new URL(address);
    if (!isLoopbackHost(u.hostname)) return;
    opened.get(browser)?.add(portOf(u));
  } catch { /* not an address */ }
}

module.exports = { guardRedirects, rememberOpened };
