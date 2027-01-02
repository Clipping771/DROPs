# Rig of DROPs: gives a standing person without bones a skeleton, weights and three movements (idle, walk, run).
# blender -b --factory-startup -P rig.py -- in.glb out.glb [moves.json]      Wants arms to the sides; looks along -y in Blender.
# moves.json: movements of your own as key poses in degrees. Limits of the joints, soft changes and the feet on the ground are done here.
import bpy, sys, math, os, json
from mathutils import Vector, Quaternion as Q, Matrix
args = [os.path.abspath(p) for p in sys.argv[sys.argv.index('--') + 1:]]; src, out = args[:2]; own = json.load(open(args[2], encoding='utf-8')) if len(args) > 2 else {}
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
ext = os.path.splitext(src)[1].lower()
{'.glb': bpy.ops.import_scene.gltf, '.gltf': bpy.ops.import_scene.gltf, '.fbx': bpy.ops.import_scene.fbx, '.obj': bpy.ops.wm.obj_import, '.stl': bpy.ops.wm.stl_import}[ext](filepath=src)
for o in [o for o in S.objects if o.type == 'ARMATURE']: raise SystemExit('RIG: this model has bones already: %d' % len(o.data.bones))
parts = [o for o in S.objects if o.type == 'MESH']
if not parts: raise SystemExit('RIG: no mesh in this file')
bpy.ops.object.select_all(action='DESELECT')
for o in parts:
    o.data = o.data.copy(); o.select_set(True)
bpy.context.view_layer.objects.active = parts[0]
bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
if len(parts) > 1: bpy.ops.object.join()
body = bpy.context.view_layer.objects.active
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
for o in [o for o in S.objects if o != body]: bpy.data.objects.remove(o)
me = body.data
bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.mesh.remove_doubles(threshold=1e-4); bpy.ops.object.mode_set(mode='OBJECT')
pts = [v.co.copy() for v in me.vertices]
lo, hi = min(p.z for p in pts), max(p.z for p in pts); H = hi - lo
mid = sum((p.x for p in pts if p.z > lo + .8 * H), 0) / max(1, sum(1 for p in pts if p.z > lo + .8 * H)); dep = sum(p.y for p in pts) / len(pts)
for v in me.vertices: v.co = (v.co.x - mid, v.co.y - dep, v.co.z - lo)
pts = [v.co.copy() for v in me.vertices]; reach = max(abs(p.x) for p in pts); z = lambda f: H * f
if reach < .2 * H: print('RIG WARNING: the arms hang close to the body; they may stick to it')
# the arm: where the body is widest, and its line from shoulder to hand
hands = [p for p in pts if abs(p.x) > reach * .93]; hz = sum(p.z for p in hands) / len(hands); hy = sum(p.y for p in hands) / len(hands)
shoulder = Vector((min(.12 * H, reach * .4), 0, z(.8)))
legs = [abs(p.x) for p in pts if z(.08) < p.z < z(.3) and abs(p.x) < .3 * H]; leg = sum(legs) / len(legs) if legs else .06 * H
A = bpy.data.armatures.new('rig'); R = bpy.data.objects.new('rig', A); S.collection.objects.link(R)
bpy.context.view_layer.objects.active = R; bpy.ops.object.mode_set(mode='EDIT')
def bone(name, a, b, parent=None, joined=False):
    e = A.edit_bones.new(name); e.head, e.tail = a, b
    if parent: e.parent = A.edit_bones[parent]; e.use_connect = joined
