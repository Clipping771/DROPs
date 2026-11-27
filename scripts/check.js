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
    else if (ent.name.endsWith('.js')) out.push(p);
  }
  return out;
}

for (const dir of ['src/main', 'src/renderer', 'src/shared']) {
  for (const f of walkJs(dir)) execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
}
for (const extra of ['src/cli.js', 'scripts/check.js']) {
  if (fs.existsSync(extra)) execFileSync(process.execPath, ['--check', extra], { stdio: 'inherit' });
}
console.log('All files OK');
