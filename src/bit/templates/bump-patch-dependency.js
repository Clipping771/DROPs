// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

const id = 'bump-patch-dependency';

function detect(finding) {
  return finding?.kind === 'dependency-patch' && /\b(\d+)\.(\d+)\.(\d+)\s*(?:->|to)\s*(\1)\.(\2)\.(\d+)\b/.test(finding.evidence?.[0] || finding.summary || '');
}

function transform(worktreeDir, finding) {
  const ev = `${finding.summary}\n${(finding.evidence || []).join('\n')}`;
  const m = ev.match(/([a-zA-Z0-9_@/-]+)\s+(\d+)\.(\d+)\.(\d+)\s*(?:->|to)\s*(\2)\.(\3)\.(\d+)/);
  if (!m) return { applied: false, filesChanged: [], reason: 'No patch-only version bump found' };
  const [, pkgName, maj, min, , , , nextPatch] = m;
  const nextVer = `${maj}.${min}.${nextPatch}`;

  const pkgPath = path.join(worktreeDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return { applied: false, filesChanged: [], reason: 'package.json not found' };
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  let updated = false;
  for (const sec of ['dependencies', 'devDependencies']) {
    if (pkg[sec] && typeof pkg[sec][pkgName] === 'string') {
      const prefix = pkg[sec][pkgName].match(/^[\^~]/)?.[0] || '';
      pkg[sec][pkgName] = `${prefix}${nextVer}`;
      updated = true;
    }
  }
  if (!updated) return { applied: false, filesChanged: [], reason: `Package ${pkgName} not in package.json` };
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  return { applied: true, filesChanged: ['package.json'], linesChanged: 1 };
}

module.exports = { id, detect, transform };
