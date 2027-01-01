'use strict';
// "The code is there, but nobody can reach it." In a real run of an open-world game 26 cars stood still: the code asked for
// `driver === 'ai'` and nothing ever made a driver 'ai'; giveWeapon() was written and never called. Both can be counted.
const fs = require('fs'), path = require('path');
const { outline } = require('./code-outline');

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/i, TEXT = /\.(?:[cm]?[jt]sx?|html?|json|vue|svelte)$/i, SKIP = /^(?:node_modules|vendor|vendors|lib|libs|third_party|dist|build|coverage|\..*)$/i;
// Called by the language, the browser or a framework, not by a line of the project.
const CALLED_ELSEWHERE = /^(?:constructor|render|toString|toJSON|valueOf|connectedCallback|disconnectedCallback|attributeChangedCallback|component\w+|get\w*State\w*|main|default|setup|handler|on[A-Z]\w*|loader|action|GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;

// A test that gives the player a weapon proves the weapon, not that a player can ever get one: what only a test calls is not connected.
const TRYING = /(?:^|[\\/])(?:tests?|__tests__|specs?)[\\/]|(?:^|[\\/._-])(?:tests?|spec|harness|selftest|probe)(?=[._-])/i;

/** Comments go, strings stay: a name in a comment calls nothing. */
function bare(code) {
  return code.replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (all, text) => text || ' ');
}

function filesOf(dir, found = [], deep = 0) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  for (const e of entries) {
    if (found.length >= 400) break;
    if (e.isDirectory()) { if (deep < 6 && !SKIP.test(e.name)) filesOf(path.join(dir, e.name), found, deep + 1); } else if (TEXT.test(e.name) && !/\.min\.|package-lock/.test(e.name)) found.push(path.join(dir, e.name));
  }
  return found;
}

/** What was written in these files and can never happen: [{ file, line, what }]. */
function neverWired(root, changed) {
  // A package made for others is called from outside: an exported name without a caller is its purpose.
  let forOthers = false; try { const p = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); forOthers = !!(p.main || p.exports || p.module || p.bin); } catch { /* no package */ }
  const texts = new Map(); let size = 0;
  for (const f of filesOf(root)) { let t; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; } size += t.length; if (size > 4_000_000) return []; if (t.length > 30_000 && t.length / t.split('\n').length > 300) continue; /* packed by a tool */ texts.set(path.resolve(f), SCRIPT.test(f) ? bare(t) : t); }
  const all = [...texts].filter(([f]) => !TRYING.test(path.relative(root, f))).map(([, t]) => t).join('\n'), tried = [...texts].filter(([f]) => TRYING.test(path.relative(root, f))).map(([, t]) => t).join('\n'), count = new Map(), found = [];
  for (const m of all.matchAll(/[A-Za-z_$][\w$]*/g)) count.set(m[0], (count.get(m[0]) || 0) + 1);
  // A value is only ever asked for: every place where it stands is a comparison.
  const asked = /\.(\w+)\s*[!=]==?\s*(['"])([\w-]{1,40})\2/g;
  const made = all.replace(/[!=]==?\s*(['"])[\w-]{1,40}\1/g, ' ').replace(/(['"])[\w-]{1,40}\1\s*[!=]==?/g, ' ');
  for (const abs of changed.map((f) => path.resolve(f)).filter((f) => SCRIPT.test(f) && texts.has(f) && !TRYING.test(path.relative(root, f)))) {
    const code = texts.get(abs), file = path.relative(root, abs).replace(/\\/g, '/'), lineOf = (at) => code.slice(0, at).split('\n').length, seen = new Set();
    for (const line of outline(fs.readFileSync(abs, 'utf8'), abs)) {
      if (forOthers && !/^ {2}#/.test(line)) continue;
      const m = /^(?: {2}(#?\w+)\(|(?:export\s+)?(?:async\s+)?function\s*\*?\s*(\w+))/.exec(line), name = m?.[1] || m?.[2];
      if (name && !CALLED_ELSEWHERE.test(name) && count.get(name.replace('#', '')) === 1) found.push({ file, line: Number(/:(\d+)$/.exec(line)?.[1]) || 0, what: `${name}() is ${new RegExp(`\\b${name.replace('#', '')}\\b`).test(tried) ? 'called only by a test, never by the program' : 'never called'}` });
    }
    for (const m of code.matchAll(asked)) {
      const [, prop, , value] = m, key = `${prop}=${value}`;
      // Only a field whose words this project itself writes (x.driver = 'player'): what comes from outside can hold anything.
      if (!new RegExp(`\\.${prop}\\s*=(?!=)[^;\\n]*(['"\`])[\\w-]+\\1`).test(made)) continue;
      if (seen.has(key) || /^(?:typeof|type|key|code|tagName|nodeName|name|platform|ext|kind|method|readyState|visibilityState|pointerType|button|env|NODE_ENV|protocol|hostname|state|permission|constructor|id)$/.test(prop) || /^(?:fulfilled|rejected)$/.test(value) || /typeof\s+[\w.$]*$/.test(code.slice(Math.max(0, m.index - 40), m.index + m[1].length))) continue;
      seen.add(key);
      // Set as a text anywhere ('ai', "a b ai", `ai`), or as the key of an object ({ ai: ... }). A field that is only called so (this.ai) sets nothing.
      const v = value.replace(/-/g, '\\-');
      if (!new RegExp(`(['"\`])(?:(?!\\1)[^\\n])*(?<![\\w-])${v}(?![\\w-])|(?:[{,]\\s*|^\\s*)${v}\\s*:|>[^<\\n]*\\b${v}\\b`, 'm').test(made)) found.push({ file, line: lineOf(m.index), what: `asks for ${prop} === '${value}', but nothing ever sets '${value}'` });
    }
  }
  return found;
}

module.exports = { neverWired };
