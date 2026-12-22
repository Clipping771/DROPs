/* DROPs renderer — startup, composer popups and keyboard shortcuts. */
'use strict';

// ---------- composer popup: slash commands + @ mentions ----------
const Pop = { open: false, items: [], idx: 0, kind: null, start: 0, seq: 0 };
function closePop() { Pop.seq++; Pop.open = false; $('#popup').hidden = true; }
const SPECIAL_MENTIONS = [
  { k: 'git', d: 'Current git status & recent commits', ic: 'branch' },
  { k: 'diff', d: 'Uncommitted git diff changes', ic: 'diff' },
  { k: 'errors', d: 'Project TypeScript/JS errors', ic: 'alert' },
  { k: 'terminal', d: 'Background process output logs', ic: 'terminal' },
  { k: 'codebase', d: 'Relevant files for your prompt', ic: 'search' },
  { k: 'folder:', d: 'List files in a folder (e.g. @folder:src)', ic: 'folder', keepOpen: true },
  { k: 'url:', d: 'Fetch a web page or docs URL', ic: 'globe', keepOpen: true },
];
function drawPop() {
  const p = $('#popup');
  p.hidden = !Pop.open; p.innerHTML = '';
  Pop.items.forEach((it, i) => {
    const d = h('div', 'opt' + (i === Pop.idx ? ' on' : ''));
    if (Pop.kind === 'slash') {
      d.innerHTML = `${icon('slash', 'xs')}<span class="k"></span><span class="d"></span>`;
      $('.k', d).textContent = it.k;
      $('.d', d).textContent = it.d;
    } else if (typeof it === 'object' && it.k) {
      d.innerHTML = `${icon(it.ic || 'sparkle', 'xs')}<span class="k"></span><span class="d"></span>`;
      $('.k', d).textContent = '@' + it.k;
      $('.d', d).textContent = it.d;
    } else {
      d.innerHTML = `${icon('file', 'xs')}<span class="k"></span><span class="d"></span>`;
      $('.k', d).textContent = baseName(it);
      $('.d', d).textContent = it;
    }
    d.onmousedown = (e) => { e.preventDefault(); pickPop(i); };
    p.appendChild(d);
  });
}
function pickPop(i) {
  const t = $('#input');
  if (Pop.kind === 'slash') {
    const c = Pop.items[i];
    // Commands that take arguments ($ARGUMENTS) wait for the user to type them.
    if (c.needsArgs) { t.value = c.k + ' '; closePop(); autosize(); updateComposer(); t.focus(); return; }
    t.value = ''; closePop(); autosize(); updateComposer(); c.run('');
    return;
  }
  const item = Pop.items[i];
  const f = typeof item === 'object' && item.k ? item.k : item;
  const suffix = typeof item === 'object' && item.keepOpen ? '' : ' ';
  t.value = t.value.slice(0, Pop.start) + '@' + f + suffix + t.value.slice(t.selectionStart);
  t.selectionStart = t.selectionEnd = Pop.start + f.length + 1 + suffix.length;
  closePop(); autosize(); updateComposer();
  if (typeof item === 'object' && item.keepOpen) t.focus();
}
function checkPop() {
  const t = $('#input');
  const before = t.value.slice(0, t.selectionStart);
  if (/^\/\S*$/.test(t.value) && t.selectionStart === t.value.length) {
    const q = t.value.toLowerCase();
    Pop.kind = 'slash'; Pop.items = allSlash().filter((c) => c.k.startsWith(q)); Pop.idx = 0; Pop.open = Pop.items.length > 0; drawPop();
    return;
  }
  const m = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (!m) return closePop();
  Pop.kind = 'file'; Pop.start = t.selectionStart - m[1].length - 1;
  const q = m[1].toLowerCase();
  const specials = SPECIAL_MENTIONS.filter((s) => s.k.startsWith(q) && (S.project || s.k === 'url:'));
  if (!S.project) {
    Pop.items = specials; Pop.idx = 0; Pop.open = Pop.items.length > 0; drawPop();
    return;
  }
  const my = ++Pop.seq;
  setTimeout(async () => {
    if (my !== Pop.seq) return;
    const res = await api.searchFiles(S.project, m[1]);
    if (my !== Pop.seq) return;
    Pop.items = [...specials, ...res].slice(0, 12); Pop.idx = 0; Pop.open = Pop.items.length > 0; drawPop();
  }, 80);
}

