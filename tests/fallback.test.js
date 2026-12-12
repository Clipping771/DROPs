// The cross-provider fallback chain: when a model is out of quota or credit, the next model in
// settings.fallbackModels answers, and the exhausted one is skipped on later turns.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const providers = require('../src/main/providers');

test('native Claude discovery keeps models outside the shortcuts', async () => {
  const claude = await providers.listAnthropicModels('fixture-key', { models: { async *list() {
    yield { id: 'claude-opus-5-5', display_name: 'Opus' };
    yield { id: 'claude-fixture-version', display_name: 'New Claude version' };
  } } });
  assert.deepEqual(claude.map(({ id }) => id), ['claude-opus-5-5', 'claude-fixture-version']);

});

test('Gemini reads every page from both API versions, de-duplicates IDs, and retains the chat endpoint', async (t) => {
  const { GoogleGenAI } = require('@google/genai');
  const paths = [];
  const model = (name, supportedGenerationMethods = ['generateContent']) => ({ name: `models/${name}`, supportedGenerationMethods });
  let failStable = false;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    paths.push(`${url.pathname}:${url.searchParams.get('pageToken') || 'first'}`);
    res.setHeader('content-type', 'application/json');
    if (req.headers['x-goog-api-key'] !== 'fixture-key') return res.writeHead(401).end('{}');
    if (url.pathname === '/v1/models') {
      if (failStable) return res.writeHead(403).end(JSON.stringify({ error: { message: 'Stable catalog denied' } }));
      return res.end(JSON.stringify({ models: [model('gemini-common'), model('gemini-stable-only'), model('learnlm-fixture')] }));
    }
    if (url.pathname === '/v1beta/models' && url.searchParams.get('pageToken') === 'beta-page-2') {
      return res.end(JSON.stringify({ models: [model('gemini-preview-only'), model('text-embedding-fixture', ['embedContent'])] }));
    }
    if (url.pathname === '/v1beta/models') {
      return res.end(JSON.stringify({ models: [model('gemini-common'), model('gemma-fixture')], nextPageToken: 'beta-page-2' }));
    }
    return res.writeHead(404).end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const client = (opts) => new GoogleGenAI({ ...opts, httpOptions: { ...opts.httpOptions, baseUrl: `http://127.0.0.1:${server.address().port}` } });
  const { listModels } = require('../src/main/gemini');
  const { models, warning } = await listModels('fixture-key', client);
  assert.equal(warning, null);
  assert.deepEqual(paths.sort(), ['/v1/models:first', '/v1beta/models:beta-page-2', '/v1beta/models:first']);
  assert.equal(models.length, 6);
  assert.deepEqual(models.find(({ id }) => id === 'gemini-common').apiVersions, ['v1beta', 'v1']);
  assert.equal(models.find(({ id }) => id === 'gemini-stable-only').apiVersion, 'v1');
  assert.equal(models.find(({ id }) => id === 'gemini-preview-only').apiVersion, 'v1beta');
  assert.equal(models.find(({ id }) => id === 'gemini:text-embedding-fixture').disabled, true);
  assert.equal(providers.providerOf('gemini:learnlm-fixture'), 'gemini');
  assert.ok(models.some(({ id, disabled }) => id === 'gemma-fixture' && !disabled));

  const { streamTurn } = require('../src/main/gemini');
  const answer = await streamTurn({ model: 'gemini-stable-only', getApiVersion: (id) => models.find((m) => m.id === id)?.apiVersion }, {
    waits: [], once: async ({ model, apiVersion }) => {
      assert.equal(model, 'gemini-stable-only');
      assert.equal(apiVersion, 'v1');
      return { content: [{ type: 'text', text: 'Stable version replied.' }] };
    },
  });
  assert.equal(answer.content[0].text, 'Stable version replied.');

  failStable = true;
  const partial = await listModels('fixture-key', client);
  assert.equal(partial.models.length, 4);
  assert.match(partial.warning, /v1 catalog did not load/);
});

