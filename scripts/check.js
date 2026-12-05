// Syntax-checks every source file recursively (including src/cli.js and scripts/).
const { execFileSync } = require('child_process');
const { Script } = require('node:vm');
const { wrap } = require('node:module');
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
  for (const file of walkJs(dir)) {
    if (file.endsWith('.mjs')) {
      execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    } else {
      const source = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/^#![^\r\n]*/, '');
      new Script(file.startsWith(path.join('src', 'renderer') + path.sep) ? source : wrap(source), { filename: file });
    }
  }
}
console.log('All files OK');
