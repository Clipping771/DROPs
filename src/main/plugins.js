// Plugin manager (A5): inspect, install, list, update, and remove bundled packages of skills, MCP servers, hooks, and commands.
const fs = require('fs');
const path = require('path');

const SIMPLE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const CANON_HOOK_EVENTS = {
  sessionstart: 'SessionStart',
  userpromptsubmit: 'UserPromptSubmit',
  pretooluse: 'PreToolUse',
  posttooluse: 'PostToolUse',
  stop: 'Stop',
};

function pluginsRoot(dataDir) {
  return path.join(dataDir, 'plugins');
}

function registryFile(dataDir) {
  return path.join(pluginsRoot(dataDir), 'registry.json');
}

function assertSimpleName(value, kind) {
  const s = typeof value === 'string' ? value : '';
  if (!s || s === '.' || s === '..' || s.includes('/') || s.includes('\\') || !SIMPLE_NAME_RE.test(s)) {
    throw new Error(`Invalid ${kind} name: "${value}"`);
  }
  return s;
}

function assertDirectChildPath(parentDir, targetName, kind) {
  const safeName = assertSimpleName(targetName, kind);
  const parentResolved = path.resolve(parentDir);
  const targetResolved = path.resolve(parentResolved, safeName);
  if (path.dirname(targetResolved) !== parentResolved) {
    throw new Error(`Plugin ${kind} target escapes ${kind} directory: "${targetName}"`);
  }
  if (fs.existsSync(parentResolved)) {
    const parentReal = fs.realpathSync(parentResolved);
    try {
      const st = fs.lstatSync(targetResolved);
      if (st.isSymbolicLink()) {
        throw new Error(`Plugin ${kind} target cannot be a symbolic link: "${targetName}"`);
      }
      if (fs.realpathSync(path.dirname(targetResolved)) !== parentReal) {
        throw new Error(`Plugin ${kind} target escapes ${kind} directory via link: "${targetName}"`);
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
    }
  }
  return targetResolved;
}

function assertRealInside(rootReal, targetPath, kind, allowRoot = false) {
  let st;
  try {
    st = fs.lstatSync(targetPath);
  } catch {
    throw new Error(`Plugin ${kind} path does not exist: "${targetPath}"`);
  }
  const realTarget = fs.realpathSync(targetPath);
  if (st.isSymbolicLink() && !realTarget.startsWith(rootReal + path.sep) && (!allowRoot || realTarget !== rootReal)) {
    throw new Error(`Plugin ${kind} symlink escapes plugin root: "${targetPath}"`);
  }
  if (!realTarget.startsWith(rootReal + path.sep) && (!allowRoot || realTarget !== rootReal)) {
    throw new Error(`Plugin ${kind} path escapes plugin root: "${targetPath}"`);
  }
  return realTarget;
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
      assertSimpleName(String(m.name), 'plugin');
      return { manifest: m, manifestPath: p, sourceDir: abs };
    }
  }
  throw new Error('No drops-plugin.json or plugin.json found in plugin folder.');
}

function parseHooksSetting(rawHooks) {
  if (!rawHooks) return {};
  if (typeof rawHooks === 'string') {
    const trimmed = rawHooks.trim();
    if (!trimmed) return {};
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? parsed : {};
  }
  return typeof rawHooks === 'object' ? { ...rawHooks } : {};
}

function collectPluginHooks(manifest, name, store) {
  const hooksMap = manifest.hooks && typeof manifest.hooks === 'object' ? manifest.hooks : {};
  const entries = [];
  for (const [ev, rawList] of Object.entries(hooksMap)) {
    const canon = CANON_HOOK_EVENTS[String(ev).toLowerCase()];
    if (!canon) throw new Error(`Unsupported hook event "${ev}" in plugin "${name}".`);
    const list = Array.isArray(rawList) ? rawList : [rawList];
    for (const item of list) {
      if (!item || typeof item !== 'object') throw new Error(`Invalid hook entry under "${ev}" in plugin "${name}".`);
      const inner = Array.isArray(item.hooks) ? item.hooks : [item];
      for (const h of inner) {
        const command = typeof h?.command === 'string' ? h.command.trim() : '';
        if (!command) throw new Error(`Hook under "${ev}" in plugin "${name}" is missing a valid "command".`);
        entries.push({
          event: canon,
          entry: {
            ...(typeof item.matcher === 'string' && item.matcher ? { matcher: item.matcher } : {}),
            ...(typeof h.matcher === 'string' && h.matcher ? { matcher: h.matcher } : {}),
            command,
            ...(Number(h.timeout || item.timeout) > 0 ? { timeout: Math.min(600, Math.max(1, Number(h.timeout || item.timeout))) } : {}),
            plugin: name,
          },
        });
      }
    }
  }
  if (entries.length && !store) {
    throw new Error('Plugin defines hooks but settings store is unavailable.');
  }
  if (entries.length && store) {
    // Validate existing hooks setting can be parsed before mutating anything.
    parseHooksSetting(store.getSettings()?.hooks);
  }
  return entries;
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

function copyDirSync(src, dst, rootReal) {
  assertRealInside(rootReal, src, 'directory', true);
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    assertRealInside(rootReal, s, 'file', true);
    const st = fs.statSync(s);
    if (st.isDirectory()) copyDirSync(s, d, rootReal);
    else fs.copyFileSync(s, d);
  }
}

