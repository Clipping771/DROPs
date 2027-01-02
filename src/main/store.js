// Persistence: settings (API key encrypted with Windows DPAPI via safeStorage) and sessions.
let electron;
try { electron = require('electron'); }
catch (error) {
  // The packaged Bit adapter uses the Electron executable in Node mode, without Electron's API.
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}
const app = electron && typeof electron === 'object' ? electron.app : null;
const safeStorage = electron && typeof electron === 'object' ? electron.safeStorage : null;
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');
const { isMainThread, workerData } = require('node:worker_threads');
const storage = require('./storage-queue');
const { DEFAULT_SESSION_TITLE, resolveSessionTitle } = require('./session-title');

const dir = () => (!isMainThread && workerData?.dropsStorageDir) ||
  (app?.isReady?.() ? app.getPath('userData') : require('./brand').appDataDir());
const sessionsDir = () => path.join(dir(), 'sessions');
const settingsFile = () => path.join(dir(), 'settings.json');
const modelStatsFile = () => path.join(dir(), 'model-stats.json');

const DEFAULTS = {
  providerTimeouts: {},
  toolTimeoutSeconds: 0,
  defaultModel: 'auto',
  effort: 'high',
  mode: 'ask',
  customInstructions: '',
  recentProjects: [],
  shareOtherProjectNames: true,
  apiKeyEnc: null,
  theme: 'dark',
  autoVerify: true,
  lightMode: false, // plain code tasks with a short instruction and no reminders (light-mode.js)
  qaAgent: true,
  computerUse: true,
  updateCheck: true,
  runInBackground: false,
  keepAwake: true, // the computer does not go to sleep while an agent works (plugged in only)
  evidenceCheck: true,
  skillSearch: true, // the agent may look for skills online; adding one still asks
  ownSkills: true, // DROPs keeps what worked with something new as a skill of its own, once its check passed twice
  shellCheckpoints: true,
  lessons: true,
  compactAt: 180000,
  maxSteps: 250,
  // behaviour & appearance
  restoreLastProject: false,
  notifyApproval: true,
  phonePage: false, // DROPs on the phone (remote.js): off until the user switches it on
  phoneAddress: '', // ntfy topic or webhook that gets a short message while the user is away (phone.js)
  sendKey: 'enter',
  chatSize: 'default',
  chatWidth: 'standard',
  chatActivity: 'inspector',
  density: 'comfortable',
  accent: 'mono',
  shortcuts: {},
  // safety & hooks
  hooks: '',
  afterEditCommand: '',
  allowCommands: '',
  denyCommands: '',
  languageMigrated: false,
  // models & routing
  autoProvider: 'auto',
  cheapSubagents: true,
  maxCostPerTask: 0,
  maxTokensPerTask: 0,
  ollamaEnabled: true,
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaCtx: 0, // 0 = Auto: sized to this machine's memory (ollama.autoCtx)
  // tools
  mcpServers: {},
  allowProjectMcp: false,
  sandbox: false,
  sandboxImage: 'node:22-bookworm',
  sandboxNetwork: true,
  // OS sandbox for host commands (docs/os-sandbox.md): 'auto' = Full Auto only, 'always', or 'off'. Off until the
  // user turns it on: it blocks installs, and on Windows tools such as a Node.js MSI install need a one-time grant.
  osSandbox: 'off',
  osSandboxNetwork: false,
  autonomousMode: false,
  specFirst: false,
  parallelPlanning: true,
  predictEnabled: true,
  predictLevel: 'L1',
  predictBudgetRatio: 0.20,
  healLevel: 'H1',
  healSentryUrl: '',
  healOtelUrl: '',
  milestoneCommit: false,
  fusionRouting: false,
  fusionModels: [],
  trustedSkillHashes: {},
  trustedInstructionHashes: {},
  extraRootsByProject: {},
  // communication
  responseLanguage: 'auto',
  outputStyle: 'default', // /output-style
  uiLanguage: 'en',
  explainMode: false,
  // OpenAI-compatible providers
  providerKeysEnc: {},
  customProviders: [],
  learnedContext: {}, // model id -> { size, at }: context size its server showed when a request was too long
  customBaseUrl: '',
  customLabel: 'Custom',
  lmstudioEnabled: false,
  lmstudioUrl: 'http://127.0.0.1:1234/v1',
  oaiDefaultModel: '',
  ollamaDefaultModel: '',
};

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function readJsonWithBackup(file, fallback) {
  const unreadable = Symbol('unreadable');
  const current = readJson(file, unreadable);
  if (current !== unreadable) return current;
  const bak = `${file}.bak`;
  if (fs.existsSync(bak)) {
    try {
      const recovered = JSON.parse(fs.readFileSync(bak, 'utf8'));
      if (recovered && typeof recovered === 'object') {
        try {
          return withFileLockSync(file, () => {
            const latest = readJson(file, unreadable);
            if (latest !== unreadable) return latest;
            const backup = readJson(bak, recovered);
            writeJson(file, backup);
            return backup;
          });
        } catch { return recovered; }
      }
    } catch { /* corrupt backup too */ }
  }
  return fallback;
}
function writeJson(file, data, { pretty = false, backup = false, privateFile = false, inheritPrivateAcl = false, flushToDisk = privateFile } = {}) {
  const parent = path.dirname(file);
  const privateParent = privateFile && inheritPrivateAcl && process.platform === 'win32';
  if (privateParent) ensurePrivateDirectory(parent);
  else fs.mkdirSync(parent, { recursive: true });
  writeAtomicFile(file, pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data), { backup, privateFile, privateParent, flushToDisk });
}

function writeAtomicFile(file, text, { backup = false, privateFile = false, privateParent = false, flushToDisk = privateFile } = {}) {
  const spare = privateFile && !privateParent ? takeSpare(path.dirname(file)) : null;
  const tmp = spare?.file || `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = spare?.fd ?? fs.openSync(tmp, 'wx', privateFile ? 0o600 : 0o666);
  try {
    try {
      if (privateFile && !privateParent && !spare && !restrictFilePermissions(tmp, { force: true })) {
        throw new Error('Could not restrict permissions on the storage file.');
      }
      fs.writeFileSync(fd, text, 'utf8');
      if (flushToDisk) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* preserve the original error */ }
    throw error;
  }
  if (backup && fs.existsSync(file)) {
    try {
      const existing = fs.readFileSync(file, 'utf8');
      JSON.parse(existing); // never overwrite a good .bak with already-corrupted JSON
      const bakTmp = `${file}.bak.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      if (privateFile) writeAtomicFile(file + '.bak', existing, { privateFile: true, privateParent, flushToDisk });
      else {
        fs.writeFileSync(bakTmp, existing, 'utf8');
        fs.renameSync(bakTmp, file + '.bak');
      }
    } catch { /* ignore */ }
  }
  let lastErr;
  for (let i = 0; i < 4; i++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) {
      lastErr = e;
      if (e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'EACCES') break;
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (i + 1)); } catch { /* ignore */ }
    }
  }
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  throw lastErr;
}

/**
 * Serializes synchronous read-modify-write cycles on `targetFile` across async callbacks and processes
 * via exclusive lockfile creation with stale-lock recovery.
 * @template T
 * @param {string} targetFile
 * @param {() => T} fn
 * @param {{ timeoutMs?: number, staleMs?: number }} [opts]
 * @returns {T}
 */
const activeFileLocks = new Map();

function withFileLockSync(targetFile, fn, { timeoutMs = 5000, staleMs = 15000 } = {}) {
  const resolved = path.resolve(targetFile);
  const lockKey = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const depth = activeFileLocks.get(lockKey) || 0;
  if (depth > 0) {
    activeFileLocks.set(lockKey, depth + 1);
    try {
      return fn();
    } finally {
      activeFileLocks.set(lockKey, depth);
    }
  }
  const lockFile = `${resolved}.lock`;
  const { acquireLock, releaseLock } = require('../bit/waker');
  const start = Date.now();
  const sleep = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ } };
  while (!acquireLock(lockFile, { staleMs }).acquired) {
    if (Date.now() - start >= timeoutMs) throw new Error(`Timed out waiting for lock on ${path.basename(targetFile)}`);
    sleep(10 + Math.floor(Math.random() * 15));
  }
  activeFileLocks.set(lockKey, 1);
  try {
    return fn();
  } finally {
    activeFileLocks.delete(lockKey);
    releaseLock(lockFile);
  }
}

