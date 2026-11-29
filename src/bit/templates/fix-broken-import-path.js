// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

const id = 'fix-broken-import-path';

function findFiles(dir, name, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.bit') continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) findFiles(p, name, out);
    else if (ent.name === name || ent.name === `${name}.js` || ent.name === `${name}.ts`) out.push(p);
  }
  return out;
}

function detect(finding) {
  return finding?.kind === 'broken-import' && /Cannot find module|Module not found|ERR_MODULE_NOT_FOUND/i.test(finding.evidence?.[0] || finding.summary || '');
}

function transform(worktreeDir, finding) {
  const ev = `${finding.summary}\n${(finding.evidence || []).join('\n')}`;
  const modM = ev.match(/(?:Cannot find module|Module not found(?::\s*Error:\s*Can't resolve)?|Can't resolve)\s*['"]([^'"]+)['"]/i);
  if (!modM) return { applied: false, filesChanged: [], reason: 'Could not extract missing module specifier' };
  const missingSpec = modM[1];
  const baseName = path.basename(missingSpec).replace(/\.(js|ts|mjs|cjs)$/, '');
  const candidates = findFiles(worktreeDir, baseName);
  if (candidates.length !== 1) {
    return { applied: false, filesChanged: [], reason: `Expected 1 candidate for ${baseName}, found ${candidates.length}` };
  }
  const targetAbs = candidates[0];
  const allJs = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.bit') continue;
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(js|ts|mjs|cjs)$/.test(ent.name)) allJs.push(p);
    }
  };
  walk(worktreeDir);

  const changed = [];
  let linesChanged = 0;
  for (const f of allJs) {
    const raw = fs.readFileSync(f, 'utf8');
    if (!raw.includes(`'${missingSpec}'`) && !raw.includes(`"${missingSpec}"`)) continue;
    let rel = path.relative(path.dirname(f), targetAbs).replace(/\\/g, '/').replace(/\.(js|ts|mjs|cjs)$/, '');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    const updated = raw.split(`'${missingSpec}'`).join(`'${rel}'`).split(`"${missingSpec}"`).join(`"${rel}"`);
    if (updated !== raw) {
      fs.writeFileSync(f, updated, 'utf8');
      changed.push(path.relative(worktreeDir, f).replace(/\\/g, '/'));
      linesChanged += 1;
    }
  }
  return { applied: changed.length > 0, filesChanged: changed, linesChanged };
}

module.exports = { id, detect, transform };
