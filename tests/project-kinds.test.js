// Which project a folder holds, and the command that checks it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { projectProfile } = require('../src/main/context');
const guards = require('../src/main/guards');

function profile(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-kind-'));
  try {
    for (const [name, content] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), content); }
    return projectProfile(root);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
const pkg = (scripts, more = {}) => JSON.stringify({ name: 'a', scripts, ...more });

test('a check that can never pass or never ends is not given to the model', () => {
  const empty = profile({ 'package.json': pkg({ test: 'echo "Error: no test specified" && exit 1', build: 'vite build' }) });
  assert.deepEqual(empty.verify, ['npm run build']);
  assert.match(empty.text, /only the placeholder/);
  assert.deepEqual(profile({ 'package.json': pkg({ test: 'jest --watch' }) }).verify, []);
  assert.deepEqual(profile({ 'package.json': pkg({ test: 'jest --watchAll=false' }) }).verify, ['npm run test']);
});

test('projects in other languages get their own command, and it counts as a check', () => {
  const kinds = {
    'python -m pytest -q': { 'main.py': '', 'test_main.py': 'def test_a(): pass' }, 'python -m unittest discover -s tests': { 'setup.py': '', 'tests/test_a.py': 'import unittest' }, 'python manage.py test': { 'manage.py': '', 'requirements.txt': 'django' },
    'composer test': { 'composer.json': '{"scripts":{"test":"phpunit"}}' }, 'php artisan test': { 'composer.json': '{}', artisan: '' }, 'mvn test': { 'pom.xml': '' }, 'gradle test': { 'build.gradle': '' }, 'deno test': { 'deno.json': '{}' },
    'bundle exec rspec': { Gemfile: '', 'spec/a_spec.rb': '' }, 'flutter test': { 'pubspec.yaml': 'dependencies:\n  flutter:\n    sdk: flutter', 'test/a_test.dart': '' }, 'node --test': { 'a.js': '', 'package.json': '{"name":"a"}', 'test/a.test.js': "require('node:test')" },
    'cargo test': { 'Cargo.toml': '' }, 'go test ./...': { 'go.mod': '' },
  };
  for (const [command, files] of Object.entries(kinds)) {
    const { verify } = profile(files);
    assert.ok(verify.includes(command), `${command}: ${JSON.stringify(verify)}`);
    assert.equal(guards.isVerificationCommand(command, verify, []), true, command);
  }
});

test('projects below the root are found when the root has no check of its own', () => {
  const both = profile({ 'frontend/package.json': pkg({ test: 'node --test', build: 'vite build', dev: 'vite' }), 'backend/requirements.txt': '', 'backend/tests/test_a.py': 'import pytest', 'node_modules/x/package.json': pkg({ test: 'x' }) });
  assert.deepEqual([...both.verify].sort(), ['npm --prefix frontend run build', 'npm --prefix frontend run test', 'python -m pytest -q backend']);
  assert.match(both.text, /In `frontend`: Node\.js project/);
  for (const command of both.verify) assert.equal(guards.isVerificationCommand(command, both.verify, []), true, command);
  assert.deepEqual(profile({ 'package.json': '{"private":true,"workspaces":["packages/*"]}', 'packages/a/package.json': pkg({ test: 'node --test' }) }).verify, ['npm --prefix packages/a run test']);
  // The root's own check stands alone: it usually covers the rest.
  assert.deepEqual(profile({ 'package.json': pkg({ test: 'node --test' }), 'web/package.json': pkg({ test: 'x' }) }).verify, ['npm run test']);
});

test('a package.json with a byte order mark is read, a broken one is named', () => {
  assert.deepEqual(profile({ 'package.json': `\uFEFF${pkg({ test: 'node --test' })}` }).verify, ['npm run test']);
  assert.match(profile({ 'package.json': '{"name": }' }).text, /not valid JSON/);
});
