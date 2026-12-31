'use strict';
/* global MediaRecorder, document, Image */
// A film of what a page shows, made by the browser itself: its live pictures are drawn on a canvas in a blank page and
// recorded there. No ffmpeg and nothing to install. The film plays in the chat like a picture (show_files).
const MAX_SECONDS = 20, MAX_FRAMES = 700;

/** Runs in a blank page: plays the pictures at their own times and records them. */
async function film({ frames, times, length, clip, width }) {
  const load = (src) => new Promise((done, fail) => { const i = new Image(); i.onload = () => done(i); i.onerror = fail; i.src = src; });
  const first = await load(frames[0]), k = first.width / width; // the pictures can be smaller than the page
  const cut = clip ? { x: clip.x * k, y: clip.y * k, w: clip.width * k, h: clip.height * k } : { x: 0, y: 0, w: first.width, h: first.height };
  const canvas = document.createElement('canvas');
  // Films need even sizes, and no recorder takes a picture of a few pixels: a small element is shown larger.
  const zoom = Math.max(1, Math.min(160 / Math.min(cut.w, cut.h), 1280 / Math.max(cut.w, cut.h))), side = (n) => Math.max(160, Math.round(n * zoom / 2) * 2);
  canvas.width = side(cut.w); canvas.height = side(cut.h);
  const w = cut.w * zoom, h = cut.h * zoom, x = (canvas.width - w) / 2, y = (canvas.height - h) / 2;
  const g = canvas.getContext('2d'), show = (p) => g.drawImage(p, cut.x, cut.y, cut.w, cut.h, x, y, w, h);
  const recordAs = async (type) => {
    show(first);
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 6_000_000 }), parts = [];
    recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const ended = new Promise((done, fail) => { recorder.onstop = done; recorder.onerror = () => fail(new Error('the recorder stopped')); });
    recorder.start(100);
    // The first moments are lost while the recorder warms up: it gets the first picture until then.
    for (const until = performance.now() + 500; performance.now() < until;) { show(first); await new Promise((r) => { setTimeout(r, 16); }); }
    const from = performance.now();
    let at = 0, shown = first, next = frames.length > 1 ? load(frames[1]) : null;
    await new Promise((done) => {
      const step = async () => {
        const now = performance.now() - from;
        let picture = null;
        while (at + 1 < frames.length && times[at + 1] <= now) { picture = await next; at++; next = at + 1 < frames.length ? load(frames[at + 1]) : null; }
        if (picture) shown = picture;
        show(shown);
        if (now >= length) done(undefined); else setTimeout(step, 16);
      };
      step();
    });
    recorder.stop();
    await ended;
    return new Blob(parts, { type: type.split(';')[0] });
  };
  // Some browsers say they can record a kind of film and then make one that nobody can open: it is played before it counts.
  const plays = (blob) => new Promise((done) => {
    const v = document.createElement('video');
    v.muted = true; v.onloadeddata = () => done(v.videoWidth > 0); v.onerror = () => done(false); setTimeout(() => done(false), 5000);
    v.src = URL.createObjectURL(blob);
  });
  let type = '', blob = null;
  const why = [];
  for (const kind of [['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01F'], ['video/webm;codecs=vp8', 'video/webm']]) {
    type = kind.find((t) => MediaRecorder.isTypeSupported(t));
    blob = type ? await recordAs(type).catch((e) => { why.push(`${type}: ${e.message}`); return null; }) : null;
    if (blob?.size && await plays(blob)) break;
    if (blob) why.push(`${type}: ${blob.size ? `${blob.size} bytes that do not play` : 'empty'}`);
    else if (!type) why.push(`not offered: ${kind[0]}`);
    blob = null;
  }
  if (!blob) throw new Error(`This browser could not make a film that plays (${why.join('; ')}).`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return { ext: type.startsWith('video/mp4') ? '.mp4' : '.webm', width: canvas.width, height: canvas.height, data: btoa(text) };
}

/**
 * Films the visible part of a page, or one element of it.
 * @param {{ browser: any, page: any, clip?: any, seconds?: number, signal?: AbortSignal }} o
 */
async function record({ browser, page, clip, seconds, signal }) {
  const wait = require('node:timers/promises').setTimeout;
  const length = Math.max(1, Math.min(Number(seconds) || 6, MAX_SECONDS)) * 1000, frames = [], times = [];
  const cdp = await page.context().newCDPSession(page);
  let from = 0;
  const take = ({ data, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    if (frames.length >= MAX_FRAMES) return;
    from ||= Date.now();
    frames.push(`data:image/jpeg;base64,${data}`); times.push(Date.now() - from);
  };
  cdp.on('Page.screencastFrame', take);
  const size = page.viewportSize() || { width: 1280, height: 840 };
  try {
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: 1280, maxHeight: 1280, everyNthFrame: 2 });
    await wait(length, undefined, { signal });
  } finally {
    await cdp.send('Page.stopScreencast').catch(() => {});
    await cdp.detach().catch(() => {});
  }
  if (!frames.length) throw new Error('The page gave no picture to film.');
  // On a very busy computer the recorder can give a film that nobody can open: once more, in a fresh page.
  for (let round = 1; ; round++) {
    const desk = await browser.newContext(); // apart from the page: it sees neither its cookies nor its scripts
    try {
      const made = await (await desk.newPage()).evaluate(film, { frames, times, length, clip, width: size.width });
      signal?.throwIfAborted();
      return { ...made, data: Buffer.from(made.data, 'base64'), pictures: frames.length, seconds: length / 1000 };
    } catch (e) { signal?.throwIfAborted(); if (round === 2) throw e; } finally { await desk.close().catch(() => {}); }
  }
}

module.exports = { record, MAX_SECONDS };
