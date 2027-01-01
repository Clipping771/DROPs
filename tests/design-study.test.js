'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const study = require('../src/main/design-study');
const craft = require('../src/main/craft-3d');

const BRIEF = { new: true, thing: 'modern PC desk', purpose: 'one person, two monitors, 1.4 x 0.7 x 0.74 m', search: 'modern walnut computer desk', must: ['steel frame', 'cable tray', 'rounded front edge'], avoid: ['bare boxes'] };
const hit = (name = 'execute_blender_code', annotations = {}) => ({ server: { name: 'blender', config: { trust: true } }, tool: { name, annotations } });
const user = (text) => ({ role: 'user', content: [{ type: 'text', text }, { type: 'text', text: '[DROPs] The user writes Bangla' }] });
function chat(answer = JSON.stringify(BRIEF), messages = [user('ekta Table banao PC rakahar')]) {
  const asked = [];
  return { asked, data: { lastUserGoal: { text: 'x', at: 5 }, messages }, deps: {},
    async requestModel(label, body) { asked.push(body); if (answer instanceof Error) throw answer; return { content: [{ type: 'text', text: answer }], usage: {} }; } };
}
const PICTURE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } };
const look = async () => ({ image: PICTURE, titles: ['Electric Standing Desk 140 x 70cm'] });

test('a plan that says the opposite of the order does not replace it: the own words go with the plan and with the last look', async () => {
  const wrong = { ...BRIEF, thing: 'village road scene', asked: ['bekano = curved', 'lal = red'], avoid: ['a curved road'] };
  const s = chat(JSON.stringify(wrong), [user('gramer rasta banao, bekano, lal matir')]);
  const told = await study.before(s, {}, hit(), { model: 'm', look, build: true });
  for (const text of [told.text, study.checkNote(s.data)]) {
    assert.match(text, /own words[^\n]*\n"gramer rasta banao, bekano, lal matir"/, text);
    assert.match(text, /Asked for: bekano = curved; lal = red/, text);
  }
  assert.doesNotMatch(told.text, /kit\.spots/, 'no picture, nothing to read off');
  const own = chat(JSON.stringify(wrong), [{ role: 'user', content: [{ type: 'text', text: 'eirokom gram banao' }, PICTURE] }]);
  assert.match((await study.before(own, {}, hit(), { model: 'm', look, build: true })).text, /kit\.spots first[\s\S]*kit\.land/);
  assert.match(s.asked[0].messages[0].content[0].text, /"asked"[\s\S]*"must"/, 'the order is read before the plan is made');
});

