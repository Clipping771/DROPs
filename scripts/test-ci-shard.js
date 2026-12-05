// Node needs test runner flags before the first test file. npm appends forwarded arguments,
// so invoke the same canonical test:ci list with the shard flags in the correct position.
const { spawnSync } = require('node:child_process');
const [shard] = process.argv.slice(2);
if (!/^[1-9]\d*\/[1-9]\d*$/.test(shard || '')) {
  console.error('Usage: npm run test:ci:shard -- <index>/<total>');
  process.exit(1);
}
const [runner, ...args] = require('../package.json').scripts['test:ci'].trim().split(/\s+/);
if (runner !== 'node' || !args.includes('--test')) throw new Error('test:ci must invoke the Node test runner');
const result = spawnSync(process.execPath, [`--test-shard=${shard}`, '--test-concurrency=2', ...args], { stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
