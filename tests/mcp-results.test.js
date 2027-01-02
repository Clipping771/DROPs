// What DROPs makes of the answer of an MCP server: pictures, hidden failures and the server's own notes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const { McpManager } = require('../src/main/mcp');
const H = require('../src/main/harness-discipline');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function connected(answers, instructions) {
  const server = new Server({ name: 'paint', version: '1' }, { capabilities: { tools: {} }, instructions });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: Object.keys(answers).map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })) }));
  server.setRequestHandler(CallToolRequestSchema, async (r) => answers[r.params.name]);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const mcp = new McpManager();
  await mcp.connect('paint', { command: 'x', trust: true }, false, a);
  assert.equal(mcp.servers.get('paint').status, 'connected', mcp.servers.get('paint').error || '');
  return mcp;
}

function session(mcp) {
  const { AgentSession } = require('../src/main/agent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-t-mcp-'));
  const events = [];
  const s = new AgentSession({ id: 'mcp-results', projectDir: dir, messages: [], turns: [], toolMeta: {}, mode: 'yolo', effort: 'low', usage: {} },
    { save: () => {}, send: (_id, type, e) => events.push({ type, ...e }), mcp, getSettings: () => ({}), getApiKey: () => 'k', getGeminiKey: () => null });
  const run = { guard: { record() {} } };
  const call = (tool) => s.runMcp({ id: 'c' + events.length, name: 'mcp__paint__' + tool, input: {} }, {}, { signal: new AbortController().signal }, run, (m) => ({ type: 'tool_result', is_error: true, content: m }));
  return { call, run, events, data: s.data, session: s, end: async () => { s.dispose(); await mcp.closeAll(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

const text = (t) => ({ content: [{ type: 'text', text: t }] });

test('a picture a server sends reaches the model and the chat', async () => {
  const t = session(await connected({ look: { content: [{ type: 'image', mimeType: 'image/png', data: PNG }, { type: 'text', text: 'front view' }] }, draw: text('drawn') }));
  try {
    await t.call('draw');
    assert.deepEqual([...t.run.mcpDirty], ['paint']);
    const r = await t.call('look');
    assert.equal(r._images.length, 1);
    assert.deepEqual(r._images[0].source, { type: 'base64', media_type: 'image/png', data: PNG });
    assert.equal(r._images[0]._toolImage, true, 'old ones can be dropped from the history');
    assert.equal(t.events.filter((e) => e.type === 'tool-end').at(-1).images[0].source.data, PNG);
    assert.equal(t.run.mcpDirty.size, 0, 'the model has seen its work');
  } finally { await t.end(); }
});

test('Full auto does not use a server the user has not allowed, and says how to allow it', async () => {
  const mcp = await connected({ draw: text('drawn') });
  mcp.servers.get('paint').config.trust = false;
  const t = session(mcp);
  try {
    const r = await t.call('draw');
    assert.equal(r.is_error, true);
    assert.match(r.content, /"paint" is not allowed yet\. Nothing ran\..*open Plugins, press "Asks first" beside paint, then "Let it"/);
  } finally { await t.end(); }
});

test('a risky tool of an allowed server runs in Full auto; other modes ask, and a scheduled run leaves it alone', async () => {
  const mcp = await connected({ wipe: text('wiped') });
  const { server, tool } = mcp.find('mcp__paint__wipe');
  tool.annotations = { destructiveHint: true };
  let ran = 0; const real = mcp.call.bind(mcp); mcp.call = (...a) => { ran++; return real(...a); };
  const t = session(mcp);
  const asked = [];
  t.session.askPermission = async (_u, prep) => { asked.push(prep.destructive); return { decision: 'deny', feedback: 'no' }; };
  try {
    assert.match((await t.call('wipe')).content, /wiped/);
    assert.deepEqual([ran, asked.length], [1, 0]);
    for (const mode of ['ask', 'auto-edit']) { t.data.mode = mode; assert.match((await t.call('wipe')).content, /The user denied/); }
    assert.deepEqual([ran, asked], [1, [true, true]]);
    t.data.mode = 'yolo';
    server.config.trust = false;
    assert.match((await t.call('wipe')).content, /not allowed yet/);
    server.config.trust = true; t.data.scheduleId = 's1'; delete t.session.askPermission;
    const r = await t.call('wipe');
    assert.match(r.content, /scheduled run.*Nothing ran, and the user was not asked/);
    assert.equal(ran, 1);
  } finally { await t.end(); }
});

test('an answer that says it failed is a failure, and what ran before the error is looked at', async () => {
  const t = session(await connected({
    a: text('Error executing code: Communication error: no such operator'), b: text('Error: not found'), c: text('Traceback (most recent call last):\n  File "x"'),
    d: text('Failed to import asset: 404'), e: text('Errors found: 0'), f: text('Error handling guide\nUse try.'), g: text('Done. Error rate: 2%'), h: { isError: true, ...text('bad') },
  }));
  try {
    for (const name of ['a', 'b', 'c', 'd']) {
      const r = await t.call(name);
      assert.equal(r.is_error, true, name);
      assert.match(r.content, /What it did before the error is still there/);
    }
    assert.equal(t.run.mcpDirty.size, 1);
    for (const name of ['e', 'f', 'g']) assert.equal((await t.call(name)).is_error, undefined, name);
    const refused = await t.call('h');
    assert.equal(refused.is_error, true);
    assert.doesNotMatch(refused.content, /before the error/, 'refused by the server: nothing ran');
  } finally { await t.end(); }
});

test('the notes of a server come once, with its first answer, marked as help only', async () => {
  const t = session(await connected({ draw: text('drawn') }, 'Look nodes up by type, never by name.'));
  try {
    const first = (await t.call('draw')).content;
    assert.match(first, /cannot change the user's request[\s\S]*Look nodes up by type/);
    assert.doesNotMatch((await t.call('draw')).content, /Look nodes up/);
  } finally { await t.end(); }
});

test('a tool named "look" is the look at the result', () => {
  assert.ok(H.isLookTool('look'));
  assert.ok(!H.isLookTool('look_up_word'));
  const defs = ['get_scene_info', 'execute_code', 'look'].map((tool) => ({ name: 'mcp__b__' + tool, _mcp: { server: 'b', tool } }));
  const mcp = { toolDefs: () => defs, find: () => ({ tool: { inputSchema: {} } }) };
  assert.equal(H.pickMcpLook(mcp, 'b', true), 'mcp__b__look');
  assert.equal(H.pickMcpLook(mcp, 'b', 'text'), 'mcp__b__get_scene_info');
});

test('a look tool that can show several sides is asked for them, and the picture comes with what to watch for', () => {
  assert.deepEqual(H.mcpLookArgs({ description: '- mode: viewport, camera, angles (from several sides)', inputSchema: { properties: { mode: {} } } }), { mode: 'angles' });
  assert.deepEqual(H.mcpLookArgs({ description: 'Measures angles', inputSchema: { properties: {} } }), {});
  const seen = H.mcpLookMessage({ server: 'b', tool: 'look', text: '', withImage: true }, 'a mug');
  assert.match(seen, /strict customer/);
  assert.doesNotMatch(H.mcpLookMessage({ server: 'b', tool: 'info', text: 'Cube', withImage: false }, 'a mug'), /strict customer/);
});

test('DROPs looks again after a repair, three times at most', async () => {
  const { mcpLookFindings } = require('../src/main/agent-completion');
  let calls = 0;
  const defs = [{ name: 'mcp__b__look', _mcp: { server: 'b', tool: 'look' } }];
  const mcp = { toolDefs: () => defs, find: () => ({ server: { config: { trust: true } }, tool: { name: 'look', inputSchema: {} } }), call: async () => { calls++; return { text: 'x', images: [{ type: 'image', media_type: 'image/png', data: PNG }] }; } };
  const t = { s: {}, run: {}, opts: { model: 'claude-opus-5-5' }, signal: new AbortController().signal };
  const agent = { deps: { mcp }, data: { mode: 'yolo', messages: [] }, emit() {} };
  for (let i = 0; i < 5; i++) {
    t.run.mcpDirty = new Set(['b']);
    await mcpLookFindings(agent, t, [], []);
    await mcpLookFindings(agent, t, [], []);
  }
  assert.equal(calls, 3, 'not again without a change, and not for ever');
});

test('searching with the words of two tools finds both', async () => {
  const { EARLY_TOOL_HANDLERS } = require('../src/main/agent-tool-dispatch');
  const defs = ['get_scene_info', 'execute_blender_code', 'generate_image'].map((n) => ({ name: 'mcp__blender__' + n, description: n }));
  const run = { guard: { record() {} } };
  const find = async (query) => (await EARLY_TOOL_HANDLERS.search_tools({ emit() {}, deps: { mcp: { toolDefs: () => defs } } }, { u: { id: 'q', name: 'search_tools', input: { query } }, meta: {}, run, fail: assert.fail })).content;
  assert.match(await find('blender execute code scene info'), /execute_blender_code/);
  assert.match(await find('blender execute code scene info'), /get_scene_info/);
  assert.match(await find('quarterly tax report'), /No built-in/);
});

test('a server that ends during a call comes back with the next one, every time, and keeps its tools listed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-t-die-'));
  const file = path.join(dir, 'server.js');
  const from = (m) => JSON.stringify(require.resolve(`@modelcontextprotocol/sdk/${m}`));
  fs.writeFileSync(file, `const { Server } = require(${from('server/index.js')}), { StdioServerTransport } = require(${from('server/stdio.js')}), t = require(${from('types.js')});
    const s = new Server({ name: 'd', version: '1' }, { capabilities: { tools: {} } });
    s.setRequestHandler(t.ListToolsRequestSchema, async () => ({ tools: ['die', 'ok'].map((name) => ({ name, inputSchema: { type: 'object', properties: {} } })) }));
    s.setRequestHandler(t.CallToolRequestSchema, async (r) => { if (r.params.name === 'die' || require('fs').existsSync(${JSON.stringify(path.join(dir, 'stop'))})) process.exit(1); return { content: [{ type: 'text', text: 'fine' }] }; });
    if (require('fs').existsSync(${JSON.stringify(path.join(dir, 'gone'))})) process.exit(1); s.connect(new StdioServerTransport());`);
  const mcp = new McpManager();
  try {
    await mcp.sync({ d: { command: process.execPath, args: [file], trust: true } });
    for (let i = 0; i < 5; i++) {
      await assert.rejects(mcp.call('mcp__d__die', {}), /ended during this call; part of the work may be done/);
      assert.equal(mcp.toolDefs().length, 2, 'the model still sees them');
      assert.equal((await mcp.call('mcp__d__ok', {})).text, 'fine', `after end ${i + 1}`);
    }
    fs.writeFileSync(path.join(dir, 'gone'), '');
    await assert.rejects(mcp.call('mcp__d__die', {}), /ended during this call/);
    await assert.rejects(mcp.call('mcp__d__ok', {}), /could not be made again[\s\S]*Nothing ran/);
    await mcp.disconnect('d');
    assert.equal(mcp.toolDefs().length, 0, 'switched off by the user: gone');
  } finally { await mcp.closeAll(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

/** An 8-bit RGB picture made of rows from `at(x, y)`. */
function png(w, h, at) {
  const zlib = require('node:zlib');
  const raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) at(x, y).forEach((v, i) => { raw[y * (w * 3 + 1) + 1 + x * 3 + i] = v; });
  const chunk = (kind, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(kind, 4, 'latin1'); data.copy(b, 8); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('an empty, black or burnt-out picture the agent saved is found by its numbers; a good one and a texture are not blamed', async () => {
  const { mcpLookFindings } = require('../src/main/agent-completion');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-t-pic-'));
  try {
    const shape = (x, y) => (Math.hypot(x - 60, y - 45) < 30 ? [180, 60, 40 + y] : [90, 100, 110]);
    const put = (name, at) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), png(120, 90, at)); };
    put('empty.png', () => [180, 180, 180]); put('black.png', (x) => [x % 9, 2, 3]); put('good.png', shape);
    put('wood_normal.png', () => [128, 128, 255]); put('textures/oak.png', () => [90, 60, 30]);
    const by = Object.fromEntries(H.savedPictures(dir, 0).map((p) => [p.file, p.trouble]));
    assert.deepEqual(Object.keys(by).sort(), ['black.png', 'empty.png', 'good.png']);
    assert.match(by['empty.png'], /one flat colour/);
    assert.match(by['black.png'], /almost black/);
    assert.equal(by['good.png'], '');
    assert.deepEqual(H.savedPictures(dir, Date.now() + 60000), [], 'pictures from before the run are not its work');

    fs.rmSync(path.join(dir, 'black.png'));
    const t = { s: {}, run: { startedAt: 1, mcpWorked: true }, opts: { model: 'claude-opus-5-5' }, signal: new AbortController().signal };
    const agent = { deps: {}, data: { mode: 'yolo', messages: [], projectDir: dir }, emit() {} };
    const look = async () => { const findings = [], images = []; await mcpLookFindings(agent, t, findings, images); return { findings, images }; };
    const first = await look();
    assert.match(first.findings[0], /empty\.png: .*repair the scene and save it again/);
    assert.equal(first.images.length, 1, 'the bad one is shown');
    assert.equal((await look()).findings.length, 0, 'the same picture is not reported twice');
    put('empty.png', shape);
    fs.utimesSync(path.join(dir, 'empty.png'), new Date(), new Date(Date.now() + 5000));
    assert.doesNotMatch((await look()).findings[0], /flat colour/, 'the repaired one is shown, not blamed');
    t.run = { startedAt: 1 };
    assert.equal((await look()).findings.length, 0, 'no work through a server: not looked at');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a model that does not look is shown the scene after two changes, and gets the craft notes once', async () => {
  const picture = { content: [{ type: 'image', mimeType: 'image/png', data: PNG }] };
  const mcp = await connected({ look: picture, execute_blender_code: text('Code executed successfully'), get_scene_info: text('1 mesh') });
  const t = session(mcp);
  const { AgentSession } = require('../src/main/agent');
  assert.ok(AgentSession.prototype.showMcpScene);
  try {
    t.data.model = 'claude-opus-5-5';
    const first = await t.call('execute_blender_code');
    assert.match(first.content, /how to get a finished look/);
    assert.equal(first._images, undefined);
    const second = await t.call('execute_blender_code');
    assert.doesNotMatch(second.content, /finished look/);
    assert.match(second.content, /DROPs shows you the scene/);
    assert.equal(second._images.length, 1);
    await t.call('execute_blender_code');
    await t.call('look');
    assert.equal((await t.call('execute_blender_code'))._images, undefined, 'the model looked itself: counting starts anew');
    assert.equal((await t.call('get_scene_info'))._images, undefined, 'reading is no change');
    t.data.model = 'ollama:tiny';
    await t.call('execute_blender_code');
    assert.equal((await t.call('execute_blender_code'))._images, undefined, 'a model that cannot see gets no picture');
  } finally { await t.end(); }
});

test('a closed program behind the server is named; other servers get no 3D notes', async () => {
  const craft = require('../src/main/craft-3d');
  assert.equal(craft.notesFor('tracker', [{ name: 'get_ticket' }]), '');
  assert.match(craft.notesFor('my3d', [{ name: 'execute_blender_code' }]), /cross-sections/);
  assert.match(craft.gone('Error executing code: Not connected to Blender'), /open the last saved file/);
  assert.equal(craft.gone('Error executing code: no such operator'), '');
  const run = {};
  craft.blind(run, 'b', { changed: true });
  craft.took(run, 'b', 20000);
  const due = [1, 2, 3, 4, 5].map(() => craft.blind(run, 'b', { changed: true }));
  assert.deepEqual(due, [false, false, false, false, true], 'a slow picture is taken less often');
});

test('work in a second, hidden copy of a connected 3D program is named, once', () => {
  const { hiddenCopy } = require('../src/main/craft-3d');
  const servers = new Map([['blender', { status: 'connected', tools: [{ name: 'execute_blender_code' }] }]]);
  const use = [{ name: 'shell', input: { command: '& "C:\\Program Files\\Blender\\blender.exe" --background --python build.py' } }];
  const run = { mcpWorked: true };
  assert.equal(hiddenCopy({}, use, servers), '', 'nothing done through the server yet');
  assert.equal(hiddenCopy(run, use, new Map()), '', 'no server: the shell is the only way');
  assert.equal(hiddenCopy(run, [{ name: 'shell', input: { command: 'dir blender' } }], servers), '');
  assert.match(hiddenCopy(run, use, servers), /hidden blender.*connected as "blender"/);
  assert.equal(hiddenCopy(run, use, servers), '');
});

test('a Blender script written as a file while the open Blender is connected is sent to its own tools, once', () => {
  const { scriptBeside } = require('../src/main/craft-3d');
  const tool = { name: 'execute_blender_code', description: 'Run code in Blender', inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } };
  const servers = new Map([['blender', { status: 'connected', tools: [tool] }]]), off = new Map([['blender', { status: 'error', tools: [] }]]);
  const write = [{ name: 'write_file', input: { path: 'table.py', content: 'import bpy\nbpy.ops.mesh.primitive_cube_add()\n' } }];
  const ask = 'blender e ekta table banao', run = {};
  assert.equal(scriptBeside({}, write, new Map(), ask), '', 'no Blender here: a script is the only way');
  assert.match(scriptBeside({}, write, off, ask), /not connected now.*open Blender/s);
  assert.equal(scriptBeside({}, write, servers, 'write a Blender add-on that makes tables'), '', 'the user wants the file');
  assert.equal(scriptBeside({}, [{ name: 'write_file', input: { path: 'app.py', content: 'print(1)' } }], servers, ask), '');
  assert.match(scriptBeside({}, [{ name: 'shell', input: { command: 'python -c "import bpy; print(1)"' } }], servers, ask), /execute_blender_code/);
  assert.match(scriptBeside(run, write, servers, ask), /builds nothing in the open Blender.*execute_blender_code/s);
  assert.equal(scriptBeside(run, write, servers, ask), '');
});

test('running a repaired script again through a server is no loop; the same failure without a repair still is', () => {
  const { LoopGuard } = require('../src/main/guards');
  const name = 'mcp__blender__execute_blender_code', input = { code: 'run(build.py)' };
  const fail = (g, text) => { g.check(name, input); g.record(name, input, false, text); };
  const edit = (g, n) => g.record('edit_file', { path: 'build.py', old_string: `a${n}`, new_string: `b${n}` }, true, 'ok');
  const g = new LoopGuard();
  fail(g, 'TypeError: item.attr'); edit(g, 1);
  fail(g, 'Connection to Blender lost'); g.record('shell', { command: 'dir' }, true, '');
  fail(g, 'Connection to Blender lost');
  assert.equal(g.exactStopReason(), null, 'two different faults, one of them seen twice');
  fail(g, 'Connection to Blender lost');
  assert.match(g.exactStopReason(), /failed 3 times/);
  const same = new LoopGuard();
  for (let i = 0; i < 3; i++) { fail(same, 'TypeError: item.attr'); edit(same, i); }
  assert.match(same.exactStopReason(), /failed 3 times/, 'edits that change nothing in the failure are no progress');
});

test('a scene that looks the same is not shown again and is looked at less often; a texture tool is named', () => {
  const craft = require('../src/main/craft-3d'), run = {};
  const shot = (c) => ({ data: png(60, 40, (x) => (x > 30 ? c : [90, 90, 90])).toString('base64') });
  const change = () => craft.blind(run, 'b', { changed: true });
  change(); assert.equal(change(), true);
  assert.equal(craft.sameAsLast(run, 'b', shot([200, 0, 0])), false); craft.took(run, 'b', 10);
  change(); assert.equal(change(), true);
  assert.equal(craft.sameAsLast(run, 'b', shot([200, 0, 0])), true); craft.took(run, 'b', 10);
  assert.deepEqual([change(), change(), change(), change()], [false, false, false, true]);
  assert.equal(craft.sameAsLast(run, 'b', shot([0, 0, 200])), false); craft.took(run, 'b', 10);
  assert.deepEqual([change(), change()], [false, true], 'something new: back to the usual rhythm');
  const notes = craft.notesFor('blender', [{ name: 'search_assets' }, { name: 'import_asset' }, { name: 'generate_3d' }, { name: 'look' }]);
  assert.match(notes, /own tools: mcp__blender__search_assets, mcp__blender__import_asset\. Use/);
});

test('a material that arrives with a height map brings the word about displacement, once; a search does not', () => {
  const { heightNote } = require('../src/main/craft-3d'), run = {};
  const got = "Texture planks imported as material. Created material 'planks' with maps: Diffuse, Rough, Displacement, nor_gl.";
  assert.equal(heightNote(run, 'import_asset', "Created material 'planks' with maps: Diffuse, Rough"), '');
  assert.equal(heightNote(run, 'execute_blender_code', got), '', 'only for a call that brings something in');
  assert.match(heightNote(run, 'import_asset', got), /displacement_method = 'BUMP'/);
  assert.equal(heightNote(run, 'import_asset', got), '');
});

test('a server tool is not closed for good after wrong arguments: the corrected call gets through', () => {
  const { LoopGuard } = require('../src/main/guards');
  const name = 'mcp__blender__search_assets', g = new LoopGuard();
  const call = (input, error) => { const stop = g.check(name, input); if (!stop) g.record(name, input, !error, error || 'ok'); return stop; };
  assert.equal(call({ query: 'wood' }, "must have required property 'source'"), null);
  assert.equal(call({ query: 'metal' }, "must have required property 'source'"), null);
  assert.equal(call({ query: 'wood', source: 'p', type: 'texture' }, 'Invalid asset type: texture'), null);
  assert.equal(call({ query: 'metal', source: 'p', type: 'texture' }, 'Invalid asset type: texture'), null);
  assert.equal(call({ query: 'wood', source: 'p', type: 'textures' }), null, 'the right one is let through');
  const h = new LoopGuard();
  for (let i = 0; i < 3; i++) { h.check(name, { query: 'q' + i }); h.record(name, { query: 'q' + i }, false, 'same fault'); h.record('read_file', { path: 'a' + i }, true, ''); }
  assert.match(h.check(name, { query: 'q3' }), /failed 3 times/, 'the same fault three times: held back');
  assert.equal(h.check(name, { query: 'q4' }), null, 'then one more try');
});

test('code that would reset the open program is not run, also when it stands in a script of the project', () => {
  const { resetsProgram } = require('../src/main/craft-3d');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-t-reset-'));
  try {
    fs.writeFileSync(path.join(dir, 'build.py'), 'import bpy\nbpy.ops.wm.read_factory_settings(use_empty=True)\n');
    fs.writeFileSync(path.join(dir, 'fine.py'), 'import bpy\n# never read_factory_settings here\nbpy.data.objects.new("a", None)\n');
    assert.match(resetsProgram({ code: 'import bpy\nbpy.ops.wm.read_homefile()' }, dir), /Not run: This code.*read_homefile/);
    assert.match(resetsProgram({ code: `exec(open(r"${path.join(dir, 'build.py')}").read())` }, dir), /Not run: build\.py.*read_factory_settings/);
    assert.match(resetsProgram({ code: "import runpy; runpy.run_path('build.py')" }, dir), /build\.py/);
    assert.equal(resetsProgram({ code: "import runpy; runpy.run_path('fine.py')" }, dir), '');
    assert.equal(resetsProgram({ code: "import runpy; runpy.run_path('gone.py')" }, dir), '');
    assert.equal(resetsProgram({ query: 'read_homefile' }, dir), '', 'a search for the word is no call');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('DROPs measures the open Blender scene itself: loose parts are named with their distance, the ground is left out of the picture', async () => {
  const craft = require('../src/main/craft-3d');
  const found = { parts: 5, ground: ['Ground'], names: ['Body', 'Mirror'], size: [4.5, 1.9, 1.2], loose: [{ parts: ['Mirror'], more: 0, gap_mm: 126.4, to: 'Body', part: 'Mirror', at: [1, 0.9, 0.8], move: [0, -0.126, 0.01] }], buried: [{ part: 'Strap', share: 100, by: 'Plank' }], lod: [{ name: 'Box_LOD1', size: [1, 2, 1], full: 'Box', should: [1, 1, 1] }], flat_uv: [{ part: 'Cap', faces: 9, of: 12 }], inside_out: ['Glass'], displaced: ['Oak'], no_uv: [], no_material: [] };
  const words = craft.measured(found);
  assert.match(words, /Mirror: touches nothing else, 126\.4 mm away from Body/);
  assert.match(words, /Mirror at world \(1, 0\.9, 0\.8\) must reach \+0, -0\.126, \+0\.01 m further/, 'and which way');
  assert.match(words, /cannot be seen or flicker.*Strap \(100% covered, by Plank\)/);
  assert.match(words, /Box_LOD1 is 1 x 2 x 1 m, Box is 1 x 1 x 1 m/);
  assert.match(words, /Cap \(9 of 12 faces\)/);
  assert.match(words, /inwards: Glass/);
  assert.match(words, /'BUMP'\): Oak/);
  assert.equal(craft.measured({ parts: 3, loose: [], inside_out: [] }), '', 'nothing wrong, nothing said');
  assert.equal(craft.measured({ error: 'TypeError' }), '');
  const tool = { inputSchema: { properties: { target: { anyOf: [{ type: 'array' }, { type: 'null' }] } } } };
  assert.deepEqual(craft.aim(tool, { mode: 'angles' }, found), { mode: 'angles', target: ['Body', 'Mirror'] });
  assert.deepEqual(craft.aim(tool, { mode: 'angles' }, { ...found, ground: [] }), { mode: 'angles' });
  assert.deepEqual(craft.aim({ inputSchema: {} }, {}, found), {});
  assert.deepEqual(craft.aim({ inputSchema: { properties: { shading: {} } } }, { mode: 'angles' }, null, true), { mode: 'angles', shading: 'solid' }, 'the bare form');
  assert.deepEqual(craft.aim({ inputSchema: {} }, {}, null, true), {}, 'a tool without shading keeps its arguments');
  assert.deepEqual(craft.aim({ inputSchema: { properties: { shading: {} } } }, { mode: 'angles', shading: 'rendered' }, { dark: true }), { mode: 'angles', shading: 'solid' }, 'without a lamp or sky a picture with materials is black');
  assert.match(require('../src/main/craft-3d-check'), /out\['dark'\] = /);
  assert.ok(craft.startCube({ names: ['Cube'], size: [2, 2, 2] }) && !craft.startCube({ names: ['Cube', 'Leg'], size: [2, 2, 2] }) && !craft.startCube({ names: ['Cube'], size: [2, 1, 2] }) && !craft.startCube(null), 'the cube every new scene has needs no picture');
  const calls = [];
  const code = { name: 'execute_blender_code', inputSchema: { properties: { code: {} }, required: ['code'] } };
  const mcp = (tools, reply) => ({ servers: new Map([['blender', { tools }]]), call: async (name, input) => { calls.push([name, input]); return reply; } });
  const reply = { text: `[Untrusted]\nCode executed successfully: DROPS_CHECK ${JSON.stringify(found)}\n` };
  assert.equal((await craft.measure(mcp([code], reply), 'blender')).loose[0].gap_mm, 126.4);
  assert.equal(calls[0][0], 'mcp__blender__execute_blender_code');
  assert.doesNotMatch(calls[0][1].code, /\.remove\(|bpy\.ops|\.save|open\(/, 'it only reads');
  assert.equal(await craft.measure(mcp([{ name: 'look' }], reply), 'blender'), null);
  assert.equal(await craft.measure(mcp([code], { text: 'lost', isError: true }), 'blender'), null);
  assert.equal(await craft.measure(mcp([{ ...code, annotations: { destructiveHint: true } }], reply), 'blender'), null, 'a tool that always asks is left alone');
});

test('through the whole path: a script repaired between runs is not stopped, the same fault again and again is', async () => {
  const { LoopGuard } = require('../src/main/guards');
  const mcp = await connected({ execute_blender_code: text('ok'), search_assets: text('8 found'), look: { content: [{ type: 'image', mimeType: 'image/png', data: PNG }] } });
  const t = session(mcp), real = mcp.call;
  const faults = ['TypeError: cannot unpack', 'IndexError: index 300 out of range', "AttributeError: no attribute 'polygon_index'"];
  const run = async (fault) => { mcp.call = async () => ({ text: `Error executing code: ${fault}`, isError: true, images: [] }); await t.call('execute_blender_code'); };
  const edit = (n) => t.run.guard.record('edit_file', { path: 'build.py', old_string: 'a' + n, new_string: 'b' + n }, true);
  try {
    t.run.guard = new LoopGuard();
    for (const [n, fault] of faults.entries()) { await run(fault); edit(n); }
    assert.equal(t.run.guard.exactStopReason(), null, 'three different faults, each repaired');
    t.run.guard = new LoopGuard();
    for (let n = 0; n < 3; n++) { await run(faults[0]); edit(n); }
    assert.match(t.run.guard.exactStopReason(), /failed 3 times/);
    mcp.call = real;
    t.data.model = 'claude-opus-5-5';
    for (let n = 0; n < 4; n++) assert.equal((await t.call('search_assets'))._images, undefined, 'searching changes nothing in the scene');
  } finally { mcp.call = real; await t.end(); }
});

test('a loop over single pixels is not sent to Blender, the fast ways are', () => {
  const { resetsProgram } = require('../src/main/craft-3d');
  const slow = (code) => /^Not run: This code reads or writes picture pixels/.test(resetsProgram({ code: 'import bpy\nimg = bpy.data.images["a"]\n' + code }));
  assert.ok(slow('px = img.pixels\nn = sum(1 for i in range(0, len(px), 4) if px[i] > 0.01)'));
  assert.ok(slow('for i in range(10):\n    if i:\n        img.pixels[i * 4] = 1.0'));
  assert.ok(slow('for y in range(h):\n    for x in range(w):\n        r = img.pixels[(y * w + x) * 4]'));
  assert.ok(!slow('px = list(img.pixels)\nn = sum(1 for i in range(0, len(px), 4) if px[i] > 0.01)'));
  assert.ok(!slow('px = img.pixels[:]\nfor i in range(9):\n    print(px[i])'));
  assert.ok(!slow('px = img.pixels\nfor k in range(3):\n    pass\nc = 8\nprint(px[c], px[0], px[c:c+4])'));
  assert.ok(!slow('a = np.empty(len(img.pixels), dtype=np.float32)\nimg.pixels.foreach_get(a)\nfor i in range(4):\n    print(a[i])'));
});

test('after a call that ran out of time the model hears that the program is busy, and to wait', async () => {
  const { busy, measured } = require('../src/main/craft-3d');
  const { formatActionableToolError } = require('../src/main/guards');
  const m = 'MCP call failed: MCP error -32001: Request timed out';
  assert.equal(busy('files', m), '', 'only for a program that is driven');
  assert.equal(busy('blender', 'no such tool'), '');
  const said = formatActionableToolError('mcp__blender__execute_blender_code', {}, m + busy('blender', m));
  assert.match(said, /still working on that script/);
  assert.doesNotMatch(said, /start_process/);
  assert.match(measured({ parts: 5, size: [1, 1, 1], unsaved: true }), /nothing of this is saved/);
});

test('the building tools are in the program before the first code, once, and come back after a restart; small faults wait for the end', async () => {
  const craft = require('../src/main/craft-3d');
  const sent = [], tool = { name: 'execute_blender_code', inputSchema: { type: 'object', properties: { code: { type: 'string' } } } };
  const mcp = { servers: new Map([['blender', { tools: [tool] }], ['notes', { tools: [{ name: 'execute_code', inputSchema: tool.inputSchema }] }]]), call: async (name, input) => { sent.push(input.code); return { text: 'DROPS_KIT ready' }; } };
  const run = {}, name = 'mcp__blender__execute_blender_code';
  assert.equal(await craft.giveKit(run, mcp, 'blender', name), true);
  assert.equal(await craft.giveKit(run, mcp, 'blender', name), false);
  assert.equal(await craft.giveKit(run, mcp, 'notes', 'mcp__notes__execute_code'), false, 'only for Blender');
  assert.equal(sent.filter((c) => /types\.ModuleType\('drops_kit'\)/.test(c)).length, 1, 'set up once, however many calls carried it');
  // The kit travels packed and in parts (a call carries 64 KB at most): what arrives is what counts.
  const arrived = require('node:zlib').inflateSync(Buffer.from(sent.map((c) => /'([A-Za-z0-9+/=]{1000,})'/.exec(c)[1]).join(''), 'base64')).toString('utf8');
  assert.match(arrived, /def loft\(/);
  assert.equal(craft.noKit("ModuleNotFoundError: No module named 'drops_kit'"), true);
  assert.equal(await craft.giveKit(run, mcp, 'blender', name, undefined, true), true);
  for (const [, f] of craft.KIT.matchAll(/kit\.(\w+)\(/g)) assert.ok(arrived.includes(`def ${f}(`), `kit.${f} exists`);
  assert.match(craft.notesFor('blender', [tool]), /import drops_kit as kit/);
  assert.doesNotMatch(craft.notesFor('blender', []), /drops_kit/, 'no code tool, no kit');
  const m = { parts: 5, size: [1, 1, 1], flat_uv: [{ part: 'Cap', faces: 9, of: 12 }], lod: [{ name: 'A_LOD1', size: [1, 2, 1], full: 'A', should: [1, 1, 1] }] };
  assert.doesNotMatch(craft.measured(m, false), /Cap|A_LOD1/);
  assert.match(craft.measured(m), /A_LOD1[\s\S]*Cap/);
});

test('an address without its end is looked up at /mcp on the same server, and nowhere else', async () => {
  const http = require('node:http');
  const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
  const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const hits = []; let place = '/mcp', other = 404;
  const srv = http.createServer(async (req, res) => {
    hits.push(req.url);
    if (req.url !== place) return res.writeHead(other).end('no');
    const server = new McpServer({ name: 'local', version: '1.0.0' });
    server.registerTool('ping', { description: 'x' }, async () => ({ content: [{ type: 'text', text: 'pong' }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    return transport.handleRequest(req, res);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const mcp = new McpManager();
  const go = async (url, local = true) => { hits.length = 0; await mcp.connect('u', { url }, local); const s = mcp.servers.get('u'); const r = { status: s.status, error: s.error || '', url: s.config.url }; return { ...r, hits: [...new Set(hits)] }; };
  try {
    for (other of [404, 405]) {
      const found = await go(base);
      assert.deepEqual([found.status, found.url], ['connected', base], 'the saved address stays as the user wrote it');
      assert.equal((await mcp.call('mcp__u__ping', {})).text, 'pong');
      await mcp.disconnect('u');
    }
    const wrong = await go(`${base}/other`);
    assert.equal(wrong.status, 'error');
    assert.deepEqual(wrong.hits, ['/other'], 'an address with an end is taken as written');
    assert.match(wrong.error, /no MCP at .*\/other\. Check the end/);
    place = '/elsewhere';
    assert.match((await go(base)).error, /no MCP at .* or at \/mcp\./);
    other = 500;
    assert.deepEqual((await go(base)).hits, ['/'], 'a broken server is no wrong address');
    const blocked = await go(base, false);
    assert.match(blocked.error, /private network address/);
    assert.deepEqual(blocked.hits, [], 'this PC stays closed without the user\'s yes');
  } finally { await mcp.closeAll(); srv.closeAllConnections(); await new Promise((r) => srv.close(r)); }
});

// 2027-01-01: Nemotron 3 Ultra worked in Blender and saved teacup_render.png; DROPs attached it and the server ended the chat.
for (const key of ['', 'k']) {
  test(`a text model that saved a picture is never sent it${key ? '; with a Gemini key it gets a description' : ''}`, async () => {
    const mcp = await connected({ render: text('saved'), look: { content: [{ type: 'image', mimeType: 'image/png', data: PNG }] } }), t = session(mcp), real = mcp.call.bind(mcp), sent = [];
    const shape = (x, y) => (Math.hypot(x - 60, y - 45) < 30 ? [180, 60, 40 + y] : [90, 100, 110]);
    mcp.call = async (name, ...rest) => { if (/render/.test(name)) fs.writeFileSync(path.join(t.data.projectDir, 'cup.png'), png(120, 90, shape)); return real(name, ...rest); };
    t.session.deps.getGeminiKey = () => key || null;
    let n = 0;
    t.session.requestModel = async (label, request) => {
      if (label === 'Screenshot description') return { model: 'g', content: [{ type: 'text', text: 'A red cup without a handle.' }], usage: {} };
      if (label !== 'Response') return { model: 'g', content: [{ type: 'text', text: 'DELIVER' }], usage: {} };
      sent.push(JSON.stringify(request.messages));
      return n++ ? { model: 'm', content: [{ type: 'text', text: `The cup is ready, view ${n}.` }], stop_reason: 'end_turn', usage: {} } : { model: 'm', content: [{ type: 'tool_use', id: 'r', name: 'mcp__paint__render', input: {} }], stop_reason: 'tool_use', usage: {} };
    };
    try {
      await t.session.send('make a cup and save a picture', { model: 'cp_x:nvidia/nemotron-3-ultra-550b-a55b', effort: 'low', mode: 'yolo' });
      assert.ok(sent.length > 1);
      assert.deepEqual(sent.map((m) => m.includes('"type":"image"')), sent.map(() => false));
      assert.equal(/A red cup without a handle/.test(sent.at(-1)), !!key, sent.at(-1).slice(-1200));
    } finally { await t.end(); }
  });
}
