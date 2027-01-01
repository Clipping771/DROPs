// Know-how for work in a 3D program reached over MCP (Blender, Unity, Unreal, Maya, ...), and DROPs' eyes during it.
// A small model can write the code but builds blind for many steps and forgets the craft that makes a model look finished.

const path = require('node:path');

const PROGRAM = /blender|unity|unreal|ue5|maya|houdini|cinema.?4d|3ds.?max|godot/i;

const NOTES = `Good 3D work, in this order:
1. Plan before the first mesh: the real thing's proportions (length, height, width, where the wide and narrow places are, as numbers), then the parts with their sizes and what each one is fastened to. Rough shapes of ALL parts first, then look; then the right outlines, look; then details, materials, light and camera, look after each. What the picture shows decides, not the numbers you print.
2. One script per part group that first removes its own older objects and orphan data by name (never reset the program: that cuts the connection), then builds them: running it again must never leave things twice. Save the file after every stage.
3. Outlines: a body that flows (vehicle, creature, person, bottle) is ONE mesh made of cross-sections: rings with the same number of points, placed along its length, bridged with quads, then Mirror and Subdivision Surface. Stuck-together boxes, balls and cylinders look like a toy. Shape the rings by real proportions, and more rings where the form turns.
4. Edges: nothing real is razor sharp. Bevel (small width, 2 to 3 segments, limited by angle) and smooth shading by angle on hard parts; at least 32 sides on round things one sees closely.
5. Parts lying on others need thickness and stand at least 2 mm proud; faces in the same plane flicker, sunk parts vanish. A strip on a curve uses the same curve with a larger radius. A curved cover (lid, roof, hood, canopy) is open at both ends until it gets end walls: make them together with it, and look at it from the side.
6. A face may only name points that exist (0 to count - 1, never -1): a wrong number closes the whole program at the next step. After making a mesh from lists of points and faces call its check at once (Blender: mesh.validate()) before any modifier or operator. Then merge doubles, recalculate normals outside, no loose points. Parent with the inverse matrix kept, so nothing jumps.
7. Small repeated parts (rivets, spokes, bolts) go into one object per group: a short scene list stays readable.
8. Materials: every kind of matter its own, clearly different in brightness, colour and roughness (metal: metallic 1). Unwrap each part (the same UV layer name on all parts that will be joined, or some lose their texture), and give the texture the same real-world scale on all parts, grain along the length: a stretched texture ruins the best shape. Roughness and normal maps are non-colour data. A texture painted in code must be packed, or saved as a PNG and loaded from there, right after its pixels are written: otherwise it can turn black later. A height map only as bump: real displacement on a game model tears edges and swallows thin parts.
9. Work in the running program through its tools, not in a second hidden copy started from the shell: only there you and the user see the scene. A long build goes in as several calls, so that one mistake does not cost everything.
10. Picture: compute the camera distance from the bounding box so that the whole object fills 60 to 80 percent; a three-quarter view a little above; a strong key light, a weak fill, a light from behind, a plain ground. Neither burnt out nor dark. Make the ground last and at most 5 times as wide as the object: a huge one turns the object into a speck in every picture. Use the fast renderer while building.
11. Something small that fails twice (a texture, a file setting): take another way instead of a third test. What the user sees comes first.
12. Lighter versions, export and cleaning only when the full model looks right.`;

