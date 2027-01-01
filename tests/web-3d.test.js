'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const web = require('../src/main/web-3d');

const YES = ['ekta tank er 3D website banao', 'scroll korle tank khule jabe emon ekta website chai', 'Make a 3D landing page for my rocket company', 'build a website with three.js for a watch', 'amar gari r jonno 3D site', 'একটা থ্রিডি ওয়েবসাইট বানাও', 'আমি এমন 3D ওয়েবসাইট চাই', 'স্ক্রল করলে ইঞ্জিন উড়ে এসে বসবে এমন সাইট', 'product page where the headphone comes apart as you scroll', 'website e juta ta ghuriye dekha jabe', 'a page with a 360° view of the shoe', 'hero section e ekta 3D nouka dao', 'I want a webgl website for our drone', 'emon website banao jekhane scroll korlei part gula ure ure boshe', 'portfolio site with a 3d model of my robot', 'on scroll the engine explodes into its parts, one page site', 'ওয়েবসাইটে গাড়িটা ঘুরিয়ে দেখা যাবে', 'parts come together while scrolling, landing page for a drill', 'landing page, user can rotate it by dragging, a 3D perfume bottle'];
const NO = ['amar site e bar graph dao 3D', 'ekta dashboard banao hospital er jonno', 'make a landing page for my bakery', 'Blender e ekta 3D gari banao', 'Unity te 3D game banao', 'fix the login page', 'make a 3D chart of sales on the page', 'give the button a 3D effect on the website', 'ekta 3D print er file banao', 'browser game banao 3D', 'a page that loads more posts on scroll', 'scroll korle header ta fixed thakbe website e', 'blog site banao', 'write a function that sorts a 3d array', 'website er scroll slow keno', 'shop page with cards for 40 products', 'ওয়েবসাইট বানাও দোকানের জন্য', 'form er page e date of birth ghuriye dao', 'open the menu when I scroll up', 'the 3rd page is broken', 'R3D file ta pore website e dao'];
const REFUSED = ['website banao kintu 3D lagbe na', 'make the site again without 3D', 'remove the 3d from the page', 'সাইট বানাও, থ্রিডি ছাড়া', 'no 3D please, a simple landing page'];

test('DROPs knows by itself when a 3D page is wanted, in English, Banglish and Bangla, and when not', () => {
  assert.deepEqual(YES.filter((t) => web.said(t) !== true), [], 'wanted, and not understood');
  assert.deepEqual(NO.filter((t) => web.said(t) === true), [], 'not wanted');
  assert.deepEqual(REFUSED.filter((t) => web.said(t) !== false), [], 'refused, and not understood');
  assert.equal(web.said('eta 3D kore dao'), null); assert.equal(web.said('eta 3D kore dao', true), true, 'in the project of a page');
});

const place = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-web3d-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const chat = (dir, messages = []) => ({ data: { projectDir: dir, messages } });

test('the notes come by the words, by the brief of the page or by a page that has the kit, once, and never after a no', (t) => {
  const dir = place(t);
  assert.match(web.notesFor(chat(dir), 'ekta tank er 3D website banao'), /Scene3D\.create/);
  assert.equal(web.notesFor(chat(dir), 'bakery er landing page banao'), '');
  assert.match(web.notesFor(chat(dir), 'notun drone er landing page banao', { brief: { scene: true } }), /Scene3D/, 'nobody said 3D: the brief did');
  assert.equal(web.notesFor(chat(dir), 'notun drone er landing page banao', { brief: { scene: false } }), '');
  const s = chat(dir); assert.equal(web.notesFor(s, 'drone er site, 3D lagbe na', { brief: { scene: true } }), ''); assert.equal(web.notesFor(s, 'drone er site ta abar banao', { brief: { scene: true } }), '', 'the no stays');
  fs.writeFileSync(path.join(dir, 'index.html'), '<script src="scene3d.js"></script>');
  const later = chat(dir); const notes = web.notesFor(later, 'rong ta aro gadho koro'); assert.match(notes, /Scene3D/, 'a later change of the same page, in a new chat');
  later.data.messages.push({ role: 'user', content: [{ type: 'text', text: notes }] }); assert.equal(web.notesFor(later, 'r ekta part jog koro'), '', 'said once');
  assert.ok(web.NOTES.length < 6500, `${web.NOTES.length} characters: a small model has to hold them`);
});

