const { test } = require('node:test');
const assert = require('node:assert/strict');
const { timeoutPolicy, createStreamWatchdog, validateTimeoutOverrides } = require('../src/main/provider-timeout');
const { withLiveContext, projectExecutionLedger, excerptOlderLogs } = require('../src/main/provider-context');
const oai = require('../src/main/oai');

const model = 'cp_lab:muse-glimmer';
const settings = { customProviders: [{ id: 'cp_lab', baseURL: 'https://test.trycloudflare.com/v1' }] };

test('old successful logs are excerpted while errors and recent output remain complete', () => {
  const output = 'start\n' + 'x'.repeat(20_000) + '\nend';
  const pair = (id, is_error = false) => [
    { role: 'assistant', content: [{ type: 'tool_use', name: 'shell', id }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error }] },
  ];
  const filler = Array.from({ length: 6 }, () => ({ role: 'assistant', content: [{ type: 'text', text: 'Turn' }] }));
  const history = [...pair('old'), ...pair('failed', true), ...filler, ...pair('recent')];
  const { messages, savedChars } = excerptOlderLogs(history);
  const excerpt = messages[1].content[0].content;
  assert.match(excerpt, /^start\n[\s\S]*read_tool_output[\s\S]*"old"[\s\S]*\nend$/);
  assert.equal(savedChars, output.length - excerpt.length);
  assert.equal(messages[3].content[0].content, output);
  assert.equal(messages.at(-1).content[0].content, output);
  assert.equal(history[1].content[0].content, output);
});

function request(create, opts = {}) {
  return oai.streamOnce({ model, settings, state: {}, messages: [], tools: [], emit() {}, _client: {
    chat: { completions: { create } },
  }, ...opts });
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort);
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    function abort() { clearTimeout(timer); cleanup(); reject(signal.reason); }
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

for (const seconds of [60, 120, 300]) {
  test(`remote inference survives ${seconds}s before a response`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const config = seconds === 300
      ? { ...settings, providerTimeouts: { models: { [model]: { firstTokenTimeoutMs: 330_000 } } } }
      : settings;
    const reply = request(async (_params, { signal }) => {
      await wait(seconds * 1000, signal);
      return (async function* () { yield { choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }; })();
    }, { settings: config });
    t.mock.timers.tick(seconds * 1000);
    assert.equal((await reply).content[0].text, 'Done.');
  });
}

test('empty SSE events do not extend warmup and reasoning deltas sustain long generation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const stages = { firstTokenTimeoutMs: 100, streamStallMs: 60, requestTimeoutMs: 300 };
  const stalled = request(async (_params, { signal }) => (async function* () {
    for (;;) { yield { choices: [{ delta: { role: 'assistant' } }] }; await wait(20, signal); }
  })(), { timeouts: stages });
  const rejects = assert.rejects(stalled, (error) => error.phase === 'first-token' && !error.partialStream);
  for (let i = 0; i < 5; i++) { await new Promise(setImmediate); t.mock.timers.tick(20); }
  await rejects;

  const running = request(async (_params, { signal }) => (async function* () {
    for (let i = 0; i < 4; i++) {
      yield { choices: [{ delta: { reasoning_content: 'Working' } }] };
      await wait(45, signal);
    }
    yield { choices: [{ delta: { content: 'Ready.' }, finish_reason: 'stop' }] };
  })(), { timeouts: stages });
  for (let i = 0; i < 4; i++) { await new Promise(setImmediate); t.mock.timers.tick(45); }
  assert.equal((await running).content.at(-1).text, 'Ready.');
});

