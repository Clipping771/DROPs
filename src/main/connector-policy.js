// @ts-check
// Day-1 policy inspection and JSONL audit log for external software connectors (Tier 1-4).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_AUDIT_BYTES = 2 * 1024 * 1024;

/**
 * Default path for the connector audit JSONL file.
 * Uses a per-process temp file during `node --test` runs so tests stay isolated.
 * @returns {string}
 */
function defaultAuditPath() {
  const brand = require('./brand');
  if (brand.env('CONNECTOR_AUDIT_FILE')) return brand.env('CONNECTOR_AUDIT_FILE');
  if (process.env.NODE_TEST_CONTEXT) {
    return path.join(os.tmpdir(), `drops-connector-audit-test-${process.pid}.jsonl`);
  }
  return path.join(brand.appDataDir(), 'connector-audit.jsonl');
}

/**
 * Inspect an MCP server configuration (Tier 1) for source provenance and permission scope
 * before trusting or connecting it.
 * @param {string} name
 * @param {Record<string, any>} [cfg]
 * @returns {{ ok: boolean, tier: 1, name: string, sourceKind: 'stdio' | 'http' | 'invalid', permissionScope: 'scoped' | 'broad', warnings: string[] }}
 */
function inspectMcpServerConfig(name, cfg = {}) {
  const warnings = [];
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const isHttp = typeof c.url === 'string' && c.url.trim().length > 0;
  const isStdio = typeof c.command === 'string' && c.command.trim().length > 0;
  const sourceKind = isHttp ? 'http' : isStdio ? 'stdio' : 'invalid';

  if (sourceKind === 'invalid') {
    warnings.push('Missing both "command" (stdio) and "url" (http/sse).');
  }

  if (isStdio) {
    const cmd = String(c.command).trim();
    const args = Array.isArray(c.args) ? c.args.map(String) : [];
    if (/^(?:npx|bunx|uvx)$/i.test(path.basename(cmd)) && args.includes('-y')) {
      const pkg = args.find((a) => !a.startsWith('-')) || '';
      if (pkg && !/@\d|==/.test(pkg)) {
        warnings.push(`Unpinned package "${pkg}" with auto-install (-y); pin a version and verify its source.`);
      }
    }
    if (c.env && typeof c.env === 'object') {
      const secretKeys = Object.keys(c.env).filter((k) => /(?:token|secret|key|password|auth)/i.test(k));
      if (secretKeys.length > 3) {
        warnings.push(`Passing ${secretKeys.length} credential-like env vars; limit to only what this server needs.`);
      }
    }
  }

  if (isHttp) {
    try {
      const u = new URL(c.url);
      const isLocal = /^(?:localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname);
      if (u.protocol === 'http:' && !isLocal) {
        warnings.push('Remote MCP URL uses unencrypted http://; prefer https://.');
      }
    } catch {
      warnings.push('Malformed MCP server URL.');
    }
  }

  const hasAllow = Array.isArray(c.allowTools) && c.allowTools.length > 0;
  const hasDeny = Array.isArray(c.denyTools) && c.denyTools.length > 0;
  const hasRo = Array.isArray(c.readOnlyTools) && c.readOnlyTools.length > 0;
  const permissionScope = (hasAllow || hasDeny || hasRo) ? 'scoped' : 'broad';
  if (permissionScope === 'broad') {
    warnings.push('No allowTools, denyTools, or readOnlyTools filter configured; all server tools will be exposed.');
  }

  return {
    ok: sourceKind !== 'invalid',
    tier: 1,
    name: String(name || ''),
    sourceKind,
    permissionScope,
    warnings,
  };
}

/**
 * Redact sensitive strings from audit details before writing to disk.
 * @param {unknown} value
 * @returns {string}
 */
function sanitizeAuditDetails(value) {
  if (value == null) return '';
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  try {
    return require('./shell').redact(raw).text.slice(0, 500);
  } catch {
    return String(raw).slice(0, 500);
  }
}

/**
 * Append a structured connector audit entry to the JSONL audit log.
 * Best-effort: never throws so it cannot break tool execution.
 * @param {{ tier?: number, connector: string, action: string, outcome: 'ok' | 'error' | 'denied', destructive?: boolean, approvedBy?: string, sessionId?: string, details?: unknown }} entry
 * @param {string} [auditPath]
 * @returns {boolean}
 */
function recordConnectorAudit(entry, auditPath = defaultAuditPath()) {
  try {
    if (!entry || !entry.connector || !entry.action) return false;
    const dir = path.dirname(auditPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      if (fs.existsSync(auditPath) && fs.statSync(auditPath).size > MAX_AUDIT_BYTES) {
        const lines = fs.readFileSync(auditPath, 'utf8').trim().split('\n').slice(-500);
        fs.writeFileSync(auditPath, lines.join('\n') + (lines.length ? '\n' : ''), { encoding: 'utf8', mode: 0o600 });
      }
    } catch { /* best-effort rotation */ }

    const record = {
      ts: new Date().toISOString(),
      tier: Number(entry.tier) || 1,
      connector: String(entry.connector).slice(0, 80),
      action: String(entry.action).slice(0, 120),
      outcome: entry.outcome === 'denied' ? 'denied' : entry.outcome === 'error' ? 'error' : 'ok',
      destructive: !!entry.destructive,
      ...(entry.approvedBy ? { approvedBy: String(entry.approvedBy).slice(0, 40) } : {}),
      ...(entry.sessionId ? { sessionId: String(entry.sessionId).slice(0, 64) } : {}),
      ...(entry.details != null ? { details: sanitizeAuditDetails(entry.details) } : {}),
    };
    fs.appendFileSync(auditPath, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
    try { require('./store').restrictFilePermissions?.(auditPath, { isDir: false }); } catch { /* best effort */ }
    return true;
  } catch {
    return false;
  }
}

/**
 * Read recent connector audit entries (newest first).
 * @param {{ limit?: number, connector?: string, auditPath?: string }} [opts]
 * @returns {Array<Record<string, any>>}
 */
function readConnectorAudit(opts = {}) {
  const limit = Math.max(1, Math.min(500, Number(opts.limit) || 50));
  const auditPath = opts.auditPath || defaultAuditPath();
  if (!fs.existsSync(auditPath)) return [];
  try {
    const lines = fs.readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean);
    const parsed = [];
    for (let i = lines.length - 1; i >= 0 && parsed.length < limit; i--) {
      try {
        const row = JSON.parse(lines[i]);
        if (opts.connector && row.connector !== opts.connector) continue;
        parsed.push(row);
      } catch { /* skip malformed line */ }
    }
    return parsed;
  } catch {
    return [];
  }
}

module.exports = {
  defaultAuditPath,
  inspectMcpServerConfig,
  recordConnectorAudit,
  readConnectorAudit,
};
