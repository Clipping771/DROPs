// @ts-check
// OAuth sign-in for HTTP/SSE MCP servers (the SDK's OAuthClientProvider).
// - Tokens and the dynamic client registration are kept encrypted by store.js, never in settings.
// - The authorization URL comes from the (untrusted) server: it must be https (http only for a local
//   server the user allowed), and main asks the user before opening it in the browser.
// - The browser comes back to a loopback listener on 127.0.0.1 that accepts one GET /callback whose
//   `state` matches, then closes.
// - Every discovery, registration and token request goes through the caller's fetch (ssrfSafeFetch).
const http = require('node:http');
const crypto = require('node:crypto');

const CALLBACK_PATH = '/callback';
const AUTH_TIMEOUT_MS = 5 * 60_000;
const isLoopbackHost = (host) => /^(?:localhost|127\.0\.0\.1|::1|\[::1\])$/i.test(host);
const clean = (s, max = 200) => String(s ?? '').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').slice(0, max);

/** Storage key for one server: its name plus the URL it is configured with, so tokens never follow a renamed URL. */
function oauthKey(name, serverUrl) {
  const u = new URL(serverUrl);
  return crypto.createHash('sha256').update(`${name}\0${u.origin}${u.pathname}`).digest('hex');
}

/** A free loopback port (the OS picks it). */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/** Checks an authorization URL handed to us by the server before anything opens it. */
function assertSafeAuthorizationUrl(url, { allowLocal = false } = {}) {
  const u = url instanceof URL ? url : new URL(String(url));
  if (u.username || u.password) throw new Error('MCP sign-in URL must not contain credentials.');
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && allowLocal && isLoopbackHost(u.hostname)) return u;
  throw new Error('MCP sign-in URL must use https.');
}

class McpOAuthProvider {
  /**
   * @param {{ name: string, serverUrl: string, allowLocal?: boolean, scope?: string,
   *   openUrl: (name: string, url: URL) => Promise<boolean> | boolean,
   *   storage?: { get: (key: string) => Promise<any>, set: (key: string, value: any) => Promise<void> },
   *   timeoutMs?: number }} opts
   */
  constructor(opts) {
    this.name = opts.name;
    this.serverUrl = opts.serverUrl;
    this.allowLocal = !!opts.allowLocal;
    this.scope = opts.scope;
    this.openUrl = opts.openUrl;
    this.timeoutMs = opts.timeoutMs || AUTH_TIMEOUT_MS;
    const store = opts.storage || { get: (k) => require('./store').getMcpOAuth(k), set: (k, v) => require('./store').setMcpOAuth(k, v) };
    this.storage = store;
    this.key = oauthKey(opts.name, opts.serverUrl);
    /** @type {{ port?: number, redirectUri?: string, client?: any, tokens?: any }} */
    this.record = {};
    this._verifier = undefined;
    this._state = undefined;
    /** @type {Promise<string> | null} resolves with the authorization code once the browser returns */
    this.pendingAuthorization = null;
    /** @type {(() => void) | null} called once a sign-in has started (the browser is about to open) */
    this.onRedirect = null;
    this._server = null;
  }

  /** Loads the saved record and settles on the loopback port (reused so the registered redirect URI stays valid). */
  async load() {
    this.record = (await this.storage.get(this.key)) || {};
    if (!Number.isInteger(this.record.port) || this.record.port < 1024 || this.record.port > 65535) {
      this.record = { tokens: this.record.tokens, port: await freePort() };
    }
    return this;
  }

  async _save() { await this.storage.set(this.key, this.record); }

  get redirectUrl() { return `http://127.0.0.1:${this.record.port}${CALLBACK_PATH}`; }

  get clientMetadata() {
    return {
      client_name: 'DROPs',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(this.scope ? { scope: this.scope } : {}),
    };
  }

  state() {
    this._state = crypto.randomBytes(24).toString('base64url');
    return this._state;
  }

