'use strict';
// What a picture does not say about a 3D page, measured inside it. In a real run a game was "looked at" a dozen times while
// its camera pointed away from the player: nobody saw that nobody was there. three.js announces every renderer to its own
// developer tools; DROPs listens there, so the page needs no change.

/** Runs in the page before its own scripts. */
function listen() {
  if (typeof globalThis.__THREE_DEVTOOLS__ !== 'undefined') return;
  const eye = { renderer: null, scene: null, camera: null, frames: 0, last: 0, steps: [], still: 0, black: null, wantBlack: false };
  const hub = new EventTarget();
  Object.defineProperty(globalThis, '__THREE_DEVTOOLS__', { value: hub, configurable: true });
  Object.defineProperty(globalThis, '__dropsEye', { value: eye, configurable: true });
  const at = (o) => { const m = o.matrixWorld.elements; return [m[12], m[13], m[14]]; };
  const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], long = (v) => Math.hypot(v[0], v[1], v[2]);
  const solid = (o) => { let n = 0; o.traverseVisible?.((x) => { if (x.isMesh) n++; }); return n; };
  eye.degrees = (o) => {
    const m = eye.camera.matrixWorld.elements, to = minus(at(o), at(eye.camera)), d = long(to) || 1;
    return Math.round(Math.acos(Math.max(-1, Math.min(1, -(m[8] * to[0] + m[9] * to[1] + m[10] * to[2]) / d))) * 57.3);
  };
  // What moves along with the camera while the view keeps its direction is what the camera follows.
  const note = (now) => {
    const { scene, camera } = eye, m = camera.matrixWorld.elements, view = [m[8], m[9], m[10]], things = new Map();
    for (const a of scene.children) { const list = a.children.length > 12 && !a.isMesh ? a.children : [a]; for (const o of list) if (o !== camera && !o.isLight && o.matrixWorld) { const q = at(o); if (long(minus(q, at(camera))) < 45) things.set(o, q); } }
    const before = eye.before, now3 = { cam: at(camera), view, things };
    eye.before = now3; eye.last = now;
    if (!before) return;
    const step = minus(now3.cam, before.cam), size = long(step);
    if (size < 0.03 || size > 30 || long(minus(view, before.view)) > 0.06) return;
    const along = new Map(); // what came along in this step: looked at, or looked away from
    for (const [o, p] of things) {
      const was = before.things.get(o); if (!was) continue;
      if (long(minus(minus(p, was), step)) > size * 0.35) continue;
      along.set(o, eye.degrees(o) > camera.fov * Math.max(1, camera.aspect) * 0.5 + 15);
    }
    // Only the last steps count: the camera of a menu flies over the town alone.
    eye.steps.push({ size, along }); if (eye.steps.length > 10) eye.steps.shift();
  };
  eye.solid = solid; eye.at = at;
  // The longest pause between two pictures. A page in the background draws none, that is no fault.
  let shown = 0;
  const beat = (now) => { if (shown && eye.frames) eye.still = Math.max(eye.still, now - shown); shown = now; globalThis.requestAnimationFrame(beat); };
  globalThis.requestAnimationFrame?.(beat); globalThis.document?.addEventListener?.('visibilitychange', () => { shown = 0; });
  // Only right after drawing can the picture be read from the graphics card: 12 rows of it, when somebody asks.
  const dark = (r) => {
    eye.wantBlack = false; const gl = r.getContext?.(); if (!gl?.readPixels) return;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, row = new Uint8Array(w * 4); let black = 0, all = 0;
    for (let i = 0; i < 12; i++) { gl.readPixels(0, Math.floor((i + 0.5) * h / 12), w, 1, gl.RGBA, gl.UNSIGNED_BYTE, row); for (let x = 0; x < row.length; x += 16) { all++; if (Math.max(row[x], row[x + 1], row[x + 2]) < 12) black++; } }
    eye.black = all ? black / all : null;
  };
  hub.addEventListener('observe', (e) => {
    const r = /** @type {any} */ (e).detail; if (!r || r.isScene || !('domElement' in r)) return;
    const hook = () => {
      const draw = r.render; if (typeof draw !== 'function' || r.__dropsSeen) return;
      Object.defineProperty(r, '__dropsSeen', { value: true });
      r.render = function (scene, camera, ...rest) {
        const out = draw.call(this, scene, camera, ...rest);
        try {
          if (camera?.isPerspectiveCamera && scene?.isScene && !r.getRenderTarget?.()) {
            Object.assign(eye, { renderer: r, scene, camera }); eye.frames++; if (eye.wantBlack) dark(r);
            const now = performance.now(); if (now - eye.last > 120) note(now);
          }
        } catch { /* looking never disturbs the page */ }
        return out;
      };
    };
    hook(); queueMicrotask(hook);
  });
}

