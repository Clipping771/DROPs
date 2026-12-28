/* DROPs renderer — the message box opens itself to choose what DROPs may do, how hard it thinks, and which model it uses. */
'use strict';

const SHEET_DROP = '<svg class="sheet-drop" viewBox="0 0 24 30" aria-hidden="true"><path d="M12 2C9 6.6 3 12.6 3 18.4a9 9 0 0 0 18 0C21 12.6 15 6.6 12 2Z"/></svg>';
/** What the four drops show: reading, changing, running, apps. */
const MODE_CAN = ['Read files', 'Change files', 'Run commands', 'Use apps'];
const MODE_MAY = { 0: 'Never', 1: 'Asks you', 1.5: 'Safe checks alone', 2: 'By itself' };
const LEGACY_MODES = {
  // These two lie between Read only and Sandbox and are on the line while a chat uses them.
  ask: { label: 'Ask first', desc: 'Asks you before it changes a file or runs a command.', can: [2, 1, 1, 1] },
  'auto-edit': { label: 'Auto edit', desc: 'Changes files by itself, and asks you before it runs a command.', can: [2, 2, 1, 1] },
  review: { label: 'Review', can: [2, 0, 0, 0] }, spec: { label: 'Spec-First', can: [2, 0, 0, 0] },
};
/** @type {{kind: string, close: (restoreFocus?: boolean) => void} | null} */
let openSheet = null;

/** Opens `body` inside the message box, above the words; what lies behind it keeps its place. */
function showSheet(kind, label, anchor, body, first) {
  openSheet?.close();
  $('#boxSheet')?.remove();
  const composer = $('#composer'), wrap = $('.composer-wrap');
  if (!anchor?.getClientRects().length || !composer.getClientRects().length) return false;
  const sheet = h('div', `box-sheet ${kind}-sheet`), inner = h('div');
  sheet.id = 'boxSheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', label);
  inner.appendChild(body);
  sheet.appendChild(inner);
  const work = $('#flowWork').offsetHeight;
  wrap.style.height = `${wrap.offsetHeight}px`;
  composer.prepend(sheet);
  const rest = composer.offsetHeight - work;
  const fit = () => {
    if (!anchor.getClientRects().length) { close(); return; }
    const top = ($('.titlebar')?.getBoundingClientRect().bottom || 0) + 8;
    const room = Math.max(120, composer.getBoundingClientRect().bottom - top - rest);
    inner.style.maxHeight = `${room}px`;
    sheet.style.setProperty('--wheel', `${Math.max(92, Math.min(214, room - 150))}px`);
  };
  const listeners = new AbortController();
  function close(restoreFocus = false) {
    if (openSheet?.close !== close) return;
    openSheet = null;
    listeners.abort();
    anchor.setAttribute('aria-expanded', 'false');
    composer.classList.remove('sheet-on');
    document.body.classList.remove('sheet-open');
    sheet.id = '';
    sheet.inert = true;
    sheet.setAttribute('role', 'presentation'); // it is only fading out: no longer a dialog
    const gone = () => { sheet.remove(); if (!openSheet) wrap.style.height = ''; };
    if (reducedChatMotion.matches) gone(); else setTimeout(gone, 420);
    if (restoreFocus) anchor.focus({ preventScroll: true });
  }
  openSheet = { kind, close };
  fit();
  void sheet.offsetHeight; // from closed to open, so that it grows
  composer.classList.add('sheet-on');
  document.body.classList.add('sheet-open');
  anchor.setAttribute('aria-expanded', 'true');
  window.addEventListener('resize', fit, { signal: listeners.signal });
  document.addEventListener('pointerdown', (e) => {
    const target = /** @type {Node} */ (e.target);
    if (!sheet.contains(target) && !anchor.contains(target)) close();
  }, { signal: listeners.signal });
  document.addEventListener('focusin', (e) => { if (e.target === $('#input')) close(); }, { signal: listeners.signal });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close(true);
  }, { capture: true, signal: listeners.signal });
  first()?.focus({ preventScroll: true });
  return true;
}

/**
 * A line with a drop on it: click, drag or arrow keys choose one stop. While it is dragged only `show` is called;
 * `pick` follows when the drop is let go, so that passing over a stop never chooses it.
 */