  clientInformation() {
    // A registration made for another redirect URI is useless: register again.
    return this.record.client && this.record.redirectUri === this.redirectUrl ? this.record.client : undefined;
  }

  async saveClientInformation(info) {
    this.record.client = info;
    this.record.redirectUri = this.redirectUrl;
    await this._save();
  }

  tokens() { return this.record.tokens; }

  async saveTokens(tokens) {
    this.record.tokens = tokens;
    await this._save();
  }

  saveCodeVerifier(verifier) { this._verifier = verifier; }

  codeVerifier() {
    if (!this._verifier) throw new Error('No PKCE code verifier saved for this sign-in.');
    return this._verifier;
  }

  async invalidateCredentials(scope) {
    if (scope === 'all' || scope === 'client') { delete this.record.client; delete this.record.redirectUri; }
    if (scope === 'all' || scope === 'tokens') delete this.record.tokens;
    if (scope === 'all' || scope === 'verifier') this._verifier = undefined;
    await this._save();
  }

  /** Starts the loopback listener, then asks main to open the URL. The code arrives via `pendingAuthorization`. */
  async redirectToAuthorization(authorizationUrl) {
    const url = assertSafeAuthorizationUrl(authorizationUrl, { allowLocal: this.allowLocal });
    if (!this._state || url.searchParams.get('state') !== this._state) throw new Error('MCP sign-in URL lost its state parameter.');
    this.closeListener();
    const expectedState = this._state;
    let resolveCode;
    let rejectCode;
    const pending = new Promise((resolve, reject) => { resolveCode = resolve; rejectCode = reject; });
    pending.catch(() => {}); // the caller may never await it (e.g. the sync was cancelled)
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method !== 'GET' || reqUrl.pathname !== CALLBACK_PATH || reqUrl.searchParams.get('state') !== expectedState) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }
      const code = reqUrl.searchParams.get('code');
      const error = reqUrl.searchParams.get('error');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'" })
        .end(`<!doctype html><meta charset="utf-8"><title>DROPs</title><p>${code ? 'Signed in. You can close this window and return to DROPs.' : 'Sign-in did not finish. You can close this window.'}</p>`);
      this.closeListener();
      if (code && code.length <= 4096) resolveCode(code);
      else rejectCode(new Error(`MCP sign-in failed${error ? `: ${clean(error, 80)}` : '.'}`));
    });
    server.headersTimeout = 10_000;
    server.requestTimeout = 10_000;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.record.port, '127.0.0.1', () => resolve(undefined));
    }).catch(async (err) => {
      // The port is taken: pick another one next time (which needs a new client registration).
      this.record = { tokens: this.record.tokens, port: await freePort() };
      await this._save().catch(() => {});
      throw new Error(`MCP sign-in could not listen on its loopback port (${clean(err.code || err.message, 40)}). Reconnect to try again.`);
    });
    this._server = server;
    const timer = setTimeout(() => { this.closeListener(); rejectCode(new Error('MCP sign-in timed out.')); }, this.timeoutMs);
    timer.unref?.();
    this.pendingAuthorization = pending.finally(() => clearTimeout(timer));
    this.pendingAuthorization.catch(() => {});
    this.onRedirect?.();
    // Not awaited: the SDK fails the request with UnauthorizedError right away, and the user may take a
    // while to answer the confirmation before the browser opens.
    Promise.resolve().then(() => this.openUrl(this.name, url)).then((opened) => {
      if (opened) return;
      this.closeListener();
      rejectCode(Object.assign(new Error('Sign-in was declined.'), { declined: true }));
    }, (err) => { this.closeListener(); rejectCode(err); });
  }

  closeListener() {
    const srv = this._server;
    this._server = null;
    if (srv) { try { srv.close(); srv.closeAllConnections?.(); } catch { /* ignore */ } }
  }
}

module.exports = { McpOAuthProvider, oauthKey, assertSafeAuthorizationUrl, CALLBACK_PATH };