function prepareInstallPlan(manifest, abs, dataDir, store) {
  const name = assertSimpleName(String(manifest.name), 'plugin');
  const rootReal = fs.realpathSync(abs);
  const skillsDir = path.join(dataDir, 'skills');
  const cmdsDir = path.join(dataDir, 'commands');

  const skills = [];
  for (const s of (Array.isArray(manifest.skills) ? manifest.skills : [])) {
    const rel = typeof s === 'string' ? s : s?.path;
    const rawName = typeof s === 'string' ? path.basename(s) : (s?.name !== undefined ? s.name : path.basename(rel || ''));
    if (!rel) continue;
    const sName = assertSimpleName(rawName, 'skill');
    const srcSkill = path.resolve(abs, rel);
    if (!srcSkill.startsWith(abs + path.sep) && srcSkill !== abs) {
      throw new Error(`Plugin skill path escapes plugin root: ${rel}`);
    }
    assertRealInside(rootReal, srcSkill, 'skill', srcSkill === abs);
    const targetName = `${name}--${sName}`;
    const dstSkill = assertDirectChildPath(skillsDir, targetName, 'skill');
    skills.push({ srcSkill, dstSkill, targetName });
  }

  const commands = [];
  for (const c of (Array.isArray(manifest.commands) ? manifest.commands : [])) {
    const rel = typeof c === 'string' ? c : c?.path;
    if (!rel) continue;
    const srcCmd = path.resolve(abs, rel);
    if (!srcCmd.startsWith(abs + path.sep)) {
      throw new Error(`Plugin command path escapes plugin root: ${rel}`);
    }
    assertRealInside(rootReal, srcCmd, 'command');
    if (!fs.statSync(srcCmd).isFile()) {
      throw new Error(`Plugin command path is not a file: ${rel}`);
    }
    const rawName = typeof c === 'string' ? path.basename(c) : (c?.name !== undefined ? c.name : path.basename(srcCmd));
    const cName = assertSimpleName(rawName, 'command');
    const ext = path.extname(srcCmd);
    const fileName = ext && !cName.endsWith(ext) ? `${cName}${ext}` : cName;
    const dstName = `${name}--${fileName}`;
    const dstCmd = assertDirectChildPath(cmdsDir, dstName, 'command');
    commands.push({ srcCmd, dstCmd, dstName });
  }

  const hooks = collectPluginHooks(manifest, name, store);
  const pluginDest = assertDirectChildPath(pluginsRoot(dataDir), name, 'plugin');
  return { name, rootReal, pluginDest, skills, commands, hooks };
}

