/* DROPs renderer — how Settings looks and moves: water on top, sentences with words you can change, and a drop that shows how deep you are. */
'use strict';

window.SettingsView = (() => {
  const RIM = 'M12 2C9 6.6 3 12.6 3 18.4a9 9 0 0 0 18 0C21 12.6 15 6.6 12 2Z';
  let uid = 0;
  /** A word that opens its choices; the list box behind it keeps the value. */
  const pick = (id, name, opts = []) => `<select id="${esc(id)}" data-name="${esc(name)}" hidden>${opts.map(([v, l]) => [v, window.uiText(l)]).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select><button type="button" class="set-word" data-for="${esc(id)}" aria-expanded="false"></button>`;
  /** A word that flips on a click. */
  const flip = (id, name, on, off) => `<button type="button" class="set-word set-flip" id="${esc(id)}" role="switch" aria-checked="false" aria-label="${esc(name)}" data-on="${esc(window.uiText(on))}" data-off="${esc(window.uiText(off))}"></button>`;
  /** A word you type. */
  const field = (id, name, attrs = '') => `<input class="set-word" id="${esc(id)}" aria-label="${esc(name)}" autocomplete="off" spellcheck="false" ${attrs.replace(/placeholder="([^"]*)"/, (_, words) => `placeholder="${window.uiText(words)}"`)}>`;
  /** A sentence in the language of the window: its words that can be changed move to their place in it. */
  const WORD = /<select [^>]*>.*?<\/select><button [^>]*><\/button>|<button [^>]*class="set-word set-flip"[^>]*><\/button>|<input [^>]*>/g;
  const inWords = (text) => {
    const slots = [], key = text.replace(WORD, (slot) => `{${slots.push(slot) - 1}}`), told = window.uiText(key);
    return told === key ? text : told.replace(/\{(\d)\}/g, (_, i) => slots[+i]);
  };
  /** One setting: a sentence, what it means, and its actions. `find` holds more words the search knows it by. */
  const say = (text, more = '', { acts = '', below = '', find = '' } = {}) => {
    // The search finds a setting by its English words too.
    const told = inWords(text);
    if (told !== text) { find += ` ${text.replace(/<[^>]*>/g, ' ')}`; text = told; }
    more = window.uiText(more);
    const drop = /class="set-word set-flip" id="([^"]+)"/.exec(text), clip = `set-drop-${++uid}`;
    return `<div class="set-item" data-find="${esc(find)}">${drop ? `<svg class="set-pour" data-of="${drop[1]}" viewBox="0 0 24 30" aria-hidden="true"><clipPath id="${clip}"><path d="${RIM}"/></clipPath><g clip-path="url(#${clip})"><rect width="24" height="34"/></g><path d="${RIM}"/></svg>` : ''}<p class="set-label">${text}</p>${more ? `<small class="set-more">${more}</small>` : ''}${below}${acts ? `<div class="set-acts">${acts}</div>` : ''}</div>`;
  };

  /**
   * Brings a drawn Settings page to life.
   * @param {any} page
   * @param {(section: string) => void} onSection
   */
  function mount(page, onSection) {
    const scroller = $('.set-scroll', page), body = $('.set-in', page), nav = $('.set-nav', page), rope = $('.set-rope', nav), dive = $('.set-dive', nav), sea = /** @type {HTMLCanvasElement} */ ($('.set-sea', page)), ask = /** @type {HTMLInputElement} */ ($('#setSearch', page));
    const secs = $$('.set-sec', page), stops = $$('[data-nav]', nav), stop = (k) => stops.find((b) => b.dataset.nav === k);
    const listeners = new AbortController(), on = { signal: listeners.signal };
    const calm = () => reducedChatMotion.matches;

    // ---------- words ----------
    const chosen = (sel) => sel.selectedOptions[0]?.textContent.trim() || '';
    function paint() {
      for (const w of $$('[data-for]', page)) {
        const sel = $(`#${w.dataset.for}`, page), text = chosen(sel).split(' · ')[0] || 'choose';
        if (w.textContent !== text) w.textContent = text;
        w.setAttribute('aria-label', `${sel.dataset.name}: ${text}`);
      }
      for (const p of $$('.set-pour', page)) {
        const full = $(`#${p.dataset.of}`, page).classList.contains('on');
        p.classList.toggle('full', full);
        p.parentElement.classList.toggle('is-off', !full);
      }
    }
    let open = null;
    function shut(focus = false) {
      if (!open) return false;
      const { box, word } = open;
      open = null;
      word.setAttribute('aria-expanded', 'false');
      box.classList.remove('on'); box.inert = true;
      setTimeout(() => box.remove(), calm() ? 0 : 400);
      if (focus) word.focus({ preventScroll: true });
      return true;
    }
    function choose(word) {
      const again = open?.word === word;
      shut();
      if (again) return;
      const sel = /** @type {HTMLSelectElement} */ ($(`#${word.dataset.for}`, page)), opts = [...sel.options].filter((o) => !o.hidden && !o.disabled), at = opts.findIndex((o) => o.selected), item = word.closest('.set-item');
      const box = h('div', 'set-open'), inner = h('div'), group = h('div');
      group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', sel.dataset.name);
      const buttons = opts.map((o, i) => { const b = h('button', '', o.textContent.trim()); b.type = 'button'; b.dataset.value = o.value; b.dataset.find = `${o.textContent} ${o.closest('optgroup')?.label || ''}`.toLowerCase(); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(i === at)); return b; });
      const take = (i) => { if (sel.selectedOptions[0] === opts[i]) return; sel.value = opts[i].value; sel.dispatchEvent(new Event('change', { bubbles: true })); paint(); };
      const short = opts.length < 6 && Math.max(...buttons.map((b) => b.textContent.length)) * 7.4 + 12 < item.clientWidth / opts.length;
      const find = !short && (opts.length > 14 || sel.querySelector('optgroup')) ? h('input', 'set-find') : null;
      if (find) { find.type = 'text'; find.placeholder = 'Search'; find.setAttribute('aria-label', `Search: ${sel.dataset.name}`); find.autocomplete = 'off'; inner.append(find); }
      inner.append(group); box.append(inner);
      item.querySelector('.set-label').after(box);
      word.setAttribute('aria-expanded', 'true');
      open = { box, word };
      if (short) dropLine(group, buttons, at, { show() {}, pick: take });
      else wheel(group, buttons, at, take, find);
      void box.offsetHeight;
      box.classList.add('on');
      (find || buttons[Math.max(0, at)])?.focus({ preventScroll: true });
      // All of it in sight, once it has its height.
      const low = word.getBoundingClientRect().bottom + inner.scrollHeight + 24 - scroller.getBoundingClientRect().bottom;
      if (low > 0) scroller.scrollBy({ top: low, behavior: calm() ? 'instant' : 'smooth' });
    }
    function wheel(group, buttons, at, take, find) {
      const ROW = 42;
      let list = buttons, near = [];
      group.className = 'set-wheel';
      group.append(...buttons);
      const turn = () => {
        const mid = group.scrollTop / ROW, from = Math.max(0, Math.floor(mid) - 3);
        for (const b of near) { b.style.removeProperty('--s'); b.style.removeProperty('--o'); }
        near = list.slice(from, from + 8);
        near.forEach((b, k) => { const d = Math.min(3, Math.abs(from + k - mid)); b.style.setProperty('--s', String(Math.max(.62, 1 - d * .17))); b.style.setProperty('--o', String(Math.max(.16, 1 - d * .38))); });
      };
      const mark = (b) => { buttons.forEach((x) => { x.setAttribute('aria-checked', String(x === b)); x.tabIndex = x === b ? 0 : -1; }); };
      const go = (b, smooth = true) => group.scrollTo({ top: Math.max(0, list.indexOf(b)) * ROW, behavior: smooth && !calm() ? 'smooth' : 'instant' });
      const use = (b) => { mark(b); take(buttons.indexOf(b)); go(b); };
      group.addEventListener('scroll', turn);
      group.addEventListener('click', (e) => { const b = buttons.find((x) => x === e.target); if (b) use(b); });
      const step = (e) => {
        const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
        if (!d || (find && e.target === find && !['ArrowDown'].includes(e.key))) return;
        e.preventDefault();
        const from = list.findIndex((b) => b.getAttribute('aria-checked') === 'true'), b = e.target === find ? list[0] : list[Math.max(0, Math.min(list.length - 1, from + d))];
        if (b) { use(b); b.focus({ preventScroll: true }); }
      };
      group.addEventListener('keydown', step); find?.addEventListener('keydown', step);
      find?.addEventListener('input', () => {
        const q = find.value.trim().toLowerCase().split(/\s+/);
        list = buttons.filter((b) => { b.hidden = !q.every((x) => b.dataset.find.includes(x)); return !b.hidden; });
        group.scrollTop = 0; turn();
      });
      mark(buttons[Math.max(0, at)]);
      requestAnimationFrame(() => { go(buttons[Math.max(0, at)], false); turn(); });
    }
    page.addEventListener('click', (e) => {
      const target = /** @type {Element} */ (e.target), word = /** @type {HTMLElement | null} */ (target.closest('[data-for]'));
      if (word) { choose(word); return; }
      if (open && !open.box.contains(target)) shut();
      if (target.closest('.set-flip')) paint();
    });
    page.addEventListener('change', paint);

    // ---------- finding by writing ----------
    const SAME = { colour: 'color', night: 'dark', money: 'cost', price: 'cost', font: 'text size', sleep: 'awake', password: 'key', bangla: 'language', language: 'language' };
    function seek() {
      const q = ask.value.trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean);
      let any = !q;
      shut();
      page.classList.toggle('is-seeking', !!q);
      for (const sec of secs) {
        const whole = sec.querySelector('h2').textContent.toLowerCase().includes(q);
        let hits = 0;
        for (const it of $$('.set-item, .set-key', sec)) {
          const text = `${it.dataset.find || ''} ${it.textContent} ${[...it.querySelectorAll('option, .set-flip')].map((x) => `${x.textContent} ${/** @type {HTMLElement} */ (x).dataset.on || ''} ${/** @type {HTMLElement} */ (x).dataset.off || ''}`).slice(0, 20).join(' ')}`.toLowerCase();
          const hit = whole || words.every((w) => text.includes(w) || (SAME[w] && text.includes(SAME[w])));
          it.classList.toggle('set-hidden', !hit);
          if (hit) hits++;
        }
        sec.classList.toggle('set-hidden', !hits);
        if (hits) any = true;
      }
      const none = $('#setEmpty', page);
      none.hidden = any;
      none.textContent = any ? '' : (none.dataset.words || 'Nothing here is called “{x}”.').replace('{x}', () => ask.value.trim());
      deepen();
    }
    ask.addEventListener('input', () => { poke(W / 2 + Math.min(330, ask.value.length * 8), 1.6); seek(); });

    // ---------- depth ----------
    let now = '', aim = '', aimT = 0;
    function mark(k) {
      if (k === now) return;
      now = k;
      secs.forEach((s) => s.classList.toggle('now', s.dataset.sp === k));
      stops.forEach((b) => { const yes = b.dataset.nav === k; b.classList.toggle('on', yes); if (yes) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
      showStop();
      onSection(k);
    }
    /** In a narrow window the names are one row that scrolls: the open one stays in sight. */
    function showStop() { const b = stop(now); if (b && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = b.offsetLeft - nav.clientWidth / 2 + b.offsetWidth / 2; }
    function deepen() {
      const top = scroller.getBoundingClientRect().top, line = scroller.clientHeight * .36;
      let sec = null, part = 0;
      for (const s of secs) { if (s.classList.contains('set-hidden')) continue; const r = s.getBoundingClientRect(); if (!sec || r.top - top <= line) { sec = s; part = Math.max(0, Math.min(1, (line - r.top + top) / r.height)); } }
      if (!aim && sec) mark(sec.dataset.sp);
      page.classList.toggle('is-under', scroller.scrollTop > level * .4);
      const i = Math.max(0, stops.findIndex((b) => b.dataset.nav === now)), y = (b) => b.offsetTop + b.offsetHeight / 2, a = y(stops[i]), b = stops[i + 1] ? y(stops[i + 1]) : a;
      nav.style.setProperty('--at', `${a + (aim ? 0 : (b - a) * Math.max(0, part - .8) * 3)}px`);
      wake();
    }
    const topOf = (k) => { const s = secs.find((x) => x.dataset.sp === k); return s.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - Number.parseFloat(getComputedStyle(s).scrollMarginTop || '0'); };
    const arrive = () => { clearTimeout(aimT); if (aim) { aim = ''; deepen(); } };
    /** Dives to a section. From the start of Settings, General is simply the surface. */
    function go(k, smooth = true) {
      if (ask.value) { ask.value = ''; seek(); }
      shut();
      mark(k); aim = k;
      const to = k === secs[0].dataset.sp ? 0 : topOf(k), move = smooth && !calm() && Math.abs(to - scroller.scrollTop) > 2;
      scroller.scrollTo({ top: to, behavior: move ? 'smooth' : 'instant' });
      deepen();
      clearTimeout(aimT);
      if (move) aimT = window.setTimeout(arrive, 1200); else requestAnimationFrame(arrive);
    }
    scroller.addEventListener('scroll', deepen, { passive: true });
    scroller.addEventListener('scrollend', arrive);
    for (const type of ['wheel', 'pointerdown', 'keydown']) scroller.addEventListener(type, () => { aim = ''; }, { passive: true });
    stops.forEach((b) => { b.onclick = () => go(b.dataset.nav); });
    dive.addEventListener('pointerdown', (e) => { e.preventDefault(); aim = ''; dive.setPointerCapture(e.pointerId); dive.classList.add('drag'); });
    dive.addEventListener('pointermove', (e) => {
      if (!dive.hasPointerCapture(e.pointerId)) return;
      const y = e.clientY - rope.parentElement.getBoundingClientRect().top;
      const b = stops.filter((x) => x.offsetTop <= y).at(-1) || stops[0], sec = secs.find((s) => s.dataset.sp === b.dataset.nav);
      scroller.scrollTop = topOf(b.dataset.nav) + Math.max(0, Math.min(.99, (y - b.offsetTop) / b.offsetHeight)) * Math.max(0, sec.offsetHeight - 200);
    });
    dive.addEventListener('lostpointercapture', () => dive.classList.remove('drag'));

    // ---------- the water ----------
    const pen = sea.getContext('2d');
    let W = 0, H = 0, level = 0, u = [], v = [], T = 0, frame = 0, energy = 0, rest = 0;
    function size() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      W = scroller.clientWidth; H = scroller.clientHeight;
      if (!W || !H) return;
      level = Math.round(Math.max(172, (H + 58) * .36 - 58));
      body.style.setProperty('--level', `${level}px`);
      sea.width = W * dpr; sea.height = H * dpr;
      pen.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.ceil(W / 6) + 2;
      if (u.length !== n) { u = Array(n).fill(0); v = Array(n).fill(0); }
      if (now) { deepen(); showStop(); }
      paintSea();
    }
    function poke(x, force) {
      if (calm()) return;
      const i = Math.round(x / 6);
      for (let d = -3; d <= 3; d++) if (v[i + d] !== undefined) v[i + d] += force * (1 - Math.abs(d) / 4);
      energy = 1; wake();
    }
    const wave = (x) => (u[Math.max(0, Math.min(u.length - 1, Math.round(x / 6)))] || 0) + (calm() ? 0 : Math.sin(x * .011 + T * .0011) * 1.5 + Math.sin(x * .023 - T * .0008) * .9);
    function paintSea() {
      const dark = document.documentElement.dataset.theme !== 'light', ink = dark ? '235,242,255' : '40,60,110', deep = dark ? '60,120,230' : '70,130,255', c = W / 2, y = level - scroller.scrollTop;
      pen.clearRect(0, 0, W, H);
      const light = Math.max(0, 1 - scroller.scrollTop / (H * 1.5));
      if (light > 0) { const g = pen.createRadialGradient(c, y, 0, c, y, Math.max(420, W * .4)); g.addColorStop(0, `rgba(${deep},${(dark ? .2 : .13) * light})`); g.addColorStop(1, `rgba(${deep},0)`); pen.fillStyle = g; pen.fillRect(0, Math.max(0, y), W, H); }
      if (y < -20) return;
      pen.lineCap = 'round'; pen.lineWidth = 1.4;
      for (let r = 0; r < 5; r++) { const w = (26 + r * 9) * (.55 + .45 * Math.sin(r * 2.7 + T * .0012)), x = c + Math.sin(r * 1.9 + T * .0009) * 7, d = 9 + r * 8; pen.strokeStyle = `rgba(${dark ? '150,195,255' : '50,95,190'},${.24 - r * .035})`; pen.beginPath(); pen.moveTo(x - w, y + d); pen.lineTo(x + w, y + d); pen.stroke(); }
      pen.beginPath();
      for (let x = 0; x <= W + 6; x += 6) pen.lineTo(x, y + wave(x));
      const g = pen.createLinearGradient(0, 0, W, 0);
      for (const [place, alpha] of [[0, .1], [.32, .32], [.5, .95], [.68, .32], [1, .1]]) g.addColorStop(place, `rgba(${ink},${alpha})`);
      pen.strokeStyle = g; pen.lineWidth = 1.3; pen.stroke();
    }
    /** It rests when nobody can see the surface, or another window is in front. */
    function run(t) {
      frame = 0; T = t;
      if (energy) {
        let most = 0;
        for (let s = 0; s < 3; s++) {
          for (let i = 1; i < u.length - 1; i++) v[i] += (u[i - 1] + u[i + 1] - 2 * u[i]) * .24 - u[i] * .0012;
          for (let i = 1; i < u.length - 1; i++) { v[i] *= .988; u[i] += v[i]; most = Math.max(most, Math.abs(u[i])); }
        }
        energy = most > .1 ? 1 : 0;
      }
      paintSea();
      const drop = /** @type {HTMLElement | null} */ ($('.set-orb .droplet-svg', page));
      if (drop) drop.style.transform = calm() ? '' : `translateY(${window.Water.hover(T)}px)`;
      if (!page.isConnected || calm() || !document.hasFocus() || scroller.scrollTop >= level + 40) return;
      // As on Home: a wave as often as the screen can, still water 30 times a second.
      if (energy) frame = requestAnimationFrame(run);
      else rest = window.setTimeout(() => { rest = 0; wake(); }, 1000 / 30);
    }
    function wake() { clearTimeout(rest); rest = 0; if (!frame && page.isConnected) frame = requestAnimationFrame(run); }
    let py = 0;
    scroller.addEventListener('pointermove', (e) => { const y = e.clientY - scroller.getBoundingClientRect().top; if (Math.abs(y - level + scroller.scrollTop) < 24) poke(e.clientX, Math.max(-1, Math.min(1, (y - py) * .09))); py = y; });
    window.addEventListener('focus', wake, on);
    const resized = new ResizeObserver(size), themed = new MutationObserver(paintSea), filled = new MutationObserver(paint);
    resized.observe(scroller);
    themed.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    for (const sel of $$('select', page)) filled.observe(sel, { childList: true });
    size(); paint();
    return {
      paint, go, shut,
      /** After an Escape: true when it only closed the open choice or ended the search. */
      back: () => { if (shut(true)) return true; if (ask.value && document.activeElement === ask) { ask.value = ''; seek(); return true; } return false; },
      stop: () => { listeners.abort(); resized.disconnect(); themed.disconnect(); filled.disconnect(); cancelAnimationFrame(frame); clearTimeout(rest); clearTimeout(aimT); },
    };
  }
  return { pick, flip, field, say, mount };
})();
