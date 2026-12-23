// The size a server states for its model beats DROPs' guess: a model with room for 4 million tokens was summarised
// in the middle of a task as if it had 65,536.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const oai = require('../src/main/oai');
const providers = require('../src/main/providers');

const serve = async (t, respond) => {
  let asked = 0;
  const srv = http.createServer((req, res) => { asked++; respond(res); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r()));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  return { url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/v1`, asked: () => asked };
};
const settingsFor = (id, url, extra = {}) => ({ customProviders: [{ id, label: 'Own', baseURL: url, ...extra }] });

test('the context size the server states is used; a size the user set or the server enforced still wins', async (t) => {
  const srv = await serve(t, (res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [
    { id: 'big', context_window: 4194304 }, { id: 'router', context_length: 200000 }, { id: 'odd', context_window: 'lots' }, { id: 'tiny', max_model_len: 8192 }] })));
  const s = settingsFor('cp_size', srv.url);
  assert.equal(providers.contextWindow('cp_size:big', s), 65536, 'a guess before the server was asked');
  await oai.learnStatedContext('cp_size:big', s, () => 'x');
  assert.deepEqual(['big', 'router', 'odd', 'tiny'].map((m) => providers.contextWindow(`cp_size:${m}`, s)), [4194304, 200000, 65536, 8192]);
  await oai.learnStatedContext('cp_size:odd', s, () => 'x');
  assert.equal(srv.asked(), 1, 'the list is read once, not on every message');
  assert.equal(providers.contextWindow('cp_size:big', settingsFor('cp_size', srv.url, { context: 32000 })), 32000);
  providers.learnContextWindow('cp_size:big', 100000);
  t.after(() => providers.forgetContextWindows((id) => id.startsWith('cp_size')));
  assert.equal(providers.contextWindow('cp_size:big', s), 100000);
});

test('a server that does not answer or refuses the list never holds up or fails the task', async (t) => {
  const silent = await serve(t, () => {});
  const began = Date.now();
  await oai.learnStatedContext('cp_silent:x', settingsFor('cp_silent', silent.url), () => 'x', { waitMs: 200 });
  assert.ok(Date.now() - began < 2000);
  const refusing = await serve(t, (res) => res.writeHead(500).end());
  await oai.learnStatedContext('cp_no:x', settingsFor('cp_no', refusing.url), () => 'x');
  assert.equal(providers.contextWindow('cp_no:x', {}), 65536);
});

test('a size learned from a server is asked again after a day, since the owner may have raised it', () => {
  const providers = require('../src/main/providers');
  const day = 24 * 3600_000, id = 'cp_aged:m', set = (at) => ({ learnedContext: { [id]: { size: 32768, at } } });
  assert.equal(providers.contextWindow(id, set(Date.now() - day / 2)), 32768);
  assert.equal(providers.contextWindow(id, set(Date.now() - day * 2)), 65536);
  assert.equal(providers.contextWindow(id, { learnedContext: { [id]: 32768 } }), 65536, 'an entry of an older DROPs has no date');
  const now = Date.now;
  try {
    providers.learnContextWindow(id, 32768);
    assert.equal(providers.contextWindow(id, {}), 32768);
    Date.now = () => now() + day * 2;
    assert.equal(providers.contextWindow(id, {}), 65536, 'also while DROPs stays open');
  } finally { Date.now = now; providers.forgetContextWindows((x) => x === id); }
});

test('Ollama behind its OpenAI address: the size the loaded model really runs with is asked before the chat fills it', async (t) => {
  let running = [], status = 200; const asked = [];
  const srv = http.createServer((req, res) => {
    asked.push([req.url, req.headers.authorization]);
    if (req.url === '/api/ps') return res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ models: running }));
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'muse:latest' }] }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(undefined)));
  t.after(() => { srv.closeAllConnections(); srv.close(); providers.forgetContextWindows((id) => id.startsWith('cp_ps')); });
  const s = settingsFor('cp_ps', `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/v1`), id = 'cp_ps:muse:latest';
  const ask = (model = id, set = s) => oai.learnRunningContext(model, set, () => 'k1');
  await ask();
  assert.equal(providers.contextWindow(id, s), 65536, 'nothing is loaded yet: still a guess');
  running = [{ name: 'other', context_length: 4096 }, { name: 'muse:latest', context_length: 32768 }];
  assert.equal(await ask(), true);
  assert.equal(providers.contextWindow(id, s), 32768);
  assert.deepEqual(asked.at(-1), ['/api/ps', 'Bearer k1']);
  const n = asked.length;
  await ask();
  assert.equal(asked.length, n, 'known: not asked on every message');
  running[1].context_length = 131072;
  const now = Date.now; Date.now = () => now() + 11 * 60_000;
  try { await ask(); } finally { Date.now = now; }
  assert.equal(providers.contextWindow(id, s), 131072, 'the owner gave the server more');
  status = 404;
  const other = { customProviders: [{ ...s.customProviders[0], id: 'cp_ps2' }] };
  await ask('cp_ps2:x', other); const m = asked.length; await ask('cp_ps2:x', other);
  assert.equal(asked.length, m, 'a server without this page is asked once');
  status = 200; running = [{ name: 'x', context_length: 16384 }]; Date.now = () => now() + 22 * 60_000;
  try { assert.equal(await ask('cp_ps2:x', other), true, 'but not given up for good'); } finally { Date.now = now; }
  const k = asked.length;
  await ask('openai:gpt-5', s);
  assert.equal(asked.length, k, 'only servers of the user are asked');
});

test('a loaded model is found under its full name too, and one the list never shows is not asked for at every step', async (t) => {
  let asked = 0;
  const srv = http.createServer((req, res) => { asked++; res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [{ name: 'muse:latest', context_length: 32768 }] })); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(undefined)));
  t.after(() => { srv.closeAllConnections(); srv.close(); providers.forgetContextWindows((id) => id.startsWith('cp_name')); });
  const s = settingsFor('cp_name', `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/v1`);
  assert.equal(await oai.learnRunningContext('cp_name:muse', s, () => 'k'), true);
  assert.equal(providers.contextWindow('cp_name:muse', s), 32768);
  asked = 0;
  for (let i = 0; i < 20; i++) await oai.learnRunningContext('cp_name:alias', s, () => 'k');
  assert.ok(asked <= 3, `asked ${asked} times`);
});
