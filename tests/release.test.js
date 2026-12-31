// Release support: local crash reports and the update check.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compare, check } = require('../src/main/update');

test('update: waits for startup and rejects an installer that exits before it is ready', async () => {
  const { EventEmitter } = require('node:events');
  const { waitForInstaller } = require('../src/main/update');
  const failing = new EventEmitter();
  const rejected = waitForInstaller(failing, 10);
  failing.emit('spawn');
  failing.emit('exit', 1, null);
  await assert.rejects(rejected, /exited during startup/);
  const working = new EventEmitter();
  const ready = waitForInstaller(working, 10);
  working.emit('spawn');
  await ready;
});

test('update: removes only expired installer downloads from its private directory', async (t) => {
  const { pruneInstallerDownloads } = require('../src/main/update');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-downloads-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['installer-exp123', 'installer-new123', 'unrelated']) fs.mkdirSync(path.join(root, name));
  const old = new Date(Date.now() - 8 * 24 * 3600_000);
  for (const name of ['installer-exp123', 'unrelated']) fs.utimesSync(path.join(root, name), old, old);
  await pruneInstallerDownloads(root);
  assert.deepEqual(fs.readdirSync(root).sort(), ['installer-new123', 'unrelated']);
});

test('update: versions compare like releases (a pre-release is older)', () => {
  assert.equal(compare('2.1.0', '2.1.0'), 0);
  assert.equal(compare('v2.2.0', '2.1.9'), 1);
  assert.equal(compare('2.1.0', '2.10.0'), -1);
  assert.equal(compare('3.0.0-beta.1', '3.0.0'), -1);
  assert.equal(compare('3.0.0', '3.0.0-rc.2'), 1);
});

test('update: tells about a newer release only, never a draft or pre-release, and only links to GitHub', async () => {
  const rel = (o) => async () => ({ tag_name: 'v2.2.0', html_url: 'https://github.com/Clipping771/DROPs/releases/tag/v2.2.0', body: 'Skills, hooks\r\nand schedules', ...o });
  const r = await check('2.1.0', { fetchLatest: rel({}) });
  assert.deepEqual([r.available, r.version, r.url, r.notes], [true, '2.2.0', 'https://github.com/Clipping771/DROPs/releases/tag/v2.2.0', 'Skills, hooks\nand schedules']);
  assert.equal((await check('2.2.0', { fetchLatest: rel({}) })).available, false);
  assert.equal((await check('2.1.0', { fetchLatest: rel({ prerelease: true }) })).available, false);
  assert.equal((await check('2.1.0', { fetchLatest: rel({ draft: true }) })).available, false);
  assert.equal((await check('2.1.0', { fetchLatest: async () => null })).available, false, 'no releases yet');
  assert.equal((await check('2.1.0', { fetchLatest: rel({ html_url: 'https://evil.example/x' }) })).url, 'https://github.com/Clipping771/DROPs/releases/latest');
});

test('crash reports: an unclean exit is noticed at the next start, a clean quit is not; secrets and the home folder are removed', () => {
  const crash = require('../src/main/crash');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-crash-'));
  assert.equal(crash.init({ dataDir: data, appVersion: '2.1.0', hookProcess: false }), null, 'first start: nothing to report');
  // The process "dies" without a clean quit: the next start reports it.
  const prev = crash.init({ dataDir: data, appVersion: '2.1.0', hookProcess: false });
  assert.match(prev, /unclean-exit\.json$/);
  assert.equal(JSON.parse(fs.readFileSync(prev, 'utf8')).kind, 'unclean-exit');
  crash.cleanExit();
  assert.equal(crash.init({ dataDir: data, appVersion: '2.1.0', hookProcess: false }), null, 'after a clean quit: nothing');

  const key = 'sk-ant-api03-' + 'a'.repeat(90);
  const file = crash.record('main-error', { message: `boom with ${key}`, stack: `at ${path.join(os.homedir(), 'proj', 'x.js')}:1` });
  const rep = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.doesNotMatch(JSON.stringify(rep), /sk-ant-api03-aaaa/);
  assert.ok(!JSON.stringify(rep).includes(os.homedir().replace(/\\/g, '\\\\')), 'the home folder is shown as ~');
  assert.match(rep.stack, /~[\\/]proj[\\/]x\.js/);
  assert.equal(crash.record('main-error', { message: `boom with ${key}` }), null, 'the same error within a minute is written once');
  for (let i = 0; i < 40; i++) crash.record('main-error', { message: `error ${i}` });
  assert.ok(fs.readdirSync(path.join(data, 'crashes')).filter((f) => f.endsWith('.json')).length <= 30, 'only the newest reports are kept');
  assert.ok(crash.list(0).length >= 1);
  crash.cleanExit();
});

