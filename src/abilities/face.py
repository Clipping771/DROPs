# Face of DROPs: gives a person with a plain head eyes, lids, brows and a mouth that can show feelings, blink and speak.
# blender -b --factory-startup -P face.py -- in.glb out.glb [height of the eyes, 0 chin .. 1 top of the head, usually 0.55]
# After rig.py: the face hangs on the bone "head". The person looks along -y in Blender (+z in a glb).
import bpy, sys, math, os
from mathutils import Vector
from mathutils.bvhtree import BVHTree
args = sys.argv[sys.argv.index('--') + 1:]; src, out = [os.path.abspath(p) for p in args[:2]]; eyes = float(args[2]) if len(args) > 2 else .55
bpy.ops.wm.read_factory_settings(use_empty=True); S = bpy.context.scene; bpy.ops.import_scene.gltf(filepath=src)
rig = next((o for o in S.objects if o.type == 'ARMATURE'), None)
if rig: rig.data.pose_position = 'REST'; bpy.context.view_layer.update()
skins = [o for o in S.objects if o.type == 'MESH' and not any(c.name.startswith('glTF_not') for c in o.users_collection) and (not rig or o.find_armature() == rig)]
if any(o.data.shape_keys for o in skins): raise SystemExit('FACE: this model has expressions already: ' + ', '.join(k.name for o in skins if o.data.shape_keys for k in o.data.shape_keys.key_blocks))
pts, polys, whose = [], [], []
for o in skins:
    n = len(pts); pts += [o.matrix_world @ v.co for v in o.data.vertices]
    for p in o.data.polygons: polys.append([n + i for i in p.vertices]); whose.append((o, p))
top, low = max(p.z for p in pts), min(p.z for p in pts); H = top - low
neck = next((rig.matrix_world @ b.head_local for b in rig.data.bones if 'head' in b.name.lower() and 'end' not in b.name.lower()), None) if rig else None
chin = neck.z if neck and top - neck.z < .3 * H else top - .14 * H
head = [p for p in pts if p.z > chin + .15 * (top - chin)]; x0 = (max(p.x for p in head) + min(p.x for p in head)) / 2; W = (max(p.x for p in head) - min(p.x for p in head)) / 2; T = top - chin; front = min(p.y for p in head) - W
if W > .25 * H: print('FACE WARNING: the head is very wide; hair or a hat may be measured with it')
tree = BVHTree.FromPolygons(pts, polys); missed = 0
def on(x, z, layer): # a point of the face on the skin of the head, "layer" steps in front of it
    global missed
    for k in (1, .96, .9, .8, .6, .3):
        hit, normal, _, _ = tree.ray_cast(Vector((x0 + x * W * k, front, chin + z * T)), Vector((0, 1, 0)))
        if hit and hit.y < front + 2.2 * W: return hit + Vector((0, -layer * .012 * W - .004 * W, 0))
    missed += 1; return Vector((x0 + x * W, front + W, chin + z * T))
def paint(name, rgb, rough=.5):
    m = bpy.data.materials.new(name); m.use_nodes = True; b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'); b.inputs['Base Color'].default_value = (*rgb, 1); b.inputs['Roughness'].default_value = rough; m.diffuse_color = (*rgb, 1); m.use_backface_culling = False; return m
