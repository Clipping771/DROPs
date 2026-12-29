const { test } = require('node:test');
const assert = require('node:assert/strict');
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
    call: async (_n, a) => { sent = a.code; return { text: 'DROPS_KIT ready' }; },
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
