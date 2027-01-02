'use strict';
// A city game of a real run stood there as plain boxes with a brick picture on them, and nobody said a word about it.
const { test, after } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const kit = require('../src/main/city-kit'), browser = require('../src/main/browser'), eye = require('../src/main/scene-eye');
after(() => browser.closeAll());
const place = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-city-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const chat = (dir, messages = []) => ({ data: { projectDir: dir, messages } });
const put = (dir, name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); return name; };

test('the town kit is offered for a town in a browser game, and for nothing else', () => {
  const yes = ['make a GTA style open world game in the browser', 'build a 3D city driving game with three.js', 'ekta 3D shohor er game banao browser e'];
  const no = ['make a city guide website', 'Unity te ekta 3D city game banao', 'build a 2D city game in the browser', 'fix the login page', 'weather app for every city', 'blender e building banao', 'make a 3D game of a snake in the browser'];
  assert.deepEqual(yes.filter((t) => !kit.wanted(t)), [], 'wanted, and not offered'); assert.deepEqual(no.filter((t) => kit.wanted(t)), [], 'not wanted');
  const game = { three: true, town: true, kit: false };
  assert.ok(kit.wanted('graphics eto kharap keno', game)); assert.ok(kit.wanted('the buildings are dark', game)); assert.ok(!kit.wanted('add a save button', game)); assert.ok(!kit.wanted('graphics eto kharap keno', { ...game, town: false }));
  assert.ok(kit.NOTES.length < 5000);
});

test('the notes come once, also in a later chat about a game that stands there already', (t) => {
  const dir = place(t); put(dir, 'js/world.js', "import * as THREE from 'three';\nfunction makeBuilding() {}");
  const s = chat(dir), notes = kit.notesFor(s, 'the graphics look bad'); assert.match(notes, /createCity/);
  s.data.messages.push({ role: 'user', content: [{ type: 'text', text: notes }] }); assert.equal(kit.notesFor(s, 'the graphics look bad'), '');
  assert.equal(kit.notesFor(chat(place(t)), 'the graphics look bad'), '');
});

test('a file that imports the kit gets it, a strange file stays, nothing goes outside, and boxes are answered once', (t) => {
  const dir = place(t), s = chat(dir), use = (from) => `import * as THREE from 'three'; import { createCity } from '${from}';`;
  const said = kit.deliver(dir, put(dir, 'js/world.js', use('./city3d.js')), s); assert.match(said, /js\/city3d\.js/); assert.match(said, /city\.finish\(\)/, 'nobody had explained it');
  assert.ok(fs.readFileSync(path.join(dir, 'js/city3d.js')).equals(fs.readFileSync(kit.KIT))); assert.equal(kit.deliver(dir, 'js/world.js', s), '');
  kit.deliver(dir, put(dir, 'index.html', `<script type="module">${use('/lib/city3d.js')}</script>`), s); assert.ok(fs.existsSync(path.join(dir, 'lib/city3d.js')));
  assert.equal(kit.deliver(dir, put(dir, 'x.js', use('../../city3d.js')), s), ''); assert.ok(!fs.existsSync(path.join(dir, '../../city3d.js')));
  put(dir, 'own/city3d.js', 'mine'); assert.equal(kit.deliver(dir, put(dir, 'own/a.js', use('./city3d.js')), s), ''); assert.equal(fs.readFileSync(path.join(dir, 'own/city3d.js'), 'utf8'), 'mine');
  assert.match(kit.deliver(dir, put(dir, 'y.js', use('https://cdn.example/city3d.js')), s), /no(?:ne)? at that address/);
  const boxes = place(t), b = chat(boxes); put(boxes, 'world.js', "import * as THREE from 'three'; function building() { return new THREE.BoxGeometry(9, 20, 9); }");
  assert.match(kit.deliver(boxes, 'world.js', b), /look like crates/); assert.equal(kit.deliver(boxes, 'world.js', b), '');
});

