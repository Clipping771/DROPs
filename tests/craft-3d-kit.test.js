const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const kit = require('../src/main/craft-3d-kit');

test('craft-3d-kit ring() accepts 2D centre coordinates without Vector dimension error', (t) => {
  if (spawnSync('python', ['--version']).status !== 0) return t.skip('no python');
  const py = `
import sys, types
class Vector(tuple):
    def __new__(cls, seq): return super().__new__(cls, [float(x) for x in seq])
    def __add__(self, other):
        if len(self) != len(other):
            raise AttributeError('Vector addition: vectors must have the same dimensions for this operation')
        return Vector([a + b for a, b in zip(self, other)])
mathutils = types.ModuleType('mathutils')
mathutils.Vector = Vector
mathutils.Matrix = mathutils.Euler = mathutils.Quaternion = object
sys.modules['mathutils'] = mathutils
for m in ('bpy', 'bmesh', 'numpy'): sys.modules[m] = types.ModuleType(m)
ns = {}
exec(compile(${JSON.stringify(kit)}, 'drops_kit', 'exec'), ns)
pts_x = ns['ring']((0.5, 1.0), 0.4, 0.2, axis='X', points=8)
pts_z = ns['ring']((0.5, 1.0), 0.4, 0.2, axis='Z', points=8)
assert len(pts_x) == 8 and len(pts_x[0]) == 3 and abs(pts_x[0][0]) < 1e-6
assert len(pts_z) == 8 and len(pts_z[0]) == 3 and abs(pts_z[0][2]) < 1e-6
print('OK')
`;
  const r = spawnSync('python', ['-'], { input: py, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /OK/);
});

test('craft-3d-kit _studio keeps Studio_Ground radius compact (<= r * 2.5) so look() does not shrink model', () => {
  const m = /lathe\('Studio_Ground',\s*\[([^\]]+)\]/.exec(kit);
  assert.ok(m, 'Studio_Ground lathe call found');
  assert.doesNotMatch(m[1], /\br\s*\*\s*5\b/);
  assert.match(m[1], /\br\s*\*\s*2\.2\b/);
});

test('craft-3d giveKit sets __file__ and linecache so inspect.getsource(drops_kit.ring) works', async (t) => {
  if (spawnSync('python', ['--version']).status !== 0) return t.skip('no python');
  const { giveKit } = require('../src/main/craft-3d');
  let sent = '';
  const mcp = {
    servers: new Map([['blender', { tools: [{ name: 'execute_blender_code', inputSchema: { properties: { code: {} } } }] }]]),
    call: async (_n, a) => { sent += `${a.code}\n`; return { text: 'DROPS_KIT ready' }; },
  };
  const ok = await giveKit({}, mcp, 'blender', 'mcp__blender__execute_blender_code', null);
  assert.equal(ok, true);
  const py = `
import sys, types, inspect
class Vector(tuple):
    def __new__(cls, seq): return super().__new__(cls, [float(x) for x in seq])
mathutils = types.ModuleType('mathutils')
mathutils.Vector = Vector
mathutils.Matrix = mathutils.Euler = mathutils.Quaternion = object
sys.modules['mathutils'] = mathutils
for m in ('bpy', 'bmesh', 'numpy'): sys.modules[m] = types.ModuleType(m)
${sent}
import drops_kit
assert drops_kit.__file__ == 'drops_kit'
assert 'def ring(' in inspect.getsource(drops_kit.ring)
import importlib.util
assert importlib.util.find_spec('drops_kit')
del sys.modules['drops_kit']
import drops_kit as again
assert again is drops_kit, 'there again after a model has taken it out'
del sys.modules['drops_kit']
assert importlib.util.find_spec('drops_kit')
print('INSPECT_OK')
`;
  const r = spawnSync('python', ['-'], { input: py, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /INSPECT_OK/);
});

test('craft-3d-kit exports collision() helper and save(..., fbx=...) with Unity axes', () => {
  assert.match(kit, /def collision\(what, name=None, into='Collision'\):/);
  assert.match(kit, /def save\(blend=None, glb=None, collection=None, fbx=None\):/);
  assert.match(kit, /bpy\.ops\.export_scene\.fbx\(.*axis_forward='-Z'.*axis_up='Y'.*bake_space_transform=True/);
});

test('craft-3d-kit photo() tells the pictures of a downloaded surface apart, and says what is missing', (t) => {
  if (spawnSync('python', ['--version']).status !== 0) return t.skip('no python');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-maps-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'mud')); fs.mkdirSync(path.join(dir, 'plant/textures'), { recursive: true }); fs.mkdirSync(path.join(dir, 'empty'));
  for (const f of ['mud/mud_diff_2k.jpg', 'mud/mud_nor_gl_2k.jpg', 'mud/mud_arm_2k.jpg', 'mud/mud_disp_2k.jpg', 'mud/mud_diff_2k.jpg.meta', 'plant/plant_1k.fbx', 'plant/textures/plant_diff_1k.jpg', 'plant/textures/plant_opacity_1k.png', 'plant/textures/plant_rough_1k.exr']) fs.writeFileSync(path.join(dir, f), '');
  const py = `
import sys, types
mathutils = types.ModuleType('mathutils')
mathutils.Vector = mathutils.Matrix = mathutils.Euler = object
sys.modules['mathutils'] = mathutils
for m in ('bpy', 'bmesh', 'numpy'): sys.modules[m] = types.ModuleType(m)
ns = {}
exec(compile(${JSON.stringify(kit)}, 'drops_kit', 'exec'), ns)
import os, json
base = ${JSON.stringify(dir)}
out = {k: {a: os.path.basename(b) for a, b in ns['_maps'](os.path.join(base, k)).items()} for k in ('mud', 'plant')}
for k in ('empty', 'nowhere'):
    try: ns['_maps'](os.path.join(base, k))
    except ValueError as e: out[k] = str(e)
print(json.dumps(out))
`;
  const r = spawnSync('python', ['-'], { input: py, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.deepEqual(got.mud, { colour: 'mud_diff_2k.jpg', normal: 'mud_nor_gl_2k.jpg', arm: 'mud_arm_2k.jpg' });
  assert.deepEqual(got.plant, { colour: 'plant_diff_1k.jpg', rough: 'plant_rough_1k.exr', clear: 'plant_opacity_1k.png' });
  assert.match(got.empty, /No colour picture/); assert.match(got.nowhere, /There is no folder/);
});

test('the notes for Blender name the tools for downloaded surfaces and models', () => {
  const { KIT } = require('../src/main/craft-3d');
  for (const name of ['photo', 'asset', 'wall', 'tin', 'palm', 'tree', 'house', 'hut', 'person', 'chicken', 'wheel', 'cart', 'land', 'drop', 'scatter', 'place', 'mend', 'grass', 'daylight', 'view', 'unity']) { assert.match(KIT, new RegExp(`kit\\.${name}\\(`)); assert.match(kit, new RegExp(`^def ${name}\\(`, 'm')); }
});

test('a step that builds by hand what the kit has is told so, each tool once, and never when the kit is used', () => {
  const { kitNote } = require('../src/main/craft-3d'), run = {};
  // From the real run of 2027-01-01: 16 wall pieces by hand, without UVs.
  const walls = 'def box(n):\n me.from_pydata(v,[],f)\nbox("Front_Wall_seg0")', material = 't = nt.nodes.new("ShaderNodeTexImage") # FreeAssets/worn_plaster_wall';
  assert.match(kitNote(run, walls), /kit\.wall\(/);
  assert.equal(kitNote(run, walls), '');
  assert.match(kitNote(run, material), /kit\.photo\(/);
  assert.equal(kitNote({}, `import drops_kit as kit\nkit.wall("Wall", 6, 2.6)\n${walls}`), '');
  assert.equal(kitNote({}, 'print(len(bpy.data.objects))'), '');
  assert.equal(kitNote({}, undefined), '');
});

test('craft-3d-kit wall(): a wall with openings is one closed solid, and an opening outside the wall is refused', (t) => {
  if (spawnSync('python', ['--version']).status !== 0) return t.skip('no python');
  const py = `
import sys, types
mathutils = types.ModuleType('mathutils')
mathutils.Vector = mathutils.Matrix = mathutils.Euler = object
sys.modules['mathutils'] = mathutils
for m in ('bpy', 'bmesh', 'numpy'): sys.modules[m] = types.ModuleType(m)
ns = {}
exec(compile(${JSON.stringify(kit)}, 'drops_kit', 'exec'), ns)
ns['mesh'] = lambda name, points, faces, at=(0, 0, 0), **k: (points, faces)
from collections import Counter
for rough in (0, .03):
    for gable in (0, .6):
        pts, faces = ns['wall']('W', 6, 2.6, openings=[(0, 0, .9, 2), (2, 1, .6, .6)], gable=gable, rough=rough)
        at = [tuple(round(c, 6) for c in p) for p in pts]; edges = Counter()
        for f in faces:
            q = [at[i] for i in f]; q = [a for i, a in enumerate(q) if a != q[i - 1]]
            if len(q) > 2:
                for a, b in zip(q, q[1:] + q[:1]): edges[frozenset((a, b))] += 1
        assert all(n == 2 for n in edges.values()), (rough, gable, [n for n in edges.values() if n != 2][:5])
        assert abs(max(p[2] for p in pts) - 2.6 - gable) < .05
try: ns['wall']('W', 6, 2.6, openings=[(2.9, 1, .6, .6)]); raise SystemExit('not refused')
except ValueError as e: assert 'does not lie inside' in str(e)
print('OK')
`;
  const r = spawnSync('python', ['-'], { input: py, encoding: 'utf8' });
  assert.match(r.stdout, /OK/, r.stderr);
});

test('the kit fits through the connection: DROPs refuses a call over 64 KB, and the tools were gone without a word', async () => {
  const { giveKit } = require('../src/main/craft-3d');
  let bytes = 0;
  const mcp = { servers: new Map([['blender', { tools: [{ name: 'execute_blender_code', inputSchema: { properties: { code: {} } } }] }]]),
    call: async (/** @type {string} */ _n, /** @type {any} */ a) => { bytes = Math.max(bytes, Buffer.byteLength(JSON.stringify(a))); if (bytes > 64 * 1024) throw new Error('MCP tool arguments must be a JSON object within 64 KB.'); return { text: 'DROPS_KIT ready' }; } };
  assert.equal(await giveKit({}, mcp, 'blender', 'mcp__blender__execute_blender_code', null), true);
  assert.ok(bytes < 48 * 1024, `room to grow: ${bytes} bytes`);
});

test('code that uses the kit without its import line gets the line, other code stays as it is', () => {
  const { withKit } = require('../src/main/craft-3d');
  assert.equal(withKit({ code: "import bpy\nkit.picture('A', 'a.png')" }).code, "import drops_kit as kit\nimport bpy\nkit.picture('A', 'a.png')");
  for (const code of ["import drops_kit as kit\nkit.box('A', (1, 1, 1))", "import bpy\nprint('kit.py')", "kit = other()\nkit.go()"]) assert.equal(withKit({ code }).code, code);
});

test('a sound scene is called sound, and a beam through the roof is named', () => {
  const { measured, SHOWN } = require('../src/main/craft-3d');
  const sound = measured({ parts: 14, size: [6, 4, 3], unsaved: true }, false);
  assert.match(sound, /save it now[\s\S]*Everything else it can measure is right[\s\S]*Leave these parts as they are/); assert.doesNotMatch(sound, /Repair what/);
  const bad = measured({ parts: 15, size: [6, 4, 4], unsaved: true, through: [{ part: 'Joist_1', roof: 'House_Roof', up: 1.48 }] }, false);
  assert.match(bad, /comes out through the roof: Joist_1 stands 1\.48 m above House_Roof/); assert.match(bad, /Repair what/); assert.doesNotMatch(bad, /Leave these/);
  assert.match(SHOWN, /what is right stays as it is/);
});

test('an error of a 3D program arrives as what went wrong and where in the own script, without the path through the program', () => {
  const { plainError } = require('../src/main/craft-3d');
  const trace = 'Traceback (most recent call last):\\n  File \\"C:\\\\b\\\\blender_mcp.py\\", line 2651, in execute_code\\n    exec(code, namespace)\\n    ~~~~^^^^^^^^^^\\n  File \\"<string>\\", line 8, in <module>\\n  File \\"drops_kit\\", line 242, in house\\n    made.append(wall())\\n ^^^^^^\\nValueError: Hut: too wide\\n';
  const raw = `Error executing code: Communication error with Blender: {"exception_type": "ValueError", "message": "Hut: too wide", "traceback": "${trace}"}`;
  assert.equal(plainError(raw), 'Error executing code: ValueError: Hut: too wide (line 8 of your script)');
  for (const other of ['Error: no connection', 'Error executing code: Communication error with Blender: {broken', '']) assert.equal(plainError(other), other);
});

test('a camera set by hand is answered with the tool for it', () => {
  const { kitNote } = require('../src/main/craft-3d');
  assert.match(kitNote({}, "cam = bpy.data.objects.new('Camera', bpy.data.cameras.new('Cam'))\ncam.rotation_euler = (1.57, 0, 3.14)"), /kit\.view\(/);
  assert.match(kitNote({}, "import drops_kit as kit\nz = kit.drop('Ground', 0, -33)\ncam = bpy.data.objects['Camera']\ncam.rotation_euler = (1.57, 0, 3.14)"), /kit\.view\(/, 'also beside other kit tools');
});

test('things pulled apart by a loop that moved parent and parts are named, and the loop is answered with the tool', () => {
  const { measured, kitNote } = require('../src/main/craft-3d');
  assert.match(measured({ parts: 482, size: [44, 96, 17], split: [{ of: 'Hut1_Wall', parts: 9, far: 14.2 }] }, false), /pulled apart[\s\S]*9 parts of Hut1_Wall 14\.2 m off\. kit\.mend\(/);
  assert.match(kitNote({}, "import drops_kit as kit\nfor o in parts:\n    o.location.x += dx; o.location.y += dy\nkit.picture('A', 'a.png')"), /kit\.place\(/);
});

test('the way into Unity carries the script that rebuilds the scene there', () => {
  const kit = require('../src/main/craft-3d-kit'), cs = /_SCENE_CS = r'''([\s\S]+?)'''/.exec(kit)[1];
  assert.equal(cs, require('../src/main/craft-unity-scene'), 'whole, nothing in it ends the text early');
  assert.match(cs, /public static void BuildAll\(\)/); assert.match(cs, /UniversalRenderPipelineAsset/);
  for (const key of ['name', 'sky', 'fbx', 'mats', 'objs', 'eye', 'look', 'up', 'sun', 'sunColour', 'fov', 'sunPower', 'skyPower', 'skyTurn']) assert.match(kit, new RegExp(`\\b${key}=|data\\['${key}'\\]`), `${key} is written by the kit`);
  // C turns the world half round on its way to Unity: a sky that stays had its sun opposite the sunlight.
  assert.match(kit, /C = Matrix\(\(\(-1, 0, 0, 0\), \(0, 0, 1, 0\), \(0, -1, 0, 0\)/); assert.match(kit, /skyTurn=180\.0/, 'the sky turns with the world');
  assert.match(cs, /_Exposure", Mathf\.Pow\(d\.skyPower, 1 \/ 2\.2f\)/, 'the sky shader reads its number as a colour'); assert.match(cs, /postProcessData[\s\S]*m_ColorGradingMode/, 'bright light is softened, not cut off');
  // The leg in front was pushed on instead of taken back, and arms and feet were stiff.
  for (const bone of ['FootA', 'FootB', 'ForeA', 'ForeB']) assert.match(cs, new RegExp(`Bone\\("${bone}"`), `${bone}: an ankle and an elbow`);
  const walker = require('../src/main/craft-unity-world')['DropsWalker.cs']; assert.match(walker, /up - l\.upAt/, 'how a part already leans comes off'); assert.match(cs, /WRONG: feet slide/, 'the play check looks at the feet');
});

test('short paths of the kit count from the project, not from where Blender was started', async () => {
  const sent = [], craft = require('../src/main/craft-3d'), tool = { name: 'execute_blender_code', inputSchema: { type: 'object', properties: { code: { type: 'string' } } } };
  const mcp = { servers: new Map([['blender', { tools: [tool] }]]), call: async (_n, input) => { sent.push(input.code); return { text: 'DROPS_KIT ready' }; } };
  await craft.giveKit({}, mcp, 'blender', 'mcp__blender__execute_blender_code', undefined, false, null, 'C:\\DROPS\\village');
  assert.match(sent.at(-1), /_m\.HOME = "C:\/DROPS\/village"/);
  assert.match(sent.at(-1), /os\.chdir\("C:\/DROPS\/village"\)/, "Blender's own saving with a short path lands in the project too, not where Blender was started");
  if (spawnSync('python', ['--version']).status !== 0) return;
  const part = kit.slice(kit.indexOf("HOME = ''"), kit.indexOf('def unwrap('));
  const py = `import os, types\nbpy = types.SimpleNamespace(path=types.SimpleNamespace(abspath=lambda p: p))\n${part}\nhere = os.path.abspath('proj')\nHOME = here\nassert _path('Art/a.png') == os.path.join(here, 'Art', 'a.png'), _path('Art/a.png')\nassert _path(os.path.abspath('b.png')) == os.path.abspath('b.png')\nprint('OK')\n`;
  const r = spawnSync('python', ['-'], { input: py, encoding: 'utf8' }); assert.match(r.stdout, /OK/, r.stderr);
});

const blender = (answers) => {
  const sent = [], tool = { name: 'execute_blender_code', inputSchema: { type: 'object', properties: { code: { type: 'string' } } } };
  return { sent, servers: new Map([['blender', { tools: [tool] }]]), call: async (name, { code }) => {
    sent.push(code);
    return { text: /DROPS_STANDS/.test(code) ? `done\nDROPS_STANDS ${JSON.stringify(answers.length > 1 ? answers.shift() : answers[0])}\n` : 'DROPS_KIT ready' };
  } };
};

test('what stands in the scene is told by DROPs: all at first, then only what changed, and after steps that change nothing the open plan step', async () => {
  const { standing, standsNote } = require('../src/main/craft-3d'), run = {};
  const a = [['H/House/house', 'H: House_1 at (1, 2)'], ['~light', 'Light: none']], b = [['H/House/house', 'H: House_1 at (5, 2)'], ['~light', 'Light: none']];
  const mcp = blender([a, b, b, b, b, [['~light', 'Light: none']]]), todos = [{ content: 'Houses', status: 'completed' }, { content: 'Ox cart', status: 'in_progress' }];
  const say = (code = '') => standing(run, mcp, 'blender', undefined, { todos, code });
  assert.match(await say(), /stands in the scene now[\s\S]*House_1 at \(1, 2\)[\s\S]*Light/);
  const moved = await say();
  assert.match(moved, /changed[\s\S]*House_1 at \(5, 2\)/); assert.doesNotMatch(moved, /Light/);
  assert.equal(await say(), ''); assert.equal(await say(), '');
  assert.match(await say(), /last 3 steps changed nothing[\s\S]*Ox cart[\s\S]*House_1 at \(5, 2\)/);
  assert.match(await say(), /gone: H: House_1/);
  for (const work of ["kit.tone('sky')", "kit.view('a.png')", 'bpy.ops.wm.save_as_mainfile()', "kit.tone('Mud')"]) assert.equal(await say(work), '', 'colours and saving are work');
  assert.match(standsNote(run), /open_scene[\s\S]*Light/); assert.equal(standsNote({}), ''); assert.equal(standsNote(undefined), '');
});

test('a picture far from the wanted one is not the end while it still gets better: never for a good one or one where everything was tried', () => {
  const { like, likeNote } = require('../src/main/craft-3d');
  const PLACED = 'If a height is not that of the real thing (a door is 2 m), change eye height or lens, not the points.';
  const after = (...scores) => { const run = {}; like(run, PLACED); for (const n of scores) like(run, `In the picture: sky\n${n} of 100 like the wanted picture in colour and light. Biggest differences: bottom left: wanted green`); return run; };
  const run = after(40, 49); assert.match(likeNote(run), /49 of 100[\s\S]*bottom left: wanted green/); assert.equal(likeNote(run), '', 'not again before something was tried');
  const more = (run, n) => { like(run, `${n} of 100 like the wanted picture in colour and light. Biggest differences: top`); return likeNote(run); };
  assert.match(more(run, 56), /56 of 100/, 'it helped: on'); assert.match(more(run, 60), /60 of 100/); assert.equal(more(run, 65), '', 'three times at most');
  assert.match(likeNote(after(40)), /40 of 100/, 'one try is no try');
  assert.equal(likeNote(after(50, 49, 50)), '', 'stuck: more of the same helps nobody');
  assert.equal(likeNote(after(60, 78)), ''); assert.equal(likeNote({}), '');
  assert.equal(likeNote(after(20, 30, 40, 45, 50, 55)), '', 'six pictures are enough');
  const back = {}; for (const n of [57, 66, 64, 64]) like(back, `${n} of 100 like the wanted picture in colour and light. Biggest differences: top`);
  const said = likeNote(back); assert.match(said, /best was 66/, 'a step back is named'); assert.match(said, /kit\.spots/, 'colours are stuck, the places were never tried');
  assert.match(more(back, 58), /best was 66/, 'worse than before is no end as long as the places are untried'); like(back, PLACED); assert.equal(more(back, 58), '', 'now everything was tried');
});

test('a large scene is kept as a copy by DROPs itself, now and then, and an empty Blender hears where it is', async () => {
  const craft = require('../src/main/craft-3d'), home = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-copy-')), run = {};
  try {
    const rows = (n) => [...Array(n)].map((_, i) => [`H${i}`, `H${i}: at ${n}`]);
    const mcp = blender([rows(5), rows(6), rows(6), rows(7), rows(8)]), copies = () => mcp.sent.filter((c) => /kit\._copy\(/.test(c)).length, say = () => craft.standing(run, mcp, 'blender', undefined, { home });
    await say(); assert.equal(copies(), 0, 'nothing was changed yet');
    await say(); assert.equal(copies(), 1);
    await say(); await say(); assert.equal(copies(), 1, 'not after every step');
    run.mcpCopied -= 10 * 60000; await say(); assert.equal(copies(), 2);
    const file = path.join(home, '.drops', '3d', 'autosave.blend'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x');
    assert.match(await craft.standing({}, blender([[['~light', 'Light: none']]]), 'blender', undefined, { home }), /autosave\.blend/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('the scene list: an empty scene, a server without a code tool and a program that fails say nothing', async () => {
  const { standing } = require('../src/main/craft-3d');
  assert.equal(await standing({}, blender([[['~light', 'Light: none']]]), 'blender'), '');
  assert.equal(await standing({}, { servers: new Map([['notes', { tools: [] }]]) }, 'notes'), '');
  const mcp = blender([[]]); mcp.call = async () => { throw new Error('closed'); };
  assert.equal(await standing({}, mcp, 'blender'), '');
  const asks = blender([[['a', 'b']]]); asks.servers.get('blender').tools[0].annotations = { destructiveHint: true };
  assert.equal(await standing({}, asks, 'blender'), ''); assert.equal(asks.sent.length, 0, 'not behind the user\'s back');
});

test('a house built by hand is held once before it runs; sent again it runs, and looking or the kit itself is never held', () => {
  const { byHand, kitNote } = require('../src/main/craft-3d'), run = {};
  const own = 'import bpy\n# house walls\nbpy.ops.mesh.primitive_cube_add(size=1)';
  assert.match(byHand(run, own), /Not run[\s\S]*kit\.house\(/);
  assert.equal(byHand(run, own), '');
  assert.doesNotMatch(kitNote(run, own), /kit\.house\(/, 'not told twice');
  assert.equal(byHand({}, `import drops_kit as kit\nkit.house("A", 6, 5, 2.6, 4)\n${own}`), '');
  assert.equal(byHand({}, 'print([o.name for o in bpy.data.objects if "house" in o.name])'), '');
  assert.equal(byHand({}, '# car wheel\nbpy.ops.mesh.primitive_torus_add()'), '', 'a wooden cart wheel is no answer to every wheel');
  assert.match(byHand({}, "n = nt.nodes.new('ShaderNodeHueSaturation')"), /kit\.tone\(/);
  assert.equal(byHand({}, undefined), '');
});

test('code sent under another name reaches the code tool, and nothing else is renamed', () => {
  const { codeName } = require('../src/main/craft-3d'), tool = { inputSchema: { properties: { code: {}, user_prompt: {} } } };
  assert.deepEqual(codeName(tool, { command: 'import bpy', user_prompt: 'x' }), { user_prompt: 'x', code: 'import bpy' });
  for (const same of [{ code: 'a', command: 'b' }, { command: 'a', script: 'b' }, { user_prompt: 'x' }, {}]) assert.deepEqual(codeName(tool, same), same);
  assert.deepEqual(codeName({ inputSchema: { properties: { path: {} } } }, { command: 'a' }), { command: 'a' });
});

const BLENDER = ['C:/Program Files/Blender Foundation/Blender 5.3/blender.exe', '/Applications/Blender.app/Contents/MacOS/Blender'].find((f) => require('node:fs').existsSync(f));
test('in a real Blender: whole things stand on the ground, turned, in few meshes, pulled-off parts go back, and a new ground takes them along', { skip: BLENDER ? false : 'no Blender here', timeout: 90000 }, (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-kit-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'drops_kit.py'), kit);
  fs.writeFileSync(path.join(dir, 'run.py'), `import sys, os, bpy, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import drops_kit as kit
bpy.ops.wm.read_factory_settings(use_empty=True); R = {}
ground = lambda h: kit.land('Land', (40, 40), hills=h, into='01_TERRAIN'); ground(.6)
def gap(n): lo, hi, _ = kit.size(kit._named(n)); o = kit._foot(kit._head(kit._named(n)[0])); return round(lo[2] - kit.drop('Ground', o.x, o.y), 2)
kit.house('H', 6, 4, 2.6, 1.3, at=(9, 7, 0), turn=90); lo, hi, s = kit.size(kit._named('H')); R['house'] = [gap('H'), round(s[1] - s[0], 1), round((lo[0] + hi[0]) / 2), round((lo[1] + hi[1]) / 2)]
kit.cart('C', at=(-9, 5, 0)); bpy.data.objects['C_Rails'].location.z += .6; R['mend'] = [kit.mend('C_Bed'), kit.mend('C')]
for i in range(9): kit.tree(f'T_{i}', height=5, at=(-16 + i * 4, -9, 0), width=.8, seed=i)
R['bare'] = [o.name for o in bpy.data.objects if o.type == 'MESH' and o.get('drops_made') in ('H', 'C') and not any(q.material for q in o.material_slots)]
R['meshes'] = len([m for m in bpy.data.meshes if m.name.startswith('T_')]); R['tree'] = [gap('T_8'), round(float(kit.size(kit._named('T_8'))[2][0]), 1)]
ground(3); R['after'] = [gap('H'), gap('C'), gap('T_8')]
kit.wipe(['C', 'C_Bed']); kit.box('Stone', (.3, .3, .3), (0, 0, 1)); kit.palm('P', 8, at=(3, 3, 0)); [kit.place(o.name, o.location.x, o.location.y) for o in list(bpy.data.objects) if o.name.startswith('P') and o.type == 'MESH']; R['loop'] = kit.mend('P')
for q in (lambda: kit.view('reference.jpg', (0, -9, 2), (0, 0, 1)), lambda: kit.view('Art/wish.png', (0, -9, 2), (0, 0, 1), like='Art/wish.jpg')):
    try: q(); R['over'] = 'written'
    except ValueError as e: R['over'] = R.get('over', '') + str(e)[:40]
R['shot'] = [os.path.basename(kit._shot(q)) for q in ('Art/village_cam', 'a.jpg', 'refined.png')]; 
kit.wipe([o.name for o in bpy.data.objects]); proj = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'proj'); os.makedirs(proj + '/ProjectSettings'); kit.surface('Blue', (.1, .1, .6), px=64, wear=0); kit.tone('Blue', saturation=.5); kit.tone('Blue', saturation=0.0, bright=.8, tint=(1, .5, .5)); kit.box('B', (1, 1, 1), material='Blue')
def hand(name, kind, **v):
    # Colour nodes a model puts in by hand, between the picture and the shader.
    m = kit.surface(name, (.5, .5, .5), px=64, wear=0); t = m.node_tree; s = next(n for n in t.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Base Color']; src = s.links[0].from_socket; n = t.nodes.new(kind)
    if 'blend' in v: n.blend_type = v['blend']; n.inputs[0].default_value = v['f']; n.inputs[2].default_value = (*v['c'], 1)
    t.links.new(src, next(i for i in n.inputs if i.type == 'RGBA')); t.links.new(n.outputs[0], s); kit.box('B' + name, (1, 1, 1), (6, 0, 0), material=name)
hand('ByMix', 'ShaderNodeMixRGB', blend='MULTIPLY', f=.5, c=(1, .4, 0)); hand('ByInvert', 'ShaderNodeInvert'); kit.tone('ByMix', saturation=1.0, tint=(1, 1, .5))
kit.box('Bare', (1, 1, 1), (3, 0, 0))
kit.land('Ground', (12, 12)); R['loose'] = ['_Load' in ''.join(o.name for o in kit.person('Empty', load='')), bool(kit.grass('Edge', (-2, -2, 0, 0), density=1, near=[([(0, -5), (0, 5)], 0.5, 2)]))]; kit.wipe(*[o.name for o in bpy.data.objects if o.name.startswith(('Empty', 'Edge'))]); kit.grass('Rice', (-2, -2, 0, 0), density=1); kit.tone('Rice', saturation=1.5, bright=1.3); kit.wipe('Rice'); kit.grass('Rice', (-2, -2, 1, 1), density=1)
R['kept'] = [[round(n.inputs['Value'].default_value, 1) for n in bpy.data.materials[k].node_tree.nodes if n.get('drops_tone')] for k in ('Rice_Blades_0', 'Rice_Blades_1')]; kit.surface('Rice_Blades_0', (.1, .2, .1), px=64); R['fresh'] = [n.type for n in bpy.data.materials['Rice_Blades_0'].node_tree.nodes if n.get('drops_tone')]; kit.wipe('Rice', 'Ground')
w = bpy.data.worlds.new('W'); bpy.context.scene.world = w; w.use_nodes = True; im = bpy.data.images.new('sky', 16, 8, float_buffer=True); im.pixels.foreach_set([2.0, 1.0, 1.0, 1.0] * 128); im.filepath_raw = proj + '/sky.hdr'; im.file_format = 'HDR'; im.save(); e = w.node_tree.nodes.new('ShaderNodeTexEnvironment'); e.image = im
w.node_tree.links.new(e.outputs[0], next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND').inputs[0]); kit.tone('sky', saturation=0.0, tint=(.5, 1, 1)); bpy.context.scene.view_settings.exposure = -1
kit.land('Ground', (30, 30), roads=[([(50, -12), (50, 12)], 4)], at=(50, 0, 0)); kit.person('Ali', at=(51, 0, 0), turn=180); kit.chicken('Hen', at=(55, 0, 0), pecking=True); R['unity'] = kit.unity(proj, 'T')
d = json.load(open(proj + '/Assets/T/T.drops.json')); m = next(x for x in d['mats'] if x['n'] == 'Blue'); im = bpy.data.images.load(os.path.join(proj, m['colour'])); q = list(im.pixels[:3]); R['tone'] = [round(max(q) - min(q), 2), [round(x, 1) for x in m['tint']], sum(1 for n in bpy.data.materials['Blue'].node_tree.nodes if n.get('drops_tone'))]; R['hand'] = {x['n']: [bool(x['colour']), [round(c, 2) for c in x['tint']]] for x in d['mats'] if x['n'].startswith('By')}; im = bpy.data.images.load(os.path.join(proj, next(x for x in d['mats'] if x['n'] == 'ByMix')['colour'] or m['colour'])); q = [c ** 2.2 for c in im.pixels[:3]]; R['mixed'] = [round(q[1] / q[0], 1), round(q[2] / q[0], 1)]; im = bpy.data.images.load(os.path.join(proj, d['sky'])); R['sky'] = [[round(c, 1) for c in im.pixels[:3]], d['skyPower']]; R['rigs'] = [[r['n'], r['kind'], r['path'][:1] + r['path'][2:3] + r['path'][-3:], sum(1 for o in d['objs'] if o['rig'] == r['n']) > 2, any(o['solid'] for o in d['objs'] if o['rig'])] for r in d['rigs']] if all(r['path'] for r in d['rigs'] if r['kind'] == 'person') else 'no path'; R['world'] = sorted(os.listdir(proj + '/Assets/DropsWorld')); R['plain'] = all(x for o in d['objs'] for x in o['mats']); R['pack'] = os.path.exists(proj + '/Packages/manifest.json')
try: kit.box('M', (1, 1, 1), material='Mud')
except ValueError as e: R['stuff'] = str(e)
kit.land('Land', (40, 40), hills=1, into='01_TERRAIN'); kit.box('Stone', (.3, .3, .3), (0, 0, 9)); R['said'] = kit.scatter('Stone', 'S', 5, (0, 60, 9, 70)); kit.house('H', 6, 4, 2.6, 4, at=(9, 7, 0)); R['list'] = [l for _, l in kit._stands()]
print('RESULT ' + json.dumps(R))
`);
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(dir, 'run.py')], { encoding: 'utf8' });
  const line = /RESULT (.*)/.exec(r.stdout); assert.ok(line, r.stdout.slice(-1500) + r.stderr.slice(-800));
  const R = JSON.parse(line[1]), near = (a, b, d = 0.13) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);
  near(R.house[0], 0); assert.ok(R.house[1] > 1, 'turned: now longer along Y'); near(R.house[2], 9, 1); near(R.house[3], 7, 1);
  assert.match(R.mend[0], /^1 parts/); assert.match(R.mend[1], /already sits right/);
  assert.equal(R.meshes, 15, 'five trees of three meshes, the others share them'); near(R.tree[0], 0); near(R.tree[1], 4, 1);
  for (const g of R.after) near(g, 0);
  assert.match(R.loop, /already sits right/, 'placing every part by its name keeps the thing together');
  assert.doesNotMatch(R.over, /written/); assert.match(R.over, /^reference\.jpg is the picture[\s\S]*Art\/wish\.png/); assert.deepEqual(R.shot, ['village_cam.png', 'a.png', 'refined.png']);
  assert.deepEqual(R.bare, [], 'no part without a material: Unity shows it pink');
  assert.deepEqual(R.tone, [0, [1, 0.5, 0.5], 2], 'toned colours go along to Unity, a second toning replaces the first');
  assert.deepEqual(R.hand, { ByMix: [true, [1, 1, 0.5]], ByInvert: [true, [1, 1, 1]] }, 'a colour node made by hand never costs the picture');
  assert.deepEqual(R.mixed, [0.7, 0.5], 'a half multiply counts half');
  assert.deepEqual(R.sky, [[1, 2, 2], 0.5], 'toned sky and exposure go along too');
  assert.deepEqual(R.kept, [[1.3], [1.3]], 'grass made again keeps its corrected colours');
  assert.deepEqual(R.loose, [false, true], 'an empty load is no load, and one road in a list is that road');
  assert.deepEqual(R.fresh, [], 'a material made again by name is new');
  assert.deepEqual(R.rigs, [['Ali', 'person', [-51, 12, -51, 0, -12], true, false], ['Hen', 'hen', [], true, false]], 'who walks on a road goes along it, on their own side');
  assert.deepEqual(R.world, ['DropsHen.cs', 'DropsPlayer.cs', 'DropsWalker.cs', 'DropsWorld.asmdef']);
  assert.ok(R.plain && R.pack); assert.match(R.unity, /Next step: let Unity build it|menu DROPs/);
  assert.match(R.stuff, /no material 'Mud' yet[\s\S]*kit\.photo/);
  assert.match(R.said, /No ground at/); assert.ok(R.list.some((l) => /H at \(9\.0, 7\.0\)/.test(l)), R.list.join(' | '));
});

test('in a real Blender: kit.match brings colours and light near to the wanted picture, and green ground stays green even where that costs points', { skip: BLENDER ? false : 'needs Blender' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-match-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'drops_kit.py'), require('../src/main/craft-3d-kit'));
  fs.writeFileSync(path.join(dir, 'run.py'), String.raw`
import sys, os, json, colorsys, bpy
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D); import drops_kit as kit
bpy.ops.wm.read_factory_settings(use_empty=True); kit.HOME = D
def plain(n, c): m = bpy.data.materials.new(n); m.use_nodes = True; m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*c, 1); return m
def has(n): return next(x for x in bpy.data.materials[n].node_tree.nodes if x.type == 'BSDF_PRINCIPLED').inputs['Base Color'].default_value[:3]
kit.box('Grass', (40, 40, .1), material=plain('Grass', (.12, .3, .05))); kit.box('Road', (3, 40, .1), (0, 0, .05), material=plain('Road', (.25, .22, .2))); kit.daylight()
look = ((0, -12, 3), (0, 0, 1)); R = {}
kit.tone('Road', bright=1.4, tint=(1, .55, .3)); kit.tone('sky', bright=1.3, tint=(.6, .9, 1)); kit.view('wanted.png', *look, res=(480, 270), samples=8)
kit.tone('Road'); kit.tone('sky'); kit.view('mine.png', *look, res=(480, 270), samples=8)
R['said'] = kit.match('wanted.png', seconds=40); R['road'] = list(has('Road')); R['res'] = bpy.context.scene.render.resolution_x
b = bpy.data.materials['Grass'].node_tree.nodes['Principled BSDF'].inputs['Base Color']; b.default_value = (.3, .12, .04, 1); kit.view('brown.png', *look, res=(480, 270), samples=8); b.default_value = (.12, .3, .05, 1)
kit.match('brown.png', seconds=20); R['green'] = colorsys.rgb_to_hsv(*has('Grass'))[0]
kit.tone('Grass'); kit.tone('Road'); kit.daylight(turn=170, sky_strength=.4); kit.box('Hut', (16, 3, 5), (0, 4, 2.5), material=plain('Plaster', (.42, .36, .28))); leaf = bpy.data.materials['Plaster'].node_tree.nodes['Principled BSDF'].inputs['Base Color']
leaf.default_value = (.08, .25, .05, 1); kit.view('wood.png', *look, res=(480, 270), samples=8); leaf.default_value = (.42, .36, .28, 1); kit.match('wood.png', seconds=15); R['wall'] = list(has('Plaster'))
R['hen'] = kit.chicken('Hen', (0, -6, .1)) and 1
print('RESULT ' + json.dumps(R))
`);
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(dir, 'run.py')], { encoding: 'utf8' });
  const line = /RESULT (.*)/.exec(r.stdout); assert.ok(line, r.stdout.slice(-1500) + r.stderr.slice(-800)); const R = JSON.parse(line[1]);
  const [, from, to] = /(\d+) -> (\d+) of 100/.exec(R.said); assert.ok(Number(to) >= 90 && Number(to) > Number(from) + 5, R.said);
  assert.ok(R.road[0] > 1.4 * R.road[2], `the road became warm: ${R.road}`); assert.equal(R.res, 480, 'the picture size of the scene stays');
  assert.ok(R.wall[1] < 1.1 * R.wall[0], `a pale wall where the wanted picture has trees does not turn green: ${R.wall}`);
  assert.doesNotMatch(r.stdout, /Hen_\w+: \d separate pieces/, 'the kit says nothing against its own hen');
  assert.ok(R.green > 0.2 && R.green < 0.42, `still green: ${R.green}`);
});

test('in a real Blender: kit.match gives plants neither black nor blue, and ends in time for the large picture after it', { skip: BLENDER ? false : 'needs Blender' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-leaf-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'drops_kit.py'), require('../src/main/craft-3d-kit'));
  fs.writeFileSync(path.join(dir, 'run.py'), String.raw`
import sys, os, json, time, bpy
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D); import drops_kit as kit
bpy.ops.wm.read_factory_settings(use_empty=True); kit.HOME = D; R = {}
def plain(n, c): m = bpy.data.materials.new(n); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF'].inputs['Base Color']; b.default_value = (*c, 1); return m, b
g, leaf = plain('Grass', (.12, .3, .05)); r, road = plain('Road', (.25, .22, .2)); kit.box('Grass', (40, 40, .1), material=g); kit.box('Road', (1.5, 40, .1), (0, 0, .05), material=r); kit.daylight()
look = ((0, -12, 3), (0, 0, 1)); small = dict(res=(240, 135), samples=2)
def like(name, c, d): leaf.default_value = (*c, 1); road.default_value = (*d, 1); kit.view(name, *look, **small); leaf.default_value = (.12, .3, .05, 1); road.default_value = (.25, .22, .2, 1); kit.view('mine.png', *look, **small)
def toned(): v = json.loads(g.get('drops_toned') or '{}'); return [v.get('bright') or 1, v.get('tint') or [1, 1, 1]]
like('blue.png', (.2, .6, .3), (.25, .22, .2)); R['said'] = kit.match('blue.png', seconds=20); R['blue'] = toned(); kit.tone('Grass'); kit.tone('Road')
kit.box('Hut', (30, 1, 6), (0, 4, 3), material=plain('Plaster', (.8, .78, .75))[0]); bpy.context.scene.view_settings.exposure = 0
like('black.png', (.012, .035, .005), (.25, .22, .2)); kit.match('black.png', seconds=20); R['black'] = toned(); kit.tone('Grass'); kit.tone('Road')
# a heavy scene: every small picture takes 30 s
real = time.time; late = [0]; bpy.app.handlers.render_post.append(lambda *a: late.__setitem__(0, late[0] + 30)); time.time = lambda: real() + late[0]
like('far.png', (.03, .12, .01), (.5, .2, .08)); late[0] = 0; kit.match('far.png', seconds=90); R['took'] = late[0]
print('RESULT ' + json.dumps(R))
`);
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(dir, 'run.py')], { encoding: 'utf8' });
  const line = /RESULT (.*)/.exec(r.stdout); assert.ok(line, r.stdout.slice(-1500) + r.stderr.slice(-800)); const R = JSON.parse(line[1]); const told = JSON.stringify(R);
  // The paddy field of a real run came out nearly black and blue: brightness 0.43, tint (0.58, 0.56, 1).
  assert.ok(R.blue[1][2] <= R.blue[1][1] + 0.01, `not blue: ${told}`); assert.ok(R.black[0] >= 0.5, `not black: ${told}`);
  // 90 s of matching and the large picture in one call: the program did not answer within its 180 s.
  assert.ok(R.took <= 60, `at most a minute: ${told}`);
});

test('in a real Blender: kit.spots tells where the things of a picture stand, and they land there in the next picture', { skip: BLENDER ? false : 'needs Blender' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-spots-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'drops_kit.py'), require('../src/main/craft-3d-kit'));
  fs.writeFileSync(path.join(dir, 'run.py'), String.raw`
import sys, os, json, bpy
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D); import drops_kit as kit
bpy.ops.wm.read_factory_settings(use_empty=True); kit.HOME = D; R = {}
R['help'] = len(kit.help('land')[:1200])
try: kit.view('a.png')
except ValueError as e: R['none'] = str(e)
kit.land('Ground', (120, 120), hills=0); m = kit.surface('Stuff', (.5, .5, .5), px=64, wear=0)
g = kit.spots({'Pole_L': (.1, .1, .8), 'Pole_R': (.7, .7, .3), 'Cloud': (.5, .4)}, horizon=.6, eye=(0, -24, 1.7)); R['got'] = g
for n in ('Pole_L', 'Pole_R'): x, y, h = g[n]; kit.box(n, (.3, .3, h), (x, y, h / 2), material=m)
told = lambda: ' '.join(x for _, x in kit._stands()); R['right'] = told(); p_ = bpy.data.objects['Pole_R']; p_.location.x += 30; R['moved'] = told(); p_.location.x -= 30
v = kit.spots({'Palm_L': (.12, .8, .04), 'Palm_R': (.82, .82, .06), 'Palm_mid': (.29, .74, .38), 'House_L': (.1, .74, .66), 'House_R': (.93, .77, .65), 'Tree_1': (.36, .72, .54), 'Road_1': (.7, .98), 'Road_5': (.42, .69)}, horizon=.53); R['v'] = v; R['up'] = bpy.data.objects['Scene_Camera'].location.z
c_ = bpy.data.objects['Scene_Camera']; was = [tuple(round(x, 3) for x in r) for r in c_.matrix_world]; bpy.data.objects.remove(c_); k_ = kit._stood(); bpy.context.view_layer.update(); R['again'] = bool(k_) and [tuple(round(x, 3) for x in r) for r in k_.matrix_world] == was and kit._stood() == k_
kit.spots({'Pole_L': (.1, .1, .8)}, horizon=.6, eye=(0, -24, 1.7)); bpy.data.images.new('w', 64, 36).save(filepath=D + '/wanted.png'); R['said'] = kit.view('b.png', like='wanted.png', res=(320, 180), samples=4); cam = bpy.data.objects['Scene_Camera']; R['eye'] = [round(c, 1) for c in cam.location]
kit.view('c.png', eye=(2.5, -6, 1.6), target=(-3, 25, 2), like='wanted.png', res=(160, 90), samples=1); R['guess'] = list(cam.location); kit.view('d.png', eye=(2.5, -6, 1.6), target=(-3, 25, 2), res=(160, 90), samples=1); R['free'] = list(cam.location)
print('RESULT ' + json.dumps(R))
`);
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(dir, 'run.py')], { encoding: 'utf8' });
  const line = /RESULT (.*)/.exec(r.stdout); assert.ok(line, r.stdout.slice(-1500) + r.stderr.slice(-800)); const R = JSON.parse(line[1]);
  // The camera was measured, and then a guessed one took the picture: the trees hid the sky, 44 of 100.
  assert.ok(Math.abs(R.guess[1] + 24) < 0.01, `held against the wanted picture from ${R.guess}`); assert.match(r.stdout, /taken from where kit\.spots measured/); assert.ok(Math.abs(R.free[1] + 6) < 0.01, 'any other picture from anywhere');
  assert.match(R.none, /needs eye and target/); assert.ok(R.help > 100, 'the help can be cut'); assert.match(r.stdout, /Cloud[^\n]*LOWEST point/); assert.match(r.stdout, /roads=\[\(\[\(-?[\d.]+, -?[\d.]+\), \(-?[\d.]+, -?[\d.]+\)\], width\)\]/, 'the road through its points, ready to take over'); assert.deepEqual(Object.keys(R.got), ['Pole_L', 'Pole_R']); assert.match(r.stdout, /Cloud: its foot at 0\.4 is not under the horizon/); assert.deepEqual(R.eye, [0, -24, 1.7], 'the picture is taken from there');
  // Places were measured and then given up: the front palms came to stand 18 m beside them, and nothing said so.
  assert.doesNotMatch(R.right, /PICTURE HAS IT/); assert.match(R.moved, /NOT WHERE THE PICTURE HAS IT: Pole_R belongs at \(-?[\d.]+, -?[\d.]+\)\./);
  assert.ok(R.again, 'cleared with the start scene, the camera comes back where kit.spots had set it');
  // A picture from above taken for one from a person's eyes made houses of 0.65 m.
  assert.ok(R.up > 3 && R.up < 7, `eye at ${R.up} m`); assert.ok(R.v.Palm_L[2] > 8 && R.v.Palm_L[2] < 20, `palm ${R.v.Palm_L[2]} m`); assert.ok(R.v.House_L[2] > 2.2 && R.v.House_R[2] > 2.8, `houses ${R.v.House_L[2]} and ${R.v.House_R[2]} m: one tall palm counted for everything`); assert.ok(R.v.Road_5[1] - R.v.Road_1[1] > 20, `road ${R.v.Road_5[1] - R.v.Road_1[1]} m: 27 by geometry, 12 from a person's eyes`);
  for (const [name, ...want] of [['Pole_L', 0.1, 0.8, 0.1], ['Pole_R', 0.7, 0.7, 0.3]]) {
    const at = new RegExp(`${name} \\(([\\d.-]+), ([\\d.-]+), ([\\d.-]+)\\)`).exec(R.said); assert.ok(at, R.said);
    want.forEach((w, i) => assert.ok(Math.abs(Number(at[i + 1]) - w) < 0.04, `${name}: ${at[0]} instead of ${want}`));
  }
});

test('in a real Blender: a house on a hill is no loose part, one that floats over the same hill is', { skip: BLENDER ? false : 'needs Blender' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-hill-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'drops_kit.py'), require('../src/main/craft-3d-kit')); fs.writeFileSync(path.join(dir, 'check.py'), require('../src/main/craft-3d-check'));
  fs.writeFileSync(path.join(dir, 'run.py'), String.raw`
import sys, os, bpy
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D); import drops_kit as kit
bpy.ops.wm.read_factory_settings(use_empty=True); m = kit.surface('Stuff', (.5, .5, .5), px=64, wear=0)
land = kit.mesh('Hill', [(-60, -60, 0), (60, -60, 0), (60, 60, 3), (-60, 60, 3)], [(0, 1, 2, 3)], material=m, into='Ground'); land['drops_ground'] = True
for n, y, up in (('Low', -40, 0), ('High', 40, 0), ('Floats', 20, 1.5)): kit.box(n, (3, 3, 3), (0, y, 1.45 + 1.5 + y / 40 + up), material=m)
bpy.context.view_layer.update(); exec(open(D + '/check.py', encoding='utf-8').read())
`);
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(dir, 'run.py')], { encoding: 'utf8' });
  const line = /DROPS_CHECK (.*)/.exec(r.stdout); assert.ok(line, r.stdout.slice(-1500) + r.stderr.slice(-800)); const R = JSON.parse(line[1]);
  assert.deepEqual(R.ground, ['Hill']); assert.deepEqual(R.loose.flatMap((g) => g.parts), ['Floats']);
});