/** Runs in the page: what was measured so far, or null without a three.js scene. */
function measured() {
  const eye = globalThis.__dropsEye; if (!eye?.camera) return null;
  const info = eye.renderer.info?.render || {}, dist = (o) => { const a = eye.at(o), b = eye.at(eye.camera); return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); };
  let best = null, moved = 0; const near = new Map(), away = new Map();
  for (const { size, along } of eye.steps) { moved += size; for (const [o, off] of along) { near.set(o, (near.get(o) || 0) + size); if (off) away.set(o, (away.get(o) || 0) + size); } }
  if (moved > 0.25) for (const [o, along] of near) {
    const d = dist(o);
    // Closer than a step is the viewer's own body or a sky around the camera; far away is nothing one plays with.
    if (along < moved * 0.6 || d < 1.2 || d > 40 || !o.parent || !eye.solid(o)) continue;
    if (!best || along - d / 100 > best.score) best = { score: along - d / 100, o, along, d };
  }
  return { calls: info.calls || 0, triangles: info.triangles || 0,
    follows: best ? { name: String(best.o.name || '').slice(0, 40), meters: +best.d.toFixed(1), degrees: eye.degrees(best.o), away: (away.get(best.o) || 0) / best.along } : null };
}

/** Runs in the page: how long it stood still since the last look, and how much of its next picture is black. */
async function shown() {
  const eye = globalThis.__dropsEye; if (!eye?.camera) return null;
  const still = eye.still; eye.still = 0; eye.black = null; eye.wantBlack = true;
  for (let i = 0; i < 10 && eye.black === null; i++) await new Promise((done) => { setTimeout(done, 30); });
  return { still, black: eye.black };
}
function shownInWords(s) {
  return (s?.still >= 3000 ? ` The page stood still for ${Math.round(s.still / 1000)} seconds since the last look: nobody can play then. Usual reasons: many pictures, models or materials reach the graphics card in the middle of the game, or one loop does too much. Load everything and call renderer.compile(scene, camera) behind the loading screen, share materials, take smaller pictures.` : '')
    + (s?.black >= 0.35 ? ` ${Math.round(s.black * 100)}% of the picture is almost black. Unless that is wanted, what the sun does not reach gets no light: raise the HemisphereLight or AmbientLight, set scene.environment, and check that the materials are not metallic or given a wrong map.` : '');
}

