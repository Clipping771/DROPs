// Light mode: a plain code task goes to the model with a short instruction, few tools and no reminders. Off unless switched on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const providers = require('../src/main/providers');
const { AgentSession } = require('../src/main/agent');

const TASK = 'write src/add.js with add(a, b) for numbers; every input that is no number must throw, whatever it is';
const say = (text) => [{ type: 'text', text }];
const use = (name, input) => [{ type: 'tool_use', id: `u${Math.random()}`, name, input }];
const WORK = [
  use('todo_write', { todos: [{ content: 'write add', status: 'in_progress' }] }),
  use('write_file', { path: 'src/add.js', content: "exports.add = (a, b) => { if (typeof a !== 'number' || typeof b !== 'number') throw new TypeError('number'); return a + b; };\n" }),
  use('write_file', { path: 'test/add.test.js', content: "const { add } = require('../src/add');\nrequire('node:test')('adds', () => require('node:assert').equal(add(1, 2), 3));\n" }),
  use('shell', { command: 'node --test' }),
  say('Done: add is written and its test passes.'),
];

/** Plays scripted answers; returns every request the model got and what DROPs sent back to it. */
async function play(t, { settings = {}, requests = [TASK], steps = WORK, files = {}, mode = 'yolo', images = [], data: extra = {}, mcp } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-light-')), real = providers.callModel, asked = [];
  for (const [f, text] of Object.entries({ 'package.json': '{"name":"x","scripts":{"test":"node --test"}}', ...files })) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  let i = 0;
  providers.callModel = async (o) => {
    asked.push({ system: String(o.system || ''), stable: String(o.stableSystem || ''), tools: (o.tools || []).map((d) => d.name), ledger: o.executionLedger });
    const content = steps[Math.min(i++, steps.length - 1)];
    return { content, model: 'fake', stop_reason: content[0].type === 'text' ? 'end_turn' : 'tool_use', usage: {} };
  };
  const data = { id: `light-${Math.random()}`, title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 }, ...extra };
  const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({ completionAudit: false, crossModelGate: false, designReview: false, evidenceCheck: false, qaAgent: false, pagePictures: false, uiCheck: false, ...settings }), getApiKey: () => 'x', getGeminiKey: () => null, ...(mcp ? { mcp } : {}) });
  t.after(() => { providers.callModel = real; agent.dispose(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  for (const text of requests) await agent.send(text, { model: 'cp_x:some-model:30b', effort: 'low', mode }, images);
  const back = data.messages.filter((m) => m.role === 'user' && Array.isArray(m.content)).flatMap((m) => m.content).filter((b) => b.type === 'text' && /^\[DROPs/.test(b.text)).map((b) => b.text);
  return { asked, back, dir, data, first: asked[0] };
}
const LIGHT = ['edit_file', 'list_dir', 'read_file', 'search_tools', 'shell', 'write_file'];
const isLight = (r) => !r.tools.includes('todo_write') && !/# Operating procedure/.test(r.system) && !r.ledger;

test('light mode is off unless it is switched on: the request stays as it was', { timeout: 60_000 }, async (t) => {
  const none = await play(t), off = await play(t, { settings: { lightMode: false } });
  for (const r of [none, off]) {
    assert.ok(r.first.tools.includes('todo_write') && r.first.ledger && /# Operating procedure/.test(r.first.system));
    assert.ok(r.back.some((x) => /last check/.test(x)), 'the last check runs as before');
  }
  assert.deepEqual(none.asked.map((r) => r.tools), off.asked.map((r) => r.tools));
  assert.equal(require('../src/main/store').DEFAULTS?.lightMode ?? false, false);
});

test('light mode: a plain code task gets a short instruction, six tools and no reminders, and the work is done', { timeout: 60_000 }, async (t) => {
  const r = await play(t, { settings: { lightMode: true }, steps: WORK.slice(1) });
  assert.deepEqual([...r.first.tools].sort(), LIGHT);
  for (const q of r.asked) assert.ok(isLight(q));
  assert.ok(r.first.system.length < 4000, `${r.first.system.length} letters`);
  assert.deepEqual(r.back, []);
  assert.equal(r.asked.length, 4, 'no request more than the work needs');
  assert.ok(fs.existsSync(path.join(r.dir, 'src/add.js')));
});

test('light mode keeps the rules of the project and of the user, and the language', { timeout: 60_000 }, async (t) => {
  const r = await play(t, { settings: { lightMode: true, customInstructions: 'Never use semicolons.' }, files: { 'DROPs.md': 'Money is always in cents.' }, requests: ['src/add.js file ta te ekta add function likho, jeno dui ta number jog kore'], steps: [use('write_file', { path: 'src/add.js', content: 'exports.add = (a, b) => a + b\n' }), say('The function add is written in the file and it returns the sum of the two numbers that you give to it.'), say('Kaj shesh. add function ta likhechi.')] });
  assert.ok(isLight(r.first));
  assert.match(r.first.system, /Never use semicolons\./);
  assert.match(r.first.system, /Money is always in cents\./);
  assert.match(r.first.system, /# Language/);
  assert.ok(r.data.messages.some((m) => JSON.stringify(m.content).includes('The user wrote Banglish')), 'asked for the same answer in Banglish');
});

test('light mode leaves everything that needs more than files and commands to the full mode', { timeout: 120_000 }, async (t) => {
  const on = { lightMode: true }, steps = [say('Here is the answer.')], png = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } };
  const mcp = { servers: new Map([['blender', {}]]), toolDefs: () => [], resourceServers: () => [] };
  const cases = {
    page: { requests: ['make a landing page for a tea shop'] }, address: { requests: ['add what https://example.com/api says to src/a.js'] },
    browser: { requests: ['open the app in the browser and fix the login function'] }, picture: { images: [png] },
    plan: { mode: 'plan' }, review: { mode: 'review' }, webProject: { files: { 'index.html': '<!doctype html><title>x</title>' } },
    react: { files: { 'package.json': '{"dependencies":{"react":"19.0.0"}}' } }, server: { mcp, requests: ['use blender to write the parts to parts.json'] },
    question: { requests: ['only explain what src/a.js does, do not change anything'] },
  };
  for (const [name, c] of Object.entries(cases)) {
    const r = await play(t, { settings: on, steps, ...c });
    // A page also has small helper requests without tools: only the instruction tells the modes apart.
    assert.ok(r.asked.some((q) => /# Operating procedure/.test(q.system)) && !r.asked.some((q) => /found and loaded with `search_tools`\. No destructive/.test(q.system)), name);
  }
});

test('light mode: "continue" goes on in the same way, and a page asked for next gets the full mode', { timeout: 60_000 }, async (t) => {
  const r = await play(t, { settings: { lightMode: true }, requests: [TASK, 'continue', 'now make a beautiful landing page for it'], steps: [say('Ready so far.')] });
  assert.equal(r.asked.length >= 3, true);
  assert.ok(isLight(r.asked[0]) && isLight(r.asked[1]));
  assert.ok(!isLight(r.asked.at(-1)));
});

test('light mode can be switched on by the user: stored, known to DROPs and on the settings page', () => {
  assert.match(fs.readFileSync(path.join(__dirname, '../src/main/store.js'), 'utf8'), /\n {2}lightMode: false,/);
  assert.match(fs.readFileSync(path.join(__dirname, '../src/main/own-settings.js'), 'utf8'), /\n {2}lightMode: \{/);
  const page = fs.readFileSync(path.join(__dirname, '../src/renderer/settings-ui.js'), 'utf8');
  assert.match(page, /flip\('setLightMode'/); assert.match(page, /tog\('#setLightMode', s\.lightMode === true\)/); assert.match(page, /lightMode: T\.light\.classList\.contains\('on'\)/);
});
