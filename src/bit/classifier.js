// @ts-check
'use strict';

const crypto = require('crypto');
const { scrubText } = require('./scrub');

const FP_VERSION = 2;

/**
 * Extract project stack frames (excluding node_modules) from an error/stack trace.
 * @param {string} text
 * @returns {Array<{ file: string, line: number, func: string }>}
 */
function extractStackFrames(text) {
  const frames = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/at\s+(?:([a-zA-Z0-9_$.<>]+)\s+\()?([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]{1,6}):(\d+)(?::\d+)?\)?/);
    if (m) {
      const file = m[2].replace(/\\/g, '/');
      if (file.includes('node_modules')) continue;
      frames.push({ func: m[1] || '<anon>', file, line: Number(m[3]) });
      if (frames.length >= 5) break;
    }
  }
  return frames;
}

function computeImpactScore({ kind, severity, frames }) {
  let score = severity === 'critical' ? 90 : severity === 'high' ? 75 : severity === 'medium' ? 50 : 25;
  if (kind === 'build-error' || kind === 'broken-import' || kind === 'api-5xx') score += 15;
  if (frames?.length) score += 5;
  return Math.min(100, score);
}

/**
 * Group findings sharing the same fingerprint into one consolidated issue.
 * @param {any[]} findings
 */
function groupFindings(findings) {
  const byFp = new Map();
  for (const f of findings) {
    const cur = byFp.get(f.fingerprint);
    if (!cur) {
      byFp.set(f.fingerprint, { ...f, occurrences: 1 });
    } else {
      cur.occurrences += 1;
      for (const ev of f.evidence || []) {
        if (cur.evidence.length < 5 && !cur.evidence.includes(ev)) cur.evidence.push(ev);
      }
    }
  }
  return [...byFp.values()].sort((a, b) => (b.impactScore || 0) - (a.impactScore || 0));
}

/**
 * Normalize dynamic details (timestamps, line numbers, absolute paths) and hash into a stable fingerprint.
 * @param {{ kind: string, summary: string, file?: string }} input
 * @returns {string}
 */
