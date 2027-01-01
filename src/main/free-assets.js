// @ts-check
'use strict';
// Ready models, surfaces and skies from Poly Haven (all CC0: free for everything, no name needed). A small model cannot
// shape a street lamp that looks real, but it can place one. Without this it guessed addresses, and the browser saves one
// file at a time while a model comes as five.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const net = require('./tools-net');

const API = 'https://api.polyhaven.com';
const KINDS = { model: 'models', texture: 'textures', sky: 'hdris' };
const FILE_MAX = 60 * 1024 * 1024, ALL_MAX = 150 * 1024 * 1024;
const SIZES = ['1k', '2k', '4k'];
const PLAIN = /\.(?:jpg|png|exr|hdr|fbx|gltf|bin)$/;

const DEF = {
  name: 'free_asset',
  description: `Ready-made realistic 3D models, surface textures and skies (Poly Haven, CC0: free for any use). Use it for games and 3D scenes before you model anything yourself: props, furniture, plants, rocks, walls, ground, light from the sky.
Actions: search {kind, query} lists what is there, with real size and triangles; get {ids, size?, folder?} saves up to 8 with all their pictures into the project; remove {ids} takes away the ones the scene does not need, all in one call. Search with one or two plain English words ("street lamp", "brick wall", "night city"), try another word when nothing fits. What the scene is about (its hero, its place) may not be there: build that yourself.`,
  input_schema: { type: 'object', properties: {
    action: { type: 'string', enum: ['search', 'get', 'remove'] },
    kind: { type: 'string', enum: Object.keys(KINDS), description: 'For search: model, texture (wall, ground, cloth ...) or sky (light and background)' },
    query: { type: 'string' },
    id: { type: 'string', description: 'For get: one id from the search' },
    ids: { type: 'array', items: { type: 'string' }, description: 'For get: ids from the search, all in one call. For remove: the folders of the assets' },
    size: { type: 'string', enum: SIZES, description: 'Of the pictures. Default 1k for models, 2k for textures and skies' },
    folder: { type: 'string', description: 'Default Assets/FreeAssets in a Unity project, else assets' },
  }, required: ['action'] },
};

const real = async (/** @type {string} */ url, /** @type {{ signal?: AbortSignal, max?: number }} */ { signal, max = 20 * 1024 * 1024 } = {}) => {
  const r = await net.safeFetch(url, { signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(120000)]), headers: { 'user-agent': 'DROPs-Agent/2 (+desktop coding agent)' }, maxBytes: max });
  if (r.status !== 200) throw new Error(`Poly Haven answered ${r.status} for ${new URL(url).pathname}.`);
  return r.bytes();
};
const json = async (get, url, opts) => JSON.parse((await get(url, opts)).toString('utf8'));

const TOO_HEAVY = 500_000;
const lists = new Map();
async function list(kind, get, signal) {
  const old = lists.get(kind);
  if (old && old.get === get && Date.now() - old.at < 3600_000) return old.all;
  const all = await json(get, `${API}/assets?t=${KINDS[kind]}`, { signal });
  lists.set(kind, { at: Date.now(), all, get });
  return all;
}

const wordsOf = (/** @type {string} */ s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/(?:es|s)$/, '') : w));
/** The best hits first: a word in the name counts more than one in the tags, and one in the description least. */
function rank(all, query) {
  const asked = [...new Set(wordsOf(query))];
  const hits = [];
  for (const [id, a] of Object.entries(all)) {
    const name = wordsOf(`${id} ${a.name}`), tags = wordsOf([...(a.tags || []), ...(a.categories || []), a.category || ''].join(' ')), text = wordsOf(a.description);
    let score = 0, found = 0;
    for (const w of asked) {
      const s = name.includes(w) ? 6 : tags.includes(w) ? 3 : text.includes(w) ? 1 : name.some((n) => n.startsWith(w) || (n.length > 3 && w.startsWith(n))) ? 1 : 0;
      if (s) found++;
      score += s;
    }
    if (found) hits.push({ id, a, score: score + found * 10, found });
  }
  // A tree of 4.6 million triangles stood first for "tree", and a model asked for it: too heavy to move goes to the end.
  const heavy = (h) => Number(h.a.polycount > TOO_HEAVY);
  hits.sort((x, y) => heavy(x) - heavy(y) || y.score - x.score || (y.a.download_count || 0) - (x.a.download_count || 0));
  return { hits, asked: asked.length };
}

