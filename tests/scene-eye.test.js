'use strict';
// A game whose camera looks away from the player was "looked at" a dozen times in a real run, and nobody noticed.
const { test, after } = require('node:test'), assert = require('node:assert/strict'), http = require('node:http');
const browser = require('../src/main/browser'), { inWords } = require('../src/main/scene-eye');
after(() => browser.closeAll());

/** A page with the parts of three.js that the eye uses, announced as three.js does it. `turn`: 1 looks at the player, -1 away. */
const page = (turn, follow = true) => `<!DOCTYPE html><meta name="viewport" content="width=device-width"><title>g</title><canvas></canvas><script>
const thing = (x, z, mesh = true) => ({ isMesh: mesh, children: [], name: '', parent: {}, matrixWorld: { elements: [1,0,0,0, 0,1,0,0, 0,0,1,0, x,0,z,1] }, traverseVisible(f) { f(this); } });
const scene = { isScene: true, children: [] }, player = thing(0, 0), camera = { ...thing(0, 5, false), isPerspectiveCamera: true, fov: 60, aspect: 1.6 };
player.name = 'Hero'; for (let i = 0; i < 700; i++) scene.children.push(thing(i % 30 - 15, -3 - i / 9)); scene.children.push(player);
camera.matrixWorld.elements[10] = ${turn};
class Renderer { constructor() { this.domElement = 1; this.info = { render: { calls: 7, triangles: 1234 } }; this.render = () => { this.drawn = true; }; if (typeof __THREE_DEVTOOLS__ !== 'undefined') __THREE_DEVTOOLS__.dispatchEvent(new CustomEvent('observe', { detail: this })); } }
const r = new Renderer(); let z = 0; onkeydown = (e) => { if (e.key === 'w') z -= 2; };
let at = 0; setInterval(() => { at += (z - at) * .1; player.matrixWorld.elements[14] = ${follow ? 'at' : '0'}; camera.matrixWorld.elements[14] = at + 5; r.render(scene, camera); }, 16);
</script>`;

test('the page of a 3D game says when its camera looks away from what the player controls', async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const pages = { '/away': page(-1), '/right': page(1), '/alone': page(-1, false), '/flat': '<!DOCTYPE html><title>f</title><p>text</p>' };
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(pages[q.url] || ''); }); await new Promise((d) => srv.listen(0, '127.0.0.1', () => d(null))); t.after(() => srv.close());
  const see = async (path) => { await browser.act('eye', { action: 'open', url: `http://localhost:${/** @type {any} */ (srv.address()).port}${path}` }); if (path !== '/flat') await browser.act('eye', { action: 'play', steps: ['press w', 'wait 1', 'press w', 'wait 1'] }); return (await browser.act('eye', { action: 'read' })).text; };
  assert.match(await see('/away'), /3D scene: 7 draw calls, 1,234 triangles.*follows an object "Hero" 5 units away, but looks away from it \(180 degrees\)/);
  const right = await see('/right'); assert.match(right, /3D scene: 7 draw calls/); assert.doesNotMatch(right, /looks away/);
  assert.doesNotMatch(await see('/alone'), /looks away/); assert.doesNotMatch(await see('/flat'), /3D scene/);
});

test('a page without a scene says nothing, and a player who was in the picture most of the time is no mistake', () => {
  assert.equal(inWords(null).line, '');
  assert.equal(inWords({ calls: 1, triangles: 2, follows: { name: '', meters: 5, degrees: 170, away: 0.4 } }).issue, '');
});

test('a long wait says how long it was, and a wait for words ends when they appear', async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const timers = require('node:timers/promises'), real = timers.setTimeout, asked = [];
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!DOCTYPE html><title>w</title><p id="p">running</p><script>setTimeout(() => { p.textContent = "ALL TESTS FINISHED"; }, 1500)</script>'); }); await new Promise((d) => srv.listen(0, '127.0.0.1', () => d(null))); t.after(() => srv.close());
  await browser.act('eye', { action: 'open', url: `http://localhost:${/** @type {any} */ (srv.address()).port}/` });
  const begun = Date.now(); assert.match((await browser.act('eye', { action: 'wait', target: 'ALL TESTS FINISHED', seconds: 60 })).text, /ALL TESTS FINISHED/); assert.ok(Date.now() - begun < 20_000);
  /** @type {any} */ (timers).setTimeout = (ms, ...rest) => (ms >= 15_000 ? (asked.push(ms), Promise.resolve()) : real(ms, ...rest)); t.after(() => { timers.setTimeout = real; });
  const long = (await browser.act('eye', { action: 'wait', seconds: 90 })).text; assert.match(long, /Waited 60 seconds \(the most for one call, not 90\)/); assert.match(long, /`target`/); assert.deepEqual(asked, [60_000]);
  assert.doesNotMatch((await browser.act('eye', { action: 'wait', seconds: 1 })).text, /Waited/);
});

