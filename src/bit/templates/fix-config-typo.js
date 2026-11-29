// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

const id = 'fix-config-typo';

function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

function detect(finding) {
  return finding?.kind === 'config-typo' && /Unknown (?:config|key)|Unrecognized (?:option|key)/i.test(finding.evidence?.[0] || finding.summary || '');
}

function transform(worktreeDir, finding) {
  const ev = `${finding.summary}\n${(finding.evidence || []).join('\n')}`;
  const m = ev.match(/Unknown (?:config|key)\s*['"]?([a-zA-Z0-9_-]+)['"]?.*(?:expected|known|did you mean)\s*['"]?([a-zA-Z0-9_-]+)['"]?/i);
  if (!m) return { applied: false, filesChanged: [], reason: 'Could not extract unknown/known key pair' };
  const [, badKey, goodKey] = m;
  if (editDistance(badKey, goodKey) > 2) return { applied: false, filesChanged: [], reason: 'Edit distance > 2' };

  const cfgFiles = fs.readdirSync(worktreeDir).filter((f) => /config.*\.json$/i.test(f) && f !== 'bit.config.json');
  const changed = [];
  for (const rel of cfgFiles) {
    const abs = path.join(worktreeDir, rel);
    const raw = fs.readFileSync(abs, 'utf8');
    const parsed = JSON.parse(raw);
    if (badKey in parsed && !(goodKey in parsed)) {
      parsed[goodKey] = parsed[badKey];
      delete parsed[badKey];
      fs.writeFileSync(abs, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
      changed.push(rel);
    }
  }
  return { applied: changed.length > 0, filesChanged: changed, linesChanged: changed.length * 2 };
}

module.exports = { id, detect, transform, editDistance };
