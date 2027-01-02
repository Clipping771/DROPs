# make: a plain person for the rig test. look: how far the movements of a model bend and stand.
import bpy, sys, math, json
what, file = sys.argv[sys.argv.index('--') + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True); S = bpy.context.scene
if what == 'make':
    balls = bpy.data.metaballs.new('b'); balls.resolution = .05; o = bpy.data.objects.new('b', balls); S.collection.objects.link(o)
    def limb(a, b, r):
        n = max(2, int(math.dist(a, b) / .04))
        for i in range(n + 1): e = balls.elements.new(); e.co = [p + (q - p) * i / n for p, q in zip(a, b)]; e.radius = r
    limb((0, 0, .95), (0, 0, 1.35), .24); limb((0, 0, 1.4), (0, 0, 1.5), .1); limb((0, 0, 1.64), (0, 0, 1.66), .21)
    for s in (1, -1): limb((s * .12, 0, .9), (s * .14, 0, .08), .12); limb((s * .14, 0, .06), (s * .14, -.14, .05), .09); limb((s * .18, 0, 1.42), (s * .75, 0, 1.3), .09)
    bpy.context.view_layer.update(); m = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get())); bpy.data.objects.remove(o); S.collection.objects.link(bpy.data.objects.new('person', m)); bpy.ops.export_scene.gltf(filepath=file)
else:
    bpy.ops.import_scene.gltf(filepath=file); R = next(o for o in S.objects if o.type == 'ARMATURE'); face = next(o for o in S.objects if o.type == 'MESH' and o.data.shape_keys); body = next(o for o in S.objects if o.type == 'MESH' and o != face and o.find_armature()); moves = {}
    for t in R.animation_data.nla_tracks: t.mute = True
    for act in bpy.data.actions:
        if not act.slots or not any('pose' in c.data_path for l in act.layers for st in l.strips for b in st.channelbags for c in b.fcurves): continue
        R.animation_data.action = act; R.animation_data.action_slot = act.slots[0]; a, b = act.frame_range; low = []; elbow = 0
        for i in range(9):
            S.frame_set(round(a + (b - a) * i / 8)); m = body.evaluated_get(bpy.context.evaluated_depsgraph_get()); low.append(min((m.matrix_world @ v.co).z for v in m.data.vertices)); p = {k.name: k for k in R.pose.bones}; elbow = max(elbow, math.degrees((p['arm.L'].tail - p['arm.L'].head).angle(p['fore.L'].tail - p['fore.L'].head)))
        moves[act.name.split('.')[0].split('_')[0]] = {'low': round(min(low), 4), 'high': round(max(low), 4), 'elbow': round(elbow, 1)}
    print('SEEN', json.dumps({'faces': [k.name for k in face.data.shape_keys.key_blocks], 'moves': moves}))