// A player was moved by nothing with "press w", and the model wrote a key helper of its own instead of playing.
test('a key in a 3D scene is held, says how far it went, and may be pressed again and again', async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const html = page(1).replace("onkeydown = (e) => { if (e.key === 'w') z -= 2; };", "let down = false; onkeydown = (e) => { if (e.key === 'w') down = true; }; onkeyup = () => { down = false; }; setInterval(() => { if (down) z -= .1; }, 16);");
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(q.url === '/flat' ? '<!DOCTYPE html><title>f</title><p>x</p>' : html); }); await new Promise((d) => srv.listen(0, '127.0.0.1', () => d(null))); t.after(() => srv.close());
  const at = `http://localhost:${/** @type {any} */ (srv.address()).port}`;
  await browser.act('eye', { action: 'open', url: `${at}/` }); await browser.act('eye', { action: 'wait', seconds: 0.3 });
  assert.match((await browser.act('eye', { action: 'press', key: 'w' })).text, /"w" was held for 0\.25 seconds; the camera of the 3D scene moved [\d.]+ units\. Give `seconds`/);
  const far = Number(/moved ([\d.]+) units/.exec((await browser.act('eye', { action: 'press', key: 'w', seconds: 1 })).text)?.[1]); assert.ok(far > 1, `moved ${far}`);
  await browser.act('eye', { action: 'open', url: `${at}/flat` }); assert.doesNotMatch((await browser.act('eye', { action: 'press', key: 'w' })).text, /was held/);
  const { LoopGuard } = require('../src/main/guards'), guard = new LoopGuard(); for (let i = 0; i < 8; i++) assert.equal(guard.check('browser', { action: 'press', key: 'w' }), null);
});

test('steps written like calls of their own are read, as a real run sent them', () => {
  const { validate } = require('../src/main/tools'), put = (x) => validate('browser', x);
  const input = /** @type {any} */ ({ action: 'play', steps: [{ action: 'wait', seconds: 2 }, { action: 'press', key: 'w', seconds: 1.5 }, { action: 'press', key: 'e' }, { action: 'read', read: ['game.state'] }, { action: 'fill', target: 'Name', value: 'Ana' }, 'click Save'], width: 900 });
  assert.ok(!put(input)); assert.deepEqual(input.steps, ['wait 2', 'hold w 1.5', 'press e', 'fill Name = Ana', 'click Save']); assert.deepEqual(input.read, ['game.state']);
  const odd = /** @type {any} */ ({ action: 'play', steps: [{ action: 'dance' }] }); assert.match(String(put(odd)), /steps/);
});

// In a real run a player began between two houses, and after 44 looks nobody had been told that the picture was only wall.
// The game also ran in a frame of its own test page, where the scene was not measured at all.
test('a picture that is only wall is named, also in a frame, and an open place is not', async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  // A wall of two triangles across the whole view, `far` units before the camera; lying flat it is a ground.
  const wall = (far, flat = false) => page(1).replace('const r = new Renderer();', `
    const c = [[-90,-90],[90,-90],[90,90],[-90,90]], i = [0,1,2,0,2,3], side = thing(0, ${5 - far});
    side.material = { side: 0 }; side.geometry = { index: { count: 6, getX: (n) => i[n] }, boundingSphere: { center: { x: 0, y: 0, z: 0 }, radius: 128 },
      attributes: { position: { count: 4, getX: (n) => c[n][0], getY: (n) => ${flat ? '-2' : 'c[n][1]'}, getZ: (n) => ${flat ? 'c[n][1]' : '0'} } } };
    scene.traverseVisible = (f) => { f(side); }; const r = new Renderer();`);
  const pages = { '/wall': wall(6), '/far': wall(60), '/ground': wall(6, true), '/frame': '<!DOCTYPE html><title>t</title><p>test page</p><iframe src="/wall"></iframe>' };
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(pages[q.url] || ''); }); await new Promise((d) => srv.listen(0, '127.0.0.1', () => d(null))); t.after(() => srv.close());
  const see = async (path) => { await browser.act('eye', { action: 'open', url: `http://localhost:${/** @type {any} */ (srv.address()).port}${path}` }); return (await browser.act('eye', { action: 'wait', seconds: 0.5 })).text; };
  for (const path of ['/wall', '/frame']) assert.match(await see(path), /3D scene: 7 draw calls.*100% of the upper half of the picture is a wall less than 15 units away/, path);
  for (const path of ['/far', '/ground']) { const said = await see(path); assert.match(said, /3D scene/, path); assert.doesNotMatch(said, /is a wall/, path); }
});

