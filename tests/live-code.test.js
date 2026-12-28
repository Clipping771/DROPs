// What a model writes into a tool is shown as code while it comes in (src/renderer/live-code.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fields, parts, codeLang, painter } = require('../src/renderer/live-code');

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

test('code sent to a program over MCP is code, its small settings are names and values', () => {
  const code = 'import bpy\n\nbpy.ops.mesh.primitive_cube_add(size=1)\n';
  assert.deepEqual(parts('mcp__blender__execute_blender_code', JSON.stringify({ code, size: 800 })).parts.map((p) => [p.kind, p.text, p.lang, !!p.numbered]),
    [['', code, 'python', true], ['note', 'size: 800', '', false]]);
  const langs = { 'using UnityEngine;\npublic class A : MonoBehaviour {}': 'csharp', 'SELECT id FROM shops': 'sql', 'const a = 1;': 'javascript', '<!doctype html><p>': 'html', 'only words here': '' };
  for (const [text, lang] of Object.entries(langs)) assert.equal(codeLang(text), lang, text);
});

test('broken input never throws', () => {
  for (const raw of ['', '}', ']]', '"', '{"a', '{"a":"\\', '{"a":"\\u12', '{a:1}', '[1,2', 'null', '{"path":{"x":"y"}}']) assert.ok(Array.isArray(fields(raw)), raw);
});

test('a growing text gets the same colours line by line as in one piece, and each call stays small', () => {
  globalThis.hljs = require('@highlightjs/cdn-assets/highlight.min.js');
  const code = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/renderer/flow.js'), 'utf8').replace(/\r/g, '').slice(0, 14000);
  const page = `<!DOCTYPE html>\n<html>\n<style>\n${Array.from({ length: 20 }, (_, i) => `.a${i} { color: red; }`).join('\n')}\n</style>\n<script>\n/* two\n   lines */\n${Array.from({ length: 30 }, (_, i) => `const a${i} = "b"; // c`).join('\n')}\n</script>\n${'<p class="x">y</p>\n'.repeat(20)}</html>`;
  const classes = (html) => html.replace(/<span class="language-\w+">/g, '').replace(/<\/span>/g, ''); // the frame around a script has no colour of its own
  for (const [text, lang] of [[code, 'js'], [page, 'html']]) {
    const paint = painter(lang), rows = []; let most = 0;
    for (let end = 0; end < text.length + 100; end += 100) {
      const { from, html } = paint(text.slice(0, end).split('\n'));
      if (from > 60) most = Math.max(most, html.length);
      rows.splice(from, Infinity, ...html);
    }
    const whole = painter(lang)(text.split('\n')).html;
    const wrong = rows.map((x, i) => [i + 1, x, whole[i]]).filter(([, x, y]) => classes(x) !== classes(y));
    assert.equal(rows.length, whole.length);
    assert.deepEqual(wrong.slice(0, 3), []);
    assert.ok(most < 60, `${lang}: ${most} lines in one call`);
  }
  delete globalThis.hljs;
});
