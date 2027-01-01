'use strict';
// A 3D website: when one is wanted, what the model gets for it, and how the finished one is checked. The kit itself is
// src/web3d/scene3d.js: one file that goes beside the page. The model never has to know that it exists; DROPs decides.
const fs = require('fs'), path = require('path');

const KIT = path.join(__dirname, '..', 'web3d', 'scene3d.js'), FILE = 'scene3d.js', MARK = '[DROPs: 3D on a web page]';
const USES = /<script\b[^>]*\bsrc\s*=\s*["']([^"']*scene3d\.js)(?:[?#][^"']*)?["']/i;

const THREE_D = /(?<![\w-])3\s?-?d(?![\w])|\bthree\.?js\b|\bwebgl\b|\bthree[- ]dimensional\b|ত্রিমাত্রিক|থ্রি\s?-?ডি|[৩3]\s?-?ডি/iu;
// Said without the word: the page takes a thing apart while scrolling, or lets it be turned round.
const SHOWN = new RegExp([
  String.raw`\b(?:scroll\w*)\b[^.\n]{0,60}\b(?:khul\w*|ure|jora|bhag|assemble\w*|disassemble\w*|explod\w*|comes? (?:apart|together)|takes? apart|opens? up|fly|flies)\b`,
  String.raw`\b(?:khul\w*|assemble\w*|explod\w*|comes? (?:apart|together)|opens? up|parts? (?:fly|flies))\b[^.\n]{0,60}\b(?:scroll\w*)\b`,
  String.raw`\b(?:ghuriye|ghuraiya|ghuraye)\b[^.\n]{0,24}\b(?:dekh\w*)\b`, String.raw`\b360\s?(?:°|degree|deg|view)`, String.raw`\b(?:rotate|spin|turn) (?:it|the \w+) (?:around|round|with the mouse|by dragging)\b`,
  'স্ক্রল[^।\\n]{0,60}(?:খুল|উড়ে|উড়ে|জোড়া|জোড়া)', 'ঘুরিয়ে[^।\\n]{0,24}দেখ',
].join('|'), 'iu');
const REFUSED = /\b(?:no|not|without|never|remove|drop)\b[^.,;\n]{0,16}\b3-?\s?d\b|\b3-?\s?d\b[^.,;\n]{0,24}\b(?:na|nah|chara|chhara|lagbe na|dorkar nai|bad dao|muche|soriye)\b|(?:থ্রি\s?-?ডি|[৩3]\s?-?ডি|3D)[^।\n]{0,20}(?:ছাড়া|ছাড়া|বাদ|(?<![\p{L}\p{M}])না(?![\p{L}\p{M}]))/iu;
// 3D that is something else: programs with their own notes, printing, a chart, a small effect of CSS, a game.
const OTHER = /\b(?:blender|unity|unreal|godot|maya|houdini|3d[- ]?(?:print\w*|scan\w*|max|array|vector|matrix|points?|coordinates?|charts?|graphs?|plots?|buttons?|cards?|text|shadows?|borders?|icons?|effects?|touch|secure)|games?|khela|(?:charts?|graphs?|plots?)|stl|obj file)\b|গেম|খেলা/iu;
const PAGE = /\b(?:web ?sites?|sites?|landing|home ?page|web ?page|pages?|portfolio|web ?app|store|shop|html|section|hero|scroll\w*|browser|web)\b|ওয়েব|সাইট|পেজ|স্ক্রল/iu;

/** What the words say: true = a 3D page, false = no 3D, null = nothing about it. */
function said(text, hasPage = false) {
  const t = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  if (REFUSED.test(t)) return false;
  if (OTHER.test(t)) return null;
  if (!THREE_D.test(t) && !SHOWN.test(t)) return null;
  return PAGE.test(t) || hasPage ? true : null;
}

/** The pages of a small site that use the kit, or []. */
function pages(projectDir) {
  const found = [];
  for (const dir of ['', 'public', 'src', 'site', 'docs']) {
    let names; try { names = fs.readdirSync(path.join(projectDir, dir)); } catch { continue; }
    for (const n of names) if (/\.html?$/i.test(n) && found.length < 20) found.push(path.join(projectDir, dir, n));
  }
  return found;
}
const uses = (file) => { try { return USES.test(fs.readFileSync(file, 'utf8')); } catch { return false; } };
const told = (messages) => (messages || []).some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'text' && String(b.text).includes(MARK)));