/** Installs a plugin after explicit user approval (approve: true). */
function installPlugin(sourceDir, { dataDir = '', store = null, approve = false } = {}) {
  if (approve !== true) throw new Error('Plugin installation requires explicit user approval after reviewing permissions.');
  const info = inspectPlugin(sourceDir);
  const { manifest, sourceDir: abs } = readManifest(sourceDir);
  // Validate everything (names, paths, symlinks, hooks) before touching any installed files.
  const plan = prepareInstallPlan(manifest, abs, dataDir, store);
  const { name, rootReal, pluginDest, skills, commands, hooks } = plan;

  if (readRegistry(dataDir)[name]) removePlugin(name, { dataDir, store });

  fs.rmSync(pluginDest, { recursive: true, force: true });
  copyDirSync(abs, pluginDest, rootReal);

  const installedSkills = [];
  for (const s of skills) {
    fs.rmSync(s.dstSkill, { recursive: true, force: true });
    copyDirSync(s.srcSkill, s.dstSkill, rootReal);
    installedSkills.push(s.targetName);
  }

  const installedMcp = [];
  const mcpMap = manifest.mcpServers && typeof manifest.mcpServers === 'object' ? manifest.mcpServers : {};
  const settingsPatch = {};
  if (Object.keys(mcpMap).length && store) {
    const cur = store.getSettings();
    const nextMcp = { ...(cur.mcpServers || {}) };
    for (const [id, cfg] of Object.entries(mcpMap)) {
      const key = `${name}:${id}`;
      nextMcp[key] = { ...(cfg || {}), plugin: name };
      installedMcp.push(key);
    }
    settingsPatch.mcpServers = nextMcp;
  }

  const installedHooks = [];
  if (hooks.length && store) {
    const cur = store.getSettings();
    const nextHooks = parseHooksSetting(cur.hooks);
    const rootObj = nextHooks.hooks && typeof nextHooks.hooks === 'object' ? { ...nextHooks.hooks } : nextHooks;
    for (const { event, entry } of hooks) {
      const list = Array.isArray(rootObj[event]) ? [...rootObj[event]] : [];
      list.push(entry);
      rootObj[event] = list;
      installedHooks.push({ event, command: entry.command });
    }
    settingsPatch.hooks = nextHooks.hooks && typeof nextHooks.hooks === 'object' ? { ...nextHooks, hooks: rootObj } : rootObj;
  }
  if (Object.keys(settingsPatch).length && store) {
    store.setSettings(settingsPatch);
  }

  const installedCommands = [];
  const cmdsDir = path.join(dataDir, 'commands');
  for (const c of commands) {
    fs.mkdirSync(cmdsDir, { recursive: true });
    fs.copyFileSync(c.srcCmd, c.dstCmd);
    installedCommands.push(c.dstName);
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
    installedHooks,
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
  const safeName = assertSimpleName(name, 'plugin');
  const reg = readRegistry(dataDir);
  const existing = reg[safeName];
  if (!existing?.sourceDir) throw new Error(`Plugin "${safeName}" is not installed or has no source directory.`);
  return installPlugin(existing.sourceDir, { dataDir, store, approve });
}

function removePlugin(name, { dataDir = '', store = null } = {}) {
  const safeName = assertSimpleName(name, 'plugin');
  const reg = readRegistry(dataDir);
  const existing = reg[safeName];
  if (!existing) return { removed: false };

  const skillsDir = path.join(dataDir, 'skills');
  for (const s of existing.installedSkills || []) {
    try {
      const dst = assertDirectChildPath(skillsDir, s, 'skill');
      fs.rmSync(dst, { recursive: true, force: true });
    } catch {
      // Never trust or delete paths read from registry.json that escape skillsDir.
    }
  }

  const cmdsDir = path.join(dataDir, 'commands');
  for (const c of existing.installedCommands || []) {
    try {
      const dst = assertDirectChildPath(cmdsDir, c, 'command');
      fs.rmSync(dst, { force: true });
    } catch {
      // Never trust or delete paths read from registry.json that escape cmdsDir.
    }
  }

  if (store) {
    const cur = store.getSettings();
    const patch = {};
    if (existing.installedMcp?.length) {
      const nextMcp = { ...(cur.mcpServers || {}) };
      for (const k of existing.installedMcp) delete nextMcp[k];
      patch.mcpServers = nextMcp;
    }
    if (existing.installedHooks?.length || cur.hooks) {
      try {
        const curHooks = parseHooksSetting(cur.hooks);
        const rootObj = curHooks.hooks && typeof curHooks.hooks === 'object' ? { ...curHooks.hooks } : { ...curHooks };
        let changed = false;
        for (const [ev, list] of Object.entries(rootObj)) {
          if (!Array.isArray(list)) continue;
          const filtered = list.filter((h) => h?.plugin !== safeName);
          if (filtered.length !== list.length) {
            changed = true;
            if (filtered.length) rootObj[ev] = filtered;
            else delete rootObj[ev];
          }
        }
        if (changed) {
          patch.hooks = curHooks.hooks && typeof curHooks.hooks === 'object' ? { ...curHooks, hooks: rootObj } : rootObj;
        }
      } catch {
        // Ignore unparseable user hooks on uninstall.
      }
    }
    if (Object.keys(patch).length) store.setSettings(patch);
  }

  const pluginDir = assertDirectChildPath(pluginsRoot(dataDir), safeName, 'plugin');
  fs.rmSync(pluginDir, { recursive: true, force: true });
  delete reg[safeName];
  writeRegistry(dataDir, reg);
  return { removed: true, name: safeName };
}

module.exports = { inspectPlugin, installPlugin, listPlugins, updatePlugin, removePlugin };
