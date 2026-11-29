// Zero-config loopback HTTP preview server for live-reloading UI files written in the workspace.
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
};

const SKIP_RE = /(^|[\\/])(node_modules|\.git|dist|build|\.next|\.nuxt|coverage)([\\/]|$)/i;
const isHtml = (rel) => /\.html?$/i.test(String(rel || '')) && !SKIP_RE.test(String(rel || ''));
const isStyleFile = (rel) => /\.css$/i.test(String(rel || '')) && !SKIP_RE.test(String(rel || ''));
const isAssetFile = (rel) => /\.(css|js|mjs|svg)$/i.test(String(rel || '')) && !SKIP_RE.test(String(rel || ''));

const servers = new Map(); // rootAbs -> { root, server, port, baseUrl, pages, activeHtml, starting }

function normalizeRel(relPath) {
  return String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function pageList(st) {
  return st.pages.map((p) => ({
    rel: p,
    label: path.basename(p),
    url: `${st.baseUrl}/${encodeURI(p)}`,
  }));
}

// A junction or symlink inside the project must not lead outside it. The realpath logic lives in
// tools.js (resolveInRoot) so there is a single implementation; preview must not keep its own copy.
function insideRealRoot(rootAbs, target) {
  try { return require('./tools').isInsideRealRoot(rootAbs, target); } catch { return false; }
}

async function ensureServer(projectDir) {
  const rootAbs = path.resolve(projectDir);
  const existing = servers.get(rootAbs);
  if (existing?.server) return existing;
  if (existing?.starting) return existing.starting;

  const state = { root: rootAbs, server: null, port: 0, baseUrl: '', pages: [], activeHtml: null, starting: null };
  state.starting = new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const secHeaders = {
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy': "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:* ws://localhost:* http://localhost:*;",
      };
      const deny = (code, msg) => {
        res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', ...secHeaders });
        res.end(msg);
      };
      if (req.method !== 'GET' && req.method !== 'HEAD') { deny(405, 'Method Not Allowed'); return; }
      if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
        deny(403, 'Forbidden');
        return;
      }
      const host = String(req.headers.host || '').toLowerCase();
      const portStr = String(state.port);
      if (host !== `127.0.0.1:${portStr}` && host !== `localhost:${portStr}` && host !== `[::1]:${portStr}`) {
        deny(403, 'Forbidden');
        return;
      }
      if (req.headers.origin !== undefined) {
        let originOk = false;
        try {
          const u = new URL(String(req.headers.origin));
          originOk = (u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]');
        } catch { originOk = false; }
        if (!originOk) { deny(403, 'Forbidden'); return; }
      }

      const rawUrl = String(req.url || '/').split('?')[0];
      let pathname;
      try {
        pathname = decodeURIComponent(rawUrl);
      } catch {
        deny(400, 'Bad Request');
        return;
      }
      if (pathname.includes('\0')) { deny(400, 'Bad Request'); return; }

      const relSeg = pathname.replace(/^\/+/, '');
      const hasDotSegment = (rel, allowSingleDot = false) => rel.split(/[\\/]/).some((s) => s.startsWith('.') && !(allowSingleDot && s === '.'));
      const isSensitiveRel = (rel, allowSingleDot = false) => {
        if (!rel) return false;
        if (hasDotSegment(rel, allowSingleDot)) return true;
        try { return require('./tools').isSensitiveFile(rel); } catch { return true; }
      };
      if (isSensitiveRel(relSeg, true)) { deny(403, 'Forbidden'); return; }

      const abs = path.resolve(rootAbs, relSeg);
      if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) { deny(403, 'Forbidden'); return; }
      // A junction or symlink inside the project must not lead outside it (the string check above
      // cannot see through links).
      if (!insideRealRoot(rootAbs, abs)) { deny(403, 'Forbidden'); return; }

      let target = abs;
      try {
        const st = await fsp.stat(target);
        if (st.isDirectory()) target = path.join(target, 'index.html');
      } catch {
        deny(404, 'Not Found');
        return;
      }

      if ((target !== rootAbs && !target.startsWith(rootAbs + path.sep)) || !insideRealRoot(rootAbs, target)) {
        deny(403, 'Forbidden');
        return;
      }
      const targetRel = path.relative(rootAbs, target).replace(/\\/g, '/');
      if (isSensitiveRel(targetRel)) { deny(403, 'Forbidden'); return; }

      try {
        const st = await fsp.stat(target);
        if (!st.isFile()) { deny(404, 'Not Found'); return; }
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          ...secHeaders,
        });
        if (req.method === 'HEAD') { res.end(); return; }
        fs.createReadStream(target).pipe(res);
      } catch {
        if (!res.headersSent) deny(404, 'Not Found');
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = /** @type {import('net').AddressInfo} */ (server.address());
      state.server = server;
      state.port = addr.port;
      state.baseUrl = `http://127.0.0.1:${addr.port}`;
      state.starting = null;
      resolve(state);
    });
  });

  servers.set(rootAbs, state);
  return state.starting;
}

