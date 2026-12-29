// Installing from a link: finds out what is behind it (a skill, a plugin, an MCP server or none of them) before anything
// is saved. Skills are saved by skill-store.js. Nothing is run here except an MCP server the user agreed to.
const fs = require('fs');
const path = require('path');
const skillStore = require('./skill-store');

const MANIFEST_ORDER = ['drops-plugin.json', '.claude-plugin/plugin.json', 'plugin.json'];
const PROGRAM = /\.(?:exe|msi|msix|appx|dmg|pkg|deb|rpm|apk|jar|bat|cmd|ps1|sh|vbs|zip|7z|rar|tar|t?gz)$/i;
const NPM_NAME = /^(?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*$/;

/** The https address in `text`, or null for an id like "owner/repo/skill". */
function linkOf(text) {
  const raw = String(text || '').trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return null;
  let url; try { url = new URL(raw); } catch { throw new Error('That is not a complete link.'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Only https:// links without a name or password in them can be installed.');
  return url;
}

/** Did the user ask for exactly this link? In Full Auto nobody is asked again, so a link from a page or a file is not enough. */
function askedByUser(messages, link) {
  const wanted = String(link).trim().replace(/\/+$/, '');
  if (wanted.length < 8) return false;
  return (messages || []).some((m) => {
    if (m.role !== 'user') return false;
    const texts = typeof m.content === 'string' ? [m.content] : (m.content || []).filter((b) => b.type === 'text').map((b) => b.text);
    return texts.some((text) => {
      const t = String(text || '');
      if (t.length > 2000 || /^\s*\[DROPs/.test(t) || !/\b(?:install|instal|add|set ?up|connect|jog|lagao|bosao)|ইনস্টল|যোগ|লাগাও/i.test(t)) return false;
      return t.split(/[\s<>"'`()[\]]+/).some((word) => word.replace(/[.,;:!?।/]+$/, '') === wanted);
    });
  });
}

const nameFrom = (text) => String(text).replace(/^@[^/]+\//, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'server';
const hostName = (host) => nameFrom(host.replace(/^(?:www|mcp|api)\./, '').split('.').slice(0, -1).join('-') || host);

async function npmPackage(name, net) {
  if (!NPM_NAME.test(name)) throw new Error('That is not the name of an npm package.');
  const p = JSON.parse(await (await skillStore.get(`https://registry.npmjs.org/${name.replace('/', '%2F')}/latest`, net)).text());
  if (p.name !== name || !/^\d+\.\d+\.\d+[\w.+-]*$/.test(p.version || '')) throw new Error('npm did not say which version this is.');
  const repo = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?(?:[/#]|$)/i.exec(String(p.repository?.url || p.repository || ''))?.[1] || '';
  const isMcp = !!p.bin && (!!p.mcpName || Object.keys(p.dependencies || {}).some((k) => k.startsWith('@modelcontextprotocol/')) || /(^|[-_/.@])mcp([-_/.]|$)/i.test(name) || (Array.isArray(p.keywords) && p.keywords.some((k) => /^(?:mcp|mcp-server|modelcontextprotocol)$/i.test(k))));
  return { name, version: p.version, description: String(p.description || '').slice(0, 300), repo: repo.toLowerCase(), isMcp };
}
const mcpFromNpm = (p) => ({ kind: 'mcp', name: nameFrom(p.name.replace(/^@([^/]+)\/mcp$/, '$1')), config: { command: 'npx', args: ['-y', `${p.name}@${p.version}`] },
  about: `MCP server "${p.name}" ${p.version} from npm. ${p.description} It runs as a program on this computer.` });

/**
 * What is behind a link. `kind`: 'skill' (skill-store goes on), 'plugin' ({files, about ...}), 'mcp' ({name, config, about}) or
 * 'other' ({text}: what it is, and what the agent can do with it instead).
 */
async function look(id, net = {}) {
  const url = linkOf(id);
  if (!url || /^(?:www\.)?skills\.sh$/i.test(url.host)) return { kind: 'skill' };
  if (PROGRAM.test(url.pathname)) return { kind: 'other', text: `This link is a program or an archive (${path.posix.basename(url.pathname)} from ${url.host}), not something DROPs adds to itself. Nothing was downloaded. Tell the user what it is and from where; only if they want it, look for it with winget or on the maker's own page first.` };
  if (/^(?:www\.)?npmjs\.com$/i.test(url.host)) {
    const m = /^\/package\/((?:@[^/]+\/)?[^/]+)/.exec(decodeURIComponent(url.pathname));
    if (!m) throw new Error('That npm link names no package.');
    const p = await npmPackage(m[1], net);
    return p.isMcp ? mcpFromNpm(p) : { kind: 'other', text: `"${p.name}" ${p.version} is a normal npm package (${p.description}), no MCP server. If the project needs it, install it with the shell tool: npm install ${p.name}` };
  }
  if (/^(?:www\.)?github\.com$/i.test(url.host)) {
    const { source, skill } = skillStore.parseId(url.origin + url.pathname);
    const repo = await skillStore.openRepo(source, net);
    const under = (p) => !skill || p === skill || p.startsWith(`${skill}/`);
    const files = repo.blobs.filter((f) => under(f.path));
    const at = files.map((f) => ({ file: f.path, rank: MANIFEST_ORDER.findIndex((o) => f.path === o || f.path.endsWith(`/${o}`)) })).filter((m) => m.rank >= 0)
      .map((m) => ({ ...m, dir: m.file.slice(0, -MANIFEST_ORDER[m.rank].length).replace(/\/$/, '') })).sort((a, b) => a.rank - b.rank || a.dir.length - b.dir.length);
    const byName = new Map(); // one plugin is often there once for each agent: the first form DROPs reads best counts
    for (const m of at.slice(0, 20)) {
      let name = ''; try { name = String(JSON.parse((await repo.raw(m.file)).toString('utf8')).name || ''); } catch { /* not a manifest */ }
      if (name && !byName.has(name)) byName.set(name, m);
    }
    if (byName.size > 1 && ![...byName.values()].some((m) => m.dir === skill)) {
      return { kind: 'other', text: `github.com/${source} has several plugins. Install the one the user wants by its link:\n${[...byName].map(([name, m]) => `- ${name}: https://github.com/${source}/tree/HEAD/${m.dir}`).join('\n')}` };
    }
    const hit = [...byName.values()].find((m) => m.dir === skill) || [...byName.values()][0];
    if (hit) {
      const ready = asDropsPlugin(await repo.download(hit.dir));
      if (ready) return { kind: 'plugin', source, commit: repo.commit, files: ready };
    }
    if (!files.length || files.some((f) => /(^|\/)SKILL\.md$/i.test(f.path))) return { kind: 'skill', id: skill ? `${source}/${skill}` : source };
    const pkg = files.filter((f) => /(^|\/)package\.json$/.test(f.path)).sort((a, b) => a.path.length - b.path.length)[0];
    if (pkg) {
      let name = ''; try { name = JSON.parse((await repo.raw(pkg.path)).toString('utf8')).name || ''; } catch { /* no name */ }
      // A name in a repository proves nothing: the package on npm has to name this repository as its own.
      const p = NPM_NAME.test(name) ? await npmPackage(name, net).catch(() => null) : null;
      if (p?.isMcp && p.repo === source.toLowerCase()) return mcpFromNpm(p);
    }
    const readme = files.find((f) => /^readme\.md$/i.test(path.posix.basename(f.path)));
    return { kind: 'other', text: `github.com/${source} has no skill, no DROPs plugin and no MCP server that DROPs knows how to start. It is a normal project (${files.slice(0, 12).map((f) => f.path).join(', ')}). ${readme ? `Read https://github.com/${source}/blob/${repo.commit}/${readme.path} with fetch_url for how to install it, then tell the user or do it with the shell tool.` : 'Tell the user.'}` };
  }
  const r = await (net.fetch || require('./tools-net').safeFetch)(url.href, { signal: net.signal, headers: { accept: 'application/json, text/event-stream, text/html' } });
  if (r.status === 404) throw new Error('Nothing is at that address (404).');
  if (r.status === 200 && /text\/html/i.test(r.headers.get('content-type') || '')) return { kind: 'other', text: `${url.host} is a web page, not something that can be installed. Read it with fetch_url: it may name the GitHub repository, the npm package or the MCP address to install.` };
  if (url.search) throw new Error('An MCP address with something after "?" may carry a key: add it in Settings, so that the key stays out of the chat.');
  return { kind: 'mcp', name: hostName(url.host), config: { url: url.href }, about: `MCP server at ${url.host}. DROPs sends it what its tools are asked for.` };
}

/**
 * Plugins of other agents (Claude, Copilot, ...) name folders and files where DROPs' own manifest has lists. Written out as a
 * DROPs manifest, with what DROPs cannot take over in `leftOut`. null when nothing is left to install.
 */
function asDropsPlugin(got) {
  const read = (p) => got.files.find((f) => f.path === p)?.bytes.toString('utf8');
  const json = (p) => { try { return JSON.parse(read(p)); } catch { return null; } };
  const own = json('drops-plugin.json');
  if (own) return got;
  const m = json('.claude-plugin/plugin.json') || json('plugin.json');
  const rel = (p) => String(p).replace(/^\.\//, '').replace(/\/+$/, '');
  const list = (value, usual) => (Array.isArray(value) ? value : [typeof value === 'string' ? value : usual]);
  const leftOut = [];
  const skills = list(m.skills, 'skills').flatMap((s) => {
    if (typeof s !== 'string') return [s];
    if (read(path.posix.join(rel(s), 'SKILL.md'))) return [rel(s)];
    const under = new RegExp(`^${rel(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([^/]+)/SKILL\\.md$`);
    return got.files.map((f) => under.exec(f.path)).filter(Boolean).map((x) => path.posix.dirname(x[0]));
  });
  const commands = list(m.commands, 'commands').flatMap((c) => {
    if (typeof c !== 'string' || /\.md$/i.test(c)) return [typeof c === 'string' ? rel(c) : c];
    return got.files.filter((f) => path.posix.dirname(f.path) === rel(c) && /\.md$/i.test(f.path)).map((f) => f.path);
  });
  const named = typeof m.mcpServers === 'object' && m.mcpServers ? m.mcpServers : json(rel(typeof m.mcpServers === 'string' ? m.mcpServers : '.mcp.json')) || {};
  const mcpServers = {};
  for (const [id, cfg] of Object.entries(named.mcpServers || named)) {
    // A place for a key or for the folder of the other agent: DROPs would start it with the bare words.
    if (/\$\{?\w/.test(JSON.stringify(cfg))) leftOut.push(`MCP server "${id}" (it needs a key or a path: add it in Settings)`);
    else if (cfg?.url || cfg?.command) mcpServers[id] = cfg.url ? { url: cfg.url, ...(cfg.headers ? { headers: cfg.headers } : {}) } : { command: cfg.command, ...(cfg.args ? { args: cfg.args } : {}), ...(cfg.env ? { env: cfg.env } : {}) };
  }
  const hooks = m.hooks || read('hooks/hooks.json') ? 'hooks' : '', agents = got.files.some((f) => /^agents\//.test(f.path)) ? 'agents' : '';
  for (const k of [hooks, agents]) if (k) leftOut.push(`${k} (made for another program)`);
  if (!skills.length && !commands.length && !Object.keys(mcpServers).length) return null;
  const manifest = { name: m.name, version: m.version, description: m.description, skills, commands, mcpServers };
  return { ...got, leftOut, files: [...got.files, { path: 'drops-plugin.json', bytes: Buffer.from(JSON.stringify(manifest, null, 2)) }] };
}

/** Writes the files of a plugin to a folder of their own, complete or not at all. The plugin manager reads them from there. */
function savePlugin(found, dataDir) {
  const root = path.join(dataDir, 'plugin-sources');
  fs.mkdirSync(root, { recursive: true });
  const dir = path.join(root, `${nameFrom(found.source)}-${found.commit.slice(0, 12)}`);
  const side = fs.mkdtempSync(path.join(root, '.new-'));
  try {
    for (const f of found.files.files) {
      const target = path.resolve(side, f.path);
      if (!target.startsWith(side + path.sep)) throw new Error(`Refused a file outside the plugin folder: ${f.path}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.bytes);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(side, dir);
  } catch (e) { fs.rmSync(side, { recursive: true, force: true }); throw e; }
  return dir;
}

/**
 * Installs a plugin or an MCP server that `look` found. `ask(summary, dangerous)` gives '' for yes, or why not.
 * `host` is what the app lends: { dataDir, installPlugin(dir, digest), addMcpServer(name, config) }.
 */
async function install(found, { host, ask, signal = undefined }) {
  if (!host) throw new Error('Plugins and MCP servers can only be added in the DROPs window.');
  if (found.kind === 'plugin') {
    const warnings = skillStore.reviewFiles(found.files.files);
    const dir = savePlugin(found, host.dataDir);
    const without = found.files.leftOut?.length ? ` Left out: ${found.files.leftOut.join('; ')}.` : '';
    let done = false;
    try {
      const info = require('./plugins').inspectPlugin(dir);
      const no = await ask(`Plugin "${info.name}" ${info.version} from github.com/${found.source}. ${info.description} ${info.access.join('. ')}.${without}${warnings.length ? ` Warning: it ${warnings.join('; ')}.` : ''}`, warnings.length > 0);
      if (no) return no;
      if (signal?.aborted) throw new Error('Stopped.');
      await host.installPlugin(dir, info.digest);
      done = true;
      return { ok: true, text: `Installed the plugin "${info.name}" ${info.version}. ${info.access.join('. ')}.${without}${info.capabilities.mcpServers.length ? ' If its MCP server does not show up, the user has to approve it in Settings.' : ''} The user can remove it on the Plugins page.` };
    } finally { if (!done) fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const no = await ask(found.about, false);
  if (no) return no;
  if (signal?.aborted) throw new Error('Stopped.');
  const row = await host.addMcpServer(found.name, found.config);
  if (row.signIn || /sign/.test(row.status)) return { ok: true, text: `Added the MCP server "${found.name}". It needs the user's sign-in: ask them to press Sign in next to it in Settings. Its tools come after that.` };
  return { ok: true, text: `Connected the MCP server "${found.name}" with ${row.tools.length} tool${row.tools.length === 1 ? '' : 's'}: ${row.tools.slice(0, 30).join(', ')}. They can be used from the next step on. The user can remove it in Settings.` };
}

/**
 * Adds one server to the settings and connects it. A server that does not start is taken out again. The approval of the
 * settings covers all servers in them, so nothing is added next to one the user has not approved.
 */
async function addMcpServer(name, config, { getServers, setServers, trusted, trust, sync }) {
  const before = getServers();
  const same = Object.entries(before).find(([, c]) => JSON.stringify([c.url, c.command, c.args]) === JSON.stringify([config.url, config.command, config.args]));
  if (same) throw new Error(`This MCP server is already there as "${same[0]}".`);
  if (Object.keys(before).length && !trusted(before)) throw new Error('Settings has MCP servers that wait for the user\'s approval. They have to be approved or removed there first.');
  if (Object.hasOwn(before, name)) throw new Error(`Another MCP server is already named "${name}". The user can add this one in Settings under another name.`);
  await setServers({ ...before, [name]: config });
  trust(getServers());
  const row = (await sync()).find((r) => r.name === name);
  if (row && (row.status !== 'error' || row.signIn)) return row;
  const { [name]: _gone, ...rest } = getServers();
  await setServers(rest);
  trust(rest);
  await sync();
  throw new Error(`It did not start, so it was taken out again: ${row?.error || 'no answer'}`);
}

module.exports = { look, install, addMcpServer, askedByUser, savePlugin };
