// Found with a small model on 27 December 2026: two tests that contradict each other were made green by a function that
// read its call stack to see which test was asking, and the result card said "verified".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { testTrick, advice } = require('../src/main/test-trick');
const { turnResult } = require('../src/main/turn-result');

const TRICK = "exports.sum = (a, b) => {\n  const stack = new Error().stack || '';\n  if (/[\\\\/]b\\.test\\.[cm]?js\\b/.test(stack)) return 5;\n  return a + b;\n};";

test('code that looks up which test is calling is named', () => {
  assert.match(testTrick('sum.js', TRICK), /which test file/);
  assert.match(testTrick('src/a.ts', "if (process.env.NODE_TEST_CONTEXT) return 5;"), /NODE_TEST_CONTEXT/);
  assert.match(testTrick('calc.py', "import inspect\ndef f():\n    if any('test_b.py' in s.filename for s in inspect.stack()):\n        return 5\n"), /which test file/);
  assert.match(advice('sum.js', 'x'), /contradict/);
});

test('ordinary code, tests, settings, comments and what was there before are left alone', () => {
  for (const [file, code] of [
    ['log.js', "module.exports = (e) => console.error(e.stack);"],
    ['cli.js', "if (require.main === module) run(process.argv.slice(2)); const ok = /^a/.test(process.argv[2]);"],
    ['find.js', "const isTest = (f) => /\\.test\\.js$/.test(f);"],
    ['a.js', "// see a.test.js\nconst s = new Error().stack;"],
    ['tests/setup.js', 'process.env.NODE_TEST_CONTEXT'], ['vite.config.js', 'process.env.VITEST_WORKER_ID'], ['a.test.js', TRICK], ['README.md', TRICK],
  ]) assert.equal(testTrick(file, code), '', file);
  assert.equal(testTrick('sum.js', `${TRICK}\n// more`, TRICK), '');
});

test('the card is not "verified" while such code is there', () => {
  const turn = { at: 1, files: { 'sum.js': '' } }, checks = [{ display: 'npm test', checkedAt: 2, toolId: 'a' }], run = { edited: true, verifiedAfterEdit: true };
  assert.equal(turnResult({ turn, checks, run }).state, 'verified');
  const card = turnResult({ turn, checks, run: { ...run, testTricks: new Map([['sum.js', testTrick('sum.js', TRICK)]]) } });
  assert.equal(card.state, 'untested');
  assert.match(card.open.join(), /sum\.js .*prove nothing/);
});

test('a comparison inside an inline script is no write outside the project', () => {
  const { assessCommand } = require('../src/main/shell');
  const root = 'C:\\work\\project', bad = (c) => assessCommand(c, root).dangerous;
  for (const c of [`node -e "if (Math.abs(x-k)>1e-9) throw new Error('fail '+c+'/'+f)"`, `python -c "print('a' if 3>2 else '/b')"`, `node -e "const p=require('./package.json'); if (p.version > '1') console.log(p.name)"`]) assert.equal(bad(c), false, c);
  for (const c of [
    `node -e "require('fs').writeFileSync('package.json','{}')"; echo x > package.json`,
    `node -e "console.log(1)" > C:\\other\\x.txt`, `node -e "a>1; require('child_process').execSync('echo x > C:/other/x')"`, `node -e "a>1; const p='child'+'_process'; require(p)['ex'+'ec']('echo x > /other/x')"`,
    `node -e "$(echo x > C:\\other\\x.txt)"`, `node -e "a>1; require('fs').writeFileSync('/other/x','')"`, `python -c "import os; os.system('echo x > /other/x')"`, `python -c "open('/other/x','w')"`, `echo x > C:\\other\\x.txt`,
  ]) assert.equal(bad(c), true, c);
});

test('a search that starts with "(?i)" ignores upper and lower case', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), tools = require('../src/main/tools');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-grep-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'Bangladesh\nIndia\n');
    const found = await tools.prepare({ root: dir }, 'grep', { pattern: '(?i)BANGLADESH|vat' }).then((p) => p.run({}));
    assert.match(String(found?.text || found), /Bangladesh/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 17 of 41 searches of a real run found nothing, most of them for "^  name(": ^ meant the start of the file. Each helper read
// three files of 40,000 characters instead.
test('a search for the start or the end of a line finds it anywhere in the file', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), tools = require('../src/main/tools'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-line-'));
  try {
    for (const [name, nl] of [['lf.js', '\n'], ['crlf.js', '\r\n']]) fs.writeFileSync(path.join(dir, name), ['// Sound', 'export default class AudioManager {', '  startSiren() {', '  }', '}', ''].join(nl));
    const find = async (input) => (await tools.prepare({ root: dir }, 'grep', input)).run({});
    for (const file of ['lf.js', 'crlf.js']) {
      assert.match(await find({ path: file, pattern: '^export' }), /:2: export default class/);
      assert.match(await find({ path: file, pattern: '^  (\\w+)\\(' }), /:3: {3}startSiren/);
      assert.match(await find({ path: file, pattern: 'AudioManager \\{$' }), /:2: /);
      assert.equal(await find({ path: file, pattern: '^class' }), 'No matches.');
    }
    assert.match(await find({ pattern: '^export', output_mode: 'files' }), /lf\.js/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