const KIT = `Ready building tools (tested, use them instead of writing these steps yourself): import drops_kit as kit. Metres and degrees. 'at' is the world place of the part's own origin; all other points are measured from there. Every tool applies scale, sets normals, smooth shading and UVs, and replaces an older object of the same name. Options for all shapes: into='Collection', material=, rot=(x,y,z), bevel=.
- kit.box(name, (x,y,z), at) | kit.panel(name, outline2D, thick, at, axis) plate of any outline | kit.lathe(name, [(radius, height),...], at, axis, sides=48, closed=False) anything round; closed=True for tyres and rings
- kit.loft(name, rings, at, subdiv=1, mirror='') flowing body; kit.ring(centre, width, height, axis='X', points=16, power=2.5) makes one cross-section (or give your own lists of points)
- kit.body(name, limbs, detail=.006) ONE skin for a person, animal, plant: limbs are chains of (x,y,z,r) or (x,y,z,r_side,r_depth), each starting inside the part it grows from, 6 or more stations for a torso, 5 for an arm or leg, one chain per finger | kit.cover(body, name, where=lambda x,y,z: ..., thick, material=) clothes, hair, armour that fit the skin | kit.rig(collection, {'Bone': (head, tail, 'Parent'), ...}) bones with weights
- kit.hull(name, stations, wheels=[(x, z, opening_radius)], windows=[(x0, x1), ...], screens=[(x0, x1), ...], doors=[(x0, x1), ...], material=) the whole body of a car, van, bus, truck cab or train as one skin along X, with wheel openings, real windows and pillars; stations = 7 or more of (x, half_width, bottom, belt, top, roof_half_width) from the real side view. Do not cut or stack a vehicle body yourself. Example, a small van 4 m long, front at +x: stations [(-2,.8,.4,1.05,1.7,.7),(-1.9,.86,.3,1.05,1.85,.74),(-1,.88,.24,1.05,1.9,.76),(.3,.88,.24,1.03,1.88,.74),(.8,.88,.24,1,1.7,.7),(1.4,.87,.25,.95,1.08,.7),(1.9,.82,.3,.85,.92,.66),(2,.76,.36,.78,.84,.6)], wheels [(1.3,.32,.38),(-1.25,.32,.38)], windows [(-1.7,-.6),(-.5,.35),(.43,1)], screens [(.55,1.3)], doors [(-.55,.4)]
- kit.tube(name, points, radius) | kit.strip(name, points, across, width, thick, out) band lying on a surface | kit.mesh(name, points, faces, at) free shape
- kit.cut(obj, tool_objects) takes shapes out: wheel arches, openings, and the thin joints between panels, doors, lids | kit.region(obj, outline2D, material, sink=.004, axis='Y', side='both') cuts an outline into a skin and gives it another material: windows in a cabin so that roof and pillars stay, stripes, soles | kit.wrap(part, onto, axis) bends a flat panel(..., cells=8) onto a curved skin: lamps, badges, plates
- Buildings and nature: kit.house(name, length, width, height, ridge, at, doors=[('front', middle, width, height)], windows=[('front', middle, bottom, width, height)], over=.4, wall_material=, roof_material=, wood_material=, slopes=2, turn=0) a whole simple house with door, shutters, rafters and tin roof, all in place: start every house with it, slopes=1 for a roof with one slope, and change it by calling it again | kit.wall(name, length, height, thick, at, axis, openings=[(middle, bottom, width, height)], gable=0, rough=.02, material=) one solid wall with real door and window holes, 'at' is the middle of its foot (z = 0 on the ground), axis is the direction it runs, rough for mud; kit.tin(name, length, run, low, high, at, axis, both=True, material=) a roof of wavy metal sheets; kit.palm(name, height, at, lean, turn, seed=) a coconut palm, another seed for another tree; kit.tree(name, height, at, width=, trunk=.28, seed=, colour=) a leafy tree with a thick crown, trunk=.02 height=1.4 a bush; kit.wood(name, [(x, y), ...], height=8, depth=10) a closed wood behind everything, in one call; kit.hut(name, across, height, top, at, door=(width, height), turn=, wall_material=, thatch_material=, wood_material=) a round hut with a thatched roof; kit.cart(name, at, length, width, wheel_size, material=, iron=) an ox cart; kit.wheel(name, across, at, spokes, material=, iron=) one wooden wheel; kit.person(name, height, at, turn, stride=.3, shirt=, trousers=, load=) a person with face, hands and clothes, walking (stride=0 stands) and kit.chicken(name, at, turn, pecking=, colour=) a hen; people on a road walk along it in Unity, hens peck
- A whole place outdoors, in this order: kit.land(name, (x, y) metres, roads=[([(x, y), ...], width)], flat=[(x, y, radius)], hills=.25, material=, road_material=, into='Ground') uneven ground with roads in it, flat where houses stand | the houses, each with at=(x, y, 0) inside a flat place (height 0 puts houses, trees, carts and people on the ground there) | kit.scatter(folder or object, name, count, (x0, y0, x1, y1), avoid=[(road points, width), (x, y, radius)], near=(road points, from, to), size_=(.8, 1.25), seed=) strews plants, stones or trees over the ground, hundreds at once | kit.place(name, x, y, turn=) moves one whole house, hut, cart or palm onto the ground there, kit.mend(name) puts pulled-off parts back | kit.scene() prints what stands where (DROPs tells you the changes by itself) | kit.drop('Ground', x, y) height of the ground there, for one thing you place yourself | kit.grass(name, (x0, y0, x1, y1), density=5, height=.45, dry=.5, avoid=, near=) thick grass where the eye stands near, height=1.2 dry=.8 for a field | kit.daylight(sky folder, height=28, turn=-50, warm=.45) photographed sky and sun | kit.view(path, eye, target, lens=35, like='reference.jpg') the picture from a standing person's eyes (1.6 m), compared with the wanted one in numbers: repair its biggest differences first. Short paths count from the project, kit.photo and kit.asset also take only the folder's name. Near the eye the eye sees most: put more plants and things there than far away
- Into Unity: kit.unity(project folder, 'Village') takes the whole scene over with materials, sun, sky, camera, colliders and distances for small things; its answer names the next command, with which Unity builds the scene (DropsScene.BuildAndTry, or menu DROPs > Build scenes), saves Assets/Scenes/Village.unity and plays it for some seconds. Trees, grass, people and hens made with the kit move by themselves and a player walks with W A S D: write no scripts for that. Art/Village-play.txt then says whether all of it works and how fast, Art/Village-play.png shows it. Never an .fbx by hand: it arrives without its materials
- End wall of a curved cover: kit.panel with the cover's own side outline (points along the curve, then straight back)
- kit.around(obj, count, axis, centre) spokes, bolts | kit.copies(obj, places) rivets | kit.twin(obj, new_name, axis='Y') other side | kit.hang(child, parent) | kit.move(what, (dx,dy,dz)) | kit.wipe(names)
- kit.surface(name, (r,g,b), metallic, roughness, wear=.08, bumps=.15, grain='even'|'brushed'|'fine', metres=1) material with packed colour, roughness and normal pictures | kit.photo(name, folder, metres=2) a real photographed material from a folder that free_asset saved: take it before kit.surface for walls, roofs, wood, ground | kit.tone(material or 'sky', saturation=, bright=, tint=) changes its colours | kit.match('reference.jpg') after kit.view: finds sky, light and the colours of the large surfaces by trying and measuring; do this before any kit.tone by hand | kit.spots({'Palm_L': (0.10, 0.80, 0.04), 'Road_1': (0.55, 1.0)}, horizon=0.55) with a wanted picture, before building: shares read off it (across, foot, top) become places and heights in metres, and the camera is set for kit.view(path, like='reference.jpg') | kit.asset(folder, name, at, turn, scale) brings in a downloaded model with its pictures; call it again for more copies, only=0, 1 .. for one kind out of a set of plants | kit.glass(name) | kit.paint(obj, material)
- At the end, in this order: kit.fit(collection, (x,y,z)) exact size, on the ground, centred; kit.lods(collection); kit.collision(collection) for game engines; kit.picture(collection, 'file.png', view=(1,-1.3,.55)) lights, camera, render; kit.save('file.blend', 'file.glb', collection, fbx='file.fbx'); the Studio stays in the scene, it is never in the .glb/.fbx. kit.size(what) gives (low, high, size).
kit.help('name') prints how a tool is called. A complicated body needs 8 or more rings of different width, height and centre, taken from the real outline.`;

/** True when a 3D program or a game engine is connected. */
const connected = (mcp) => [...(mcp?.servers || [])].some(([name, s]) => (!s?.status || s.status === 'connected') && (PROGRAM.test(name) || (s?.tools || []).some((/** @type {any} */ t) => PROGRAM.test(t.name))));

/** The craft notes for a server that drives a 3D program; '' for any other. */
function notesFor(server, tools = [], unity = null) {
  const engine = require('./craft-unity');
  if (engine.isEngine(server)) return `\n\n[DROPs: how to make a good game]\n${engine.NOTES}${engine.factsNote(unity)}`;
  if (!PROGRAM.test(server) && !tools.some((t) => PROGRAM.test(t.name))) return '';
  const library = tools.filter((t) => /(?:search|import|download|browse|get)\w*_(?:assets?|textures?|materials?|models?|hdris?)\b/i.test(t.name) && !/generat/i.test(t.name)).map((t) => `mcp__${server}__${t.name}`).slice(0, 6);
  return `\n\n[DROPs: how to get a finished look]\n${NOTES}${library.length ? `\nReady textures and models come through this server's own tools: ${library.join(', ')}. Use these before you download anything yourself. Things around the main object (plants, rocks, furniture, small props) can be ready models from there; build yourself what the user asked for.` : '\nReady surfaces, plants, rocks, furniture, small props and skies: the tool free_asset. Search there before you make one of these yourself; build yourself what the user asked for.'}${codeTool(tools, server) ? `\n\n${KIT}` : ''}`;
}

