// Windows Authenticode code-signing hook for electron-builder (win.signtoolOptions.sign).
// Supports PFX file path or base64-encoded PFX (WIN_CSC_LINK / CSC_LINK),
// Windows Certificate Store thumbprint (WINDOWS_SIGNTOOL_THUMBPRINT),
// and Azure Key Vault (AZURE_KEY_VAULT_URI).
// Signs with SHA-256 + RFC-3161 timestamping (http://timestamp.digicert.com)
// and verifies the resulting Authenticode signature before reporting success.
// Skips cleanly when no signing credentials are configured (local / PR builds).
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_TIMESTAMP_URL = 'http://timestamp.digicert.com';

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

function hasSigningConfig(env = process.env) {
  return Boolean(
    env.WIN_CSC_LINK ||
    env.CSC_LINK ||
    env.WINDOWS_SIGNTOOL_THUMBPRINT ||
    env.AZURE_KEY_VAULT_URI
  );
}

function looksLikePath(val) {
  return /[\\/]/.test(val) || /\.(pfx|p12)$/i.test(val) || /^file:\/\//i.test(val);
}

function preparePfxCredential(rawLink, tempRoot = os.tmpdir()) {
  const val = String(rawLink || '').trim();
  if (!val) throw new Error('[win-sign] Empty PFX credential.');

  if (fs.existsSync(val) || looksLikePath(val)) {
    const resolved = val.startsWith('file://') ? require('url').fileURLToPath(val) : path.resolve(val);
    if (!fs.existsSync(resolved)) {
      throw new Error(`[win-sign] PFX certificate file not found: ${resolved}`);
    }
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size < 32) {
      throw new Error(`[win-sign] PFX certificate file is empty or invalid: ${resolved}`);
    }
    return { pfxPath: resolved, cleanup: () => {} };
  }

  const b64 = val.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) {
    throw new Error('[win-sign] Malformed base64 PFX certificate in CSC_LINK / WIN_CSC_LINK.');
  }
  const buf = Buffer.from(b64, 'base64');
  // PKCS#12 / PFX files are ASN.1 DER SEQUENCEs (tag 0x30) and non-trivial in size.
  if (buf.length < 32 || buf[0] !== 0x30) {
    throw new Error('[win-sign] Decoded CSC_LINK / WIN_CSC_LINK is not a valid DER-encoded PFX.');
  }

  const tmpDir = fs.mkdtempSync(path.join(tempRoot, 'drops-pfx-'));
  const pfxPath = path.join(tmpDir, 'cert.pfx');
  try {
    const { restrictFilePermissions } = require('../src/main/store');
    restrictFilePermissions(tmpDir, { isDir: true, force: true });
    fs.writeFileSync(pfxPath, buf, { mode: 0o600 });
    restrictFilePermissions(pfxPath, { isDir: false, force: true });
  } catch {
    fs.writeFileSync(pfxPath, buf, { mode: 0o600 });
  }

  return {
    pfxPath,
    cleanup: () => {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

function validateAndBuildSigntoolArgs(configuration, env = process.env, resolvedPfxPath = null) {
  const filePath = configuration?.path;
  if (!filePath) throw new Error('[win-sign] Missing target file path in configuration.');
  const hash = (configuration?.hash || 'sha256').toLowerCase();
  const tsUrl = env.WINDOWS_TIMESTAMP_URL || DEFAULT_TIMESTAMP_URL;

  if (env.AZURE_KEY_VAULT_URI) {
    let parsed;
    try { parsed = new URL(env.AZURE_KEY_VAULT_URI); } catch { parsed = null; }
    if (!parsed || parsed.protocol !== 'https:') {
      throw new Error('[win-sign] AZURE_KEY_VAULT_URI must be a valid https:// URL.');
    }
    const args = [
      'sign',
      '-kvu', env.AZURE_KEY_VAULT_URI,
      '-fd', hash,
      '-tr', tsUrl,
      '-td', hash,
    ];
    if (env.AZURE_KEY_VAULT_CERT_NAME) args.push('-kvc', env.AZURE_KEY_VAULT_CERT_NAME);
    if (env.AZURE_KEY_VAULT_CLIENT_ID) args.push('-kvi', env.AZURE_KEY_VAULT_CLIENT_ID);
    if (env.AZURE_KEY_VAULT_CLIENT_SECRET) args.push('-kvs', env.AZURE_KEY_VAULT_CLIENT_SECRET);
    if (env.AZURE_KEY_VAULT_TENANT_ID) args.push('-kvt', env.AZURE_KEY_VAULT_TENANT_ID);
    args.push(filePath);
    return { tool: 'AzureSignTool', args };
  }

  const args = ['sign', '/fd', hash, '/tr', tsUrl, '/td', hash];
  const thumbprint = env.WINDOWS_SIGNTOOL_THUMBPRINT;
  const cscLink = env.WIN_CSC_LINK || env.CSC_LINK;
  const cscPass = env.WIN_CSC_KEY_PASSWORD || env.CSC_KEY_PASSWORD;

  if (thumbprint) {
    const cleanThumb = String(thumbprint).replace(/\s+/g, '');
    if (!/^[a-f0-9]{40,64}$/i.test(cleanThumb)) {
      throw new Error('[win-sign] Invalid WINDOWS_SIGNTOOL_THUMBPRINT (expected 40-64 hex characters).');
    }
    args.push('/sha1', cleanThumb);
  } else if (cscLink) {
    args.push('/f', resolvedPfxPath || cscLink);
    if (cscPass) args.push('/p', cscPass);
  }
  if (configuration?.name) args.push('/d', configuration.name);
  if (configuration?.site) args.push('/du', configuration.site);
  args.push(filePath);
  return { tool: 'signtool.exe', args };
}

async function winSign(configuration, deps = {}) {
  const env = deps.env || process.env;
  const run = deps.execFileAsync || execFileAsync;
  const platform = deps.platform || process.platform;
  const verifySig = deps.verifyAuthenticode || require('../src/main/update').verifyAuthenticode;

  if (!hasSigningConfig(env)) {
    console.log('[win-sign] Skipping Windows code signing: no CSC_LINK, WINDOWS_SIGNTOOL_THUMBPRINT, or AZURE_KEY_VAULT_URI set.');
    return { skipped: true, reason: 'missing-credentials' };
  }
  if (platform !== 'win32') {
    console.log('[win-sign] Skipping Windows signtool on non-Windows host.');
    return { skipped: true, reason: 'non-win32-host' };
  }

  const filePath = configuration?.path;
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`[win-sign] Target binary not found: ${filePath || '(empty)'}`);
  }

  let cred = { pfxPath: null, cleanup: () => {} };
  try {
    const cscLink = env.WIN_CSC_LINK || env.CSC_LINK;
    if (!env.AZURE_KEY_VAULT_URI && !env.WINDOWS_SIGNTOOL_THUMBPRINT && cscLink) {
      cred = preparePfxCredential(cscLink, deps.tempRoot);
    }

    const { tool, args } = validateAndBuildSigntoolArgs(configuration, env, cred.pfxPath);
    const resolvedTool = tool === 'signtool.exe' && configuration?.signtoolPath
      ? configuration.signtoolPath
      : tool;
    const label = path.basename(filePath);
    console.log(`[win-sign] Signing ${label} with ${path.basename(resolvedTool)} (${configuration?.hash || 'sha256'})...`);
    await run(resolvedTool, args);

    // Never report signing success unless Authenticode verification confirms a valid signature.
    await verifySig(filePath);
    return { skipped: false, verified: true, filePath, tool: resolvedTool };
  } finally {
    cred.cleanup();
  }
}

module.exports = winSign;
module.exports.default = winSign;
module.exports.DEFAULT_TIMESTAMP_URL = DEFAULT_TIMESTAMP_URL;
module.exports.hasSigningConfig = hasSigningConfig;
module.exports.preparePfxCredential = preparePfxCredential;
module.exports.buildSigntoolArgs = validateAndBuildSigntoolArgs;
