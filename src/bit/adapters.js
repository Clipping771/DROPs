// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

const STACK_ADAPTERS = {
  node: {
    id: 'node',
    detect: (rootDir) => fs.existsSync(path.join(rootDir, 'package.json')),
    defaultVerify: ['npm test'],
  },
  python: {
    id: 'python',
    detect: (rootDir) => fs.existsSync(path.join(rootDir, 'pyproject.toml')) || fs.existsSync(path.join(rootDir, 'pytest.ini')) || fs.existsSync(path.join(rootDir, 'requirements.txt')),
    defaultVerify: ['pytest -q', 'ruff check .', 'mypy .'],
  },
  go: {
    id: 'go',
    detect: (rootDir) => fs.existsSync(path.join(rootDir, 'go.mod')),
    defaultVerify: ['go test ./...', 'go vet ./...'],
  },
  rust: {
    id: 'rust',
    detect: (rootDir) => fs.existsSync(path.join(rootDir, 'Cargo.toml')),
    defaultVerify: ['cargo test', 'cargo clippy'],
  },
};

const customPlugins = new Map();

function detectStackAdapter(rootDir) {
  for (const adapter of Object.values(STACK_ADAPTERS)) {
    if (adapter.detect(rootDir)) return adapter;
  }
  return null;
}

function registerBitPlugin(plugin) {
  if (!plugin || !plugin.id) throw new Error('Plugin requires an id');
  customPlugins.set(plugin.id, plugin);
  return plugin;
}

function listBitPlugins() {
  return [...customPlugins.values()];
}

module.exports = { STACK_ADAPTERS, detectStackAdapter, registerBitPlugin, listBitPlugins };
