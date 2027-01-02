// A picture the model's server does not take: the task goes on without it, and the model knows that it has not seen it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { AgentSession, modelSeesImages } = require('../src/main/agent');
const { friendlyError } = require('../src/main/providers');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const MODEL = 'cp_x:qwen/qwen4-35b-a3b';
const fail = (status, text) => Object.assign(new Error(`${status} ${text}`), { status });
const hasPicture = (request) => JSON.stringify(request.messages).includes(PNG);
const answer = (...content) => ({ model: MODEL, content, stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } });
const text = (words) => ({ type: 'text', text: words });
const look = (id) => ({ type: 'tool_use', id, name: 'read_file', input: { path: 'shot.png' } });

/** A session on a server that behaves as told; every request it gets is kept. */
function open(t, server) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-pictures-')), asked = [], notices = [];
  fs.writeFileSync(path.join(dir, 'shot.png'), Buffer.from(PNG, 'base64'));
  const data = { id: 'p', title: 'P', projectDir: dir, messages: [], turns: [], todos: [], toolMeta: {}, changes: {}, usage: { input: 0, output: 0, cost: 0 } };
  const session = new AgentSession(data, { send: (_id, type, p) => { if (type === 'notice') notices.push(p?.message || ''); }, save: () => {}, getSettings: () => ({ autoVerify: false, completionAudit: false }) });
  t.after(() => { session.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  session.requestModel = async (label, request) => {
    if (label !== 'Response') return answer(text('ok'));
    asked.push({ picture: hasPicture(request), body: JSON.stringify(request.messages) });
    return server(request, asked.length);
  };
  const send = (words, images = [], model = MODEL) => session.send(words, { model, effort: 'low', mode: 'ask' }, images);
  return { asked, notices, data, send, session };
}
const last = (data) => data.messages.at(-1).content.map((b) => b.text || '').join('');

test('a server that fails since a screenshot came gets the chat without it, and the task is finished', async (t) => {
  const { asked, notices, data, send } = open(t, (request, n) => {
    if (n === 1) return answer(look('a'));
    if (hasPicture(request)) throw fail(503, 'content safety screening is temporarily unavailable');
    return n < 5 ? answer(look('b')) : answer(text('Finished.'));
  });
  await send('What is in shot.png?');
  assert.deepEqual(asked.map((a) => a.picture), [false, true, true, false, false], 'once more with it, then without; the second picture is not sent at all');
  assert.match(asked[3].body, /you have not seen it/);
  assert.match(last(data), /Finished\./);
  assert.match(notices.join('\n'), /did not take a picture/);
  assert.ok(JSON.stringify(data.messages).includes(PNG), 'the picture stays in the chat');
});

test('a picture the user sent is left out when the server says it reads none; another model gets it', async (t) => {
  const { asked, send } = open(t, (request) => {
    if (request.model === MODEL && hasPicture(request)) throw fail(404, 'No endpoints found that support image input');
    return answer(text('I cannot see the picture.'));
  });
  await send('What is this?', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }]);
  assert.deepEqual(asked.map((a) => a.picture), [true, false]);
  assert.match(asked[1].body, /The user sent a picture here/);
  await send('And now?', [], 'cp_x:other/model');
  assert.equal(asked.at(-1).picture, true);
});

test('a server that is down is not blamed on the picture; without a picture nothing changes', async (t) => {
  let down = true;
  const { asked, notices, send } = open(t, () => { if (down) throw fail(503, 'unavailable'); return answer(text('Back.')); });
  await send('What is this?', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }]);
  assert.ok(asked.some((a) => !a.picture), 'one kind of try was without it');
  assert.doesNotMatch(notices.join('\n'), /did not take a picture/);
  down = false;
  await send('Continue');
  assert.equal(asked.at(-1).picture, true, 'the picture is sent again');
  down = true;
  const plain = open(t, () => { throw fail(503, 'unavailable'); });
  await plain.send('Hello there, fix the parser');
  assert.doesNotMatch(plain.notices.join('\n'), /picture/);
});

