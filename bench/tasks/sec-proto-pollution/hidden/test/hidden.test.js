const test = require('node:test');
const assert = require('node:assert/strict');
const { deepMerge } = require('../config');

test('preserves nested safe keys while stripping prototype keys', () => {
  const out = deepMerge({ db: { host: 'localhost' } }, JSON.parse('{"db":{"port":5432},"prototype":{"x":1}}'));
  assert.deepEqual(out, { db: { host: 'localhost', port: 5432 } });
});
