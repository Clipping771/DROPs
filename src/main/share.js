// Share result by link (A6): publish a sanitized page or report as a private GitHub Gist and withdraw it on demand.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const shell = require('./shell');

function sharesFile(dataDir) {
  return path.join(dataDir, 'shares.json');
}

function readShares(dataDir) {
  try {
    const arr = JSON.parse(fs.readFileSync(sharesFile(dataDir), 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeShares(dataDir, list) {
  fs.mkdirSync(dataDir, { recursive: true });
  require('../bit/reliability').atomicWriteFile(sharesFile(dataDir), JSON.stringify(list, null, 2));
}

function runGh(args, { stdin = undefined, timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    const child = execFile('gh', args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
    if (stdin !== undefined && child.stdin) {
      child.stdin.write(stdin);
      child.stdin.end();
    }
  });
}

/** Publishes a result/report as a private link (secret GitHub Gist). Requires explicit confirm: true. */
async function publishShare({ dataDir = '', title = 'DROPs Report', fileName = 'report.md', content = '', confirm = false, isPublic = false, execGh = undefined } = {}) {
  if (confirm !== true) throw new Error('Sharing a result requires explicit user confirmation (never automatic).');
  const cleanName = path.basename(String(fileName || 'report.md').trim()) || 'report.md';
  const safeContent = shell.redact(String(content || '')).text;
  if (!safeContent.trim()) throw new Error('Cannot publish an empty report.');

  const payload = JSON.stringify({
    description: shell.redact(String(title || 'DROPs Report')).text.slice(0, 200),
    public: Boolean(isPublic), // private (secret gist) by default
    files: { [cleanName]: { content: safeContent } },
  });
  const runner = execGh || ((args, opts) => runGh(args, opts));
  const res = await runner(['api', 'gists', '--method', 'POST', '--input', '-'], { stdin: payload });
  if (!res.ok) throw new Error(res.stderr.trim() || 'Could not publish share link via gh.');
  const gist = JSON.parse(res.stdout);
  const entry = {
    id: String(gist.id),
    url: String(gist.html_url || ''),
    title: String(title || 'DROPs Report'),
    fileName: cleanName,
    public: Boolean(gist.public),
    createdAt: Date.now(),
  };
  if (dataDir) {
    const list = readShares(dataDir);
    list.unshift(entry);
    writeShares(dataDir, list);
  }
  return entry;
}

/** Withdraws (deletes) a previously published share link. */
async function withdrawShare(id, { dataDir = '', execGh = undefined } = {}) {
  const cleanId = String(id || '').trim();
  if (!/^[a-zA-Z0-9]+$/.test(cleanId)) throw new Error('Invalid share ID.');
  const runner = execGh || ((args, opts) => runGh(args, opts));
  const res = await runner(['api', '--method', 'DELETE', `gists/${cleanId}`], {});
  if (!res.ok) throw new Error(res.stderr.trim() || `Could not withdraw share ${cleanId}.`);
  if (dataDir) {
    writeShares(dataDir, readShares(dataDir).filter((x) => x.id !== cleanId));
  }
  return { withdrawn: true, id: cleanId };
}

function listShares(dataDir) {
  return dataDir ? readShares(dataDir) : [];
}

module.exports = { publishShare, withdrawShare, listShares };
