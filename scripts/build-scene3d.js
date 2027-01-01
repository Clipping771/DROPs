// Builds src/web3d/scene3d.js from kit.mjs and three.js. Only for who changes the kit: the built file is in the repo.
// node scripts/build-scene3d.js <folder of the unpacked npm package three> <path of esbuild>
const { spawnSync } = require('node:child_process'), path = require('node:path'), fs = require('node:fs');
const [three, esbuild] = process.argv.slice(2), dir = path.join(__dirname, '..', 'src', 'web3d'), out = path.join(dir, 'scene3d.js');
if (!three || !esbuild) { console.error('Usage: node scripts/build-scene3d.js <three folder> <esbuild>'); process.exit(1); }
const { version } = require(path.resolve(three, 'package.json')), at = path.resolve(three).replace(/\\/g, '/');
const r = spawnSync(esbuild, [path.join(dir, 'kit.mjs'), '--bundle', '--minify', '--format=iife', '--target=es2020', '--legal-comments=none', `--alias:three=${at}/build/three.module.js`, `--alias:three/examples/jsm=${at}/examples/jsm`, `--banner:js=/* Scene3D of DROPs, with three.js ${version} (MIT, https://threejs.org/license) inside. Use it as it is; do not edit. */`, `--outfile=${out}`], { stdio: 'inherit' });
if (r.status) process.exit(r.status);
console.log(`${Math.round(fs.statSync(out).size / 1024)} KB`);