test('connection, headers, idle, total duration and user cancellation are independent', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const create = (overrides = {}) => createStreamWatchdog({
    connectionTimeoutMs: 50, responseHeaderTimeoutMs: 80, firstTokenTimeoutMs: 100,
    streamStallMs: 70, requestTimeoutMs: 200, ...overrides,
  });
  const connecting = create();
  connecting.onConnectStart();
  t.mock.timers.tick(50);
  assert.equal(connecting.phase, 'connection');
  const headers = create();
  t.mock.timers.tick(80);
  assert.equal(headers.phase, 'response-headers');
  const idle = create();
  idle.onHeaders();
  idle.onChunk();
  t.mock.timers.tick(70);
  assert.equal(idle.phase, 'inter-chunk');
  const maximum = create();
  for (let i = 0; i < 5; i++) { maximum.onChunk(); t.mock.timers.tick(40); }
  assert.equal(maximum.phase, 'maximum-duration');
  const controller = new AbortController();
  const cancelled = create({ signal: controller.signal });
  controller.abort();
  assert.equal(cancelled.signal.aborted, true);
  assert.equal(cancelled.stalled, false);
  t.mock.timers.tick(1000);
  assert.equal(cancelled.stalled, false);
});

test('adaptive budgets use successful telemetry, stay bounded, and honor explicit overrides', () => {
  const fast = timeoutPolicy({ provider: 'groq', model: 'groq:fast', system: '', messages: [] });
  assert.equal(fast.firstTokenTimeoutMs, 45_000);
  const remote = { provider: 'cp_lab', model, baseURL: settings.customProviders[0].baseURL, messages: [] };
  assert.equal(timeoutPolicy({ ...remote, system: '' }).connectionTimeoutMs, 30_000);
  const cold = timeoutPolicy({ ...remote, system: 'x'.repeat(80_000), history: { ttftMs: 200_000, loadMs: 90_000, promptTokensPerSecond: 10 } });
  assert.equal(cold.firstTokenTimeoutMs, 360_000);
  const overrides = { providers: { cp_lab: { firstTokenTimeoutMs: 250_000 } }, models: { [model]: { firstTokenTimeoutMs: 330_000 } } };
  assert.doesNotThrow(() => validateTimeoutOverrides(overrides));
  assert.throws(() => validateTimeoutOverrides({ models: { [model]: { requestTimeoutMs: -1 } } }), /Invalid/);
  const config = timeoutPolicy({ ...remote, system: '', settings: { providerTimeouts: overrides } });
  assert.equal(config.firstTokenTimeoutMs, 330_000);
  assert.equal(config.responseHeaderTimeoutMs, 330_000);
});

test('live state leaves the provider prefix and canonical tool results intact', () => {
  const result = { type: 'tool_result', tool_use_id: 'first', content: 'Verification evidence' };
  const messages = [{ role: 'user', content: [result] }];
  const a = withLiveContext('dynamic system', messages, 'stable system', 'first ledger');
  const b = withLiveContext('different system', messages, 'stable system', 'second ledger');
  assert.equal(a.system, b.system);
  assert.deepEqual(messages[0].content, [result]);
  assert.deepEqual(a.messages[0].content[0], result);
  assert.match(b.messages[0].content[1].text, /second ledger/);
});

test('execution ledger retains a cacheable checkpoint and emits section updates and removals', () => {
  const state = {};
  const initial = { role: 'user', content: 'Update the app' };
  const response = { role: 'assistant', content: [{ type: 'tool_use', id: 'first', name: 'verify_build' }] };
  const result = { type: 'tool_result', tool_use_id: 'first', content: 'Build passed' };
  const next = { role: 'user', content: [result] };
  const after = { role: 'user', content: 'Continue' };
  const initialState = { 'task plan': 'Current task', 'unresolved issues': 'Build was failing' };
  const checkpoint = projectExecutionLedger([initial], initialState, state);
  const updated = projectExecutionLedger([initial, response, next], {
    'task plan': 'Current task', 'modified files': 'src/app.js',
  }, state);
  assert.deepEqual(updated[0], checkpoint[0]);
  assert.match(updated[0].content[1].text, /checkpoint[\s\S]*Current task[\s\S]*Build was failing/);
  assert.equal(updated[2].content[0], result);
  assert.match(updated[2].content[1].text, /update[\s\S]*src\/app\.js[\s\S]*Clear section unresolved issues/);
  assert.doesNotMatch(updated[2].content[1].text, /Current task|Build was failing/);
  assert.deepEqual(next.content, [result]);
  assert.equal(initial.content, 'Update the app');

  const current = { 'task plan': 'Current task', 'modified files': 'src/app.js' };
  assert.deepEqual(projectExecutionLedger([initial, response, next, after], current, state).at(-1), after);
  const compacted = projectExecutionLedger([after], current, state);
  assert.match(compacted[0].content[1].text, /checkpoint[\s\S]*Current task[\s\S]*src\/app\.js/);
});

