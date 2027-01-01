'use strict';
// What is inside the 3D models of a project, as far as a game depends on it: a person without a skeleton slides through the
// city like a statue, whatever the code says. In a real run 12 people were downloaded and none of them could move.
const fs = require('fs'), path = require('path');

const SKIP = /^(?:node_modules|\.git|Library|dist|build)$/, PLAYS = /\bAnimationMixer\b|\bclipAction\b/, MOST = 300;

/** The description in a .glb file, or null when it is none. Only its first part is read, not the shapes. */
function describe(file) {
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const head = Buffer.alloc(20); if (fs.readSync(fd, head, 0, 20, 0) < 20 || head.toString('latin1', 0, 4) !== 'glTF') return null;
    const size = head.readUInt32LE(12); if (size > 20_000_000) return null;
    const json = Buffer.alloc(size); fs.readSync(fd, json, 0, size, 20); return JSON.parse(json.toString('utf8'));
  } catch { return null; } finally { fs.closeSync(fd); }
}

function glbFiles(dir, found = [], deep = 0) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  for (const e of entries) {
    if (found.length >= MOST) break;
    if (e.isDirectory()) { if (deep < 5 && !SKIP.test(e.name)) glbFiles(path.join(dir, e.name), found, deep + 1); } else if (/\.glb$/i.test(e.name)) found.push(path.join(dir, e.name));
  }
  return found;
}

/** Said after an edit, once: the code plays animations and no model of the project has one. */
function stillModels(session, file) {
  const data = session.data; if (!/\.[cm]?[jt]sx?$/i.test(file) || data.stillModelsSaid) return '';
  let code; try { code = fs.readFileSync(path.resolve(data.projectDir, file), 'utf8'); } catch { return ''; }
  if (!PLAYS.test(code)) return '';
  const models = glbFiles(data.projectDir).map((f) => ({ f, d: describe(f) })).filter((x) => x.d);
  if (!models.length || models.some((x) => x.d.animations?.length)) return '';
  data.stillModelsSaid = true;
  return `\n[DROPs] None of the ${models.length} .glb models in this project has an animation clip${models.some((x) => x.d.skins?.length) ? '' : ' or a skeleton'} (${models.slice(0, 4).map((x) => path.basename(x.f)).join(', ')}${models.length > 4 ? ', …' : ''}): AnimationMixer has nothing to play and people will slide like statues. Take models that have clips (look for "animated" or "rigged" and check the file: its JSON part must list animations), or move arms and legs in code when they are separate meshes.`;
}

module.exports = { stillModels, describe };