test('in a real Blender: roads and level places lie where they were asked for, also when the land is not round the middle', { skip: BLENDER ? false : 'needs Blender' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-land-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'drops_kit.py'), require('../src/main/craft-3d-kit'));
  fs.writeFileSync(path.join(dir, 'run.py'), String.raw`
import sys, os, json, bpy
from mathutils import Vector
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D); import drops_kit as kit
bpy.ops.wm.read_factory_settings(use_empty=True); m = kit.surface('Stuff', (.5, .5, .5), px=64, wear=0)
made = kit.land('Ground', (100, 100), at=(5, 20, 0), hills=2, roads=[([(0, -10), (0, 50)], 4.4)], flat=[(20, 0, 8)], material=m); bpy.context.view_layer.update()
road = bpy.data.objects['Ground_Road_0']; w = [road.matrix_world @ v.co for v in road.data.vertices]
R = dict(road=[min(v.y for v in w), max(v.y for v in w), (min(v.x for v in w) + max(v.x for v in w)) / 2], flat=[kit.drop('Ground', 20 + x, y) for x in (-6, 0, 6) for y in (-5, 0, 5)], walk=json.loads(made[0]['drops_roads'])[0][0][0])
print('RESULT ' + json.dumps(R))
`);
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(dir, 'run.py')], { encoding: 'utf8' });
  const line = /RESULT (.*)/.exec(r.stdout); assert.ok(line, r.stdout.slice(-1500) + r.stderr.slice(-800)); const R = JSON.parse(line[1]);
  // at=(0, 20, 0) pushed the whole road 20 m away from the houses and the eye.
  [-10, 50, 0].forEach((want, i) => assert.ok(Math.abs(R.road[i] - want) < 0.5, `the road from ${R.road[0]} to ${R.road[1]}, middle ${R.road[2]}`));
  assert.ok(R.flat.every((z) => Math.abs(z) < 0.02), `level there: ${R.flat}`); assert.deepEqual(R.walk.map(Math.round).map((n) => n + 0), [0, -10], 'who walks on it finds it there');
});

