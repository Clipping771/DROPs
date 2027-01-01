'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assets = require('../src/main/free-assets');
const tools = require('../src/main/tools');
const { AgentSession } = require('../src/main/agent');

const HOST = 'https://dl.polyhaven.org/file/ph-assets';
const body = (/** @type {string} */ url) => Buffer.from(`data of ${url}`);
const file = (/** @type {string} */ p, size = 1000) => ({ url: `${HOST}/${p}`, size, md5: crypto.createHash('md5').update(body(`${HOST}/${p}`)).digest('hex') });
const pictures = { 'textures/lamp_diff_1k.jpg': file('Models/jpg/1k/lamp/lamp_diff_1k.jpg'), 'textures/lamp_arm_1k.jpg': file('Models/jpg/1k/lamp/lamp_arm_1k.jpg'), 'textures/lamp_nor_gl_1k.jpg': file('Models/jpg/1k/lamp/lamp_nor_gl_1k.jpg') };
// Shaped like the library's real answers of 2027-01-01.
const FILES = {
  lamp: { gltf: { '1k': { gltf: { ...file('Models/gltf/1k/lamp/lamp_1k.gltf'), include: { ...pictures, 'lamp.bin': file('Models/gltf/8k/lamp/lamp.bin') } } } },
    fbx: { '1k': { fbx: { ...file('Models/fbx/1k/lamp/lamp_1k.fbx'), include: { 'textures/lamp_rough_1k.exr': file('Models/exr/1k/lamp/lamp_rough_1k.exr'), 'textures/lamp_opacity_1k.png': file('Models/png/1k/lamp/lamp_opacity_1k.png') } } } } },
  mud: { ...Object.fromEntries([['Diffuse', 'diff'], ['nor_gl', 'nor_gl'], ['arm', 'arm'], ['Rough', 'rough'], ['AO', 'ao']].map(([k, n]) => [k, { '2k': { jpg: file(`Textures/jpg/2k/mud/mud_${n}_2k.jpg`) } }])),
    gltf: { '2k': { gltf: { ...file('Textures/gltf/2k/mud/mud_2k.gltf'), include: {} } } } },
  dusk: { hdri: { '2k': { hdr: file('HDRIs/hdr/2k/dusk_2k.hdr') } } },
};
const MODELS = {
  street_lamp_01: { name: 'Street Lamp 01', tags: ['street', 'light'], categories: ['lighting'], polycount: 5000, dimensions: [500, 500, 4200], download_count: 5 },
  desk_lamp: { name: 'Desk Lamp', tags: ['office'], categories: [], download_count: 900 },
  street_rat: { name: 'Street Rat', tags: ['animal'], categories: [], download_count: 10 },
};
const get = async (/** @type {string} */ url) => {
  if (url.includes('/assets?')) return Buffer.from(JSON.stringify(MODELS));
  const id = /\/files\/(\w+)$/.exec(url)?.[1];
  if (id) { if (!FILES[id]) throw new Error('Poly Haven answered 404'); return Buffer.from(JSON.stringify(FILES[id])); }
  return body(url);
};
const folder = (/** @type {import('node:test').TestContext} */ t, unity = false) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-assets-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  if (unity) for (const d of ['Assets', 'ProjectSettings']) fs.mkdirSync(path.join(root, d));
  return { root, opts: { get, resolve: (/** @type {string} */ rel) => tools.resolveInRoot(root, rel) } };
};

test('a search puts the asset with all the words first, with its real size, and says when none has them', async () => {
  const text = await assets.search({ kind: 'model', query: 'street lamps' }, { get });
  assert.match(text, /best first:\n- street_lamp_01: 0\.50 x 0\.50 x 4\.20 m \| 5000 triangles/);
  assert.match(await assets.search({ query: 'lamp tower' }, { get }), /none has all the words/);
  assert.match(await assets.search({ query: 'chicken' }, { get }), /^Nothing for "chicken" among the models/);
  await assert.rejects(assets.search({ query: ' ' }, { get }), /one or two English words/);
});

