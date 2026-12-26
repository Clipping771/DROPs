// @ts-check
// "rm notes.txt" in a folder without git was final: undo knew only the files DROPs edits itself. Before a command that
// names files to delete, move or overwrite, their content is kept with the turn, as for an edit.
const fs = require('fs');
const path = require('path');
const fg = require('fast-glob');
const { segments } = require('./powershell-line');

const MAX_FILES = 300, MAX_BYTES = 5 * 1024 * 1024; // the copies are saved with the chat
const TAKES = /^(?:rm|del|erase|unlink|ri|Remove-Item|mv|move|mi|Move-Item|ren|Rename-Item|cp|copy|Copy-Item|truncate|Clear-Content|Set-Content|Out-File|sed)(?:\.exe)?$/i;
const MOVES = /^(?:mv|move|mi|Move-Item)$/i;
const words = (text) => [...text.matchAll(/"([^"]*)"|'([^']*)'|([^\s"']+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
const inside = (root, abs) => { const rel = path.relative(root, abs); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };

/** What a command line may delete or replace: { files: that exist, made: that a move would create }. */
function touchedBy(command, root) {
  const files = new Set(), made = new Set();
  let base = root;
  const add = (word) => {
    if (!word || /[$`]/.test(word)) return;
    const abs = path.resolve(base, word);
    if (!inside(root, abs)) return;
    if (/[*?[]/.test(word)) { for (const hit of fg.sync(path.relative(root, abs).replace(/\\/g, '/'), { cwd: root, onlyFiles: true, suppressErrors: true, ignore: ['**/node_modules/**', '**/.git/**'] }).slice(0, MAX_FILES + 1)) files.add(path.join(root, hit)); return; }
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (stat?.isFile()) files.add(abs);
    else if (stat?.isDirectory()) for (const hit of fg.sync('**/*', { cwd: abs, dot: true, onlyFiles: true, followSymbolicLinks: false, suppressErrors: true, ignore: ['**/node_modules/**', '**/.git/**'] }).slice(0, MAX_FILES + 1)) files.add(path.join(abs, hit));
  };
  for (const { text } of segments(String(command || '')) || []) {
    for (const part of text.split('|')) {
      const [verb, ...args] = words(part.trim());
      if (/^(?:cd|chdir|sl|Set-Location)$/i.test(verb || '') && args.length === 1) { base = path.resolve(base, args[0]); continue; }
      for (const m of part.matchAll(/(?:^|[^>\d&=-])>\s*("[^"]+"|'[^']+'|[^\s>&|]+)/g)) add(words(m[1])[0]);
      if (!TAKES.test(verb || '') || (/^sed$/i.test(verb) && !args.some((a) => /^-i/.test(a)))) continue;
      const named = args.filter((a) => !a.startsWith('-'));
      // The target of a copy into a folder is the file in it, not everything the folder holds.
      const into = named.length > 1 && /^(?:cp|copy|Copy-Item|mv|move|mi|Move-Item)$/i.test(verb) ? named.pop() : undefined;
      named.forEach(add);
      if (into === undefined) continue;
      const target = path.resolve(base, into), isDir = fs.statSync(target, { throwIfNoEntry: false })?.isDirectory();
      for (const file of isDir ? named.map((n) => path.join(target, path.basename(n))) : [target]) {
        if (fs.existsSync(file)) add(file);
        else if (MOVES.test(verb) && inside(root, file) && !/[*?[$`]/.test(file)) made.add(file);
      }
    }
  }
  return { files: [...files], made: [...made] };
}

/**
 * Keeps what the command may take away. Returns what to call when it has run.
 * @param {{ root: string, turn?: any, snapshot: (abs: string) => Promise<void> }} ctx
 */
async function keepBefore(ctx, command) {
  const nothing = () => {};
  // With git the whole folder has a snapshot for every turn.
  if (!ctx.turn?.files || fs.existsSync(path.join(ctx.root, '.git'))) return nothing;
  let found;
  try { found = touchedBy(command, ctx.root); } catch { return nothing; }
  const { isCredentialFile } = require('./tools');
  const { keepBytes } = require('./checkpoint');
  const files = found.files.filter((abs) => !(abs in ctx.turn.files) && !isCredentialFile(abs));
  let bytes = 0;
  for (const abs of files) bytes += fs.statSync(abs, { throwIfNoEntry: false })?.size || 0;
  if (files.length > MAX_FILES || bytes > MAX_BYTES) return nothing;
  for (const abs of [...files, ...found.made]) await ctx.snapshot(abs);
  return () => {
    for (const abs of [...found.files, ...found.made]) {
      if (!(abs in ctx.turn.files)) continue;
      const now = fs.existsSync(abs) && fs.statSync(abs).isFile() ? keepBytes(fs.readFileSync(abs)) : null;
      // Untouched after all (a copy only reads its source): nothing to undo.
      if (files.includes(abs) && now === ctx.turn.files[abs]) delete ctx.turn.files[abs];
      else (ctx.turn.after ||= {})[abs] = now;
    }
  };
}

module.exports = { keepBefore, touchedBy };