test('a page that names the kit gets the file, a strange file of that name stays, and nothing is written outside the project', (t) => {
  const dir = place(t), page = (src, f = 'index.html') => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), `<script src="${src}"></script>`); return web.deliver(dir, f); };
  assert.match(page('scene3d.js'), /lies beside the page/); assert.ok(fs.readFileSync(path.join(dir, 'scene3d.js')).equals(fs.readFileSync(web.KIT))); assert.equal(page('scene3d.js'), '', 'said once');
  page('js/scene3d.js', 'a/b.html'); assert.ok(fs.existsSync(path.join(dir, 'a/js/scene3d.js')));
  assert.equal(page('../../scene3d.js', 'c.html'), ''); assert.ok(!fs.existsSync(path.join(dir, '../../scene3d.js')));
  fs.writeFileSync(path.join(dir, 'scene3d.js'), 'mine'); assert.equal(page('scene3d.js'), ''); assert.equal(fs.readFileSync(path.join(dir, 'scene3d.js'), 'utf8'), 'mine');
  assert.match(page('https://cdn.example/scene3d.js', 'd.html'), /beside the page/);
  fs.writeFileSync(path.join(dir, 'e.html'), '<script type="module">import * as T from "three"</script>'); assert.match(web.deliver(dir, 'e.html'), /ready 3D kit/, 'who begins by hand hears of it');
  fs.writeFileSync(path.join(dir, 'f.html'), '<p>hello</p>'); assert.equal(web.deliver(dir, 'f.html'), '');
});

test('the kit is no advice for a game, for a page with its own three.js, or for the word in a text, and it is said once', (t) => {
  const dir = place(t), put = (html, session) => { fs.writeFileSync(path.join(dir, 'index.html'), html); return web.deliver(dir, 'index.html', session); };
  const cdn = '<script type="importmap">{"imports":{"three":"https://unpkg.com/three/build/three.module.js"}}</script>';
  assert.equal(put('<p>Credits: made with Three.js</p><script type="module" src="js/main.js"></script>'), '');
  assert.equal(put('<script type="module">import * as T from "./vendor/three.module.js"</script>'), '');
  const game = { data: { lastUserGoal: { text: 'Create a 3D open-world game' } } }; assert.equal(put(cdn, game), '');
  const site = { data: { lastUserGoal: { text: 'A 3D page about our tank' } } }; assert.match(put(cdn, site), /ready 3D kit/); assert.equal(put(cdn, site), '', 'said once');
});

test('people that cannot move are noticed when the code wants to play their animations', (t) => {
  const dir = place(t), { stillModels } = require('../src/main/model-files');
  const glb = (name, more) => { const j = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, ...more })), b = Buffer.alloc(20 + j.length); b.write('glTF', 0); b.writeUInt32LE(2, 4); b.writeUInt32LE(b.length, 8); b.writeUInt32LE(j.length, 12); b.write('JSON', 16); j.copy(b, 20); fs.mkdirSync(path.join(dir, 'assets/models'), { recursive: true }); fs.writeFileSync(path.join(dir, 'assets/models', name), b); };
  const code = (text) => { fs.writeFileSync(path.join(dir, 'actors.js'), text); return stillModels({ data: { projectDir: dir } }, 'actors.js'); };
  glb('man.glb', { meshes: [{}] }); glb('car.glb', { meshes: [{}] }); fs.writeFileSync(path.join(dir, 'assets/models/cut.glb'), 'glTF');
  const said = code('const m = new THREE.AnimationMixer(root);'); assert.match(said, /None of the 2 \.glb/); assert.match(said, /man/);
  assert.equal(code('const a = 1;'), '');
  glb('woman.glb', { skins: [{}], animations: [{ name: 'Walk' }] }); assert.equal(code('new THREE.AnimationMixer(root)'), '', 'one of them can walk');
});

