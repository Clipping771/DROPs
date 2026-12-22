// ---------- dialogs ----------
/** Lessons learned: what DROPs remembers from past mistakes. Pending ones are not used until confirmed. */
async function lessonsBox() {
  const o = h('div', 'overlay center');
  const m = h('div', 'modal'); m.style.width = 'min(620px, 94vw)';
  m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
  m.innerHTML = `<div class="modal-head"><h2>Lessons learned</h2><button type="button" class="icon-btn modal-close" title="Close">${icon('x', 'xs')}</button></div><div class="modal-body lessons-body"></div>`;
  const body = $('.lessons-body', m);
  const paint = (list) => {
    body.innerHTML = '';
    body.appendChild(h('p', 'muted', 'What you told DROPs to keep in mind (in that project), and what it learned from its own mistakes. Add a rule, or remove one that is wrong.'));
    const addRow = h('div', 'lesson-add');
    addRow.innerHTML = `<input class="input" placeholder="Add a rule (e.g. Always use pnpm instead of npm in monorepos)…"><button type="button" class="btn sm primary">Add rule</button>`;
    const addInp = $('input', addRow), addBtn = $('button', addRow);
    const submitAdd = async () => {
      const txt = addInp.value.trim();
      if (!txt) return;
      const r = await api.lessonsAdd?.(txt);
      if (r?.error) { toast(r.error); return; }
      addInp.value = '';
      paint(r?.list || await api.lessonsList());
      toast('Lesson added');
    };
    addBtn.onclick = submitAdd;
    addInp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); submitAdd(); } };
    body.appendChild(addRow);
    if (!list.length) { body.appendChild(h('div', 'empty', 'No lessons yet.')); return; }
    for (const l of list) {
      const r = h('div', 'lesson-row');
      r.innerHTML = `<span class="chip-st ${l.active ? 'on' : ''}"></span><span class="lt"></span><span class="lm"></span><button class="icon-btn" title="Remove">${icon('trash', 'xs')}</button>`;
      $('.chip-st', r).textContent = l.active ? 'Active' : 'Pending';
      $('.lt', r).textContent = l.text;
      $('.lm', r).textContent = l.source === 'user' ? 'you said this' : `${l.source === 'agent' ? 'active rule' : 'noticed automatically'} · seen ${l.count || 1}×`;
      $('button', r).onclick = async () => paint(await api.lessonsRemove(l.text));
      body.appendChild(r);
    }
  };
  paint(await api.lessonsList());
  const f = h('div', 'modal-foot'); const close = h('button', 'btn primary', 'Done'); f.appendChild(close); m.appendChild(f);
  o.appendChild(m); document.body.appendChild(o);
  const release = trapFocus(m);
  const done = () => { document.removeEventListener('keydown', onEsc, true); release(); o.remove(); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } };
  document.addEventListener('keydown', onEsc, true);
  close.onclick = done; $('.modal-close', m).onclick = done; o.onclick = (e) => { if (e.target === o) done(); };
  close.focus();
}

/** Dream Mode: the last Morning Brief for this project, and a button to run a cycle now. */
async function dreamBox() {
  if (!S.project) { toast('Open a project first.'); return; }
  const project = S.project;
  const o = h('div', 'overlay center');
  const m = h('div', 'modal'); m.style.width = 'min(620px, 94vw)';
  m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', 'Dream Mode');
  m.innerHTML = `<div class="modal-head"><h2>Dream Mode</h2><button type="button" class="icon-btn modal-close" title="Close">${icon('x', 'xs')}</button></div><div class="modal-body dream-body"></div>`;
  const body = $('.dream-body', m);
  const paint = (brief, note = '') => {
    body.replaceChildren();
    body.appendChild(h('p', 'muted', 'While DROPs is open and idle, Dream checks this project about every six hours on a copy: it reruns a flaky-test command, tries a mutation probe, and reviews lessons. It never changes your files.'));
    if (note) body.appendChild(h('p', 'dream-note', note));
    if (!brief) { body.appendChild(h('div', 'empty', 'No Morning Brief yet for this project.')); return; }
    body.appendChild(h('p', 'muted', `Last brief: ${new Date(brief.ts).toLocaleString()}`));
    const ul = h('ul', 'dream-summary');
    for (const line of String(brief.summary || '').split(' | ').filter(Boolean)) ul.appendChild(h('li', '', line));
    body.appendChild(ul);
  };
  paint(await api.dreamBrief(project).catch(() => null));
  const f = h('div', 'modal-foot');
  const run = h('button', 'btn', 'Run now'); run.type = 'button';
  const close = h('button', 'btn primary', 'Done'); close.type = 'button';
  f.append(run, close); m.appendChild(f);
  o.appendChild(m); document.body.appendChild(o);
  const release = trapFocus(m);
  const done = () => { document.removeEventListener('keydown', onEsc, true); release(); o.remove(); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } };
  document.addEventListener('keydown', onEsc, true);
  run.onclick = async () => {
    run.disabled = true; run.textContent = 'Running…';
    try {
      const r = await api.dreamRun(project);
      paint(r?.skipped ? await api.dreamBrief(project) : r, r?.skipped ? `Skipped: ${r.reason}.` : 'Cycle finished.');
    } catch (e) { paint(await api.dreamBrief(project).catch(() => null), `Dream failed: ${e.message}`); }
    run.disabled = false; run.textContent = 'Run now';
  };
  close.onclick = done; $('.modal-close', m).onclick = done; o.onclick = (e) => { if (e.target === o) done(); };
  close.focus();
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
function toast(msg) {
  let t = $('#toast');
  if (!t) { t = h('div', 'toast'); t.id = 'toast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); document.body.appendChild(t); }
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2600);
}
