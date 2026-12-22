// Packaged build & smoke-test verifier for DROPs.
// Modes:
//   node scripts/smoke-packaged.js --config-only   # Verify packaging config, critical files, and lockfile sync
//   node scripts/smoke-packaged.js                 # Also boot unpacked dist binary (or Electron fallback) with --smoke-test
//   node scripts/smoke-packaged.js --require-dist  # Require an unpacked dist/ binary (used in release CI)
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

const CRITICAL_PATHS = [
  'bit.config.json',
  'src/main/main.js',
  'src/main/pty-terminal.js',
  'src/main/logger.js',
  'src/main/desktop-helper.cs',
  'src/shared/diff-hunks.js',
  'src/renderer/index.html',
  'node_modules/@xterm/xterm',
  'node_modules/node-pty',
  'node_modules/monaco-editor/min/vs/loader.js',
  'node_modules/typescript',
  'build/entitlements.mac.plist',
  'scripts/notarize.js',
  'scripts/win-sign.js',
];

function verifyPackagingConfig(root = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const errors = [];

  if (pkg.version !== lock.version) {
    errors.push(`Version mismatch: package.json (${pkg.version}) != package-lock.json (${lock.version})`);
  }
  const lockRootVersion = lock.packages?.['']?.version;
  if (lockRootVersion && lockRootVersion !== pkg.version) {
    errors.push(`Lockfile root package version mismatch: ${lockRootVersion} != ${pkg.version}`);
  }

  const build = pkg.build || {};
  const unpack = Array.isArray(build.asarUnpack) ? build.asarUnpack : [];
  for (const required of ['node_modules/node-pty/**/*', 'node_modules/typescript/**/*', 'src/main/desktop-helper.cs']) {
    if (!unpack.includes(required)) {
      errors.push(`build.asarUnpack is missing "${required}"`);
    }
  }

  const files = Array.isArray(build.files) ? build.files : [];
  for (const glob of ['src/**/*', 'package.json', 'bit.config.json']) {
    if (!files.includes(glob)) {
      errors.push(`build.files is missing "${glob}"`);
    }
  }

  // The editor loads only monaco's `min` folder. The other two copies and the source maps are over 100 MB.
  for (const glob of ['!node_modules/monaco-editor/dev/**', '!node_modules/monaco-editor/esm/**', '!node_modules/**/*.map']) {
    if (!files.includes(glob)) errors.push(`build.files must leave out "${glob.slice(1)}"`);
  }
  if (files.some((glob) => /^!.*monaco-editor\/(?:min|\*)/.test(glob))) errors.push('build.files leaves out the editor itself (monaco-editor/min)');

  for (const rel of CRITICAL_PATHS) {
    if (!fs.existsSync(path.join(root, rel))) {
      errors.push(`Critical path missing on disk: ${rel}`);
    }
  }

  return { ok: errors.length === 0, errors, version: pkg.version };
}

function findUnpackedBinary(root = ROOT) {
  const candidates = [
    path.join(root, 'dist', 'win-unpacked', 'DROPs.exe'),
    path.join(root, 'dist', 'mac', 'DROPs.app', 'Contents', 'MacOS', 'DROPs'),
    path.join(root, 'dist', 'mac-arm64', 'DROPs.app', 'Contents', 'MacOS', 'DROPs'),
    path.join(root, 'dist', 'linux-unpacked', 'drops-agent'),
    path.join(root, 'dist', 'linux-unpacked', 'DROPs'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function unpackedResources(binaryPath) {
  const binDir = path.dirname(binaryPath);
  return path.basename(binDir) === 'MacOS' ? path.resolve(binDir, '..', 'Resources') : path.join(binDir, 'resources');
}

function verifyUnpackedResources(binaryPath) {
  const errors = [];
  const resourcesDir = unpackedResources(binaryPath);
  const asarPath = path.join(resourcesDir, 'app.asar');
  const unpackedDir = path.join(resourcesDir, 'app.asar.unpacked');
  if (!fs.existsSync(asarPath)) errors.push(`Missing app.asar at ${asarPath}`);
  if (!fs.existsSync(unpackedDir)) {
    errors.push(`Missing app.asar.unpacked at ${unpackedDir}`);
  } else {
    for (const rel of ['node_modules/node-pty', 'node_modules/typescript', 'src/main/desktop-helper.cs']) {
      if (!fs.existsSync(path.join(unpackedDir, rel))) {
        errors.push(`Missing unpacked resource: ${path.join(unpackedDir, rel)}`);
      }
    }
  }
  return errors;
}

function runSmokeLaunch(exePath, args, env = {}) {
  const out = execFileSync(exePath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    env: { ...process.env, DROPS_SMOKE_TEST: '1', ...env },
  });
  if (!String(out).includes('DROPS_SMOKE_OK')) {
    throw new Error(`Smoke launch did not emit DROPS_SMOKE_OK. Output:\n${out}`);
  }
  return out.trim();
}

function smokeBundledCli(binaryPath) {
  const cli = path.join(unpackedResources(binaryPath), 'app.asar', 'src', 'cli.js');
  const out = execFileSync(binaryPath, [cli, '--help'], {
    cwd: ROOT, encoding: 'utf8', timeout: 30_000, windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  if (!out.includes('DROPs — autonomous coding agent (headless)')) throw new Error('The bundled headless CLI did not start.');
}

function main() {
  const argv = process.argv.slice(2);
  const configOnly = argv.includes('--config-only');
  const requireDist = argv.includes('--require-dist');

  const cfg = verifyPackagingConfig(ROOT);
  if (!cfg.ok) {
    console.error('[smoke-packaged] Packaging config errors:\n - ' + cfg.errors.join('\n - '));
    process.exit(1);
  }
  console.log(`[smoke-packaged] Config & critical paths OK (v${cfg.version}).`);

  if (configOnly) return;

  const unpackedBin = findUnpackedBinary(ROOT);
  if (unpackedBin) {
    const resErrors = verifyUnpackedResources(unpackedBin);
    if (resErrors.length) {
      console.error('[smoke-packaged] Unpacked resource errors:\n - ' + resErrors.join('\n - '));
      process.exit(1);
    }
    const out = runSmokeLaunch(unpackedBin, []);
    console.log(`[smoke-packaged] Packaged binary smoke test passed: ${out}`);
    smokeBundledCli(unpackedBin);
    console.log('[smoke-packaged] Bundled headless CLI passed.');
    return;
  }

  if (requireDist) {
    console.error('[smoke-packaged] --require-dist set, but no unpacked binary found in dist/.');
    process.exit(1);
  }

  const electronBin = require('electron');
  const out = runSmokeLaunch(electronBin, [ROOT, '--smoke-test']);
  console.log(`[smoke-packaged] Electron smoke test passed: ${out}`);
}

if (require.main === module) {
  main();
}

module.exports = { verifyPackagingConfig, findUnpackedBinary, verifyUnpackedResources, runSmokeLaunch, CRITICAL_PATHS };
