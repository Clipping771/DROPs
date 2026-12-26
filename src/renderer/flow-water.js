/* DROPs renderer — the water in the chat: it moves while DROPs thinks, and its points become the first line of the answer. */
'use strict';

window.FlowWater = (() => {
  const NX = 66, NZ = 24, FLY = 460, SPREAD = 60, FADE = 300, PER_PIXEL = 2.4, SHADES = 12;
  const dots = Array.from({ length: NX * NZ }, (_, n) => ({ i: n % NX, j: Math.floor(n / NX), to: /** @type {any} */ (null) }));
  const canvas = document.createElement('canvas'), c = canvas.getContext('2d');
  canvas.className = 'flow-water'; canvas.setAttribute('aria-hidden', 'true');
  const page = document.createElement('canvas'), ink = page.getContext('2d', { willReadFrequently: true });
  let card = null, anchor = null, phase = '', frame = 0, last = 0, began = 0, left = 0, W = 0, H = 0, ratio = 1, colour = '#fff', middle = { x: 0, y: 0 };
  let answer = null, free = [], drawn = 0, landed = [], shownTo = 0, full = false, looked = 0, grew = 0;
  const calm = () => reducedChatMotion.matches;

  function fit() {
    const w = card.clientWidth, h = card.clientHeight, r = Math.min(2, devicePixelRatio || 1);
    if (w !== W || h !== H || r !== ratio) { W = w; H = h; ratio = r; canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
    const box = card.getBoundingClientRect(), at = anchor?.isConnected && anchor.getBoundingClientRect();
    if (phase === 'think') middle = at && at.height > 20 ? { x: at.x + at.width / 2 - box.x, y: at.y + at.height / 2 - box.y } : { x: W / 2, y: H / 2 };
    return box;
  }
  /** A net of points seen from low above it: rings run out from the middle, slow waves cross them. */
  function wave(d, t) {
    const a = (d.i / (NX - 1) - .5) * 2, z = d.j / (NZ - 1), far = .42 + z * .58, r = Math.hypot(a * 1.5, (z - .45) * 1.7), s = t / 1000;
    const y = Math.sin(r * 9 - s * 2.5) * Math.exp(-r * 1.15) * 1.15 + Math.sin(a * 4 + s * .9 + z * 3) * .32 + Math.sin(z * 7 - s * 1.2 + a * 2) * .22;
    const k = Math.min(1, H / 420), edge = Math.max(0, 1 - Math.pow(Math.hypot(a, (z - .5) * 1.92), 2.6));
    return { x: middle.x + a * Math.min(300, W * .36) * far, y: middle.y + ((z - .5) * 118 - y * 19 * far) * k, r: (.7 + z * .8) * (1 + Math.max(0, y) * .5), a: Math.min(1, edge * (.2 + Math.max(0, y + .4) * 1.05) * (.6 + z * .4)) };
  }

  // ---------- the first line of the answer ----------
  /** Draws the first line as it stands now, and gives new letters to points that are still water. */
  function read(now) {
    const box = answer.getBoundingClientRect(), walk = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT), range = document.createRange(), runs = [];
    let line = null, end = 0;
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const from = node.parentElement, text = node.textContent;
      if (!text.trim() || from.closest('.sr-only, .tw-stop-btn')) continue;
      // Code, tables and formulas are not a line of words: the water only fades there.
      if (from.closest('pre, table, .katex, svg')) { full = true; break; }
      range.selectNodeContents(node);
      const all = [...range.getClientRects()].filter((r) => r.width), r = all[0];
      if (!r) continue;
      line ||= r;
      if (r.top > line.bottom - 2) { full = true; break; }
      const onLine = all.filter((x) => x.top < line.bottom - 2), right = Math.max(...onLine.map((x) => x.right));
      runs.push({ text, from, r, right }); end = Math.max(end, right - box.x);
      if (onLine.length < all.length) { full = true; break; }
    }
    if (!line) return;
    const low = Math.ceil(line.bottom - box.y + 2), high = Math.floor(line.top - box.y);
    if (end > drawn + 1) {
      page.width = Math.ceil(end) + 2; page.height = Math.ceil(low - high) + 4;
      ink.fillStyle = '#fff';
      for (const [n, { text: all, from, r, right }] of runs.entries()) {
        const s = getComputedStyle(from);
        ink.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`; ink.letterSpacing = s.letterSpacing === 'normal' ? '0px' : s.letterSpacing;
        const text = n ? all.replace(/\s+/g, ' ') : all.trimStart().replace(/\s+/g, ' ');
        ink.save(); ink.beginPath(); ink.rect(0, 0, right - box.x, page.height); ink.clip();
        ink.fillText(text, r.x - box.x, r.y - box.y - high + ink.measureText(text).fontBoundingBoxAscent); ink.restore();
      }
      const from = Math.max(0, Math.floor(drawn)), wide = page.width - from, p = ink.getImageData(from, 0, wide, page.height).data, spots = [];
      for (let y = 0; y < page.height; y++) for (let x = 0; x < wide; x++) if (p[(y * wide + x) * 4 + 3] > 110) spots.push([from + x + .5, y + high + .5]);
      const take = spots.length ? free.splice(0, Math.ceil((end - drawn) * PER_PIXEL)) : [];
      for (const d of take) d.to = { from: wave(d, now - began), at: spots[Math.floor(Math.random() * spots.length)], start: now + Math.random() * SPREAD, turn: (Math.random() - .5) * 70 };
      landed.push({ x: end, at: now + FLY + SPREAD }); drawn = end; grew = now;
    }
    while (landed.length && landed[0].at <= now) shownTo = landed.shift().x;
    // The line is written where the points have landed; everything below it is never held back.
    const mask = `linear-gradient(90deg, #000 ${Math.max(0, shownTo - 10)}px, transparent ${shownTo + (shownTo ? 2 : 0)}px) 0 0 / 100% ${low}px no-repeat, linear-gradient(#000, #000) 0 ${low}px / 100% 100% no-repeat`;
    answer.style.mask = mask;
  }
  function dry() { if (answer) answer.style.mask = ''; answer = null; }

  // ---------- drawing ----------
  function paint(now) {
    const box = fit(), t = calm() ? 900 : now - began, shades = Array.from({ length: SHADES }, () => /** @type {any[]} */ ([]));
    const put = (x, y, r, a) => { if (a > .03) shades[Math.min(SHADES - 1, Math.floor(a * SHADES))].push(x, y, r); };
    const home = answer?.getBoundingClientRect(), gone = phase === 'think' ? 1 : Math.max(0, 1 - (now - left) / (phase === 'pour' ? 1100 : 240));
    let flying = 0;
    for (const d of dots) {
      if (d.to && home) {
        const { from, at, start, turn } = d.to, e = Math.max(0, Math.min(1, (now - start) / FLY)), m = e < .5 ? 4 * e * e * e : 1 - Math.pow(-2 * e + 2, 3) / 2, b = Math.sin(m * Math.PI);
        const over = Math.max(0, 1 - Math.max(0, now - start - FLY - SPREAD) / FADE);
        if (!over) continue;
        flying++;
        put(from.x + (home.x - box.x + at[0] - from.x) * m + b * turn * .5, from.y + (home.y - box.y + at[1] - from.y) * m - b * (22 + Math.abs(turn) * .4), from.r + (.62 - from.r) * m, (from.a + (.95 - from.a) * m) * over);
      } else if (gone && !d.to) {
        const p = wave(d, t), come = calm() ? 1 : Math.max(0, Math.min(1, t / 450 - Math.abs(d.i / (NX - 1) - .5) * 2));
        put(p.x, p.y, p.r, p.a * come * gone);
      }
    }
    c.setTransform(ratio, 0, 0, ratio, 0, 0); c.clearRect(0, 0, W, H); c.fillStyle = colour;
    shades.forEach((list, n) => {
      if (!list.length) return;
      c.globalAlpha = (n + .5) / SHADES; c.beginPath();
      for (let k = 0; k < list.length; k += 3) { c.moveTo(list[k] + list[k + 2], list[k + 1]); c.arc(list[k], list[k + 1], list[k + 2], 0, 7); }
      c.fill();
    });
    return flying > 0 || gone > 0;
  }
  function tick(now) {
    frame = 0;
    if (!phase) return;
    // While a model works on this computer the water asks for little: 30 pictures a second are enough for slow waves.
    if (phase === 'think' && now - last < 30) { frame = requestAnimationFrame(tick); return; }
    last = now;
    if (phase === 'pour') {
      if (!answer?.isConnected || !answer.getClientRects().length) { stop(true); return; }
      if (!full && now - looked > 60 || landed.length || full && answer.style.mask) { looked = now; read(now); }
      if (!landed.length && (full || now - grew > 700)) { answer.style.mask = ''; full = true; }
      // A line that is written this slowly does not wait for points.
      if (now - left > 4000) { stop(true); return; }
    }
    const more = paint(now);
    if (phase === 'think' ? !calm() : more || (phase === 'pour' && !!answer?.style.mask)) frame = requestAnimationFrame(tick);
    else if (phase !== 'think') stop(true);
  }
  const wake = () => { if (!frame) frame = requestAnimationFrame(tick); };

  /** The water stands where the chat waits for the first word. */
  function think(el, line) {
    anchor = line;
    if (phase === 'think' && card === el) { if (calm()) wake(); return; }
    stop(true);
    card = el; phase = 'think'; W = 0; last = 0; began = performance.now(); colour = getComputedStyle(el).getPropertyValue('--f-hi').trim() || '#fff';
    for (const d of dots) d.to = null;
    el.append(canvas); wake();
  }
  /** The points fly up and become the first line of `el` as it is written. */
  function pour(el) {
    if (phase !== 'think') return;
    if (calm()) { stop(true); return; }
    const now = performance.now();
    phase = 'pour'; left = grew = now; answer = el; drawn = shownTo = looked = 0; landed = []; full = false;
    free = [...dots].sort((a, b) => a.i - b.i + (Math.random() - .5) * 8);
    read(now); wake();
  }
  function stop(quick = false) {
    if (!phase) return;
    dry();
    if (quick || phase === 'pour' || calm()) { phase = ''; cancelAnimationFrame(frame); frame = 0; canvas.remove(); return; }
    if (phase !== 'out') { phase = 'out'; left = performance.now(); wake(); }
  }
  return { think, pour, stop, get phase() { return phase; } };
})();