test('a discovered Gemma model can answer chat without unsupported tool or system fields', async () => {
  const gemini = require('../src/main/gemini');
  let request;
  const reply = await gemini.streamTurn({
    apiKey: 'fixture-key', model: 'gemma-fixture', system: 'Answer in Bangla.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
    tools: [{ name: 'read_file' }], emit: () => {},
    _client: { models: { async *generateContentStream(input) {
      request = input;
      yield { candidates: [{ content: { parts: [{ text: 'হ্যালো' }] }, finishReason: 'STOP' }] };
    } } },
  });
  assert.equal(request.model, 'gemma-fixture');
  assert.equal(request.config.tools, undefined);
  assert.equal(request.config.systemInstruction, undefined);
  assert.equal(request.config.thinkingConfig, undefined);
  assert.match(request.contents[0].parts[0].text, /Answer in Bangla/);
  assert.equal(request.contents[0].parts[1].text, 'Hello');
  assert.equal(reply.content[0].text, 'হ্যালো');
});

test('isCapacityError: quota, credit, rate limits and unreachable servers fall back; real errors do not', () => {
  for (const e of [{ status: 429, message: 'x' }, { status: 402, message: 'x' }, { status: 0, message: 'Cannot reach Ollama' },
    { message: 'Every Gemini model is busy or over quota right now' }, { message: 'insufficient credits' }]) assert.ok(providers.isCapacityError(e), e.message);
  for (const e of [{ status: 400, message: 'invalid tool schema' }, { status: 401, message: 'bad key' }, { message: 'Malformed tool call JSON' }]) assert.ok(!providers.isCapacityError(e), e.message);
});

