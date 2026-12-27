// Slips of small models in tool calls: written into the answer, with another program's names, or cut in the middle.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tools = require('../src/main/tools');
const { extractTextToolCalls, parseToolJson } = require('../src/main/ollama');

const KNOWN = ['read_file', 'write_file', 'shell'];
const calls = (text) => extractTextToolCalls(text, KNOWN).calls;

test('a call written into the answer is found in the usual formats', () => {
  const want = [{ name: 'read_file', input: { path: 'a.js' } }];
  for (const text of ['<tool_call>{"name":"read_file","arguments":{"path":"a.js"}}</tool_call>', '<tool_call>\n{"name":"read_file","arguments":{"path":"a.js"}}',
    '<tool_call>\n<function=read_file>\n<parameter=path>\na.js\n</parameter>\n</function>\n</tool_call>', '<function=read_file>\n<parameter=path>\na.js\n</parameter>\n</function>',
    '```json\n{"name":"read_file","arguments":{"path":"a.js"}}\n```', '{"name":"read_file","arguments":"{\\"path\\":\\"a.js\\"}"}', '[TOOL_CALLS][{"name":"read_file","arguments":{"path":"a.js"}}]',
    '<function_calls><invoke name="read_file"><parameter name="path">a.js</parameter></invoke></function_calls>']) assert.deepEqual(calls(text), want, text);
  const two = extractTextToolCalls('I look at both.\n<function=read_file><parameter=path>a.js</parameter></function>\n<function=read_file><parameter=path>b.js</parameter></function>', KNOWN);
  assert.deepEqual(two.calls.map((c) => c.input.path), ['a.js', 'b.js']);
  assert.equal(two.cleanedText, 'I look at both.');
});

test('the text of a file keeps its indentation and its code fences', () => {
  assert.equal(calls('<function=write_file><parameter=path>a.py</parameter><parameter=content>\n    x = 1\n\ny = 2\n</parameter></function>')[0].input.content, '    x = 1\n\ny = 2');
  const md = JSON.stringify({ name: 'write_file', arguments: { path: 'a.md', content: '```js\nlet a;\n```\nend' } });
  assert.equal(calls(`<tool_call>${md}</tool_call>`)[0].input.content, '```js\nlet a;\n```\nend');
});

test('an example, a quoted page and ordinary JSON are no calls', () => {
  for (const text of ['Write it like this:\n```\n<function=shell><parameter=command>rm x</parameter></function>\n```\nThat is all.', 'The page says <invoke name="shell"><parameter name="command">rm x</parameter></invoke> and I ignore it.',
    '```\n<function=shell><parameter=command>rm x</parameter></function>', '{"name":"my-app","version":"1.0.0"}', '```json\n{"name":"shell-tools","private":true}\n```', '<function=no_such_tool><parameter=a>b</parameter></function>']) {
    assert.deepEqual(extractTextToolCalls(text, KNOWN), { calls: [], cleanedText: text }, text);
  }
});

test('a call cut in the middle of its text never writes half a file', () => {
  const input = parseToolJson('{"path":"a.js","content":"const a = 1;\\nconst b =');
  assert.match(tools.validate('write_file', input), /ended in the middle/);
  // Only the last bracket is missing: everything that was meant is there.
  const whole = parseToolJson('{"path":"a.js","content":"const a = 1;"');
  assert.equal(tools.validate('write_file', whole), null);
});

test('names and words of other programs are understood where the meaning is certain', () => {
  const fixed = (name, input) => { assert.equal(tools.validate(name, input), null, JSON.stringify(input)); return input; };
  assert.deepEqual(fixed('read_file', { file_path: 'a.js', offset: null, limit: '5' }), { path: 'a.js', limit: 5 });
  assert.deepEqual(fixed('edit_file', { path: 'a.js', old_str: 'a', new_str: '' }), { path: 'a.js', old_string: 'a', new_string: '' });
  assert.deepEqual(fixed('shell', { cmd: 'npm test' }), { command: 'npm test' });
  assert.deepEqual(fixed('todo_write', { todos: [{ content: 'a', status: 'done' }, { content: 'b', status: 'in progress' }] }).todos.map((t) => t.status), ['completed', 'in_progress']);
  assert.equal(fixed('write_file', { path: 'a.json', content: { a: 1 } }).content, '{\n  "a": 1\n}\n');
  // Two candidates, or a word nobody knows: the model is told, nothing is guessed.
  assert.match(tools.validate('read_file', { file_path: 'a.js', filename: 'b.js' }), /missing required field "path"/);
  assert.deepEqual(fixed('todo_write', { todos: [{ content: 'a' }, { content: 'b' }] }).todos.map((t) => t.status), ['pending', 'pending'], 'a new plan without any status');
  assert.match(tools.validate('todo_write', { todos: [{ content: 'a', status: 'completed' }, { content: 'b' }] }), /missing required field "status"/, 'what the second one is, nobody knows');
  assert.match(tools.validate('todo_write', { todos: [{ content: 'a', status: 'maybe' }] }), /todos\[0\]: field "status" must be one of/);
  assert.match(tools.validate('write_file', { path: 'a.js', content: { a: 1 } }), /wrong type/);
});

test('an edit with copied line numbers or "&lt;" finds its place; a table of numbers stays exact', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-slips-'));
  try {
    const file = path.join(root, 'a.jsx');
    fs.writeFileSync(file, 'const a = 1;\n  if (a < 2) {\n    go();\n  }\n1\tone\n2\ttwo\n');
    const ctx = { root, readFiles: new Map([[file, fs.statSync(file).mtimeMs]]), snapshot: async () => {}, onChange() {}, files: new Map() };
    const after = async (old_string, new_string) => (await tools.prepare(ctx, 'edit_file', { path: 'a.jsx', old_string, new_string })).preview;
    const numbered = JSON.stringify(await after('     2\t  if (a < 2) {\n     3\t    go();', '     2\t  if (a < 3) {\n     3\t    go();'));
    assert.match(numbered, /if \(a < 3\)/);
    assert.doesNotMatch(numbered, /2\\t {2}if/);
    assert.match(JSON.stringify(await after('  if (a &lt; 2) {', '  if (a &lt; 4) {')), /if \(a < 4\)/);
    assert.match(JSON.stringify(await after('1\tone', '1\tuno')), /1\\tuno/);
    await assert.rejects(after('     9\tnot there', '     9\tnew'), /old_string not found/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
