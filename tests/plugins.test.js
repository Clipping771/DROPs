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
    assert.equal(plugins.listPlugins({ dataDir }).length, 1);

    // Update bumps version
    fs.writeFileSync(path.join(pkgDir, 'drops-plugin.json'), JSON.stringify({
      name: 'starter-pack',
      version: '1.1.0',
      skills: [{ name: 'hello', path: 'skills/hello' }],
    }));
    const updated = plugins.updatePlugin('starter-pack', { dataDir, store, approve: true });
    assert.equal(updated.version, '1.1.0');

    // Remove cleans up skills, commands, mcpServers, and registry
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