test('callModel: cross-provider fallback keeps instructions and history, then skips the exhausted model', async () => {
  // Two fake OpenAI-compatible servers through the "custom" provider: the first says 429 (daily quota),
  // the second answers.
  const hits = { a: 0, b: 0 };
  const requests = { a: [], b: [] };
  const mk = (name, fn) => http.createServer((req, res) => {
    hits[name]++;
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => { requests[name].push(JSON.parse(body)); fn(res); });
  });
  const a = mk('a', (res) => { res.writeHead(429, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'free-models-per-day quota exceeded' } })); });
  const b = mk('b', (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: '1', choices: [{ index: 0, delta: { role: 'assistant', content: 'hello from B' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: '1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 3 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await Promise.all([a, b].map((s) => new Promise((r) => s.listen(0, '127.0.0.1', r))));
  const notices = [];
  const settingsFor = (url) => ({ customBaseUrl: url, fallbackModels: ['lmstudio:model-b'], lmstudioUrl: `http://127.0.0.1:${b.address().port}/v1` });
  const settings = settingsFor(`http://127.0.0.1:${a.address().port}/v1`);
  const deps = { getSettings: () => settings, getProviderKey: () => 'k' };
  const call = () => providers.callModel({
    model: 'custom:model-a', system: 'Keep the approved API contract and implementation plan.',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Keep the API backward compatible.' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'The first plan step is complete.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Continue with the next step.' }] },
    ], tools: [],
    signal: new AbortController().signal, emit: (t, p) => { if (t === 'notice') notices.push(p.message); }, deps, state: {},
  });
  try {
    const r1 = await call();
    assert.match(r1.content.map((c) => c.text).join(''), /hello from B/);
    assert.ok(notices.some((n) => /custom:model-a: .*falling back to lmstudio:model-b/.test(n)), notices.join(' | '));
    assert.deepEqual(requests.b[0].messages, requests.a[0].messages);
    assert.match(JSON.stringify(requests.b[0].messages), /The first plan step is complete/);
    const aHits = hits.a;
    const r2 = await call();
    assert.match(r2.content.map((c) => c.text).join(''), /hello from B/);
    assert.equal(hits.a, aHits, 'the exhausted model is skipped on the next turn');
    assert.deepEqual(requests.b[1].messages, requests.b[0].messages);
  } finally {
    a.close(); b.close(); providers.exhaustedUntil.clear();
  }
});

test('retryAfterMs parses numeric/date headers and callWithRetry skips persistent 429 errors', async () => {
  assert.equal(providers.retryAfterMs({ headers: { 'retry-after': '5' } }), 5000);
  assert.equal(providers.retryAfterMs({ retryAfterMs: 1200 }), 1200);
  assert.equal(providers.isTransientError({ status: 429, message: 'Too Many Requests' }), false);

  let calls = 0;
  await assert.rejects(() => providers.callWithRetry({
    model: 'custom:x',
    signal: new AbortController().signal,
    retryDelays: [10, 20],
    _callOne: async () => { calls++; throw Object.assign(new Error('Too Many Requests'), { status: 429 }); },
  }), /Too Many Requests/);
  assert.equal(calls, 1, 'persistent 429 must not be repeatedly retried');
});

test('provider requests abbreviate only identical reads still in context and log usage without content', async (t) => {
  const logs = [];
  t.mock.method(require('../src/main/logger'), 'info', (...args) => { logs.push(args); });
  const original = 'original file contents\n'.repeat(500);
  const edited = 'edited file contents\n'.repeat(500);
  const exchange = (id, input, content, options = {}) => [
    { role: 'assistant', content: [{ type: 'tool_use', id, name: options.name || 'read_file', input }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(options.error ? { is_error: true } : {}) }] },
  ];
  const input = { path: 'src/app.js' };
  const transcript = [
    ...exchange('first', input, original),
    ...exchange('repeat', input, original),
    ...exchange('edited', input, edited),
    ...exchange('different-range', { ...input, offset: 2 }, edited),
    ...exchange('failed', input, edited, { error: true }),
    ...exchange('shell', { command: 'npm test' }, edited, { name: 'shell' }),
    ...exchange('edited-repeat', input, edited),
  ];
  const usage = { input_tokens: 120, output_tokens: 24, cache_read_input_tokens: 90, cache_creation_input_tokens: 12 };
  const request = async (messages) => {
    let sent;
    await providers.callModel({
      model: 'claude-haiku-5-5', signal: new AbortController().signal,
      messages, activity: 'Edit subagent', workload: 'chat',
      _callOne: async (opts) => {
        sent = opts.messages;
        return { content: [], usage, model: opts.model };
      },
    });
    return sent.filter((message) => message.role === 'user').map((message) => message.content[0]);
  };
  const sent = await request(transcript);
  assert.deepEqual(sent.map((block) => block.tool_use_id),
    ['first', 'repeat', 'edited', 'different-range', 'failed', 'shell', 'edited-repeat']);
  assert.equal(sent[0].content, original);
  assert.match(sent[1].content, /earlier read_file result \(first\)/);
  for (const block of sent.slice(2, 6)) assert.equal(block.content, edited);
  assert.match(sent[6].content, /earlier read_file result \(edited\)/);
  assert.equal(transcript[3].content[0].content, original, 'saved messages retain the entire result');
  const [subsystem, , payload] = logs[0];
  assert.equal(subsystem, 'model-usage');
  assert.equal(payload.activity, 'Edit subagent');
  for (const [field, value] of Object.entries(usage)) assert.equal(payload[field], value);
  assert.equal(payload.repeatedReadCharsSaved, original.length + edited.length - sent[1].content.length - sent[6].content.length);
  assert.ok(!JSON.stringify(payload).includes('file contents'));

  const afterCompaction = await request(transcript.slice(2, 4));
  assert.equal(afterCompaction[0].content, original, 'the duplicate is sent in full when its anchor is outside the request');
  assert.equal(logs[1][2].repeatedReadCharsSaved, 0);
});

test('economy completion preserves the provider and retries with the original model after an empty response', async () => {
  const selected = [];
  const result = await providers.completeEconomy({ model: 'claude-opus-5-5', system: '', prompt: 'Write a commit message', deps: {} },
    async ({ model }) => {
      selected.push(model);
      return selected.length === 1 ? '' : 'Update the billing flow';
    });
  assert.deepEqual(selected, ['claude-haiku-5-5', 'claude-opus-5-5']);
  assert.equal(result, 'Update the billing flow');
});

test('providers tracks model health & latency and oai fails fast on free pool exhaustion', async () => {
  const oai = require('../src/main/oai');
  const testModel = 'custom:health-test-model';
  await assert.rejects(() => providers.callWithRetry({
    model: testModel,
    signal: new AbortController().signal,
    retryDelays: [10],
    _callOne: async () => { throw Object.assign(new Error('Service Unavailable'), { status: 503 }); },
  }), /Service Unavailable/);

  const res = await providers.callWithRetry({
    model: testModel,
    signal: new AbortController().signal,
    retryDelays: [10],
    _callOne: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  });
  assert.equal(res.content[0].text, 'ok');

  const h = providers.getModelHealth(testModel);
  assert.ok(h && h.calls >= 3);
  assert.equal(h.successes, 1);
  assert.ok(h.outages >= 2);
  assert.equal(h.consecutiveFailures, 0);
  assert.ok(providers.getProviderHealthSummary()[testModel]);

  let oaiCalls = 0;
  await assert.rejects(() => oai.streamTurn({
    model: 'custom:qwen3.8-flash:free',
    settings: {},
    signal: new AbortController().signal,
    emit: () => {},
  }, {
    waits: [1],
    once: async () => {
      oaiCalls++;
      throw Object.assign(new Error("Today's free pool for 'qwen3.8-flash:free' is used up."), { status: 429 });
    },
  }), /daily limit/i);
  assert.equal(oaiCalls, 1, 'exhausted free pool must fail fast without waiting');
});

test('bench/run.js isOutageFailure classifies HTTP 429/5xx, quota, overload, and stream stalls accurately', () => {
  const { isOutageFailure, summarizeResults } = require('../bench/run');
  for (const msg of [
    'HTTP 429 Too Many Requests',
    'HTTP 502 Bad Gateway',
    '503 Service Unavailable',
    '504 Gateway Timeout',
    'overloaded',
    'Every Gemini model is busy or over quota right now (last: daily quota reached)',
    'ESTREAMSTALL: stream stalled after 45s',
  ]) {
    assert.equal(isOutageFailure(false, [msg], null), true, `expected outage for: ${msg}`);
  }
  assert.equal(isOutageFailure(true, ['503'], null), false, 'passing run is never an outage');
  assert.equal(isOutageFailure(false, ['AssertionError: expected 2 to equal 1'], null), false, 'coding assertion failure must remain FAIL');
  assert.equal(isOutageFailure(false, [], 'timeout'), false, 'plain timeout without outage error must remain FAIL');

  // Overload after tool calls (tools > 0) still counts as OUTAGE in summary
  const summary = summarizeResults([
    { task: 'a', category: 'bug fix', pass: true, outage: false, seconds: 10, tokensIn: 100, tokensOut: 20, cost: 0 },
    { task: 'b', category: 'bug fix', pass: false, outage: true, tools: 4, seconds: 25, tokensIn: 500, tokensOut: 30, cost: 0 },
  ], { model: 'gemini-3.5-flash-lite', effort: 'medium', runs: 1 });
  assert.equal(summary.outages, 1);
  assert.equal(summary.executedAttempts, 1);
  assert.equal(summary.effectiveSuccessRate, 100);
});

test('gemini stall cooldown marks stalled models and store defaults ollamaUrl to 127.0.0.1', async () => {
  const gemini = require('../src/main/gemini');
  const store = require('../src/main/store');
  assert.match(store.getSettings().ollamaUrl, /^http:\/\/127\.0\.0\.1:11434/);

  gemini.stallCooldown.clear();
  await gemini.streamTurn({
    model: 'gemini-3.6-flash',
    signal: new AbortController().signal,
    emit: () => {},
  }, {
    waits: [0],
    once: async ({ model }) => {
      if (model === 'gemini-3.6-flash') throw Object.assign(new gemini.Unavailable('no response in 15s'), { stalled: true, code: 'ESTREAMSTALL' });
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  });
  assert.equal(gemini.isStallCooledDown('gemini-3.6-flash'), true);
  gemini.stallCooldown.clear();
});
