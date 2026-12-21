// @ts-check
'use strict';
// After a turn that changed how a page looks, DROPs shows the user the page before and after, whatever the model
// remembered to do. It stays out of the way: the model's own labelled captures win, a change nobody can see shows
// nothing, and a user who asks for no screenshots (or turns it off in Settings) gets none.
const fs = require('node:fs');
const path = require('node:path');
const guards = require('./guards');
const { laterMessages } = require('./user-goal');

const TIME_LIMIT_MS = 15_000;
const TEXT_FILE = /\.(?:html?|css|m?js|json|svg|txt|md)$/i;

const PICTURE = '(?:screen ?shots?|pictures?|photos?|images?|chobi|স্ক্রিনশট|ছবি)';
const NO_PICTURES = [
  new RegExp(`\\b(?:don'?t|do not|never|no need to)\\s+(?:show|send|take|give|post|attach)\\b[^.!?\\n]{0,20}${PICTURE}`, 'i'),
  /\b(?:no|without|skip(?: the)?)\s+screen ?shots?\b/i,
  new RegExp(`${PICTURE}[^.!?।\\n]{0,15}(?:lagbe na|lagbena|dorkar n|di[oy]+ na|dekhaio na|dekhate hobe na|tulo na|লাগবে না|দরকার না|দিও না|দেখাতে হবে না|তুলো না)`, 'i'),
];
/** Whether the user's own words ask for no pictures of the result. */
const declinesPictures = (text) => NO_PICTURES.some((re) => re.test(String(text || '')));

const phaseOf = (label) => (/^\s*before\b|^\s*আগে/i.test(label) ? 'before' : /^\s*after\b|^\s*পরে/i.test(label) ? 'after' : '');
const screenOf = (label) => label.replace(/^\s*(?:before\b|after\b|আগে|পরে)\s*[:–—-]?\s*/i, '').trim();

/** The page of a static site to show: the home page, unless only other pages were edited. */
function pageToShow(edited) {
  const pages = edited.filter((f) => /\.html?$/i.test(f));
  return !pages.length || pages.some((f) => f.toLowerCase() === 'index.html') ? 'index.html' : pages[0];
}
const pageName = (page) => (page === 'index.html' ? 'Home' : path.basename(page).replace(/\.html?$/i, ''));

/** One picture of a page, or null when the browser shows an error instead. */
async function capture(session, signal, url, browser, settleMs) {
  const key = `${session.data.projectDir}::picture::${url}::${Date.now()}`;
  const mapUrl = (u) => (session.procs?.sandbox ? session.procs.sandbox.mapUrl(u) : u);
  try {
    const opened = await browser.act(key, { action: 'open', url }, { signal, mapUrl });
    if (/Could not open/.test(String(opened?.text || ''))) return null;
    await new Promise((r) => setTimeout(r, settleMs));
    const shot = await browser.act(key, { action: 'screenshot' }, { signal, mapUrl });
    return shot?.images?.[0] || null;
  } finally { await browser.act(key, { action: 'close' }).catch(() => {}); }
}

/** The static site as it is now and as it was before this turn (the turn's saved originals served in their place). */
async function staticPictures(session, t, page, browser, settleMs) {
  const { serveStatic } = require('./harness-discipline');
  const root = session.data.projectDir;
  const originals = new Map();
  for (const [abs, text] of Object.entries(t.turn?.files || {})) {
    if (TEXT_FILE.test(abs)) originals.set(path.relative(root, path.resolve(root, abs)).replace(/\\/g, '/').toLowerCase(), text);
  }
  const isNew = originals.get(page.toLowerCase()) === null;
  const servers = [];
  const look = async (overrides) => {
    const srv = await serveStatic(root, overrides);
    servers.push(srv);
    return capture(session, t.signal, `${srv.url}/${page.split('/').map(encodeURIComponent).join('/')}`, browser, settleMs);
  };
  try {
    const [after, before] = await Promise.all([look(undefined), originals.size && !isNew ? look(originals).catch(() => null) : null]);
    return { before, after };
  } finally { await Promise.all(servers.map((s) => s.close())); }
}

/** A web app with its own dev server: what DROPs' last check saw, or a server that is already running. Starts nothing. */
async function appPictures(session, t, browser, settleMs) {
  let after = t.run.pageLook || null;
  if (!after) {
    const url = require('./harness-discipline').runningDevUrl(session);
    after = url ? await capture(session, t.signal, url, browser, settleMs) : null;
  }
  // The previous turn's result is this turn's "before" only if nothing changed in between.
  const last = session.lastPagePicture;
  const before = last?.turn?.endSnap && last.turn.endSnap === t.turn?.snap ? last.image : null;
  return { before, after };
}

/**
 * The pictures to show under this turn's answer: [], [result] or [before, after].
 * @returns {Promise<{ label: string, comparisonId: string, type: string, source: any }[]>}
 */
async function picturesFor(session, t, { browser = require('./browser'), settleMs = 1200 } = {}) {
  const { run, s } = t;
  if (s.pagePictures === false || s.uiCheck === false || s.hostedReview || session.data.bitGuardrails) return [];
  if ([t.text, ...laterMessages(session.data)].some(declinesPictures) || !browser.available()) return [];
  const isStatic = !!session.isStaticSite?.();
  const edited = [...run.editedFiles].map((f) => String(f).replace(/\\/g, '/'))
    .filter((f) => guards.isUiFile(f) || (isStatic && /\.m?js$/i.test(f)));
  if (!edited.length) return [];
  // The model's own labelled captures win. One thing is added to them: the After it forgot for its only Before.
  const labels = run.screenshotLabels || [];
  const open = labels.filter((l) => phaseOf(l.label) === 'before');
  if (labels.length && (labels.length !== 1 || open.length !== 1)) return [];

  const page = pageToShow(edited);
  if (isStatic && !fs.existsSync(path.join(session.data.projectDir, page))) return [];
  const { before, after } = isStatic ? await staticPictures(session, t, page, browser, settleMs) : await appPictures(session, t, browser, settleMs);
  if (!after) return [];
  if (!isStatic) session.lastPagePicture = { image: after, turn: t.turn };
  const picture = (label, image, comparisonId) => ({ label, comparisonId, type: 'image', source: image.source });
  if (open.length) return [picture(`After — ${screenOf(open[0].label) || 'Home'}`, after, open[0].comparisonId)];
  const name = isStatic ? pageName(page) : 'Home';
  if (!before) return [picture(name, after, '')];
  if (before.source?.data === after.source?.data) return [];
  return [picture(`Before — ${name}`, before, 'drops-page'), picture(`After — ${name}`, after, 'drops-page')];
}

/** Shows the pictures in the chat and keeps them with the turn's last step, so they are there after a restart. */
async function showPagePictures(session, t, options = {}) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve([]), TIME_LIMIT_MS); });
  const pictures = await Promise.race([picturesFor(session, t, options), late]).finally(() => clearTimeout(timer));
  if (!pictures.length || t.signal?.aborted) return [];
  const id = session.data.messages.flatMap((m) => (m.role === 'assistant' && Array.isArray(m.content) ? m.content : []))
    .filter((b) => b.type === 'tool_use' && session.data.toolMeta?.[b.id]).at(-1)?.id;
  if (id) session.data.toolMeta[id].pictures = pictures;
  session.emit('page-pictures', { pictures });
  return pictures;
}

module.exports = { showPagePictures, picturesFor, declinesPictures, pageToShow };
