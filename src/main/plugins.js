// Plugin manager (A5): inspect, install, list, update, and remove bundled packages of skills, MCP servers, hooks, and commands.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SIMPLE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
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

function assertSafeSegment(value, kind) {
  const s = typeof value === 'string' ? value : '';
  if (
    !s ||
    s === '.' ||
    s === '..' ||
    s.includes('/') ||
    s.includes('\\') ||
    s.endsWith('.') ||
    WINDOWS_RESERVED_RE.test(s) ||
    !/^[a-z0-9][a-z0-9._-]{0,129}$/i.test(s)
  ) {
    throw new Error(`Invalid ${kind} name: "${value}"`);
  }
  return s;
}

function assertSimpleName(value, kind) {
  const s = assertSafeSegment(value, kind);
  if (!SIMPLE_NAME_RE.test(s) || s.includes('--')) {
    throw new Error(`Invalid ${kind} name (reserved or contains "--"): "${value}"`);
  }
  if (kind === 'plugin' && s.toLowerCase() === 'registry.json') {
    throw new Error('Reserved plugin name: "registry.json"');
  }
  return s;
}

function assertUnlinkedDir(dirPath, label) {
  try {
    const st = fs.lstatSync(dirPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to use linked ${label} directory: "${dirPath}"`);
    }
    if (!st.isDirectory()) {
      throw new Error(`${label} path is not a directory: "${dirPath}"`);
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }
}

function assertUnlinkedDataSubdir(dataDir, subName, label) {
  assertUnlinkedDir(dataDir, 'data');
  const subDir = path.join(dataDir, subName);
  assertUnlinkedDir(subDir, label);
  if (fs.existsSync(subDir) && fs.existsSync(dataDir)) {
    const expectedReal = path.join(fs.realpathSync(dataDir), subName);
    if (fs.realpathSync(subDir) !== expectedReal) {
      throw new Error(`Refusing to use linked ${label} directory: "${subDir}"`);
    }
  }
  return subDir;
}

function assertDirectChildPath(parentDir, targetName, kind) {
  const safeName = assertSafeSegment(targetName, kind);
  const parentResolved = path.resolve(parentDir);
  const targetResolved = path.resolve(parentResolved, safeName);
  if (path.dirname(targetResolved) !== parentResolved) {
    throw new Error(`Plugin ${kind} target escapes ${kind} directory: "${targetName}"`);
  }
  if (fs.existsSync(parentResolved)) {
    assertUnlinkedDir(parentResolved, kind);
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
  assertUnlinkedDataSubdir(dataDir, 'plugins', 'plugins');
  fs.mkdirSync(pluginsRoot(dataDir), { recursive: true });
  require('../bit/reliability').atomicWriteFile(registryFile(dataDir), JSON.stringify(reg, null, 2));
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

function collectPluginHooks(manifest, name, store, { allowNoStore = false } = {}) {
  const hooksMap = manifest.hooks && typeof manifest.hooks === 'object' ? manifest.hooks : {};
  const entries = [];
  for (const [ev, rawList] of Object.entries(hooksMap)) {
    const canon = CANON_HOOK_EVENTS[String(ev).toLowerCase()];
    if (!canon) throw new Error(`Unsupported hook event "${ev}" in plugin "${name}".`);
    const list = Array.isArray(rawList) ? rawList : [rawList];
    for (const item of list) {
      if (!item || typeof item !== 'object') throw new Error(`Invalid hook entry under "${ev}" in plugin "${name}".`);
      if (item.matcher !== undefined && typeof item.matcher !== 'string') {
        throw new Error(`Invalid hook matcher under "${ev}" in plugin "${name}": matcher must be a string.`);
      }
      const inner = Array.isArray(item.hooks) ? item.hooks : [item];
      for (const h of inner) {
        if (!h || typeof h !== 'object') throw new Error(`Invalid hook entry under "${ev}" in plugin "${name}".`);
        if (h.matcher !== undefined && typeof h.matcher !== 'string') {
          throw new Error(`Invalid hook matcher under "${ev}" in plugin "${name}": matcher must be a string.`);
        }
        const command = typeof h.command === 'string' ? h.command.trim() : '';
        if (!command) throw new Error(`Hook under "${ev}" in plugin "${name}" is missing a valid "command".`);
        const matcher = typeof h.matcher === 'string' ? h.matcher : (typeof item.matcher === 'string' ? item.matcher : '');
        const timeout = Number(h.timeout || item.timeout) > 0 ? Math.min(600, Math.max(1, Number(h.timeout || item.timeout))) : 60;
        entries.push({
          event: canon,
          rawEvent: ev,
          entry: {
            ...(matcher ? { matcher } : {}),
            command,
            timeout,
            plugin: name,
          },
        });
      }
    }
  }
  if (entries.length && !allowNoStore && !store) {
    throw new Error('Plugin defines hooks but settings store is unavailable.');
  }
  if (entries.length && store) {
    parseHooksSetting(store.getSettings()?.hooks);
  }
  return entries;
}

function computePackageDigest(abs, rootReal) {
  const hash = crypto.createHash('sha256');
  const walk = (dir) => {
    assertRealInside(rootReal, dir, 'directory', true);
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(abs, full).replace(/\\/g, '/');
      assertRealInside(rootReal, full, 'file', true);
      const st = fs.statSync(full);
      if (st.isDirectory()) {
        hash.update(`D:${rel}\n`);
        walk(full);
      } else {
        const buf = fs.readFileSync(full);
        hash.update(`F:${rel}:${buf.length}\n`);
        hash.update(buf);
      }
    }
  };
  walk(abs);
  return hash.digest('hex').slice(0, 24);
}

/** Inspects a plugin package before installation and summarizes everything it can access. */
function inspectPlugin(sourceDir) {
  const { manifest, sourceDir: abs } = readManifest(sourceDir);
  const name = String(manifest.name);
  const skills = Array.isArray(manifest.skills) ? manifest.skills : [];
  const mcpServers = manifest.mcpServers && typeof manifest.mcpServers === 'object' ? manifest.mcpServers : {};
  const hooks = collectPluginHooks(manifest, name, null, { allowNoStore: true });
  const commands = Array.isArray(manifest.commands) ? manifest.commands : [];
  const access = [];
  if (skills.length) access.push(`Adds ${skills.length} skill(s): ${skills.map((s) => typeof s === 'string' ? s : s.name).join(', ')}`);
  for (const [id, cfg] of Object.entries(mcpServers)) {
    const target = cfg?.command ? `${cfg.command} ${(cfg.args || []).join(' ')}`.trim() : (cfg?.url || 'MCP server');
    const envKeys = cfg?.env && typeof cfg.env === 'object' ? Object.keys(cfg.env) : [];
    const envNote = envKeys.length ? `; env: ${envKeys.join(', ')}` : '';
    access.push(`Registers MCP server "${id}" (${target}${envNote})`);
  }
  for (const { event, rawEvent, entry } of hooks) {
    const matcherLabel = entry.matcher ? `"${entry.matcher}"` : '"*" (all tools)';
    const evLabel = rawEvent && rawEvent !== event ? `${event} (${rawEvent})` : event;
    access.push(`Adds ${evLabel} hook (matcher: ${matcherLabel}, timeout: ${entry.timeout}s): ${entry.command}`);
  }
  if (commands.length) access.push(`Adds ${commands.length} slash command(s): ${commands.map((c) => typeof c === 'string' ? c : c.name).join(', ')}`);
  const rootReal = fs.realpathSync(abs);
  const digest = computePackageDigest(abs, rootReal);
  return {
    name,
    version: String(manifest.version || '0.0.0'),
    description: String(manifest.description || ''),
    sourceDir: abs,
    digest,
    capabilities: { skills: skills.length, mcpServers: Object.keys(mcpServers), hooks: Object.keys(manifest.hooks || {}), commands: commands.length },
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

function assertNoOwnershipConflict(parentDir, targetName, ownerPlugin, reg, kind) {
  if (!fs.existsSync(parentDir)) return;
  const entries = fs.readdirSync(parentDir);
  const clash = entries.find((e) => e.toLowerCase() === targetName.toLowerCase());
  if (!clash) return;
  const ownedBySelf = ownerPlugin && reg[ownerPlugin] && (
    (kind === 'skill' ? reg[ownerPlugin].installedSkills : reg[ownerPlugin].installedCommands) || []
  ).some((x) => x.toLowerCase() === clash.toLowerCase());
  if (ownedBySelf) return;
  let ownerLabel = 'user';
  for (const [pName, pInfo] of Object.entries(reg)) {
    const list = (kind === 'skill' ? pInfo?.installedSkills : pInfo?.installedCommands) || [];
    if (list.some((x) => x.toLowerCase() === clash.toLowerCase())) {
      ownerLabel = `plugin "${pName}"`;
      break;
    }
  }
  throw new Error(`${kind === 'skill' ? 'Skill' : 'Command'} "${targetName}" already exists (belongs to ${ownerLabel}).`);
}

function prepareInstallPlan(manifest, abs, dataDir, store, reg) {
  const name = assertSimpleName(String(manifest.name), 'plugin');
  for (const k of Object.keys(reg)) {
    if (k.toLowerCase() === name.toLowerCase() && k !== name) {
      throw new Error(`Plugin name "${name}" collides with already installed plugin "${k}" (case-insensitive).`);
    }
  }

  assertUnlinkedDataSubdir(dataDir, 'plugins', 'plugins');
  const skillsDir = assertUnlinkedDataSubdir(dataDir, 'skills', 'skills');
  const cmdsDir = assertUnlinkedDataSubdir(dataDir, 'commands', 'commands');

  const rootReal = fs.realpathSync(abs);

  const skills = [];
  const seenSkills = new Set();
  for (const s of (Array.isArray(manifest.skills) ? manifest.skills : [])) {
    const rel = typeof s === 'string' ? s : s?.path;
    const rawName = typeof s === 'string' ? path.basename(s) : (s?.name !== undefined ? s.name : path.basename(rel || ''));
    if (!rel) continue;
    const sName = assertSimpleName(rawName, 'skill');
    if (seenSkills.has(sName.toLowerCase())) throw new Error(`Duplicate skill name in plugin "${name}": "${sName}"`);
    seenSkills.add(sName.toLowerCase());
    const srcSkill = path.resolve(abs, rel);
    if (!srcSkill.startsWith(abs + path.sep) && srcSkill !== abs) {
      throw new Error(`Plugin skill path escapes plugin root: ${rel}`);
    }
    assertRealInside(rootReal, srcSkill, 'skill', srcSkill === abs);
    const targetName = `${name}--${sName}`;
    const dstSkill = assertDirectChildPath(skillsDir, targetName, 'skill');
    assertNoOwnershipConflict(skillsDir, targetName, name, reg, 'skill');
    skills.push({ srcSkill, dstSkill, targetName });
  }

  const commands = [];
  const seenCmds = new Set();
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
    if (seenCmds.has(fileName.toLowerCase())) throw new Error(`Duplicate command name in plugin "${name}": "${fileName}"`);
    seenCmds.add(fileName.toLowerCase());
    const dstName = `${name}--${fileName}`;
    const dstCmd = assertDirectChildPath(cmdsDir, dstName, 'command');
    assertNoOwnershipConflict(cmdsDir, dstName, name, reg, 'command');
    commands.push({ srcCmd, dstCmd, dstName });
  }

  const hooks = collectPluginHooks(manifest, name, store);
  const pluginDest = assertDirectChildPath(pluginsRoot(dataDir), name, 'plugin');
  return { name, rootReal, pluginDest, skillsDir, cmdsDir, skills, commands, hooks };
}

function stripPluginFromSettings(curSettings, safeName, existingMcp = []) {
  const patch = {};
  if (existingMcp.length || curSettings.mcpServers) {
    const nextMcp = { ...(curSettings.mcpServers || {}) };
    let changed = false;
    for (const k of existingMcp) {
      if (k in nextMcp) { delete nextMcp[k]; changed = true; }
    }
    for (const [k, v] of Object.entries(nextMcp)) {
      if (v && v.plugin === safeName) { delete nextMcp[k]; changed = true; }
    }
    if (changed) patch.mcpServers = nextMcp;
  }
  if (curSettings.hooks) {
    try {
      const curHooks = parseHooksSetting(curSettings.hooks);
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
      // Ignore unparseable user hooks on strip.
    }
  }
  return patch;
}

function renameAsideOrThrowInUse(targetPath, asidePath) {
  if (!fs.existsSync(targetPath)) return false;
  try {
    fs.renameSync(targetPath, asidePath);
    return true;
  } catch (err) {
    if (err && ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(err.code)) {
      throw new Error('The plugin is in use, stop it and try again.');
    }
    throw err;
  }
}

/** Installs a plugin after explicit user approval (approve: true) and matching expectedDigest. */
function installPlugin(sourceDir, { dataDir = '', store = null, approve = false, expectedDigest = undefined } = {}) {
  if (approve !== true) throw new Error('Plugin installation requires explicit user approval after reviewing permissions.');
  if (typeof expectedDigest !== 'string' || !expectedDigest) {
    throw new Error('Plugin installation requires expectedDigest from inspectPlugin.');
  }
  const info = inspectPlugin(sourceDir);
  if (info.digest !== expectedDigest) {
    throw new Error('Plugin changed after inspection; please inspect and approve again.');
  }
  const { manifest, sourceDir: abs } = readManifest(sourceDir);
  const reg = readRegistry(dataDir);
  const plan = prepareInstallPlan(manifest, abs, dataDir, store, reg);
  const { name, rootReal, pluginDest, skillsDir, cmdsDir, skills, commands, hooks } = plan;

  // Stage and validate the entire new version in a temporary folder before touching installed files.
  const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-plugin-stage-'));
  fs.mkdirSync(pluginsRoot(dataDir), { recursive: true });
  const backupRoot = fs.mkdtempSync(path.join(pluginsRoot(dataDir), `.bak-${name}-`));
  let keepBackup = false;
  const stagedPlugin = path.join(stageRoot, 'plugin');
  const stagedSkills = [];
  const stagedCmds = [];

  try {
    copyDirSync(abs, stagedPlugin, rootReal);
    for (let i = 0; i < skills.length; i++) {
      const dst = path.join(stageRoot, `skill-${i}`);
      copyDirSync(skills[i].srcSkill, dst, rootReal);
      stagedSkills.push({ stage: dst, target: skills[i].dstSkill, name: skills[i].targetName });
    }
    for (let i = 0; i < commands.length; i++) {
      const dst = path.join(stageRoot, `cmd-${i}`);
      assertRealInside(rootReal, commands[i].srcCmd, 'command');
      fs.copyFileSync(commands[i].srcCmd, dst);
      stagedCmds.push({ stage: dst, target: commands[i].dstCmd, name: commands[i].dstName });
    }

    // Snapshot existing version for rollback if anything fails during swap.
    const prevRegEntry = reg[name] ? JSON.parse(JSON.stringify(reg[name])) : null;
    const prevSettings = store ? JSON.parse(JSON.stringify(store.getSettings() || {})) : null;
    const backups = [];
    const backupTarget = (targetPath, isDir) => {
      if (!fs.existsSync(targetPath)) return;
      const bakPath = path.join(backupRoot, `bak-${backups.length}`);
      fs.cpSync(targetPath, bakPath, { recursive: isDir });
      backups.push({ targetPath, bakPath, isDir });
    };

    // Move the old plugin folder aside FIRST: if it is locked (EBUSY/EPERM), nothing else has changed.
    let movedPluginBackup = null;
    if (prevRegEntry) {
      const pluginBak = path.join(backupRoot, 'plugin');
      if (renameAsideOrThrowInUse(pluginDest, pluginBak)) {
        movedPluginBackup = { targetPath: pluginDest, bakPath: pluginBak, isDir: true };
      }
      for (const s of prevRegEntry.installedSkills || []) {
        try { backupTarget(assertDirectChildPath(skillsDir, s, 'skill'), true); } catch { /* ignore untrusted */ }
      }
      for (const c of prevRegEntry.installedCommands || []) {
        try { backupTarget(assertDirectChildPath(cmdsDir, c, 'command'), false); } catch { /* ignore untrusted */ }
      }
    }

    try {
      if (prevRegEntry) {
        for (const s of prevRegEntry.installedSkills || []) {
          try { fs.rmSync(assertDirectChildPath(skillsDir, s, 'skill'), { recursive: true, force: true }); } catch { /* ignore */ }
        }
        for (const c of prevRegEntry.installedCommands || []) {
          try { fs.rmSync(assertDirectChildPath(cmdsDir, c, 'command'), { force: true }); } catch { /* ignore */ }
        }
      }

      fs.cpSync(stagedPlugin, pluginDest, { recursive: true });

      const installedSkills = [];
      for (const s of stagedSkills) {
        fs.rmSync(s.target, { recursive: true, force: true });
        fs.cpSync(s.stage, s.target, { recursive: true });
        installedSkills.push(s.name);
      }

      const installedCommands = [];
      for (const c of stagedCmds) {
        fs.mkdirSync(cmdsDir, { recursive: true });
        fs.copyFileSync(c.stage, c.target);
        installedCommands.push(c.name);
      }

      const installedMcp = [];
      const installedHooks = [];
      if (store) {
        const cur = store.getSettings();
        const patch = stripPluginFromSettings(cur, name, prevRegEntry?.installedMcp || []);
        const mcpMap = manifest.mcpServers && typeof manifest.mcpServers === 'object' ? manifest.mcpServers : {};
        if (Object.keys(mcpMap).length) {
          const nextMcp = { ...(patch.mcpServers || cur.mcpServers || {}) };
          for (const [id, cfg] of Object.entries(mcpMap)) {
            const key = `${name}:${id}`;
            nextMcp[key] = { ...(cfg || {}), plugin: name };
            installedMcp.push(key);
          }
          patch.mcpServers = nextMcp;
        }
        if (hooks.length) {
          const baseHooks = parseHooksSetting(patch.hooks !== undefined ? patch.hooks : cur.hooks);
          const rootObj = baseHooks.hooks && typeof baseHooks.hooks === 'object' ? { ...baseHooks.hooks } : baseHooks;
          for (const { event, entry } of hooks) {
            const list = Array.isArray(rootObj[event]) ? [...rootObj[event]] : [];
            list.push(entry);
            rootObj[event] = list;
            installedHooks.push({ event, command: entry.command });
          }
          patch.hooks = baseHooks.hooks && typeof baseHooks.hooks === 'object' ? { ...baseHooks, hooks: rootObj } : rootObj;
        }
        if (Object.keys(patch).length) store.setSettings(patch);
      }

      const nextReg = readRegistry(dataDir);
      nextReg[name] = {
        name,
        version: info.version,
        description: info.description,
        sourceDir: abs,
        digest: info.digest,
        installedAt: Date.now(),
        installedSkills,
        installedMcp,
        installedHooks,
        installedCommands,
        access: info.access,
      };
      writeRegistry(dataDir, nextReg);
      return nextReg[name];
    } catch (swapErr) {
      // Isolated rollback: run each restore step independently so one failure never blocks the others.
      const restoreErrors = [];
      const tryStep = (label, fn) => {
        try { fn(); } catch (e) { restoreErrors.push(`${label}: ${e.message}`); }
      };

      for (const s of stagedSkills) {
        tryStep(`clean skill ${s.name}`, () => fs.rmSync(s.target, { recursive: true, force: true }));
      }
      for (const c of stagedCmds) {
        tryStep(`clean command ${c.name}`, () => fs.rmSync(c.target, { force: true }));
      }
      for (const b of backups) {
        tryStep(`restore ${path.basename(b.targetPath)}`, () => {
          fs.rmSync(b.targetPath, { recursive: true, force: true });
          fs.mkdirSync(path.dirname(b.targetPath), { recursive: true });
          fs.cpSync(b.bakPath, b.targetPath, { recursive: b.isDir });
        });
      }
      if (movedPluginBackup) {
        tryStep(`restore plugin ${name}`, () => {
          fs.rmSync(movedPluginBackup.targetPath, { recursive: true, force: true });
          fs.renameSync(movedPluginBackup.bakPath, movedPluginBackup.targetPath);
        });
      } else {
        tryStep(`clean plugin ${name}`, () => fs.rmSync(pluginDest, { recursive: true, force: true }));
      }
      if (store && prevSettings) {
        tryStep('restore settings', () => {
          store.setSettings({ mcpServers: prevSettings.mcpServers || {}, hooks: prevSettings.hooks });
        });
      }
      tryStep('restore registry', () => {
        const rollbackReg = readRegistry(dataDir);
        if (prevRegEntry) rollbackReg[name] = prevRegEntry;
        else delete rollbackReg[name];
        writeRegistry(dataDir, rollbackReg);
      });

      if (restoreErrors.length) {
        keepBackup = true;
        throw new Error(`${swapErr.message} (rollback incomplete: ${restoreErrors.join('; ')}; backup kept at: ${backupRoot})`);
      }
      throw swapErr;
    }
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
    if (!keepBackup) {
      try { fs.rmSync(backupRoot, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

function listPlugins({ dataDir }) {
  return Object.values(readRegistry(dataDir));
}

function inspectPluginUpdate(name, { dataDir = '' } = {}) {
  const safeName = assertSimpleName(name, 'plugin');
  const reg = readRegistry(dataDir);
  const existing = reg[safeName];
  if (!existing?.sourceDir) throw new Error(`Plugin "${safeName}" is not installed or has no source directory.`);
  const info = inspectPlugin(existing.sourceDir);
  const prevAccess = new Set(existing.access || []);
  const nextAccess = new Set(info.access || []);
  return {
    name: safeName,
    currentVersion: existing.version || '0.0.0',
    newVersion: info.version,
    currentDigest: existing.digest || '',
    digest: info.digest,
    changed: existing.digest !== info.digest,
    sourceDir: existing.sourceDir,
    access: info.access,
    addedAccess: info.access.filter((a) => !prevAccess.has(a)),
    removedAccess: (existing.access || []).filter((a) => !nextAccess.has(a)),
  };
}

function updatePlugin(name, { dataDir = '', store = null, approve = false, expectedDigest = undefined } = {}) {
  const safeName = assertSimpleName(name, 'plugin');
  const reg = readRegistry(dataDir);
  const existing = reg[safeName];
  if (!existing?.sourceDir) throw new Error(`Plugin "${safeName}" is not installed or has no source directory.`);
  return installPlugin(existing.sourceDir, { dataDir, store, approve, expectedDigest });
}

function removePlugin(name, { dataDir = '', store = null } = {}) {
  const safeName = assertSimpleName(name, 'plugin');
  const reg = readRegistry(dataDir);
  const existing = reg[safeName];
  if (!existing) return { removed: false };

  // Move the plugin folder aside FIRST so a locked folder fails before any skill, command, or setting is removed.
  const pluginDir = assertDirectChildPath(pluginsRoot(dataDir), safeName, 'plugin');
  const asideRoot = fs.existsSync(pluginsRoot(dataDir))
    ? fs.mkdtempSync(path.join(pluginsRoot(dataDir), `.rem-${safeName}-`))
    : null;
  const asidePlugin = asideRoot ? path.join(asideRoot, 'plugin') : null;
  try {
    if (asidePlugin) renameAsideOrThrowInUse(pluginDir, asidePlugin);
  } catch (err) {
    if (asideRoot) { try { fs.rmSync(asideRoot, { recursive: true, force: true }); } catch { /* ignore */ } }
    throw err;
  }

  const skillsDir = assertUnlinkedDataSubdir(dataDir, 'skills', 'skills');
  for (const s of existing.installedSkills || []) {
    try {
      const dst = assertDirectChildPath(skillsDir, s, 'skill');
      fs.rmSync(dst, { recursive: true, force: true });
    } catch {
      // Never trust or delete paths read from registry.json that escape skillsDir.
    }
  }

  const cmdsDir = assertUnlinkedDataSubdir(dataDir, 'commands', 'commands');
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
    const patch = stripPluginFromSettings(cur, safeName, existing.installedMcp || []);
    if (Object.keys(patch).length) store.setSettings(patch);
  }

  delete reg[safeName];
  writeRegistry(dataDir, reg);
  if (asideRoot) {
    try { fs.rmSync(asideRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return { removed: true, name: safeName };
}

module.exports = { inspectPlugin, inspectPluginUpdate, installPlugin, listPlugins, updatePlugin, removePlugin };