const metres = (d) => (Array.isArray(d) && d.length ? `${d.map((n) => (n / 1000).toFixed(2)).join(' x ')} m` : '');
async function search(input, { get = real, signal } = /** @type {any} */ ({})) {
  const kind = KINDS[input.kind] ? input.kind : 'model';
  if (!wordsOf(input.query).length) throw new Error('search needs a query of one or two English words, for example "street lamp".');
  const { hits, asked } = rank(await list(kind, get, signal), input.query);
  if (!hits.length) return `Nothing for "${input.query}" among the ${kind}s. Try another word (what it is made of, a simpler name), or build it yourself.`;
  const best = hits.slice(0, 12), whole = best.some((h) => h.found === asked);
  return `${hits.length} ${kind}${hits.length === 1 ? '' : 's'} for "${input.query}"${whole ? '' : ' (none has all the words)'}, best first:\n`
    + best.map(({ id, a }) => `- ${id}: ${[metres(a.dimensions), a.polycount ? `${a.polycount} triangles${a.polycount > TOO_HEAVY ? ' (TOO HEAVY for anything that moves: only for a still picture)' : a.polycount > 150000 ? ' (HEAVY: at most one or two of these in a game scene)' : ''}` : '', (a.tags || []).slice(0, 5).join(', ')].filter(Boolean).join(' | ')}`).join('\n')
    + '\nSave one with {"action":"get","id":"..."}. The names say little: look at it in the scene after placing it.';
}

const isUnity = (root) => fs.existsSync(path.join(root, 'Assets')) && fs.existsSync(path.join(root, 'ProjectSettings'));

