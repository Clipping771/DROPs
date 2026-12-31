'use strict';
// Files as a card in the chat (show_files): the model names finished files of the project; the user sees the pictures
// large, and can save a copy of any file or open its folder. Nothing leaves the computer and nothing is changed.
const fs = require('node:fs');
const path = require('node:path');

const MAX_FILES = 12, MAX_VIDEO_BYTES = 60 * 1024 * 1024;
const VIDEO_TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm' };
const videoType = (file) => VIDEO_TYPES[path.extname(file).toLowerCase()] || null;
const SHOW_FILES_DEF = {
  name: 'show_files',
  description: 'Show finished files of this project to the user as a card in the chat: pictures appear large, and every file gets a button to save a copy. Use it for what the user asked for or would want to look at now: a picture, render, document, 3D model, archive, report. Send a real result as soon as it is there, also in the middle of long work, but not working files, logs or source code you are still editing. '
    + 'Two pictures with compare: true stand side by side (first = before, second = now). A card shows the file as it is now, so keep an earlier version under another name when you want to compare.',
  input_schema: {
    type: 'object',
    properties: {
      files: {
        type: 'array', minItems: 1, maxItems: MAX_FILES,
        items: { type: 'object', properties: { path: { type: 'string', description: 'Path in the project' }, caption: { type: 'string', description: 'A few words, in the user\'s language' } }, required: ['path'] },
      },
      title: { type: 'string', description: 'What these files are, in a few words, in the user\'s language' },
      compare: { type: 'boolean', description: 'Exactly two pictures: before and now' },
    },
    required: ['files'],
  },
};

/** The real place of a project file the user may get, or an error in words. */
async function projectFile(root, rel) {
  const tools = require('./tools');
  const target = tools.resolveInRoot(root, String(rel || ''));
  let abs;
  try { abs = tools.resolveInRoot(await fs.promises.realpath(root), await fs.promises.realpath(target)); }
  catch (e) { throw e?.code === 'ENOENT' ? new Error('it does not exist') : e; }
  if (tools.isSensitiveFile(target) || tools.isSensitiveFile(abs)) throw new Error('it can hold secrets');
  const stat = await fs.promises.stat(abs);
  if (!stat.isFile()) throw new Error('it is a folder, not a file');
  if (!stat.size) throw new Error('it is empty');
  return { abs, rel: path.relative(path.resolve(root), target).replace(/\\/g, '/'), size: stat.size };
}

/** A film for the chat: its bytes and kind, or the reason why not. */
async function readFilm(root, rel) {
  const { abs, size } = await projectFile(root, rel);
  if (!videoType(abs)) throw new Error('it is no film DROPs can play');
  if (size > MAX_VIDEO_BYTES) throw new Error('films are limited to 60 MB');
  return { type: videoType(abs), bytes: await fs.promises.readFile(abs) };
}

/**
 * A film the browser made: kept with DROPs' own files of the project (git leaves them out) and shown at once.
 * @returns {Promise<string>} what the model hears
 */
async function showFilm(session, { u, meta }, film) {
  const tools = require('./tools');
  const root = session.data.projectDir, dir = tools.resolveInRoot(root, '.drops/videos');
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, '.gitignore'), '*\n');
  let name;
  for (let n = 1; ; n++) {
    name = `video-${n}${film.ext}`;
    try { await fs.promises.writeFile(path.join(dir, name), film.data, { flag: 'wx' }); break; } catch (e) { if (e.code !== 'EEXIST' || n > 999) throw e; }
  }
  const rel = `.drops/videos/${name}`;
  meta.shown = { title: '', compare: false, files: [{ path: rel, caption: '', size: film.data.length, image: false, video: true }] };
  session.emit('files', { id: u.id, ...meta.shown });
  return `[DROPs] A real film of ${film.seconds} seconds (${film.ext.slice(1)}, ${film.width}x${film.height}) was made and plays in the chat now, with a Save button. It is ${rel}. ${film.pictures < 2 ? 'Nothing moved while it was filmed: say so, or start the motion and film again. ' : ''}Do not say that you cannot send a video, and do not show it again.`;
}