const browser = require('../src/main/browser');
test('in a real browser: a good scene has no findings, a hidden part, a floating part and a far camera are named, and words in the code are told plainly', { skip: browser.available() ? false : 'needs a browser', timeout: 120000 }, async (t) => {
  const dir = place(t); const http = require('node:http');
  const page = (script, setup = "look: 'studio', trees: 0") => { fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><meta charset=utf-8><title>Box</title><style>body{margin:0;font:18px system-ui;color:#111}section{min-height:140vh;padding:10vh 6vw}</style><div id=stage></div><section id=a><h1>One</h1><p>Words</p></section><section id=b><h1>Two</h1><p>Words</p></section><script src="scene3d.js"></script><script>const { box, tube, both, put, wheel } = Scene3D; const s = Scene3D.create('#stage', { ${setup}, grass: 0, rocks: 0 });\n${script}</script>`); web.deliver(dir, 'index.html'); };
  const server = http.createServer((q, r) => { const f = path.join(dir, /^\/(?:\?|$)/.test(q.url) ? 'index.html' : path.basename(q.url)); if (!fs.existsSync(f)) { r.statusCode = 404; return r.end(); } r.setHeader('content-type', f.endsWith('.js') ? 'text/javascript' : 'text/html'); r.end(fs.readFileSync(f)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(async () => { server.close(); await browser.closeAll(); });
  const look = async (script, setup) => { page(script, setup); await browser.act('web3d', { action: 'open', url: `http://127.0.0.1:${server.address().port}/` }); const d = (await browser.act('web3d', { action: 'design' })).design; return d.issues.map((i) => i.text).filter((x) => /3D/.test(x)); };
  const car = "s.add('body', box([1.8, .8, 4], '#c8102e'), [0, .8, 0]); s.add('wheels', both((d) => put(wheel(.4, .3), [d * .9, .4, 1.2]))); s.add('back', both((d) => put(wheel(.4, .3), [d * .9, .4, -1.2]))); s.add('roof', box([1.6, .5, 2], 'glass'), [0, 1.4, 0]); s.add('engine', box([.8, .4, .8], 'steel'), [0, .9, 1]);\n";
  const good = await look(car + "s.story([{ at: '#a', camera: [5, 2, 6], aim: [0, .8, 0] }, { at: '#b', camera: [5, 2, 6], aim: [0, .8, 0], bring: ['engine'], seeThrough: ['body'] }]);");
  assert.deepEqual(good.filter((x) => !/takes \d+/.test(x)), []);
  // From one section to the next the camera went straight through the tank of a real run.
  const way = await look(car + "s.story([{ at: '#a', camera: [5, 2, 6], aim: [0, .8, 0] }, { at: '#b', camera: [-5, 2, -6], aim: [0, .8, 0] }]); let near = 99; for (let i = 0; i <= 20; i++) { s.hold(i / 20); near = Math.min(near, Math.hypot(s.camera.position.x, s.camera.position.z)); } s.hold(null); document.querySelector('p').textContent = 'NEAREST ' + near.toFixed(1);");
  const near = Number(/NEAREST ([\d.]+)/.exec(JSON.stringify(await browser.act('web3d', { action: 'read' })))[1]); assert.ok(near > 5, `the camera goes round the thing, ${near} m from its middle; ${way}`);
  // On a phone the camera stands farther back, and in a real run a tree stood before it. Here it starts among the trees.
  await look(car + "s.story([{ at: '#a', camera: [22, 3, 26], aim: [0, .8, 0] }, { at: '#b', camera: [-22, 3, 26], aim: [0, .8, 0] }]); const V = s.three.Vector3, v = new V(); let inWay = 0, trees = 0; s.hold(0); const from = s.camera.position; s.scene.traverse((m) => { if (!m.isInstancedMesh || !m.visible || !m.castShadow || !m.userData.tree) return; const x = new s.three.Matrix4(); for (let i = 0; i < m.count; i++) { m.getMatrixAt(i, x); if (x.getMaxScaleOnAxis() < .01) continue; trees++; v.setFromMatrixPosition(x); const k = Math.min(1, Math.max(0, (v.x * from.x + v.z * from.z) / (from.x ** 2 + from.z ** 2))); if (Math.hypot(v.x - from.x * k, v.z - from.z * k) < 2) inWay++; } }); s.hold(null); document.querySelector('p').textContent = `INWAY ${inWay} of ${trees}.`;", "look: 'jungle', trees: 900"); // without a graphics card the kit sets about an eighth of them
  const [, inWay, trees] = /INWAY (\d+) of (\d+)/.exec(JSON.stringify(await browser.act('web3d', { action: 'read' }))).map(Number);
  assert.ok(trees > 100, `${trees} trees are left`); assert.equal(inWay, 0, 'no tree between the camera and the thing');
  const bad = (await look(car + "s.add('mirror', box([.1, .1, .1], 'chrome'), [3, 4, 0]); s.story([{ at: '#a', camera: [50, 20, 60], aim: [0, .8, 0] }, { at: '#b', camera: [5, 2, 6], aim: [0, .8, 0], bring: ['engine'] }]);")).join('\n');
  assert.match(bad, /"engine" arrives but is hidden behind "body"/); assert.match(bad, /"mirror" touches no other part/); assert.match(bad, /step 1 \(#a\): the thing fills only \d+%/);
  page(car + "s.story([{ at: '#a', bring: ['motor'] }]);");
  const said = await browser.act('web3d', { action: 'open', url: `http://127.0.0.1:${server.address().port}/?again` }); assert.match(JSON.stringify(said), /names the part \\*"motor\\*", which was never added\. Parts: body, wheels/, 'the error says what there is');
});

test('without a graphics card the page stays alive: a small plain picture, drawn only when something changed', { skip: browser.available() ? false : 'needs a browser', timeout: 120000 }, async (t) => {
  const dir = place(t), { chromium } = require('playwright-core'), { pathToFileURL } = require('node:url'), args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
  fs.copyFileSync(web.KIT, path.join(dir, 'scene3d.js'));
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><meta charset=utf-8><style>section{min-height:140vh}</style><div id=stage></div><section id=a>A</section><section id=b>B</section><script src=scene3d.js></script><script>const s = Scene3D.create('#stage', { look: 'jungle' }); s.add('body', Scene3D.box([1.8, .8, 4], '#c8102e'), [0, .8, 0]); s.story([{ at: '#a', camera: [5, 2, 6], aim: [0, .8, 0] }, { at: '#b', camera: [-5, 2, 6], aim: [0, .8, 0] }]);</script>`);
  let b = null; for (const how of [{}, { channel: 'msedge' }, { channel: 'chrome' }]) { try { b = await chromium.launch({ ...how, args }); break; } catch { /* the next one */ } }
  if (!b) return t.skip('no browser could be started'); t.after(() => b.close());
  const page = await b.newPage({ viewport: { width: 1000, height: 700 } }); await page.goto(pathToFileURL(path.join(dir, 'index.html')).href, { timeout: 90000 });
  const software = await page.evaluate(() => { const g = globalThis['document'].createElement('canvas').getContext('webgl2'), i = g?.getExtension('WEBGL_debug_renderer_info'); return !!i && /swiftshader|llvmpipe|basic render|software/i.test(g.getParameter(i.UNMASKED_RENDERER_WEBGL)); });
  if (!software) return t.skip('this browser does not draw in software');
  const frames = () => page.evaluate(() => new Promise((done) => { let n = 0; const from = performance.now(), again = globalThis['requestAnimationFrame'], f = () => { n++; if (performance.now() - from > 2000) done(n / 2); else again(f); }; f(); }));
  await page.waitForTimeout(1500); const idle = await frames(); assert.ok(idle > 10, `${idle} turns a second while nothing moves`);
  const look = await page.evaluate(() => { const c = globalThis.__scene3d.check(); return { weak: c.weak, steps: c.steps.length }; }); assert.deepEqual(look, { weak: true, steps: 2 });
  assert.deepEqual(web.findings({ problems: [], ms: 900, weak: true }), [], 'a slow computer is no fault of the page'); assert.equal(web.findings({ problems: [], ms: 900, calls: 1, triangles: 1 }).length, 1);
  const before = await page.evaluate(() => globalThis.__scene3d.camera.position.x); await page.mouse.wheel(0, 9000); await page.waitForFunction((x) => Math.abs(globalThis.__scene3d.camera.position.x - x) > 5, before, { timeout: 40000 });
});