test('a kit the model writes itself gives way to the real one, and a file of a user who never heard of the kit stays', (t) => {
  const dir = place(t), s = chat(dir, [{ role: 'user', content: [{ type: 'text', text: kit.NOTES }] }]), real = fs.readFileSync(kit.KIT);
  assert.match(kit.deliver(dir, put(dir, 'js/city3d.js', 'export function createCity() {}'), s), /put the real one there/); assert.ok(fs.readFileSync(path.join(dir, 'js/city3d.js')).equals(real));
  assert.equal(kit.deliver(dir, 'js/city3d.js', s), ''); put(dir, 'js/city3d.js', 'mine'); assert.equal(kit.deliver(dir, 'js/city3d.js', chat(dir)), ''); assert.equal(fs.readFileSync(path.join(dir, 'js/city3d.js'), 'utf8'), 'mine');
});

test('a game whose houses are bare boxes is told so and kept from ending; a town of the kit is not', { skip: browser.available() ? false : 'needs a browser', timeout: 120000 }, async (t) => {
  const three = fs.readFileSync(require('../src/main/web-3d').KIT), code = fs.readFileSync(kit.KIT); let body = '';
  const srv = http.createServer((q, r) => { const at = String(q.url).split('?')[0], js = at.endsWith('.js'); r.setHeader('content-type', js ? 'text/javascript' : 'text/html'); r.end(at === '/scene3d.js' ? three : at === '/city3d.js' ? code : js ? '' : body); }); await new Promise((d) => srv.listen(0, '127.0.0.1', () => d(null))); t.after(() => srv.close());
  let n = 0; const see = async (script) => {
    body = `<!doctype html><meta charset=utf-8><title>g</title><div id=stage style="display:none"></div><p id=say></p><script src=scene3d.js></script><script type=module>
import { createCity } from './city3d.js';
const THREE = Scene3D.create('#stage', { look: 'studio', trees: 0, grass: 0, rocks: 0 }).three, renderer = new THREE.WebGLRenderer(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1.6, .1, 900);
renderer.setSize(480, 300); document.body.append(renderer.domElement); camera.position.set(36, 2, -20); camera.lookAt(40, 4, 40); let tick = () => {};
${script}
say.textContent = 'READY'; const loop = () => { tick(); renderer.render(scene, camera); requestAnimationFrame(loop); }; loop();</script>`;
    return browser.act('city', { action: 'open', url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/?${n++}` });
  };
  const bare = await see('scene.add(new THREE.HemisphereLight()); for (let i = 0; i < 30; i++) { const m = new THREE.Mesh(new THREE.BoxGeometry(10, 20, 10), new THREE.MeshStandardMaterial()); m.position.set(i % 6 * 20, 10, i * 6); scene.add(m); }');
  assert.match(bare.text, /30 of the 30 large things in the 3D scene are bare boxes/); assert.match(bare.text, /city3d\.js/);
  const run = {}; eye.noteScene(run, { input: { action: 'open' } }, bare); assert.match(run.sceneFault, /look like crates/);
  const town = await see(`const city = createCity(THREE, { scene, renderer, seed: 3 }); city.light({ hour: 15 }); const size = city.town({ columns: 3, rows: 3 }); city.finish();
const car = city.car({ kind: 'taxi' }), man = city.person(); scene.add(car.object, man.object); man.object.position.set(38, 0, -10); let knee = 0; for (let i = 0; i < 60; i++) { man.update(1 / 60, 1.4); knee = Math.max(knee, man.bones.shinL.rotation.x); } car.update(1, .5);
const c = city.colliders[0], street = (0 - 1.5) * size.step; city.setHour(22);
document.body.append(JSON.stringify({ houses: city.seen.buildings, inside: city.blocked((c.minX + c.maxX) / 2, (c.minZ + c.maxZ) / 2), street: city.blocked(street + 3, 0), knee: knee > .3, wheel: car.wheels[0].w.rotation.x > 2, steer: car.wheels[0].p.rotation.y, night: city.night }));
tick = () => city.update(1 / 60, camera);`);
  assert.match(town.text, /READY/); assert.doesNotMatch(town.text, /bare boxes/); assert.doesNotMatch(town.text, /(?:Type|Reference)Error/);
  const got = JSON.parse(/\{"houses".*?\}/.exec(town.text)[0]); assert.ok(got.houses > 30, `${got.houses} houses`); assert.deepEqual({ ...got, houses: 0, night: 0 }, { houses: 0, inside: true, street: false, knee: true, wheel: true, steer: 0.25, night: 0 }); assert.ok(got.night > 0.9, `night ${got.night}`);
});