function dropLine(line, buttons, at, { show, pick }) {
  line.classList.add('sheet-line');
  line.replaceChildren(h('span', 'fill'), ...buttons);
  line.insertAdjacentHTML('beforeend', SHEET_DROP);
  line.style.setProperty('--n', String(buttons.length));
  let chosen = at;
  const set = (i) => {
    at = i;
    line.classList.toggle('none', i < 0);
    line.style.setProperty('--at', String(Math.max(0, i)));
    buttons.forEach((b, k) => { b.setAttribute('aria-checked', String(k === i)); b.tabIndex = k === Math.max(0, i) ? 0 : -1; });
  };
  const choose = (i) => { set(i); show(i); chosen = i; pick(i); };
  const under = (e) => { const r = line.getBoundingClientRect(); return Math.max(0, Math.min(buttons.length - 1, Math.floor((e.clientX - r.x) / r.width * buttons.length))); };
  line.addEventListener('pointerdown', (e) => { if (e.button) return; line.setPointerCapture(e.pointerId); line.classList.add('drag'); set(under(e)); show(at); });
  line.addEventListener('pointermove', (e) => { if (line.hasPointerCapture(e.pointerId) && under(e) !== at) { set(under(e)); show(at); } });
  line.addEventListener('pointerup', () => { if (line.classList.contains('drag')) choose(at); });
  line.addEventListener('pointercancel', () => { set(chosen); show(chosen); });
  line.addEventListener('lostpointercapture', () => line.classList.remove('drag'));
  buttons.forEach((b, i) => { b.addEventListener('click', () => choose(i)); });
  line.addEventListener('keydown', (e) => {
    const to = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: buttons.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (!buttons[to]) return;
    choose(to); buttons[to].focus();
  });
  set(at);
  return (i) => { chosen = i; set(i); };
}

// ---------- what DROPs may do, and how hard it thinks ----------
function openOptsMenu(anchor) {
  if (openSheet?.kind === 'mode') { closeOptsMenu(); return; }
  const efforts = [...$('#effortSel').options].map((o) => o.value);
  const effortLabel = (value) => value === 'xhigh' ? 'Extra high' : value.charAt(0).toUpperCase() + value.slice(1);
  const o = currentOpts(), legacy = LEGACY_MODES[o.mode], onLine = { ...MODES, ...(legacy?.desc && { [o.mode]: legacy }) };
  const keys = Object.keys(MODES);
  if (legacy?.desc) keys.splice(1, 0, o.mode);
  const at = keys.indexOf(['review', 'spec'].includes(o.mode) ? 'plan' : o.mode);
  const body = h('div', 'sheet-in');
  body.innerHTML = `<div class="sheet-top" aria-live="polite"><h3></h3><p></p></div>
    <div class="sheet-can">${MODE_CAN.map((name, i) => `<div><svg viewBox="0 0 24 30" aria-hidden="true"><clipPath id="can-${i}"><path d="M12 2C9 6.6 3 12.6 3 18.4a9 9 0 0 0 18 0C21 12.6 15 6.6 12 2Z"/></clipPath><g clip-path="url(#can-${i})"><path class="water" d="M-12 2q6-2.4 12 0t12 0 12 0 12 0v34h-48z"/></g><path class="rim" d="M12 2C9 6.6 3 12.6 3 18.4a9 9 0 0 0 18 0C21 12.6 15 6.6 12 2Z"/></svg><div><b>${name}</b><span></span></div></div>`).join('')}</div>
    <div class="sheet-modes" role="radiogroup" aria-label="Permission mode"></div>
    <div class="sheet-think"><span class="effort-current"></span><div class="sheet-bars" role="radiogroup" aria-label="Reasoning effort">${efforts.map((e, i) => `<button type="button" role="radio" data-effort="${e}" aria-label="${effortLabel(e)}" title="${esc(`${effortLabel(e)}: ${EFFORT_DESCS[e] || ''}`)}" style="--h:${8 + i * 5}px"></button>`).join('')}</div></div>`;
  const show = (i) => {
    const mode = onLine[keys[i]] || legacy || MODES.plan, old = legacy && !legacy.desc && currentOpts().mode === o.mode && i === at;
    $('h3', body).textContent = old ? legacy.label : mode.label;
    $('.sheet-top p', body).textContent = old ? `This session uses ${legacy.label}.` : mode.desc;
    const can = old ? legacy.can : mode.can;
    $$('.sheet-can > div', body).forEach((el, k) => {
      $('span', el).textContent = MODE_MAY[can[k]];
      $('.water', el).style.transform = `translate(${can[k] * 3}px, ${can[k] === 2 ? -3 : 28 - can[k] * 12.5}px)`;
    });
  };
  const showEffort = () => {
    const now = $('#effortSel').value, at = efforts.indexOf(now);
    $('.effort-current', body).replaceChildren('Thinking: ', h('b', '', effortLabel(now)), `. ${EFFORT_DESCS[now] || ''}.`);
    $$('[data-effort]', body).forEach((b, i) => { b.classList.toggle('in', i <= at); b.setAttribute('aria-checked', String(i === at)); b.tabIndex = i === Math.max(0, at) ? 0 : -1; });
  };
  const buttons = keys.map((key) => { const b = h('button', '', onLine[key].label); b.type = 'button'; b.dataset.mode = key; b.title = onLine[key].detail || onLine[key].desc; b.setAttribute('role', 'radio'); return b; });
  const pick = (i) => { if (currentOpts().mode === keys[i]) return; setMode(keys[i]); persistOpts(); show(i); };
  dropLine($('.sheet-modes', body), buttons, at, { show, pick });
  const setEffort = (value) => { $('#effortSel').value = value; setMode(currentOpts().mode); persistOpts(); showEffort(); };
  $$('[data-effort]', body).forEach((b) => { b.onclick = () => setEffort(b.dataset.effort); });
  $('.sheet-bars', body).addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key], next = efforts[efforts.indexOf($('#effortSel').value) + step];
    if (!step) return;
    e.preventDefault();
    if (next) { setEffort(next); $(`[data-effort="${next}"]`, body).focus(); }
  });
  show(at); showEffort();
  const trigger = anchor?.nodeType === 1 && anchor.getClientRects().length ? anchor : $('#homeModeBtn');
  showSheet('mode', 'What DROPs may do', trigger, body, () => $('.sheet-modes [tabindex="0"]', body));
}
window.openOptsMenu = openOptsMenu;
function closeOptsMenu() { if (openSheet?.kind === 'mode') openSheet.close(); }