test('Anthropic pins a stable system cache breakpoint and keeps a plain compatibility request', async () => {
  const { anthropicTurn, callModel } = require('../src/main/providers');
  const requests = [];
  const _client = { beta: { messages: { stream: (request) => {
    requests.push(request);
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Result' } };
      },
      async finalMessage() {
        return { content: [{ type: 'text', text: 'Result' }], usage: { cache_read_input_tokens: 4096 } };
      },
    };
  } } } };
  const options = { model: 'claude-haiku-5-5', tools: [], web: false, deps: {}, _client };
  const messages = [{ role: 'user', content: 'Do the work' }];
  const a = withLiveContext('first dynamic prompt', messages, 'stable prompt', 'first update');
  const b = withLiveContext('second dynamic prompt', messages, 'stable prompt', 'second update');
  await anthropicTurn({ ...options, ...a, state: {} });
  const response = await anthropicTurn({ ...options, ...b, state: {} });
  await anthropicTurn({ ...options, ...b, state: { compat: true } });
  assert.deepEqual(requests[0].system, [{ type: 'text', text: 'stable prompt', cache_control: { type: 'ephemeral' } }]);
  assert.deepEqual(requests[1].system, requests[0].system);
  assert.notDeepEqual(requests[1].messages, requests[0].messages);
  assert.equal(response.usage.cache_read_input_tokens, 4096);
  assert.equal(requests[2].system, 'stable prompt');
  assert.equal(requests[2].cache_control, undefined);

  const ledgerProjection = {};
  const initial = { role: 'user', content: 'Build the app' };
  const older = { role: 'assistant', content: [{ type: 'text', text: 'Working on it' }] };
  const latest = { role: 'user', content: 'Continue' };
  await callModel({ ...options, state: {}, messages: [initial], system: 'unprojected prompt', stableSystem: 'stable prompt',
    executionLedger: { sections: { 'task plan': 'Implement UI' }, projection: ledgerProjection } });
  await callModel({ ...options, state: {}, messages: [initial, older, latest], system: 'unprojected prompt', stableSystem: 'stable prompt',
    executionLedger: { sections: { 'task plan': 'Implement UI', 'modified files': 'src/app.js' }, projection: ledgerProjection } });
  assert.deepEqual(requests[4].messages[0], requests[3].messages[0]);
  assert.match(requests[4].messages[2].content[1].text, /execution ledger update[\s\S]*src\/app\.js/);
  assert.doesNotMatch(requests[4].messages[2].content[1].text, /Implement UI/);
});

