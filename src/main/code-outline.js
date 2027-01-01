'use strict';
// What the files of the running work offer to each other: names, arguments and lines, read from the disk. When older messages
// are packed away the model forgets this first. Building a game of eight files it then read all of them again, which filled
// the window, which packed them away again: eight times in twenty minutes, without a new line of code.
const fs = require('fs'), path = require('path');

const CODE = /\.(?:[cm]?[jt]sx?|py|cs|html?)$/i, WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with', 'else', 'do', 'super', 'using', 'lock', 'foreach']);
const short = (s, n = 110) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The names in one file, each with its line. */
function outline(text, file) {
  const out = [], lines = String(text).split(/\r?\n/), ext = path.extname(file).toLowerCase();
  if (/^\.html?$/.test(ext)) {
    const ids = [...text.matchAll(/\bid\s*=\s*["']([\w-]+)["']/g)].map((m) => m[1]), src = [...text.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
    return [...(ids.length ? [`ids: ${ids.join(' ')}`] : []), ...(src.length ? [`scripts: ${src.join(' ')}`] : [])];
  }
  let fields = null, inText = false;
  const close = () => { if (fields?.names.size) out.splice(fields.at, 0, `  has: ${[...fields.names].slice(0, 30).join(' ')}`); fields = null; };
  lines.forEach((line, i) => {
    const marks = (line.match(/(?<!\\)`/g) || []).length, was = inText; if (/^\.[cm]?[jt]sx?$/.test(ext) && marks % 2) inText = !inText;
    if (was || line.length > 1000) return;
    if (ext === '.py') { const m = /^( {0,4})(?:async )?(def|class) (.+?):?\s*$/.exec(line); if (m) out.push(`${m[1] ? '  ' : ''}${short(`${m[2]} ${m[3]}`)} :${i + 1}`); return; }
    const cls = /^(\s*)(?:export\s+)?(?:default\s+)?(?:public\s+|abstract\s+|static\s+|sealed\s+|partial\s+)*class\s+\w+[^{]*/.exec(line);
    if (cls) { close(); out.push(`${short(cls[0])} :${i + 1}`); fields = { at: out.length, names: new Set(), depth: cls[1].length }; return; }
    if (fields && new RegExp(`^\\s{0,${fields.depth}}\\}`).test(line)) { close(); return; }
    const top = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*\w+\s*\([^)]*\)?|^export\s+(?:const|let|var)\s+\w+\s*=\s*(?:(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>|[^;]{0,60})|^export\s*(?:\{[^}]*\}|\*)[^;]*|^(?:module\.)?exports\b[^;]*/.exec(line);
    if (top) { out.push(`${short(top[0])} :${i + 1}`); return; }
    if (!fields) return;
    for (const m of line.matchAll(/\bthis\.([A-Za-z]\w*)\s*=(?!=)/g)) fields.names.add(m[1]);
    const method = /^\s{1,8}(?:(?:public|private|protected|internal|static|async|override|virtual|get|set)\s+)*(?:[\w<>[\],]+\s+)?(#?\w+)\s*\(([^)]*)\)\s*\{/.exec(line);
    if (method && !WORDS.has(method[1]) && !/^\s*(?:else|return|new|await)\b/.test(line)) out.push(`  ${method[1]}(${short(method[2], 70)}) :${i + 1}`);
  });
  close();
  return out;
}

/** The outline of all code files changed for this request, "continue" included, or '' when there is only one. Small files first, so that each has its place. */
function changedOutline(data, budget = 9000) {
  const since = data.lastUserGoal?.at || Infinity, turns = (data.turns || []).filter((x, i, all) => i === all.length - 1 || x.at >= since);
  const files = [...new Set(turns.flatMap((x) => Object.keys(x.files || {})))].filter((f) => CODE.test(f)), parts = [];
  for (const abs of files) {
    let text; try { if (fs.statSync(abs).size > 400_000) continue; text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const names = outline(text, abs); if (names.length) parts.push({ rel: path.relative(data.projectDir || '', abs).replace(/\\/g, '/'), lines: text.split('\n').length, names });
  }
  if (parts.length < 2) return '';
  parts.sort((a, b) => a.names.join('\n').length - b.names.join('\n').length);
  let left = budget; const shown = parts.map((p, i) => {
    const share = Math.floor(left / (parts.length - i)); let size = 0; const kept = p.names.filter((n) => (size += n.length + 1) <= share);
    left -= Math.min(size, share); return `${p.rel} (${p.lines} lines)\n${kept.join('\n')}${kept.length < p.names.length ? `\n  … ${p.names.length - kept.length} more names` : ''}`;
  });
  return `Names in the files of this work, read from the disk just now (":12" is the line). Use them to connect the files; do not read whole files again for that. To change something, read only the lines around it (offset, limit).\n${shown.join('\n')}`;
}

const ASSET = /\.(?:glb|gltf|fbx|obj|hdr|exr|png|jpe?g|webp|avif|svg|mp3|ogg|wav|m4a|ttf|otf|woff2?|mp4|webm)$/i, NO_ASSETS = /^(?:node_modules|\.git|\.drops|dist|build|Library|Temp)$/;
/** Models, pictures and sounds that came into the project during this request, by folder: [{ dir, names }]. */
function newAssets(data) {
  const since = data.lastUserGoal?.at || data.turns?.at(-1)?.at || Infinity, root = data.projectDir, found = []; let seen = 0;
  const walk = (dir, deep) => {
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const names = [];
    for (const e of entries) {
      if (++seen > 5000) return;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (deep < 6 && !NO_ASSETS.test(e.name)) walk(abs, deep + 1); } else if (ASSET.test(e.name)) try { if (fs.statSync(abs).ctimeMs >= since) names.push(e.name); } catch { /* gone meanwhile */ }
    }
    if (names.length) found.push({ dir: path.relative(root, dir).replace(/\\/g, '/') || '.', names });
  };
  if (root && Number.isFinite(since)) walk(root, 0);
  return found;
}

/** The same in words, or ''. A real run had 70 models on the disk, forgot them, and searched the web for the same ones again. */
function assetsOutline(data, budget = 2500) {
  const all = newAssets(data); if (!all.length) return '';
  let left = budget;
  const lines = all.sort((a, b) => b.names.length - a.names.length).slice(0, 12).map(({ dir, names }) => { const kept = names.filter((n) => (left -= n.length + 2) > 0); return `${dir}/ (${names.length}): ${kept.join(', ')}${kept.length < names.length ? `, … ${names.length - kept.length} more` : ''}`; });
  return `Models, pictures and sounds already in the project for this request. Use these; do not search for the same again.\n${lines.join('\n')}`;
}

module.exports = { outline, changedOutline, newAssets, assetsOutline };
