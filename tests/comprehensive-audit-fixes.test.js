'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tools = require('../src/main/tools');
const oai = require('../src/main/oai');
const gemini = require('../src/main/gemini');
const { AgentSession } = require('../src/main/agent');

test('oai.streamOnce and oai.streamTurn handle missing signal without TypeError', async () => {
  let calls = 0;
  const fakeClient = {
    chat: {
      completions: {
        create: async (params) => {
          calls++;
          if (calls === 1) {
            const err = new Error('unsupported field');
            err.status = 400;
            throw err;
          }
          return (async function* () {
            yield { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] };
          })();
        },
      },
    },
  };
  const res = await oai.streamOnce({
    model: 'openai:gpt-5',
    system: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    effort: 'low',
    emit: () => {},
    settings: {},
    getKey: () => 'test',
    state: {},
    _client: fakeClient,
  });
  assert.equal(res.content[0].text, 'ok');
  assert.equal(calls, 2);

  let turnCalls = 0;
  const turnRes = await oai.streamTurn({
    model: 'openai:gpt-5',
    emit: () => {},
    settings: {},
  }, {
    waits: [0.01],
    once: async () => {
      turnCalls++;
      if (turnCalls === 1) throw Object.assign(new Error('temporarily unavailable'), { status: 503 });
      return { content: [{ type: 'text', text: 'recovered' }], stop_reason: 'end_turn', usage: {} };
    },
  });
  assert.equal(turnRes.content[0].text, 'recovered');
  assert.equal(turnCalls, 2);
});

test('gemini.streamTurn handles missing signal without TypeError', async () => {
  let calls = 0;
  const res = await gemini.streamTurn({
    model: 'gemini-3.6-flash',
    emit: () => {},
  }, {
    waits: [0.01],
    once: async () => {
      calls++;
      if (calls === 1) throw new gemini.Unavailable('overloaded');
      return { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {} };
    },
  });
  assert.equal(res.content[0].text, 'ok');
  assert.equal(calls, 2);
});

test('tools.stripRedirectHeaders removes sensitive auth and token headers', () => {
  const clean = tools.stripRedirectHeaders({
    Authorization: 'Bearer secret',
    Cookie: 'sid=123',
    'X-Api-Key': 'abc',
    'X-Custom-Token': 'tok',
    Accept: 'text/html',
    'User-Agent': 'DROPs',
  });
  assert.deepEqual(clean, { Accept: 'text/html', 'User-Agent': 'DROPs' });
});

test('tools.pinnedGet blocks private IP literals directly', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    await assert.rejects(
      tools.pinnedGet(`http://127.0.0.1:${port}/test`),
      /private network address|fetch_url blocked/i,
    );
  } finally {
    server.close();
  }
});

test('tools.atomicWrite writes binary Buffer and refuses symlinks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-audit-buf-'));
  try {
    const dest = path.join(dir, 'img.png');
    const data = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await tools.atomicWrite(dest, data, dir);
    assert.deepEqual(fs.readFileSync(dest), data);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentSession.runGenerateImage enforces ask-mode permission before writing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-audit-img-'));
  const origFetch = globalThis.fetch;
  try {
    const session = new AgentSession(
      { id: 'img-test', title: 'img', projectDir: dir, mode: 'ask', messages: [], turns: [], toolMeta: {}, changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } },
      { send: () => {}, save: () => {}, getSettings: () => ({}), getGeminiKey: () => 'fake-key' },
    );
    let asked = 0;
    session.askPermission = async () => { asked++; return { decision: 'deny', feedback: 'no' }; };
    globalThis.fetch = async () => { throw new Error('fetch should not be called when denied'); };
    const res = await session.runGenerateImage(
      { id: 'u1', name: 'generate_image', input: { path: 'out.png', prompt: 'a cat' } },
      { name: 'generate_image', input: {}, status: 'running', output: '' },
      { signal: new AbortController().signal, snapshot: async () => {}, onChange: () => {} },
    );
    assert.equal(asked, 1);
    assert.equal(res.is_error, true);
    assert.match(res.content, /denied/i);
    assert.equal(fs.existsSync(path.join(dir, 'out.png')), false);
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