test('the OpenAI SDK assembles split SSE chunks and aborts malformed or interrupted tool streams', async (t) => {
  const http = require('node:http');
  let mode = 'split';
  const stream = http.createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume the request */ }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (mode === 'malformed') return res.end('data: {"choices":wrong}\n\n');
    if (mode === 'interrupted') return res.end('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call1","function":{"name":"write_file","arguments":"{}"}}]}}]}\n\n');
    res.write(': heartbeat\n\ndata: {"choices":[{"delta":{"content":"Bon');
    setImmediate(() => res.end('jour"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
  });
  await new Promise((resolve) => stream.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.closeAllConnections(); return new Promise((resolve) => stream.close(resolve)); });
  const options = { model, settings: { customProviders: [{ id: 'cp_lab', baseURL: `http://127.0.0.1:${stream.address().port}/v1` }] },
    timeouts: { connectionTimeoutMs: 1000, firstTokenTimeoutMs: 1000, requestTimeoutMs: 2000 },
    state: {}, system: 'Test.', messages: [{ role: 'user', content: 'Test' }], tools: [], emit() {}, getKey: () => null };
  assert.equal((await oai.streamOnce(options)).content[0].text, 'Bonjour');
  mode = 'malformed';
  await assert.rejects(oai.streamOnce(options), /json|malformed|unexpected/i);
  mode = 'interrupted';
  await assert.rejects(oai.streamOnce(options), (error) => error.code === 'EINCOMPLETESTREAM' && error.partialStream);
});

test('an output limit takes precedence over a parsed tool call', async () => {
  const reply = await request(async () => (async function* () {
    yield { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call1', function: { name: 'write_file', arguments: '{}' } }] }, finish_reason: 'length' }] };
  })());
  assert.equal(reply.stop_reason, 'max_tokens');
  assert.equal(reply.content[0].type, 'tool_use');
});

test('a server that answered may think in silence for minutes; one that never answers is given up on early', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const plan = timeoutPolicy({ provider: 'cp_own', model: 'cp_own:small:free', baseURL: 'https://models.example.com/v1', system: '', messages: [] });
  const thinking = createStreamWatchdog(plan);
  thinking.onHeaders();
  t.mock.timers.tick(170_000);
  assert.equal(thinking.stalled, false, '167 s of silence was a model thinking');
  t.mock.timers.tick(131_000);
  assert.equal(thinking.stalled, true, 'but not for ever');
  assert.match(thinking.toError('m').message, /first-token after 300s/);
  assert.equal(thinking.toError('m').noReply, false);
  const dead = createStreamWatchdog(plan);
  t.mock.timers.tick(45_000);
  assert.equal(dead.stalled, true);
  assert.equal(dead.toError('m').noReply, true);
  const asked = timeoutPolicy({ provider: 'cp_own', model: 'x', settings: { providerTimeouts: { providers: { cp_own: { firstTokenTimeoutMs: 20_000 } } } }, messages: [] });
  assert.equal(asked.quietThinkingMs, undefined, "the user's own limit is kept");
  assert.equal(timeoutPolicy({ provider: 'gemini', model: 'gemini:x', messages: [] }).quietThinkingMs, undefined);
});

test('a server that never answered gets one more try; a silent thinker, a second failure or a ready fallback does not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { callWithRetry } = require('../src/main/providers');
  const run = async (failure, more = {}) => {
    let calls = 0;
    const result = callWithRetry({ model: 'cp_own:m', ...more, _callOne: async () => {
      if (++calls > (more.failures ?? 1)) return { content: [], usage: {} };
      t.mock.timers.setTime(Date.now() + 45_000);
      throw Object.assign(new Error('Provider timed out (first-token after 45s).'), { status: 408, code: 'ESTREAMSTALL', ...failure });
    } }).then(() => 'ok', () => 'failed');
    for (let i = 0; i < 20; i++) { await new Promise((r) => setImmediate(r)); t.mock.timers.tick(1000); }
    return [await result, calls];
  };
  assert.deepEqual(await run({ noReply: true }), ['ok', 2]);
  assert.deepEqual(await run({ noReply: true }, { failures: 9 }), ['failed', 2]);
  assert.deepEqual(await run({ noReply: false }), ['failed', 1]);
  assert.deepEqual(await run({ noReply: true }, { hasFallback: true }), ['failed', 1]);
});

