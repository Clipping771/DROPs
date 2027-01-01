// Scene3D: what a small model needs for a 3D website, in one file without internet. Built by scripts/build-scene3d.js
// into src/web3d/scene3d.js (three.js inside, MIT). Metres; y is up, the front of a thing looks along +z, x is its side.
import * as T from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

const fail = (text) => { throw new Error(`Scene3D: ${text}`); };
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), mix = (a, b, t) => a + (b - a) * t, ease = (t) => t * t * (3 - 2 * t);
const vec = (v, what) => { if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) fail(`${what} needs three numbers [x, y, z], got ${JSON.stringify(v)}`); return v; };
const dice = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const rad = Math.PI / 180;

// ---------- looks: light, sky and colours that belong together ----------
const LOOKS = {
  jungle: { sky: ['#5f8fb8', '#d9e4d6'], fog: ['#b9c9b4', 30, 120], sun: ['#fff0d0', 3.2, 42, 35], fill: ['#bcd4e6', '#4d5a35', 0.9], ground: '#5d6b38', road: '#6b5138', plant: '#4c7a2c', camo: ['#55632f', '#2f3a1f', '#7d7443', '#1d2117'], trees: 1, grass: 1, kind: 'tree', exposure: 1 },
  day: { sky: ['#3f7fc4', '#dfeaf2'], fog: ['#d3e0e8', 40, 160], sun: ['#fff6e4', 3.6, 50, 40], fill: ['#cfe2f5', '#6b6a55', 1], ground: '#75884a', road: '#8a7557', plant: '#5b8a35', camo: ['#55632f', '#2f3a1f', '#7d7443', '#1d2117'], trees: 1, grass: 1, kind: 'tree', exposure: 1 },
  evening: { sky: ['#3b4f7d', '#ffb56b'], fog: ['#e0a878', 28, 120], sun: ['#ffb066', 4, 14, 62], fill: ['#8c9cc8', '#6b4a33', 0.75], ground: '#6b6a38', road: '#7a5638', plant: '#56702b', camo: ['#55632f', '#2f3a1f', '#7d7443', '#1d2117'], trees: 1, grass: 1, kind: 'tree', exposure: 1 },
  desert: { sky: ['#4e8fc7', '#f2dfbd'], fog: ['#ead2a6', 40, 170], sun: ['#fff0cf', 4.2, 55, 30], fill: ['#dbe6ef', '#b58a55', 1], ground: '#cfa970', road: '#b98f5a', plant: '#8d8a4c', camo: ['#c2a06a', '#8f6f43', '#dcc595', '#6d5536'], trees: 0.05, grass: 0.06, kind: 'bush', exposure: 0.95 },
  snow: { sky: ['#8fa9c2', '#eef3f7'], fog: ['#e3eaf0', 24, 110], sun: ['#fff7ec', 2.6, 28, 40], fill: ['#dbe7f5', '#aebccb', 1.25], ground: '#eef2f6', road: '#b9bcc0', plant: '#7f948c', camo: ['#e6eaec', '#a9b2b8', '#c9d0d4', '#5d666c'], trees: 0.8, grass: 0.04, kind: 'pine', exposure: 0.92 },
  night: { sky: ['#050a18', '#1b2a46'], fog: ['#111c30', 22, 95], sun: ['#9db8ff', 0.55, 48, 300], fill: ['#31486f', '#11160f', 0.55], ground: '#3c4a30', road: '#4b3f34', plant: '#35552a', camo: ['#55632f', '#2f3a1f', '#7d7443', '#1d2117'], trees: 1, grass: 1, kind: 'tree', stars: 1, exposure: 1.15 },
  studio: { sky: ['#1b1d22', '#4a4e57'], fog: ['#3a3d45', 30, 90], sun: ['#ffffff', 3.2, 50, 35], fill: ['#cdd6e4', '#3a3a40', 1.1], ground: '#3b3e45', road: '#3b3e45', plant: '#4b5b45', camo: ['#55632f', '#2f3a1f', '#7d7443', '#1d2117'], trees: 0, grass: 0, kind: 'tree', exposure: 1 },
};

// ---------- pictures drawn by code ----------
const canvas = (w, h = w) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; };
/** Soft noise that repeats at its edges, 0 to 1. */
function noise(seed, cells) {
  const r = dice(seed), g = Array.from({ length: cells * cells }, r), at = (x, y) => g[((y % cells + cells) % cells) * cells + ((x % cells + cells) % cells)];
  return (u, v) => { const x = u * cells, y = v * cells, i = Math.floor(x), j = Math.floor(y), a = ease(x - i), b = ease(y - j); return mix(mix(at(i, j), at(i + 1, j), a), mix(at(i, j + 1), at(i + 1, j + 1), a), b); };
}
function paintPixels(size, at) { const [c, x] = canvas(size), d = x.createImageData(size, size); for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) { const [r, g, b, a = 255] = at(i / size, j / size), k = (j * size + i) * 4; d.data[k] = r; d.data[k + 1] = g; d.data[k + 2] = b; d.data[k + 3] = a; } x.putImageData(d, 0, 0); return c; }
function texture(c, colour = true) { const t = new T.CanvasTexture(c); t.wrapS = t.wrapT = T.RepeatWrapping; t.anisotropy = 8; if (colour) t.colorSpace = T.SRGBColorSpace; return t; }
const rgb = (hex) => { const c = new T.Color(hex); return [c.r, c.g, c.b].map((v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055))); };
const grey = (size, at) => texture(paintPixels(size, (u, v) => { const g = clamp(at(u, v)) * 255; return [g, g, g]; }), false);
let worn, grain;
/** Small scratches and dirt for every hard surface, and a fine grain for the soft ones: drawn once. */
function surfaces() {
  if (worn) return;
  const a = noise(1, 6), b = noise(2, 24), c = noise(3, 96);
  worn = grey(256, (u, v) => 0.5 + 0.5 * (0.5 * a(u, v) + 0.3 * b(u, v) + 0.2 * c(u, v))); grain = grey(256, (u, v) => 0.3 + 0.4 * b(u, v) + 0.35 * c(u, v));
}
function camoCanvas(colours) { const a = noise(11, 5), b = noise(12, 6), c = noise(13, 7), f = noise(14, 48), d = noise(15, 9), p = colours.map(rgb); return paintPixels(512, (u, v) => { const k = 0.05 * (f(u, v) - 0.5), n = c(u, v) + k > 0.66 ? p[3] : b(u, v) + k > 0.6 ? p[2] : a(u, v) + k > 0.52 ? p[1] : p[0], w = 0.86 + 0.2 * d(u, v); return n.map((x) => x * w); }); }

