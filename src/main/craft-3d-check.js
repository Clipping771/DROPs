// Python that runs inside Blender through a connected server's code tool: it reads the scene and measures, and changes nothing.
module.exports = `# DROPs reads the scene and measures; it changes nothing. The last line it prints is JSON.
def _drops_check():
    import bpy, json, re, time
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    end = time.time() + 6
    dg = bpy.context.evaluated_depsgraph_get()
    parts = []
    for o in bpy.context.view_layer.objects:
        if o.type != 'MESH' or o.hide_render or not o.visible_get() or not o.data.polygons:
            continue
        pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
        lo = Vector([min(p[i] for p in pts) for i in range(3)]); hi = Vector([max(p[i] for p in pts) for i in range(3)])
        parts.append({'o': o, 'lo': lo, 'hi': hi, 'n': o.name})
    out = {'parts': len(parts), 'ground': [], 'loose': [], 'inside_out': [], 'no_uv': [], 'no_material': [], 'displaced': [], 'buried': [], 'flat_uv': [], 'lod': [], 'plain': [], 'through': [], 'file': bpy.data.filepath}
    # A ground or wall: flat, and far wider than all the rest together.
    for p in sorted(parts, key=lambda q: -max(q['hi'] - q['lo'])):
        rest = [q for q in parts if q is not p and q['n'] not in out['ground']]
        if not rest: break
        size = p['hi'] - p['lo']
        r = [max(q['hi'][i] for q in rest) - min(q['lo'][i] for q in rest) for i in range(3)]
        if max(size) > 1.4 * max(r) and min(size) < 0.05 * max(size): out['ground'].append(p['n'])
        else: break
    parts = [p for p in parts if p['n'] not in out['ground']]
    out['names'] = [p['n'] for p in parts][:200]
    _w = bpy.context.scene.world; _n = list(_w.node_tree.nodes) if _w and _w.node_tree else []
    out['unsaved'] = len(parts) > 3 and not bpy.data.filepath
    if parts:
        lo = [min(p['lo'][i] for p in parts) for i in range(3)]; hi = [max(p['hi'][i] for p in parts) for i in range(3)]
        out['size'] = [round(hi[i] - lo[i], 3) for i in range(3)]; out['lowest'] = round(lo[2], 4)
        whole = max(hi[i] - lo[i] for i in range(3))
    _l = [o.data.type for o in bpy.context.scene.objects if o.type == 'LIGHT' and not o.hide_render]  # the lamp of a new scene reaches a table, not a village
    out['dark'] = not any(n.type in ('TEX_ENVIRONMENT', 'TEX_SKY') for n in _n) and 'SUN' not in _l and (not _l or bool(parts) and whole > 15)
    mats = set(); done = set()
    for p in parts:
        o = p['o']; m = o.data
        used = [s.material for s in o.material_slots if s.material]
        if not used: out['no_material'].append(p['n'])
        mats.update(used)
        if not m.uv_layers: out['no_uv'].append(p['n'])
        elif m.name not in done and len(m.polygons) < 50000 and time.time() < end:  # copies share their mesh: once is enough
            done.add(m.name)
            uv = m.uv_layers.active.data; flat = 0; seen = 0
            for f in m.polygons:
                if f.area < 1e-9: continue
                q = [uv[i].uv for i in f.loop_indices]; seen += 1
                if abs(sum(q[i - 1].x * q[i].y - q[i].x * q[i - 1].y for i in range(len(q)))) < 1e-10: flat += 1
            if flat and flat > 0.02 * seen: out['flat_uv'].append({'part': p['n'], 'faces': flat, 'of': seen})
    out['displaced'] = sorted(m.name for m in mats if getattr(m, 'displacement_method', 'BUMP') != 'BUMP' and m.node_tree and any(n.type == 'DISPLACEMENT' and n.outputs[0].links for n in m.node_tree.nodes))
    # Lighter versions (…_LOD1, …_LOD2) must have the size of the full one they were made from.
    def level(name): return re.search(r'[_ .-]?LOD[_ ]?([1-9])', name, re.I)
    def box(objs):
        pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
        return [max(q[i] for q in pts) - min(q[i] for q in pts) for i in range(3)] if pts else None
    light = {o.name for c in bpy.data.collections if level(c.name) for o in c.objects}
    full = {o.name: o for o in bpy.data.objects if o.type == 'MESH' and o.name not in light and not level(o.name)}
    pairs = []
    for c in bpy.data.collections:
        at = level(c.name)
        if not at: continue
        base = bpy.data.collections.get(c.name[:at.start()] + c.name[at.end():]) or bpy.data.collections.get(c.name[:at.start()] + c.name[at.start():at.end()][:-1] + '0')
        if base: pairs.append((c.name, base.name, [o for o in c.all_objects if o.type == 'MESH'], [o for o in base.all_objects if o.name in full]))
    if not pairs:
        for o in bpy.data.objects:
            at = level(o.name) if o.type == 'MESH' else None
            base = full.get(o.name[:at.start()] + o.name[at.end():]) if at else None
            if base: pairs.append((o.name, base.name, [o], [base]))
    for name, base, a, b in pairs[:60]:
        x, y = box(a), box(b)
        if x and y and any(abs(x[i] - y[i]) > max(0.03 * max(y), 0.002) for i in range(3)):
            out['lod'].append({'name': name, 'size': [round(v, 3) for v in x], 'full': base, 'should': [round(v, 3) for v in y]})
    # Parts pulled off their parent, usually by a loop that moved both.
    from mathutils import Matrix
    split = {}
    for o in bpy.data.objects:
        if not o.parent or 'drops_rest' not in o: continue
        r = list(o['drops_rest']); off = (o.parent.matrix_world @ Matrix([r[i:i + 4] for i in (0, 4, 8, 12)])).translation - o.matrix_world.translation
        if off.length > max(0.3, 0.15 * max(o.parent.dimensions)): split.setdefault(o.parent.name, []).append(round(off.length, 2))
    out['split'] = [{'of': k, 'parts': len(v), 'far': max(v)} for k, v in split.items()][:12]
    if len(parts) > 250 or sum(len(p['o'].data.polygons) for p in parts) > 400000:
        out['skipped'] = 'too many parts to measure the gaps'; return out
    for p in parts:
        if time.time() > end: out['skipped'] = 'time'; return out
        e = p['o'].evaluated_get(dg); me = e.to_mesh(); mw = p['o'].matrix_world
        vs = [mw @ v.co for v in me.vertices]; me.calc_loop_triangles(); tris = [tuple(t.vertices) for t in me.loop_triangles]
        # Eight corners, six faces, nothing rounded: a bare box.
        if len(me.vertices) == 8 and len(me.polygons) == 6: out['plain'].append(p['n'])
        edges = {}
        for f in me.polygons:
            for k in f.edge_keys: edges[k] = edges.get(k, 0) + 1
        if tris and all(c == 2 for c in edges.values()):
            if sum(vs[a].dot(vs[b].cross(vs[c])) for a, b, c in tris) < 0: out['inside_out'].append(p['n'])
        p['t'] = BVHTree.FromPolygons(vs, tris) if tris else None
        step = max(1, len(vs) // 150); p['s'] = vs[::step]
        flip = -1 if p['n'] in out['inside_out'] else 1
        cen = []
        for a, b, c in tris[::max(1, len(tris) // 160)]:
            n = (vs[b] - vs[a]).cross(vs[c] - vs[a]); size = n.length / 2
            if size > 0: cen.append(((vs[a] + vs[b] + vs[c]) / 3, n.normalized() * flip, size))
        p['f'] = cen
        e.to_mesh_clear()
    parts = [p for p in parts if p['t']]
    near = max(0.002, whole * 0.001)
    def gap(a, b):
        if a['t'].overlap(b['t']): return 0.0, None, None
        best, frm, to = 1e9, None, None
        for x, y in ((a, b), (b, a)):
            for v in x['s']:
                hit = y['t'].find_nearest(v, best)
                if hit[3] is not None and hit[3] < best:
                    best = hit[3]; frm, to = (v, hit[0]) if x is a else (hit[0], v)
        return best, frm, to
    # A strap, plate or lock whose outer faces lie in or just under the neighbour cannot be seen, or flickers.
    deep = max(0.002, min(0.006, whole * 0.006))
    for p in parts:
        if time.time() > end: out['skipped'] = 'time'; return out
        close = [q for q in parts if q is not p and q['f'] and all(p['lo'][k] <= q['hi'][k] + deep and q['lo'][k] <= p['hi'][k] + deep for k in range(3))]
        # Three kinds of face: seen (outside every neighbour), just covered (same way up, in or right under
        # a surface), and deep inside (the back of a strap, the end of a leg: normal, not counted).
        seen = covered = 0.0; by = {}
        for c, n, size in p['f']:
            inside = False; cover = None
            for q in close:
                loc, nq, _, far = q['t'].find_nearest(c)
                if loc is None: continue
                if q['n'] in out['inside_out']: nq = -nq
                s = (c - loc).dot(nq)
                if s < 0.0005 and far <= abs(s) + 0.0005:
                    inside = True
                    if -s <= deep and n.dot(nq) > 0.7: cover = q['n']; break
            if cover: covered += size; by[cover] = by.get(cover, 0) + size
            elif not inside: seen += size
        if covered and covered / (covered + seen) > 0.35:
            out['buried'].append({'part': p['n'], 'share': round(100 * covered / (covered + seen)), 'by': max(by, key=by.get)})
    # A wall, beam or joist that comes out on top of the roof. Chimneys and the like are meant to.
    for q in parts:
        if not re.search(r'roof|thatch|chal(?![a-z])', q['n'], re.I) or min(q['hi'].x - q['lo'].x, q['hi'].y - q['lo'].y) < 0.25 * whole: continue
        for p in parts:
            if p is q or re.search(r'chimney|pipe|vent|antenna|stack|ridge|roof|thatch|stone|palm|tree', p['n'], re.I) or time.time() > end: continue
            if p['hi'].z < q['lo'].z or p['lo'].x > q['hi'].x or p['hi'].x < q['lo'].x or p['lo'].y > q['hi'].y or p['hi'].y < q['lo'].y: continue
            best = 0
            for v in p['s']:
                hit = q['t'].ray_cast(v, Vector((0, 0, -1)))[0]
                if hit is not None and q['t'].ray_cast(v, Vector((0, 0, 1)))[0] is None: best = max(best, v.z - hit.z)
            if best > max(0.03, whole * 0.004): out['through'].append({'part': p['n'], 'roof': q['n'], 'up': round(best, 2)})
    group = {p['n']: p['n'] for p in parts}
    def root(n):
        while group[n] != n: n = group[n]
        return n
    for i, a in enumerate(parts):
        for b in parts[i + 1:]:
            if time.time() > end: out['skipped'] = 'time'; return out
            if root(a['n']) == root(b['n']) or any(a['lo'][k] > b['hi'][k] + near or b['lo'][k] > a['hi'][k] + near for k in range(3)): continue
            if gap(a, b)[0] <= near: group[root(b['n'])] = root(a['n'])
    groups = {}
    for p in parts: groups.setdefault(root(p['n']), []).append(p)
    def bulk(g): return sum(max(1e-9, (p['hi'] - p['lo']).length) for p in g)
    order = sorted(groups.values(), key=bulk, reverse=True)
    out['groups'] = len(order)
    lands = [(o.evaluated_get(dg), o.matrix_world.inverted()) for o in bpy.context.view_layer.objects if o.name in out['ground'] or o.get('drops_ground')]
    def stands(g):  # the ground right under its lowest part, which on a hill is not the lowest point of the scene
        p = min(g, key=lambda q: q['lo'].z); c = (p['lo'] + p['hi']) / 2
        for o, back in lands:
            a = back @ Vector((c.x, c.y, p['lo'].z + 1)); d = back @ Vector((c.x, c.y, p['lo'].z - 0.3)) - a
            if o.ray_cast(a, d.normalized(), distance=d.length)[0]: return True
        return False
    for g in order[1:9]:
        best, who, frm, to, mine = 1e9, '', None, None, ''
        for a in g[:4]:
            for b in parts:
                if b in g or time.time() > end: continue
                d, f, t = gap(a, b)
                if d < best: best, who, frm, to, mine = d, b['n'], f, t, a['n']
        # A second thing that stands on the same ground by itself (a cart beside a house) is no loose part.
        if best > 0.5 and (min(p['lo'].z for p in g) < out['lowest'] + 0.3 or stands(g)): continue
        out['loose'].append({'parts': [p['n'] for p in g][:5], 'more': max(0, len(g) - 5), 'gap_mm': round(best * 1000, 1) if who else None, 'to': who, 'part': mine,
            'at': [round(c, 3) for c in frm] if frm else None, 'move': [round(c, 3) for c in (to - frm)] if frm else None})
    return out
try:
    import json as _j
    print('DROPS_CHECK ' + _j.dumps(_drops_check()))
except Exception as _e:
    print('DROPS_CHECK {"error": "' + type(_e).__name__ + '"}')
`;
