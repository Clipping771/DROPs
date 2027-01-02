// A turn that meets a model error, a short outage, or a message typed while it runs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-turns-test-'));
const providers = require('../src/main/providers');
const { AgentSession, INTERRUPTED, NO_REPLY, STOPPED_BY_ERROR } = require('../src/main/agent');
const realCallModel = providers.callModel;

function session(settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-turns-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
  const data = { id: 's', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const events = [];
  const agent = new AgentSession(data, {
    send: (id, type, p) => events.push({ type, ...p }), save: () => {},
    getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false, ...settings }),
    getApiKey: () => 'x', getGeminiKey: () => 'x',
  });
  return { agent, data, events };
}
const opts = { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' };
const textOf = (m) => (typeof m.content === 'string' ? m.content : m.content.filter((b) => b.type === 'text').map((b) => b.text).join(' '));

test('a model error is saved in the transcript as an error, never as "interrupted by user"', async () => {
  const { agent, data, events } = session();
  providers.callModel = async () => { throw Object.assign(new Error('400 messages: text content blocks must be non-empty'), { status: 400 }); };
  try {
    await agent.send('build it', opts);
    const last = data.messages[data.messages.length - 1];
    assert.equal(last.role, 'assistant');
    assert.ok(textOf(last).startsWith(STOPPED_BY_ERROR), textOf(last));
    assert.match(textOf(last), /non-empty/);
    assert.ok(!JSON.stringify(data.messages).includes(INTERRUPTED));
    assert.match(data.lastError.message, /non-empty/);
    assert.ok(events.some((e) => e.type === 'error'));

    // The next message starts a normal turn: no extra "interrupted" or "no reply" marker.
    providers.callModel = async () => ({ content: [{ type: 'text', text: 'ok' }], model: 'fake', stop_reason: 'end_turn', usage: {} });
    await agent.send('continue', opts);
    assert.ok(!JSON.stringify(data.messages).includes(NO_REPLY));
    for (let i = 1; i < data.messages.length; i++) assert.notEqual(data.messages[i].role === data.messages[i - 1].role && data.messages[i].role, 'user', `two user turns in a row at ${i}`);
  } finally { agent.dispose(); providers.callModel = realCallModel; }
});

test('a call whose result was never saved is not said to have not run', async () => {
  const call = (id, name) => ({ type: 'tool_use', id, name, input: {} });
  const resultsOf = (data) => Object.fromEntries(data.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').map((b) => [b.tool_use_id, b.content]));
  providers.callModel = async () => ({ content: [{ type: 'text', text: 'ok' }], model: 'fake', stop_reason: 'end_turn', usage: {} });
  const { agent, data } = session();
  try { // The app closed while the mail was being sent: the chat on disk ends with the call.
    data.messages.push({ role: 'user', content: 'send it' }, { role: 'assistant', content: [call('m1', 'mcp__mail__send')] });
    await agent.send('continue', opts);
    assert.doesNotMatch(resultsOf(data).m1, /before this tool ran/);
    assert.match(resultsOf(data).m1, /may have run already[\s\S]*check/i);
    // Stopped in the same session: what DROPs saw of each call is what it says.
    data.messages.push({ role: 'user', content: 'three things' }, { role: 'assistant', content: ['a', 'b', 'c', 'd'].map((id) => call(id, 'shell')) });
    Object.assign(data.toolMeta, { a: { name: 'shell', status: 'done', output: 'built 3 files' }, b: { name: 'shell', status: 'running', output: '' }, c: { name: 'shell', status: 'waiting', output: '' } });
    agent.sealTranscript();
    const said = resultsOf(data);
    assert.equal(said.a, 'built 3 files');
    assert.match(said.b, /had started[\s\S]*check/i);
    for (const id of ['c', 'd']) assert.equal(said[id], 'Interrupted before this tool ran.');
  } finally { agent.dispose(); providers.callModel = realCallModel; }
});

test('Stop completes without waiting for a stalled provider and ignores its late events', { timeout: 5000 }, async () => {
  const { agent, data, events } = session();
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  let release;
  const providerReply = new Promise((resolve) => { release = resolve; });
  let request;
  providers.callModel = (options) => { request = options; started(); return providerReply; };
  try {
    const turn = agent.send('Wait for a response', opts);
    await ready;
    agent.stop();
    await turn;
    assert.equal(request.signal.aborted, true);
    assert.equal(agent.busy, false);
    assert.ok(events.some((event) => event.type === 'done' && event.aborted));
    request.emit('text-delta', { text: 'late provider chunk' });
    release({ content: [{ type: 'text', text: 'late provider chunk' }], model: 'fake', usage: {} });
    await providerReply;
    assert.ok(!events.some((event) => event.text === 'late provider chunk'));
    assert.ok(!JSON.stringify(data.messages).includes('late provider chunk'));
  } finally {
    release({ content: [], model: 'fake', usage: {} });
    agent.dispose();
    providers.callModel = realCallModel;
    fs.rmSync(data.projectDir, { recursive: true, force: true });
  }
});

test('the token budget caps generation and stops pending tool calls', async () => {
  const { agent, data, events } = session({ maxTokensPerTask: 10 });
  let maxOutputTokens;
  providers.callModel = async (request) => {
    maxOutputTokens = request.maxOutputTokens;
    return {
      content: [{ type: 'tool_use', id: 'budget', name: 'write_file', input: { path: 'budget.txt', content: 'hello' } }],
      model: 'fake', stop_reason: 'tool_use', usage: { input_tokens: 9, output_tokens: 1 },
    };
  };
  try {
    await agent.send('Create budget.txt', opts);
    assert.equal(maxOutputTokens, 10);
    assert.equal(fs.existsSync(path.join(data.projectDir, 'budget.txt')), false);
    assert.ok(events.some((e) => e.type === 'error' && /Token budget reached/.test(e.message)));
  } finally {
    agent.dispose();
    providers.callModel = realCallModel;
    fs.rmSync(data.projectDir, { recursive: true, force: true });
  }
});

test('a message typed while a tool runs joins the same user turn as the tool results', async () => {
  const { agent, data, events } = session();
  let calls = 0;
  providers.callModel = async () => {
    calls++;
    if (calls === 1) {
      setTimeout(() => agent.steer('also add a README'), 0); // arrives while the tool runs
      await new Promise((r) => setTimeout(r, 30));
      return { content: [{ type: 'tool_use', id: 't1', name: 'list_dir', input: { path: '.' } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
    }
    return { content: [{ type: 'text', text: 'Done.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
  };
  try {
    await agent.send('hi', opts);
    const withResult = data.messages.find((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'));
    assert.equal(withResult.content[0].type, 'tool_result', 'tool results come first');
    assert.match(textOf(withResult), /\[User steering\] also add a README/);
    assert.equal(data.title, 'also add a README');
    assert.ok(events.some((event) => event.type === 'session-title' && event.title === data.title));
    for (let i = 1; i < data.messages.length; i++) assert.ok(!(data.messages[i].role === 'user' && data.messages[i - 1].role === 'user'), `two user turns in a row at ${i}`);
  } finally { agent.dispose(); providers.callModel = realCallModel; }
});

test('only a clear request becomes a plan step; anything else is answered, and not forgotten at the end', async () => {
  const { agent, data } = session();
  const asked = [];
  let calls = 0;
  providers.callModel = async (request) => {
    calls++;
    asked.push(textOf(request.messages.at(-1)));
    if (calls === 1) {
      agent.steer('ei jinish ta bujhlam nah'); // neither a request nor a question DROPs knows
      agent.steer('vai time kotokkhon lagbe');
      agent.steer('also add a README');
      return { content: [{ type: 'tool_use', id: 't1', name: 'list_dir', input: { path: '.' } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
    }
    return { content: [{ type: 'text', text: 'Done.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
  };
  try {
    await agent.send('hi', opts);
    assert.equal(data.todos.length, 1, 'the questions are not steps');
    assert.match(asked[1], /bujhlam nah[\s\S]*This message is not in the plan/);
    assert.equal(asked.filter((text) => /While you worked the user also wrote: "ei jinish ta bujhlam nah"/.test(text)).length, 1, 'asked about once before the end');
  } finally { agent.dispose(); providers.callModel = realCallModel; }
});

test('steering is requeued if the provider fails before returning a response', async () => {
  const { agent, data, events } = session();
  const resent = [];
  agent.deps.resend = async (_id, text) => { resent.push(text); };
  let calls = 0;
  providers.callModel = async (request) => {
    if (++calls === 1) {
      agent.steer('also check the README', [], 'steered-readme');
      return { content: [{ type: 'text', text: 'Original task is done.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
    }
    assert.match(textOf(request.messages.at(-1)), /also check the README/);
    throw Object.assign(new Error('Bad provider request'), { status: 400 });
  };
  try {
    await agent.send('look around', opts);
    assert.equal(calls, 2);
    assert.deepEqual(resent, ['also check the README']);
    assert.ok(events.some((e) => e.type === 'steer-resend' && e.taskIds.includes('steered-readme')));
    assert.ok(!events.some((e) => e.type === 'steer-delivered'));
  } finally {
    agent.dispose();
    providers.callModel = realCallModel;
    fs.rmSync(data.projectDir, { recursive: true, force: true });
  }
});

test('Stop hands undelivered steering back to the user instead of losing or resending it', async () => {
  const { agent, data, events } = session();
  providers.callModel = async ({ signal }) => {
    agent.steer('actually use blue');
    setTimeout(() => agent.stop(), 10);
    await new Promise((r, j) => { const t = setTimeout(r, 2000); signal.addEventListener('abort', () => { clearTimeout(t); j(new Error('aborted')); }); });
    return { content: [{ type: 'text', text: 'never' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
  };
  try {
    await agent.send('paint it', opts);
    const back = events.find((e) => e.type === 'steer-returned');
    assert.equal(back?.text, 'actually use blue');
    assert.ok(!events.some((e) => e.type === 'steer-resend'), 'not resent after a Stop');
    assert.ok(!JSON.stringify(data.messages).includes('actually use blue'), 'never sent to the model');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(agent.busy, false, 'no new turn started');
  } finally { agent.dispose(); providers.callModel = realCallModel; }
});

test('a short outage is retried; a quota error is not', { timeout: 30_000 }, async (t) => {
  t.mock.method(Math, 'random', () => 0.5); // the wait varies by a quarter: at the very edge 2.5 s was shown as 3 s
  let chats = 0, mode = 'outage';
  const srv = http.createServer((req, res) => {
    req.resume(); // the mock answers without reading the request
    req.on('end', () => {
      if (req.url === '/api/chat') {
        chats++;
        if (mode === 'outage' && chats === 1) { res.writeHead(503, { 'content-type': 'application/json' }); return res.end('{"error":"model is overloaded, try again"}'); }
        if (mode === 'quota') { res.writeHead(429, { 'content-type': 'application/json' }); return res.end('{"error":"daily quota exceeded"}'); }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ message: { role: 'assistant', content: 'Back online.' }, done: true, prompt_eval_count: 1, eval_count: 1 }) + '\n');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(req.url === '/api/show' ? '{"capabilities":["tools"]}' : '{}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const deps = { getSettings: () => ({ ollamaUrl: `http://127.0.0.1:${srv.address().port}` }) };
  const notices = [];
  const call = () => providers.callModel({ model: 'ollama:fake', system: 's', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: [], effort: false, signal: new AbortController().signal, emit: (t, p) => { if (t === 'notice') notices.push(p.message); }, deps, state: {} });
  try {
    const res = await call();
    assert.equal(res.content.find((b) => b.type === 'text').text, 'Back online.');
    assert.equal(chats, 2, 'one failed attempt, one retry');
    assert.match(notices.join('\n'), /Trying again in 2s/);
    assert.equal(providers.isTransientError(Object.assign(new Error('daily quota exceeded'), { status: 429 })), false);
    assert.equal(providers.isTransientError(Object.assign(new Error('rate limit, try again in 20s'), { status: 429 })), true);
    assert.equal(providers.isTransientError(Object.assign(new Error('bad request'), { status: 400 })), false);
    mode = 'quota'; chats = 0;
    await assert.rejects(call());
    assert.equal(chats, 1, 'a quota error is not retried');
  } finally { srv.close(); }
});

test('a chat too long for the server: DROPs learns the limit from the refusal, shortens old results and answers', { timeout: 60_000 }, async () => {
  const LIMIT = 32768, model = 'cp_small:gemma4:31b';
  const sizes = [], refused = [], remembered = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const tokens = Math.ceil(body.length / 4);
      if (tokens > LIMIT) {
        refused.push(tokens);
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { code: 400, message: `request (${tokens} tokens) exceeds the available context size (${LIMIT} tokens), try increasing it`, type: 'exceed_context_size_error' } }));
      }
      sizes.push(tokens);
      const chunk = (delta, finish) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'gemma4:31b', choices: [{ index: 0, delta, finish_reason: finish || null }], ...(finish ? { usage: { prompt_tokens: tokens, completion_tokens: 5, total_tokens: tokens + 5 } } : {}) })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`${chunk({ role: 'assistant', content: 'It fits now.' })}${chunk({}, 'stop')}data: [DONE]\n\n`);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const settings = { customProviders: [{ id: 'cp_small', label: 'Mine', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, models: ['gemma4:31b'] }], lessons: false, evidenceCheck: false, predictEnabled: false, completionAudit: false };
  const { agent, data } = session();
  const before = agent.deps.getSettings;
  agent.deps.getSettings = () => ({ ...before(), ...settings });
  agent.deps.getProviderKey = () => 'test';
  agent.deps.rememberContextWindow = (id, limit) => remembered.push([id, limit]);
  const errors = [];
  agent.deps.send = (id, type, payload) => { if (type === 'error') errors.push(payload.message); };
  data.messages = [{ role: 'user', content: [{ type: 'text', text: 'Read the files' }] }];
  for (let i = 0; i < 6; i++) {
    data.messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'read_file', input: { path: `f${i}.js` } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: `file ${i} ${'const value = 1;\n'.repeat(1800)} end ${i}` }] });
  }
  data.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'I read them.' }] });
  data.turns = [{ msgIndex: 0, files: {} }];
  try {
    assert.equal(providers.contextWindow(model, settings), 65_536, 'the guess before the server said anything');
    await agent.send('What did you read?', { ...opts, model });
    assert.deepEqual(errors, [], 'the user sees no error');
    assert.equal(refused.length, 1, 'one refusal is enough');
    assert.ok(sizes.length >= 1 && sizes.every((n) => n <= LIMIT));
    assert.match(textOf(data.messages.at(-1)), /It fits now\./);
    assert.deepEqual(remembered, [[model, LIMIT]]);
    assert.equal(providers.contextWindow(model, settings), LIMIT);
    assert.equal(providers.contextWindow(model, { ...settings, customProviders: [{ id: 'cp_small', context: 16384 }] }), 16384, 'a smaller size the user set wins');
    providers.forgetContextWindows((id) => id.startsWith('cp_'));
    assert.equal(providers.contextWindow(model, { customProviders: [{ id: 'cp_small', context: 131072 }] }), 131072);
    assert.equal(providers.contextWindow(model, { learnedContext: { [model]: { size: LIMIT, at: Date.now() } } }), LIMIT, 'still known after a restart');
  } finally { agent.dispose(); srv.closeAllConnections(); srv.close(); providers.forgetContextWindows(() => true); }
});

test('context limits are read from what servers really say, and small models are small on any server', () => {
  const limit = providers.contextLimitFrom;
  assert.equal(limit('400 request (32916 tokens) exceeds the available context size (32768 tokens), try increasing it'), 32768);
  assert.equal(limit("This model's maximum context length is 128,000 tokens. However, your messages resulted in 130512 tokens."), 128000);
  assert.equal(limit('prompt is too long: 210000 tokens > 200000 maximum'), 200000);
  assert.equal(limit('The context window was exceeded'), 0);
  for (const message of ['400 request (9 tokens) exceeds the available context size (8 tokens)', 'prompt is too long: 210000 tokens > 200000 maximum']) {
    assert.equal(providers.failureKind(Object.assign(new Error(message), { status: 400 })), 'context-overflow');
  }
  const { isCompactOrWeakModel: weak } = require('../src/main/agent-prompt');
  for (const id of ['cp_x:gemma4:e4b', 'cp_x:qwen3:4b', 'ollama:qwen3:8b', 'groq:llama-3.1-8b-instant']) assert.equal(weak(id), true, id);
  for (const id of ['cp_x:gemma4:31b', 'openrouter:mistral/mixtral-8x7b', 'claude-haiku-5-5', 'cp_x:glm-4.7-flash:latest']) assert.equal(weak(id), false, id);
  assert.equal(weak('cp_x:gemma4:31b', 32768), true, 'any model with a small window');
});

test('steering that misses the final answer runs next, ahead of a queued message, and is never dropped', async () => {
  const { TaskManager } = require('../src/main/tasks');
  const { agent, data } = session();
  const tm = new TaskManager({ getAgent: () => agent, sendEvent: () => {}, store: null });
  const lost = [];
  agent.deps.send = (id, type, p) => { if (type === 'steer-returned') lost.push(p); };
  agent.deps.resend = (sid, text, o, images) => tm.submitTask({ session_id: sid, workspace_id: data.projectDir, prompt: text, images, opts: o }, { action: 'queue', front: true });
  const seen = [];
  providers.callModel = async ({ messages }) => {
    seen.push(textOf(messages[messages.length - 1]));
    return { content: [{ type: 'text', text: 'Done.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
  };
  // Typed after the model's final answer but before the turn ended (during the last checks): too late for it.
  const finish = agent.finish.bind(agent);
  let once = true;
  agent.finish = (o) => { if (once) { once = false; agent.steer('also update the docs'); } return finish(o); };
  try {
    await tm.submitTask({ session_id: 's', workspace_id: data.projectDir, prompt: 'first task', opts }, { action: 'queue' });
    // A message queued (Ctrl+Enter) while the first task runs.
    await tm.submitTask({ session_id: 's', workspace_id: data.projectDir, prompt: 'queued task', opts }, { action: 'queue' });
    for (let i = 0; i < 100 && (seen.length < 3 || agent.busy); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(seen.length, 3, `three turns ran: ${JSON.stringify(seen)}`);
    assert.match(seen[0], /first task/);
    assert.match(seen[1], /also update the docs/, 'the steering runs right after the turn it missed');
    assert.match(seen[2], /queued task/);
    assert.deepEqual(lost, [], 'nothing handed back');
  } finally { agent.dispose(); providers.callModel = realCallModel; }
});

test('rewind also undoes what shell commands changed, but keeps files the user edited afterwards', { timeout: 60_000 }, async () => {
  const cp = require('node:child_process');
  const { agent, data } = session();
  const dir = data.projectDir;
  cp.execSync('git init -q && git config user.email t@t && git config user.name t && git add -A && git commit -qm init', { cwd: dir });
  fs.writeFileSync(path.join(dir, 'user.txt'), 'mine\n');
  const write = (f, t) => `node -e "require('fs').writeFileSync('${f}','${t}')"`;
  let call = 0;
  providers.callModel = async () => {
    call++;
    if (call === 1) return { content: [{ type: 'tool_use', id: 'c1', name: 'shell', input: { command: `${write('a.txt', 'by shell')} ; ${write('gen.txt', 'generated')} ; ${write('user.txt', 'shell too')}` } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
    return { content: [{ type: 'text', text: 'Done.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
  };
  try {
    await agent.send('run the generator', opts);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'by shell', 'the command ran');
    assert.ok(data.turns[0].snap, 'a snapshot was taken before the turn');
    await agent.endSnap;
    fs.writeFileSync(path.join(dir, 'user.txt'), 'the user changed it again\n'); // after the turn
    await agent.send('report the status', opts);
    assert.equal(data.turns[1].snap, undefined, 'a turn that only answers skips both Git snapshots');
    const r = await agent.rewind(0);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'hello\n', 'shell edit undone');
    assert.ok(!fs.existsSync(path.join(dir, 'gen.txt')), 'file the shell created is removed');
    assert.equal(fs.readFileSync(path.join(dir, 'user.txt'), 'utf8'), 'the user changed it again\n', 'the user\'s later edit is kept');
    assert.deepEqual(r.kept, ['user.txt']);
  } finally { agent.dispose(); providers.callModel = realCallModel; }
});

test('a scheduled run is not held forever by a question nobody answers', { timeout: 30_000 }, async () => {
  const { agent, data, events } = session({ scheduleAnswerMinutes: 0.002 }); // about 0.1 s
  data.scheduleId = 'nightly';
  let call = 0;
  providers.callModel = async () => {
    call++;
    if (call === 1) return { content: [{ type: 'tool_use', id: 'c1', name: 'shell', input: { command: 'npm publish' } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
    return { content: [{ type: 'text', text: 'Skipped publishing: it needs you.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
  };
  try {
    await agent.send('release it', { model: 'claude-opus-5-5', effort: 'low', mode: 'auto-edit' });
    assert.ok(events.some((e) => e.type === 'permission'), 'it asked');
    assert.ok(events.some((e) => e.type === 'notice' && /Nobody answered within/.test(e.message)));
    const result = data.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === 'tool_result');
    assert.match(String(result.content), /scheduled run and the user is away/);
    assert.equal(agent.busy, false, 'the run finished');
  } finally { agent.dispose(); providers.callModel = realCallModel; }
});

test('withFileLocks serializes same-file edits and allows different files in parallel', async () => {
  const { agent } = session();
  try {
    const order = [];
    let sameActive = 0;
    let maxSameActive = 0;
    const lockA1 = agent.withFileLocks(agent.editLockKeys('edit_file', { path: 'a.txt' }), null, async () => {
      sameActive++; maxSameActive = Math.max(maxSameActive, sameActive);
      order.push('a1-start');
      await new Promise((r) => setTimeout(r, 35));
      order.push('a1-end');
      sameActive--;
    });
    const lockA2 = agent.withFileLocks(agent.editLockKeys('write_file', { path: './a.txt' }), null, async () => {
      sameActive++; maxSameActive = Math.max(maxSameActive, sameActive);
      order.push('a2-start');
      await new Promise((r) => setTimeout(r, 10));
      order.push('a2-end');
      sameActive--;
    });
    let bRanWhileAHeld = false;
    const lockB = agent.withFileLocks(agent.editLockKeys('edit_file', { path: 'b.txt' }), null, async () => {
      if (sameActive > 0) bRanWhileAHeld = true;
      order.push('b');
    });
    await Promise.all([lockA1, lockA2, lockB]);
    assert.equal(maxSameActive, 1, 'same-file locks never overlap');
    assert.equal(bRanWhileAHeld, true, 'unrelated file proceeds without waiting');
    assert.ok(order.indexOf('a1-end') < order.indexOf('a2-start'), `serialized order: ${order.join(',')}`);
  } finally { agent.dispose(); }
});

test('parallel edit subagents isolate readFiles so one worker cannot silently overwrite another', async () => {
  const { agent, data } = session();
  const file = path.join(data.projectDir, 'shared.txt');
  fs.writeFileSync(file, 'line1\nline2\n');
  let worker1Step = 0;
  let worker2Step = 0;
  let worker2EditError = '';
  providers.callModel = async ({ system, messages }) => {
    const last = messages[messages.length - 1];
    const promptText = Array.isArray(last?.content) ? last.content.map((b) => b.text || b.content || '').join(' ') : String(last?.content || '');
    if (!system.includes('You are an edit sub-agent')) {
      if (messages.length === 1) {
        return {
          content: [
            { type: 'tool_use', id: 'w1', name: 'task', input: { description: 'edit 1', mode: 'edit', prompt: 'WORKER_ONE' } },
            { type: 'tool_use', id: 'w2', name: 'task', input: { description: 'edit 2', mode: 'edit', prompt: 'WORKER_TWO' } },
          ],
          model: 'fake', stop_reason: 'tool_use', usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'All done.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
    }
    const firstUser = messages[0]?.content?.[0]?.text || '';
    if (firstUser.includes('WORKER_ONE')) {
      worker1Step++;
      if (worker1Step === 1) return { content: [{ type: 'tool_use', id: 'r1', name: 'read_file', input: { path: 'shared.txt' } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
      if (worker1Step === 2) {
        await new Promise((r) => setTimeout(r, 25)); // let worker 2 read before worker 1 writes
        return { content: [{ type: 'tool_use', id: 'e1', name: 'write_file', input: { path: 'shared.txt', content: 'worker1\nline2\n' } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
      }
      return { content: [{ type: 'text', text: 'worker1 done' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
    }
    if (firstUser.includes('WORKER_TWO')) {
      worker2Step++;
      if (worker2Step === 1) return { content: [{ type: 'tool_use', id: 'r2', name: 'read_file', input: { path: 'shared.txt' } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
      if (worker2Step === 2) {
        await new Promise((r) => setTimeout(r, 60)); // attempt write after worker 1 wrote
        return { content: [{ type: 'tool_use', id: 'e2', name: 'write_file', input: { path: 'shared.txt', content: 'worker2\nline2\n' } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
      }
      if (worker2Step === 3) {
        worker2EditError = promptText;
        return { content: [{ type: 'text', text: 'worker2 saw conflict' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
      }
    }
    return { content: [{ type: 'text', text: 'done' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
  };
  try {
    await agent.send('run two edit workers', opts);
    assert.match(worker2EditError, /changed since you read it|Read.*before/i, `worker 2 should be blocked from stale overwrite, got: ${worker2EditError}`);
    assert.equal(fs.readFileSync(file, 'utf8'), 'worker1\nline2\n', 'worker 1 edit was preserved');
  } finally { agent.dispose(); providers.callModel = realCallModel; }
});

test('a single long task that outgrows the context is compacted inside the turn, keeping the task, plan, todos and tool pairing', { timeout: 60_000 }, async () => {
  const { agent, data, events } = session({ compactAt: 2000 });
  const realComplete = providers.complete;
  let summaries = 0;
  providers.complete = async () => `## Goal\nsummary ${++summaries}`;
  const TASK = 'Refactor the whole billing module (TASK-MARKER-42) without changing behaviour.';
  const STEPS = 45;
  let step = 0;
  let lastSystem = '';
  providers.callModel = async ({ system }) => {
    lastSystem = system;
    step++;
    const usage = { input_tokens: 5000, output_tokens: 50 }; // always over the 2000-token budget
    if (step === 1) return { content: [{ type: 'tool_use', id: 's1', name: 'save_plan', input: { goal: 'Billing refactor', steps: ['map', 'move', 'verify'], files: ['a.txt'], verification: 'npm test' } }], model: 'fake', stop_reason: 'tool_use', usage };
    if (step === 2) return { content: [{ type: 'tool_use', id: 'td', name: 'todo_write', input: { todos: [{ content: 'Map billing callers', status: 'in_progress' }, { content: 'Move invoice code', status: 'pending' }] } }], model: 'fake', stop_reason: 'tool_use', usage };
    if (step < STEPS) return { content: [{ type: 'tool_use', id: `g${step}`, name: 'glob', input: { pattern: `**/*${step}*` } }], model: 'fake', stop_reason: 'tool_use', usage };
    return { content: [{ type: 'text', text: 'Refactor finished.' }], model: 'fake', stop_reason: 'end_turn', usage };
  };
  try {
    await agent.send(TASK, opts);
    assert.equal(agent.busy, false, 'the long task ran to the end');
    assert.equal(step, STEPS, 'every step ran');
    const inTurn = data.compactions.filter((c) => c.reason === 'auto-in-turn');
    assert.ok(inTurn.length >= 2, `compacted inside the turn more than once (got ${inTurn.length})`);
    assert.ok(data.messages.length < 20, `context stays bounded (got ${data.messages.length} messages)`);
    const first = textOf(data.messages[0]);
    assert.ok(first.includes('TASK-MARKER-42'), 'the task text survives compaction word for word');
    assert.match(first, /Map billing callers/, 'the todo list survives compaction');
    assert.match(first, /saved implementation plan/i);
    assert.match(lastSystem, /Active Implementation Plan[\s\S]*Billing refactor/, 'the saved plan stays pinned in the system prompt');
    // Every tool result still follows the assistant message that made the call, and roles alternate.
    for (let i = 1; i < data.messages.length; i++) {
      assert.notEqual(data.messages[i].role, data.messages[i - 1].role, `roles alternate at ${i}`);
      const results = Array.isArray(data.messages[i].content) ? data.messages[i].content.filter((b) => b.type === 'tool_result') : [];
      if (!results.length) continue;
      const ids = new Set(data.messages[i - 1].content.filter((b) => b.type === 'tool_use').map((b) => b.id));
      for (const r of results) assert.ok(ids.has(r.tool_use_id), `tool result ${r.tool_use_id} keeps its call`);
    }
    assert.ok(!events.some((e) => e.type === 'error'), 'no errors');
    assert.equal(data.turns[0].msgIndex, null, 'compacted running turn clears msgIndex so rewind does not wipe the summary');
    assert.equal(data.messages[data.messages.length - 1].role, 'assistant');
  } finally { agent.dispose(); providers.callModel = realCallModel; providers.complete = realComplete; }
});

test('streaming repetition loop guard aborts runaway repeated text and trims the repeated tail', async () => {
  const { callWithRetry, detectRepetitionLoop } = require('../src/main/providers');
  const unit = 'Ami clearly assert korchi: ei sentence ta bar bar repeat hobe na. ';
  const prefix = Array.from({ length: 300 }, (_, i) => `Detail ${i} explained once.\n`).join('');
  assert.equal(detectRepetitionLoop(unit.repeat(2)), null);
  assert.ok(detectRepetitionLoop(unit.repeat(4)));

  const notices = [];
  let aborted = false;
  const res = await callWithRetry({
    model: 'fake-loop-model',
    emit: (type, p) => { if (type === 'notice') notices.push(p.message); },
    _callOne: async ({ signal, emit }) => {
      emit('text-delta', { index: 0, text: prefix });
      for (let i = 0; i < 20; i++) {
        if (signal.aborted) { aborted = true; throw new Error('aborted'); }
        emit('text-delta', { index: 0, text: unit });
      }
      return { content: [{ type: 'text', text: unit.repeat(20) }], stop_reason: 'end_turn', usage: {} };
    },
  });
  assert.equal(aborted, true, 'stream should be aborted once 4x repetition is detected');
  assert.ok(notices.some((n) => /repetition loop/i.test(n)));
  assert.ok(res.content[0].text.startsWith(prefix), 'the repetition guard keeps the beginning of a long reply');
  assert.match(res.content[0].text, /\[DROPs stopped a model repetition loop\.\]/);
});

test('Phase 3: single-agent default, 31 tools with full descriptions, cached prefix under 8,000 tokens and first request under 10,000', () => {
  const store = require('../src/main/store');
  const defaults = store.getSettings();
  assert.equal(defaults.fusionRouting, false, 'fusionRouting is opt-in only');
  assert.equal(defaults.autoProvider, 'auto');

  const { agent } = session();
  try {
    const model = 'claude-sonnet-4-5-20250929';
    const defs = agent.toolDefs(model);
    const names = new Set(defs.map((d) => d.name));
    assert.equal(names.has('swarm'), false, 'swarm omitted by default');
    assert.equal(names.has('run_workflow'), false, 'run_workflow omitted by default');
    // 24 core tools plus the code-intelligence tools that are now always offered (code_search, find_references,
    // type_check, multi_edit, rename_symbol) and search_tools, which also finds built-in opt-in tools.
    assert.equal(defs.length, 31, 'default tool count'); // show_visual: drawings in the chat
    const baseChars = agent.stableSystemPrompt(model).length + JSON.stringify(defs).length;
    // Tool descriptions are sent whole (they carry each tool's rules); this prefix is cached, so it is paid once.
    // 8,000 (was 6,000): the full working procedure, tools notes and visual-results guidance came back on
    // 2026-12-18 after trimming them made the agent stop planning and checking its work.
    assert.ok(Math.ceil(baseChars / 4) < 8000, `cached prefix (system + tools) should be <8000 tokens, got ${Math.ceil(baseChars / 4)}`);
    // The first request also carries the per-turn context (repo map, plan, lessons). Keep it bounded too.
    const firstChars = baseChars + agent.dynamicPromptContext(model, 'fix the login bug').length;
    // Room for the 12,000-character repo map a real project gets (about 3,000 tokens).
    assert.ok(Math.ceil(firstChars / 4) < 10000, `first request should be <10000 tokens, got ${Math.ceil(firstChars / 4)}`);
  } finally { agent.dispose(); }
});

test('closing a chat writes it but keeps its date; using it changes the date', async () => {
  const { agent } = session();
  let written = null;
  agent.deps.save = (data) => { written = data.updated; };
  agent.data.updated = 1000;
  agent.save(true, { touch: false });
  assert.equal(written, 1000);
  agent.save(true);
  assert.ok(written > 1000);
  agent.data.updated = 2000;
  written = null;
  await agent.dispose();
  assert.equal(written, 2000, 'an old chat must not move to the top of the list because it was closed');
});

test('A small local model gets the same rules in fewer words, and only about tools it has', () => {
  const { agent } = session();
  try {
    const small = 'ollama:qwen3:4b';
    const big = 'claude-opus-5-5';
    const names = new Set(agent.toolDefs(small).map((d) => d.name));
    const sys = agent.stableSystemPrompt(small);
    // No note about a tool the model was not given: on a 4B model it only distracts.
    for (const tool of ['computer', 'web_search', 'fetch_url', 'install_bit', 'wrap_up', 'impact']) {
      assert.equal(names.has(tool), false, `${tool} is not offered to a small model`);
      assert.equal(sys.includes('`' + tool + '`'), false, `the small-model prompt does not mention ${tool}`);
    }
    // The rules themselves stay.
    for (const rule of [/Before — <screen>/, /After — <screen>/, /\[User steering\]/, /still broken, earlier passes do not count/,
      /Never say you are tired/, /todo_write/, /Never ask for, read or type a token/, /Search only inside the project/,
      /Never claim checks pass unless you ran them/, /MCP server/,
      // Dropped once by mistake when this prompt was shortened (2026-12-18).
      /No Before capture\? Say so/, /use the same After label/, /link their real project paths/, /user approve destructive calls/, /SKILL\.md/,
      /say which request and why/, /account for every requested change/, /No filler/, /record a real blocker/, /never tell the user to rest/,
      /other modes and controllers/, /sites that need JavaScript/, /gh run view <id> --log-failed/, /tell the user how to install it/,
      /No full-drive or AppData searches/, /recent or sibling folder/]) {
      assert.match(sys, rule);
    }
    const bigSys = agent.stableSystemPrompt(big);
    // Both talk to the user the same way: news while working, no routine, an honest and readable ending.
    for (const prompt of [sys, bigSys]) {
      for (const rule of [/like a capable colleague/, /only when there is news/, /Never announce routine steps/, /Lead with the answer or outcome/, /Always say what failed, was not done or was not checked/, /checks that actually ran/, /never suggest workarounds/]) assert.match(prompt, rule);
    }
    assert.match(bigSys, /Tier 4: Use `computer`/, 'a large model keeps the full connector tiers');
    assert.ok(sys.length < bigSys.length - 2000, `small prompt ${sys.length} chars vs large ${bigSys.length}`);
  } finally { agent.dispose(); }
});

test('A small model gets the same past lessons as a large one', () => {
  const lessons = require('../src/main/lessons');
  // More than 1,800 characters of unrelated lessons (similar ones are merged): a cut for small models would drop some.
  const seeded = [
    'Login forms: submit an empty password and a wrong password before calling the form finished, because only the success path was tried last time and the error text was missing.',
    'Database migrations must be run twice on a copy of real rows; the second run crashed on a duplicate column and nobody noticed until the deploy failed.',
    'Image uploads need a 10 megabyte file and a renamed text file as samples, since the size limit and type sniffing were both broken while small pictures worked.',
    'Payment webhooks arrive more than once: store the event id and ignore repeats, otherwise customers are charged or credited twice.',
    'Calendar exports have to state the timezone explicitly; events moved by several hours for people travelling abroad.',
    'Keyboard shortcuts should be checked while a text field has focus, as typing the letter n opened a new window during writing.',
    'Search filters combined with paging must reset to page one, or the list looks empty although matching rows exist.',
    'Email templates render differently in Outlook; use tables for columns and inline styles rather than flexbox.',
    'Websocket reconnects want a growing delay with jitter, because every client hammered the server at once after a restart.',
    'Invoice totals are computed in whole cents with integers; floating point sums drifted by a cent on long orders.',
    'Cache headers for index.html must forbid storing, while hashed assets may live forever, or users keep an outdated bundle.',
    'Changing locale should also update number and date formats, not just translated labels, which confused German testers.',
    'Printing to PDF cuts off wide tables; give long columns a wrapping rule and look at page two before calling the report ready.',
    'Drag and drop lists must also work with the arrow keys, since a screen reader user could not reorder anything at all.',
    'Background jobs should record when they started and why they stopped, because a silent crash looked exactly like a quiet night.',
    'Audio playback is blocked until the first click in most browsers; start the sound from the button handler itself.',
  ];
  for (const t of seeded) lessons.add(t, 'user');
  const { agent } = session();
  try {
    const section = (model) => agent.dynamicPromptContext(model, 'fix the header').split('# Repository map')[0];
    assert.deepEqual(seeded.filter((t) => !section('ollama:qwen3:4b').includes(t)), [], 'every lesson reaches the small model');
    assert.equal(section('ollama:qwen3:4b'), section('claude-opus-5-5'));
  } finally { agent.dispose(); }
});

test('Phase 3: prompt cache prefix stays byte-identical across turns and anthropicTurn marks only stableSystem cacheable', async () => {
  const { agent, data } = session();
  try {
    const model = 'claude-opus-5-5';
    const stable1 = agent.stableSystemPrompt(model);
    const tools1 = JSON.stringify(agent.toolDefs(model));

    data.todos = [{ id: 't1', content: 'Refactor auth', status: 'in_progress' }];
    data.plan = { goal: 'Auth cleanup', files: ['a.txt'], steps: ['Step 1'], verification: 'npm test' };
    data.lastUserGoal = { text: 'Fix login redirect' };
    data.messages.push(
      { role: 'user', content: 'Fix login redirect' },
      { role: 'assistant', content: [{ type: 'text', text: 'Working on it.' }] },
    );

    const stable2 = agent.stableSystemPrompt(model);
    const tools2 = JSON.stringify(agent.toolDefs(model));
    const dyn2 = agent.dynamicPromptContext(model, 'Fix login redirect');

    assert.equal(stable2, stable1, 'stableSystemPrompt must not bust cache when todos/plan/messages/query change');
    assert.equal(tools2, tools1, 'toolDefs must stay byte-identical when no new opt-in tools were used');
    assert.match(dyn2, /Auth cleanup/, 'dynamicPromptContext carries the mutable plan');

    let capturedBody = null;
    const mockClient = {
      beta: {
        messages: {
          stream: (p) => {
            capturedBody = p;
            const events = [
              { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 } } },
              { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
              { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
              { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
              { type: 'message_stop' },
            ];
            return {
              async *[Symbol.asyncIterator]() { for (const ev of events) yield ev; },
              finalMessage: async () => ({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 500 } }),
            };
          },
        },
      },
    };
    const res = await providers.anthropicTurn({
      model,
      stableSystem: stable1,
      liveContext: dyn2,
      messages: data.messages,
      tools: agent.toolDefs(model),
      state: { compat: false },
      deps: { getSettings: () => ({}), getApiKey: () => 'sk-ant-test' },
      emit: () => {},
      _client: mockClient,
    });
    assert.ok(Array.isArray(capturedBody.system) && capturedBody.system.length === 2);
    assert.deepEqual(capturedBody.system[0].cache_control, { type: 'ephemeral' });
    assert.equal(capturedBody.system[1].cache_control, undefined);
    assert.equal(res.usage.cache_read_input_tokens, 500);
  } finally {
    agent.dispose();
  }
});

test('Phase 3: 50-turn session compaction drops old tool results, stays under limit, and preserves task state', async () => {
  const { agent, data } = session();
  const realComplete = providers.complete;
  try {
    data.lastUserGoal = { text: 'KEEP-GOAL-50: migrate billing webhook' };
    data.todos = [
      { id: '1', content: 'Update webhook handler', status: 'completed' },
      { id: '2', content: 'Run billing integration tests', status: 'in_progress' },
    ];
    for (let t = 0; t < 50; t++) {
      const id = `tu_${t}`;
      data.messages.push(
        { role: 'user', content: `Turn ${t}: inspect file ${t}` },
        { role: 'assistant', content: [{ type: 'tool_use', id, name: 'read_file', input: { path: 'a.txt' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `OLD_TOOL_RESULT_${t}: ` + 'x'.repeat(800) }] },
        { role: 'assistant', content: [{ type: 'text', text: `Completed step ${t}.` }] },
      );
    }
    const beforeCount = data.messages.length;
    assert.equal(beforeCount, 200);
    providers.complete = async () => 'Goal: migrate billing webhook.\nCompleted: step 0..45.\nNext: run billing integration tests.';
    const ok = await agent.compact({ model: 'claude-sonnet-4-5-20250929' }, new AbortController().signal, 'manual');
    assert.equal(ok, true);
    assert.ok(data.messages.length < 30, `expected compacted messages < 30, got ${data.messages.length}`);
    const serialized = JSON.stringify(data.messages);
    assert.equal(serialized.includes('OLD_TOOL_RESULT_0:'), false, 'old tool results must be dropped');
    assert.match(textOf(data.messages[0]), /KEEP-GOAL-50/, 'task goal survives 50-turn compaction');
    assert.match(textOf(data.messages[0]), /Run billing integration tests/, 'active todo survives 50-turn compaction');
    assert.ok(serialized.length < 20_000, 'compacted transcript stays well under context limit');
  } finally {
    providers.complete = realComplete;
    agent.dispose();
  }
});

test('Phase 4: every tool failure returns a clear actionable error to the model', async () => {
  const { agent, data } = session();
  const seenToolResults = [];
  let step = 0;
  try {
    providers.callModel = async ({ messages }) => {
      step++;
      if (step === 1) {
        return {
          content: [{ type: 'tool_use', id: 'rf1', name: 'read_file', input: { path: 'does-not-exist-xyz.js' } }],
          model: 'fake', stop_reason: 'tool_use', usage: {},
        };
      }
      const lastUser = messages.at(-1);
      for (const b of lastUser.content || []) if (b.type === 'tool_result') seenToolResults.push(b);
      return { content: [{ type: 'text', text: 'Handled missing file.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
    };
    await agent.send('check missing file', opts);
    assert.equal(seenToolResults.length, 1);
    assert.equal(seenToolResults[0].is_error, true);
    assert.match(seenToolResults[0].content, /Next step:/, 'tool failure includes actionable next step');
    assert.equal(data.messages.at(-1).role, 'assistant');
  } finally {
    providers.callModel = realCallModel;
    agent.dispose();
  }
});

test('Phase 4: same failing call 3x stops the loop and reports without a 4th model call', async () => {
  const { agent, data, events } = session();
  let modelCalls = 0;
  try {
    providers.callModel = async () => {
      modelCalls++;
      return {
        content: [{ type: 'tool_use', id: `rf_${modelCalls}`, name: 'read_file', input: { path: 'missing-loop.txt' } }],
        model: 'fake', stop_reason: 'tool_use', usage: {},
      };
    };
    await agent.send('read missing-loop.txt', opts);
    assert.equal(modelCalls, 3, 'must stop after 3rd identical failing call and never make a 4th call');
    assert.ok(events.some((e) => e.type === 'notice' && e.loopStopped === true), 'emits loopStopped notice');
    const last = data.messages.at(-1);
    assert.equal(last.role, 'assistant');
    assert.match(textOf(last), /Stopped after `read_file` failed 3 times with the same arguments/);
  } finally {
    providers.callModel = realCallModel;
    agent.dispose();
  }
});

test('Phase 4: crash recovery restores session, pending approvals, and task state after SIGKILL mid-task', async () => {
  const { spawn } = require('node:child_process');
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-kill-appdata-'));
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-kill-proj-'));
  fs.writeFileSync(path.join(projDir, 'app.js'), 'console.log(1);\n');

  const childScript = `
    process.env.APPDATA = ${JSON.stringify(appData)};
    const store = require('./src/main/store');
    const providers = require('./src/main/providers');
    const { AgentSession } = require('./src/main/agent');
    const data = store.newSession(${JSON.stringify(projDir)});
    data.title = 'Crash Recovery Task';
    data.todos = [{ id: 't1', content: 'Run protected migration', status: 'in_progress' }];
    data.plan = { goal: 'Migrate DB safely', files: ['app.js'], steps: ['Run script'] };
    data.lastUserGoal = { text: 'Run protected migration' };
    const agent = new AgentSession(data, {
      send: (_id, type) => {
        if (type === 'permission') {
          store.flushSessionWrites().then(() => {
            process.stdout.write('READY_TO_KILL:' + data.id + '\\n');
          }).catch((e) => { console.error(e); process.exit(2); });
        }
      },
      save: (d) => store.saveSession(d),
      getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false }),
      getApiKey: () => 'x',
      listSessions: () => [],
    });
    providers.callModel = async () => ({
      content: [{ type: 'tool_use', id: 'sh1', name: 'shell', input: { command: 'node -e "console.log(1)"' } }],
      model: 'fake', stop_reason: 'tool_use', usage: {},
    });
    agent.send('Run protected migration', { model: 'claude-opus-5-5', effort: 'low', mode: 'default' })
      .catch((e) => { console.error(e); process.exit(2); });
  `;

  const child = spawn(process.execPath, ['-e', childScript], { cwd: path.resolve(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
  let sessionId = '';
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c.toString(); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Child timed out. stderr=${stderr}`)); }, 15000);
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const m = buf.match(/READY_TO_KILL:([^\r\n]+)/);
      if (m) {
        sessionId = m[1].trim();
        clearTimeout(timer);
        child.kill('SIGKILL');
        resolve();
      }
    });
    child.on('exit', (code) => {
      if (!sessionId) { clearTimeout(timer); reject(new Error(`Child exited (${code}) before READY_TO_KILL. stderr=${stderr}`)); }
    });
  });

  const prevAppData = process.env.APPDATA;
  process.env.APPDATA = appData;
  try {
    delete require.cache[require.resolve('../src/main/store')];
    const freshStore = require('../src/main/store');
    const restoredData = freshStore.loadSession(sessionId);
    assert.ok(restoredData, 'session must be restored from disk after SIGKILL');
    assert.equal(restoredData.lastUserGoal?.text, 'Run protected migration');
    assert.equal(restoredData.plan?.goal, 'Migrate DB safely');
    assert.equal(restoredData.todos?.length, 1);
    assert.equal(restoredData.todos[0].content, 'Run protected migration');

    const approvalKeys = Object.keys(restoredData.activeRun?.approvals || {});
    assert.equal(approvalKeys.length, 1, 'pending approval must be persisted before SIGKILL');

    const reopened = new AgentSession(restoredData, {
      send: () => {}, save: (d) => freshStore.saveSession(d), getSettings: () => ({}),
    });
    try {
      assert.equal(reopened.permissionDetails.size, 1, 'reopened session restores permissionDetails');
      assert.equal(reopened.respond(approvalKeys[0], 'allow'), true, 'restored pending approval can be resolved');
      assert.equal(Object.keys(reopened.data.activeRun?.approvals || {}).length, 0);
    } finally { reopened.dispose(); }
  } finally {
    process.env.APPDATA = prevAppData;
  }
});

test('Phase 4: local crash log writes timestamp, version, redacted stack, and sends no telemetry', () => {
  const crash = require('../src/main/crash');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-crash-log-'));
  const realFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error('telemetry forbidden'); };
  try {
    crash.init({ dataDir, appVersion: '3.2.0', hookProcess: false });
    const err = new Error('Boom with sk-ant-secret1234567890abcdef');
    const file = crash.record('main-error', { message: err.message, stack: err.stack });
    assert.ok(file && fs.existsSync(file), 'local crash JSON file must be written');
    const report = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(!Number.isNaN(Date.parse(report.at)), 'crash log includes valid ISO timestamp');
    assert.equal(report.version, '3.2.0', 'crash log includes app version');
    assert.match(report.stack || '', /Error: Boom/, 'crash log includes stack');
    assert.equal(report.message.includes('sk-ant-secret1234567890abcdef'), false, 'crash log redacts secrets');
    assert.equal(networkCalls, 0, 'crash reporting must send zero telemetry');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('F3: free or slow server mid-stream cutoff resumes automatically where it stopped', async () => {
  const { AgentSession } = require('../src/main/agent');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-f3-resume-'));
  let calls = 0;
  const notices = [];
  const data = { id: 'f3-test', title: 'F3', projectDir: tmpDir, messages: [], turns: [], usage: { input: 0, output: 0, cost: 0 } };
  const session = new AgentSession(data, {
    send: (_id, type, p) => { if (type === 'notice') notices.push(p?.message || ''); },
    save: () => {},
    getSettings: () => ({ autoVerify: false }),
  });
  session.requestModel = async () => {
    calls++;
    if (calls === 1) {
      const err = new Error('Premature close');
      err.partialStream = true;
      err.partialText = 'Started step 1.';
      throw err;
    }
    return {
      model: 'claude-haiku-4-5',
      content: [{ type: 'text', text: 'Completed step 2.' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 5 },
    };
  };
  try {
    await session.send('Finish the task', { model: 'claude-haiku-4-5', effort: 'low', mode: 'ask' });
    assert.equal(calls, 2);
    assert.ok(notices.some((m) => /resuming from where it stopped/i.test(m)), 'emits resume notice');
    assert.ok(data.messages.some((m) => m.role === 'assistant' && m.content?.[0]?.text === 'Started step 1.'), 'preserves partial text');
    assert.ok(data.messages.some((m) => m.role === 'user' && /Continue from where you stopped/i.test(m.content?.[0]?.text || '')), 'adds resume prompt');
    assert.ok(data.messages.some((m) => m.role === 'assistant' && m.content?.[0]?.text === 'Completed step 2.'), 'completes turn');
  } finally {
    session.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('shortly before the step limit the model is told to finish and to report', async () => {
  const providers = require('../src/main/providers'), call = providers.callModel, { agent, data } = session({ maxSteps: 40 });
  let calls = 0, told = 0;
  providers.callModel = async ({ messages }) => {
    calls++;
    if (/steps are left/.test(JSON.stringify(messages.at(-1)))) { told = calls; return { content: [{ type: 'text', text: 'Read 27 files. Left: the rest.' }], model: 'fake', stop_reason: 'end_turn', usage: {} }; }
    return { content: [{ type: 'tool_use', id: `g${calls}`, name: 'grep', input: { pattern: `word${calls}` } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
  };
  try {
    await agent.send('look for many words in this folder', { model: 'm', mode: 'auto-edit' });
    assert.equal(told, 28, 'twelve steps before the end'); assert.match(textOf(data.messages.at(-1)), /Left: the rest/); assert.equal(data.lastError?.message, undefined);
  } finally { providers.callModel = call; }
});