/** Which files one asset needs: [{ rel, url, size, md5 }]. For Unity the FBX, with the plain pictures of the glTF set. */
function filesOf(id, files, size, unity) {
  const out = [], add = (rel, f) => { if (f?.url && !out.some((x) => x.rel === rel)) out.push({ rel, url: f.url, size: Number(f.size) || 0, md5: String(f.md5 || '') }); };
  const at = (o) => o?.[size] || o?.['1k'] || o?.['2k'];
  const base = (f) => decodeURIComponent(new URL(f.url).pathname.split('/').pop() || '');
  const gltf = at(files.gltf)?.gltf, fbx = at(files.fbx)?.fbx;
  let kind = 'texture';
  // A surface has a small ball as its model: its pictures are what is wanted.
  if (gltf && /\/Textures\//.test(gltf.url)) kind = 'texture';
  else if (files.hdri) { kind = 'sky'; const f = at(files.hdri)?.hdr; if (f) add(base(f), f); }
  else if (gltf || fbx) {
    if (fbx && (unity || !gltf)) {
      kind = 'model'; add(base(fbx), fbx);
      const pictures = Object.entries(gltf?.include || fbx.include || {}).filter(([k]) => !/\.bin$/.test(k));
      for (const [k, f] of pictures) add(k, f);
      for (const [k, f] of Object.entries(fbx.include || {})) if (/opacity|emi(?:ssive|ssion)/i.test(k)) add(k, f);
    } else { kind = 'model'; add(base(gltf), gltf); for (const [k, f] of Object.entries(gltf.include || {})) add(k, f); }
  }
  if (kind === 'texture') for (const map of ['Diffuse', 'nor_gl', 'arm', 'Rough', 'AO', 'Displacement']) {
    if (map !== 'arm' && files.arm && (map === 'Rough' || map === 'AO')) continue; // the same, in one picture
    const f = at(files[map]);
    if (f) add(base(f.jpg || f.png), f.jpg || f.png);
  }
  return { kind, files: out };
}

/** Paths and addresses come from outside: only pictures and models, only from the library's own host, only below the folder. */
function checked(list) {
  let all = 0;
  for (const f of list) {
    const u = new URL(f.url);
    if (u.protocol !== 'https:' || u.hostname !== 'dl.polyhaven.org') throw new Error(`Refused a file from ${u.hostname}.`);
    if (!/^[\w][\w .-]*(?:\/[\w][\w .-]*)*$/.test(f.rel) || f.rel.includes('..') || !PLAIN.test(f.rel)) throw new Error(`Refused the file name ${f.rel}.`);
    if (f.size > FILE_MAX) throw new Error(`${f.rel} is ${Math.round(f.size / 1e6)} MB. ${/\.(?:fbx|bin)$/.test(f.rel) ? 'That is its shape, the same in every size: take another asset with fewer triangles.' : 'Take a smaller size.'}`);
    all += f.size;
  }
  if (all > ALL_MAX) throw new Error(`This is ${Math.round(all / 1e6)} MB in all. Take a smaller size.`);
  return all;
}

const mapsNote = (rels) => {
  const has = (re) => rels.find((r) => re.test(r));
  const arm = has(/_arm_/), nor = has(/_nor_gl_/), clear = has(/opacity/);
  return [has(/_diff(?:use)?_|_col_/) && `colour: ${has(/_diff(?:use)?_|_col_/)}`, nor && `normal map (OpenGL, right for Unity and Blender): ${nor}`,
    arm && `${arm}: red = shadow in corners (AO), green = roughness, blue = metal. In Unity smoothness is 1 - roughness`, clear && `see-through parts: ${clear}`].filter(Boolean);
};

/** What was gathered so far: one folder for each asset. */
function gathered(/** @type {string} */ dir) {
  let bytes = 0;
  const ids = [];
  try {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      ids.push(d.name);
      for (const f of fs.readdirSync(path.join(dir, d.name), { withFileTypes: true, recursive: true })) if (f.isFile()) bytes += fs.statSync(path.join(f.parentPath, f.name)).size;
    }
  } catch { /* nothing there yet */ }
  return { ids, bytes };
}
// A small model went on gathering: 53 assets and 449 MB for one village street.
const ENOUGH = 25, SCENE_MAX = 600 * 1024 * 1024;