test('a server behind an offline tunnel is waited for, and is not called a missing model', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { callWithRetry, failureKind } = require('../src/main/providers');
  const { friendly } = require('../src/main/oai');
  const offline = () => Object.assign(new Error('404 status code (no body)'), { status: 404, headers: new Headers({ 'ngrok-error-code': 'ERR_NGROK_3200' }) });
  const run = async (error, failures, more = {}) => {
    let calls = 0;
    const result = callWithRetry({ model: 'cp_own:m', ...more, _callOne: async () => { if (++calls > failures) return { content: [], usage: {} }; throw error(); } }).then(() => 'ok', () => 'failed');
    for (let i = 0; i < 150; i++) { await new Promise((r) => setImmediate(r)); t.mock.timers.tick(1000); }
    return [await result, calls];
  };
  assert.deepEqual(await run(offline, 3), ['ok', 4], 'back after less than a minute');
  assert.deepEqual(await run(offline, 99), ['failed', 6], 'but not forever');
  assert.deepEqual((await run(offline, 99, { hasFallback: true }))[0], 'failed');
  assert.deepEqual(await run(() => Object.assign(new Error('404 model not found'), { status: 404 }), 1), ['failed', 1], 'a missing model is not waited for');
  assert.equal(failureKind(offline()), 'gateway-or-tunnel');
  assert.match(friendly(offline(), 'cp_own:m', {}).message, /tunnel is offline/);
  assert.match(friendly(Object.assign(new Error('x'), { status: 404 }), 'cp_own:m', {}).message, /was not found/);
});

test('custom provider without cp_ prefix routes to oai (not anthropic) and generate_image honors baseURL', async () => {
  const http = require('node:http');
  const providers = require('../src/main/providers');
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    requests.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'pong' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const settings = {
    customProviders: [
      { id: 'my-custom-oai', name: 'My OAI', baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'test-key', models: ['qwen4:latest'], context: 32768 },
    ],
  };
  try {
    assert.equal(providers.providerOf('my-custom-oai:qwen4:latest', settings), 'oai');
    const res = await providers.callModel({
      model: 'my-custom-oai:qwen4:latest',
      system: 'sys',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
      tools: [],
      state: {},
      deps: { getSettings: () => settings, getProviderKey: () => 'test-key', getApiKey: () => '', getGeminiKey: () => '' },
    });
    assert.equal(requests.length, 1);
    assert.ok(requests[0].url.includes('/chat/completions'), `expected /chat/completions, got ${requests[0].url}`);
    assert.equal(res.content[0]?.text, 'pong');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('a server the user runs is recognised by its address or by the way its models are named', () => {
  const policy = (baseURL, name = 'qwen4', provider = 'cp_mine', history = undefined) => timeoutPolicy({ provider, model: `${provider}:${name}`, baseURL, history, system: '', messages: [] });
  for (const [url, name] of [['https://some-words-here.ngrok-free.dev/v1'], ['https://x.trycloudflare.com/v1'], ['http://192.168.1.20:8000/v1'], ['http://100.101.2.3:11434/v1'], ['http://gpu-box:8000/v1'],
    ['https://gpu.example.org/v1', 'qwen4:latest'], ['https://gpu.example.org/v1', 'llama3.1:8b-instruct-q4']]) {
    const p = policy(url, name);
    assert.equal(p.firstTokenTimeoutMs, 180_000, url);
    assert.equal(p.streamStallMs, 120_000, url);
    assert.equal(p.connectionTimeoutMs, 30_000, `${url}: one that cannot be reached is still noticed early`);
  }
  assert.equal(policy('https://a.ngrok.app/v1', 'qwen4', 'custom').firstTokenTimeoutMs, 180_000);
  const local = policy('http://127.0.0.1:8000/v1');
  assert.deepEqual([local.firstTokenTimeoutMs, local.connectionTimeoutMs], [120_000, undefined]);
  for (const [url, name, provider] of [['https://api.example.com/v1', 'small:free'], ['https://api.example.com/v1', 'ft:gpt-x:team:run'], ['https://ngrok.example.com/v1'], ['https://notngrok.io.example.com/v1'],
    ['https://172.32.0.1/v1'], ['', 'qwen4', 'custom'], ['https://api.groq.com/openai/v1', 'gemma:7b', 'groq']]) {
    assert.equal(policy(url, name, provider).firstTokenTimeoutMs, 45_000, `${url} ${name}`);
  }
  assert.equal(policy('https://api.example.com/v1', 'x', 'cp_mine', { ttftMs: 40_000 }).firstTokenTimeoutMs, 60_000, 'one that was slow before gets more time');
});

test('a slow own server is waited for; another endpoint that never answers is not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ask = (baseURL) => request(async (_params, { signal }) => {
    await wait(100_000, signal);
    return (async function* () { yield { choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }; })();
  }, { model: 'cp_x:qwen4', settings: { customProviders: [{ id: 'cp_x', baseURL }] } });
  const own = ask('https://some-words-here.ngrok-free.dev/v1');
  const other = assert.rejects(ask('https://api.example.com/v1'), (error) => error.phase === 'first-token');
  t.mock.timers.tick(100_000);
  assert.equal((await own).content[0].text, 'Done.');
  await other;
});