function findHtmlInDir(rootAbs, dirRel) {
  const dirAbs = dirRel && dirRel !== '.' ? path.resolve(rootAbs, dirRel) : rootAbs;
  if (dirAbs !== rootAbs && !dirAbs.startsWith(rootAbs + path.sep)) return null;
  if (!insideRealRoot(rootAbs, dirAbs)) return null;
  let entries;
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return null;
  }
  const htmlFiles = entries
    .filter((e) => e.isFile() && /\.html?$/i.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
  if (!htmlFiles.length) return null;
  const pick = htmlFiles.find((n) => n.toLowerCase() === 'index.html') || htmlFiles[0];
  return dirRel && dirRel !== '.' ? `${dirRel.replace(/\\/g, '/')}/${pick}` : pick;
}

function findNearbyHtml(rootAbs, rel) {
  const dirRel = path.posix.dirname(rel);
  if (dirRel && dirRel !== '.') {
    const localHit = findHtmlInDir(rootAbs, dirRel);
    if (localHit) return localHit;
  }
  return findHtmlInDir(rootAbs, '.');
}

function trackPage(st, rel) {
  if (!st.pages.includes(rel)) {
    if (st.pages.length >= 12) st.pages.shift();
    st.pages.push(rel);
  }
  st.activeHtml = rel;
}

function isDesktopOrBundledHtml(rootAbs, htmlRel) {
  try {
    const pkgPath = path.join(rootAbs, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.electron) return true;
    }
  } catch { /* ignore */ }
  try {
    if (htmlRel) {
      const htmlPath = path.resolve(rootAbs, htmlRel);
      if (fs.existsSync(htmlPath)) {
        const html = fs.readFileSync(htmlPath, 'utf8');
        if (/<script[^>]+src\s*=\s*['"][^'"]+\.(?:ts|tsx|jsx)['"]/i.test(html)) return true;
      }
    }
  } catch { /* ignore */ }
  return false;
}

async function onFileChanged(projectDir, relPath) {
  const rel = normalizeRel(relPath);
  if (!projectDir || !rel || SKIP_RE.test(rel)) return null;
  const rootAbs = path.resolve(projectDir);

  if (isHtml(rel)) {
    if (isDesktopOrBundledHtml(rootAbs, rel)) return null;
    const st = await ensureServer(rootAbs);
    trackPage(st, rel);
    return {
      state: 'ready',
      reason: 'html',
      file: rel,
      activeHtml: rel,
      url: `${st.baseUrl}/${encodeURI(rel)}`,
      pages: pageList(st),
    };
  }

  if (isAssetFile(rel)) {
    const html = servers.get(rootAbs)?.activeHtml || findNearbyHtml(rootAbs, rel);
    if (html) {
      if (isDesktopOrBundledHtml(rootAbs, html)) return null;
      const st = await ensureServer(rootAbs);
      trackPage(st, html);
      return {
        state: 'reload',
        reason: 'asset',
        file: rel,
        activeHtml: html,
        url: `${st.baseUrl}/${encodeURI(html)}`,
        pages: pageList(st),
      };
    }
    if (isStyleFile(rel)) {
      return { state: 'building', reason: 'style', file: rel, activeHtml: null, url: null, pages: [] };
    }
  }

  return null;
}

async function closeProject(projectDir) {
  if (!projectDir) return;
  const rootAbs = path.resolve(projectDir);
  const st = servers.get(rootAbs);
  if (!st) return;
  servers.delete(rootAbs);
  if (st.starting) {
    try { await st.starting; } catch { /* ignore */ }
  }
  if (st.server) {
    st.server.closeAllConnections?.();
    await /** @type {Promise<void>} */ (new Promise((resolve) => st.server.close(() => resolve())));
  }
}

async function closeAll() {
  await Promise.all([...servers.keys()].map((root) => closeProject(root)));
}

module.exports = { onFileChanged, closeProject, closeAll, isHtml, isStyleFile, isAssetFile };
