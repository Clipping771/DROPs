// @ts-check
'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

/** Keep a private original copy of each modified file until rewind commits. */
async function withRewindJournal(root, restore) {
  const journal = new Map();
  let scratch;
  let keepBackup = false;
  const safePath = (file) => require('./tools').resolveInRoot(root, path.relative(root, file));
  const lstatIfExists = (file) => fsp.lstat(file).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });

  const capture = async (file) => {
    const abs = safePath(file);
    if (journal.has(abs)) return;
    const stat = await lstatIfExists(abs);
    if (stat && !stat.isFile()) throw new Error('Checkpoint target is not a regular file.');
    const parents = [];
    for (let parent = path.dirname(abs); !(await lstatIfExists(parent)); parent = path.dirname(parent)) parents.push(parent);
    let backup = null;
    if (stat) {
      scratch ||= await fsp.mkdtemp(path.join(os.tmpdir(), 'drops-rewind-'));
      backup = path.join(scratch, String(journal.size));
      await fsp.copyFile(abs, backup);
    }
    journal.set(abs, { abs, backup, mode: stat?.mode, parents });
  };

  try {
    return await restore(capture);
  } catch (error) {
    const failed = [];
    for (const entry of [...journal.values()].reverse()) {
      try {
        const file = safePath(entry.abs);
        const stat = await lstatIfExists(file);
        if (stat && !stat.isFile()) throw new Error('The file was replaced during rewind.');
        if (entry.backup) {
          const original = await fsp.readFile(entry.backup);
          if (stat && stat.mode === entry.mode && (await fsp.readFile(file)).equals(original)) continue;
          const temp = path.join(path.dirname(file), `.drops-rewind-${randomUUID()}`);
          try {
            await fsp.writeFile(temp, original, { flag: 'wx', mode: entry.mode });
            if (entry.mode !== undefined) await fsp.chmod(temp, entry.mode);
            await fsp.rename(temp, file);
          } finally { await fsp.rm(temp, { force: true }).catch(() => {}); }
        } else {
          if (stat) await fsp.unlink(file);
          for (const parent of entry.parents) {
            await fsp.rmdir(parent).catch((failure) => {
              if (failure.code !== 'ENOENT' && failure.code !== 'ENOTEMPTY') throw failure;
            });
          }
        }
      } catch {
        failed.push(entry);
      }
    }
    if (failed.length) {
      keepBackup = true;
      if (scratch) await fsp.writeFile(path.join(scratch, 'recovery.json'), JSON.stringify(failed, null, 2), { mode: 0o600 });
      throw new Error(`${error.message} Rollback could not restore ${failed.length} path(s).${scratch ? ` Recovery copies: ${scratch}` : ''}`);
    }
    throw error;
  } finally {
    if (scratch && !keepBackup) await fsp.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { withRewindJournal };