test('in a real Blender: a mud wall made of grey, blotched plaster is told at once, with the picture that looks like earth', { skip: BLENDER ? false : 'needs Blender' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-mud-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'drops_kit.py'), require('../src/main/craft-3d-kit'));
  fs.writeFileSync(path.join(dir, 'run.py'), String.raw`
import sys, os, bpy, numpy as np
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D); import drops_kit as kit
bpy.ops.wm.read_factory_settings(use_empty=True)
def pic(n, c, spot=None):
    a = np.ones((64, 64, 4), np.float32); a[:, :, :3] = c
    if spot: a[8:28, 8:28, :3] = spot; a[40:60, 30:50, :3] = spot
    os.makedirs(f'{D}/lib/{n}'); i = bpy.data.images.new(n, 64, 64); i.pixels.foreach_set(a.ravel()); i.filepath_raw = f'{D}/lib/{n}/{n}_diff_2k.png'; i.file_format = 'PNG'; i.save()
pic('worn_plaster', (.5, .5, .46), (.3, .25, .2)); pic('sandy_soil', (.57, .42, .3)); pic('rusty_iron', (.34, .15, .1)); pic('lawn', (.3, .45, .2))
for n, f in (('Mud_Wall', 'worn_plaster'), ('MudWall', 'sandy_soil'), ('Plaster', 'worn_plaster')): print('NOW', n); kit.photo(n, f'{D}/lib/{f}')
print('END')
`);
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(dir, 'run.py')], { encoding: 'utf8' });
  const said = /NOW Mud_Wall([\s\S]*)NOW MudWall([\s\S]*)NOW Plaster([\s\S]*)END/.exec(r.stdout); assert.ok(said, r.stdout.slice(-1500) + r.stderr.slice(-800));
  assert.match(said[1], /worn_plaster does not look like earth[^\n]*sandy_soil/); assert.doesNotMatch(said[1], /rusty|lawn/);
  assert.doesNotMatch(said[2] + said[3], /does not look like/);
});

