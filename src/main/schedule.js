// @ts-check
// Scheduled tasks: a prompt that runs by itself in a new session (or in the chat `sessionId`), once or on a repeat.
//   { id, name, prompt, projectDir, model, effort, mode, repeat, time: "09:00", weekday: 1, at, enabled, nextRun, lastRun }
// repeat: once (at a date and time) | minutes (every `every` minutes) | hourly (at minute MM of `time`) | daily | weekdays (Mon–Fri) | weekly (on `weekday`, 0 = Sunday).
// A run missed while DROPs was closed happens once when it opens again, not once per missed time.
const crypto = require('crypto');

const REPEATS = ['once', 'minutes', 'hourly', 'daily', 'weekdays', 'weekly'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parseTime(t) {
  const m = String(t || '09:00').match(/^(\d{1,2}):(\d{2})$/);
  const h = m ? Math.min(23, +m[1]) : 9, min = m ? Math.min(59, +m[2]) : 0;
  return [h, min];
}

/** Minutes between two runs. Less than ten would start the next one before a slow model is done. */
const everyOf = (s) => Math.min(720, Math.max(10, Math.round(Number(s.every)) || 30));

/** The next time strictly after `from` (ms), or null for a finished one-off. */
function nextRun(s, from = Date.now()) {
  const [h, min] = parseTime(s.time);
  if (s.repeat === 'once') { const at = +s.at || 0; return at > from ? at : null; }
  if (s.repeat === 'minutes') return from + everyOf(s) * 60_000;
  const d = new Date(from);
  if (s.repeat === 'hourly') {
    const c = new Date(d); c.setMinutes(min, 0, 0);
    if (c.getTime() <= from) c.setHours(c.getHours() + 1);
    return c.getTime();
  }
  for (let i = 0; i < 9; i++) {
    const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, h, min, 0, 0);
    if (c.getTime() <= from) continue;
    const wd = c.getDay();
    if (s.repeat === 'weekdays' && (wd === 0 || wd === 6)) continue;
    if (s.repeat === 'weekly' && wd !== (Number.isInteger(+s.weekday) ? +s.weekday : 1)) continue;
    return c.getTime();
  }
  return null;
}

function describe(s) {
  const t = String(s.time || '09:00');
  if (s.repeat === 'once') return s.at ? `once, ${new Date(+s.at).toLocaleString()}` : 'once';
  if (s.repeat === 'minutes') return `every ${everyOf(s)} minutes`;
  if (s.repeat === 'hourly') return `every hour at :${t.split(':')[1] || '00'}`;
  if (s.repeat === 'weekdays') return `weekdays at ${t}`;
  if (s.repeat === 'weekly') return `every ${DAYS[+s.weekday || 0]} at ${t}`;
  return `every day at ${t}`;
}