test('a model of millions of triangles stands last, whatever its name', async () => {
  const trees = async () => Buffer.from(JSON.stringify({ tree_small_02: { name: 'Tree Small 02', tags: ['tree'], polycount: 4652585, download_count: 99 }, stump: { name: 'Stump', tags: ['tree'], polycount: 9000, download_count: 1 }, jacaranda_tree: { name: 'Jacaranda Tree', tags: ['tree'], polycount: 312356 } }));
  const text = await assets.search({ kind: 'model', query: 'tree' }, { get: trees });
  assert.deepEqual([...text.matchAll(/^- (\w+):/gm)].map((m) => m[1]), ['jacaranda_tree', 'stump', 'tree_small_02']); assert.match(text, /4652585 triangles \(TOO HEAVY/);
});

test('a Unity project gets the FBX with plain pictures below Assets, any other the glTF set', async (t) => {
  const unity = folder(t, true), p = await assets.plan(unity.root, { id: 'lamp' }, unity.opts);
  assert.deepEqual([p.folder, p.need.map((f) => f.rel)], ['Assets/FreeAssets/lamp', ['lamp_1k.fbx', 'textures/lamp_diff_1k.jpg', 'textures/lamp_arm_1k.jpg', 'textures/lamp_nor_gl_1k.jpg', 'textures/lamp_opacity_1k.png']]);
  assert.match(await assets.save(p, unity.opts), /comes in without its pictures[\s\S]*Normal map/);
  assert.equal(fs.readFileSync(path.join(unity.root, 'Assets/FreeAssets/lamp/textures/lamp_diff_1k.jpg'), 'utf8'), `data of ${HOST}/Models/jpg/1k/lamp/lamp_diff_1k.jpg`);
  await assert.rejects(assets.plan(unity.root, { id: 'lamp', folder: 'art' }, unity.opts), /below Assets/);
  const plain = folder(t), q = await assets.plan(plain.root, { id: 'lamp' }, plain.opts);
  assert.deepEqual([q.folder, q.need[0].rel, q.need.at(-1).rel], ['assets/lamp', 'lamp_1k.gltf', 'lamp.bin']);
});

test('a surface comes as its pictures and a sky as one file', async (t) => {
  const { root, opts } = folder(t), mud = await assets.plan(root, { id: 'mud' }, opts);
  assert.deepEqual([mud.kind, mud.need.map((f) => f.rel)], ['texture', ['mud_diff_2k.jpg', 'mud_nor_gl_2k.jpg', 'mud_arm_2k.jpg']]);
  assert.deepEqual((await assets.plan(root, { id: 'dusk' }, opts)).need.map((f) => f.rel), ['dusk_2k.hdr']);
});

test('nothing is saved from another host, outside the folder, of another kind, too large or damaged', async (t) => {
  const { root, opts } = folder(t), ok = { rel: 'a.jpg', url: `${HOST}/a.jpg`, size: 10, md5: '' };
  for (const bad of [{ url: 'https://evil.example/a.jpg' }, { url: 'http://dl.polyhaven.org/a.jpg' }, { rel: '../a.jpg' }, { rel: 'a/../../b.jpg' }, { rel: 'C:/a.jpg' }, { rel: 'run.exe' }, { rel: 'Editor/x.cs' }, { size: 90e6 }]) assert.throws(() => assets.checked([{ ...ok, ...bad }]), /Refused|smaller size/, JSON.stringify(bad));
  assert.throws(() => assets.checked(Array(4).fill({ ...ok, size: 50e6 })), /in all/);
  await assert.rejects(assets.plan(root, { id: 'lamp', folder: '../out' }, opts), /outside|project/i);
  await assert.rejects(assets.plan(root, { id: '../x' }, opts), /id from a search/);
  await assert.rejects(assets.plan(root, { id: 'nothing_here' }, opts), /no asset "nothing_here"/);
  assert.throws(() => assets.checked([{ ...ok, rel: 'tree.fbx', size: 75e6 }]), /its shape, the same in every size: take another/);
  const p = await assets.plan(root, { id: 'lamp' }, opts);
  await assert.rejects(assets.save(p, { ...opts, get: async (/** @type {string} */ u) => (/arm/.test(u) ? Buffer.from('cut off') : body(u)) }), /arrived damaged/);
  assert.equal(fs.existsSync(path.join(root, 'assets')), false, 'no half model is left behind');
});

test('what is there is not downloaded again, and gathering without end is told to stop', async (t) => {
  const { root, opts } = folder(t);
  for (const f of Object.values(pictures)) f.size = body(f.url).length;
  const lamp = FILES.lamp.gltf['1k'].gltf; lamp.size = body(lamp.url).length; lamp.include['lamp.bin'].size = body(lamp.include['lamp.bin'].url).length;
  const first = await assets.plan(root, { id: 'lamp' }, opts);
  assert.doesNotMatch(await assets.save(first, opts), /stop gathering/);
  assert.match(await assets.save(await assets.plan(root, { id: 'lamp' }, opts), { ...opts, get: async () => { throw new Error('asked the library again'); } }), /already in assets\/lamp, nothing was downloaded/);
  for (let i = 0; i < 24; i++) fs.mkdirSync(path.join(root, 'assets', `thing_${i}`));
  assert.match(await assets.save(await assets.plan(root, { id: 'mud' }, opts), opts), /That makes 26 assets\. One scene needs about 15 to 25: stop gathering/);
  fs.writeFileSync(path.join(root, 'assets', 'thing_0', 'big.bin'), ''); fs.truncateSync(path.join(root, 'assets', 'thing_0', 'big.bin'), 600 * 1024 * 1024);
  await assert.rejects(assets.plan(root, { id: 'dusk' }, opts), /too much for one scene/);
});

// In a real run a game asked for road, grass and sand in one call, four times, was told "get needs the id", and stayed without any.
test('several assets come in one call, and what is not there is named', async (t) => {
  const { root, opts } = folder(t), p = await assets.planMany(root, { action: 'get', ids: ['mud', 'nothing_here', 'dusk'], size: '2k' }, opts);
  assert.deepEqual(p.all.map((x) => x.id), ['mud', 'dusk']);
  const said = await assets.saveMany(p, opts); assert.match(said, /Saved mud/); assert.match(said, /Saved dusk/); assert.match(said, /Not saved: nothing_here: There is no asset/);
  assert.ok(fs.existsSync(path.join(root, 'assets/mud')) && fs.existsSync(path.join(root, 'assets/dusk')));
  for (const input of [{ id: 'dusk' }, { ids: ['dusk'] }, { ids: 'dusk' }]) assert.deepEqual((await assets.planMany(root, input, opts)).all.map((x) => x.id), ['dusk']);
  await assert.rejects(assets.planMany(root, {}, opts), /get needs the id/); await assert.rejects(assets.planMany(root, { ids: ['a b', '../x'] }, opts), /get needs the id/);
  const many = await assets.planMany(root, { ids: ['mud', 'dusk', ...Array.from({ length: 9 }, (_, i) => `x${i}x`)] }, opts); assert.ok(many.failed.some((x) => /at most 8/.test(x)));
});

test('assets the scene does not need go away in one call, but only the library\'s own unchanged files', async (t) => {
  const { root, opts } = folder(t, true), at = (/** @type {string} */ id) => path.join(root, 'Assets/FreeAssets', id);
  const sizes = structuredClone(FILES), walk = (/** @type {any} */ o) => { if (o?.url) o.size = body(o.url).length; for (const v of Object.values(o || {})) if (v && typeof v === 'object') walk(v); };
  walk(sizes);
  const mine = { ...opts, get: async (/** @type {string} */ url) => { const id = /\/files\/(\w+)$/.exec(url)?.[1]; return id && sizes[id] ? Buffer.from(JSON.stringify(sizes[id])) : get(url); } };
  for (const id of ['lamp', 'mud', 'dusk']) await assets.save(await assets.plan(root, { id }, mine), mine);
  fs.writeFileSync(path.join(at('lamp'), 'lamp_1k.fbx.meta'), 'unity');
  fs.writeFileSync(path.join(at('mud'), 'my-notes.txt'), 'of the user');
  fs.mkdirSync(at('house')); fs.writeFileSync(path.join(at('house'), 'house.fbx'), 'own work');
  const p = await assets.planRemove(root, { ids: ['lamp', 'mud', 'house', 'nowhere', '../x', 'dusk'] }, mine);
  assert.deepEqual(p.go.map((/** @type {any} */ x) => x.id), ['lamp', 'dusk']);
  const said = await assets.remove(p, mine);
  assert.match(said, /^Removed 2 assets: lamp, dusk\./);
  assert.match(said, /mud: my-notes\.txt is not from the library/);
  assert.match(said, /house: /); assert.match(said, /nowhere: is not in Assets\/FreeAssets/);
  assert.deepEqual(fs.readdirSync(path.join(root, 'Assets/FreeAssets')).sort(), ['house', 'mud']);
  assert.equal(fs.readdirSync(at('mud')).length, 4);
  await assert.rejects(assets.planRemove(root, { ids: ['house'] }, mine), /Nothing was removed/);
});

test('delete_file takes away a folder the library filled, and nothing of the user', async (t) => {
  const { root, opts } = folder(t, true), net = require('../src/main/tools-net'), asked = [];
  const sizes = structuredClone(FILES), walk = (/** @type {any} */ o) => { if (o?.url) o.size = body(o.url).length; for (const v of Object.values(o || {})) if (v && typeof v === 'object') walk(v); };
  walk(sizes);
  const mine = { ...opts, get: async (/** @type {string} */ url) => { const id = /\/files\/(\w+)$/.exec(url)?.[1]; return id && sizes[id] ? Buffer.from(JSON.stringify(sizes[id])) : get(url); } };
  for (const id of ['lamp', 'mud']) await assets.save(await assets.plan(root, { id }, mine), mine);
  const real = net.safeFetch; t.after(() => { net.safeFetch = real; });
  net.safeFetch = /** @type {any} */ (async (/** @type {string} */ url) => { asked.push(url); const b = await mine.get(url); return { status: 200, bytes: async () => b }; });
  const own = path.join(root, 'Assets/FreeAssets/secret_house'); fs.mkdirSync(own); fs.writeFileSync(path.join(own, 'house.fbx'), 'own work');
  fs.writeFileSync(path.join(root, 'Assets/FreeAssets/mud/mine.txt'), 'x');
  const ctx = /** @type {any} */ ({ root, cwd: root, readFiles: new Map(), turn: { at: Date.now() + 1e6, files: {} }, snapshot: async () => {} });
  const p = await tools.prepare(ctx, 'delete_file', { path: 'Assets/FreeAssets/lamp' });
  assert.match(await p.run(), /^Removed 1 asset: lamp\./);
  assert.equal(fs.existsSync(path.join(root, 'Assets/FreeAssets/lamp')), false);
  await assert.rejects(tools.prepare(ctx, 'delete_file', { path: 'Assets/FreeAssets/mud' }), /mine\.txt is not from the library/);
  await assert.rejects(tools.prepare(ctx, 'delete_file', { path: 'Assets/FreeAssets/secret_house' }), /was not made in this task/);
  assert.ok(!asked.some((u) => u.includes('secret_house')), 'the name of an own folder is never sent out');
});

test('delete_file takes away an old folder without a single file in it, and one with a file stays', async (t) => {
  const { root } = folder(t), ctx = /** @type {any} */ ({ root, cwd: root, readFiles: new Map(), turn: { at: Date.now() + 1e6, files: {} }, snapshot: async () => {} });
  fs.mkdirSync(path.join(root, 'old/textures'), { recursive: true }); fs.mkdirSync(path.join(root, 'kept/a'), { recursive: true });
  fs.writeFileSync(path.join(root, 'kept/a/x.txt'), 'x');
  await assert.rejects(tools.prepare(ctx, 'delete_file', { path: 'kept' }), /was not made in this task/);
  const p = await tools.prepare(ctx, 'delete_file', { path: 'old' });
  fs.writeFileSync(path.join(root, 'old/textures/new.txt'), 'put there while the question was open');
  await assert.rejects(p.run());
  assert.ok(fs.existsSync(path.join(root, 'old/textures/new.txt')));
  fs.rmSync(path.join(root, 'old/textures/new.txt'));
  assert.match(await (await tools.prepare(ctx, 'delete_file', { path: 'old' })).run(), /^Deleted old\//);
  assert.equal(fs.existsSync(path.join(root, 'old')), false);
});

test('a small model has the tool at hand with Blender or Unity connected, or in a Unity project, and not in other work', (t) => {
  const names = (/** @type {any} */ mcp, model = 'ollama:qwen3:4b', projectDir = os.tmpdir(), goal = '') => new AgentSession(/** @type {any} */ ({ id: 'a', projectDir, messages: [], turns: [], mode: 'ask', ...(goal ? { lastUserGoal: { text: goal } } : {}) }), /** @type {any} */ ({ send: () => {}, save: () => {}, getSettings: () => ({}), getApiKey: () => 'k', getProviderKey: () => 'k', mcp })).toolDefs(model).map((d) => d.name);
  const with3d = { servers: new Map([['Blender', { status: 'connected', tools: [] }]]), toolDefs: () => [], resourceServers: () => [] };
  assert.ok(names(with3d).includes('free_asset'));
  assert.ok(names(with3d, 'claude-opus-5-6').includes('free_asset'));
  assert.ok(!names(undefined).includes('free_asset') && !names(undefined, 'claude-opus-5-6').includes('free_asset'));
  // A Unity project needs it before Unity is open; without it a model copied one surface and gave it another's name.
  assert.ok(names(undefined, undefined, folder(t, true).root).includes('free_asset'));
  const plain = folder(t).root;
  assert.ok(!names(undefined, undefined, plain).includes('free_asset'));
  // A game for the browser: a real run hid the tool, and the model took toy-like models from a web page.
  assert.ok(names(undefined, undefined, plain, 'CREATE A GTA-STYLE 3D OPEN-WORLD GAME').includes('free_asset'));
  assert.ok(names(undefined, undefined, plain, 'A three.js page with free models').includes('free_asset'));
  assert.ok(!names(undefined, undefined, plain, 'Make a memory game').includes('free_asset') && !names(undefined, undefined, plain, 'A 3D button for the page').includes('free_asset'));
});