def skin(): # the colour of the forehead, also out of a picture
    _, _, i, _ = tree.ray_cast(Vector((x0, front, chin + min(.9, eyes + .22) * T)), Vector((0, 1, 0)))
    try:
        o, p = whose[i]
        if not o.material_slots or not o.material_slots[p.material_index].material: return (.8, .8, .8)
        node = next(n for n in o.material_slots[p.material_index].material.node_tree.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Base Color']
        img = next((l.from_node.image for l in node.links if l.from_node.type == 'TEX_IMAGE'), None)
        if not img: return tuple(node.default_value)[:3]
        uv = o.data.uv_layers.active.data[p.loop_indices[0]].uv; w, h = img.size; at = (int(uv.y % 1 * (h - 1)) * w + int(uv.x % 1 * (w - 1))) * img.channels; c = img.pixels[at:at + 3]
        return tuple((v / 12.92 if v < .04 else ((v + .055) / 1.055) ** 2.4) for v in c) if img.colorspace_settings.name == 'sRGB' else tuple(c)
    except Exception: return (.6, .42, .32)
REST = dict(blinkL=0, blinkR=0, slant=0, wide=0, brow=0, frown=0, curve=.15, mouth=.34, open=.012, lookX=0, lookY=0)
FACES = {'blinkL': {'blinkL': 1}, 'blinkR': {'blinkR': 1}, 'smile': {'curve': 1, 'mouth': .46, 'open': .03, 'brow': .25}, 'sad': {'curve': -.8, 'mouth': .3, 'frown': -1, 'slant': -.5}, 'angry': {'curve': -.45, 'frown': 1, 'brow': -.35, 'slant': 1}, 'surprised': {'brow': 1, 'wide': 1, 'open': .15, 'mouth': .17, 'curve': 0},
         'aa': {'open': .17, 'mouth': .32}, 'oh': {'open': .12, 'mouth': .17, 'curve': 0}, 'ee': {'open': .05, 'mouth': .44}, 'lookLeft': {'lookX': 1}, 'lookRight': {'lookX': -1}, 'lookUp': {'lookY': 1}, 'lookDown': {'lookY': -1}}
N = 14; faces = []; kinds = []
def grid(rows, cols, mat, start): # the faces of a strip of points
    for r in range(rows):
        for c in range(cols): a = start + r * (cols + 1) + c; faces.append((a, a + 1, a + cols + 2, a + cols + 1)); kinds.append(mat)
def build(s, first=False):
    v = []
    def patch(rows, cols, mat, f, layer):
        if first: grid(rows, cols, mat, len(v))
        for r in range(rows + 1):
            for c in range(cols + 1): x, z = f(c / cols * 2 - 1, r / rows); v.append(on(x, z, layer))
    for side, n in ((1, 'L'), (-1, 'R')):
        ex, rx, rz = side * .4, .22, .115 * (1 + .15 * s['wide']); arc = lambda c: math.sqrt(max(0, 1 - c * c))
        patch(6, N, 0, lambda c, r: (ex + c * rx, eyes + (r * 2 - 1) * rz * arc(c)), 1)
        px, pz = ex + s['lookX'] * .085, eyes + s['lookY'] * .04
        patch(4, N, 1, lambda c, r: (px + c * .105, pz + (r * 2 - 1) * .062 * arc(c)), 2); patch(2, 6, 0, lambda c, r: (px + .035 + c * .025, pz + .025 + (r * 2 - 1) * .014 * arc(c)), 3)
        def lid(c, r): # from above the eye down to its edge
            closed = .16 + .84 * s['blink' + n] - .14 * s['wide']; inner = -c * side; closed += .3 * s['slant'] * (inner if s['slant'] > 0 else -inner * -1) * (1 - s['blink' + n]) + .12 * abs(s['slant']) * (1 - s['blink' + n])
            edge = rz * arc(c) * (1 - 2 * max(0, min(1.04, closed))); return ex + c * rx * 1.06, eyes + (rz * arc(c) + .012) * (1 - r) + (edge - (.01 if s['blink' + n] > .5 else 0)) * r
        patch(6, N, 2, lid, 4)
        patch(1, N, 3, lambda c, r: (ex + c * .25, eyes + .175 + .07 * s['brow'] + .018 * (1 - c * c) - .05 * s['frown'] * (-c * side) + (r - .5) * .034 * (1.25 - .5 * c * side)), 2)
    mz = eyes - .33
    def lips(c, r): bend = s['curve'] * .06 * (c * c - .45); o = s['open'] * math.sqrt(max(0, 1 - c * c)); return c * s['mouth'], mz + bend + o * (.35 - r * 1.35) + .004
    patch(6, N, 4, lips, 1); patch(1, N, 3, lambda c, r: (c * s['mouth'] * 1.03, lips(c, 0)[1] + .014 * (1 - r)), 2); patch(1, N, 3, lambda c, r: (c * s['mouth'] * 1.03, lips(c, 1)[1] - .012 * r), 2)
    return v
rest = build(REST, True); me = bpy.data.meshes.new('face'); me.from_pydata([tuple(p) for p in rest], [], faces); F = bpy.data.objects.new('face', me); S.collection.objects.link(F)
tone = skin(); dark = tuple(c * .18 for c in tone)
for m in (paint('eye white', (.9, .9, .88), .2), paint('iris', (.02, .013, .01), .15), paint('lid', tuple(c * .88 for c in tone)), paint('brow', dark), paint('mouth', (.16, .02, .02))): me.materials.append(m)
for p, k in zip(me.polygons, kinds): p.material_index = k; p.use_smooth = True
F.shape_key_add(name='Basis', from_mix=False)
for name, change in FACES.items():
    key = F.shape_key_add(name=name, from_mix=False)
    for d, p in zip(key.data, build({**REST, **change})): d.co = p
if rig:
    bone = next((b.name for b in rig.data.bones if 'head' in b.name.lower()), None)
    if bone: F.vertex_groups.new(name=bone).add(range(len(rest)), 1, 'REPLACE'); F.parent = rig; F.matrix_parent_inverse = rig.matrix_world.inverted(); F.modifiers.new('rig', 'ARMATURE').object = rig
print('FACE on a head of %.2f x %.2f m, %d points beside the head (should be 0), bone: %s' % (2 * W, T, missed, bone if rig else 'none: parent the mesh "face" to the head yourself'))
S.render.engine = 'BLENDER_WORKBENCH'; S.display.shading.light = 'STUDIO'; S.display.shading.color_type = 'MATERIAL'; S.display.shading.show_specular_highlight = False; S.render.image_settings.file_format = 'PNG'; S.render.resolution_x, S.render.resolution_y = 1280, 680
cam = bpy.data.objects.new('c', bpy.data.cameras.new('c')); S.collection.objects.link(cam); S.camera = cam; cam.data.type = 'ORTHO'; step = W * 2.5; cam.data.ortho_scale = step * 4; cam.rotation_euler = (math.pi / 2, 0, 0); cam.location = (x0 + step * 1.5, front - 9 * H, chin + T * .5 - step * .53); cam.data.clip_end = 99 * H
shown = [(), ('smile',), ('sad',), ('angry',), ('surprised',), ('blinkL', 'blinkR'), ('aa',), ('oh', 'lookLeft')]; deps = lambda: bpy.context.evaluated_depsgraph_get(); made = []; hidden = []
crop = [p for p in skins]
for i, want in enumerate(shown):
    for k in F.data.shape_keys.key_blocks[1:]: k.value = 1 if k.name in want else 0
    bpy.context.view_layer.update()
    for o in [*crop, F]:
        m = bpy.data.meshes.new_from_object(o.evaluated_get(deps())); m.transform(o.matrix_world); g = bpy.data.objects.new('g', m); S.collection.objects.link(g); made.append(g)
        import bmesh
        b = bmesh.new(); b.from_mesh(m); bmesh.ops.bisect_plane(b, geom=[*b.verts, *b.edges, *b.faces], plane_co=(0, 0, chin - .02 * T), plane_no=(0, 0, -1), clear_outer=True); b.to_mesh(m); b.free(); g.location = ((i % 4) * step, 0, -(i // 4) * step * 1.06)
for o in [*skins, F]: o.hide_render = True
S.render.filepath = os.path.splitext(out)[0] + '_face.png'; bpy.ops.render.render(write_still=True)
for g in [*made, cam]: bpy.data.objects.remove(g)
for o in [*skins, F]: o.hide_render = False
for k in F.data.shape_keys.key_blocks[1:]: k.value = 0
if rig: rig.data.pose_position = 'POSE'
for o in list(S.objects):
    if any(c.name.startswith('glTF_not') for c in o.users_collection): bpy.data.objects.remove(o)
bpy.ops.export_scene.gltf(filepath=out, export_animations=True, export_animation_mode='NLA_TRACKS', export_morph=True, export_morph_normal=False)
print('FACE wrote', out, 'with', ', '.join(FACES))