// ---------- notices at the top (crash after the last run, a new version) ----------
function showBanner(id, html, actions) {
  document.getElementById(id)?.remove();
  const b = h('div', 'top-banner'); b.id = id; b.setAttribute('role', 'status');
  b.innerHTML = `<span class="tb-text">${html}</span><span class="tb-acts"></span>`;
  for (const [label, run, primary] of actions) {
    const btn = h('button', 'btn sm' + (primary ? ' primary' : ' ghost'), label);
    btn.onclick = async () => { if ((await run()) !== false) b.remove(); };
    $('.tb-acts', b).appendChild(btn);
  }
  document.body.appendChild(b);
}
// Errors in this window go to the local crash reports (nothing is uploaded).
window.addEventListener('error', (e) => { api.crashRenderer?.({ message: e.message, stack: e.error?.stack || `${e.filename}:${e.lineno}` }); });
window.addEventListener('unhandledrejection', (e) => { api.crashRenderer?.({ message: String(e.reason?.message || e.reason), stack: e.reason?.stack || '' }); });
async function startupNotices() {
  const c = await api.crashLast?.().catch(() => null);
  if (c) {
    const what = c.kind === 'unclean-exit' ? 'DROPs did not close normally last time.' : `DROPs recorded ${c.count > 1 ? `${c.count} errors` : 'an error'} since you last looked.`;
    showBanner('crashBanner', `${icon('alert', 'sm')}${esc(what)} Your sessions are saved. A report is kept on this computer only.`, [
      ['Open reports', async () => { await api.crashOpenFolder(); await api.crashSeen(); }],
      ['Dismiss', () => api.crashSeen(), true],
    ]);
  }
  api.onUpdate?.((r) => showUpdate(r));
}
function showUpdate(r) {
  const canInstall = !!r.installer && S.info?.platform === 'win32';
  showBanner('updateBanner', `${icon('download', 'sm')}DROPs ${esc(r.version)} is available (you have ${esc(r.current)}).`, [
    ['Later', () => api.updateDismiss(r.version)],
    canInstall ? ['Release notes', () => { api.updateOpen(r.url); return false; }] : null,
    canInstall ? ['Install and restart', installUpdate, true] : ['Download', () => api.updateOpen(r.url), true],
  ].filter(Boolean));
}
// Downloads the installer, checks it, starts it and closes DROPs; on any problem, offers the releases page.
async function installUpdate() {
  toast('Downloading the update…');
  const off = api.onUpdateProgress?.((p) => { if (p.percent >= 0) toast(`Downloading the update… ${p.percent}%`); });
  const r = await api.updateInstall().catch((e) => ({ error: e.message }));
  off?.();
  if (r?.ok) { toast('Starting the installer. DROPs will close.'); return true; }
  toast(`Could not install the update: ${r?.error || 'unknown error'}`);
  if (r?.url) api.updateOpen(r.url);
  return true;
}
async function checkForUpdatesNow() {
  toast('Checking for updates…');
  const r = await api.updateCheck();
  if (r?.error) toast(`Could not check for updates: ${r.error}`);
  else if (r?.available) showUpdate(r);
  else toast(`DROPs is up to date (${S.info?.version || r?.current || ''}).`);
}

