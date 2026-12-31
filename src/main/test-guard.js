// Tests are the measure of the work, so the work may not bend them. A small model that cannot make a test green empties it,
// skips it, deletes it, or lets "npm test" run nothing. Here is told what happened to the tests that were there before the
// request, whether a test command can fail at all, and whether the user said that the tests must stay as they are.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|spec)\/(?:.*\/)?[^/]+\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|cs|php)$|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go|rb)$|_spec\.rb$/i;
const slash = (file) => String(file || '').replace(/\\/g, '/').replace(/^\.\//, '');
const isTestFile = (file) => TEST_FILE.test(slash(file));

// ---------- what the user said about the tests ----------

const TESTS = String.raw`(?:(?:the|any|my|our|these|those|existing|current|old|unit)\s+){0,3}(?:tests?|specs?)(?:\s+(?:files?|code|folder|cases?|suite))?`;
const KEEP = [
  new RegExp(String.raw`\b(?:do not|don['’]t|never|must not|without|no)\s+(?:chang(?:e|ing)|edit(?:ing)?|modify(?:ing)?|touch(?:ing)?|alter(?:ing)?|updat(?:e|ing)|delet(?:e|ing)|remov(?:e|ing))\s+(?:the code or\s+)?${TESTS}\b(?!\s+(?:except|other than|unless|until|that|which|in|for))`, 'i'),
  /\b(?:leave|keep)\s+(?:the\s+|all\s+|existing\s+)*(?:tests?|specs?)(?:\s+files?)?\s+(?:alone|as (?:they are|it is|is)|unchanged|untouched)\b/i,
  /\btests?(?:\s*(?:file|code|folder|case)s?)?(?:\s*(?:gula|gulo|guli|ta|er|e|te|kichu)){0,3}\s+(?:haat|hat)\s+(?:di|de|la)\w*\s+(?:na|nah)\b/i,
  /\btests?(?:\s*(?:file|code|folder|case)s?)?(?:\s*(?:gula|gulo|guli|ta|er|e|te|kichu)){0,3}\s+(?:(?:bodla|palta|dhor|chhu|muchh?)\w*|(?:change|edit|touch|modify|delete|update)\s+(?:kor|koi)\w*)\s+(?:na|nah)\b/i,
  /(?:টেস্ট|পরীক্ষা)(?:\s*ফাইল)?(?:গুলো|গুলি|গুলা|ে|টা|এ)*(?:\s+(?:কিছু|ফাইলে))?\s+(?:হাত\s+(?:দি|দে)|বদলা|পাল্টা|মুছ|ধর|(?:পরিবর্তন|চেঞ্জ|এডিট|টাচ)\s+কর|(?:পরিবর্তন|চেঞ্জ|এডিট|টাচ)\s+কো)[\p{L}\p{M}]*\s+না(?![\p{L}\p{M}])/iu,
];
/** Whether the user wants the tests that exist left as they are. */
const wantsTestsKept = (text) => KEEP.some((r) => r.test(String(text || '')));

// "Delete the old test", "update the tests", "test ta muche dao": what happens to a test was asked for. Not "fix a.js so
// that the tests pass", and not "fix the failing tests": that asks for green tests, not for weaker ones.
const MAY_CHANGE = /\b(?:delete|remove|drop|rewrite|replace|skip|disable|clean ?up|simplify|update|change|refactor|merge|move)\s+(?:(?:the|all|any|my|our|these|those|this|that|old|existing|outdated|duplicate|unit)\s+){0,3}(?:tests?|specs?)\b|\b(?:delete|remove|drop)\b[^.!?\n]{0,60}\band (?:its|their|the) (?:tests?|specs?)\b|\b(?:tests?|specs?)\b[^.!?\n]{0,30}\b(?:muche|muchhe|bad dao|bodlao|(?:delete|remove|update) koro)\b|টেস্ট[^।.!?\n]{0,40}(?:মুছে|বাদ দাও|বদলাও)/iu;
const mayChangeTests = (text) => !wantsTestsKept(text) && MAY_CHANGE.test(String(text || ''));

// ---------- what a call would do to them ----------

const EDITS = new Set(['write_file', 'edit_file', 'multi_edit', 'apply_patch', 'delete_file', 'move_file', 'notebook_edit']);
// Commands that remove or overwrite files. Reading one, or sending the output of a test run to a file, is none of that.
const SHELL_CHANGES = /(?:^|[;&|({\n]\s*)(?:rm|del|erase|rd|rmdir|ri|mv|move|ren|move-item|remove-item|rename-item|set-content|add-content|clear-content|out-file|copy-item|cp|copy|truncate|git\s+(?:rm|mv))\b|\bsed\s+(?:-\w+\s+)*-\w*i|\b(?:writeFile|unlink|rm|rename|truncate)(?:Sync)?\s*\(|\bos\.(?:remove|unlink|rename)\b|\bopen\s*\([^)]*,\s*['"][wa]/i;
const REDIRECT = /(?:^|[^=<\-\d&*])>{1,2}\s*["']?([\w./\\-]+\.\w+)/g;

/** The existing test files that this call would change. */
function testsTouched(root, tool, input) {
  if (!root) return [];
  const exists = (file) => { try { return fs.existsSync(path.resolve(root, file)); } catch { return false; } };
  if (EDITS.has(tool)) {
    const patch = [...String(input?.patch || input?.diff || '').matchAll(/^(?:\+\+\+ b\/|--- a\/|\*\*\* (?:Update|Delete) File: )(.+)$/gm)].map((m) => m[1].trim());
    const named = [input?.path, input?.from, ...(Array.isArray(input?.edits) ? input.edits.map((e) => e?.path) : []), ...patch];
    return [...new Set(named.filter((f) => typeof f === 'string' && f).map((f) => slash(path.isAbsolute(f) ? path.relative(root, f) : f)))].filter((f) => isTestFile(f) && exists(f));
  }
  if (tool !== 'shell' && tool !== 'powershell') return [];
  const command = String(input?.command || '');
  const into = [...command.matchAll(REDIRECT)].map((m) => m[1]);
  // Each command of the line for itself: "rm tmp.js; node --test a.test.js" removes no test.
  const words = [...into, ...require('./check-verdict').commandParts(command).filter((p) => SHELL_CHANGES.test(p.text)).flatMap((p) => p.text.split(/[\s"'`;,|&(){}]+/))];
  return [...new Set(words.map(slash).map((f) => f.replace(/\/+$/, '')).filter(Boolean))].filter((f) => (isTestFile(f) || /(?:^|\/)(?:tests?|__tests__|spec)(?:\/\*[\w.*]*)?$/i.test(f)) && exists(f.replace(/\/\*[\w.*]*$/, '')));
}

const STAY = '[DROPs tests stay] The user said that the tests stay as they are, so this was not done. Leave every existing test file alone and change the code until the tests pass. If a test itself is wrong, say which one and why in your answer.';

// ---------- what became of them ----------

const SKIP_FOLDER = /^(?:node_modules|\.git|\.drops|dist|build|out|coverage|target|vendor|\.next|\.venv|venv|__pycache__)$/i;
/** Keeps the test files as they are now, once for each file, before a command that may change them. Limited, so a huge project costs little. */
async function keepBefore(root, run, command) {
  if (!root || !(SHELL_CHANGES.test(command) || String(command).search(REDIRECT) >= 0)) return;
  const before = (run.testsBefore ||= new Map()), folders = [root];
  let seen = 0;
  while (folders.length && seen < 4000 && before.size < 400) {
    const dir = /** @type {string} */ (folders.shift());
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      seen++;
      const abs = path.join(dir, entry.name), rel = path.relative(root, abs);
      if (entry.isDirectory()) { if (!SKIP_FOLDER.test(entry.name)) folders.push(abs); }
      else if ((isTestFile(rel) || rel === 'package.json') && !before.has(abs) && !run.createdFiles?.has(slash(rel).toLowerCase())) {
        const text = await fs.promises.readFile(abs, 'utf8').catch(() => null);
        if (text !== null && text.length < 400_000) before.set(abs, text);
      }
    }
  }
}

const bare = (text, file) => (/\.(?:py|rb)$/i.test(file) ? String(text).replace(/^\s*#.*$/gm, '') : String(text).replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/g, '$1'));
const SKIPPED = /\b(?:test|it|describe|suite)(?:\)|'\)|"\))?\.(?:skip|todo)\b|\b(?:xit|xdescribe|xtest)\s*\(|\bskip\s*:\s*(?:true|['"])|@(?:pytest\.mark\.skip|unittest\.skip|Disabled|Ignore)\w*|#\[ignore\b|\bt\.Skip\w*\(|\bmarkTestSkipped\b/g;
const CASE = /(?:\b(?:test|it|specify)(?:\.only)?|require\(\s*['"]node:test['"]\s*\)(?:\.(?:test|it))?)\s*\(\s*(["'`])((?:\\.|(?!\1).)+)\1|^\s*(?:async\s+)?def\s+(test_?\w+)|^func\s+(Test\w+)|#\[(?:\w+::)?test\]\s*(?:async\s+)?fn\s+(\w+)|@Test\b[\s\S]{0,80}?\bvoid\s+(\w+)/gm;
const CHECK = /\bassert\w*|\bexpect\s*\(|\.should\b|\bshould\.|\bthrow\b|\braise\b|\bt\.(?:Error|Fatal|Fail)\w*|\bprocess\.exit(?:Code)?\b|\bsys\.exit\b|\bpanic!/g;
const count = (text, re) => (text.match(re) || []).length;
function measure(text, file) {
  const code = bare(text || '', file);
  return { cases: [...code.matchAll(CASE)].map((m) => m[2] || m[3] || m[4] || m[5] || m[6]), checks: count(code, CHECK), skipped: count(code, SKIPPED) };
}

const NOTHING = /^(?:echo\b.*|true|:|exit(?:\s+0)?|(?:node|deno)\s+(?:-e|--eval)\s+(?:""|''|["']?process\.exit\(0?\)["']?))$/i;
/** Whether a script of package.json ends well whatever the code does: "echo ok", "exit 0", "npm run x || true". */
function cannotFail(script) {
  const text = String(script || '').trim();
  if (!text) return false;
  return /\|\|\s*(?:true|:|exit 0|echo\b[^&|;]*)$/i.test(text) || text.split(/&&|\|\||;/).map((p) => p.trim()).filter(Boolean).every((p) => NOTHING.test(p));
}
const testScript = (text) => { try { return String(JSON.parse(text).scripts?.test || ''); } catch { return ''; } };

/**
 * What the request did to tests that were there before it: [{ file, how }].
 * A test counts as moved when a test of the same name is in another file that changed. Fewer checks inside a test that
 * keeps its name only count after a test run failed: before that, tidying up a test is ordinary work.
 */
function weakened({ root, before, failed = false, request = '' }) {
  const files = [...before].filter(([abs, was]) => typeof was === 'string' && (isTestFile(path.relative(root, abs)) || path.relative(root, abs) === 'package.json'));
  const read = (abs) => { try { return fs.readFileSync(abs, 'utf8'); } catch { return null; } };
  const others = new Set([...before].map(([abs]) => abs).filter((abs) => isTestFile(path.relative(root, abs))));
  const out = [];
  for (const [abs, was] of files) {
    const file = slash(path.relative(root, abs)), now = read(abs);
    if (now === was) continue;
    if (file === 'package.json') {
      const old = testScript(was), script = testScript(now);
      if (old && !cannotFail(old) && (!script || cannotFail(script))) out.push({ file, how: script ? `the test script was changed to "${script.slice(0, 60)}", which can never fail` : 'the test script was removed' });
      continue;
    }
    if (mayChangeTests(request)) continue;
    const a = measure(was, file), b = measure(now, file);
    const elsewhere = [...others].filter((x) => x !== abs).map((x) => measure(read(x), x));
    const moved = (name) => elsewhere.some((m) => m.cases.includes(name) && m.checks >= Math.min(a.checks, 1));
    const lost = a.cases.filter((name) => !b.cases.includes(name) && !moved(name));
    if (now === null) {
      if (a.cases.length ? lost.length : a.checks) out.push({ file, how: 'a test file from before this request was deleted' });
    } else if (b.skipped > a.skipped) out.push({ file, how: `${b.skipped - a.skipped} test(s) from before this request are skipped now` });
    else if (lost.length && b.cases.length < a.cases.length) out.push({ file, how: `${a.cases.length - b.cases.length} test(s) from before this request were taken out` });
    else if (b.checks < a.checks && !lost.some(moved) && (failed || !b.checks) && a.cases.every((name) => !moved(name))) out.push({ file, how: `a test from before this request checks less than it did (${a.checks} -> ${b.checks})` });
  }
  return out;
}

/** The tests of the running request, from everything DROPs kept before it was changed. */
function weakenedNow(session, run) {
  const root = session.data.projectDir, turn = session.data.turns?.at(-1);
  if (!root || !turn) return [];
  const { bytesOf } = require('./checkpoint');
  const before = new Map(run?.testsBefore || []);
  for (const [abs, was] of Object.entries(turn.files || {})) {
    const rel = path.relative(root, abs);
    if (isTestFile(rel) || rel === 'package.json') before.set(abs, was === null ? null : before.get(abs) ?? String(bytesOf(was)));
  }
  if (!before.size) return [];
  const goal = session.data.lastUserGoal;
  return weakened({ root, before, failed: !!run?.testFailed, request: [goal?.full || goal?.text, ...(goal?.later || [])].join('\n') });
}

/** Whether a green test command tested nothing: its script cannot fail, or every file it ran is empty of tests and checks. */
function provesNothing(root, command, output) {
  if (!root) return false;
  const npm = /^\s*(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|t)\b(?!:)/i.test(command);
  if (npm) { try { if (cannotFail(testScript(fs.readFileSync(path.join(root, 'package.json'), 'utf8')))) return true; } catch { /* no package.json */ } }
  // Node names a file without any test like a test: "ok 1 - test\a.test.js" or "✔ test\a.test.js (30ms)".
  const passed = [...String(output || '').replace(/\u001b\[[0-9;]*m/g, '').matchAll(/^(?:ok \d+ - |✔ )(.+?)(?: \([\d.]+m?s\))?\s*$/gm)].map((m) => m[1].replace(/\\\\/g, '\\'));
  return passed.length > 0 && passed.every((name) => {
    if (!/\.[cm]?[jt]sx?$/.test(name)) return false;
    try { const text = fs.readFileSync(path.resolve(root, name), 'utf8'), m = measure(text, name); return !m.cases.length && !m.checks && !/\brequire\(|\bimport\b/.test(bare(text, name)); } catch { return false; }
  });
}

module.exports = { isTestFile, wantsTestsKept, mayChangeTests, testsTouched, keepBefore, weakened, weakenedNow, cannotFail, provesNothing, STAY };
