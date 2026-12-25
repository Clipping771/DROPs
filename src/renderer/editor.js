/* DROPs renderer — Monaco-powered editor pane: open/edit files, review diffs, inline AI edit. */
'use strict';
const Editor = (() => {
  let monacoP = null, monaco = null, editor = null, diffEditor = null, mdPreview = null;
  const tabs = [];
  let active = null;
  const isMarkdown = (rel) => /\.(md|markdown|mdx)$/i.test(String(rel || ''));
  let theme = document.documentElement.dataset.theme || 'dark';
  let diffSideBySide = null; // null = auto by width, true/false = user override
  let minimapOn = false;
  let wordWrapOn = false;
  let ghostOn = true;
  let ghostRegistered = false;
  let hoverRegistered = false;
  let aiSeq = 0;

  const projSlug = () => {
    const raw = String(S.project || 'default');
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) { h ^= raw.charCodeAt(i); h = Math.imul(h, 16777619); }
    return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-32) + '_' + (h >>> 0).toString(36);
  };

  function load() {
    if (monacoP) return monacoP;
    monacoP = new Promise((resolve, reject) => {
      window.MonacoEnvironment = { getWorker: () => new Worker('monaco-worker.js') };
      const loader = /** @type {MonacoLoader} */ (/** @type {unknown} */ (window.require));
      loader.config({ paths: { vs: '../../node_modules/monaco-editor/min/vs' } });
      loader(['vs/editor/editor.main'], () => {
        monaco = window.monaco;
        monaco.editor.defineTheme('drops-dark', {
          base: 'vs-dark',
          inherit: true,
          rules: [],
          colors: {
            'editor.background': '#0b0c0f',
            'editorGutter.background': '#0b0c0f',
            'editorLineNumber.foreground': '#5b6372',
            'diffEditor.insertedTextBackground': '#3fb95020',
            'diffEditor.removedTextBackground': '#f8514920',
            'editor.lineHighlightBackground': '#ffffff07',
          },
        });
        monaco.editor.defineTheme('drops-light', {
          base: 'vs',
          inherit: true,
          rules: [],
          colors: {
            'editor.background': '#ffffff',
            'editorGutter.background': '#ffffff',
            'editorLineNumber.foreground': '#8c959f',
            'diffEditor.insertedTextBackground': '#1a7f371a',
            'diffEditor.removedTextBackground': '#cf222e18',
            'editor.lineHighlightBackground': '#0f172a08',
          },
        });
        if (!ghostRegistered && typeof monaco.languages?.registerInlineCompletionsProvider === 'function') {
          ghostRegistered = true;
          let ghostSeq = 0;
          monaco.languages.registerInlineCompletionsProvider('*', {
            provideInlineCompletions: async (model, position, _ctx, token) => {
              if (!ghostOn || !api.editorComplete) return { items: [] };
              const seq = ++ghostSeq;
              await new Promise((r) => setTimeout(r, 450));
              if (seq !== ghostSeq || token?.isCancellationRequested) return { items: [] };
              const full = model.getValue();
              const off = model.getOffsetAt(position);
              const text = await api.editorComplete({
                rel: active?.rel || '',
                prefix: full.slice(Math.max(0, off - 1500), off),
                suffix: full.slice(off, off + 500),
                model: currentOpts?.().model,
              }).catch(() => '');
              if (!text || seq !== ghostSeq || token?.isCancellationRequested) return { items: [] };
              return { items: [{ insertText: text, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] };
            },
            freeInlineCompletions: () => {},
          });
        }
        if (typeof monaco.languages?.registerHoverProvider === 'function' && !hoverRegistered) {
          hoverRegistered = true;
          for (const lang of ['javascript', 'typescript', 'python', 'go', 'rust']) {
            monaco.languages.registerHoverProvider(lang, {
              provideHover: async (_model, position) => {
                if (!S.project || !active?.rel || !api.lspHover) return null;
                const text = await api.lspHover(S.project, active.rel, position.lineNumber, position.column).catch(() => null);
                if (!text) return null;
                return { contents: [{ value: text }] };
              },
            });
          }
        }
        resolve(monaco);
      }, reject);
    });
    return monacoP;
  }

  const opts = () => ({
    automaticLayout: true,
    fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, monospace",
    fontLigatures: false,
    fontSize: 13,
    lineHeight: 20,
    minimap: { enabled: minimapOn },
    wordWrap: wordWrapOn ? 'on' : 'off',
    scrollBeyondLastLine: false,
    renderLineHighlight: 'line',
    smoothScrolling: true,
    padding: { top: 8 },
    theme: theme === 'dark' ? 'drops-dark' : 'drops-light',
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
    stickyScroll: { enabled: true },
    bracketPairColorization: { enabled: true },
  });

  async function show() {
    if (document.body.classList.contains('page-open')) { showCurrent(); document.body.classList.remove('is-home'); }
    $('#editorPane').hidden = false;
    $('#body').classList.add('has-editor');
    await load();
  }
  function hide() {
    aiSeq++;
    $('#edInlineAi')?.remove();
    $('#edAiReview')?.remove();
    $('#edHunkBar')?.remove();
    $('#editorPane').hidden = true;
    $('#body').classList.remove('has-editor');
  }

  const EXT_BADGES = {
    js: ['JS', 'ext-js'], mjs: ['JS', 'ext-js'], cjs: ['JS', 'ext-js'], jsx: ['JSX', 'ext-js'],
    ts: ['TS', 'ext-ts'], tsx: ['TSX', 'ext-ts'], py: ['PY', 'ext-py'], go: ['GO', 'ext-go'],
    rs: ['RS', 'ext-rs'], css: ['CSS', 'ext-css'], scss: ['SCSS', 'ext-css'],
    html: ['HTML', 'ext-html'], json: ['JSON', 'ext-json'], md: ['MD', 'ext-md'],
  };
  const extBadgeHtml = (rel) => {
    const ext = String(rel || '').split('.').pop().toLowerCase();
    const spec = EXT_BADGES[ext];
    return spec ? `<span class="ed-ext ${spec[1]}">${spec[0]}</span>` : '';
  };

  let dragTabIdx = -1;
  function renderTabs() {
    const bar = $('#edTabs'); bar.innerHTML = '';
    tabs.forEach((t, idx) => {
      const el = h('div', 'ed-tab' + (t === active ? ' on' : ''));
      el.draggable = true;
      el.ondragstart = (e) => { dragTabIdx = idx; e.dataTransfer?.setData('text/plain', t.rel); };
      el.ondragover = (e) => { if (dragTabIdx >= 0 && dragTabIdx !== idx) { e.preventDefault(); el.classList.add('drag-over'); } };
      el.ondragleave = () => el.classList.remove('drag-over');
      el.ondrop = (e) => {
        e.preventDefault(); el.classList.remove('drag-over');
        if (dragTabIdx >= 0 && dragTabIdx !== idx) {
          const [moved] = tabs.splice(dragTabIdx, 1);
          tabs.splice(idx, 0, moved);
          renderTabs();
        }
        dragTabIdx = -1;
      };
      el.innerHTML = `${t.kind === 'diff' ? '<span class="kind">diff</span>' : extBadgeHtml(t.rel)}<span class="t"></span>${t.dirty ? '<span class="dirty"></span>' : ''}<button type="button" class="x" title="Close">${icon('x', 'xs')}</button>`;
      $('.t', el).textContent = baseName(t.rel);
      el.title = t.rel + (t.kind === 'diff' ? ` — ${t.label}` : '');
      el.onclick = (e) => { if (!e.target.closest('.x')) activate(t); };
      clickable(el, `Tab ${baseName(t.rel)}`);
      $('.x', el).onclick = (e) => { e.stopPropagation(); close(t); };
      bar.appendChild(el);
    });
  }

  function updateCursorPos() {
    const posEl = $('#edPos');
    if (!posEl) return;
    if (active?.kind === 'file' && editor) {
      const p = editor.getPosition();
      posEl.textContent = p ? `Ln ${p.lineNumber}, Col ${p.column}` : '';
    } else {
      posEl.textContent = '';
    }
  }

  function effectiveSideBySide() {
    if (diffSideBySide !== null) return diffSideBySide;
    const host = $('#edHost');
    return (host?.clientWidth || 0) > 740;
  }

  function renderBar() {
    const t = active;
    const pathEl = $('#edPath');
    pathEl.innerHTML = '';
    if (t) {
      const parts = String(t.rel || '').replace(/\\/g, '/').split('/').filter(Boolean);
      parts.forEach((seg, i) => {
        if (i > 0) pathEl.appendChild(h('span', 'ed-crumb-sep', '›'));
        const btn = h('button', 'ed-crumb' + (i === parts.length - 1 ? ' last' : ''), seg);
        btn.type = 'button';
        btn.title = i < parts.length - 1 ? 'Show in Files sidebar' : `Copy ${t.rel}`;
        btn.onclick = () => {
          if (i < parts.length - 1) Panels.showSide?.('explorer');
          else { navigator.clipboard.writeText(t.rel); toast(`Copied ${t.rel}`); }
        };
        pathEl.appendChild(btn);
      });
      if (t.kind === 'diff' && t.label) pathEl.appendChild(h('span', 'ed-crumb-sep', `· ${t.label}`));
    }
    const acts = $('#edActions'); acts.innerHTML = '';
    if (!t) return;
    const pos = h('span', 'ed-pos'); pos.id = 'edPos';
    acts.appendChild(pos);
    if (t.kind === 'file') {
      if (isMarkdown(t.rel)) {
        const modeBtn = h('button', `btn sm ${t.previewMode ? 'primary' : 'ghost'}`);
        modeBtn.innerHTML = icon(t.previewMode ? 'fileCode' : 'file', 'xs') + (t.previewMode ? 'Code' : 'Preview');
        modeBtn.title = t.previewMode ? 'Switch to raw Markdown editor' : 'Preview rendered Markdown';
        modeBtn.onclick = () => {
          if (!t.previewMode && editor && active === t) t.viewState = editor.saveViewState();
          t.previewMode = !t.previewMode;
          renderBar();
          mountFor(t);
        };
        acts.append(modeBtn);
      }
      const save = h('button', 'btn sm ghost'); save.innerHTML = icon('save', 'xs') + 'Save'; save.title = 'Save (Ctrl+S)'; save.disabled = !t.dirty; save.onclick = () => saveActive();
      const ai = h('button', 'btn sm ghost'); ai.innerHTML = icon('sparkles', 'xs') + 'AI Edit'; ai.title = 'Inline AI Edit (Ctrl+K)'; ai.onclick = () => openInlineAi();
      const ask = h('button', 'btn sm ghost'); ask.innerHTML = icon('at', 'xs') + 'Mention'; ask.title = 'Mention this file (and selection) in chat'; ask.onclick = () => mentionActive();
      acts.append(ai, ask, save);
    } else {
      const sbs = h('button', 'btn sm ghost');
      const isSbs = effectiveSideBySide();
      sbs.innerHTML = icon('columns', 'xs') + (isSbs ? 'Inline' : 'Split');
      sbs.title = 'Toggle side-by-side vs inline diff';
      sbs.onclick = () => {
        diffSideBySide = !effectiveSideBySide();
        diffEditor?.updateOptions({ renderSideBySide: diffSideBySide });
        renderBar();
      };
      const open = h('button', 'btn sm ghost'); open.innerHTML = icon('fileCode', 'xs') + 'Open file'; open.onclick = () => openFile(t.rel);
      acts.append(sbs, open);
    }
    const moreWrap = h('div', 'ed-more-wrap');
    const moreBtn = h('button', 'btn sm ghost', '⋯');
    moreBtn.type = 'button'; moreBtn.id = 'edMoreBtn'; moreBtn.title = 'Editor options (Wrap, Minimap, Autocomplete, Copy)';
    const menu = h('div', 'ed-more-menu'); menu.hidden = true;
    const addOpt = (label, onState, fn) => {
      const b = h('button', 'ed-more-item' + (onState ? ' on' : ''));
      b.type = 'button';
      b.innerHTML = `<span>${esc(label)}</span>${onState ? '<span class="ed-check">✓</span>' : ''}`;
      b.onclick = () => { menu.hidden = true; fn(); };
      menu.appendChild(b);
    };
    addOpt('Word Wrap', wordWrapOn, () => { wordWrapOn = !wordWrapOn; editor?.updateOptions({ wordWrap: wordWrapOn ? 'on' : 'off' }); diffEditor?.updateOptions({ wordWrap: wordWrapOn ? 'on' : 'off' }); renderBar(); });
    addOpt('Minimap', minimapOn, () => { minimapOn = !minimapOn; editor?.updateOptions({ minimap: { enabled: minimapOn } }); renderBar(); });
    addOpt('Inline Autocomplete', ghostOn, () => { ghostOn = !ghostOn; renderBar(); toast(`Inline autocomplete ${ghostOn ? 'on' : 'off'}`); });
    addOpt('Copy relative path', false, () => { navigator.clipboard.writeText(t.rel); toast(`Copied ${t.rel}`); });
    addOpt('Open in default app', false, () => api.openPath(S.project, t.rel));
    moreBtn.onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
    if (window._edMenuDocClick) document.removeEventListener('click', window._edMenuDocClick);
    window._edMenuDocClick = () => { if (!menu.hidden) menu.hidden = true; };
    document.addEventListener('click', window._edMenuDocClick, { once: false });
    moreWrap.append(moreBtn, menu);
    acts.append(moreWrap);
    updateCursorPos();
  }

  let resizeObsBound = false;
  function mountFor(t) {
    const host = $('#edHost');
    host.querySelector('.loading')?.remove();
    if (!resizeObsBound && typeof ResizeObserver !== 'undefined') {
      resizeObsBound = true;
      new ResizeObserver(() => {
        if (active?.kind === 'diff' && diffEditor && diffSideBySide === null) {
          diffEditor.updateOptions({ renderSideBySide: effectiveSideBySide() });
        }
      }).observe(host);
    }
    if (t.kind === 'file') {
      if (diffEditor) { diffEditor.getContainerDomNode().style.display = 'none'; }
      if (t.previewMode) {
        if (editor) editor.getContainerDomNode().style.display = 'none';
        if (!mdPreview) {
          mdPreview = h('div', 'ed-md-preview md');
          host.appendChild(mdPreview);
        }
        mdPreview.style.display = '';
        const text = t.model?.getValue?.() ?? '';
        if (typeof renderMd === 'function') renderMd(mdPreview, text, true);
        else mdPreview.textContent = text;
        const pos = $('#edPos');
        if (pos) pos.textContent = 'Preview';
        return;
      }
      if (mdPreview) mdPreview.style.display = 'none';
      if (!editor) {
        const div = h('div'); div.style.cssText = 'position:absolute;inset:0'; host.appendChild(div);
        editor = monaco.editor.create(div, { ...opts(), model: null });
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveActive());
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => openInlineAi());
        editor.addCommand(monaco.KeyCode.F12, async () => {
          const pos = editor.getPosition();
          if (!pos || !S.project || !active?.rel || !api.lspDefinition) return;
          const loc = await api.lspDefinition(S.project, active.rel, pos.lineNumber, pos.column).catch(() => null);
          if (loc?.file) openFile(loc.file, loc.line || 1);
          else toast('No LSP definition found');
        });
        editor.onDidChangeCursorPosition(() => updateCursorPos());
      }
      editor.getContainerDomNode().style.display = '';
      editor.setModel(t.model);
      if (t.viewState) editor.restoreViewState(t.viewState);
      updateCursorPos();
      editor.focus();
    } else {
      if (mdPreview) mdPreview.style.display = 'none';
      if (editor) editor.getContainerDomNode().style.display = 'none';
      if (!diffEditor) {
        const div = h('div'); div.style.cssText = 'position:absolute;inset:0'; host.appendChild(div);
        diffEditor = monaco.editor.createDiffEditor(div, { ...opts(), readOnly: false, originalEditable: false, renderSideBySide: effectiveSideBySide(), hideUnchangedRegions: { enabled: true }, renderOverviewRuler: false });
        const modEd = diffEditor.getModifiedEditor?.();
        modEd?.addCommand?.(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveActiveDiff());
      }
      diffEditor.getContainerDomNode().style.display = '';
      diffEditor.updateOptions({ renderSideBySide: effectiveSideBySide() });
      diffEditor.setModel({ original: t.original, modified: t.modified });
      renderHunkBar(t);
    }
  }

  function computeTabHunks(t) {
    if (!t || t.kind !== 'diff' || typeof window.DiffHunks?.computeHunks !== 'function') return [];
    const orig = t.original?.getValue?.() ?? '';
    const mod = t.modified?.getValue?.() ?? '';
    return window.DiffHunks.computeHunks(orig, mod);
  }

  function revealHunkInDiff(hunk) {
    if (!hunk || !diffEditor) return;
    try {
      const modEd = diffEditor.getModifiedEditor?.();
      const line = Math.max(1, Number(hunk.modStart) || 1);
      modEd?.revealLineInCenter?.(line);
      modEd?.setPosition?.({ lineNumber: line, column: 1 });
    } catch { /* ignore */ }
  }

  async function applyHunk(action, indexOverride = undefined) {
    const t = active;
    if (!t || t.kind !== 'diff' || !window.DiffHunks) return { error: 'No active diff tab' };
    const hunks = computeTabHunks(t);
    if (!hunks.length && (action === 'accept' || action === 'reject')) {
      return { ok: true, remainingHunks: 0 };
    }
    const idx = indexOverride !== undefined
      ? indexOverride
      : Math.max(0, Math.min(hunks.length - 1, Number(t.hunkIdx) || 0));

    const origText = t.original.getValue();
    const modText = t.modified.getValue();

    try {
      let res;
      if (S.project && !t.inMemoryOnly && typeof api.diffApplyHunk === 'function') {
        res = await api.diffApplyHunk(S.project, {
          rel: t.rel,
          originalText: origText,
          expectedModifiedText: modText,
          hunkIndex: idx,
          action,
        });
        if (res?.error) {
          toast(`${baseName(t.rel)}: ${res.error}`);
          return res;
        }
      } else {
        if (action === 'accept' || action === 'reject') {
          res = { ok: true, action, ...window.DiffHunks.applyHunkDecision(origText, modText, idx, action) };
          res.remainingHunks = res.hunks.length;
        } else if (action === 'reject-all') {
          res = { ok: true, action, originalText: origText, modifiedText: origText, hunks: [], remainingHunks: 0 };
        } else if (action === 'accept-all') {
          res = { ok: true, action, originalText: modText, modifiedText: modText, hunks: [], remainingHunks: 0 };
        }
      }

      if (res?.ok) {
        t._suppressHunkRefresh = true;
        try {
          if (typeof res.originalText === 'string' && res.originalText !== t.original.getValue()) {
            t.original.setValue(res.originalText);
          }
          if (typeof res.modifiedText === 'string' && res.modifiedText !== t.modified.getValue()) {
            t.modified.setValue(res.modifiedText);
          }
        } finally {
          t._suppressHunkRefresh = false;
        }
        const nextHunks = computeTabHunks(t);
        t.hunkIdx = Math.max(0, Math.min(idx, Math.max(0, nextHunks.length - 1)));
        renderHunkBar(t);
        if (nextHunks[t.hunkIdx]) revealHunkInDiff(nextHunks[t.hunkIdx]);
        // Keep any open file tab for the same path in sync when a hunk is rejected
        if (action === 'reject' || action === 'reject-all') {
          for (const ft of tabs) {
            if (ft.kind === 'file' && ft.rel === t.rel && !ft.dirty && typeof res.modifiedText === 'string') {
              ft.model.setValue(res.modifiedText);
              ft.saved = ft.model.getAlternativeVersionId();
            }
          }
          Panels.refreshGitSoon?.();
        }
      }
      return res;
    } catch (e) {
      const msg = (e.message || String(e)).replace(/^Error invoking remote method[^:]*: (Error: )?/, '');
      toast(`${baseName(t.rel)}: ${msg}`);
      return { error: msg };
    }
  }

  async function saveActiveDiff() {
    const t = active;
    if (!t || t.kind !== 'diff' || !S.project) return;
    try {
      await api.writeFile(S.project, t.rel, t.modified.getValue());
      renderHunkBar(t);
      toast(`Saved ${baseName(t.rel)}`);
      Panels.refreshGitSoon?.();
    } catch (e) {
      toast(`Could not save ${baseName(t.rel)}: ${(e.message || e).replace(/^Error invoking remote method[^:]*: (Error: )?/, '')}`);
    }
  }

  function renderHunkBar(t) {
    $('#edHunkBar')?.remove();
    if (!t || t.kind !== 'diff' || !window.DiffHunks) return;
    const hunks = computeTabHunks(t);
    t.hunkIdx = Math.max(0, Math.min(Number(t.hunkIdx) || 0, Math.max(0, hunks.length - 1)));
    const cur = hunks[t.hunkIdx] || null;

    const bar = h('div', 'ed-hunk-bar');
    bar.id = 'edHunkBar';
    if (!hunks.length) {
      bar.innerHTML = `<span class="ehb-status muted">All hunks reviewed — no differences remaining</span>`;
    } else {
      bar.innerHTML = `
        <span class="ehb-status mono">Hunk <b>${t.hunkIdx + 1}</b> of <b>${hunks.length}</b> <span class="ehb-meta">(<span class="add-n">+${cur.added}</span> <span class="del-n">−${cur.removed}</span> · Ln ${cur.modStart})</span></span>
        <div class="ehb-nav">
          <button type="button" class="btn sm ghost ehb-prev" title="Previous hunk">↑ Prev</button>
          <button type="button" class="btn sm ghost ehb-next" title="Next hunk">↓ Next</button>
        </div>
        <div class="grow"></div>
        <div class="ehb-acts">
          <button type="button" class="btn sm ghost ehb-comment" title="Write a note on the selected diff line for DROPs to fix">Comment</button>
          <button type="button" class="btn sm ghost ehb-reject" title="Revert this hunk to baseline">Reject Hunk</button>
          <button type="button" class="btn sm primary ehb-accept" title="Accept this hunk into baseline">Accept Hunk</button>
          <button type="button" class="btn sm ghost ehb-reject-all" title="Revert all remaining hunks in file">Reject All</button>
          <button type="button" class="btn sm ghost ehb-accept-all" title="Accept all remaining hunks in file">Accept All</button>
        </div>
      `;
      const prevBtn = $('.ehb-prev', bar);
      const nextBtn = $('.ehb-next', bar);
      prevBtn.disabled = hunks.length <= 1;
      nextBtn.disabled = hunks.length <= 1;
      prevBtn.onclick = () => {
        t.hunkIdx = (t.hunkIdx - 1 + hunks.length) % hunks.length;
        renderHunkBar(t);
        revealHunkInDiff(hunks[t.hunkIdx]);
      };
      nextBtn.onclick = () => {
        t.hunkIdx = (t.hunkIdx + 1) % hunks.length;
        renderHunkBar(t);
        revealHunkInDiff(hunks[t.hunkIdx]);
      };
      $('.ehb-comment', bar).onclick = () => {
        const modEd = diffEditor?.getModifiedEditor?.();
        const lineNo = modEd?.getPosition?.()?.lineNumber || cur?.modStart || 1;
        const lineText = modEd?.getModel?.()?.getLineContent?.(lineNo) || '';
        if (typeof openDiffCommentBox === 'function') openDiffCommentBox($('#editorPane'), bar, t.rel, lineNo, lineText);
      };
      $('.ehb-accept', bar).onclick = () => applyHunk('accept', t.hunkIdx);
      $('.ehb-reject', bar).onclick = () => applyHunk('reject', t.hunkIdx);
      $('.ehb-accept-all', bar).onclick = () => applyHunk('accept-all');
      $('.ehb-reject-all', bar).onclick = () => applyHunk('reject-all');
    }
    $('#editorPane').insertBefore(bar, $('#edHost'));
  }

  function activate(t) {
    aiSeq++;
    $('#edInlineAi')?.remove();
    $('#edAiReview')?.remove();
    $('#edHunkBar')?.remove();
    if (active?.kind === 'file' && editor) active.viewState = editor.saveViewState();
    active = t;
    renderTabs(); renderBar();
    if (t) mountFor(t); else hide();
  }

  function detachAndDispose(t) {
    try {
      if (t.kind === 'diff' && diffEditor) {
        const cur = diffEditor.getModel?.();
        if (!cur || cur.original === t.original || cur.modified === t.modified) {
          diffEditor.setModel(null);
        }
      }
      if (t.kind === 'file' && editor && editor.getModel?.() === t.model) {
        editor.setModel(null);
      }
    } catch { /* ignore detach race */ }
    try { t.model?.dispose(); } catch { /* ignore */ }
    try { t.original?.dispose(); } catch { /* ignore */ }
    try { t.modified?.dispose(); } catch { /* ignore */ }
  }

  async function close(t, force = false) {
    if (!force && t.dirty) {
      const ok = typeof confirmBox === 'function'
        ? await confirmBox(`Discard changes to ${baseName(t.rel)}?`, 'Your unsaved edits in this tab will be lost.', 'Discard')
        : confirm(`Discard unsaved changes to ${baseName(t.rel)}?`);
      if (!ok) return;
    }
    const i = tabs.indexOf(t);
    if (i < 0) return;
    tabs.splice(i, 1);
    const wasActive = active === t;
    if (wasActive) active = null;
    detachAndDispose(t);
    if (wasActive) activate(tabs[Math.min(i, tabs.length - 1)] || null);
    else renderTabs();
    if (!tabs.length) hide();
  }

  /** Reads a file to show it; one that can hold secrets (.env, keys) is asked about first. Null when the user says no. */
  async function readAsking(rel) {
    const project = S.project;
    const read = (allow) => api.readFile(project, rel, allow).catch((e) => ({ error: e.message }));
    const r = await read(false);
    if (!r.sensitive) return r;
    return await confirmBox('Open this file?', `${rel} can hold passwords or keys.`, 'Open') ? read(true) : null;
  }

  async function openFile(rel, line = 0, fileOpts = {}) {
    if (!S.project) return;
    rel = rel.replace(/\\/g, '/').replace(/^\.\//, '');
    await show();
    const md = isMarkdown(rel);
    const wantPreview = md && !(line > 0) && fileOpts.preview !== false;
    let t = tabs.find((x) => x.kind === 'file' && x.rel === rel);
    if (!t) {
      const r = await readAsking(rel);
      if (!r) { if (!tabs.length) hide(); return; }
      if (r.error) { toast(`${baseName(rel)}: ${r.error.replace(/^Error invoking remote method[^:]*: (Error: )?/, '')}`); if (!tabs.length) hide(); return; }
      const uri = monaco.Uri.file(`/drops/${projSlug()}/${rel}`);
      const existing = monaco.editor.getModel(uri);
      if (existing) existing.setValue(r.content);
      const model = existing || monaco.editor.createModel(r.content, undefined, uri);
      t = { kind: 'file', rel, model, dirty: false, saved: model.getAlternativeVersionId(), previewMode: wantPreview };
      model.onDidChangeContent(() => { const d = model.getAlternativeVersionId() !== t.saved; if (d !== t.dirty) { t.dirty = d; renderTabs(); renderBar(); } });
      tabs.push(t);
    } else if (md && (line > 0 || fileOpts.preview !== undefined)) {
      t.previewMode = line > 0 ? false : !!fileOpts.preview;
    }
    activate(t);
    if (line && editor && !t.previewMode) { editor.revealLineInCenter(line); editor.setPosition({ lineNumber: line, column: 1 }); updateCursorPos(); }
  }

  async function openDiff(rel, original, modified, label, opts = {}) {
    await show();
    const key = `${label}:${rel}`;
    let t = tabs.find((x) => x.kind === 'diff' && x.key === key);
    const lang = monaco.languages.getLanguages().find((l) => (l.extensions || []).some((e) => rel.toLowerCase().endsWith(e)))?.id;
    if (t) {
      t.inMemoryOnly = !!opts.inMemoryOnly;
      t.hunkIdx = 0;
      t._suppressHunkRefresh = true;
      t.original.setValue(original);
      t.modified.setValue(modified);
      t._suppressHunkRefresh = false;
    } else {
      const origModel = monaco.editor.createModel(original, lang);
      const modModel = monaco.editor.createModel(modified, lang);
      t = { kind: 'diff', key, rel, label, original: origModel, modified: modModel, hunkIdx: 0, inMemoryOnly: !!opts.inMemoryOnly };
      modModel.onDidChangeContent(() => {
        if (!t._suppressHunkRefresh && active === t) renderHunkBar(t);
      });
      tabs.push(t);
    }
    activate(t);
  }
  async function openSessionDiff(rel) {
    const v = currentView();
    if (!v || !S.project) return;
    const b = await api.baseline(v.id, rel);
    const cur = await readAsking(rel);
    if (!cur) return;
    if (!b.found) { const g = await api.gitVersions(S.project, rel); return openDiff(rel, g.original, cur.content || '', 'vs HEAD'); }
    return openDiff(rel, b.content ?? '', cur.content ?? '', 'session changes');
  }
  async function openGitDiff(rel) {
    if (!S.project) return;
    const g = await api.gitVersions(S.project, rel);
    return openDiff(rel, g.original, g.modified, 'vs HEAD');
  }

  async function saveActive() {
    const t = active;
    if (!t || t.kind !== 'file' || !t.dirty) return;
    try {
      await api.writeFile(S.project, t.rel, t.model.getValue());
      t.saved = t.model.getAlternativeVersionId(); t.dirty = false;
      renderTabs(); renderBar();
      toast(`Saved ${baseName(t.rel)}`);
      Panels.refreshGitSoon();
    } catch (e) {
      toast(`Could not save ${baseName(t.rel)}: ${(e.message || e).replace(/^Error invoking remote method[^:]*: (Error: )?/, '')}`);
    }
  }
  function mentionActive() {
    const t = active; if (!t) return;
    const sel = editor?.getSelection();
    let s = `@${t.rel}`;
    if (sel && !sel.isEmpty()) s += `:${sel.startLineNumber}-${sel.endLineNumber}`;
    insertAtCursor(s + ' ');
  }
  async function reloadFile(rel) {
    if (!S.project) return;
    rel = rel.replace(/\\/g, '/');
    for (const t of tabs) {
      if (t.rel !== rel) continue;
      if (t.kind === 'file' && !t.dirty) {
        const r = await api.readFile(S.project, rel, true).catch(() => null);
        if (r?.content != null && r.content !== t.model.getValue()) {
          t.model.setValue(r.content); t.saved = t.model.getAlternativeVersionId(); t.dirty = false;
          if (active === t && t.previewMode && mdPreview) {
            if (typeof renderMd === 'function') renderMd(mdPreview, r.content, true);
            else mdPreview.textContent = r.content;
          }
        }
      } else if (t.kind === 'diff') {
        const r = await api.readFile(S.project, rel, true).catch(() => null);
        if (r?.content != null) t.modified.setValue(r.content);
      }
    }
  }
  async function reloadAll() {
    for (const t of [...tabs]) await reloadFile(t.rel);
  }
  function setTheme(t) { theme = t; if (monaco) monaco.editor.setTheme(t === 'dark' ? 'drops-dark' : 'drops-light'); }
  function closeAll(force = true) {
    if (!force && tabs.some((t) => t.dirty)) { [...tabs].forEach((t) => close(t, false)); return; }
    active = null;
    for (const t of tabs) detachAndDispose(t);
    tabs.length = 0;
    renderTabs();
    hide();
  }

  function showAiReviewBar(prevFullText, deltaInfo) {
    $('#edAiReview')?.remove();
    const rev = h('div', 'ed-ai-review');
    rev.id = 'edAiReview';
    rev.innerHTML = `<span class="grow">Inline AI edit applied <span class="mono">(<span class="add-n">+${Number(deltaInfo.added) || 0}</span> <span class="del-n">−${Number(deltaInfo.removed) || 0}</span> lines)</span></span><button type="button" class="btn sm ghost ed-ai-reject">Reject (Esc)</button><button type="button" class="btn sm primary ed-ai-accept">Accept</button>`;
    const targetTab = active;
    const aiAppliedText = targetTab?.model ? targetTab.model.getValue() : null;
    const finish = (keep) => {
      document.removeEventListener('keydown', onKey, true);
      rev.remove();
      if (!keep && targetTab && targetTab.model && editor) {
        if (aiAppliedText !== null && targetTab.model.getValue() !== aiAppliedText) {
          toast('You edited this file after the AI edit — use Undo (Ctrl+Z) to revert selectively');
        } else {
          editor.executeEdits('inline-ai-revert', [{ range: targetTab.model.getFullModelRange(), text: prevFullText, forceMoveMarkers: true }]);
          toast('Inline AI edit reverted');
        }
      }
      editor?.focus();
    };
    const onKey = (e) => {
      if (!document.body.contains(rev)) { document.removeEventListener('keydown', onKey, true); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    };
    document.addEventListener('keydown', onKey, true);
    $('.ed-ai-accept', rev).onclick = () => finish(true);
    $('.ed-ai-reject', rev).onclick = () => finish(false);
    $('#editorPane').insertBefore(rev, $('#edHost'));
  }

  async function openInlineAi() {
    if (!active || active.kind !== 'file') return;
    if (active.previewMode) { active.previewMode = false; renderBar(); mountFor(active); }
    if (!editor) return;
    $('#edInlineAi')?.remove();
    $('#edAiReview')?.remove();
    const mySeq = ++aiSeq;
    const bar = h('div', 'ed-inline-ai');
    bar.id = 'edInlineAi';
    bar.innerHTML = `<input class="input sm" placeholder="Describe inline edit for selection or file… (Enter to apply, Esc to cancel)" /><button type="button" class="btn primary sm">Apply</button><button type="button" class="icon-btn sm" title="Cancel">${icon('x', 'xs')}</button><div class="ed-ai-err" hidden></div>`;
    const inp = $('input', bar), applyBtn = $('.btn', bar), closeBtn = $('.icon-btn', bar), errBox = $('.ed-ai-err', bar);
    const close = () => { aiSeq++; bar.remove(); editor?.focus(); };
    closeBtn.onclick = close;
    const run = async () => {
      const instruction = inp.value.trim();
      if (!instruction) return;
      errBox.hidden = true; errBox.textContent = '';
      const sel = editor.getSelection();
      const hasSel = sel && !sel.isEmpty();
      const selection = hasSel ? active.model.getValueInRange(sel) : '';
      const range = hasSel ? sel : active.model.getFullModelRange();
      const prevFullText = active.model.getValue();
      const beforeLines = (hasSel ? selection : prevFullText).split('\n').length;
      applyBtn.disabled = true; inp.disabled = true; applyBtn.textContent = 'Editing…';
      try {
        const out = await api.editorInlineAi?.({
          rel: active.rel,
          code: prevFullText,
          selection,
          instruction,
          model: $('#modelSel')?.value,
        });
        if (mySeq !== aiSeq) return; // cancelled while in flight
        if (typeof out === 'string' && out.length) {
          const afterLines = out.split('\n').length;
          editor.executeEdits('inline-ai', [{ range, text: out, forceMoveMarkers: true }]);
          bar.remove();
          showAiReviewBar(prevFullText, {
            added: Math.max(1, afterLines),
            removed: Math.max(1, beforeLines),
          });
        } else {
          errBox.textContent = 'Model returned an empty edit.';
          errBox.hidden = false;
          applyBtn.disabled = false; inp.disabled = false; applyBtn.textContent = 'Apply';
        }
      } catch (e) {
        if (mySeq !== aiSeq) return;
        const msg = (e.message || 'Inline AI failed').replace(/^Error invoking remote method[^:]*: (Error: )?/, '');
        errBox.textContent = msg;
        errBox.hidden = false;
        applyBtn.disabled = false; inp.disabled = false; applyBtn.textContent = 'Apply';
        inp.focus();
      }
    };
    applyBtn.onclick = run;
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); run(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    };
    $('#editorPane').insertBefore(bar, $('#edHost'));
    inp.focus();
  }

  $('#edClose').onclick = () => hide();
  const getDiffState = () => {
    if (!active || active.kind !== 'diff') return null;
    const hunks = computeTabHunks(active);
    return {
      rel: active.rel,
      label: active.label,
      hunkIdx: active.hunkIdx || 0,
      hunkCount: hunks.length,
      hunks,
      original: active.original?.getValue?.() ?? '',
      modified: active.modified?.getValue?.() ?? '',
    };
  };
  return { openFile, openDiff, openSessionDiff, openGitDiff, applyHunk, getDiffState, reloadFile, reloadAll, setTheme, hide, closeAll, isOpen: () => !$('#editorPane').hidden };
})();
