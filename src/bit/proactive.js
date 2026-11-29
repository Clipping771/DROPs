// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function execFileAsync(cmd, args, cwd, timeout = 20_000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

/**
 * Install safe non-destructive git hooks (post-merge, post-checkout) to trigger Bit checks after pulls.
 * @param {string} rootDir
 */
function installBitGitHooks(rootDir) {
  const hooksDir = path.join(rootDir, '.git', 'hooks');
  if (!fs.existsSync(hooksDir)) return { installed: false, reason: 'No .git/hooks directory' };
  const marker = '# DROPs Bit auto-check';
  const snippet = `\n${marker}\nnode src/bit/cli.js check >/dev/null 2>&1 || true\n`;
  const updated = [];
  for (const hookName of ['post-merge', 'post-checkout']) {
    const hookPath = path.join(hooksDir, hookName);
    const cur = fs.existsSync(hookPath) ? fs.readFileSync(hookPath, 'utf8') : '#!/bin/sh\n';
    if (!cur.includes(marker)) {
      fs.writeFileSync(hookPath, cur + snippet, { encoding: 'utf8', mode: 0o755 });
      updated.push(hookName);
    }
  }
  return { installed: true, hooks: updated };
}

/**
 * Ingest recent failed GitHub Actions CI runs via `gh` CLI (if available and signed in).
 * @param {string} rootDir
 */
async function ingestGitHubActionsFailures(rootDir) {
  const list = await execFileAsync('gh', ['run', 'list', '--status', 'failure', '--limit', '2', '--json', 'databaseId,name,headBranch'], rootDir);
  if (!list.ok || !list.stdout.trim()) return [];
  let runs = [];
  try { runs = JSON.parse(list.stdout); } catch { return []; }
  const out = [];
  for (const r of runs) {
    if (!r?.databaseId) continue;
    const view = await execFileAsync('gh', ['run', 'view', String(r.databaseId), '--log-failed'], rootDir);
    if (view.stdout.trim()) {
      out.push({ source: `ci:${r.name || r.databaseId}`, text: view.stdout.slice(0, 2000) });
    }
  }
  return out;
}

/**
 * Scheduled health checks (report/propose only): .env vs .env.example, npm audit.
 * @param {string} rootDir
 */
async function runScheduledHealthChecks(rootDir) {
  const reports = [];

  // 1. Compare .env and .env.example
  const envExPath = path.join(rootDir, '.env.example');
  const envPath = path.join(rootDir, '.env');
  if (fs.existsSync(envExPath)) {
    const parseKeys = (txt) => txt.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => l.split('=')[0].trim());
    const expected = parseKeys(fs.readFileSync(envExPath, 'utf8'));
    const actual = new Set(fs.existsSync(envPath) ? parseKeys(fs.readFileSync(envPath, 'utf8')) : []);
    const missing = expected.filter((k) => !actual.has(k));
    if (missing.length) {
      reports.push({ kind: 'env-missing', severity: 'medium', summary: `Missing .env keys from .env.example: ${missing.join(', ')}` });
    }
  }

  // 2. npm audit summary (if package-lock.json exists)
  if (fs.existsSync(path.join(rootDir, 'package-lock.json'))) {
    const aud = await execFileAsync('npm', ['audit', '--json'], rootDir, 30_000);
    try {
      const parsed = JSON.parse(aud.stdout || '{}');
      const total = Number(parsed?.metadata?.vulnerabilities?.total || 0);
      if (total > 0) {
        reports.push({ kind: 'dependency-patch', severity: 'low', summary: `npm audit reported ${total} vulnerability/vulnerabilities` });
      }
    } catch { /* ignore */ }
  }

  return reports;
}

module.exports = {
  installBitGitHooks,
  ingestGitHubActionsFailures,
  runScheduledHealthChecks,
};
