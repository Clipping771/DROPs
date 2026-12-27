// What a model writes into a tool is shown as code while it comes in (src/renderer/live-code.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fields, parts } = require('../src/renderer/live-code');

test('a file that is still being written reads as its own text, wherever the JSON stops', () => {
  const content = 'const a = "x\\n";\n\tif (a < 1) {\n  say(`ok é \u4f60`); // C:\\temp\n}\n', raw = JSON.stringify({ path: 'src/a.js', content }).replace('é', '\\u00e9');
  for (let end = 0; end <= raw.length; end++) {
    const text = parts('write_file', raw.slice(0, end)).parts[0]?.text || '';
    assert.ok(content.startsWith(text), `cut at ${end}: ${JSON.stringify(text)}`);
  }
  assert.deepEqual(parts('write_file', raw), { path: 'src/a.js', parts: [{ text: content, kind: '', lang: 'js', numbered: true }] });
  assert.equal(parts('write_file', '{"path":"src/a.j').path, '', 'half a path is no path');
});

test('the path may come after the content, and a page is known by its first line', () => {
  assert.equal(parts('write_file', '{"content":"<!DOCTYPE html>\\n<p>').parts[0].lang, 'html');
  assert.equal(parts('write_file', '{"content":"a {}","path":"x.css"}').parts[0].lang, 'css');
});

test('an edit shows what goes and what comes, a patch its lines, a command its text', () => {
  const kinds = (name, input) => parts(name, JSON.stringify(input)).parts.map((p) => [p.kind, p.text, p.lang]);
  assert.deepEqual(kinds('multi_edit', { path: 'a.py', edits: [{ old_string: 'x = 1', new_string: 'x = 2', replace_all: true }, { old_string: 'y', new_string: '' }] }), [['d', 'x = 1', 'py'], ['a', 'x = 2', 'py'], ['d', 'y', 'py']]);
  assert.deepEqual(kinds('apply_patch', { patch: '*** Begin Patch\n*** Update File: b.ts\n@@\n same\n-old\n+new\n+more\n' }), [['note', '*** Begin Patch\n*** Update File: b.ts\n@@', ''], ['', 'same', 'ts'], ['d', 'old', 'ts'], ['a', 'new\nmore', 'ts']]);
  assert.deepEqual(kinds('shell', { command: 'npm test', description: 'Run the tests' }), [['', 'npm test', 'bash']]);
  assert.deepEqual(kinds('grep', { pattern: 'a\nb', limit: 5 }), [['', 'a\nb', ''], ['', '5', '']]);
});

test('broken input never throws', () => {
  for (const raw of ['', '}', ']]', '"', '{"a', '{"a":"\\', '{"a":"\\u12', '{a:1}', '[1,2', 'null', '{"path":{"x":"y"}}']) assert.ok(Array.isArray(fields(raw)), raw);
});