/** Checks and fills in a schedule from the UI or the agent. Throws a readable error. */
function normalize(input, defaults = {}, { allowDue = false } = {}) {
  const s = { ...defaults, ...input };
  s.name = String(s.name || '').trim().slice(0, 80);
  s.prompt = String(s.prompt || '').trim().slice(0, 20000);
  if (!s.prompt) throw new Error('A scheduled task needs a prompt: what DROPs should do.');
  if (!s.name) s.name = s.prompt.replace(/\s+/g, ' ').slice(0, 50);
  if (!s.projectDir) throw new Error('A scheduled task needs a project folder.');
  const pathMod = require('path');
  const osMod = require('os');
  const resolvedProj = pathMod.resolve(String(s.projectDir));
  if (!require('fs').existsSync(resolvedProj) || !require('fs').statSync(resolvedProj).isDirectory()) {
    throw new Error('Scheduled task project folder does not exist.');
  }
  const normProj = process.platform === 'win32' ? resolvedProj.toLowerCase() : resolvedProj;
  const normHome = process.platform === 'win32' ? pathMod.resolve(osMod.homedir()).toLowerCase() : pathMod.resolve(osMod.homedir());
  const normRoot = process.platform === 'win32' ? pathMod.parse(resolvedProj).root.toLowerCase() : pathMod.parse(resolvedProj).root;
  if (normProj === normRoot || normProj === normHome) {
    throw new Error('Scheduled task project folder cannot be the filesystem root or home directory.');
  }
  s.projectDir = resolvedProj;
  s.repeat = REPEATS.includes(s.repeat) ? s.repeat : 'daily';
  if (!/^\d{1,2}:\d{2}$/.test(String(s.time || ''))) s.time = '09:00';
  if (s.repeat === 'once') {
    const at = typeof s.at === 'string' ? Date.parse(s.at) : +s.at;
    if (!Number.isFinite(at)) throw new Error('A one-time task needs a date and time.');
    s.at = at;
  }
  if (s.repeat === 'minutes') s.every = everyOf(s); else delete s.every;
  if (s.repeat === 'weekly') s.weekday = Number.isInteger(+s.weekday) ? ((+s.weekday % 7) + 7) % 7 : 1;
  s.id = s.id || crypto.randomBytes(6).toString('hex');
  s.enabled = s.enabled !== false;
  delete s.chat;
  if (typeof s.sessionId !== 'string' || !/^[\w-]{1,80}$/.test(s.sessionId)) delete s.sessionId;
  s.mode = ['plan', 'sandbox', 'auto-review', 'spec', 'ask', 'auto-edit'].includes(s.mode) ? s.mode : 'ask';
  s.nextRun = nextRun(s);
  if (s.repeat === 'once' && !s.nextRun && !allowDue) throw new Error('That time has already passed.');
  return s;
}

/**
 * Runs due schedules. deps: list() → schedules, save(list), run(schedule) → Promise (starts it),
 * now() for tests. Checks every `every` ms.
 */
class Scheduler {
  constructor(deps, every = 30_000) { this.deps = deps; this.every = every; this.timer = null; this.busy = false; }
  start() { this.stop(); this.tick(); this.timer = setInterval(() => this.tick(), this.every); this.timer.unref?.(); }
  stop() { clearInterval(this.timer); this.timer = null; }
  async tick() {
    if (this.busy) return; this.busy = true;
    try {
      const now = (this.deps.now || Date.now)();
      const list = (this.deps.list() || []).map(({ id, nextRun }) => ({ id, nextRun }));
      /** @type {Map<string, { prevNextRun: number, lastRun: number, nextRun: number | null, lastError: string | null }>} */
      const updates = new Map();
      for (const candidate of list) {
        const current = this.deps.list()?.find((item) => item.id === candidate.id);
        if (!current || current.nextRun !== candidate.nextRun) continue;
        const s = { ...current };
        if (s.enabled === false || !s.nextRun || s.nextRun > now) continue;
        const prevNext = s.nextRun;
        const nextAt = nextRun(s, now + 1000);
        s.lastRun = now; s.nextRun = nextAt;
        if (!nextAt) s.enabled = false;
        let runTimer;
        const ac = new AbortController();
        try {
          await Promise.race([
            this.deps.run(s, { signal: ac.signal }),
            new Promise((_, rej) => {
              runTimer = setTimeout(() => {
                const err = new Error('Scheduled run timed out (15m).');
                ac.abort(err);
                rej(err);
              }, 15 * 60_000);
              runTimer.unref?.();
            }),
          ]);
          s.lastError = null;
        } catch (e) { s.lastError = String(e.message || e).slice(0, 200); }
        finally { clearTimeout(runTimer); }
        updates.set(s.id, { prevNextRun: prevNext, lastRun: now, nextRun: nextAt, lastError: s.lastError ?? null });
      }
      if (updates.size) {
        // Re-read the live list before saving so concurrent edits, additions, or deletions made while
        // `deps.run(s)` awaited are never clobbered.
        const fresh = this.deps.list() || [];
        for (const item of fresh) {
          const u = updates.get(item.id);
          if (!u) continue;
          item.lastRun = u.lastRun;
          if (item.nextRun === u.prevNextRun) {
            item.nextRun = u.nextRun;
            if (!u.nextRun) item.enabled = false;
          }
          item.lastError = u.lastError;
        }
        this.deps.save(fresh);
      }
    } finally { this.busy = false; }
  }
}

module.exports = { REPEATS, nextRun, describe, normalize, Scheduler };
