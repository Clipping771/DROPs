const { test } = require('node:test');
const assert = require('node:assert/strict');
const { timeoutPolicy, createStreamWatchdog, validateTimeoutOverrides } = require('../src/main/provider-timeout');
const { withLiveContext } = require('../src/main/provider-context');
const oai = require('../src/main/oai');

const model = 'cp_lab:muse-glimmer';
const settings = { customProviders: [{ id: 'cp_lab', baseURL: 'https://test.trycloudflare.com/v1' }] };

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