// 24 waits of 45 to 60 seconds took a third of a real job; the test page had written "QA DONE" long before.
test('a long wait ends when the page says that its test is done, and not for a line that stood there before', async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const late = (text) => `<!DOCTYPE html><title>w</title><pre id="p">running</pre><script>setTimeout(() => { p.textContent += "\\nPASS walk\\n${text}"; }, 2500)</script>`;
  const pages = { '/done': late('QA DONE'), '/talk': late('The work is done when all is complete'), '/old': '<!DOCTYPE html><title>w</title><p>QA DONE</p>' };
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(pages[q.url] || ''); }); await new Promise((d) => srv.listen(0, '127.0.0.1', () => d(null))); t.after(() => srv.close());
  const wait = async (path) => { await browser.act('eye', { action: 'open', url: `http://localhost:${/** @type {any} */ (srv.address()).port}${path}` }); const begun = Date.now(), { text } = await browser.act('eye', { action: 'wait', seconds: 16 }); return { text, took: Date.now() - begun }; };
  const done = await wait('/done'); assert.match(done.text, /The wait ended after \d+ seconds, because the page now says "QA DONE"/); assert.match(done.text, /PASS walk/); assert.ok(done.took < 12_000, `took ${done.took}`);
  for (const path of ['/talk', '/old']) { const { text, took } = await wait(path); assert.match(text, /Waited 16 seconds/, path); assert.ok(took >= 16_000, `${path} took ${took}`); }
});

// 1,038 MB for one town: every house loaded its pictures anew, and the page froze. No look at it had said so.
test('a 3D page that loads the same large file again and again is told so, with its name', async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const { loadedInWords } = require('../src/main/scene-eye'), big = Buffer.alloc(5_000_000, 1);
  const loads = (n) => page(1).replace('</script>', `for (let i = 0; i < ${n}; i++) fetch('/wall_2k.jpg?i=' + i).then((r) => r.arrayBuffer());</script>`), pages = { '/many': loads(9), '/once': loads(1), '/slow': loads(9).replace('?i=', '?slow&i=') };
  const srv = http.createServer((q, r) => { if (q.url?.startsWith('/wall')) { r.writeHead(200, { 'content-type': 'image/jpeg', ...(q.url.includes('slow') ? {} : { 'content-length': big.length }) }); r.write(big.subarray(0, 1000)); if (!q.url.includes('slow')) r.end(big.subarray(1000)); return; } r.setHeader('content-type', 'text/html'); r.end(pages[q.url] || ''); }); await new Promise((d) => srv.listen(0, '127.0.0.1', () => d(null))); t.after(() => srv.close());
  const see = async (path) => { await browser.act('eye', { action: 'open', url: `http://localhost:${/** @type {any} */ (srv.address()).port}${path}` }); return (await browser.act('eye', { action: 'wait', seconds: 2 })).text; };
  assert.match(await see('/many'), /The page asked for 45 MB in \d+ files.*wall_2k\.jpg 9 times: load every picture and model ONCE/);
  assert.doesNotMatch(await see('/once'), /The page asked for/);
  assert.match(loadedInWords({ mb: 1038, count: 400, again: 30, worst: { name: 'a.jpg', times: 24 } }), /1038 MB in 400 files.*30 files were loaded again and again, the worst a\.jpg 24 times.*pictures of 1k/);
  assert.equal(loadedInWords({ mb: 60, count: 40, again: 0, worst: null }), '');
  assert.match(await see('/slow'), /asked for at least \d+ MB.*wall_2k\.jpg 9 times/, 'files still on their way count, too');
  srv.closeAllConnections();
});

