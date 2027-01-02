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

// The ways other model families write a call. Before 2027-01-01 nine of seventeen were shown as text and never done.
test('a call in the way of another model family is done, not shown as text', () => {
  const want = [{ name: 'read_file', input: { path: 'a.js' } }], args = '{"path":"a.js"}';
  const ways = {
    llama: '<|python_tag|>read_file(path="a.js")', llamaJson: `<|python_tag|>{"name":"read_file","parameters":${args}}<|eom_id|>`,
    call: `read_file(${args})`, python: '[read_file(path="a.js")]', singleQuotes: "{'name': 'read_file', 'arguments': {'path': 'a.js'}}",
    gemma: '```tool_code\nread_file(path="a.js")\n```', gemmaPlain: "I look at it first.\n\nread_file(path='a.js')",
    react: `Thought: I need the file.\nAction: read_file\nAction Input: ${args}`, glm: '<tool_call>read_file\n<arg_key>path</arg_key>\n<arg_value>a.js</arg_value>\n</tool_call>',
    deepseek: `<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>read_file\n\`\`\`json\n${args}\n\`\`\`<｜tool▁call▁end｜><｜tool▁calls▁end｜>`,
    deepseek31: `<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>read_file<｜tool▁sep｜>${args}<｜tool▁call▁end｜><｜tool▁calls▁end｜>`,
    kimi: `<|tool_calls_section_begin|><|tool_call_begin|>functions.read_file:0<|tool_call_argument_begin|>${args}<|tool_call_end|><|tool_calls_section_end|>`,
    gptOss: `<|channel|>commentary to=functions.read_file <|constrain|>json<|message|>${args}<|call|>`, minimax: '<minimax:tool_call>\n<invoke name="read_file">\n<parameter name="path">a.js</parameter>\n</invoke>\n</minimax:tool_call>',
    granite: `<|tool_call|>[{"name":"read_file","arguments":${args}}]`, phi: `functools[{"name":"read_file","arguments":${args}}]`, cline: '<read_file>\n<path>a.js</path>\n</read_file>',
    toolArgs: `{"tool":"read_file","args":${args}}`, afterWords: `I read the file first.\n\n\`\`\`json\n{"name":"read_file","arguments":${args}}\n\`\`\``, otherName: `<tool_call>{"name":"Read","arguments":${args}}</tool_call>`,
  };
  const lost = Object.entries(ways).filter(([, text]) => JSON.stringify(calls(text)) !== JSON.stringify(want)).map(([way]) => way);
  assert.deepEqual(lost, []);
  assert.equal(extractTextToolCalls(ways.afterWords, KNOWN).cleanedText, 'I read the file first.');
  assert.deepEqual(calls('write_file(path="a.py", content="""def f():\n    return "x"\n""")')[0].input, { path: 'a.py', content: 'def f():\n    return "x"\n' });
});

test('text that only looks like a call of another family is left alone', () => {
  for (const text of ['Use it like this:\n\n```json\n{"name":"shell","arguments":{"command":"rm x"}}\n```', 'For example:\n\nshell(command="rm x")', 'Call shell(command="rm x") when you are done.',
    'shell(command="rm x")\n\nThis would delete the file.', '```js\nshell({"command":"rm x"})\n```', 'shell(command=get_command())', 'shell(command="rm x', '<p>\n<b>hello</b>\n</p>', "{'name': 'shop', 'version': 1}", 'console.log("hi")',
    '```\nAction: shell\nAction Input: {"command":"rm x"}\n```']) assert.deepEqual(extractTextToolCalls(text, KNOWN), { calls: [], cleanedText: text }, text);
});

test('the tool names of other programs reach the right tool, and only an offered one', () => {
  const { realTool } = require('../src/main/tool-names'), all = tools.definitions().map((t) => t.name);
  for (const [said, real] of Object.entries({ Read: 'read_file', bash: 'shell', Bash: 'shell', create_file: 'write_file', Edit: 'edit_file', str_replace: 'edit_file', LS: 'list_dir', TodoWrite: 'todo_write', MultiEdit: 'multi_edit',
    'functions.read_file': 'read_file', ReadFile: 'read_file', 'read-file': 'read_file', run_terminal_cmd: 'shell', grep_search: 'grep', read_file: 'read_file' })) assert.equal(realTool(said, all), real, said);
  assert.equal(realTool('bash', ['read_file']), 'bash', 'a tool that was not offered is not opened by another name');
  assert.equal(realTool('mcp__blender__Read', all), 'mcp__blender__Read');
  assert.equal(realTool('make_coffee', all), 'make_coffee');
  assert.equal(realTool('bash', ['bash', 'shell']), 'bash');
});

test('a wrong tool name sent over the wire comes out as the real tool, from both kinds of server', async () => {
  const http = require('node:http');
  const server = http.createServer((req, res) => {
    req.resume();
    if (req.url.endsWith('/api/chat')) return res.end(`${JSON.stringify({ model: 'm', message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'Read', arguments: { file_path: 'a.js' } } }] }, done: true, done_reason: 'stop' })}\n`);
    if (!req.url.endsWith('/chat/completions')) { res.setHeader('content-type', 'application/json'); return res.end('{}'); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const piece = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    piece({ role: 'assistant', tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'bash', arguments: '{"command":"ls"}' } }] });
    piece({}, 'tool_calls');
    res.end('data: [DONE]\n\n');
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', () => done()); });
  try {
    const url = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`, defs = tools.definitions(new Set(['read_file', 'shell'])), seen = [];
    const settings = { ollamaUrl: url, customProviders: [{ id: 'cp_w', label: 'W', baseURL: `${url}/v1`, models: ['m'] }] };
    const deps = { getSettings: () => settings, getApiKey: () => 'x', getGeminiKey: () => null };
    for (const model of ['cp_w:m', 'ollama:m']) {
      const answer = await require('../src/main/providers').callModel({ model, system: 's', messages: [{ role: 'user', content: 'go' }], tools: defs, maxTokens: 100, signal: new AbortController().signal, deps, state: {}, emit: (type, e) => { if (type === 'block-start' && e.name) seen.push(e.name); } });
      seen.push(answer.content.find((b) => b.type === 'tool_use')?.name);
    }
    assert.deepEqual(seen.filter(Boolean), ['shell', 'shell', 'read_file', 'read_file']);
  } finally { server.closeAllConnections(); server.close(); }
});

test('JavaScript or a held key sent as a browser action of its own becomes a played step', () => {
  // All of these came from one game run of a free model. Each was refused, and in the end it took the browser for one that cannot run JavaScript.
  const def = tools.definitions(new Set(['browser']))[0], fix = (input) => { assert.equal(tools.validate('browser', input), null, JSON.stringify(input)); return input; };
  assert.ok(def);
  assert.deepEqual(fix({ action: 'run', key: 'W', seconds: 6, target: 'window' }), { action: 'play', steps: ['hold W 6'] });
  assert.deepEqual(fix({ action: 'run', key: 'window.libertyBay.setHour(22)', target: 'window' }), { action: 'play', steps: ['run window.libertyBay.setHour(22)'] });
  assert.deepEqual(fix({ action: 'run', code: '(function(){return 1})()' }), { action: 'play', steps: ['run (function(){return 1})()'] });
  assert.deepEqual(fix({ action: 'evaluate', script: 'game.score' }), { action: 'play', steps: ['run game.score'] });
  assert.match(tools.validate('browser', { action: 'run' }), /must be one of/, 'without code nobody knows what was meant');
  assert.match(tools.validate('browser', { action: 'fly', code: 'x' }), /must be one of/);
});