async function showFiles(session, call) {
  const { u, meta } = call;
  const end = (problem, text) => {
    meta.status = problem ? 'error' : 'done'; meta.output = text;
    return { type: 'tool_result', tool_use_id: u.id, ...(problem ? { is_error: true } : {}), content: text };
  };
  const asked = (Array.isArray(u.input.files) ? u.input.files : []).map((f) => (typeof f === 'string' ? { path: f } : f || {}));
  meta.summary = String(u.input.title || '').trim().slice(0, 120) || asked.map((f) => path.basename(String(f.path || ''))).join(', ').slice(0, 120);
  if (!asked.length) return end(true, 'Not shown: files is empty.');
  if (asked.length > MAX_FILES) return end(true, `Not shown: ${asked.length} files, the limit is ${MAX_FILES}. Show the ones the user needs.`);
  const media = require('./media');
  const files = [], missing = [], places = [];
  for (const f of asked) {
    try {
      const { abs, rel, size } = await projectFile(session.data.projectDir, f.path);
      if (files.some((x) => x.path === rel)) continue;
      files.push({ path: rel, caption: String(f.caption || '').replace(/\s+/g, ' ').trim().slice(0, 160), size, image: !!media.imageType(abs) && size <= media.MAX_IMAGE_BYTES, ...(videoType(abs) && size <= MAX_VIDEO_BYTES ? { video: true } : {}) });
      places.push({ ...files.at(-1), abs });
    } catch (e) { missing.push(`${String(f.path || '(no path)').slice(0, 200)}: ${e.message}`); }
  }
  const left = missing.length ? ` Not shown: ${missing.join('; ')}.` : '';
  if (!files.length) return end(true, `Nothing was shown.${left}`);
  const compare = !!u.input.compare && files.length === 2 && files.every((f) => f.image);
  // A picture made in this run is seen once by somebody who did not make it, before the user sees it.
  const faults = await require('./fresh-eyes').beforeCard(session, call, u.input.compare ? places.slice(-1) : places);
  if (faults) return end(true, `Not shown to the user yet. ${faults}\nThen call show_files again; it is shown then.`);
  meta.shown = { title: String(u.input.title || '').trim().slice(0, 120), compare, files };
  session.emit('files', { id: u.id, ...meta.shown });
  return end(false, `Shown in the chat: ${files.map((f) => f.path).join(', ')}.${u.input.compare && !compare ? ' Not side by side: that needs exactly two pictures under 5 MB.' : ''}${left} The user sees them; do not list them again.`);
}

/** Copies into a folder without ever writing over something: "car.png" becomes "car (2).png". */
async function copyInto(dir, abs) {
  const { name, ext } = path.parse(abs);
  for (let n = 1; n < 1000; n++) {
    const to = path.join(dir, n === 1 ? name + ext : `${name} (${n})${ext}`);
    try { await fs.promises.copyFile(abs, to, fs.constants.COPYFILE_EXCL); return to; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error('There are too many files of this name in that folder.');
}

/** The user pressed "Save": one file asks for its name and place, several ask for a folder. */
async function saveCopies(root, rels, { dialog, win, downloads }) {
  const files = [];
  for (const rel of (Array.isArray(rels) ? rels : []).slice(0, MAX_FILES)) {
    try { files.push(await projectFile(root, rel)); } catch (e) { return { error: `${path.basename(String(rel))}: ${e.message}.` }; }
  }
  if (!files.length) return { error: 'There is no file to save.' };
  try {
    if (files.length === 1) {
      const [{ abs }] = files;
      const r = await dialog.showSaveDialog(win, { title: 'Save a copy', defaultPath: path.join(downloads, path.basename(abs)) });
      if (r.canceled || !r.filePath) return { canceled: true };
      if (path.relative(path.resolve(r.filePath), abs) !== '') await fs.promises.copyFile(abs, r.filePath);
      return { saved: [r.filePath] };
    }
    const r = await dialog.showOpenDialog(win, { title: 'Save copies in this folder', defaultPath: downloads, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths?.[0]) return { canceled: true };
    const saved = [];
    for (const { abs } of files) saved.push(await copyInto(r.filePaths[0], abs));
    return { saved };
  } catch (e) { return { error: e.message || 'The file could not be saved.' }; }
}

module.exports = { SHOW_FILES_DEF, MAX_FILES, showFiles, showFilm, readFilm, saveCopies, copyInto, projectFile };