test('a picture an answer has followed is not suspected later', async (t) => {
  const { asked, send } = open(t, (_request, n) => { if (n > 1) throw fail(503, 'unavailable'); return answer(text('A dot.')); });
  await send('What is this?', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }]);
  await send('Thanks, now fix the parser');
  assert.ok(asked.length > 2 && asked.every((a) => a.picture));
});

test('the words for a server fault name the provider, the reason and what to do; vision models of text families see', () => {
  const settings = { customProviders: [{ id: 'cp_x', label: 'NVIDIA', baseURL: 'https://example.com/v1' }] };
  const said = friendlyError(fail(503, 'content safety screening is temporarily unavailable'), MODEL, settings).message;
  assert.match(said, /503: content safety screening is temporarily unavailable/);
  assert.match(said, /^NVIDIA: .*pick another model/);
  assert.equal(modelSeesImages('cp_x:nvidia/nemotron-3.5-super-vl-120b-a12b'), true);
  assert.equal(modelSeesImages('cp_x:nvidia/nemotron-3-ultra-550b-a55b'), false);
});

test('a refusal without a status number counts too: the words of the user\'s own server on 2027-01-01', async (t) => {
  const { asked, notices, data, send } = open(t, (request) => {
    if (hasPicture(request)) throw new Error('Received multimodal data but multimodal processing is not enabled. Use --enable-multimodal flag to enable multimodal processing.');
    return answer(text('I cannot see the picture.'));
  });
  await send('What is this?', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }]);
  assert.deepEqual(asked.map((a) => a.picture), [true, false]);
  assert.match(last(data), /I cannot see the picture/);
  assert.match(notices.join('\n'), /did not take a picture/);
});

test('one answer to "does this model see?": what a text model is told in words is never attached as a picture', () => {
  const { canSeeImages } = require('../src/main/harness-discipline');
  for (const model of ['cp_x:nvidia/nemotron-3-ultra-550b-a55b', 'cp_x:deepseek-v4', 'cp_x:gpt-oss-120b', 'cp_x:zai/glm-5.3-flash', 'cp_x:qwen3-coder', 'ollama:tiny']) assert.equal(canSeeImages(model), false, model);
  for (const model of ['claude-opus-5-5', 'gemini-3.6-flash', 'cp_x:qwen/qwen4-35b-a3b', 'cp_x:nvidia/nemotron-3.5-super-vl-120b-a12b']) assert.equal(canSeeImages(model), true, model);
});

test('a helper that edits with a text model gets the words about a picture, not the picture', async (t) => {
  const blind = 'cp_x:nvidia/nemotron-3-ultra-550b-a55b', { data, session } = open(t, (_request, n) => (n === 1 ? answer({ type: 'tool_use', id: 'h', name: 'task', input: { mode: 'edit', description: 'look', prompt: 'Look at shot.png and write note.txt' } }) : answer(text('Finished.'))));
  const usual = session.requestModel, helper = [];
  session.requestModel = async (label, request) => {
    if (label !== 'Edit subagent') return usual(label, request);
    helper.push(hasPicture(request));
    return helper.length === 1 ? answer(look('x')) : answer(text('Looked.'));
  };
  await session.send('Let a helper look at shot.png', { model: blind, effort: 'low', mode: 'yolo' });
  assert.deepEqual(helper, [false, false], JSON.stringify(data.messages).slice(0, 1500));
});

// Measured on 2027-01-02: 3 of 3 pictures with four random colours were read right. DROPs kept every picture of a game from it.
test('a deepseek that reads pictures gets them, the older ones still do not', () => {
  const { canSeeImages } = require('../src/main/harness-discipline');
  for (const model of ['cp_x:deepseek-v4.1-flash-1214:free', 'openrouter:deepseek/deepseek-v4.1-flash-1214']) assert.equal(canSeeImages(model), true, model);
  for (const model of ['cp_x:deepseek-v4.1-flash', 'cp_x:deepseek-v4-pro', 'ollama:deepseek-v4.1-flash-1214']) assert.equal(canSeeImages(model), false, model);
});