test('with a wanted picture of a place DROPs itself has the places read off it, as a ready call, and never hands on nonsense', async () => {
  const read = { horizon: 0.54, things: { 'Palm L': [0.13, 0.8, 0.04], House_R1: [0.92, 0.66, 0.76], Cloud: [0.5, 0.2, 0.1], Bad: ['x'] }, road: [[0.64, 0.98], [0.52, 0.8], [0.453, 0.7]] };
  const s = chat(JSON.stringify({ ...BRIEF, thing: 'village scene' }), [{ role: 'user', content: [{ type: 'text', text: 'eirokom gram banao' }, PICTURE] }]), plain = s.requestModel;
  s.requestModel = async (label, body) => (/horizon/.test(JSON.stringify(body.messages)) ? (s.asked.push(body), { content: [{ type: 'text', text: JSON.stringify(read) }], usage: {} }) : plain(label, body));
  const told = await study.before(s, {}, hit(), { model: 'm', look, build: true });
  assert.match(told.text, /kit\.spots\(\{'Palm_L': \(0\.13, 0\.8, 0\.04\), 'House_R1': \(0\.92, 0\.76, 0\.66\), 'Road_1': \(0\.64, 0\.98\), 'Road_2': \(0\.52, 0\.8\), 'Road_3': \(0\.453, 0\.7\)\}, horizon=0\.54\)/, told.text);
  assert.ok(s.asked.at(-1).messages[0].content.some((b) => b.type === 'image'), 'it looks at the picture');
  // Two steps and a minute went into asking how the tools are called.
  for (const call of ['land(name, size_', 'house(name, length, width', 'palm(name, height=12', 'wood(name, line', 'grass(name, area', 'daylight(sky=None', 'view(path']) assert.ok(told.text.includes('kit.' + call), call);
  assert.match(told.text, /no kit\.help needed/); assert.ok(told.text.length < 16000, `${told.text.length} characters: the calls, not the whole kit`);
  assert.doesNotMatch(told.text, /road in the picture bends/, 'a straight road stays straight in a picture');
  // "bekano" (bent) was taken for "straight" in the plan, and the road was built straight although the picture shows its bends.
  s.data.lastUserGoal = { text: 'x', at: 8 }; read.road = [[0.62, 0.98], [0.58, 0.87], [0.5, 0.78], [0.45, 0.73], [0.41, 0.7]];
  assert.match((await study.before(s, {}, hit(), { model: 'm', look, build: true })).text, /road in the picture bends[^.]*straight[^.]*wrong/);
  s.data.lastUserGoal = { text: 'x', at: 9 }; s.requestModel = async (label, body) => (/horizon/.test(JSON.stringify(body.messages)) ? { content: [{ type: 'text', text: 'no idea' }], usage: {} } : plain(label, body));
  assert.match((await study.before(s, {}, hit(), { model: 'm', look, build: true })).text, /kit\.spots first/, 'no usable answer: the model is asked to read it');
});

test('the first building step of a new thing waits: the need, real designs and the craft come first', async () => {
  const s = chat(), run = {};
  const told = await study.before(s, run, hit(), { model: 'm', look });
  assert.match(told.text, /has NOT run yet[\s\S]*modern PC desk[\s\S]*cable tray[\s\S]*140 x 70cm[\s\S]*Choose the ONE/);
  assert.equal(told.image, PICTURE);
  assert.match(s.asked[0].messages[0].content[0].text, /ekta Table banao/);
  assert.doesNotMatch(s.asked[0].messages[0].content[0].text, /The user writes Bangla/, 'only what the user typed');
  assert.equal(await study.before(s, run, hit(), { model: 'm', look }), null, 'once for a request');
  assert.match(study.checkNote(s.data), /steel frame[\s\S]*one by one/, 'the last look is held against it');
  s.data.lastUserGoal = { text: 'purai faltu', at: 6 };
  assert.equal(study.checkNote(s.data), '', 'another request is not judged by the old need');
  assert.ok(await study.before(s, run, hit(), { model: 'm', look }), 'a rejected result is studied anew');
});

test('small changes, looking, other programs and an unusable answer are never held up', async () => {
  const none = async (s, h = hit()) => assert.equal(await study.before(s, {}, h, { model: 'm', look }), null);
  await none(chat(JSON.stringify({ ...BRIEF, new: false })));
  await none(chat('I would build a desk.'));
  await none(chat(new Error('offline')));
  for (const h of [hit('get_scene_info'), hit('look'), hit('anything', { readOnlyHint: true }), { server: { name: 'github' }, tool: { name: 'create_issue' } }]) { const s = chat(); await none(s, h); assert.equal(s.asked.length, 0); }
});

test('no search without the user\'s yes, nor when the user sent the design as a picture', async () => {
  let looked = 0;
  const count = async () => { looked++; return look(); };
  assert.match((await study.before(chat(), {}, hit(), { model: 'm', look: count, mayLook: async () => false })).text, /No reference picture/);
  const own = chat(undefined, [{ role: 'user', content: [PICTURE, { type: 'text', text: 'emon kichu' }] }]);
  assert.match((await study.before(own, {}, hit(), { model: 'm', look: count })).text, /The user sent a picture: that is the design to follow/);
  assert.equal(looked, 0);
});