/**
 * The notes for the kit when this request needs them; '' otherwise. By the words, by a page that uses the kit already, or
 * because the brief of a new page says that its visitor is helped by a thing that can be turned and opened.
 */
function notesFor(session, text, { brief = null } = {}) {
  const dir = session.data.projectDir, all = dir ? pages(dir) : [], word = said(text, all.length > 0);
  if (word === false) { session.data.web3d = false; return ''; }
  const mine = all.some(uses), wanted = word || mine || (brief?.scene === true && session.data.web3d !== false);
  if (!wanted || told(session.data.messages)) return '';
  session.data.web3d = true;
  return NOTES;
}

/** A page that asks for the kit gets it: the file is put beside it, or renewed when DROPs brings a newer one. */
function deliver(projectDir, file, session = null) {
  if (!/\.html?$/i.test(file)) return '';
  let html; const page = path.resolve(projectDir, file); try { html = fs.readFileSync(page, 'utf8'); } catch { return ''; }
  const src = USES.exec(html)?.[1];
  if (!src) {
    // The kit shows one thing on a page. A game has its own world, and a page with three.js beside it needs no other.
    const code = (html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || []).join('\n'), goal = String(session?.data?.lastUserGoal?.text || '');
    const elsewhere = /https?:\/\/[^"'\s]*\bthree\b/i.test(code) || (/\bfrom\s*["']three["']/i.test(code) && !/["']three["']\s*:/.test(code));
    if (!elsewhere || OTHER.test(goal) || session?.data?.web3dAdvised) return '';
    if (session) session.data.web3dAdvised = true;
    return `\n[DROPs] This page takes three.js from elsewhere. DROPs has a ready 3D kit that needs no internet: <script src="${FILE}"></script> (DROPs puts the file there). It has shapes, materials, trees, light and the scrolling story.\n${NOTES}`;
  }
  if (/^(?:[a-z]+:|\/\/)/i.test(src)) return `\n[DROPs] Write <script src="${FILE}"></script>: the kit lies beside the page, there is none at that address.`;
  const at = src.startsWith('/') ? path.join(projectDir, src) : path.resolve(path.dirname(page), src), inside = path.relative(projectDir, at);
  if (inside.startsWith('..') || path.isAbsolute(inside)) return '';
  const kit = fs.readFileSync(KIT); let there = null; try { there = fs.readFileSync(at); } catch { /* not there yet */ }
  if (there?.equals(kit) || (there && !there.subarray(0, 40).includes('Scene3D of DROPs'))) return '';
  fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, kit);
  return `\n[DROPs] ${inside.replace(/\\/g, '/')} (the 3D kit) lies beside the page now. Do not read or change it.`;
}