function fingerprintFinding({ kind, summary, file = '' }) {
  const normSummary = scrubText(summary || '')
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '<TS>')
    .replace(/[A-Za-z]:\\[^\s:'"]+|\/(?:Users|home|tmp|var)\/[^\s:'"]+/g, '<PATH>')
    .replace(/:\d+(?::\d+)?/g, ':L')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const normFile = String(file || '').replace(/\\/g, '/').toLowerCase();
  const hash = crypto.createHash('sha256').update(`${kind}|${normFile}|${normSummary}`).digest('hex');
  return `sha256:${hash}`;
}

/**
 * Deterministic rules-first classifier with optional frontier-model fallback.
 * @param {{ source: string, text: string }} obs
 * @param {{ useModel?: boolean, modelFn?: ((text: string) => Promise<{ kind?: string, severity?: string, summary?: string }|null>)|null }} [opts]
 * @returns {Promise<import('./types').Finding|null>}
 */
async function classifyObservation(obs, opts = {}) {
  const clean = scrubText(obs?.text || '').slice(0, 2000).trim();
  if (!clean) return null;

  let kind = null;
  /** @type {'low'|'medium'|'high'|'critical'} */
  let severity = 'medium';

  if (/Cannot find module|Module not found|ERR_MODULE_NOT_FOUND/i.test(clean)) {
    kind = 'broken-import';
  } else if (/Cannot read propert|TypeError:.*(?:null|undefined)|undefined is not an object/i.test(clean)) {
    kind = 'null-guard';
  } else if (/Unknown (?:config|key)|Unrecognized (?:option|key)|did you mean/i.test(clean)) {
    kind = 'config-typo';
    severity = 'low';
  } else if (/404.*\.(?:png|jpg|jpeg|svg|css|js|woff2?|ico)|\.(?:png|jpg|jpeg|svg|css|js|woff2?|ico).*404|ENOENT.*(?:public|assets|static)/i.test(clean)) {
    kind = 'missing-asset';
    severity = 'low';
  } else if (/Snapshot.*(?:mismatch|failed)|toMatchSnapshot/i.test(clean) && !/AssertionError|Expected .* toBe/i.test(clean)) {
    kind = 'snapshot-mismatch';
    severity = 'low';
  } else if (/(?:dead|broken) internal link/i.test(clean)) {
    kind = 'dead-internal-link';
    severity = 'low';
  } else if (/HTTP\s+404\b|Request failed\s*\(404\)|request failed:.*\b404\b|404\s+(?:GET|POST|PUT|PATCH|DELETE)\s+\//i.test(clean)) {
    kind = 'api-404';
    severity = 'high';
  } else if (/404\s+\/[a-z0-9/_-]+/i.test(clean)) {
    kind = 'dead-internal-link';
    severity = 'low';
  } else if (/HTTP\s+5\d\d\b|Request failed\s*\(5\d\d\)|Internal Server Error/i.test(clean)) {
    kind = 'api-5xx';
    severity = 'high';
  } else if (/HTTP\s+(?:401|403)\b|Unauthorized|Forbidden|\bCSRF\b/i.test(clean)) {
    kind = 'auth-error';
  } else if (/\bCORS\b|Access-Control-Allow-Origin/i.test(clean)) {
    kind = 'cors-error';
  } else if (/Hydration failed|Text content does not match|did not match\. Server:/i.test(clean)) {
    kind = 'hydration-mismatch';
  } else if (/SQLITE_ERROR|PrismaClient|PostgresError|ECONNREFUSED.*(?:5432|3306|27017)|relation .* does not exist|no such table/i.test(clean)) {
    kind = 'db-error';
    severity = 'high';
  } else if (/EADDRINUSE/i.test(clean)) {
    kind = 'port-in-use';
  } else if (/Missing.*(?:env|environment)|process\.env\.[A-Z0-9_]+.*undefined/i.test(clean)) {
    kind = 'env-missing';
    severity = 'high';
  } else if (/\bTS\d{4}:|SyntaxError|Module build failed|Build failed|CompileError/i.test(clean)) {
    kind = 'build-error';
    severity = 'high';
  } else if (/patch update|severity.*patch/i.test(clean)) {
    kind = 'dependency-patch';
    severity = 'low';
  } else if (/\b(FAIL|not ok|AssertionError)\b/i.test(clean)) {
    kind = 'test-failure';
  } else if (/\b(ERROR|FATAL|Exception|TypeError|ReferenceError|RangeError|ECONNREFUSED|ENOENT|Unhandled(?:Promise)?Rejection|request failed|console error|page error)\b/i.test(clean)) {
    kind = 'runtime-error';
  }

  if (!kind && opts.useModel && typeof opts.modelFn === 'function') {
    const mRes = await opts.modelFn(clean).catch(() => null);
    if (mRes?.kind) {
      kind = String(mRes.kind);
      if (mRes.severity === 'low' || mRes.severity === 'medium' || mRes.severity === 'high' || mRes.severity === 'critical') {
        severity = mRes.severity;
      }
    }
  }

  if (!kind) return null;

  const frames = extractStackFrames(clean);
  const fileMatch = frames[0]?.file || clean.match(/([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,6})(?::\d+)?/)?.[1] || '';
  const summary = clean.split(/\r?\n/)[0].slice(0, 200);
  const frameKey = frames.slice(0, 3).map((fr) => `${fr.file}:${fr.func}`).join('|');
  const fingerprint = fingerprintFinding({ kind, summary, file: frameKey || fileMatch });
  const impactScore = computeImpactScore({ kind, severity, frames });

  return {
    id: `fnd_${fingerprint.slice(7, 19)}`,
    kind,
    fingerprint,
    fpVersion: FP_VERSION,
    severity,
    impactScore,
    frames,
    confidence: 0.5,
    summary,
    evidence: [clean],
    detectedAt: new Date().toISOString(),
  };
}

module.exports = { classifyObservation, fingerprintFinding, extractStackFrames, groupFindings, FP_VERSION };