test('update: picks the Windows installer from this project\'s release only, with its checksum', () => {
  const { pickInstaller } = require('../src/main/update');
  const base = 'https://github.com/Clipping771/DROPs/releases/download/v2.3.0/';
  const assets = [
    { name: 'DROPs-Portable-2.3.0.exe', browser_download_url: base + 'DROPs-Portable-2.3.0.exe', size: 9 },
    { name: 'DROPs-2.3.0-win.zip', browser_download_url: base + 'DROPs-2.3.0-win.zip', size: 9 },
    { name: 'DROPs Setup 2.3.0.exe', browser_download_url: base + 'DROPs.Setup.2.3.0.exe', size: 1234, digest: 'sha256:' + 'ab'.repeat(32) },
  ];
  assert.deepEqual(pickInstaller(assets, '2.3.0', 'win32'), { name: 'DROPs Setup 2.3.0.exe', url: base + 'DROPs.Setup.2.3.0.exe', size: 1234, sha256: 'ab'.repeat(32) });
  assert.deepEqual(pickInstaller([{ name: 'DROPs-2.4.0.dmg', browser_download_url: base + 'DROPs-2.4.0.dmg', size: 555, digest: 'sha256:' + 'cd'.repeat(32) }], '2.4.0', 'darwin'), { name: 'DROPs-2.4.0.dmg', url: base + 'DROPs-2.4.0.dmg', size: 555, sha256: 'cd'.repeat(32) });
  assert.deepEqual(pickInstaller([{ name: 'DROPs-2.4.0.AppImage', browser_download_url: base + 'DROPs-2.4.0.AppImage', size: 777, digest: 'sha256:' + 'ef'.repeat(32) }], '2.4.0', 'linux'), { name: 'DROPs-2.4.0.AppImage', url: base + 'DROPs-2.4.0.AppImage', size: 777, sha256: 'ef'.repeat(32) });
  assert.equal(pickInstaller([{ name: 'DROPs Setup 2.3.0.exe', browser_download_url: 'https://evil.example/DROPs Setup 2.3.0.exe', size: 1 }], '2.3.0'), null);
  assert.equal(pickInstaller(undefined, '2.3.0'), null);
});

test('update: the installer download is checked (size, checksum, origin) before it is kept', async () => {
  const { downloadInstaller } = require('../src/main/update');
  const { Readable } = require('node:stream');
  const crypto = require('node:crypto');
  const body = Buffer.from('MZ fake installer bytes');
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  const get = async () => Object.assign(Readable.from([body]), { headers: {} });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-upd-'));
  const url = 'https://github.com/Clipping771/DROPs/releases/download/v9/DROPs.Setup.9.0.0.exe';
  const progress = [];
  const ok = await downloadInstaller({ name: 'a.exe', url, size: body.length, sha256: sha }, path.join(dir, 'a.exe'), { get, onProgress: (p) => progress.push(p.percent) });
  assert.equal(ok.verified, true);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'a.exe')), body);
  assert.equal(progress[progress.length - 1], 100);

  await assert.rejects(downloadInstaller({ name: 'b.exe', url, size: body.length, sha256: 'f'.repeat(64) }, path.join(dir, 'b.exe'), { get }), /checksum/);
  assert.ok(!fs.existsSync(path.join(dir, 'b.exe')) && !fs.existsSync(path.join(dir, 'b.exe.part')), 'a bad download is deleted');
  await assert.rejects(downloadInstaller({ name: 'c.exe', url, size: body.length + 5 }, path.join(dir, 'c.exe'), { get }), /incomplete/);
  await assert.rejects(downloadInstaller({ name: 'd.exe', url: 'https://evil.example/x.exe', size: 1 }, path.join(dir, 'd.exe'), { get }), /releases page/);
});

