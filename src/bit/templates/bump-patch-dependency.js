// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

const id = 'bump-patch-dependency';

function detect(finding) {
  if (finding?.kind !== 'dependency-patch') return false;
  const match = /\b(\d+)\.(\d+)\.(\d+)\s*(?:->|to)\s*(\1)\.(\2)\.(\d+)\b/.exec(finding.evidence?.[0] || finding.summary || '');
  return Boolean(match && Number(match[6]) > Number(match[3]));
}

function transform(worktreeDir, finding) {
  const ev = `${finding.summary}\n${(finding.evidence || []).join('\n')}`;
  const m = ev.match(/([a-zA-Z0-9_@/-]+)\s+(\d+)\.(\d+)\.(\d+)\s*(?:->|to)\s*(\2)\.(\3)\.(\d+)/);
  if (!m) return { applied: false, filesChanged: [], reason: 'No patch-only version bump found' };
  const [, pkgName, maj, min, oldPatch, , , nextPatch] = m;
  if (Number(nextPatch) <= Number(oldPatch)) return { applied: false, filesChanged: [], reason: 'Patch update must move forward' };
  const oldVer = `${maj}.${min}.${oldPatch}`;
  if (['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']
    .some((name) => fs.existsSync(path.join(worktreeDir, name)))) {
    return { applied: false, filesChanged: [], reason: 'Dependency update requires a verified lockfile change' };
  }
  const nextVer = `${maj}.${min}.${nextPatch}`;

  const pkgPath = path.join(worktreeDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return { applied: false, filesChanged: [], reason: 'package.json not found' };
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  let updated = false;
  for (const sec of ['dependencies', 'devDependencies']) {
    if (pkg[sec] && typeof pkg[sec][pkgName] === 'string') {
      const current = pkg[sec][pkgName];
      const prefix = current.match(/^[\^~]/)?.[0] || '';
      if (current.slice(prefix.length) !== oldVer) continue;
      pkg[sec][pkgName] = `${prefix}${nextVer}`;
      updated = true;
    }
  }
  if (!updated) return { applied: false, filesChanged: [], reason: `Package ${pkgName} not in package.json` };
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  return { applied: true, filesChanged: ['package.json'], linesChanged: 1 };
}

module.exports = { id, detect, transform };
