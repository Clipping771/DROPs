'use strict';
// A town in a game with three.js: when one is wanted, what the model gets for it, and how the kit gets beside the game.
// Without it a whole city game stood there as plain boxes with a brick picture on them. The kit is src/web3d/city3d.mjs.
const fs = require('fs'), path = require('path');

const KIT = path.join(__dirname, '..', 'web3d', 'city3d.mjs'), FILE = 'city3d.js', MARK = '[DROPs: a town in three.js]';
// The second kit, movement and sound of a game, has its notes in src/abilities/game-3d-browser.md.
const KITS = { [FILE]: { from: KIT, sign: 'City3D of DROPs', mark: MARK, notes: () => NOTES }, 'play3d.js': { from: path.join(__dirname, '..', 'web3d', 'play3d.mjs'), sign: 'Play3D of DROPs', mark: '[DROPs recipe: game-3d-browser]', notes: () => { const a = require('./abilities'); return a.write(a.all().find((x) => x.id === 'game-3d-browser')); } } };
const USES = /\b(?:from|import)\s*\(?\s*["']([^"']*\bcity3d\.m?js)(?:\?[^"']*)?["']/, TAKES = /\b(?:from|import)\s*\(?\s*["']([^"']*\b(?:city3d|play3d)\.m?js)(?:\?[^"']*)?["']/g;
const ELSEWHERE = /\b(?:blender|unity|unreal|godot|maya|houdini|roblox|minecraft|pygame|2-?d)\b/i;
const TOWN = /\b(?:city|cities|town|streets?|buildings?|skyscrapers?|houses?|facades?|downtown|traffic|pedestrians?|gta|open[- ]world|shohor|rasta|dalan|bari ?ghor)\b|শহর|রাস্তা|দালান/iu;
const LOOKS = /\b(?:graphics?|visuals?|realistic|reali[sz]m|looks?|ugly|beautiful|shundor|sundor|kharap)\b|গ্রাফিক্স|সুন্দর/iu;
const PLAY = /\b(?:games?|khela|gta|open[- ]world|driv(?:e|ing)|simulator|walk(?:ing)? (?:around|through)|three\.?js|webgl|3\s?-?d)\b|গেম|খেলা|থ্রি\s?-?ডি/iu;
const BROWSER = /\b(?:browser|web|html|three\.?js|webgl|javascript|js|vite)\b|ব্রাউজার|ওয়েব/iu;
const THREE = /(?:\bfrom\s*|\bimport\s*\(?\s*|^\s*)["']three["']|\bthree(?:\.module)?(?:\.min)?\.js\b/m;
const SKIP = new Set(['node_modules', 'vendor', 'dist', 'build', 'assets', 'public', 'tests', 'test']);

/** The game's own code: script and page files in the first folders, without packages. */
function codeOf(projectDir) {
  const out = [], walk = (dir, deep) => {
    let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (out.length >= 60) return; const at = path.join(dir, e.name);
      if (e.isDirectory()) { if (deep < 3 && !e.name.startsWith('.') && !SKIP.has(e.name)) walk(at, deep + 1); continue; }
      if (!/\.(?:html?|[cm]?jsx?|tsx?)$/i.test(e.name) || KITS[e.name]) continue;
      try { if (fs.statSync(at).size < 400_000) out.push(fs.readFileSync(at, 'utf8')); } catch { /* gone */ }
    }
  };
  if (projectDir) walk(projectDir, 0);
  return out;
}

/** What the project is: { three: uses three.js, town: its code builds one, kit: uses the kit already }. */
function project(projectDir) {
  const code = codeOf(projectDir), three = code.some((c) => THREE.test(c));
  return { three, kit: code.some((c) => USES.test(c)), town: three && code.some((c) => /\b\w*(?:building|facade|skyscraper|sidewalk|cityBlock)\w*\b/i.test(c)) };
}

/** Whether this request is helped by the kit. */
function wanted(text, now = { three: false, town: false, kit: false }) {
  const t = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  if (ELSEWHERE.test(t) && !/\bthree\.?js\b|\bwebgl\b/i.test(t)) return false;
  if (now.three) return TOWN.test(t) || ((now.town || now.kit) && LOOKS.test(t));
  return TOWN.test(t) && PLAY.test(t) && (BROWSER.test(t) || /\b3\s?-?d\b/i.test(t));
}

const told = (session, mark = MARK) => (session.data.messages || []).some((m) => Array.isArray(m.content) && m.content.some((b) => (b.type === 'text' ? String(b.text) : b.type === 'tool_result' && typeof b.content === 'string' ? b.content : '').includes(mark)));
function notesFor(session, text) {
  const t = String(text || ''); if (!TOWN.test(t) && !LOOKS.test(t)) return '';
  return wanted(t, project(session.data.projectDir)) && !told(session) ? NOTES : '';
}

/** A file that imports the kit gets it beside itself; one that builds its houses out of bare boxes is told of the kit, once. */
function deliver(projectDir, file, session = null) {
  if (!/\.(?:html?|[cm]?jsx?|tsx?)$/i.test(file)) return '';
  const from = path.resolve(projectDir, file); let code; try { code = fs.readFileSync(from, 'utf8'); } catch { return ''; }
  const own = KITS[path.basename(file)];
  if (own) {
    // A model that had read the notes wrote a kit of its own under this name, 1,132 lines, and the ready one never came.
    const kit = fs.readFileSync(own.from); if (!session || !told(session, own.mark) || kit.equals(fs.readFileSync(from))) return '';
    fs.writeFileSync(from, kit);
    return `\n[DROPs] ${path.basename(file)} is the ready kit of DROPs and is not written or changed by you: DROPs has put the real one there in place of your text. Import it and use it as its notes say.`;
  }
  const taken = [...new Set([...code.matchAll(TAKES)].map((m) => m[1]))];
  let text = ''; for (const src of taken) text += bring(projectDir, from, src, session);
  if (!USES.test(code)) {
    if (!session || session.data.cityAdvised || !/new\s+(?:THREE\.)?BoxGeometry\s*\(/.test(code) || !/\b\w*(?:building|skyscraper|facade)\w*\b/i.test(code)) return text;
    const now = project(projectDir); if (!now.three || now.kit || told(session)) return text;
    session.data.cityAdvised = true;
    return `${text}\n[DROPs] Houses out of bare boxes look like crates. Use the ready kit in place of your own buildings, streets, cars, people, lights and sky:\n${NOTES}`;
  }
  return text;
}

/** Puts one kit where the import of this file looks for it. */
function bring(projectDir, from, src, session) {
  const name = path.posix.basename(src).replace(/\.mjs$/, '.js'), own = KITS[name];
  if (/^(?:[a-z]+:|\/\/)/i.test(src)) return `\n[DROPs] Import it from a path in the project, such as "./${name}": there is none at that address.`;
  if (!/^[./]/.test(src)) return `\n[DROPs] Import it with a path, such as './${name}'.`;
  const at = src.startsWith('/') ? path.join(projectDir, src) : path.resolve(path.dirname(from), src), inside = path.relative(projectDir, at);
  if (inside.startsWith('..') || path.isAbsolute(inside)) return '';
  const kit = fs.readFileSync(own.from); let there = null; try { there = fs.readFileSync(at); } catch { /* not there yet */ }
  if (there?.equals(kit) || (there && !there.subarray(0, 40).includes(own.sign))) return '';
  fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, kit);
  return `\n[DROPs] ${inside.replace(/\\/g, '/')} (the ready kit) lies there now. Do not read or change it.${session && !told(session, own.mark) ? `\n${own.notes()}` : ''}`;
}

const NOTES = `${MARK}
Buildings with windows and shops, streets, trees, lamps, cars, people, sky, sun and night come from City3D, a ready kit: write import { createCity } from './${FILE}' in the game's module and DROPs puts the file there by itself: never write or change city3d.js. It needs your three.js (0.150 or newer) and no downloads. Do not build these out of boxes yourself, and take your own ones out when you bring it in.
Metres, y is up, streets lie at y 0, pavements at y 0.15. Cars and people look along +z (object.rotation.y turns them).
const city = createCity(THREE, { scene, renderer, seed: 7 });
city.light({ hour: 15, distance: 420 })  sun with shadows, sky, fog, reflections, lamps. Take out your own lights, sky, fog and background. city.setHour(21.5) changes the time; windows and lamps shine at night
const t = city.town({ columns: 5, rows: 5, block: 66, road: 14, kinds: (c, r) => 'shops' })  a whole town round 0, 0. kinds may be left out. Streets run at x and z = (i - columns / 2) * t.step, i = 0 ... columns; drive 3.3 m right of the middle, walk 1.5 m inside a block's edge
  or piece by piece: city.block({ x, z, width, depth, kind, floors: [3, 7] })  kind: shops downtown homes industry park plaza
  const r = city.road({ x1, z1, x2, z2, width }); city.lines(r)   city.pavement({ x, z, width, depth })   city.prop('tree'|'lamp'|'bench'|'bin'|'hydrant'|'post'|'signal', x, z, turn)
  city.building({ x, z, width, depth, floors, style, shops: true, color })  style: brick stone glass plaster metal
city.finish()  once, after the last of these: only then is the town drawn
city.colliders = [{ minX, maxX, minZ, maxZ, height }] and city.blocked(x, z, radius) for walking and driving
const car = city.car({ kind: 'sedan'|'hatch'|'suv'|'sport'|'van'|'taxi'|'police', color }); scene.add(car.object); each frame car.update(metres driven since the last frame, steering -1..1, { brake, siren, dt })
const man = city.person({ top: '#2e4a63', trousers, skin, hair, woman: false }); scene.add(man.object); each frame man.update(dt, speed in m/s) walks, runs and stands still. Use it for the player too. Moving object.position is your part
each frame before renderer.render: city.update(dt, player.object)  keeps shadows and lamps near the player
Up to about 40 cars and 40 people at a time; put those far behind the player to a new place ahead.
Your part is the game: control, camera, traffic, missions, the map and the menus. Look at it from eye height in a street, by day and at night.`;

module.exports = { wanted, project, notesFor, deliver, NOTES, KIT, FILE, MARK };