/** Runs in the page: how much of the picture ends at a wall close by, 0 to 1, or null. Rays against the triangles, as three's own raycaster does it. */
function walled() {
  const eye = globalThis.__dropsEye; if (!eye?.camera) return null;
  const { scene, camera } = eye, NEAR = 15, until = performance.now() + 250, c = camera.matrixWorld.elements, from = [c[12], c[13], c[14]];
  const high = Math.tan(camera.fov * Math.PI / 360) / (camera.zoom || 1), wide = high * camera.aspect, rays = [];
  for (const y of [0.1, 0.35, 0.6, 0.85]) for (let i = 0; i < 9; i++) {
    const a = (i / 4 - 1) * 0.9 * wide, b = y * high, v = [0, 1, 2].map((k) => a * c[k] + b * c[4 + k] - c[8 + k]), l = Math.hypot(...v);
    rays.push({ d: v.map((n) => n / l), t: Infinity, wall: false });
  }
  const meshes = []; scene.traverseVisible((o) => { if (o.isMesh && !o.isSkinnedMesh && o.geometry?.attributes?.position) meshes.push(o); });
  const times = (a, b) => { const o = new Array(16); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) o[j * 4 + i] = a[i] * b[j * 4] + a[4 + i] * b[j * 4 + 1] + a[8 + i] * b[j * 4 + 2] + a[12 + i] * b[j * 4 + 3]; return o; };
  const put = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
  for (const o of meshes) {
    const g = o.geometry, p = g.attributes.position, mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!mat || mat.visible === false || mat.side === 1 || (mat.transparent && mat.opacity < 0.6)) continue; // a sky, a marker, glass
    if (!g.boundingSphere) g.computeBoundingSphere(); const s = g.boundingSphere, count = o.isInstancedMesh ? o.count : 1, index = g.index, n = index ? index.count : p.count;
    for (let k = 0; k < count; k++) {
      if (performance.now() > until) return null;
      const m = o.isInstancedMesh ? times(o.matrixWorld.elements, o.instanceMatrix.array.subarray(k * 16, k * 16 + 16)) : o.matrixWorld.elements;
      const q = put(m, s.center.x, s.center.y, s.center.z), rad = s.radius * Math.max(Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10])), to = [q[0] - from[0], q[1] - from[1], q[2] - from[2]], far = Math.hypot(...to);
      if (far - rad > NEAR) continue;
      const some = rays.filter(({ d }) => { const along = to[0] * d[0] + to[1] * d[1] + to[2] * d[2]; return along > -rad && far * far - along * along <= rad * rad; });
      if (!some.length) continue;
      for (let i = 0; i + 2 < n; i += 3) {
        if (!(i % 3000) && performance.now() > until) return null;
        const [a, b, e] = [0, 1, 2].map((j) => { const x = index ? index.getX(i + j) : i + j; return put(m, p.getX(x), p.getY(x), p.getZ(x)); });
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [e[0] - a[0], e[1] - a[1], e[2] - a[2]], f = [from[0] - a[0], from[1] - a[1], from[2] - a[2]];
        const r = [f[1] * u[2] - f[2] * u[1], f[2] * u[0] - f[0] * u[2], f[0] * u[1] - f[1] * u[0]], up = u[2] * v[0] - u[0] * v[2], flat = Math.hypot(u[1] * v[2] - u[2] * v[1], up, u[0] * v[1] - u[1] * v[0]);
        for (const ray of some) {
          const d = ray.d, h = [d[1] * v[2] - d[2] * v[1], d[2] * v[0] - d[0] * v[2], d[0] * v[1] - d[1] * v[0]], det = u[0] * h[0] + u[1] * h[1] + u[2] * h[2];
          if (Math.abs(det) < 1e-9) continue;
          const x = (f[0] * h[0] + f[1] * h[1] + f[2] * h[2]) / det; if (x < 0 || x > 1) continue;
          const y = (d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) / det; if (y < 0 || x + y > 1) continue;
          const t = (v[0] * r[0] + v[1] * r[1] + v[2] * r[2]) / det; if (t > (camera.near || 0.1) && t < ray.t) { ray.t = t; ray.wall = Math.abs(up) < 0.5 * flat; }
        }
      }
    }
  }
  return rays.filter((x) => x.wall && x.t < NEAR).length / rays.length;
}