const NOTES = `${MARK}
This page gets its 3D from Scene3D, a ready kit: write <script src="${FILE}"></script> and DROPs puts the file there. Never load three.js or anything else from the internet, never write shaders, loops, lights, trees or ground yourself: the kit has them, also for phones.
Metres. y is up, the front of the thing looks along +z, x is its side. A shape stands with its middle at the place you give, a plate with its outline where you drew it.
const s = Scene3D.create('#stage', { look: 'jungle', road: 5, trees: 260, grass: 14000, clear: 5 })  looks: jungle day evening desert snow night studio (studio = plain, for devices, shoes, furniture: trees 0, grass 0, rocks 0)
Shapes (const { box, plate, tube, lathe, ball, bar, wheel, track, text, lamp, put, group, both, row } = Scene3D):
box([x, y, z], mat)  plate([[z, y], ...side outline], width, mat) = hull, car body, turret, wing: use it for every body, a box is never a body
tube(radius, length, mat, { end: radius at the far end, hole: inner radius, axis: 'x'|'y'|'z' })  lathe([[radius, height], ...from below], mat) = bottle, rocket, vase  ball(radius, mat, { stretch: [1, 1, 1] })  bar([[x, y, z], ...], radius, mat) = cable, rail, antenna
wheel(radius, width)  track(length, height, width, { wheels: 6 }) = crawler with its wheels, stands on y = 0  text('08', height, '#fff', { facing: '+x' })  lamp(radius, '#ffe2a8', { beam: 14 }) shines when lights are on, beam = metres of light along +z
put(shape, [x, y, z], [turn in degrees])  group(a, b, ...)  both((side) => put(wheel(.4, .2), [side * 1.2, .4, 1])) = left and right, side is 1 and -1  row(n, [step], (i) => shape)
mat = camo steel dark black rubber chrome gold copper brass rust leather cloth wood plastic white glass, or a colour '#c8102e' (paint)
s.add('name', shape, [x, y, z]) for every part that moves, opens or arrives on its own. Use 8 to 16 parts, each made of several shapes: edges, hatches, bolts, lamps, handles make it real.
s.story([ one entry for each section of the page, in order ]): { at: '#intro', camera: [7, 2.6, 8], aim: [0, 1.4, 0], text: 'left', look: 'evening', bring: ['seat', 'engine'], open: { side: { move: [2, 0, 0], turn: [0, 0, 0] } }, seeThrough: ['hull'], lights: true, blur: .5 }
  text = the side where the words of that section stand, the thing moves to the other side. bring = these parts fly in there and were not seen before. open stays open until a later entry says open: { side: {} }. seeThrough shows what is inside. blur makes what is behind soft.
s.setLook('snow') for buttons of the page that change colours and place. Dragging turns the thing already.
The page: <div id="stage"></div> first, then real <section id="..."> with real headings and text, each min-height 130vh or more, without a background of their own (the scene stands behind them); the words in a narrow column at the side named by text, readable on light and dark. Scripts at the end of body. 5 to 8 sections: the whole thing, two or three that open it and bring parts in, one at night with lights, the choice of looks, the end.
Example: s.add('hull', plate([[-3, .9], [3.1, .9], [3.5, 1.25], [2.6, 1.75], [-2.9, 1.75]], 2.2, 'camo')); s.add('tracks', both((d) => put(track(6.6, 1.15, .55), [d * 1.38, 0, 0]))); s.add('cannon', group(tube(.11, 3.6, 'camo', { hole: .06 }), put(tube(.16, .5, 'dark', { hole: .06 }), [0, 0, 1.7])), [0, 2.15, 2.9]);
DROPs opens the page afterwards, scrolls through every section and tells you what is hidden, floats or is too slow.`;

/** Runs inside the page: what the kit itself finds wrong, and how long one picture takes. */
const probe = () => { const s = /** @type {any} */ (globalThis).__scene3d; if (!s) return /** @type {any} */ (globalThis).Scene3D ? { empty: true } : null; try { return { ...s.check(), ms: s.speed(12) }; } catch (e) { return { problems: [`the check of the scene failed: ${String(e).slice(0, 200)}`], steps: [] }; } };
/** What DROPs says about a page with the kit, as findings of its page check. */
function findings(got) {
  if (!got) return [];
  if (got.empty) return [{ severe: true, text: 'the 3D scene never started: Scene3D.create was not reached. Read the first error on the page' }];
  const out = (got.problems || []).slice(0, 10).map((text) => ({ severe: true, text: `3D: ${text}` }));
  // A computer without a graphics card says nothing about the page.
  if (got.ms > 40 && !got.weak) out.push({ severe: false, text: `3D: one picture takes ${got.ms} ms (${got.calls} drawing calls, ${got.triangles} triangles): fewer trees and grass, or fewer small shapes` });
  return out;
}

module.exports = { said, notesFor, deliver, findings, probe, pages, uses, NOTES, FILE, KIT, MARK };
