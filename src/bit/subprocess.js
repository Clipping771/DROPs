// @ts-check
'use strict';

const fs = require('node:fs');
const IS_WIN = process.platform === 'win32';

const SENSITIVE_ENV_RE = /(?:^(?:DROPS|H2O)_|(?:^|_)(?:API_?KEY|AUTH_?TOKEN|ACCESS_?TOKEN|REFRESH_?TOKEN|BOT_?TOKEN|TOKEN|KEY|SECRET(?:_?KEY)?|PRIVATE_?KEY|PASSWORD|PASSWD|DSN|COOKIE)$|^(?:AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AZURE_CLIENT_SECRET|GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN|NPM_TOKEN|NODE_AUTH_TOKEN|HF_TOKEN|SLACK_TOKEN|DATABASE_URL|REDIS_URL)$)/i;
/**
 * Returns a copy of `base` (default `process.env`) with API keys, tokens, and internal DROPs/H2O secrets removed.
 * @param {Record<string, string | undefined>} [extra]
 * @param {NodeJS.ProcessEnv} [base]
 * @returns {Record<string, string>}
 */
function scrubEnv(extra = {}, base = process.env) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [k, v] of Object.entries(base || {})) {
    // Project test runners must start a fresh run even when DROPs itself is under node --test.
    if (v === undefined || k === 'NODE_TEST_CONTEXT' || SENSITIVE_ENV_RE.test(k)) continue;
    env[k] = String(v);
  }
  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined) env[k] = String(v);
    }
  }
  return env;
}

/** Keep a hidden console available to nested Windows CLI processes and preserve their stdio. */
function withCapturedStdio(launch, streams = ['pipe', 'pipe', 'pipe']) {
  if (!IS_WIN) return launch(streams);
  // Keep SW_HIDE and let descendants inherit the host console. Windows libuv
  // sets CREATE_NO_WINDOW when the first inherited descriptor is the last entry.
  // The ignored slot after NUL keeps the descriptor away from that branch.
  const fd = fs.openSync(require('node:os').devNull, 'r');
  try { return launch([...streams, fd, 'ignore']); }
  finally { fs.closeSync(fd); }
}
module.exports = { scrubEnv, withCapturedStdio };
