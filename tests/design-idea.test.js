// One idea before the look: when it is asked for, what is kept, and what the finished page is held against.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), os = require('node:os'), path = require('node:path');
process.env.DROPS_NO_AUTO_PREVIEW = '1'; // a preview server would outlive the tests
const design = require('../src/main/design-idea');

const TEA = { who: 'people nearby who want to order tea', idea: 'a paper tea label: stamped type, thin ruled lines, one ink colour', remember: 'the stamped price list', avoid: 'a dark hero with three cards', colours: ['#f6f1e4', '#22201b', '#a3341f'], fonts: 'Zilla Slab' };

test('work on a look is told apart from other work', () => {
  for (const yes of ['make a website for my tea shop', 'ekta cha-er dokaner website banao', 'Build a dashboard for sales', 'redesign the settings screen', 'ei page ta sundor koro', 'give the app a new look', 'একটা ওয়েবসাইট বানাও',
    'amar restaurant er jonno ekta website', 'I want a website for my bakery', 'amader school er website banaiya dao', 'build a landing page for a gym with pricing and contact form', 'make it look modern', 'রেস্টুরেন্টের জন্য একটা ওয়েবসাইট লাগবে', 'Build a small site:\n- login with email\n- dark mode'])
    assert.equal(design.isLookWork(yes), true, yes);
  for (const no of ['fix the crash on the login page', 'write a function that adds two numbers', 'explain the observer design pattern', 'make a database design for orders', 'what does this page do?',
    'add tests for the page parser', 'make a chair in blender', 'build the page exactly like the mockup', 'rename page.html to home.html', 'login page kaj kore na',
    'make the app faster', 'build the project and run the app', 'create a script that downloads a web page', 'make a backup of the site', 'make a REST API for the shop', 'make sure the page loads', 'build a CLI app in python',
    'improve the way errors look in the log', 'create a github action to build the site', 'create a store for user settings in redux', 'ei page e ekta button jog koro', 'make the page title dynamic'])
    assert.equal(design.isLookWork(no), false, no);
});

test('a general idea and unreadable colours are sent back once', () => {
  const data = {}, run = {};
  const said = design.keep(data, { idea: 'modern, clean and minimal design', colours: ['#ffffff', '#cccccc', '#0af'] }, run);
  assert.match(said, /fits any page/);
  assert.match(said, /1\.6:1/);
  assert.equal(design.keep(data, { idea: 'sleek' }, run), '');
  assert.equal(design.keep(data, TEA, {}), '');
  assert.equal(data.designIdea.idea, TEA.idea);
  assert.equal(design.keep({}, { idea: 'চায়ের কাগজের লেবেল আর সিলের লেখা' }, {}), '');
  assert.equal(design.keep(data, undefined, {}), '');
  assert.equal(data.designIdea.idea, TEA.idea);
});

test('the files are held against the idea and the look every generator makes', () => {
  const idea = { ...TEA };
  const plain = '<style>body{background:linear-gradient(135deg,#667eea,#764ba2)}h1{background-clip:text}</style><div class="i">🚀</div><span>⚡</span> <i>🔥</i>';
  assert.deepEqual(design.pageMarks(idea, [{ text: plain }]), ["none of the idea's colours (#f6f1e4, #22201b, #a3341f) is used", 'an indigo or violet gradient', 'a headline filled with a gradient', '3 emoji used as icons']);
  assert.deepEqual(design.pageMarks(idea, [{ text: '<style>body{background:#F6F1E4;color:#22201b}</style><p>Good tea 🍵</p>' }]), []);
  assert.deepEqual(design.pageMarks(idea, [{ text: 'body{background:oklch(95% .02 90)}' }]), []);
});

test('a judged part of the look is remembered, anything vague is not', () => {
  assert.equal(design.tasteIn('blue color valo lage nai'), 'blue color valo lage nai');
  assert.equal(design.tasteIn('Thanks. The icons look cheap.'), 'The icons look cheap.');
  for (const no of ['valo lage nai', 'eta ki blue color valo lage?', 'login kharap hoyeche', 'change the button text', 'ok', 'text file ta kharap hoyeche', 'the background job looks bad in the log', 'amar design er kaj valo na', 'the font does not load']) assert.equal(design.tasteIn(no), null, no);
});

test('the taste of one project reaches its next look and no other project', () => {
  const data = { projectDir: path.resolve('one'), designIdea: null };
  assert.equal(design.learnTaste(data, 'blue color valo lage nai'), null, 'no look was made yet');
  data.designIdea = { idea: 'x' };
  assert.equal(design.learnTaste(data, 'blue color valo lage nai'), 'blue color valo lage nai');
  assert.deepEqual(design.tasteOf(data.projectDir), ['blue color valo lage nai']);
  assert.deepEqual(design.tasteOf(path.resolve('two')), []);
  assert.match(design.brief({ projectDir: data.projectDir }, 'make a website'), /blue color valo lage nai/);
  assert.doesNotMatch(design.brief({ projectDir: data.projectDir }, 'make a website', { taste: false }), /blue color/);
});

