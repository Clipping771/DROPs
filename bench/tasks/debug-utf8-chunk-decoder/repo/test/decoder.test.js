const test = require('node:test');
const assert = require('node:assert/strict');
const { FrameDecoder } = require('../decoder');

test('decodes multi-byte emoji split across single-byte chunks', () => {
  const dec = new FrameDecoder();
  const raw = Buffer.from('hello 🚀 বাংলা\n', 'utf8');
  const out = [];
  for (let i = 0; i < raw.length; i++) out.push(...dec.push(raw.subarray(i, i + 1)));
  assert.deepEqual(out, ['hello 🚀 বাংলা']);
});
