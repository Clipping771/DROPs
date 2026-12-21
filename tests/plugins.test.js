'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const plugins = require('../src/main/plugins');

test('A5: inspect, install (requires approval), list, update, and remove plugin bundle', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-a5-plugins-'));
  const pkgDir = path.join(root, 'pkg');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(path.join(pkgDir, 'skills', 'hello'), { recursive: true });
  fs.mkdirSync(path.join(pkgDir, 'commands'), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'skills', 'hello', 'SKILL.md'), '# Hello skill\n');
  fs.writeFileSync(path.join(pkgDir, 'commands', 'greet.md'), 'Say hello\n');
  fs.writeFileSync(path.join(pkgDir, 'drops-plugin.json'), JSON.stringify({
    name: 'starter-pack',
    version: '1.0.0',
    description: 'Sample plugin',
    skills: [{ name: 'hello', path: 'skills/hello' }],
    mcpServers: { docs: { command: 'node', args: ['server.js'] } },
    hooks: { preToolUse: [{ command: 'echo check' }] },
    commands: [{ name: 'greet', path: 'commands/greet.md' }],
  }));

  let settings = { mcpServers: {} };
  const store = {
    getSettings: () => settings,
    setSettings: (patch) => { settings = { ...settings, ...patch }; return settings; },
  };

  try {
    const info = plugins.inspectPlugin(pkgDir);
    assert.equal(info.name, 'starter-pack');
    assert.equal(info.version, '1.0.0');
    assert.ok(info.access.some((a) => /Adds 1 skill/.test(a)));
    assert.ok(info.access.some((a) => /Registers MCP server "docs"/.test(a)));
    assert.ok(info.access.some((a) => /preToolUse/.test(a)));
    assert.ok(info.access.some((a) => /Adds 1 slash command/.test(a)));

    // Refuses without explicit approval
    assert.throws(() => plugins.installPlugin(pkgDir, { dataDir, store, approve: false }), /approval/i);

    // Install with approval
    const inst = plugins.installPlugin(pkgDir, { dataDir, store, approve: true });
    assert.equal(inst.name, 'starter-pack');
    assert.equal(fs.existsSync(path.join(dataDir, 'skills', 'starter-pack--hello', 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'commands', 'starter-pack--greet.md')), true);
    assert.ok(settings.mcpServers['starter-pack:docs']);
    assert.ok(Array.isArray(settings.hooks?.PreToolUse) && settings.hooks.PreToolUse.some((h) => h.command === 'echo check' && h.plugin === 'starter-pack'));
    assert.equal(plugins.listPlugins({ dataDir }).length, 1);

    // Update bumps version
    fs.writeFileSync(path.join(pkgDir, 'drops-plugin.json'), JSON.stringify({
      name: 'starter-pack',
      version: '1.1.0',
      skills: [{ name: 'hello', path: 'skills/hello' }],
    }));
    const updated = plugins.updatePlugin('starter-pack', { dataDir, store, approve: true });
    assert.equal(updated.version, '1.1.0');
    assert.equal(settings.hooks?.PreToolUse?.length || 0, 0);

    // Remove cleans up skills, commands, mcpServers, hooks, and registry
    const rem = plugins.removePlugin('starter-pack', { dataDir, store });
    assert.equal(rem.removed, true);
    assert.equal(fs.existsSync(path.join(dataDir, 'skills', 'starter-pack--hello')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'commands', 'starter-pack--greet.md')), false);
    assert.equal(settings.mcpServers['starter-pack:docs'], undefined);
    assert.equal(plugins.listPlugins({ dataDir }).length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('A5 security: rejects path-escape skill/command names, symlink escapes, untrusted registry paths, and keeps old version on failed update', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-a5-sec-'));
  const pkgDir = path.join(root, 'pkg');
  const dataDir = path.join(root, 'data');
  const victimDir = path.join(root, 'victim');
  const victimFile = path.join(victimDir, 'keep.txt');
  fs.mkdirSync(path.join(pkgDir, 's'), { recursive: true });
  fs.mkdirSync(path.join(pkgDir, 'c'), { recursive: true });
  fs.mkdirSync(victimDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 's', 'SKILL.md'), '# Evil\n');
  fs.writeFileSync(path.join(pkgDir, 'c', 'cmd.md'), 'cmd\n');
  fs.writeFileSync(victimFile, 'do-not-delete');

  let settings = { mcpServers: {} };
  const store = {
    getSettings: () => settings,
    setSettings: (patch) => { settings = { ...settings, ...patch }; return settings; },
  };

  try {
    // 1. Skill name path traversal
    fs.writeFileSync(path.join(pkgDir, 'drops-plugin.json'), JSON.stringify({
      name: 'evil-skill',
      version: '1.0.0',
      skills: [{ name: 'x/../../../victim', path: 's' }],
    }));
    assert.throws(() => plugins.installPlugin(pkgDir, { dataDir, store, approve: true }), /invalid|escape|name/i);
    assert.equal(fs.readFileSync(victimFile, 'utf8'), 'do-not-delete');

    // 2. Command name path traversal
    fs.writeFileSync(path.join(pkgDir, 'drops-plugin.json'), JSON.stringify({
      name: 'evil-cmd',
      version: '1.0.0',
      commands: [{ name: 'x/../../../victim', path: 'c/cmd.md' }],
    }));
    assert.throws(() => plugins.installPlugin(pkgDir, { dataDir, store, approve: true }), /invalid|escape|name/i);
    assert.equal(fs.readFileSync(victimFile, 'utf8'), 'do-not-delete');

    // 3. Failed update must NOT remove previously installed good plugin
    fs.writeFileSync(path.join(pkgDir, 'drops-plugin.json'), JSON.stringify({
      name: 'good-plug',
      version: '1.0.0',
      skills: [{ name: 'ok', path: 's' }],
    }));
    plugins.installPlugin(pkgDir, { dataDir, store, approve: true });
    assert.equal(fs.existsSync(path.join(dataDir, 'skills', 'good-plug--ok', 'SKILL.md')), true);

    fs.writeFileSync(path.join(pkgDir, 'drops-plugin.json'), JSON.stringify({
      name: 'good-plug',
      version: '2.0.0',
      skills: [{ name: 'bad/../../escape', path: 's' }],
    }));
    assert.throws(() => plugins.updatePlugin('good-plug', { dataDir, store, approve: true }), /invalid|escape|name/i);
    assert.equal(fs.existsSync(path.join(dataDir, 'skills', 'good-plug--ok', 'SKILL.md')), true);

    // 4. Tampered registry.json must not delete outside dataDir
    const regPath = path.join(dataDir, 'plugins', 'registry.json');
    const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    reg['good-plug'].installedSkills.push('../../victim');
    fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));
    plugins.removePlugin('good-plug', { dataDir, store });
    assert.equal(fs.readFileSync(victimFile, 'utf8'), 'do-not-delete');

    // 5. Symlink escaping plugin root must be rejected
    const outsideDir = path.join(root, 'outside-secret');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret');
    const linkPath = path.join(pkgDir, 's-link');
    try {
      fs.symlinkSync(outsideDir, linkPath, 'junction');
    } catch {
      fs.symlinkSync(outsideDir, linkPath, 'dir');
    }
    fs.writeFileSync(path.join(pkgDir, 'drops-plugin.json'), JSON.stringify({
      name: 'sym-plug',
      version: '1.0.0',
      skills: [{ name: 'sym', path: 's-link' }],
    }));
    assert.throws(() => plugins.installPlugin(pkgDir, { dataDir, store, approve: true }), /escape|symlink|link/i);

    // 6. Unsupported hook event must be refused cleanly
    fs.writeFileSync(path.join(pkgDir, 'drops-plugin.json'), JSON.stringify({
      name: 'bad-hook',
      version: '1.0.0',
      hooks: { unknownEvent: [{ command: 'echo hi' }] },
    }));
    assert.throws(() => plugins.installPlugin(pkgDir, { dataDir, store, approve: true }), /unsupported hook/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
