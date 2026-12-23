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
