// Update check: asks GitHub for the newest DROPs release and tells the user when it is newer.
// It only reads the public releases page (no account, nothing about the user is sent besides the
// request itself). Downloading and installing stay the user's choice: DROPs opens the release page.
// Settings → "Check for updates" turns it off.
const https = require('https');

const REPO = 'Clipping771/DROPs';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;

/** -1, 0 or 1 for two versions like "2.1.0" and "v2.2.0-beta.1" (a pre-release is older than its release). */
function compare(a, b) {
  const p = (v) => { const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-(.+))?/); return m ? [+m[1], +(m[2] || 0), +(m[3] || 0), m[4] || ''] : [0, 0, 0, '']; };
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  if (x[3] === y[3]) return 0;
  if (!x[3]) return 1; if (!y[3]) return -1;
  const xa = String(x[3]).split('.'), ya = String(y[3]).split('.');
  for (let i = 0; i < Math.max(xa.length, ya.length); i++) {
    if (xa[i] === undefined) return -1;
    if (ya[i] === undefined) return 1;
    const xn = /^\d+$/.test(xa[i]), yn = /^\d+$/.test(ya[i]);
    if (xn && yn) { const d = Number(xa[i]) - Number(ya[i]); if (d !== 0) return d < 0 ? -1 : 1; }
    else if (xn !== yn) return xn ? -1 : 1;
    else if (xa[i] !== ya[i]) return xa[i] < ya[i] ? -1 : 1;
  }
  return 0;
}

function getJson(url, timeout = 10_000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'DROPs-update-check', Accept: 'application/vnd.github+json' }, timeout }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (body.length < 500_000) body += d; });
      res.on('end', () => {
        if (res.statusCode === 404) return resolve(null);
        if (res.statusCode !== 200) return reject(new Error(`GitHub answered ${res.statusCode}`));
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}

/**
 * Returns { available: false } or { available: true, version, url, notes, publishedAt }.
 * `fetchLatest` can be replaced in tests.
 */
async function check(current, { fetchLatest = () => getJson(API) } = {}) {
  const rel = await fetchLatest();
  if (!rel || rel.draft || rel.prerelease || !rel.tag_name) return { available: false, current };
  const version = String(rel.tag_name).replace(/^v/i, '');
  if (compare(version, current) <= 0) return { available: false, current, latest: version };
  const url = /^https:\/\/github\.com\//.test(rel.html_url || '') ? rel.html_url : `https://github.com/${REPO}/releases/latest`;
  return { available: true, current, version, url, notes: String(rel.body || '').replace(/\r/g, '').trim().slice(0, 600), publishedAt: rel.published_at || null, installer: pickInstaller(rel.assets, version) };
}

// ---------- download and install (Windows installer only) ----------
const crypto = require('crypto');
const fs = require('fs');
const ASSET_PREFIX = `https://github.com/${REPO}/releases/download/`;
/** Picks the platform installer from this project's release assets (Windows setup .exe, macOS .dmg, Linux .AppImage/.deb). */
function pickInstaller(assets, version, platform = process.platform) {
  const list = (Array.isArray(assets) ? assets : []).filter((a) => String(a?.browser_download_url || '').startsWith(ASSET_PREFIX));
  let candidates;
  if (platform === 'darwin') {
    candidates = list.filter((a) => /\.dmg$/i.test(a?.name || ''));
  } else if (platform === 'linux') {
    candidates = list.filter((a) => /\.(AppImage|deb)$/i.test(a?.name || ''));
  } else {
    candidates = list.filter((a) => /setup.*\.exe$/i.test(a?.name || '') && !/portable/i.test(a.name));
  }
  const a = candidates.find((x) => x.name.includes(version)) || candidates[0];
  if (!a) return null;
  const sha256 = /^sha256:([a-f0-9]{64})$/i.test(a.digest || '') ? a.digest.slice(7).toLowerCase() : null;
  return { name: a.name, url: a.browser_download_url, size: Number(a.size) || 0, sha256 };
}

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

function isAllowedDownloadUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' && ALLOWED_DOWNLOAD_HOSTS.has(u.hostname.toLowerCase());
  } catch { return false; }
}

/** Verifies the Authenticode digital signature of a Windows binary using PowerShell. */
function verifyAuthenticode(filePath, referencePath = process.execPath) {
  if (process.platform !== 'win32') return Promise.reject(new Error('Authenticode verification is only supported on Windows.'));
  return new Promise((resolve, reject) => {
    const { execFile } = require('child_process');
    const ps = [
      "$ErrorActionPreference='Stop'",
      '$current = Get-AuthenticodeSignature -LiteralPath $env:DROPS_RUNNING_BINARY',
      '$update = Get-AuthenticodeSignature -LiteralPath $env:DROPS_VERIFY_FILE',
      "if ($current.Status -ne 'Valid' -or $update.Status -ne 'Valid' -or !$current.SignerCertificate -or !$update.SignerCertificate) { throw 'Both binaries must have valid Authenticode signatures.' }",
      "if ($current.SignerCertificate.Subject -cne $update.SignerCertificate.Subject) { throw 'The update signer does not match the installed application publisher.' }",
    ].join('; ');
    execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      timeout: 15_000,
      env: require('./shell').scrubEnv({ DROPS_VERIFY_FILE: filePath, DROPS_RUNNING_BINARY: referencePath }),
    }, (err, _stdout, stderr) => {
      if (err) return reject(new Error(`Installer signature verification failed: ${(stderr || err.message || '').trim()}`));
      resolve(true);
    });
  });
}