test('an idea stands for later screens until the user wants another look', () => {
  const data = { projectDir: path.resolve('three') };
  design.keep(data, TEA, {});
  assert.match(design.brief(data, 'add a contact page'), /Keep every new part in it:[\s\S]*paper tea label/);
  assert.match(design.brief(data, 'redesign the site'), /Decide what the look is about[\s\S]*wants to leave:[\s\S]*paper tea label/);
});

// ---------- the whole agent with a scripted model ----------
const { AgentSession } = require('../src/main/agent');
const chunk = (delta, end = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: end }] })}\n\n`;
const END = `data: ${JSON.stringify({ id: 'x', choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\ndata: [DONE]\n\n`;
let calls = 0;
const use = (name, input) => chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `c${++calls}`, type: 'function', function: { name, arguments: JSON.stringify(input) } }] }) + chunk({}, 'tool_calls') + END;
const say = (text) => chunk({ role: 'assistant', content: text }) + chunk({}, 'stop') + END;

async function play(t, request, steps, need = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-idea-')), asked = [];
  let i = 0;
  const server = http.createServer((req, res) => {
    const body = [];
    req.on('data', (c) => body.push(c)).on('end', () => {
      if (!req.url.endsWith('/chat/completions')) { res.writeHead(404); return res.end(); }
      const sent = JSON.parse(Buffer.concat(body).toString());
      asked.push(sent);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(sent.tools?.length ? steps[Math.min(i++, steps.length - 1)] : say(need && /what a user really needs/.test(JSON.stringify(sent.messages)) ? need : '{"done":true,"remaining":[]}'));
    });
  });
  await new Promise((ready) => { server.listen(0, '127.0.0.1', () => ready(undefined)); });
  const settings = { effort: 'medium', mode: 'yolo', shellCheckpoints: false, lessons: false, skillSearch: false, uiCheck: false, mcpServers: {}, learnedContext: {},
    customProviders: [{ id: 'cp', label: 'P', baseURL: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/v1`, models: [] }] };
  const data = { id: 's', title: 't', projectDir: dir, mode: 'yolo', messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {},
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const session = new AgentSession(data, { save() {}, getSettings: () => settings, getApiKey: () => '', getGeminiKey: () => '', getProviderKey: () => 'none', getModelStats: () => ({}), recordModelOutcome() {},
    send: (_id, type, e) => { if (type === 'question' || type === 'permission') setImmediate(() => session.respond(e.reqId, 'deny', '')); } });
  t.after(() => { session.stop(); session.procs?.stopAll(); server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  await session.send(request, { model: 'cp:m', effort: 'medium', mode: 'yolo' });
  return { asked, data, dir, text: JSON.stringify(data.messages) };
}
const page = use('write_file', { path: 'index.html', content: '<!doctype html><title>Tea</title><h1>Tea</h1>' });

test('the agent is asked for the idea with the request, and it is kept', { timeout: 60_000 }, async (t) => {
  const plan = use('todo_write', { todos: [{ content: 'Write the page', status: 'in_progress' }, { content: 'Open and check it', status: 'pending' }], design: TEA });
  const { asked, data, text, dir } = await play(t, 'make a website for my tea shop', [plan, page, say('The page is written.')], '{"new": true, "thing": "a site for a tea shop", "purpose": "a customer on a phone", "search": "", "must": ["opening hours"]}');
  assert.match(JSON.stringify(asked[1].messages), /DROPs design\] Decide what the look is about/);
  assert.match(JSON.stringify(asked[1].messages), /what this user needs[\s\S]*customer on a phone[\s\S]*opening hours/, 'and what the user needs goes with it');
  assert.ok(asked[1].tools.find((x) => x.function.name === 'todo_write').function.parameters.properties.design, 'the field for it is offered');
  assert.equal(data.designIdea.idea, TEA.idea);
  assert.doesNotMatch(text, /nothing says what its look is about/);
  assert.ok(fs.existsSync(path.join(dir, 'index.html')));
});

test('a page written without an idea is kept, and the idea is asked for once', { timeout: 60_000 }, async (t) => {
  const { text, dir } = await play(t, 'make a website for my tea shop', [page, use('write_file', { path: 'menu.html', content: '<!doctype html><title>Menu</title><h1>Menu</h1>' }), say('Written.')]);
  assert.ok(fs.existsSync(path.join(dir, 'index.html')) && fs.existsSync(path.join(dir, 'menu.html')));
  assert.equal(text.split('nothing says what its look is about').length - 1, 1);
});

test('other work hears nothing about design', { timeout: 60_000 }, async (t) => {
  const { asked } = await play(t, 'Write add.js with a function that adds two numbers.', [use('write_file', { path: 'add.js', content: 'module.exports = (a, b) => a + b;\n' }), say('Written.')]);
  assert.doesNotMatch(JSON.stringify(asked.map((a) => a.messages)), /DROPs design/);
  assert.equal(asked[0].tools.find((x) => x.function.name === 'todo_write').function.parameters.properties.design, undefined);
});


test('a long piece of pasted data does not hold the request up', () => {
  const started = Date.now();
  assert.equal(design.isLookWork(`make a website for my tea shop ${'a'.repeat(200000)}`), true);
  assert.ok(Date.now() - started < 1000);
});