/**
 * The finished picture of kit.view goes to the model with the same answer, beside the wanted one: before, it saw the rough
 * view of the program and had to open the file. Only the small copy the kit itself writes is taken.
 */
function rendered(text) {
  const found = /^DROPS_VIEW (.+[\\/]drops_view\.jpg)\s*$/m.exec(String(text || ''));
  if (!found) return { text, image: null };
  const rest = text.replace(found[0], '').trimEnd();
  try {
    const fs = require('node:fs'), data = fs.readFileSync(found[1]);
    if (data.length > 4e6 || data[0] !== 0xff || data[1] !== 0xd8) return { text: rest, image: null };
    return { image: { media_type: 'image/jpeg', data: data.toString('base64') },
      text: `${rest}\n\n[DROPs] The finished picture is attached${/like the wanted picture/.test(rest) ? ', right; the wanted one is beside it, left. Name the two or three biggest differences you see (place and size of things, colours, light, what is missing), change those, then take it again' : ': look at it as a stranger would'}.` };
  } catch { return { text: rest, image: null }; }
}

/** Remembers how near each picture of kit.view came to the wanted one. */
function like(run, text) {
  if (!run) return;
  if (/change eye height or lens, not the points/.test(String(text || ''))) run.mcpPlaced = true; // kit.spots was used
  const hit = /^(\d{1,3}) of 100 like the wanted picture.*$/m.exec(String(text || ''));
  if (hit) (run.mcpLike ||= []).push({ score: Number(hit[1]), words: hit[0].slice(0, 900) });
}
/** What to say when the work ends with a picture far from the wanted one: as long as trying helps, or a way is untried. */
function likeNote(run) {
  const all = run?.mcpLike || [], last = all.at(-1), before = run?.mcpLikeSaid || { times: 0, tries: 0, best: 0 };
  if (!last || last.score >= 70 || before.times >= 3 || all.length === before.tries) return '';
  const best = Math.max(...all.map((l) => l.score)), rising = all.length === 1 || last.score - all.at(-2).score >= 3 || (before.times > 0 && best - before.best >= 3);
  if (run.mcpPlaced && (!rising || (all.length > 5 && !before.times))) return '';
  run.mcpLikeSaid = { times: before.times + 1, tries: all.length, best };
  return `[DROPs] The last picture is only ${last.words} ${all.length === 1 ? 'It was the first try.' : best - last.score >= 2 ? `Your best was ${best}: the last changes were a step back, undo what made it worse.` : rising ? `It rose from ${all.at(-2).score}, so trying still helps.` : 'More of the same colour changes will not help.'} ${run.mcpPlaced ? 'Change the biggest difference' : 'Things also stand in other places than in the wanted picture. Look at it, read off where its road, houses and trees touch the ground, call kit.spots({name: (across, foot, top)}, horizon), move yours there (kit.place, and kit.land again for a road through those points)'} and take the picture again. If the user limited the number of tries and it is used up, say the number and what differs instead.`;
}

const EVERY = 2;

/**
 * Counts the changes made through a server since the model last saw a picture of it. True when DROPs should show one.
 * @param {any} run
 */
function blind(run, server, { changed, saw, ms = 0 }) {
  const m = (run.mcpBlind ||= new Map());
  const at = m.get(server) || { n: 0, every: EVERY };
  m.set(server, at);
  if (saw) { at.n = 0; return false; }
  // A long build does the work of several steps in one call.
  if (changed) at.n += ms > 5000 ? EVERY : 1;
  return changed && at.n >= at.every;
}

/** True when a picture shows the very same as the last one: nothing visible has changed, so it is not sent again. */
function sameAsLast(run, server, image, kind = '') {
  const at = run.mcpBlind?.get(server);
  if (!at) return false;
  const s = require('./harness-discipline').screenStats(image.data);
  const now = require('node:crypto').createHash('sha1').update(s ? `${s.brightness} ${s.colors} ${s.flat}` : image.data).digest('hex');
  const last = (at.last ||= {}), same = last[kind] === now;
  last[kind] = now;
  at.same = same;
  return same;
}

/**
 * A ready material with a height map often arrives with real displacement switched on (up to centimetres). On a model with
 * few points that pushes whole faces out: straps, locks and rings disappear inside the wood and edges look torn, and the
 * numbers of the objects show nothing of it. Said with the call that brought such a material.
 */
function heightNote(run, tool, text) {
  if (!run || run.heightTold || !/import|download|texture|material|asset/i.test(tool) || !/\b(?:displacement|height)\b/i.test(text) || !/\bmaterial\b/i.test(text)) return '';
  run.heightTold = true;
  return `\n\n[DROPs] This material brings a height map, and real displacement is often switched on with it. On a game model it pushes whole faces out: thin parts vanish inside the neighbour and edges look torn. Switch it to bump only for every such material now, before you go on (Blender: for m in bpy.data.materials: m.displacement_method = 'BUMP'), again after each further import.`;
}

/** A slow picture (a heavy scene) and one that shows nothing new are taken less often. */
function took(run, server, ms) {
  const at = run.mcpBlind?.get(server);
  if (at) Object.assign(at, { n: 0, every: at.same ? Math.min(at.every * 2, 8) : ms > 15000 ? 5 : EVERY });
}

const PLAIN = ' It is shown without its materials on purpose: judge only the shape. Does the outline read as the real thing from every side, and does every part sit where it is fastened?';
const SHOWN = '\n\n[DROPs shows you the scene after your last steps] The picture is attached. Before the next step, name what is wrong in it: missing, floating, sunk, inside-out or doubled parts, wrong proportions, stretched or equal-looking materials. Repair that first, and only that: what is right stays as it is. If nothing is wrong, save and go on to what is still missing. If the object is small in the picture, look at it alone (its names as the target).';

/**
 * A step that starts a second, hidden copy of the program a connected server already drives. Said once per run:
 * nobody sees that work, neither the model nor the user, and the open scene stays old.
 */
