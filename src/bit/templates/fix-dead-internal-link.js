// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

const id = 'fix-dead-internal-link';

function detect(finding) {
  return finding?.kind === 'dead-internal-link';
}

function transform(worktreeDir, finding) {
  const ev = `${finding.summary}\n${(finding.evidence || []).join('\n')}`;
  const m = ev.match(/(\/[a-zA-Z0-9/_-]+)\s*(?:->|should be|moved to)\s*(\/[a-zA-Z0-9/_-]+)/i);
  if (!m) return { applied: false, filesChanged: [], reason: 'No dead/target internal route pair found' };
  const [, badRoute, goodRoute] = m;

  const changed = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.bit') continue;
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(html|js|ts|jsx|tsx|md)$/.test(ent.name)) {
        const raw = fs.readFileSync(p, 'utf8');
        if (raw.includes(badRoute)) {
          fs.writeFileSync(p, raw.split(badRoute).join(goodRoute), 'utf8');
          changed.push(path.relative(worktreeDir, p).replace(/\\/g, '/'));
        }
      }
    }
  };
  walk(worktreeDir);
  return { applied: changed.length > 0, filesChanged: changed, linesChanged: changed.length };
}

module.exports = { id, detect, transform };
