/* global document, Element */
// Plays a list of steps on the page of a running app and reads its real state in numbers (a position, a score, a
// row count) before, during and after each step. A picture shows that something is drawn; only the numbers show
// that it moves, stops, counts and starts again. The same list can be played again after a fix.
const wait = require('node:timers/promises').setTimeout;

const MAX_STEPS = 40, MAX_READS = 8, SAMPLES = 5, MAX_MS = 90_000;
const HELP = 'Steps: "click <target>" or "click 120,80" (a point on the page), "press <key>", "hold <key> <seconds>", "fill <target> = <text>", "select <target> = <choice>", "check <target>", "wait <seconds>", "run <JavaScript>" (once, in the page: set a state, fill localStorage), "reload", "open /page" (of this app).';
const cut = (v, n) => { const s = String(v).replace(/\s+/g, ' '); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

// A statement written without "run": `game.lives = 1`, `localStorage.setItem(...)`.
const SCRIPT = /^[\w$]+(?:\.[\w$]+|\[[^\]]*\])*\s*(?:\(|[-+*/]?=(?!=)|\+\+|--)/;

// The name of a key with nothing else, perhaps with the seconds it is held: "W", "ArrowUp", "Shift+W 2".
const KEY = /^((?:(?:Control|Ctrl|Shift|Alt|Meta)\+)*(?:[A-Za-z0-9]|Arrow(?:Up|Down|Left|Right)|Space|Enter|Escape|Tab|Backspace|Delete|Shift|Control|Alt|F\d{1,2}|(?:Key[A-Z]|Digit\d)))(?:\s+(\d*\.?\d+)\s*s?)?$/;

/** One step in words as an action, or an error that says how steps are written. */
function parseStep(step) {
  const text = String(step ?? '').trim(), [, verb = '', rest = ''] = text.match(/^(\w+):?\s*([\s\S]*)$/) || [];
  const seconds = (s, most) => Math.max(0.05, Math.min(Number(s), most)) * 1000;
  let m;
  switch (verb.toLowerCase()) {
    case 'click':
      if ((m = rest.match(/^(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)$/))) return { text, kind: 'point', x: Number(m[1]), y: Number(m[2]) };
      if (rest) return { text, kind: 'click', target: rest };
      break;
    case 'press': if (rest) return { text, kind: 'press', key: rest }; break;
    case 'hold': if ((m = rest.match(/^(.+?)\s+(\d*\.?\d+)\s*s?$/))) return { text, kind: 'hold', key: m[1], ms: seconds(m[2], 10) }; break;
    case 'fill': if ((m = rest.match(/^(.+?)\s+=\s?([\s\S]*)$/))) return { text, kind: 'fill', target: m[1], value: m[2] };
      if ((m = rest.match(/^([#.[]\S+)\s+(["']?)([\s\S]*)\2$/))) return { text, kind: 'fill', target: m[1], value: m[3] }; // "fill #code TEN"
      if ((m = rest.match(/^([^=[\]"'#]+)=([^=]*)$/))) return { text, kind: 'fill', target: m[1].trim(), value: m[2] }; // "fill:Name=Ana"
      break;
    case 'select': case 'choose': if ((m = rest.match(/^(.+?)\s+=\s?([\s\S]*)$/))) return { text, kind: 'select', target: m[1], value: m[2] }; break;
    case 'check': case 'tick': if (rest) return { text, kind: 'check', target: rest }; break;
    // Nobody waits 500 seconds for a page: a number that high was meant in milliseconds.
    case 'wait': if ((m = rest.match(/^(\d*\.?\d+)\s*(ms|s)?$/))) return { text, kind: 'wait', ms: seconds(m[2] === 'ms' || (!m[2] && Number(m[1]) >= 50) ? Number(m[1]) / 1000 : m[1], 15) }; break;
    case 'reload': if (!rest) return { text, kind: 'reload' }; break;
    case 'open': case 'goto': if (/^(?:https?:\/\/|\/)\S*$/i.test(rest)) return { text, kind: 'open', url: rest }; break;
    case 'run': case 'eval': if (rest) return { text, kind: 'run', code: rest }; break;
    // Asked for as a step, it is read like the others: after every step. "read #count" means the text of that element.
    case 'read': case 'return': if (!rest && verb.toLowerCase() === 'read') return { text, kind: 'read', code: 'document.body.innerText' };
      if (rest) return { text, kind: 'read', code: /^#[\w-]+$/.test(rest) ? `document.querySelector('${rest}').textContent` : rest }; break;
  }
  if ((m = text.match(KEY))) return m[2] ? { text, kind: 'hold', key: m[1], ms: seconds(m[2], 10) } : { text, kind: 'press', key: m[1] };
  if (SCRIPT.test(text)) return { text, kind: 'run', code: text };
  if (/^[A-Za-z_$][\w$]*(?:\.[\w$]+|\[\d+\])+$/.test(text)) return { text, kind: 'read', code: text };
  throw new Error(`"${cut(text, 80)}" is not a step. ${HELP}`);
}

/** Whether these steps do something in the app. Reading, waiting and loading it again prove nothing about how it works. */
const acts = (steps) => (Array.isArray(steps) ? steps : [steps]).some((s) => { try { return !!s && !['read', 'wait', 'reload', 'open'].includes(parseStep(s).kind); } catch { return false; } });

// "#total" or ".row .name" given as a value to read means the text of that element.
const SELECTOR = /^[#.][A-Za-z][\w-]*(?:[ >.#:]+[\w-]+(?:\([^)]*\))?)*$/;

/** Runs in the page. Indirect eval also sees the top-level let and const of its classic scripts. */
function readAll(list) {
  // What the user typed into a password field is theirs, as in every other view of the page.
  const secrets = [...document.querySelectorAll('input[type="password"]')].map((e) => /** @type {any} */ (e).value).filter(Boolean);
  const hide = (r) => (r.v && secrets.some((x) => r.v.includes(x)) ? { v: '(password, hidden)' } : r);
  return list.map((code) => {
    try {
      const v = (0, eval)(code);
      if (typeof v === 'number') return { v: String(Math.round(v * 100) / 100) };
      return hide({ v: v === undefined ? 'undefined' : typeof v === 'string' ? v : v instanceof Element ? `<${v.tagName.toLowerCase()}>` : typeof v === 'function' ? 'function' : JSON.stringify(v) });
    } catch (e) { return { error: `${e.name}: ${e.message}` }; }
  });
}

/** What a value did over the whole run, in words: a small model overlooks a column that never changes. */
function summary(name, values) {
  const good = values.filter((v) => v !== null);
  if (!good.length) return null;
  if (good.every((v) => v === good[0])) return `${name}: stayed ${good[0]} the whole time`;
  const nums = good.map(Number);
  return nums.every(Number.isFinite) ? `${name}: from ${good[0]} to ${good.at(-1)}, lowest ${Math.min(...nums)}, highest ${Math.max(...nums)}` : `${name}: from ${cut(good[0], 40)} to ${cut(good.at(-1), 40)}`;
}

/**
 * Plays the steps. `locate(page, target, purpose)` finds an element the way the other browser actions do.
 * Returns { text, failed }: the table of values, and the step that could not be done.
 */
async function play(page, { steps, read, locate, signal }) {
  const todo = (Array.isArray(steps) ? steps : [steps]).filter((s) => s !== undefined && s !== '');
  if (todo.length > MAX_STEPS) throw new Error(`play takes at most ${MAX_STEPS} steps in one call.`);
  const parsed = todo.map(parseStep), list = parsed.filter((s) => s.kind !== 'read');
  const reads = [...new Set([...(Array.isArray(read) ? read : read ? [read] : []).map((r) => (SELECTOR.test(r) ? `document.querySelector(${JSON.stringify(String(r))}).textContent` : String(r))), ...parsed.filter((s) => s.kind === 'read').map((s) => s.code)])].slice(0, MAX_READS);
  // It would be set again at every reading, and the numbers would show the reading instead of the app.
  const writes = reads.find((r) => /(?:^|[(;,])\s*[\w$.[\]]+\s*[-+*/]?=(?![=>])/.test(r) || /\.(?:setItem|removeItem|click)\(/.test(r));
  if (writes) throw new Error(`"${cut(writes, 80)}" changes the page, and read is done many times. Put it into steps as "run ${cut(writes, 60)}" and let read only look.`);
  const from = Date.now(), rows = [], errors = new Map(), gave = [];
  const sample = async (label) => {
    const at = (Date.now() - from) / 1000, got = reads.length ? await page.evaluate(readAll, reads) : [];
    got.forEach((g, i) => { if (g.error) errors.set(reads[i], g.error); });
    rows.push({ label, at, values: got.map((g) => (g.error ? null : g.v)) });
  };
  /** Lets time pass and reads on the way, so a movement shows as a row of numbers. */
  const during = async (label, ms) => {
    const start = Date.now();
    for (let i = 1; i <= SAMPLES; i++) {
      const left = start + (ms * i) / SAMPLES - Date.now();
      if (left > 0) await wait(left, undefined, { signal });
      signal?.throwIfAborted();
      if (i < SAMPLES && reads.length && ms >= 250) await sample(`${label} …`);
    }
  };
  await sample('(start)');
  let failed = null, done = 0;
  for (const s of list) {
    signal?.throwIfAborted();
    if (Date.now() - from > MAX_MS) { failed = `Stopped before "${cut(s.text, 60)}": the steps took longer than ${MAX_MS / 1000} seconds.`; break; }
    const label = cut(s.text, 40);
    try {
      if (s.kind === 'point') await page.mouse.click(s.x, s.y);
      else if (s.kind === 'click') await (await locate(page, s.target, 'click')).click({ timeout: 5000 });
      else if (s.kind === 'fill') await (await locate(page, s.target, 'fill')).fill(s.value, { timeout: 5000 });
      else if (s.kind === 'select') await (await locate(page, s.target, 'fill')).selectOption(s.value, { timeout: 5000 });
      else if (s.kind === 'check') await (await locate(page, s.target, 'fill')).check({ timeout: 5000 });
      else if (s.kind === 'press') await page.keyboard.press(s.key, { delay: 40 }); // a game that reads keys once per frame misses a shorter one
      else if (s.kind === 'reload') await page.reload({ waitUntil: 'domcontentloaded', timeout: 15_000 });
      else if (s.kind === 'open') {
        // Only another page of the same app: everything else goes through the browser action open and its checks.
        const to = new URL(s.url, page.url()), local = (h) => /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(h), here = new URL(page.url());
        if (to.origin !== here.origin && !(local(to.hostname) && local(here.hostname) && to.port === here.port && to.protocol === here.protocol)) throw new Error('a step opens only pages of the same app. Use action "open" for another address');
        await page.goto(to.href, { waitUntil: 'domcontentloaded', timeout: 15_000 });
      }
      else if (s.kind === 'run') {
        const back = await page.evaluate(readAll, [s.code]).catch((e) => { if (!/context was destroyed|navigation/i.test(e.message)) throw e; });
        if (back?.[0]?.error) throw new Error(back[0].error);
        if (back?.[0] && !['undefined', 'function'].includes(back[0].v)) gave.push(`"${cut(s.text, 60)}" gave: ${cut(back[0].v, 1500)}`);
        await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }); // the script may have opened the page again
      } else if (s.kind === 'hold') {
        await page.keyboard.down(s.key);
        try { await during(label, s.ms); } finally { await page.keyboard.up(s.key).catch(() => {}); }
      } else await during(label, s.ms);
      if (s.kind !== 'wait') await wait(s.kind === 'hold' ? 30 : 120, undefined, { signal }); // the app answers in its next frames
      await sample(label);
      done++;
    } catch (e) {
      if (signal?.aborted) throw e;
      failed = `The step "${cut(s.text, 60)}" could not be done: ${cut(String(e.message || e).split('\n')[0], 200)}. The steps after it did not run.`;
      break;
    }
  }
  // Three runs with a finished app ended here (30 December 2026): asked to read values without steps, it answered with an
  // error, and after the third one the loop guard ended the task. Reading alone is a fair question.
  const out = [list.length ? `Played ${done} of ${list.length} steps in ${((Date.now() - from) / 1000).toFixed(1)} s.`
    : `Nothing was played: there was no step, so the page was only read once, as it is now. To use the app, give steps. ${HELP}`];
  if (failed) out.push(failed);
  out.push(...gave);
  if (reads.length) {
    out.push('', ['step', 'seconds', ...reads.map((r) => cut(r, 60))].join(' | '), ...rows.map((r) => [r.label, r.at.toFixed(2), ...r.values.map((v) => (v === null ? '(not readable)' : cut(v, 80)))].join(' | ')), '');
    out.push(...reads.map((r, i) => summary(cut(r, 60), rows.map((x) => x.values[i]))).filter(Boolean));
    for (const [r, e] of errors) out.push(`"${cut(r, 60)}" could not be read at every point (${cut(e, 120)}). Variables inside a module or a function are not reachable from the page: read what the page shows instead, such as document.querySelector('#score').textContent or an element's getBoundingClientRect().left.`);
  } else out.push('No values were read. Give read a list of expressions, such as ["player.x", "document.querySelector(\'#score\').textContent"], to see in numbers what the steps did.');
  return { text: out.join('\n'), failed };
}

module.exports = { acts, play, parseStep };