test('a page that is no list of pictures, or asks for proof of being human, gives nothing and is closed', async () => {
  const browser = (text, closed) => ({ available: () => true, act: async (key, input) => { if (input.action === 'close') closed.push(key); return { text, images: [PICTURE] }; } });
  const closed = [];
  const good = await study.lookAtDesigns('desk', undefined, browser('Title: desk - Search Images\n- Oak Desk with two drawers 120 x 60 cm\n- Home', closed));
  assert.deepEqual(good, { image: PICTURE, titles: ['Oak Desk with two drawers 120 x 60 cm'] });
  assert.equal(await study.lookAtDesigns('desk', undefined, browser('Title: desk - Search Images. Solve this captcha', closed)), null);
  assert.equal(await study.lookAtDesigns('desk', undefined, browser('Title: Error', closed)), null);
  assert.equal(closed.length, 3);
});

test('a finished model of bare boxes and a file saved elsewhere are named', () => {
  const path = require('node:path'), work = path.resolve('work'), away = path.resolve('elsewhere', 'desk.blend');
  const m = { parts: 6, plain: ['Top', 'LegL', 'LegR', 'Rail'], file: away };
  const said = craft.measured(m, true, work);
  assert.match(said, /4 of 6 parts are bare boxes/);
  assert.ok(said.includes(`saved outside the project, at ${away}`), said);
  assert.equal(craft.measured(m, false, work), '', 'rough boxes are right while the work goes on');
  assert.equal(craft.measured({ parts: 20, plain: ['A', 'B', 'C'], file: path.join(work, 'desk.blend') }, true, work), '');
});

test('the open Blender shows its colours at the end', async () => {
  const sent = [], tool = { name: 'execute_blender_code', inputSchema: { properties: { code: {} } } };
  const mcp = (t) => ({ servers: new Map([['blender', { tools: [t] }]]), call: async (name, input) => { sent.push(input.code); return { text: 'DROPS_VIEW ok' }; } });
  assert.equal(await craft.showColours(mcp(tool), 'blender'), true);
  assert.match(sent[0], /shading\.type = 'MATERIAL'/);
  assert.equal(await craft.showColours(mcp({ ...tool, annotations: { destructiveHint: true } }), 'blender'), false, 'not behind the user\'s back');
  assert.equal(sent.length, 1);
});

const sheet = require('../src/main/parts-sheet');
const DESK = () => ({ name: 'PC Desk', why: 'Kaj-er jonno', size: [1.4, 0.7, 0.75], materials: { oak: { kind: 'wood', colour: '#b98a5a' }, steel: { kind: 'metal', colour: '#444444' } },
  parts: [{ name: 'Top', shape: 'box', size: [1.4, 0.7, 0.03], x: 0, y: 0, bottom: 0.72, corner: 0.02, material: 'oak', for: [1] },
    { name: 'Leg', shape: 'taper', size: [0.05, 0.05, 0.71], x: 0.64, y: 0.29, bottom: 0, twin: 'xy', material: 'steel', for: [2] },
    { name: 'Tray', shape: 'case', size: [0.8, 0.15, 0.06], x: 0, y: 0.2, bottom: 0.66, open: ['top'], material: 'steel', for: [3] }] });

test('a design is a list of parts: one leg becomes four, small gaps are closed, nothing is left to report', () => {
  const got = sheet.check(JSON.stringify(DESK()), ['top', 'legs', 'tray']);
  assert.deepEqual(got.faults, []);
  assert.deepEqual(got.sheet.parts.map((p) => p.name), ['Top', 'Leg', 'Leg_2', 'Leg_3', 'Leg_4', 'Tray']);
  assert.deepEqual(got.sheet.size, [1.4, 0.7, 0.75]);
  const top = sheet.bounds(got.sheet.parts[0])[0][2];
  for (const leg of got.sheet.parts.slice(1, 5)) { const [lo, hi] = sheet.bounds(leg); assert.ok(hi[2] >= top - 0.0016, 'a leg 1 cm too short reaches the top'); assert.equal(lo[2], 0, 'and still stands on the floor'); }
});

