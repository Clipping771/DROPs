/* DROPs renderer — the graph in the chat: it grows while DROPs thinks, takes the shape of the answer, and its lines become the words. */
'use strict';

window.FlowGraph = (() => {
  // From the first word on: text gathers, the graph takes its shape, stands a moment, and leaves word by word.
  const GATHER = 250, SHAPE = 320, STAND = 130, LEAVE = 260, FLY = 360, FADE = 180, WORDS = 45, SHADES = 12, TAU = Math.PI * 2, STEP = 2 / 3;
  const canvas = document.createElement('canvas'), c = canvas.getContext('2d');
  canvas.className = 'flow-graph'; canvas.setAttribute('aria-hidden', 'true');
  const page = document.createElement('canvas'), ink = page.getContext('2d', { willReadFrequently: true });
  let card = null, anchor = null, phase = '', frame = 0, last = 0, began = 0, left = 0, W = 0, H = 0, ratio = 1, colour = '#fff', middle = { x: 0, y: 0 };
  let web = /** @type {any[]} */ ([]), ties = /** @type {any[]} */ ([]), walkers = /** @type {any[]} */ ([]);
  let answer = null, showMore = null, formed = 0, words = /** @type {any[]} */ ([]), links = /** @type {number[][]} */ ([]), home = { x: 0, y: 0 };
  const calm = () => reducedChatMotion.matches;
  const clamp = (v) => Math.max(0, Math.min(1, v)), soft = (v) => { v = clamp(v); return v * v * (3 - 2 * v); }, ease = (v) => { v = clamp(v); return v < .5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2; }, mix = (a, b, m) => a + (b - a) * m;

  /** True when the card became wider or narrower: its lines of text stand elsewhere now. */
  function fit() {
    const w = card.clientWidth, h = card.clientHeight, r = Math.min(2, devicePixelRatio || 1), changed = W && w !== W;
    if (w !== W || h !== H || r !== ratio) { W = w; H = h; ratio = r; canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
    const at = anchor?.isConnected && anchor.getBoundingClientRect();
    if (phase === 'think') { const box = card.getBoundingClientRect(); middle = at && at.height > 20 ? { x: at.x + at.width / 2 - box.x, y: at.y + at.height / 2 - box.y } : { x: W / 2, y: H / 2 }; }
    return changed;
  }
  const room = () => ({ x: Math.min(300, W * .38), y: 104 * Math.min(1, H / 420) });

  // ---------- while nothing is known yet: a loose web that grows out of one point ----------
  function grow(size) {
    web = [{ x: 0, y: 0 }];
    while (web.length < size) {
      let best = null, far = -1;
      for (let n = 0; n < 12; n++) {
        const a = Math.random() * TAU, r = Math.sqrt(Math.random()) * .9, p = { x: Math.cos(a) * r, y: Math.sin(a) * r }, d = Math.min(...web.map((o) => Math.hypot((o.x - p.x) * 2, o.y - p.y)));
        if (d > far) { far = d; best = p; }
      }
      web.push(best);
    }
    web.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y)); ties = [];
    web.forEach((p, i) => {
      Object.assign(p, { from: 0, at: i ? 150 + i * 2300 / size : 0, r: 1.8 + Math.random() * 1.4, s: Math.random() * 9, hot: 0 });
      if (!i) return;
      const near = web.slice(0, i).map((o, n) => [Math.hypot((o.x - p.x) * 2.6, o.y - p.y), n]).sort((a, b) => a[0] - b[0]);
      p.from = near[0][1]; ties.push({ a: p.from, b: i, at: p.at });
      if (near[1] && Math.random() < .6) ties.push({ a: near[1][1], b: i, at: p.at + 300 });
    });
    walkers = [0, 1].map(() => ({ from: 0, to: 0, start: began + 400, time: 1 }));
  }

  // ---------- the answer: its words, their shape and their letters ----------
  const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' }), glyphs = new Map();
  /** One letter as short strokes, measured from the top left of its box. */
  function strokesOf(letter, font, w, h) {
    const key = `${font}|${letter}`, known = glyphs.get(key);
    if (known) return known;
    if (glyphs.size > 600) glyphs.clear();
    const PAD = 3, wide = Math.ceil((w + PAD * 2) * 3), high = Math.ceil((h + PAD * 2) * 3), spots = [], out = [];
    if (page.width < wide || page.height < high) { page.width = Math.max(page.width, wide); page.height = Math.max(page.height, high); }
    ink.setTransform(3, 0, 0, 3, 0, 0); ink.clearRect(0, 0, page.width, page.height); ink.fillStyle = '#fff'; ink.font = font;
    ink.fillText(letter, PAD, PAD + ink.measureText(letter).fontBoundingBoxAscent);
    const p = ink.getImageData(0, 0, wide, high).data;
    for (let y = 0; y < high; y += 2) for (let x = 0; x < wide; x += 2) if (p[(y * wide + x) * 4 + 3] > 130) spots.push([x / 2 * STEP - PAD, y / 2 * STEP - PAD]);
    for (let at = spots.shift(); at;) {
      let best = -1, near = 9;
      for (let n = spots.length - 1; n >= 0; n--) {
        const d = Math.hypot(spots[n][0] - at[0], spots[n][1] - at[1]);
        if (d < 2.1) { spots.splice(n, 1); if (best > n) best--; } else if (d < near) { near = d; best = n; }
      }
      const joined = best >= 0 && near < 4.5, next = best >= 0 ? spots.splice(best, 1)[0] : spots.shift();
      out.push(joined ? [at[0], at[1], next[0], next[1]] : [at[0], at[1] - .8, at[0], at[1] + .8]);
      at = next;
    }
    glyphs.set(key, out);
    return out;
  }
  /** The first words of the answer that can be seen on the card, with the place of every letter. */
  function read() {
    const box = card.getBoundingClientRect(), walk = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT), range = document.createRange(), found = /** @type {any[]} */ ([]);
    let block = 0, was = null, word = null;
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const from = node.parentElement, text = node.textContent;
      if (from.closest('.sr-only, button, .code-head, .katex, svg')) continue;
      const holder = from.closest('li, pre, p, h1, h2, h3, h4, h5, h6, td, th') || answer, code = !!from.closest('pre');
      if (holder !== was) { was = holder; block++; word = null; }
      const s = getComputedStyle(from), font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`, item = from.closest('li');
      let indent = code && !word ? 0 : -1;
      for (const { segment, index } of GRAPHEMES.segment(text)) {
        if (!segment.trim()) {
          word = null;
          if (code && segment.includes('\n')) { block++; indent = 0; } else if (indent >= 0) indent++;
          continue;
        }
        range.setStart(node, index); range.setEnd(node, index + segment.length);
        const r = range.getBoundingClientRect();
        if (!r.width || r.bottom < box.top) continue;
        if (r.top > box.bottom) return found;
        if (!word) {
          if (found.length === WORDS) return found;
          found.push(word = { text: '', block, code, list: item && !code ? (item.parentElement?.tagName === 'OL' ? 'ol' : 'ul') : '', indent: Math.max(0, indent), to: [] });
          indent = -1;
        }
        word.text += segment;
        for (const [x, y, X, Y] of strokesOf(segment, font, r.width, r.height)) word.to.push([x + r.x - box.x, y + r.y - box.y, X + r.x - box.x, Y + r.y - box.y]);
      }
    }
    return found;
  }
  function form(now) {
    showMore?.(WORDS * 9);
    words = read().filter((w) => w.to.length);
    if (!words.length) return false;
    const box = answer.getBoundingClientRect(), at = card.getBoundingClientRect(), { x, y } = room(), made = window.FlowShape.shape(words, x / y), free = new Set(web.keys());
    home = { x: box.x - at.x, y: box.y - at.y }; links = made.links; formed = now;
    words.forEach((w, i) => {
      const p = made.points[i];
      Object.assign(w, { x: p.x, y: p.y, from: p.from, r: 1.7 + Math.min(2.2, w.text.length * .24), s: i * 1.3 });
      w.to.sort((a, b) => a[0] - b[0]);
      // Each word comes out of the nearest point of the web that is still free.
      let best = 0, near = 9;
      for (const n of free.size ? free : web.keys()) { const d = Math.hypot((web[n].x - w.x) * 2.6, web[n].y - w.y); if (d < near) { near = d; best = n; } }
      free.delete(best); w.web = best;
    });
    return true;
  }

  // ---------- drawing ----------
  const line = (x, y, X, Y, a, w) => { if (a < .02) return; c.globalAlpha = Math.min(1, a); c.lineWidth = w; c.beginPath(); c.moveTo(x, y); c.lineTo(X, Y); c.stroke(); };
  const dot = (x, y, r, a) => { if (a < .02 || r < .1) return; c.globalAlpha = Math.min(1, a); c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
  /** False when there is nothing left to draw. */
  function paint(now) {
    const t = calm() ? 6000 : now - began, size = room(), P = [], still = calm() ? 0 : 1;
    const place = (n) => [middle.x + n.x * size.x + Math.sin(t * .0008 + n.s) * 3 * still, middle.y + n.y * size.y + Math.cos(t * .0007 + n.s * 1.7) * 3 * still];
    c.setTransform(ratio, 0, 0, ratio, 0, 0); c.clearRect(0, 0, W, H); c.fillStyle = c.strokeStyle = colour; c.lineCap = 'round';
    for (const n of web) { const o = soft((t - n.at) / 480), to = place(n), at = o < 1 ? place(web[n.from]) : to; P.push([mix(at[0], to[0], o), mix(at[1], to[1], o)]); }
    const gone = phase === 'out' ? clamp(1 - (now - left) / 240) : 1, turn = formed ? ease((now - formed) / SHAPE) : 0;
    if (turn < 1) {
      const fade = (1 - soft(turn * 1.6)) * gone;
      if (!formed && !calm()) for (const w of walkers) if (now > w.start + w.time) {
        // Thoughts run along the lines; the points they pass stay bright for a moment.
        web[w.to].hot = 1;
        const open = ties.filter((d) => (d.a === w.to || d.b === w.to) && t > d.at + 330), d = open[Math.floor(Math.random() * open.length)];
        if (d) { w.from = w.to; w.to = d.a === w.to ? d.b : d.a; w.start = now; w.time = Math.max(170, Math.hypot(P[w.from][0] - P[w.to][0], P[w.from][1] - P[w.to][1]) * 5); }
      }
      for (const n of web) n.hot *= .92;
      for (const d of ties) line(...P[d.b], ...P[d.a], (.2 + .45 * Math.min(1, web[d.a].hot + web[d.b].hot)) * soft((t - d.at) / 480) * fade, 1.05);
      if (!formed && !calm()) for (const w of walkers) if (w.from !== w.to) {
        const u = clamp((now - w.start) / w.time), v = Math.max(0, u - .38), a = P[w.from], b = P[w.to];
        line(mix(a[0], b[0], v), mix(a[1], b[1], v), mix(a[0], b[0], u), mix(a[1], b[1], u), .95 * gone, 1.9);
      }
      web.forEach((n, i) => dot(...P[i], n.r + n.hot * 1.7, (.5 + .5 * n.hot) * soft((t - n.at) / 420) * (1 - turn) * gone));
    }
    if (!formed) return gone > 0;
    const e = now - formed - SHAPE - STAND, lead = (i) => i / words.length * LEAVE, show = soft((e - LEAVE - FLY) / FADE), box = answer.getBoundingClientRect(), at = card.getBoundingClientRect(), dx = box.x - at.x - home.x, dy = box.y - at.y - home.y;
    const Q = words.map((w) => { const to = place(w), a = P[w.web]; return [mix(a[0], to[0], turn), mix(a[1], to[1], turn)]; }), shades = Array.from({ length: SHADES }, () => new Path2D());
    // A light reads along the words once before they leave.
    const lit = (i) => Math.exp(-Math.pow((now - formed - SHAPE * .5) / (STAND + SHAPE * .5) * words.length - i, 2) / 5);
    for (const [a, b] of links) if (words[b].from !== a || e <= lead(b)) line(...Q[a], ...Q[b], (.3 + .5 * Math.max(lit(a), lit(b))) * soft((turn - .35) / .65) * (1 - soft((e - lead(Math.min(a, b))) / 220)), 1.1);
    words.forEach((w, i) => {
      const u = e - lead(i), off = soft(u / 240), b = Q[i], a = w.from >= 0 ? Q[w.from] : b, N = w.to.length;
      dot(...b, (w.r + lit(i) * 1.8) * (1 - off * .8), (.62 + .38 * lit(i)) * soft(turn * 2) * (1 - off));
      if (u <= 0) return;
      // The line that leads to a word breaks into the strokes of its letters.
      w.to.forEach((l, n) => {
        const m = ease((u - n / N * 60) / (FLY - 60)), rise = Math.sin(m * Math.PI) * (i % 5 - 2) * 6, shade = Math.min(SHADES - 1, Math.floor(mix(.34, .92, m) * (1 - show) * SHADES)), A = n / N, B = (n + 1) / N;
        shades[shade].moveTo(mix(mix(a[0], b[0], A), l[0] + dx, m), mix(mix(a[1], b[1], A), l[1] + dy, m) + rise);
        shades[shade].lineTo(mix(mix(a[0], b[0], B), l[2] + dx, m), mix(mix(a[1], b[1], B), l[3] + dy, m) + rise);
      });
    });
    c.lineWidth = 1.05; shades.forEach((p, n) => { c.globalAlpha = n / SHADES; if (n) c.stroke(p); });
    answer.style.opacity = String(show);
    return show < 1;
  }
  function tick(now) {
    frame = 0;
    if (!phase) return;
    // While a model works on this computer the graph asks for little: 30 pictures a second are enough for slow lines.
    if (phase === 'think' && now - last < 30) { frame = requestAnimationFrame(tick); return; }
    last = now;
    const changed = fit();
    if (phase === 'pour') {
      if (changed || !answer?.isConnected || !answer.getClientRects().length) { stop(true); return; }
      if (!formed && now - left > GATHER && !form(now)) { stop(true); return; }
    }
    const more = paint(now);
    if (phase === 'think' ? !calm() : more) frame = requestAnimationFrame(tick);
    else if (phase !== 'think') stop(true);
  }
  const wake = () => { if (!frame) frame = requestAnimationFrame(tick); };

  /** The graph stands where the chat waits for the first word; a longer question gets a larger one. */
  function think(el, line, question = '') {
    anchor = line;
    if (phase === 'think' && card === el) { if (calm()) wake(); return; }
    stop(true);
    card = el; phase = 'think'; W = last = formed = 0; began = performance.now(); colour = getComputedStyle(el).getPropertyValue('--f-hi').trim() || '#fff';
    grow(Math.max(16, Math.min(30, question.trim().split(/\s+/).length * 3)));
    el.append(canvas); wake();
  }
  /** The graph takes the shape of the answer in `el` and becomes its words. `more(n)` writes up to n letters that are already known. */
  function pour(el, more = null) {
    if (phase !== 'think') return;
    if (calm()) { stop(true); return; }
    phase = 'pour'; left = performance.now(); answer = el; showMore = more; formed = 0;
    el.style.opacity = '0'; wake();
  }
  function stop(quick = false) {
    if (!phase) return;
    if (answer) answer.style.opacity = '';
    if (quick || phase === 'pour' || calm()) { phase = ''; formed = 0; answer = showMore = null; words = []; cancelAnimationFrame(frame); frame = 0; canvas.remove(); return; }
    if (phase !== 'out') { phase = 'out'; left = performance.now(); wake(); }
  }
  return { think, pour, stop, get phase() { return phase; } };
})();