// A town game stood still for 17 s after its start and half of its picture was black walls. The model, which sees no pictures, was told neither.
test('a 3D page that stands still, or whose picture is mostly black, is told so; a quick and bright one is not', async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  // `light` is the colour of the left 60% of the picture.
  const game = (light, still = 0) => page(1).replace('const r = new Renderer();', `
    const r = new Renderer(); r.getContext = () => ({ RGBA: 1, UNSIGNED_BYTE: 2, drawingBufferWidth: 100, drawingBufferHeight: 50, readPixels: (x, y, w, h, a, b, out) => { for (let i = 0; i < w * h; i++) out.fill(i % w < 60 ? ${light} : 200, i * 4, i * 4 + 4); } });
    ${still ? `setTimeout(() => { const end = performance.now() + ${still}; while (performance.now() < end); }, 300);` : ''}`);
  const pages = { '/still': game(120, 3600), '/black': game(2), '/good': game(120) };
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(pages[q.url || ''] || ''); }); await new Promise((d) => srv.listen(0, '127.0.0.1', () => d(null))); t.after(() => srv.close());
  const see = async (path, seconds) => { const open = await browser.act('eye', { action: 'open', url: `http://localhost:${/** @type {any} */ (srv.address()).port}${path}` }); return open.text + (await browser.act('eye', { action: 'wait', seconds })).text; };
  const still = await see('/still', 5); assert.match(still, /stood still for [3-6] seconds/); assert.equal(still.match(/stood still/g)?.length, 1, 'told once'); assert.doesNotMatch(still, /almost black/);
  assert.match(await see('/black', 1), /60% of the picture is almost black/);
  assert.doesNotMatch(await see('/good', 1), /stood still|almost black/);
});

// "47% of the picture is almost black" was said six times in a real run, and the helper reported its step as done.
test('a fault of a 3D scene seen while it was played holds back the end, until a look without it', async () => {
  const { noteScene } = require('../src/main/scene-eye'), run = /** @type {any} */ ({ edited: true });
  const see = (action, scene) => noteScene(run, { input: { action } }, { scene });
  see('press', { dark: 'half of it is black' }); assert.equal(run.sceneFault, 'half of it is black');
  see('press', { dark: null }); assert.equal(run.sceneFault, null, 'another place, not black');
  see('press', { still: 'stood still for 14 s' }); see('press', { dark: null }); assert.match(run.sceneFault, /14 s/, 'a pause is over when the page was loaded anew without it');
  noteScene(run, { input: { action: 'press' } }, {}); assert.match(run.sceneFault, /14 s/, 'a page without a scene says nothing');
  see('open', { dark: null }); assert.equal(run.sceneFault, null);
  const { uiAndPlanFindings } = require('../src/main/agent-completion'), said = [];
  const session = /** @type {any} */ ({ data: { todos: [] }, uiCheckOn: () => true, emit() {}, autoLesson() {} }), t = { s: {}, run: { edited: true, sceneFault: 'half of it is black' } };
  for (let i = 0; i < 4; i++) uiAndPlanFindings(session, t, 'Done.', said);
  assert.equal(said.filter((x) => /half of it is black/.test(x)).length, 2, 'twice, then it may end');
});

// Measured: while a game with mouse look ran in the hidden browser, the owner's real mouse could not leave a 1280x720 field of the screen.
test('a page that locks the pointer gets its lock, and the real mouse of the user stays free', { timeout: 60_000 }, async (t) => {
  const browser = require('../src/main/browser'); if (!browser.available()) return t.skip('playwright-core not installed');
  const page = await (await require('playwright-core').chromium.launch({ headless: true }).catch(() => null))?.newPage(); if (!page) return t.skip('no browser here');
  t.after(() => page.context().browser().close());
  await page.addInitScript({ content: `window.real = 0; Element.prototype.requestPointerLock = async () => { window.real++; }; (${browser.ownPointerLock})();` });
  await page.goto(`data:text/html,${encodeURIComponent('<canvas id="c" width="600" height="400"></canvas><script>n = 0; m = 0; c.onclick = () => c.requestPointerLock(); document.addEventListener("pointerlockchange", () => n++); document.addEventListener("mousemove", (e) => { if (document.pointerLockElement === c) m += e.movementX; });</script>')}`);
  await page.mouse.click(100, 100); await page.waitForTimeout(50); await page.mouse.move(160, 100);
  const now = () => page.evaluate('({ real, n, m, id: document.pointerLockElement?.id || null })');
  assert.deepEqual(await now(), { real: 0, n: 1, m: 60, id: 'c' });
  await page.keyboard.press('Escape'); assert.deepEqual(await now(), { real: 0, n: 2, m: 60, id: null }, 'Escape gives it back, as in a real browser');
  await page.mouse.click(100, 100); await page.evaluate('document.exitPointerLock()'); assert.equal((await now()).id, null);
});