// ---------- the model ----------
const WHEEL_ROW = 46;
function openModelMenu(anchor = $('#homeModelBtn')) {
  if (openSheet?.kind === 'model') { openSheet.close(); return; }
  const sel = $('#modelSel');
  /** Every model on one wheel, in the order of the list; turning it moves the drop along the providers. */
  const groups = [...sel.children].filter((el) => el.tagName === 'OPTGROUP' && el.childElementCount);
  const all = groups.flatMap((g, k) => [...g.children].map((o) => ({ k, id: o.value, name: o.textContent, provider: g.label, disabled: o.disabled, note: o.value.startsWith('__') })));
  const body = h('div', 'sheet-in');
  body.innerHTML = `<div class="sheet-find">${icon('search', 'sm')}<input type="text" placeholder="Search all models" aria-label="Search models" spellcheck="false" />
      <button type="button" class="mm-refresh" title="Refresh model catalogs" aria-label="Refresh model catalogs">${icon('refresh', 'sm')}</button>
      <button type="button" class="mm-settings" title="Manage providers" aria-label="Manage providers">${icon('plug', 'sm')}</button></div>
    <div class="sheet-wheel mm-list" role="group" aria-label="Models"></div><p class="sheet-none" role="status" hidden>No matching models</p>
    <div class="sheet-providers" role="radiogroup" aria-label="Providers"></div>`;
  const find = $('input', body), wheel = $('.sheet-wheel', body), line = $('.sheet-providers', body), none = $('.sheet-none', body);
  let rows = [], list = [], bent = [], frame = 0, quiet = 0, provider = 0;
  /** @type {(i: number) => void} */
  let place = () => {};
  const middle = () => Math.max(0, Math.min(rows.length - 1, Math.round(wheel.scrollTop / WHEEL_ROW)));
  const bend = () => {
    frame = 0;
    const mid = middle();
    for (const r of bent) { r.style.removeProperty('--s'); r.style.removeProperty('--o'); r.classList.remove('mid'); }
    bent = rows.slice(Math.max(0, mid - 4), mid + 5);
    for (const r of bent) {
      const d = Math.min(1, Math.abs(rows.indexOf(r) * WHEEL_ROW - wheel.scrollTop) / 112);
      r.style.setProperty('--s', (1 - d * .32).toFixed(3)); r.style.setProperty('--o', (1 - d * .68).toFixed(3));
    }
    rows[mid]?.classList.add('mid');
    if (performance.now() > quiet && list[mid] && list[mid].k !== provider) { provider = list[mid].k; place(provider); }
  };
  const turnTo = (i, smooth) => wheel.scrollTo({ top: Math.max(0, i) * WHEEL_ROW, behavior: smooth && !reducedChatMotion.matches ? 'smooth' : 'instant' });
  const choose = (m) => {
    sel.value = m.id;
    sel.dispatchEvent(new Event('change'));
    if (openSheet?.kind === 'model') openSheet.close(true);
  };
  const fill = (models, at) => {
    list = models; bent = [];
    rows = models.map((m) => {
      const b = h('button', m.note ? 'note' : '');
      b.type = 'button'; b.disabled = m.disabled; b.title = `${m.name} · ${m.provider}`; b.tabIndex = -1;
      if (m.id === sel.value) { b.setAttribute('aria-pressed', 'true'); b.innerHTML = icon('check', 'sm'); }
      b.append(m.name);
      b.onclick = () => choose(m);
      return b;
    });
    wheel.replaceChildren(...rows);
    wheel.hidden = !rows.length; none.hidden = !!rows.length;
    turnTo(at); bend();
  };
  const everything = () => fill(all, all.findIndex((m) => m.id === sel.value));
  const search = () => {
    const q = find.value.trim().toLowerCase();
    if (!q) { everything(); return; }
    fill(all.filter((m) => !m.note && `${m.name} ${m.id} ${m.provider}`.toLowerCase().includes(q)), 0);
  };
  const names = groups.map((g) => {
    const count = [...g.children].filter((o) => !o.value.startsWith('__')).length, b = h('button', '', g.label.replace(/ \(.*\)$/, ''));
    b.type = 'button'; b.title = `${g.label}, ${count} models`; b.setAttribute('role', 'radio');
    return b;
  });
  provider = Math.max(0, all.find((m) => m.id === sel.value)?.k ?? 0);
  place = dropLine(line, names, provider, {
    show: (i) => {
      provider = i; quiet = performance.now() + 700;
      if (find.value) { find.value = ''; everything(); }
      const chosen = all.findIndex((m) => m.k === i && m.id === sel.value);
      turnTo(chosen < 0 ? all.findIndex((m) => m.k === i) : chosen, true);
    },
    pick: () => {},
  });
  wheel.addEventListener('scroll', () => { frame ||= requestAnimationFrame(bend); }, { passive: true });
  find.oninput = search;
  body.addEventListener('keydown', (e) => {
    if (e.target !== find) return;
    if (e.key === 'Enter') { e.preventDefault(); const r = rows[middle()]; (r?.disabled ? rows.find((x) => !x.disabled) : r)?.click(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); turnTo(middle() + (e.key === 'ArrowUp' ? -1 : 1), false); }
  });
  const refresh = $('.mm-refresh', body);
  refresh.onclick = async () => {
    refresh.disabled = true;
    refresh.setAttribute('aria-busy', 'true');
    try {
      await reloadModels(true);
      if (!body.isConnected || openSheet?.kind !== 'model') return;
      const q = find.value;
      openSheet.close();
      openModelMenu(anchor);
      const next = $('#boxSheet input');
      if (next && q) { next.value = q; next.dispatchEvent(new Event('input')); }
    } catch (e) { toast(e.message || 'Could not refresh models'); }
    finally { refresh.disabled = false; refresh.removeAttribute('aria-busy'); }
  };
  $('.mm-settings', body).onclick = () => { openSheet?.close(); Panels.openSettings('providers'); };
  if (showSheet('model', 'Select model', anchor, body, () => find)) everything();
}
window.openModelMenu = openModelMenu;
