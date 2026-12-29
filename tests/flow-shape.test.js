// The graph of the chat takes its shape from the answer: every word one point, the kind of answer decides the shape.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { shape } = require('../src/renderer/flow-shape');

/** Words of blocks: each block is [text, what the block is]. */
const words = (...blocks) => blocks.flatMap(([text, more], block) => text.split(' ').map((w) => ({ text: w, block, ...more })));
const kinds = {
  line: words(['The login page opens in half the time now.']),
  talk: words(['The menu was drawn twice. I removed one of them. All tests pass.']),
  steps: words(['Do this:'], ['Open the folder', { list: 'ol' }], ['Run npm install', { list: 'ol' }], ['Run npm start', { list: 'ol' }]),
  list: words(['I changed two files:'], ['login.js loads once', { list: 'ul' }], ['menu.css closes the menu', { list: 'ul' }]),
  two: words(['Old: loads every picture first'], ['New: shows the page first']),
  code: words(['function login(user) {', { code: true }], ['return save(user)', { code: true, indent: 2 }], ['}', { code: true }]),
};

test('the kind of answer decides the shape of its graph', () => {
  for (const [kind, w] of Object.entries(kinds)) assert.equal(shape(w).kind, kind);
  assert.equal(shape(words(['কাজ শেষ। এখন পাতা দ্রুত খোলে।'])).kind, 'talk', 'a Bangla full stop ends a sentence');
});

test('every word is one point that can be seen, and all points hang together', () => {
  const many = { ...kinds, long: words([Array.from({ length: 45 }, (_, i) => `w${i}${i % 2 ? '.' : ''}`).join(' ')]), one: words(['Done.']), items: words(...Array.from({ length: 22 }, (_, i) => [`item ${i}`, { list: 'ul' }])), deep: words(...Array.from({ length: 12 }, (_, i) => ['a b c d', { code: true, indent: i * 2 }])) };
  for (const [name, w] of Object.entries(many)) for (const wide of [1.4, 2.9]) {
    const { points, links } = shape(w, wide);
    assert.equal(points.length, w.length, name);
    for (const p of points) assert.ok(Math.abs(p.x) <= 1.25 && Math.abs(p.y) <= 1.1, `${name}: ${JSON.stringify(p)}`);
    const seen = new Set([0]);
    for (let grew = true; grew;) { grew = false; for (const [a, b] of links) if (seen.has(a) !== seen.has(b)) { seen.add(a); seen.add(b); grew = true; } }
    assert.equal(seen.size, w.length, `${name}: no word stands alone`);
  }
});

test('a long time is told in hours and minutes, never as 352 minutes', () => {
  const read = (f) => require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/renderer', f), 'utf8');
  const fmtElapsed = new Function(`${/^function fmtElapsed.*$/m.exec(read('app.js'))[0]}; return fmtElapsed;`)();
  const said = [0, 42, 59.6, 425, 3599, 3600, 352 * 60 + 26, 26 * 3600].map((s) => fmtElapsed(s * 1000));
  assert.deepEqual(said, ['0s', '42s', '1m 00s', '7m 05s', '59m 59s', '1h 00m', '5h 52m', '26h 00m']);
  // one way for all of them: the line under an answer said "19000s"
  for (const file of ['chat-activity.js', 'panels.js']) assert.doesNotMatch(read(file), /\$\{(?:metrics\.seconds|secs|dur|s)\}s`/, file);
});
