// macOS notarization hook for electron-builder (afterSign).
// Submits the signed .app bundle to Apple's notary service when credentials are present,
// and skips cleanly on local / PR builds without Apple Developer secrets.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 10 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || stdout || err.message || '').trim();
        return reject(new Error(`${cmd} failed: ${msg}`));
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function hasNotaryCredentials(env = process.env) {
  return Boolean(
    env.APPLE_ID &&
    env.APPLE_APP_SPECIFIC_PASSWORD &&
    env.APPLE_TEAM_ID
  );
}

async function notarize(context, deps = {}) {
  const env = deps.env || process.env;
  const run = deps.execFileAsync || execFileAsync;
  const platform = deps.platform || process.platform;

  if (!context || context.electronPlatformName !== 'darwin') {
    return { skipped: true, reason: 'not-darwin' };
  }
  if (platform !== 'darwin') {
    console.log('[notarize] Skipping macOS notarization on non-macOS host.');
    return { skipped: true, reason: 'non-darwin-host' };
  }
  if (!hasNotaryCredentials(env)) {
    console.log('[notarize] Skipping macOS notarization: APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, and APPLE_TEAM_ID are not all set.');
    return { skipped: true, reason: 'missing-credentials' };
  }

  const appName = context.packager?.appInfo?.productFilename || 'DROPs';
  const appPath = path.join(context.appOutDir, `${appName}.app`);
  if (!fs.existsSync(appPath)) {
    throw new Error(`[notarize] App bundle not found at ${appPath}`);
  }

  const zipPath = path.join(os.tmpdir(), `${appName}-notarize-${process.pid}.zip`);
  try {
    console.log(`[notarize] Zipping ${appPath} for Apple Notary submission...`);
    await run('ditto', ['-c', '-k', '--keepParent', appPath, zipPath]);

    console.log('[notarize] Submitting to xcrun notarytool...');
    await run('xcrun', [
      'notarytool', 'submit', zipPath,
      '--apple-id', env.APPLE_ID,
      '--password', env.APPLE_APP_SPECIFIC_PASSWORD,
      '--team-id', env.APPLE_TEAM_ID,
      '--wait',
    ]);

    console.log(`[notarize] Stapling notarization ticket to ${appPath}...`);
    await run('xcrun', ['stapler', 'staple', appPath]);
    console.log('[notarize] Notarization and stapling completed.');
    return { skipped: false, appPath };
  } finally {
    try { fs.rmSync(zipPath, { force: true }); } catch { /* ignore */ }
  }
}

module.exports = notarize;
module.exports.default = notarize;
module.exports.hasNotaryCredentials = hasNotaryCredentials;