bone('hips', (0, 0, z(.52)), (0, 0, z(.6))); bone('spine', (0, 0, z(.6)), (0, 0, z(.82)), 'hips', True); bone('head', (0, 0, z(.86)), (0, 0, z(1)), 'spine')
for s, n in ((1, 'L'), (-1, 'R')):
    bone('thigh.' + n, (s * leg, 0, z(.51)), (s * leg, -.008 * H, z(.28)), 'hips'); bone('shin.' + n, (s * leg, -.008 * H, z(.28)), (s * leg, 0, z(.05)), 'thigh.' + n, True); bone('foot.' + n, (s * leg, 0, z(.05)), (s * leg, -.08 * H, z(.015)), 'shin.' + n, True)
    a = Vector((s * shoulder.x, 0, shoulder.z)); h = Vector((s * reach * .97, hy, hz)); e = a.lerp(h, .47)
    bone('arm.' + n, a, e, 'spine'); bone('fore.' + n, e, h, 'arm.' + n, True)
bpy.ops.object.mode_set(mode='OBJECT'); bpy.ops.object.select_all(action='DESELECT'); body.select_set(True); R.select_set(True); bpy.context.view_layer.objects.active = R
bpy.ops.object.parent_set(type='ARMATURE_AUTO')
loose = [v for v in me.vertices if sum(g.weight for g in v.groups) < .01]
if loose: # what heat did not reach hangs on the nearest bone
    line = [(b.name, b.head_local, b.tail_local) for b in A.bones]
    def far(p, a, b): d = b - a; t = max(0, min(1, (p - a).dot(d) / max(d.length_squared, 1e-9))); return (a + d * t - p).length
    for v in loose: n = min(line, key=lambda l: far(v.co, l[1], l[2]))[0]; (body.vertex_groups.get(n) or body.vertex_groups.new(name=n)).add([v.index], 1, 'REPLACE')
print('RIG height %.2f points %d bones %d saved by the nearest bone %d without a bone %d' % (H, len(me.vertices), len(A.bones), len(loose), sum(1 for v in me.vertices if not v.groups)))
X, Y, Z = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))
def turn(name, q, f):
    b = R.pose.bones[name]; b.rotation_mode = 'QUATERNION'; m = b.bone.matrix_local.to_quaternion(); b.rotation_quaternion = m.inverted() @ q @ m; b.keyframe_insert('rotation_quaternion', frame=f)
def drop(s, n): # how far the arm must come down to hang beside the body
    b = A.bones['arm.' + n]; d = (b.tail_local - b.head_local).normalized(); now = math.atan2(-d.z, abs(d.x)); return Q(Y, s * (math.radians(78) - now))
# What a pose may say, its limits in degrees, 0 everywhere = standing with hanging arms.
LIMIT = {'arm': {'front': (-60, 180), 'side': (-15, 175), 'bend': (0, 145), 'twist': (-100, 100)}, 'leg': {'front': (-35, 125), 'side': (-15, 70), 'bend': (0, 145), 'foot': (-50, 50)},
         'spine': {'lean': (-30, 80), 'side': (-35, 35), 'turn': (-45, 45)}, 'head': {'nod': (-45, 45), 'side': (-35, 35), 'turn': (-75, 75)}, 'hips': {'lean': (-95, 95), 'side': (-95, 95), 'turn': (-720, 720), 'up': (0, 1.2), 'forward': (-5, 5), 'left': (-5, 5)}}
JOINTS = ['arm.L', 'arm.R', 'leg.L', 'leg.R', 'spine', 'head', 'hips']; told = set()
def read(name, key, before): # one key: a joint that is not named stays as it was; {} puts it back
    now = {j: dict(before[j]) for j in JOINTS}
    for j, v in key.items():
        if j == 't': continue
        both = [j + '.L', j + '.R'] if j in ('arm', 'leg') else [j]
        if both[0] not in JOINTS or not isinstance(v, dict): raise SystemExit('RIG: %s: unknown joint "%s". Known: %s' % (name, j, ', '.join(JOINTS)))
        for part in both:
            now[part] = {}
            for k, x in v.items():
                lim = LIMIT[part.split('.')[0]].get(k)
                if not lim: raise SystemExit('RIG: %s: %s has no "%s". Known: %s' % (name, part, k, ', '.join(LIMIT[part.split('.')[0]])))
                c = max(lim[0], min(lim[1], float(x)))
                if c != float(x) and (name, part, k) not in told: told.add((name, part, k)); print('RIG LIMIT %s: %s %s %s is more than a body can, made %g' % (name, part, k, x, c))
                now[part][k] = c
    return now
