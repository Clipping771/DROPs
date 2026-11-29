// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

const id = 'fix-missing-asset-path';

function findAsset(dir, fileName, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.bit') continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) findAsset(p, fileName, out);
    else if (ent.name === fileName) out.push(p);
  }
  return out;
}

function detect(finding) {
  return finding?.kind === 'missing-asset';
}

function transform(worktreeDir, finding) {
  const ev = `${finding.summary}\n${(finding.evidence || []).join('\n')}`;
  const m = ev.match(/([a-zA-Z0-9_./-]+\.(?:png|jpg|jpeg|svg|css|js|woff2?|ico))/i);
  if (!m) return { applied: false, filesChanged: [], reason: 'No asset path found' };
  const badPath = m[1];
  const fileName = path.basename(badPath);
  const found = findAsset(worktreeDir, fileName);
  if (found.length !== 1) return { applied: false, filesChanged: [], reason: 'Unique asset not found' };
  const newPath = path.relative(worktreeDir, found[0]).replace(/\\/g, '/');

  const changed = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.bit') continue;
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(html|js|ts|jsx|tsx|css|json)$/.test(ent.name)) {
        const raw = fs.readFileSync(p, 'utf8');
        if (raw.includes(badPath)) {
          fs.writeFileSync(p, raw.split(badPath).join(newPath), 'utf8');
          changed.push(path.relative(worktreeDir, p).replace(/\\/g, '/'));
        }
      }
    }
  };
  walk(worktreeDir);
  return { applied: changed.length > 0, filesChanged: changed, linesChanged: changed.length };
}

module.exports = { id, detect, transform };
