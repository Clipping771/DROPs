/* DROPs renderer — the terminal tabs and the background process list. Moved out of panels.js unchanged. */
'use strict';
const Terminals = (() => {
  let termRunning = false, termShellLabel = 'Shell', termCwd = '', termHistory = [], termHistIdx = -1, termHooked = false;
  let xtermInst = null, xtermFit = null, xtermResizeObs = null, xtermFitFrame = 0;
  let termLayoutKey = '';
  const termStarts = new Map();

  function xtermTheme(mode = S.theme || 'dark') {
    if (mode === 'light') {
      return {
        background: '#f5f5f7',
        foreground: '#1d1d1f',
        cursor: '#1d1d1f',
        cursorAccent: '#ffffff',
        selectionBackground: 'rgba(0, 0, 0, 0.12)',
        black: '#1d1d1f',
        red: '#cf222e',
        green: '#1a7f37',
        yellow: '#9a6700',
        blue: '#0969da',
        magenta: '#8250df',
        cyan: '#0e7490',
        white: '#6e6e73',
        brightBlack: '#86868b',
        brightRed: '#cf222e',
        brightGreen: '#1a7f37',
        brightYellow: '#9a6700',
        brightBlue: '#0969da',
        brightMagenta: '#8250df',
        brightCyan: '#0e7490',
        brightWhite: '#1d1d1f',
      };
    }
    return {
      background: '#000000',
      foreground: '#f5f5f7',
      cursor: '#f5f5f7',
      cursorAccent: '#111114',
      selectionBackground: 'rgba(255, 255, 255, 0.14)',
      black: '#000000',
      red: '#ed9b9a',
      green: '#86c5a5',
      yellow: '#d4b784',
      blue: '#98b6e4',
      magenta: '#c6a8d9',
      cyan: '#8fc5c9',
      white: '#f5f5f7',
      brightBlack: '#6e6e73',
      brightRed: '#ffc0bf',
      brightGreen: '#abe2c6',
      brightYellow: '#edcf9b',
      brightBlue: '#b7cef3',
      brightMagenta: '#dfc2ee',
      brightCyan: '#b0e0e3',
      brightWhite: '#ffffff',
    };
  }

  function syncTermTheme(mode = S.theme || 'dark') {
    for (const tab of termTabs.values()) {
      if (tab.terminal) tab.terminal.options.theme = xtermTheme(mode);
    }
  }

  function fitXtermSoon() {
    if (xtermFitFrame || !xtermInst || !xtermFit || $('#termBody').hidden || $('#stageResize')?.classList.contains('dragging')) return;
    xtermFitFrame = requestAnimationFrame(() => {
      xtermFitFrame = 0;
      try {
        const host = $('#termXtermHost');
        if (!host?.offsetParent || !xtermInst || !xtermFit || $('#stageResize')?.classList.contains('dragging')) return;
        xtermFit.fit();
        if (termRunning && xtermInst.cols && xtermInst.rows) {
          api.termResize?.(xtermInst.cols, xtermInst.rows, activeTermId).catch(() => {});
        }
      } catch { /* ignore fit when hidden */ }
    });
  }

  const makeTermTab = (id, title) => ({ id, title, chunks: [], size: 0, running: false, cwd: '', backend: '', label: 'Shell' });
  const termTabs = new Map([['t1', makeTermTab('t1', 'Shell 1')]]);
  let activeTermId = 't1';
  const curTerm = () => termTabs.get(activeTermId) || termTabs.values().next().value;

  function appendTermOutput(tab, text) {
    if (!text) return;
    tab.chunks.push(text);
    tab.size += text.length;
    if (tab.size > 100000 || tab.chunks.length > 1024) {
      const tail = tab.chunks.join('').slice(-80000);
      tab.chunks = [tail];
      tab.size = tail.length;
    }
    if (tab.terminal) {
      tab.terminal.write(text);
    } else if (tab.id === activeTermId) {
      const pre = $('#termLiveOut');
      if (pre && !pre.hidden && pre.offsetParent) {
        pre.textContent = tab.chunks.join('').slice(-20000);
        pre.scrollTop = pre.scrollHeight;
      }
    }
  }

  function ensureTermHook() {
    if (termHooked) return;
    termHooked = true;
    api.onTermData?.((payload) => {
      const id = typeof payload === 'object' && payload ? String(payload.id || activeTermId) : activeTermId;
      const str = String(typeof payload === 'object' && payload ? payload.text : (payload || ''));
      const tab = termTabs.get(id);
      if (!tab) return;
      appendTermOutput(tab, str);
      if (/\[terminal exited:/.test(str)) {
        tab.running = false;
        if (tab.id === activeTermId) { termRunning = false; syncTermHeadUi(); }
      }
    });
  }
  function syncTermHeadUi() {
    const card = $('#termLiveCard');
    if (!card) return;
    $('.state', card)?.classList.toggle('on', termRunning);
    const startBtn = $('.term-start', card);
    if (startBtn) startBtn.textContent = termRunning ? 'Stop' : 'Start shell';
    $('.term-int', card).disabled = !termRunning;
    const meta = $('.term-meta', card);
    if (meta) {
      meta.textContent = `${termShellLabel}${S.project ? ' · ' + baseName(S.project) : ''}`;
      meta.title = termCwd || S.project || '';
    }
  }
  function renderBgProcs() {
    let listBox = $('#bgProcList');
    if (!listBox || $('#termBody').hidden) return;
    listBox.innerHTML = '';
    const v = currentView();
    const procs = v ? [...v.procs.values()] : [];
    const running = procs.filter((p) => p.running).length;
    if ($('#procBadge')) { $('#procBadge').hidden = !running; $('#procBadge').textContent = running; }
    for (const p of procs.slice().reverse()) {
      const d = h('div', 'proc'); d.dataset.id = p.id;
      const head = h('div', 'proc-head');
      head.innerHTML = `<span class="state ${p.running ? 'on' : ''}"></span><b class="grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></b><span class="meta muted mono">${p.running ? 'running' : `exit ${esc(String(p.code ?? ''))}`}</span>`;
      $('b', head).textContent = `${p.id} · ${p.name}`; head.title = p.command;
      const cp = h('button', 'btn ghost sm'); cp.type = 'button'; cp.innerHTML = icon('copy', 'xs'); cp.title = 'Copy process output';
      cp.onclick = () => copyWithTick(cp, p.out || '');
      head.appendChild(cp);
      if (p.running) { const s = h('button', 'btn sm'); s.type = 'button'; s.innerHTML = icon('square', 'xs') + 'Stop'; s.onclick = () => api.procStop(v.id, p.id); head.appendChild(s); }
      const pre = h('pre'); pre.textContent = (p.out || '').slice(-20000);
      d.append(head, pre); listBox.appendChild(d);
      if (!p.out) api.procOutput(v.id, p.id).then((o) => { if (o) { p.out = o; pre.textContent = o.slice(-20000); pre.scrollTop = pre.scrollHeight; } });
      setTimeout(() => (pre.scrollTop = pre.scrollHeight));
    }
  }

  function renderProcs() {
    ensureTermHook();
    const box = $('#termBody');
    if (box.hidden) return;
    const tab = curTerm();
    termRunning = tab.running;
    termCwd = tab.cwd;
    termShellLabel = tab.label || 'Shell';
    if (termRunning && termCwd && S.project && termCwd.toLowerCase() !== S.project.toLowerCase()) {
      termRunning = tab.running = false;
      termCwd = tab.cwd = '';
    }
    const layoutKey = JSON.stringify([S.project, activeTermId, [...termTabs.keys()]]);
    if (layoutKey === termLayoutKey && $('#termLiveCard', box)) {
      syncTermHeadUi();
      renderBgProcs();
      fitXtermSoon();
      return;
    }
    termLayoutKey = layoutKey;
    xtermInst = null;
    xtermFit = null;
    box.replaceChildren();
    const hasXtermLib = typeof window.Terminal === 'function';
    const termCard = h('div', 'term-card');
    termCard.id = 'termLiveCard';
    termCard.innerHTML = `
      <div class="term-toolbar"><div class="term-tabs" id="termTabsBar" role="group" aria-label="Terminal sessions"></div>
        <div class="term-session-head">
          <div class="term-session-label"><span class="state ${termRunning ? 'on' : ''}" aria-hidden="true"></span><span class="term-meta"></span></div>
          <div class="term-actions" role="group" aria-label="Terminal actions">
            <button type="button" class="ui-icon-btn term-int" title="Interrupt (Ctrl+C)" aria-label="Interrupt shell">${icon('square', 'xs')}</button>
            <button type="button" class="ui-icon-btn term-copy" title="Copy terminal output" aria-label="Copy terminal output">${icon('copy', 'xs')}</button>
            <button type="button" class="ui-icon-btn term-clear" title="Clear terminal output" aria-label="Clear terminal output">${icon('trash', 'xs')}</button>
            <button type="button" class="btn sm term-start">${termRunning ? 'Stop' : 'Start shell'}</button>
          </div>
        </div>
      </div>
      <div class="term-workspace">
        <div class="term-xterm-host" id="termXtermHost" ${hasXtermLib ? '' : 'hidden'}></div>
        <pre class="term-live" id="termLiveOut" ${hasXtermLib ? 'hidden' : ''}></pre>
        <div class="term-in-row"><span class="term-dollar" aria-hidden="true">$</span><input class="term-in mono" aria-label="Shell command" placeholder="npm test, git status" spellcheck="false" autocomplete="off" /></div>
      </div>
    `;
    const tabBar = $('#termTabsBar', termCard);
    let dragTermId = null;
    for (const t of termTabs.values()) {
      const tb = h('div', 'term-tab' + (t.id === activeTermId ? ' on' : ''));
      tb.dataset.tid = t.id;
      tb.draggable = true;
      tb.ondragstart = (e) => { dragTermId = t.id; e.dataTransfer?.setData('text/plain', t.id); };
      tb.ondragover = (e) => { if (dragTermId && dragTermId !== t.id) { e.preventDefault(); tb.classList.add('drag-over'); } };
      tb.ondragleave = () => tb.classList.remove('drag-over');
      tb.ondrop = (e) => {
        e.preventDefault(); tb.classList.remove('drag-over');
        if (!dragTermId || dragTermId === t.id) return;
        const entries = [...termTabs.entries()];
        const from = entries.findIndex(([k]) => k === dragTermId), to = entries.findIndex(([k]) => k === t.id);
        if (from >= 0 && to >= 0) {
          const [moved] = entries.splice(from, 1);
          entries.splice(to, 0, moved);
          termTabs.clear();
          for (const [k, v] of entries) termTabs.set(k, v);
          renderProcs();
        }
        dragTermId = null;
      };
      const lbl = h('button', 'term-tab-select', t.title);
      lbl.type = 'button';
      lbl.setAttribute('aria-pressed', String(t.id === activeTermId));
      lbl.onclick = () => {
        if (activeTermId === t.id) return;
        activeTermId = t.id;
        renderProcs();
        $('#termTabsBar .term-tab.on .term-tab-select')?.focus();
      };
      tb.appendChild(lbl);
      if (termTabs.size > 1) {
        const x = h('button', 'tx');
        x.type = 'button';
        x.innerHTML = icon('x', 'xs');
        x.title = `Close ${t.title}`;
        x.setAttribute('aria-label', x.title);
        x.onclick = async (ev) => {
          ev.stopPropagation();
          await api.termClose?.(t.id).catch(() => {});
          t.terminal?.dispose();
          termTabs.delete(t.id);
          if (activeTermId === t.id) activeTermId = termTabs.keys().next().value;
          renderProcs();
          $('#termTabsBar .term-tab.on .term-tab-select')?.focus();
        };
        tb.appendChild(x);
      }
      tabBar.appendChild(tb);
    }
    const addTermBtn = h('button', 'btn ghost sm term-add');
    addTermBtn.type = 'button';
    addTermBtn.innerHTML = icon('plus', 'xs') + '<span>New shell</span>';
    addTermBtn.title = 'New terminal tab';
    addTermBtn.onclick = async () => {
      const project = S.project;
      addTermBtn.disabled = true;
      try {
        const r = await api.termCreate(project || undefined, { start: false });
        termTabs.set(r.id, makeTermTab(r.id, r.title));
        activeTermId = r.id;
        renderProcs();
        if (project && S.project === project) $('#termLiveCard .term-start')?.click();
        else $('#termTabsBar .term-tab.on .term-tab-select')?.focus();
      } catch (error) { toast(error.message || 'Could not add a shell'); }
      finally { addTermBtn.disabled = false; }
    };
    $('.term-toolbar', termCard).appendChild(addTermBtn);
    box.appendChild(termCard);
    const xtermHost = $('#termXtermHost', termCard);
    const preLive = $('.term-live', termCard);
    const defaultBanner = S.project ? 'Enter a command to start the shell.' : 'Open a project to use the terminal.';
    if (!hasXtermLib) preLive.textContent = tab.chunks.join('').slice(-20000) || defaultBanner;

    const startShell = async () => {
      if (!S.project) { toast('Open a project folder first'); return false; }
      if (termStarts.has(tab.id)) return termStarts.get(tab.id);
      const starting = (async () => {
        try {
          const cols = tab.terminal?.cols || 100;
          const rows = tab.terminal?.rows || 28;
          const r = await api.termStart?.(S.project, { cols, rows, id: tab.id });
          tab.running = !!r?.running;
          if (r?.label) tab.label = r.label;
          if (r?.backend) tab.backend = r.backend;
          if (r?.cwd) tab.cwd = r.cwd;
          if (tab.id === activeTermId) {
            termRunning = tab.running;
            termShellLabel = tab.label;
            termCwd = tab.cwd;
            syncTermHeadUi();
            fitXtermSoon();
          }
          return tab.running;
        } finally {
          termStarts.delete(tab.id);
        }
      })();
      termStarts.set(tab.id, starting);
      return starting;
    };

    if (tab.terminal) {
      xtermHost.replaceWith(tab.host);
      xtermInst = tab.terminal;
      xtermFit = tab.fit;
      fitXtermSoon();
    } else if (hasXtermLib && xtermHost) {
      try {
        const TermCtor = window.Terminal;
        const FitCtor = window.FitAddon?.FitAddon || window.FitAddon;
        xtermInst = new TermCtor({
          disableStdin: true,
          fontFamily: getComputedStyle(termCard).getPropertyValue('--mono').trim() || 'monospace',
          fontSize: 12,
          lineHeight: 1.35,
          scrollback: 3000,
          convertEol: true,
          theme: xtermTheme(S.theme || 'dark'),
        });
        if (typeof FitCtor === 'function') {
          xtermFit = new FitCtor();
          xtermInst.loadAddon(xtermFit);
        }
        xtermInst.open(xtermHost);
        // Nothing above and nothing below: no bar to scroll with.
        const shown = xtermInst, seen = () => xtermHost.classList.toggle('all-seen', shown.buffer.active.length <= shown.rows);
        xtermInst.onRender?.(seen); xtermInst.onResize?.(seen); seen();
        xtermInst.write(tab.chunks.join('').slice(-80000) || defaultBanner + '\r\n');
        tab.terminal = xtermInst;
        tab.fit = xtermFit;
        tab.host = xtermHost;
        if (!xtermResizeObs && typeof ResizeObserver !== 'undefined') {
          xtermResizeObs = new ResizeObserver(() => fitXtermSoon());
          xtermResizeObs.observe(box);
        }
        fitXtermSoon();
      } catch {
        xtermInst?.dispose();
        xtermInst = xtermFit = null;
        xtermHost.hidden = true;
        preLive.hidden = false;
        preLive.textContent = tab.chunks.join('').slice(-20000) || defaultBanner;
      }
    }

    $('.term-clear', termCard).onclick = () => {
      tab.chunks = [];
      tab.size = 0;
      preLive.textContent = '';
      try { xtermInst?.clear(); xtermInst?.reset(); } catch { /* ignore */ }
    };
    $('.term-copy', termCard).onclick = (e) => copyWithTick(e.currentTarget, tab.chunks.join(''));
    $('.term-int', termCard).onclick = async () => {
      if (!tab.running) return;
      await api.termInterrupt?.(tab.id);
      appendTermOutput(tab, '^C\n');
    };
    $('.term-start', termCard).onclick = async () => {
      if (tab.running) {
        await api.termStop?.(tab.id);
        tab.running = false;
        if (activeTermId === tab.id) { termRunning = false; syncTermHeadUi(); }
        return;
      }
      try {
        if (await startShell() && activeTermId === tab.id) {
          $('.term-in', termCard)?.focus();
        }
      } catch (e) { toast(e.message || 'Could not start shell'); }
    };
    const inp = $('.term-in', termCard);
    inp.onkeydown = async (e) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        $('.term-clear', termCard)?.click();
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'c' && !inp.value) {
        e.preventDefault(); $('.term-int', termCard)?.click(); return;
      }
      if (e.key === 'ArrowUp' && termHistory.length) {
        e.preventDefault();
        termHistIdx = termHistIdx < 0 ? termHistory.length - 1 : Math.max(0, termHistIdx - 1);
        inp.value = termHistory[termHistIdx] || '';
      } else if (e.key === 'ArrowDown' && termHistIdx >= 0) {
        e.preventDefault();
        termHistIdx = termHistIdx + 1 >= termHistory.length ? -1 : termHistIdx + 1;
        inp.value = termHistIdx < 0 ? '' : termHistory[termHistIdx];
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const cmd = inp.value;
        if (!cmd.trim()) return;
        termHistory.push(cmd);
        if (termHistory.length > 200) termHistory.shift();
        termHistIdx = -1;
        inp.value = '';
        if (!tab.running) { try { if (!(await startShell())) return; } catch (err) { toast(err.message); return; } }
        try {
          if (!await api.termInput?.(cmd, tab.id)) {
            if (!inp.value) inp.value = cmd;
            toast('Terminal command was not approved or is no longer available.');
            return;
          }
          if (tab.backend !== 'pty') {
            const last = tab.chunks.at(-1);
            appendTermOutput(tab, `${last && !last.endsWith('\n') ? '\n' : ''}$ ${cmd}\n`);
          }
        } catch (err) {
          if (!inp.value) inp.value = cmd;
          toast(err.message || 'Could not run terminal command');
        }
      }
    };
    syncTermHeadUi();
    const listBox = h('div', 'bg-proc-list');
    listBox.id = 'bgProcList';
    box.appendChild(listBox);
    renderBgProcs();
  }

  return { syncTermTheme, fitXtermSoon, renderBgProcs, renderProcs };
})();