def pose(P, f):
    d = lambda j, k: math.radians(P[j].get(k, 0)); hips = P['hips']
    turn('hips', Q(Z, d('hips', 'turn')) @ Q(X, d('hips', 'lean')) @ Q(Y, d('hips', 'side')), f)
    turn('spine', Q(Z, d('spine', 'turn')) @ Q(X, d('spine', 'lean')) @ Q(Y, d('spine', 'side')), f); turn('head', Q(Z, d('head', 'turn')) @ Q(X, d('head', 'nod')) @ Q(Y, d('head', 'side')), f)
    for s, n in ((1, 'L'), (-1, 'R')):
        a, l, D = 'arm.' + n, 'leg.' + n, drop(s, n)
        turn(a, Q(X, -d(a, 'front')) @ Q(Y, -s * d(a, 'side')) @ Q(Z, s * d(a, 'twist')) @ D, f); turn('fore.' + n, D.inverted() @ Q(X, -d(a, 'bend')) @ D, f)
        turn('thigh.' + n, Q(X, -d(l, 'front')) @ Q(Y, -s * d(l, 'side')), f); turn('shin.' + n, Q(X, d(l, 'bend')), f); level = max(-.9, min(.9, d(l, 'front') - d(l, 'bend'))); turn('foot.' + n, Q(X, level - d(l, 'foot')), f)
    # the lowest point of the body stands on the ground, whatever the legs do; "up" lifts it, for a jump
    h = R.pose.bones['hips']; m = h.bone.matrix_local.to_quaternion(); way = Vector((hips.get('left', 0), -hips.get('forward', 0), 0)) * H
    h.location = m.inverted() @ way; bpy.context.view_layer.update(); e = body.evaluated_get(bpy.context.evaluated_depsgraph_get()); low = min(v.co.z for v in e.data.vertices)
    h.location = m.inverted() @ (way + Vector((0, 0, hips.get('up', 0) * H - low))); h.keyframe_insert('location', frame=f)
def move(name, seconds, keys, loop=True):
    if not keys: raise SystemExit('RIG: %s has no keys' % name)
    keys = sorted(keys, key=lambda k: float(k.get('t', 0))); last, line = {j: {} for j in JOINTS}, []
    for k in keys: last = read(name, k, last); line.append((min(1, max(0, float(k.get('t', 0)))), last))
    if line[0][0] > 0: line.insert(0, (0, line[0][1]))
    if line[-1][0] < 1: line.append((1, line[0][1] if loop else line[-1][1]))
    elif loop and line[-1][1] != line[0][1]: print('RIG %s: the last pose is not the first one, it jumps when it repeats' % name)
    frames = max(2, round(seconds * S.render.fps)); R.animation_data_create(); act = bpy.data.actions.new(name); R.animation_data.action = act; S.frame_set(0); step = max(1, round(frames / 60)); before = None
    for f in sorted({*range(0, frames, step), frames}):
        i = next(i for i in range(len(line) - 1, -1, -1) if line[i][0] <= f / frames); i = min(i, len(line) - 2); (ta, a), (tb, b) = line[i], line[i + 1]; u = (f / frames - ta) / max(1e-6, tb - ta); u = max(0, min(1, u)); u = u * u * (3 - 2 * u)
        pose({j: {k: a[j].get(k, 0) * (1 - u) + b[j].get(k, 0) * u for k in {*a[j], *b[j]}} for j in JOINTS}, f)
        for b in R.pose.bones: # the short way round between two frames
            if before and before[b.name].dot(b.rotation_quaternion) < 0: b.rotation_quaternion.negate(); b.keyframe_insert('rotation_quaternion', frame=f)
        before = {b.name: b.rotation_quaternion.copy() for b in R.pose.bones}
    return act
