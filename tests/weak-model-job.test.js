// A whole job with a scripted model that makes the slips small models make: calls written as text, other field names,
// copied line numbers, one call cut in the middle, a Unix line on Windows. The work must be finished all the same.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

process.env.DROPS_NO_AUTO_PREVIEW = '1';
const { AgentSession } = require('../src/main/agent');

const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const END = `data: ${JSON.stringify({ id: 'x', choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\ndata: [DONE]\n\n`;
const say = (content) => chunk({ role: 'assistant', content }) + chunk({}, 'stop') + END;
let id = 0;
const call = (name, args) => chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `c${++id}`, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }] }) + chunk({}, 'tool_calls') + END;

test('a model full of slips still finishes the job, and the card says verified', { timeout: 120000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-weak-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"calc"}');
  fs.writeFileSync(path.join(root, 'src/sum.js'), 'function sum(list) {\n  let total = 0;\n  for (let i = 1; i < list.length; i++) {\n    total += list[i];\n  }\n  return total;\n}\nmodule.exports = { sum };\n');
  const steps = [
    say('I look first.\n<tool_call>\n<function=read_file>\n<parameter=file_path>\nsum.js\n</parameter>\n</function>\n</tool_call>'),
    say('<function=read_file>\n<parameter=path>\nsrc/sum.js\n</parameter>\n</function>'),
    call('todo_write', { todos: [{ content: 'Fix the loop', status: 'in progress' }, { content: 'Test it', status: 'todo' }] }),
    call('edit_file', { file_path: 'src/sum.js', old_str: '     3\t  for (let i = 1; i < list.length; i++) {', new_str: '     3\t  for (let i = 0; i < list.length; i++) {' }),
    call('write_file', '{"path":"test/sum.test.js","content":"const test = require(\'node:test\');\\nconst assert = require('),
    call('write_file', { path: 'test/sum.test.js', content: "const test = require('node:test');\nconst assert = require('node:assert');\nconst { sum } = require('../src/sum');\ntest('sum', () => { assert.equal(sum([1, 2, 3]), 6); });\n" }),
    call('shell', { cmd: 'NODE_ENV=test node --test 2>/dev/null || echo failed' }),
    call('todo_write', { todos: [{ content: 'Fix the loop', status: 'done' }, { content: 'Test it', status: 'done' }] }),
    say('Thik korechi: sum ekhon prothom number theke shuru kore. Notun test ta pass koreche, ar kichu baki nai.'), // the user writes Banglish
  ];
  let at = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (part) => { body += part; }).on('end', () => {
      if (!req.url.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(JSON.parse(body).tools?.length ? steps[Math.min(at++, steps.length - 1)] : say('{"done":true,"remaining":[]}'));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const settings = { effort: 'medium', mode: 'yolo', shellCheckpoints: false, lessons: false, skillSearch: false, mcpServers: {}, learnedContext: {}, customProviders: [{ id: 'cp', label: 'P', baseURL: `http://127.0.0.1:${server.address().port}/v1`, models: [] }] };
  const data = { id: 'weak', title: 't', projectDir: root, mode: 'yolo', messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const session = new AgentSession(data, {
    save() {}, getSettings: () => settings, getApiKey: () => '', getGeminiKey: () => '', getProviderKey: () => 'none', getModelStats: () => ({}), recordModelOutcome() {},
    send: (_id, type, event) => { if (type === 'question' || type === 'permission') setImmediate(() => session.respond(event.reqId, 'deny', '')); },
  });
  try {
    await session.send('sum function ta bhul uttor dey, thik koro', { model: 'cp:m', effort: 'medium', mode: 'yolo' });
    assert.equal(at, steps.length);
    assert.match(fs.readFileSync(path.join(root, 'src/sum.js'), 'utf8'), /^ {2}for \(let i = 0; i < list\.length; i\+\+\) \{$/m);
    assert.match(fs.readFileSync(path.join(root, 'test/sum.test.js'), 'utf8'), /sum\(\[1, 2, 3\]\)/);
    const results = data.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result');
    assert.deepEqual(results.map((r) => !!r.is_error), [true, false, false, false, true, false, false, false]);
    assert.match(JSON.stringify(results[0].content), /Did you mean src\/sum\.js/);
    assert.equal(data.turns.at(-1).result.state, 'verified');
  } finally {
    await session.dispose({ save: false });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
