// @ts-check
// Remembers the user's sign-ins in DROPs' browser, only for sites the user switched on, per project.
//   record: { dir, sites: ['github.com'], state: { cookies, origins } }   (encrypted by the store as one blob)
// Nothing here is shown to a model. Without a vault (the CLI, tests) nothing is kept.

// Country endings that take a second part ("shop.com.bd"), and hosts where every name belongs to someone else.
const SECOND_LEVEL = /^(?:co|com|org|net|gov|edu|ac|go|or|ne|mil|gob)$/;
const SHARED_HOSTS = /(?:^|\.)(?:github\.io|gitlab\.io|vercel\.app|netlify\.app|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|herokuapp\.com|onrender\.com|azurewebsites\.net|blogspot\.com|fly\.dev|surge\.sh|glitch\.me|ngrok\.io|ngrok-free\.app|ngrok-free\.dev|myshopify\.com|lovable\.app|replit\.app|replit\.dev|railway\.app|streamlit\.app|wordpress\.com|appspot\.com|cloudfront\.net|trycloudflare\.com)$/;
const MAX_BYTES = 5_000_000;

/** The site a host belongs to ("accounts.shop.com.bd" → "shop.com.bd"), or '' for this computer and bare addresses. */
function siteOf(host) {
  const h = String(host || '').toLowerCase().replace(/\.+$/, '');
  if (!/^[a-z0-9.-]+\.[a-z0-9-]*[a-z][a-z0-9-]*$/.test(h) || /(?:^|\.)(?:localhost|local|internal|test)$/.test(h)) return '';
  const parts = h.split('.');
  const keep = SHARED_HOSTS.test(h) || (parts.length > 2 && parts[parts.length - 1].length === 2 && SECOND_LEVEL.test(parts[parts.length - 2])) ? 3 : 2;
  return parts.length < keep ? '' : parts.slice(-keep).join('.');
}
const siteOfUrl = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? siteOf(u.hostname) : ''; } catch { return ''; } };
const belongs = (host, sites) => { const h = String(host || '').toLowerCase().replace(/^\./, ''); return sites.some((s) => h === s || h.endsWith(`.${s}`)); };

/** Only what belongs to the chosen sites; everything else the browser met is dropped. */
function keepOnly(state, sites) {
  return {
    cookies: (state?.cookies || []).filter((c) => belongs(c.domain, sites)),
    origins: (state?.origins || []).filter((o) => { try { return belongs(new URL(o.origin).hostname, sites); } catch { return false; } }),
  };
}

/** @type {{ get: (dir: string) => Promise<any>, set: (dir: string, record: any) => Promise<void> } | null} */
let vault = null;
function setVault(v) { vault = v; }

async function read(key) {
  if (!vault) return { sites: [], state: null };
  const r = await vault.get(key).catch(() => null);
  const sites = Array.isArray(r?.sites) ? r.sites.filter((s) => typeof s === 'string' && siteOf(s) === s) : [];
  return { sites, state: sites.length && r?.state ? keepOnly(r.state, sites) : null };
}

/** Saves the sign-ins of a live browser context for this project's chosen sites. */
async function save(key, context, sites) {
  if (!vault || !sites.length) return;
  let state = keepOnly(await context.storageState({ indexedDB: true }).catch(() => context.storageState()), sites);
  if (JSON.stringify(state).length > MAX_BYTES) state = { cookies: state.cookies, origins: [] };
  const now = await read(key); // a site forgotten in the meantime must not come back
  const still = sites.filter((s) => now.sites.includes(s));
  if (still.length) await vault.set(key, { sites: now.sites, state: keepOnly(state, still) });
}

/** Switches one site on or off. Off removes what was saved for it. */
async function setSite(key, site, on) {
  if (!vault) throw new Error('Sign-ins can only be remembered in the DROPs app.');
  if (!site || siteOf(site) !== site) throw new Error('This address cannot be remembered.');
  const now = await read(key);
  const sites = on ? [...new Set([...now.sites, site])].slice(0, 50) : now.sites.filter((s) => s !== site);
  await vault.set(key, sites.length ? { sites, state: keepOnly(now.state, sites) } : null);
  return sites;
}

module.exports = { siteOf, siteOfUrl, belongs, keepOnly, setVault, read, save, setSite };
