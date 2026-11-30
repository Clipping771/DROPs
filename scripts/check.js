// Syntax-checks every source file recursively (including src/cli.js and scripts/).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function walkJs(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkJs(p));
    else if (/\.[cm]?js$/.test(ent.name)) out.push(p);
  }
  return out;
}

for (const dir of ['src', 'scripts']) {
  for (const f of walkJs(dir)) execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
}
console.log('All files OK');