// ---------- materials ----------
const PLAIN = { steel: ['#8d939a', 0.95, 0.38], dark: ['#2b2e31', 0.7, 0.5], black: ['#121315', 0.2, 0.55], rubber: ['#191a1b', 0, 0.92], chrome: ['#e6e9ec', 1, 0.12], gold: ['#d9a441', 1, 0.28], copper: ['#b96f45', 1, 0.35], brass: ['#b99a4b', 1, 0.35], rust: ['#7c452a', 0.35, 0.85], leather: ['#5b3a26', 0, 0.62], cloth: ['#6a6a58', 0, 0.95], wood: ['#8a5f3a', 0, 0.7], plastic: ['#3c4046', 0, 0.45], white: ['#eceef0', 0.05, 0.4], glass: ['#a9c6d4', 0, 0.05] };
const made = new Map(); let camoTexture = null;
/** A material by name ('steel', 'camo', 'rubber', …) or by colour ('#c8102e' is painted metal). The same name is the same material. */
function material(name = 'steel') {
  if (name?.isMaterial) return name;
  if (made.has(name)) return made.get(name);
  surfaces(); let m;
  if (name === 'camo') { camoTexture ||= texture(camoCanvas(LOOKS.jungle.camo)); m = new T.MeshStandardMaterial({ map: camoTexture, roughness: 0.72, metalness: 0.25, roughnessMap: worn, bumpMap: worn, bumpScale: 0.6 }); } else if (name === 'glass') m = new T.MeshPhysicalMaterial({ color: PLAIN.glass[0], roughness: 0.05, metalness: 0, transparent: true, opacity: 0.35, clearcoat: 1 });
  else if (PLAIN[name]) { const [c, metal, rough] = PLAIN[name], soft = metal < 0.1; m = new T.MeshStandardMaterial({ color: c, metalness: metal, roughness: Math.min(1, rough * 1.35), roughnessMap: soft ? grain : worn, bumpMap: soft ? grain : worn, bumpScale: soft ? 0.8 : 0.3 }); } else if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(name)) m = new T.MeshPhysicalMaterial({ color: name, metalness: 0.15, roughness: 0.5, roughnessMap: worn, clearcoat: 0.5, clearcoatRoughness: 0.3 });
  else fail(`no material "${name}". There are: camo, ${Object.keys(PLAIN).join(', ')}, or a colour such as "#c8102e"`);
  m.name = name; made.set(name, m); return m;
}

// ---------- shapes ----------
const flatten = (g) => (g.index ? g.toNonIndexed() : g);
/** Every side gets its picture in metres, so a pattern has one size on all parts. */
function metres(g, size = 2) {
  if (g.index) g = g.toNonIndexed(); const p = g.attributes.position, n = g.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i += 3) { let x = 0, y = 0, z = 0; for (let k = 0; k < 3; k++) { x += Math.abs(n.getX(i + k)); y += Math.abs(n.getY(i + k)); z += Math.abs(n.getZ(i + k)); } for (let k = i; k < i + 3; k++) { const [a, b] = y >= x && y >= z ? [p.getX(k), p.getZ(k)] : x >= z ? [p.getZ(k), p.getY(k)] : [p.getX(k), p.getY(k)]; uv[k * 2] = a / size; uv[k * 2 + 1] = b / size; } }
  g.setAttribute('uv', new T.BufferAttribute(uv, 2)); return g;
}
const solid = (g, mat) => { const m = new T.Mesh(metres(g), material(mat)); m.castShadow = m.receiveShadow = true; return m; };
const turnTo = (g, axis) => { if (axis === 'x') g.rotateZ(-Math.PI / 2); else if (axis === 'z') g.rotateX(Math.PI / 2); else if (axis !== 'y') fail(`axis is 'x', 'y' or 'z', got "${axis}"`); return g; };