function hiddenCopy(run, uses, servers) {
  if (!run || run.hiddenCopyTold || !run.mcpWorked) return '';
  for (const u of uses) {
    const cmd = /^(?:shell|powershell|start_process)$/.test(u.name) ? String(u.input?.command || '') : '';
    const program = /\b(blender|unity|unreal|maya|houdini|godot)\b/i.exec(cmd)?.[1]?.toLowerCase();
    if (!program || !/(?:^|\s)(?:-b|--background|-batchmode|--headless|-batch)(?=\s|$)/i.test(cmd)) continue;
    const server = [...servers].find(([name, s]) => s?.status === 'connected' && (name.toLowerCase().includes(program) || (s.tools || []).some((t) => t.name.toLowerCase().includes(program))));
    if (!server) continue;
    run.hiddenCopyTold = true;
    return `[DROPs] That ran in a second, hidden ${program}. The open one, connected as "${server[0]}", does not have this work, and no picture of it is shown to you. Go on in the open one through its tools (it can open the saved file), and look there.`;
  }
  return '';
}

/**
 * A Blender script written as a file, or run by a Python of its own, though Blender is there as a server: it builds
 * nothing in it. Said once per run, and not when the user wants a script or an add-on.
 */
function scriptBeside(run, uses, servers, asked = '') {
  if (!run || run.scriptBesideTold || /\b(?:script|add-?on|plugin|python)\b|\.py\b/i.test(String(asked || ''))) return '';
  const beside = uses.some((u) => {
    const i = u.input || {};
    if (u.name === 'write_file') return /\.py$/i.test(String(i.path || '')) && /\bimport bpy\b|\bbpy\.(?:ops|data|context)\b/.test(String(i.content || ''));
    return /^(?:shell|powershell|start_process)$/.test(u.name) && /\bpy(?:thon3?)?(?:\.exe)?\b[^\n]*\bbpy\b/i.test(String(i.command || ''));
  });
  const server = beside && [...servers].find(([, s]) => s?.status === 'connected' && (s.tools || []).some((x) => /blender|bpy/i.test(`${x.name} ${x.description || ''}`)) && codeTool(s.tools, 'blender'));
  const away = beside && !server && [...servers].find(([name, s]) => /blender/i.test(name) && s?.status === 'error');
  if (!server && !away) return '';
  run.scriptBesideTold = true;
  if (away) return `[DROPs] Blender is set up here as "${away[0]}" but not connected now, so nothing is built, and a script file is not what the user asked for. Tell the user in one or two sentences to open Blender, switch on its connection there and write "continue". Do not say that the model is made.`;
  const tool = codeTool(server[1].tools, server[0]);
  return `[DROPs] A script file builds nothing in the open Blender. It is connected as "${server[0]}": work there with its own tools (mcp__${server[0]}__…), and give building steps straight to ${tool.name}. Do not write or run Python files for it. If it answers that it is not connected, Blender is closed: tell the user to open it, and do not say that the model is made.`;
}

const list = (names) => names.slice(0, 8).join(', ') + (names.length > 8 ? ` and ${names.length - 8} more` : '');

/** What the measuring found, in words the model can act on; '' when nothing is wrong. */
function measured(m, last = true, projectDir = '') {
  if (!m || m.error) return '';
  const say = [];
  for (const g of m.loose || []) say.push(`${list(g.parts)}${g.more ? ` (+${g.more})` : ''}: touches nothing else${g.to ? `, ${g.gap_mm} mm away from ${g.to}` : ''}${g.move ? `. Nearest point: ${g.part} at world (${g.at.join(', ')}) must reach ${g.move.map((n) => (n >= 0 ? '+' : '') + n).join(', ')} m further in x, y, z` : ''}`);
  if (m.buried?.length) say.push(`cannot be seen or flicker, because the outer faces lie in or just under the neighbour (raise them at least 2 mm above it; fine only for what is meant to be hidden, like a body under clothes): ${m.buried.slice(0, 14).map((b) => `${b.part} (${b.share}% covered, by ${b.by})`).join(', ')}${m.buried.length > 14 ? ` and ${m.buried.length - 14} more` : ''}`);
  if (m.unsaved) say.push('nothing of this is saved in a file yet: save it now, and again after every stage, or a crash takes all of it');
  if (last && m.plain?.length > 2 && m.plain.length >= m.parts * 0.4) say.push(`${m.plain.length} of ${m.parts} parts are bare boxes with razor-sharp edges, which is what makes a model look like a toy: ${list(m.plain)}. Give each the shape and rounded edges of the real part`);
  const path = require('node:path'), away = m.file && projectDir ? path.relative(projectDir, m.file) : '';
  if (last && away && (away.startsWith('..') || path.isAbsolute(away))) say.push(`the file is saved outside the project, at ${m.file}. Save it in ${projectDir} and tell the user the full path`);
  // Small things only at the end: named in the middle of the work they draw a small model away from a shape that is still bad.
  if (last && m.lod?.length) say.push(`lighter versions that no longer match the full one (build them again from it, as the last step): ${m.lod.slice(0, 6).map((l) => `${l.name} is ${l.size.join(' x ')} m, ${l.full} is ${l.should.join(' x ')} m`).join('; ')}`);
  if (last && m.flat_uv?.length) say.push(`texture squeezed to a line, because the UVs of these faces have no area (unwrap them again): ${m.flat_uv.slice(0, 8).map((f) => `${f.part} (${f.faces} of ${f.of} faces)`).join(', ')}`);
  if (m.split?.length) say.push(`pulled apart, because a script moved the parent and its parts too: ${m.split.map((t) => `${t.parts} part${t.parts > 1 ? 's' : ''} of ${t.of} ${t.far} m off`).join(', ')}. kit.mend(name) puts them back, kit.place(name, x, y) moves the whole thing`);
  if (m.through?.length) say.push(`comes out through the roof: ${m.through.slice(0, 8).map((t) => `${t.part} stands ${t.up} m above ${t.roof}`).join(', ')}. Shorten, lower or turn it until it ends under the roof`);
  if (m.inside_out?.length) say.push(`faces point inwards: ${list(m.inside_out)}`);
  if (m.displaced?.length) say.push(`real displacement is on (thin parts vanish, edges tear; set displacement_method to 'BUMP'): ${list(m.displaced)}`);
  if (m.no_material?.length) say.push(`no material: ${list(m.no_material)}`);
  if (m.no_uv?.length) say.push(`no UV map: ${list(m.no_uv)}`);
  return say.length ? `[DROPs measured the open scene (${m.parts} parts${m.size ? `, ${m.size.join(' x ')} m without the ground` : ''})]\n- ${say.join('\n- ')}${say.length === 1 && m.unsaved ? '\nEverything else it can measure is right: no loose, sunk or inside-out part. Leave these parts as they are.' : '\nRepair what is not meant to be so: move or lengthen a loose part until it goes 1 to 2 mm into its neighbour.'}` : '';
}

