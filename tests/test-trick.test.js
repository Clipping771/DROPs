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