// Settings are read many times per agent step: keep the parsed file and re-read it only when it
// changed on disk (size or time), so edits by another process (the CLI, a test) are still seen.
let settingsCache = null; // { file, stamp, saved }
function readSettingsFile() {
  const file = settingsFile();
  let stamp = 'none';
  try {
    const st = fs.statSync(file, { bigint: true });
    stamp = `${st.dev}:${st.ino}:${st.mtimeNs}:${st.ctimeNs}:${st.size}`;
  } catch { /* no file yet */ }
  if (!settingsCache || settingsCache.file !== file || settingsCache.stamp !== stamp) {
    const hasBak = fs.existsSync(`${file}.bak`);
    const saved = stamp === 'none' && !hasBak ? {} : readJsonWithBackup(file, {});
    settingsCache = { file, stamp, saved };
  }
  return structuredClone(settingsCache.saved);
}
function writeSettingsFile(data) { writeJson(settingsFile(), data, { backup: true, privateFile: true }); settingsCache = null; }

function getSettingsRaw() {
  let saved = readSettingsFile();
  // "en" was the old default, not a choice: it becomes "auto" once (an explicit choice made later stays).
  if (saved.responseLanguage === 'en' && !saved.languageMigrated) {
    try {
      saved = withFileLockSync(settingsFile(), () => {
        const current = readSettingsFile();
        if (current.responseLanguage === 'en' && !current.languageMigrated) {
          current.responseLanguage = 'auto';
          current.languageMigrated = true;
          writeSettingsFile(current);
        }
        return current;
      });
    } catch { saved = { ...saved, responseLanguage: 'auto', languageMigrated: true }; }
  }
  return { ...DEFAULTS, ...saved };
}
const geminiEnv = () => process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null;
function getSettings() {
  const s = getSettingsRaw();
  const { apiKeyEnc, geminiKeyEnc, providerKeysEnc, ...pub } = s;
  const hasAnthropic = !!(apiKeyEnc ? decrypt(apiKeyEnc) : process.env.ANTHROPIC_API_KEY);
  const hasGemini = !!(geminiKeyEnc ? decrypt(geminiKeyEnc) : geminiEnv());
  const { PROVIDERS } = require('./model-ids');
  const providers = {};
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const stored = !!(providerKeysEnc || {})[id];
    const env = !!(p.env && process.env[p.env]) || (id === 'custom' && !!process.env.DROPS_CUSTOM_API_KEY);
    const enabled = id === 'lmstudio' ? !!s.lmstudioEnabled : id === 'custom' ? !!(s.customBaseUrl || process.env.DROPS_CUSTOM_BASE_URL) : stored || env;
    providers[id] = { enabled, hasKey: stored || env, fromEnv: !stored && env };
  }
  for (const cp of s.customProviders || []) {
    if (!cp || !cp.id) continue;
    const stored = !!(providerKeysEnc || {})[cp.id];
    providers[cp.id] = { enabled: !!cp.baseURL, hasKey: stored, fromEnv: false, custom: true, label: cp.label || 'Custom', baseURL: cp.baseURL || '', models: Array.isArray(cp.models) ? cp.models : [] };
  }
  const anyOai = Object.entries(providers).some(([id, p]) => p.enabled && id !== 'lmstudio');
  // Without an OS key store (e.g. Linux with no keyring) keys are encrypted with a local key file instead
  // ("loc:"); legacy "raw:" values are plain base64. Either way the UI says the OS key store was not used.
  const stored = [apiKeyEnc, geminiKeyEnc, ...Object.values(providerKeysEnc || {})].filter(Boolean);
  if (asyncKeyStore === null && safeStorage?.isAsyncEncryptionAvailable) {
    safeStorage.isAsyncEncryptionAvailable().then((ok) => { asyncKeyStore = !!ok; }).catch(() => {});
  }
  const keyStoreAvailable = !!(safeStorage && (asyncKeyStore !== null
    ? asyncKeyStore
    : (safeStorage.isAsyncEncryptionAvailable ? (process.platform === 'win32' || process.platform === 'darwin') : safeStorage.isEncryptionAvailable?.())));
  return {
    ...pub,
    keyStoreAvailable,
    plainKeysSaved: stored.some((k) => String(k).startsWith('raw:')),
    localFallbackSaved: stored.some((k) => String(k).startsWith('loc:')),
    plainKeyFile: plainKeyFile(), hasAnthropic, hasGemini, providers, hasKey: hasAnthropic || hasGemini || anyOai,
    keyFromEnv: !apiKeyEnc && !!process.env.ANTHROPIC_API_KEY,
    geminiFromEnv: !geminiKeyEnc && !!geminiEnv(),
  };
}
// Electron 45 deprecates safeStorage's synchronous calls. In the app, keys are decrypted once at start
// (init) and encrypted when saved (setSettingsAsync) with the asynchronous ones; the stored format is the
// same ("v10" on Windows), so older saved keys and the headless CLI keep working. The synchronous calls
// below are only a fallback for code that runs before init.
let asyncKeyStore = null; // true / false once init has asked the OS key store
// Without an OS key store (e.g. Linux with no keyring) the OS cannot protect a key. Instead of writing it
// back to front (base64, trivially reversible), encrypt it with a random 256-bit key kept in a file only
// the user can read (0600). This is weaker than an OS key store, but far better than plaintext, and it is
// marked "loc:" so the UI can still warn that the OS key store was not used.
const restrictedPaths = new Set();
const restrictedKey = (targetPath, st, isDir) => `${isDir ? 'd' : 'f'}:${path.resolve(targetPath).toLowerCase()}:${st.birthtimeMs}:${st.ino}`;
/** What icacls is told: only this user, SYSTEM and Administrators. Null when the user's name is not known. */
function ownerOnly(targetPath, isDir = false) {
  let user = '';
  try { user = os.userInfo().username; } catch { /* fallback below */ }
  if (!user) user = process.env.USERNAME || '';
  if (!user) return null;
  const perm = isDir ? '(OI)(CI)F' : 'F';
  return [
    targetPath,
    '/inheritance:r',
    '/grant:r',
    `${user}:${perm}`,
    `*S-1-5-18:${perm}`,
    `*S-1-5-32-544:${perm}`,
    // What is made inside takes the folder's access over: an older grant to everyone or all users must not stay on it.
    ...(isDir ? ['/remove:g', '*S-1-1-0', '*S-1-5-32-545', '*S-1-5-11'] : []),
  ];
}
// Restricting a file takes Windows 50 to 100 ms, and DROPs' window stands still while its main process waits for it.
// So a few empty files are restricted beforehand, without waiting; a private write fills one of them and puts it in
// place. The access rights are the same, and without a spare file the write restricts its own, as before.
const SPARES = 4, SPARE = /^\.spare\.(\d+)\.[0-9a-f]{8}\.tmp$/;
/** @type {{ dir: string, ready: Array<{ file: string, ino: number }>, making: number } | null} */
let spares = null;
function keepSpares() {
  if (process.platform !== 'win32' || spares) return;
  spares = { dir: path.dirname(settingsFile()), ready: [], making: 0 };
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  // Left behind by a DROPs that was ended by force: empty files of ours.
  try { for (const name of fs.readdirSync(spares.dir)) { const m = SPARE.exec(name); if (m && !alive(Number(m[1]))) fs.rmSync(path.join(spares.dir, name), { force: true }); } } catch { /* no folder yet */ }
  process.once('exit', () => { for (const s of spares?.ready || []) { try { fs.unlinkSync(s.file); } catch { /* gone */ } } });
  fillSpares();
  // The folders of the chats and tasks are made private now, not in the middle of the first answer.
  for (const folder of [sessionsDir(), blobsDir(), path.join(dir(), 'tasks')]) {
    const args = ownerOnly(folder, true);
    try { fs.mkdirSync(folder, { recursive: true, mode: 0o700 }); } catch { continue; }
    if (args) execFile('icacls.exe', args, { windowsHide: true, timeout: 8000, env: require('./shell').scrubEnv() }, (error) => {
      if (!error) { try { restrictedPaths.add(restrictedKey(folder, fs.statSync(folder), true)); } catch { /* the next write does it */ } }
    });
  }
}
function fillSpares() {
  const box = spares;
  if (!box) return;
  while (box.ready.length + box.making < SPARES) {
    const file = path.join(box.dir, `.spare.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`), args = ownerOnly(file);
    if (!args) return;
    let ino;
    try { fs.closeSync(fs.openSync(file, 'wx', 0o600)); ino = fs.statSync(file).ino; } catch { return; }
    box.making++;
    execFile('icacls.exe', args, { windowsHide: true, timeout: 8000, env: require('./shell').scrubEnv() }, (error) => {
      box.making--;
      if (error || box !== spares) fs.rm(file, { force: true }, () => {}); else box.ready.push({ file, ino });
    });
  }
}
/** An empty file only the user can read, opened for writing, or null. */
function takeSpare(dir) {
  if (!spares || dir !== spares.dir) return null;
  setTimeout(fillSpares, 300).unref?.();
  for (let s = spares.ready.shift(); s; s = spares.ready.shift()) {
    let fd = null;
    try {
      fd = fs.openSync(s.file, 'r+');
      const st = fs.fstatSync(fd);
      if (st.ino === s.ino && st.size === 0) return { file: s.file, fd };
    } catch { /* taken away meanwhile: the next one */ }
    if (fd !== null) fs.closeSync(fd);
  }
  return null;
}
/**
 * Applies restrictive owner-only permissions (POSIX 0600/0700; Windows NTFS ACL inheritance removal
 * granting access only to the current user, SYSTEM, and Administrators).
 */
