'use strict';
// What a picture does not say about a 3D page, measured inside it. In a real run a game was "looked at" a dozen times while
// its camera pointed away from the player: nobody saw that nobody was there. three.js announces every renderer to its own
// developer tools; DROPs listens there, so the page needs no change.

/** Runs in the page before its own scripts. */
function listen() {
  if (typeof globalThis.__THREE_DEVTOOLS__ !== 'undefined') return;
  const eye = { renderer: null, scene: null, camera: null, frames: 0, last: 0, steps: [] };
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
  hub.addEventListener('observe', (e) => {
    const r = e.detail; if (!r || r.isScene || !('domElement' in r)) return;
    const hook = () => {
      const draw = r.render; if (typeof draw !== 'function' || r.__dropsSeen) return;
      Object.defineProperty(r, '__dropsSeen', { value: true });
      r.render = function (scene, camera, ...rest) {
        const out = draw.call(this, scene, camera, ...rest);
        try {
          if (camera?.isPerspectiveCamera && scene?.isScene && !r.getRenderTarget?.()) {
            Object.assign(eye, { renderer: r, scene, camera }); eye.frames++;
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

/** The measurement in words: { line, issue }. */
function inWords(m) {
  if (!m) return { line: '', issue: '' };
  const f = m.follows, name = f?.name ? ` "${f.name}"` : '';
  const issue = f && f.away > 0.8 ? `The camera follows an object${name} ${f.meters} units away, but looks away from it (${f.degrees} degrees): what the player controls is never in the picture. Check the direction the camera is turned to (camera.lookAt the object it follows), then look again.` : '';
  return { line: `3D scene: ${m.calls} draw calls, ${m.triangles.toLocaleString('en-US')} triangles in the last picture.${issue ? ` ${issue}` : ''}`, issue };
}

/** Measures the 3D scene of this page; '' when there is none. */
async function look(page) {
  try { return inWords(await page.evaluate(measured)); } catch { return { line: '', issue: '' }; }
}

/** Where the camera of the 3D scene stands, or null without one. */
const where = (page) => page.evaluate(() => { const e = globalThis.__dropsEye; return e?.camera ? e.at(e.camera) : null; }).catch(() => null);
const apart = (a, b) => (a && b ? Number(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]).toFixed(1)) : null);

module.exports = { where, apart, listen, measured, inWords, look };
