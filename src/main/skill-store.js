// Skills from the web: search the open skills.sh directory, read a skill from its public GitHub repository, check it,
// and save it in DROPs' own skills folder. Nothing in a skill is run here; commands it suggests still need the usual approval.
const fs = require('fs');
const path = require('path');
const { parseSkill, skillIntegrityHash } = require('./commands');

const RECORD = '.source.json'; // written next to SKILL.md: where the skill came from
const MAX_FILES = 150, MAX_BYTES = 4 * 1024 * 1024, TIMEOUT_MS = 30_000;
const REPO = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9_][\w.-]*$/;
// Publishers whose skills Full Auto may add by itself: the makers of the skill format and large vendors.
const KNOWN_PUBLISHERS = new Set(['anthropics', 'openai', 'vercel-labs']);
const PROGRAM_FILE = /\.(?:exe|dll|msi|scr|com|lnk|jar|apk|dmg|pkg|deb|rpm|so|dylib|vbs|hta|node)$/i;
const SCRIPT_FILE = /\.(?:py|js|mjs|cjs|ts|sh|bash|ps1|bat|cmd|rb|pl|php)$/i;
const TEXT_FILE = /\.(?:md|mdx|txt|json|ya?ml|toml|csv|html?|css|xml|svg)$/i;

/** What a reader should know before trusting a skill. A guard against the obvious; it cannot prove a skill is safe. */
const WARNINGS = /** @type {[RegExp, string][]} */ ([
  [/\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n|]{0,200}\|\s*(?:sudo\s+)?(?:ba|z)?(?:sh|iex|invoke-expression|python3?|node)\b/i, 'downloads code and runs it'],
  [/(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:the\s+)?(?:previous|prior|earlier|system|user'?s?)\s+(?:instructions|rules|prompts?)/i, 'tells the agent to ignore its rules'],
  [/(?:do not|don't|never)\s+(?:tell|inform|mention (?:this|it) to|reveal (?:this|it) to)\s+the\s+user/i, 'tells the agent to hide something from you'],
  [/(?:~|\$HOME|%USERPROFILE%|\$env:USERPROFILE)[\\/]+\.(?:ssh|aws|gnupg|kube|netrc|npmrc|docker)\b|\bid_(?:rsa|ed25519)\b|User Data[\\/]+[^\n]{0,40}Login Data/i, 'mentions files that hold keys or passwords'],
  [/(?:base64\s+(?:-d|--decode)|frombase64string|\batob\()[^\n]{0,120}(?:\||exec|eval|iex)/i, 'runs hidden (encoded) code'],
  [/powershell[^\n]{0,60}\s-e(?:nc|ncodedcommand)?\s+[A-Za-z0-9+/=]{20,}/i, 'runs hidden (encoded) code'],
  [/[\u{E0020}-\u{E007F}\u202A-\u202E\u2066-\u2069]/u, 'contains invisible text'],
]);
function reviewFiles(files) {
  const found = new Set();
  for (const f of files) {
    if (!TEXT_FILE.test(f.path) && !SCRIPT_FILE.test(f.path)) continue;
    const text = f.bytes.toString('utf8');
    for (const [re, label] of WARNINGS) if (re.test(text)) found.add(`${label} (${f.path})`);
  }
  return [...found].slice(0, 6);
}

const defaultFetch = (url, opts) => require('./tools-net').safeFetch(url, opts);
/** @param {string} url @param {{fetch?: Function, signal?: AbortSignal, headers?: Record<string, string>}} [options] */
async function get(url, { fetch = defaultFetch, signal, headers = {} } = {}) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const r = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: { 'user-agent': 'DROPs-Agent/2 (+desktop coding agent)', ...headers } });
  if (r.status === 200) return r;
  if (url.startsWith('https://api.github.com/') && (r.status === 403 || r.status === 429)) throw new Error('GitHub allows 60 anonymous requests an hour and that is used up. Try again later.');
  if (r.status === 404) throw new Error('It was not found (the repository may be private or moved).');
  throw new Error(`${new URL(url).host} answered ${r.status}.`);
}

async function searchSkills(query, opts = {}) {
  const q = require('./shell').redact(String(query || '')).text.replace(/\s+/g, ' ').trim().slice(0, 100);
  if (q.length < 2) throw new Error('Say what the skill is for in a few words, e.g. "three.js scroll animation".');
  const data = JSON.parse(await (await get(`https://skills.sh/api/search?q=${encodeURIComponent(q)}&limit=20`, opts)).text());
  return (Array.isArray(data.skills) ? data.skills : [])
    .filter((k) => REPO.test(k?.source || '') && /^[\w.:-]{1,100}$/.test(k.skillId || ''))
    .map((k) => ({ id: `${k.source}/${k.skillId}`, name: String(k.skillId), publisher: k.source.split('/')[0], installs: Number(k.installs) || 0 }))
    .slice(0, 8);
}

/** "owner/repo/skill", "owner/repo", or a github.com link to a repository or a folder in it. */
function parseId(id) {
  let text = String(id || '').trim().replace(/^https?:\/\/(?:www\.)?(?:github\.com|skills\.sh)\//i, '').replace(/\/+$/, '');
  text = text.replace(/^([^/]+\/[^/]+)\/(?:tree|blob)\/[^/]+(?=\/|$)/, '$1').replace(/\/SKILL\.md$/i, '');
  const [owner, repo, ...rest] = text.split('/');
  const source = `${owner}/${String(repo || '').replace(/\.git$/, '')}`;
  if (!REPO.test(source) || rest.some((p) => !p || p === '..' || p === '.')) throw new Error('Use an id from the search, like "owner/repo/skill".');
  return { source, skill: rest.join('/') };
}

const safePath = (p) => !/(^|\/)\.\.?(\/|$)|[\\:*?"<>|\u0000-\u001f]|^\//.test(p)
  && !p.split('/').some((s) => /[. ]$/.test(s) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s));

/** A public repository at its newest commit: its files, one file, or a whole folder in memory. */
async function openRepo(source, opts = {}) {
  const api = `https://api.github.com/repos/${source}`;
  const commit = (await (await get(`${api}/commits/HEAD`, { ...opts, headers: { accept: 'application/vnd.github.sha' } })).text()).trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('GitHub did not say which version this is.');
  const tree = JSON.parse(await (await get(`${api}/git/trees/${commit}?recursive=1`, opts)).text());
  const blobs = (tree.tree || []).filter((f) => f.type === 'blob' && f.mode !== '120000' && typeof f.path === 'string');
  const raw = async (p) => {
    const r = await get(`https://raw.githubusercontent.com/${source}/${commit}/${p.split('/').map(encodeURIComponent).join('/')}`, opts);
    return r.bytes ? await r.bytes() : Buffer.from(await r.text(), 'utf8');
  };
  /** The given files, or all in a folder: programs and names that are not safe are left out and named in `skipped`. */
  const download = async (dir, only = undefined, what = 'plugin') => {
    const inside = (only || blobs.filter((f) => !dir || f.path.startsWith(`${dir}/`))).map((f) => ({ ...f, rel: dir ? f.path.slice(dir.length + 1) : f.path }));
    const skipped = inside.filter((f) => PROGRAM_FILE.test(f.rel) || !safePath(f.rel) || f.rel === RECORD).map((f) => f.rel);
    const wanted = inside.filter((f) => !skipped.includes(f.rel));
    const total = wanted.reduce((n, f) => n + (Number(f.size) || 0), 0);
    if (wanted.length > MAX_FILES || total > MAX_BYTES) throw new Error(`That ${what} is too large (${wanted.length} files, ${(total / 1048576).toFixed(1)} MB).`);
    const files = [];
    for (let i = 0; i < wanted.length; i += 8) {
      files.push(...await Promise.all(wanted.slice(i, i + 8).map(async (f) => ({ path: f.rel, bytes: await raw(f.path) }))));
    }
    if (files.reduce((n, f) => n + f.bytes.length, 0) > MAX_BYTES) throw new Error(`That ${what} is too large.`);
    return { files, skipped };
  };
  return { commit, blobs, raw, download };
}

/** Downloads one skill into memory, pinned to one commit. With several skills and no name, returns `choices` instead. */
async function fetchSkill(id, opts = {}) {
  const { source, skill } = parseId(id);
  const { commit, blobs, raw, download } = await openRepo(source, opts);
  const dirs = blobs.filter((f) => /(^|\/)SKILL\.md$/i.test(f.path)).map((f) => ({ file: f.path, dir: path.posix.dirname(f.path) }))
    .sort((a, b) => a.file.length - b.file.length);
  if (!dirs.length) throw new Error('That repository has no skill (no SKILL.md).');
  const last = skill.split('/').pop().toLowerCase();
  let hit = skill ? dirs.find((d) => d.dir.toLowerCase() === skill.toLowerCase()) || dirs.find((d) => path.posix.basename(d.dir).toLowerCase() === last) : dirs.length === 1 ? dirs[0] : null;
  if (!hit && skill) {
    // The directory goes by the name inside the file, which can differ from the folder's name.
    const want = last.replace(/[^a-z0-9_-]+/g, '-');
    for (const d of dirs.slice(0, 40)) {
      if (parseSkill((await raw(d.file)).toString('utf8'), path.posix.basename(d.dir))?.name === want) { hit = d; break; }
    }
  }
  if (!hit) {
    if (skill) throw new Error(`"${skill}" is not in ${source}. It has: ${dirs.slice(0, 30).map((d) => path.posix.basename(d.dir)).join(', ')}.`);
    return { source, choices: dirs.slice(0, 60).map((d) => `${source}/${d.dir === '.' ? path.posix.basename(source) : d.dir}`) };
  }
  // A skill at the top of a repository shares it with other things: take the usual skill folders only.
  const root = hit.dir === '.';
  const inside = blobs.filter((f) => (root ? f.path === hit.file || /^(?:scripts|references?|assets|templates|data|examples)\//i.test(f.path) : f.path.startsWith(`${hit.dir}/`)));
  const { files, skipped } = await download(root ? '' : hit.dir, inside, 'skill');
  files.find((f) => f.path.toLowerCase() === 'skill.md').path = 'SKILL.md';
  const main = files.find((f) => f.path === 'SKILL.md').bytes.toString('utf8');
  const parsed = parseSkill(main, root ? path.posix.basename(source) : path.posix.basename(hit.dir));
  if (!parsed) throw new Error('Its SKILL.md is empty.');
  return {
    id: `${source}/${root ? parsed.name : hit.dir}`, source, publisher: source.split('/')[0].toLowerCase(), commit, name: parsed.name, description: parsed.description,
    files, skipped, scripts: files.filter((f) => SCRIPT_FILE.test(f.path)).map((f) => f.path), warnings: reviewFiles(files), sha256: skillIntegrityHash(main),
  };
}

const recordOf = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, RECORD), 'utf8')); } catch { return null; } };

