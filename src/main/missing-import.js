// "Syntax OK" says nothing about a function that was never brought in: a file that calls summarize() without its import
// breaks only when it runs. Named here is only what is certain: every use of the name in the file is a call, so nothing
// there declares it, and a file the model has read or written exports it.
'use strict';
const fs = require('fs');
const path = require('path');

const JS = /\.(js|cjs|mjs)$/i;
const isModule = (code) => /\brequire\s*\(|\bmodule\.exports\b|\bexports\.\w|^\s*(import|export)\b/m.test(code);
/** Blanks out comments and texts, so that a word in them counts neither as a use nor as a declaration. Code inside a template is lost too. */
const bare = (code) => code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`/g, (m) => (m[0] === '/' ? ' ' : '""'));

/** The names a file exports. */
function exportsOf(code) {
  const names = new Set();
  for (const m of code.matchAll(/\bmodule\.exports\s*=\s*\{([^{}]*)\}/g)) for (const part of m[1].split(',')) { const n = /^\s*([\w$]+)\s*(:|$)/.exec(part); if (n) names.add(n[1]); }
  for (const m of code.matchAll(/\bexports\.([\w$]+)\s*=/g)) names.add(m[1]);
  for (const m of code.matchAll(/^\s*export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([\w$]+)/gm)) names.add(m[1]);
  for (const m of code.matchAll(/^\s*export\s*\{([^{}]*)\}/gm)) for (const part of m[1].split(',')) { const n = /([\w$]+)\s*$/.exec(part); if (n && n[1] !== 'default') names.add(n[1]); }
  return names;
}

/** Is the name only ever called in this code? `name() {` is a method and `function name(` a declaration, so both end the search. */
function onlyCalled(code, name) {
  let calls = 0;
  for (const m of code.matchAll(new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))) {
    const before = code.slice(0, m.index).trimEnd(), after = code.slice(m.index + name.length);
    if (/(^|[^.])\.$/.test(before)) continue; // a property of something else
    if (/\bfunction\s*\*?$/.test(before) || after[0] !== '(' || /^\([^()]*\)\s*\{/.test(after)) return false;
    calls++;
  }
  return calls > 0;
}

/** Calls in `content` to something another known file exports and this one never brings in: [{ name, from }]. */
function missingImports(abs, content, known) {
  if (!JS.test(abs)) return [];
  const code = bare(content);
  if (!isModule(code)) return []; // page scripts share their names without an import
  const found = new Map();
  for (const other of known) {
    if (other === abs || !JS.test(other) || found.size > 4) continue;
    let text; try { if (fs.statSync(other).size > 300_000) continue; text = bare(fs.readFileSync(other, 'utf8')); } catch { continue; }
    for (const name of exportsOf(text)) {
      if (found.has(name) || name in globalThis || !onlyCalled(code, name) || !onlyCalled(content, name)) continue; // the plain text too: a quote inside a pattern can hide a declaration
      const rel = path.relative(path.dirname(abs), other).replace(/\\/g, '/');
      found.set(name, rel.startsWith('.') ? rel : `./${rel}`);
    }
  }
  return [...found].map(([name, from]) => ({ name, from }));
}

module.exports = { missingImports };
