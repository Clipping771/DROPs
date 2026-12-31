/* DROPs renderer — how Settings looks and moves: quiet water on top, one page at a time, and for every setting its name, what it means and its control. */
'use strict';

window.SettingsView = (() => {
  const say = (text) => window.uiText(text);
  /** The words behind a setting in English, so the search knows it in every language. */
  const words = (...texts) => esc(texts.join(' ').replace(/<[^>]*>/g, ' '));
  /** One setting: its name, what it means, and the control. `when` names the switch it belongs to: with that off, it is not shown. */
  const row = (title, text, control, { wide = false, find = '', when = '', status = '', cls = '' } = {}) => `<div class="set-item${wide ? ' wide' : ''}${cls ? ` ${cls}` : ''}" data-find="${words(title, text, find)}"${when ? ` data-when="${when}"` : ''}><div class="set-text"><b class="set-label">${say(title)}</b>${text ? `<p class="set-more">${say(text)}</p>` : ''}${status ? `<span class="set-say" id="${status}" role="status"></span>` : ''}</div>${control}</div>`;
  const options = (opts) => opts.map(([v, l]) => [v, say(l)]).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  /** On or off. */
  const flip = (id, title, text = '', more = {}) => row(title, text, `<button type="button" class="set-flip" id="${esc(id)}" role="switch" aria-checked="false" aria-label="${esc(say(title))}"><span data-on="${esc(say('On'))}" data-off="${esc(say('Off'))}"></span><i></i></button>`, { cls: 'has-flip', ...more });
  const list = (id, title, opts = []) => `<select class="set-box" id="${esc(id)}" aria-label="${esc(say(title))}">${options(opts)}</select>`;
  /** One of many, in a list. */
  const pick = (id, title, text, opts, more = {}) => row(title, text, list(id, title, opts), more);
  /** One of a few, all in sight. The list box behind them keeps the value. */
  const few = (id, title, opts, cls, draw) => `<select id="${esc(id)}" hidden>${options(opts)}</select><div class="${cls}" role="radiogroup" data-for="${esc(id)}" aria-label="${esc(say(title))}">${opts.map((o) => `<button type="button" role="radio" aria-checked="false" data-value="${esc(o[0])}"${draw(o)}</button>`).join('')}</div>`;
  const seg = (id, title, text, opts, more = {}) => row(title, text, `<div>${few(id, title, opts, 'set-seg', ([, l]) => `>${esc(say(l))}`)}</div>`, more);
  const dots = (id, title, text, opts, more = {}) => row(title, text, `<div>${few(id, title, opts, 'set-dots', ([, l, c]) => ` aria-label="${esc(say(l))}" title="${esc(say(l))}" style="--c:${c}">`)}</div>`, more);
  /** Places on one line, each with what it means. */
  const line = (id, title, opts) => `<div class="set-item set-places" data-find="${words(title, 'permission mode', ...opts.flat())}">${few(id, title, opts, 'set-line', ([, l, text]) => `><i></i><b>${esc(say(l))}</b>${esc(say(text))}`)}<span class="set-say" data-now="${esc(id)}"></span></div>`;
  const input = (id, title, attrs = '') => `<input class="set-box" id="${esc(id)}" aria-label="${esc(say(title))}" autocomplete="off" spellcheck="false" ${attrs.replace(/placeholder="([^"]*)"/, (_, w) => `placeholder="${esc(say(w))}"`)}>`;
  /** Something you type; `end` stands behind the field. */
  const field = (id, title, text, attrs = '', { end = '', ...more } = {}) => row(title, text, `<div class="set-adder">${input(id, title, attrs)}${end}</div>`, { wide: true, ...more });
  const num = (id, title, text, attrs, unit, more = {}) => row(title, text, `<label class="set-unit">${input(id, title, `type="number" ${attrs}`)}${say(unit)}</label>`, more);
  const area = (id, title, text, placeholder, { mono = false, rows = 4, after = '', ...more } = {}) => row(title, text, `<div><textarea class="set-box${mono ? ' mono' : ''}" id="${esc(id)}" rows="${rows}" spellcheck="false" aria-label="${esc(say(title))}" placeholder="${esc(say(placeholder))}"></textarea>${after}</div>`, { wide: true, ...more });
  /** Lines of a text, each one as a small sign that can be taken away. */
  const chips = (id, title, text, placeholder, more = {}) => row(title, text, `<div><textarea id="${esc(id)}" hidden></textarea><div class="set-chips" data-chips="${esc(id)}"></div><form class="set-adder" data-add="${esc(id)}">${`<input class="set-box mono" aria-label="${esc(say(title))}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false">`}<button class="set-btn">${say('Add')}</button></form></div>`, { wide: true, ...more });
  const btn = (id, text, cls = '') => `<button type="button" id="${esc(id)}" class="set-btn${cls ? ` ${cls}` : ''}">${say(text)}</button>`;
  const does = (title, text, buttons, more = {}) => row(title, text, `<div class="set-acts">${buttons}</div>`, more);
  /** What most people never need stays folded. */
  const fold = (id, title, note, inside) => `<details class="set-fold" id="${id}"><summary><span>${say(title)}</span>${note.startsWith('<') ? note : `<small>${say(note)}</small>`}</summary><div>${inside}</div></details>`;
  const part = (title) => `<h3>${say(title)}</h3>`;

  /**
   * Brings a drawn Settings page to life.
   * @param {any} page
   * @param {(section: string) => void} onSection
   */
  function mount(page, onSection) {
    const scroller = $('.set-scroll', page), body = $('.set-in', page), nav = $('.set-nav', page), dive = $('.set-dive', nav), sea = /** @type {HTMLCanvasElement} */ ($('.set-sea', page)), ask = /** @type {HTMLInputElement} */ ($('#setSearch', page));
    const secs = $$('.set-sec', page), stops = $$('[data-nav]', nav);
    const listeners = new AbortController(), on = { signal: listeners.signal };
    const calm = () => reducedChatMotion.matches, isOn = (id) => $(`#${id}`, page).classList.contains('on');

    // ---------- what the controls show ----------
    function paint() {
      for (const group of $$('[data-for]', page)) {
        const sel = $(`#${group.dataset.for}`, page), all = $$('[role="radio"]', group), at = all.find((b) => b.dataset.value === sel.value);
        for (const b of all) { b.setAttribute('aria-checked', String(b === at)); b.tabIndex = b === (at || all[0]) ? 0 : -1; }
        // A value from an older version that nobody can choose any more is still named.
        const now = $(`[data-now="${sel.id}"]`, page);
        if (now) now.textContent = at ? '' : `${say('Now:')} ${sel.selectedOptions[0]?.textContent || ''}`;
      }
      for (const el of $$('[data-when]', page)) el.hidden = !isOn(el.dataset.when);
      for (const el of $$('[data-unless]', page)) el.hidden = isOn(el.dataset.unless);
      for (const el of $$('[data-of]', page)) el.classList.toggle('on', isOn(el.dataset.of));
      for (const box of $$('[data-chips]', page)) {
        const lines = linesOf(box.dataset.chips);
        if (box.dataset.drawn === JSON.stringify(lines)) continue;
        box.dataset.drawn = JSON.stringify(lines);
        box.replaceChildren(...lines.map((text, i) => {
          const chip = h('span', 'set-chip', text), gone = h('button', '', '✕');
          gone.type = 'button'; gone.dataset.drop = String(i); gone.setAttribute('aria-label', `${say('Remove')} ${text}`);
          chip.append(gone);
          return chip;
        }));
        if (!lines.length) box.append(h('span', '', say('None yet.')));
      }
      for (const sel of $$('select.set-box', page)) sel.toggleAttribute('data-many', sel.options.length > 14);
    }
    const linesOf = (id) => $(`#${id}`, page).value.split('\n').map((x) => x.trim()).filter(Boolean);
    function write(id, lines) { const el = $(`#${id}`, page); el.value = lines.join('\n'); el.dispatchEvent(new Event('input', { bubbles: true })); paint(); }
    function take(sel, value) { if (sel.value === value) return; sel.value = value; sel.dispatchEvent(new Event('change', { bubbles: true })); paint(); }

    // ---------- a long list, with a field to search it ----------
    let open = null;
    function shut(focus = false) {
      if (!open) return false;
      const { box, sel } = open;
      open = null;
      box.remove(); sel.removeAttribute('aria-expanded');
      if (focus) sel.focus({ preventScroll: true });
      return true;
    }
    function unroll(sel) {
      const again = open?.sel === sel;
      shut();
      if (again) return;
      const box = h('div', 'set-open'), find = h('input', 'set-box set-find'), all = h('div', 'set-list');
      find.type = 'text'; find.placeholder = say('Search'); find.autocomplete = 'off'; find.setAttribute('aria-label', `${say('Search')}: ${sel.getAttribute('aria-label')}`);
      all.setAttribute('role', 'listbox'); all.setAttribute('aria-label', sel.getAttribute('aria-label'));
      let group = '';
      for (const o of [...sel.options].filter((x) => !x.hidden)) {
        const from = o.closest('optgroup')?.label || '', b = h('button', '', o.textContent.trim());
        if (from !== group) { group = from; all.append(h('small', '', from)); }
        b.type = 'button'; b.disabled = o.disabled; b.dataset.value = o.value; b.dataset.words = `${o.textContent} ${from}`.toLowerCase();
        b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(o.selected));
        all.append(b);
      }
      const seen = () => /** @type {HTMLButtonElement[]} */ ($$('button', all)).filter((b) => !b.hidden && !b.disabled);
      const use = (b) => { take(sel, b.dataset.value); shut(true); };
      find.addEventListener('input', () => {
        const q = find.value.trim().toLowerCase().split(/\s+/);
        let name = null;
        for (const el of /** @type {HTMLElement[]} */ ([...all.children])) {
          if (el.tagName === 'SMALL') { name = el; el.hidden = true; continue; }
          el.hidden = !q.every((x) => el.dataset.words.includes(x));
          if (!el.hidden && name) name.hidden = false;
        }
      });
      box.addEventListener('click', (e) => { const b = /** @type {Element} */ (e.target).closest('[role="option"]'); if (b) use(b); });
      box.addEventListener('keydown', (e) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], those = seen();
        if (e.key === 'Enter' && e.target === find) { e.preventDefault(); if (those[0]) use(those[0]); }
        if (!step) return;
        e.preventDefault();
        const i = those.indexOf(/** @type {any} */ (document.activeElement)) + step;
        (i < 0 ? find : those[Math.min(those.length - 1, i)])?.focus();
      });
      box.append(find, all);
      sel.closest('.set-item').append(box);
      sel.setAttribute('aria-expanded', 'true');
      open = { box, sel };
      const at = /** @type {HTMLElement | null} */ ($('[aria-selected="true"]', all));
      if (at) all.scrollTop = at.offsetTop - all.clientHeight / 2;
      find.focus({ preventScroll: true });
      const low = box.getBoundingClientRect().bottom + 24 - scroller.getBoundingClientRect().bottom;
      if (low > 0) scroller.scrollBy({ top: low, behavior: calm() ? 'instant' : 'smooth' });
    }
    const many = (e) => /** @type {HTMLSelectElement | null} */ (/** @type {Element} */ (e.target).closest('select[data-many]'));
    // Closed where the button goes down: the page glides to show the list, so the button can come up over something else.
    page.addEventListener('mousedown', (e) => {
      const sel = many(e);
      if (open && !open.box.contains(/** @type {Node} */ (e.target)) && sel !== open.sel) shut();
      if (sel && !e.button) { e.preventDefault(); unroll(sel); }
    });

    page.addEventListener('click', (e) => {
      const target = /** @type {Element} */ (e.target), stop = /** @type {HTMLElement | null} */ (target.closest('[data-for] [role="radio"]')), gone = /** @type {HTMLElement | null} */ (target.closest('[data-drop]')), to = /** @type {HTMLElement | null} */ (target.closest('[data-goto]'));
      if (stop) take($(`#${/** @type {HTMLElement} */ (stop.parentElement).dataset.for}`, page), stop.dataset.value);
      else if (gone) {
        const box = /** @type {HTMLElement} */ (gone.closest('[data-chips]')), id = box.dataset.chips;
        write(id, linesOf(id).filter((_, i) => i !== Number(gone.dataset.drop)));
        $(`[data-add="${id}"] input`, page).focus({ preventScroll: true });
      } else if (to) go(to.dataset.goto);
      else if (target.closest('.set-flip')) paint();
    });
    page.addEventListener('keydown', (e) => {
      const sel = many(e), stop = /** @type {HTMLElement} */ (e.target).closest('[data-for] [role="radio"]'), step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (sel && [' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); unroll(sel); }
      else if (stop && step) {
        e.preventDefault();
        const all = $$('[role="radio"]', /** @type {any} */ (stop.parentElement)), next = all[(all.indexOf(stop) + step + all.length) % all.length];
        next.focus(); next.click();
      }
    });
    page.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = /** @type {HTMLElement} */ (e.target).dataset.add, box = id && $('input', e.target), text = box?.value.trim();
      if (!text) return;
      box.value = '';
      if (!linesOf(id).includes(text)) write(id, [...linesOf(id), text]);
    });
    page.addEventListener('change', paint);

    // ---------- finding by writing ----------
    const SAME = { colour: 'color', night: 'dark', money: 'cost', price: 'cost', font: 'text size', sleep: 'awake', password: 'key', bangla: 'language', language: 'language' };
    let folds = null;
    function seek() {
      const q = ask.value.trim().toLowerCase(), wanted = q.split(/\s+/).filter(Boolean), all = /** @type {HTMLDetailsElement[]} */ ($$('.set-fold', page));
      let any = !q;
      shut();
      page.classList.toggle('is-seeking', !!q);
      if (q) folds ||= all.map((d) => d.open);
      for (const sec of secs) {
        const name = sec.querySelector('h2').textContent, whole = name.toLowerCase().includes(q);
        sec.querySelector('.set-goto').textContent = `${name} ›`;
        let hits = 0;
        for (const it of $$('.set-item, .set-key', sec)) {
          const text = `${it.dataset.find || ''} ${it.textContent}`.toLowerCase();
          const hit = whole || wanted.every((w) => text.includes(w) || (SAME[w] && text.includes(SAME[w])));
          it.classList.toggle('set-hidden', !hit);
          if (hit && !it.closest('[hidden]')) hits++;
        }
        sec.classList.toggle('set-hidden', !hits);
        if (hits) any = true;
      }
      all.forEach((d, i) => {
        const hit = !q || !!d.querySelector('.set-item:not(.set-hidden, [hidden])');
        d.classList.toggle('set-hidden', !hit);
        d.open = q ? hit : folds ? folds[i] : d.open;
      });
      if (!q) folds = null;
      const none = $('#setEmpty', page);
      none.hidden = any;
      none.textContent = any ? '' : (none.dataset.words || 'Nothing here is called “{x}”.').replace('{x}', () => ask.value.trim());
      showStop();
    }
    ask.addEventListener('input', () => { poke(W / 2 + Math.min(330, ask.value.length * 8), 1.6); seek(); });

    // ---------- one page at a time ----------
    let now = '';
    function showStop() {
      for (const b of stops) {
        const yes = b.dataset.nav === now && !ask.value.trim();
        b.classList.toggle('on', yes);
        if (!yes) { b.removeAttribute('aria-current'); continue; }
        b.setAttribute('aria-current', 'page');
        dive.style.transform = `translateY(${b.offsetTop + 8}px)`;
        // In a narrow window the names are one row that scrolls: the open one stays in sight.
        if (nav.scrollWidth > nav.clientWidth) nav.scrollLeft = b.offsetLeft - nav.clientWidth / 2 + b.offsetWidth / 2;
      }
    }
    function go(k, move = true) {
      if (ask.value) { ask.value = ''; seek(); }
      shut();
      now = k;
      for (const s of secs) s.classList.toggle('now', s.dataset.sp === k);
      showStop(); onSection(k);
      const top = level - 24;
      if (scroller.scrollTop > top) scroller.scrollTop = top;
      if (move) poke(W / 2, 4);
      wake();
    }
    stops.forEach((b) => { b.onclick = () => go(b.dataset.nav); });
    scroller.addEventListener('scroll', () => wake(), { passive: true });

    // ---------- the water ----------
    const pen = sea.getContext('2d');
    let W = 0, H = 0, level = 0, u = [], v = [], T = 0, frame = 0, energy = 0, rest = 0;
    function size() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      W = scroller.clientWidth; H = scroller.clientHeight;
      if (!W || !H) return;
      level = H < 500 ? 150 : 212;
      body.style.setProperty('--level', `${level}px`);
      sea.width = W * dpr; sea.height = H * dpr;
      pen.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.ceil(W / 6) + 2;
      if (u.length !== n) { u = Array(n).fill(0); v = Array(n).fill(0); }
      if (now) showStop();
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
    const sun = () => { $('#setSun', page).textContent = say(document.documentElement.dataset.theme === 'light' ? 'Dark' : 'Light'); };
    let py = 0;
    scroller.addEventListener('pointermove', (e) => { const y = e.clientY - scroller.getBoundingClientRect().top; if (y !== py && Math.abs(y - level + scroller.scrollTop) < 24) poke(e.clientX, Math.max(-1, Math.min(1, (y - py) * .09))); py = y; });
    window.addEventListener('focus', wake, on);
    const resized = new ResizeObserver(size), themed = new MutationObserver(() => { sun(); paintSea(); }), filled = new MutationObserver(paint);
    resized.observe(scroller);
    themed.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    for (const sel of $$('select', page)) filled.observe(sel, { childList: true });
    size(); paint(); sun();
    return {
      paint, go, shut,
      /** Shows a setting wherever it is, and puts the cursor in it. */
      reveal: (el) => { go(el.closest('.set-sec').dataset.sp); const fold = el.closest('details'); if (fold) fold.open = true; el.focus({ preventScroll: true }); el.scrollIntoView({ behavior: calm() ? 'instant' : 'smooth', block: 'center' }); },
      /** After an Escape: true when it only closed an open list or ended the search. */
      back: () => { if (shut(true)) return true; if (ask.value) { ask.value = ''; seek(); return true; } return false; },
      stop: () => { listeners.abort(); resized.disconnect(); themed.disconnect(); filled.disconnect(); cancelAnimationFrame(frame); clearTimeout(rest); },
    };
  }
  return { row, flip, pick, seg, dots, line, list, input, field, num, area, chips, btn, does, fold, part, mount };
})();