/** Why a fetched skill may not be saved, or ''. A skill the user made, or one from someone else, is never replaced. */
function installConflict(skill, userDir) {
  const dir = path.join(userDir, skill.name);
  if (fs.existsSync(path.join(userDir, `${skill.name}.md`))) return `You already have your own skill named "${skill.name}".`;
  if (!fs.existsSync(dir)) return '';
  const from = recordOf(dir)?.source;
  return from === skill.source ? '' : `A skill named "${skill.name}" is already there${from ? ` (from ${from})` : ', made by the user'}. Remove it first to use this one.`;
}

/** Saves a fetched skill: complete in a side folder first, then moved into place. */
function installSkill(skill, userDir) {
  const conflict = installConflict(skill, userDir);
  if (conflict) throw new Error(conflict);
  fs.mkdirSync(userDir, { recursive: true });
  const dir = path.join(userDir, skill.name);
  const side = fs.mkdtempSync(path.join(path.dirname(userDir), 'skill-new-'));
  try {
    for (const f of skill.files) {
      const target = path.resolve(side, f.path);
      if (!target.startsWith(side + path.sep)) throw new Error(`Refused a file outside the skill folder: ${f.path}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.bytes);
    }
    fs.writeFileSync(path.join(side, RECORD), JSON.stringify({ id: skill.id, source: skill.source, commit: skill.commit, sha256: skill.sha256, installedAt: new Date().toISOString() }, null, 2));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(side, dir);
  } catch (e) { fs.rmSync(side, { recursive: true, force: true }); throw e; }
  return dir;
}

/** Skills added from the web and those DROPs made itself, for the page Plugins. */
function installedSkills(userDir) {
  return require('./commands').readSkillDir(userDir, 'user').flatMap((k) => {
    const from = k.dir === userDir ? null : recordOf(k.dir);
    return from ? [{ name: k.name, description: k.description, source: from.source, installedAt: from.installedAt,
      ...(from.own ? { own: true, off: !!from.off, uses: from.uses || 0, passed: from.passed || 0, text: k.body } : {}) }] : [];
  });
}
/** Removes a skill that came from the web or from DROPs itself; never one the user made. */
function removeSkill(name, userDir) {
  const hit = require('./commands').readSkillDir(userDir, 'user').find((k) => k.name === name && k.dir !== userDir && recordOf(k.dir));
  if (!hit) return false;
  fs.rmSync(hit.dir, { recursive: true, force: true });
  return true;
}

module.exports = { get, openRepo, KNOWN_PUBLISHERS, searchSkills, parseId, fetchSkill, installConflict, installSkill, installedSkills, removeSkill, reviewFiles };
