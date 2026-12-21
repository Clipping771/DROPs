// Plugin manager (A5): inspect, install, list, update, and remove bundled packages of skills, MCP servers, hooks, and commands.
const fs = require('fs');
const path = require('path');

function pluginsRoot(dataDir) {
  return path.join(dataDir, 'plugins');
}

function registryFile(dataDir) {
  return path.join(pluginsRoot(dataDir), 'registry.json');
}

function readRegistry(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(registryFile(dataDir), 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function writeRegistry(dataDir, reg) {
  fs.mkdirSync(pluginsRoot(dataDir), { recursive: true });
  fs.writeFileSync(registryFile(dataDir), JSON.stringify(reg, null, 2), 'utf8');
}

function readManifest(sourceDir) {
  const abs = path.resolve(sourceDir);
  for (const file of ['drops-plugin.json', 'plugin.json']) {
    const p = path.join(abs, file);
    if (fs.existsSync(p)) {
      const m = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (!m || typeof m !== 'object' || !m.name) throw new Error(`${file} must include a valid "name".`);
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(String(m.name))) throw new Error(`Invalid plugin name: "${m.name}"`);
      return { manifest: m, manifestPath: p, sourceDir: abs };
    }
  }
  throw new Error('No drops-plugin.json or plugin.json found in plugin folder.');
}

/** Inspects a plugin package before installation and summarizes everything it can access. */
function inspectPlugin(sourceDir) {
  const { manifest, sourceDir: abs } = readManifest(sourceDir);
  const skills = Array.isArray(manifest.skills) ? manifest.skills : [];
  const mcpServers = manifest.mcpServers && typeof manifest.mcpServers === 'object' ? manifest.mcpServers : {};
  const hooks = manifest.hooks && typeof manifest.hooks === 'object' ? manifest.hooks : {};
  const commands = Array.isArray(manifest.commands) ? manifest.commands : [];
  const access = [];
  if (skills.length) access.push(`Adds ${skills.length} skill(s): ${skills.map((s) => typeof s === 'string' ? s : s.name).join(', ')}`);
  for (const [id, cfg] of Object.entries(mcpServers)) {
    const target = cfg?.command ? `${cfg.command} ${(cfg.args || []).join(' ')}`.trim() : (cfg?.url || 'MCP server');
    access.push(`Registers MCP server "${id}" (${target})`);
  }
  for (const [ev, list] of Object.entries(hooks)) {
    const count = Array.isArray(list) ? list.length : 1;
    access.push(`Adds ${count} "${ev}" hook(s) (runs shell commands on ${ev})`);
  }
  if (commands.length) access.push(`Adds ${commands.length} slash command(s): ${commands.map((c) => typeof c === 'string' ? c : c.name).join(', ')}`);
  return {
    name: String(manifest.name),
    version: String(manifest.version || '0.0.0'),
    description: String(manifest.description || ''),
    sourceDir: abs,
    capabilities: { skills: skills.length, mcpServers: Object.keys(mcpServers), hooks: Object.keys(hooks), commands: commands.length },
    access,
  };
}

function copyDirSync(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirSync(s, d);
    else fs.copyFileSync(s, d);
  }
}

/** Installs a plugin after explicit user approval (approve: true). */
function installPlugin(sourceDir, { dataDir = '', store = null, approve = false } = {}) {
  if (approve !== true) throw new Error('Plugin installation requires explicit user approval after reviewing permissions.');
  const info = inspectPlugin(sourceDir);
  const { manifest, sourceDir: abs } = readManifest(sourceDir);
  const name = info.name;
  if (readRegistry(dataDir)[name]) removePlugin(name, { dataDir, store });
  const dest = path.join(pluginsRoot(dataDir), name);
  fs.rmSync(dest, { recursive: true, force: true });
  copyDirSync(abs, dest);

  const installedSkills = [];
  const skillsDir = path.join(dataDir, 'skills');
  for (const s of (Array.isArray(manifest.skills) ? manifest.skills : [])) {
    const rel = typeof s === 'string' ? s : s.path;
    const sName = typeof s === 'string' ? path.basename(s) : (s.name || path.basename(rel || 'skill'));
    if (!rel) continue;
    const srcSkill = path.resolve(abs, rel);
    if (!srcSkill.startsWith(abs + path.sep) && srcSkill !== abs) throw new Error(`Plugin skill path escapes plugin root: ${rel}`);
    const targetName = `${name}--${sName}`;
    const dstSkill = path.join(skillsDir, targetName);
    fs.rmSync(dstSkill, { recursive: true, force: true });
    copyDirSync(srcSkill, dstSkill);
    installedSkills.push(targetName);
  }

  const installedMcp = [];
  const mcpMap = manifest.mcpServers && typeof manifest.mcpServers === 'object' ? manifest.mcpServers : {};
  if (Object.keys(mcpMap).length && store) {
    const cur = store.getSettings();
    const nextMcp = { ...(cur.mcpServers || {}) };
    for (const [id, cfg] of Object.entries(mcpMap)) {
      const key = `${name}:${id}`;
      nextMcp[key] = { ...(cfg || {}), plugin: name };
      installedMcp.push(key);
    }
    store.setSettings({ mcpServers: nextMcp });
  }

  const installedCommands = [];
  const cmdsDir = path.join(dataDir, 'commands');
  for (const c of (Array.isArray(manifest.commands) ? manifest.commands : [])) {
    const rel = typeof c === 'string' ? c : c.path;
    if (!rel) continue;
    const srcCmd = path.resolve(abs, rel);
    if (!srcCmd.startsWith(abs + path.sep)) throw new Error(`Plugin command path escapes plugin root: ${rel}`);
    fs.mkdirSync(cmdsDir, { recursive: true });
    const dstName = `${name}--${path.basename(srcCmd)}`;
    fs.copyFileSync(srcCmd, path.join(cmdsDir, dstName));
    installedCommands.push(dstName);
  }

  const reg = readRegistry(dataDir);
  reg[name] = {
    name,
    version: info.version,
    description: info.description,
    sourceDir: abs,
    installedAt: Date.now(),
    installedSkills,
    installedMcp,
    installedCommands,
    access: info.access,
  };
  writeRegistry(dataDir, reg);
  return reg[name];
}

function listPlugins({ dataDir }) {
  return Object.values(readRegistry(dataDir));
}

function updatePlugin(name, { dataDir = '', store = null, approve = false } = {}) {
  const reg = readRegistry(dataDir);
  const existing = reg[name];
  if (!existing?.sourceDir) throw new Error(`Plugin "${name}" is not installed or has no source directory.`);
  return installPlugin(existing.sourceDir, { dataDir, store, approve });
}

function removePlugin(name, { dataDir = '', store = null } = {}) {
  const reg = readRegistry(dataDir);
  const existing = reg[name];
  if (!existing) return { removed: false };
  for (const s of existing.installedSkills || []) fs.rmSync(path.join(dataDir, 'skills', s), { recursive: true, force: true });
  for (const c of existing.installedCommands || []) fs.rmSync(path.join(dataDir, 'commands', c), { force: true });
  if (existing.installedMcp?.length && store) {
    const cur = store.getSettings();
    const nextMcp = { ...(cur.mcpServers || {}) };
    for (const k of existing.installedMcp) delete nextMcp[k];
    store.setSettings({ mcpServers: nextMcp });
  }
  fs.rmSync(path.join(pluginsRoot(dataDir), name), { recursive: true, force: true });
  delete reg[name];
  writeRegistry(dataDir, reg);
  return { removed: true, name };
}

module.exports = { inspectPlugin, installPlugin, listPlugins, updatePlugin, removePlugin };
