'use strict';
// Deleting outside the project in Full auto: only what the user asked for, into the Recycle Bin, and never the folders a PC lives in.
const fs = require('fs'), os = require('os'), path = require('path');

const WANTS = /\b(?:delet(?:e|ing)|remove|erase|uninstall|trash|get rid|clean ?up|much(?:e|o|ho|bo|te)?|mocho|shor(?:iye|ao)|felo|fele)\b|মুছ|ডিলিট|সরিয়ে|সরাও|ফেলে|ফেলো/i;
const NOT = /\b(?:don['’]?t|do not|never|not to|without)\s+(?:\w+\s+){0,2}?(?:delet|remov|eras|uninstall|trash|clean)|\b(?:delete|remove|much?e|mucho|mocho|felo|fele)\s+(?:\w+\s+){0,2}?na(?:h|i)?\b|(?:মুছ|ডিলিট)\S*\s+(?:\S+\s+){0,2}?না/i;

/** Whether one of the last three messages of the user asks to delete something. A page or a file that says so is not the user. */
function userAsked(data) {
  const said = (data.messages || []).filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : (m.content || []).filter((b) => b?.type === 'text' && !/^\s*\[/.test(b.text)).map((b) => b.text).join('\n'))).filter((x) => x.trim()).slice(-3).reverse();
  const last = said.find((x) => WANTS.test(x));
  return !!last && !NOT.test(last);
}

/** What makeCtx hands to the delete tool, or null where nobody sits in front of the screen. */
function grant(session) {
  const d = session.data, trash = session.deps?.trashItem;
  return trash && d.mode === 'yolo' && !d.isBackground && !d.scheduleId && !d.bitGuardrails && !session.deps.noChat && userAsked(d) ? { trash } : null;
}

const low = (p) => (process.platform === 'linux' ? p : p.toLowerCase());
const inside = (p, dir) => { const r = path.relative(low(dir), low(p)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

/** Why this path must stay, or '' when it may go. */
function refusal(abs, root) {
  const home = os.homedir(), env = process.env, p = path.resolve(abs);
  if (/^[\\/]{2}/.test(abs)) return 'it is on another computer';
  const system = process.platform === 'win32' ? [env.SystemRoot || 'C:\\Windows', env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432].filter(Boolean)
    : ['/etc', '/usr', '/bin', '/sbin', '/lib', '/boot', '/dev', '/proc', '/sys', '/System', '/Library', '/Applications'];
  if (system.some((d) => inside(p, d) || inside(d, p))) return 'it belongs to the system or to an installed program';
  if (inside(root, p) || inside(home, p) || inside(process.execPath, p) || inside(__dirname, p)) return 'the project, the user or DROPs itself lives in it';
  if (low(path.dirname(p)) === low(home) || path.dirname(p) === path.parse(p).root) return 'it is a main folder of this PC';
  const data = path.join(home, 'AppData');
  if (inside(p, data) && (path.relative(data, p).split(path.sep).length < 2 || /^[^\\/]+[\\/]Microsoft$/i.test(path.relative(data, p)))) return 'Windows keeps its settings there';
  if (/(?:^|[\\/])\.(?:ssh|gnupg|aws|kube)(?:[\\/]|$)/i.test(p)) return 'it holds keys';
  return '';
}

async function plan(given, root, { trash }) {
  const abs = path.resolve(given), st = await fs.promises.lstat(abs).catch(() => null);
  if (!st) throw new Error(`Not found: ${given}`);
  const real = await fs.promises.realpath(abs), linked = st.isSymbolicLink() || low(path.basename(real)) !== low(path.basename(abs));
  const why = linked ? 'it is a link to another place' : refusal(abs, root) || refusal(real, root);
  if (why) throw new Error(`Not deleted: ${given}. ${why[0].toUpperCase()}${why.slice(1)}.`);
  return { kind: 'outside', summary: `delete ${abs} (to the Recycle Bin)`, run: async () => {
    const now = await fs.promises.lstat(abs).catch(() => null);
    if (!now || now.ino !== st.ino || now.isSymbolicLink()) throw new Error(`${given} changed on disk meanwhile.`);
    await trash(abs);
    if (fs.existsSync(abs)) throw new Error(`${given} is still there: a program may be using it.`);
    return `Moved ${abs} to the Recycle Bin. The user can restore it from there; tell them so.`;
  } };
}

module.exports = { grant, plan, refusal, userAsked };
