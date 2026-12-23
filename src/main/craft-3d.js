// Know-how for work in a 3D program reached over MCP (Blender, Unity, Unreal, Maya, ...), and DROPs' eyes during it.
// A small model can write the code but builds blind for many steps and forgets the craft that makes a model look finished.

const PROGRAM = /blender|unity|unreal|ue5|maya|houdini|cinema.?4d|3ds.?max|godot/i;

const NOTES = `Good 3D work, in this order:
1. List the parts with their sizes. Rough shapes of ALL parts first, then look; then the right outlines, look; then details, materials, light and camera, look after each. What the picture shows decides, not the numbers you print.
2. One script per part group that first removes its own older objects and orphan data, then builds them: running it again must never leave things twice. Save the file after every stage.
3. Outlines: a body that flows (vehicle, creature, person, bottle) is ONE mesh made of cross-sections: rings with the same number of points, placed along its length, bridged with quads, then Mirror and Subdivision Surface. Stuck-together boxes, balls and cylinders look like a toy. Shape the rings by real proportions, and more rings where the form turns.
4. Edges: nothing real is razor sharp. Bevel (small width, 2 to 3 segments, limited by angle) and smooth shading by angle on hard parts; at least 32 sides on round things one sees closely.
5. Parts lying on others need thickness and stand at least 2 mm proud; faces in the same plane flicker, sunk parts vanish. A strip on a curve uses the same curve with a larger radius.
6. After building a mesh: merge doubles, recalculate normals outside, no loose points. Parent with the inverse matrix kept, so nothing jumps.
7. Small repeated parts (rivets, spokes, bolts) go into one object per group: a short scene list stays readable.
8. Materials: every kind of matter its own, clearly different in brightness, colour and roughness (metal: metallic 1). Unwrap each part, and give the texture the same real-world scale on all parts, grain along the length: a stretched texture ruins the best shape. Roughness and normal maps are non-colour data.
9. Picture: compute the camera distance from the bounding box so that the whole object fills 60 to 80 percent; a three-quarter view a little above; a strong key light, a weak fill, a light from behind, a plain ground. Neither burnt out nor dark.
10. Lighter versions, export and cleaning only when the full model looks right.`;

/** The craft notes for a server that drives a 3D program; '' for any other. */
const notesFor = (server, tools = []) => (PROGRAM.test(server) || tools.some((t) => PROGRAM.test(t.name)) ? `\n\n[DROPs: how to get a finished look]\n${NOTES}` : '');

const EVERY = 2;

/**
 * Counts the changes made through a server since the model last saw a picture of it. True when DROPs should show one.
 * @param {any} run
 */
function blind(run, server, { changed, saw }) {
  const m = (run.mcpBlind ||= new Map());
  const at = m.get(server) || { n: 0, every: EVERY };
  m.set(server, at);
  if (saw) { at.n = 0; return false; }
  if (changed) at.n++;
  return changed && at.n >= at.every;
}

/** A slow picture (a heavy scene) is taken less often. */
function took(run, server, ms) {
  const at = run.mcpBlind?.get(server);
  if (at) Object.assign(at, { n: 0, every: ms > 15000 ? 5 : EVERY });
}

const SHOWN = '\n\n[DROPs shows you the scene after your last steps] The picture is attached. Before the next step, name what is wrong in it: missing, floating, sunk, inside-out or doubled parts, wrong proportions, stretched or equal-looking materials. Repair that first. If the object is small in the picture, look at it alone (its names as the target).';

/** The program behind the server is closed or crashed: the server still answers, but nothing can work. */
const gone = (text) => (/not connected to|connection to [\w ]{1,30} lost|could not connect to|connection (?:was )?(?:refused|aborted)/i.test(text)
  ? '\n\n[DROPs] The program behind this server seems to be closed. Work since the last save is lost. Wait about 20 seconds and try a reading call; when it is back, open the last saved file first and check what is there. Leave out the step that ran when it closed, or do it another way. If it stays away, say so plainly, and what could not be checked.' : '');

module.exports = { notesFor, blind, took, gone, SHOWN, NOTES };
