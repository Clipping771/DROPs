const http = require('node:http');
const crypto = require('node:crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');

/** A local MCP server protected by a tiny OAuth authorization server (same origin). */
async function oauthServer({ authorizationServers } = {}) {
  const codes = new Map();
  const tokens = new Set();
  const hits = [];
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    hits.push(`${req.method} ${url.pathname}`);
    const body = await new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(b)); });
    const json = (status, value) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return json(200, { resource: `${base}/mcp`, authorization_servers: authorizationServers || [base] });
    }
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return json(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
    }
    if (url.pathname === '/register' && req.method === 'POST') return json(201, { ...JSON.parse(body), client_id: 'client-1' });
    if (url.pathname === '/authorize') {
      const code = crypto.randomBytes(8).toString('hex');
      codes.set(code, url.searchParams.get('code_challenge'));
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state'));
      return res.writeHead(302, { Location: back.href }).end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const form = new URLSearchParams(body);
      const challenge = codes.get(form.get('code'));
      const expected = crypto.createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
      if (!challenge || challenge !== expected) return json(400, { error: 'invalid_grant' });
      codes.delete(form.get('code'));
      const token = crypto.randomBytes(8).toString('hex');
      tokens.add(token);
      return json(200, { access_token: token, token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-1' });
    }
    if (url.pathname === '/mcp') {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
      if (!bearer || !tokens.has(bearer)) {
        return res.writeHead(401, { 'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }).end();
      }
      const server = new McpServer({ name: 'secured', version: '1.0.0' });
      server.registerTool('whoami', { description: 'x' }, async () => ({ content: [{ type: 'text', text: 'signed in' }] }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      return transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  return { base, hits, tokens, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
}

module.exports = { oauthServer };
