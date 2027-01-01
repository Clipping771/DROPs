// Building tools that DROPs puts into the open Blender as the module drops_kit: every step small models get wrong by hand
// (origins, applied scale, parents, UVs, lighter versions, camera distance) is done here once and right. It changes nothing by itself.
module.exports = String.raw`import bpy, bmesh, math, os, re
import numpy as np, json
from mathutils import Vector, Matrix, Euler

def _v(p): return Vector([float(c) for c in p])
def _coll(name):
    if hasattr(name, 'all_objects'): return name
    c = bpy.data.collections.get(name) or bpy.data.collections.new(name)
    if c.name not in bpy.context.scene.collection.children and not any(c.name in k.children for k in bpy.data.collections): bpy.context.scene.collection.children.link(c)
    return c
def _objs(what):
    name = what
    if what == 'Ground' and not bpy.data.collections.get(what) and not bpy.data.objects.get(what): what = [o for o in bpy.data.objects if o.get('drops_ground')] or None
    if isinstance(what, str): what = bpy.data.collections.get(what) or bpy.data.objects.get(what)
    if what is None: raise ValueError(f'There is no collection or object called {name!r}. Collections: {[c.name for c in bpy.data.collections][:20]}')
    if hasattr(what, 'all_objects'): return [o for o in what.all_objects]
    return [what] if hasattr(what, 'matrix_world') else [bpy.data.objects[o] if isinstance(o, str) else o for o in what]
def _world(o):
    # Worked out from the parents, so it is right for hidden and just moved objects too.
    m = o.matrix_basis.copy()
    return _world(o.parent) @ o.matrix_parent_inverse @ m if o.parent else m

def wipe(*names):
    """Remove these collections or objects (by name) and everything in them. Other things stay."""
    n = 0; flat = []
    for a in names: flat += [a] if isinstance(a, str) or hasattr(a, 'name') else list(a)
    for name in [a if isinstance(a, str) else a.name for a in flat]:
        c = bpy.data.collections.get(name); one = bpy.data.objects.get(name)
        for o in set(c.all_objects if c else []) | ({one} if one else set()):
            d = o.data; bpy.data.objects.remove(o); n += 1
            if isinstance(d, bpy.types.Mesh) and not d.users: bpy.data.meshes.remove(d)
        if c: bpy.data.collections.remove(c)
    return n

def size(what):
    """True world bounds from the points of the finished meshes: (low, high, size)."""
    dg = bpy.context.evaluated_depsgraph_get(); lo = np.full(3, 1e9); hi = -lo
    for o in _objs(what):
        if o.type != 'MESH': continue
        m = o.evaluated_get(dg).data if o.modifiers else o.data; n = len(m.vertices)
        if not n: continue
        a = np.empty(n * 3, dtype=np.float32); m.vertices.foreach_get('co', a); w = np.array(_world(o)); a = a.reshape(-1, 3) @ w[:3, :3].T + w[:3, 3]
        lo = np.minimum(lo, a.min(0)); hi = np.maximum(hi, a.max(0))
    if lo[0] > hi[0]: raise ValueError('nothing with a shape in it')
    r = lambda x: tuple(round(float(c), 4) for c in x)
    return r(lo), r(hi), r(hi - lo)

HOME = ''
def _path(p):
    """A short path counts from the project, not from wherever Blender was started: a picture saved elsewhere leaves the old one to be looked at."""
    p = bpy.path.abspath(str(p)) if str(p).startswith('//') else str(p); p = os.path.abspath(os.path.join(HOME, p) if HOME and not os.path.isabs(p) else p)
    return p
def _lib(folder):
    """The folder of a download: a full path, a path in the project, or only its name."""
    f = _path(folder); base = os.path.basename(os.path.normpath(str(folder)))
    return next((q for q in (f, *[os.path.join(HOME, d, base) for d in ('Assets/FreeAssets', 'assets')]) if HOME and os.path.isdir(q)), f)
def unwrap(o, scale=1.0):
    """UVs in metres from the side each face looks to: same grain size everywhere, never squeezed. The long axis of the object runs along U."""
    m = o.data; uv = (m.uv_layers.active or m.uv_layers.new(name='UVMap')).data
    n = len(m.vertices); a = np.empty(n * 3, dtype=np.float32); m.vertices.foreach_get('co', a); a = a.reshape(-1, 3)
    long = int(np.argmax(a.max(0) - a.min(0))) if n else 0; out = np.empty(len(m.loops) * 2, dtype=np.float32)
    for f in m.polygons:
        k = max(range(3), key=lambda i: abs(f.normal[i])); u, v = [i for i in range(3) if i != k]
        if v == long: u, v = v, u
        for l, i in zip(f.loop_indices, f.vertices): out[2 * l] = a[i][u] / scale; out[2 * l + 1] = a[i][v] / scale
    uv.foreach_set('uv', out); m.update(); return o

def mesh(name, points, faces, at=(0, 0, 0), into='Model', material=None, bevel=0, smooth=30, rot=(0, 0, 0), subdiv=0, solid=0, mirror=''):
    """The base of all: points are LOCAL (around the object's own origin), at is where the origin goes, rot in degrees. Everything is applied."""
    old = bpy.data.objects.get(name)
    if old: d = old.data; bpy.data.objects.remove(old); (bpy.data.meshes.remove(d) if isinstance(d, bpy.types.Mesh) and not d.users else None)
    bad = [f for f in faces if any(i < 0 or i >= len(points) for i in f)]
    if bad: raise ValueError(f'{name}: face {list(bad[0])[:8]} names a point that does not exist (0 to {len(points) - 1})')
    m = bpy.data.meshes.new(name); m.from_pydata([_v(p) for p in points], [], [list(f) for f in faces]); m.validate(); o = bpy.data.objects.new(name, m); _coll(into).objects.link(o)
    b = bmesh.new(); b.from_mesh(m)
    if mirror:
        k = 'XYZ'.index(mirror.upper()); n = Vector([float(i == k) for i in range(3)])
        side = sum(v.co[k] for v in b.verts) >= 0
        bmesh.ops.bisect_plane(b, geom=b.verts[:] + b.edges[:] + b.faces[:], dist=1e-5, plane_co=(0, 0, 0), plane_no=n, clear_inner=side, clear_outer=not side)
        bmesh.ops.mirror(b, geom=b.verts[:] + b.edges[:] + b.faces[:], matrix=Matrix.Identity(4), merge_dist=1e-4, axis=mirror.upper())
    bmesh.ops.remove_doubles(b, verts=b.verts[:], dist=1e-5); bmesh.ops.dissolve_degenerate(b, edges=b.edges[:], dist=1e-6)
    bmesh.ops.recalc_face_normals(b, faces=b.faces[:]); b.to_mesh(m); b.free()
    for kind, on in (('SUBSURF', subdiv), ('SOLIDIFY', solid), ('BEVEL', bevel)):
        if not on: continue
        q = o.modifiers.new(kind.title(), kind)
        if kind == 'SUBSURF': q.levels = q.render_levels = int(on)
        elif kind == 'SOLIDIFY': q.thickness = on; q.offset = 0
        else: q.width = on; q.segments = 2; q.limit_method = 'ANGLE'; q.angle_limit = math.radians(35); q.use_clamp_overlap = True
    if o.modifiers: bake(o)
    m = o.data; r = Euler([math.radians(x) for x in rot]).to_matrix().to_4x4()
    if any(rot): m.transform(r)
    o.location = _v(at); shade(o, smooth); unwrap(o)
    if material: paint(o, material)
    return o

def bake(o):
    """Apply all modifiers without operators or selection."""
    dg = bpy.context.evaluated_depsgraph_get(); dg.update(); new = bpy.data.meshes.new_from_object(o.evaluated_get(dg)); old = o.data; name = old.name
    o.modifiers.clear(); o.data = new
    if not old.users: bpy.data.meshes.remove(old)
    new.name = name; return o

def shade(o, angle=30):
    m = o.data; m.polygons.foreach_set('use_smooth', [bool(angle)] * len(m.polygons))
    if angle: m.set_sharp_from_angle(angle=math.radians(angle))
    m.update(); return o

def _stuff(m):
    # A material by its name; the name of a surface that free_asset saved is made into one on the spot.
    if not isinstance(m, str): return m
    if bpy.data.materials.get(m): return bpy.data.materials[m]
    if os.path.isdir(_lib(m)): return photo(m, m)
    have = [d for q in ('Assets/FreeAssets', 'assets') if HOME and os.path.isdir(os.path.join(HOME, q)) for d in sorted(os.listdir(os.path.join(HOME, q)))]
    raise ValueError(f"There is no material {m!r} yet. Make it first: kit.photo({m!r}, folder, metres=2, tint=(r, g, b)){' with one of these folders: ' + ', '.join(have[:30]) if have else ', or kit.surface(name, colour)'}. Materials: {[x.name for x in bpy.data.materials][:20]}")
def paint(o, material):
    material = _stuff(material)
    for x in _objs(o) if not hasattr(o, 'data') else [o]: x.data.materials.clear(); x.data.materials.append(material)
    return o

def box(name, dims, at=(0, 0, 0), bevel=0.004, **k):
    """A block of dims (x, y, z) in metres, its middle at 'at'."""
    x, y, z = [d / 2 for d in dims]; p = [(a, b, c) for c in (-z, z) for a, b in ((-x, -y), (x, -y), (x, y), (-x, y))]
    return mesh(name, p, [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)], at, bevel=min(bevel, min(dims) * 0.3), **k)

_AX = {'Z': lambda a, b, c: (a, b, c), 'Y': lambda a, b, c: (b, c, a), 'X': lambda a, b, c: (c, a, b)}
def lathe(name, profile, at=(0, 0, 0), axis='Z', sides=48, closed=False, **k):
    """Anything round: profile = [(radius, along the axis), ...] turned around the axis. closed=True joins last to first (a tyre, a ring)."""
    f = _AX[axis.upper()]; p, rows = [], []
    for r, h in profile:
        if r < 1e-6: rows.append([len(p)]); p.append(f(0, 0, h)); continue
        rows.append(list(range(len(p), len(p) + sides))); p += [f(r * math.cos(2 * math.pi * i / sides), r * math.sin(2 * math.pi * i / sides), h) for i in range(sides)]
    q = []
    for a, b in zip(rows, rows[1:] + ([rows[0]] if closed else [])):
        for i in range(sides):
            j = (i + 1) % sides; t = [a[i % len(a)], a[j % len(a)], b[j % len(b)], b[i % len(b)]]; t = list(dict.fromkeys(t))
            if len(t) > 2: q.append(t)
    if not closed:
        for r in (rows[0], rows[-1]):
            if len(r) > 1: q.append(r)
    return mesh(name, p, q, at, **k)

def loft(name, rings, at=(0, 0, 0), subdiv=1, caps=True, **k):
    """One flowing skin through rings of 3D points. Every ring has the same number of points, starting at the same place and going the same way round."""
    n = len(rings[0])
    if any(len(r) != n for r in rings): raise ValueError(f'{name}: rings have {sorted(set(len(r) for r in rings))} points, they must all have the same number')
    p = [c for r in rings for c in r]; q = [(a * n + i, a * n + (i + 1) % n, a * n + n + (i + 1) % n, a * n + n + i) for a in range(len(rings) - 1) for i in range(n)]
    if caps: q += [tuple(range(n)), tuple((len(rings) - 1) * n + i for i in range(n))]
    return mesh(name, p, q, at, subdiv=subdiv, **k)

def ring(centre, width, height, axis='X', points=16, power=2.5):
    """A cross-section for loft: width x height around the centre, across the axis. power 2 = ellipse, 4 = rounded box."""
    ax = axis.upper(); c = _v(centre)
    if len(c) == 2: c = Vector({'X': (0, c[0], c[1]), 'Y': (c[0], 0, c[1]), 'Z': (c[0], c[1], 0)}[ax])
    out = []
    for i in range(points):
        t = 2 * math.pi * i / points; a, b = math.cos(t), math.sin(t)
        a = math.copysign(abs(a) ** (2 / power), a) * width / 2; b = math.copysign(abs(b) ** (2 / power), b) * height / 2
        out.append(tuple(c + Vector({'X': (0, a, b), 'Y': (a, 0, b), 'Z': (a, b, 0)}[ax])))
    return out

def _frames(pts, up):
    out, last = [], None
    for i, p in enumerate(pts):
        t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized(); s = t.cross(last[1] if last else up)
        if s.length < 1e-4: s = t.cross(Vector((1, 0, 0)) if abs(t.x) < 0.9 else Vector((0, 1, 0)))
        s.normalize(); last = (s, s.cross(t).normalized()); out.append(last)
    return out
def tube(name, points, radius, sides=16, **k):
    """A pipe, cable, handle or stalk along points; radius is one number or one per point."""
    pts = [_v(p) for p in points]; rr = radius if hasattr(radius, '__len__') else [radius] * len(pts)
    return loft(name, [[tuple(p + (s * math.cos(2 * math.pi * i / sides) + u * math.sin(2 * math.pi * i / sides)) * r) for i in range(sides)] for p, r, (s, u) in zip(pts, rr, _frames(pts, Vector((0, 0, 1))))], subdiv=0, **k)
def strip(name, points, across, width, thick, out=(0, 0, 1), bevel=0.001, **k):
    """A flat band (strap, trim, belt) lying along points ON a surface: across = direction of its width, out = side it stands out to. It grows outwards by thick."""
    pts = [_v(p) for p in points]; w = _v(across).normalized() * width / 2; rings = []; o = _v(out)
    for i, p in enumerate(pts):
        t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized(); n = t.cross(w).normalized()
        if n.dot(o) < 0: n = -n
        o = n; rings.append([tuple(p - w - n * 0.001), tuple(p + w - n * 0.001), tuple(p + w + n * thick), tuple(p - w + n * thick)])
    return loft(name, rings, subdiv=0, bevel=bevel, **k)
def panel(name, outline, thick, at=(0, 0, 0), axis='Z', bevel=0.002, cells=0, **k):
    """A plate of any outline [(a, b), ...]. axis = the thin direction; the outline lies in the other two, in the order Z: (x, y), Y: (x, z), X: (y, z)."""
    f = {'Z': lambda a, b, h: (a, b, h), 'Y': lambda a, b, h: (a, h, b), 'X': lambda a, b, h: (h, a, b)}[axis.upper()]; n = len(outline)
    p = [f(a, b, h) for h in (-thick / 2, thick / 2) for a, b in outline]
    o = mesh(name, p, [tuple(range(n)), tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)], at, bevel=min(bevel, thick * 0.3), **k)
    if cells:
        b = bmesh.new(); b.from_mesh(o.data); lo = [min(v.co[i] for v in b.verts) for i in range(3)]; hi = [max(v.co[i] for v in b.verts) for i in range(3)]; thin = 'XYZ'.index(axis.upper())
        for i in range(3):
            if i == thin: continue
            for c in range(1, cells): bmesh.ops.bisect_plane(b, geom=b.verts[:] + b.edges[:] + b.faces[:], dist=1e-6, plane_co=[lo[j] + (hi[j] - lo[j]) * c / cells if j == i else 0 for j in range(3)], plane_no=[float(j == i) for j in range(3)])
        b.to_mesh(o.data); b.free(); shade(o, 30); unwrap(o)
    return o

def _wobble(x, y, z, seed):
    """A soft unevenness between -1 and 1, the same at the same place."""
    return sum(math.sin(x * f + y * g + z * h + seed * k) for f, g, h, k in ((1.7, 2.3, 1.1, 1), (3.1, -1.9, 2.7, 2), (-4.3, 3.7, 5.1, 3))) / 3
def wall(name, length, height, thick=0.3, at=(0, 0, 0), axis='X', openings=(), gable=0, rough=0.0, lean=0, **k):
    """One solid wall standing on 'at' (the middle of its foot), running along axis 'X' or 'Y', with real holes: openings = [(middle along the wall, bottom, width, height), ...]. gable = height of the triangle on top, lean = how much higher the + end of the wall is (for a roof with one slope). rough = how uneven the faces are in metres (mud .02, plaster .006)."""
    h2 = length / 2; holes = [(a - w / 2, a + w / 2, b, b + h) for a, b, w, h in openings]
    for x0, x1, z0, z1 in holes:
        if x0 < -h2 + 0.01 or x1 > h2 - 0.01 or z1 > height - 0.01 or z0 < -1e-6: raise ValueError(f'{name}: the opening from {round(x0, 2)} to {round(x1, 2)}, {round(z0, 2)} to {round(z1, 2)} high does not lie inside a wall from {-h2} to {h2}, {height} high')
    step = 0.16 if rough else 1e9; low_ = max([0] + [o[3] for o in holes])
    def cuts(v):
        v = sorted({round(c, 5) for c in v}); out = []
        for a, b in zip(v, v[1:]): n = max(1, round((b - a) / step)); out += [a + (b - a) * i / n for i in range(n)]
        return out + [v[-1]]
    xs = cuts([-h2, h2] + ([0] if gable else []) + [c for o in holes for c in o[:2]]); zs = cuts([0, height] + [c for o in holes for c in o[2:]]); flat = len(zs) - 1
    if gable: zs = zs + [height + gable * (i + 1) / 4 for i in range(4)]
    full = lambda i, j: 0 <= i < len(xs) - 1 and 0 <= j < len(zs) - 1 and not any(x0 - 1e-4 < (xs[i] + xs[i + 1]) / 2 < x1 + 1e-4 and z0 - 1e-4 < (zs[j] + zs[j + 1]) / 2 < z1 + 1e-4 for x0, x1, z0, z1 in holes)
    pts, at_i, faces = [], {}, []; seed = sum(map(ord, name)) % 97; along = axis.upper() == 'X'
    def p(i, j, side):
        if (i, j, side) not in at_i:
            x, z = xs[i], zs[j]
            if j > flat: z = height + (zs[j] - height) * (1 - abs(x) / h2)
            z += lean * (x / length + 0.5) * max(0, min(1, (z - low_) / max(1e-6, height - low_)))
            y = side * thick / 2
            if rough: y += side * rough * _wobble(x, side, z, seed); x += rough * 0.6 * _wobble(z, x, side, seed + 5) * (abs(x) < h2 - 1e-4); z += rough * 0.5 * _wobble(x, z, side, seed + 9) * (0 < j < flat)
            at_i[(i, j, side)] = len(pts); pts.append((x, y, z) if along else (-y, x, z))
        return at_i[(i, j, side)]
    for i in range(len(xs) - 1):
        for j in range(len(zs) - 1):
            if not full(i, j): continue
            q = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
            faces += [[p(*c, -1) for c in q], [p(*c, 1) for c in reversed(q)]]
            for (c, d), n in zip(zip(q, q[1:] + q[:1]), ((i, j - 1), (i + 1, j), (i, j + 1), (i - 1, j))):
                if not full(*n): faces.append([p(*d, -1), p(*c, -1), p(*c, 1), p(*d, 1)])
    return mesh(name, pts, faces, at, **{'bevel': 0 if rough else 0.004, 'smooth': 50 if rough else 30, **k})
def tin(name, length, run, low, high, at=(0, 0, 0), axis='X', wave=0.018, pitch=0.1, sheets=0.9, both=True, front=False, **k):
    """A roof of wavy metal sheets that overlap a little unevenly. length = along the ridge, run = level distance from ridge to edge (half the house + overhang), low and high = heights of edge and ridge. both=False makes one slope (a lean-to) that starts high at 'at' and falls to +Y, with front=True to -Y. axis = direction of the ridge."""
    n = max(1, round(length / sheets)); w = length / n; out = []; along = axis.upper() == 'X'; slope = math.atan2(high - low, run); up = (math.sin(slope), math.cos(slope)); seed = sum(map(ord, name)) % 89; pts, faces = [], []
    for side in (1, -1) if both else (-1,) if front else (1,):
        for s in range(n):
            a = -length / 2 + s * w; m = max(6, round((w + pitch) / pitch * 6)); lift = 0.004 * (s % 2); slip = 0.05 * _wobble(s * 2.1, side, 0, seed); base = len(pts)
            for j in range(4):
                for i in range(m + 1):
                    x = a + (w + pitch * (s < n - 1)) * i / m; t = j / 3 * (1 + slip * (j == 3)); h = wave / 2 * math.sin(2 * math.pi * x / pitch) + lift + 0.006 * _wobble(x, t * 3, side, seed)
                    y = side * (run * t + up[0] * h); z = high - (high - low) * t + up[1] * h; pts.append((x, y, z) if along else (-y, x, z))
            for j in range(3):
                for i in range(m): c = base + j * (m + 1) + i; faces.append([c, c + 1, c + m + 2, c + m + 1])
    return mesh(name, pts, faces, at, **{'solid': 0.002, 'smooth': 60, **k})

def _boards(name, blocks, at=(0, 0, 0), **k):
    """Many blocks [(size, middle), ...] as one object."""
    p, f = [], []
    for d, c in blocks:
        z = len(p); p += [tuple(c[i] + s[i] * d[i] / 2 for i in range(3)) for s in ((-1, -1, -1), (1, -1, -1), (1, 1, -1), (-1, 1, -1), (-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1))]
        f += [tuple(z + i for i in q) for q in ((3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7))]
    return mesh(name, p, f, at, **{'bevel': 0.004, **k})
def _usual(given, name, colour, **k):
    # A part without a material is grey here and bright pink in Unity.
    return given or bpy.data.materials.get(name) or surface(name, colour, **k)
def _turned(made, at, turn):
    # Turns a finished thing around the point it stands on.
    if not turn: return
    m = Matrix.Translation(at) @ Matrix.Rotation(math.radians(turn), 4, 'Z') @ Matrix.Translation(-at)
    for o in made:
        if o.parent is None: o.matrix_basis = m @ o.matrix_basis
    bpy.context.view_layer.update()
def house(name, length, width, height, ridge, at=(0, 0, 0), thick=0.3, doors=(('front', 0, 0.9, 2.0),), windows=(('front', 1.8, 1.0, 0.6, 0.6),), over=0.4, rough=0.02, wall_material=None, roof_material=None, wood_material=None, into='Model', slopes=2, turn=0):
    """A whole simple house, every part in its right place, standing on 'at': walls with real holes, door with frame, windows with frame and open shutters, rafters, ridge beam, wavy tin roof. length along X (the ridge), width along Y, height = top of the walls, ridge = highest point, turn = degrees the whole house is turned. Sides: 'front' (-Y), 'back', 'left' (-X), 'right'. doors = [(side, middle, width, height)], windows = [(side, middle, bottom, width, height)]; middle is measured along the wall from its centre. slopes=1: one slope, low (height) at the front, high (ridge) at the back. To change anything call it again with other numbers, it replaces the old house: never mend its parts by hand."""
    sides = {'front': ('X', 0, -1), 'back': ('X', 0, 1), 'left': ('Y', -1, 0), 'right': ('Y', 1, 0)}
    for o in list(doors) + list(windows):
        if o[0] not in sides: raise ValueError(f'{name}: side {o[0]!r}, use front, back, left or right')
    if ridge <= 0: raise ValueError(f'{name}: the ridge ({ridge}) must be higher than the walls ({height})')
    if ridge <= height: print(f'{name}: ridge {ridge} is lower than the walls ({height}), so it was taken as the height of the roof alone: ridge = {height + ridge:.2f}'); ridge += height
    wipe(*[o.name for o in bpy.data.objects if o.name.startswith(name + '_')]); wall_material, roof_material, wood_material = _usual(wall_material, 'Mud_wall', (0.42, 0.24, 0.12), roughness=0.95, wear=0.3, bumps=0.5), _usual(roof_material, 'Rusty_tin', (0.30, 0.13, 0.07), metallic=0.3, roughness=0.7, wear=0.4), _usual(wood_material, 'Old_wood', (0.16, 0.11, 0.07), roughness=0.9, wear=0.3, bumps=0.4); base = _v(at); one = slopes == 1; slope = (ridge - height) / (width if one else width / 2); ang = math.atan(slope); made = []; k = dict(into=into)
    wood = dict(k, material=wood_material)
    for side, (axis, sx, sy) in sides.items():
        long = length if axis == 'X' else width - 2 * thick + 0.02; holes = [(m, 0, w, h) for q, m, w, h in doors if q == side] + [(m, b, w, h) for q, m, b, w, h in windows if q == side]
        mid = Vector((sx * (length - thick) / 2, sy * (width - thick) / 2, 0)); cut_ = slope * thick
        if one: tall, top_ = (height if side == 'front' else ridge - cut_ if side == 'back' else height + cut_ * 0.5), dict(lean=0 if axis == 'X' else ridge - height - cut_)
        else: tall, top_ = height + (0 if axis == 'X' else cut_), dict(gable=0 if axis == 'X' else ridge - height - cut_)
        made.append(wall(f'{name}_Wall_{side}', long, tall, thick, base + mid, axis, holes, rough=rough, material=wall_material, **top_, **k))
        put = lambda u, v, z: (u, sy * v, z) if axis == 'X' else (sx * v, u, z); dim = lambda u, v, z: (u, v, z) if axis == 'X' else (v, u, z); foot = base + Vector((mid.x, mid.y, 0))
        for i, (q, m, w, h) in enumerate([d for d in doors if d[0] == side]):
            j = 0.07; n = max(3, round(w / 0.17)); b = (w - 2 * j) / n; out = thick / 2 - 0.05
            made.append(_boards(f'{name}_DoorFrame_{side}{i}', [(dim(j, thick + 0.05, h), put(m - w / 2 + j / 2, 0, h / 2)), (dim(j, thick + 0.05, h), put(m + w / 2 - j / 2, 0, h / 2)), (dim(w + 0.24, thick + 0.06, 0.09), put(m, 0, h + 0.02))], foot, **wood))
            made.append(_boards(f'{name}_Door_{side}{i}', [(dim(b - 0.006, 0.035, h - 0.09), put(m - w / 2 + j + b * (c + 0.5), out, (h - 0.03) / 2)) for c in range(n)] + [(dim(w - 2 * j - 0.02, 0.03, 0.11), put(m, out + 0.03, z)) for z in (0.35, h - 0.4)] + [(dim(0.025, 0.05, 0.16), put(m + w / 2 - j - 0.09, out + 0.04, h * 0.5))], foot, **wood))
        for i, (q, m, b, w, h) in enumerate([x for x in windows if x[0] == side]):
            j = 0.05; c = b + h / 2; f = thick / 2 + 0.04
            made.append(_boards(f'{name}_Window_{side}{i}', [(dim(j, thick + 0.04, h), put(m + e * (w - j) / 2, 0, c)) for e in (-1, 1)] + [(dim(w + 0.14, thick + 0.07, 0.06), put(m, 0, z)) for z in (b - 0.005, b + h + 0.005)] + [(dim(0.022, 0.022, h), put(m - w / 2 + w * e / 4, 0, c)) for e in (1, 2, 3)], foot, **wood))
            made.append(_boards(f'{name}_Shutter_{side}{i}', [(dim(w / 4 - 0.006, 0.028, h), put(m + e * (w / 2 + w / 4 * (x + 0.5) + 0.01), f - 0.012, c)) for e in (-1, 1) for x in (0, 1)] + [(dim(w / 2 - 0.03, 0.022, 0.06), put(m + e * (w * 0.75 + 0.01), f + 0.012, z)) for e in (-1, 1) for z in (b + h * 0.2, b + h * 0.8)], foot, **wood))
    run = width + 2 * over if one else width / 2 + over; n = max(3, round((length + over) / 0.8)); L = run / math.cos(ang); deep = 0.08
    top = (lambda y: ridge - slope * (width / 2 - y)) if one else (lambda y: ridge - slope * abs(y))
    for side in (-1,) if one else (1, -1):
        p = [((0.06, L - 0.03, deep), (-(length / 2 + over * 0.7) + (length + over * 1.4) * i / n, 0, 0)) for i in range(n + 1)]; mid = 0 if one else side * run / 2
        made.append(_boards(f'{name}_Rafters_{"back" if side > 0 else "front"}', p, base + Vector((0, mid, top(mid) + 0.035 - deep / 2 / math.cos(ang))), rot=(-side * math.degrees(ang), 0, 0), **wood))
    if one:
        for q, y in (('front', -width / 2 - over + 0.12), ('back', width / 2 + over - 0.12)): made.append(box(f'{name}_Beam_{q}', (length + over * 1.6, 0.09, 0.1), base + Vector((0, y, top(y) - 0.09)), **wood))
        made.append(tin(f'{name}_Roof', length + 2 * over, run + 0.04, top(-width / 2 - over - 0.04) + 0.038, top(width / 2 + over) + 0.038, base + Vector((0, width / 2 + over, 0)), both=False, front=True, material=roof_material, **k))
    else:
        made.append(box(f'{name}_RidgeBeam', (length + over * 1.6, 0.09, 0.11), base + Vector((0, 0, ridge - 0.07)), **wood))
        made.append(tin(f'{name}_Roof', length + 2 * over, run + 0.04, top(run + 0.04) + 0.05, ridge + 0.05, base, material=roof_material, **k))
    for o in made[1:]: hang(o, made[0])
    _turned(made, base, turn)
    return made
def hut(name, across=3.5, height=1.8, top=3.4, at=(0, 0, 0), door=(0.8, 1.6), over=0.45, turn=0, wall_material=None, thatch_material=None, wood_material=None, into='Model'):
    """A round hut: mud wall with a real doorway (width, height) at the front (-Y, turned by 'turn' degrees), posts, and a roof of thatch in ragged layers of single bundles. height = top of the wall, top = tip of the roof. Give each hut its own name and a little other size: the name also changes its unevenness."""
    wipe(*[o.name for o in bpy.data.objects if o.name.startswith(name + '_')]); R = across / 2; base = _v(at); seed = sum(map(ord, name)) % 97; rng = np.random.default_rng(seed); made = []; k = dict(into=into); turn_ = Matrix.Rotation(math.radians(turn), 3, 'Z')
    if top <= height: print(f'{name}: top {top} is lower than the wall ({height}), so it was taken as the height of the roof alone: top = {height + top:.2f}'); top += height
    wall_material, thatch_material, wood_material = _usual(wall_material, 'Mud_wall', (0.42, 0.24, 0.12), roughness=0.95, wear=0.3, bumps=0.5), _usual(thatch_material, 'Thatch', (0.34, 0.25, 0.12), roughness=1.0, wear=0.35, bumps=0.5), _usual(wood_material, 'Old_wood', (0.16, 0.11, 0.07), roughness=0.9, wear=0.3, bumps=0.4)
    door = (min(door[0], across * 0.5), min(door[1], height - 0.12))
    w = wall(name + '_Wall', 2 * math.pi * R, height, 0.2, (0, 0, 0), 'X', [(0, 0, door[0], door[1])], rough=0.03, material=wall_material, **k)
    for v in w.data.vertices: a = v.co.x / R; d = R - 0.1 - v.co.y; v.co = turn_ @ Vector((d * math.sin(a), -d * math.cos(a), v.co.z))
    w.location = base; w.data.update(); made.append(w); rise = top - height; out = R + over; slope = rise / R; low = height - slope * over
    posts = []; np_ = max(6, round(across * 2.2))
    for i in range(np_):
        a = math.radians(turn - 90) + (i + 0.5) * 2 * math.pi / np_; c = Vector((math.cos(a), math.sin(a), 0)) * (R + over * 0.55); h = height - slope * over * 0.55 - 0.05
        posts.append(box(f'{name}_Post_{i}', (0.08, 0.08, h), base + Vector((c.x, c.y, h / 2)), rot=(2.5 * _wobble(i, 0, 1, seed), 2.5 * _wobble(i, 0, 2, seed), math.degrees(a)), bevel=0.03, material=wood_material, **k))
    made += posts; top += 0.11; low += 0.11; layers = max(5, round(math.hypot(rise, out) / 0.34)); pts, faces = [], []; n = 72
    for i in range(7):
        for j in range(n): a = 2 * math.pi * j / n; u = i / 6; q = (out - 0.1) * u + 0.02; pts.append((q * math.cos(a), q * math.sin(a), top - 0.06 - (top - low) * u + 0.03 * _wobble(a * 3, u * 4, 0, seed)))
    faces = [(i * n + j, (i + 1) * n + j, (i + 1) * n + (j + 1) % n, i * n + (j + 1) % n) for i in range(6) for j in range(n)] + [tuple(range(n))[::-1]]
    made.append(mesh(name + '_Roof', pts, faces, base, smooth=50, solid=0.05, material=thatch_material, **k)); pts, faces = [], []
    for l in range(layers):
        u1 = (l + 1.15) / layers; u0 = max(0, u1 - 2.1 / layers); m = max(14, round(2 * math.pi * out * u1 / 0.085))
        for j in range(m):
            a = 2 * math.pi * (j + float(rng.uniform(-0.4, 0.4))) / m; e = u1 + float(rng.uniform(-0.045, 0.05)); w_ = float(rng.uniform(0.05, 0.085)); z = len(pts); side = Vector((-math.sin(a), math.cos(a), 0)); twist = float(rng.uniform(-0.25, 0.25))
            for t_, lift, wide in ((u0, 0.02, 0.5), ((u0 + e) / 2, 0.06, 0.9), (e, 0.075 + float(rng.uniform(0, 0.05)), 0.75)):
                q = out * t_; c = Vector((q * math.cos(a + twist * 0.1 * (t_ - u0)), q * math.sin(a + twist * 0.1 * (t_ - u0)), top - (top - low) * t_ + lift - 0.25 * max(0, t_ - 1)))
                for s_, h_ in ((-1, 0), (0, 0.022), (1, 0)): pts.append(tuple(c + side * (w_ * wide * s_ * (0.35 if t_ < 0.06 else 1)) + Vector((0, 0, h_))))
            faces += [(z + 3 * y + x, z + 3 * y + x + 3, z + 3 * y + x + 4, z + 3 * y + x + 1) for y in (0, 1) for x in (0, 1)]
    t = mesh(name + '_Roof_Thatch', pts, faces, base, smooth=50, material=thatch_material, **k); made.append(t); uv = t.data.uv_layers.active.data
    for f in t.data.polygons:  # every bundle shows its own piece of the photo, its length along the straw: no band of the photo runs over the roof
        for c in f.loop_indices: i = t.data.loops[c].vertex_index; b_, q = divmod(i, 9); uv[c].uv = (0.13 * (b_ * 0.618 % 7) + 0.05 * (q % 3), 0.03 + 0.11 * (q // 3) + 0.05 * (b_ * 0.382 % 1))
    for o in made[1:]: hang(o, made[0])
    return made
def wheel(name, across=1.2, at=(0, 0, 0), spokes=12, thick=0.07, material=None, iron=None, into='Model'):
    """A wooden cart wheel with spokes, hub and iron tyre, standing upright: it rolls along X, its axle lies along Y. at = its middle."""
    material, iron = _usual(material, 'Old_wood', (0.16, 0.11, 0.07), roughness=0.9, wear=0.3, bumps=0.4), _usual(iron, 'Old_iron', (0.06, 0.055, 0.05), metallic=0.8, roughness=0.6, wear=0.3); R = across / 2; n = 48
    def ring(nm, r0, r1, t, m):
        p = [(r_ * math.cos(2 * math.pi * i / n), y, r_ * math.sin(2 * math.pi * i / n)) for i in range(n) for r_, y in ((r0, -t / 2), (r1, -t / 2), (r1, t / 2), (r0, t / 2))]
        return mesh(nm, p, [(4 * i + j, 4 * i + (j + 1) % 4, 4 * ((i + 1) % n) + (j + 1) % 4, 4 * ((i + 1) % n) + j) for i in range(n) for j in range(4)], at, bevel=0.005, smooth=40, material=m, into=into)
    made = [ring(name + '_Rim', R - 0.1, R - 0.012, thick, material), ring(name + '_Tyre', R - 0.014, R, thick * 0.85, iron or material), ring(name + '_Hub', 0.001, 0.095, 0.24, material)]
    for i in range(spokes):
        a = 360 * i / spokes; l = R - 0.15; c = Vector((math.cos(math.radians(a)), 0, math.sin(math.radians(a)))) * (0.075 + l / 2)
        made.append(box(f'{name}_Spoke_{i}', (l, 0.035, 0.05), _v(at) + c, rot=(0, -a, 0), bevel=0.008, material=material, into=into))
    for o in made[1:]: hang(o, made[0])
    return made
def cart(name, at=(0, 0, 0), length=2.2, width=1.2, wheel_size=1.2, material=None, iron=None, into='Model', turn=0):
    """An old two-wheeled ox cart: plank bed, rails with posts, axle, two spoked wheels, two long shafts to the front (+X) resting on a prop. turn = degrees the whole cart is turned."""
    wipe(*[o.name for o in bpy.data.objects if o.name.startswith(name + '_')]); material, iron = _usual(material, 'Old_wood', (0.16, 0.11, 0.07), roughness=0.9, wear=0.3, bumps=0.4), _usual(iron, 'Old_iron', (0.06, 0.055, 0.05), metallic=0.8, roughness=0.6, wear=0.3); b = _v(at); z = wheel_size / 2 + 0.14; k = dict(material=material, into=into); n = max(5, round(width / 0.15)); pw = width / n
    made = [_boards(name + '_Bed', [((length + 0.05 * _wobble(i, 1, 0, 3), pw - 0.008, 0.035), (0.02 * _wobble(i, 0, 0, 5), -width / 2 + pw * (i + 0.5), z + 0.1)) for i in range(n)] + [((0.09, width + 0.04, 0.08), (x, 0, z + 0.045)) for x in (-length * 0.4, 0, length * 0.4)], b, **k),
            _boards(name + '_Rails', [((0.05, 0.05, 0.42), (x, y, z + 0.31)) for x in (-length * 0.46, -length * 0.15, length * 0.15, length * 0.46) for y in (-width / 2 + 0.03, width / 2 - 0.03)] + [((length, 0.03, 0.09), (0, y, z + h)) for y in (-width / 2 + 0.03, width / 2 - 0.03) for h in (0.28, 0.46)], b, **k),
            box(name + '_Axle', (0.09, width + 0.5, 0.1), b + Vector((0, 0, z - 0.1)), **k), _boards(name + '_Blocks', [((0.12, 0.07, 0.1), (0, y, z - 0.02)) for y in (-width / 2 + 0.1, width / 2 - 0.1)], b, **k)]
    made += [box(f'{name}_Shaft_{i}', (length * 0.5 + 1.9, 0.07, 0.08), b + Vector((length * 0.25 + 0.95, y, z - 0.005)), **k) for i, y in enumerate((-width / 2 + 0.14, width / 2 - 0.14))]
    made += [box(name + '_Yoke', (0.08, width + 0.1, 0.08), b + Vector((length * 0.5 + 1.8, 0, z + 0.06)), **k), box(name + '_Prop', (0.06, 0.06, z + 0.03), b + Vector((length * 0.5 + 1.5, width / 2 - 0.14, (z + 0.03) / 2 - 0.01)), rot=(0, 4, 0), **k)]
    for q, y in (('L', width / 2 + 0.16), ('R', -width / 2 - 0.16)): made.append(wheel(f'{name}_Wheel{q}', wheel_size, b + Vector((0, y, wheel_size / 2)), material=material, iron=iron, into=into)[0])
    for o in made[1:]: hang(o, made[0])
    _turned(made, b, turn)
    return made
def palm(name, height=12, at=(0, 0, 0), lean=1.5, turn=0, fronds=25, length=3.6, nuts=6, seed=1, bark=None, leaf=None, nut=None, into='Model'):
    """A coconut palm: a curved ringed trunk and a crown of feathered leaves that hang. lean = how far the top stands beside the foot, another seed = another tree. Three objects: name, name_Leaves, name_Nuts."""
    twin_ = _grown(name, f'palm {abs(lean) > 2.2}', height, height, at, turn, into, seed)
    if twin_: return twin_
    rng = np.random.default_rng(seed); r = lambda a, b: float(rng.uniform(a, b)); t0 = math.radians(turn); q = lambda t: Vector((lean * t ** 1.7 * math.cos(t0), lean * t ** 1.7 * math.sin(t0), height * t))
    n = max(24, int(height * 5)); rings = []
    for i in range(n + 1):
        t = i / n; w = (0.15 + 0.13 * math.exp(-t * 14) - 0.04 * t) * (1.07 if i % 2 else 0.97); c = q(t); rings.append([(c.x + w * math.cos(a), c.y + w * math.sin(a), c.z) for a in (2 * math.pi * j / 12 for j in range(12))])
    bark = bark or surface('Palm_bark', (0.16, 0.12, 0.085), roughness=0.95, wear=0.3, bumps=0.6); leaf = leaf or surface('Palm_leaf', (0.07, 0.125, 0.012), roughness=0.8, wear=0.35, bumps=0.1); nut = nut or surface('Palm_nut', (0.13, 0.17, 0.03), roughness=0.5, wear=0.3)
    trunk = loft(name, rings, at, subdiv=0, smooth=60, into=into, material=bark); top = q(1); pts, faces, dry = [], [], []; old = bpy.data.materials.get('Palm_dry') or surface('Palm_dry', (0.20, 0.12, 0.04), roughness=0.95, wear=0.35, bumps=0.1)
    for f in range(fronds):
        k = f / fronds; yaw = f * 2.39996 + r(-0.2, 0.2); rise = math.radians(78 - 105 * k + r(-7, 7)); long = length * r(0.85, 1.1) * (0.7 + 0.3 * min(1, k * 3)); drop = 0.55 + 0.5 * k; d = Vector((math.cos(yaw), math.sin(yaw), 0)); side = Vector((-d.y, d.x, 0)); roll = r(-0.35, 0.35)
        was = len(faces); spine, c = [], top.copy(); m = 42
        for i in range(m + 1): spine.append(c.copy()); g = rise - drop * 1.9 * (i / m) ** 1.3; c = c + (d * math.cos(g) + Vector((0, 0, math.sin(g)))) * (long / m)
        for i in range(m):
            a, b = spine[i], spine[i + 1]; w = 0.024 * (1 - i / m) + 0.004; z = len(pts); pts += [a - side * w, a + side * w, a - Vector((0, 0, w)), b - side * w, b + side * w, b - Vector((0, 0, w))]; faces += [[z, z + 1, z + 4, z + 3], [z + 1, z + 2, z + 5, z + 4], [z + 2, z, z + 3, z + 5]]
        for i in range(4, m):
            t = i / m; a = spine[i]; along = (spine[min(i + 1, m)] - a).normalized(); up = side.cross(along).normalized() * -1; size_ = long * 0.27 * math.sin(math.pi * min(1, 0.16 + t * 0.84)) ** 0.7 + 0.05
            for h in (-1, 1):
                out = (side * h + along * 0.75 + up * (0.25 + roll * h)).normalized(); l = size_ * r(0.85, 1.12); w = along * 0.032; sag = Vector((0, 0, -l * (0.28 + 0.35 * k))); z = len(pts)
                mid = a + out * l * 0.5 + sag * 0.25; end = a + out * l * 0.92 + sag; pts += [a - w * 0.6, a + w * 0.6, mid + w, mid - w, end]; faces += [[z, z + 1, z + 2, z + 3], [z + 3, z + 2, z + 4]]
        dry += [k > 0.84 and r(0, 1) < 0.9] * (len(faces) - was)
    m = bpy.data.meshes.new(name + '_Leaves'); wipe(name + '_Leaves', name + '_Nuts'); m.from_pydata(pts, [], faces); m.update(); leaves = bpy.data.objects.new(name + '_Leaves', m); _coll(into).objects.link(leaves); leaves.location = _v(at); shade(leaves, 60); unwrap(leaves); paint(leaves, leaf); m.materials.append(old); m.polygons.foreach_set('material_index', [int(v) for v in dry]); parts = [trunk, leaves]
    if nuts:
        w, g = [], []
        for i in range(nuts):
            a = 2 * math.pi * i / nuts + r(-0.3, 0.3); c = top + Vector((0.24 * math.cos(a), 0.24 * math.sin(a), -0.2 - r(0, 0.16))); z = len(w); u, v = 10, 6
            w += [c + Vector((0.11 * math.sin(math.pi * j / v) * math.cos(2 * math.pi * e / u), 0.11 * math.sin(math.pi * j / v) * math.sin(2 * math.pi * e / u), 0.14 * math.cos(math.pi * j / v))) for j in range(v + 1) for e in range(u)]; g += [[z + j * u + e, z + (j + 1) * u + e, z + (j + 1) * u + (e + 1) % u, z + j * u + (e + 1) % u] for j in range(v) for e in range(u)]
        parts.append(mesh(name + '_Nuts', w, g, at, smooth=80, into=into, material=nut))
    for o in parts[1:]: hang(o, trunk)
    trunk['drops_grown'] = [f'palm {abs(lean) > 2.2}', str(height), str(height)]; return parts

def _soft(limb, steps=4):
    # A flowing line through the stations instead of straight pieces with corners.
    a = np.array([[*s[:4], s[4] if len(s) > 4 else s[3]] for s in limb], dtype=float); e = np.vstack([2 * a[0] - a[1], a, 2 * a[-1] - a[-2]]); out = []
    for i in range(1, len(e) - 2):
        p, q, r, s = e[i - 1:i + 3]
        for t in np.arange(steps) / steps: c = 0.5 * (2 * q + (r - p) * t + (2 * p - 5 * q + 4 * r - s) * t * t + (3 * q - p - 3 * r + s) * t ** 3); c[3:] = np.maximum(c[3:], np.minimum(q, r)[3:] * 0.9); out.append(tuple(c))
    return out + [tuple(a[-1])]
def body(name, limbs, at=(0, 0, 0), detail=0.006, faces=16000, soften=6, apart=False, **k):
    """ONE skin around limbs that grow into each other (person, animal, plant, root, organic handle). limbs = lists of stations (x, y, z, r) or (x, y, z, r_side, r_depth), each limb a chain that starts INSIDE the part it grows from: torso, neck and head, arm to palm, every finger, leg, foot. More stations where the form swells (shoulder, calf, jaw). detail = smallest thing kept, in metres."""
    b = bmesh.new(); n = 20
    for i, limb in enumerate(limbs):
        if len(limb) < 2: raise ValueError(f'{name}: limb {i} needs at least 2 stations')
        limb = _soft(limb); pts = [_v(s[:3]) for s in limb]; rr = [(s[3], s[4] if len(s) > 4 else s[3]) for s in limb]
        # Round ends: two more small rings beyond the first and the last station.
        d0 = (pts[0] - pts[1]).normalized(); d1 = (pts[-1] - pts[-2]).normalized(); r0, r1 = min(rr[0]), min(rr[-1])
        P = [pts[0] + d0 * r0 * 0.9, pts[0] + d0 * r0 * 0.55] + pts + [pts[-1] + d1 * r1 * 0.55, pts[-1] + d1 * r1 * 0.9]; Q = [(a * 0.42, c * 0.42) for a, c in rr[:1]] + [(a * 0.83, c * 0.83) for a, c in rr[:1]] + rr + [(a * 0.83, c * 0.83) for a, c in rr[-1:]] + [(a * 0.42, c * 0.42) for a, c in rr[-1:]]
        rows = []
        for j, (p, (ra, rb)) in enumerate(zip(P, Q)):
            t = (P[min(j + 1, len(P) - 1)] - P[max(j - 1, 0)]).normalized(); s = Vector((0, 1, 0)).cross(t)
            if s.length < 0.15: s = Vector((1, 0, 0)) - t * t.x
            s.normalize(); u = t.cross(s); rows.append([b.verts.new(p + s * ra * math.cos(2 * math.pi * q / n) + u * rb * math.sin(2 * math.pi * q / n)) for q in range(n)])
        for x, y in zip(rows, rows[1:]):
            for q in range(n): b.faces.new((x[q], x[(q + 1) % n], y[(q + 1) % n], y[q]))
        b.faces.new(rows[0][::-1]); b.faces.new(rows[-1])
    bmesh.ops.recalc_face_normals(b, faces=b.faces[:]); m = bpy.data.meshes.new(name); b.to_mesh(m); b.free(); p = [tuple(v.co) for v in m.vertices]; f = [tuple(x.vertices) for x in m.polygons]; bpy.data.meshes.remove(m)
    o = mesh(name, p, f, at, **k); q = o.modifiers.new('One', 'REMESH'); q.mode = 'VOXEL'; q.voxel_size = detail; q.use_smooth_shade = True; bake(o)
    if soften: q = o.modifiers.new('Soft', 'SMOOTH'); q.factor = 0.5; q.iterations = soften; bake(o)
    if len(o.data.polygons) > faces: q = o.modifiers.new('Less', 'DECIMATE'); q.ratio = faces / len(o.data.polygons) / 2; q.use_symmetry = False; bake(o)
    b = bmesh.new(); b.from_mesh(o.data); left = set(b.verts); bits = []
    while left:
        st = [left.pop()]; g = [st[0]]
        while st:
            for e in st.pop().link_edges:
                for v in e.verts:
                    if v in left: left.remove(v); st.append(v); g.append(v)
        bits.append(g)
    b.free()
    if k.get('material'): paint(o, k['material'])
    shade(o, 60); unwrap(o)
    if len(bits) > 1 and not apart: print(f'{name}: {len(bits)} separate pieces. A limb does not start inside the part it should grow from.')
    return o
def cover(o, name, where, thick=0.008, into=None, material=None, ease=0.004):
    """Clothing, armour, bark or fur shell that fits: copies the faces of a skin for which where(x, y, z) is True (world metres), moves them out by ease and gives them thickness. Make several with different where: shirt, trousers, boots, hair."""
    old = bpy.data.objects.get(name)
    if old: bpy.data.objects.remove(old)
    w = _world(o); b = bmesh.new(); b.from_mesh(o.data); out = [f for f in b.faces if not where(*(w @ f.calc_center_median()))]
    if len(out) == len(b.faces): b.free(); lo, hi, _ = size(o); raise ValueError(f'{name}: nothing of {o.name} is there; it reaches from {lo} to {hi}')
    bmesh.ops.delete(b, geom=out, context='FACES')
    for _ in range(25): # an even hem instead of a saw edge
        e = [v for v in b.verts if any(x.is_boundary for x in v.link_edges)]; new = {v: sum(((x.other_vert(v)).co for x in v.link_edges if x.is_boundary), Vector()) / max(1, sum(x.is_boundary for x in v.link_edges)) for v in e}
        for v, c in new.items(): v.co = v.co.lerp(c, 0.5)
    b.normal_update(); go = {v: v.normal.copy() for v in b.verts}
    for v, d in go.items(): v.co += d * ease
    m = bpy.data.meshes.new(name); b.to_mesh(m); b.free(); m.materials.clear(); c = bpy.data.objects.new(name, m); (_coll(into) if into else o.users_collection[0]).objects.link(c); c.matrix_basis = w
    q = c.modifiers.new('Thick', 'SOLIDIFY'); q.thickness = thick; q.offset = 1; q.use_even_offset = False; q.use_quality_normals = True; bake(c); shade(c, 50); unwrap(c)
    if material: paint(c, material)
    return c
def rig(objects, bones, name='Rig'):
    """Bones that move the model. bones = {'Name': (head, tail, 'Parent' or None), ...} in world metres. Every object follows the nearest bones with soft weights."""
    wipe(name); obs = [o for o in _objs(objects) if o.type == 'MESH']; a = bpy.data.armatures.new(name); r = bpy.data.objects.new(name, a); obs[0].users_collection[0].objects.link(r); vl = bpy.context.view_layer; vl.objects.active = r; bpy.ops.object.mode_set(mode='EDIT')
    try:
        for n, (h, t, p) in bones.items(): e = a.edit_bones.new(n); e.head = _v(h); e.tail = _v(t)
        for n, (h, t, p) in bones.items():
            if p: a.edit_bones[n].parent = a.edit_bones[p]
    finally: bpy.ops.object.mode_set(mode='OBJECT')
    H = np.array([bones[n][0] for n in bones], dtype=float); D = np.array([bones[n][1] for n in bones], dtype=float) - H; L = (D * D).sum(1)
    for o in obs:
        w = np.array(_world(o)); c = np.array([v.co[:] for v in o.data.vertices]) @ w[:3, :3].T + w[:3, 3]; d = np.empty((len(c), len(H)))
        for i in range(len(H)): s = np.clip(((c - H[i]) @ D[i]) / max(L[i], 1e-9), 0, 1); d[:, i] = np.linalg.norm(c - H[i] - s[:, None] * D[i], axis=1)
        near = d.min(1, keepdims=True); g = 1 / (d / (near + 0.004)) ** 6; g[g < 0.05] = 0; top = np.argsort(-g, 1)[:, :4]; keep = np.zeros_like(g); np.put_along_axis(keep, top, np.take_along_axis(g, top, 1), 1); keep /= keep.sum(1, keepdims=True); o.vertex_groups.clear()
        for i, n in enumerate(bones):
            vg = o.vertex_groups.new(name=n); q = np.round(keep[:, i], 2)
            for x in np.unique(q[q > 0]): vg.add([int(j) for j in np.nonzero(q == x)[0]], float(x), 'REPLACE')
        for q in [q for q in o.modifiers if q.type == 'ARMATURE']: o.modifiers.remove(q)
        q = o.modifiers.new('Rig', 'ARMATURE'); q.object = r; hang([o], r)
    bpy.context.view_layer.update(); return r
def _tree(o):
    from mathutils.bvhtree import BVHTree
    w = _world(o); return BVHTree.FromPolygons([w @ v.co for v in o.data.vertices], [tuple(p.vertices) for p in o.data.polygons])
def cut(o, tools, keep=False):
    """Take the shape of other objects out of o: wheel arches (a lathe), openings, and joints between panels (a thin panel or strip that goes a few mm into the skin). The tools are removed afterwards. The cut faces get the tool's material when it has one."""
    for t in _objs(tools):
        before = o.data.copy(); q = o.modifiers.new('Cut', 'BOOLEAN'); q.operation = 'DIFFERENCE'; q.solver = 'EXACT'; q.object = t; bpy.context.view_layer.update(); bake(o)
        if len(o.data.polygons) < 4: old = o.data; o.data = before; bpy.data.meshes.remove(old); raise ValueError(f'{t.name} took everything away from {o.name}: it is too big or stands wrong. Nothing was changed.')
        bpy.data.meshes.remove(before)
        if not keep: d = t.data; bpy.data.objects.remove(t); (bpy.data.meshes.remove(d) if not d.users else None)
    shade(o, 30); unwrap(o); return o
def _outline(b, w, line, axis, side):
    h = 'XYZ'.index(axis.upper()); u, v = [i for i in range(3) if i != h]; line = [(float(p), float(q)) for p, q in line]; inv = w.inverted(); lo = [min(p[i] for p in line) for i in (0, 1)]; hi = [max(p[i] for p in line) for i in (0, 1)]
    def faces():
        for f in b.faces:
            c = [w @ x.co for x in f.verts]; n = (w.to_3x3() @ f.normal)[h]
            if (side == '+' and n <= 0) or (side == '-' and n >= 0) or abs(n) < 1e-3: continue
            if min(p[u] for p in c) < hi[0] and max(p[u] for p in c) > lo[0] and min(p[v] for p in c) < hi[1] and max(p[v] for p in c) > lo[1]: yield f
    for p, q in zip(line, line[1:] + line[:1]):
        n = Vector((0, 0, 0)); n[u] = -(q[1] - p[1]); n[v] = q[0] - p[0]
        if n.length < 1e-9: continue
        c = Vector((0, 0, 0)); c[u], c[v] = p; g = []
        for f in faces():
            # Only faces this edge of the outline runs through, so the rest of the skin stays as it is.
            s = [(((w @ x.co)[u] - p[0]) * (q[0] - p[0]) + ((w @ x.co)[v] - p[1]) * (q[1] - p[1])) / ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2) for x in f.verts]
            if max(s) > 0 and min(s) < 1: g.append(f)
        geo = list({e for f in g for e in f.edges}) + list({x for f in g for x in f.verts}) + g
        if g: bmesh.ops.bisect_plane(b, geom=geo, dist=1e-6, plane_co=inv @ c, plane_no=(inv.to_3x3() @ n).normalized())
    def inside(x, y):
        r = False
        for (a, c), (d, e) in zip(line, line[1:] + line[:1]):
            if (c > y) != (e > y) and x < (d - a) * (y - c) / (e - c) + a: r = not r
        return r
    return lambda x, y, z, nx, ny, nz: inside((x, y, z)[u], (x, y, z)[v]) and abs((nx, ny, nz)[h]) > 0.05 and (side == 'both' or ((nx, ny, nz)[h] > 0) == (side == '+'))
def region(o, where, material, sink=0.0, frame=0.0, axis='Y', side='both'):
    """Give a part of ONE skin another material: windows in a cabin, a stripe, a sole. where = outline [(a, b), ...] in world metres seen along axis (Y: (x, z), X: (y, z), Z: (x, y)), cut in with clean edges on side '+', '-' or 'both'; or a function (x, y, z, nx, ny, nz) -> True that picks whole faces. frame leaves a border of the old material, sink pushes the area inwards (0.004 looks like glass set in a frame)."""
    m = o.data; w = _world(o); r = w.to_3x3(); material = _stuff(material)
    if material.name not in m.materials: m.materials.append(material)
    k = m.materials.find(material.name); b = bmesh.new(); b.from_mesh(m)
    if not callable(where): where = _outline(b, w, where, axis, side)
    b.faces.ensure_lookup_table(); f = [x for x in b.faces if where(*(w @ x.calc_center_median()), *(r @ x.normal).normalized())]
    if not f: b.free(); lo, hi, _ = size(o); raise ValueError(f'no face of {o.name} is in that region; it reaches from {lo} to {hi}. Use subdiv=2 for a finer skin.')
    if sink or frame: bmesh.ops.inset_region(b, faces=f, thickness=max(frame, 0.002), depth=-sink, use_even_offset=True, use_boundary=True)
    for x in f: x.material_index = k
    n = len(f); b.to_mesh(m); b.free(); shade(o, 30); unwrap(o); return n
def wrap(o, onto, axis='Y', lift=0.0):
    """Bend a flat part onto a curved skin (lamp, badge, door skin, pocket): every point keeps its thickness and moves along the axis until the part lies on the surface. Give it enough points first (kit.panel(..., cells=8))."""
    t = _tree(onto); w = _world(o); inv = w.inverted(); k = 'XYZ'.index(axis.upper()); pts = [w @ v.co for v in o.data.vertices]; mid = (_v(size(onto)[0]) + _v(size(onto)[1])) / 2; here = sum(p[k] for p in pts) / len(pts); side = 1 if here >= mid[k] else -1; base = min(p[k] * side for p in pts); new = []; missed = 0
    for p in pts:
        s = p.copy(); s[k] = side * 1e3; d = Vector([-side if i == k else 0 for i in range(3)]); h = t.ray_cast(s, d)[0]
        if h is None: h = t.find_nearest(p)[0]; missed += 1
        q = p.copy(); q[k] = h[k] + side * (p[k] * side - base + lift); new.append(q)
    if missed == len(pts): raise ValueError(f'{o.name} does not lie in front of {onto.name} along {axis}')
    for v, q in zip(o.data.vertices, new): v.co = inv @ q
    o.data.update(); shade(o, 30); unwrap(o); return o
def _between(xs, ys, x):
    """Through all given values without overshooting (monotone cubic)."""
    if x <= xs[0]: return ys[0]
    if x >= xs[-1]: return ys[-1]
    i = next(i for i in range(len(xs) - 1) if x <= xs[i + 1]); h = xs[i + 1] - xs[i]
    d = [(ys[k + 1] - ys[k]) / (xs[k + 1] - xs[k]) for k in range(len(xs) - 1)]
    m = [0.0 if a * b <= 0 else 2 * a * b / (a + b) for a, b in zip(d, d[1:])]; m = [d[0]] + m + [d[-1]]
    t = (x - xs[i]) / h; s = 1 - t
    return ys[i] * (1 + 2 * t) * s * s + m[i] * h * t * s * s + ys[i + 1] * t * t * (3 - 2 * t) - m[i + 1] * h * t * t * s

def hull(name, stations, wheels=(), windows=(), screens=(), doors=(), material=None, glass_material=None, dark=None, into='Model', well=0.3, lip=0.012, step=0.07):
    """The body of a car, van, bus, truck cab or train as ONE closed skin, its length along X. stations, from one end to the other, 7 or more: (x, half_width, bottom, belt, top, roof_half_width).
    belt = the line under the windows; top = highest point there (hood, screen, roof or boot); roof_half_width is a little less than half_width. wheels: (x, z, opening_radius), cut on both sides, with wells and lips.
    windows: (x_from, x_to) of each side window, pillars stay between them. screens: (x_from, x_to) where the top climbs or falls between hood and roof. doors: (x_from, x_to), joints on both sides below the windows. Glass becomes the object <name>_Glass, the lips <name>_Lips, the joints <name>_Joints. Lamps, grille, mirrors, handles and seats are parts of their own."""
    st = sorted([tuple(float(c) for c in s) for s in stations])
    if len(st) < 4 or any(len(s) != 6 for s in st): raise ValueError('stations: at least 4 of (x, half_width, bottom, belt, top, roof_half_width)')
    for s in st:
        if not s[2] < s[3] <= s[4] or s[1] <= 0 or s[5] <= 0: raise ValueError(f'station at x={s[0]}: bottom < belt <= top, and widths above 0, please')
    X = [s[0] for s in st]; at = lambda x: [_between(X, [s[i] for s in st], x) for i in range(1, 6)]
    a, b = X[0], X[-1]; soft = min(0.05, (b - a) * 0.02)
    for x0, x1 in list(windows) + list(screens):
        if not a < min(x0, x1) < max(x0, x1) < b: raise ValueError(f'opening {x0}..{x1} is not inside the body {a}..{b}')
    for x, z, r in wheels:
        belt = min(at(x + k * r)[2] for k in (-0.5, 0, 0.5))
        if z + r > belt - 0.03: raise ValueError(f'the wheel opening at x={x} reaches z={z + r:.2f}, but the belt there is at {belt:.2f}: put the belt of the stations near it at {z + r + 0.05:.2f} or higher, or make the opening smaller')
    fixed = sorted({a, b, a + soft, b - soft} | {float(x) for w in list(windows) + list(screens) for x in w}); xs = []
    for p, q in zip(fixed, fixed[1:]): n = max(1, round((q - p) / step)); xs += [p + (q - p) * i / n for i in range(n)]
    xs.append(b)
    def half(x, tuck=1.0):
        w, lo, belt, top, r = at(x); h = belt - lo; e = 0.95 * w; up = top - belt; r = min(r, e)
        mid = (lo + top) / 2; line = [(0, lo), (0.5 * w, lo), (0.92 * w, lo), (0.985 * w, lo + 0.1 * h), (w, lo + 0.35 * h), (w, lo + 0.68 * h), (0.985 * w, belt - 0.05 * h), (e, belt), (e + (r - e) * 0.1, belt + 0.1 * up), (e + (r - e) * 0.86, belt + 0.86 * up), (r * 0.9, belt + 0.97 * up), (r * 0.5, top), (0, top)]
        return [(y * tuck, mid + (z - mid) * tuck) for y, z in line]
    pts, faces, kind = [], [], []; R = 24; J = lambda i: i if i <= 12 else 24 - i
    for x in xs:
        line = half(x, 0.93 if x in (a, b) else 1.0); pts += [(x, line[J(i)][0] * (1 if i <= 12 else -1), line[J(i)][1]) for i in range(R)]
    inside = lambda x, spans: any(min(s) < x < max(s) for s in spans)
    for c in range(len(xs) - 1):
        m = (xs[c] + xs[c + 1]) / 2
        for i in range(R):
            lo = min(J(i), J((i + 1) % R)); faces.append((c * R + i, c * R + (i + 1) % R, (c + 1) * R + (i + 1) % R, (c + 1) * R + i))
            kind.append(1 if (lo == 8 and inside(m, windows)) or (lo >= 10 and inside(m, screens)) else 0)
    for c in (0, len(xs) - 1):
        for j in range(12):
            q = [c * R + j, c * R + j + 1, c * R + (24 - j - 1) % R, c * R + (24 - j) % R]; faces.append(tuple(dict.fromkeys(q))); kind.append(0)
    wipe(name + '_Glass', name + '_Lips', name + '_Joints'); o = mesh(name, pts, faces, into=into, smooth=40)
    paintwork = material or surface(name + '_Paint', (0.6, 0.05, 0.05), 0.3, 0.3, wear=0.02, bumps=0.02); pane = glass_material or glass(name + '_Window', (0.25, 0.3, 0.34), 0.45); black = dark or surface(name + '_Well', (0.02, 0.02, 0.02), 0, 0.8)
    o.data.materials.clear(); [o.data.materials.append(m) for m in (paintwork, pane, black)]
    from mathutils.kdtree import KDTree
    near = KDTree(len(faces))
    for i, f in enumerate(faces): near.insert(sum((Vector(pts[v]) for v in f), Vector()) / len(f), i)
    near.balance()
    for f in o.data.polygons: f.material_index = kind[near.find(sum((o.data.vertices[v].co for v in f.vertices), Vector()) / len(f.vertices))[1]]
    rims = []; seams = []
    def on_side(x, z, s):
        line = half(x)[2:8]; return (x, s * next((p[0] + (q[0] - p[0]) * (z - p[1]) / max(q[1] - p[1], 1e-6) for p, q in zip(line, line[1:]) if p[1] <= z <= q[1]), at(x)[0]), z)
    for x, z, r in wheels:
        w = at(x)[0]
        for s in (1, -1):
            t = lathe('Tool', [(0, 0), (r, 0), (r, well + 0.2), (0, well + 0.2)], (x, s * (w - well) if s > 0 else -(w + 0.2), z), axis='Y', sides=64, into=into, material=black); cut(o, t)
            arc = []
            for i in range(49):
                g = math.radians(-60 + 300 * i / 48); px, pz = x + r * math.cos(g), z + r * math.sin(g); low, belt = at(px)[1:3]
                if pz < low + 0.01 or pz > belt - 0.005: continue
                arc.append(on_side(px, pz, s))
            if lip and len(arc) > 3: rims.append(tube(f'Lip{len(rims)}', arc, lip, sides=8, into=into, material=paintwork))
    for d0, d1 in doors:
        for s in (1, -1):
            way = [(d0, k) for k in range(8, -1, -1)] + [(d0 + (d1 - d0) * k / 12, 0) for k in range(1, 12)] + [(d1, k) for k in range(9)]; line = []
            for x, k in way:
                low, belt = at(x)[1:3]; z = low + (belt - low) * (0.16 + 0.8 * k / 8)
                if all((x - wx) ** 2 + (z - wz) ** 2 > (r + lip) ** 2 for wx, wz, r in wheels): line.append(on_side(x, z, s))
            if len(line) > 3: seams.append(tube(f'Joint{len(seams)}', line, 0.004, sides=6, into=into, material=black))
    me = bmesh.new(); me.from_mesh(o.data); panes = [f for f in me.faces if f.material_index == 1]
    if panes:
        bmesh.ops.inset_region(me, faces=panes, thickness=0.012, depth=-0.008, use_even_offset=True); panes = [f for f in me.faces if f.material_index == 1 and f in set(panes)]
        g = bmesh.new(); seen = {}
        for f in panes: g.faces.new([seen.setdefault(v, None) or seen.__setitem__(v, g.verts.new(v.co)) or seen[v] for v in f.verts])
        for f in me.faces:
            if f.material_index == 1 and f not in set(panes): f.material_index = 2
        bmesh.ops.delete(me, geom=panes, context='FACES'); d = bpy.data.meshes.new(name + '_Glass'); g.to_mesh(d); g.free(); d.materials.append(pane)
        p = bpy.data.objects.new(name + '_Glass', d); _coll(into).objects.link(p); shade(p, 40); unwrap(p); hang(p, o)
    me.to_mesh(o.data); me.free()
    for part, some, m0 in (('_Lips', rims, paintwork), ('_Joints', seams, black)):
        if not some: continue
        d = bmesh.new()
        for t in some: w = _world(t); n = len(d.verts); d.from_mesh(t.data); d.verts.ensure_lookup_table(); [setattr(v, 'co', w @ v.co) for v in d.verts[n:]]
        m = bpy.data.meshes.new(name + part); d.to_mesh(m); d.free(); m.materials.append(m0); wipe(*[t.name for t in some]); l = bpy.data.objects.new(name + part, m); _coll(into).objects.link(l); shade(l, 40); unwrap(l); hang(l, o)
    shade(o, 40); unwrap(o); return o

def around(o, count, axis='Y', centre=(0, 0, 0)):
    """Repeat an object count times around a world axis line through centre, as ONE object (spokes, bolts, petals)."""
    w = _world(o); c = Matrix.Translation(_v(centre)); return _many(o, [c @ Matrix.Rotation(2 * math.pi * i / count, 4, axis.upper()) @ c.inverted() @ w for i in range(count)])
def copies(o, places):
    """Repeat an object at these world places as ONE object (rivets, bolts, studs)."""
    w = _world(o); return _many(o, [Matrix.Translation(_v(p)) @ w.to_3x3().to_4x4() for p in places])
def _many(o, mats):
    inv = _world(o).inverted(); b = bmesh.new()
    for m in mats:
        t = o.data.copy(); t.transform(inv @ m); b.from_mesh(t); bpy.data.meshes.remove(t)
    b.to_mesh(o.data); b.free(); o.data.update(); return o
def twin(o, name, axis='Y'):
    """A mirrored copy on the other side of the middle (left and right door, mirror, lamp)."""
    old = bpy.data.objects.get(name)
    if old: bpy.data.objects.remove(old)
    k = 'XYZ'.index(axis.upper()); s = Matrix.Diagonal([-1 if i == k else 1 for i in range(3)] + [1]); n = o.copy(); n.data = o.data.copy(); n.name = n.data.name = name; w = _world(o)
    at = w.translation.copy(); at[k] *= -1; n.parent = None; n.matrix_parent_inverse.identity(); n.data.transform(Matrix.Translation(-at) @ s @ w); n.data.flip_normals(); n.matrix_basis = Matrix.Translation(at)
    for c in o.users_collection: c.objects.link(n)
    return n
def hang(child, parent):
    """Parent without a jump: the child stays where it is and follows the parent from now on."""
    for c in _objs(child): w = _world(c); c.parent = parent; c.matrix_parent_inverse = _world(parent).inverted(); c.matrix_basis = w; _rest(c)
    return child
def _rest(o):
    # Where the part belongs on its parent: a script that moves parent and parts pulls them apart, and nobody notices.
    if o.parent: o['drops_rest'] = [v for row in _world(o.parent).inverted() @ _world(o) for v in row]
def _named(name):
    """All parts of one built thing: the object, the collection, or everything called name_..."""
    if not isinstance(name, str): return _objs(name)
    obs = [o for o in bpy.data.objects if o.name == name or o.name.startswith(name + '_')]
    return obs or _objs(name)
def mend(name):
    """Puts parts that were pulled off back where they belong on their parent."""
    n = 0; obs = {o for p in _named(name) for o in [p, *_head(p).children_recursive]}
    for o in sorted(obs, key=lambda o: len(_up(o))):
        if not o.parent or 'drops_rest' not in o: continue
        r = list(o['drops_rest']); m = Matrix([r[i:i + 4] for i in (0, 4, 8, 12)]); n += ((_world(o.parent) @ m).translation - _world(o).translation).length > 0.001
        o.matrix_basis = o.matrix_parent_inverse.inverted() @ m
    bpy.context.view_layer.update(); return f'{n} parts of {name} put back' if n else f'Every part of {name} already sits right on its parent'
def place(name, x, y, turn=None, ground='Ground', sink=0.0):
    """Moves one whole built thing (a house, hut, cart, palm by its name) so that its foot stands on the ground at x, y; turn = degrees it is turned further. Parts go along: never add to the location of single parts."""
    obs = _named(name)
    if not obs: raise ValueError(f'There is nothing called {name}')
    if all(o.parent for o in obs): top = _head(obs[0]); obs = [top, *top.children_recursive]  # a single part named in a loop: the whole thing goes, never the part alone
    heads = [o for o in obs if o.parent not in obs]; lo, hi, s = size(obs); main = heads[0]; at = _foot(main); c = Vector((at.x, at.y, lo[2])) if len(heads) == 1 or main.get('drops_foot') else Vector(((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]))
    mine = {o.name for o in obs}; there = not isinstance(ground, str) or bpy.data.collections.get(ground) or bpy.data.objects.get(ground) or ground == 'Ground' and any(o.get('drops_ground') for o in bpy.data.objects); under = [o for o in (_objs(ground) if there else []) if o.name not in mine]; z = drop(under, x, y, sink) if under else None
    m = Matrix.Translation((x, y, c.z if z is None else z)) @ Matrix.Rotation(math.radians(turn or 0), 4, 'Z') @ Matrix.Translation(-c)
    for o in heads: w = m @ _world(o); o.matrix_basis = (_world(o.parent) @ o.matrix_parent_inverse).inverted() @ w if o.parent else w
    bpy.context.view_layer.update(); return f'{name} stands at {round(x, 2)}, {round(y, 2)}, {round(c.z if z is None else z, 2)}'
def move(what, by):
    """Move by this much, once. Children go with their parent."""
    obs = _objs(what)
    for o in obs:
        if o.parent in obs: continue
        w = _world(o); w.translation += _v(by); o.matrix_basis = (_world(o.parent) @ o.matrix_parent_inverse).inverted() @ w if o.parent else w
    bpy.context.view_layer.update()
def fit(what, dims=None, ground=True, centre=True):
    """Scale the whole model to dims (x, y, z; None = keep), stand it on z = 0 and centre it. Scale stays applied."""
    obs = _objs(what); lo, hi, s = size(obs); k = [d / c if d and c else 1 for d, c in zip(dims or (None,) * 3, s)]
    b = [-(l + h) / 2 * f if centre else 0 for l, h, f in zip(lo, hi, k)]; b[2] = -lo[2] * k[2] if ground else 0
    S = Matrix.Translation(b) @ Matrix.Diagonal(k + [1]); w = {o: _world(o) for o in obs}
    for o in sorted(obs, key=lambda o: len(_up(o))):
        t = Matrix.Translation(S @ w[o].translation); o.matrix_basis = (_world(o.parent) @ o.matrix_parent_inverse).inverted() @ t if o.parent else t
        if o.type == 'MESH':
            if o.data.users > 1: o.data = o.data.copy()
            o.data.transform(t.inverted() @ S @ w[o]); o.data.update()
    for o in obs: _rest(o)
    bpy.context.view_layer.update(); return size(obs)
def _up(o): return [o] + _up(o.parent) if o.parent else []

def surface(name, colour, metallic=0.0, roughness=0.5, wear=0.08, bumps=0.15, grain='even', px=1024, metres=1.0):
    """A material with three real packed pictures (colour, roughness, normal) that tile: wear = how much colour and roughness vary, bumps = depth, grain 'even', 'brushed' or 'fine'."""
    rng = np.random.default_rng(sum(map(ord, name)))
    def noise(fx, fy):
        f = np.fft.fft2(rng.standard_normal((px, px))); y, x = np.meshgrid(np.fft.fftfreq(px) * px, np.fft.fftfreq(px) * px, indexing='ij'); a = np.fft.ifft2(f * np.exp(-(x / fx) ** 2 - (y / fy) ** 2)).real; return a / (abs(a).max() + 1e-9)
    big = noise(5, 5); small = {'brushed': lambda: noise(4, 260), 'fine': lambda: noise(300, 300)}.get(grain, lambda: noise(60, 60))(); mix = 0.6 * big + 0.4 * small
    h = small * bumps; gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 4; gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 4; z = 1 / np.sqrt(gx * gx + gy * gy + 1)
    rgb = np.array([c / 12.92 if c < 0 else (1.055 * c ** (1 / 2.4) - 0.055 if c > 0.0031308 else c * 12.92) for c in colour[:3]])
    pics = {'colour': np.clip(rgb * (1 + wear * mix[..., None]), 0, 1), 'roughness': np.clip(roughness + wear * mix, 0.02, 1)[..., None].repeat(3, 2), 'normal': np.stack([-gx * z, -gy * z, z], 2) * 0.5 + 0.5}
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name); m.use_nodes = True; t = m.node_tree; t.nodes.clear(); m.pop('drops_toned', None)
    out = t.nodes.new('ShaderNodeOutputMaterial'); s = t.nodes.new('ShaderNodeBsdfPrincipled'); t.links.new(s.outputs[0], out.inputs[0]); s.inputs['Metallic'].default_value = metallic
    uv = t.nodes.new('ShaderNodeUVMap'); mp = t.nodes.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = (1 / metres,) * 3; t.links.new(uv.outputs[0], mp.inputs[0])
    for key, a in pics.items():
        n = f'{name}_{key}'; old = bpy.data.images.get(n)
        if old: bpy.data.images.remove(old)
        i = bpy.data.images.new(n, px, px); i.colorspace_settings.name = 'sRGB' if key == 'colour' else 'Non-Color'; full = np.ones((px, px, 4), dtype=np.float32); full[..., :3] = a; i.pixels.foreach_set(full.ravel()); i.update(); i.pack()
        x = t.nodes.new('ShaderNodeTexImage'); x.image = i; t.links.new(mp.outputs[0], x.inputs[0])
        if key == 'normal': nm = t.nodes.new('ShaderNodeNormalMap'); t.links.new(x.outputs[0], nm.inputs['Color']); t.links.new(nm.outputs[0], s.inputs['Normal'])
        else: t.links.new(x.outputs[0], s.inputs['Base Color' if key == 'colour' else 'Roughness'])
    m.diffuse_color = (*colour[:3], 1); return m
def _maps(folder):
    """Which picture of a downloaded surface is which, by its file name: {colour, normal, arm, rough, metal, clear}."""
    folder = _lib(folder)
    if not os.path.isdir(folder): raise ValueError(f'There is no folder {folder}. Give the folder that free_asset saved, as a full path.')
    files = [os.path.join(d, f) for d, _, fs in os.walk(folder) for f in sorted(fs) if f.lower().endswith(('.jpg', '.jpeg', '.png', '.exr'))]; got = {}
    for key, marks in (('colour', ('_diff', '_col', '_albedo', '_basecolor')), ('normal', ('_nor_gl', '_normal', '_nor_')), ('arm', ('_arm',)), ('rough', ('_rough',)), ('metal', ('_metal',)), ('clear', ('_opacity', '_alpha'))):
        hit = [f for f in files if any(q in os.path.basename(f).lower() for q in marks)]
        if hit: got[key] = hit[0]
    if 'colour' not in got: raise ValueError(f'No colour picture (..._diff_...) in {folder}. Files: {[os.path.basename(f) for f in files][:12]}')
    return got
def _earthy(file):
    """How much a photographed surface looks like bare earth, 0 for not at all: brown to ochre, strong enough in colour, and even."""
    import colorsys
    i = bpy.data.images.load(file, check_existing=False); i.scale(16, 16); a = np.empty(1024, np.float32); i.pixels.foreach_get(a); bpy.data.images.remove(i); a = a.reshape(-1, 4)[:, :3]; h, s, v = colorsys.rgb_to_hsv(*(float(x) for x in a.mean(0))); l = a.mean(1)
    return v if 0.03 < h < 0.13 and s > 0.33 and l.std() / max(l.mean(), 1e-3) < 0.07 else 0
def photo(name, folder, metres=2.0, tint=None):
    """A material from a folder of photographed pictures (what free_asset saved): colour, normal, roughness, metal, see-through. metres = how wide one picture is on the wall."""
    got = _maps(folder); m = bpy.data.materials.get(name) or bpy.data.materials.new(name); m.use_nodes = True; t = m.node_tree; t.nodes.clear(); m.pop('drops_toned', None)
    out = t.nodes.new('ShaderNodeOutputMaterial'); s = t.nodes.new('ShaderNodeBsdfPrincipled'); t.links.new(s.outputs[0], out.inputs[0])
    uv = t.nodes.new('ShaderNodeUVMap'); mp = t.nodes.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = (1 / metres,) * 3; t.links.new(uv.outputs[0], mp.inputs[0]); pic = {}
    for key, f in got.items():
        x = t.nodes.new('ShaderNodeTexImage'); x.image = bpy.data.images.load(f, check_existing=True); x.image.colorspace_settings.name = 'sRGB' if key == 'colour' else 'Non-Color'; t.links.new(mp.outputs[0], x.inputs[0]); pic[key] = x.outputs[0]
    c = pic['colour']
    if tint:
        q = t.nodes.new('ShaderNodeMix'); q.data_type = 'RGBA'; q.blend_type = 'MULTIPLY'; q.inputs[0].default_value = 1; t.links.new(c, q.inputs[6]); q.inputs[7].default_value = (*tint[:3], 1); c = q.outputs[2]
    t.links.new(c, s.inputs['Base Color'])
    if 'normal' in pic: nm = t.nodes.new('ShaderNodeNormalMap'); t.links.new(pic['normal'], nm.inputs['Color']); t.links.new(nm.outputs[0], s.inputs['Normal'])
    if 'arm' in pic: d = t.nodes.new('ShaderNodeSeparateColor'); t.links.new(pic['arm'], d.inputs[0]); t.links.new(d.outputs[1], s.inputs['Roughness']); t.links.new(d.outputs[2], s.inputs['Metallic'])
    else:
        for key, to in (('rough', 'Roughness'), ('metal', 'Metallic')):
            if key in pic: t.links.new(pic[key], s.inputs[to])
    if 'clear' in pic: t.links.new(pic['clear'], s.inputs['Alpha'])
    i = bpy.data.images.load(got['colour'], check_existing=True); k = i.copy(); k.scale(1, 1); m.diffuse_color = (*[max(0.0, v) ** 2.2 for v in k.pixels[:3]], 1); bpy.data.images.remove(k)
    if re.search(r'mud|clay|earth|adobe|(?:^|_)mati', str(name), re.I) and not _earthy(got['colour']):  # chosen by its name: a mud wall of grey plaster with holes
        here = os.path.normpath(_lib(folder)); lib = os.path.dirname(here); better = []
        for d in sorted(os.listdir(lib))[:60]:
            if not os.path.isdir(os.path.join(lib, d)) or os.path.join(lib, d) == here or re.search('iron|metal|roof|plank|wood|grass|puresky', d, re.I): continue
            try: e = _earthy(_maps(os.path.join(lib, d))['colour'])
            except (ValueError, RuntimeError): continue
            if e: better.append((e, d))
        print(f'{os.path.basename(here)} does not look like earth: it is grey or blotched.' + (f" For {name} take {', '.join(d for _, d in sorted(better, reverse=True)[:3])}: kit.photo({name!r}, {max(better)[1]!r}, metres=3)" if better else ' Take a picture of soil, sand or clay, or tint it.'))
    return m
def _grown(name, sort, height, width, at, turn, into, seed):
    # A wood of single trees filled the memory and took minutes: after five of a sort the next ones share their meshes, turned and sized differently.
    wipe(name, *[o.name for o in bpy.data.objects if o.name.startswith(name + '_')])
    like = [o for o in bpy.data.objects if o.get('drops_grown') and o['drops_grown'][0] == sort and 0.55 < height / float(o['drops_grown'][1]) < 1.8]
    if len(like) < 5: return None
    old = like[int(seed) % len(like)]; h, w = float(old['drops_grown'][1]), float(old['drops_grown'][2]); made = []
    for o in [old, *old.children]:
        q = o.copy(); q.name = name + o.name[len(old.name):]; _coll(into).objects.link(q); made.append(q)
        for key in ('drops_grown', 'drops_made'):
            if key in q: del q[key]
        if o is not old: q.parent = made[0]; q.matrix_parent_inverse = o.matrix_parent_inverse.copy()
    made[0].matrix_basis = Matrix.Translation(_v(at)) @ Matrix.Rotation(math.radians(turn + seed * 137.5), 4, 'Z') @ Matrix.Diagonal((width / w, width / w, height / h, 1)); bpy.context.view_layer.update(); return made
def _sprig(name, colour):
    """Leaves as a picture: one sheet shows a twig with its small leaves, cut out. Single leaves big enough to fill a crown look like a toy."""
    m = surface(name, colour, roughness=0.75, wear=0.35, bumps=0.1, px=512); rng = np.random.default_rng(5); px = 512; old = bpy.data.images[name + '_colour']; x_ = next(n for n in m.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image == old); a = np.empty(px * px * 4, np.float32); old.pixels.foreach_get(a); bpy.data.images.remove(old); im = bpy.data.images.new(name + '_colour', px, px, alpha=True); im.colorspace_settings.name = 'sRGB'; im.alpha_mode = 'CHANNEL_PACKED'; x_.image = im  # without alpha=True the cut-out is lost when the file is saved
    a = a.reshape(px, px, 4); a[..., 3] = 0
    y, x = np.mgrid[0:px, 0:px] / px; a[(abs(x - 0.5 - 0.03 * np.sin(y * 6)) < 0.006) & (y < 0.9), 3] = 1
    for i in range(34):
        f = (i + 0.5) / 34; side = 1 if i % 2 else -1; an = side * float(rng.uniform(0.5, 1.35)) * (1 - 0.6 * f); l = float(rng.uniform(0.2, 0.3)) * (1 - 0.35 * f); k = float(rng.uniform(0, 0.28)) * (1 - f) * side; ox, oy = 0.5 + k, 0.03 + 0.72 * f
        u = ((x - ox) * math.sin(an) + (y - oy) * math.cos(an)) / l; v = ((x - ox) * math.cos(an) - (y - oy) * math.sin(an)) / l; on = (u > 0) & (u < 1); on[on] &= abs(v[on]) < 0.2 * np.sin(np.pi * u[on] ** 0.8)
        tone_ = float(rng.uniform(0.72, 1.25)); a[on, :3] = np.clip(a[on, :3] * (tone_ * (1 - 0.25 * (abs(v[on]) < 0.018) + 0.5 * abs(v[on])))[:, None], 0, 1); a[on, 3] = 1
    im.pixels.foreach_set(a.ravel()); im.update(); im.pack(); t = m.node_tree; x = next(n for n in t.nodes if n.type == 'TEX_IMAGE' and n.image == im); t.links.new(x.outputs['Alpha'], next(n for n in t.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Alpha']); return m
def tree(name, height=6, at=(0, 0, 0), width=None, trunk=0.28, seed=1, colour=(0.035, 0.085, 0.012), bark=None, into='Model'):
    """A leafy tree with a thick round crown (mango, shade tree, jungle edge). width = of the crown, trunk = share of the height without leaves: trunk=0.02 and height=1.5 makes a bush. Another seed is another tree. Many trees are fine: after five of a sort the next share their meshes. A wood far away: kit.scatter(name, ...). Two objects more: name_Leaves, name_Core."""
    rng = np.random.default_rng(seed); R = lambda a, b: float(rng.uniform(a, b)); width = width or height * 0.85
    if height > 2.5 and width < height * 0.25: print(f'{name}: a crown {width} m wide on {height} m would be a pole, so width was taken as a share of the height: {width * height if width > 0.3 else height * 0.85:.1f} m'); width = width * height if width > 0.3 else height * 0.85
    sort = f"{'bush' if trunk < 0.1 else 'tree'} {tuple(round(c, 3) for c in colour)}"; twin_ = _grown(name, sort, height, width, at, 0, into, seed)
    if twin_: return twin_
    low = height * trunk; rx = width / 2; rz = (height - low) / 2; mid = Vector((0, 0, low + rz)); wipe(name + '_Leaves', name + '_Core'); balls = [(mid, min(rx, rz) * 0.8)]
    for i in range(15):
        a = i * 2.39996; u = 1 - 1.75 * (i + 0.5) / 15; q = math.sqrt(1 - u * u); b = min(rx, rz) * R(0.34, 0.5); balls.append((mid + Vector((math.cos(a) * q * (rx - b), math.sin(a) * q * (rx - b), u * (rz - b))), b))
    bark = bark or surface('Tree_bark', (0.10, 0.075, 0.05), roughness=0.95, wear=0.3, bumps=0.7); leaf = bpy.data.materials.get('Leaf_' + '_'.join(str(round(c * 1000)) for c in colour)) or _sprig('Leaf_' + '_'.join(str(round(c * 1000)) for c in colour), colour); dark = bpy.data.materials.get('Tree_dark_leaf') or surface('Tree_dark_leaf', (0.014, 0.034, 0.006), roughness=1.0, px=64)
    w = max(0.03, height * 0.028); rings = []; q1, q2, lean = R(0, 6), R(0, 6), w * R(1.2, 2.4)
    for i in range(13): t = i / 12; c = (lean * t * math.sin(t * 3 + q1), lean * t * math.sin(t * 4 + q2), (low + rz) * t); g = w * (1 + 0.9 * math.exp(-t * 9) - 0.45 * t); rings.append([(c[0] + g * math.cos(a), c[1] + g * math.sin(a), c[2]) for a in (2 * math.pi * j / 10 for j in range(10))])
    limbs = [loft(name, rings, at, subdiv=0, smooth=60, into=into, material=bark)]
    pts, faces, nor = [], [], []; core = bmesh.new(); size_ = max(0.12, min(0.34, height * 0.05)); each = int(min(5200, 8 * sum(4 * b * b for _, b in balls[1:]) / size_ ** 2) / 15 * 2.2)
    for c, b in balls:
        bmesh.ops.create_icosphere(core, subdivisions=2, radius=b * 0.8, matrix=Matrix.Translation(c))
        if c is mid: continue
        for _ in range(each):
            d = Vector((R(-1, 1), R(-1, 1), R(-1, 1)))
            if not 0.05 < d.length <= 1: continue
            d.normalize(); p = c + d * b * R(0.78, 1.1)
            if (p - mid).length < min(rx, rz) * 0.55: continue
            n = (d + Vector((R(-.7, .7), R(-.7, .7), R(-.3, .8)))).normalized(); t = n.cross(Vector((R(-1, 1), R(-1, 1), R(-1, 1)))).normalized(); v = n.cross(t); l = size_ * R(0.7, 1.25); z = len(pts)
            pts += [tuple(p - t * l - v * l), tuple(p - t * l + v * l - n * l * 0.25), tuple(p + t * l + v * l), tuple(p + t * l - v * l - n * l * 0.25)]; faces.append((z, z + 3, z + 2, z + 1)); o_ = (d * 0.75 + (p - mid).normalized() * 0.5 + Vector((0, 0, 0.25))).normalized(); nor += [tuple(o_)] * 4
    def add(nm, me, mat): o = bpy.data.objects.new(nm, me); _coll(into).objects.link(o); o.location = _v(at); paint(o, mat); hang(o, limbs[0]); return o
    m = bpy.data.meshes.new(name + '_Leaves'); m.from_pydata(pts, [], faces); m.update(); o = add(name + '_Leaves', m, leaf); m.uv_layers.new(name='UVMap').data.foreach_set('uv', [0, 0, 1, 0, 1, 1, 0, 1] * len(faces)); _soft_light(m, nor)
    m = bpy.data.meshes.new(name + '_Core'); core.to_mesh(m); core.free(); unwrap(add(name + '_Core', m, dark)); limbs += [bpy.data.objects[name + '_Leaves'], bpy.data.objects[name + '_Core']]; limbs[0]['drops_grown'] = [sort, str(height), str(width)]
    bpy.context.view_layer.update(); return limbs
def wood(name, line, height=8, depth=10, ground='Ground', seed=1, colour=(0.035, 0.085, 0.012), into=None):
    """A closed wood behind everything: trees of different height, crown in crown with no gap and bushes under them, along line = [(x, y), ...] and depth metres to both sides together. One call instead of a row of single trees. They share meshes, so it is light."""
    rng = np.random.default_rng(seed); R = lambda a, b: float(rng.uniform(a, b)); into = into or name; line = _curve(line); land_ = _tops(ground); rows = max(1, min(4, round(depth / (height * 0.5)))); gap = height * 0.5; total = sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(line, line[1:])); n = 0
    wipe(*[o.name for o in bpy.data.objects if o.name.startswith(name + '_')]); gap = max(gap, total * rows / 160)
    for row in range(rows):
        go = gap * (0.5 if row % 2 else 0.05)
        for a, b in zip(line, line[1:]):
            l = math.hypot(b[0] - a[0], b[1] - a[1]); dx, dy = ((b[0] - a[0]) / l, (b[1] - a[1]) / l) if l else (1, 0)
            while go < l:
                off = (row + 0.5) * depth / rows - depth / 2 + R(-.25, .25) * depth / rows; x, y = a[0] + dx * (go + R(-.2, .2) * gap) - dy * off, a[1] + dy * go + dx * off; go += gap; z = drop(land_, x, y, 0.05) if land_ else 0.0
                if z is None: continue
                h = height * R(0.72, 1.25); tree(f'{name}_{n}', h, (x, y, z), width=h * R(0.85, 1.1), trunk=0.1, seed=seed * 50 + n, colour=colour, into=into); n += 1
                if row in (0, rows - 1): low = height * R(0.3, 0.45); tree(f'{name}_Bush_{n}', low, (x - dx * gap * 0.45, y - dy * gap * 0.45, z), width=gap * R(1.1, 1.4), trunk=0.02, seed=seed * 50 + n, colour=colour, into=into)
            go -= l
    print(f'{name}: {n} trees over {total:.0f} m'); return n
def _soft_light(m, normals):
    # Leaves and blades take the light of the whole crown or meadow: each by its own flat face they flicker black and white.
    m.polygons.foreach_set('use_smooth', [True] * len(m.polygons)); m.normals_split_custom_set_from_vertices(normals); m.update()
def _named_seed(name): return sum(map(ord, name)) % 61
def person(name, height=1.75, at=(0, 0, 0), turn=0, stride=0.3, skin=(0.055, 0.028, 0.016), shirt=(0.45, 0.4, 0.32), trousers=(0.06, 0.07, 0.1), load=None, into='Model'):
    """A dressed grown-up who walks (stride in metres, 0 stands), facing -Y turned by 'turn' degrees: for the middle distance (5 m and more), not for a close portrait. load = material: a bundle carried on the head with one hand up. Parts: name (shirt), name_Trousers, name_Skin, name_Hair, name_Shoes, name_Eyes."""
    wipe(*[o.name for o in bpy.data.objects if o.name.startswith(name + '_')]); h = height / 1.75; s_ = stride / 2; p = lambda *q: tuple(c * h for c in q); k = dict(into=into, faces=2600)
    m = [surface(f'{name}_{n}', c, roughness=g, wear=w, bumps=b, px=256) for n, c, g, w, b in (('skin', skin, 0.55, 0.15, 0.02), ('shirt', shirt, 0.95, 0.2, 0.05), ('trousers', trousers, 0.95, 0.25, 0.06), ('hair', (0.008, 0.007, 0.006), 0.95, 0.2, 0.8), ('shoes', (0.05, 0.035, 0.025), 0.8, 0.3, 0.3))]
    load = load or None; up = load is not None; sway = s_ * 0.75
    arm = [(0.172, 0.0, 1.39), (0.27, 0.01, 1.5), (0.26, -0.02, 1.69)] if up else [(0.172, 0.0, 1.39), (0.228, sway * 0.5, 1.13), (0.235, sway * 0.55 - 0.05, 0.9)]
    left = [(-0.172, 0.0, 1.39), (-0.228, -sway * 0.5, 1.13), (-0.235, -sway * 0.55 - 0.07, 0.9)]
    half = lambda a, b, t: tuple(a[i] + (b[i] - a[i]) * t for i in range(3))
    def hand(e):  # forearm, palm, four fingers and a thumb; the thumb looks forward when the arm hangs
        x, y, z = e[2]; d = 1 if up and e is arm else -1; i_ = -1 if x > 0 else 1; got = [[p(*half(e[0], e[1], 0.55), 0.043), p(*half(e[0], e[1], 0.85), 0.04), p(*half(e[1], e[2], 0.0), 0.037), p(*half(e[1], e[2], 0.35), 0.036), p(*half(e[1], e[2], 0.75), 0.027), p(x, y, z, 0.023), p(x, y - 0.006, z + d * 0.045, 0.014, 0.034), p(x, y - 0.008, z + d * 0.085, 0.013, 0.036)]]
        for k_, (b_, l) in enumerate(((-0.03, 0.062), (-0.01, 0.07), (0.01, 0.066), (0.028, 0.052))): got.append([p(x, y - 0.008 + b_, z + d * 0.075, 0.0095), p(x + i_ * 0.005, y - 0.008 + b_ * 1.1, z + d * (0.085 + l * 0.55), 0.0088), p(x + i_ * 0.018, y - 0.008 + b_ * 1.1, z + d * (0.085 + l), 0.007)])
        got.append([p(x, y - 0.02, z + d * 0.025, 0.012), p(x + i_ * 0.01, y - 0.05, z + d * 0.055, 0.0105), p(x + i_ * 0.014, y - 0.056, z + d * 0.09, 0.008)]); return got
    def cloth(o, much):  # folds: cloth is never a smooth shell
        q = _named_seed(name)
        for v, n in [(v, v.normal.copy()) for v in o.data.vertices]: c = v.co / h; v.co += n * h * much * (_wobble(c.x * 5, c.y * 5, c.z * 13 + c.x * 6, q) + 0.5 * _wobble(c.x * 16, c.y * 16, c.z * 9, q + 3))
        o.data.update(); return o
    def hem(o, where, out, inside=lambda c: True):  # a straight cut, closed: a hem, not the round end of a sausage
        b = bmesh.new(); b.from_mesh(o.data); near = {v for v in b.verts if inside(v.co / h)}; fs = {f for f in b.faces if all(v in near for v in f.verts)}; es = {e for f in fs for e in f.edges}
        got = bmesh.ops.bisect_plane(b, geom=[*near, *es, *fs], plane_co=p(*where), plane_no=Vector(out), clear_outer=True); rim = [e for e in got['geom_cut'] if isinstance(e, bmesh.types.BMEdge)]
        if rim: bmesh.ops.holes_fill(b, edges=rim, sides=0)
        bmesh.ops.recalc_face_normals(b, faces=b.faces[:]); b.to_mesh(o.data); b.free(); o.data.update(); shade(o, 50)
    top = cloth(body(name, [[p(0, 0.005, 0.74, 0.186, 0.15), p(0, 0.006, 0.84, 0.184, 0.15), p(0, 0.01, 0.95, 0.173, 0.13), p(0, 0.0, 1.1, 0.152, 0.108), p(0, -0.005, 1.27, 0.164, 0.113), p(0, 0.008, 1.385, 0.14, 0.088), p(0, 0.014, 1.462, 0.066, 0.064), p(0, 0.014, 1.487, 0.064, 0.063)], *[[p(e[0][0] * 0.4, 0.004, 1.395, 0.07), p(*e[0], 0.058), p(*half(e[0], e[1], 0.2), 0.045)] for e in (arm, left)]], at, detail=0.012, material=m[1], **k), 0.0065); hem(top, (0, 0, 0.825), (0, 0, -1), lambda c: c.z < 0.9)
    b = bmesh.new(); b.from_mesh(top.data)
    for e in (arm, left):  # the sleeves are sewn on: one skin with the body could not be cut without a hole under the arm
        one = cloth(body(name + '_Sleeve', [[p(e[0][0] * 0.55, 0.004, 1.392, 0.055), p(*e[0], 0.061), p(*half(e[0], e[1], 0.45), 0.058), p(*half(e[0], e[1], 1.05), 0.056)]], at, detail=0.01, material=m[1], **dict(k, faces=900)), 0.005); hem(one, half(e[0], e[1], 0.8), Vector(e[1]) - Vector(e[0])); b.from_mesh(one.data); wipe(one.name)
    b.to_mesh(top.data); b.free(); top.data.update(); shade(top, 50)
    unwrap(top)
    legs = [[p(x * 0.6, 0.005, 0.93, 0.09), p(x, -y * 0.25, 0.8, 0.083), p(x, -y * 0.75 - 0.02, 0.5, 0.062), p(x, -y + (0.05 if y < 0 else 0), 0.3, 0.06), p(x, -y + (0.08 if y < 0 else 0), 0.1, 0.06)] for x, y in ((0.088, s_), (-0.088, -s_))]
    made = [top, cloth(body(name + '_Trousers', [[p(-0.06, 0.01, 0.95, 0.1), p(0.06, 0.01, 0.95, 0.1)], *legs], at, detail=0.012, material=m[2], **k), 0.007)]
    fine = dict(k, faces=9000); pair = lambda f: [f(1), f(-1)]
    made.append(body(name + '_Skin', [[p(0, 0.018, 1.42, 0.05), p(0, 0.014, 1.49, 0.051), p(0, 0.012, 1.52, 0.053), p(0, 0.005, 1.6, 0.05)], [p(0, -0.045, 1.558, 0.034, 0.03), p(0, -0.028, 1.59, 0.056, 0.064), p(0, -0.012, 1.635, 0.068, 0.084), p(0, -0.002, 1.69, 0.071, 0.09), p(0, 0.006, 1.725, 0.055, 0.07)],
        [p(0, -0.07, 1.668, 0.009), p(0, -0.098, 1.638, 0.0115), p(0, -0.106, 1.622, 0.0135)], [p(-0.012, -0.093, 1.618, 0.0085), p(0.012, -0.093, 1.618, 0.0085)], [p(0, -0.045, 1.562, 0.026), p(0, -0.068, 1.558, 0.017)],
        *pair(lambda q: [p(q * 0.008, -0.08, 1.674, 0.0085), p(q * 0.032, -0.082, 1.678, 0.009), p(q * 0.052, -0.066, 1.67, 0.008)]), *pair(lambda q: [p(q * 0.013, -0.074, 1.6565, 0.0045), p(q * 0.029, -0.0795, 1.6615, 0.0055), p(q * 0.046, -0.07, 1.6565, 0.0045)]), *pair(lambda q: [p(q * 0.014, -0.073, 1.645, 0.004), p(q * 0.029, -0.077, 1.6405, 0.0048), p(q * 0.045, -0.068, 1.645, 0.004)]),
        *pair(lambda q: [p(q * 0.025, -0.058, 1.615, 0.02), p(q * 0.05, -0.046, 1.622, 0.018)]),
        *pair(lambda q: [p(q * 0.066, 0.008, 1.625, 0.008), p(q * 0.076, 0.014, 1.642, 0.01), p(q * 0.078, 0.018, 1.664, 0.0095)])], at, detail=0.0045, soften=4, material=m[0], **fine))
    lip = surface(f'{name}_lips', tuple(c * f + g for c, f, g in zip(skin, (1.35, 1.0, 1.0), (0.018, 0.006, 0.006))), roughness=0.85, wear=0.1, bumps=0.02, px=64)
    made.append(body(name + '_Lips', [[p(-0.024, -0.083, 1.588, 0.0045), p(-0.01, -0.0945, 1.5925, 0.0065), p(0, -0.0955, 1.5915, 0.006), p(0.01, -0.0945, 1.5925, 0.0065), p(0.024, -0.083, 1.588, 0.0045)], [p(-0.02, -0.084, 1.583, 0.0045), p(0, -0.0935, 1.5795, 0.0075), p(0.02, -0.084, 1.583, 0.0045)]], at, detail=0.003, soften=2, material=lip, **k))
    white = bpy.data.materials.get('Eye_white') or surface('Eye_white', (0.55, 0.52, 0.47), roughness=0.25, wear=0, bumps=0, px=64); dark = bpy.data.materials.get('Eye_dark') or surface('Eye_dark', (0.012, 0.007, 0.004), roughness=0.15, wear=0, bumps=0, px=64)
    def balls(n_, r_, where, mat):
        b = bmesh.new()
        for x, y, z in where: bmesh.ops.create_icosphere(b, subdivisions=3, radius=r_ * h, matrix=Matrix.Translation(p(x, y, z)) @ Matrix.Diagonal((1, 1, 0.8, 1)))
        me = bpy.data.meshes.new(n_); b.to_mesh(me); b.free(); o = bpy.data.objects.new(n_, me); _coll(into).objects.link(o); o.location = _v(at); shade(o, 180); unwrap(o); paint(o, mat); bpy.context.view_layer.update(); return o
    made += [balls(name + '_Eyes', 0.0125, [(q * 0.029, -0.0718, 1.6505) for q in (1, -1)], white), balls(name + '_Iris', 0.0066, [(q * 0.029, -0.0793, 1.6505) for q in (1, -1)], dark)]
    for q, e in (('R', arm), ('L', left)): made.append(body(f'{name}_Skin_{q}', hand(e), at, detail=0.005, soften=3, material=m[0], **dict(k, faces=5000)))
    made.append(body(name + '_Hair', [[p(0, 0.03, 1.645, 0.0705, 0.066), p(0, 0.012, 1.7, 0.0765, 0.089), p(0, 0.006, 1.735, 0.066, 0.083), p(0, 0.008, 1.75, 0.052, 0.066)], *pair(lambda q: [p(q * 0.06, 0.012, 1.7, 0.014), p(q * 0.0655, -0.004, 1.672, 0.0075)])], at, detail=0.007, material=m[3], **k))
    for q, (x, y) in (('R', (0.088, s_)), ('L', (-0.088, -s_))): f = -y + (0.08 if y < 0 else 0); made.append(body(f'{name}_Shoes_{q}', [[p(x, f + 0.035, 0.05, 0.038), p(x, f - 0.05, 0.045, 0.04, 0.038), p(x, f - 0.13, 0.034, 0.043, 0.03), p(x, f - 0.17, 0.028, 0.034, 0.023)]], at, detail=0.008, material=m[4], **k))
    if up: made.append(body(name + '_Load', [[p(-0.26, 0, 1.875, 0.085), p(-0.1, 0.01, 1.89, 0.14), p(0.1, -0.01, 1.89, 0.14), p(0.27, 0, 1.87, 0.085)]], at, detail=0.02, material=load, **k))
    for o in made[1:]: hang(o, top)
    import json; top['drops_rig'] = json.dumps(dict(kind='person', height=height, stride=stride, load=load is not None, pecking=False))  # in Unity they walk
    top.matrix_basis = Matrix.Translation(_v(at)) @ Matrix.Rotation(math.radians(turn), 4, 'Z'); bpy.context.view_layer.update(); return made
def chicken(name, at=(0, 0, 0), turn=0, size_=0.38, pecking=False, colour=(0.22, 0.08, 0.025), into='Model'):
    """A hen of size_ metres height, looking to -Y turned by 'turn' degrees; pecking=True has its head on the ground. Other colours and sizes make a flock. Put it on bare ground or a path: in grass nobody sees it."""
    wipe(*[o.name for o in bpy.data.objects if o.name.startswith(name + '_')]); g = size_ / 0.38; p = lambda *q: tuple(c * g for c in q); k = dict(into=into, faces=2500, detail=0.005 * g, apart=True)
    f, red, leg = [surface(n, c, roughness=0.9, wear=w, bumps=0.16, px=256) for n, c, w in ((f'{name}_feathers', colour, 0.55), ('Hen_red', (0.45, 0.02, 0.015), 0.15), ('Hen_legs', (0.45, 0.28, 0.06), 0.2))]
    head = (-0.235, 0.045) if pecking else (-0.13, 0.335); neck = [p(0, -0.1, 0.2, 0.05), p(0, -0.17, 0.13, 0.034), p(0, head[0], head[1] + 0.01, 0.026)] if pecking else [p(0, -0.08, 0.215, 0.058), p(0, -0.125, 0.28, 0.034), p(0, head[0], head[1], 0.027)]
    made = [body(name, [[p(0, -0.1, 0.195, 0.05, 0.058), p(0, -0.045, 0.18, 0.082, 0.088), p(0, 0.03, 0.182, 0.083, 0.086), p(0, 0.09, 0.205, 0.058, 0.066), p(0, 0.13, 0.235, 0.032, 0.045)], neck, [p(0, head[0] - 0.002, head[1] + 0.006, 0.024, 0.022), p(0, head[0] - 0.016, head[1], 0.014)], [p(0.036, -0.02, 0.15, 0.036), p(0.036, -0.012, 0.115, 0.022)], [p(-0.036, 0.03, 0.15, 0.036), p(-0.036, 0.035, 0.115, 0.022)]], at, material=f, **k)]
    def plume(q, where, out, l, w):  # one feather: a thin leaf with a rounded end, lying where it grows
        out = Vector(out).normalized(); side = Vector(q[0]).normalized(); up = side.cross(out).normalized(); base = len(pts)
        for t, b in ((0, 0.45), (0.35, 0.95), (0.7, 1.0), (0.92, 0.6), (1, 0.12)): mid = Vector(where) + out * l * t + up * l * q[1] * t * t; pts.extend([tuple((mid - side * w * b) * g), tuple((mid + up * w * 0.35) * g), tuple((mid + side * w * b) * g)])
        for r_ in range(4):
            for c_ in (0, 1): a = base + r_ * 3 + c_; faces.append((a, a + 1, a + 4, a + 3))
    pts, faces = [], []
    for i in range(9): t = (i - 4) / 4; plume(((1, 0, 0) if abs(t) < 0.1 else (0.35, 0.94 * abs(t), 0), -0.35), (t * 0.018, 0.115, 0.24), (t * 0.42, 0.72, 0.85 - abs(t) * 0.35), 0.15 - abs(t) * 0.03, 0.017)
    for q in (1, -1):
        for row, (y0, z0, l, n_) in enumerate(((-0.06, 0.235, 0.06, 5), (-0.045, 0.215, 0.075, 5), (-0.03, 0.19, 0.11, 6))):
            for i in range(n_): plume(((0.25 * q, 0, 1), 0.06), (q * (0.074 + row * 0.006 - i * 0.002), y0 + i * 0.02, z0 - i * 0.004), (q * (0.05 - i * 0.02), 1, -0.18 + i * 0.03), l, 0.0145)
    quills = surface(f'{name}_quills', tuple(c * 0.55 for c in colour), roughness=0.75, wear=0.5, bumps=0.1, px=128); made.append(mesh(name + '_Feathers', pts, faces, at, into=into, material=quills, smooth=60))
    eye = bpy.data.materials.get('Eye_dark') or surface('Eye_dark', (0.012, 0.007, 0.004), roughness=0.15, wear=0, bumps=0, px=64)
    made.append(body(name + '_Eyes', [[p(q * 0.0205, head[0] - 0.008, head[1] + 0.009, 0.0042), p(q * 0.021, head[0] - 0.009, head[1] + 0.009, 0.0042)] for q in (1, -1)], at, material=eye, **dict(k, detail=0.0018 * g, soften=1)))
    d = (0, -0.03, -0.02) if pecking else (0, -0.04, -0.006); made.append(body(name + '_Beak', [[p(0, head[0] - 0.015, head[1], 0.012), p(0, head[0] + d[1], head[1] + d[2], 0.004)]], at, material=leg, **dict(k, detail=0.003 * g)))
    made.append(body(name + '_Comb', [[p(0, head[0] - 0.01, head[1] + 0.025, 0.006, 0.01), p(0, head[0] + 0.008, head[1] + 0.036, 0.006, 0.014), p(0, head[0] + 0.03, head[1] + 0.026, 0.005, 0.008)], [p(0, head[0] - 0.02, head[1] - 0.012, 0.007), p(0, head[0] - 0.02, head[1] - 0.034, 0.008)]], at, material=red, **dict(k, detail=0.003 * g)))
    made.append(body(name + '_Legs', [c for x, y in ((0.035, -0.02), (-0.035, 0.03)) for c in ([p(x, y, 0.13, 0.012), p(x, y + 0.01, 0.07, 0.007), p(x, y, 0.012, 0.007)], [p(x, y, 0.01, 0.006), p(x, y - 0.045, 0.006, 0.004)], [p(x, y, 0.01, 0.006), p(x + 0.022, y - 0.035, 0.006, 0.004)], [p(x, y, 0.01, 0.006), p(x - 0.022, y - 0.035, 0.006, 0.004)], [p(x, y, 0.01, 0.006), p(x, y + 0.025, 0.006, 0.004)])], at, material=leg, **dict(k, detail=0.0035 * g)))
    for o in made[1:]: hang(o, made[0])
    import json; made[0]['drops_rig'] = json.dumps(dict(kind='hen', height=size_, stride=0, load=False, pecking=bool(pecking)))
    made[0].matrix_basis = Matrix.Translation(_v(at)) @ Matrix.Rotation(math.radians(turn), 4, 'Z'); bpy.context.view_layer.update(); return made
def asset(folder, name, at=(0, 0, 0), turn=0, scale=1.0, into='Model', only=None):
    """Brings in a downloaded model (the folder free_asset saved) with its pictures, standing on 'at'. Called again for the same folder it only places a copy that shares the mesh. A set of plants or stones has several kinds in one file: only=0, 1, 2 ... takes one of them."""
    folder = os.path.normpath(_lib(folder)); files = [os.path.join(d, f) for d, _, fs in os.walk(folder) for f in fs]; main = next((f for e in ('.fbx', '.gltf', '.glb') for f in files if f.lower().endswith(e)), None)
    if not main: raise ValueError(f'No model (.fbx, .gltf) in {folder}. A surface is used with kit.photo(name, folder).')
    wipe(*[o.name for o in bpy.data.objects if o.name == name or o.name.startswith(name + '__')])
    old = [o for o in bpy.data.objects if o.get('drops_asset') == folder and o.type == 'MESH' and not o.get('drops_copy')]; c = _coll(into)
    if not old:
        was = set(bpy.data.objects); mats = set(bpy.data.materials)
        if main.lower().endswith('.fbx'): bpy.ops.wm.fbx_import(filepath=main) if hasattr(bpy.ops.wm, 'fbx_import') else bpy.ops.import_scene.fbx(filepath=main)
        else: bpy.ops.import_scene.gltf(filepath=main)
        new = [o for o in bpy.data.objects if o not in was]; bpy.context.view_layer.update(); old = [o for o in new if o.type == 'MESH']; lod = [o for o in old if re.search(r'_LOD[1-9]', o.name)]
        for o in old: w = o.matrix_world.copy(); o.parent = None; o.data.transform(w); o.matrix_world = Matrix.Identity(4); o['drops_asset'] = folder
        for o in lod + [o for o in new if o.type != 'MESH']: bpy.data.objects.remove(o)
        old = [o for o in old if o not in lod]
        if not main.lower().endswith(('.gltf', '.glb')):
            for m in {x for o in old for x in o.data.materials if x and x not in mats}: photo(m.name, folder, 1.0)
        bpy.context.view_layer.update(); lo, hi, _ = size(old); mid = Vector(((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]))
        for o in old: o.data.transform(Matrix.Translation(-mid))
        for i, o in enumerate(old):
            o['drops_kind'] = i
            if len(old) > 1: lo, hi, _ = size([o]); o['drops_mid'] = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]]
            o.name = f'{os.path.basename(folder)}_source_{i}'; o.data.use_fake_user = True
        keep = bpy.data.collections.get('Asset_sources') or bpy.data.collections.new('Asset_sources')
        for o in old:
            for k in list(o.users_collection): k.objects.unlink(o)
            keep.objects.link(o)
        keep.use_fake_user = True
    old = sorted(old, key=lambda o: o['drops_kind']); put = []; away = Vector((0, 0, 0))
    if only is not None:
        if not 0 <= only < len(old): raise ValueError(f'{os.path.basename(folder)} has {len(old)} kinds: only=0 to {len(old) - 1}')
        old = [old[only]]; away = -Vector(old[0].get('drops_mid', (0, 0, 0))) * scale
    for o in old: q = o.copy(); q['drops_copy'] = True; put.append(q)
    for i, o in enumerate(put):
        for k in list(o.users_collection): k.objects.unlink(o)
        c.objects.link(o); o.name = name if i == 0 else f'{name}__{i}'; o.location = _v(at) + Matrix.Rotation(math.radians(turn), 3, 'Z') @ away; o.rotation_euler = (0, 0, math.radians(turn)); o.scale = (scale,) * 3
    bpy.context.view_layer.update(); return put[0] if len(put) == 1 else put
def glass(name, colour=(0.8, 0.9, 0.95), alpha=0.25, roughness=0.03):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name); m.use_nodes = True; s = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    s.inputs['Base Color'].default_value = (*colour[:3], 1); s.inputs['Alpha'].default_value = alpha; s.inputs['Roughness'].default_value = roughness
    if hasattr(m, 'surface_render_method'): m.surface_render_method = 'BLENDED'
    m.diffuse_color = (*colour[:3], alpha); return m

SHEETS = {}
_KIND = {'wood': (0, 0.42, 0.16, 0.12, 'brushed'), 'metal': (1, 0.32, 0.05, 0.04, 'brushed'), 'painted': (0, 0.38, 0.03, 0.05, 'fine'), 'plastic': (0, 0.45, 0.03, 0.06, 'fine'), 'fabric': (0, 0.9, 0.1, 0.5, 'fine'),
         'leather': (0, 0.5, 0.08, 0.3, 'even'), 'stone': (0, 0.4, 0.2, 0.1, 'even'), 'rubber': (0, 0.8, 0.04, 0.1, 'fine'), 'screen': (0, 0.08, 0.0, 0.0, 'even')}
def _plate(x, y, r):
    """The outline of a plate with rounded corners."""
    r = min(r, x * 0.499, y * 0.499)
    if r < 0.001: return [(-x / 2, -y / 2), (x / 2, -y / 2), (x / 2, y / 2), (-x / 2, y / 2)]
    n = 6; return [(cx + r * math.cos(math.radians(a + 90 * i / n)), cy + r * math.sin(math.radians(a + 90 * i / n))) for cx, cy, a in ((x / 2 - r, y / 2 - r, 0), (-x / 2 + r, y / 2 - r, 90), (-x / 2 + r, -y / 2 + r, 180), (x / 2 - r, -y / 2 + r, 270)) for i in range(n + 1)]
def _bend(points, r):
    """Rounds the corners of a pipe."""
    p = [_v(q) for q in points]; out = [p[0]]
    for a, b, c in zip(p, p[1:], p[2:]):
        d = min(4 * r, (a - b).length * 0.45, (c - b).length * 0.45); s = b + (a - b).normalized() * d; e = b + (c - b).normalized() * d
        out += [s * (1 - t) ** 2 + b * 2 * t * (1 - t) + e * t * t for t in (0, 0.2, 0.4, 0.6, 0.8, 1)]
    return out + [p[-1]]
def _part(q, into):
    x, y, z = q['size']; h = z / 2; at = (q['x'], q['y'], q['bottom'] + h); s = q['shape']; k = dict(into=into, material=q['_mat']); thin = min(x, y, z); n = q['name']
    if s == 'box':
        if q.get('corner', 0) < 0.001: return box(n, (x, y, z), at, bevel=0.004, **k)
        i = [x, y, z].index(thin); a, b = [d for j, d in enumerate((x, y, z)) if j != i]
        return panel(n, _plate(a, b, q['corner']), thin, at, 'XYZ'[i], bevel=0.004, **k)
    if s == 'case':
        w = q['wall']; no = set(q['open']); f = min(w, 0.018) if q['fronts'] else 0; p, g = [], []; y0, y1 = -y / 2 + f, y / 2
        def board(a, b):
            c = len(p); p.extend([(u, v, t) for t in (a[2], b[2]) for u, v in ((a[0], a[1]), (b[0], a[1]), (b[0], b[1]), (a[0], b[1]))])
            g.extend([tuple(c + j for j in r) for r in ((3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7))])
        # Each board ends at its neighbour: no two faces in one plane.
        l = -x / 2 + (0 if 'left' in no else w); r = x / 2 - (0 if 'right' in no else w); lo = -h + (0 if 'bottom' in no else w); hi = h - (0 if 'top' in no else w); b0 = y1 - (0 if 'back' in no else w); a0 = y0 + (0 if 'front' in no or f else w)
        if 'left' not in no: board((-x / 2, y0, -h), (l, y1, h))
        if 'right' not in no: board((r, y0, -h), (x / 2, y1, h))
        if 'bottom' not in no: board((l, y0, -h), (r, y1, lo))
        if 'top' not in no: board((l, y0, hi), (r, y1, h))
        if 'back' not in no: board((l, b0, lo), (r, y1, hi))
        if 'front' not in no and not f: board((l, y0, lo), (r, a0, hi))
        for j in range(q['shelves']): c = lo + (hi - lo) * (j + 1) / (q['shelves'] + 1); board((l, a0 + 0.002, c - w / 2), (r, b0, c + w / 2))
        n_f = q['fronts']; step = z / n_f if n_f else 0
        for j in range(n_f): board((-x / 2 + 0.0015, -y / 2, -h + j * step + 0.002), (x / 2 - 0.0015, y0 - 0.001, -h + (j + 1) * step - 0.002))
        return mesh(n, p, g, at, bevel=min(0.0015, w * 0.2), **k)
    if s == 'cylinder':
        i = 'xyz'.index(q['axis']); l = (x, y, z)[i]; r = min(d for j, d in enumerate((x, y, z)) if j != i) / 2; c = min(0.003, r * 0.3, l * 0.3)
        return lathe(n, [(0, -l / 2), (r - c, -l / 2), (r, c - l / 2), (r, l / 2 - c), (r - c, l / 2), (0, l / 2)], at, q['axis'], **k)
    if s == 'taper':
        e, (lx, ly), w = q['end'], q['lean'], 2 if q['round'] else 8; m = 32 if q['round'] else 24
        return loft(n, [ring((lx, ly, -h), x * e, y * e, 'Z', m, w), ring((0, 0, h), x, y, 'Z', m, w)], at, subdiv=0, bevel=0.002, **k)
    if s == 'frame':
        i = 'xyz'.index(q['axis']); u, v = [j for j in range(3) if j != i]; d = q['size']; b = q['bar']; p = []
        for side in (-1, 1):
            for c in (0, b):
                for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    w = [0, 0, 0]; w[i] = side * d[i] / 2; w[u] = su * (d[u] / 2 - c); w[v] = sv * (d[v] / 2 - c); p.append(w)
        f = []
        for j in range(4):
            g = (j + 1) % 4; f += [(j, g, 4 + g, 4 + j), (8 + j, 8 + g, 12 + g, 12 + j), (j, g, 8 + g, 8 + j), (4 + j, 4 + g, 12 + g, 12 + j)]
        return mesh(n, p, f, at, bevel=min(0.003, b * 0.2, d[i] * 0.2), **k)
    if s == 'tube': return _tube(q, n, at, h, k)
    if s == 'turned':
        p = [(r, a - h) for r, a in q['profile']]
        if p[0][0] > 0: p = [(0, p[0][1])] + p
        if p[-1][0] > 0: p = p + [(0, p[-1][1])]
        return lathe(n, p, at, 'Z', 64, **k)
    t = [-1, -0.94, -0.75, -0.4, 0, 0.4, 0.75, 0.94, 1]
    return loft(n, [ring((0, 0, a * h), x * max(0.72, (1 - abs(a) ** 3) ** 0.33), y * max(0.72, (1 - abs(a) ** 3) ** 0.33), 'Z', 32, 5) for a in t], at, subdiv=1, smooth=80, **k)
def _tube(q, n, at, h, k):
    p = _bend([(a, b, c - h) for a, b, c in q['points']], q['radius']); r = q['radius']
    return loft(n, [[tuple(c + (s * math.cos(2 * math.pi * i / 20) + u * math.sin(2 * math.pi * i / 20)) * r) for i in range(20)] for c, (s, u) in zip(p, _frames(p, Vector((0, 0, 1))))], at, subdiv=0, **k)
def sheet(name):
    """Builds a design that DROPs has written down as a list of parts, with materials; run again it replaces its own parts."""
    d = SHEETS[name]; wipe(name); start = bpy.data.objects.get('Cube')
    if start and start.type == 'MESH' and len(start.data.vertices) == 8 and max(abs(c) for c in start.location) < 1e-6 and all(abs(c - 2) < 1e-4 for c in start.dimensions): wipe('Cube')
    mats = {}
    for key, m in d['materials'].items():
        c = [int(m['colour'][i:i + 2], 16) / 255 for i in (1, 3, 5)]; c = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c]; label = name + '_' + key
        if m['kind'] == 'glass': mats[key] = glass(label, c); continue
        metal, rough, wear, bumps, grain = _KIND[m['kind']]; mats[key] = surface(label, c, metal, rough, wear, bumps, grain, px=512)
    on = bpy.data.objects.get(d['place']['on']); by = [d['place']['x'], d['place']['y'], 0]
    if on: lo, hi, _ = size([on]); by = [(lo[0] + hi[0]) / 2 + by[0], (lo[1] + hi[1]) / 2 + by[1], hi[2] - 0.0005]
    for q in d['parts']:
        o = _part({**q, 'name': name + '_' + q['name'] if q['name'] in bpy.data.objects else q['name'], '_mat': mats[q['material']]}, name) # a part of something else keeps its name and its place
        if any(by): o.location = o.location + _v(by)
    bpy.context.view_layer.update(); lo, hi, s = size(name); _show()
    return {'built': len(d['parts']), 'parts': [q['name'] for q in d['parts']], 'size_m': s}

class _Said(str):
    """Text that was printed already: printing it again says nothing, but it can be cut and searched."""
    def __str__(self): return ''
    def __repr__(self): return ''
def help(name=None):
    """help('loft') prints how a tool is called and what it does; help() lists all."""
    import inspect
    said = '\n'.join(f'kit.{n}{inspect.signature(f)}: {(f.__doc__ or "").strip()}' for n, f in list(globals().items()) if inspect.isfunction(f) and not n.startswith('_') and f.__module__ == __name__ and name in (None, n, f))
    print(said or f'There is no kit.{name}. kit.help() lists all.'); return _Said(said)
def tris(what):
    return sum(len(p.vertices) - 2 for o in _objs(what) if o.type == 'MESH' for p in o.data.polygons)
def lods(collection, ratios=(0.5, 0.2)):
    """Lighter versions <collection>_LOD1, _LOD2 ... from the finished model: same size, same places, hidden from the picture. Run again after every later change."""
    src = _objs(collection); name = collection if isinstance(collection, str) else collection.name; report = {}
    for n, ratio in enumerate(ratios, 1):
        cn = f'{name}_LOD{n}'; wipe(cn); c = _coll(cn); new = {}
        for o in src:
            k = o.copy(); k.name = f'{o.name}_LOD{n}'; c.objects.link(k); new[o] = k
            if o.type != 'MESH': continue
            k.data = o.data.copy(); k.data.name = k.name
        for o, k in new.items():
            if o.parent in new: k.parent = new[o.parent]; k.matrix_parent_inverse = o.matrix_parent_inverse.copy()
        want = tris(src) * ratio; full = {k: k.data for o, k in new.items() if o.type == 'MESH'}; r = ratio
        for _ in range(4):
            for k, d in full.items():
                if k.data != d: x = k.data; k.data = d; bpy.data.meshes.remove(x)
                if tris([k]) < 24: continue
                lo = [min(v.co[i] for v in d.vertices) for i in range(3)]; hi = [max(v.co[i] for v in d.vertices) for i in range(3)]
                arm = [(q.name, q.object) for q in k.modifiers if q.type == 'ARMATURE']; k.modifiers.clear(); q = k.modifiers.new('Lighter', 'DECIMATE'); q.ratio = max(0.02, min(1, r)); dg = bpy.context.evaluated_depsgraph_get(); dg.update(); m = bpy.data.meshes.new_from_object(k.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg); k.modifiers.clear(); k.data = m
                for an, ao in arm: q = k.modifiers.new(an, 'ARMATURE'); q.object = new.get(ao, ao)
                for v in m.vertices: v.co = [min(max(v.co[i], lo[i]), hi[i]) for i in range(3)]
            got = tris(c)
            if abs(got - want) < want * 0.06: break
            r *= want / max(got, 1)
        for k, d in full.items():
            if k.data != d and not d.users: d_name = d.name; bpy.data.meshes.remove(d); k.data.name = d_name
        for k in new.values(): k.hide_render = True; k.hide_set(True)
        c['made_from_tris'] = tris(src); report[cn] = (tris(c), size(c)[2])
    return report

def _studio(what, view=(1, -1.3, 0.55), fill=0.72, res=(1600, 1000), ground=(0.32, 0.31, 0.3)):
    wipe('Studio'); c = _coll('Studio'); lo, hi, s = size(what); mid = (_v(lo) + _v(hi)) / 2; r = _v(s).length / 2; sc = bpy.context.scene
    cam = bpy.data.objects.new('Studio_Camera', bpy.data.cameras.new('Studio_Camera')); c.objects.link(cam); cam.data.lens = 60; d = _v(view).normalized(); q = (-d).to_track_quat('-Z', 'Y'); cam.rotation_euler = q.to_euler(); sc.camera = cam
    sc.render.resolution_x, sc.render.resolution_y = res; sc.render.resolution_percentage = 100; ax = q @ Vector((1, 0, 0)); ay = q @ Vector((0, 1, 0)); tx = 18 / cam.data.lens * fill; ty = tx * res[1] / res[0]; tx, ty = (tx, ty) if res[0] >= res[1] else (tx * res[0] / res[1], tx)
    pts = [Vector((x, y, z)) - mid for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]; dist = max(max(abs(p.dot(ax)) / tx, abs(p.dot(ay)) / ty) + p.dot(d) for p in pts); cam.location = mid + d * dist; cam.data.clip_end = dist * 20; cam.data.clip_start = dist / 500
    for n, side, up, power, wide in (('Key', -0.9, 1.3, 55, 1.2), ('Fill', 1.4, 0.5, 14, 2.5), ('Back', 0.3, 1.5, 45, 1.0)):
        l = bpy.data.lights.new('Studio_' + n, 'AREA'); l.energy = power * r * r * 5; l.size = wide * r * 1.5; o = bpy.data.objects.new('Studio_' + n, l); c.objects.link(o); flat = Vector((d.x, d.y, 0)).normalized() if abs(d.x) + abs(d.y) > 1e-3 else Vector((0, -1, 0)); o.location = mid + ((flat if n != 'Back' else -flat) + ax * side + Vector((0, 0, up))) * r * 2.2; o.rotation_euler = (mid - o.location).to_track_quat('-Z', 'Y').to_euler()
    g = lathe('Studio_Ground', [(0, 0), (r * 2.2, 0), (r * 2.2, -r * 0.01), (0, -r * 0.01)], (mid.x, mid.y, lo[2]), into='Studio', sides=96); gm = bpy.data.materials.get('Studio_Ground') or bpy.data.materials.new('Studio_Ground'); gm.use_nodes = True; b = next(n for n in gm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'); b.inputs['Base Color'].default_value = (*ground, 1); b.inputs['Roughness'].default_value = 0.8; paint(g, gm)
    w = sc.world or bpy.data.worlds.new('Studio'); sc.world = w; w.use_nodes = True; bg = next((n for n in w.node_tree.nodes if n.type == 'BACKGROUND'), None)
    if bg: bg.inputs[0].default_value = (0.55, 0.62, 0.7, 1); bg.inputs[1].default_value = 0.45
    return c, sc
def _show():
    """Camera, light and the 3D window on what was made: from the start camera a table is a dot. Only where nobody has set up a scene."""
    mine = bpy.data.collections.get('Studio'); mine = set(mine.objects) if mine else set(); rest = [o for o in bpy.data.objects if o not in mine]
    cams = [o for o in rest if o.type == 'CAMERA']; lamps = [o for o in rest if o.type == 'LIGHT']; made = [o for o in rest if o.type in {'MESH', 'CURVE'} and not o.hide_render]
    if not made or any((o.location - _v((7.3589, -6.9258, 4.9583))).length > 0.01 for o in cams) or any((o.location - _v((4.0762, 1.0055, 5.9039))).length > 0.01 for o in lamps): return False
    _, sc = _studio(made)
    for o in lamps: o.hide_render = True
    lo, hi, s = size(made)
    for w in bpy.context.window_manager.windows:
        for a in w.screen.areas:
            if a.type != 'VIEW_3D': continue
            v = a.spaces.active; v.region_3d.view_perspective = 'PERSP'; v.region_3d.view_location = (_v(lo) + _v(hi)) / 2; v.region_3d.view_rotation = sc.camera.matrix_basis.to_quaternion(); v.region_3d.view_distance = _v(s).length * 1.6
            if v.shading.type == 'SOLID': v.shading.type = 'MATERIAL'
    return True
def picture(what, path, view=(1, -1.3, 0.55), fill=0.72, res=(1600, 1000), ground=(0.32, 0.31, 0.3)):
    """Camera, three lights, ground and world for this model, then a rendered picture at path. view = direction the camera looks from. Only made once, run again freely."""
    shot = _shot(path); c, sc = _studio(what, view, fill, res, ground)
    inside = set(_objs(what)); keep = {o: o.hide_render for o in bpy.data.objects}
    for o in bpy.data.objects:
        if o.type in {'MESH', 'CURVE', 'SURFACE', 'FONT', 'META', 'LIGHT'} and o not in inside and o.name not in c.objects: o.hide_render = True
    ids = [e.identifier for e in type(sc.render).bl_rna.properties['engine'].enum_items]; sc.render.engine = next((e for e in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT') if e in ids), sc.render.engine)
    sc.view_settings.exposure = 0; sc.render.image_settings.file_format = 'PNG'; sc.render.filepath = shot; os.makedirs(os.path.dirname(sc.render.filepath), exist_ok=True); bpy.context.view_layer.update()
    try: bpy.ops.render.render(write_still=True)
    finally:
        for o, h in keep.items(): o.hide_render = h
    return sc.render.filepath

def _near(path, x, y):
    """Distance from (x, y) to a line of points, and how far along it in metres."""
    best, along, run = 1e9, 0, 0
    for (ax, ay), (bx, by) in zip(path, path[1:]):
        dx, dy = bx - ax, by - ay; l = math.hypot(dx, dy) or 1e-9; t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / l / l)); d = math.hypot(x - ax - dx * t, y - ay - dy * t)
        if d < best: best, along = d, run + t * l
        run += l
    return best, along
def _curve(path, step=0.8):
    """Rounds a line of points and cuts it into short pieces."""
    p = [Vector((float(a[0]), float(a[1]))) for a in path]; p = [p[0] * 2 - p[1]] + p + [p[-1] * 2 - p[-2]]; out = []
    for a, b, c, d in zip(p, p[1:], p[2:], p[3:]):
        n = max(1, round((c - b).length / step))
        for i in range(n): t = i / n; out.append(tuple(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3)))
    return out + [tuple(p[-2])]
def land(name, size_, at=(0, 0, 0), hills=0.25, roads=(), flat=(), material=None, road_material=None, into='Ground', step=None, horizon=True):
    """Uneven ground of size_ (x, y) metres with roads lying in it. roads = [([(x, y), ...], width), ...]: each becomes name_Road_0, 1 ... with worn wheel tracks and ragged edges. flat = [(x, y, radius), ...] places that stay level, for houses. Roads and flat are places of the scene, also when 'at' moves the middle of the land. Called again under the same name it is replaced, and what stands on it goes along. hills = height of the unevenness. horizon: from 40 m on, name_Far carries the same ground on to the horizon, or the sky would show under the trees at its end."""
    sx, sy = size_; x0, y0, z0 = _v(at); lines = [(_curve([(q[0] - x0, q[1] - y0) for q in p]), w) for p, w in roads]; flat = [(q[0] - x0, q[1] - y0, q[2]) for q in flat]; seed = sum(map(ord, name)) % 83; step = step or max(0.5, max(sx, sy) / 160)
    def high(x, y):
        h = hills * (_wobble(x * 0.055, y * 0.055, 0, seed) + 0.25 * _wobble(x * 0.3, y * 0.3, 1, seed)); k = 1
        for l, w in lines: d = _near(l, x, y)[0]; k = min(k, max(0.25, min(1, (d - w * 0.5) / 3)))
        for fx, fy, r in flat: k = min(k, max(0, min(1, (math.hypot(x - fx, y - fy) - r) / 3)))
        return h * k
    nx, ny = max(2, round(sx / step)), max(2, round(sy / step)); X = [-sx / 2 + sx * i / nx for i in range(nx + 1)]; Y = [-sy / 2 + sy * j / ny for j in range(ny + 1)]
    def dip(x, y): return min([0] + [-0.07 for l, w in lines if _near(l, x, y)[0] < w * 0.5 - step * 0.75])
    pts = [(x, y, high(x, y) + dip(x, y)) for y in Y for x in X]; faces = [(j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i) for j in range(ny) for i in range(nx)]
    old = [o for o in bpy.data.objects if o.get('drops_ground') and (o.name == name or o.name.startswith(name + '_Road_'))]; before = _tops(old) if old else []
    wipe(name + '_Far', *[o.name for o in bpy.data.objects if o.name == name or o.name.startswith(name + '_Road_')]); made = [_sheet(name, pts, faces, at, material, into)]
    if horizon and min(sx, sy) >= 40:
        rim = [(x, Y[0]) for x in X[:-1]] + [(X[-1], y) for y in Y[:-1]] + [(x, Y[-1]) for x in X[:0:-1]] + [(X[0], y) for y in Y[:0:-1]]; n = len(rim); far = []
        for grow, fall in ((0, 1), (12, 0.6), (60, 0.2), (250, 0), (900, 0)):
            for x, y in rim: l = math.hypot(x, y); far.append((x * (1 + grow / l), y * (1 + grow / l), (high(x, y) + dip(x, y)) * fall - (0.05 if grow > 200 else 0)))
        o = _sheet(name + '_Far', far, [(a * n + i, a * n + n + i, a * n + n + (i + 1) % n, a * n + (i + 1) % n) for a in range(4) for i in range(n)], at, material, into); o['drops_far'] = True
    for r_, (l, w) in enumerate(lines):
        p, f = [], []; m = 16
        for i, (x, y) in enumerate(l):
            a = Vector(l[max(0, i - 1)]); b = Vector(l[min(len(l) - 1, i + 1)]); d = (b - a).normalized(); n = Vector((-d.y, d.x))
            for j in range(m + 1):
                u = j / m * 2 - 1; edge = abs(u) > 0.99; v = u * (w / 2) * (1 + 0.07 * _wobble(i * 0.13, math.copysign(2, u), 0, seed + r_) + 0.035 * _wobble(i * 0.41, math.copysign(3, u), 1, seed)); q = Vector((x, y)) + n * v
                track = -0.045 * (math.exp(-((abs(v) - 0.75) / 0.2) ** 2)) * (1 + 0.5 * _wobble(i * 0.5, v, 1, seed)); p.append((q.x, q.y, high(q.x, q.y) + (-0.03 if edge else 0.025 * (1 - abs(u) ** 6) + 0.012 + track + 0.012 * _wobble(q.x * 2.1, q.y * 2.3, 0, seed))))
        k = m + 1; f = [(i * k + j, (i + 1) * k + j, (i + 1) * k + j + 1, i * k + j + 1) for i in range(len(l) - 1) for j in range(m)]
        o = _sheet(f'{name}_Road_{r_}', p, f, at, road_material or material, into); made.append(o)
    import json; made[0]['drops_roads'] = json.dumps([[[[p[0] + x0, p[1] + y0] for p in l], w] for l, w in lines])  # who walks on a road goes along it in Unity
    for o in made: o['drops_ground'] = True  # found as 'Ground' by kit.drop, place, scatter and grass, whatever collection it is in
    if before:  # made anew under things that stand on it: each goes up or down with the ground below it
        now = _tops(made); n = 0
        for o in bpy.context.scene.objects:
            if o.parent or o.type not in {'MESH', 'EMPTY'} or o.get('drops_ground'): continue
            p = _foot(o); a, b = drop(before, p.x, p.y), drop(now, p.x, p.y)
            if a is not None and b is not None: o.location.z += b - a; n += 1
        bpy.context.view_layer.update(); print(f'{n} things went along with the new ground')
    return made
def _sheet(name, pts, faces, at, material, into):
    """An open surface that looks up."""
    m = bpy.data.meshes.new(name); m.from_pydata(pts, [], faces); m.update()
    if sum(f.normal.z for f in m.polygons) < 0: m.flip_normals()
    o = bpy.data.objects.new(name, m); _coll(into).objects.link(o); o.location = _v(at); shade(o, 80); unwrap(o)
    if material: paint(o, material)
    bpy.context.view_layer.update(); return o
def _tops(what):
    """Search trees of the ground, built once: a ray at the object itself makes Blender work out the whole scene again every time."""
    from mathutils.bvhtree import BVHTree
    out = []
    for o in _objs(what):
        if o.type == 'MESH' and o.data.polygons: w = _world(o); out.append(BVHTree.FromPolygons([w @ v.co for v in o.data.vertices], [tuple(p.vertices) for p in o.data.polygons]))
    return out
def drop(what, x, y, sink=0.0):
    """The height of the ground (everything in the collection or list 'what') at x, y; None beside it."""
    trees = what if isinstance(what, list) and what and type(what[0]).__name__ == 'BVHTree' else _tops(what)
    hits = [h[0].z for h in (t.ray_cast(Vector((x, y, 1000)), Vector((0, 0, -1))) for t in trees) if h[0] is not None]
    return max(hits) - sink if hits else None
def scatter(folder, name, count, area, ground='Ground', size_=(0.8, 1.25), seed=1, avoid=(), near=None, sink=0.02, into=None, only=None):
    """Strews copies of a downloaded model over the ground: every copy on the ground, turned and sized differently, sharing one mesh. area = (x0, y0, x1, y1). avoid = [([(x, y), ...], width), (x, y, radius), ...] roads and places to leave free. near = ([(x, y), ...], from, to): only so far from that line, for plants along a road. folder = a folder of free_asset, or the name of an object or list of objects already built (kit.palm)."""
    rng = np.random.default_rng(seed); x0, y0, x1, y1 = area; into = into or name; done = 0; tries = 0; wipe(*[o.name for o in bpy.data.objects if o.name.startswith(name + '_')]); kinds = None
    near = near[0] if near and len(near) == 1 else near  # one road given in a list, as for avoid
    roads = [(_curve(a[0]), a[1]) for a in avoid if hasattr(a[0], '__len__')]; spots = [a for a in avoid if not hasattr(a[0], '__len__')]; line = _curve(near[0]) if near else None; c = _coll(into)
    if isinstance(folder, str) and folder not in bpy.data.objects and not bpy.data.collections.get(folder) and os.path.isdir(_lib(folder)):
        folder = _lib(folder); probe = asset(folder, name + '_probe', (0, 0, -500), into=into); probe = probe if isinstance(probe, list) else [probe]; wipe(*[o.name for o in probe]); key = os.path.normpath(folder)
        kinds = [[o] for o in sorted([o for o in bpy.data.objects if o.get('drops_asset') == key and not o.get('drops_copy')], key=lambda o: o['drops_kind'])]; kinds = [kinds[only]] if only is not None else kinds
    else:
        kinds = [[o for o in _objs(folder)]] if not isinstance(folder, str) or folder not in bpy.data.objects else [[bpy.data.objects[folder]] + list(bpy.data.objects[folder].children)]
    lo, hi, _ = size(ground); off = 0; ground = _tops(ground)
    if not ground: raise ValueError(f'{name}: there is no ground to stand on, build it with kit.land first or name its collection')
    while done < count and tries < count * 30:
        tries += 1; x, y = float(rng.uniform(x0, x1)), float(rng.uniform(y0, y1))
        if any(_near(l, x, y)[0] < w / 2 for l, w in roads) or any(math.hypot(x - a, y - b) < r for a, b, r in spots): continue
        if line and not near[1] <= _near(line, x, y)[0] <= near[2]: continue
        z = drop(ground, x, y, sink)
        if z is None: off += 1; continue
        k = float(rng.uniform(*size_)); t = Matrix.Translation((x, y, z)) @ Matrix.Rotation(float(rng.uniform(0, 2 * math.pi)), 4, 'Z') @ Matrix.Diagonal((k, k, k, 1)); part = kinds[int(rng.integers(len(kinds)))]; foot = part[0]
        mid = Matrix.Translation(-Vector(foot['drops_mid'])) if foot.get('drops_mid') else Matrix.Identity(4); home = Matrix.Identity(4) if foot.get('drops_asset') else Matrix.Translation(_world(foot).translation).inverted()
        for i, o in enumerate(part):
            q = o.copy(); q.parent = None; q['drops_copy'] = True; q.name = f'{name}_{done}' + (f'_{i}' if i else ''); c.objects.link(q); q.matrix_world = t @ mid @ home @ (Matrix.Identity(4) if foot.get('drops_asset') else _world(o))
        done += 1
    heads = [] if kinds and kinds[0][0].get('drops_asset') else [o for o in kinds[0] if o.parent not in kinds[0]]
    if done and heads and abs(_world(heads[0]).translation.x) + abs(_world(heads[0]).translation.y) < 0.01 and not name.startswith(heads[0].name.split('_Tuft')[0]):
        # The one they were copied from still stands where it was made, in the middle of everything: it takes the last copy's place.
        last = [o for o in bpy.data.objects if re.fullmatch(re.escape(f'{name}_{done - 1}') + r'(_\d+)?', o.name)]; spot = bpy.data.objects[f'{name}_{done - 1}'].matrix_world.copy(); home = Matrix.Translation(_world(heads[0]).translation).inverted(); wipe(*[o.name for o in last])
        for o in heads: w = spot @ home @ _world(o) if o is not heads[0] else spot; o.matrix_basis = (_world(o.parent) @ o.matrix_parent_inverse).inverted() @ w if o.parent else w
    bpy.context.view_layer.update(); room = max(1, abs((x1 - x0) * (y1 - y0)))
    if near: room = min(room, sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(line, line[1:])) * 2 * (near[2] - near[1]))
    thin = done / room < 0.05 and re.search(r'grass|weed|plant|ghash|flower|straw', name + str(folder), re.I)
    why = ''
    if done < count: why = f'. No ground at {off} of {tries} tries: the ground goes from x {lo[0]:.0f} to {hi[0]:.0f} and y {lo[1]:.0f} to {hi[1]:.0f}, you asked for {tuple(area)}. Take an area on it, or make kit.land larger' if off > tries / 3 else f'. The rest found no free place: avoid and near leave too little of {tuple(area)}'
    return f'{done} of {count} {name} placed, {done / room:.2f} for each square metre{why}' + (f'. That looks empty: for ground that is grown over take about {int(room * 0.6)}, or kit.grass' if thin else '')
def grass(name, area, density=5, height=0.45, dry=0.5, ground='Ground', avoid=(), near=None, seed=1, into='Plants'):
    """Thick natural grass over an area (x0, y0, x1, y1): tufts of curved blades on the ground, density = tufts for each square metre (2 thin, 5 a meadow, 9 thick). dry = 0 green to 1 straw. Tall and dry (height=1.2) makes a field. avoid and near as in kit.scatter. Take it where the eye stands near; 6000 tufts at most."""
    rng = np.random.default_rng(seed); wipe(*[o.name for o in bpy.data.objects if o.name.startswith(name + '_')]); g, d = np.array((0.06, 0.155, 0.012)), np.array((0.34, 0.25, 0.10)); tufts = []; x0, y0, x1, y1 = area; low = height < 0.6  # short grass is a carpet of many fine blades, not separate brushes; each blade has a joint less, so it weighs the same
    for v in range(4):
        was = (bpy.data.materials.get(f'{name}_Blades_{v % 2}') or {}).get('drops_toned')
        mat = surface(f'{name}_Blades_{v % 2}', tuple(float(c) for c in g + (d - g) * min(1, max(0, dry + (0.18 if v % 2 else -0.12)))), roughness=0.95, wear=0.35, bumps=0.05, px=128); pts, faces = [], []
        if was: import json; tone(mat, **json.loads(was))  # made again after its colours were corrected: they stay
        for b in range(56 if low else 34):
            a = float(rng.uniform(0, 2 * math.pi)); q = (0.34 if low else 0.17) * math.sqrt(float(rng.uniform(0, 1))); h = height * float(rng.uniform(0.3 if low else 0.45, 1.1)); out = float(rng.uniform(0.15, 0.95 if low else 0.55)) * h; w = float(rng.uniform(0.0035, 0.0075) if low else rng.uniform(0.005, 0.011)) * (1 + height); dirn = a + float(rng.uniform(-0.8, 0.8)); e = Vector((math.cos(dirn), math.sin(dirn), 0)); c = Vector((q * math.cos(a), q * math.sin(a), 0)); side = Vector((-e.y, e.x, 0)) * w; z = len(pts)
            for t in (0, 0.55) if low else (0, 0.45, 0.8): m = c + e * out * t * t + Vector((0, 0, h * (t - 0.18 * t * t))); pts += [tuple(m - side * (1 - 0.6 * t)), tuple(m + side * (1 - 0.6 * t))]
            pts.append(tuple(c + e * out + Vector((0, 0, h * 0.82)))); faces += [(z, z + 1, z + 3, z + 2), (z + 2, z + 3, z + 4)] if low else [(z, z + 1, z + 3, z + 2), (z + 2, z + 3, z + 5, z + 4), (z + 4, z + 5, z + 6)]
        tufts.append(mesh(f'{name}_Tuft_{v}', pts, faces, (0, 0, 0), smooth=180, material=mat, into=into)); _soft_light(tufts[-1].data, [tuple(Vector((c.co.x * 1.2, c.co.y * 1.2, 1)).normalized()) for c in tufts[-1].data.vertices])
    want = (x1 - x0) * (y1 - y0) * density
    near = near[0] if near and len(near) == 1 else near
    if near: l = _curve(near[0]); want = min(want, sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(l, l[1:])) * 2 * (near[2] - near[1]) * density)
    n = int(min(6000, want)); said = []
    for v, t in enumerate(tufts): said.append(scatter(t.name, f'{name}_{"ABCD"[v]}', n // 4, area, ground, (0.7, 1.35), seed * 10 + v, avoid, near, 0.01, into))
    wipe(*[t.name for t in tufts]); return f'{sum(int(x.split(" ", 1)[0]) for x in said)} tufts of {name}' + (f' (it would take {int(want)} for density {density}: make the area smaller, near the eye)' if want > 6000 else '')
def tone(what, saturation=1.0, bright=1.0, tint=None, hue=0.0):
    """Makes the colours of a material (by name; 'Grass' takes every material whose name starts so) or of the 'sky' stronger, lighter or shifted, without making it again: saturation=1.4, bright=1.3, tint=(1, .7, .4) towards orange, hue from -0.5 to 0.5. Called again it replaces the last toning. Unity gets the same colours."""
    if what == 'sky':
        trees = [(bpy.context.scene.world.node_tree, next((n for n in bpy.context.scene.world.node_tree.nodes if n.type == 'BACKGROUND'), None), 'Color')] if bpy.context.scene.world and bpy.context.scene.world.node_tree else []
    else:
        mats = [m for m in bpy.data.materials if m.name == what or m.name.startswith(str(what))] if isinstance(what, str) else [what]
        trees = [(m.node_tree, next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None), 'Base Color') for m in mats if m.node_tree]
    import json
    for m in ([bpy.context.scene.world] if what == 'sky' and trees else mats if what != 'sky' else []): m['drops_toned'] = json.dumps(dict(saturation=saturation, bright=bright, tint=list(tint) if tint else None, hue=hue))
    if not trees: raise ValueError(f'There is no material called {what!r}. Materials: {[m.name for m in bpy.data.materials][:30]}, or "sky"')
    for t, s_, k in trees:
        if not s_: continue
        for old in [n for n in t.nodes if n.get('drops_tone')]:
            src = next((i.links[0].from_socket for i in old.inputs if i.type == 'RGBA' and i.is_linked), None); ends = [l.to_socket for o in old.outputs for l in o.links]; t.nodes.remove(old)
            for e in ends:
                if src: t.links.new(src, e)
        sock = s_.inputs[k]
        if not sock.is_linked and 'drops_plain' in s_: sock.default_value = list(s_['drops_plain'])
        if not sock.is_linked: s_['drops_plain'] = list(sock.default_value); import colorsys; h, q, v = colorsys.rgb_to_hsv(*sock.default_value[:3]); c = colorsys.hsv_to_rgb((h + hue) % 1, min(1, q * saturation), v * bright); sock.default_value = [*(a * b for a, b in zip(c, tint or (1, 1, 1))), 1]; continue
        src = sock.links[0].from_socket; n = t.nodes.new('ShaderNodeHueSaturation'); n['drops_tone'] = True; n.inputs['Hue'].default_value = 0.5 + hue; n.inputs['Saturation'].default_value = saturation; n.inputs['Value'].default_value = bright; t.links.new(src, n.inputs['Color']); end = n.outputs[0]
        if tint: x = t.nodes.new('ShaderNodeMix'); x['drops_tone'] = True; x.data_type = 'RGBA'; x.blend_type = 'MULTIPLY'; x.inputs[0].default_value = 1; t.links.new(end, x.inputs[6]); x.inputs[7].default_value = (*tint[:3], 1); end = x.outputs[2]
        t.links.new(end, sock)
    return f'{len(trees)} toned'
def daylight(sky=None, height=28, turn=-50, strength=5.0, warm=0.45, sky_strength=0.8):
    """Daylight for a place outdoors: the photographed sky of a free_asset folder around everything and a sun with soft shadows. height = degrees over the horizon (low is a golden evening, 60 is noon), turn = where it shines from (0 = from +Y), warm = 0 white to 1 orange."""
    wipe('Studio'); sc = bpy.context.scene; old = bpy.data.objects.get('Sun_Daylight')
    if old: bpy.data.objects.remove(old)
    for o in bpy.data.objects:
        if o.type == 'LIGHT' and o.name.startswith('Light'): o.hide_render = True
    l = bpy.data.lights.new('Sun_Daylight', 'SUN'); l.energy = strength; l.angle = math.radians(0.8); l.color = (1, 1 - 0.28 * warm, 1 - 0.62 * warm); o = bpy.data.objects.new('Sun_Daylight', l); _coll('Light').objects.link(o)
    a, b = math.radians(turn), math.radians(height); d = Vector((math.sin(a) * math.cos(b), math.cos(a) * math.cos(b), math.sin(b))); o.location = d * 50; o.rotation_euler = d.to_track_quat('Z', 'Y').to_euler()
    w = bpy.data.worlds.get('Daylight') or bpy.data.worlds.new('Daylight'); sc.world = w; w.use_nodes = True; t = w.node_tree; t.nodes.clear(); out = t.nodes.new('ShaderNodeOutputWorld'); g = t.nodes.new('ShaderNodeBackground'); g.inputs[1].default_value = sky_strength; t.links.new(g.outputs[0], out.inputs[0]); g.inputs[0].default_value = (0.35, 0.55, 0.9, 1)
    if sky:
        sky = _lib(sky); f = next((os.path.join(r, x) for r, _, fs in os.walk(sky) for x in fs if x.lower().endswith(('.hdr', '.exr'))), None) if os.path.isdir(sky) else sky
        if not f or not os.path.isfile(f): raise ValueError(f'No sky (.hdr) in {sky}')
        e = t.nodes.new('ShaderNodeTexEnvironment'); e.image = bpy.data.images.load(f, check_existing=True); t.links.new(e.outputs[0], g.inputs[0])
    sc.view_settings.view_transform = 'AgX' if 'AgX' in [i.identifier for i in type(sc.view_settings).bl_rna.properties['view_transform'].enum_items] else sc.view_settings.view_transform
    try: sc.view_settings.look = 'AgX - Medium High Contrast'
    except TypeError: pass
    return o
def _camera():
    cam = bpy.data.objects.get('Scene_Camera')
    if not cam: cam = bpy.data.objects.new('Scene_Camera', bpy.data.cameras.new('Scene_Camera')); _coll('Light').objects.link(cam)
    cam.data.clip_start = 0.05; cam.data.clip_end = 2000; bpy.context.scene.camera = cam; return cam
_TALL = (('palm|coconut|narikel', 11), ('house|hut|home|ghor', 3.8), ('tree|gach|mango', 7), ('person|man|woman|manush', 1.7), ('bush|jhop', 1.3), ('door', 2), ('car|cart', 1.6), ('pole|lamp', 6))
def spots(points, horizon, eye=None, lens=35, res=(1920, 1080)):
    """Where the things of a wanted picture stand, in metres. Read them off the picture as shares of it, 0 to 1 from the left and from the top: points = {'Palm_L': (0.10, 0.80, 0.04), 'Road_1': (0.55, 1.0)} = (across, foot[, top]); foot is where it touches the ground, top its highest point. horizon = the share from the top where the ground would end. Sets Scene_Camera at eye (without one, as high as the known heights of palms, houses, trees and people say), looking to +Y, so that kit.view(path, like=...) without an eye shows it from there. Answers {name: (x, y, height)}. A road: several points along its middle, near to far."""
    if eye is None:  # how high the picture was taken follows from things whose real height is known
        v = []
        for n, q in points.items():
            real = next((h for w, h in _TALL if re.search(w, n, re.I)), 0) if len(q) > 2 else 0; low, high = (max(q[1:]), min(q[1:])) if real else (0, 0)
            if real and low - horizon > 0.02 and low - high > 0.02: v.append((real * (low - horizon) / (low - high), n))
        up_ = math.exp(sum(math.log(e) for e, _ in v) / len(v)) if v else 1.7  # each thing has one voice: palms differ most in height, and a large one in front made every house too low
        eye = (0, -24, round(min(max(up_, 1.2), 40), 1)); print(f'Taken from {eye[2]} m above the ground.')
    cam = _camera(); tx = 18 / lens; cam.data.sensor_width = 36; ty = tx * res[1] / res[0]; up = math.atan((horizon - 0.5) * 2 * ty); cam.data.lens = lens; cam.location = _v(eye); cam.rotation_mode = 'XYZ'; cam.rotation_euler = (math.pi / 2 + up, 0, 0); bpy.context.scene['drops_eye'] = [float(x) for x in (lens, *eye, *cam.rotation_euler)]; bpy.context.view_layer.update(); turn_ = cam.matrix_world.to_3x3(); got = {}; said = []; land_ = _floor()
    ray = lambda u, v: turn_ @ Vector(((u - 0.5) * 2 * tx, (0.5 - v) * 2 * ty, -1))
    for n, q in points.items():
        q = (q[0], max(q[1:]), min(q[1:])) if len(q) > 2 else q  # foot and top are easily mixed up
        d = ray(q[0], q[1])
        if d.z > -0.004: said.append(f'{n}: its foot at {q[1]} is not under the horizon at {horizon}, so it stands nowhere. The foot is the LOWEST point, where trunk or wall meets the ground (a palm: the end of its trunk, not its crown). Look at the picture again and call kit.spots once more with that; or it is far wood behind everything'); continue
        z = 0.0
        for _ in range(4): k = (z - eye[2]) / d.z; x, y = eye[0] + d.x * k, eye[1] + d.y * k; z = (drop(land_, x, y) or 0.0) if land_ else 0.0
        far = math.hypot(x - eye[0], y - eye[1]); tall = 0.0
        if len(q) > 2: t = ray(q[0], q[2]); tall = eye[2] + t.z * far / math.hypot(t.x, t.y) - z
        got[n] = (round(x, 1), round(y, 1), round(tall, 1)); said.append(f'{n} at ({x:.1f}, {y:.1f}), {far:.0f} m away' + (f', {tall:.1f} m high' if tall else ''))
    bpy.context.scene['drops_spots'] = json.dumps({n: (*v[:2], math.hypot(v[0] - eye[0], v[1] - eye[1])) for n, v in got.items()})
    way = sorted((v[:2] for n, v in got.items() if re.search('road|path|rasta', n, re.I)), key=lambda p: p[1])
    if len(way) > 1: said.append(f'The road of the picture, nearest first, for kit.land: roads=[({way}, width)]. Keep its bends; if it has to be longer, go on in the direction of its last piece.')
    print('\n'.join(said) + '\nIf a height is not that of the real thing (a door is 2 m, a house 3 to 5, a coconut palm 8 to 15), change eye height or lens, not the points.'); return got
def _stood(back=False):
    """The camera of the scene; one that kit.spots had set comes back after the scene was cleared."""
    cam = bpy.data.objects.get('Scene_Camera'); was = bpy.context.scene.get('drops_eye')
    if was and (back or not cam): cam = _camera(); cam.data.sensor_width = 36; cam.data.lens = was[0]; cam.location = was[1:4]; cam.rotation_mode = 'XYZ'; cam.rotation_euler = was[4:7]
    return cam
def _places(cam, res):
    """Where the larger things are in the picture, as shares, to hold against the wanted one."""
    w = cam.matrix_world.inverted(); tx = cam.data.sensor_width / 2 / cam.data.lens; ty = tx * res[1] / res[0]; things = {}
    for o in bpy.context.scene.objects:
        if o.type != 'MESH' or o.get('drops_far') or o.get('drops_ground') or o.get('drops_sort') or o.hide_render: continue
        m = _world(o); things.setdefault(_thing(o), []).extend(m @ Vector(c) for c in o.bound_box)
    out = []
    for n, c in things.items():
        lo, hi = [min(v[i] for v in c) for i in range(3)], [max(v[i] for v in c) for i in range(3)]; a, b = (w @ Vector(((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, z)) for z in (lo[2], hi[2]))
        if a.z > -0.5 or b.z > -0.5: continue
        u, f, t = a.x / -a.z / tx / 2 + 0.5, 0.5 - a.y / -a.z / ty / 2, 0.5 - b.y / -b.z / ty / 2
        if 0 <= u <= 1 and f - t > 0.06: out.append((f - t, f'{n} ({u:.2f}, {f:.2f}, {t:.2f})'))
    return '\nWhere things are in your picture (across, foot, top; 0 is left and top): ' + ', '.join(x for _, x in sorted(out, reverse=True)[:10]) + '. Read the same off the wanted picture; kit.spots({name: (across, foot, top)}, horizon) tells where each has to stand, kit.place(name, x, y) puts it there.' if out else ''
def view(path, eye=None, target=None, lens=35, res=(1920, 1080), exposure=None, samples=48, like=None):
    """Renders the whole place as somebody standing there sees it: eye and target are points in metres (1.6 over the ground for a person); without them from where the camera stands. The camera stays as Scene_Camera, and the light of the last picture unless exposure is given. like = a picture to come close to (reference.jpg): the colours of both are compared place by place and the biggest differences are named."""
    shot = _shot(path, like); wipe('Studio'); sc = bpy.context.scene
    if eye is None and not _stood() or (eye is None) != (target is None): raise ValueError('kit.view needs eye and target: kit.view(path, (0, -24, 1.7), (0, 10, 2))')
    was = sc.get('drops_eye')
    if like and was and eye is not None and (_v(eye) - Vector(was[1:4])).length > 3:
        _stood(True); eye = None; print(f'To be held against {os.path.basename(like)} this picture is taken from where kit.spots measured: {tuple(round(x, 1) for x in was[1:4])}. Without like= it is taken from your own place.')
    cam = _camera()
    if eye is not None: cam.data.lens = lens; cam.location = _v(eye); cam.rotation_euler = (_v(target) - _v(eye)).to_track_quat('-Z', 'Y').to_euler()
    sc.render.resolution_x, sc.render.resolution_y = res; sc.render.resolution_percentage = 100; ids = [e.identifier for e in type(sc.render).bl_rna.properties['engine'].enum_items]; sc.render.engine = next((e for e in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT') if e in ids), sc.render.engine)
    if hasattr(sc, 'eevee'):
        for k, v in (('taa_render_samples', samples), ('use_raytracing', True), ('use_shadows', True)):
            if hasattr(sc.eevee, k): setattr(sc.eevee, k, v)
    exposure = sc.view_settings.exposure if exposure is None else exposure  # what kit.match found stays
    sc.view_settings.exposure = exposure; sc.render.image_settings.file_format = 'PNG'; sc.render.filepath = shot; os.makedirs(os.path.dirname(sc.render.filepath), exist_ok=True); bpy.context.view_layer.update(); bpy.ops.render.render(write_still=True)
    said = f'{sc.render.filepath}\n{_shares(cam, res)}' + (_unlike(sc.render.filepath, _path(like), exposure) + _places(cam, res) if like else ''); print(said)
    try: print('DROPS_VIEW ' + _beside(sc.render.filepath, _path(like) if like else None))
    except (RuntimeError, OSError, ValueError): pass
    return said
def _beside(mine, wanted=None, tall=620):
    # What DROPs shows the model: the finished picture itself, with the wanted one to its left.
    row = []
    for f in [q for q in (wanted, mine) if q]:
        im = bpy.data.images.load(f, check_existing=False); w = max(1, round(im.size[0] * tall / im.size[1])); im.scale(w, tall); a = np.empty(w * tall * 4, np.float32); im.pixels.foreach_get(a); bpy.data.images.remove(im); row += [a.reshape(tall, w, 4), np.ones((tall, 12, 4), np.float32)]
    a = np.concatenate(row[:-1], 1); a[..., 3] = 1; im = bpy.data.images.new('drops_view', a.shape[1], tall); im.pixels.foreach_set(np.ascontiguousarray(a).ravel()); out = os.path.join(bpy.app.tempdir, 'drops_view.jpg'); im.filepath_raw = out; im.file_format = 'JPEG'; im.save(); bpy.data.images.remove(im); return out
def _shot(path, like=None):
    # Where a picture may be written: always a .png, never over the picture that is to be matched.
    stem = os.path.splitext(path)[0] if os.path.splitext(path)[1].lower() in ('.png', '.jpg', '.jpeg', '.webp') else path; out = _path(stem + '.png')
    if re.match(r'ref(?:erence)?(?:[_\s-]|\d|$)', os.path.basename(stem), re.I) or like and os.path.normcase(os.path.splitext(_path(like))[0]) == os.path.normcase(os.path.splitext(out)[0]): raise ValueError(f"{path} is the picture to come close to and is never written over. The first argument is the new picture: kit.view('Art/scene.png', eye, target, like='reference.jpg')")
    return out
def _unlike(mine, other, exposure=0.0):
    """Where the picture differs from the wanted one: both as 3 x 4 fields, in words and numbers."""
    import colorsys
    def fields(f):
        im = bpy.data.images.load(f, check_existing=False); im.scale(48, 48); a = np.empty(48 * 48 * 4, np.float32); im.pixels.foreach_get(a); bpy.data.images.remove(im); a = a.reshape(48, 48, 4)[::-1, :, :3]
        return [[a[j * 12:j * 12 + 12, i * 16:i * 16 + 16].reshape(-1, 3) for i in range(3)] for j in range(4)]
    def word(c):
        h, s_, v = colorsys.rgb_to_hsv(*c); light = 'dark ' if v < 0.3 else 'light ' if v > 0.75 else ''
        return light + ('grey' if s_ < 0.13 else 'red' if h < 0.03 or h > 0.95 else 'orange-brown' if h < 0.095 else 'sand-yellow' if h < 0.155 else 'yellow-green' if h < 0.22 else 'green' if h < 0.45 else 'blue' if h < 0.72 else 'violet')
    a, b = fields(mine), fields(other); out = []
    for j, row in enumerate(('top', 'upper middle', 'lower middle', 'bottom')):
        for i, col in enumerate(('left', 'centre', 'right')):
            x, y = a[j][i].mean(0), b[j][i].mean(0); d = float(np.abs(x - y).sum()) + 0.5 * abs(float(a[j][i].std() - b[j][i].std())); out.append((d, f'{row} {col}: wanted {word(y)} {tuple(int(v * 255) for v in y)}, yours {word(x)} {tuple(int(v * 255) for v in x)}'))
    lin = lambda q: np.median(np.concatenate([(np.maximum(c, 0) ** 2.2) @ np.array((.21, .72, .07), np.float32) for line in q for c in line])) + 1e-4
    step = math.log2(float(lin(b) / lin(a))); sat = lambda q: float(np.mean([c.max(1) - c.min(1) for line in q for c in line])); help_ = ''
    if abs(step) > 0.25: help_ += f' It is too {"dark" if step > 0 else "light"}: kit.view(..., exposure={exposure + max(-2, min(2, step)):.1f}).'
    if sat(b) > sat(a) * 1.25: help_ += ' The wanted colours are stronger.'
    if sum(d for d, _ in out) / 12 > 0.16: help_ += ' kit.match(like) finds the sky, the light and the colours of the large surfaces by trying and measuring, in one line: call it once the large things stand, instead of trying numbers.'
    out.sort(reverse=True); far = [t for d, t in out if d > 0.22][:5]
    return f'\n{max(0, round(100 - 100 * sum(d for d, _ in out) / 12 / 0.8))} of 100 like the wanted picture in colour and light.' + help_ + (' Biggest differences: ' + '; '.join(far) + '. Change what stands there (ground, plants, tint of the material, sky) before anything small.' if far else '')
def match(like, seconds=60):
    """Brings the colours and the light of the finished view near to a picture (reference.jpg): turns the sky, sets the exposure and tones the large materials, tries each on a small picture from Scene_Camera, and keeps only what measures better. Call it after kit.view, when the large things stand; then kit.view again. Shapes and places it cannot change."""
    import colorsys, json, time
    sc = bpy.context.scene; cam = bpy.data.objects.get('Scene_Camera')
    if not cam: raise ValueError('kit.match needs the view first: kit.view(path, eye, target, like=...)')
    N = 48; till = time.time() + min(seconds, 60); last = 0  # a call has 180 s, and often a large picture is taken in the same one
    out = os.path.join(bpy.app.tempdir, 'drops_match.png'); rd = sc.render; was = (rd.resolution_x, rd.resolution_y, rd.filepath, rd.image_settings.file_format, getattr(sc.eevee, 'taa_render_samples', 48)); cam.data.clip_end = max(cam.data.clip_end, 2000); sc.camera = cam
    def read(f): im = bpy.data.images.load(f, check_existing=False); im.scale(N, N); a = np.empty(N * N * 4, np.float32); im.pixels.foreach_get(a); bpy.data.images.remove(im); return a.reshape(N, N, 4)[..., :3].copy()
    def shoot(): bpy.context.view_layer.update(); bpy.ops.render.render(write_still=True); return read(out)
    want = read(_path(like)); cells = lambda a: a.reshape(4, 12, 3, 16, 3).transpose(0, 2, 1, 3, 4).reshape(12, 192, 3)
    def near(a): x, y = cells(a), cells(want); return 100 - 100 * float((np.abs(x.mean(1) - y.mean(1)).sum(1) + 0.5 * np.abs(x.reshape(12, -1).std(1) - y.reshape(12, -1).std(1))).sum()) / 12 / 0.8
    rd.resolution_x = 384; rd.resolution_y = max(1, round(384 * was[1] / was[0])); rd.filepath = out; rd.image_settings.file_format = 'PNG'; tries = 0; did = []
    if hasattr(sc, 'eevee'): sc.eevee.taa_render_samples = 8
    keep = rd.use_persistent_data; rd.use_persistent_data = True
    try:
        now = shoot(); best = first = near(now)
        def attempt(do, undo, word):
            nonlocal now, best, tries
            nonlocal last
            t0 = time.time()
            if t0 + last > till: return False
            do(); tries += 1; a = shoot(); last = time.time() - t0; n = near(a)
            if n > best + 0.15: now, best = a, n; did.append(word); return True
            undo(); return False
        dg = bpy.context.evaluated_depsgraph_get(); w = cam.matrix_world.copy(); tx = cam.data.sensor_width / 2 / cam.data.lens; ty = tx * rd.resolution_y / rd.resolution_x; seen = {}
        for j in range(N):
            for i in range(N):
                hit, _, _, f, o, _ = sc.ray_cast(dg, w.translation, (w.to_3x3() @ Vector(((i + 0.5) * 2 / N * tx - tx, (j + 0.5) * 2 / N * ty - ty, -1))).normalized()); m = None
                if hit:
                    ms = [q.material for q in o.material_slots]; me = o.evaluated_get(dg).data
                    if ms: m = ms[min(me.polygons[f].material_index if f < len(me.polygons) else 0, len(ms) - 1)]
                seen.setdefault(m.name if m else None if hit else 'sky', []).append((j, i))
        def light(v): sc.view_settings.exposure = v
        def expose():
            l = lambda a: float(np.median(np.maximum(a, 0) ** 2.2 @ np.array((.21, .72, .07), np.float32))) + 1e-4; e = sc.view_settings.exposure; step = max(-1.5, min(1.5, math.log2(l(want) / l(now))))
            for q in (step, step / 2):
                if abs(q) > 0.08 and attempt(lambda: light(e + q), lambda: light(e), f'exposure {e + q:.2f}'): break
        own = {}
        def colour(name):
            """What the wanted picture shows where this material is, if it can be the same kind of thing there."""
            at = tuple(np.array(seen[name]).T); mine, its = now[at], want[at]; hm, sm, _ = colorsys.rgb_to_hsv(*mine.mean(0)); hs = np.array([colorsys.rgb_to_hsv(*c) for c in its]); own.setdefault(name, (hm, sm)); leafy = 0.16 < own[name][0] < 0.45; firm = own[name][1] > (0.12 if leafy else 0.28)  # a pale grey has no colour to keep, a pale green has
            if name == 'sky': ok = ((hs[:, 0] > 0.45) & (hs[:, 0] < 0.75)) | (hs[:, 1] < 0.2)
            else: away = np.abs((hs[:, 0] - hm + 0.5) % 1 - 0.5); ok = (away < (0.055 if firm else 0.3 if sm > 0.12 else 1)) & (hs[:, 1] > 0.5 * min(sm, 0.6)) & ~((hs[:, 0] > 0.45) & (hs[:, 0] < 0.75) & (hs[:, 1] > 0.1))
            if leafy and firm: ok = (hs[:, 0] > own[name][0] - 0.01) & (hs[:, 0] < 0.45) & (hs[:, 1] > 0.15)  # plants may become greener, never sand
            elif name != 'sky': ok &= ~((hs[:, 0] > 0.16) & (hs[:, 0] < 0.45) & (hs[:, 1] > 0.1))  # a wall where trees are wanted is still a wall
            if ok.mean() < 0.08: return None
            old, new = np.maximum(mine.mean(0), 0.01), np.maximum(its[ok].mean(0), 0.01)
            h0, s0 = own[name]
            if name != 'sky' and firm:  # grass stays green and a clay wall clay: a better number is not worth another kind of thing
                h1, s1, v1 = colorsys.rgb_to_hsv(*new); off = (h1 - h0 + 0.5) % 1 - 0.5; new = np.array(colorsys.hsv_to_rgb((h0 + max(0 if leafy else -0.02, min(0.05 if leafy else 0.02, off))) % 1, max(s1, 0.75 * s0), v1))
            return (new / old) ** 2.2
        def get(name):
            try: old = json.loads((sc.world if name == 'sky' else bpy.data.materials[name]).get('drops_toned') or '{}')
            except (ValueError, KeyError): old = {}
            return dict(saturation=old.get('saturation', 1.0), bright=old.get('bright', 1.0), tint=old.get('tint'), hue=old.get('hue', 0.0))
        big = sorted((k for k in seen if k and len(seen[k]) > N * N * 0.015), key=lambda k: -len(seen[k]))[:9]; expose()
        put = lambda name, v: tone(bpy.data.materials[name] if name != 'sky' else 'sky', **v)
        def better(name, part):
            ratio = colour(name)
            if ratio is None or float(np.abs(np.log(ratio)).max()) < 0.06: return None
            old = get(name); t = np.clip(np.array(old['tint'] or (1, 1, 1)) * old['bright'] * ratio ** part, 0.25, 3.0)
            if 0.16 < own[name][0] < 0.45 and own[name][1] > 0.12: t = np.maximum(t, 0.5 * np.array((1, 1, 1))); t[2] = min(t[2], t[1])  # plants get neither black nor blue, whatever stands at their place in the wanted picture
            b = float(t.max()); return dict(old, bright=b, tint=[float(c) for c in t / b])
        for part in (1.0, 0.7):  # all at once first: most of the way for one picture
            new = {n: v for n in big for v in [better(n, part)] if v}; old = {n: get(n) for n in new}
            if new: attempt(lambda: [put(n, v) for n, v in new.items()], lambda: [put(n, v) for n, v in old.items()], 'colours of ' + ', '.join(new))
        tree = sc.world.node_tree if sc.world else None; env = next((n for n in tree.nodes if n.type == 'TEX_ENVIRONMENT'), None) if tree else None
        if env and 'sky' in seen:  # another side of the same sky: blue or cloudy, bright or calm
            turn = env.inputs['Vector'].links[0].from_node if env.inputs['Vector'].is_linked else None
            if not turn: at = tree.nodes.new('ShaderNodeTexCoord'); turn = tree.nodes.new('ShaderNodeMapping'); tree.links.new(at.outputs['Generated'], turn.inputs[0]); tree.links.new(turn.outputs[0], env.inputs['Vector'])
            if turn.type == 'MAPPING':
                def face(v): turn.inputs['Rotation'].default_value[2] = v
                for k in (2, 4, 6, 1, 3, 5, 7): v = turn.inputs['Rotation'].default_value[2]; attempt(lambda: face(math.radians(45 * k)), lambda: face(v), f'sky turned by {45 * k} degrees')
        for turn_ in range(3):
            before = best
            for name in big:
                for part in (1.0, 0.5):
                    new, old = better(name, part), get(name)
                    if not new or attempt(lambda: put(name, new), lambda: put(name, old), name): break
            expose()
            if best - before < 0.5 or time.time() > till: break
    finally:
        rd.resolution_x, rd.resolution_y, rd.filepath, rd.image_settings.file_format = was[:4]; rd.use_persistent_data = keep
        if hasattr(sc, 'eevee'): sc.eevee.taa_render_samples = was[4]
    said = f'{first:.0f} -> {best:.0f} of 100 like the wanted picture in colour and light, {tries} tries. Kept: {", ".join(dict.fromkeys(did)) or "nothing, no change measured better"}. ' + ('What is left is not the colour but what stands where: compare the places of the buildings, trees, road and sky.' if best < 80 else 'Take the large picture now with kit.view.'); print(said); return said
def _shares(cam, res):
    """How much of the picture each thing fills, by looking through a grid of 36 x 20 points."""
    dg = bpy.context.evaluated_depsgraph_get(); sc = bpy.context.scene; w = cam.matrix_world; tx = cam.data.sensor_width / 2 / cam.data.lens; ty = tx * res[1] / res[0]; got = {}; first = {}
    for i in range(36):
        for j in range(20):
            d = (w.to_3x3() @ Vector(((i + 0.5) / 18 * tx - tx, (j + 0.5) / 10 * ty - ty, -1))).normalized(); hit, p, _, _, o, _ = sc.ray_cast(dg, w.translation, d)
            n = re.sub(r'(?<=[a-z])[A-D]$', '', re.split(r'_(?=\d|[A-D]_\d|Wall|Roof|Door|Window|Shutter|Rafter|Ridge|Beam|Wheel|Post|Nuts|Leaves|Fronds)', o.name)[0]) if hit and 'Road' not in o.name else o.name if hit else 'sky'
            got[n] = got.get(n, 0) + 1
            if hit: first[n] = min(first.get(n, 1e9), (p - w.translation).length)
    ground = {o.name for o in bpy.data.objects if o.get('drops_ground')}; bare = sum(v for k, v in got.items() if k in ground or re.search(r'land|ground|road|terrain', k, re.I)); sky = got.get('sky', 0); things = 720 - bare - sky
    text = 'In the picture: ' + ', '.join(f'{k} {round(v / 7.2)}%' + (f' (from {first[k]:.0f} m)' if k in first else '') for k, v in sorted(got.items(), key=lambda x: -x[1])[:12])
    if bare + sky > 720 * 0.72: text += f'. Bare ground and sky fill {round((bare + sky) / 7.2)}%, everything you built only {round(things / 7.2)}%: bring the buildings and plants nearer (3 to 12 m from the eye), cover the ground (kit.grass), or go nearer with the eye and take a longer lens'
    return text

_SCENE_CS = r'''@@DROPS_CS@@'''
_WORLD = r'''@@DROPS_WORLD@@'''
def unity(project, name='Scene', leave=('Studio', 'Collision')):
    """The whole scene into a Unity project: every mesh once in an .fbx, and every object, photographed material, sun, sky and camera, rebuilt there by Assets/Editor/DropsScene.cs (menu DROPs > Build scenes). Needs kit.daylight and kit.view before. Leaves out the collections in 'leave'."""
    import json, shutil
    root = _path(project); home = os.path.join(root, 'Assets', name); tex = os.path.join(home, 'Textures')
    if not os.path.isdir(os.path.join(root, 'ProjectSettings')): raise ValueError(f'{root} is no Unity project (no ProjectSettings folder)')
    os.makedirs(tex, exist_ok=True); os.makedirs(os.path.join(root, 'Assets', 'Editor'), exist_ok=True); rel = lambda f: os.path.relpath(f, root).replace(os.sep, '/'); bpy.context.view_layer.update(); sc = bpy.context.scene
    out = {o for c in leave if bpy.data.collections.get(c) for o in bpy.data.collections[c].all_objects}
    obs = [o for o in sc.objects if o.type == 'MESH' and o not in out and not o.hide_render and o.data.polygons]
    if not obs: raise ValueError('There is nothing in the scene to take to Unity')
    def grey(im, size=1024):
        k = im.copy(); w, h = im.size
        if max(w, h) > size: k.scale(max(1, int(w * size / max(w, h))), max(1, int(h * size / max(w, h))))
        a = np.empty(k.size[0] * k.size[1] * 4, np.float32); k.pixels.foreach_get(a); q = a.reshape(k.size[1], k.size[0], 4); bpy.data.images.remove(k); return q
    def write(file, a, srgb):
        im = bpy.data.images.new('drops_tmp', a.shape[1], a.shape[0], alpha=True, float_buffer=False); im.colorspace_settings.name = 'sRGB' if srgb else 'Non-Color'; im.alpha_mode = 'CHANNEL_PACKED'; im.pixels.foreach_set(np.ascontiguousarray(a, np.float32).ravel()); im.filepath_raw = file; im.file_format = 'PNG'; im.save(); bpy.data.images.remove(im); return rel(file)
    tones = []
    def toned(a, how, light=False):
        # The colour nodes between picture and shader, worked into the picture itself: Unity has no such nodes. light: a sky, whose numbers are light already and may be above 1.
        q = np.maximum(a[..., :3], 0) if light else np.clip(a[..., :3], 0, 1) ** 2.2
        for kind, f, c in reversed(how):
            if kind == 'multiply': q = q * (1 - f + f * np.array(c, np.float32)); continue
            if kind == 'mix': q = q * (1 - f) + f * np.array(c, np.float32); continue
            h, s_, v = c; hi = q.max(-1); lo = q.min(-1); d = hi - lo; k = np.where(d > 1e-6, d, 1)
            H = np.where(hi == q[..., 0], ((q[..., 1] - q[..., 2]) / k) % 6, np.where(hi == q[..., 1], (q[..., 2] - q[..., 0]) / k + 2, (q[..., 0] - q[..., 1]) / k + 4)) / 6
            H = (H + h + 0.5) % 1.0; S = np.clip(np.where(hi > 1e-6, d / np.where(hi > 1e-6, hi, 1), 0) * s_, 0, 1); V = hi * v
            g = lambda n: V * (1 - S * np.clip(np.minimum((n + H * 6) % 6, 4 - (n + H * 6) % 6), 0, 1)); q = np.stack([g(5), g(3), g(1)], -1)
        a = a.copy(); a[..., :3] = q if light else np.clip(q, 0, 1) ** (1 / 2.2); return a
    def origin(sock, colour=False):
        # The picture behind an input, through tint, normal map and split colour; and which channel of it.
        ch = None; tint = (1, 1, 1); tones.clear()
        while sock and sock.is_linked:
            l = sock.links[0]; n = l.from_node
            if n.type in ('TEX_IMAGE', 'TEX_ENVIRONMENT'): return n, ch, tint
            if n.type == 'MIX_RGB' or (n.type == 'MIX' and n.data_type == 'RGBA'):
                x, y = (n.inputs[1], n.inputs[2]) if n.type == 'MIX_RGB' else (n.inputs[6], n.inputs[7]); f = 0.5 if n.inputs[0].is_linked else n.inputs[0].default_value; kind = n.blend_type.lower()
                if not x.is_linked: x, y = y, x; f = f if kind != 'mix' else 1 - f
                c = y.default_value[:3]; sock = x
                if y.is_linked or kind not in ('multiply', 'mix'): continue
                if kind == 'multiply' and not tones: tint = tuple(a * (1 - f + f * b) for a, b in zip(tint, c))
                else: tones.append((kind, f, tuple(c)))
            elif n.type == 'NORMAL_MAP': sock = n.inputs['Color']
            elif n.type == 'HUE_SAT': tones.append(('tone', 1, [float(n.inputs[k].default_value) for k in ('Hue', 'Saturation', 'Value')])); sock = n.inputs['Color']
            elif n.type in ('GAMMA', 'BRIGHTCONTRAST'): sock = n.inputs['Color']
            elif n.type == 'SEPARATE_COLOR': ch = list(n.outputs).index(l.from_socket); sock = n.inputs[0]
            else:  # a node Unity does not know: its colour change is lost, the picture is not
                sock = next((i for i in n.inputs if i.type == 'RGBA' and i.is_linked), None) if colour else None
        return None, None, tint
    for o in obs:
        if not any(q.material for q in o.material_slots): paint(o, _usual(None, 'Plain_grey', (0.35, 0.33, 0.3), px=256))
    mats = []; clean = lambda n: re.sub(r'[^\w-]', '_', n)
    for m in {s.material for o in obs for s in o.material_slots if s.material}:
        p = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None) if m.node_tree else None; e = dict(n=m.name, colour='', normal='', mask='', tint=[1, 1, 1], tile=1.0, metal=0.0, smooth=0.2, cut=False); mats.append(e)
        if not p: e['tint'] = list(m.diffuse_color[:3]); continue
        c, _, t = origin(p.inputs['Base Color'], True); how = list(tones); a, ach, _ = origin(p.inputs['Alpha']); e['tint'] = list(t) if c else list(p.inputs['Base Color'].default_value[:3]); e['metal'] = p.inputs['Metallic'].default_value; e['smooth'] = 1 - p.inputs['Roughness'].default_value
        if c:
            v = c.inputs['Vector'].links[0].from_node if c.inputs['Vector'].is_linked else None; e['tile'] = v.inputs['Scale'].default_value[0] if v and v.type == 'MAPPING' else 1.0
            if a and a.image:
                q = toned(grey(c.image, 2048), how); k = grey(a.image, 2048); q[..., 3] = (k[..., 3] if a.image == c.image and ach is None else k[..., ach or 0]) if k.shape == q.shape else 1; e['cut'] = True; e['colour'] = write(os.path.join(tex, clean(m.name) + '_colour.png'), q, True)
            elif how: e['colour'] = write(os.path.join(tex, clean(m.name) + '_colour.png'), toned(grey(c.image, 2048), how), True)
            else: e['colour'] = _keep(c.image, os.path.join(tex, clean(m.name) + '_colour'), rel, write, grey, True)
        n, _, _ = origin(p.inputs['Normal'])
        if n: e['normal'] = _keep(n.image, os.path.join(tex, clean(m.name) + '_normal'), rel, write, grey, False)
        r, rc, _ = origin(p.inputs['Roughness']); mt, mc, _ = origin(p.inputs['Metallic'])
        if r:
            q = grey(r.image); k = np.ones_like(q); k[..., 3] = 1 - q[..., rc or 0]; k[..., 1] = q[..., 0] if rc == 1 else 1; k[..., 0] = e['metal']; k[..., 2] = 0
            if mt: g = grey(mt.image); k[..., 0] = g[..., mc or 0] if g.shape == q.shape else 0
            e['mask'] = write(os.path.join(tex, clean(m.name) + '_mask.png'), k, False)
    C = Matrix(((-1, 0, 0, 0), (0, 0, 1, 0), (0, -1, 0, 0), (0, 0, 0, 1))); Ci = C.inverted(); dg = bpy.context.evaluated_depsgraph_get(); rigs = []; roads = [r_ for o in sc.objects if o.get('drops_roads') for r_ in json.loads(o['drops_roads'])]; tmp = bpy.data.collections.new('drops_unity'); sc.collection.children.link(tmp); seen = {}; objs = []
    for o in obs:
        key = (o.data.name, any(m.show_render for m in o.modifiers) and o.name)
        if key not in seen:
            me = bpy.data.meshes.new_from_object(o.evaluated_get(dg)); nm = f'M{len(seen):04d}'; me.name = nm; q = bpy.data.objects.new(nm, me); tmp.objects.link(q); seen[key] = nm
        top = o
        while top.parent: top = top.parent
        col = next((c.name for c in o.users_collection), 'Scene'); w = C @ _world(o) @ Ci; big = max(o.dimensions); rig = top.name if top.get('drops_rig') else ''
        if rig and o is top:
            g = json.loads(top['drops_rig']); x, y, _ = _world(top).translation; path = []
            if g['kind'] == 'person' and g['stride'] > 0.05:
                best = min(((_near(l, x, y)[0], i) for i, (l, rw) in enumerate(roads) if _near(l, x, y)[0] < rw / 2 + 0.5), default=None)
                if best:
                    l = [Vector(p) for p in roads[best[1]][0]]; i = min(range(len(l)), key=lambda i: (l[i] - Vector((x, y))).length); a, b = l[max(0, i - 1)], l[min(len(l) - 1, i + 1)]; d = (b - a).normalized(); side = (Vector((x, y)) - l[i]).dot(Vector((-d.y, d.x))); far = None
                    for i, p in enumerate(l):
                        if far and (p - far).length < 2 and i < len(l) - 1: continue
                        a, b = l[max(0, i - 1)], l[min(len(l) - 1, i + 1)]; d = (b - a).normalized(); q = p + Vector((-d.y, d.x)) * side; path += [round(v, 3) for v in C.to_3x3() @ Vector((q.x, q.y, 0))]; far = p
            rigs.append(dict(g, n=rig, m=[round(v, 6) for r_ in w for v in r_], path=path))
        objs.append(dict(n=o.name, rig=rig, mesh=seen[key], group=col, part='' if top is o and not o.children else re.sub(r'_(Wall.*|Bed|Rim)$', '', top.name), mats=[s.material.name if s.material else '' for s in o.material_slots] or [''], m=[round(v, 6) for r_ in w for v in r_], solid=bool(big > 0.5 and not rig and not o.get('drops_copy') and not re.search(r'Thatch|Blades|Tuft|Core|Leaves|Frond|Nuts|Shutter', o.name))))
    was = [o for o in bpy.context.selected_objects]; act = bpy.context.view_layer.objects.active
    for o in was: o.select_set(False)
    try:
        bpy.context.view_layer.update()
        for q in tmp.objects: q.select_set(True)
        bpy.context.view_layer.objects.active = tmp.objects[0]
        bpy.ops.export_scene.fbx(filepath=os.path.join(home, name + '.fbx'), use_selection=True, object_types={'MESH'}, axis_forward='-Z', axis_up='Y', bake_space_transform=True, apply_scale_options='FBX_SCALE_ALL', mesh_smooth_type='OFF', use_mesh_modifiers=False, path_mode='STRIP', bake_anim=False, use_tspace=False)
    finally:
        for q in list(tmp.objects): d = q.data; bpy.data.objects.remove(q); bpy.data.meshes.remove(d)
        bpy.data.collections.remove(tmp)
        for o in was: o.select_set(True)
        bpy.context.view_layer.objects.active = act
    u = lambda v: [round(c, 5) for c in C.to_3x3() @ Vector(v)]; data = dict(name=name, fbx=name + '.fbx', mats=mats, objs=objs, rigs=rigs, sky='', skyPower=1.0, skyTurn=180.0); cam = sc.camera; cm = _world(cam) if cam else Matrix.Translation((0, -10, 1.6)) @ Matrix.Rotation(math.pi / 2, 4, 'X')
    data.update(eye=u(cm.translation), look=u(cm.to_3x3() @ Vector((0, 0, -1))), up=u(cm.to_3x3() @ Vector((0, 1, 0))), fov=math.degrees(2 * math.atan(math.tan(cam.data.angle / 2) * 9 / 16)) if cam else 45)
    sun = next((o for o in sc.objects if o.type == 'LIGHT' and o.data.type == 'SUN'), None); data.update(sun=u(_world(sun).to_3x3() @ Vector((0, 0, 1))) if sun else [0.5, 0.6, -0.4], sunColour=list(sun.data.color) if sun else [1, 0.93, 0.8], sunPower=min(3.0, sun.data.energy * 0.45) if sun else 1.6)
    env = next((n for n in sc.world.node_tree.nodes if n.type == 'TEX_ENVIRONMENT' and n.image), None) if sc.world and sc.world.node_tree else None
    if env:
        f = bpy.path.abspath(env.image.filepath); to = os.path.join(tex, 'Sky' + os.path.splitext(f)[1])
        back = next((n for n in sc.world.node_tree.nodes if n.type == 'BACKGROUND'), None); q, _, t = origin(back.inputs['Color'], True) if back else (None, None, (1, 1, 1)); how = ([('multiply', 1, t)] if min(t) < 0.999 or max(t) > 1.001 else []) + tones if q else []
        spin = env.inputs['Vector'].links[0].from_node if env.inputs['Vector'].is_linked else None; spin = spin.inputs['Rotation'].default_value[2] / (2 * math.pi) if spin and spin.type == 'MAPPING' else 0
        if how or spin:
            a = toned(grey(env.image, 4096), how, True); a = np.roll(a, round(spin * a.shape[1]), 1); to = os.path.join(tex, 'Sky.hdr'); im = bpy.data.images.new('drops_tmp', a.shape[1], a.shape[0], float_buffer=True); im.colorspace_settings.name = 'Non-Color'; im.pixels.foreach_set(np.ascontiguousarray(a, np.float32).ravel()); im.filepath_raw = to; im.file_format = 'HDR'; im.save(); bpy.data.images.remove(im); data['sky'] = rel(to)
        elif os.path.isfile(f): shutil.copyfile(f, to); data['sky'] = rel(to)
    lit = 2 ** sc.view_settings.exposure; data['skyPower'] *= lit; data['sunPower'] *= lit  # Unity has no exposure of its own: less or more light is the same
    with open(os.path.join(home, name + '.drops.json'), 'w', encoding='utf-8') as f: json.dump(data, f)
    with open(os.path.join(root, 'Assets', 'Editor', 'DropsScene.cs'), 'w', encoding='utf-8') as f: f.write(_SCENE_CS)
    os.makedirs(os.path.join(root, 'Assets', 'DropsWorld'), exist_ok=True)
    for k, v in json.loads(_WORLD).items():
        with open(os.path.join(root, 'Assets', 'DropsWorld', k), 'w', encoding='utf-8') as f: f.write(v)
    import glob
    pack = os.path.join(root, 'Packages', 'manifest.json'); ver = ''
    try: ver = re.search(r'm_EditorVersion:\s*(\S+)', open(os.path.join(root, 'ProjectSettings', 'ProjectVersion.txt'), encoding='utf-8').read())[1]
    except (OSError, TypeError): pass
    exe = next(iter(glob.glob(f'C:/Program Files/Unity/Hub/Editor/{ver}/Editor/Unity.exe') + glob.glob(f'/Applications/Unity/Hub/Editor/{ver}/Unity.app/Contents/MacOS/Unity')), '') if ver else ''
    if not os.path.exists(pack):  # a folder without packages opens without physics, pictures and a modern renderer
        urp = next(iter(glob.glob(os.path.join(os.path.dirname(exe), 'Data', 'Resources', 'PackageManager', 'BuiltInPackages', 'com.unity.render-pipelines.universal', 'package.json')) + glob.glob(os.path.join(os.path.dirname(os.path.dirname(exe)), 'Resources', 'PackageManager', 'BuiltInPackages', 'com.unity.render-pipelines.universal', 'package.json'))), '') if exe else ''
        need = {f'com.unity.modules.{m}': '1.0.0' for m in ('physics', 'audio', 'imageconversion', 'animation')}
        if urp: need['com.unity.render-pipelines.universal'] = json.load(open(urp, encoding='utf-8'))['version']
        os.makedirs(os.path.dirname(pack), exist_ok=True)
        with open(pack, 'w', encoding='utf-8') as f: json.dump({'dependencies': need}, f, indent=1)
    how = f'& "{exe}" -batchmode -projectPath "{root}" -executeMethod DropsScene.BuildAndTry -logFile "{os.path.join(root, "Logs", "drops-build.log")}"' + (' | Out-Null' if exe.endswith('.exe') else '') if exe else 'menu DROPs > Build and try scenes in Unity'
    said = f'{len(objs)} objects, {len(seen)} meshes, {len(mats)} materials are in Assets/{name}. Next step: ' + ('this project is open in Unity now, so use the menu DROPs > Build and try scenes there' if os.path.exists(os.path.join(root, 'Temp', 'UnityLockfile')) else f'let Unity build it with start_process, and wait for its end before anything else (the first time takes 3 to 10 minutes): {how}') + f'. Then look at Art/{name}-unity.png: Assets/Scenes/{name}.unity is done when that picture is there. Art/{name}-play.txt says what a try-out of some seconds found (player, people, hens, errors, speed) and Art/{name}-play.png shows it: read both, repair what is WRONG.' + (f' {len(rigs)} people and hens move by themselves, leaves and grass sway, and a player walks with WASD.' if rigs else ' Leaves and grass sway, and a player walks with WASD.')
    print(said); return said  # a small model calls it without print() and then does not know how to go on
def _keep(im, to, rel, write, grey, srgb):
    import shutil
    f = bpy.path.abspath(im.filepath) if im.filepath else ''
    if f and os.path.isfile(f) and f.lower().endswith(('.jpg', '.jpeg', '.png')): to += os.path.splitext(f)[1].lower(); shutil.copyfile(f, to); return rel(to)
    return write(to + '.png', grey(im, 2048), srgb)
def collision(what, name=None, into='Collision'):
    """Simplified box collision mesh (UCX_<name>) for game engines; hidden from renders, kept in its own collection."""
    lo, hi, s = size(what)
    base = name or (what if isinstance(what, str) else getattr(what, 'name', 'Model'))
    cname = base if base.startswith(('UCX_', 'COL_')) else 'UCX_' + base
    mid = ((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2)
    o = box(cname, tuple(max(float(v), 0.01) for v in s), at=mid, into=into, bevel=0)
    o.display_type = 'WIRE'; o.hide_render = True
    return o

def save(blend=None, glb=None, collection=None, fbx=None):
    """Pack the pictures and save the .blend; write only this collection to .glb/.fbx. Lights, camera, ground and LODs never get into the export: leave them in the scene."""
    blend, glb, fbx = [q and _path(q) for q in (blend, glb, fbx)]; [os.makedirs(os.path.dirname(q), exist_ok=True) for q in (blend, glb, fbx) if q]; out = {}; notes = []; name = collection if isinstance(collection, str) else getattr(collection, 'name', None)
    if blend and not bpy.context.scene.camera: notes.append('the scene has no camera any more: run kit.picture again and leave Studio in place, it is not written to the .glb')
    if name:
        now = tris(_objs(collection))
        old = [c.name for c in bpy.data.collections if c.name.startswith(name + '_LOD') and c.get('made_from_tris') not in (None, now)]
        if old: notes.append(', '.join(old) + ' were made before the last change of ' + name + ': run kit.lods again, then save again')
    if notes: out['to_do'] = notes
    if glb or fbx:
        vl = bpy.context.view_layer; obs = _objs(collection); was = [o for o in vl.objects if o.select_get()]
        for o in vl.objects: o.select_set(o in obs)
        try:
            if glb:
                bpy.ops.export_scene.gltf(filepath=glb, export_format='GLB', use_selection=True, export_apply=True)
                out['glb'] = os.path.getsize(glb)
            if fbx:
                bpy.ops.export_scene.fbx(filepath=fbx, use_selection=True, apply_unit_scale=True, axis_forward='-Z', axis_up='Y', bake_space_transform=True)
                out['fbx'] = os.path.getsize(fbx)
        finally:
            for o in vl.objects: o.select_set(o in was)
    if blend:
        for i in bpy.data.images:
            if i.source == 'FILE' and not i.packed_file and i.users and os.path.exists(bpy.path.abspath(i.filepath)): i.pack()
        bpy.ops.wm.save_as_mainfile(filepath=blend); out['blend'] = os.path.getsize(blend)
    return out

def _head(o):
    while o.parent: o = o.parent
    return o
def _foot(o):
    # The 'at' a thing was made with: a house hangs on its front wall, whose own origin is not the middle of the house.
    return _world(o) @ Vector(o['drops_foot']) if o.get('drops_foot') else _world(o).translation
def _thing(o):
    """The built thing a part belongs to: what the kit made in one call, or the top of its parents."""
    t = _head(o); return o.get('drops_made') or t.get('drops_made') or t.name
def scene():
    """What stands in the open scene, one line for each built thing: name, sort, place, size, and how far it is off the ground. DROPs shows this by itself after a step."""
    print('\n'.join(t for _, t in _stands())); return None
def _copy(file):
    """Keeps the scene as it is now beside the project. The open file, its name and the user's own .blend stay as they are."""
    os.makedirs(os.path.dirname(file), exist_ok=True); new = file[:-6] + '-new.blend'; bpy.ops.wm.save_as_mainfile(filepath=new, copy=True, check_existing=False); os.replace(new, file)
def _stands():
    dg = bpy.context.evaluated_depsgraph_get(); bpy.context.view_layer.update(); things = {}; same = {}
    for o in bpy.context.scene.objects:
        if o.type not in {'MESH', 'CURVE'} or o.name.startswith('Studio') or o.get('drops_far'): continue
        q = things.setdefault(_thing(o), dict(n=0, lo=[1e9] * 3, hi=[-1e9] * 3, kind=o.get('drops_sort', ''), where='', ground=False, at=_foot(_head(o)))); w = _world(o); q['n'] += 1; q['ground'] |= bool(o.get('drops_ground'))
        q['where'] = q['where'] or next((c.name for c in o.users_collection), '')
        for c in o.bound_box:
            v = w @ Vector(c)
            for i in range(3): q['lo'][i] = min(q['lo'][i], v[i]); q['hi'][i] = max(q['hi'][i], v[i])
    land = _floor()
    for n, q in things.items():
        lo, hi = q['lo'], q['hi']; q['off'] = None
        if land and not q['ground'] and q['kind'] not in ('grass', 'scatter'):
            z = drop(land, (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2); q['off'] = None if z is None else round(lo[2] - z, 2)
        stem = re.sub(r'[_\s.]*(?:\d+|[A-Z])$', '', n) if q['kind'] not in ('grass', 'scatter', 'land') else n; same.setdefault((q['where'], stem, q['kind']), []).append((n, q))
    out = []; f = lambda v: f'{v:.1f}'.replace('-0.0', '0.0'); spots_ = json.loads(bpy.context.scene.get('drops_spots', '{}'))
    for (where, stem, kind), l in sorted(same.items()):
        say = f'{where}: '; head = f' ({kind})' if kind else ''
        if kind in ('grass', 'scatter') or len(l) > 14:
            lo = [min(q['lo'][i] for _, q in l) for i in range(3)]; hi = [max(q['hi'][i] for _, q in l) for i in range(3)]
            say += f"{stem}{head}: {sum(q['n'] for _, q in l) if kind in ('grass', 'scatter') else len(l)} pieces from ({f(lo[0])}, {f(lo[1])}) to ({f(hi[0])}, {f(hi[1])})"
        else:
            say += '; '.join(f"{n} at ({f(q['at'].x)}, {f(q['at'].y)}), {' x '.join(f(q['hi'][i] - q['lo'][i]) for i in range(3))} m" for n, q in l[:14]) + head
        wrong = [(n, q['off']) for n, q in l if q['off'] is not None and (q['off'] > 0.12 or q['off'] < -0.6)]
        if wrong and land: say += '. NOT ON THE GROUND: ' + ', '.join(f"{n} {abs(d)} m {'above' if d > 0 else 'under'} it" for n, d in wrong[:6]) + '. kit.place(name, x, y) stands a whole thing on it (fine when it hangs or lies on something)'
        away = [(n, *at) for n, q in l for at in [spots_.get(n)] if at and math.hypot(q['at'].x - at[0], q['at'].y - at[1]) > max(3, at[2] * 0.12)]
        if away: say += '. NOT WHERE THE PICTURE HAS IT: ' + ', '.join(f'{n} belongs at ({f(x)}, {f(y)})' for n, x, y, _ in away[:8]) + '. kit.place(name, x, y) moves it, unless the user gave another place'
        out.append((f'{where}/{stem}/{kind}', say))
    sc = bpy.context.scene; cam = sc.camera; w = sc.world; sky = next((n.image.name for n in w.node_tree.nodes if n.type == 'TEX_ENVIRONMENT' and n.image), '') if w and w.node_tree else ''
    out.append(('~light', f"Light: {'sky ' + sky if sky else 'no photographed sky (kit.daylight)'}, {', '.join(o.name for o in sc.objects if o.type == 'LIGHT') or 'no lamp'}. Camera: {f'{cam.name} at ({f(cam.location.x)}, {f(cam.location.y)}, {f(cam.location.z)})' if cam else 'none (kit.view makes it)'}"))
    used = sorted({s_.material.name for o in sc.objects if o.type == 'MESH' for s_ in o.material_slots if s_.material}); out.append(('~materials', f"Materials in use: {', '.join(used[:40])}"))
    return out
_GROUND = {}
def _floor():
    # The ground made by kit.land as search trees, worked out again only when it has changed.
    land = [o for o in bpy.context.scene.objects if o.get('drops_ground')]; key = tuple((o.name, o.as_pointer(), len(o.data.vertices), tuple(o.matrix_basis.translation)) for o in land)
    if _GROUND.get('key') != key: _GROUND.update(key=key, trees=_tops(land) if land else [])
    return _GROUND['trees']
def _marks(fn, sort):
    import functools, inspect
    @functools.wraps(fn)
    def call(*a, **k):
        given = inspect.signature(fn).bind(*a, **k); given.apply_defaults(); name, at = given.arguments.get('name'), given.arguments.get('at'); before = {o.as_pointer() for o in bpy.data.objects}; out = fn(*a, **k)
        for o in bpy.data.objects:
            if o.as_pointer() not in before or isinstance(name, str) and (o.name == name or o.name.startswith(name + '_') and o.get('drops_made') is None): o['drops_made'] = str(name); o['drops_sort'] = sort
            if o.get('drops_made') == str(name) and not o.parent and at is not None: o['drops_foot'] = list(_world(o).inverted() @ _v(at))
        if sort in ('house', 'hut', 'cart', 'palm', 'tree', 'person', 'hen', 'model') and at is not None and _v(at).z == 0 and _floor():
            z = drop(_floor(), _v(at).x, _v(at).y)  # a height of 0 means: on the ground there
            for o in bpy.data.objects if z else ():
                if o.get('drops_made') == str(name) and not o.parent: o.location.z += z - (0.04 if sort in ('palm', 'tree') else 0)
            bpy.context.view_layer.update()
        return out
    return call
for _n, _s in dict(house='house', hut='hut', cart='cart', wheel='wheel', palm='palm', tree='tree', person='person', chicken='hen', land='land', grass='grass', scatter='scatter', asset='model').items(): globals()[_n] = _marks(globals()[_n], _s)
`.replace('@@DROPS_CS@@', () => require('./craft-unity-scene')).replace('@@DROPS_WORLD@@', () => JSON.stringify(require('./craft-unity-world')));