test('a server on this computer may be silent while it writes a whole file, a slow one longer; a cloud provider may not', () => {
  const stall = (baseURL, model, provider, history = undefined) => timeoutPolicy({ provider, model, baseURL, history, system: '', messages: [] }).streamStallMs;
  assert.equal(stall('http://127.0.0.1:1234/v1', 'cp_mine:small', 'cp_mine'), 300_000);
  assert.equal(stall('', 'ollama:small', 'ollama'), 300_000);
  assert.equal(stall('http://127.0.0.1:1234/v1', 'cp_mine:small', 'cp_mine', { generationTokensPerSecond: 25 }), 480_000);
  assert.equal(stall('http://127.0.0.1:1234/v1', 'cp_mine:small', 'cp_mine', { generationTokensPerSecond: 2 }), 600_000, 'never without an end');
  assert.equal(stall('https://a.ngrok.app/v1', 'cp_mine:small', 'cp_mine', { generationTokensPerSecond: 40 }), 300_000);
  assert.equal(stall('https://a.ngrok.app/v1', 'cp_mine:small', 'cp_mine', { generationTokensPerSecond: 200 }), 120_000);
  assert.equal(stall('https://api.groq.com/openai/v1', 'groq:x', 'groq'), 45_000);
  const own = timeoutPolicy({ provider: 'ollama', model: 'ollama:small', settings: { providerTimeouts: { providers: { ollama: { streamStallMs: 20_000 } } } }, messages: [] });
  assert.equal(own.streamStallMs, 20_000, "the user's own limit is kept");
});


test('a server that is silent while it writes a file is measured by the whole wait', () => {
  const { timeoutPolicy, writingSpeed } = require('../src/main/provider-timeout');
  const plan = (history) => timeoutPolicy({ provider: 'custom', model: 'own:bonsai-2:27b-q2_0', baseURL: 'https://example.ngrok-free.app/v1', history, system: '', messages: [] });
  // Measured: 473 tokens of a tool call arrived at once after 42 s. That is 11 a second, not thousands.
  const speed = writingSpeed({ ttftMs: 42_175, generationMs: 89 }, 473);
  assert.ok(speed > 10 && speed < 12, String(speed));
  assert.equal(plan({ generationTokensPerSecond: speed }).streamStallMs, 600_000);
  // A short first call is enough: the file after it may take longer than two minutes.
  assert.equal(plan({ generationTokensPerSecond: writingSpeed({ ttftMs: 38_143, generationMs: 85 }, 26) }).streamStallMs, 600_000);
  assert.equal(Math.round(writingSpeed({ ttftMs: 2000, generationMs: 10_000 }, 160)), 16);
  assert.equal(writingSpeed({ ttftMs: 500, generationMs: 20 }, 3), undefined);
});

