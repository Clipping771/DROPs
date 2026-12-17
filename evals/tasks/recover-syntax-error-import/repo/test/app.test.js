const test = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../src/app');
test('run doubles number', () => { assert.equal(run(6), 12); });