test('arithmetic finds what a small model gets wrong: half sizes, floating, sunk and hidden parts, a wish left out', () => {
  const faults = (change, must = []) => { const d = DESK(); change(d); return sheet.check(JSON.stringify(d), must).faults.join('\n'); };
  assert.match(faults((d) => { d.parts[0].size = [0.7, 0.35, 0.03]; }), /hangs in the air/);
  assert.match(faults((d) => { d.size = [2.8, 1.4, 1.5]; }), /together are 1\.4 m in x, but you gave 2\.8/);
  assert.match(faults((d) => { d.parts[2].bottom = 0.3; }), /Tray hangs in the air: 0\.215 m in x away from Leg/);
  assert.match(faults((d) => { d.parts.push({ name: 'Cabinet', shape: 'case', size: [0.4, 0.5, 0.75], x: 0.3, y: 0, bottom: 0, material: 'oak' }); }), /Top and Cabinet are in the same place|Cabinet and Top|Tray and Cabinet/);
  assert.match(faults((d) => { d.parts.push({ name: 'Bolt', shape: 'cylinder', size: [0.01, 0.01, 0.01], x: 0, y: 0, bottom: 0.73, material: 'steel' }); }), /Bolt lies completely inside Top/);
  assert.match(faults(() => {}, ['top', 'legs', 'tray', 'monitor riser']), /No part fulfils: 4\. monitor riser/);
  assert.match(faults((d) => { d.parts[1].material = 'gold'; }), /not described: gold/);
});

test('the list goes back with only what is wrong, a living thing is not built from boxes, a silent model holds nothing up', async () => {
  const bad = DESK(); bad.parts[2].bottom = 0.3;
  const replies = [JSON.stringify(bad), '{"parts":[{"name":"Tray","bottom":0.66}]}'], seen = [];
  const done = await sheet.write(async (messages) => { seen.push(messages.at(-1).content.at(-1).text); return replies.shift(); }, { need: '- What: desk', scene: [{ name: 'Room', lo: [0, 0, 0], hi: [1, 1, 1] }] });
  assert.equal(seen.length, 2);
  assert.match(seen[0], /Already in the scene[\s\S]*Room/);
  assert.match(seen[1], /Tray hangs in the air[\s\S]*|only what changes/);
  assert.deepEqual([done.open, done.parts.length], [[], 6]);
  assert.match(sheet.buildNote(done), /import drops_kit as kit\nprint\(kit\.sheet\('PC_Desk'\)\)/);
  assert.equal(await sheet.write(async () => '{"made": false}', { need: 'a cat' }), null);
  assert.equal(await sheet.write(async () => '', { need: 'a desk' }), null);
});