/** Runs in the page: how many of the large upright things are bare boxes, { boxes, all }. Glowing windows, or the kit of DROPs, are none. */
function crates() {
  const eye = globalThis.__dropsEye; if (!eye?.scene) return null;
  let boxes = 0, all = 0;
  eye.scene.traverseVisible((o) => {
    const g = o.geometry; if (!o.isMesh || o.isSkinnedMesh || !g?.attributes?.position || o.material?.side === 1) return;
    if (!g.boundingBox) g.computeBoundingBox(); const b = g.boundingBox, e = o.matrixWorld.elements, mat = Array.isArray(o.material) ? o.material[0] : o.material;
    const count = o.isInstancedMesh ? Math.min(o.count, 500) : 1, bare = g.attributes.position.count <= 36 && !mat?.emissiveMap && !mat?.isShaderMaterial;
    for (let k = 0; k < count; k++) {
      const i = o.isInstancedMesh ? o.instanceMatrix.array.subarray(k * 16, k * 16 + 16) : null, size = (c) => Math.hypot(e[c * 4], e[c * 4 + 1], e[c * 4 + 2]) * (i ? Math.hypot(i[c * 4], i[c * 4 + 1], i[c * 4 + 2]) : 1);
      const w = (b.max.x - b.min.x) * size(0), h = (b.max.y - b.min.y) * size(1), d = (b.max.z - b.min.z) * size(2);
      if (h < 5 || w < 4 || d < 4 || Math.max(w, d) > 150) continue;
      all++; if (bare) boxes++;
    }
  });
  return { boxes, all };
}
const cratesInWords = (c) => (c && c.boxes >= 12 && c.boxes >= c.all * 0.7 ? `${c.boxes} of the ${c.all} large things in the 3D scene are bare boxes: they look like crates, not like buildings` : null);