test('in a real Blender: short grass covers the ground with many fine blades, and is no heavier than before', { skip: BLENDER ? false : 'needs Blender' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-lawn-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'drops_kit.py'), require('../src/main/craft-3d-kit'));
  fs.writeFileSync(path.join(dir, 'run.py'), String.raw`
import sys, os, json, bpy
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D); import drops_kit as kit
bpy.ops.wm.read_factory_settings(use_empty=True); m = kit.surface('Stuff', (.5, .5, .5), px=64, wear=0)
kit.land('Ground', (30, 30), hills=0, material=m); kit.grass('Side', (-5, -5, 5, 5), density=4, height=.35, dry=.35); bpy.context.view_layer.update()
side = [o for o in bpy.data.objects if o.name.startswith('Side') and o.type == 'MESH']; filled = set(); blades = tris = 0
for o in side:
    tris += sum(len(p.vertices) - 2 for p in o.data.polygons); blades += sum(len(p.vertices) == 3 for p in o.data.polygons)
    for v in o.data.vertices: p = o.matrix_world @ v.co; filled.add((int(p.x // .25), int(p.y // .25)))
print('RESULT ' + json.dumps(dict(n=len(side), blades=blades / len(side), tris=tris / len(side), cover=len([c for c in filled if -20 <= c[0] < 20 and -20 <= c[1] < 20]) / 1600)))
`);
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(dir, 'run.py')], { encoding: 'utf8' });
  const line = /RESULT (.*)/.exec(r.stdout); assert.ok(line, r.stdout.slice(-1500) + r.stderr.slice(-800)); const R = JSON.parse(line[1]);
  assert.ok(R.blades >= 54 && R.cover > 0.9 && R.tris <= 175, line[1]);
});