// ---------- init ----------
async function init() {
  hydrateIcons();
  S.settings = await api.getSettings();
  const bootModels = [{ id: 'auto', label: 'Auto (cost-optimized)', provider: 'Auto' }];
  if (S.settings.defaultModel && S.settings.defaultModel !== 'auto') {
    const cleanLbl = S.settings.defaultModel.includes(':') ? S.settings.defaultModel.split(':').slice(1).join(':') : S.settings.defaultModel;
    bootModels.push({ id: S.settings.defaultModel, label: cleanLbl, provider: 'Saved' });
  }
  S.info = S.info || {
    models: bootModels,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    theme: S.settings.theme || 'dark',
    platform: 'win32',
  };
  applyThemeAttr(S.settings.theme === 'light' ? 'light' : 'dark');
  fillModelSelect($('#modelSel'));
  if (S.settings.defaultModel) $('#modelSel').value = S.settings.defaultModel;
  for (const e of S.info.efforts) { const o = h('option', '', e); o.value = e; $('#effortSel').appendChild(o); }
  $('#effortSel').value = S.settings.effort || 'high';
  setMode(S.settings.mode || 'ask');
  syncPills();
  applyAppearance(S.settings);
  applySendKey();
  api.onEvent(onEvent);
  api.onBrowserStream?.((ev) => onBrowserStream(ev));
  const resizer = $('#inspResize');
  if (resizer) {
    const drawer = $('#inspector');
    const defaultWidth = 360;
    const maxWidth = () => Math.min(760, window.innerWidth - 32);
    const minWidth = () => Math.min(300, maxWidth());
    const setWidth = (width, persist = false) => {
      const px = Math.round(Math.max(minWidth(), Math.min(maxWidth(), width)));
      drawer.style.setProperty('--details-w', `${px}px`);
      if (persist) { try { localStorage.setItem('drops.insp.w', String(px)); } catch { /* storage unavailable */ } }
    };
    const observer = new ResizeObserver(() => {
      if (!drawer.offsetWidth) return;
      resizer.setAttribute('aria-valuemin', String(minWidth()));
      resizer.setAttribute('aria-valuemax', String(maxWidth()));
      resizer.setAttribute('aria-valuenow', String(drawer.offsetWidth));
    });
    observer.observe(drawer);
    try {
      const savedInspW = Number(localStorage.getItem('drops.insp.w'));
      if (savedInspW > 0 && savedInspW <= 1200) drawer.style.setProperty('--details-w', `${Math.min(760, savedInspW)}px`);
    } catch { /* storage unavailable */ }

    let drag = null;
    let frame = 0;
    const applyDrag = () => {
      frame = 0;
      if (!drag || (!drag.moved && drag.x === drag.startX)) return;
      setWidth(drag.width + drag.startX - drag.x);
      drag.moved = true;
    };
    const finishDrag = (event, released = false) => {
      if (!drag || (event && event.pointerId !== drag.id)) return;
      if (frame) cancelAnimationFrame(frame);
      if (released) drag.x = event.clientX;
      const { id, width, startX, x, moved } = drag;
      frame = 0;
      drag = null;
      if (moved || x !== startX) setWidth(width + startX - x, true);
      resizer.classList.remove('dragging');
      document.body.classList.remove('is-resizing-col');
      if (resizer.hasPointerCapture(id)) resizer.releasePointerCapture(id);
    };
    resizer.addEventListener('pointerdown', (event) => {
      if (drag || !event.isPrimary || event.button !== 0) return;
      drag = { id: event.pointerId, width: drawer.getBoundingClientRect().width, startX: event.clientX, x: event.clientX, moved: false };
      resizer.setPointerCapture(event.pointerId);
      resizer.classList.add('dragging');
      document.body.classList.add('is-resizing-col');
      event.preventDefault();
    });
    resizer.addEventListener('pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      drag.x = event.clientX;
      if (!frame) frame = requestAnimationFrame(applyDrag);
    });
    resizer.addEventListener('pointerup', (event) => finishDrag(event, true));
    resizer.addEventListener('pointercancel', finishDrag);
    resizer.addEventListener('lostpointercapture', finishDrag);
    window.addEventListener('blur', () => finishDrag());
    window.addEventListener('pointermove', (event) => { if (drag && !(event.buttons & 1)) finishDrag(event); }, true); // a missed release
    const reset = () => {
      drawer.style.removeProperty('--details-w');
      try { localStorage.removeItem('drops.insp.w'); } catch { /* storage unavailable */ }
    };
    resizer.addEventListener('dblclick', reset);
    resizer.addEventListener('keydown', (event) => {
      const next = { ArrowLeft: drawer.offsetWidth + 20, ArrowRight: drawer.offsetWidth - 20, Home: defaultWidth }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      if (event.key === 'Home') reset();
      else setWidth(next, true);
    });
  }
  const stageResizer = $('#stageResize');
  if (stageResizer) {
    const layout = $('#body');
    const chat = $('.chat', layout);
    const stage = $('#stagePanel', layout);
    let drag = null;
    let frame = 0;
    try {
      const savedWidth = Number(localStorage.getItem('drops.chat.w'));
      if (savedWidth >= 340 && savedWidth <= 1000) layout.style.setProperty('--chat-w', `${savedWidth}px`);
    } catch { /* storage unavailable */ }

    const applyDrag = () => {
      frame = 0;
      if (!drag) return;
      const { width, startX, latestX, latestY, maxWidth, handle } = drag;
      const nextWidth = Math.max(340, Math.min(maxWidth, width + latestX - startX));
      const offset = nextWidth - width;
      document.body.classList.toggle('is-stage-pointer-away',
        latestX < handle.left + offset || latestX >= handle.right + offset || latestY < handle.top || latestY >= handle.bottom);
      if (offset || drag.moved) {
        layout.style.setProperty('--chat-w', `${nextWidth}px`);
        drag.moved = true;
      }
    };
    const finishDrag = (event, usePosition = false) => {
      if (!drag || (event && event.pointerId !== drag.id)) return;
      if (frame) cancelAnimationFrame(frame);
      if (usePosition) {
        drag.latestX = event.clientX;
        drag.latestY = event.clientY;
      }
      applyDrag();
      const { id, moved } = drag;
      drag = null;
      stageResizer.classList.remove('dragging');
      document.body.classList.remove('is-resizing-stage', 'is-stage-pointer-away');
      if (stageResizer.hasPointerCapture(id)) stageResizer.releasePointerCapture(id);
      if (moved) {
        const width = Math.min(1000, Math.round(chat.getBoundingClientRect().width));
        if (width >= 340) { try { localStorage.setItem('drops.chat.w', String(width)); } catch { /* storage unavailable */ } }
      }
      Panels.fitXtermSoon();
    };

    stageResizer.addEventListener('pointerdown', (event) => {
      if (drag || !event.isPrimary || event.button !== 0) return;
      const width = chat.getBoundingClientRect().width;
      const stageWidth = stage.getBoundingClientRect().width;
      const maxWidth = Math.max(width, Math.min(1000, window.innerWidth * 0.72, width + Math.max(0, stageWidth - 300)));
      drag = {
        id: event.pointerId, startX: event.clientX, latestX: event.clientX, latestY: event.clientY,
        width, maxWidth, handle: stageResizer.getBoundingClientRect(), moved: false,
      };
      stageResizer.setPointerCapture(event.pointerId);
      stageResizer.classList.add('dragging');
      document.body.classList.add('is-resizing-stage');
      event.preventDefault();
    });
    stageResizer.addEventListener('pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      drag.latestX = event.clientX;
      drag.latestY = event.clientY;
      if (!frame) frame = requestAnimationFrame(applyDrag);
    });
    stageResizer.addEventListener('pointerup', (event) => finishDrag(event, true));
    stageResizer.addEventListener('pointercancel', (event) => finishDrag(event));
    stageResizer.addEventListener('lostpointercapture', (event) => finishDrag(event));
    window.addEventListener('blur', () => finishDrag());
    // The release can be missed. The next move with no button held ends the drag, wherever it is; otherwise the
    // whole window stays in "resizing", where no text can be selected.
    window.addEventListener('pointermove', (event) => { if (drag && !(event.buttons & 1)) finishDrag(event); }, true);
    stageResizer.addEventListener('dblclick', () => {
      layout.style.removeProperty('--chat-w');
      try { localStorage.removeItem('drops.chat.w'); } catch { /* storage unavailable */ }
    });
  }
  const sideResizer = $('#sideResize');
  if (sideResizer) {
    let sideDrag = null;
    try {
      const savedSideW = Number(localStorage.getItem('drops.side.w'));
      if (savedSideW >= 240 && savedSideW <= 560) $('#body')?.style.setProperty('--side-custom-w', `${savedSideW}px`);
    } catch { /* ignore */ }
    sideResizer.addEventListener('pointerdown', (e) => {
      if (sideDrag || !e.isPrimary || e.button !== 0) return;
      const width = Math.round($('#sidebar').getBoundingClientRect().width);
      sideDrag = { id: e.pointerId, startX: e.clientX, width };
      sideResizer.setPointerCapture(e.pointerId);
      sideResizer.classList.add('dragging');
      document.body.classList.add('is-resizing-col');
      e.preventDefault();
    });
    sideResizer.addEventListener('pointermove', (e) => {
      if (sideDrag?.id !== e.pointerId) return;
      const maxWidth = Math.min(560, window.innerWidth - 32);
      const w = Math.max(Math.min(240, maxWidth), Math.min(maxWidth, sideDrag.width + Math.round(e.clientX - sideDrag.startX)));
      $('#body')?.style.setProperty('--side-custom-w', `${w}px`);
    });
    const finishSideDrag = (e) => {
      if (sideDrag?.id !== e.pointerId) return;
      sideDrag = null;
      sideResizer.classList.remove('dragging');
      document.body.classList.remove('is-resizing-col');
      const raw = $('#body')?.style.getPropertyValue('--side-custom-w');
      const px = parseInt(raw, 10);
      if (px >= 240) { try { localStorage.setItem('drops.side.w', String(px)); } catch { /* ignore */ } }
      if (sideResizer.hasPointerCapture(e.pointerId)) sideResizer.releasePointerCapture(e.pointerId);
    };
    sideResizer.addEventListener('lostpointercapture', finishSideDrag);
    window.addEventListener('pointermove', (e) => { if (sideDrag && !(e.buttons & 1)) finishSideDrag(e); }, true);
    sideResizer.addEventListener('dblclick', () => {
      $('#body')?.style.removeProperty('--side-custom-w');
      try { localStorage.removeItem('drops.side.w'); } catch { /* ignore */ }
    });
  }
  // Screen readers: a button that shows only an icon gets its tooltip as its name, including buttons
  // added later (the UI is built on the fly).
  const nameIconButtons = (root) => {
    if (root.matches?.('button[title]:not([aria-label]), [role="button"][title]:not([aria-label])') && !root.textContent.trim()) {
      root.setAttribute('aria-label', root.getAttribute('title'));
    }
    for (const b of root.querySelectorAll?.('button[title]:not([aria-label]), [role="button"][title]:not([aria-label])') || []) {
      if (!b.textContent.trim()) b.setAttribute('aria-label', b.getAttribute('title'));
    }
  };
  nameIconButtons(document);
  new MutationObserver((muts) => { for (const m of muts) for (const n of m.addedNodes) if (n instanceof Element && !n.classList.contains('response-preview')) nameIconButtons(n); })
    .observe(document.body, { childList: true, subtree: true });
  api.onSchedule?.((ev) => { toast(`Scheduled task started: ${ev.name}`); Panels.renderSessions(); Panels.renderTasks(); });
  api.onBit?.((ev) => Panels.onBitEvent?.(ev));
  api.onTheme((t) => applyThemeAttr(t));
  api.onMcp((st) => { S.mcp = st; Panels.renderStatus(); });
  api.mcpStatus().then((st) => { S.mcp = st; }).catch(() => {});

  const t = $('#input');
  t.addEventListener('input', () => { autosize(); updateComposer(); checkPop(); });
  $('#queueMessageBtn').onclick = () => send('queue');
  $('#steerMessageBtn').onclick = () => send('steer');
  t.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (Pop.open) {
      if (e.key === 'ArrowDown') { Pop.idx = (Pop.idx + 1) % Pop.items.length; drawPop(); $('#popup .opt.on')?.scrollIntoView({ block: 'nearest' }); e.preventDefault(); return; }
      if (e.key === 'ArrowUp') { Pop.idx = (Pop.idx - 1 + Pop.items.length) % Pop.items.length; drawPop(); $('#popup .opt.on')?.scrollIntoView({ block: 'nearest' }); e.preventDefault(); return; }
      if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) { pickPop(Pop.idx); e.preventDefault(); return; }
      if (e.key === 'Tab' && e.shiftKey) closePop();
      if (e.key === 'Escape') { closePop(); e.preventDefault(); e.stopPropagation(); return; }
    }
    if (recallPrompt(e, t)) { e.preventDefault(); autosize(); updateComposer(); return; }
    // While the agent works: Enter answers immediately in the same session;
    // Ctrl+Enter queues for later; Alt+Enter steers the running turn.
    if (e.key === 'Enter' && !e.shiftKey && currentView()?.busy) {
      e.preventDefault();
      if (e.altKey) send('steer');
      else if (e.ctrlKey) send('queue');
      else send('inline');
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && (sendWithCtrl() ? e.ctrlKey : !e.ctrlKey)) { e.preventDefault(); send(); }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f' &&
        (e.target === t || (e.target instanceof Element && e.target.closest('.thread-wrap'))) && currentView()) {
      e.preventDefault();
      findInConversation(currentView());
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyM' || !e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
    if ($('.modal-backdrop') || $('.palette-backdrop')) return;
    const ae = document.activeElement;
    if (ae && ae.id !== 'input' && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || (ae instanceof HTMLElement && ae.isContentEditable))) return;
    e.preventDefault();
    const modes = ['plan', 'sandbox', 'auto-review', 'yolo'];
    setMode(modes[(modes.indexOf(currentOpts().mode) + 1) % modes.length]);
    persistOpts();
  });
  t.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement !== t) closePop();
  }, 150));
  t.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); files.forEach(addImageFile); }
  });
  const comp = $('#composer');
  comp.addEventListener('dragover', (e) => { e.preventDefault(); comp.classList.add('drag'); });
  comp.addEventListener('dragleave', () => comp.classList.remove('drag'));
  comp.addEventListener('drop', (e) => { e.preventDefault(); comp.classList.remove('drag'); [...e.dataTransfer.files].forEach(addAttachedFile); });
  $('#attachBtn').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = (e) => { [...e.target.files].forEach(addAttachedFile); e.target.value = ''; };

  $('#sendBtn').onclick = () => send();
  (() => {
    const mic = $('#micBtn');
    if (!mic) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const hasRec = Boolean(navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined');
    if (!SR && !hasRec) { mic.hidden = true; return; }
    let rec = null;
    let mediaRec = null;
    let mediaStream = null;
    const voiceLang = () => (S.settings?.uiLanguage === 'bn'
      ? 'bn-BD'
      : (S.settings?.responseLanguage && S.settings.responseLanguage !== 'auto' ? S.settings.responseLanguage : 'en-US'));
    const insertText = (txt) => {
      if (!txt) return;
      const inp = $('#input');
      inp.value = (inp.value ? inp.value + ' ' : '') + txt;
      inp.dispatchEvent(new Event('input'));
      updateComposer();
    };
    const startLocalRecorder = async () => {
      if (!hasRec) { toast('Voice recognition unavailable in this environment'); return; }
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const chunks = [];
        mediaRec = new MediaRecorder(mediaStream);
        mediaRec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
        mediaRec.onstop = async () => {
          mic.classList.remove('on');
          mediaStream?.getTracks().forEach((t) => t.stop());
          mediaStream = null;
          const mimeType = mediaRec?.mimeType || 'audio/webm';
          mediaRec = null;
          const blob = new Blob(chunks, { type: mimeType });
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let bin = '';
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
          const res = await api.transcribeAudio({ base64: btoa(bin), mimeType, lang: voiceLang() });
          if (res?.ok && res.text) insertText(res.text);
          else toast(res?.error || 'Voice transcription failed');
        };
        mic.classList.add('on');
        mediaRec.start();
      } catch {
        toast('Microphone access denied or unavailable');
        mic.classList.remove('on');
        mediaRec = null;
      }
    };
    mic.onclick = () => {
      if (mediaRec) { try { mediaRec.stop(); } catch { /* ignore */ } return; }
      if (rec) { try { rec.stop(); } catch { /* ignore */ } rec = null; mic.classList.remove('on'); return; }
      if (!SR) { startLocalRecorder(); return; }
      try {
        rec = new SR();
        rec.lang = voiceLang();
        rec.continuous = false;
        rec.interimResults = false;
        rec.onresult = (ev) => {
          const txt = [...ev.results].map((r) => r[0]?.transcript || '').join(' ').trim();
          insertText(txt);
        };
        rec.onerror = () => {
          mic.classList.remove('on');
          rec = null;
          startLocalRecorder();
        };
        rec.onend = () => { mic.classList.remove('on'); rec = null; };
        mic.classList.add('on');
        rec.start();
      } catch {
        mic.classList.remove('on');
        rec = null;
        startLocalRecorder();
      }
    };
  })();
  $('#stopBtn').onclick = stopCurrentRun;
  $('#newSessionBtn').onclick = newSession;
  $('#newWorktreeBtn').onclick = newWorktreeSession;
  $('#projectBtn').onclick = pickProject;
  $('#branchBtn').onclick = () => Panels.showSide('scm');
  $('#paletteBtn').onclick = () => Panels.openPalette();
  (() => {
    const moreBtn = $('#moreMenuBtn');
    const moreMenu = $('#moreMenu');
    if (!moreBtn || !moreMenu) return;
    const closeMore = () => { moreMenu.hidden = true; moreBtn.setAttribute('aria-expanded', 'false'); };
    moreBtn.onclick = (e) => {
      e.stopPropagation();
      const next = !moreMenu.hidden;
      moreMenu.hidden = next;
      moreBtn.setAttribute('aria-expanded', next ? 'false' : 'true');
    };
    $('#stageMapBtn').onclick = () => {
      Panels.switchTab('map');
      closeMore();
      moreBtn.focus();
    };
    $('#bitTopBtn').onclick = () => {
      closeMore();
      moreBtn.focus();
      Panels.activateOrCheckBit();
    };
    moreMenu.addEventListener('click', (e) => {
      if ((/** @type {Element} */ (e.target)).closest('button')) setTimeout(closeMore, 0);
    });
    document.addEventListener('mousedown', (e) => {
      if (!moreMenu.hidden && !(/** @type {Element} */ (e.target)).closest('#moreMenu, #moreMenuBtn')) closeMore();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !moreMenu.hidden) { e.stopPropagation(); closeMore(); }
    }, true);
  })();
  if ($('#themeBtn')) $('#themeBtn').onclick = toggleTheme;
  const goHome = () => {
    document.body.classList.remove('menu-open', 'details-open');
    $('.settings-page #closeSettingsTop')?.click();
    S.split = null;
    const empty = [...S.views.values()].find((v) => v.data.projectDir === S.project && !v.data.messages.length && !v.data.archive?.length && !v.busy);
    const next = empty?.id || null;
    if (S.current !== next || !document.body.classList.contains('is-home')) {
      S.current = next;
      showCurrent();
    }
    $('#input')?.focus();
  };
  if ($('#homeBtn')) $('#homeBtn').onclick = goHome;
  if ($('#brandHomeBtn')) $('#brandHomeBtn').onclick = goHome;
  // The same as Ctrl+B. With a toggle of its own the icon opened a menu 2 px wide after Ctrl+B had closed it.
  if ($('#menuBtn')) $('#menuBtn').onclick = () => Panels.toggleSide();
  $('#inspToggle').onclick = () => {
    document.body.classList.toggle('details-open');
    document.body.classList.remove('menu-open');
    if (document.body.classList.contains('details-open')) {
      Panels.renderPlan();
      Panels.renderToolActivity();
      Panels.renderProof();
      $('#inspTabs [aria-selected="true"]')?.focus();
    }
  };
  const rightPanelToggleBtn = $('#rightPanelToggleBtn');
  const syncRightPanelBtn = (hidden) => {
    if (!rightPanelToggleBtn) return;
    rightPanelToggleBtn.setAttribute('aria-pressed', hidden ? 'false' : 'true');
    rightPanelToggleBtn.title = hidden ? 'Show right panel (Ctrl+J)' : 'Hide right panel (Ctrl+J)';
    rightPanelToggleBtn.setAttribute('aria-label', rightPanelToggleBtn.title);
    rightPanelToggleBtn.innerHTML = icon(hidden ? 'panelRightOpen' : 'panelRightClose');
  };
  const toggleStagePanel = (forceHidden, persist = true) => {
    try {
      const hidden = typeof forceHidden === 'boolean'
        ? (document.body.classList.toggle('stage-hidden', forceHidden), forceHidden)
        : document.body.classList.toggle('stage-hidden');
      const cv = typeof currentView === 'function' ? currentView() : null;
      if (persist && cv) cv._userHidPreviewStage = hidden;
      S.stageAuto = false;
      if (hidden) {
        $('#body')?.classList.remove('browser-wide');
        if (S.activeStageTab === 'browser' && $('#browserBody') && !$('#browserBody').hidden && typeof api.browserStream === 'function') {
          Promise.resolve(api.browserStream(cv?.data?.projectDir || S.project || 'default', 'stop')).catch(() => {});
        }
      }
      syncRightPanelBtn(hidden);
    } catch (err) {
      console.error('toggleStagePanel failed:', err);
    }
  };
  window.setStageHidden = (hidden, persist = false) => toggleStagePanel(hidden, persist);
  // Empty at the start, so closed: a tab the user picks or a page the agent opens brings it up.
  document.body.classList.add('stage-hidden');
  syncRightPanelBtn(true);
  if (rightPanelToggleBtn) rightPanelToggleBtn.onclick = () => toggleStagePanel();
  $('#detailsCloseBtn').onclick = () => {
    document.body.classList.remove('details-open');
    $('#moreMenuBtn').focus();
  };
  document.addEventListener('mousedown', (e) => {
    if (document.body.classList.contains('menu-open') && !(/** @type {Element} */ (e.target)).closest('#sidebar, #menuBtn, .overlay')) {
      document.body.classList.remove('menu-open');
    }
    if (document.body.classList.contains('details-open') && !(/** @type {Element} */ (e.target)).closest('#inspector, #inspToggle, .overlay')) {
      document.body.classList.remove('details-open');
    }
  });
  t.addEventListener('focus', () => { $('#heroOrb')?.setState?.('listening'); });
  t.addEventListener('blur', () => { $('#heroOrb')?.setState?.('idle'); });
  if ($('#railSettings')) $('#railSettings').onclick = () => Panels.openSettings();
  if ($('#topSettingsBtn')) $('#topSettingsBtn').onclick = () => Panels.openSettings();
  if ($('#homeSettingsBtn')) $('#homeSettingsBtn').onclick = () => Panels.openSettings();
  if ($('#menuSettingsBtn')) $('#menuSettingsBtn').onclick = () => { document.body.classList.remove('menu-open'); Panels.openSettings(); };
  $('#refreshTree').onclick = () => Panels.loadTree();
  Panels.wireSearchView();
  $('#refreshGit').onclick = () => Panels.refreshGit();
  $$('.rail button[data-view]').forEach((b) => (b.onclick = () => Panels.showSide(b.dataset.view)));
  $$('#sideDrawerTabs button[data-side-tab]').forEach((b) => (b.onclick = () => Panels.showSide(b.dataset.sideTab)));
  const detailsTabs = window.DROPsUI.SegmentedControl({
    items: [
      { id: 'plan', label: 'Overview', panelId: 'planBody' },
      { id: 'tasks', label: 'Tasks', panelId: 'tasksBody' },
      { id: 'problems', label: 'Problems', panelId: 'problemsBody' },
      { id: 'activity', label: 'Activity', panelId: 'activityBody' },
      { id: 'proof', label: 'Proof', panelId: 'proofBody' },
      { id: 'usage', label: 'Usage', panelId: 'usageBody' },
    ],
    onChange: (tab) => Panels.switchTab(tab),
  });
  detailsTabs.setAttribute('aria-label', 'Session details tabs');
  const detailsIcons = { plan: 'layers', tasks: 'list', problems: 'alert', activity: 'history', proof: 'check', usage: 'barChart' };
  detailsTabs.querySelectorAll('[data-seg]').forEach((button) => {
    const tab = button.dataset.seg;
    button.dataset.tab = tab;
    button.insertAdjacentHTML('afterbegin', icon(detailsIcons[tab], 'sm'));
    if (tab === 'tasks' || tab === 'problems') {
      const badge = h('span', 'badge');
      badge.id = `${tab}Badge`;
      badge.hidden = true;
      button.appendChild(badge);
    }
  });
  detailsTabs.id = 'inspTabs';
  $('#inspTabs').replaceWith(detailsTabs);
  $('#modelSel').onchange = async () => {
    const sel = $('#modelSel');
    const prev = sel.dataset.lastModel || sel.value;
    if (sel.value === '__ollama:stopped') {
      sel.value = prev; syncPills();
      toast('Starting Ollama…');
      const r = await api.ollamaStart();
      await reloadModels();
      toast(r.ok ? (r.models ? `Ollama started — ${r.models} local model${r.models > 1 ? 's' : ''} available` : 'Ollama started, but no models yet — run: ollama pull qwen3') : r.error);
      return;
    }
    if (sel.value.startsWith('__')) { sel.value = prev; syncPills(); toast('Select an available model (or add an API key in Settings).'); return; }
    sel.dataset.lastModel = sel.value;
    persistOpts();
  };
  // Refresh the list when the window regains focus, so models from a just-started Ollama show up.
  let lastRefresh = 0;
  window.addEventListener('focus', () => { if (Date.now() - lastRefresh > 4000) { lastRefresh = Date.now(); reloadModels(); } });
  $('#effortSel').onchange = persistOpts;
  $$('#modeSeg button').forEach((b) => (b.onclick = () => { setMode(b.dataset.mode); persistOpts(); }));
  $('#optsBtn').onclick = openOptsMenu;
  // Workspace lenses: IDE, Focus, Studio and Mission Control.
  $$('#lensSeg .lens-btn').forEach((b) => (b.onclick = () => setLens(b.dataset.lens)));