/** GET over https only from allowlisted GitHub release hosts, following GitHub's redirects. */
function getStream(url, redirects = 5, timeout = 30_000) {
  return new Promise((resolve, reject) => {
    if (!/^https:\/\//.test(url)) return reject(new Error('Refusing a download that is not https.'));
    if (!isAllowedDownloadUrl(url)) return reject(new Error('Refusing a download outside GitHub release hosts.'));
    const req = https.get(url, { headers: { 'User-Agent': 'DROPs-update', Accept: 'application/octet-stream' }, timeout }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(getStream(new URL(res.headers.location, url).toString(), redirects - 1, timeout));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`The download answered ${res.statusCode}`)); }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('The download timed out.')));
    req.on('error', reject);
  });
}

/**
 * Downloads the installer to `dest`, requiring size (if declared), mandatory SHA-256 checksum,
 * and optional Authenticode verification before placing the file at `dest`.
 */
async function downloadInstaller(installer, dest, { onProgress = () => {}, get = getStream, requireSignature = false, verifySignature = verifyAuthenticode } = {}) {
  if (!installer || !String(installer.url || '').startsWith(ASSET_PREFIX)) throw new Error('This update has no installer from the DROPs releases page.');
  const res = await get(installer.url);
  const total = installer.size || Number(res.headers?.['content-length']) || 0;
  const hash = crypto.createHash('sha256');
  const tmp = dest + '.part';
  const out = fs.createWriteStream(tmp);
  let got = 0, lastPct = -1;
  try {
    await /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
      res.on('data', (chunk) => {
        got += chunk.length; hash.update(chunk);
        if (installer.size && got > installer.size) { res.destroy(new Error('The download is larger than the release says.')); return; }
        const pct = total ? Math.floor((got / total) * 100) : -1;
        if (pct !== lastPct) { lastPct = pct; /** @type {any} */ (onProgress)({ received: got, total, percent: pct }); }
      });
      res.on('error', reject);
      out.on('error', reject);
      out.on('finish', () => resolve());
      res.pipe(out);
    }));
    if (installer.size && got !== installer.size) throw new Error(`The download is incomplete (${got} of ${installer.size} bytes).`);
    const digest = hash.digest('hex');
    if (!installer.sha256 || !/^[a-f0-9]{64}$/i.test(installer.sha256)) {
      throw new Error('The release did not provide a SHA-256 checksum. Nothing was installed.');
    }
    if (digest !== installer.sha256.toLowerCase()) throw new Error('The downloaded file does not match the release (checksum differs). Nothing was installed.');
    if (requireSignature) await verifySignature(tmp);
    fs.renameSync(tmp, dest);
    try { require('./store').restrictFilePermissions?.(dest, { isDir: false, force: true }); } catch { /* best effort */ }
    return { path: dest, sha256: digest, verified: true, signed: !!requireSignature };
  } catch (e) { out.destroy(); fs.rmSync(tmp, { force: true }); throw e; }
}

/** @param {import('child_process').ChildProcess} child */
function waitForInstaller(child, startupMs = 1500) {
  return new Promise((resolve, reject) => {
    let timer;
    const onSpawn = () => { timer = setTimeout(() => finish(), startupMs); };
    const onExit = (code, signal) => finish(new Error(`The installer exited during startup (${signal || code}).`));
    const finish = (error = null) => {
      clearTimeout(timer);
      child.removeListener('spawn', onSpawn);
      child.removeListener('exit', onExit);
      if (error) reject(error);
      else resolve(undefined);
    };
    child.once('spawn', onSpawn);
    child.once('exit', onExit);
    child.once('error', finish);
  });
}

/** Remove abandoned private downloads after the previous installer has had time to finish. */
async function pruneInstallerDownloads(root, now = Date.now()) {
  const path = require('path');
  const rootStat = await fs.promises.lstat(root).catch(() => null);
  if (!rootStat?.isDirectory()) return;
  const entries = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^installer-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    const dir = path.join(root, entry.name);
    const stat = await fs.promises.lstat(dir).catch(() => null);
    if (stat?.isDirectory() && now - stat.mtimeMs >= 7 * 24 * 3600_000) {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { compare, check, REPO, pickInstaller, downloadInstaller, getStream, isAllowedDownloadUrl, verifyAuthenticode, waitForInstaller, pruneInstallerDownloads };