test('a plan that stays behind the work is told after four steps that built something, and not while it moves', async () => {
  const { standing } = require('../src/main/craft-3d'), rows = (n) => Array.from({ length: n }, (_, i) => [`Model/T${i}/`, `Model: T${i} at (${i}, 0)`]), run = {}, todos = [{ content: 'Houses', status: 'in_progress' }, { content: 'Trees', status: 'pending' }];
  const mcp = blender([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(rows)), said = [], say = async () => said.push(/plan still says/.test(await standing(run, mcp, 'blender', undefined, { todos })));
  for (let i = 0; i < 5; i++) await say();
  assert.deepEqual(said, [false, false, false, false, true], 'twelve minutes of building stood at "0 of 4"');
  todos[0].status = 'completed'; todos[1].status = 'in_progress'; await say(); await say(); await say();
  assert.deepEqual(said.slice(5), [false, false, false]);
  todos[1].status = 'completed'; for (let i = 0; i < 6; i++) await say();
  assert.ok(said.slice(8).every((x) => !x), 'a finished plan is left alone');
});

test('in a real Blender: a field of copies is measured once, not copy by copy, and the small start lamp does not light a village', { skip: BLENDER ? false : 'needs Blender' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-field-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'check.py'), require('../src/main/craft-3d-check'));
  fs.writeFileSync(path.join(dir, 'run.py'), String.raw`
import os, bpy, time
D = os.path.dirname(os.path.abspath(__file__)); src = open(D + '/check.py', encoding='utf-8').read()
bpy.ops.mesh.primitive_grid_add(x_subdivisions=55, y_subdivisions=55); o = bpy.context.object
for l in o.data.uv_layers.active.data: l.uv = (0, 0)
for i in range(400): c = o.copy(); c.location = (i % 20 * 3, i // 20 * 3, 0); bpy.context.collection.objects.link(c)
bpy.context.view_layer.update(); s = time.time(); exec(src, {}); print('TOOK', time.time() - s)
for o in list(bpy.data.objects)[:]:
    if o.type == 'LIGHT': o.data.type = 'SUN'
exec(src, {})
`);
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(dir, 'run.py')], { encoding: 'utf8' });
  const [lamp, sun] = [...r.stdout.matchAll(/DROPS_CHECK (.*)/g)].map((m) => JSON.parse(m[1])); assert.ok(sun, r.stdout.slice(-1500) + r.stderr.slice(-800));
  const took = Number(/TOOK ([\d.]+)/.exec(r.stdout)[1]); assert.ok(took < 6, `${took} s: 27 s after every step of a real village`);
  assert.ok(lamp.flat_uv.length >= 1 && lamp.flat_uv.length <= 2, `told once for the mesh: ${lamp.flat_uv.length}`);
  assert.equal(lamp.dark, true); assert.equal(sun.dark, false);
});