const DEFAULT_SHORTCUTS = [
  { id: 'palette', label: 'Command palette', combo: 'Ctrl+K' },
  { id: 'newSession', label: 'New session', combo: 'Ctrl+N' },
  { id: 'openProject', label: 'Open project', combo: 'Ctrl+O' },
  { id: 'settings', label: 'Settings', combo: 'Ctrl+,' },
  { id: 'toggleSide', label: 'Toggle sidebar', combo: 'Ctrl+B' },
  { id: 'toggleStage', label: 'Toggle right panel', combo: 'Ctrl+J' },
  { id: 'splitView', label: 'Split view (two sessions)', combo: 'Ctrl+\\' },
  { id: 'focusInput', label: 'Focus the message box', combo: 'Ctrl+L' },
  { id: 'toggleTheme', label: 'Light / dark theme', combo: 'Ctrl+Shift+L' },
  { id: 'focusLens', label: 'Focus mode (zen chat)', combo: 'Ctrl+Shift+F' },
  { id: 'studioLens', label: 'Studio mode (wide workbench)', combo: 'Ctrl+Shift+S' },
  { id: 'missionLens', label: 'Mission Control (fleet deck)', combo: 'Ctrl+Shift+M' },
  { id: 'approve', label: 'Approve waiting action', combo: 'Ctrl+Shift+Y' },
];