/** A block with soft edges. size = [wide x, high y, long z]. */
const box = (size, mat, { bevel = 0.04 } = {}) => { const [x, y, z] = vec(size, 'box size'); return solid(new RoundedBoxGeometry(x, y, z, 2, Math.min(bevel, Math.min(x, y, z) * 0.45)), mat); };
/** A body cut from its side view: points [z, y] around the outline, width along x. For hulls, turrets, car bodies, wings. */
function plate(points, width, mat, { bevel = 0.04 } = {}) {
  if (!Array.isArray(points) || points.length < 3) fail('plate needs at least 3 points [z, y] of its side view');
  const s = new T.Shape(points.map(([z, y]) => new T.Vector2(z, y))), b = Math.min(bevel, width * 0.3), g = new T.ExtrudeGeometry(s, { depth: width - 2 * b, bevelEnabled: b > 0, bevelSize: b, bevelThickness: b, bevelOffset: -b, bevelSegments: 2 });
  g.translate(0, 0, -(width - 2 * b) / 2); g.rotateY(-Math.PI / 2); return solid(g, mat);
}
/** A round bar or, with hole, a pipe. end = the radius at the far end. */
function tube(radius, length, mat, { end = radius, hole = 0, axis = 'z' } = {}) {
  const e = Math.min(radius, end || radius, length / 2) * 0.08, h = length / 2, p = hole ? [[hole, -h], [radius - e, -h], [radius, -h + e], [end, h - e], [end - e, h], [Math.min(hole, end * 0.95), h], [hole, -h]] : [[0, -h], [radius - e, -h], [radius, -h + e], [end, h - e], [Math.max(0, end - e), h], [0, h]];
  return solid(turnTo(round(p), axis), mat);
}
/** Straight edges stay sharp: every ring of the outline has its own normals. */
function round(points, around = 40) { const parts = []; for (let i = 1; i < points.length; i++) { const [a, b] = [points[i - 1], points[i]]; if (a[0] < 1e-6 && b[0] < 1e-6) continue; parts.push(flatten(new T.LatheGeometry([new T.Vector2(a[0], a[1]), new T.Vector2(b[0], b[1])], around))); } return mergeGeometries(parts); }
/** A round body from its outline: points [radius, height] from below to above. For bottles, rockets, lamps, vases. */
const lathe = (points, mat, { axis = 'y' } = {}) => { if (!Array.isArray(points) || points.length < 2) fail('lathe needs points [radius, height]'); const c = new T.SplineCurve(points.map(([r, y]) => new T.Vector2(Math.max(r, 0), y))); return solid(turnTo(new T.LatheGeometry(c.getPoints(points.length * 8).map((q) => new T.Vector2(Math.max(q.x, 0), q.y)), 48), axis), mat); };
const ball = (radius, mat, { stretch = [1, 1, 1] } = {}) => { const g = new T.SphereGeometry(radius, 40, 24); g.scale(...vec(stretch, 'stretch')); return solid(g, mat); };
/** A bent bar or cable through points. */
const bar = (points, radius, mat) => { if (!Array.isArray(points) || points.length < 2) fail('bar needs at least 2 points [x, y, z]'); const v = points.map((p) => new T.Vector3(...vec(p, 'bar point'))); return solid(new T.TubeGeometry(v.length === 2 ? new T.LineCurve3(v[0], v[1]) : new T.CatmullRomCurve3(v), Math.max(1, v.length * 8), radius, 12), mat); };
/** A wheel with tyre, rim and bolts; it stands on the ground at [x, radius, z]. */
function wheel(radius, width, { tyre = 'rubber', rim = 'steel', bolts = 6 } = {}) {
  const g = new T.Group(); g.add(tube(radius, width, tyre, { hole: radius * 0.62, axis: 'x' }), tube(radius * 0.63, width * 0.7, rim, { axis: 'x' }), tube(radius * 0.22, width * 1.06, rim, { axis: 'x' }));
  for (let i = 0; i < bolts; i++) { const a = i / bolts * 2 * Math.PI; g.add(put(tube(radius * 0.05, width * 0.8, 'dark', { axis: 'x' }), [0, Math.cos(a) * radius * 0.4, Math.sin(a) * radius * 0.4])); }
  return g;
}
/** A crawler track with its wheels: length along z, height, width; it stands on y = 0, its middle at z = 0. */
function track(length, height, width, { wheels = 6, paint = 'camo' } = {}) {
  const g = new T.Group(), r = height / 2, flat = length - height, round_ = flat * 2 + Math.PI * height, n = Math.max(24, Math.round(round_ / 0.16)), link = new T.InstancedMesh(metres(mergeGeometries([flatten(new RoundedBoxGeometry(width, 0.05, round_ / n * 0.86, 1, 0.012)), new T.BoxGeometry(width * 0.9, 0.05, round_ / n * 0.25).translate(0, 0.04, 0).toNonIndexed()])), material('dark'), n), o = new T.Object3D();
  for (let i = 0; i < n; i++) { let s = i / n * round_; if (s < flat) { o.position.set(0, height, s - flat / 2); o.rotation.set(0, 0, 0); } else if ((s -= flat) < Math.PI * r) { const a = s / r; o.position.set(0, r + Math.cos(a) * r, flat / 2 + Math.sin(a) * r); o.rotation.set(a, 0, 0); } else if ((s -= Math.PI * r) < flat) { o.position.set(0, 0, flat / 2 - s); o.rotation.set(Math.PI, 0, 0); } else { const a = Math.PI + (s - flat) / r; o.position.set(0, r + Math.cos(a) * r, -flat / 2 + Math.sin(a) * r); o.rotation.set(a, 0, 0); } o.updateMatrix(); link.setMatrixAt(i, o.matrix); }
  link.castShadow = link.receiveShadow = true; link.computeBoundingSphere(); g.add(link); const w = Math.min(r * 0.8, flat / wheels * 0.48);
  for (let i = 0; i < wheels; i++) g.add(put(wheel(w, width * 0.8, { rim: paint }), [0, w + 0.05, -flat / 2 + flat * (wheels === 1 ? 0.5 : i / (wheels - 1))]));
  g.add(put(wheel(r * 0.72, width * 0.7, { tyre: paint, rim: 'dark' }), [0, r, flat / 2]), put(wheel(r * 0.72, width * 0.7, { tyre: paint, rim: 'dark' }), [0, r, -flat / 2])); return g;
}
/** Painted words or a number on a side. facing = the side it is read from. */
function text(words, height, colour = '#ffffff', { facing = '+z', font = '800 200px "Arial Narrow", Arial, sans-serif' } = {}) {
  const [c, x] = canvas(8); x.font = font; const w = Math.ceil(x.measureText(words).width) + 20; c.width = w; c.height = 240; x.font = font; x.fillStyle = colour; x.textBaseline = 'middle'; x.fillText(words, 10, 125);
  const m = new T.Mesh(new T.PlaneGeometry(height * w / 240, height), new T.MeshStandardMaterial({ map: texture(c), transparent: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2 })); const turn = { '+z': 0, '-z': Math.PI, '+x': Math.PI / 2, '-x': -Math.PI / 2 }[facing]; if (turn === undefined) fail("facing is '+x', '-x', '+z' or '-z'"); m.rotation.y = turn; m.receiveShadow = true; return m;
}
/** Something that shines when the lights are on. beam = a cone of light towards +z with this reach in metres. */
function lamp(radius, colour = '#ffe2a8', { beam = 0, glow = 1, size } = {}) {
  const g = new T.Group(), m = new T.MeshStandardMaterial({ color: '#d8d8d0', emissive: colour, emissiveIntensity: 0, roughness: 0.25 }), face = new T.Mesh(size ? new T.BoxGeometry(...vec(size, 'lamp size')) : new T.SphereGeometry(radius, 20, 12).scale(1, 1, 0.45), m); g.add(face); g.userData.lamp = { face: m, glow };
  if (beam) { const s = new T.SpotLight(colour, 0, beam * 1.6, 0.42, 0.6, 1.4); s.position.z = radius; s.target.position.set(0, -beam * 0.07, beam); g.add(s, s.target); const cone = new T.Mesh(new T.ConeGeometry(beam * 0.16, beam * 0.5, 32, 1, true).translate(0, -beam * 0.25, 0).rotateX(-Math.PI / 2), new T.ShaderMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide, uniforms: { c: { value: new T.Color(colour) }, p: { value: 0 } }, vertexShader: 'varying float d; varying vec3 n, v; void main(){ d = uv.y; vec4 q = modelViewMatrix * vec4(position, 1.); n = normalMatrix * normal; v = -q.xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: 'uniform vec3 c; uniform float p; varying float d; varying vec3 n, v; void main(){ float k = abs(dot(normalize(n), normalize(v))); gl_FragColor = vec4(c, p * .2 * d * d * k * k); }' })); g.add(cone); Object.assign(g.userData.lamp, { spot: s, cone: cone.material, reach: beam }); cone.userData.air = true; }
  return g;
}
/** Puts a shape at a place, turned by degrees. */
const put = (shape, at, turn) => { if (!shape?.isObject3D) fail('put needs a shape first: put(box(...), [x, y, z], [turn in degrees])'); shape.position.set(...vec(at, 'the place')); if (turn) shape.rotation.set(...vec(turn, 'the turn').map((d) => d * rad)); return shape; };
/** Several shapes as one. */
const group = (...shapes) => { const g = new T.Group(); for (const s of shapes.flat()) { if (!s?.isObject3D) fail('group takes shapes only'); g.add(s); } return g; };
/** The shape and its copy on the other side of x = 0. make is called with side = 1 and -1. */
const both = (make) => { if (typeof make !== 'function') fail('both needs a function: both((side) => put(wheel(.4, .2), [side * 1.2, .4, 1]))'); return group(make(1), make(-1)); };
/** n copies in a row, each moved by step. */
const row = (n, step, make) => group(Array.from({ length: n }, (_, i) => { const s = group(make(i)); s.position.set(...vec(step, 'step').map((v) => v * i)); return s; }));

// ---------- plants and ground ----------
const sway = (m, much) => { m.onBeforeCompile = (s) => { s.uniforms.uWind = wind; s.vertexShader = 'uniform float uWind;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n{ vec3 b = vec3(instanceMatrix[3]); float h = max(position.y, 0.); transformed.x += sin(uWind * 1.7 + b.x * .6 + b.z * .5 + position.x) * h * ${much}; transformed.z += cos(uWind * 1.3 + b.x * .5) * h * ${much} * .6; }`); }; return m; };
const wind = { value: 0 };
function leafTexture(pine) {
  const [c, x] = canvas(256), r = dice(pine ? 7 : 5); x.clearRect(0, 0, 256, 256);
  for (let i = 0; i < (pine ? 420 : 130); i++) { const a = r() * 7, d = Math.sqrt(r()) * 105, px = 128 + Math.cos(a) * d, py = 128 + Math.sin(a) * d, g = 130 + r() * 125; x.save(); x.translate(px, py); x.rotate(pine ? 1.1 + r() * 0.9 : r() * 7); x.fillStyle = `rgb(${g * 0.95 | 0},${g | 0},${g * 0.85 | 0})`; x.beginPath(); x.ellipse(0, 0, pine ? 20 : 17, pine ? 2.2 : 7.5, 0, 0, 7); x.fill(); x.restore(); }
  return texture(c);
}
/** Cards of leaves around a few middles, lit as round crowns. */
function leaves(middles, cards, size, seed) {
  const r = dice(seed), parts = [], n = new T.Vector3(), q = new T.Quaternion(), e = new T.Euler();
  for (const [x, y, z, rx, ry] of middles) for (let i = 0; i < cards; i++) { const a = r() * 6.283, u = r() * 2 - 1, w = Math.sqrt(1 - u * u), d = 0.62 + r() * 0.38, g = new T.PlaneGeometry(size, size); e.set(r() * 6, r() * 6, r() * 6); g.applyQuaternion(q.setFromEuler(e)); n.set(Math.cos(a) * w, u, Math.sin(a) * w); g.translate(x + n.x * rx * d, y + n.y * ry * d, z + n.z * rx * d); n.y += 0.35; n.normalize(); for (let k = 0; k < 4; k++) g.attributes.normal.setXYZ(k, n.x, n.y, n.z); parts.push(g); }
  return mergeGeometries(parts);
}
const trunk = (h, r0, r1) => new T.CylinderGeometry(r1, r0, h, 8).translate(0, h / 2, 0);
function plants(kind) {
  if (kind === 'pine') return [leaves([[0, 2.2, 0, 1.7, 0.6], [0, 3.4, 0, 1.35, 0.6], [0, 4.6, 0, 1, 0.6], [0, 5.7, 0, 0.6, 0.6], [0, 6.5, 0, 0.25, 0.4]], 15, 1.15, 3), trunk(6, 0.2, 0.05)];
  if (kind === 'bush') return [leaves([[0, 0.5, 0, 0.7, 0.45]], 26, 0.7, 4), trunk(0.4, 0.05, 0.03)];
  return [leaves([[0, 4.6, 0, 1.7, 1.25], [1.1, 3.9, 0.4, 1.15, 0.85], [-1, 4.1, -0.5, 1.2, 0.9], [0.1, 5.5, -0.3, 1.1, 0.8]], 24, 1.25, 2), trunk(4.4, 0.24, 0.11)];
}
function blades() { const g = [], r = dice(9); for (let i = 0; i < 9; i++) { const b = new T.PlaneGeometry(0.035 + r() * 0.02, 0.3 + r() * 0.3, 1, 2), h = b.parameters.height; b.translate(0, h / 2, 0); const p = b.attributes.position, lean = 0.1 + r() * 0.2; for (let k = 0; k < p.count; k++) { const t = p.getY(k) / h; p.setX(k, p.getX(k) * (1 - 0.9 * t)); p.setZ(k, t * t * lean); b.attributes.normal.setXYZ(k, 0, 1, 0.2); } b.rotateY(r() * 6.3); b.translate((r() - 0.5) * 0.5, 0, (r() - 0.5) * 0.5); g.push(b); } return mergeGeometries(g); }

// ---------- the scene ----------
/**
 * The scene behind a page. where = the element (or its selector) the canvas goes into: it fills the window and stays while the page scrolls.
 * look = a name of LOOKS; trees, grass = how many; road = width in metres of a dirt road under the thing (0 = none); clear = metres around the middle without plants.
 */
function create(where, { look = 'day', trees = 260, grass = 14000, rocks = 40, road = 0, clear = 5, turn = true, shadows = true } = {}) {
  const host = typeof where === 'string' ? document.querySelector(where) : where; if (!host) fail(`there is no element "${where}" on the page. Load the script after it, or with defer`);
  if (!LOOKS[look]) fail(`no look "${look}". There are: ${Object.keys(LOOKS).join(', ')}`);
  const small = () => innerWidth < 760, phone = small() || matchMedia('(pointer: coarse)').matches, still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Without a graphics card the processor draws: 1 to 3 seconds a picture, and the page stood still. Then it is drawn
  // small and plain, and only when something changed.
  const weak = (() => { const g = document.createElement('canvas').getContext('webgl2'), i = g?.getExtension('WEBGL_debug_renderer_info'), name = i ? String(g.getParameter(i.UNMASKED_RENDERER_WEBGL)) : ''; g?.getExtension('WEBGL_lose_context')?.loseContext(); return /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name); })();
  if (weak) shadows = false;
  const gl = new T.WebGLRenderer({ antialias: !phone && !weak, powerPreference: 'high-performance' }); gl.shadowMap.enabled = shadows; gl.shadowMap.type = T.PCFShadowMap; gl.toneMapping = T.ACESFilmicToneMapping; gl.domElement.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:pan-y'; gl.domElement.setAttribute('aria-hidden', 'true'); host.prepend(gl.domElement);
  const scene = new T.Scene(), cam = new T.PerspectiveCamera(38, 1, 0.1, 400), root = new T.Group(), parts = new Map(), steps = [], lamps = []; scene.add(root); scene.fog = new T.Fog('#fff', 30, 120);
  const sun = new T.DirectionalLight('#fff', 3), fill = new T.HemisphereLight('#fff', '#555', 1); sun.castShadow = true; sun.shadow.mapSize.setScalar(phone ? 1024 : 2048); Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 1, far: 90 }); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03; sun.shadow.radius = 4; scene.add(sun, sun.target, fill);
  const sky = new T.Mesh(new T.SphereGeometry(300, 32, 20), new T.ShaderMaterial({ side: T.BackSide, depthWrite: false, fog: false, uniforms: { a: { value: new T.Color() }, b: { value: new T.Color() }, s: { value: new T.Vector3(0, 1, 0) }, g: { value: new T.Color() }, low: { value: new T.Color() }, under: { value: 0 }, stars: { value: 0 } }, vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: `uniform vec3 a, b, s, g, low; uniform float stars, under; varying vec3 d;
    float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
    void main(){ vec3 n = normalize(d); vec3 c = mix(b, a, pow(clamp(n.y * 1.25, 0., 1.), .55)); float k = max(dot(n, s), 0.); c += g * (pow(k, 350.) * 1.6 + pow(k, 9.) * .16);
      vec3 q = n * 150.; vec3 f = fract(q) - .5; float r = h(floor(q)); c += stars * step(.988, r) * smoothstep(.28, .0, length(f)) * smoothstep(0., .25, n.y) * (.4 + 5. * (r - .988) * 20.);
      c = mix(c, low, under * smoothstep(.03, -.06, n.y)); // things mirror the ground from below, not the sky
      gl_FragColor = vec4(c, 1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }` })); scene.add(sky);
  const bump = noise(21, 40), hill = (x, z) => { const d = Math.hypot(x, z), away = clamp((d - clear) / 14), lane = road ? clamp((Math.abs(x) - road / 2 - 0.3) / 3) : 1; return (bump(x / 260 + 0.5, z / 260 + 0.5) - 0.45) * 2.6 * away * lane; };
  // ground: one surface with its own picture, and the road drawn into it
  const gGeo = new T.PlaneGeometry(260, 260, 200, 200).rotateX(-Math.PI / 2); { const p = gGeo.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, hill(p.getX(i), p.getZ(i))); gGeo.computeVertexNormals(); const uv = gGeo.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 5, p.getZ(i) / 5); }
  const n1 = noise(31, 8), n2 = noise(32, 32), n3 = noise(33, 128), soil = (u, v) => 0.45 * n1(u, v) + 0.33 * n2(u, v) + 0.3 * n3(u, v), ground = new T.Mesh(gGeo, new T.MeshStandardMaterial({ map: texture(paintPixels(512, (u, v) => { const k = 130 + 125 * soil(u, v); return [k, k, k]; })), roughness: 1, bumpMap: grey(512, soil), bumpScale: 2 })); ground.receiveShadow = true; scene.add(ground);
  let lane = null;
  if (road) {
    const rGeo = new T.PlaneGeometry(road * 1.5, 240, 12, 200).rotateX(-Math.PI / 2), p = rGeo.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, hill(p.getX(i), p.getZ(i)) + 0.015); rGeo.computeVertexNormals(); { const uv = rGeo.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / (road * 1.5) + 0.5, p.getZ(i) / (road * 1.5)); }
    const rut = (u) => Math.max(0, 1 - Math.abs(Math.abs(u - 0.5) - 0.19) / 0.075), deep = (u, v) => 0.75 * soil(u, v) + 0.35 - 0.35 * rut(u) * (0.6 + 0.4 * Math.sign(Math.sin(v * 2 * Math.PI * 24))), edge = noise(34, 12);
    lane = new T.Mesh(rGeo, new T.MeshStandardMaterial({ map: texture(paintPixels(512, (u, v) => { const k = 255 * clamp(0.35 + 0.65 * deep(u, v)); return [k, k, k, 255 * clamp((0.5 - Math.abs(u - 0.5) - 0.1 * edge(u, v)) * 14)]; })), roughnessMap: grey(256, (u, v) => 0.95 - 0.5 * rut(u) * n1(u, v)), bumpMap: grey(512, deep), bumpScale: 6, transparent: true, polygonOffset: true, polygonOffsetFactor: -1 })); lane.receiveShadow = true; scene.add(lane);
  }
  // plants: one drawing call for each kind, however many there are
  const share = weak ? 0.12 : phone ? 0.35 : 1, kinds = {}, o = new T.Object3D(), bark = new T.MeshStandardMaterial({ color: '#4d4238', roughness: 1 }), leafMat = {};
  const spread = (n, near, far, seed, each) => { const r = dice(seed); let k = 0; for (let i = 0; i < n * 6 && k < n; i++) { const a = r() * 6.283, d = near + (far - near) * r() ** 0.75, x = Math.cos(a) * d, z = Math.sin(a) * d; if (road && Math.abs(x) < road / 2 + each.gap) continue; o.position.set(x, hill(x, z), z); o.rotation.set(0, r() * 6.283, 0); o.scale.setScalar(each.min + (each.max - each.min) * r()); o.updateMatrix(); each.put(k++, o.matrix, r); } return k; };
  const many = (geo, mat, n) => { const m = new T.InstancedMesh(geo, mat, n); m.userData.all = n; m.userData.air = true; m.frustumCulled = false; scene.add(m); return m; };
  for (const kind of trees ? ['tree', 'pine', 'bush'] : []) {
    const n = Math.round(trees * share), [crown, stem] = plants(kind), mat = sway(new T.MeshStandardMaterial({ map: leafTexture(kind === 'pine'), alphaTest: 0.45, side: T.DoubleSide, roughness: 0.9 }), 0.012), a = many(crown, mat, n), b = many(stem, bark, n); leafMat[kind] = mat; a.castShadow = b.castShadow = true; a.userData.tree = b.userData.tree = true; a.receiveShadow = true; const c = new T.Color();
    spread(n, clear + 5, 95, 40, { gap: 2.6, min: kind === 'bush' ? 0.7 : 0.75, max: kind === 'bush' ? 1.6 : 1.5, put: (i, m, r) => { a.setMatrixAt(i, m); b.setMatrixAt(i, m); a.setColorAt(i, c.setHSL(0, 0, 0.62 + 0.38 * r())); } }); kinds[kind] = [a, b];
  }
  const lawn = grass ? many(blades(), sway(new T.MeshStandardMaterial({ side: T.DoubleSide, roughness: 0.9 }), 0.16), Math.round(grass * share)) : null;
  if (lawn) { lawn.receiveShadow = true; const c = new T.Color(); spread(lawn.count, 1.5, 38, 50, { gap: 0.15, min: 0.6, max: 1.5, put: (i, m, r) => { lawn.setMatrixAt(i, m); lawn.setColorAt(i, c.setHSL(0, 0, 0.6 + 0.4 * r())); } }); }
  if (rocks) { const g = new T.IcosahedronGeometry(0.35, 3), p = g.attributes.position, f = noise(60, 7); for (let i = 0; i < p.count; i++) { const k = 0.7 + 0.6 * f(p.getX(i) + p.getY(i) * 0.7 + 2, p.getZ(i) + p.getY(i) * 0.4 + 2); p.setXYZ(i, p.getX(i) * k * 1.3, p.getY(i) * k * 0.7, p.getZ(i) * k); } g.computeVertexNormals(); surfaces(); const m = many(metres(g, 1), new T.MeshStandardMaterial({ color: '#85827a', roughness: 1, bumpMap: worn, bumpScale: 2 }), Math.round(rocks * share)); m.castShadow = m.receiveShadow = true; spread(m.count, clear, 50, 70, { gap: 0.4, min: 0.4, max: 1.8, put: (i, x) => m.setMatrixAt(i, x) }); }

  // ---------- light ----------
  const now = {}, colour = (a, b, t) => new T.Color(a).lerp(new T.Color(b), t); let wanted = look, from = null, since = 0, lit = 0, litTo = 0, blur = 0, env = null; const pm = new T.PMREMGenerator(gl), skyOnly = new T.Scene();
  const state = (n) => { const l = LOOKS[n]; return { a: new T.Color(l.sky[0]), b: new T.Color(l.sky[1]), fog: new T.Color(l.fog[0]), near: l.fog[1], far: l.fog[2], sun: new T.Color(l.sun[0]), power: l.sun[1], high: l.sun[2], side: l.sun[3], up: new T.Color(l.fill[0]), down: new T.Color(l.fill[1]), fill: l.fill[2], ground: new T.Color(l.ground), road: new T.Color(l.road), plant: new T.Color(l.plant), trees: l.trees, grass: l.grass, stars: l.stars || 0, exposure: l.exposure }; };
  function show(s) {
    Object.assign(now, s); const d = new T.Vector3().setFromSphericalCoords(1, (90 - s.high) * rad, s.side * rad); sun.position.copy(d).multiplyScalar(45); sun.color.copy(s.sun); sun.intensity = s.power; fill.color.copy(s.up); fill.groundColor.copy(s.down); fill.intensity = s.fill * (weak ? 1.9 : 0.7); scene.fog.color.copy(s.fog); scene.fog.near = s.near; scene.fog.far = s.far; gl.toneMappingExposure = s.exposure;
    const u = sky.material.uniforms; u.a.value.copy(s.a); u.b.value.copy(s.b); u.s.value.copy(d); u.g.value.copy(s.sun).multiplyScalar(Math.min(1, s.power / 3)); u.stars.value = s.stars; ground.material.color.copy(s.ground).multiplyScalar(1.25); if (lane) lane.material.color.copy(s.road).multiplyScalar(1.4); for (const m of Object.values(leafMat)) m.color.copy(s.plant).multiplyScalar(1.5); if (lawn) { lawn.material.color.copy(s.plant).multiplyScalar(1.35); lawn.count = Math.round(lawn.userData.all * clamp(s.grass)); }
  }
  function settle() { // what cannot be blended: kind of tree, painted pattern, reflections
    const l = LOOKS[wanted]; for (const [k, pair] of Object.entries(kinds)) for (const m of pair) { m.visible = k === l.kind && l.trees > 0; m.count = Math.round(m.userData.all * l.trees); }
    if (camoTexture) { camoTexture.image = camoCanvas(l.camo); camoTexture.needsUpdate = true; }
    if (weak) return; // mirrors cost seconds there; the sky light does instead (show)
    const old = sky.parent, su = sky.material.uniforms; su.low.value.set(l.ground).multiplyScalar(0.55); su.under.value = 1; skyOnly.add(sky); env?.dispose(); env = pm.fromScene(skyOnly, 0.02, 0.1, 500); old.add(sky); su.under.value = 0; scene.environment = env.texture; scene.environmentIntensity = 0.75;
  }
  function setLook(name, quick) { if (!LOOKS[name]) fail(`no look "${name}". There are: ${Object.keys(LOOKS).join(', ')}`); if (name === wanted && from === null && !quick) return; from = quick || still ? null : { ...now }; wanted = name; since = performance.now(); if (!from) show(state(name)); settle(); api.look = name; }
  const setLights = (on, quick) => { litTo = on ? 1 : 0; if (quick || still) lit = litTo; };

  // ---------- parts and story ----------
  function add(name, shape, at = [0, 0, 0], turnBy) {
    if (typeof name !== 'string' || !name) fail("add needs a name first: scene.add('engine', shape, [x, y, z])"); if (!shape?.isObject3D) fail(`add('${name}', ...) needs a shape made with box, plate, tube, …`); if (parts.has(name)) fail(`there is already a part "${name}"`);
    const g = new T.Group(); g.add(put(shape, at, turnBy)); g.name = name; root.add(g); parts.set(name, g); shape.traverse((x) => { if (x.userData.lamp) lamps.push(x.userData.lamp); });
    const b = bounds(g), c = b.getCenter(new T.Vector3()); g.userData.middle = c; return api;
  }
  const bounds = (g) => { const b = new T.Box3(), one = new T.Box3(); g.updateWorldMatrix(true, true); g.traverse((m) => { if (!m.isMesh || m.userData.air) return; if (m.isInstancedMesh) { m.computeBoundingBox(); one.copy(m.boundingBox); } else { m.geometry.boundingBox || m.geometry.computeBoundingBox(); one.copy(m.geometry.boundingBox); } b.union(one.applyMatrix4(m.matrixWorld)); }); return b; };
  const known = (name, where_) => parts.get(name) || fail(`${where_} names the part "${name}", which was never added. Parts: ${[...parts.keys()].join(', ') || 'none yet: add them before the story'}`);
  /**
   * What happens while the page scrolls, one entry for each section:
   * { at: '#id', camera: [x,y,z], aim: [x,y,z], look, bring: ['seat'], open: { side: { move: [x,y,z], turn: [x,y,z] } }, seeThrough: ['hull'], lights: true, blur: 0..1, text: 'left' | 'right' }
   * What is not named stays as it was; seeThrough and blur count for their own section only. Parts in bring fly in there and are not seen before.
   */
  function story(list) {
    if (!Array.isArray(list) || !list.length) fail('story needs a list with one entry for each section'); steps.length = 0; let s = { camera: [7, 3, 9], aim: [0, 1, 0], look, lights: false, blur: 0, text: 'center', open: {} }; const first = new Map();
    list.forEach((e, i) => (e.bring || []).forEach((n) => { known(n, `story entry ${i + 1}`); first.has(n) || first.set(n, i); }));
    list.forEach((e, i) => {
      const allowed = ['at', 'camera', 'aim', 'look', 'bring', 'open', 'seeThrough', 'lights', 'blur', 'text'], odd = Object.keys(e).find((k) => !allowed.includes(k)); if (odd) fail(`story entry ${i + 1} has "${odd}". It takes: ${allowed.join(', ')}`);
      const el = e.at && document.querySelector(e.at); if (!el) fail(`story entry ${i + 1}: no element "${e.at}" on the page`); if (e.look && !LOOKS[e.look]) fail(`no look "${e.look}". There are: ${Object.keys(LOOKS).join(', ')}`);
      if (e.camera) vec(e.camera, 'camera'); if (e.aim) vec(e.aim, 'aim'); const open = { ...s.open }; for (const [n, v] of Object.entries(e.open || {})) { known(n, `story entry ${i + 1}`); open[n] = { move: vec(v?.move || [0, 0, 0], `open ${n} move`), turn: vec(v?.turn || [0, 0, 0], `open ${n} turn`) }; }
      for (const n of e.seeThrough || []) glassy(known(n, `story entry ${i + 1}`));
      s = { ...s, blur: 0, seeThrough: [], ...Object.fromEntries(Object.entries(e).filter(([k, v]) => v !== undefined && k !== 'bring' && k !== 'open')), open, el, here: [...parts.keys()].filter((n) => !first.has(n) || first.get(n) <= i), bring: e.bring || [] }; steps.push(s);
    }); setLook(steps[0].look, true); clearSight(); place(true);
    if (!phone && !weak && steps.some((x) => x.blur || x.lights)) { const b = blur, l = lit; passes(); blur = 0.5; lit = 0.5; draw(); blur = b; lit = l; } // made now: in the middle of scrolling it would stand still
    return api;
  }
  /** A part that is seen through somewhere gets materials of its own. */
  function glassy(g) { if (g.userData.own) return; const own = new Map(); g.traverse((m) => { if (!m.isMesh || m.userData.air) return; const was = m.material; if (!own.has(was)) { const c = was.clone(); c.transparent = true; c.userData.solid = was.opacity; own.set(was, c); } m.material = own.get(was); }); g.userData.own = [...own.values()]; }
  let spin = 0, spinTo = 0, drag = null, at = 0, atTo = 0, held = null;
  const position = () => { const mid = innerHeight / 2, c = steps.map((s) => { const r = s.el.getBoundingClientRect(); return r.top + r.height / 2; }); if (mid <= c[0]) return 0; for (let i = 1; i < c.length; i++) if (mid < c[i]) return i - 1 + (mid - c[i - 1]) / Math.max(1, c[i] - c[i - 1]); return c.length - 1; };
  const A = new T.Vector3(), B = new T.Vector3(), aim = new T.Vector3(), P = new T.Spherical(), Q = new T.Spherical();
  /** Puts the camera where it stands between two steps. */
  function sight(a, b, t) {
    // round the thing, never through it: direction and distance from the aim change, not the place
    P.setFromVector3(A.set(...a.camera).sub(B.set(...a.aim))); Q.setFromVector3(A.set(...b.camera).sub(B.set(...b.aim))); aim.set(...a.aim).lerp(B.set(...b.aim), t);
    const round_ = ((Q.theta - P.theta + Math.PI * 3) % (Math.PI * 2)) - Math.PI; A.setFromSphericalCoords(mix(P.radius, Q.radius, t), mix(P.phi, Q.phi, t), P.theta + round_ * t).add(aim); const wide = cam.aspect, far = clamp(1.35 / wide, 1, 2.1); cam.position.copy(aim).addScaledVector(A.sub(aim), far); cam.position.y = Math.max(cam.position.y, hill(cam.position.x, cam.position.z) + 0.25); cam.lookAt(aim);
  }
  /** No tree stands between the camera and the thing, whatever the shape of the screen: on a phone the camera is farther back. */
  function clearSight() {
    const way = []; for (let i = 0; i < steps.length; i++) for (const t of i + 1 < steps.length ? [0, 0.25, 0.5, 0.75] : [0]) { sight(steps[i], steps[i + 1] || steps[i], t); way.push([cam.position.x, cam.position.z, aim.x, aim.z]); }
    const m = new T.Matrix4(), v = new T.Vector3(), none = new T.Matrix4().makeScale(0, 0, 0);
    for (const pair of Object.values(kinds)) { const home = pair[0].userData.home ||= pair[0].instanceMatrix.array.slice(); for (let i = 0; i < pair[0].userData.all; i++) { m.fromArray(home, i * 16); v.setFromMatrixPosition(m); const wide = 2.2 * m.getMaxScaleOnAxis() + 0.6, shut = way.some(([x, z, ax, az]) => { const dx = ax - x, dz = az - z, k = clamp(((v.x - x) * dx + (v.z - z) * dz) / (dx * dx + dz * dz || 1)); return Math.hypot(v.x - x - dx * k, v.z - z - dz * k) < wide; }); for (const one of pair) one.setMatrixAt(i, shut ? none : m); } for (const one of pair) one.instanceMatrix.needsUpdate = true; }
  }
  function place(quick) {
    if (!steps.length) return; atTo = held ?? position(); at = quick || still ? atTo : mix(at, atTo, 0.14); if (Math.abs(at - atTo) < 0.0005) at = atTo; const i = Math.min(Math.floor(at), steps.length - 1), a = steps[i], b = steps[Math.min(i + 1, steps.length - 1)], f = at - i, t = ease(clamp((f - 0.18) / 0.64));
    sight(a, b, t);
    const shift = (s) => s.text === 'left' ? -1 : s.text === 'right' ? 1 : 0, k = mix(shift(a), shift(b), t), W = innerWidth, H = innerHeight; if (small()) cam.setViewOffset(W, H, 0, H * 0.14 * Math.max(Math.abs(shift(a)) * (1 - t), Math.abs(shift(b)) * t), W, H); else cam.setViewOffset(W, H, W * 0.16 * k, 0, W, H);
    blur = mix(a.blur, b.blur, t); const s = t < 0.5 ? a : b; if (s.look !== wanted && !api.chosen) setLook(s.look); setLights(s.lights, quick);
    for (const [n, g] of parts) { // where each part is between the two steps
      const p = a.open[n], q = b.open[n], h0 = a.here.includes(n), h1 = b.here.includes(n), order = Math.max(0, b.bring.indexOf(n)), late = b.bring.length > 1 ? order / b.bring.length * 0.45 : 0, come = h0 ? 1 : h1 ? ease(clamp((f - 0.12 - late) / 0.42)) : 0, m = g.userData.middle;
      g.position.set(0, 0, 0); g.rotation.set(0, 0, 0); if (p || q) { const mv = (j) => mix(p?.move[j] || 0, q?.move[j] || 0, t), tn = (j) => mix(p?.turn[j] || 0, q?.turn[j] || 0, t) * rad; g.rotation.set(tn(0), tn(1), tn(2)); g.position.copy(m).sub(B.copy(m).applyEuler(g.rotation)); g.position.x += mv(0); g.position.y += mv(1); g.position.z += mv(2); }
      if (come < 1) { const side = Math.sign(m.x) || (order % 2 ? 1 : -1), away = 1 - come; g.position.x += side * 3.2 * away; g.position.y += 3.6 * away; g.rotation.y += side * 1.6 * away; } g.visible = come > 0.01;
      if (g.userData.own) { const k = mix(a.seeThrough.includes(n) ? 0.16 : 1, b.seeThrough.includes(n) ? 0.16 : 1, t); for (const m2 of g.userData.own) { m2.opacity = m2.userData.solid * k; m2.depthWrite = k > 0.9; } g.traverse((x) => { if (x.isMesh && !x.userData.air) x.castShadow = k > 0.5; }); }
    }
  }

  // ---------- drawing ----------
  let composer = null, dof, bloom, quality = weak ? 0.4 : phone ? Math.min(devicePixelRatio, 1.5) : Math.min(devicePixelRatio, 2), seen = true, slow = 0, last = performance.now(); const times = [];
  function size() { const W = innerWidth, H = innerHeight; gl.setPixelRatio(quality); gl.setSize(W, H, false); cam.aspect = W / H; cam.updateProjectionMatrix(); composer?.setPixelRatio(quality); composer?.setSize(W, H); dof?.setSize(W * quality, H * quality); }
  function passes() { const t = new T.WebGLRenderTarget(4, 4, { type: T.HalfFloatType, samples: 4 }); composer = new EffectComposer(gl, t); composer.addPass(new RenderPass(scene, cam)); dof = new BokehPass(scene, cam, { focus: 8, aperture: 0, maxblur: 0.008 }); bloom = new UnrealBloomPass(new T.Vector2(256, 256), 0, 0.5, 0.95); composer.addPass(dof); composer.addPass(bloom); composer.addPass(new OutputPass()); size(); }
  function draw() {
    for (const l of lamps) { l.face.emissiveIntensity = lit * 5 * l.glow; if (l.spot) { l.spot.intensity = lit * l.reach * 7; l.cone.uniforms.p.value = lit * clamp(1.4 - now.power * 0.35); } } const fancy = !phone && !weak && (blur > 0.02 || lit > 0.02);
    if (fancy) { composer || passes(); dof.enabled = blur > 0.02; dof.uniforms.focus.value = cam.position.distanceTo(aim); dof.uniforms.aperture.value = blur * 0.0012; bloom.enabled = lit > 0.02; bloom.strength = lit * 0.45; composer.render(); } else gl.render(scene, cam);
  }
  let drawn = '';
  function frame(t) {
    requestAnimationFrame(frame); if (!seen || document.hidden) { last = t; return; } const dt = Math.min(t - last, 100); last = t; if (!still) wind.value += dt / 1000;
    if (from) { const k = clamp((t - since) / 900), e = state(wanted), m = {}; for (const [n, v] of Object.entries(e)) m[n] = v.isColor ? colour(from[n], v, ease(k)) : mix(from[n], v, ease(k)); show(m); if (k >= 1) from = null; }
    lit = still ? litTo : mix(lit, litTo, 0.07); spin = mix(spin, spinTo, 0.12); root.rotation.y = spin; place(false);
    const sight_ = weak && !from && [at, spin, lit, wanted].map((x) => (typeof x === 'number' ? x.toFixed(3) : x)).join(); if (sight_ && sight_ === drawn) return; drawn = sight_ || ''; draw();
    times.push(dt); if (times.length > 60) { times.shift(); const mid = [...times].sort((a, b) => a - b)[30]; slow = mid > 24 ? slow + 1 : 0; if (slow > 60 && quality > 0.75) { quality = Math.max(0.75, quality * 0.8); slow = 0; times.length = 0; size(); } }
  }
  if (turn) { const busy = (e) => e.target.closest?.('a, button, input, select, textarea, label'); addEventListener('pointerdown', (e) => { if (!busy(e)) drag = [e.clientX, spinTo]; }); addEventListener('pointermove', (e) => { if (drag) spinTo = drag[1] + (e.clientX - drag[0]) * 0.008; }); for (const n of ['pointerup', 'pointercancel']) addEventListener(n, () => { drag = null; }); let y = scrollY; addEventListener('scroll', () => { if (Math.abs(scrollY - y) > innerHeight * 0.35) { y = scrollY; spinTo = Math.round(spinTo / 6.28318) * 6.28318; } }, { passive: true }); }
  addEventListener('resize', () => { const was = cam.aspect; size(); if (Math.abs(was - cam.aspect) > 0.05) { clearSight(); place(true); } }); new IntersectionObserver((e) => { seen = e.at(-1).isIntersecting; }).observe(gl.domElement);

  // ---------- what is wrong with it, measured ----------
  /** Looks at every step of the story and says what a visitor would see wrong. */
  function check() {
    const problems = [], keep = held, back = { at, lit, spin }; spin = root.rotation.y = 0; if (!parts.size) problems.push('no part was added: the scene is empty'); else if (parts.size < 5) problems.push(`only ${parts.size} parts: it will look like a toy; build the thing from more parts`); if (!steps.length) problems.push('there is no story: nothing happens while scrolling');
    const shots = []; steps.forEach((s, i) => {
      held = i; place(true); scene.updateMatrixWorld(true); cam.updateMatrixWorld(true); const all = new T.Box3(); for (const [, g] of parts) if (g.visible) all.union(bounds(g)); if (all.isEmpty()) { problems.push(`step ${i + 1} (${s.at}): nothing to see`); return; }
      if (all.containsPoint(cam.position)) { let inside = null; for (const [n, g] of parts) if (g.visible && bounds(g).containsPoint(cam.position)) inside = n; if (inside) problems.push(`step ${i + 1} (${s.at}): the camera stands inside "${inside}"`); } let x0 = 1, x1 = -1, y0 = 1, y1 = -1; for (let k = 0; k < 8; k++) { A.set(k & 1 ? all.max.x : all.min.x, k & 2 ? all.max.y : all.min.y, k & 4 ? all.max.z : all.min.z).project(cam); if (A.z > 1) continue; x0 = Math.min(x0, A.x); x1 = Math.max(x1, A.x); y0 = Math.min(y0, A.y); y1 = Math.max(y1, A.y); }
      const shown = Math.max(0, Math.min(1, x1) - Math.max(-1, x0)) * Math.max(0, Math.min(1, y1) - Math.max(-1, y0)) / 4; if (shown < 0.06) problems.push(`step ${i + 1} (${s.at}): the thing fills only ${Math.round(shown * 100)}% of the window; move the camera nearer or aim at it`);
      for (const n of s.bring) { const c = bounds(parts.get(n)).getCenter(new T.Vector3()), p = c.clone().project(cam); if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1) { problems.push(`step ${i + 1} (${s.at}): "${n}" arrives outside the picture`); continue; } const ray = new T.Raycaster(cam.position, c.clone().sub(cam.position).normalize(), 0.1, cam.position.distanceTo(c)), hit = ray.intersectObjects([...parts.values()].filter((g) => g.visible && !s.seeThrough.includes(g.name)), true).find((h) => !h.object.userData.air && h.object.material !== material('glass')); let who = hit?.object; while (who && !parts.has(who.name)) who = who.parent; if (who && who.name !== n) problems.push(`step ${i + 1} (${s.at}): "${n}" arrives but is hidden behind "${who.name}"; put that part into seeThrough, open it, or place the camera elsewhere`); }
      shots.push({ at: s.at, fills: Math.round(shown * 100) });
    });
    // put together, every part must touch another one
    for (const g of parts.values()) { g.position.set(0, 0, 0); g.rotation.set(0, 0, 0); } const boxes = [...parts].map(([n, g]) => [n, bounds(g)]), low = boxes.reduce((m, [, b]) => Math.min(m, b.min.y), Infinity); if (parts.size > 1) for (const [n, b] of boxes) if (!boxes.some(([m, c]) => m !== n && c.clone().expandByScalar(0.06).intersectsBox(b))) problems.push(`"${n}" touches no other part: it floats at ${b.getCenter(new T.Vector3()).toArray().map((v) => v.toFixed(1)).join(', ')}`);
    if (low > 0.12) problems.push(`the thing floats ${low.toFixed(2)} m over the ground`); else if (low < -0.25) problems.push(`the thing stands ${(-low).toFixed(2)} m deep in the ground`);
    held = keep; at = back.at; lit = back.lit; spin = back.spin; place(true); gl.render(scene, cam); return { problems, steps: shots, parts: [...parts.keys()], triangles: gl.info.render.triangles, calls: gl.info.render.calls, quality, ...(weak ? { weak } : {}) };
  }
  /** Milliseconds for one picture, with the graphics card really finished. */
  function speed(n = 20) { const g = gl.getContext(), px = new Uint8Array(4), t = performance.now(); for (let i = 0; i < n; i++) { draw(); g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px); } return Math.round((performance.now() - t) / n * 10) / 10; }
  const api = { add, story, check, speed, look, chosen: false, scene, camera: cam, three: T, /** For buttons of the page: the chosen look stays. */ setLook: (n) => { api.chosen = true; setLook(n); }, lights: setLights, /** Shows one step without scrolling; null gives it back to the page. */ hold: (i) => { held = i; place(true); draw(); } };
  size(); setLook(look, true); cam.position.set(7, 3, 9); cam.lookAt(0, 1, 0); requestAnimationFrame(frame); window.__scene3d = api; return api;
}

window.Scene3D = { create, looks: Object.keys(LOOKS), box, plate, tube, lathe, ball, bar, wheel, track, text, lamp, put, group, both, row, material };
