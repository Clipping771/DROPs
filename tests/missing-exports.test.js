'use strict';
// A call to a function that a module does not export fails only when somebody uses the feature. This finds them all at once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'src', 'main');
const names = new Map();
/** The names a file exports, or null when its export is not a plain list. */
function exportsOf(file) {
  if (!names.has(file)) {
    const code = fs.readFileSync(file, 'utf8');
    const list = [...code.matchAll(/^module\.exports = \{([\s\S]*?)\};?\s*$/gm)].at(-1)?.[1];
    names.set(file, list && !list.includes('...') ? { list, extra: [...code.matchAll(/\bexports\.(\w+)\s*=/g)].map((m) => m[1]) } : null);
  }
  return names.get(file);
}
const has = (e, name) => e.extra.includes(name) || new RegExp(`(^|[\\s,{])(?:get )?${name}(?=\\s*(?:[,:(}]|$))`).test(e.list);

test('every function called on another module of the main process is exported there', () => {
  const missing = [];
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(DIR, f), 'utf8');
    const calls = [...code.matchAll(/require\('(\.\/[\w-]+)'\)\.(\w+)\s*\(/g)].map((m) => [m[1], m[2]]);
    for (const [, name, mod] of code.matchAll(/(?:const|let)\s+(\w+)\s*=\s*require\('(\.\/[\w-]+)'\);/g)) {
      for (const m of code.matchAll(new RegExp(`(?<![\\w.$])${name}\\.(\\w+)\\s*\\(`, 'g'))) calls.push([mod, m[1]]);
    }
    // main.js hands its store to this file.
    if (f === 'ipc-features.js') for (const m of code.matchAll(/\bstore\.(\w+)\s*\(/g)) calls.push(['./store', m[1]]);
    for (const [mod, fn] of calls) {
      const target = path.join(DIR, `${mod}.js`);
      const e = fs.existsSync(target) && exportsOf(target);
      if (e && !has(e, fn)) missing.push(`${f}: ${mod}.${fn}()`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});