function restrictFilePermissions(targetPath, { isDir = false, force = false } = {}) {
  if (!targetPath || !fs.existsSync(targetPath)) return false;
  let st;
  try { st = fs.statSync(targetPath); } catch { return false; }
  const mode = isDir ? 0o700 : 0o600;
  try {
    fs.chmodSync(targetPath, mode);
  } catch {
    if (process.platform !== 'win32') return false;
  }
  if (process.platform !== 'win32') return true;
  const cacheKey = restrictedKey(targetPath, st, isDir);
  if (!force && restrictedPaths.has(cacheKey)) return true;
  try {
    const args = ownerOnly(targetPath, isDir);
    if (!args) return false;
    execFileSync('icacls.exe', args, { windowsHide: true, stdio: 'ignore', timeout: 8000, env: require('./shell').scrubEnv() });
    restrictedPaths.add(cacheKey);
    if (restrictedPaths.size > 256) restrictedPaths.delete(restrictedPaths.keys().next().value);
    return true;
  } catch {
    return false;
  }
}

let localKeyCache = null; // { file, key }
function localEncKey() {
  const f = path.join(dir(), '.key');
  if (localKeyCache && localKeyCache.file === f && fs.existsSync(f)) return localKeyCache.key;
  let key = null;
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    key = withFileLockSync(f, () => {
      if (fs.existsSync(f)) {
        if (!restrictFilePermissions(f, { isDir: false })) return null;
        const saved = Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'base64');
        return saved.length === 32 ? saved : null;
      }
      const created = crypto.randomBytes(32);
      fs.writeFileSync(f, created.toString('base64'), { mode: 0o600, flag: 'wx' });
      if (restrictFilePermissions(f, { isDir: false, force: true })) return created;
      try { fs.rmSync(f, { force: true }); } catch { /* ignore */ }
      return null;
    });
  } catch { /* secure local key storage is unavailable */ }
  localKeyCache = { file: f, key };
  return key;
}
function encryptLocal(v) {
  const k = localEncKey();
  if (!k) throw new Error('API key was not saved because secure storage is unavailable.');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(String(v), 'utf8'), c.final()]);
  return 'loc:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
const canSyncSafeStorage = () => !!(safeStorage && (asyncKeyStore ?? (!safeStorage.isAsyncEncryptionAvailable && safeStorage.isEncryptionAvailable?.())));
const encrypt = (v) => (canSyncSafeStorage()
  ? 'enc:' + safeStorage.encryptString(v).toString('base64')
  : encryptLocal(v));