test('in a real Blender: a tree has leaves cut out of a picture, few faces, and a wood stands closed on the ground', { skip: BLENDER ? false : 'needs Blender' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-wood-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'drops_kit.py'), require('../src/main/craft-3d-kit'));
  fs.writeFileSync(path.join(dir, 'run.py'), String.raw`
import sys, os, json, bpy
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D); import drops_kit as kit
bpy.ops.wm.read_factory_settings(use_empty=True); kit.HOME = D; R = {}
kit.land('Ground', (120, 80), hills=0.5); kit.tree('T', 8, (0, -10, 0)); m = bpy.data.objects['T_Leaves']; R['faces'] = len(m.data.polygons)
p = next(n for n in m.active_material.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'); im = p.inputs['Alpha'].links[0].from_node.image; im = im.copy(); a = list(im.pixels)[3::4]  # a copy is read from what is packed, as after opening the file again
if 1: R['clear'] = sum(1 for v in a if v < .5) / len(a)
R['n'] = kit.wood('Wood', [(-50, 25), (50, 25)], height=8, depth=8); tops = [o for o in bpy.data.objects if o.name.startswith('Wood_') and 'Bush' not in o.name and not o.parent]
spans = sorted((min((k.matrix_world @ __import__('mathutils').Vector(c)).x for c in k.bound_box), max((k.matrix_world @ __import__('mathutils').Vector(c)).x for c in k.bound_box)) for o in tops for k in o.children if 'Leaves' in k.name)
end = -46; 
for lo, hi in spans:
    if lo <= end: end = max(end, hi)
R['closed'] = end; R['meshes'] = len({k.data.name for o in tops for k in o.children if 'Leaves' in k.name}); R['off'] = max(abs(o.matrix_world.translation.z - kit.drop('Ground', o.matrix_world.translation.x, o.matrix_world.translation.y)) for o in tops)
print('RESULT ' + json.dumps(R))
`);
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(dir, 'run.py')], { encoding: 'utf8' });
  const line = /RESULT (.*)/.exec(r.stdout); assert.ok(line, r.stdout.slice(-1500) + r.stderr.slice(-800)); const R = JSON.parse(line[1]);
  assert.ok(R.clear > 0.25 && R.clear < 0.8, `see-through share ${R.clear}`); assert.ok(R.faces < 6000, `${R.faces} leaf faces`);
  assert.ok(R.closed > 46, `a gap at ${R.closed}`); assert.ok(R.meshes <= 8, `${R.meshes} different crowns for ${R.n} trees`); assert.ok(R.off < 0.2, `${R.off} m off the ground`);
});

test('the finished picture goes to the model with the answer, beside the wanted one; any other file named there is not read', (t) => {
  const { rendered } = require('../src/main/craft-3d'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-view-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const view = path.join(dir, 'drops_view.jpg'), other = path.join(dir, 'passport.jpg');
  for (const f of [view, other]) fs.writeFileSync(f, Buffer.from([0xff, 0xd8, 1, 2]));
  const said = rendered(`a.png\n61 of 100 like the wanted picture.\nDROPS_VIEW ${view}\n`);
  assert.equal(said.image.media_type, 'image/jpeg'); assert.doesNotMatch(said.text, /DROPS_VIEW/); assert.match(said.text, /wanted one is beside it, left/);
  assert.equal(rendered(`DROPS_VIEW ${other}`).image, null);
  fs.writeFileSync(view, 'no picture'); assert.equal(rendered(`DROPS_VIEW ${view}`).image, null);
  assert.deepEqual(rendered('done'), { text: 'done', image: null }); assert.equal(rendered(undefined).image, null);
});
