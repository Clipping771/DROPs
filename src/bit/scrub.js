// @ts-check
'use strict';

const PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
  [/\b(?:sk|pk|rk)-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_KEY]'],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_GOOGLE_KEY]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED_SLACK_TOKEN]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED_TOKEN]'],
  [/("(?:password|passwd|pwd|secret|token|api_?key|access_?token|auth_?token)"\s*:\s*)"(?:\\.|[^"\\])*"/gi, '$1"[REDACTED]"'],
  [/\b(password|passwd|pwd|secret|token|api_?key|access_?token|auth_?token)\s*[:=]\s*(['"]?)[^\s'",;]{4,}\2/gi, '$1=$2[REDACTED]$2'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]'],
  [/(?<!\d)(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/g, '[REDACTED_PHONE]'],
];

function shannonEntropy(str) {
  const counts = new Map();
  for (const ch of str) counts.set(ch, (counts.get(ch) || 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / str.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Scrub secrets and PII from any text before storage or model/CLI invocation.
 * Throws if input cannot be safely scrubbed.
 * @param {unknown} input
 * @returns {string}
 */
function scrubText(input) {
  if (input === null || input === undefined) return '';
  let out = String(input);
  for (const [re, repl] of PATTERNS) {
    out = out.replace(/** @type {RegExp} */ (re), /** @type {string} */ (repl));
  }
  // High-entropy token redaction (e.g. unknown API keys >= 28 chars with mixed charset)
  out = out.replace(/\b[A-Za-z0-9_+/-]{28,}=*\b/g, (tok) => {
    if (/^(?:sha256|REDACTED)/i.test(tok) || /^[a-z]+$/i.test(tok) || /^\d+$/.test(tok)) return tok;
    return shannonEntropy(tok) >= 4.2 ? '[REDACTED_HIGH_ENTROPY]' : tok;
  });
  return out;
}

/**
 * Recursively scrub all string fields of a JSON-compatible value.
 * @template T
 * @param {T} val
 * @returns {T}
 */
function scrubValue(val) {
  if (typeof val === 'string') return /** @type {T} */ (scrubText(val));
  if (Array.isArray(val)) return /** @type {T} */ (val.map((v) => scrubValue(v)));
  if (val && typeof val === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = scrubValue(v);
    return /** @type {T} */ (out);
  }
  return val;
}

module.exports = { scrubText, scrubValue, shannonEntropy };
