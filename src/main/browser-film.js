/* global window, document, location, Image */
'use strict';
// Watching a film that plays on a page (YouTube or any <video>): the spoken words with their times, and pictures from the whole
// length on sheets. A model that only got the title said "I can't watch videos" although the page held all of it.

const SHEET = 12, WORDS = 24_000, LONG = 15;
const clock = (t) => { const s = Math.max(0, Math.floor(t)), h = Math.floor(s / 3600); return `${h ? `${h}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}` : Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const secondsOf = (text) => text.split(':').reduce((n, part) => n * 60 + Number(part), 0);
/** "12:30" or "12:30-13:10": a part of the film instead of all of it. Anything else names an element of the page. */
function partOf(target) {
  const m = /^\s*(\d{1,2}(?::\d{2}){1,2})(?:\s*(?:-|–|to)\s*(\d{1,2}(?::\d{2}){1,2}))?\s*$/.exec(String(target || '')); if (!m) return null;
  const from = secondsOf(m[1]), to = m[2] ? secondsOf(m[2]) : from + 10; return to > from ? { from, to } : null;
}

/** The film of this page: its length and what the page tells about it; null for a page without one. */
async function find(page) {
  const look = () => page.evaluate(() => {
    const v = [...document.querySelectorAll('video')].filter((x) => x.getClientRects().length).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
    const r = /** @type {any} */ (window).ytInitialPlayerResponse, d = r?.videoDetails, mine = d?.videoId && location.href.includes(d.videoId);
    if (!v && !mine) return null;
    return { seconds: Number(mine ? d.lengthSeconds : v.duration) || 0, title: String(mine ? d.title : document.title).slice(0, 200), by: mine ? String(d.author || '').slice(0, 100) : '', about: mine ? String(d.shortDescription || '').slice(0, 800) : '',
      strips: mine ? String(r.storyboards?.playerStoryboardSpecRenderer?.spec || '') : '', captions: mine ? !!r.captions?.playerCaptionsTracklistRenderer?.captionTracks?.length : false, youtube: !!mine, loops: !!v?.loop };
  }).catch(() => null);
  let film = await look();
  for (let i = 0; film && !film.seconds && i < 10; i++) { await page.waitForTimeout(300); film = await look(); }
  return film;
}

/** The words: from the transcript the page offers, or from the subtitles of the video element. [[seconds, text]] */
async function words(page, film) {
  if (film.youtube && !film.captions) return [];
  if (film.youtube) {
    await page.evaluate(() => /** @type {any} */ (document.querySelector('#description-inline-expander #expand, tp-yt-paper-button#expand'))?.click()).catch(() => {});
    const opened = await page.waitForFunction(() => {
      const row = 'ytd-transcript-segment-renderer, transcript-segment-view-model'; if (document.querySelector(row)) return true;
      const b = /** @type {any} */ (document.querySelector('ytd-video-description-transcript-section-renderer button')); if (b && !b.dataset.drops) { b.dataset.drops = '1'; b.click(); } return false;
    }, null, { timeout: 12_000, polling: 400 }).then(() => true, () => false);
    if (!opened) return [];
    return page.evaluate(() => [...document.querySelectorAll('ytd-transcript-segment-renderer, transcript-segment-view-model')].map((row) => {
      const t = /** @type {any} */ (row).innerText.replace(/\s+/g, ' ').trim(), m = /^((?:\d+:)?\d+:\d\d)\s*(?:(?:\d+ (?:hours?|minutes?|seconds?),? ?)+)?(.*)$/.exec(t);
      return m ? [m[1].split(':').reduce((n, x) => n * 60 + Number(x), 0), m[2]] : null;
    }).filter(Boolean)).catch(() => []);
  }
  return page.evaluate(async () => {
    const v = [...document.querySelectorAll('video')].find((x) => x.textTracks.length); if (!v) return [];
    const t = [...v.textTracks].find((x) => /subtitles|captions/.test(x.kind)); if (!t) return []; t.mode = 'hidden';
    for (let i = 0; i < 20 && !t.cues?.length; i++) await new Promise((r) => setTimeout(r, 100));
    return [...(t.cues || [])].map((c) => [c.startTime, String(/** @type {any} */ (c).text).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ')]);
  }).catch(() => []);
}

/** Small pictures of the whole film that YouTube keeps for its own timeline: quick, and no advert is in them. */
async function strips(page, film, times) {
  const [base, ...levels] = film.strips.split('|'); if (!/^https:\/\/i\d?\.ytimg\.com\//.test(base) || !levels.length) return [];
  const at = levels.length - 1, [w, h, count, cols, rows, , name, sig] = levels[at].split('#'), [W, H, N, C, R] = [w, h, count, cols, rows].map(Number), sheets = new Map();
  const all = times.map((t) => Math.min(N - 1, Math.floor((t / film.seconds) * N)));
  await Promise.all([...new Set(all.map((n) => Math.floor(n / (C * R))))].map(async (m) => {
    const r = await page.request.get(`${base.replace('$L', String(at)).replace('$N', name.replace('$M', String(m)))}&sigh=${sig}`, { timeout: 15_000 }).catch(() => null);
    if (r?.ok()) sheets.set(m, `data:image/webp;base64,${(await r.body()).toString('base64')}`);
  }));
  return all.map((n, i) => { const url = sheets.get(Math.floor(n / (C * R))), k = n % (C * R); return url ? { t: times[i], url, x: (k % C) * W, y: Math.floor(k / C) * H, w: W, h: H } : null; }).filter(Boolean);
}

/** Large pictures: goes to each moment in the player and photographs it. */
async function moments(page, times, signal) {
  const out = [], box = await page.evaluateHandle(() => [...document.querySelectorAll('video')].filter((x) => x.getClientRects().length).sort((a, b) => b.clientWidth - a.clientWidth)[0]), el = box.asElement(); if (!el) return [];
  for (const t of times) {
    signal?.throwIfAborted();
    const ready = await el.evaluate(async (/** @type {any} */ v, at) => {
      v.muted = true; v.pause(); v.currentTime = at; const from = Date.now();
      while ((v.seeking || v.readyState < 2) && Date.now() - from < 12_000) await new Promise((r) => setTimeout(r, 60));
      await new Promise((r) => setTimeout(r, 120)); return v.readyState >= 2 && v.videoWidth > 0 && !document.querySelector('.ad-showing');
    }, t).catch(() => false);
    if (ready) { const shot = await el.screenshot({ type: 'jpeg', quality: 85, timeout: 15_000 }).catch(() => null); if (shot) out.push({ t, url: `data:image/jpeg;base64,${shot.toString('base64')}` }); }
    else if (!out.length && t !== times[0]) break;
  }
  return out;
}

/** Runs in an empty page: the pictures in rows, each with its time. */
async function paste(shots) {
  const cols = shots.length < 5 ? 2 : shots.length < 10 ? 3 : 4, wide = Math.round(1536 / cols), images = await Promise.all(shots.map(async (s) => { const i = new Image(); i.src = s.url; await i.decode(); return i; }));
  const high = Math.round(wide * (shots[0].h || images[0].naturalHeight) / (shots[0].w || images[0].naturalWidth)), c = document.createElement('canvas'); c.width = cols * wide; c.height = Math.ceil(shots.length / cols) * high;
  const g = c.getContext('2d'); g.font = 'bold 18px sans-serif'; g.textBaseline = 'top';
  shots.forEach((s, i) => {
    const x = (i % cols) * wide, y = Math.floor(i / cols) * high; g.drawImage(images[i], s.x || 0, s.y || 0, s.w || images[i].naturalWidth, s.h || images[i].naturalHeight, x, y, wide, high);
    g.fillStyle = '#000'; g.fillRect(x, y, g.measureText(s.name).width + 14, 26); g.fillStyle = '#fff'; g.fillText(s.name, x + 7, y + 4);
  });
  return c.toDataURL('image/jpeg', 0.85).split(',')[1];
}

/** Words in lines of about half a minute, so that they cost few tokens and still tell when something was said. */
function lines(said, from = 0, to = Infinity, most = WORDS) {
  const out = []; let used = 0, until = null;
  for (const [t, text] of said) {
    if (t < from - 5 || t > to || !text) continue;
    if (used > most) { until = t; break; }
    const last = out.at(-1); if (last && t - last[0] < 30) last[1] += ` ${text}`; else out.push([t, text]); used += text.length + 1;
  }
  return { text: out.map(([t, x]) => `${clock(t)} ${x}`).join('\n'), until };
}

/** Watches the film of a page, or the part { from, to } of it. Returns { text, images } or null when there is no longer film here. */
async function watchFilm({ browser, page, part, signal }) {
  const film = await find(page); if (!film || (!part && (film.seconds < LONG || film.loops))) return null;
  if (part && part.from >= film.seconds) throw new Error(`The film is ${clock(film.seconds)} long: ${clock(part.from)} is behind its end.`);
  const from = part?.from || 0, to = Math.min(part?.to || film.seconds, film.seconds), n = part ? 6 : film.seconds > 240 ? SHEET * 2 : SHEET;
  const times = Array.from({ length: n }, (_, i) => from + ((i + 0.5) * (to - from)) / n);
  const said = await words(page, film); let shots = part ? await moments(page, times, signal) : await strips(page, film, times);
  if (!shots.length) shots = part ? await strips(page, film, times) : await moments(page, times.slice(0, SHEET * 2).filter((_, i) => n <= SHEET || i % 2 === 0), signal);
  const images = [];
  if (shots.length) {
    const desk = await browser.newContext();
    try { const p = await desk.newPage(); for (let i = 0; i < shots.length; i += SHEET) images.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await p.evaluate(paste, shots.slice(i, i + SHEET).map((s) => ({ ...s, name: clock(s.t) }))) } }); } finally { await desk.close().catch(() => {}); }
  }
  const told = lines(said, from, to);
  const text = [`The film on this page${part ? `, ${clock(from)} to ${clock(to)}` : ''}: "${film.title}"${film.by ? ` by ${film.by}` : ''}, ${clock(film.seconds)} long.`, film.about && !part ? `Its description: ${film.about}` : '',
    told.text ? `What is said (time, words):\n${told.text}${told.until ? `\n[more is said after ${clock(told.until)}: watch {target: "${clock(told.until)}-${clock(film.seconds)}"}]` : ''}` : 'The page offers no transcript or subtitles, so what is said is not known. Say that to the user; if they have the film as a file, read_file on it hears it.',
    images.length ? `${shots.length} pictures of it are shown below, each with its time.` : 'No picture of it could be taken here (an advert, a login or a block of the player). Say so.',
    part ? '' : `For a closer look at one part: browser watch {target: "${clock(to * 0.3)}-${clock(to * 0.3 + 30)}"}. You have now watched and heard it: answer from this, never that you cannot watch films.`].filter(Boolean).join('\n\n');
  return { text, images, seconds: film.seconds, heard: said.length };
}

module.exports = { watchFilm, partOf, lines, clock };