/**
 * Lets a connected Blender measure its own scene with fixed code that changes nothing.
 * @returns {Promise<any>} null when the server has no such tool or it does not answer
 */
async function measure(mcp, server, signal, fullAuto = false) {
  const tool = codeTool(mcp?.servers?.get(server)?.tools, server);
  if (!tool) return null;
  // A tool that asks the user before every call is not used behind the user's back, not even to read.
  if (tool.annotations?.destructiveHint && !fullAuto) return null;
  const input = { code: require('./craft-3d-check') };
  if ((tool.inputSchema.required || []).some((k) => !(k in input))) return null;
  try {
    const res = await mcp.call(`mcp__${server}__${tool.name}`, input, signal);
    const at = String(res?.text || '').lastIndexOf('DROPS_CHECK ');
    if (res?.isError || at < 0) return null;
    return JSON.parse(res.text.slice(at + 12).split(/\r?\n/)[0]);
  } catch (e) {
    if (signal?.aborted) throw e;
    return null;
  }
}

/**
 * Blender opens in a grey view without materials: the user saw no colour on a coloured table and asked where it was.
 * At the finish every grey 3D view shows the materials, seen through no other change.
 */
async function showColours(mcp, server, signal, fullAuto = false) {
  const tool = codeTool(mcp?.servers?.get(server)?.tools, server);
  if (!tool || (tool.annotations?.destructiveHint && !fullAuto)) return false;
  const code = "import bpy\nif any(s.material for o in bpy.data.objects if o.type == 'MESH' for s in o.material_slots):\n    for w in bpy.context.window_manager.windows:\n        for a in w.screen.areas:\n            if a.type == 'VIEW_3D' and a.spaces.active.shading.type == 'SOLID':\n                a.spaces.active.shading.type = 'MATERIAL'\nprint('DROPS_VIEW ok')";
  try { return /DROPS_VIEW ok/.test((await mcp.call(`mcp__${server}__${tool.name}`, { code }, signal))?.text || ''); }
  catch (e) { if (signal?.aborted) throw e; return false; }
}

/** What stands in the open scene, for the design of something new: the meshes with their boxes, without DROPs' studio and the start cube. */
async function sceneList(mcp, server, signal, fullAuto = false) {
  const tool = codeTool(mcp?.servers?.get(server)?.tools, server);
  if (!tool || (tool.annotations?.destructiveHint && !fullAuto)) return [];
  const code = "import bpy, json\nfrom mathutils import Vector\nr = []\nfor o in bpy.context.scene.objects:\n    if o.type != 'MESH' or o.name.startswith('Studio_') or o.name == 'Cube': continue\n    c = [o.matrix_world @ Vector(v) for v in o.bound_box]\n    r.append({'name': o.name, 'lo': [round(min(p[i] for p in c), 3) for i in range(3)], 'hi': [round(max(p[i] for p in c), 3) for i in range(3)]})\nr.sort(key=lambda x: -sum(b - a for a, b in zip(x['lo'], x['hi'])))\nprint('DROPS_SCENE ' + json.dumps(r[:60]))";
  try {
    const text = String((await mcp.call(`mcp__${server}__${tool.name}`, { code }, signal))?.text || ''), at = text.lastIndexOf('DROPS_SCENE ');
    return at < 0 ? [] : JSON.parse(text.slice(at + 12).split(/\r?\n/)[0]);
  } catch (e) { if (signal?.aborted) throw e; return []; }
}

const BEHIND = 4, STILL = 3, COPY_MS = 3 * 60000;
/**
 * What stands in the open scene, told by the program instead of asked by the model: 20 of 34 steps of a small model only
 * looked around. The whole list at the first step and after the chat was shortened, then only the lines that changed.
 * @param {any} run
 * @returns {Promise<string>}
 */