function formatShortcutEvent(e) {
  const key = String(e.key || '');
  if (!key || ['Control', 'Shift', 'Alt', 'Meta', 'OS'].includes(key)) return '';
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !/^F\d{1,2}$/i.test(key)) return '';
  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  parts.push(key.length === 1 ? key.toUpperCase() : key);
  return parts.join('+');
}

function getShortcutCombo(id) {
  const custom = S.settings?.shortcuts?.[id];
  if (custom) return custom;
  return DEFAULT_SHORTCUTS.find((x) => x.id === id)?.combo || '';
}

function matchesShortcut(e, combo) {
  if (!combo) return false;
  const parts = combo.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
  const key = parts[parts.length - 1];
  const wantCtrl = parts.includes('ctrl');
  const wantAlt = parts.includes('alt');
  const wantShift = parts.includes('shift');
  const wantMeta = parts.includes('meta');
  return !!e.ctrlKey === wantCtrl && !!e.altKey === wantAlt && !!e.shiftKey === wantShift && !!e.metaKey === wantMeta && String(e.key || '').toLowerCase() === key;
}

window.DROPS_SHORTCUTS = { DEFAULT_SHORTCUTS, formatShortcutEvent, getShortcutCombo, matchesShortcut };

  initChatScroll();

  document.addEventListener('keydown', (e) => {
    if (window.__recordingShortcut) return;
    const inTerm = !!(/** @type {Element} */ (e.target))?.closest?.('#termHost, #termBody, .xterm');
    const hit = (id) => matchesShortcut(e, getShortcutCombo(id));
    if (hit('palette') || (e.ctrlKey && !e.altKey && !e.metaKey && e.shiftKey && e.key.toLowerCase() === 'p')) {
      if ((/** @type {Element} */ (e.target))?.closest?.('#editorPane') && hit('palette')) return; // Inside Monaco editor, Ctrl+K opens Inline AI
      e.preventDefault(); Panels.openPalette();
    }
    else if (hit('newSession')) { if (!inTerm) { e.preventDefault(); newSession(); } }
    else if (hit('settings')) { e.preventDefault(); Panels.openSettings(); }
    else if (hit('openProject')) { if (!inTerm) { e.preventDefault(); pickProject(); } }
    else if (hit('splitView')) { if (!inTerm) { e.preventDefault(); if (S.split) setSplit(null); else openSplitPicker(); } }
    else if (hit('toggleSide')) { if (!inTerm) { e.preventDefault(); Panels.toggleSide(); } }
    else if (hit('toggleStage')) { if (!inTerm) { e.preventDefault(); toggleStagePanel(); } }
    else if (hit('toggleTheme')) { e.preventDefault(); toggleTheme(); }
    else if (hit('focusLens')) { e.preventDefault(); setLens(S.lens === 'focus' ? 'default' : 'focus'); }
    else if (hit('studioLens')) { e.preventDefault(); setLens(S.lens === 'studio' ? 'default' : 'studio'); }
    else if (hit('missionLens')) { e.preventDefault(); setLens(S.lens === 'mission' ? 'default' : 'mission'); }
    else if (hit('approve') || (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'a')) {
      const approveBtn = $('#approvalDock .perm-card .btn.primary, #threads .perm-card .btn.primary');
      if (approveBtn) { e.preventDefault(); approveBtn.click(); }
    }
    else if (hit('focusInput')) {
      if (inTerm) return;
      e.preventDefault(); $('#input').focus();
    }
    else if (e.key === 'Escape' && !document.querySelector('.overlay, .settings-page')) {
      if (document.body.classList.contains('menu-open') || document.body.classList.contains('details-open')) {
        const focusInDetails = $('#inspector').contains(document.activeElement);
        document.body.classList.remove('menu-open', 'details-open');
        if (focusInDetails) $('#moreMenuBtn').focus();
        return;
      }
      stopCurrentRun();
    }
  });

  if (S.settings.lastProject && S.settings.restoreLastProject !== false) await setProject(S.settings.lastProject);
  else { await Promise.all([Panels.loadTree(), Panels.renderSessions()]); showCurrent(); }
  Panels.renderStageHeader?.('browser');
  window.applyI18n?.(S.settings.uiLanguage || 'en');
  startupNotices();
  t.focus();
  let notificationQueue = Promise.resolve();
  api.onNotificationSession(({ sessionId, reply }) => {
    notificationQueue = notificationQueue.then(async () => {
      await openSession(sessionId);
      if (!reply) return;
      const view = currentView();
      if (view?.id !== sessionId || !view.data.projectDir || view.data.projectDir !== S.project) {
        throw new Error('The notification’s project or conversation is no longer available.');
      }
      // The user pressed Reply in the OS notification. Send to that chat without touching its draft.
      await doSend(view, reply, [], 'queue');
    }).catch((error) => {
      toast(error.message || 'Could not open this notification.');
      // The reply was typed outside the window, so say there that it did not go through.
      if (reply) notifyDesktop('Your reply was not sent', error.message || 'Open DROPs and try again.', sessionId);
    });
  });
  await api.notificationReady();

  // Load provider/model catalog once in background without blocking UI buttons.
  await reloadModels();
  document.documentElement.dataset.platform = S.info.platform || 'win32';
  applyThemeAttr(S.info.theme || 'dark');
  const desiredModel = currentView()?.data.model || S.settings.defaultModel;
  if (desiredModel) {
    const sel = $('#modelSel');
    if (sel) {
      sel.value = currentView() ? desiredModel : usableModel(desiredModel);
      if (!sel.value) sel.value = usableModel(desiredModel);
    }
  }
  const eff = $('#effortSel');
  if (eff) eff.value = currentView()?.data.effort || S.settings.effort || 'high';
  setMode(currentView()?.data.mode || S.settings.mode || 'ask');
  syncPills();
}
init().catch((err) => {
  console.error('DROPs init failed:', err);
  try { toast?.(`Startup error: ${err?.message || err}`); } catch { /* ignore */ }
});
