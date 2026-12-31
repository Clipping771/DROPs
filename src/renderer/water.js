/* DROPs renderer — Home is still water under the logo's drop: you write on it, and the tools float beside you. */
'use strict';

window.Water = (() => {
  const STEP = 6;                        // one column of water, in pixels
  const FLOAT_FROM = 1180;               // narrower than this the tools stand in a row at the bottom
  const PLACES = [.08, .19, .81, .92];   // where each tool floats
  const calm = () => reducedChatMotion.matches;
  let chat, sea, pen, W = 0, H = 0, level = 0, low = false, u = [], v = [], spray = [], flash = 0, clock = 0, frame = 0, home = false, energy = 0, awake = 0, rest = 0;
  /** While a message falls in, the water stays for a moment over the chat that opens under it. */
  let cast = null;
  const css = (name, value) => chat.style.setProperty(name, value);

  function fitCanvas(canvas) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = W * dpr; canvas.height = H * dpr;
    const c = canvas.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    return c;
  }
  function size() {
    if (!home) return;
    const w = chat.clientWidth, hgt = chat.clientHeight;
    if (!w || !hgt) return;
    const top = chat.getBoundingClientRect().top;
    W = w; H = hgt;
    low = W < FLOAT_FROM;
    // The controls need 64 px under the water, the tools' row at the bottom 60 more.
    level = Math.round(Math.max(76, Math.min((H + top) * .58 - top, H - (low ? 130 : 72))));
    const n = Math.ceil(W / STEP) + 2;
    if (u.length !== n) { u = Array(n).fill(0); v = Array(n).fill(0); }
    const sky = level - 66, k = Math.min(1.12, sky / 290);
    css('--orb', String(Math.max(.1, k))); css('--sky', `${sky * .5}px`); css('--isle', `${H - level - 58}px`); css('--level', `${level}px`);
    chat.classList.toggle('no-orb', sky < 96);
    $('#homeDock').classList.toggle('low', low);
    if (!cast) pen = fitCanvas(sea);
    paint();
    wake();
  }

  /** Push the water down at x; the wave runs out to both sides by itself. */
  function poke(x, force) {
    if (calm() || !(home || cast)) return;
    const i = Math.round(x / STEP);
    for (let d = -3; d <= 3; d++) if (v[i + d] !== undefined) v[i + d] += force * (1 - Math.abs(d) / 4);
    energy = 1; wake();
  }
  const at = (x) => {
    const i = Math.max(0, Math.min(u.length - 1, x / STEP)), a = Math.floor(i);
    return u[a] + ((u[a + 1] ?? u[a]) - u[a]) * (i - a) + (calm() ? 0 : Math.sin(x * .011 + clock * .0011) * 1.5 + Math.sin(x * .023 - clock * .0008) * .9);
  };
  function step(dt) {
    let most = 0;
    for (let s = 0; s < 3; s++) {
      for (let i = 1; i < u.length - 1; i++) v[i] += (u[i - 1] + u[i + 1] - 2 * u[i]) * .24 - u[i] * .0012;
      for (let i = 1; i < u.length - 1; i++) { v[i] *= .988; u[i] += v[i]; most = Math.max(most, Math.abs(u[i])); }
    }
    flash *= .96;
    for (const p of spray) { p.vy += dt * .0011; p.x += p.vx * dt; p.y += p.vy * dt; if (p.vy > 0 && p.y > level) { p.gone = true; poke(p.x, .7); } }
    spray = spray.filter((p) => !p.gone);
    energy = most > .12 || flash > .02 || spray.length ? 1 : 0;
  }
  function paint() {
    if (!pen || !W) return;
    const dark = document.documentElement.dataset.theme !== 'light', c = W / 2;
    const deep = dark ? '60,120,230' : '70,130,255', tone = dark ? '150,195,255' : '50,95,190', edge = dark ? '235,242,255' : '40,60,110';
    pen.clearRect(0, 0, W, H);
    const top = new Path2D();
    top.moveTo(0, level + at(0));
    for (let x = STEP; x <= W + STEP; x += STEP) top.lineTo(x, level + at(x));
    const water = new Path2D(top);
    water.lineTo(W + STEP, H); water.lineTo(0, H); water.closePath();
    pen.save();
    pen.clip(water);
    let g = pen.createRadialGradient(c, level, 0, c, level, Math.max(340, W * .34));
    g.addColorStop(0, `rgba(${deep},${(dark ? .2 : .13) + flash * .25})`); g.addColorStop(1, `rgba(${deep},0)`);
    pen.fillStyle = g; pen.fillRect(0, level - 60, W, H);
    // The drop's light, broken by the water. It stays clear of the controls and the tools.
    pen.lineCap = 'round'; pen.lineWidth = 1.4;
    for (let r = 0; r < 34; r++) {
      const down = 7 + r * 7 + r * r * .06;
      if ((down > 20 && down < 64) || (low && level + down > H - 66)) continue;
      const wide = (26 + r * 5.5) * (.55 + .45 * Math.sin(r * 2.7 + clock * .0012));
      const x = c + Math.sin(r * 1.9 + clock * .0009) * (5 + r * 1.7) + at(c + r * 20) * 3;
      pen.strokeStyle = `rgba(${tone},${Math.max(0, (.21 - r * .0062) * (1 + flash * 2))})`;
      pen.beginPath(); pen.moveTo(x - wide, level + down); pen.lineTo(x + wide, level + down); pen.stroke();
    }
    pen.restore();
    g = pen.createLinearGradient(0, 0, W, 0);
    for (const [place, alpha] of [[0, .1], [.32, .32], [.5, .95], [.68, .32], [1, .1]]) g.addColorStop(place, `rgba(${edge},${alpha})`);
    pen.strokeStyle = g; pen.lineWidth = 1.3; pen.stroke(top);
    pen.fillStyle = `rgba(${dark ? '170,205,255' : '50,100,210'},.9)`;
    for (const p of spray) { pen.beginPath(); pen.arc(p.x, p.y, p.r, 0, 7); pen.fill(); }
    if (home) { float(); hang(); }
  }
  /** The drop hangs over the water: it rises 5 px and sinks again in 6 seconds, drawn with the water and not by itself. */
  const hover = (t) => (-2.5 * (1 - Math.cos(t / 6000 * 2 * Math.PI))).toFixed(2);
  function hang() {
    const drop = /** @type {HTMLElement | null} */ (chat.querySelector('#hero .droplet-svg'));
    if (drop) drop.style.transform = calm() ? '' : `translateY(${hover(clock)}px)`;
  }
  function float() {
    const tools = [...$('#homeDock').children];
    if (low) { for (const b of tools) b.style.transform = ''; return; }
    const box = chat.getBoundingClientRect();
    tools.forEach((b, i) => {
      const x = W * PLACES[i], tilt = Math.max(-14, Math.min(14, (at(x + 14) - at(x - 14)) * 3));
      b.style.transform = `translate(${(box.x + x).toFixed(1)}px, ${(box.y + level + at(x)).toFixed(1)}px) rotate(${tilt.toFixed(1)}deg)`;
    });
  }
  /** The water rests when nobody looks: hidden, or another window in front. */
  function run(t) {
    frame = 0;
    if (!(home || cast) || document.hidden || calm()) return;
    const dt = Math.min(50, t - clock || 16);
    clock = t;
    const looked = document.hasFocus();
    if (looked) awake = t;
    step(dt);
    paint();
    if (!energy && !looked && t - awake >= 1500) return;
    // Still water moves two pixels in a second or so. Drawn as often as a fast screen can, it kept a processor core busy.
    if (energy) frame = requestAnimationFrame(run);
    else rest = window.setTimeout(() => { rest = 0; wake(); }, 1000 / 30);
  }
  function wake() { clearTimeout(rest); rest = 0; if (!frame && (home || cast) && !calm()) frame = requestAnimationFrame(run); }
  function splash(x, drops) {
    if (calm()) return;
    poke(x, 7); flash = 1;
    for (let i = 0; i < drops; i++) spray.push({ x: x + (Math.random() - .5) * 26, y: level - 4, vx: (Math.random() - .5) * .34, vy: -.2 - Math.random() * .32, r: 1.2 + Math.random() * 2.6 });
  }

  /** Called while Home is still up: the logo's drop falls into the water, over the chat that is already opening. Nothing waits for it. */
  function send(text) {
    if (!home || cast || calm() || document.hidden || chat.classList.contains('no-orb')) return;
    const box = chat.getBoundingClientRect(), layer = h('div', 'water-cast'), canvas = h('canvas'), words = h('p', '', text.length > 140 ? `${text.slice(0, 140)}…` : text);
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = `left:${box.x}px;top:${box.y}px;width:${W}px;height:${H}px`;
    for (const name of ['--orb', '--sky', '--isle', '--level']) layer.style.setProperty(name, chat.style.getPropertyValue(name));
    words.classList.toggle('long', text.length > 38);
    const slot = h('div', 'hero-orb-slot'), orb = window.DROPsUI.DropletOrb({ size: 'hero' });
    slot.append(orb);
    layer.append(canvas, slot, words);
    document.body.append(layer);
    pen = fitCanvas(canvas);
    const mine = cast = layer, zoom = Number(chat.style.getPropertyValue('--orb')) || 1, fall = (level - Number.parseFloat(chat.style.getPropertyValue('--sky'))) / zoom;
    const end = () => { layer.remove(); if (cast === mine) { cast = null; if (home) size(); } };
    const drop = $('.droplet-svg-wrap', orb), shine = $('.droplet-reflection', orb);
    shine?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' });
    drop.animate([{ transform: 'none', easing: 'ease-out' }, { transform: 'translateY(-14px) scale(1.04)', offset: .3, easing: 'cubic-bezier(.6,0,1,.7)' }, { transform: `translateY(${fall}px) scale(.42, .6)` }], { duration: 560 }).onfinish = () => {
      drop.style.visibility = 'hidden';
      splash(W / 2, 16);
      layer.animate([{ opacity: 1 }, { opacity: 1, offset: .4 }, { opacity: 0 }], { duration: 700, fill: 'forwards' }).onfinish = end;
    };
    setTimeout(end, 2500); // also when the window was hidden half-way
    wake();
  }
  function enter() {
    size();
    if (calm() || cast) return;
    const slot = $('#hero .hero-orb-slot');
    if (!slot || !W) return;
    splash(W / 2, 9);
    slot.animate([{ transform: `translateY(${level - Number.parseFloat(chat.style.getPropertyValue('--sky'))}px) scale(.25)`, opacity: 0 }, { transform: 'translateY(-16px)', opacity: 1, offset: .7 }, { transform: 'none' }], { duration: 900, easing: 'cubic-bezier(.2,.8,.3,1)' });
  }

  function init() {
    chat = $('.chat'); sea = $('#homeSea');
    const input = /** @type {HTMLTextAreaElement} */ ($('#input')), ink = h('canvas').getContext('2d');
    const look = () => {
      const now = document.body.classList.contains('is-home') && !document.body.classList.contains('page-open');
      if (now === home) return;
      home = now;
      input.classList.remove('writing');
      input.style.height = ''; autosize();
      if (home) enter();
    };
    new MutationObserver(look).observe(document.body, { attributeFilter: ['class'] });
    new MutationObserver(() => { if (home) paint(); }).observe(document.documentElement, { attributeFilter: ['data-theme'] });
    new ResizeObserver(size).observe(chat);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    reducedChatMotion.addEventListener('change', () => { if (home) { paint(); wake(); } });
    // Every letter falls on the water where it is written.
    input.addEventListener('input', () => { if (!home) return; ink.font = getComputedStyle(input).font; poke(W / 2 + Math.min(350, W / 2 - 40, ink.measureText(input.value).width / 2), 1.5); });
    let px = 0, py = 0;
    chat.addEventListener('pointermove', (e) => {
      if (!home) return;
      const box = chat.getBoundingClientRect(), x = e.clientX - box.x, y = e.clientY - box.y;
      if (x === px && y === py) return; // the mouse rests, and a tool floated under it
      if (Math.abs(y - level) < 26) poke(x, Math.max(-1, Math.min(1, (y - py) * .09 + Math.abs(x - px) * .012)));
      px = x; py = y;
    });
    sea.addEventListener('pointerdown', (e) => { if (!home || e.offsetY < level - 30) return; e.preventDefault(); poke(e.offsetX, 4); input.focus(); input.classList.add('writing'); });
    // The question stands where you write: a click clears it and shows the caret, leaving brings it back.
    document.addEventListener('pointerdown', (e) => { const el = /** @type {HTMLElement} */ (e.target); if (el.matches?.('#input, #setSearch')) el.classList.add('writing'); });
    document.addEventListener('focusout', (e) => /** @type {HTMLElement} */ (e.target).classList?.remove('writing'));
    home = document.body.classList.contains('is-home');
    size();
  }
  return { init, send, size, hover };
})();