test('in a program with DROPs\' tools the design is handed over ready to build, and goes in with the kit', async () => {
  const s = chat(), run = {}, answers = [JSON.stringify({ ...BRIEF, must: ['top'] }), JSON.stringify(DESK())], said = [];
  s.requestModel = async () => ({ content: [{ type: 'text', text: answers.shift() }], usage: {} });
  const told = await study.before(s, run, hit(), { model: 'm', look, build: true, say: (w) => said.push(w) });
  assert.match(told.text, /kit\.sheet\('PC_Desk'\)/);
  assert.equal(said.length, 3, 'the user sees what goes on');
  assert.equal(run.designPicture, PICTURE);
  const sent = [], mcp = { servers: new Map([['blender', { tools: [{ name: 'execute_blender_code', inputSchema: { properties: { code: {} } } }] }]]), call: async (n, input) => { sent.push(input.code); return { text: 'DROPS_KIT ready' }; } };
  assert.equal(await craft.giveKit(run, mcp, 'blender', 'mcp__blender__execute_blender_code', undefined, false, run.designSheet), true);
  assert.match(sent.join('\n'), /_m\.SHEETS\["PC_Desk"\] = _json\.loads\(/);
});

test('work in another program counts as work for the plan, looking at it does not', () => {
  const d = require('../src/main/harness-discipline');
  const steps = (status) => [{ id: '1', content: 'Build the tabletop', status }];
  const problems = (tool) => { const run = {}; d.notePlan(run, [], steps('pending')); d.noteWork(run, tool, false, {}); d.notePlan(run, [], steps('completed')); return d.planProblems(run).unbacked.length; };
  assert.equal(problems('mcp__blender__execute_blender_code'), 0);
  assert.equal(problems('mcp__blender__get_scene_info'), 1);
  const { acceptanceCommand } = require('../src/main/planner');
  assert.equal(acceptanceCommand('Legs/frame objects created'), null);
  assert.equal(acceptanceCommand('scripts/check --all'), 'scripts/check --all');
});

test('the model names what a part is fastened to, DROPs calculates where it stands', () => {
  const d = DESK();
  d.parts[1] = { name: 'Leg', shape: 'taper', size: [0.05, 0.05, 0.4], x: 0.64, y: 0.29, under: 'top', down_to_floor: true, twin: 'xy', material: 'steel', for: [2] };
  d.parts[2] = { name: 'Tray', shape: 'case', size: [0.8, 0.15, 0.06], under: 'Top', y: 0.2, open: ['top'], material: 'steel', for: [3] };
  d.parts.push({ name: 'Riser', shape: 'case', size: [0.5, 0.2, 0.1], on: 'Top', y: 0.2, open: ['front', 'back', 'bottom'], material: 'oak' }, { name: 'Hook', shape: 'box', size: [0.02, 0.03, 0.03], right_of: 'Top', material: 'steel' });
  d.size = [1.42, 0.7, 0.85];
  const got = sheet.check(JSON.stringify(d)), at = (n) => got.sheet.parts.find((p) => p.name === n);
  assert.deepEqual(got.faults, []);
  assert.deepEqual([at('Leg').bottom, at('Leg').size[2], at('Tray').bottom, at('Riser').bottom, at('Hook').x], [0, 0.72, 0.66, 0.75, 0.71]);
  d.parts[2].under = 'Shelf';
  assert.match(sheet.check(JSON.stringify(d)).faults.join(), /no part called "Shelf"/);
});

test('a reply cut off in the middle still gives the parts that arrived whole', () => {
  const d = DESK(); d.parts.push({ name: 'Riser', shape: 'box', size: [0.4, 0.2, 0.02], on: 'Top', material: 'oak' });
  const text = JSON.stringify(d);
  assert.deepEqual(sheet.check(text.slice(0, text.indexOf('"Riser"') + 20)).sheet.parts.length, 6);
});

test('before a page is designed: the need and, where pictures may be searched, real ones', async () => {
  const s = chat(JSON.stringify({ ...BRIEF, thing: 'a site for a tea shop', search: 'tea shop website' }), []);
  const page = await study.forPage(s, 'amar cha-er dokaner website banao', { model: 'm', signal: undefined, mayLook: true, look });
  assert.match(page.text, /what this user needs[\s\S]*tea shop[\s\S]*real ones/);
  assert.equal(page.image, PICTURE);
  assert.match(study.checkNote(s.data), /Would the visitor described above get done/);
  let looked = 0;
  assert.equal((await study.forPage(s, 'x', { model: 'm', signal: undefined, look: async () => { looked++; return look(); } })).image, null);
  assert.equal(looked, 0, 'no search where the user would have to be asked');
  assert.equal(await study.forPage(chat(JSON.stringify({ ...BRIEF, new: false }), []), 'fix the menu', { model: 'm', signal: undefined }), null);
});

test('a tool name the model made up: the server is not called disconnected, its real tools are named', async (t) => {
  const { AgentSession } = require('../src/main/agent');
  const server = { name: 'blender', status: 'connected', config: { trust: true }, tools: [] };
  const mcp = { servers: new Map([['blender', server]]), find: () => null, toolDefs: () => [{ name: 'mcp__blender__execute_blender_code', _mcp: { server: 'blender' } }] };
  const data = { id: 's', projectDir: process.cwd(), mode: 'yolo', messages: [], toolMeta: {}, turns: [], todos: [], changes: {} };
  const session = new AgentSession(data, /** @type {any} */ ({ mcp, send() {}, save() {}, getSettings: () => ({}) }));
  t.after(() => session.dispose());
  const call = async () => { let said = ''; await session.runMcp({ id: 'a', name: 'mcp__blender__create_table', input: {} }, {}, {}, {}, (m) => { said = m; }); return said; };
  const said = await call();
  assert.match(said, /IS connected[\s\S]*mcp__blender__execute_blender_code/);
  assert.doesNotMatch(said, /is not connected/);
  server.status = 'error';
  assert.match(await call(), /its server is not connected/, 'and a server that really is away is still called that');
});

test('feet of a star base are not called "in the same place"; a post beside a soft seat is moved until it holds', () => {
  const foot = (name, lean) => ({ name, shape: 'taper', size: [0.06, 0.06, 0.05], x: 0, y: 0, bottom: 0, lean, material: 'steel' });
  const chair = { made: true, name: 'Chair', why: 'x', size: [0.6, 0.6, 0.6], place: { on: 'floor' }, parts: [
    foot('Foot_A', [0.2, 0.2]), foot('Foot_B', [-0.2, 0.2]), foot('Foot_C', [0, -0.28]),
    { name: 'Lift', shape: 'cylinder', size: [0.06, 0.06, 0.37], x: 0, y: 0, bottom: 0.05, material: 'steel' },
    { name: 'Seat', shape: 'cushion', size: [0.5, 0.5, 0.08], x: 0, y: 0, bottom: 0.42, material: 'grey_fabric' },
    { name: 'Post', shape: 'cylinder', size: [0.05, 0.05, 0.2], x: 0.275, y: 0, bottom: 0.45, twin: 'x', material: 'black_plastic' }] };
  const got = sheet.check(JSON.stringify(chair));
  assert.doesNotMatch(got.faults.join(), /same place|does not touch|hangs/);
  const posts = got.sheet.parts.filter((p) => p.name.startsWith('Post'));
  assert.deepEqual(posts.map((p) => p.x), [0.254, -0.254]);
});

test('a model that used all its room for thinking is asked once more for a shorter list', async () => {
  const asked = [];
  const got = await sheet.write(async (m) => { asked.push(JSON.stringify(m)); return asked.length === 1 ? '' : JSON.stringify(DESK()); }, { need: 'a desk', must: [] });
  assert.ok(got.parts.length > 3);
  assert.match(asked[1], /right away, without working it out/);
  assert.equal(await sheet.write(async () => '', { need: 'a desk' }), null);
});

test('a picture of the project that the user names is the design: no web search, and a whole place is built in stages, not as a list of parts', async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-named-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'reference.jpg'), 'picture');
  let looked = 0; const count = async () => { looked++; return look(); };
  const ask = (words, thing = 'a village in the dry season') => { const s = chat(JSON.stringify({ ...BRIEF, thing }), [user(words)]); s.data.projectDir = dir; return s; };
  const s = ask('puro gram ta banao, reference.jpg er moto, Art/village.png e chobi'), told = await study.before(s, {}, hit(), { model: 'm', look: count, build: true });
  assert.match(told.text, /names a picture, reference\.jpg[\s\S]*whole place[\s\S]*own message comes first[\s\S]*kit\.land/);
  assert.equal(told.image.source.data, Buffer.from('picture').toString('base64'));
  assert.equal(s.asked.length, 2, 'no list of parts for a place'); assert.match(JSON.stringify(s.asked[1].messages), /"horizon|horizon\\/, 'the second question is where things stand in the picture'); assert.equal(looked, 0);
  await study.before(ask('gram banao, Art/village.png e rakho'), {}, hit(), { model: 'm', look: count, build: true });
  await study.before(ask('like ../reference.jpg'), {}, hit(), { model: 'm', look: count, build: true });
  assert.equal(looked, 2, 'a result to save and a file outside the project are no design');
});
