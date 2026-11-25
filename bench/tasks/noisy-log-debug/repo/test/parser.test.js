const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCsvLine } = require('../parser');

for (let i = 1; i <= 160; i++) {
  test(`parses simple row #${i}`, () => {
    assert.deepEqual(parseCsvLine(`a${i}, b${i}, c${i}`), [`a${i}`, `b${i}`, `c${i}`]);
  });
}

test('unquotes double-quoted fields', () => {
  assert.deepEqual(parseCsvLine('"hello", "world"'), ['hello', 'world']);
});
