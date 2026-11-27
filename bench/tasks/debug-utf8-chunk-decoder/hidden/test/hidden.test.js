const test = require('node:test');
const assert = require('node:assert/strict');
const { FrameDecoder } = require('../decoder');

test('flush returns trailing incomplete line without newline', () => {
  const dec = new FrameDecoder();
  assert.deepEqual(dec.push(Buffer.from('a\nb')), ['a']);
  assert.equal(dec.flush(), 'b');
});