test('packaging: package.json and package-lock.json are synced and asarUnpack covers native/unpacked assets', () => {
  const root = path.resolve(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(pkg.version, lock.version);
  assert.equal(lock.packages?.['']?.version, pkg.version);

  const unpack = pkg.build?.asarUnpack || [];
  assert.ok(unpack.includes('node_modules/node-pty/**/*'), 'node-pty must be unpacked');
  assert.ok(unpack.includes('node_modules/typescript/**/*'), 'typescript must be unpacked');
  assert.ok(unpack.includes('src/main/desktop-helper.cs'), 'desktop-helper.cs must be unpacked');
  assert.equal(pkg.build?.afterSign, 'scripts/notarize.js');
  assert.equal(pkg.build?.win?.verifyUpdateCodeSignature, true);
  assert.equal(pkg.build?.win?.signtoolOptions?.sign, 'scripts/win-sign.js');
  assert.deepEqual(pkg.build?.win?.signtoolOptions?.signingHashAlgorithms, ['sha256']);
  assert.equal(pkg.build?.mac?.hardenedRuntime, true);
  assert.equal(pkg.build?.mac?.entitlements, 'build/entitlements.mac.plist');
});

test('signing & notarization: entitlements.mac.plist, notarize.js, and win-sign.js handle credentials safely', async () => {
  const root = path.resolve(__dirname, '..');
  const plist = fs.readFileSync(path.join(root, 'build', 'entitlements.mac.plist'), 'utf8');
  for (const key of [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.cs.disable-library-validation',
    'com.apple.security.network.client',
    'com.apple.security.network.server',
  ]) {
    assert.ok(plist.includes(`<key>${key}</key>`), `plist missing ${key}`);
  }

  const notarize = require('../scripts/notarize');
  assert.deepEqual(await notarize({ electronPlatformName: 'win32' }, { env: {}, platform: 'darwin' }), { skipped: true, reason: 'not-darwin' });
  assert.deepEqual(await notarize({ electronPlatformName: 'darwin' }, { env: {}, platform: 'darwin' }), { skipped: true, reason: 'missing-credentials' });

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-notarize-'));
  const appBundle = path.join(tmpOut, 'DROPs.app');
  fs.mkdirSync(appBundle, { recursive: true });
  const calls = [];
  const res = await notarize(
    { electronPlatformName: 'darwin', appOutDir: tmpOut, packager: { appInfo: { productFilename: 'DROPs' } } },
    {
      platform: 'darwin',
      env: { APPLE_ID: 'dev@example.com', APPLE_APP_SPECIFIC_PASSWORD: 'secret', APPLE_TEAM_ID: 'TEAM123' },
      execFileAsync: async (cmd, args) => { calls.push([cmd, ...args]); return { stdout: '', stderr: '' }; },
    }
  );
  assert.equal(res.skipped, false);
  assert.equal(calls.length, 3);
  assert.equal(calls[0][0], 'ditto');
  assert.equal(calls[1][0], 'xcrun');
  assert.equal(calls[1][1], 'notarytool');
  assert.equal(calls[2][0], 'xcrun');
  assert.equal(calls[2][1], 'stapler');
  fs.rmSync(tmpOut, { recursive: true, force: true });

  const winSign = require('../scripts/win-sign');
  assert.deepEqual(await winSign({ path: 'x.exe' }, { env: {}, platform: 'win32' }), { skipped: true, reason: 'missing-credentials' });
  const validThumb = 'A'.repeat(40);
  const thumb = winSign.buildSigntoolArgs({ path: 'C:\\app\\DROPs.exe', hash: 'sha256' }, { WINDOWS_SIGNTOOL_THUMBPRINT: validThumb });
  assert.equal(thumb.tool, 'signtool.exe');
  assert.ok(thumb.args.includes('/fd') && thumb.args.includes('sha256'));
  assert.ok(thumb.args.includes('/tr') && thumb.args.includes(winSign.DEFAULT_TIMESTAMP_URL));
  assert.ok(thumb.args.includes('/sha1') && thumb.args.includes(validThumb));

  assert.throws(() => winSign.buildSigntoolArgs({ path: 'C:\\app\\DROPs.exe' }, { WINDOWS_SIGNTOOL_THUMBPRINT: 'bad-thumb' }), /Invalid WINDOWS_SIGNTOOL_THUMBPRINT/);
  assert.throws(() => winSign.buildSigntoolArgs({ path: 'C:\\app\\DROPs.exe' }, { AZURE_KEY_VAULT_URI: 'http://insecure.local' }), /https:\/\//);

  const akv = winSign.buildSigntoolArgs({ path: 'C:\\app\\DROPs.exe' }, { AZURE_KEY_VAULT_URI: 'https://vault.vault.azure.net', AZURE_KEY_VAULT_CERT_NAME: 'drops-cert' });
  assert.equal(akv.tool, 'AzureSignTool');
  assert.ok(akv.args.includes('-kvu') && akv.args.includes('https://vault.vault.azure.net'));

  // PFX file path, base64 PFX decoding + cleanup, malformed PFX rejection, and mandatory Authenticode verification.
  const tmpSign = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-winsign-'));
  const targetExe = path.join(tmpSign, 'DROPs.exe');
  fs.writeFileSync(targetExe, 'MZ');
  const fakePfxBytes = Buffer.concat([Buffer.from([0x30, 0x82, 0x01, 0x00]), Buffer.alloc(64, 0xaa)]);
  const fakePfxFile = path.join(tmpSign, 'cert.pfx');
  fs.writeFileSync(fakePfxFile, fakePfxBytes);

  let usedPfx = null;
  let verifiedTarget = null;
  const signedFromFile = await winSign(
    { path: targetExe, hash: 'sha256' },
    {
      platform: 'win32',
      env: { WIN_CSC_LINK: fakePfxFile, WIN_CSC_KEY_PASSWORD: 'pw' },
      execFileAsync: async (_cmd, args) => { usedPfx = args[args.indexOf('/f') + 1]; return { stdout: '', stderr: '' }; },
      verifyAuthenticode: async (p) => { verifiedTarget = p; return true; },
    }
  );
  assert.equal(signedFromFile.verified, true);
  assert.equal(usedPfx, fakePfxFile);
  assert.equal(verifiedTarget, targetExe);

  let tempPfxDuringSign = null;
  const signedFromB64 = await winSign(
    { path: targetExe, hash: 'sha256' },
    {
      platform: 'win32',
      tempRoot: tmpSign,
      env: { CSC_LINK: fakePfxBytes.toString('base64') },
      execFileAsync: async (_cmd, args) => {
        tempPfxDuringSign = args[args.indexOf('/f') + 1];
        assert.ok(fs.existsSync(tempPfxDuringSign), 'decoded temp PFX must exist during signtool');
        return { stdout: '', stderr: '' };
      },
      verifyAuthenticode: async () => true,
    }
  );
  assert.equal(signedFromB64.verified, true);
  assert.ok(!fs.existsSync(tempPfxDuringSign), 'temp PFX must be cleaned up after signing');

  await assert.rejects(
    winSign({ path: targetExe }, { platform: 'win32', env: { WIN_CSC_LINK: path.join(tmpSign, 'missing.pfx') }, execFileAsync: async () => ({}), verifyAuthenticode: async () => true }),
    /not found/
  );
  await assert.rejects(
    winSign({ path: targetExe }, { platform: 'win32', env: { CSC_LINK: 'not-valid-base64!!!' }, execFileAsync: async () => ({}), verifyAuthenticode: async () => true }),
    /Malformed base64/
  );
  await assert.rejects(
    winSign({ path: targetExe }, { platform: 'win32', env: { CSC_LINK: Buffer.alloc(64, 0x41).toString('base64') }, execFileAsync: async () => ({}), verifyAuthenticode: async () => true }),
    /not a valid DER-encoded PFX/
  );
  await assert.rejects(
    winSign(
      { path: targetExe },
      {
        platform: 'win32',
        env: { WIN_CSC_LINK: fakePfxFile },
        execFileAsync: async () => ({ stdout: '', stderr: '' }),
        verifyAuthenticode: async () => { throw new Error('Signature status Invalid'); },
      }
    ),
    /Signature status Invalid/
  );
  fs.rmSync(tmpSign, { recursive: true, force: true });
});

test('release workflow & smoke-packaged: release.yml is valid and smoke-packaged config check passes', () => {
  const root = path.resolve(__dirname, '..');
  const wf = fs.readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(wf, /tags:\s*\n\s*-\s*'v\*\.\*\.\*'/);
  assert.match(wf, /contents:\s*read/);
  assert.match(wf, /contents:\s*write/);
  assert.match(wf, /windows-latest/);
  assert.match(wf, /macos-latest/);
  assert.match(wf, /ubuntu-latest/);
  assert.match(wf, /smoke-packaged\.js\s+--require-dist/);
  assert.match(wf, /SHA256SUMS\.txt/);

  const smoke = require('../scripts/smoke-packaged');
  const cfg = smoke.verifyPackagingConfig(root);
  assert.equal(cfg.ok, true, cfg.errors.join('; '));
});

test('CI test accounting: test:ci + test:electron + test:desktop cover 100% of npm test with zero duplicates or omissions', () => {
  const root = path.resolve(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const extractTests = (cmd) => String(cmd || '').match(/tests\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.test\.js/gi) || [];

  const allTests = extractTests(pkg.scripts?.test);
  const ciTests = extractTests(pkg.scripts?.['test:ci']);
  const electronTests = extractTests(pkg.scripts?.['test:electron']);
  const desktopTests = extractTests(pkg.scripts?.['test:desktop']);

  const uiTests = extractTests(pkg.scripts?.['test:ui']);
  const discovered = fs.readdirSync(path.join(root, 'tests'), { recursive: true })
    .filter((file) => file.endsWith('.test.js') && !file.split(path.sep).includes('fixture-app'))
    .map((file) => `tests/${file.split(path.sep).join('/')}`);
  assert.deepEqual([...allTests, ...uiTests].sort(), discovered.sort(), 'Every test file must have exactly one primary runner');
  assert.equal(new Set(allTests).size, allTests.length, 'npm test must have zero duplicate entries');
  assert.equal(new Set(ciTests).size, ciTests.length, 'test:ci must have zero duplicate entries');
  assert.deepEqual(electronTests, ['tests/app.test.js'], 'test:electron must run tests/app.test.js');
  assert.deepEqual(desktopTests, ['tests/desktop.test.js'], 'test:desktop must run tests/desktop.test.js');
  assert.ok(!ciTests.includes('tests/app.test.js'), 'test:ci and test:electron must not overlap');
  assert.ok(!ciTests.includes('tests/desktop.test.js'), 'test:ci and test:desktop must not overlap');
  assert.deepEqual([...ciTests, ...electronTests, ...desktopTests].sort(), [...allTests].sort(), 'test:ci + test:electron + test:desktop must equal npm test exactly');

  const ciWf = fs.readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ciWf, /npm run test:ci/);
  assert.match(ciWf, /npm run test:electron/);
  assert.match(ciWf, /npm run test:ui/);
  assert.match(ciWf, /desktop-windows:/);
  assert.match(ciWf, /npm run test:desktop/);
  assert.match(ciWf, /OpenInputDesktop/);
  assert.match(ciWf, /GetForegroundWindow/);
});

test('tagged releases run the reusable CI before building publishable artifacts', () => {
  const workflows = path.join(__dirname, '..', '.github', 'workflows');
  const ci = fs.readFileSync(path.join(workflows, 'ci.yml'), 'utf8');
  const release = fs.readFileSync(path.join(workflows, 'release.yml'), 'utf8');
  assert.match(ci, /on:\s+workflow_call:/);
  assert.match(release, /quality:\s+uses: \.\/\.github\/workflows\/ci\.yml/);
  assert.match(release, /build:\s+needs: quality/);
  assert.match(release, /release:\s+needs: build/);
});

test('a sudden end: a computer that was switched off is no fault, and a report says when DROPs last worked and whether it froze', () => {
  const crash = require('../src/main/crash'), data = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-crash-')), flag = path.join(data, 'crashes', 'running.flag');
  const start = (bootedAt) => crash.init({ dataDir: data, appVersion: '1', hookProcess: false, bootedAt }), hour = 3_600_000, now = Date.now();
  start(now - 5 * hour);
  assert.ok(JSON.parse(fs.readFileSync(flag, 'utf8')).alive >= now);
  fs.writeFileSync(flag, JSON.stringify({ at: now - 3 * hour, alive: now - 2 * hour }));
  assert.equal(start(now - hour), null, 'the computer started after the last sign of life');
  fs.writeFileSync(flag, JSON.stringify({ at: now - 3 * hour, alive: now - 2 * hour, froze: { at: now - 2 * hour, ms: 9000 } }));
  const report = JSON.parse(fs.readFileSync(start(now - 5 * hour), 'utf8'));
  assert.equal(report.kind, 'unclean-exit');
  assert.equal(report.details.lastAliveAt, new Date(now - 2 * hour).toISOString());
  assert.match(report.message, /standing still for 9 seconds/);
  crash.cleanExit();
  assert.equal(fs.existsSync(flag), false);
  assert.deepEqual([crash.stoodStill(8000, 7500), crash.stoodStill(8 * hour, 200), crash.stoodStill(300, 300)], [true, false, false], 'a freeze, a night asleep, a normal beat');
  fs.rmSync(data, { recursive: true, force: true });
});