/** Reads what one asset consists of, before anything is saved, so that the question to the user names the files and their size. */
async function plan(root, input, { get = real, signal, resolve } = /** @type {any} */ ({})) {
  const id = String(input.id || '').trim();
  if (!/^\w{2,80}$/.test(id)) throw new Error('get needs the id from a search, for example "street_lamp_01".');
  let files;
  try { files = await json(get, `${API}/files/${id}`, { signal }); } catch (e) { if (signal?.aborted) throw e; throw new Error(`There is no asset "${id}" (${/** @type {Error} */ (e).message}). Search first and copy the id exactly.`, { cause: e }); }
  const unity = isUnity(root), surface = filesOf(id, files, '1k', unity).kind !== 'model';
  const size = SIZES.includes(input.size) ? input.size : surface ? '2k' : '1k';
  const { kind, files: need } = filesOf(id, files, size, unity);
  if (!need.length) throw new Error(`"${id}" has no files DROPs can use.`);
  const bytes = checked(need);
  const folder = `${String(input.folder || (unity ? 'Assets/FreeAssets' : 'assets')).replace(/\\/g, '/').replace(/\/+$/, '')}/${id}`;
  if (unity && !/^Assets\//.test(folder)) throw new Error('In a Unity project the folder must be below Assets, or Unity does not see the files.');
  const there = need.every((f) => { try { return fs.statSync(resolve(`${folder}/${f.rel}`)).size === f.size; } catch { return false; } });
  const before = gathered(path.dirname(resolve(folder)));
  if (!there && before.bytes + bytes > SCENE_MAX) throw new Error(`There are already ${before.ids.length} assets here, ${Math.round(before.bytes / 1e6)} MB: too much for one scene. Use what is there, or take away what the scene does not need first (action remove).`);
  return { id, kind, size, unity, folder, bytes, need, there, before };
}

const AT_ONCE = 8;
/** Several ids in one call, the way a model asks: what can be had is planned, and what cannot is named with its reason. */
async function planMany(root, input, opts) {
  const asked = [...new Set([...(Array.isArray(input.ids) ? input.ids : String(input.ids || '').split(/[\s,]+/)), input.id].map((x) => String(x || '').trim()).filter(Boolean))];
  if (asked.length < 2) { const p = await plan(root, { ...input, id: asked[0] }, opts); return { all: [p], failed: [] }; }
  const all = [], failed = asked.slice(AT_ONCE).map((id) => `${id}: at most ${AT_ONCE} in one call`); let bytes = 0, first = null;
  for (const id of asked.slice(0, AT_ONCE)) {
    try {
      const p = await plan(root, { ...input, id }, opts);
      if (!p.there && p.before.bytes + bytes + p.bytes > SCENE_MAX) throw new Error('too much for one scene together with the others');
      if (!p.there) { p.before = { ...p.before, ids: [...p.before.ids, ...all.filter((x) => !x.there).map((x) => x.id)] }; bytes += p.bytes; }
      all.push(p);
    } catch (e) { if (opts?.signal?.aborted) throw e; first ||= e; failed.push(`${id}: ${/** @type {Error} */ (e).message}`); }
  }
  if (!all.length) throw first;
  return { all, failed };
}
async function saveMany({ all, failed }, opts) {
  const said = [], lost = [...failed];
  for (const p of all) {
    try { said.push(await save(p, opts)); } catch (e) { if (opts?.signal?.aborted || all.length === 1) throw e; lost.push(`${p.id}: ${/** @type {Error} */ (e).message}`); }
  }
  if (!said.length) throw new Error(`Nothing was saved. ${lost.join('; ')}`);
  return said.join('\n\n') + (lost.length ? `\n\nNot saved: ${lost.join('; ')}` : '');
}

async function save(p, { get = real, signal, resolve, snapshot } = /** @type {any} */ ({})) {
  if (p.there) return `${p.id} is already in ${p.folder}, nothing was downloaded. Use it from there.`;
  // All first, then written: a lost connection leaves no half model behind.
  const got = [];
  for (let i = 0; i < p.need.length; i += 4) {
    got.push(...await Promise.all(p.need.slice(i, i + 4).map(async (f) => {
      const data = await get(f.url, { signal, max: FILE_MAX });
      if (f.md5 && crypto.createHash('md5').update(data).digest('hex') !== f.md5) throw new Error(`${f.rel} arrived damaged. Try again.`);
      return { f, data };
    })));
  }
  signal?.throwIfAborted();
  for (const { f, data } of got) {
    const abs = resolve(`${p.folder}/${f.rel}`);
    await snapshot?.(abs);
    await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    await fs.promises.writeFile(abs, data);
  }
  const rels = p.need.map((f) => f.rel), main = rels.find((r) => /\.(?:fbx|gltf|hdr)$/.test(r));
  return `Saved ${p.id} (${p.kind}, CC0) in ${p.folder}, ${(p.bytes / 1e6).toFixed(1)} MB:\n${rels.map((r) => `- ${r}`).join('\n')}`
    + `${p.before.ids.length + 1 > ENOUGH ? `\n[DROPs] That makes ${p.before.ids.length + 1} assets. One scene needs about 15 to ${ENOUGH}: stop gathering unless something named in the request is still missing, and go on with the work.` : ''}`
    + `${main ? `\nOpen ${p.folder}/${main}.` : ''}${mapsNote(rels).length ? `\nPictures:\n- ${mapsNote(rels).join('\n- ')}` : ''}`
    + `${p.unity ? '\nUnity: refresh the assets first. A model comes in without its pictures: make one material with the project\'s own shader, set the pictures, mark the normal map as Normal map, and put it on the model.' : ''}`;
}

/** Every file the library has for an asset, in any size: its own name and its size. */
function known(files) {
  const all = new Set();
  const walk = (o, name) => {
    if (!o || typeof o !== 'object') return;
    if (typeof o.url === 'string') { const n = Number(o.size); all.add(`${path.posix.basename(name)}|${n}`); all.add(`${decodeURIComponent(o.url.split('/').pop() || '')}|${n}`); }
    for (const [k, v] of Object.entries(o)) walk(v, k);
  };
  walk(files, '');
  return all;
}
/** What in the folder of an asset is not exactly a file of the library ('' = nothing). Unity's own .meta files do not count. */
function foreign(dir, ours) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const abs = path.join(f.parentPath, f.name), rel = path.relative(dir, abs).replace(/\\/g, '/');
    if (f.isSymbolicLink()) return rel;
    if (f.isFile() && !f.name.endsWith('.meta') && !ours.has(`${f.name}|${fs.statSync(abs).size}`)) return rel;
  }
  return '';
}
/** Whether a folder looks like one that free_asset filled, told here on the computer: an own folder's name is never sent out. */
function fetched(dir) {
  const id = path.basename(dir);
  try { return /^\w{2,80}$/.test(id) && fs.readdirSync(dir).some((n) => n.startsWith(`${id}_`) && /_[124]k\.\w+$/.test(n)); } catch { return false; }
}
/** Assets DROPs fetched can be fetched again, so they may go without the care a file of the user needs. Anything else stays. */
async function planRemove(root, input, { get = real, signal, resolve } = /** @type {any} */ ({})) {
  const ids = [...new Set((Array.isArray(input.ids) ? input.ids : [input.ids || input.id]).map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 100);
  if (!ids.length) throw new Error('remove needs ids, for example {"action":"remove","ids":["old_tyre","fern_02"]}.');
  const folder = String(input.folder || (isUnity(root) ? 'Assets/FreeAssets' : 'assets')).replace(/\\/g, '/').replace(/\/+$/, '');
  const kept = [], go = [];
  for (let i = 0; i < ids.length; i += 6) await Promise.all(ids.slice(i, i + 6).map(async (id) => {
    const dir = /^\w{2,80}$/.test(id) ? resolve(`${folder}/${id}`) : '';
    const st = dir && fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!st || !st.isDirectory()) { kept.push(`${id}: is not in ${folder}`); return; }
    let ours;
    try { ours = known(await json(get, `${API}/files/${id}`, { signal })); } catch { signal?.throwIfAborted(); kept.push(`${id}: the library could not say that it is its own`); return; }
    const other = foreign(dir, ours);
    if (other) kept.push(`${id}: ${other} is not from the library, or was changed`);
    else go.push({ id, dir, ours });
  }));
  go.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  if (!go.length) throw new Error(`Nothing was removed. ${kept.join('; ')}.`);
  return { folder, go, kept };
}
async function remove(p, { signal } = /** @type {any} */ ({})) {
  const gone = [], kept = [...p.kept];
  for (const { id, dir, ours } of p.go) {
    signal?.throwIfAborted();
    const other = foreign(dir, ours); // the user may have put something there while the question was open
    if (other) { kept.push(`${id}: ${other} is not from the library, or was changed`); continue; }
    await fs.promises.rm(dir, { recursive: true, maxRetries: 3 });
    await fs.promises.rm(`${dir}.meta`, { force: true });
    gone.push(id);
  }
  return `Removed ${gone.length} asset${gone.length === 1 ? '' : 's'}: ${gone.join(', ')}. ${gathered(path.dirname(p.go[0].dir)).ids.length} are left in ${p.folder}. "get" brings one back.${kept.length ? `\nStayed:\n- ${kept.join('\n- ')}` : ''}`;
}

module.exports = { planMany, saveMany, DEF, fetched, planRemove, remove, search, plan, save, rank, filesOf, checked, isUnity };