const asked = new WeakMap();
/** Counts what a page asks for, from the asking on: the page itself knows only of files that have arrived, and a frozen one of few. */
function watch(page) {
  page.on('request', (q) => {
    if (q.isNavigationRequest() && q.frame() === page.mainFrame()) { asked.set(page, new Map()); return; }
    const name = q.url().split(/[?#]/)[0], files = asked.get(page); if (!files || !/^https?:/.test(name)) return;
    const f = files.get(name) || { n: 0, size: 0 }; f.n++; files.set(name, f);
  });
  page.on('response', (r) => { const f = asked.get(page)?.get(r.url().split(/[?#]/)[0]); if (f) f.size = Math.max(f.size, Number(r.headers()['content-length']) || 0); });
  // Many small servers do not say the size before: it is known when the file is there.
  page.on('requestfinished', (q) => { const f = asked.get(page)?.get(q.url().split(/[?#]/)[0]); if (f && !f.size) q.sizes().then((z) => { f.size = Math.max(f.size, z.responseBodySize); }, () => {}); });
}
function loaded(page) {
  const files = [...(asked.get(page) || [])], all = files.map(([, f]) => f), cost = ([, f]) => f.n * f.size;
  const again = files.filter(([name, f]) => f.n > 2 && (f.size > 100_000 || (!f.size && f.n > 5 && /\.(?:jpe?g|png|webp|glb|gltf|bin|hdr|exr|ktx2|fbx|obj)$/i.test(name)))).sort((a, b) => cost(b) - cost(a) || b[1].n - a[1].n);
  return { unsure: again.some(([, f]) => !f.size), mb: files.reduce((n, f) => n + cost(f), 0) / 1e6, count: all.reduce((n, f) => n + f.n, 0), again: again.length, worst: again[0] ? { name: again[0][0].split('/').pop().slice(0, 60), times: again[0][1].n } : null };
}
/** A town loaded 1,038 MB, each picture once for every house, and froze after ten seconds. Nobody had told the model. */
function loadedInWords(l) {
  if (!l || (l.mb < 80 && !(l.again && (l.mb > 30 || l.unsure)))) return '';
  return ` The page asked for ${l.unsure ? 'at least ' : ''}${Math.round(l.mb)} MB in ${l.count} files: too much, it gets slow or freezes.`
    + (l.worst ? ` ${l.again > 1 ? `${l.again} files were loaded again and again, the worst` : 'One file was loaded again and again:'} ${l.worst.name} ${l.worst.times} times: load every picture and model ONCE, keep the promise of it in a Map before it has arrived, and share the texture, material and geometry.` : '')
    + (l.mb >= 80 ? ' For a game in the browser take pictures of 1k, and only those one sees.' : '');
}

/** The measurement in words: { line, issue }. */
function inWords(m) {
  if (!m) return { line: '', issue: '' };
  const f = m.follows, name = f?.name ? ` "${f.name}"` : '';
  const issue = f && f.away > 0.8 ? `The camera follows an object${name} ${f.meters} units away, but looks away from it (${f.degrees} degrees): what the player controls is never in the picture. Check the direction the camera is turned to (camera.lookAt the object it follows), then look again.` : '';
  return { line: `3D scene: ${m.calls} draw calls, ${m.triangles.toLocaleString('en-US')} triangles in the last picture.${issue ? ` ${issue}` : ''}`, issue };
}

/** The page or the frame in it that shows the scene: a test page often runs the game in a frame. */
async function holder(page) {
  // A frame that hangs never answers: it gets one second, and all are asked at once.
  const frames = page.frames?.().slice(0, 6) || [page];
  const has = await Promise.all(frames.map((f) => { let timer; return Promise.race([f.evaluate(() => Boolean(globalThis.__dropsEye?.camera)).catch(() => false), new Promise((done) => { timer = setTimeout(() => done(false), 1000); })]).finally(() => clearTimeout(timer)); }));
  return frames[has.indexOf(true)] || page;
}

/** Measures the 3D scene of this page; '' when there is none. */
async function look(page) {
  try {
    const at = await holder(page), said = inWords(await at.evaluate(measured)), wall = said.line ? await at.evaluate(walled).catch(() => null) : null;
    if (wall != null && wall >= 0.85) said.line += ` ${Math.round(wall * 100)}% of the upper half of the picture is a wall less than 15 units away. If this is meant to be outside, the viewer stands in front of or between buildings: check the place and the direction it starts with.`;
    if (!said.line) return said;
    const s = await at.evaluate(shown).catch(() => null);
    const crate = cratesInWords(await at.evaluate(crates).catch(() => null));
    said.line += shownInWords(s) + loadedInWords(loaded(page)) + (crate ? ` ${crate}. In place of them use createCity from './city3d.js', the town kit of DROPs (houses with windows and shops, streets, cars, people); DROPs puts the file there and explains it when a file imports it.` : '');
    return { ...said, faults: { crates: crate, away: said.issue || null, still: s?.still >= 5000 ? `the 3D page stood still for ${Math.round(s.still / 1000)} seconds` : null, dark: s?.black >= 0.4 ? `${Math.round(s.black * 100)}% of the picture of the 3D scene is almost black` : null } };
  } catch { return { line: '', issue: '' }; }
}

/** Where the camera of the 3D scene stands, or null without one. */
const where = async (page) => (await holder(page)).evaluate(() => { const e = globalThis.__dropsEye; return e?.camera ? e.at(e.camera) : null; }).catch(() => null);
const apart = (a, b) => (a && b ? Number(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]).toFixed(1)) : null);

/**
 * What was wrong with the 3D scene at the last look at it, kept in the run: said once in a line, such a fault was read over six
 * times. A new look replaces it; a pause is over only when the page was loaded anew and did not stand still again.
 */
function noteScene(run, { input }, res) {
  const now = res?.scene; if (!run || !now) return;
  const still = now.still || (['open', 'reload'].includes(input?.action) ? null : run.sceneStill) || null;
  run.sceneStill = still;
  run.sceneFault = [now.away, still, now.dark, now.crates].filter(Boolean).join('; ') || null;
}

module.exports = { noteScene, crates, cratesInWords, shown, shownInWords, watch, loaded, loadedInWords, walled, where, apart, listen, measured, inWords, look };
