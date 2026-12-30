const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('/fork slash command is registered and calls forkCurrentSession', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'composer.js'), 'utf8');
  assert.match(src, /k:\s*'\/fork'[\s\S]*?forkCurrentSession\(\)/);
  assert.match(src, /async function forkCurrentSession\(\)[\s\S]*?return forkSession\(v\);/);
});