def stride(front, back, lift, arm, elbow, lean, up): # left leg forward, passing, right leg forward, passing
    def step(t, a, b, x): return [{'t': t, 'leg.' + a: {'front': front, 'bend': 6}, 'leg.' + b: {'front': -back, 'bend': lift * .35}, 'arm.' + a: {'front': -arm * .8, 'bend': elbow}, 'arm.' + b: {'front': arm, 'bend': elbow}, 'spine': {'lean': lean, 'turn': x * 5}, 'head': {'nod': -lean * .8}, 'hips': {'turn': -x * 5}},
        {'t': t + .25, 'leg.' + a: {'front': 2, 'bend': 5}, 'leg.' + b: {'front': front * .8, 'bend': lift}, 'arm.' + a: {'bend': elbow}, 'arm.' + b: {'bend': elbow}, 'hips': {'up': up}}]
    return step(0, 'L', 'R', 1) + step(.5, 'R', 'L', -1)
S.render.fps = 24; done = []
READY = {'idle': {'seconds': 3, 'keys': [{'t': 0, 'arm': {'bend': 8}}, {'t': .5, 'arm': {'bend': 10, 'side': 2}, 'spine': {'lean': 1.5}, 'head': {'nod': -1.5}}]}, 'walk': {'seconds': 1, 'keys': stride(26, 22, 48, 24, 16, 2, 0)}, 'run': {'seconds': .67, 'keys': stride(48, 32, 95, 45, 85, 11, .025)}}
for name, a in {**READY, **own}.items(): act = move(name, float(a.get('seconds', 1)), a.get('keys', []), a.get('loop', True)); done.append((act, act.frame_range[1]))
S.render.engine = 'BLENDER_WORKBENCH'; S.render.resolution_x, S.render.resolution_y = 1200, 560; S.display.shading.light = 'STUDIO'; S.render.image_settings.file_format = 'PNG'
cam = bpy.data.objects.new('c', bpy.data.cameras.new('c')); S.collection.objects.link(cam); S.camera = cam; cam.data.type = 'ORTHO'; cam.data.ortho_scale = H * 3.6; side = Vector((.8, -.6, .15)).normalized(); cam.location = Vector((0, 0, H * .7)) + side * H * 6; cam.rotation_euler = (-side).to_track_quat('-Z', 'Y').to_euler()
right = (cam.rotation_euler.to_matrix() @ X)
for act, n in [d for d in done if d[0].name in (own or {'walk': 1})]: # four key poses of the movement on one picture
    R.animation_data.action = act; ghosts = []
    for i in range(4):
        at = sorted({min(1, float(k.get('t', 0))) for k in {**READY, **own}[act.name]['keys']} | {1}); S.frame_set(round(n * at[round(i * (len(at) - 1) / 3)]) if own else round(n * i / 4)); m = bpy.data.meshes.new_from_object(body.evaluated_get(bpy.context.evaluated_depsgraph_get())); g = bpy.data.objects.new('g', m); g.location = right * (i - 1.5) * H * .88; S.collection.objects.link(g); ghosts.append(g)
    body.hide_render = True; S.render.filepath = os.path.splitext(out)[0] + '_' + act.name + '.png'; bpy.ops.render.render(write_still=True); body.hide_render = False
    for g in ghosts: bpy.data.objects.remove(g)
bpy.data.objects.remove(cam)
R.animation_data.action = None
for act, n in done:
    t = R.animation_data.nla_tracks.new(); t.name = act.name; t.strips.new(act.name, 0, act); t.mute = True
bpy.ops.object.select_all(action='SELECT'); bpy.ops.export_scene.gltf(filepath=out, export_animations=True, export_animation_mode='NLA_TRACKS')
print('RIG wrote', out, 'with', ', '.join(a.name for a, _ in done))
