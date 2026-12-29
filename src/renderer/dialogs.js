// ---------- dialogs ----------
/** Lessons learned: what DROPs remembers from past mistakes. Pending ones are not used until confirmed. */
/** The rules DROPs keeps in mind: a part of the page Activity. */
function lessonsBox() { window.Shell.openPage('activity', 'lessons'); }

/** Dream Mode: the last Morning Brief of this project, and a button to run a cycle now. */
function dreamBox() {
  if (!S.project) { toast('Open a project first.'); return; }
  window.Shell.openPage('activity', 'brief');
}

function confirmBox(title, text, okLabel = 'Continue') {
  return new Promise((res) => {
    const o = h('div', 'overlay center');
    const m = h('div', 'modal'); m.style.width = 'min(460px, 92vw)';
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
    m.innerHTML = `<div class="modal-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn modal-close" title="Close">${icon('x', 'xs')}</button></div><div class="modal-body" style="padding-top:14px;color:var(--text-2);white-space:pre-line">${esc(text)}</div>`;
    const f = h('div', 'modal-foot'); const no = h('button', 'btn', 'Cancel'); const yes = h('button', 'btn primary', okLabel);
    f.append(no, yes); m.appendChild(f); o.appendChild(m); document.body.appendChild(o);
    const release = trapFocus(m);
    const done = (r) => { document.removeEventListener('keydown', onEsc, true); release(); o.remove(); res(r); };
    const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); } };
    document.addEventListener('keydown', onEsc, true);
    no.onclick = () => done(false); $('.modal-close', m).onclick = () => done(false);
    yes.onclick = () => done(true); o.onclick = (e) => { if (e.target === o) done(false); };
    if (/delete|discard|revert|remove|clear|reset/i.test(String(okLabel || ''))) no.focus();
    else yes.focus();
  });
}
let toastTimer;
/** Copies text and shows it on the button itself: a tick for a moment. Every copy button uses this. */
async function copyWithTick(button, text, failed = 'Could not copy.') {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    // Without focus the clipboard API refuses; the older way still works.
    const area = document.createElement('textarea');
    area.value = text; area.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(area); area.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
  }
  if (!ok) { toast(failed); return false; }
  clearTimeout(button._copyTimer);
  button._copyIdle ??= button.innerHTML;
  button.classList.add('copied');
  button.innerHTML = icon('check', 'xs') + 'Copied';
  button._copyTimer = setTimeout(() => { button.innerHTML = button._copyIdle; button.classList.remove('copied'); }, 1500);
  return true;
}
/** Above the message box, never on the words being typed; again when that box changes its height under it. */
function placeToast() {
  const t = $('#toast');
  if (!t || t.hidden) return;
  const box = document.body.classList.contains('is-home') ? null : $('.composer-wrap')?.getBoundingClientRect();
  t.style.bottom = box?.height ? `${Math.max(40, Math.round(innerHeight - box.top + 12))}px` : '';
}
function toast(msg) {
  let t = $('#toast');
  if (!t) { t = h('div', 'toast'); t.id = 'toast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); document.body.appendChild(t); const box = $('.composer-wrap'); if (box) new ResizeObserver(placeToast).observe(box, { box: 'border-box' }); }
  t.textContent = msg; t.hidden = false;
  placeToast();
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2600);
}