async function encryptAsync(v) {
  // Not asked at start (nothing was saved yet): ask now, when the user saves a key.
  if (asyncKeyStore === null && safeStorage?.isAsyncEncryptionAvailable) asyncKeyStore = !!(await safeStorage.isAsyncEncryptionAvailable());
  if (safeStorage?.encryptStringAsync && asyncKeyStore) {
    const enc = 'enc:' + (await safeStorage.encryptStringAsync(v)).toString('base64');
    cacheDecrypted(enc, v);
    return enc;
  }
  return encrypt(v);
}
/** Asks the OS key store once (after the app is ready) and decrypts every saved key into memory. */
async function init() {
  for (const folder of [sessionsDir(), blobsDir()]) {
    if (fs.existsSync(folder)) ensurePrivateDirectory(folder);
  }
  const pre = getSettingsRaw();
  const keysOf = (settings) => [settings?.apiKeyEnc, settings?.geminiKeyEnc, ...Object.values(settings?.providerKeysEnc || {})];
  const isRaw = (key) => typeof key === 'string' && key.startsWith('raw:');
  const anySaved = keysOf(pre).some((key) => isRaw(key) || String(key || '').startsWith('enc:'));
  const rawBackup = keysOf(readJson(`${settingsFile()}.bak`, null)).some(isRaw);
  const legacy = plainKeyFile();
  if (!anySaved && !legacy && !rawBackup) return;
  asyncKeyStore = safeStorage?.isAsyncEncryptionAvailable ? !!(await safeStorage.isAsyncEncryptionAvailable()) : false;
  const s = getSettingsRaw();
  const updates = {};
  let providerUpdates = null;
  const migrateRaw = async (enc, field, provId) => {
    if (!isRaw(enc)) return;
    try {
      const value = decryptRaw(enc);
      if (!value) return;
      const next = await encryptAsync(value);
      if (provId) (providerUpdates ||= {})[provId] = { prev: enc, next };
      else updates[field] = { prev: enc, next };
    } catch { /* keep the usable legacy key if secure storage is temporarily unavailable */ }
  };
  await migrateRaw(s.apiKeyEnc, 'apiKeyEnc', null);
  await migrateRaw(s.geminiKeyEnc, 'geminiKeyEnc', null);
  for (const [id, enc] of Object.entries(s.providerKeysEnc || {})) await migrateRaw(enc, null, id);
  if (asyncKeyStore) {
    const open = async (enc, field, provId) => {
      if (!enc || !enc.startsWith('enc:') || decrypted.has(enc)) return enc;
      try {
        const r = await safeStorage.decryptStringAsync(Buffer.from(enc.slice(4), 'base64'));
        cacheDecrypted(enc, r.result);
        // The OS rotated its key: store the value again under the new one.
        if (r.shouldReEncrypt) {
          const next = await encryptAsync(r.result);
          if (provId) {
            providerUpdates = providerUpdates || {};
            providerUpdates[provId] = { prev: enc, next };
          } else {
            updates[field] = { prev: enc, next };
          }
          return next;
        }
      } catch { /* unreadable here (another account or machine): treated as missing */ }
      return enc;
    };
    await open(s.apiKeyEnc, 'apiKeyEnc');
    await open(s.geminiKeyEnc, 'geminiKeyEnc');
    for (const id of Object.keys(s.providerKeysEnc || {})) await open(s.providerKeysEnc[id], null, id);
  }
  // An OpenRouter key kept in a plain-text file (~/.h2o/openrouter.key, an older way to give the key) is
  // migrated into the encrypted store (OS keyring or local AES-GCM) so the plain-text file can be deleted.
  if (legacy && !(s.providerKeysEnc || {}).openrouter) {
    try {
      const k = fs.readFileSync(legacy, 'utf8').trim();
      if (k) {
        const next = asyncKeyStore ? await encryptAsync(k) : encrypt(k);
        providerUpdates = providerUpdates || {};
        providerUpdates.openrouter = { prev: undefined, next };
      }
    } catch { /* unreadable: left alone */ }
  }
  if (Object.keys(updates).length || providerUpdates || rawBackup) {
    withFileLockSync(settingsFile(), () => {
      const fresh = readSettingsFile();
      let apply = false;
      for (const [k, { prev, next }] of Object.entries(updates)) {
        if (fresh[k] === prev) { fresh[k] = next; apply = true; }
      }
      if (providerUpdates) {
        fresh.providerKeysEnc = { ...(fresh.providerKeysEnc || {}) };
        for (const [id, { prev, next }] of Object.entries(providerUpdates)) {
          if (fresh.providerKeysEnc[id] === prev) { fresh.providerKeysEnc[id] = next; apply = true; }
        }
      }
      if (apply || rawBackup) {
        const previousRaw = keysOf(s).some(isRaw);
        if (previousRaw || rawBackup) {
          const backup = structuredClone(fresh);
          for (const field of ['apiKeyEnc', 'geminiKeyEnc']) if (isRaw(backup[field])) delete backup[field];
          for (const [id, enc] of Object.entries(backup.providerKeysEnc || {})) {
            if (isRaw(enc)) delete backup.providerKeysEnc[id];
          }
          writeJson(`${settingsFile()}.bak`, backup, { privateFile: true });
          if (apply) {
            writeJson(settingsFile(), fresh, { privateFile: true });
            settingsCache = null;
          }
        } else if (apply) writeSettingsFile(fresh);
        if (legacy && providerUpdates?.openrouter) {
          try { fs.rmSync(legacy, { force: true }); } catch { /* ignore */ }
        }
      }
    });
  }
}
/** The plain-text OpenRouter key file, when it exists. */
function plainKeyFile() {
  // In the user's DROPs folder when DROPS_USER_DIR moves it (tests), so a test never reads the real one.
  const f = require('./brand').env('USER_DIR') ? path.join(require('./brand').env('USER_DIR'), 'openrouter.key') : path.join(os.homedir(), '.h2o', 'openrouter.key');
  return fs.existsSync(f) ? f : null;
}
// L10: Never extract the Electron DPAPI master key via PowerShell; rely on safeStorage or local AES-GCM.
// A key that can no longer be decrypted (e.g. data copied from another Windows account)
// is treated as missing, so the app keeps working and asks for it again.
// Decrypting goes through the OS key store; the same stored value always gives the same key.
const MAX_DECRYPTED = 64;
const DECRYPTED_TTL_MS = 5 * 60_000;
const decrypted = new Map();
let decryptExpiry;
function expireDecrypted() {
  decryptExpiry = null;
  const now = Date.now();
  let next = Infinity;
  for (const [enc, entry] of decrypted) {
    if (entry.expiresAt <= now) decrypted.delete(enc);
    else next = Math.min(next, entry.expiresAt);
  }
  if (next < Infinity) {
    decryptExpiry = setTimeout(expireDecrypted, next - now);
    decryptExpiry.unref?.();
  }
}
function cacheDecrypted(enc, v) {
  if (!enc || v == null) return;
  decrypted.delete(enc);
  decrypted.set(enc, { value: v, expiresAt: Date.now() + DECRYPTED_TTL_MS });
  if (!decryptExpiry) {
    decryptExpiry = setTimeout(expireDecrypted, DECRYPTED_TTL_MS);
    decryptExpiry.unref?.();
  }
  while (decrypted.size > MAX_DECRYPTED) {
    decrypted.delete(decrypted.keys().next().value);
  }
}
function uncacheDecrypted(enc) { if (enc) decrypted.delete(enc); }
const decrypt = (enc) => {
  const entry = decrypted.get(enc);
  if (entry) {
    decrypted.delete(enc);
    if (entry.expiresAt > Date.now()) {
      decrypted.set(enc, entry);
      return entry.value;
    }
  }
  const v = decryptRaw(enc);
  if (v != null) cacheDecrypted(enc, v);
  return v;
};
const decryptRaw = (enc) => {
  try {
    const buf = Buffer.from(enc.slice(4), 'base64');
    if (enc.startsWith('loc:')) {
      const k = localEncKey();
      if (!k) return null;
      const decipher = crypto.createDecipheriv('aes-256-gcm', k, buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
    }
    if (!enc.startsWith('enc:')) return buf.toString();
    // In the app every saved key was decrypted by init; this is the fallback before init and in the CLI.
    if (safeStorage && (asyncKeyStore ?? (!safeStorage.isAsyncEncryptionAvailable && safeStorage.isEncryptionAvailable?.()))) return safeStorage.decryptString(buf);
    return null;
  } catch { return null; }
};
// ---- MCP OAuth credentials ----------------------------------------------------------------------
// Tokens and client registrations for MCP servers that sign in with OAuth. Each record is one JSON blob
// encrypted with the OS key store (or the local AES-GCM key), kept in its own private file: never in
// settings.json and never in plain text.
const mcpOAuthFile = () => path.join(dir(), 'mcp-oauth.json');
const MCP_OAUTH_KEY = /^[a-f0-9]{64}$/;
async function decryptAsync(enc) {
  if (typeof enc !== 'string') return null;
  if (enc.startsWith('enc:') && safeStorage?.decryptStringAsync && !decrypted.has(enc)) {
    try {
      const r = await safeStorage.decryptStringAsync(Buffer.from(enc.slice(4), 'base64'));
      const value = typeof r === 'string' ? r : r?.result;
      if (typeof value === 'string') { cacheDecrypted(enc, value); return value; }
    } catch { /* fall back to the synchronous path */ }
  }
  return decrypt(enc);
}
/** @returns {Promise<object | null>} the decrypted OAuth record for `key`, or null. */
async function getMcpOAuth(key) {
  if (!MCP_OAUTH_KEY.test(String(key))) return null;
  const enc = readJson(mcpOAuthFile(), {})?.[key];
  const text = await decryptAsync(enc);
  if (!text) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
/** Saves (or with `null`, deletes) the OAuth record for `key`, encrypted. */
async function setMcpOAuth(key, value) {
  if (!MCP_OAUTH_KEY.test(String(key))) throw new Error('Invalid MCP OAuth key.');
  const enc = value == null ? null : await encryptAsync(JSON.stringify(value));
  const file = mcpOAuthFile();
  withFileLockSync(file, () => {
    const all = readJson(file, {}) || {};
    uncacheDecrypted(all[key]);
    if (enc) all[key] = enc; else delete all[key];
    writeJson(file, all, { privateFile: true });
  });
}

// ---- Browser sign-ins ---------------------------------------------------------------------------
// One encrypted blob per project folder, in its own private file. The folder is kept beside it so that the
// sign-ins of a deleted project go too.
const browserLoginsFile = () => path.join(dir(), 'browser-logins.json');
const loginKey = (projectDir) => crypto.createHash('sha256').update(path.resolve(String(projectDir)).toLowerCase()).digest('hex');
async function getBrowserLogins(projectDir) {
  const text = await decryptAsync(readJson(browserLoginsFile(), {})?.[loginKey(projectDir)]?.enc);
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}
async function setBrowserLogins(projectDir, value) {
  const enc = value == null ? null : await encryptAsync(JSON.stringify(value));
  const file = browserLoginsFile(), key = loginKey(projectDir);
  withFileLockSync(file, () => {
    const all = readJson(file, {}) || {};
    uncacheDecrypted(all[key]?.enc);
    if (enc) all[key] = { dir: path.resolve(String(projectDir)), enc }; else delete all[key];
    for (const [k, r] of Object.entries(all)) if (k !== key && !fs.existsSync(String(r?.dir || ''))) { uncacheDecrypted(r?.enc); delete all[k]; }
    writeJson(file, all, { privateFile: true });
  });
}

const phonesFile = () => path.join(dir(), 'phones.json');
/** The joined phones with their keys, locked like the API keys. */
async function getPhones() { const text = await decryptAsync(readJson(phonesFile(), {})?.enc); try { const all = text ? JSON.parse(text) : []; return Array.isArray(all) ? all : []; } catch { return []; } }
async function setPhones(phones) { const enc = await encryptAsync(JSON.stringify(phones)); withFileLockSync(phonesFile(), () => { uncacheDecrypted(readJson(phonesFile(), {})?.enc); writeJson(phonesFile(), { enc }, { privateFile: true }); }); }

function isValidProviderUrl(u) {
  if (!u) return true;
  try {
    const parsed = new URL(String(u));
    const h = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const isLoopback = h === 'localhost' || h === '127.0.0.1' || h === '::1';
    if (parsed.protocol === 'http:') return isLoopback;
    if (parsed.protocol === 'https:') {
      if (isLoopback) return true;
      if (require('net').isIP(h)) {
        const { isPrivateAddress } = require('./tools-net');
        return !isPrivateAddress(h);
      }
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// Trust maps change only through the main-process trust handlers, which ask for native confirmation.
const TRUST_MAP_KEYS = ['trustedSkillHashes', 'trustedInstructionHashes'];
const INTERNAL_ONLY_KEYS = new Set(['crashSeenAt', 'windowBounds', 'trayNoticeShown', 'updateDismissed', 'learnedContext', ...TRUST_MAP_KEYS, 'schedules']);
const INTERNAL_SETTINGS_KEYS = new Set(['apiKeyEnc', 'geminiKeyEnc', 'providerKeysEnc', ...TRUST_MAP_KEYS]);
const SETTABLE_KEYS = new Set([
  ...Object.keys(DEFAULTS).filter((k) => !INTERNAL_SETTINGS_KEYS.has(k)),
  'scheduleAnswerMinutes',
  'completionAudit',
  'crossModelGate',
  'parallelPlanning',
  'uiCheck',
  'designReview',
  'pagePictures',
  'crossFileGuard',
  'specPlan',
  'autoFallback',
  'autoEscalation',
]);

function validateMcpServers(mcpServers) {
  if (typeof mcpServers !== 'object' || mcpServers === null || Array.isArray(mcpServers)) {
    throw new Error('mcpServers must be an object mapping server names to configurations.');
  }
  for (const [name, cfg] of Object.entries(mcpServers)) {
    if (!name || typeof name !== 'string') throw new Error('MCP server name must be a non-empty string.');
    if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) {
      throw new Error(`MCP server "${name}" configuration must be an object.`);
    }
    if (cfg.command !== undefined && (typeof cfg.command !== 'string' || !cfg.command.trim())) {
      throw new Error(`MCP server "${name}" command must be a non-empty string.`);
    }
    if (cfg.args !== undefined && (!Array.isArray(cfg.args) || cfg.args.some((a) => typeof a !== 'string'))) {
      throw new Error(`MCP server "${name}" args must be an array of strings.`);
    }
    if (cfg.url !== undefined && cfg.url !== '' && !isValidProviderUrl(cfg.url)) {
      throw new Error(`MCP server "${name}" url must use https:// (or http:// for localhost only).`);
    }
    if (cfg.allowLocal !== undefined && (typeof cfg.allowLocal !== 'boolean' || (cfg.allowLocal && !cfg.url))) {
      throw new Error(`MCP server "${name}" allowLocal must be a boolean and is available for HTTP servers.`);
    }
    if (cfg.env !== undefined) {
      if (typeof cfg.env !== 'object' || cfg.env === null || Array.isArray(cfg.env) || Object.values(cfg.env).some((v) => typeof v !== 'string')) {
        throw new Error(`MCP server "${name}" env must be an object with string values.`);
      }
    }
    if (cfg.readOnlyTools !== undefined && (!Array.isArray(cfg.readOnlyTools) || cfg.readOnlyTools.some((t) => typeof t !== 'string'))) {
      throw new Error(`MCP server "${name}" readOnlyTools must be an array of strings.`);
    }
    for (const key of ['allowPrompts', 'denyPrompts']) {
      if (cfg[key] !== undefined && (!Array.isArray(cfg[key]) || cfg[key].some((t) => typeof t !== 'string'))) {
        throw new Error(`MCP server "${name}" ${key} must be an array of strings.`);
      }
    }
    if (cfg.oauth !== undefined) {
      const o = cfg.oauth;
      const okObject = o && typeof o === 'object' && !Array.isArray(o) &&
        Object.keys(o).every((k) => k === 'scope') && (o.scope === undefined || (typeof o.scope === 'string' && o.scope.length <= 1000));
      if ((typeof o !== 'boolean' && !okObject) || (o !== false && !cfg.url)) {
        throw new Error(`MCP server "${name}" oauth must be true, false or { "scope": "…" } and is available for HTTP servers.`);
      }
    }
    if (cfg.sandbox !== undefined && (typeof cfg.sandbox !== 'boolean' || (cfg.sandbox && (!cfg.command || cfg.url)))) {
      throw new Error(`MCP server "${name}" sandbox must be a boolean and is available for stdio servers.`);
    }
    if (cfg.sandboxImage !== undefined && (cfg.sandbox !== true || !require('./mcp-sandbox').validSandboxImage(cfg.sandboxImage))) {
      throw new Error(`MCP server "${name}" sandboxImage requires an isolated stdio server and a valid local image name.`);
    }
  }
}

function setSettings(patch, enc = {}, { internal = false } = {}) {
  return withFileLockSync(settingsFile(), () => {
    const s = getSettingsRaw();
    const {
      apiKey, geminiKey, providerKeys,
      apiKeyEnc: _a, geminiKeyEnc: _g, providerKeysEnc: _p,
      ...rest
    } = patch || {};
    if (!internal) for (const key of TRUST_MAP_KEYS) delete rest[key];
    const EXTRA_BOOL_KEYS = new Set(['completionAudit', 'crossModelGate', 'parallelPlanning', 'uiCheck', 'designReview', 'pagePictures', 'crossFileGuard', 'specPlan', 'autoFallback', 'autoEscalation']);
    for (const [k, v] of Object.entries(rest)) {
      const allowed = SETTABLE_KEYS.has(k) || (internal && INTERNAL_ONLY_KEYS.has(k));
      if (!allowed) {
        throw new Error(`Disallowed or unknown setting key: "${k}"`);
      }
      if ((typeof DEFAULTS[k] === 'boolean' || EXTRA_BOOL_KEYS.has(k)) && typeof v !== 'boolean') {
        throw new Error(`Setting "${k}" must be a boolean.`);
      }
      if ((typeof DEFAULTS[k] === 'number' || k === 'scheduleAnswerMinutes') && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
        throw new Error(`Setting "${k}" must be a non-negative finite number.`);
      }
    }
    if (rest.providerTimeouts !== undefined) require('./provider-timeout').validateTimeoutOverrides(rest.providerTimeouts);
    if (rest.shortcuts !== undefined && (typeof rest.shortcuts !== 'object' || rest.shortcuts === null || Array.isArray(rest.shortcuts) || Object.values(rest.shortcuts).some((v) => typeof v !== 'string'))) {
      throw new Error('Setting "shortcuts" must be an object of shortcut strings.');
    }
    if (rest.toolTimeoutSeconds > 600) throw new Error('Tool timeout cannot exceed 600 seconds.');
    if (rest.mcpServers !== undefined) validateMcpServers(rest.mcpServers);
    if (rest.maxSteps !== undefined && rest.maxSteps > 2000) {
      throw new Error('maxSteps cannot exceed 2000.');
    }
    if (rest.recentProjects !== undefined && (!Array.isArray(rest.recentProjects) || rest.recentProjects.some((p) => typeof p !== 'string'))) {
      throw new Error('recentProjects must be an array of folder paths.');
    }
    if (rest.ollamaUrl !== undefined && rest.ollamaUrl !== '' && !isValidProviderUrl(rest.ollamaUrl)) {
      throw new Error('Ollama URL must use https:// (or http:// for localhost only).');
    }
    if (rest.lmstudioUrl !== undefined && rest.lmstudioUrl !== '' && !isValidProviderUrl(rest.lmstudioUrl)) {
      throw new Error('LM Studio URL must use https:// (or http:// for localhost only).');
    }
    if (rest.phoneAddress !== undefined && rest.phoneAddress !== '' && !require('./phone').addressOf(rest.phoneAddress)) {
      throw new Error('The phone address must start with https:// and have a name after the slash, for example https://ntfy.sh/a-long-secret-name');
    }
    if (rest.theme !== undefined && !['system', 'light', 'dark'].includes(rest.theme)) {
      rest.theme = 'dark';
    }
    if (rest.osSandbox !== undefined && !['auto', 'always', 'off'].includes(rest.osSandbox)) {
      throw new Error('Setting "osSandbox" must be "auto", "always" or "off".');
    }
    if (rest.mode !== undefined && !['plan', 'sandbox', 'auto-review', 'yolo', 'spec', 'ask', 'auto-edit', 'review'].includes(rest.mode)) {
      throw new Error(`Invalid default mode: "${rest.mode}"`);
    }
    for (const key of ['healSentryUrl', 'healOtelUrl']) {
      const value = rest[key];
      if (value === undefined || value === '') continue;
      if (typeof value !== 'string' || !value.trim() || !isValidProviderUrl(value)) {
        throw new Error(`Setting "${key}" must use HTTPS or localhost HTTP.`);
      }
      const url = new URL(value);
      if (url.username || url.password) throw new Error(`Setting "${key}" cannot contain credentials.`);
    }
    if (rest.customBaseUrl !== undefined && rest.customBaseUrl !== '' && !isValidProviderUrl(rest.customBaseUrl)) {
      throw new Error('Custom provider base URL must use https:// (or http:// for localhost only).');
    }
    if (Array.isArray(rest.customProviders)) {
      for (const cp of rest.customProviders) {
        if (cp?.context !== undefined && !(Number.isInteger(cp.context) && cp.context >= 1024 && cp.context <= 10_000_000)) {
          throw new Error(`Provider "${cp.label || cp.id}": the context size must be a number of tokens, for example 32768.`);
        }
        if (cp?.baseURL && !isValidProviderUrl(cp.baseURL)) {
          throw new Error(`Provider "${cp.label || cp.id}" base URL must use https:// (or http:// for localhost only).`);
        }
      }
    }
    Object.assign(s, rest);
    if (providerKeys) {
      s.providerKeysEnc = { ...(s.providerKeysEnc || {}) };
      for (const [id, k] of Object.entries(providerKeys)) {
        const prev = s.providerKeysEnc[id];
        const next = k ? enc.providerKeys?.[id] || encrypt(k) : null;
        if (prev && prev !== next) uncacheDecrypted(prev);
        if (next) s.providerKeysEnc[id] = next; else delete s.providerKeysEnc[id];
      }
    }
    if (apiKey !== undefined) {
      const prev = s.apiKeyEnc;
      const next = apiKey ? enc.apiKey || encrypt(apiKey) : null;
      if (prev && prev !== next) uncacheDecrypted(prev);
      s.apiKeyEnc = next;
    }
    if (geminiKey !== undefined) {
      const prev = s.geminiKeyEnc;
      const next = geminiKey ? enc.geminiKey || encrypt(geminiKey) : null;
      if (prev && prev !== next) uncacheDecrypted(prev);
      s.geminiKeyEnc = next;
    }
    writeSettingsFile(s);
    return getSettings();
  });
}
/** setSettings for the app: new keys are encrypted with the OS key store's asynchronous calls first. */
async function setSettingsAsync(patch) {
  const enc = {};
  if (patch.apiKey) enc.apiKey = await encryptAsync(patch.apiKey);
  if (patch.geminiKey) enc.geminiKey = await encryptAsync(patch.geminiKey);
  if (patch.providerKeys) {
    enc.providerKeys = {};
    for (const [id, k] of Object.entries(patch.providerKeys)) if (k) enc.providerKeys[id] = await encryptAsync(k);
  }
  return setSettings(patch, enc);
}
function getApiKey() {
  const enc = getSettingsRaw().apiKeyEnc;
  return enc ? decrypt(enc) : process.env.ANTHROPIC_API_KEY || null;
}
function getGeminiKey() {
  const enc = getSettingsRaw().geminiKeyEnc;
  return enc ? decrypt(enc) : geminiEnv();
}
function getProviderKey(id) {
  const enc = (getSettingsRaw().providerKeysEnc || {})[id];
  if (enc) return decrypt(enc);
  const { PROVIDERS } = require('./model-ids');
  const envKey = PROVIDERS[id]?.env ? process.env[PROVIDERS[id].env] || null : (id === 'custom' ? (process.env.DROPS_CUSTOM_API_KEY || '').trim() || null : null);
  if (envKey) return envKey;
  return null;
}
function isExistingDir(p) {
  if (!p || typeof p !== 'string') return false;
  try { return fs.existsSync(p) && fs.statSync(p).isDirectory(); } catch { return false; }
}
function hasUnreadableOsKey(field) {
  if (safeStorage) return false;
  const raw = getSettingsRaw();
  const encrypted = field === 'providerKeysEnc' ? Object.values(raw.providerKeysEnc || {}) : [raw[field]];
  return encrypted.some((value) => typeof value === 'string' && value.startsWith('enc:'));
}
function pruneMissingProjects() {
  withFileLockSync(settingsFile(), () => {
    const s = getSettingsRaw();
    const prevRecent = Array.isArray(s.recentProjects) ? s.recentProjects : [];
    const nextRecent = prevRecent.filter(isExistingDir);
    let nextLast = s.lastProject;
    if (nextLast && !isExistingDir(nextLast)) nextLast = nextRecent[0] || null;
    if (nextRecent.length !== prevRecent.length || nextLast !== s.lastProject) {
      s.recentProjects = nextRecent;
      s.lastProject = nextLast;
      writeSettingsFile(s);
    }
  });
}
function addRecentProject(p) {
  withFileLockSync(settingsFile(), () => {
    const s = getSettingsRaw();
    if (s.recentProjects[0] === p && s.lastProject === p) return; // nothing new to write
    s.recentProjects = [p, ...s.recentProjects.filter((x) => x !== p && isExistingDir(x))].slice(0, 8);
    s.lastProject = p;
    writeSettingsFile(s);
  });
}

function clearProjectHistory() {
  withFileLockSync(settingsFile(), () => {
    const cleared = { recentProjects: [], lastProject: null, shareOtherProjectNames: false };
    const settings = { ...getSettingsRaw(), ...cleared };
    const backup = `${settingsFile()}.bak`;
    const previous = readJson(backup, settings);
    writeJson(backup, { ...previous, ...cleared }, { privateFile: true });
    writeJson(settingsFile(), settings, { privateFile: true });
    settingsCache = null;
  });
}

function newSession(projectDir, opts = {}) {
  const s = getSettingsRaw();
  return {
    id: crypto.randomUUID(),
    title: DEFAULT_SESSION_TITLE,
    projectDir,
    created: Date.now(),
    updated: Date.now(),
    model: opts.model || s.defaultModel,
    effort: opts.effort || s.effort,
    mode: opts.mode || s.mode,
    messages: [],
    archive: [],
    compactions: [],
    turns: [],
    toolMeta: {},
    todos: [],
    changes: {},
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0, requestsStarted: 0 },
  };
}
const sessionFile = (id) => path.join(sessionsDir(), `${id.replace(/[^a-z0-9-]/gi, '')}.json`);
const indexFile = () => path.join(sessionsDir(), '_index.json');

// The sidebar's list of sessions comes from a small index instead of parsing every (possibly large)
// session file. Each entry remembers the file's size and time; a file changed by anything else is re-read.
const SESSION_TITLE_VERSION = 3; // 3: also `last`, the line shown under the title
/** The start of the last answer, as one plain line. */
function lastAnswerLine(messages) {
  for (let i = (messages || []).length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue;
    const text = m.content.map((b) => (b.type === 'text' ? b.text || '' : '')).join(' ').slice(0, 2000)
      .replace(/```[\s\S]*?(```|$)/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\[DROPs\]\s*/, '').replace(/[*_`#>|]+/g, '').replace(/\s+/g, ' ').trim();
    if (text) return require('./shell').redact(text).text.slice(0, 300);
  }
  return '';
}
function sessionSummary(d) {
  // The last turn stopped on an error (agent.js STOPPED_BY_ERROR), so the sidebar can say so.
  const last = (d.messages || [])[d.messages?.length - 1];
  const lastText = last && last.role === 'assistant' && Array.isArray(last.content) ? last.content.map((b) => b.text || '').join(' ') : '';
  return {
    id: d.id,
    title: resolveSessionTitle(d),
    titleVersion: SESSION_TITLE_VERSION,
    projectDir: d.projectDir,
    updated: d.updated,
    cost: d.usage?.cost || 0,
    turns: d.turns?.length || 0,
    hasHistory: Boolean(d.messages?.length || d.archive?.length),
    pinned: !!d.pinned,
    failed: lastText.startsWith('[DROPs] Stopped by an error:'),
    last: lastAnswerLine(d.messages),
  };
}
const fileStamp = (file) => { try { const st = fs.statSync(file); return `${st.mtimeMs}:${st.size}`; } catch { return null; } };
let indexCache = null; // { file, entries: { [name]: { stamp, summary } } }
function readIndex() {
  const file = indexFile();
  if (!indexCache || indexCache.file !== file) indexCache = { file, entries: readJson(file, {}).entries || {} };
  return indexCache;
}
let indexTimer = null;
let indexWrite = Promise.resolve();
function persistSessionIndex(index) {
  return withFileLockSync(index.file, () => {
    const folder = path.dirname(index.file);
    const saved = readJson(index.file, {}).entries || {};
    const entries = {};
    for (const name of fs.readdirSync(folder)) {
      if (name === path.basename(index.file) || !name.endsWith('.json')) continue;
      const sessionPath = path.join(folder, name);
      const stamp = fileStamp(sessionPath);
      if (!stamp) continue;
      const cached = index.entries[name];
      if (cached?.stamp === stamp) entries[name] = cached;
      else if (saved[name]?.stamp === stamp) entries[name] = saved[name];
      else {
        const data = readJson(sessionPath, null);
        if (data) entries[name] = { stamp, summary: sessionSummary(data) };
      }
    }
    writeJson(index.file, { entries });
    return entries;
  });
}
function flushIndex() {
  clearTimeout(indexTimer);
  indexTimer = null;
  if (!indexCache) return indexWrite;
  if (storage.enabled()) {
    indexWrite = storage.run('persistSessionIndex', indexCache).then(() => {}, () => {});
    return indexWrite;
  }
  try { indexCache.entries = persistSessionIndex(indexCache); } catch { /* rebuilt next time */ }
}
function writeIndexSoon() {
  clearTimeout(indexTimer);
  indexTimer = setTimeout(flushIndex, 300);
  indexTimer.unref?.();
}

// File checkpoints (the content of each file before and after a turn changed it) are kept in a shared,
// content-addressed folder: the session file holds only { $blob: hash }. A long session used to rewrite
// every checkpointed file's full text on each step. In memory the contents stay plain strings.
const blobsDir = () => path.join(sessionsDir(), 'blobs');
const blobFile = (hash) => path.join(blobsDir(), `${hash.replace(/[^a-f0-9]/g, '')}.txt`);
const BLOB_MIN = 256; // short contents stay inline
const MAX_BLOB_CACHE = 500;
const MAX_BLOB_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_CACHED_BLOB_LEN = 256 * 1024;
const blobHashes = new Map(); // content -> { hash, bytes } (bounded LRU)
let blobHashesBytes = 0;
function deleteCachedBlob(key) {
  const entry = blobHashes.get(key);
  if (!entry) return;
  blobHashes.delete(key);
  blobHashesBytes = Math.max(0, blobHashesBytes - (entry.bytes || 0));
}
// On Windows a new file in this folder gets the folder's owner-only access, so files inside need no icacls process of
// their own: that cost 60 ms and more for every edit and every save, and the window stood still meanwhile.
function ensurePrivateDirectory(folder) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(folder).isDirectory() || !restrictFilePermissions(folder, { isDir: true })) {
    throw new Error('Could not restrict access to the storage directory.');
  }
}

function putBlob(text) {
  const hit = blobHashes.get(text);
  const fKnown = hit ? blobFile(hit.hash) : null;
  if (hit && fKnown && fs.existsSync(fKnown)) {
    blobHashes.delete(text);
    blobHashes.set(text, hit);
    return hit.hash;
  }
  if (hit) deleteCachedBlob(text);
  const hash = crypto.createHash('sha256').update(text).digest('hex');
  const f = blobFile(hash);
  if (!fs.existsSync(f)) {
    ensurePrivateDirectory(blobsDir());
    writeAtomicFile(f, text, { privateFile: true, privateParent: process.platform === 'win32' });
  }
  if (text.length <= MAX_CACHED_BLOB_LEN) {
    blobHashes.set(text, { hash, bytes: text.length });
    blobHashesBytes += text.length;
    while (blobHashes.size > MAX_BLOB_CACHE || blobHashesBytes > MAX_BLOB_CACHE_BYTES) {
      const oldest = blobHashes.keys().next().value;
      if (oldest === undefined) break;
      deleteCachedBlob(oldest);
    }
  }
  return hash;
}
function getBlob(hash) { try { return fs.readFileSync(blobFile(hash), 'utf8'); } catch { return null; } }
const packFiles = (files) => {
  if (!files) return files;
  const out = {};
  for (const [k, v] of Object.entries(files)) out[k] = typeof v === 'string' && v.length >= BLOB_MIN ? { $blob: putBlob(v) } : v;
  return out;
};
const unpackFiles = (files) => {
  if (!files) return files;
  for (const [k, v] of Object.entries(files)) if (v && typeof v === 'object' && v.$blob) files[k] = getBlob(v.$blob);
  return files;
};
// Long tool output, base64 pictures and the window's copy of tool output go to the same blob store: a long
// session's file used to be megabytes of tool output, rewritten on every step. The model and the window
// still get plain strings: only the file on disk changes.
const BIG = 4096;
const blobRef = (s) => (typeof s === 'string' && s.length >= BIG ? { $blob: putBlob(s) } : s);
const isRef = (v) => v && typeof v === 'object' && typeof v.$blob === 'string';
const MISSING = '[This output is no longer stored.]';
const fromRef = (v) => (isRef(v) ? getBlob(v.$blob) ?? MISSING : v);
function packBlock(b) {
  if (!b || typeof b !== 'object') return b;
  if (b.type === 'tool_result' && typeof b.content === 'string' && b.content.length >= BIG) return { ...b, content: blobRef(b.content) };
  if (b.type === 'tool_result' && Array.isArray(b.content)) return { ...b, content: b.content.map(packBlock) };
  if (b.type === 'image' && b.source?.type === 'base64' && typeof b.source.data === 'string' && b.source.data.length >= BIG) return { ...b, source: { ...b.source, data: blobRef(b.source.data) } };
  return b;
}
function unpackBlock(b) {
  if (!b || typeof b !== 'object') return;
  if (b.type === 'tool_result') { if (isRef(b.content)) b.content = fromRef(b.content); else if (Array.isArray(b.content)) b.content.forEach(unpackBlock); }
  if (b.type === 'image' && isRef(b.source?.data)) b.source.data = fromRef(b.source.data);
}
const packMessages = (list) => (Array.isArray(list) ? list.map((m) => (Array.isArray(m?.content) ? { ...m, content: m.content.map(packBlock) } : m)) : list);
const unpackMessages = (list) => { for (const m of Array.isArray(list) ? list : []) if (Array.isArray(m?.content)) m.content.forEach(unpackBlock); };
function packMeta(meta) {
  if (!meta || typeof meta !== 'object') return meta;
  const out = {};
  for (const [id, m] of Object.entries(meta)) {
    out[id] = m && (m.screenshot || m.pictures || (typeof m.output === 'string' && m.output.length >= BIG)) ? {
      ...m, output: blobRef(m.output), ...(m.screenshot ? { screenshot: packBlock(m.screenshot) } : {}), ...(m.pictures ? { pictures: m.pictures.map(packBlock) } : {}),
    } : m;
  }
  return out;
}
function unpackMeta(meta) {
  for (const m of Object.values(meta || {})) {
    if (!m) continue;
    if (isRef(m.output)) m.output = fromRef(m.output);
    if (m.screenshot) unpackBlock(m.screenshot);
    m.pictures?.forEach(unpackBlock);
  }
}

const packSession = (data) => ({
  ...data,
  ...(data.inlineExchanges?.length ? { inlineExchanges: data.inlineExchanges.map((reply) => ({ ...reply, images: reply.images?.map(packBlock) })) } : {}),
  ...(data.turns?.length ? { turns: data.turns.map((t) => ({ ...t, files: packFiles(t.files), ...(t.after ? { after: packFiles(t.after) } : {}) })) } : {}),
  messages: packMessages(data.messages), archive: packMessages(data.archive), toolMeta: packMeta(data.toolMeta),
});
function unpackSession(d) {
  if (!d) return d;
  for (const reply of d.inlineExchanges || []) reply.images?.forEach(unpackBlock);
  for (const t of d.turns || []) { unpackFiles(t.files); unpackFiles(t.after); }
  unpackMessages(d.messages); unpackMessages(d.archive); unpackMeta(d.toolMeta);
  return d;
}
/** Deletes checkpoint blobs that no session refers to any more (run now and then, not on every delete). */
function gcBlobs() {
  let names = [];
  try { names = fs.readdirSync(blobsDir()); } catch { return 0; }
  const used = new Set();
  let files = [];
  try { files = fs.readdirSync(sessionsDir()).filter((f) => f.endsWith('.json') && f !== '_index.json'); } catch { return 0; }
  for (const f of files) {
    let raw;
    try { raw = fs.readFileSync(path.join(sessionsDir(), f), 'utf8'); } catch { return 0; } // unsure: delete nothing
    for (const m of raw.matchAll(/"\$blob":"([a-f0-9]{64})"/g)) used.add(m[1]);
  }
  let removed = 0;
  const deleted = new Set();
  const cutoff = Date.now() - 3600_000; // a blob written in the last hour may belong to a session not saved yet
  for (const n of names) {
    const hash = n.replace(/\.txt$/, '');
    if (used.has(hash) || !/^[a-f0-9]{64}\.txt$/.test(n)) continue;
    try { if (fs.statSync(path.join(blobsDir(), n)).mtimeMs < cutoff) { fs.rmSync(path.join(blobsDir(), n)); deleted.add(hash); removed++; } } catch { /* in use */ }
  }
  if (deleted.size) {
    for (const [k, v] of [...blobHashes.entries()]) if (deleted.has(v.hash)) deleteCachedBlob(k);
  }
  return removed;
}

const sessionWrites = new Map();
const activeSessionWrites = new Set();
const deletedSessions = new Set();

function indexSession(file, summary) {
  const idx = readIndex();
  idx.entries[path.basename(file)] = { stamp: fileStamp(file), summary };
  writeIndexSoon();
}

function stageSession(data, target) {
  ensurePrivateDirectory(sessionsDir());
  writeJson(target, packSession(data), { privateFile: true, inheritPrivateAcl: true });
  return sessionSummary(data);
}

function saveSession(data) {
  const file = sessionFile(data.id);
  if (deletedSessions.has(file)) return false;
  if (!storage.enabled()) {
    ensurePrivateDirectory(sessionsDir());
    withFileLockSync(file, () => writeJson(file, packSession(data), { privateFile: true, inheritPrivateAcl: true }));
    indexSession(file, sessionSummary(data));
    return;
  }
  let job = sessionWrites.get(file);
  if (job) { job.data = data; return job.task; }
  job = { data };
  sessionWrites.set(file, job);
  const write = async () => {
    try {
      while (job.data && sessionWrites.get(file) === job) {
        const snapshot = job.data;
        job.data = null;
        job.inFlight = snapshot;
        const staged = `${file}.${crypto.randomUUID()}.pending`;
        try {
          const summary = await storage.run('stageSession', snapshot, staged);
          const { acquireLock, releaseLock } = require('../bit/waker');
          const lock = file + '.lock';
          const deadline = Date.now() + 5000;
          while (sessionWrites.get(file) === job) {
            if (acquireLock(lock, { staleMs: 15000 }).acquired) {
              try {
                fs.renameSync(staged, file);
                indexSession(file, summary);
                break;
              } catch (error) {
                if (!['EACCES', 'EBUSY', 'EPERM'].includes(error.code) || Date.now() >= deadline) throw error;
              } finally {
                releaseLock(lock);
              }
            }
            if (Date.now() >= deadline) throw new Error('Timed out saving the session');
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        } finally {
          await fs.promises.rm(staged, { force: true }).catch(() => {});
        }
      }
      return true;
    } catch (error) {
      console.error('Could not save DROPs session:', error.message);
      return false;
    } finally {
      if (sessionWrites.get(file) === job) sessionWrites.delete(file);
    }
  };
  const task = job.task = write();
  activeSessionWrites.add(task);
  task.finally(() => activeSessionWrites.delete(task));
  return task;
}

async function flushSessionWrites() {
  while (activeSessionWrites.size) await Promise.all(activeSessionWrites);
  await indexWrite;
}

function loadSession(id) {
  const file = sessionFile(id);
  const pending = sessionWrites.get(file);
  const data = pending ? structuredClone(pending.data || pending.inFlight) : unpackSession(readJson(file, null));
  if (data) data.title = resolveSessionTitle(data);
  return data;
}
function deleteSession(id) {
  const file = sessionFile(id);
  sessionWrites.delete(file);
  withFileLockSync(file, () => fs.rmSync(file, { force: true }));
  deletedSessions.add(file);
  const idx = readIndex();
  if (idx.entries[path.basename(sessionFile(id))]) { delete idx.entries[path.basename(sessionFile(id))]; writeIndexSoon(); }
}
function clearSessionHistory() {
  const directory = sessionsDir();
  for (const file of sessionWrites.keys()) if (path.dirname(file) === directory) deletedSessions.add(file);
  if (fs.existsSync(directory)) {
    for (const name of fs.readdirSync(directory)) {
      if (name.endsWith('.json') && name !== '_index.json') deletedSessions.add(path.join(directory, name));
    }
  }
  sessionWrites.clear();
  clearTimeout(indexTimer);
  indexTimer = null;
  indexCache = null;
  blobHashes.clear();
  blobHashesBytes = 0;
  fs.rmSync(sessionsDir(), { recursive: true, force: true });
}
function listSessions() {
  pruneMissingProjects();
  let files = [];
  try { files = fs.readdirSync(sessionsDir()).filter((f) => f.endsWith('.json') && f !== '_index.json'); } catch { /* newly created session may still be writing */ }
  const idx = readIndex();
  let changed = false;
  const out = [];
  for (const f of files) {
    const stamp = fileStamp(path.join(sessionsDir(), f));
    let e = idx.entries[f];
    if (!e || e.stamp !== stamp || typeof e.summary?.hasHistory !== 'boolean' || e.summary.titleVersion !== SESSION_TITLE_VERSION) {
      const d = readJson(path.join(sessionsDir(), f), null);
      if (!d) { if (e?.summary) out.push(e.summary); continue; }
      e = idx.entries[f] = { stamp, summary: sessionSummary(d) };
      changed = true;
    }
    const projectExists = !e.summary?.projectDir || isExistingDir(e.summary.projectDir);
    out.push({ ...e.summary, projectExists });
  }
  const summaries = new Map(out.map((entry) => [entry.id, entry]));
  for (const [file, job] of sessionWrites) {
    if (path.dirname(file) !== sessionsDir()) continue;
    const data = job.data || job.inFlight;
    const summary = sessionSummary(data);
    summaries.set(summary.id, { ...summary, projectExists: !summary.projectDir || isExistingDir(summary.projectDir) });
  }
  for (const f of Object.keys(idx.entries)) if (!files.includes(f)) { delete idx.entries[f]; changed = true; }
  if (changed) writeIndexSoon();
  return [...summaries.values()].sort((a, b) => b.updated - a.updated);
}

/** Searches saved conversation and activity one session at a time without unpacking checkpoints. */
async function searchSessions(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  let files = [];
  try { files = (await fs.promises.readdir(sessionsDir())).filter((f) => f.endsWith('.json') && f !== '_index.json'); } catch { /* a queued first save may not have reached disk */ }
  const pending = new Map([...sessionWrites].filter(([file]) => path.dirname(file) === sessionsDir())
    .map(([file, job]) => [path.basename(file), job.data || job.inFlight]));
  const hits = [];
  const blockText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b?.type === 'text' && b.text ? b.text : '')).filter(Boolean).join(' ') : '');
  const redact = require('./shell').redact;
  const match = (value, sensitive = false) => {
    if (typeof value !== 'string' || !value.toLowerCase().includes(q)) return '';
    const t = sensitive ? redact(value).text : value;
    const idx = t.toLowerCase().indexOf(q);
    if (idx < 0) return '';
    const start = Math.max(0, idx - 30);
    const end = Math.min(t.length, idx + q.length + 50);
    return (start > 0 ? '…' : '') + t.slice(start, end).replace(/\s+/g, ' ').trim() + (end < t.length ? '…' : '');
  };
  function* activityText(data) {
    for (const step of Object.values(data.toolMeta || {})) {
      yield step?.name;
      yield step?.summary;
      yield step?.output?.slice?.(0, 20_000);
    }
    for (const turn of data.turns || []) for (const step of turn.steps || []) {
      yield step?.name;
      yield step?.summary;
    }
    for (const check of data.verificationChecks || []) {
      yield check?.display;
      yield check?.failure;
    }
  }
  for (const f of new Set([...files, ...pending.keys()])) {
    let d = pending.get(f);
    if (!d) {
      try { d = JSON.parse(await fs.promises.readFile(path.join(sessionsDir(), f), 'utf8')); } catch { continue; }
    }
    if (!d?.id) continue;
    const titleHit = String(resolveSessionTitle(d) || '').toLowerCase().includes(q);
    let snippet = '';
    for (const m of [...(d.messages || []), ...(d.archive || [])]) {
      snippet = match(blockText(m?.content));
      if (snippet) break;
    }
    if (!snippet && !titleHit) for (const value of activityText(d)) {
      snippet = match(value, true);
      if (snippet) break;
    }
    if (titleHit || snippet) hits.push({ id: d.id, updated: d.updated || 0, snippet });
  }
  return hits.sort((a, b) => b.updated - a.updated).slice(0, 50).map(({ id, snippet }) => ({ id, snippet }));
}

function getModelStats() {
  const f = modelStatsFile();
  return fs.existsSync(f) ? readJsonWithBackup(f, {}) : {};
}

/**
 * Records a completed task outcome into model-stats.json for historical model routing.
 * Updates both the global model key and an optional `<model>::<category>` key.
 */
function recordModelOutcome({ model = '', category = '', passed = false, cost = 0, seconds = 0 } = {}) {
  if (!model || model === 'auto' || model === 'fake') return;
  try {
    const f = modelStatsFile();
    withFileLockSync(f, () => {
      const stats = fs.existsSync(f) ? readJsonWithBackup(f, {}) : {};
      const bump = (key) => {
        const cur = stats[key] || { total: 0, passed: 0, totalCost: 0, totalSeconds: 0, updatedAt: 0 };
        cur.total = (cur.total || 0) + 1;
        if (passed) cur.passed = (cur.passed || 0) + 1;
        cur.totalCost = Math.round(((cur.totalCost || 0) + (Number(cost) || 0)) * 1e6) / 1e6;
        cur.totalSeconds = Math.round((cur.totalSeconds || 0) + (Number(seconds) || 0));
        cur.updatedAt = Date.now();
        stats[key] = cur;
      };
      bump(model);
      if (category) bump(`${model}::${category}`);
      writeJson(f, stats, { backup: true });
    });
  } catch { /* best-effort stats persistence */ }
}

module.exports = { lastAnswerLine, init, keepSpares, getDataDir: dir, setSettingsAsync, getMcpOAuth, setMcpOAuth, getBrowserLogins, setBrowserLogins, getPhones, setPhones, gcBlobs, getSettings, setSettings, getApiKey, getGeminiKey, getProviderKey, hasUnreadableOsKey, addRecentProject, pruneMissingProjects, clearProjectHistory, newSession, saveSession, stageSession, flushSessionWrites, loadSession, deleteSession, clearSessionHistory, listSessions, persistSessionIndex, searchSessions, getModelStats, recordModelOutcome, writeJson, readJsonWithBackup, withFileLockSync, restrictFilePermissions, localEncKey, flushIndex, _blobCacheStats: () => ({ count: blobHashes.size, bytes: blobHashesBytes }), _decryptedCacheSize: () => decrypted.size };
