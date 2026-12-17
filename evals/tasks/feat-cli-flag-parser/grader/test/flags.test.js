const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFlags } = require('../src/flags');
test('parseFlags parses --verbose, --limit=N, and positional args', () => {
  assert.deepEqual(parseFlags(['--verbose', '--limit=25', 'run']), { verbose: true, limit: 25, rest: ['run'] });
});
