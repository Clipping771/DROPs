// @ts-check
// Per-action file checkpoints & recovery: captures exact pre-edit file state before each
// mutating tool call so users can roll back any individual edit or turn action.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_CHECKPOINTS = 120;

// Undo keeps files as strings. Bytes that are not text (a Word file, a picture) would come back broken, so they are
// kept as base64 behind a mark that begins with a NUL: no text file starts like that, and the window shows "binary".
const BYTES = '\u0000base64:';
/** @param {Buffer} buf */
function keepBytes(buf) {
  const text = buf.toString('utf8');
  return !text.startsWith(BYTES) && Buffer.from(text, 'utf8').equals(buf) ? text : BYTES + buf.toString('base64');
}
/** @param {string} kept */
const bytesOf = (kept) => (kept.startsWith(BYTES) ? Buffer.from(kept.slice(BYTES.length), 'base64') : Buffer.from(kept, 'utf8'));

function safeSessionId(sessionId) {
  return String(sessionId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
}

function checkpointFile(sessionId) {
  const brand = require('./brand');
  return path.join(brand.appDataDir(), 'checkpoints', `${safeSessionId(sessionId)}.json`);
}

function loadRaw(sessionId) {
  const f = checkpointFile(sessionId);
  if (!fs.existsSync(f)) return [];
  const store = require('./store');
  if (process.platform === 'win32') store.restrictFilePermissions(path.dirname(f), { isDir: true }); // the files take it over
  else for (const file of [f, `${f}.bak`]) if (fs.existsSync(file)) store.restrictFilePermissions(file, { isDir: false });
  const data = store.readJsonWithBackup(f, { version: 1, items: [] });
  return Array.isArray(data?.items) ? data.items : [];
}

function saveRaw(sessionId, items) {
  const f = checkpointFile(sessionId);
  require('./store').writeJson(f, { version: 1, items: items.slice(-MAX_CHECKPOINTS) }, { pretty: false, backup: true, privateFile: true, inheritPrivateAcl: true });
}

/**
 * Records a pre-action file checkpoint before a mutating tool modifies a file.
 * @param {string} sessionId
 * @param {{ projectDir: string, turnIndex?: number, toolId?: string, toolName?: string, filePath: string, prevContent?: string|null, existed?: boolean }} info
 */
function recordCheckpoint(sessionId, info) {
  if (!sessionId || !info?.projectDir || !info?.filePath) return null;
  const f = checkpointFile(sessionId);
  const abs = path.resolve(info.filePath);
  const root = path.resolve(info.projectDir);
  const rel = path.relative(root, abs).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const { isCredentialFile } = require('./tools');
  if (isCredentialFile(rel) || (fs.existsSync(abs) && isCredentialFile(fs.realpathSync(abs)))) return null;

  let existed = typeof info.existed === 'boolean' ? info.existed : fs.existsSync(abs);
  let prevContent = info.prevContent !== undefined ? info.prevContent : null;
  if (prevContent === undefined || (prevContent === null && existed)) {
    try {
      const st = fs.statSync(abs);
      if (st.size <= 2 * 1024 * 1024) prevContent = keepBytes(fs.readFileSync(abs));
      else return null; // skip huge files >2MB
    } catch {
      existed = false;
      prevContent = null;
    }
  }

  return require('./store').withFileLockSync(f, () => {
    const items = loadRaw(sessionId);
    const entry = {
      id: `cp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      ts: Date.now(),
      turnIndex: Number(info.turnIndex) || 0,
      toolId: String(info.toolId || ''),
      toolName: String(info.toolName || 'edit'),
      rel,
      existed,
      size: typeof prevContent === 'string' ? prevContent.length : 0,
      prevContent: existed ? prevContent : null,
    };
    items.push(entry);
    saveRaw(sessionId, items);
    const { prevContent: _omit, ...summary } = entry;
    return summary;
  });
}

/** Lists checkpoints for a session (newest first, without raw file content). */
function listCheckpoints(sessionId) {
  if (!sessionId) return [];
  return loadRaw(sessionId)
    .map(({ prevContent: _omit, ...meta }) => meta)
    .reverse();
}

/** Restores a file to its exact state before the specified checkpoint. */
function restoreCheckpoint(sessionId, projectDir, checkpointId) {
  if (!sessionId || !projectDir || !checkpointId) throw new Error('sessionId, projectDir, and checkpointId are required.');
  const items = loadRaw(sessionId);
  const entry = items.find((x) => x.id === checkpointId);
  if (!entry) throw new Error(`Checkpoint not found: ${checkpointId}`);

  const { resolveInRoot } = require('./tools');
  const abs = resolveInRoot(projectDir, entry.rel);
  if (entry.existed && typeof entry.prevContent === 'string') {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, bytesOf(entry.prevContent));
    return { ok: true, id: entry.id, rel: entry.rel, action: 'restored' };
  }
  if (!entry.existed && fs.existsSync(abs)) {
    fs.rmSync(abs, { force: true });
    return { ok: true, id: entry.id, rel: entry.rel, action: 'deleted' };
  }
  return { ok: true, id: entry.id, rel: entry.rel, action: 'unchanged' };
}

module.exports = {
  keepBytes,
  bytesOf, recordCheckpoint, listCheckpoints, restoreCheckpoint };