// Seen with Bonsai 2 behind a tunnel on 27 December 2026: a file of 3,700 tokens took 290 s, nothing was sent meanwhile,
// and the same file was cut off after 120 s and started again, four times.
test('a silent server of the user is asked whether it is there, and waited for when it answers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
  const plan = { firstTokenTimeoutMs: 120, responseHeaderTimeoutMs: 120, patientMs: 60_000, streamStallMs: 70 };
  let asked = 0;
  const busy = createStreamWatchdog({ ...plan, stillThere: async () => { asked++; return true; } });
  t.mock.timers.tick(121); await settle();
  assert.equal(busy.stalled, false, 'it answers, so it is writing');
  t.mock.timers.tick(30_000); await settle();
  assert.equal(busy.stalled, false);
  t.mock.timers.tick(31_000); await settle();
  assert.equal(busy.stalled, true, 'but not for ever');
  assert.equal(asked, 1);
  for (const gone of [async () => false, async () => { throw new Error('closed'); }]) {
    const dead = createStreamWatchdog({ ...plan, stillThere: gone });
    t.mock.timers.tick(121); await settle();
    assert.equal(dead.stalled, true, 'a dead server is given up on at once');
    dead.cleanup();
  }
  const own = { provider: 'cp_lab', model: 'cp_lab:bonsai-2:27b-q2_0', baseURL: 'https://x.ngrok-free.dev/v1', system: '', messages: [] };
  assert.equal(timeoutPolicy({ ...own, history: { generationTokensPerSecond: 13 } }).patientMs, 600_000);
  assert.equal(timeoutPolicy(own).patientMs, 300_000, 'also before its speed is known');
  assert.equal(timeoutPolicy({ provider: 'groq', model: 'groq:fast', system: '', messages: [] }).patientMs, undefined);
  assert.equal(timeoutPolicy({ ...own, settings: { firstTokenTimeoutMs: 90_000 } }).patientMs, undefined, 'a limit of the user is kept');
});

test('a slow server that answers the small question gets its answer through', async () => {
  const http = require('node:http');
  let questions = 0, chats = 0;
  const server = http.createServer((q, r) => {
    if (q.url.endsWith('/models')) { questions++; r.end('{"data":[]}'); return; }
    chats++;
    setTimeout(() => { r.writeHead(200, { 'content-type': 'text/event-stream' }); r.end('data: {"id":"x","choices":[{"index":0,"delta":{"content":"Ready."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); }, 600);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(null)));
  try {
    const baseURL = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/v1`;
    const reply = await oai.streamOnce({ model: 'cp_own:bonsai-2:27b', settings: { customProviders: [{ id: 'cp_own', label: 'Own', baseURL }] }, getKey: () => 'none', state: {}, messages: [{ role: 'user', content: 'hi' }], tools: [], emit() {},
      timeouts: { firstTokenTimeoutMs: 150, patientMs: 5000, streamStallMs: 1000, requestTimeoutMs: 8000 } });
    assert.equal(reply.content.at(-1).text, 'Ready.');
    assert.deepEqual([questions, chats], [1, 1], 'asked once, and the work was not started again');
  } finally { server.closeAllConnections(); server.close(); }
});

test('a used up plan is told with the words of the server: when it is over', () => {
  const { friendly } = require('../src/main/oai');
  const at = (status, message) => friendly(Object.assign(new Error(message), { status }), 'deepseek:x', {}).message;
  assert.match(at(402, '402 Your Free week is used up: 166K real tokens, 27.1% cached. Your week resets Mon 00:00 UTC. See https://example.com/pricing for more.'), /used up \(402\)\. The server says: "Your Free week is used up: 166K real tokens, 27\.1% cached\. Your week resets Mon 00:00 UTC\."/);
  assert.match(at(402, 'Payment required'), /Add credits/);
  assert.match(at(429, 'Too many requests. Please try again in 20s.'), /The server says: "Please try again in 20s\."/);
  assert.doesNotMatch(at(429, 'Too many requests'), /server says/);
});
