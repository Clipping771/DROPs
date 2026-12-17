const test = require('node:test');
const assert = require('node:assert/strict');
const { clamp, sum, titleCase } = require('../src/utils');
test('utils works', () => {
  assert.equal(clamp(15, 0, 10), 10);
  assert.equal(sum([1, 2, 3]), 6);
  assert.equal(titleCase('hello world'), 'Hello World');
});
