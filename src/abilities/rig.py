# Rig of DROPs: gives a standing person without bones a skeleton, weights and three movements (idle, walk, run).
# blender -b --factory-startup -P rig.py -- in.glb out.glb      Wants arms to the sides; looks along -y in Blender.
import bpy, sys, math, os
from mathutils import Vector, Quaternion as Q, Matrix
src, out = [os.path.abspath(p) for p in sys.argv[sys.argv.index('--') + 1:][:2]]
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
def move(name, frames, swing, knee, arm, elbow, bob, lean):
    R.animation_data_create(); act = bpy.data.actions.new(name); R.animation_data.action = act
    for i in range(9):
        f = frames * i / 8; p = i / 8 * 2 * math.pi
        for n, ph, s in (('L', 0, 1), ('R', math.pi, -1)):
            turn('thigh.' + n, Q(X, -swing * math.sin(p + ph)), f); turn('shin.' + n, Q(X, knee * max(0, math.cos(p + ph)) + .04), f); turn('foot.' + n, Q(X, -.25 * swing * math.sin(p + ph)), f)
            turn('arm.' + n, Q(X, arm * math.sin(p + ph)) @ drop(s, n), f); turn('fore.' + n, Q(X, -elbow), f)
        turn('spine', Q(X, lean) @ Q(Z, .12 * swing * math.sin(p)), f); turn('head', Q(X, -lean), f); turn('hips', Q(Z, -.1 * swing * math.sin(p)), f)
        h = R.pose.bones['hips']; h.location = (0, bob * H * (abs(math.cos(p)) - 1 if swing else math.sin(p)), 0); h.keyframe_insert('location', frame=f)
    return act
S.render.fps = 24; done = []
for name, a in {'idle': (72, 0, 0, .04, .12, .003, 0), 'walk': (24, .48, .6, .42, .2, .016, .03), 'run': (16, .85, 1.35, .8, 1.3, .03, .2)}.items(): done.append((move(name, *a), a[0]))
S.render.engine = 'BLENDER_WORKBENCH'; S.render.resolution_x, S.render.resolution_y = 1200, 420; S.display.shading.light = 'STUDIO'; S.render.image_settings.file_format = 'PNG'
cam = bpy.data.objects.new('c', bpy.data.cameras.new('c')); S.collection.objects.link(cam); S.camera = cam; cam.data.type = 'ORTHO'; cam.data.ortho_scale = H * 3.6; side = Vector((.8, -.6, .15)).normalized(); cam.location = Vector((0, 0, H / 2)) + side * H * 6; cam.rotation_euler = (-side).to_track_quat('-Z', 'Y').to_euler()
R.animation_data.action = done[1][0]; right = (cam.rotation_euler.to_matrix() @ X); ghosts = []
for i in range(4): # four moments of the walk on one picture
    S.frame_set(i * 6); m = bpy.data.meshes.new_from_object(body.evaluated_get(bpy.context.evaluated_depsgraph_get())); g = bpy.data.objects.new('g', m); g.location = right * (i - 1.5) * H * .88; S.collection.objects.link(g); ghosts.append(g)
body.hide_render = True; S.render.filepath = os.path.splitext(out)[0] + '_walk.png'; bpy.ops.render.render(write_still=True); body.hide_render = False
for g in ghosts + [cam]: bpy.data.objects.remove(g)
R.animation_data.action = None
for act, n in done:
    t = R.animation_data.nla_tracks.new(); t.name = act.name; t.strips.new(act.name, 0, act); t.mute = True
bpy.ops.object.select_all(action='SELECT'); bpy.ops.export_scene.gltf(filepath=out, export_animations=True, export_animation_mode='NLA_TRACKS')
print('RIG wrote', out, 'with', ', '.join(a.name for a, _ in done))