async function standing(run, mcp, server, signal, { fullAuto = false, todos = /** @type {any[]} */ ([]), home = '', code: ran = '' } = {}) {
  const tool = codeTool(mcp?.servers?.get(server)?.tools, server);
  if (!run || !tool || (tool.annotations?.destructiveHint && !fullAuto)) return '';
  const name = `mcp__${server}__${tool.name}`, code = "import json, drops_kit as kit\nprint('DROPS_STANDS ' + json.dumps(kit._stands()))";
  let now;
  try {
    if (!run.mcpKit?.has(server)) await giveKit(run, mcp, server, name, signal, false, run.designSheet, home);
    const text = String((await mcp.call(name, { code }, signal))?.text || ''), at = text.lastIndexOf('DROPS_STANDS ');
    if (at < 0) return '';
    now = new Map(JSON.parse(text.slice(at + 13).split(/\r?\n/)[0]));
  } catch (e) { if (signal?.aborted) throw e; return ''; }
  const was = run.mcpStands; run.mcpStands = now;
  const things = [...now.keys()].filter((k) => !k.startsWith('~')).length;
  const lines = [...now].filter(([k, line]) => !was || was.get(k) !== line).map(([, line]) => line);
  const lost = was ? [...was].filter(([k]) => !now.has(k)).map(([, line]) => `gone: ${line.slice(0, 80)}`) : [];
  const change = [...lines, ...lost];
  if (change.length) {
    run.mcpStill = 0;
    // The user reads the plan to see how far the work is: twelve minutes of building stood at "0 of 4".
    const plan = todos.map((t) => t.status).join(), open = todos.find((t) => t.status === 'in_progress');
    run.mcpBehind = plan === run.mcpPlan ? (run.mcpBehind || 0) + 1 : 0; run.mcpPlan = plan;
    const behind = open && run.mcpBehind && run.mcpBehind % BEHIND === 0 ? `\n\n[DROPs] ${run.mcpBehind} steps built something, but the plan still says "${open.content}". If that is done, send todo_write together with your next call: it completed, the next one in_progress.` : '';
    const copy = home ? require('path').join(home, '.drops', '3d', 'autosave.blend') : '';
    if (!was && !things) return copy && require('fs').existsSync(copy) ? `\n\n[DROPs] The scene is empty. A copy of the last large scene of this project, which DROPs kept, is ${copy.replace(/\\/g, '/')}. Only if the order goes on with that scene: bpy.ops.wm.open_mainfile(filepath=...), then save it under its own name.` : '';
    // A small model saves at the end or never, and a crash took everything: a copy beside the project, never the user's own file.
    if (was && things > 4 && copy && Date.now() - (run.mcpCopied || 0) > COPY_MS) {
      run.mcpCopied = Date.now();
      try { await mcp.call(name, { code: `import drops_kit as kit\nkit._copy(${JSON.stringify(copy.replace(/\\/g, '/'))})` }, signal); } catch (e) { if (signal?.aborted) throw e; }
    }
    return `\n\n[DROPs: ${was ? 'what changed in the scene' : 'what stands in the scene now. DROPs tells you after every step what changed, so do not write code to list objects, places, sizes or materials'}]\n- ${change.slice(0, 40).join('\n- ')}${change.length > 40 ? `\n- and ${change.length - 40} more: kit.scene()` : ''}${behind}`;
  }
  // Colours, light, a picture and saving are work too, though nothing moves.
  if (/\bkit\.(?:tone|paint|photo|surface|daylight|view|picture|save|unity|lods|collision)\(|save_as_mainfile|save_mainfile|\.default_value\s*=|render\.render/.test(ran)) { run.mcpStill = 0; return ''; }
  run.mcpStill = (run.mcpStill || 0) + 1;
  const next = todos.find((t) => t.status === 'in_progress') || todos.find((t) => t.status === 'pending');
  if (run.mcpStill % STILL) return '';
  return `\n\n[DROPs] The last ${run.mcpStill} steps changed nothing in the scene.${next ? ` Open in your plan: ${next.content}.` : ''} Build or repair something with the next step. What stands:\n- ${[...now.values()].slice(0, 40).join('\n- ')}`;
}
/** The list for the shortened chat, '' without one. */
const standsNote = (run) => (run?.mcpStands?.size ? `<open_scene>\nRead from the open program itself, true now:\n- ${[...run.mcpStands.values()].slice(0, 40).join('\n- ')}\n</open_scene>` : '');

/** The tool that runs Python in the open Blender, when this server has one. */
function codeTool(tools, server) {
  const tool = (tools || []).find((t) => /^execute_(?:blender_)?code$/.test(t.name) && t.inputSchema?.properties?.code);
  return tool && /blender/i.test(server + ' ' + tool.name) ? tool : null;
}

let packed = '';
/** Packed: a call to a server may carry 64 KB, and the kit alone is more. */
const packedKit = () => (packed ||= require('node:zlib').deflateSync(require('./craft-3d-kit'), { level: 9 }).toString('base64'));
/** Puts the building tools into the open program before the model's first code, and again when the program was started anew. */
const PART = 30000;
/** A model that "cleans up" takes the module out of sys.modules: the next import finds it again, and find_spec too. */
const FINDER = `import importlib.machinery as _mm, importlib.util as _mu
class _DropsKit:
    drops_kit = _m
    def find_spec(self, name, path=None, target=None): return _mm.ModuleSpec('drops_kit', self, origin='drops_kit') if name == 'drops_kit' else None
    def create_module(self, spec): return self.drops_kit
    def exec_module(self, module): pass
sys.meta_path[:] = [f for f in sys.meta_path if not hasattr(f, 'drops_kit')] + [_DropsKit()]
_m.__spec__ = sys.meta_path[-1].find_spec('drops_kit')
`;
async function giveKit(run, mcp, server, name, signal, again = false, sheet = null, home = '') {
  const tool = codeTool(mcp?.servers?.get(server)?.tools, server);
  if (!tool || !run || name !== `mcp__${server}__${tool.name}` || (!again && run.mcpKit?.has(server))) return false;
  (run.mcpKit ||= new Set()).add(server);
  // A call carries 64 KB at most: what does not fit goes ahead in parts.
  const pack = packedKit(), parts = pack.match(new RegExp(`.{1,${PART}}`, 'g')) || [], last = parts.pop();
  const code = `import sys, types, zlib, base64, json as _json, linecache as _lc\n_src = zlib.decompress(base64.b64decode(${parts.length ? "''.join(sys.drops_kit_parts) + " : ''}'${last}')).decode('utf-8')\n_lc.cache['drops_kit'] = (len(_src), None, _src.splitlines(True), 'drops_kit')\n_m = types.ModuleType('drops_kit'); _m.__file__ = 'drops_kit'\nexec(compile(_src, 'drops_kit', 'exec'), _m.__dict__)\n${sheet ? `_m.SHEETS[${JSON.stringify(sheet.name)}] = _json.loads(${JSON.stringify(JSON.stringify(sheet))})\n` : ''}${home ? `_m.HOME = ${JSON.stringify(home.replace(/\\/g, '/'))}\nimport os as _os\ntry: _os.chdir(${JSON.stringify(home.replace(/\\/g, '/'))})\nexcept OSError: pass\n` : ''}sys.modules['drops_kit'] = _m\n${FINDER}print('DROPS_KIT ready')`;
  try {
    for (const [i, part] of parts.entries()) await mcp.call(name, { code: `import sys\nsys.drops_kit_parts = ${i ? 'sys.drops_kit_parts + ' : ''}['${part}']\nprint('DROPS_KIT part')` }, signal);
    return /DROPS_KIT ready/.test((await mcp.call(name, { code }, signal))?.text || '');
  } catch (e) { if (signal?.aborted) throw e; return false; }
}
const noKit = (text) => /No module named ['"]drops_kit/.test(text);

/** With a huge ground in the scene the object is a speck in every picture: name only the object's own parts to the look tool. */
function aim(tool, args, m, plain = false) {
  const props = tool.inputSchema?.properties || {};
  const out = { ...args };
  if (props.target && m?.ground?.length && m.names?.length && /array/.test(JSON.stringify(props.target))) out.target = m.names;
  // Without a lamp or a sky a picture with materials is black. Colours hide faults of the shape: every other picture shows the bare form.
  if ((plain || m?.dark) && props.shading) out.shading = 'solid';
  return out;
}

/** The cube every new Blender scene starts with: a picture of it cost a look and showed nothing. */
const startCube = (/** @type {any} */ m) => m?.names?.length === 1 && m.names[0] === 'Cube' && !!m.size?.every((/** @type {number} */ n) => n === 2);

/** How tools of the kit are called, read from the kit itself, so that the model need not ask. */
function signatures(names) {
  const source = require('./craft-3d-kit');
  return names.map((n) => new RegExp(`^def (${n}\\(.*\\)):\\n\\s+"""(.*?)"""`, 'm').exec(source)).filter(Boolean).map((m) => `kit.${m[1]}: ${m[2]}`).join('\n');
}

/** The line that goes through img.pixels one by one inside a loop, '' when there is none. A copy (list(img.pixels), img.pixels[:]) is fast and fine. */
function slowPixels(text) {
  if (!/\.pixels\b/.test(text) || !/\b(?:for|while)\b/.test(text)) return '';
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^\s*#.*/, ''));
  const names = lines.map((l) => /^\s*(\w+)\s*=\s*[^#=()]*\.pixels\s*(?:#.*)?$/.exec(l)?.[1]).filter(Boolean);
  // One item picked by a variable; a slice or a fixed number is a single read.
  const one = new RegExp(`(?:\\.pixels${names.map((n) => `|(?<![\\w.])${n}`).join('')})\\[(?=[^\\]:]*[A-Za-z_])[^\\]:]*\\]`);
  const at = lines.findIndex((l) => one.test(l));
  if (at < 0) return '';
  // In a comprehension on the line itself, or indented under a loop.
  const deep = (l) => /^\s*/.exec(l)[0].length;
  if (/\bfor\b/.test(lines[at])) return lines[at];
  for (let i = at - 1, d = deep(lines[at]); i >= 0 && d > 0; i--) if (lines[i].trim() && deep(lines[i]) < d) { d = deep(lines[i]); if (/^\s*(?:for|while)\b/.test(lines[i])) return lines[at]; }
  return '';
}

const RESET = /\b(?:read_factory_settings|read_homefile|read_factory_userpref|quit_blender)\b/;

/**
 * Code that resets or ends the open program through its server: it throws away what the user has open there and cuts the
 * server's own connection, so nothing works afterwards. Looks at the code and at the project's scripts it runs.
 * @returns {string} why the call is not made, '' when it is fine
 */
function resetsProgram(input, projectDir) {
  const code = Object.values(input || {}).filter((v) => typeof v === 'string').join('\n');
  if (!/\bbpy\b|\.py\b/.test(code)) return '';
  const fs = require('node:fs'), path = require('node:path');
  // A line that is only a comment does nothing.
  const find = (text) => text.split(/\r?\n/).find((l) => RESET.test(l.replace(/^\s*#.*/, ''))) || slowPixels(text);
  let line = find(code), where = 'This code';
  for (const [, file] of line || !projectDir ? [] : code.matchAll(/["']([^"'\n]{1,300}\.py)["']/g)) {
    try {
      const abs = path.resolve(projectDir, file.replace(/\\\\/g, '\\')), rel = path.relative(projectDir, abs);
      if (rel.startsWith('..') || path.isAbsolute(rel) || fs.statSync(abs).size > 1e6) continue;
      line = find(fs.readFileSync(abs, 'utf8'));
      if (line) { where = rel; break; }
    } catch { /* not there: the program says so itself */ }
  }
  if (line && !RESET.test(line)) return `Not run: ${where} reads or writes picture pixels one at a time in a loop (${line.trim().slice(0, 100)}). Blender copies the whole picture for every single one: a 1024 px picture takes half an hour, and the program hangs until then. Take all at once: import numpy as np; a = np.empty(len(img.pixels), dtype=np.float32); img.pixels.foreach_get(a); a = a.reshape(-1, 4), then work on a, and write back with img.pixels.foreach_set(a.ravel()); img.update().`;
  return line ? `Not run: ${where} resets or ends the open Blender (${RESET.exec(line)[0]}). That would throw away what is open there and cut this connection for good. Take the line out and remove only what you made or the untouched start objects, by name (bpy.data.objects.remove), then run it again.` : '';
}

/** A call that ran out of time: the program works on, and everything sent now waits behind it. */
const busy = (server, message) => (PROGRAM.test(server) && /timed out|timeout/i.test(message)
  ? ' [DROPs] The program is still working on that script and answers nothing until it is done: more calls only wait behind it. Wait 1 to 2 minutes, then make ONE small reading call. When it is back, save the file first. Then find out why the script was slow (a loop over single pixels, points or operators; do it with numpy or on the data in one go) and never send it again unchanged.' : '');

/** The program behind the server is closed or crashed: the server still answers, but nothing can work. */
const gone = (text) => (/not connected to|connection to [\w ]{1,30} lost|could not connect to|connection (?:was )?(?:refused|aborted)/i.test(text)
  ? '\n\n[DROPs] The program behind this server seems to be closed. Work since the last save is lost. Wait about 20 seconds and try a reading call; when it is back, open the last saved file first and check what is there. Do not run the same step again unchanged: it would close the program again. The usual reason is a mesh with a wrong point number in its faces; check each mesh right after making it, and run the step in smaller parts, saving after each. If it stays away, say so plainly, and what could not be checked.' : '');

/** @type {[RegExp, RegExp, string, boolean?][]} The fourth: said although the code uses the kit already. */
const BY_HAND = [
  [/\bfor \w+ in\b/, /\.location(?:\.[xyz])?\s*\+=/, 'kit.place(name, x, y) moves a whole built thing onto the ground at that place. A part with a parent already goes along: added to the location of both, it lands twice as far away', true],
  [/camera|\bcam\b/i, /\b(?:cam\w*|camera\w*)\.rotation_euler\s*=/, 'kit.view(path, eye, target, lens) stands the camera at the eye point, turns it to the target, renders, and says how much of the picture each thing fills', true],
  [/ShaderNode(?:HueSaturation|BrightContrast|RGBCurve)/, /nodes\.new\(/, "kit.tone(material or 'sky', saturation=1.4, bright=1.2, tint=(r, g, b)) changes the colours of a material or the sky in one line, and a second call replaces the first"],
  [/ShaderNodeTexImage/, /FreeAssets|_diff|_nor_gl|_arm/i, 'kit.photo(name, folder, metres) makes the whole material from that folder in one line'],
  [/house|ghor|\bhut\b|building/i, /from_pydata|primitive_cube_add|bmesh\.ops\.create_cube/, 'kit.house(name, length, width, height, ridge, at, doors, windows, over, wall_material, roof_material, wood_material) makes a whole simple house with every part in place'],
  [/ground|terrain|\bland\b|road|rasta/i, /from_pydata|primitive_plane_add|primitive_grid_add/, 'kit.land(name, (x, y), roads, flat, hills, material, road_material) makes uneven ground with roads lying in it'],
  [/grass|plant|bush|stone|rock|ghash/i, /for \w+ in range\([^)]*\)[\s\S]*random\.(?:uniform|random)/, 'kit.scatter(folder, name, count, area, avoid, near) strews hundreds of plants or stones on the ground in one call'],
  [/thatch|\bhut\b|khor/i, /from_pydata|primitive_(?:cone|cylinder)_add/, 'kit.hut(name, across, height, top, at, door) makes a round hut with a thatched roof'],
  [/wheel|cart|chaka/i, /from_pydata|primitive_(?:torus|cylinder)_add/, 'kit.wheel(name, across, at, spokes) and kit.cart(name, at) make wooden wheels and an ox cart'],
  [/wall|deyal/i, /from_pydata|primitive_cube_add|bmesh\.ops\.create_cube/, 'kit.wall(name, length, height, thick, at, axis, openings=[(middle, bottom, width, height)], gable, rough, material) makes one solid wall with real holes and UVs'],
  [/roof|corrugat|\btin\b/i, /from_pydata|primitive_(?:cube|plane)_add|primitive_grid_add/, 'kit.tin(name, length, run, low, high, at, axis, material) makes the wavy metal roof'],
  [/palm|coconut/i, /from_pydata|primitive_cylinder_add|bevel_depth/, 'kit.palm(name, height, at, lean, turn, seed) makes the tree'],
  [/import_scene|fbx_import/, /FreeAssets/, 'kit.asset(folder, name, at, turn, scale) brings the model in with its pictures'],
];
/** What the kit surely makes better than a script: held before the first try, and run when the model sends it again. */
const FIRST = /^kit\.(?:house|land|hut|palm|asset|view|tone)\(/;
function byHand(run, code) {
  const text = String(code || '');
  if (!run || !text || /\bkit\.(?!help|size|drop|scene)\w+\(/.test(text)) return '';
  const held = (run.kitHeld ||= new Set());
  const hits = BY_HAND.filter(([a, b, say]) => FIRST.test(say) && a.test(text) && b.test(text) && !held.has(say));
  for (const h of hits) { held.add(h[2]); (run.kitTold ||= new Set()).add(h[2]); }
  return hits.length ? `Not run, nothing has changed. A ready tool makes this whole and right in one line (import drops_kit as kit):\n${hits.map((h) => `- ${h[2]}`).join('\n')}\nWrite the step again with it. If it cannot make what the user wants, send your own code once more: then it runs.` : '';
}
/** An error out of Blender is a page of paths and ^^^^ signs: what counts is its last line and the line of the own script. */
function plainError(text) {
  const at = String(text || '').indexOf('{"exception_type"');
  if (at < 0) return text;
  try {
    const e = JSON.parse(text.slice(at, text.lastIndexOf('}') + 1)), line = [...String(e.traceback || '').matchAll(/File "<string>", line (\d+)/g)].pop()?.[1];
    return `${text.slice(0, at).replace(/Communication error with Blender:\s*$/, '')}${e.exception_type}: ${e.message}${line ? ` (line ${line} of your script)` : ''}${text.slice(text.lastIndexOf('}') + 1)}`;
  } catch { return text; }
}
/** A small model names the code argument 'command' or 'script', as in other tools: the refusal cost it a step. */
function codeName(tool, input) {
  const has = Object.keys(input || {}), other = has.filter((k) => /^(?:command|script|source|python|python_code|text)$/.test(k) && typeof input[k] === 'string');
  if (!tool?.inputSchema?.properties?.code || 'code' in (input || {}) || other.length !== 1 || other[0] in tool.inputSchema.properties) return input;
  const { [other[0]]: code, ...rest } = input;
  return { ...rest, code };
}
/** Every call starts a new script: the model forgets the import line, and the whole step fails for it. */
function withKit(input) {
  const key = Object.keys(input || {}).find((k) => typeof input[k] === 'string' && /\bkit\.\w+\(/.test(input[k]) && !/\bdrops_kit\b|^\s*kit\s*=/m.test(input[k]));
  return key ? { ...input, [key]: `import drops_kit as kit\n${input[key]}` } : input;
}
/** The surfaces free_asset has saved in the project. */
function photoFolders(projectDir) {
  const fs = require('fs'), found = [];
  for (const base of ['Assets/FreeAssets', 'assets']) {
    try {
      for (const d of fs.readdirSync(path.join(projectDir, base), { withFileTypes: true })) {
        if (d.isDirectory() && fs.readdirSync(path.join(projectDir, base, d.name)).some((f) => /_diff_[124]k\.\w+$/.test(f))) found.push(`${base}/${d.name}`);
      }
    } catch { /* there is none */ }
  }
  return found;
}
/** A small model wrote 60 lines by hand for what one line of the kit does, without UVs: told after the step, each tool once. */
function kitNote(run, code, projectDir = '') {
  const text = String(code || '');
  if (!run || !text) return '';
  const told = (run.kitTold ||= new Set());
  const photos = projectDir && /\bkit\.surface\(/.test(text) && !/\bkit\.photo\(/.test(text) && !told.has('photo') ? photoFolders(projectDir) : [];
  if (photos.length) { told.add('photo'); return `\n\n[DROPs] kit.surface paints a made-up surface. This project has real photographed ones: ${photos.slice(0, 12).join(', ')}. Take kit.photo(name, ${JSON.stringify(path.join(projectDir, path.dirname(photos[0])).replace(/\\/g, '/'))} + '/<folder>', metres) for what they show, under the same material name: everything that has the material changes with it.`; }
  const kitUsed = /\bkit\.\w+\(/.test(text);
  const hits = BY_HAND.filter(([a, b, say, always]) => (always || !kitUsed) && a.test(text) && b.test(text) && !told.has(say));
  for (const h of hits) told.add(h[2]);
  return hits.length ? `\n\n[DROPs] You wrote this by hand. The ready tools do it better and shorter (import drops_kit as kit):\n${hits.map((h) => `- ${h[2]}`).join('\n')}\nUse them from the next step on, and to repair these parts: the same name replaces the old object.` : '';
}

module.exports = { startCube, signatures, rendered, like, likeNote, kitNote, codeName, standing, standsNote, byHand, withKit, plainError, connected, codeTool, sceneList, showColours, giveKit, noKit, KIT, busy, notesFor, blind, took, gone, hiddenCopy, scriptBeside, sameAsLast, heightNote, resetsProgram, measure, measured, aim, SHOWN, PLAIN, NOTES };
