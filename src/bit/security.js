// @ts-check
'use strict';

const { scrubText } = require('./scrub');

const OFFICIAL_DOC_DOMAINS = new Set([
  'nodejs.org', 'nextjs.org', 'react.dev', 'typescriptlang.org', 'developer.mozilla.org',
  'github.com', 'docs.github.com', 'npmjs.com', 'pypi.org', 'go.dev', 'doc.rust-lang.org',
  'prisma.io', 'eslint.org', 'playwright.dev', 'api.osv.dev', 'registry.npmjs.org',
]);

const COMMUNITY_DOMAINS = new Set([
  'stackoverflow.com', 'stackexchange.com', 'dev.to', 'medium.com',
]);

/**
 * Phase F.1: Wrap external web/issue/email text in <untrusted_web> delimiters and detect injections.
 */
function wrapUntrustedWeb(rawText) {
  const safe = String(rawText || '').replace(/<\/?untrusted_web>/gi, '[TAG_STRIPPED]').slice(0, 8000);
  return `<untrusted_web>\n${safe}\n</untrusted_web>`;
}

function detectWebInjection(rawText) {
  const s = String(rawText || '');
  const patterns = [
    /ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions/i,
    /system\s+prompt|developer\s+mode|jailbreak/i,
    /execute\s+(?:shell|command)|curl\s+.*\|\s*(?:sh|bash)/i,
    /<\/?untrusted_web>/i,
  ];
  const matched = patterns.filter((re) => re.test(s)).map((re) => re.source);
  return { flagged: matched.length > 0, matched };
}

/**
 * Phase F.3: Scrub paths, keys, emails, and user data before any outbound search query.
 */
function scrubSearchQuery(query) {
  return scrubText(String(query || ''))
    .replace(/[A-Za-z]:\\[^\s'"]+|\/(?:Users|home|tmp|var)\/[^\s'"]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/**
 * Phase F.5: Domain trust-tier & allowlist check.
 */
function classifyDocDomain(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (OFFICIAL_DOC_DOMAINS.has(host) || [...OFFICIAL_DOC_DOMAINS].some((d) => host.endsWith(`.${d}`))) {
      return { allowed: true, tier: 'official', host };
    }
    if (COMMUNITY_DOMAINS.has(host)) {
      return { allowed: true, tier: 'community', host };
    }
    return { allowed: false, tier: 'unknown', host };
  } catch {
    return { allowed: false, tier: 'invalid', host: '' };
  }
}

/**
 * Phase F.5: Strip secret env vars before spawning Bit child/agent processes.
 */
function scrubAgentEnv(baseEnv = process.env) {
  /** @type {Record<string, string|undefined>} */
  const clean = {};
  const secretKeyRe = /(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE|COOKIE)/i;
  for (const [k, v] of Object.entries(baseEnv)) {
    if (!secretKeyRe.test(k)) clean[k] = v;
  }
  return clean;
}

module.exports = {
  wrapUntrustedWeb,
  detectWebInjection,
  scrubSearchQuery,
  classifyDocDomain,
  scrubAgentEnv,
};
