/* DROPs renderer — sidebar views, inspector, status bar, settings and command palette. */
'use strict';
const Panels = (() => {
  // ---------- sidebar ----------
  function isSideVisible() {
    const sb = $('#sidebar');
    return !!sb && getComputedStyle(sb).display !== 'none' && sb.getBoundingClientRect().width > 20;
  }
  let activeSideView;
  function showSide(view) {
    const body = $('#body');
    const active = $(`.rail button[data-view="${view}"]`);
    const wasVisible = isSideVisible();
    if (active?.classList.contains('on') && wasVisible && view === activeSideView) {
      document.body.classList.remove('menu-open');
      body.classList.remove('force-side');
      body.classList.add('no-side');
      active.classList.remove('on');
      return;
    }
    document.body.classList.add('menu-open');
    document.body.classList.remove('details-open');
    body.classList.remove('no-side');
    if (!isSideVisible()) body.classList.add('force-side');
    $$('#sideDrawerTabs button[data-side-tab]').forEach((b) => {
      const on = b.dataset.sideTab === view;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('.rail button[data-view]').forEach((b) => {
      const on = b.dataset.view === view;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $$('.side-view').forEach((s) => (s.hidden = s.dataset.side !== view));
    activeSideView = view;
    if (view === 'explorer') loadTree();
    else if (view === 'scm') refreshGit();
    else if (view === 'sessions') renderSessions(false);
    else if (view === 'search') setTimeout(() => $('#searchQuery')?.focus(), 20);
  }
  if (!window.__dropsFocusTreeWired) {
    window.__dropsFocusTreeWired = true;
    window.addEventListener('focus', () => {
      if (S.project && activeSideView === 'explorer' && isSideVisible()) loadTree();
    });
  }
  let searchWired = false;
  function wireSearchView() {
    if (searchWired) return;
    searchWired = true;
    const toggleBtn = (btn) => {
      if (!btn) return;
      const on = !btn.classList.contains('on');
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    };
    $('#searchCase')?.addEventListener('click', () => { toggleBtn($('#searchCase')); if ($('#searchQuery')?.value) runProjectSearch(); });
    $('#searchRegex')?.addEventListener('click', () => { toggleBtn($('#searchRegex')); if ($('#searchQuery')?.value) runProjectSearch(); });
    $('#searchSemantic')?.addEventListener('click', () => { toggleBtn($('#searchSemantic')); if ($('#searchQuery')?.value) runProjectSearch(); });
    $('#searchRunBtn')?.addEventListener('click', runProjectSearch);
    $('#searchReplaceAllBtn')?.addEventListener('click', replaceInProject);
    $('#searchQuery')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runProjectSearch(); } });
  }
  async function runProjectSearch() {
    wireSearchView();
    const box = $('#searchResults'), status = $('#searchStatus');
    if (!box || !status) return;
    if (!S.project) { status.textContent = 'Open a project first.'; box.innerHTML = ''; return; }
    const query = $('#searchQuery')?.value || '';
    if (!query) { status.textContent = ''; box.innerHTML = ''; return; }
    if ($('#searchSemantic')?.classList.contains('on') && typeof api.semanticSearch === 'function') {
      status.textContent = 'Semantic searching…';
      const hits = await api.semanticSearch(S.project, query, 25).catch(() => []);
      box.innerHTML = '';
      const list = Array.isArray(hits) ? hits : [];
      status.textContent = list.length ? `${list.length} semantic result${list.length === 1 ? '' : 's'}` : 'No semantic matches found.';
      for (const hit of list) {
        const grp = h('div', 'search-file-grp');
        const hdr = h('button', 'search-file-hdr');
        hdr.type = 'button';
        const meta = [hit.syms?.length ? hit.syms.slice(0, 3).join(', ') : '', hit.inDeg ? `${hit.inDeg} refs` : ''].filter(Boolean).join(' · ');
        hdr.innerHTML = `<span class="sf-name">${esc(hit.rel)}</span><span class="sf-cnt">${esc(String(hit.score))}</span>`;
        hdr.onclick = () => Editor.openFile(hit.rel, 1);
        grp.appendChild(hdr);
        if (meta) {
          const sub = h('div', 'search-hit-line');
          sub.innerHTML = `<span class="sh-txt">${esc(meta)}</span>`;
          grp.appendChild(sub);
        }
        box.appendChild(grp);
      }
      return;
    }
    status.textContent = 'Searching…';
    const r = await api.searchText(S.project, {
      query,
      isRegex: $('#searchRegex')?.classList.contains('on'),
      caseSensitive: $('#searchCase')?.classList.contains('on'),
    });
    box.innerHTML = '';
    if (r?.error) { status.textContent = r.error; return; }
    const matches = r?.matches || [];
    status.textContent = matches.length
      ? `${matches.length}${r.truncated ? '+' : ''} match${matches.length === 1 ? '' : 'es'} in ${r.fileCount} file${r.fileCount === 1 ? '' : 's'}`
      : 'No matches found.';
    const byFile = new Map();
    for (const m of matches) {
      if (!byFile.has(m.rel)) byFile.set(m.rel, []);
      byFile.get(m.rel).push(m);
    }
    for (const [rel, list] of byFile) {
      const head = h('div', 'search-file-head', `${rel} (${list.length})`);
      head.title = rel;
      box.appendChild(head);
      for (const m of list) {
        const btn = h('button', 'search-match');
        btn.type = 'button';
        btn.dataset.rel = rel;
        btn.innerHTML = `<span class="ln">${m.line}</span><span class="txt">${esc(m.text.trim())}</span>`;
        btn.onclick = () => Editor.openFile(rel, m.line);
        box.appendChild(btn);
      }
    }
  }
  async function replaceInProject() {
    if (!S.project) return;
    const query = $('#searchQuery')?.value || '';
    if (!query) { toast('Enter a search query first'); return; }
    const files = [...new Set($$('#searchResults .search-match').map((el) => el.dataset.rel).filter(Boolean))];
    if (!files.length) { toast('Run Find first to match files'); return; }
    const r = await api.replaceText(S.project, {
      query,
      replacement: $('#searchReplace')?.value ?? '',
      isRegex: $('#searchRegex')?.classList.contains('on'),
      caseSensitive: $('#searchCase')?.classList.contains('on'),
      files,
    });
    if (r?.error) { toast(r.error); return; }
    toast(`Replaced ${r.totalReplacements} match${r.totalReplacements === 1 ? '' : 'es'} in ${r.replacedFiles} file${r.replacedFiles === 1 ? '' : 's'}`);
    Editor.reloadAll?.();
    await runProjectSearch();
  }
  function toggleSide() {
    const opening = !document.body.classList.contains('menu-open');
    document.body.classList.toggle('menu-open', opening);
    if (opening) document.body.classList.remove('details-open');
    const body = $('#body');
    if (body) {
      body.classList.toggle('no-side', !opening);
      body.classList.toggle('force-side', opening);
    }
  }

  let searchTimer = null, searchSeq = 0, searchHits = new Map(), sessionFilterMode = 'all';
  // A list that failed to load says so instead of looking empty: an empty message and a failure are
  // different things, and the user needs to know which one they are looking at.
  function showListError(what) {
    if (what === 'sessions') {
      const list = $('#sessionList');
      if (list) { list.innerHTML = ''; list.appendChild(h('div', 'empty', 'Could not load sessions. Check the app logs, then reopen this view.')); return; }
    }
    toast(`Could not load ${what}. Try again.`);
  }
  function shortAge(ts) {
    if (!ts) return '';
    const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (s < 60) return 'now';
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    const h2 = Math.floor(m / 60);
    if (h2 < 24) return `${h2}h`;
    const d = Math.floor(h2 / 24);
    if (d < 30) return `${d}d`;
    return `${Math.floor(d / 30)}mo`;
  }

  const expanded = new Set();
  let sessionsSeq = 0;
  async function renderSessions(refetch = true) {
    const seq = ++sessionsSeq;
    if (refetch) {
      try {
        const fetched = await api.listSessions();
        if (seq !== sessionsSeq) return;
        if (Array.isArray(fetched)) S.sessions = fetched;
      } catch {
        if (seq !== sessionsSeq) return;
        if (!S.sessions.length) { showListError('sessions'); return; }
      }
    }
    if (seq !== sessionsSeq) return;
    if (refetch && document.body.classList.contains('is-home')) renderHomeContinue();
    const filterBtn = $('#sideFilterToggle');
    if (filterBtn && !filterBtn.dataset.bound) {
      filterBtn.dataset.bound = '1';
      filterBtn.onclick = () => {
        const w = $('#sessionSearchWrap');
        if (!w) return;
        w.hidden = !w.hidden;
        filterBtn.classList.toggle('on', !w.hidden);
        filterBtn.setAttribute('aria-expanded', String(!w.hidden));
        if (!w.hidden) $('#sessionSearch')?.focus();
        else if ($('#sessionSearch')?.value) { $('#sessionSearch').value = ''; searchHits.clear(); renderSessions(false); }
      };
    }
    const autoBtn = $('#sideAutomationsBtn');
    if (autoBtn && !autoBtn.dataset.bound) {
      autoBtn.dataset.bound = '1';
      autoBtn.onclick = () => {
        document.body.classList.add('details-open');
        $('#inspTabs button[data-tab="tasks"]')?.click();
      };
    }
    const custBtn = $('#sideCustomizationsBtn');
    if (custBtn && !custBtn.dataset.bound) {
      custBtn.dataset.bound = '1';
      custBtn.onclick = () => Panels.openSettings?.('tools');
    }
    const openProjBtn = $('#sideOpenProjBtn');
    if (openProjBtn && !openProjBtn.dataset.bound) {
      openProjBtn.dataset.bound = '1';
      openProjBtn.onclick = () => $('#projectBtn')?.click();
    }
    const pills = $('#sessionFilterPills');
    if (pills && !pills.dataset.bound) {
      pills.dataset.bound = '1';
      for (const b of $$('.sf-pill', pills)) {
        b.onclick = () => {
          sessionFilterMode = b.dataset.sf || 'all';
          for (const x of $$('.sf-pill', pills)) x.classList.toggle('on', x === b);
          renderSessions(false);
        };
      }
    }
    const search = $('#sessionSearch');
    if (search && !search.dataset.bound) {
      search.dataset.bound = '1';
      search.oninput = () => {
        const val = search.value.trim();
        renderSessions(false);
        clearTimeout(searchTimer);
        if (!val) { searchHits.clear(); return; }
        const seq = ++searchSeq;
        searchTimer = setTimeout(async () => {
          const hits = await api.searchSessions?.(val).catch(() => []);
          if (seq !== searchSeq) return;
          searchHits = new Map((hits || []).map((x) => [x.id, x.snippet || '']));
          renderSessions(false);
        }, 160);
      };
    }
    const q = (search?.value || '').trim().toLowerCase();
    const list = $('#sessionList');
    if (!list) return;
    const frag = document.createDocumentFragment();
    // Every project with its sessions, the open project first (like a workspace sidebar).
    // Merge live in-memory title/cost/updated from S.views so active sessions never display stale "New session".
    const mergedSessions = S.sessions
      .filter((s) => q || s.projectExists !== false)
      .map((s) => {
        const live = S.views.get(s.id)?.data;
        return live ? { ...s, title: live.title || s.title, updated: Math.max(s.updated || 0, live.updated || 0), cost: live.usage?.cost ?? s.cost, pinned: live.pinned ?? s.pinned } : s;
      });
    let all = q ? mergedSessions.filter((s) => (s.title || '').toLowerCase().includes(q) || searchHits.has(s.id)) : mergedSessions;
    if (sessionFilterMode === 'pinned') all = all.filter((s) => s.pinned);
    else if (sessionFilterMode === 'running') all = all.filter((s) => S.views.get(s.id)?.busy);
    const byProject = new Map();
    const loose = [];
    // Pinned sessions first, then the most recent.
    for (const s of [...all].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updated - a.updated)) {
      if (!s.projectDir) { loose.push(s); continue; }
      if (!byProject.has(s.projectDir)) byProject.set(s.projectDir, []);
      byProject.get(s.projectDir).push(s);
    }
    if (S.project && !byProject.has(S.project) && !q && sessionFilterMode === 'all') byProject.set(S.project, []);
    const projects = [...byProject.keys()].sort((a, b) => (a === S.project ? -1 : b === S.project ? 1 : 0));
    if (!projects.length && !loose.length) { frag.appendChild(h('div', 'empty', q || sessionFilterMode !== 'all' ? 'No matching conversations.' : 'No sessions yet.')); list.replaceChildren(frag); return; }
    let collapsed = new Set();
    try { collapsed = new Set(JSON.parse(localStorage.getItem('drops.sidebar.collapsed') || '[]')); } catch { /* storage blocked */ }
    const saveCollapsed = () => { try { localStorage.setItem('drops.sidebar.collapsed', JSON.stringify([...collapsed])); } catch { /* ignore */ } };
    const appendSessionRow = (s) => {
      const it = h('div', 'row session' + (s.id === S.current ? ' on' : '') + (s.pinned ? ' pinned' : ''));
      it.dataset.id = s.id;
      it.dataset.failed = s.failed ? '1' : '';
      const snippet = q ? searchHits.get(s.id) : '';
      const vLive = S.views.get(s.id);
      const pinTag = s.pinned ? `<span class="row-pin" title="Pinned">${icon('pin', 'xs')}</span>` : '';
      it.innerHTML = `<span class="tt"></span>${pinTag}<span class="t2">${snippet ? '' : shortAge(s.updated)}</span><span class="dot"></span><span class="acts"><button class="pin-btn" title="${s.pinned ? 'Unpin' : 'Pin to the top'}">${icon('pin', 'xs')}</button><button title="Rename">${icon('pencil', 'xs')}</button><button title="Delete">${icon('trash', 'xs')}</button></span>`;
      $('.tt', it).textContent = s.title;
      if (snippet) { $('.t2', it).textContent = snippet; it.classList.add('has-snippet'); }
      it.title = snippet ? `${s.title}\n${snippet}` : s.title;
      applyStatus(it, vLive, s);
      it.onclick = () => openSession(s.id);
      clickable(it, s.title);
      const [pin, ren, del] = $$('.acts button', it);
      pin.onclick = async (e) => { e.stopPropagation(); await api.pinSession(s.id, !s.pinned); s.pinned = !s.pinned; const v = S.views.get(s.id); if (v) v.data.pinned = s.pinned; renderSessions(); };
      ren.onclick = async (e) => {
        e.stopPropagation();
        const name = await promptBox('Rename session', s.title);
        if (name) { await api.renameSession(s.id, name); const v = S.views.get(s.id); if (v) v.data.title = name; if (S.current === s.id) $('#sessionTitle').textContent = name; renderSessions(); }
      };
      del.onclick = async (e) => {
        e.stopPropagation();
        if (!(await confirmBox('Delete this session?', 'The conversation and its checkpoints are removed. Files in your project are not touched.', 'Delete'))) return;
        await api.deleteSession(s.id);
        const v = S.views.get(s.id); v?.el.remove(); S.views.delete(s.id);
        S.sessions = S.sessions.filter((x) => x.id !== s.id);
        if (S.current === s.id) { S.current = null; showCurrent(); }
        await renderSessions();
        if (!S.current) renderHero();
      };
      frag.appendChild(it);
      if (vLive) markSession(vLive);
    };
    for (const p of projects) {
      const items = byProject.get(p);
      const isOpen = !!q || sessionFilterMode !== 'all' || !collapsed.has(p);
      const head = h('div', 'proj-head' + (p === S.project ? ' current' : ''));
      head.innerHTML = `<span class="ph-chev">${icon(isOpen ? 'chevronDown' : 'chevronRight', 'xs')}</span>${icon('folder', 'sm')}<span class="ph-name"></span><span class="ph-count"></span><button class="icon-btn ph-del" title="Remove project from sidebar">${icon('trash', 'xs')}</button><button class="icon-btn ph-new" title="New session in this project">${icon('plus', 'xs')}</button>`;
      $('.ph-name', head).textContent = baseName(p);
      $('.ph-count', head).textContent = items.length ? String(items.length) : '';
      head.title = p;
      head.onclick = () => { if (collapsed.has(p)) collapsed.delete(p); else collapsed.add(p); saveCollapsed(); renderSessions(false); };
      clickable(head, `Project ${baseName(p)}`);
      $('.ph-del', head).onclick = async (e) => {
        e.stopPropagation();
        const msg = items.length
          ? `All ${items.length} saved conversation${items.length === 1 ? '' : 's'} in "${baseName(p)}" will be deleted. Files in your project folder are not touched.`
          : `Remove "${baseName(p)}" from the sidebar? Files in your project folder are not touched.`;
        if (!(await confirmBox('Remove project from sidebar?', msg, 'Remove'))) return;
        for (const s of items) {
          await api.deleteSession(s.id);
          const v = S.views.get(s.id); v?.el.remove(); S.views.delete(s.id);
          if (S.current === s.id) S.current = null;
        }
        S.sessions = S.sessions.filter((s) => s.projectDir !== p);
        if (S.project === p) {
          S.project = null;
          if ($('#projectName')) $('#projectName').textContent = 'No project';
          if ($('#projectBtn')) $('#projectBtn').title = 'Switch project (Ctrl+O)';
        }
        if (!S.current) showCurrent();
        await renderSessions();
        if (!S.current) renderHero();
      };
      $('.ph-new', head).onclick = async (e) => { e.stopPropagation(); if (p !== S.project) await setProject(p); newSession(); };
      frag.appendChild(head);
      if (!isOpen) continue;
      if (!items.length) { const e = h('div', 'proj-empty', 'No conversations yet'); frag.appendChild(e); continue; }
      const limit = p === S.project || q || sessionFilterMode !== 'all' ? items.length : 6;
      for (const s of items.slice(0, limit)) appendSessionRow(s);
      if (items.length > limit) { const more = h('button', 'proj-more', `Show ${items.length - limit} more`); more.onclick = async () => { await setProject(p); }; frag.appendChild(more); }
    }
    if (loose.length) {
      const ch = h('div', 'side-conv-head');
      ch.innerHTML = `<span class="grow">Conversations</span><button type="button" class="icon-btn" title="New conversation">${icon('plus', 'xs')}</button>`;
      $('button', ch).onclick = () => newSession();
      frag.appendChild(ch);
      const showLooseAll = expanded.has('__loose__');
      for (const s of loose.slice(0, showLooseAll ? loose.length : 10)) appendSessionRow(s);
      if (loose.length > 10 && !showLooseAll) {
        const more = h('button', 'more-btn', `Show all ${loose.length} conversations`);
        more.onclick = () => { expanded.add('__loose__'); renderSessions(false); };
        frag.appendChild(more);
      }
    }
    list.replaceChildren(frag);
    for (const vLive of S.views.values()) markSession(vLive);
  }
  function markSession(v) {
    const it = document.querySelector(`.row.session[data-id="${v.id}"]`);
    if (it) applyStatus(it, v, null);
  }
  const sessionChaseRing = `<svg class="plan-chase-ring" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `<g transform="rotate(${i * 45} 12 12)"><circle class="pc-d pc-d${i}" cx="12" cy="4.2" r="2.1"/></g>`).join('')}</svg>`;
  /** One status per session row: working, needs you, stopped by an error, or finished while you were elsewhere. */
  function applyStatus(it, v, summary) {
    const busy = !!v?.busy && !(v.waiting?.size);
    const waiting = !!(v?.waiting?.size);
    const lastText = (() => { const m = v?.data?.messages?.[v.data.messages.length - 1]; return m && m.role === 'assistant' && Array.isArray(m.content) ? m.content.map((b) => b.text || '').join(' ') : ''; })();
    const failed = !busy && !waiting && (v ? lastText.startsWith('[DROPs] Stopped by an error:') : (summary?.failed || it.dataset.failed === '1'));
    const unread = !busy && !waiting && !failed && S.unread?.has(it.dataset.id);
    it.classList.toggle('busy', busy);
    it.classList.toggle('waiting', waiting);
    it.classList.toggle('failed', !!failed);
    it.classList.toggle('unread', !!unread);
    const dot = it.querySelector('.dot');
    const status = busy ? 'Working' : waiting ? 'Needs your answer' : failed ? 'Stopped by an error' : unread ? 'Finished: not seen yet' : '';
    if (dot && dot.title !== status) {
      dot.innerHTML = busy ? sessionChaseRing
        : failed ? icon('alert', 'xs') : unread ? icon('check', 'xs') : '';
      dot.title = status;
    }
  }

  // ---------- explorer ----------
  let treeSeq = 0, treeSearchActive = false;
  async function restoreOpenDirs(container, openDirs) {
    if (!openDirs.size) return;
    for (const row of container.querySelectorAll('.tree-row')) {
      const rel = row.dataset.rel;
      if (!rel || !openDirs.has(rel) || row.classList.contains('open')) continue;
      const kids = row.nextElementSibling;
      if (!kids) continue;
      row.classList.add('open');
      kids.hidden = false;
      if (!kids.dataset.loaded) {
        kids.dataset.loaded = '1';
        await fillDir(kids, rel, rel.split('/').length);
      }
      await restoreOpenDirs(kids, openDirs);
    }
  }
  async function loadTree() {
    const ts = $('#treeSearch');
    if (ts && !ts.dataset.bound) {
      ts.dataset.bound = '1';
      ts.oninput = () => filterTree();
    }
    if (ts && ts.value.trim()) { await filterTree(); return; }
    treeSearchActive = false;
    const t = $('#tree');
    const openDirs = new Set([...$$('#tree .tree-row.open')].map((r) => r.dataset.rel).filter(Boolean));
    t.innerHTML = '';
    $('#explorerTitle').textContent = S.project ? baseName(S.project) : 'Explorer';
    if (!S.project) { const e = h('div', 'empty', 'No folder open.'); const b = h('button', 'btn sm', 'Open folder'); b.onclick = pickProject; e.append(h('br'), b); t.appendChild(e); return; }
    await fillDir(t, '', 0);
    await restoreOpenDirs(t, openDirs);
    refreshTreeMarks();
  }
  async function filterTree() {
    const q = ($('#treeSearch')?.value || '').trim();
    if (!q) { if (treeSearchActive) await loadTree(); return; }
    if (!S.project) return;
    treeSearchActive = true;
    const seq = ++treeSeq;
    const res = await api.searchFiles(S.project, q);
    if (seq !== treeSeq) return;
    const t = $('#tree'); t.innerHTML = '';
    if (!res.length) { t.appendChild(h('div', 'empty', 'No matching files.')); return; }
    if (res.length > 100) t.appendChild(h('div', 'muted', `Showing 100 of ${res.length} matches`));
    for (const rel of res.slice(0, 100)) {
      const row = h('div', 'row tree-row');
      row.dataset.rel = rel;
      row.innerHTML = `<span class="caret"></span>${icon('file', 'ficon')}<span class="t"></span>`;
      $('.t', row).textContent = baseName(rel);
      const meta = h('span', 'meta', rel.includes('/') || rel.includes('\\') ? rel.slice(0, rel.length - baseName(rel).length - 1) : '');
      const acts = h('span', 'acts');
      const m = h('button'); m.innerHTML = icon('at', 'xs'); m.title = 'Mention in chat';
      m.onclick = (e) => { e.stopPropagation(); insertAtCursor(`@${rel} `); };
      acts.appendChild(m);
      row.append(meta, acts);
      row.title = rel;
      row.onclick = () => Editor.openFile(rel);
      clickable(row, `Open ${baseName(rel)}`);
      t.appendChild(row);
    }
    refreshTreeMarks();
  }
  async function fillDir(container, rel, depth) {
    const items = await api.listDir(S.project, rel);
    if (depth === 0 && !items.length) {
      container.appendChild(h('div', 'empty', 'This folder is empty.'));
      return;
    }
    for (const it of items) {
      const row = h('div', 'row tree-row');
      row.style.setProperty('--depth', depth);
      row.dataset.rel = it.rel;
      row.innerHTML = `<span class="caret">${it.dir ? icon('chevronRight', 'xs') : ''}</span>${icon(it.dir ? 'folder' : 'file', 'ficon')}<span class="t"></span>`;
      $('.t', row).textContent = it.name;
      container.appendChild(row);
      if (it.dir) {
        const kids = h('div'); kids.hidden = true; container.appendChild(kids);
        row.onclick = async () => {
          row.classList.toggle('open');
          kids.hidden = !row.classList.contains('open');
          if (!kids.hidden && !kids.dataset.loaded) { kids.dataset.loaded = '1'; await fillDir(kids, it.rel, depth + 1); refreshTreeMarks(); }
        };
        clickable(row, `${it.name} folder`);
      } else {
        const acts = h('span', 'acts');
        const m = h('button'); m.innerHTML = icon('at', 'xs'); m.title = 'Mention in chat';
        m.onclick = (e) => { e.stopPropagation(); insertAtCursor(`@${it.rel} `); };
        acts.appendChild(m); row.appendChild(acts);
        row.title = it.rel;
        row.onclick = () => Editor.openFile(it.rel);
        clickable(row, `Open ${it.name}`);
      }
    }
  }
  let expandingActive = false;
  async function expandToPath(rel) {
    if (!rel || !rel.includes('/') || treeSearchActive || expandingActive) return;
    expandingActive = true;
    try {
      const parts = rel.split('/');
      parts.pop(); // ancestors only
      let prefix = '';
      for (const seg of parts) {
        prefix = prefix ? `${prefix}/${seg}` : seg;
        const row = [...$$('#tree .tree-row')].find((r) => (r.dataset.rel || '').replace(/\\/g, '/') === prefix);
        if (!row) break;
        const kids = row.nextElementSibling;
        if (kids && kids.tagName === 'DIV') {
          if (!row.classList.contains('open')) row.classList.add('open');
          if (kids.hidden) kids.hidden = false;
          if (!kids.dataset.loaded) {
            kids.dataset.loaded = '1';
            const depth = prefix.split('/').length;
            await fillDir(kids, prefix, depth);
          }
        }
      }
      refreshTreeMarks();
    } finally {
      expandingActive = false;
    }
  }
  function refreshTreeMarks(opts = {}) {
    const v = currentView();
    const rawCh = v?.data.changes || {};
    const ch = {};
    for (const [k, val] of Object.entries(rawCh)) ch[k.replace(/\\/g, '/')] = val;
    const active = v?.activeFiles instanceof Map ? v.activeFiles : new Map();
    const recent = v?.busy && v?.recentFiles instanceof Map ? v.recentFiles : new Map();
    const allWorking = [...new Set([...active.keys(), ...recent.keys()])];
    if (opts.expand && allWorking.length && !$('[data-side="explorer"]')?.hidden) {
      expandToPath(allWorking[allWorking.length - 1]).catch(() => {});
    }
    $$('.tree-row').forEach((r) => {
      const rel = (r.dataset.rel || '').replace(/\\/g, '/');
      const act = active.get(rel) || recent.get(rel);
      const isParent = !act && rel && allWorking.some((p) => p.startsWith(rel + '/'));
      r.classList.toggle('changed', !!ch[rel]);
      r.classList.toggle('active-work', !!act);
      r.classList.toggle('active-edit', act?.mode === 'edit');
      r.classList.toggle('active-parent', !!isParent);
    });
  }
  let treeRefreshTimer = null;
  function refreshTreeSoon() {
    if ($('[data-side="explorer"]')?.hidden) return;
    clearTimeout(treeRefreshTimer);
    treeRefreshTimer = setTimeout(() => { loadTree().catch(() => {}); }, 350);
  }

  // ---------- source control ----------
  let gitTimer = null;
  function refreshGitSoon() { clearTimeout(gitTimer); gitTimer = setTimeout(refreshGit, 700); }
  let bitCheckInFlight = false;
  let bitStartingProject = null;
  let bitControl = null;
  function renderBitTopBtn() {
    const btn = $('#bitTopBtn');
    const lbl = $('#bitTopLabel');
    if (!btn || !lbl) return;
    if (!S.project) { btn.hidden = true; return; }
    btn.hidden = false;
    const on = !!S.bit?.installed;
    const st = S.bit?.state || 'SLEEPING';
    const waiting = Number(S.bit?.waitingProposals || 0);
    const armed = !on && S.bitPending?.project === S.project;
    const worker = S.bit?.worker?.status;
    const monitoring = ['checking', 'waiting'].includes(worker) && Boolean(S.bit?.worker?.lastSuccessAt);
    const needsAttention = on && (!S.bit?.configValid || ['retrying', 'stale', 'unreadable'].includes(worker));
    const starting = bitStartingProject === S.project;
    const warn = on && (st === 'WAITING_APPROVAL' || st === 'PAUSED' || needsAttention);
    const err = on && st === 'KILLED';
    btn.disabled = starting;
    btn.classList.toggle('on', monitoring && !warn && !err);
    btn.classList.toggle('armed', armed || warn);
    btn.classList.toggle('err', err);
    if (starting) {
      lbl.textContent = 'Starting Bit…';
      btn.title = 'Starting Bit monitoring';
    } else if (!on) {
      lbl.textContent = armed ? 'Bit Armed' : 'Enable Bit';
      btn.title = armed
        ? 'Bit armed — will activate automatically when the current task finishes (click to cancel)'
        : 'Click to activate Bit Manager for this project';
    } else if (st === 'KILLED') {
      lbl.textContent = 'Bit Killed';
      btn.title = 'Bit kill switch active — click to inspect status';
    } else if (needsAttention) {
      lbl.textContent = 'Bit Attention';
      btn.title = 'Open Bit setup to review the monitoring error';
    } else if (st === 'PAUSED') {
      lbl.textContent = 'Bit Paused';
      btn.title = 'Bit Manager paused — click to run health check';
    } else if (st === 'WAITING_APPROVAL') {
      lbl.textContent = waiting > 0 ? `Bit: ${waiting} Pending` : 'Bit Pending';
      btn.title = 'Bit has proposals waiting for approval — click to run check';
    } else if (monitoring) {
      lbl.textContent = 'Bit Active';
      btn.title = 'Bit is monitoring this project — click to view status';
    } else {
      lbl.textContent = worker === 'checking' ? 'Bit Checking' : 'Bit Ready';
      btn.title = 'Open Bit setup to view or start monitoring';
    }
  }
  function formatBitEventMessage(ev) {
    if (!ev) return '';
    if (ev.kind === 'state') {
      const extra = ev.waitingProposals ? ` (${ev.waitingProposals} pending)` : '';
      return `Bit state: ${ev.prevState} → ${ev.state}${extra}`;
    }
    if (ev.kind === 'installed') return `Bit activated (${ev.state || 'SLEEPING'})`;
    if (ev.kind === 'uninstalled') return 'Bit removed from project';
    if (ev.kind === 'fix-start') return `Bit diagnosing & fixing ${ev.summary || ev.issueKind || 'error'}…`;
    if (ev.kind === 'fix-applied') return `Bit fixed ${ev.issueKind || 'issue'}: ${ev.summary || 'verified'}`;
    if (ev.kind === 'fix-failed') return `Bit could not auto-fix ${ev.issueKind || 'issue'}${ev.error ? `: ${ev.error}` : ''}`;
    if (ev.kind === 'activity') {
      const d = ev.details || {};
      switch (ev.event) {
        case 'wake': return `Bit woke up (${d.trigger || 'auto'})`;
        case 'finding': return `Bit found issue: ${d.kind || 'finding'}`;
        case 'proposal': return `Bit created proposal${ev.proposalId ? ` ${ev.proposalId}` : ''}`;
        case 'apply': return `Bit applied fix${ev.proposalId ? ` ${ev.proposalId}` : ''}`;
        case 'rollback': return `Bit rolled back${ev.proposalId ? ` ${ev.proposalId}` : ''}${d.error ? `: ${d.error}` : ''}`;
        case 'paused-circuit-breaker': return 'Bit paused (circuit breaker tripped)';
        case 'kill-check': return `Bit stopped (${d.reason || 'kill switch'})`;
        case 'config-invalid': return 'Bit paused (invalid bit.config.json)';
        case 'chaos-recovery': return 'Bit recovered incomplete worktrees';
        case 'sleep': return `Bit finished (${d.findings ?? 0} findings, ${d.proposals ?? 0} proposals)`;
        default: return `Bit: ${ev.event}`;
      }
    }
    return '';
  }
  function notifyBit(msg) {
    if (!msg) return;
    toast(msg);
    notifyDesktop('DROPs Bit', msg, null, true);
  }
  async function onBitEvent(ev) {
    if (!ev) return;
    if (ev.project && ev.project !== S.project) return;
    const suppressUiCheckDup = bitCheckInFlight && ev.kind === 'activity' && (ev.event === 'wake' || ev.event === 'sleep');
    if (!suppressUiCheckDup) notifyBit(formatBitEventMessage(ev));
    await refreshBit();
    if (ev.kind === 'worker' && bitControl?.project === S.project) await bitControl.refreshWorker();
    if (ev.kind === 'fix-applied' || (ev.kind === 'activity' && ev.event === 'apply')) loadTree();
    renderStatus();
  }
  async function refreshBit() {
    const project = S.project;
    if (!project) { S.bit = null; S.bitPending = null; renderBitTopBtn(); return; }
    const status = await api.bitStatus?.(project).catch(() => null);
    if (S.project !== project) return;
    if (status) S.bit = status;
    if (S.bit?.installed) S.bitPending = null;
    renderBitTopBtn();
  }
  async function activateOrCheckBit({ fromArmed = false } = {}) {
    const project = S.project;
    if (!project) { toast('Open a project folder first'); return; }
    if (bitStartingProject === project) return;
    const view = currentView();
    if (!S.bit?.installed) {
      if (view?.busy && !fromArmed) {
        S.bitPending = S.bitPending?.project === project ? null : { project, sessionId: view.id };
        renderBitTopBtn();
        toast(S.bitPending ? 'Bit armed — will activate automatically once this task finishes' : 'Bit activation cancelled');
        return;
      }
      S.bitPending = null;
      bitStartingProject = project;
      renderBitTopBtn();
      let res;
      try { res = await api.bitInstall?.(project); }
      catch (error) { res = { ok: false, error: error.message }; }
      finally {
        if (bitStartingProject === project) bitStartingProject = null;
        renderBitTopBtn();
      }
      if (S.project !== project) return;
      if (!res?.ok) { toast(res?.error || 'Could not activate Bit'); return; }
      S.bit = { installed: true, ...res.status };
      renderBitTopBtn();
      loadTree();
      renderStatus();
      if (fromArmed) toast(res.monitoringError || `Bit installed for ${baseName(project)}. Open Bit to see monitoring status.`);
      else await openBitControlCenter('setup', res.monitoringError || '');
      return;
    }
    bitCheckInFlight = true;
    try {
      const live = ['checking', 'waiting'].includes(S.bit?.worker?.status) && S.bit?.configValid && S.bit?.state !== 'KILLED';
      await openBitControlCenter(!live ? 'setup' : (S.bit?.waitingProposals || 0) > 0 || S.bit?.state === 'WAITING_APPROVAL' ? 'proposals' : 'incidents');
    } finally {
      bitCheckInFlight = false;
    }
  }
  function renderBitIncidents(body, project, data) {
    const states = {
      'awaiting-approval': data.maintenanceEnabled
        ? ['Awaiting approval', 'Run the approved maintenance command to prepare and test a candidate.']
        : ['Observed', 'Configure incident repair before preparing a verified fix.'],
      running: ['Verifying fix', 'Bit is running the configured checks. Refresh to see the latest result.'],
      interrupted: ['Interrupted', 'Review the last attempt before retrying this incident.'],
      blocked: ['Blocked', 'Review the failed check before retrying this incident.'],
      verified: ['Verified', 'Review the patch and copy the PR summary when it is ready to share.'],
    };
    const handover = data.status?.handover;
    if (handover) {
      const notice = h('p', 'bit-inc-next', handover.accepted
        ? `Brain handover verified · ${handover.revision.slice(0, 12)}`
        : handover.reason);
      body.append(notice);
    }
    const incidents = (data.incidents || []).slice().sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')));
    if (!incidents.length) {
      const empty = h('section', 'bit-inc-empty');
      empty.append(
        h('h3', '', 'No incidents yet'),
        h('p', 'muted', 'Run a scan to check the configured runtime logs and health sources.'),
      );
      body.append(empty);
      return;
    }

    const labels = { before: 'Before the fix', after: 'After the fix', tests: 'Project tests', smoke: 'Smoke check' };
    for (const item of incidents) {
      const [label, instruction] = states[item.status] || ['Unknown state', 'Review the incident record.'];
      const card = h('article', 'bit-inc-card');
      const head = h('div', 'bit-inc-head');
      const meta = h('div', 'bit-inc-meta', `${item.occurrences || 0} occurrences · ${item.attempts || 0} attempts`);
      const title = h('h3', '', item.finding?.summary || 'Application incident');
      const badge = h('span', 'bit-badge bit-inc-status', label);
      badge.dataset.state = item.status;
      const titleBlock = h('div');
      titleBlock.append(title, meta);
      head.append(titleBlock, badge);
      card.append(head);
      if (item.reason) card.append(h('p', 'bit-inc-reason', item.reason));
      card.append(h('p', 'bit-inc-next', instruction));

      const checks = h('div', 'bit-inc-checks');
      for (const key of ['before', 'after', 'tests', 'smoke']) {
        const result = item.checks?.[key];
        const check = /** @type {HTMLDetailsElement} */ (h('details', 'bit-inc-check'));
        const heading = h('summary');
        const summary = result
          ? `${result.failed} failed · ${result.passed} passed · exit ${result.exitCode}`
          : 'Pending';
        check.dataset.result = !result ? 'pending' : key === 'before' && result.failed > 0 && result.exitCode !== 0 ? 'reproduced'
          : result.exitCode === 0 && result.passed > 0 && result.failed === 0 ? 'passed' : 'failed';
        heading.append(h('strong', '', labels[key]), h('span', '', summary));
        check.append(heading);
        if (result?.excerpt) check.append(h('pre', 'bit-inc-output', result.excerpt));
        else if (!result) check.append(h('p', 'muted', 'No check result recorded.'));
        checks.append(check);
      }
      card.append(checks);
      const pr = item.pullRequest;
      if (Number.isSafeInteger(pr?.number) && pr.number > 0 && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(pr.repository)) {
        const review = h('div', 'bit-inc-deployment');
        const link = h('a', '', `Open draft PR #${pr.number}`);
        link.href = `https://github.com/${pr.repository}/pull/${pr.number}`;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        review.append(link, h('span', 'muted', pr.repository));
        card.append(review);
      }
      if (item.deployment) {
        const labels = { healthy: 'Healthy', regressed: 'Regression detected', 'version-mismatch': 'Version mismatch', unreachable: 'Unreachable' };
        const deployment = h('div', 'bit-inc-deployment');
        deployment.append(h('strong', '', `Deployment: ${labels[item.deployment.status] || 'Unknown'}`));
        if (item.deployment.httpStatus) deployment.append(h('span', '', `HTTP ${item.deployment.httpStatus}`));
        if (item.deployment.reason) deployment.append(h('p', 'muted', item.deployment.reason));
        card.append(deployment);
      }

      if (item.status === 'verified' && item.patch) {
        const actions = h('div', 'bit-inc-actions');
        const feedback = h('p', 'bit-inc-feedback');
        feedback.setAttribute('role', 'status');
        const patch = h('pre', 'bit-inc-output bit-inc-patch');
        patch.hidden = true;
        const show = h('button', 'btn sm', 'View patch');
        show.type = 'button';
        show.setAttribute('aria-expanded', 'false');
        show.onclick = async () => {
          if (!patch.hidden) {
            patch.hidden = true;
            show.textContent = 'View patch';
            show.setAttribute('aria-expanded', 'false');
            return;
          }
          show.disabled = true;
          try {
            const result = await api.bitIncidentPatch(project, item.id);
            if (!result?.ok) throw new Error(result?.error || 'Could not load the patch.');
            patch.textContent = result.patch;
            patch.hidden = false;
            show.textContent = 'Hide patch';
            show.setAttribute('aria-expanded', 'true');
            feedback.textContent = '';
          } catch (error) {
            feedback.textContent = error.message;
          } finally {
            show.disabled = false;
          }
        };
        actions.append(show);
        if (item.review?.body) {
          const copy = h('button', 'btn primary sm', 'Copy PR summary');
          copy.type = 'button';
          copy.onclick = async () => {
            try {
              await navigator.clipboard.writeText(`# ${item.review.title}\n\n${item.review.body}`);
              feedback.textContent = 'PR summary copied.';
            } catch { feedback.textContent = 'Clipboard access failed.'; }
          };
          actions.append(copy);
        }
        card.append(actions, feedback, patch);
      }
      body.append(card);
    }
  }

  async function openBitControlCenter(initialTab = 'overview', initialError = '') {
    let tab = initialTab;
    const project = S.project;
    if (bitControl?.project === project) return;
    bitControl?.close();
    const opener = /** @type {HTMLElement} */ (document.activeElement);
    let request = 0;
    const bg = h('div', 'overlay center');
    bg.style.zIndex = '1300';
    const mod = h('div', 'modal bit-modal');
    const mh = h('div', 'modal-head');
    const heading = h('h2', '', 'Bit Manager');
    heading.id = 'bit-control-title';
    mod.setAttribute('role', 'dialog');
    mod.setAttribute('aria-modal', 'true');
    mod.setAttribute('aria-labelledby', heading.id);
    mh.append(heading);
    const cl = h('button', 'icon-btn modal-close');
    cl.innerHTML = icon('x');
    cl.setAttribute('aria-label', 'Close Bit Manager');
    const releaseFocus = trapFocus(mod);
    const closeModal = () => {
      if (bitControl?.close === closeModal) bitControl = null;
      releaseFocus();
      document.removeEventListener('keydown', onEsc);
      bg.remove();
      opener?.focus();
    };
    const onEsc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeModal(); } };
    document.addEventListener('keydown', onEsc);
    cl.onclick = closeModal;
    mh.append(cl);

    const tabsEl = h('div', 'bit-tabs');
    const body = h('div', 'modal-body');
    body.style.cssText = 'max-height:66vh;overflow:auto;display:flex;flex-direction:column;gap:12px;padding:16px 20px';
    const foot = h('div', 'modal-foot');
    let setupAction = '';
    let setupError = initialError;

    const render = async () => {
      const generation = ++request;
      const data = await api.bitDetails?.(project, tab).catch((error) => ({ error: error.message }));
      if (!bg.isConnected || generation !== request) return;
      if (S.project !== project) { closeModal(); return; }
      if (!data?.installed) { closeModal(); toast(data?.error || 'Bit is not installed in this project'); return; }
      if (initialTab === 'overview' && generation === 1 && data.maintenanceEnabled) tab = 'incidents';
      const st = data.status || {};
      const dash = data.dashboard || {};
      const proposals = data.proposals || [];
      const pending = proposals.filter((p) => p.status === 'pending');

      tabsEl.innerHTML = '';
      const tabDefs = [
        ['setup', 'Setup & Verification'],
        ['incidents', `Incidents (${data.incidents?.length || 0})`],
        ['overview', 'Overview & Plan'],
        ['proposals', `Proposals (${pending.length})`],
        ['activity', 'Activity & Memory'],
        ['radar', 'Radar & Playbook'],
      ];
      for (const [id, label] of tabDefs) {
        const b = h('button', `bit-tab${tab === id ? ' on' : ''}`, label);
        b.setAttribute('aria-pressed', id === tab ? 'true' : 'false');
        b.onclick = async () => {
          tab = id;
          await render();
          if (bg.isConnected) tabsEl.querySelector('[aria-pressed="true"]')?.focus();
        };
        tabsEl.append(b);
      }

      body.innerHTML = '';
      body.classList.toggle('bit-setup', tab === 'setup');
      if (tab === 'setup') {
        const setup = data.setup || {};
        const record = setup.verification;
        const worker = st.worker || {};
        const paused = st.state === 'KILLED' || st.state === 'PAUSED';
        const checks = h('section', 'bit-sec');
        checks.append(h('h3', '', 'Project verification'));
        const checkLabel = { passed: 'Passed', failed: 'Failed', inconclusive: 'Inconclusive', stale: 'Stale' };
        const row = (label, text, target) => {
          const item = h('div', 'bit-row');
          item.append(h('strong', '', label), h('span', '', String(text)));
          target.append(item);
        };
        row('Project test command', setup.command || 'Configure host.testCommand', checks);
        row('Result', setupAction === 'verification' ? 'Running…' : checkLabel[record?.status] || 'Awaiting first check', checks);
        if (record) {
          row('Recorded test counts', `${record.passed} passed · ${record.failed} failed${record.skipped === null ? '' : ` · ${record.skipped} skipped`}`, checks);
          if (record.checkedAt) row('Checked', new Date(record.checkedAt).toLocaleString(), checks);
          if (record.reason) checks.append(h('p', 'muted', record.reason));
          if (record.output) {
            const detail = h('details', 'bit-inc-check');
            detail.append(h('summary', '', record.status === 'failed' ? 'Review failed test output' : 'View test output'), h('pre', 'bit-inc-patch', record.output));
            checks.append(detail);
          }
        }
        const verify = h('button', 'btn primary sm', record ? 'Run project check again' : 'Run first check');
        verify.type = 'button';
        verify.disabled = !setup.command || !st.configValid || paused || Boolean(setupAction);
        const runSetup = async (action, invoke) => {
          setupAction = action;
          setupError = '';
          await render();
          try {
            const result = await invoke();
            if (!result?.ok) setupError = result?.error || 'Bit could not complete the check.';
          } catch (error) { setupError = error.message; }
          finally {
            setupAction = '';
            if (bg.isConnected) await render();
          }
        };
        verify.onclick = () => runSetup('verification', () => api.bitVerifyProject(project, setup.command));
        checks.append(verify);

        const ownership = h('section', 'bit-sec');
        ownership.append(h('h3', '', 'Handover and monitoring'));
        row('Repair CLI', setupAction === 'repair-cli' ? 'Connecting…' : setup.repairCli || 'Setup required', ownership);
        if (setup.canConnectCli) {
          const connect = h('button', 'btn ghost sm', 'Update Bit and connect DROPs');
          connect.type = 'button';
          connect.disabled = Boolean(setupAction);
          connect.onclick = () => runSetup('repair-cli', () => api.bitConnectBundledCli(project));
          ownership.append(connect);
        }
        row('Handover', setupAction === 'handover' ? 'Verifying…' : setup.handover?.accepted ? 'Accepted' : data.maintenanceEnabled ? 'Awaiting acceptance' : 'Maintenance setup required', ownership);
        if (setup.handover?.accepted) row('Accepted revision', setup.handover.revision, ownership);
        const workerLabels = {
          'not-started': 'Not started', checking: 'Checking now', waiting: 'Waiting for the next check',
          retrying: 'Retrying after an error', stopped: 'Stopped', stale: 'Heartbeat stale', unreadable: 'Status unavailable',
        };
        row('Standalone worker', workerLabels[worker.status] || worker.status || 'Not started', ownership);
        if (worker.lastSuccessAt) row('Last successful observation', new Date(worker.lastSuccessAt).toLocaleString(), ownership);
        if (worker.lastError || worker.lastResult?.reason) {
          ownership.append(h('p', 'muted', worker.lastError || worker.lastResult.reason));
        }
        row('Watched logs', setup.logs?.length ? setup.logs.join(', ') : 'None configured', ownership);
        row('HTTP monitoring', setup.healthUrl || 'Optional · disabled', ownership);
        const workerRunning = ['running', 'checking', 'waiting', 'retrying'].includes(worker.status);
        if (!workerRunning) {
          const start = h('button', 'btn primary sm', setupAction === 'worker' ? 'Starting monitoring…' : 'Start monitoring');
          start.type = 'button';
          start.disabled = paused || !st.configValid || Boolean(setupAction);
          start.onclick = () => runSetup('worker', async () => {
            const result = await api.bitStartWorker(project);
            await refreshBit();
            return result;
          });
          ownership.append(start);
        }
        if (setup.handoverReady && !setup.handover?.accepted) {
          row('Handover smoke command', setup.smokeCommand, ownership);
          const accept = h('button', 'btn ghost sm', 'Verify and accept handover');
          accept.type = 'button';
          accept.disabled = paused || !st.configValid || Boolean(setupAction);
          accept.onclick = () => runSetup('handover', () => api.bitAcceptHandover(project, setup.command, setup.smokeCommand));
          ownership.append(accept);
        }

        const next = h('section', 'bit-sec');
        next.append(h('h3', '', 'Next step'));
        const guidance = !st.configValid ? 'Review and correct the Bit configuration.'
          : paused ? 'Resume Bit to continue.'
          : !workerRunning ? 'Start monitoring to collect incidents from this project.'
          : !setup.command ? 'Set a project test command in Bit settings.'
          : !record || record.status === 'stale' ? 'Run the project check on the current files.'
          : record.status !== 'passed' ? 'Review the test output, then run the check again.'
          : !data.maintenanceEnabled ? 'Enable incident maintenance in bit.config.json to configure verified repairs.'
          : !setup.handover?.accepted ? setup.handoverReady ? 'Verify and accept the prepared handover.'
            : 'Prepare a Brain-to-Bit handover for this project.'
          : 'Review incidents as they arrive.';
        next.append(h('p', '', guidance));
        const edit = h('button', 'btn ghost sm', 'Open Bit configuration');
        edit.type = 'button';
        edit.onclick = () => { closeModal(); Editor.openFile('bit.config.json'); };
        next.append(edit);
        if (setupError || !st.configValid) {
          const error = h('p', '', setupError || (st.errors || []).join('; ') || 'Bit configuration is invalid.');
          error.setAttribute('role', 'alert');
          body.append(error);
        }
        body.append(checks, ownership, next);
      }
      if (tab === 'incidents') renderBitIncidents(body, project, data);
      if (tab === 'overview') {
        const grid = h('div', 'bit-grid');
        const stats = [
          ['State', st.state || 'SLEEPING'],
          ['Standalone Worker', st.worker?.status || 'not-started'],
          ['Fixes Today', `${dash.daily?.fixesApplied ?? 0} / ${data.budget?.maxFixesPerDay ?? 3}`],
          ['Pending', String(pending.length)],
          ['Inbox Plans', String((data.inbox || []).length)],
        ];
        if (dash.repairMetrics?.completedIncidents) {
          stats.push(['Verified repairs', `${dash.repairMetrics.verifiedIncidents} / ${dash.repairMetrics.completedIncidents}`]);
        }
        for (const [k, v] of stats) {
          const card = h('div', 'bit-stat');
          card.append(h('div', 'bit-stat-k', k), h('div', 'bit-stat-v', v));
          grid.append(card);
        }
        body.append(grid);

        const verSec = h('div', 'bit-sec');
        verSec.append(h('div', 'bit-sec-h', 'Verification Profile'));
        if (!(data.verifySteps || []).length) {
          verSec.append(h('div', 'muted', 'No automated test/typecheck/build detected (propose-only mode).'));
        } else {
          for (const s of data.verifySteps) {
            const r = h('div', 'bit-row');
            r.append(h('span', '', `${s.name}: ${s.cmd}`), h('span', 'bit-badge', s.required !== false ? 'required' : 'optional'));
            verSec.append(r);
          }
        }
        body.append(verSec);

        const planSec = h('div', 'bit-sec');
        planSec.append(h('div', 'bit-sec-h', 'Planned Work & Queue'));
        const qItems = data.queue || [];
        const inboxItems = data.inbox || [];
        if (!qItems.length && !inboxItems.length) {
          planSec.append(h('div', 'muted', 'Nothing queued right now — monitoring browser & terminal errors live.'));
        } else {
          for (const q of qItems.slice(0, 5)) {
            const r = h('div', 'bit-row');
            r.append(h('span', '', `[Queue] ${q.kind}: ${String(q.text || '').slice(0, 80)}`), h('span', 'bit-badge', `P${q.priority}`));
            planSec.append(r);
          }
          for (const inb of inboxItems.slice(0, 5)) {
            const r = h('div', 'bit-row');
            r.append(h('span', '', `[Inbox] ${inb.title}`), h('span', 'bit-badge', inb.category || inb.status));
            planSec.append(r);
          }
        }
        const scan = h('button', 'btn ghost sm', 'Find test gaps');
        const suggestions = h('div');
        scan.onclick = async () => {
          scan.disabled = true;
          try {
            const testPlan = await api.bitTestPlan(project);
            if (testPlan.length === 0) suggestions.replaceChildren(h('div', 'muted', 'No suggested test files.'));
            else suggestions.replaceChildren(...testPlan.slice(0, 4).map((item) => h('div', 'bit-row', `Add tests for ${item.sourceFile}`)));
          } catch (error) {
            suggestions.replaceChildren(h('div', 'muted', error.message));
          } finally { scan.disabled = false; }
        };
        planSec.append(scan, suggestions);
        body.append(planSec);
      } else if (tab === 'proposals') {
        if (!proposals.length) {
          body.append(h('div', 'muted', 'No proposals yet. Bit creates proposals when errors occur.'));
        } else {
          for (const p of [...proposals].reverse().slice(0, 12)) {
            const card = h('div', 'bit-sec');
            const top = h('div', 'bit-row');
            top.style.borderTop = '0';
            top.append(h('strong', '', p.proposalId), h('span', 'bit-badge', `${p.status} · ${p.verificationLevel || 'UNVERIFIED'} · risk ${p.riskScore ?? '—'}/100`));
            card.append(top, h('div', '', p.diffSummary || p.action));
            if (p.pendingReason) card.append(h('div', 'muted', p.pendingReason));
            if (p.filesChanged?.length) card.append(h('div', 'muted', `Files: ${p.filesChanged.join(', ')}`));
            if (p.patch) {
              const pre = h('pre', '');
              pre.style.cssText = 'max-height:150px;overflow:auto;font-size:11.5px;padding:8px;border-radius:6px;background:var(--bg)';
              pre.textContent = p.patch;
              card.append(pre);
            }
            if (p.status === 'pending') {
              const acts = h('div', '');
              acts.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
              const rej = h('button', 'btn ghost sm', 'Reject');
              rej.onclick = async () => {
                await api.bitDecide?.(S.project, { proposalId: p.proposalId, decision: 'reject', reason: 'Rejected from Control Center' });
                await refreshBit();
                render();
              };
              const app = h('button', 'btn primary sm', p.patch ? 'Approve & Apply' : 'Approve & Fix');
              app.onclick = async () => {
                const r = await api.bitDecide?.(S.project, { proposalId: p.proposalId, decision: 'approve' });
                toast(r?.ok ? `Approved ${p.proposalId} (${r.status})` : (r?.error || 'Approve failed'));
                await refreshBit();
                loadTree();
                render();
              };
              acts.append(rej, app);
              card.append(acts);
            }
            body.append(card);
          }
        }
      } else if (tab === 'activity') {
        const audSec = h('div', 'bit-sec');
        audSec.append(h('div', 'bit-sec-h', 'Recent Activity'));
        const tail = st.auditTail || [];
        if (!tail.length) audSec.append(h('div', 'muted', 'No audit events yet.'));
        for (const a of [...tail].reverse()) {
          const r = h('div', 'bit-row');
          r.append(h('span', '', `${a.event}${a.proposalId ? ` (${a.proposalId})` : ''}`), h('span', 'bit-badge', (a.timestamp || '').slice(11, 19)));
          audSec.append(r);
        }
        body.append(audSec);

        const memSec = h('div', 'bit-sec');
        memSec.append(h('div', 'bit-sec-h', 'Learned Fingerprints & Suppressions'));
        const topFps = st.memorySummary?.topFingerprints || [];
        const supList = data.suppressed || [];
        if (!topFps.length && !supList.length) memSec.append(h('div', 'muted', 'No memory records yet.'));
        for (const f of topFps) {
          const r = h('div', 'bit-row');
          r.append(h('span', '', `${f.kind} (${f.fingerprint.slice(0, 16)}…)`), h('span', 'bit-badge', `${Math.round((f.confidence || 0) * 100)}%`));
          memSec.append(r);
        }
        for (const s of supList) {
          const r = h('div', 'bit-row');
          r.append(h('span', '', `Suppressed: ${s.kind} (${s.consecutiveFailures} fails)`));
          const btn = h('button', 'btn ghost sm', 'Unsuppress');
          btn.onclick = async () => { await api.bitUnsuppress?.(S.project, s.fingerprint); render(); };
          r.append(btn);
          memSec.append(r);
        }
        body.append(memSec);
      } else if (tab === 'radar') {
        const radSec = h('div', 'bit-sec');
        radSec.append(h('div', 'bit-sec-h', 'Radar Report'));
        if (!data.radar) {
          radSec.append(h('div', 'muted', 'No Radar scan run yet. Click "Scan Radar" below to check OSV vulnerabilities.'));
        } else {
          radSec.append(h('div', '', `Total items: ${data.radar.total} · Security: ${(data.radar.securityPatches || []).length} · Feature ideas: ${(data.radar.featureIdeas || []).length}`));
        }
        const scanBtn = h('button', 'btn ghost sm', 'Scan OSV & Radar');
        scanBtn.style.alignSelf = 'flex-start';
        scanBtn.onclick = async () => { toast('Scanning OSV & Radar…'); await api.bitRadar?.(S.project); render(); };
        radSec.append(scanBtn);
        body.append(radSec);

        const pbSec = h('div', 'bit-sec');
        pbSec.append(h('div', 'bit-sec-h', 'Project Playbook'));
        const rules = [...(data.playbook?.rejectionRules || []), ...(data.playbook?.conventions || [])];
        if (!rules.length) pbSec.append(h('div', 'muted', 'No playbook rules recorded yet.'));
        for (const rule of rules.slice(0, 8)) {
          const txt = typeof rule === 'string' ? rule : rule.text;
          pbSec.append(h('div', 'bit-row', txt));
        }
        body.append(pbSec);
      }

      foot.innerHTML = '';
      const docBtn = h('button', 'btn ghost sm', 'Doctor');
      docBtn.onclick = async () => {
        const d = await api.bitDoctor?.(S.project);
        const bad = (d?.checks || []).filter((c) => !c.ok).map((c) => c.name);
        toast(d?.ok ? `Bit Doctor: all ${d.checks.length} checks healthy` : `Bit Doctor issues: ${bad.join(', ')}`);
      };
      const killBtn = h('button', 'btn ghost sm', st.state === 'KILLED' ? 'Resume Bit' : 'Kill Switch');
      killBtn.onclick = async () => {
        if (st.state === 'KILLED') await api.bitResume?.(S.project);
        else await api.bitKill?.(S.project);
        await refreshBit();
        render();
      };
      const refreshBtn = h('button', 'btn ghost sm', 'Refresh status');
      refreshBtn.onclick = () => render();
      const checkBtn = h('button', 'btn ghost sm', 'Scan for incidents');
      checkBtn.onclick = async () => {
        checkBtn.disabled = true;
        checkBtn.textContent = 'Checking…';
        try {
          const r = await api.bitCheck?.(project);
          if (S.project === project) await refreshBit();
          toast(r?.ok ? `Bit scan complete · ${r.findings} findings · ${r.incidents} total incidents` : (r?.error || 'Check failed'));
        } catch (error) { toast(error.message); }
        finally {
          checkBtn.disabled = false;
          checkBtn.textContent = 'Scan for incidents';
          if (bg.isConnected) await render();
        }
      };
      foot.append(docBtn, killBtn, refreshBtn, checkBtn);
    };

    mod.append(mh, tabsEl, body, foot);
    bg.append(mod);
    bg.onclick = (e) => { if (e.target === bg) closeModal(); };
    document.body.appendChild(bg);
    bitControl = { project, close: closeModal, refreshWorker: () => tab === 'setup' && !setupAction ? render() : undefined };
    cl.focus();
    await render();
  }
  async function refreshGit() {
    const project = S.project;
    if (bitControl && bitControl.project !== project) bitControl.close();
    if (!project) { S.git = null; S.bit = null; S.bitPending = null; renderBitTopBtn(); renderScm(); renderStatus(); return; }
    const [gitRes, bitRes] = await Promise.all([
      api.gitStatus(project).catch(() => null),
      api.bitStatus?.(project).catch(() => null),
    ]);
    if (S.project !== project) return;
    if (gitRes) S.git = gitRes;
    if (bitRes) S.bit = bitRes;
    if (S.bit?.installed) S.bitPending = null;
    renderBitTopBtn();
    renderScm(); renderStatus();
  }
  let commitDraft = '';
  async function renderScm() {
    const box = $('#scm');
    const g = S.git;
    const count = g?.isRepo ? g.files.length : 0;
    $('#scmCount').hidden = !count; $('#scmCount').textContent = count > 99 ? '99+' : count;
    $('#branchBtn').hidden = !g?.isRepo; $('#branchName').textContent = g?.branch || '';
    if (!$('[data-side="scm"]').offsetParent) return;
    box.innerHTML = '';
    if (!S.project) { box.appendChild(h('div', 'empty', 'Open a folder to use source control.')); return; }
    if (!g?.isRepo) {
      const e = h('div', 'empty', 'This folder is not a git repository.');
      const b = h('button', 'btn sm', 'Initialize repository'); b.onclick = async () => { await api.gitInit(S.project); refreshGit(); };
      e.append(h('br'), b); box.appendChild(e); return;
    }
    const top = h('div', 'scm-box');
    const brWrap = h('div', 'scm-branch-wrap');
    const br = h('button', 'scm-branch');
    br.type = 'button';
    br.title = 'Switch or create git branch';
    const ahead = Number(g.ahead) || 0, behind = Number(g.behind) || 0;
    br.innerHTML = `${icon('branch', 'sm')}<b>${esc(g.branch)}</b><span class="meta">${ahead ? `↑${ahead} ` : ''}${behind ? `↓${behind}` : ''}</span>${icon('chevronDown', 'xs')}`;
    br.onclick = async (e) => {
      e.stopPropagation();
      const existing = $('.scm-branch-pop', brWrap);
      if (existing) { existing.remove(); return; }
      const info = await api.gitBranches?.(S.project).catch(() => ({ current: g.branch, local: [g.branch] }));
      const pop = h('div', 'scm-branch-pop');
      for (const bName of info?.local || [g.branch]) {
        const item = h('button', 'scm-br-item' + (bName === g.branch ? ' on' : ''));
        item.type = 'button';
        item.innerHTML = `${icon('branch', 'xs')}<span class="grow"></span>${bName === g.branch ? icon('check', 'xs') : ''}`;
        $('.grow', item).textContent = bName;
        item.onclick = async () => {
          pop.remove();
          if (bName === g.branch) return;
          const r = await api.gitCheckout?.(S.project, bName, false);
          if (r?.error) toast(r.error); else { toast(`Switched to ${bName}`); Editor.reloadAll?.(); refreshGit(); loadTree(); }
        };
        pop.appendChild(item);
      }
      const createBtn = h('button', 'scm-br-item');
      createBtn.type = 'button';
      createBtn.innerHTML = `${icon('plus', 'xs')}<span class="grow">Create new branch…</span>`;
      createBtn.onclick = async () => {
        pop.remove();
        const name = await promptBox('New git branch', '');
        if (!name) return;
        const r = await api.gitCheckout?.(S.project, name, true);
        if (r?.error) toast(r.error); else { toast(`Created and switched to ${name}`); refreshGit(); }
      };
      pop.appendChild(createBtn);
      brWrap.appendChild(pop);
      const closePop = (ev) => { if (!pop.contains(ev.target) && ev.target !== br) { pop.remove(); document.removeEventListener('mousedown', closePop); } };
      setTimeout(() => document.addEventListener('mousedown', closePop), 0);
    };
    brWrap.appendChild(br);

    const stagedFiles = (g.files || []).filter((f) => f.staged);
    const unstagedFiles = (g.files || []).filter((f) => !f.staged);
    const ta = h('textarea', 'textarea'); ta.id = 'commitMsg'; ta.placeholder = 'Commit message'; ta.value = commitDraft || ''; ta.oninput = () => (commitDraft = ta.value);
    const row = h('div', 'btn-row');
    const gen = h('button', 'btn sm'); gen.type = 'button'; gen.innerHTML = icon('sparkles', 'xs') + 'Generate'; gen.title = 'Write the message with AI from the diff'; gen.disabled = !count; gen.onclick = generateCommitMessage;
    const commitTargetCount = stagedFiles.length || count;
    const commitLbl = stagedFiles.length ? `Commit staged (${stagedFiles.length})` : `Commit ${count} file${count === 1 ? '' : 's'}`;
    const commit = h('button', 'btn primary sm grow'); commit.type = 'button'; commit.innerHTML = icon('check', 'xs') + commitLbl;
    commit.disabled = !commitTargetCount;
    commit.onclick = async () => {
      const msg = ta.value.trim();
      if (!msg) { toast('Write or generate a commit message first'); ta.focus(); return; }
      commit.disabled = true;
      const r = await api.gitCommit(S.project, msg);
      if (r.error) toast(r.error); else { toast('Committed: ' + r.summary); commitDraft = ''; }
      refreshGit();
    };
    row.append(gen, commit);
    const prRow = h('div', 'btn-row scm-pr-row');
    const pushBtn = h('button', 'btn sm');
    pushBtn.type = 'button';
    pushBtn.innerHTML = `${icon('arrowUp', 'xs')}${ahead ? `Push ↑${ahead}` : 'Push'}`;
    pushBtn.title = !g.hasRemote ? 'Connect a GitHub remote first' : (ahead ? `Push ${ahead} commit${ahead === 1 ? '' : 's'} to origin` : (!g.upstream ? `Publish branch ${g.branch} to origin` : 'Branch is up to date with origin'));
    pushBtn.disabled = !g.hasRemote || (ahead === 0 && Boolean(g.upstream));
    pushBtn.onclick = async () => {
      pushBtn.disabled = true;
      pushBtn.textContent = 'Pushing…';
      const r = await api.gitPush(S.project);
      if (r?.error) toast(r.error);
      else toast(`Pushed ${r.branch || g.branch} to origin`);
      refreshGit();
    };
    const prBtn = h('button', 'btn sm pr-launch grow');
    prBtn.type = 'button';
    prBtn.innerHTML = `${icon('git', 'xs')}One-Click PR`;
    prBtn.title = !g.hasRemote ? 'Connect a GitHub remote first' : 'Auto-branch, AI summary, push & open GitHub PR (Shift+Click for instant submit)';
    prBtn.disabled = !g.hasRemote;
    prBtn.onclick = (e) => openPrLaunchpad({ instant: e.shiftKey });
    prRow.append(pushBtn, prBtn);
    top.append(brWrap, ta, row, prRow);
    if (g.hasIdentity === false) {
      const idCard = h('div', 'empty');
      idCard.style.cssText = 'text-align:left;padding:8px 10px;margin-top:8px;border:1px solid var(--line);border-radius:8px;';
      idCard.innerHTML = '<div style="font-size:12px;margin-bottom:6px;">Git name &amp; email not set for commits.</div>';
      const setupBtn = h('button', 'btn sm', 'Set Git Identity');
      setupBtn.onclick = async () => {
        const name = await promptText('Git user.name', 'Your Name');
        if (!name) return;
        const email = await promptText('Git user.email', 'you@example.com');
        if (!email) return;
        const res = await api.gitSetIdentity?.(S.project, { name, email });
        if (res?.error) toast(res.error); else { toast('Git identity saved'); refreshGit(); }
      };
      idCard.appendChild(setupBtn);
      top.appendChild(idCard);
    }
    if (g.hasRemote === false) {
      const remCard = h('div', 'empty');
      remCard.style.cssText = 'text-align:left;padding:8px 10px;margin-top:8px;border:1px solid var(--line);border-radius:8px;';
      remCard.innerHTML = '<div style="font-size:12px;margin-bottom:6px;">Local repository only — connect a GitHub URL to Push or open PRs.</div>';
      const remBtn = h('button', 'btn sm', 'Connect Remote');
      remBtn.onclick = async () => {
        const url = await promptText('GitHub repository URL', 'https://github.com/user/repo.git');
        if (!url) return;
        const res = await api.gitSetRemote?.(S.project, url);
        if (res?.error) toast(res.error); else { toast('Remote connected'); refreshGit(); }
      };
      remCard.appendChild(remBtn);
      top.appendChild(remCard);
    }
    if (!count) {
      const note = h('div', 'muted', 'No changes yet — edit or create a file to commit.');
      note.style.cssText = 'font-size:11.5px;margin-top:6px;';
      top.appendChild(note);
    }
    box.appendChild(top);

    const resolveConflict = async (rel, choice) => {
      const r = await api.readFile(S.project, rel).catch(() => null);
      if (!r?.content) { toast(`Could not read ${rel}`); return; }
      const re = /<<<<<<<[^\r\n]*\r?\n([\s\S]*?)=======\r?\n([\s\S]*?)>>>>>>>[^\r\n]*(?:\r?\n)?/g;
      if (!re.test(r.content)) { toast('No conflict markers found'); return; }
      const resolved = r.content.replace(re, (_m, ours, theirs) => choice === 'ours' ? ours : choice === 'theirs' ? theirs : ours + theirs);
      await api.writeFile(S.project, rel, resolved);
      await api.gitStage?.(S.project, rel);
      Editor.reloadFile(rel);
      refreshGit();
      toast(`Resolved ${baseName(rel)} (${choice})`);
    };
    const makeFileRow = (f, isStaged) => {
      const r = h('div', 'row');
      const isConflict = f.status === 'conflicted' || f.status === 'unmerged' || f.unmerged;
      const stKey = isConflict ? 'deleted' : (['modified', 'added', 'untracked', 'deleted', 'renamed'].includes(f.status) ? f.status : 'modified');
      const letter = isConflict ? '!' : ({ modified: 'M', added: 'A', untracked: 'U', deleted: 'D', renamed: 'R' }[stKey] || 'M');
      r.innerHTML = `${icon('file', 'ficon')}<span class="t"></span><span class="scm-file-acts"></span><span class="st-letter st-${stKey}">${letter}</span>`;
      $('.t', r).textContent = f.path; r.title = f.path + (isConflict ? ' — merge conflict' : ' — click to view diff');
      r.onclick = () => isConflict ? Editor.openFile(f.path) : Editor.openGitDiff(f.path);
      const acts = $('.scm-file-acts', r);
      if (isConflict) {
        for (const c of ['ours', 'theirs', 'both']) {
          const b = h('button', '', c[0].toUpperCase());
          b.type = 'button'; b.title = `Accept ${c}`;
          b.onclick = (e) => { e.stopPropagation(); resolveConflict(f.path, c); };
          acts.appendChild(b);
        }
      } else if (isStaged) {
        const un = h('button'); un.type = 'button'; un.title = 'Unstage file'; un.innerHTML = icon('undo', 'xs');
        un.onclick = async (e) => { e.stopPropagation(); const res = await api.gitUnstage?.(S.project, f.path); if (res?.error) toast(res.error); refreshGit(); };
        acts.appendChild(un);
      } else {
        const disc = h('button', 'disc'); disc.type = 'button'; disc.title = f.status === 'untracked' ? 'Delete untracked file' : 'Discard changes'; disc.innerHTML = icon('undo', 'xs');
        disc.onclick = async (e) => {
          e.stopPropagation();
          if (!(await confirmBox(`Discard changes to ${baseName(f.path)}?`, f.status === 'untracked' ? 'This untracked file will be permanently deleted.' : 'All uncommitted changes to this file will be lost.', 'Discard'))) return;
          const res = await api.gitDiscard?.(S.project, f.path);
          if (res?.error) toast(res.error); else { toast(`Discarded ${baseName(f.path)}`); Editor.reloadFile(f.path); refreshGit(); loadTree(); }
        };
        const stg = h('button'); stg.type = 'button'; stg.title = 'Stage file'; stg.innerHTML = icon('plus', 'xs');
        stg.onclick = async (e) => { e.stopPropagation(); const res = await api.gitStage?.(S.project, f.path); if (res?.error) toast(res.error); refreshGit(); };
        acts.append(disc, stg);
      }
      return r;
    };

    if (stagedFiles.length) {
      const gh = h('div', 'scm-group-head');
      gh.innerHTML = `<span class="group-label">Staged (${stagedFiles.length})</span><span class="scm-group-acts"><button type="button" class="icon-btn" title="Unstage all">${icon('undo', 'xs')}</button></span>`;
      $('button', gh).onclick = async () => { await api.gitUnstage?.(S.project, ''); refreshGit(); };
      box.appendChild(gh);
      for (const f of stagedFiles.slice(0, 150)) box.appendChild(makeFileRow(f, true));
      if (stagedFiles.length > 150) box.appendChild(h('div', 'muted', `Showing 150 of ${stagedFiles.length} staged files`));
    }
    if (unstagedFiles.length) {
      const gh = h('div', 'scm-group-head');
      gh.innerHTML = `<span class="group-label">Changes (${unstagedFiles.length})</span><span class="scm-group-acts"><button type="button" class="icon-btn" title="Stage all">${icon('plus', 'xs')}</button></span>`;
      $('button', gh).onclick = async () => { await api.gitStage?.(S.project, ''); refreshGit(); };
      box.appendChild(gh);
      for (const f of unstagedFiles.slice(0, 150)) box.appendChild(makeFileRow(f, false));
      if (unstagedFiles.length > 150) box.appendChild(h('div', 'muted', `Showing 150 of ${unstagedFiles.length} changed files`));
    }
    const log = await api.gitLog(S.project);
    if (log.length) {
      box.appendChild(h('div', 'group-label', 'Recent commits'));
      for (const c of log.slice(0, 12)) {
        const r = h('div', 'commit-row');
        r.style.cursor = 'pointer';
        r.innerHTML = `<span class="h">${esc(c.hash)}</span><span class="s"></span><span>${esc(c.when.replace(' ago', ''))}</span>`;
        $('.s', r).textContent = c.subject;
        r.title = `${c.subject}\n${c.author}, ${c.when} (click to copy hash)`;
        r.onclick = () => { navigator.clipboard.writeText(c.hash); toast(`Copied commit ${c.hash}`); };
        box.appendChild(r);
      }
    }
  }
  async function generateCommitMessage() {
    if (!S.project) return;
    showSide('scm');
    const ta = $('#commitMsg');
    if (ta) { ta.value = 'Writing commit message…'; ta.disabled = true; }
    const r = await api.gitMessage(S.project, currentOpts().model);
    const t2 = $('#commitMsg');
    if (t2) { t2.disabled = false; t2.value = r.message || ''; commitDraft = t2.value; }
    if (r.error) toast(r.error);
  }

  async function openPrLaunchpad({ instant = false } = {}) {
    if (!S.project) { toast('Open a git project first'); return; }
    const model = currentOpts().model;

    if (instant) {
      toast('Preparing One-Click PR…');
      const ctx = await api.gitPrContext(S.project, model);
      if (ctx?.error) { toast(ctx.error); return; }
      const d = ctx.draft || {};
      const res = await api.gitOneClickPr(S.project, {
        branch: d.branch,
        base: ctx.defaultBranch || 'main',
        title: d.title,
        body: d.body,
        commitMessage: $('#commitMsg')?.value?.trim() || d.commitMessage || d.title,
      });
      if (res?.error) { toast(res.error); return; }
      refreshGit();
      loadTree();
      if (res.url) {
        navigator.clipboard?.writeText(res.url).catch(() => {});
        api.openExternal?.(res.url);
        toast(res.existing ? `PR #${res.number || ''} updated & copied!` : `PR #${res.number || ''} created & copied!`);
      }
      return;
    }

    const o = h('div', 'overlay center');
    const m = h('div', 'modal pr-modal');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.innerHTML = `
      <div class="modal-head">
        <h2>One-Click Pull Request</h2>
        <button type="button" class="icon-btn modal-close" title="Close">${icon('x', 'xs')}</button>
      </div>
      <div class="modal-body">
        <div class="pr-banner"><div class="pr-banner-head"><span class="pr-pill">Analyzing diff & Ship Readiness…</span></div></div>
      </div>
      <div class="modal-foot"></div>
    `;
    o.appendChild(m);
    document.body.appendChild(o);
    const release = trapFocus(m);
    const closeModal = () => { document.removeEventListener('keydown', onEsc, true); release(); o.remove(); };
    const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeModal(); } };
    document.addEventListener('keydown', onEsc, true);
    $('.modal-close', m).onclick = closeModal;
    o.onclick = (e) => { if (e.target === o) closeModal(); };

    const bodyEl = $('.modal-body', m);
    const footEl = $('.modal-foot', m);

    const renderSuccess = (res) => {
      bodyEl.innerHTML = '';
      footEl.innerHTML = '';
      const banner = h('div', 'pr-banner ok');
      const head = h('div', 'pr-banner-head');
      const pill = h('span', 'pr-pill ok', res.existing ? 'PR UPDATED' : 'PR CREATED');
      const title = h('strong', '', res.number ? `Pull Request #${res.number}` : 'Pull Request ready');
      head.append(pill, title);
      banner.appendChild(head);
      if (res.branch && res.base) {
        banner.appendChild(h('div', '', `Branch: ${res.branch} → ${res.base}${res.committed ? ' · auto-committed' : ''}${res.pushed ? ' · pushed' : ''}`));
      }
      if (res.url) {
        const link = h('button', 'pr-link', res.url);
        link.type = 'button';
        link.onclick = () => api.openExternal?.(res.url);
        banner.appendChild(link);
      }
      bodyEl.appendChild(banner);
      const copyBtn = h('button', 'btn', 'Copy Link');
      copyBtn.type = 'button';
      copyBtn.onclick = () => { if (res.url) { navigator.clipboard?.writeText(res.url); toast('PR link copied'); } };
      const openBtn = h('button', 'btn primary', 'Open in Browser');
      openBtn.type = 'button';
      openBtn.onclick = () => { if (res.url) api.openExternal?.(res.url); closeModal(); };
      const doneBtn = h('button', 'btn', 'Done');
      doneBtn.type = 'button';
      doneBtn.onclick = closeModal;
      footEl.append(doneBtn, copyBtn, openBtn);
      refreshGit();
      loadTree();
    };

    const loadContext = async () => {
      const ctx = await api.gitPrContext(S.project, model);
      if (!document.body.contains(o)) return;
      if (ctx?.error) {
        bodyEl.innerHTML = '';
        const errB = h('div', 'pr-banner err');
        errB.textContent = ctx.error;
        bodyEl.appendChild(errB);
        footEl.innerHTML = '';
        const closeB = h('button', 'btn', 'Close');
        closeB.type = 'button';
        closeB.onclick = closeModal;
        footEl.appendChild(closeB);
        return;
      }

      const r = ctx.readiness || {};
      const ci = r.ci || {};
      const st = ctx.status || {};
      const draft = ctx.draft || {};
      const baseDefault = ctx.defaultBranch || 'main';
      const isDefaultBr = st.branch === baseDefault || st.branch === 'main' || st.branch === 'master' || st.branch === 'HEAD';

      bodyEl.innerHTML = '';
      footEl.innerHTML = '';

      // Readiness / CI status banner
      const hasHardBlock = Boolean(r.git?.conflictFiles?.length || r.git?.markerFiles?.length || (r.securityFindings || []).some((f) => f.severity === 'high'));
      const bannerTone = hasHardBlock ? 'err' : (r.warnings?.length || r.blockers?.length ? 'warn' : 'ok');
      const banner = h('div', `pr-banner ${bannerTone}`);
      const bHead = h('div', 'pr-banner-head');
      const verdictPill = h('span', `pr-pill ${bannerTone}`, r.verdict || 'READY');
      const riskPill = h('span', 'pr-pill', `RISK: ${(r.risk || 'low').toUpperCase()}`);
      const diffSummary = h('span', 'meta', `${r.git?.changedFiles?.length || 0} file(s) · +${r.git?.additions || 0}/-${r.git?.deletions || 0}`);
      bHead.append(verdictPill, riskPill, diffSummary);
      if (draft.aiGenerated) bHead.appendChild(h('span', 'pr-pill ok', 'AI DRAFT'));
      banner.appendChild(bHead);

      if (!ci.ghAvailable) {
        banner.appendChild(h('div', '', 'GitHub CLI (`gh`) not detected. Install via `winget install GitHub.cli` and run `gh auth login`.'));
      } else if (!ci.authenticated) {
        banner.appendChild(h('div', '', 'GitHub CLI is not signed in. Run `gh auth login` in Terminal to create PRs.'));
      } else if (ci.hasPr && ci.pr) {
        const ciSummary = `✓ ${ci.passedChecks?.length || 0}  ✕ ${ci.failingChecks?.length || 0}  ⏳ ${ci.pendingChecks?.length || 0}`;
        banner.appendChild(h('div', '', `Open PR #${ci.pr.number} (${ci.pr.mergeStateStatus || 'UNKNOWN'}) · CI: ${ciSummary}`));
      }

      const notes = [...(r.blockers || []), ...(r.warnings || [])].slice(0, 5);
      if (notes.length) {
        const ul = h('ul', 'pr-list');
        for (const n of notes) ul.appendChild(h('li', '', n));
        banner.appendChild(ul);
      }
      bodyEl.appendChild(banner);

      // Existing PR fast-path view
      if (ci.hasPr && ci.pr) {
        const linkBtn = h('button', 'pr-link', ci.pr.url);
        linkBtn.type = 'button';
        linkBtn.onclick = () => api.openExternal?.(ci.pr.url);
        bodyEl.appendChild(linkBtn);

        const cancelBtn = h('button', 'btn', 'Close');
        cancelBtn.type = 'button';
        cancelBtn.onclick = closeModal;
        const openBtn = h('button', 'btn', 'Open in Browser');
        openBtn.type = 'button';
        openBtn.onclick = () => api.openExternal?.(ci.pr.url);
        const pushUpdateBtn = h('button', 'btn primary', (st.files?.length || st.ahead > 0) ? 'Commit, Push & Update PR' : 'Sync & Open PR');
        pushUpdateBtn.type = 'button';
        pushUpdateBtn.disabled = hasHardBlock || !ci.ghAvailable || !ci.authenticated;
        pushUpdateBtn.onclick = async () => {
          pushUpdateBtn.disabled = true;
          pushUpdateBtn.textContent = 'Syncing…';
          const res = await api.gitOneClickPr(S.project, {
            base: baseDefault,
            commitMessage: $('#commitMsg')?.value?.trim() || draft.commitMessage || ci.pr.title,
          });
          if (res?.error) { toast(res.error); pushUpdateBtn.disabled = false; pushUpdateBtn.textContent = 'Retry'; return; }
          renderSuccess(res);
        };
        footEl.append(cancelBtn, openBtn, pushUpdateBtn);
        return;
      }

      // New PR form
      const grid = h('div', 'pr-grid');
      const brField = h('div', 'pr-field');
      brField.innerHTML = `<label>${isDefaultBr ? 'New feature branch (auto-created)' : 'Source branch'}</label>`;
      const brInput = h('input', 'input sm');
      brInput.value = draft.branch || st.branch || 'feat/changes';
      brInput.disabled = !isDefaultBr;
      brField.appendChild(brInput);

      const baseField = h('div', 'pr-field');
      baseField.innerHTML = '<label>Base branch</label>';
      const baseInput = h('input', 'input sm');
      baseInput.value = baseDefault;
      baseField.appendChild(baseInput);
      grid.append(brField, baseField);

      const titleField = h('div', 'pr-field');
      titleField.innerHTML = '<label>Pull request title</label>';
      const titleInput = h('input', 'input sm');
      titleInput.value = draft.title || '';
      titleInput.placeholder = 'Concise summary of changes';
      titleField.appendChild(titleInput);

      const descField = h('div', 'pr-field');
      descField.innerHTML = '<label>Description (Markdown)</label>';
      const descInput = h('textarea', 'textarea');
      descInput.value = draft.body || '';
      descField.appendChild(descInput);

      const draftRow = h('label', 'pr-check-row');
      const draftChk = h('input');
      draftChk.type = 'checkbox';
      draftRow.append(draftChk, document.createTextNode('Create as Draft PR (auto-commits any uncommitted changes & pushes branch)'));

      bodyEl.append(grid, titleField, descField, draftRow);

      const cancelBtn = h('button', 'btn', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.onclick = closeModal;

      const regenBtn = h('button', 'btn', 'Regenerate AI');
      regenBtn.type = 'button';
      regenBtn.onclick = async () => {
        regenBtn.disabled = true;
        regenBtn.textContent = 'Drafting…';
        await loadContext();
      };

      const submitBtn = h('button', 'btn primary', 'Create Pull Request');
      submitBtn.type = 'button';
      submitBtn.disabled = hasHardBlock || !ci.ghAvailable || !ci.authenticated;
      submitBtn.onclick = async () => {
        if (!titleInput.value.trim()) { toast('Enter a PR title first'); titleInput.focus(); return; }
        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating PR…';
        const res = await api.gitOneClickPr(S.project, {
          branch: brInput.value.trim(),
          base: baseInput.value.trim() || baseDefault,
          title: titleInput.value.trim(),
          body: descInput.value.trim(),
          draft: draftChk.checked,
          commitMessage: $('#commitMsg')?.value?.trim() || draft.commitMessage || titleInput.value.trim(),
        });
        if (res?.error) {
          toast(res.error);
          submitBtn.disabled = false;
          submitBtn.textContent = 'Create Pull Request';
          return;
        }
        renderSuccess(res);
      };

      footEl.append(cancelBtn, regenBtn, submitBtn);
      titleInput.focus();
    };

    loadContext();
  }

  // ---------- inspector & stage ----------
  const STAGE_TABS = new Set(['browser', 'map', 'terminal', 'changes']);
  function renderStageHeader(activeStage) {
    const st = $('#stageTabs');
    const UI = window.DROPsUI;
    if (st && UI?.SegmentedControl && !st.dataset.built) {
      st.dataset.built = '1';
      st.appendChild(UI.SegmentedControl({
        activeId: activeStage || 'browser',
        items: [
          { id: 'browser', label: 'Preview', icon: 'globe', panelId: 'browserBody' },
          { id: 'terminal', label: 'Terminal', icon: 'terminal', panelId: 'termBody' },
          { id: 'changes', label: 'Changes', icon: 'changes', panelId: 'changesBody' },
          { id: 'map', label: 'Impact Map', icon: 'codeMap', panelId: 'mapBody' },
        ],
        onChange: (id) => switchTab(id, { auto: false }),
      }));
      st.firstElementChild.setAttribute('aria-label', 'Workspace stage');
      const activity = $('#stageActivity');
      activity.addEventListener('focusout', (ev) => {
        if (!activity.contains(ev.relatedTarget)) activity.open = false;
      });
      activity.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Escape' || !activity.open) return;
        ev.stopPropagation();
        activity.open = false;
        activity.querySelector('summary').focus();
      });
      document.addEventListener('pointerdown', (ev) => {
        if (!activity.contains(ev.target)) activity.open = false;
      });
      activity.ontoggle = () => { if (activity.open) renderBrowserActivity(currentView()); };
      $('#stagePreviewStop').onclick = stopCurrentRun;
    }
    if (st) {
      for (const b of st.querySelectorAll('.ui-seg-btn')) {
        const on = b.dataset.seg === activeStage;
        if (b.dataset.seg === 'map') b.hidden = !on;
        b.classList.toggle('is-on', on);
        b.tabIndex = on ? 0 : -1;
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      }
    }
    $('#stageMapBtn').setAttribute('aria-current', activeStage === 'map' ? 'true' : 'false');
    if (activeStage !== 'browser') $('#stageActivity').open = false;
    const meta = $('#stageMeta');
    if (!meta) return;
    meta.innerHTML = '';
    const mkWideBtn = () => {
      const b = h('button', 'ui-icon-btn stage-act-btn stage-wide-btn');
      b.type = 'button';
      const sync = () => {
        const wide = !!$('#body')?.classList.contains('browser-wide');
        b.classList.toggle('on', wide);
        b.innerHTML = icon(wide ? 'minimize' : 'maximize', 'xs');
        b.title = wide ? 'Restore panel width' : activeStage === 'browser' ? 'Expand browser stage' : 'Expand panel';
        b.setAttribute('aria-label', b.title);
      };
      sync();
      b.onclick = () => {
        const body = $('#body');
        if (!body) return;
        body.style.removeProperty('--insp-custom-w');
        const wide = body.classList.toggle('browser-wide');
        body.classList.toggle('browser-stage', activeStage === 'browser' || wide);
        if (wide) body.classList.remove('force-side');
        sync();
      };
      return b;
    };
    meta.appendChild(mkWideBtn());
  }

  function switchTab(name, opts = {}) {
    const isStage = STAGE_TABS.has(name);
    if (isStage) {
      if (!opts.auto) {
        S.stageUserClickedAt = Date.now();
        S.userInspLock = true;
      } else if (S.stageUserClickedAt && Date.now() - S.stageUserClickedAt < 30_000) {
        return;
      }
      S.activeStageTab = name;
      $('#body').classList.toggle('browser-stage', name === 'browser');
      renderStageHeader(name);
      $$('#stageBody > .tab-body').forEach((b) => (b.hidden = b.dataset.body !== name));
      renderPreviewStatus(currentView(), name);
    } else {
      if (!opts.auto) {
        S.userInspLock = true;
        S.userClosedInsp = false;
      }
      $$('#inspTabs button').forEach((b) => {
        const on = b.dataset.tab === name;
        b.classList.toggle('is-on', on);
        b.tabIndex = on ? 0 : -1;
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      $$('#inspector > .tab-body').forEach((b) => (b.hidden = b.dataset.body !== name));
    }
    const bKey = currentView()?.data?.projectDir || S.project || 'default';
    if (name === 'browser') {
      const bd = $('#browserBadge'); if (bd) bd.hidden = true;
      if (typeof renderBrowserPane === 'function') renderBrowserPane(currentView(), false);
      api.browserStream?.(bKey, 'start').then((r) => {
        const cv = currentView();
        if (r?.frame && cv && !cv.browserFrame) { cv.browserFrame = { ...r.frame, step: 'live' }; renderBrowserPane(cv, false); }
      }).catch(() => {});
    } else if (isStage) {
      api.browserStream?.(bKey, 'stop').catch(() => {});
    }
    if (name === 'terminal') renderProcs();
    if (name === 'plan') renderPlan();
    if (name === 'tasks') renderTasks();
    if (name === 'changes') renderChanges({ refreshSelected: true });
    if (name === 'map') renderMap();
    if (name === 'problems') renderProblems();
    if (name === 'activity') renderToolActivity();
    if (name === 'proof') renderProof();
  }

  function renderProof(busy = currentView()?.busy) {
    const box = $('#proofBody');
    if (!box || box.hidden) return;
    const checks = currentView()?.proof || [];
    if (!checks.length) {
      box.replaceChildren(h('p', 'empty', busy ? 'No requirement checks recorded in the current turn yet.' : 'No requirements checked or identified as changed in the latest turn.'));
      return;
    }
    const list = h('ul', 'activity-steps');
    for (const check of checks) {
      const item = h('li', 'proof-check');
      const header = h('div', 'activity-step');
      header.append(h('strong', 'activity-step-label', `${check.id} · ${check.text}`), h('span', 'activity-step-status', check.status));
      item.append(header);
      if (check.summary) item.append(h('div', 'proof-check-detail', check.summary));
      if (check.at) {
        const at = new Date(check.at);
        const timestamp = h('time', 'proof-check-detail', at.toLocaleString());
        timestamp.dateTime = at.toISOString();
        item.append(timestamp);
      }
      list.append(item);
    }
    box.replaceChildren(list);
  }

  let activityFrame = 0;
  let activitySignature = '';
  let activityView;
  function renderToolActivity() {
    const box = $('#activityBody');
    if (!box || box.hidden || activityFrame) return;
    activityFrame = requestAnimationFrame(() => {
      activityFrame = 0;
      if (box.hidden) return;
      const v = currentView();
      if (!v) {
        activitySignature = '';
        box.replaceChildren();
        return;
      }
      const past = [...v.activityTurns.keys()].filter((index) => index < v.activityTurnIndex).reverse();
      const selected = v.selectedActivityTurn;
      const steps = [...(selected === null ? v.activity : v.activityTurns.get(selected) || [])]
        .sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
      const recoveredFor = (id) => Boolean(v.tools.get(id)?.el.classList.contains('recovered') || v.data.toolMeta?.[id]?.recovered);
      const signature = JSON.stringify([v.id, selected, past, steps, steps.map((step) => [recoveredFor(step.id), v.tools.has(step.id)])]);
      if (v === activityView && signature === activitySignature) return;
      activityView = v;
      activitySignature = signature;
      let picker = box.querySelector('select');
      if (past.length) {
        picker ||= h('select', 'activity-turn-picker');
        picker.setAttribute('aria-label', 'Activity turn');
        const optionsSignature = past.join(',');
        if (picker.dataset.turns !== optionsSignature) {
          picker.replaceChildren(new Option('Latest turn', ''), ...past.map((index) => new Option(`Turn ${index + 1}`, String(index))));
          picker.dataset.turns = optionsSignature;
        }
        picker.value = selected === null ? '' : String(selected);
        picker.onchange = () => {
          v.selectedActivityTurn = picker.value === '' ? null : Number(picker.value);
          renderToolActivity();
        };
      }
      const list = h('ol', 'activity-steps');
      for (const step of steps) {
        const card = v.tools.get(step.id);
        const recovered = recoveredFor(step.id);
        const status = step.denied ? 'Blocked' : step.ok ? 'Done' : recovered ? 'Recovered' : 'Failed';
        const item = h('li', 'activity-step');
        const label = [step.name && toolInfo(step.name)[0], step.summary].filter(Boolean).join(' · ');
        if (card) {
          const link = h('button', 'ui-text-btn activity-step-label', label);
          link.type = 'button';
          link.title = label;
          link.onclick = () => focusToolCard(v, card);
          item.appendChild(link);
        } else {
          item.appendChild(h('span', 'activity-step-label', label));
        }
        const time = Number.isFinite(step.durationMs)
          ? step.durationMs < 1000 ? `${step.durationMs}ms` : `${(step.durationMs / 1000).toFixed(1)}s` : '';
        item.appendChild(h('span', 'activity-step-status', [status, time].filter(Boolean).join(' · ')));
        list.appendChild(item);
      }
      const focusedPicker = document.activeElement === picker;
      box.replaceChildren(...(past.length ? [picker] : []), steps.length ? list : h('div', 'empty', 'No tool activity in this turn.'));
      if (focusedPicker && past.length) picker.focus();
    });
  }

  function renderProblemEvidence() {
    const box = $('#problemsBody');
    const evidence = $('.prob-evidence', box);
    const view = currentView();
    const entries = [];
    const linked = new Set();
    for (const check of view?.data.verificationChecks || []) {
      if (!check.failure) continue;
      if (check.toolId) linked.add(check.toolId);
      entries.push({ kind: /\b(?:test|pytest|vitest|jest)\b/i.test(check.display) ? 'Test failure' : 'Verification failure',
        text: `${check.display} · ${check.failure}`, toolId: check.toolId });
    }
    for (const step of view?.activity || []) {
      if (step.ok || linked.has(step.id) || view.data.toolMeta?.[step.id]?.recovered || view.tools.get(step.id)?.el.classList.contains('recovered')) continue;
      entries.push({ kind: step.denied ? 'Blocked tool' : 'Tool error', text: step.summary || step.name, toolId: step.id });
    }
    for (const check of view?.proof || []) {
      if (check.status === 'Failed') entries.push({ kind: 'Requirement', text: `${check.id} · ${check.text}`, proof: true });
    }
    const count = entries.length + Number(box.dataset.diagnostics || 0);
    const badge = $('#problemsBadge');
    if (badge) { badge.hidden = !count; badge.textContent = count; }
    if (!evidence) return;
    evidence.replaceChildren();
    if (!entries.length) return;
    evidence.append(h('h3', 'glance-title', 'Run problems'));
    for (const entry of entries) {
      const card = entry.toolId && view.tools.get(entry.toolId);
      const row = h(card || entry.proof ? 'button' : 'div', 'prob-row');
      row.append(h('span', 'prob-kind', entry.kind), h('span', 'prob-msg', entry.text));
      if (card || entry.proof) {
        row.type = 'button';
        row.onclick = () => card ? focusToolCard(view, card) : switchTab('proof');
      }
      evidence.append(row);
    }
  }

  async function renderProblems() {
    const box = $('#problemsBody');
    if (!box) return;
    box.innerHTML = '';
    box.dataset.project = S.project || '';
    const head = h('div', 'prob-head');
    const summary = h('span', 'muted', S.project ? 'Project diagnostics (TS/JS, JSON, Lint)' : 'Open a project first.');
    const acts = h('div', 'prob-head-acts');
    const sendAllBtn = h('button', 'btn sm primary', 'Fix All');
    sendAllBtn.hidden = true;
    const btn = h('button', 'btn sm', 'Run Check');
    acts.append(sendAllBtn, btn);
    head.append(summary, acts);
    box.appendChild(head);
    box.appendChild(h('div', 'prob-evidence'));
    box.dataset.diagnostics = '0';
    renderProblemEvidence();
    const list = h('div', 'prob-list');
    box.appendChild(list);
    let lastDiags = [];
    const sendToAgent = (items) => {
      if (!items.length) return;
      const body = items.slice(0, 25).join('\n');
      const prompt = `Fix these diagnostics found in the Problems panel and verify the fix:\n\n\`\`\`\n${body}\n\`\`\``;
      sendText(prompt);
    };
    sendAllBtn.onclick = () => sendToAgent(lastDiags);
    const run = async () => {
      if (!S.project || btn.disabled) return;
      btn.disabled = true;
      btn.textContent = 'Checking…';
      sendAllBtn.hidden = true;
      summary.textContent = 'Checking project…';
      list.innerHTML = '';
      try {
        const checker = api.checkAllProblems || api.typeCheck;
        const out = String(await checker(S.project).catch((e) => `Project check failed: ${e.message}`));
        const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const hasHeader = /^(?:TypeScript|Project) diagnostics \(\d+\):$/i.test(lines[0] || '');
        const bodyLines = hasHeader ? lines.slice(1) : lines;
        const diags = hasHeader
          ? bodyLines
          : bodyLines.filter((l) => /^(?:[A-Za-z]:)?[^:\n]+:\d+/.test(l) || /\(\d+,\d+\):\s*(?:error|warning)\s+TS\d+/.test(l) || /^error\s+TS\d+/.test(l));
        const lspItems = (S.openFile && typeof api.lspDiagnostics === 'function')
          ? await api.lspDiagnostics(S.project, S.openFile).catch(() => [])
          : [];
        for (const item of (Array.isArray(lspItems) ? lspItems : [])) {
          diags.push(`${item.file}:${item.line} — [${item.source || 'lsp'}:${item.severity}] ${item.message}`);
        }
        lastDiags = diags;
        if (!list.isConnected) return;
        box.dataset.diagnostics = String(diags.length);
        renderProblemEvidence();
        summary.textContent = diags.length ? `${diags.length} problem${diags.length === 1 ? '' : 's'}` : (lines[0] || 'No problems found.');
        sendAllBtn.hidden = !diags.length;
        if (!diags.length) {
          list.appendChild(h('p', 'empty', lines[0] || 'No errors found.'));
          return;
        }
        for (const d of diags) {
          const m1 = d.match(/^(.+?):(\d+)(?::\d+)?\s+(?:—|-)\s+(.+)$/);
          const m2 = !m1 && d.match(/^(.+?)\((\d+),(\d+)\):\s*(.+)$/);
          const m3 = !m1 && !m2 && d.match(/^((?:[A-Za-z]:)?[^:\n]+):(\d+)(?::\d+)?\s*(.+)$/);
          const file = m1 ? m1[1] : m2 ? m2[1] : m3 ? m3[1] : '';
          const ln = m1 ? Number(m1[2]) : m2 ? Number(m2[2]) : m3 ? Number(m3[2]) : 1;
          const msg = m1 ? m1[3] : m2 ? m2[4] : m3 ? m3[3] : d;
          const wrap = h('div', 'prob-item');
          const row = h('button', 'prob-row');
          row.type = 'button';
          const source = /^\[([\w-]+)(?::[^\]]+)?\]\s*/.exec(msg);
          const kind = { eslint: 'Lint', ts: 'Typecheck', typescript: 'Typecheck', json: 'JSON', python: 'Python' }[source?.[1]]
            || (/\bTS\d+\b/.test(msg) ? 'Typecheck' : 'Diagnostic');
          row.append(h('span', 'prob-kind', kind));
          if (file) row.append(h('span', 'prob-loc', `${file}:${ln}`));
          row.append(h('span', 'prob-msg', source ? msg.slice(source[0].length) : msg));
          if (file) row.onclick = () => Editor.openFile(file, ln);
          const fixBtn = h('button', 'btn sm prob-fix-btn', 'Fix');
          fixBtn.type = 'button';
          fixBtn.title = 'Send this problem to DROPs';
          fixBtn.onclick = (e) => { e.stopPropagation(); sendToAgent([d]); };
          wrap.append(row, fixBtn);
          list.appendChild(wrap);
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'Run Check';
      }
    };
    btn.onclick = run;
    if (S.project) await run();
  }
  /** Session status, workbench shortcuts, and changed files in the details drawer. */
  function overviewPanel() {
    const wrap = h('div', 'ov-wrap');
    const v = currentView();
    const u = v?.data.usage;
    const ch = v?.data.changes || {};
    const keys = Object.keys(ch);
    const turns = v?.lastTurnIndex != null ? v.lastTurnIndex + 1 : (v?.data.turns?.length || 0);
    const waiting = !!(v?.waiting?.size);
    const busy = !!v?.busy && !waiting;
    const showStage = (tab) => {
      document.body.classList.remove('details-open');
      switchTab(tab);
    };

    const secSession = h('section', 'ov-sec ov-session');
    const stCls = busy ? 'busy' : waiting ? 'waiting' : 'ready';
    const stLabel = busy ? (v.workLabel || 'Working') : waiting ? 'Needs input' : v ? 'Ready' : 'Idle';
    const pct = u?.context ? Math.min(1, u.context / contextMax()) : 0;
    const pctLabel = `${u?.context ? Math.max(1, Math.round(pct * 100)) : 0}%`;
    const costText = u?.costUnknown && !u.cost ? (fmtTok((u.input || 0) + (u.output || 0)) + ' tok') : fmtCost(u?.cost || 0);

    secSession.innerHTML = `
      <div class="ov-sec-head">
        <span class="ov-sec-t">Session</span>
        <span class="ov-st ${stCls}"><i class="ov-st-dot"></i><span></span></span>
      </div>
      <div class="ov-metrics">
        <button type="button" class="ov-metric" data-go="changes" title="Inspect changed files">
          <span class="ov-m-v">${keys.length}</span>
          <span class="ov-m-l">Changes</span>
        </button>
        <div class="ov-metric">
          <span class="ov-m-v">${turns}</span>
          <span class="ov-m-l">Turns</span>
        </div>
        <button type="button" class="ov-metric" data-go="usage" title="Inspect token usage and cost">
          <span class="ov-m-v">${esc(costText)}</span>
          <span class="ov-m-l">Cost</span>
        </button>
      </div>
      <button type="button" class="ov-ctx-row" title="Context window usage — click for Usage details">
        <span class="ov-ctx-k">Context</span>
        <span class="ov-ctx-track"><i style="width:${Math.round(pct * 100)}%"></i></span>
        <span class="ov-ctx-v mono">${esc(pctLabel)}</span>
      </button>
    `;
    $('.ov-st span:last-child', secSession).textContent = stLabel;
    $('.ov-ctx-row', secSession).onclick = () => switchTab('usage');
    $$('[data-go]', secSession).forEach((b) => (b.onclick = () => {
      if (b.dataset.go === 'changes') showStage('changes');
      else switchTab(b.dataset.go);
    }));
    wrap.appendChild(secSession);

    const secTools = h('section', 'ov-sec ov-tools');
    secTools.innerHTML = `<div class="ov-sec-head"><span class="ov-sec-t">Workbench</span></div>`;
    const list = h('div', 'ov-list');
    const actions = [
      ['globe', 'Preview', () => showStage('browser')],
      ['terminal', 'Terminal', () => showStage('terminal')],
      ['merge', 'Git worktree', () => newWorktreeSession()],
    ];
    for (const [ic, label, fn] of actions) {
      const b = h('button', 'ov-act');
      b.type = 'button';
      b.innerHTML = `${icon(ic, 'sm')}<span class="ov-a-l"></span>${icon('arrowRight', 'xs')}`;
      $('.ov-a-l', b).textContent = label;
      b.onclick = fn;
      list.appendChild(b);
    }
    secTools.appendChild(list);
    wrap.appendChild(secTools);

    const section = (title) => { wrap.appendChild(h('div', 'glance-title', title)); const rows = h('div', 'glance-rows'); wrap.appendChild(rows); return rows; };

    // Background tasks: dev servers and other processes the agent left running, with a live timer and Stop.
    const procs = v ? [...v.procs.values()] : [];
    if (procs.length) {
      const live = procs.filter((p) => p.running), done = procs.length - live.length;
      const bg = section('Background tasks');
      for (const p of live) {
        const r = h('div', 'glance-row bg-row');
        r.innerHTML = `${icon('terminal', 'sm')}<span class="gl"></span><span class="gv bg-time mono" data-start="${Number(p.startedAt) || ''}"></span><button class="icon-btn bg-stop" title="Stop this process">${icon('square', 'xs')}</button>`;
        $('.gl', r).textContent = p.name || p.command || p.id; r.title = p.command || '';
        $('.gl', r).onclick = () => showStage('terminal');
        $('.bg-stop', r).onclick = async () => { await api.procStop(v.id, p.id); toast(`Stopped ${p.name || p.id}`); };
        bg.appendChild(r);
      }
      if (done) {
        const r = h('button', 'glance-row link bg-done');
        r.innerHTML = `${icon('check', 'sm')}<span class="gl">${done} finished</span>`;
        r.onclick = () => showStage('terminal');
        bg.appendChild(r);
      }
      tickBackground();
    }

    // Requirements: compact verified summary in Overview.
    const reqs = v?.data.requirements || [];
    if (reqs.length) {
      const ok = reqs.filter((r) => r.status === 'verified').length;
      const selfChecked = reqs.filter((r) => r.status === 'unverified' && r.evidence?.passed && !r.evidence.byQa).length;
      const reqSec = h('section', 'ov-sec ov-reqs-summary');
      reqSec.innerHTML = `<div class="ov-sec-head"><span class="ov-sec-t">Requirements</span><span class="ov-counts mono ${ok === reqs.length ? 'add-n' : ''}">${ok}/${reqs.length} verified${selfChecked ? ` · ${selfChecked} self-checked` : ''}</span></div><div class="meter"><div style="width:${(ok / reqs.length) * 100}%"></div></div>`;
      wrap.appendChild(reqSec);
    }

    if (keys.length) {
      const outputs = h('section', 'ov-sec ov-outputs');
      let A = 0, D = 0;
      for (const k of keys) { A += Number(ch[k].added) || 0; D += Number(ch[k].removed) || 0; }
      const row = h('button', 'ov-act');
      row.type = 'button';
      row.innerHTML = `${icon('fileCode', 'sm')}<span class="ov-a-l">Changed files (${keys.length})</span><span class="ov-counts mono"><span class="add-n">+${A}</span><span class="del-n">−${D}</span></span>${icon('arrowRight', 'xs')}`;
      row.onclick = () => showStage('changes');
      outputs.appendChild(row);
      wrap.appendChild(outputs);
    }
    return wrap;
  }

  /** Workspace environment status rows shown when a fresh session has no tasks or outputs yet. */
  function howPanel() {
    const sec = h('section', 'ov-sec ov-env');
    sec.innerHTML = `<div class="ov-sec-head"><span class="ov-sec-t">Environment</span></div>`;
    const list = h('div', 'ov-spec');
    const addRow = (state, label, value, onclick) => {
      const safeState = ['ok', 'warn', 'muted', 'bad'].includes(state) ? state : 'muted';
      const b = h('button', 'ov-spec-row');
      b.type = 'button';
      b.innerHTML = `<span class="ov-sk"></span><span class="ov-sv ${safeState} mono"></span>`;
      $('.ov-sk', b).textContent = label;
      $('.ov-sv', b).textContent = value;
      b.onclick = onclick;
      list.appendChild(b);
    };
    const hasModel = !!S.settings?.hasKey || !!(S.info?.models || []).some((m) => !m.id.startsWith('__') && m.id !== 'auto' && m.id !== 'fusion' && !m.disabled && modelUsable(m));
    addRow(hasModel ? 'ok' : 'warn', 'Providers', hasModel ? 'Ready' : 'Configure', () => openSettings('providers'));
    if (S.project) {
      const chN = S.git?.isRepo ? S.git.files.length : 0;
      addRow(chN ? 'warn' : 'ok', 'Repository', S.git?.isRepo ? `${S.git.branch}${chN ? ` · ${chN}` : ''}` : baseName(S.project), () => showSide(S.git?.isRepo ? 'scm' : 'explorer'));
    } else {
      addRow('muted', 'Project', 'Open folder', pickProject);
    }
    const guardText = S.settings?.sandbox ? 'Docker + QA' : (S.settings?.autoVerify !== false ? 'Verify + QA' : 'Basic');
    addRow('muted', 'Guardrails', guardText, () => openSettings('agent'));
    const mcps = S.mcp || [];
    if (mcps.length) {
      const up = mcps.filter((x) => x.status === 'connected').length;
      addRow(up === mcps.length ? 'ok' : 'warn', 'MCP', `${up}/${mcps.length} active`, () => openSettings('tools'));
    }
    sec.appendChild(list);
    return sec;
  }

  let taskRender = 0;
  let tasksSignature = '';
  async function renderTasks({ badgeOnly = false } = {}) {
    const box = $('#tasksBody');
    if (!box) return;
    const hiddenBadge = badgeOnly && box.hidden;
    const render = hiddenBadge ? taskRender : ++taskRender;
    const sessionId = S.current;
    const tasks = await api.taskList().catch(() => []);
    if (render !== taskRender || sessionId !== S.current) return;
    const activeTasks = tasks.filter((t) => t.status === 'running');
    const queuedTasks = tasks.filter((t) => t.status === 'queued');
    const sessionTasks = S.current ? tasks.filter((t) => t.session_id === S.current) : tasks;
    const pastTasks = sessionTasks.filter((t) => ['completed', 'failed', 'cancelled', 'steered'].includes(t.status)).slice(0, 6);

    const activeCount = activeTasks.length + queuedTasks.length;
    const badge = $('#tasksBadge');
    if (badge) {
      badge.hidden = activeCount === 0;
      badge.textContent = activeCount;
    }
    if (hiddenBadge) return;
    const schedules = await api.scheduleList().catch(() => []);
    if (render !== taskRender || sessionId !== S.current) return;
    const signature = JSON.stringify([sessionId, activeTasks, queuedTasks, pastTasks, schedules]);
    if (signature === tasksSignature && box.childElementCount > 0) {
      for (const time of box.querySelectorAll('[data-started]')) {
        time.textContent = `${Math.round((Date.now() - Number(time.dataset.started)) / 1000)}s`;
      }
      return;
    }
    tasksSignature = signature;
    const scroll = box.scrollTop;

    const wrap = h('div', 'tasks-list');
    if (!tasks.length) {
      renderSchedules(wrap, schedules);
      wrap.appendChild(h('div', 'sched-empty', 'Background runs for the active session appear here.'));
      box.replaceChildren(wrap);
      box.scrollTop = scroll;
      return;
    }

    if (activeTasks.length) {
      wrap.appendChild(h('div', 'glance-title', `Active (${activeTasks.length})`));
      for (const t of activeTasks) {
        const card = h('div', 'task-card running');
        const dur = Math.round((Date.now() - (t.started_at || t.created_at)) / 1000);
        card.innerHTML = `
          <div class="task-head">
            <span class="task-status-pill running">Running</span>
            <span class="task-time" data-started="${Number(t.started_at || t.created_at)}">${dur}s</span>
          </div>
          <div class="task-title"></div>
          <div class="task-progress-bar"><div style="width:${Math.max(5, t.progress?.percent || 0)}%"></div></div>
          <div class="task-meta"><small></small></div>
          <div class="task-actions">
            ${t.session_id && t.session_id !== S.current ? '<button class="btn sm ghost btn-open-task">Open</button><button class="btn sm ghost btn-fg-task">Foreground</button>' : ''}
            <button class="btn sm btn-cancel-task">Stop</button>
          </div>
        `;
        $('.task-title', card).textContent = t.title || t.prompt?.slice(0, 60);
        $('small', card).textContent = `Step ${t.progress?.step || 0}/${t.progress?.maxSteps || 250} · ${t.progress?.currentAction || 'Running'}`;
        const openBtn = $('.btn-open-task', card);
        if (openBtn) openBtn.onclick = () => { if (typeof openSession === 'function') openSession(t.session_id); };
        const fgBtn = $('.btn-fg-task', card);
        if (fgBtn) fgBtn.onclick = async () => {
          await api.bringToForeground?.(t.session_id);
          if (typeof openSession === 'function') openSession(t.session_id);
          renderTasks();
        };
        $('.btn-cancel-task', card).onclick = async () => {
          if (!(await confirmBox('Cancel this running task?', 'This will stop the agent and any active processes for this task. The task will be marked cancelled.', 'Cancel Task'))) return;
          await api.taskCancel(t.task_id);
          toast('Task cancelled');
          renderTasks();
        };
        wrap.appendChild(card);
      }
    }

    if (queuedTasks.length) {
      wrap.appendChild(h('div', 'glance-title', `Queued (${queuedTasks.length})`));
      queuedTasks.forEach((t, idx) => {
        const card = h('div', 'task-card queued');
        card.innerHTML = `
          <div class="task-head">
            <span class="task-status-pill queued">Queued · ${idx + 1}</span>
          </div>
          <div class="task-title"></div>
          <div class="task-actions">
            <button class="btn sm btn-steer-task">Send now</button>
            <button class="btn sm btn-remove-task">Remove</button>
          </div>
        `;
        $('.task-title', card).textContent = t.title || t.prompt?.slice(0, 60);
        $('.btn-remove-task', card).onclick = async () => {
          await api.taskCancel(t.task_id);
          toast('Removed from queue');
          renderTasks();
        };
        const sendNow = $('.btn-steer-task', card);
        sendNow.onclick = async () => {
          sendNow.disabled = true;
          try {
            const result = await api.taskRunNow(t.task_id);
            if (result?.error) toast(result.error);
            else if (result?.steered) toast('Moved to the current task');
          } catch (error) { toast(error.message || 'DROPs could not send the queued message.'); }
          finally { sendNow.disabled = false; renderTasks(); }
        };
        wrap.appendChild(card);
      });
    }

    if (pastTasks.length) {
      const head = h('div', 'glance-title recent-head');
      head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;';
      head.innerHTML = '<span>Recent</span>';
      const clr = h('button', 'btn ghost sm', 'Clear');
      clr.onclick = async () => {
        if (typeof api.taskClear !== 'function') { toast('Task clearing is not available'); return; }
        await api.taskClear(S.current || null);
        toast('Recent tasks cleared');
        renderTasks();
      };
      head.appendChild(clr);
      wrap.appendChild(head);
      for (const t of pastTasks) {
        // One quiet row per finished task: a mark, the title, how long it took.
        const st = t.status;
        const card = h('div', `task-row ${st}`);
        const dur = t.completed_at && t.started_at ? Math.round((t.completed_at - t.started_at) / 1000) : 0;
        const time = !dur ? '' : dur < 60 ? `${dur}s` : `${Math.round(dur / 60)}m`;
        const mark = st === 'completed' ? taskMark('completed') : `<span class="tr-x" aria-hidden="true">${icon(st === 'steered' ? 'zap' : st === 'failed' ? 'alert' : 'x', 'xs')}</span>`;
        card.innerHTML = `<span class="tr-mark">${mark}</span><div class="tr-main"><div class="task-title"></div>${t.error_info ? '<div class="task-error"></div>' : ''}</div><span class="task-time">${st === 'completed' ? '' : esc(t.status) + (time ? ' · ' : '')}${esc(time)}</span>`;
        card.title = t.status;
        $('.task-title', card).textContent = t.title || t.prompt?.slice(0, 60);
        if (t.error_info) $('.task-error', card).textContent = t.error_info;
        wrap.appendChild(card);
      }
    }

    renderSchedules(wrap, schedules);
    box.replaceChildren(wrap);
    box.scrollTop = scroll;
  }

  // ---------- scheduled tasks ----------
  function renderSchedules(wrap, list) {
    const head = h('div', 'glance-title sched-head');
    head.innerHTML = '<span>Scheduled</span>';
    const add = h('button', 'btn ghost sm', 'New'); add.onclick = () => editSchedule(null);
    head.appendChild(add); wrap.appendChild(head);
    if (!list.length) { wrap.appendChild(h('div', 'sched-empty', 'No scheduled tasks.')); return; }
    for (const s of list) {
      const row = h('div', 'task-row sched' + (s.enabled === false ? ' off' : ''));
      const next = s.enabled !== false && s.nextRun ? `next ${new Date(s.nextRun).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : 'off';
      row.innerHTML = `<span class="tr-mark">${icon('clock', 'sm')}</span><div class="tr-main"><div class="task-title"></div><div class="sched-when"></div>${s.lastError ? '<div class="task-error"></div>' : ''}</div><span class="sched-acts"><button class="btn ghost sm" data-a="run">Run now</button><button class="btn ghost sm" data-a="edit">Edit</button><button class="btn ghost sm" data-a="toggle">${s.enabled === false ? 'Turn on' : 'Pause'}</button><button class="btn ghost sm" data-a="del">Delete</button></span>`;
      $('.task-title', row).textContent = s.name;
      $('.sched-when', row).textContent = `${s.when} · ${next} · ${baseName(s.projectDir)}`;
      if (s.lastError) $('.task-error', row).textContent = `Last run failed: ${s.lastError}`;
      row.querySelectorAll('[data-a]').forEach((b) => (b.onclick = async () => {
        const a = b.dataset.a;
        if (a === 'run') { const r = await api.scheduleRunNow(s.id); if (r?.error) toast(r.error); }
        else if (a === 'edit') return editSchedule(s);
        else if (a === 'toggle') { const r = await api.scheduleSave({ ...s, enabled: s.enabled === false }); if (r?.error) toast(r.error); }
        else if (a === 'del') { if (!(await confirmBox('Delete this scheduled task?', s.name, 'Delete'))) return; await api.scheduleDelete(s.id); }
        renderTasks();
      }));
      wrap.appendChild(row);
    }
  }
  function editSchedule(s) {
    if (!S.project && !s) { toast('Open a project first.'); return; }
    const o = h('div', 'overlay center');
    const m = h('div', 'modal sched-modal'); m.style.width = 'min(520px, 94vw)';
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    m.innerHTML = `<div class="modal-head"><h2>${s ? 'Edit scheduled task' : 'New scheduled task'}</h2><button type="button" class="icon-btn modal-close" title="Close">${icon('x', 'xs')}</button></div>
      <div class="modal-body sched-form">
        <label>Name<input class="input" id="schName" placeholder="Morning test run"></label>
        <label>What DROPs should do<textarea class="textarea" id="schPrompt" rows="4" placeholder="Run the tests. If any fail, find the cause and tell me in a short report."></textarea></label>
        <div class="sched-grid">
          <label>Repeat<select class="input" id="schRepeat"><option value="daily">Every day</option><option value="weekdays">Weekdays</option><option value="weekly">Every week</option><option value="hourly">Every hour</option><option value="once">Once</option></select></label>
          <label id="schTimeL"><span id="schTimeLbl">Time</span><input class="input" id="schTime" type="time" value="09:00"></label>
          <label id="schDayL">Day<select class="input" id="schDay">${days.map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select></label>
          <label id="schAtL">Date and time<input class="input" id="schAt" type="datetime-local"></label>
          <label>Permissions<select class="input" id="schMode"><option value="ask">Ask first</option><option value="sandbox">Sandbox</option><option value="auto-review">Auto review</option><option value="auto-edit">Auto edit</option></select></label>
        </div>
        <div class="sched-note">Runs in a new session of <b></b> with the model ${esc(s?.model || $('#modelSel').value || 'auto')}. Questions it asks wait for you in that session.</div>
      </div>`;
    const f = h('div', 'modal-foot'); const no = h('button', 'btn', 'Cancel'); const yes = h('button', 'btn primary', s ? 'Save' : 'Schedule');
    f.append(no, yes); m.appendChild(f); o.appendChild(m); document.body.appendChild(o);
    $('.sched-note b', m).textContent = baseName(s?.projectDir || S.project);
    const v = (id) => $(id, m);
    v('#schName').value = s?.name || ''; v('#schPrompt').value = s?.prompt || '';
    v('#schRepeat').value = s?.repeat || 'daily'; v('#schTime').value = s?.time || '09:00'; v('#schDay').value = String(s?.weekday ?? 1);
    v('#schMode').value = s?.mode || (currentOpts().mode === 'plan' ? 'ask' : currentOpts().mode) || 'auto-edit';
    if (s?.at) { const d = new Date(s.at); v('#schAt').value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
    const sync = () => {
      const r = v('#schRepeat').value;
      v('#schTimeL').hidden = r === 'once';
      v('#schTimeLbl').textContent = r === 'hourly' ? 'Time (runs at :MM)' : 'Time';
      v('#schDayL').hidden = r !== 'weekly';
      v('#schAtL').hidden = r !== 'once';
    };
    v('#schRepeat').onchange = sync; sync();
    const close = () => { document.removeEventListener('keydown', onEsc, true); o.remove(); };
    const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onEsc, true);
    no.onclick = close;
    $('.modal-close', m).onclick = close;
    o.onclick = (e) => { if (e.target === o) close(); };
    yes.onclick = async () => {
      const r = await api.scheduleSave({
        ...(s || {}), name: v('#schName').value, prompt: v('#schPrompt').value, repeat: v('#schRepeat').value, time: v('#schTime').value,
        weekday: +v('#schDay').value, at: v('#schAt').value ? new Date(v('#schAt').value).getTime() : undefined, mode: v('#schMode').value,
        projectDir: s?.projectDir || S.project, model: s?.model || $('#modelSel').value, effort: s?.effort || $('#effortSel').value,
      });
      if (r?.error) { toast(r.error); return; }
      close(); toast(`Scheduled: ${r.name} (${r.when})`); renderTasks();
    };
    v('#schPrompt').focus();
  }

  let lastPlanSig = '';
  function renderPlan() {
    const box = $('#planBody');
    const v = currentView();
    const todos = v?.data.todos || [];
    const sig = JSON.stringify([v?.id, v?.data.plan?.goal, v?.data.plan?.warning, v?.data.specApproved, todos, v?.data.usage,
      Object.entries(v?.data.changes || {}).map(([path, change]) => [path, change.added, change.removed]),
      v?.data.requirements, v?.busy, v?.workLabel, v?.waiting?.size, v?.lastTurnIndex, v?.data.turns?.length,
      v && [...v.procs.values()].map(({ id, running }) => [id, running])]);
    if (sig === lastPlanSig && box.childElementCount > 0) return;
    lastPlanSig = sig;
    const scroll = box.scrollTop;
    box.replaceChildren();
    const container = overviewPanel();
    box.appendChild(container);
    if (v?.data.plan?.goal && !v?.data.specApproved) {
      const p = v.data.plan;
      const card = h('div', 'plan-artifact-card');
      card.innerHTML = `<div class="pa-head"><span class="pa-badge">${icon('list', 'xs')} Pending Plan</span><button class="btn primary sm pa-proceed">Proceed</button></div><div class="pa-goal"></div>`;
      $('.pa-goal', card).textContent = p.goal;
      if (p.warning) {
        const warn = h('div', 'pa-warning muted', p.warning);
        card.appendChild(warn);
      }
      $('.pa-proceed', card).onclick = () => approveAndRunPlan(v, null, p);
      container.appendChild(card);
    }
    if (!todos.length) {
      if (!Object.keys(v?.data.changes || {}).length && (!v?.data.plan?.goal || v?.data.specApproved)) container.appendChild(howPanel());
      box.scrollTop = scroll;
      return;
    }
    const done = todos.filter((t) => t.status === 'completed').length;
    const taskPlan = h('section', 'ov-sec ov-task-plan');
    const row = h('button', 'ov-act');
    row.type = 'button';
    row.innerHTML = `${icon('list', 'sm')}<span class="ov-a-l">Tasks</span><span class="ov-counts mono">${done}/${todos.length}</span>${icon('arrowRight', 'xs')}`;
    row.onclick = () => switchTab('tasks');
    const pr = h('div', 'progress'); const bar = h('div'); bar.style.width = `${(done / todos.length) * 100}%`; pr.appendChild(bar);
    taskPlan.append(row, pr);
    container.appendChild(taskPlan);
    box.scrollTop = scroll;
  }
  let changesSignature = '';
  let changesView = null;
  let refreshChange = null;
  function renderChanges({ refreshSelected = false } = {}) {
    if (!$('#planBody').hidden) renderPlan();
    const box = $('#changesBody');
    const v = currentView();
    const ch = v?.data.changes || {};
    const keys = Object.keys(ch).sort();
    if ($('#changesBadge')) { $('#changesBadge').hidden = !keys.length; $('#changesBadge').textContent = keys.length; }
    const signature = JSON.stringify([S.project, v?.data.projectDir, v?.data.worktree, ch]);
    if (changesView === v && signature === changesSignature && box.childElementCount > 0) {
      if (refreshSelected) refreshChange?.();
      return;
    }
    changesView = v;
    changesSignature = signature;
    refreshChange = null;
    const scroll = box.scrollTop;
    box.replaceChildren();
    if (v?.data.worktree) {
      const wt = v.data.worktree;
      const card = h('div', 'wt-card');
      card.innerHTML = `<div>${icon('merge', 'sm')} <b></b></div><small>Isolated worktree based on <code></code>. Merge it back when you're happy, or discard it.</small>`;
      $('b', card).textContent = wt.branch; $('code', card).textContent = wt.base;
      const row = h('div', 'btn-row');
      const merge = h('button', 'btn primary sm'); merge.innerHTML = icon('merge', 'xs') + `Merge into ${esc(wt.base)}`;
      merge.onclick = async () => {
        if (!(await confirmBox(`Merge ${wt.branch}?`, `All changes in this worktree are committed and merged into ${wt.base} in your main checkout.`, 'Merge'))) return;
        const r = await api.worktreeMerge(v.id); toast(r.error || r.message);
      };
      const del = h('button', 'btn sm danger'); del.innerHTML = icon('trash', 'xs') + 'Discard worktree';
      del.onclick = async () => {
        if (!(await confirmBox('Discard this worktree?', `The folder and branch ${wt.branch} are deleted, including any unmerged changes. This cannot be undone.`, 'Discard'))) return;
        const r = await api.worktreeRemove(v.id);
        if (r.error) { toast(r.error); return; }
        v.el.remove(); S.views.delete(v.id); S.current = null; await setProject(wt.repo); toast('Worktree discarded');
      };
      row.append(merge, del); card.appendChild(row); box.appendChild(card);
    }
    const review = h('div', 'changes-review');
    const head = h('header', 'changes-head');
    head.innerHTML = `<div class="changes-title"><h2>File changes</h2>
      <span class="changes-summary">${keys.length} file${keys.length === 1 ? '' : 's'}</span>
      </div>${keys.length ? `<div class="changes-acts"><button type="button" class="btn ghost sm ch-review" title="Ask DROPs to review changes">${icon('eye', 'xs')}Review</button>
      ${keys.length > 1 ? `<button type="button" class="btn ghost sm ch-revert-all" title="Revert all session file changes">${icon('undo', 'xs')}Revert all</button>` : ''}</div>` : ''}`;
    review.appendChild(head);
    box.appendChild(review);
    if (!keys.length) {
      const empty = h('div', 'changes-empty');
      empty.append(h('strong', '', 'No file changes yet'), h('p', '', 'Edits made during this session will appear here.'));
      review.appendChild(empty);
      box.scrollTop = scroll;
      return;
    }
    $('.ch-review', head).onclick = () => sendText('/review');
    const revAll = $('.ch-revert-all', head);
    if (revAll) {
      revAll.onclick = async () => {
        if (!(await confirmBox(`Revert all ${keys.length} changed files?`, 'Every file changed in this session will be restored to its pre-session state.', 'Revert all'))) return;
        for (const k of keys) await api.revertFile(v.id, k);
        Editor.reloadAll?.();
        refreshGitSoon();
        toast(`Reverted ${keys.length} files`);
      };
    }
    const split = h('div', 'changes-split');
    const files = h('section', 'changes-files');
    files.setAttribute('aria-label', 'Changed files');
    const fileList = h('div', 'changes-file-list');
    files.appendChild(fileList);
    const diffPane = h('section', 'changes-diff-pane');
    diffPane.setAttribute('aria-label', 'Selected file diff');
    split.append(files, diffPane);
    review.appendChild(split);

    let requestId = 0;
    const root = v.data.worktree?.dir || v.data.projectDir || S.project;
    const loadDiffFor = async (file) => {
      const id = ++requestId;
      v.selectedChangeFile = file;
      for (const button of fileList.querySelectorAll('.changes-file-btn')) {
        const selected = button.dataset.file === file;
        button.classList.toggle('is-on', selected);
        button.setAttribute('aria-pressed', String(selected));
      }
      const header = h('header', 'changes-diff-head');
      const pathParts = file.replace(/\\/g, '/').split('/');
      const name = pathParts.pop();
      const folder = pathParts.length ? `<span class="changes-path-folder">${esc(pathParts.join('/'))}/</span>` : '';
      header.innerHTML = `<div class="changes-diff-title"><h3>${folder}<span>${esc(name)}</span></h3><div class="changes-file-meta"></div></div>
        <button type="button" class="btn ghost sm changes-open-diff" hidden>${icon('diff', 'xs')}Open full diff</button>`;
      const body = h('div', 'changes-diff-content');
      const message = (value) => body.replaceChildren(h('p', 'changes-diff-message', value));
      message('Loading file diff…');
      diffPane.replaceChildren(header, body);
      try {
        const [base, current] = await Promise.all([api.baseline(v.id, file), api.readFile(root, file)]);
        if (id !== requestId || !diffPane.isConnected) return;
        if (!base?.found) { message('The before version was not saved for this file.'); return; }
        if (current?.error && !current.notFound) { message(current.error); return; }
        const before = base.content ?? '';
        const after = current?.content ?? '';
        if (before.includes(String.fromCharCode(0))) { message('The before version is a binary file.'); return; }
        const open = $('.changes-open-diff', header);
        open.hidden = false;
        open.onclick = () => Editor.openDiff(file, before, after, 'session changes', { inMemoryOnly: root !== S.project });
        const status = current?.notFound ? 'Deleted' : base.content === null ? 'Added' : 'Modified';
        const meta = $('.changes-file-meta', header);
        meta.appendChild(h('span', 'changes-file-state', status));
        if (before === after) {
          message(base.content === null && current?.notFound ? 'This file was created and removed during the session.' :
            base.content === null || current?.notFound ? 'The file has no lines to show.' : 'The current content matches the before version.');
          return;
        }
        renderChangesHunks(body, meta, before, after);
      } catch {
        if (id === requestId && diffPane.isConnected) message('Could not load the file diff.');
      }
    };

    const folders = new Map();
    for (const file of keys) {
      const name = baseName(file);
      const folder = file.slice(0, -name.length).replace(/[\\/]$/, '').replace(/\\/g, '/');
      if (!folders.has(folder)) folders.set(folder, []);
      const button = h('button', 'changes-file-btn');
      button.type = 'button';
      button.dataset.file = file;
      button.title = file;
      button.setAttribute('aria-label', file);
      button.innerHTML = `${icon('fileCode', 'xs')}<span class="changes-file-path">${esc(name)}</span>`;
      button.onclick = () => loadDiffFor(file);
      folders.get(folder).push(button);
    }
    for (const folder of [...folders.keys()].sort()) {
      const group = h('section', 'changes-folder');
      group.append(h('h3', '', folder || 'Project root'), ...folders.get(folder));
      fileList.appendChild(group);
    }
    refreshChange = () => loadDiffFor(keys.includes(v.selectedChangeFile) ? v.selectedChangeFile : keys[0]);
    refreshChange();
    box.scrollTop = scroll;
  }

  function changeCounts(change) {
    const added = Number(change.added) || 0, removed = Number(change.removed) || 0;
    return `<span class="changes-counts" aria-label="${added} added, ${removed} removed"><span>+${added}</span><span>−${removed}</span></span>`;
  }

  function renderChangesHunks(body, meta, before, after) {
    const { DiffView } = window.DROPsUI;
    const { computeHunks, splitLines } = window.DiffHunks;
    const hunks = computeHunks(before, after, { mergeGap: 4 });
    body.replaceChildren();
    if (!hunks.length) {
      body.appendChild(h('p', 'changes-diff-message', 'Only line endings or the final newline changed.'));
      return;
    }
    const oldLines = splitLines(before).lines;
    const newLines = splitLines(after).lines;
    const totals = { added: 0, removed: 0 };
    for (const hunk of hunks) {
      totals.added += hunk.added;
      totals.removed += hunk.removed;
    }
    meta.insertAdjacentHTML('beforeend', changeCounts(totals));
    const gutters = h('div', 'changes-gutters');
    gutters.innerHTML = '<span title="Before line numbers">Old</span><span title="After line numbers">New</span>';
    body.appendChild(gutters);
    const limit = 220;
    let shown = 0;
    let truncated = false;
    for (const hunk of hunks) {
      if (shown === limit) { truncated = true; break; }
      const lines = [];
      const addLine = (line) => { if (lines.length < limit - shown) lines.push(line); };
      let old = hunk.origStart0, next = hunk.modStart0;
      const contextBefore = Math.min(2, old, next);
      const contextAfter = Math.min(2, oldLines.length - old - hunk.origCount, newLines.length - next - hunk.modCount);
      const changes = hunk.preview.split('\n');
      truncated ||= contextBefore + changes.length + contextAfter > limit - shown;
      for (let offset = contextBefore; offset > 0; offset--) {
        addLine({ before: old - offset + 1, after: next - offset + 1, text: oldLines[old - offset] });
      }
      for (const change of changes) {
        if (lines.length >= limit - shown) break;
        const text = change.slice(1);
        if (change[0] === '+') addLine({ type: 'add', after: ++next, text });
        else if (change[0] === '-') addLine({ type: 'del', before: ++old, text });
        else addLine({ before: ++old, after: ++next, text });
      }
      for (let offset = 0; offset < contextAfter; offset++) {
        addLine({ before: old + offset + 1, after: next + offset + 1, text: oldLines[old + offset] });
      }
      const section = h('section', 'changes-hunk');
      if (hunks.length > 1) {
        const title = h('div', 'changes-hunk-head');
        title.innerHTML = `<span>Change ${hunk.index + 1} of ${hunks.length}</span>${changeCounts(hunk)}`;
        section.appendChild(title);
      }
      section.appendChild(DiffView({ lines, paired: true }));
      body.appendChild(section);
      shown += lines.length;
    }
    if (truncated) body.appendChild(h('p', 'changes-diff-message', 'Showing the first 220 diff lines. Open the full diff to see more.'));
  }
  let usageSignature = '';
  function renderUsage() {
    if (!$('#planBody').hidden) renderPlan();
    const box = $('#usageBody');
    const u = currentView()?.data.usage;
    if (!u) {
      if (usageSignature !== 'empty') box.innerHTML = '<div class="empty">Token usage and cost for the session appear here.</div>';
      usageSignature = 'empty';
      return;
    }
    const totalIn = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
    const hit = totalIn ? Math.round(((u.cacheRead || 0) / totalIn) * 100) : 0;
    const compactLimit = S.settings?.compactAt || 180000;
    const maxWin = contextMax();
    const ctxPct = Math.min(100, Math.round(((u.context || 0) / maxWin) * 100));
    const curModelId = currentOpts().model || '';
    const isGem = /gemini/i.test(curModelId);
    const costNote = u.costUnknown && !u.cost
      ? (isGem ? 'Billed by Google AI Studio' : 'Local or unpriced model · token usage tracked below')
      : `${u.requests || 0} API request${(u.requests || 0) === 1 ? '' : 's'} this session`;
    const maxCost = Number(S.settings?.maxCostPerTask) || 0;
    const maxTok = Number(S.settings?.maxTokensPerTask) || 0;
    const signature = JSON.stringify([u, curModelId, compactLimit, maxWin, maxCost, maxTok]);
    if (signature === usageSignature && box.childElementCount > 0) return;
    usageSignature = signature;

    box.innerHTML = `<div class="usage-wrap">
      <section class="ov-sec">
        <div class="ov-sec-head"><span class="ov-sec-t">Telemetry</span><span class="ov-st">${esc(costNote)}</span></div>
        <div class="ov-metrics">
          <div class="ov-metric"><span class="ov-m-v">${u.costUnknown && !u.cost ? '$0.00' : fmtCost(u.cost)}</span><span class="ov-m-l">Session cost</span></div>
          <div class="ov-metric"><span class="ov-m-v">${fmtTok(totalIn)}</span><span class="ov-m-l">Input tokens</span></div>
          <div class="ov-metric"><span class="ov-m-v">${fmtTok(u.output)}</span><span class="ov-m-l">Output tokens</span></div>
        </div>
        <div class="ov-spec">
          <div class="ov-spec-row"><span class="ov-sk">Prompt cache hit rate</span><span class="ov-sv mono">${hit}% (${fmtTok(u.cacheRead || 0)} read)</span></div>
          <div class="ov-spec-row"><span class="ov-sk">API round-trips</span><span class="ov-sv mono">${u.requests || 0}</span></div>
          ${maxCost > 0 ? `<div class="ov-spec-row"><span class="ov-sk">Task cost ceiling</span><span class="ov-sv mono">${fmtCost(u.cost || 0)} / ${fmtCost(maxCost)}</span></div>` : ''}
          ${maxTok > 0 ? `<div class="ov-spec-row"><span class="ov-sk">Task token ceiling</span><span class="ov-sv mono">${fmtTok(totalIn + (u.output || 0))} / ${fmtTok(maxTok)}</span></div>` : ''}
        </div>
      </section>
      <section class="ov-sec">
        <div class="ov-sec-head"><span class="ov-sec-t">Context window</span><span class="ov-st mono">${fmtTok(u.context)} / ${fmtTok(maxWin)} (${ctxPct}%)</span></div>
        <div class="ov-ctx-row" style="padding:4px 2px">
          <span class="ov-ctx-track"><i style="width:${ctxPct}%"></i></span>
        </div>
        <div class="ov-spec">
          <div class="ov-spec-row"><span class="ov-sk">Auto-compact threshold</span><span class="ov-sv mono">${fmtTok(compactLimit)} tokens</span></div>
        </div>
      </section>
    </div>`;
    const b = h('button', 'btn sm block'); b.style.marginTop = '12px'; b.innerHTML = icon('layers', 'xs') + 'Compact context now'; b.onclick = compactNow;
    box.appendChild(b);
  }

  // Live timers of the background tasks shown in the Overview panel.
  let bgTimer = null;
  function tickBackground() {
    const update = () => {
      const els = document.querySelectorAll('#planBody .bg-time');
      if (!els.length) { clearInterval(bgTimer); bgTimer = null; return; }
      if ($('#planBody')?.hidden) return;
      for (const el of els) {
        const t0 = Number(el.getAttribute('data-start'));
        if (!t0) { el.textContent = 'running'; continue; }
        const s = Math.round((Date.now() - t0) / 1000);
        el.textContent = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
      }
    };
    update();
    if (!bgTimer) bgTimer = setInterval(update, 1000);
  }

  // processes
  function onProc(v, ev) {
    let p = v.procs.get(ev.id);
    if (ev.started) { p = { id: ev.id, name: ev.name, command: ev.command, running: true, code: null, out: '', startedAt: Date.now() }; v.procs.set(ev.id, p); }
    if (!p) return;
    if (ev.chunk) { p.out += ev.chunk; if (p.out.length > 200000) p.out = p.out.slice(-150000); }
    if (ev.exited) { p.running = false; p.code = ev.code; }
    if (S.current !== v.id) return;
    if (!$('#browserBody .bp-empty')?.hidden) updatePreviewLaunchAction(v);
    // Like Claude Code: a process starting does not pull you away; it shows under Background tasks.
    if (ev.started || ev.exited) { renderBgProcs(); renderStatus(); renderPlan(); return; }
    const pre = document.querySelector(`.proc[data-id="${ev.id}"] pre`);
    if (pre) { const stick = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40; pre.textContent = p.out.slice(-20000); if (stick) pre.scrollTop = pre.scrollHeight; }
  }
  let termRunning = false, termShellLabel = 'Shell', termCwd = '', termHistory = [], termHistIdx = -1, termHooked = false;
  let xtermInst = null, xtermFit = null, xtermResizeObs = null, xtermFitFrame = 0;
  let termLayoutKey = '';
  const termStarts = new Map();

  function xtermTheme(mode = S.theme || 'dark') {
    if (mode === 'light') {
      return {
        background: '#ffffff',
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
      background: '#111114',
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
      cp.onclick = () => { navigator.clipboard.writeText(p.out || ''); toast('Copied process output'); };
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
      <div class="term-toolbar"><div class="term-tabs" id="termTabsBar" role="group" aria-label="Terminal sessions"></div></div>
      <div class="term-workspace">
        <div class="term-session-head">
          <div class="term-session-label"><span class="state ${termRunning ? 'on' : ''}" aria-hidden="true"></span><span class="term-meta"></span></div>
          <div class="term-actions" role="group" aria-label="Terminal actions">
            <button type="button" class="ui-icon-btn term-int" title="Interrupt (Ctrl+C)" aria-label="Interrupt shell">${icon('square', 'xs')}</button>
            <button type="button" class="ui-icon-btn term-copy" title="Copy terminal output" aria-label="Copy terminal output">${icon('copy', 'xs')}</button>
            <button type="button" class="ui-icon-btn term-clear" title="Clear terminal output" aria-label="Clear terminal output">${icon('trash', 'xs')}</button>
            <button type="button" class="btn sm term-start">${termRunning ? 'Stop' : 'Start shell'}</button>
          </div>
        </div>
        <div class="term-xterm-host" id="termXtermHost" ${hasXtermLib ? '' : 'hidden'}></div>
        <pre class="term-live" id="termLiveOut" ${hasXtermLib ? 'hidden' : ''}></pre>
        <div class="term-in-row">${icon('terminal', 'xs')}<input class="term-in mono" aria-label="Shell command" placeholder="Enter a shell command" spellcheck="false" /><kbd aria-hidden="true">Enter</kbd></div>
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
    $('.term-copy', termCard).onclick = () => { navigator.clipboard.writeText(tab.chunks.join('')); toast('Copied terminal output'); };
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

  // ---------- status bar ----------
  const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  function renderQuietStatusStrip(v) {
    const strip = $('#quietStatusStrip');
    if (!strip) return;
    if (!v) {
      strip.hidden = true;
      strip.dataset.state = 'hidden';
      strip.textContent = '';
      return;
    }
    const items = [];
    let state = 'hidden';
    const waitingCount = v.waiting?.size || 0;
    const cost = Number(v.data?.usage?.cost) || 0;
    if (v.lastError) {
      state = 'problem';
      const reason = typeof v.lastError === 'string' ? v.lastError : 'The last reply ended with an error';
      items.push({ kind: 'problem', label: 'Problem: ', text: reason.slice(0, 120) });
    }
    if (waitingCount > 0) {
      if (state === 'hidden') state = 'approval';
      items.push({ kind: 'approval', text: `Approval needed (${waitingCount}) · Ctrl+Shift+Y` });
    }
    if (cost > 0) {
      if (state === 'hidden') state = 'cost';
      items.push({ kind: 'cost', label: 'Cost: ', text: `$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}` });
    }
    strip.dataset.state = state;
    if (!items.length) {
      strip.hidden = true;
      strip.textContent = '';
      return;
    }
    strip.hidden = false;
    strip.replaceChildren(...items.map((item) => {
      const span = h('span', `qs-pill qs-${item.kind}`);
      span.title = item.text;
      if (item.label) span.appendChild(h('span', 'sr-only', item.label));
      span.appendChild(document.createTextNode(item.text));
      return span;
    }));
  }

  function renderStatus() {
    const sr = $('#statusRight');
    const v = currentView();
    renderQuietStatusStrip(v);
    if (sr && window.DROPsUI?.StatusText) {
      if (!v) {
        if (sr.childElementCount) sr.innerHTML = '';
      } else {
        const waiting = !!(v.waiting?.size);
        const isPlanning = v.busy && (v.data?.mode === 'plan' || v.workLabel === 'Planning' || v.workLabel === 'Plan');
        const hasMsgs = !!(v.data?.messages?.length || v.data?.archive?.length);
        const todos = v.data?.todos || [];
        const todoDone = todos.filter((t) => t.status === 'completed').length;
        const hasPendingTodos = todos.length > 0 && todoDone < todos.length;
        const requests = [...(v.activeModelRequests?.values() || [])];
        const working = v.busy || requests.length > 0;
        const singlePhase = requests.length && requests.every((request) => request.phase === requests[0].phase)
          ? requests[0].phase : null;
        const singleActivity = requests.length && requests.every((request) => request.activity === requests[0].activity)
          ? requests[0].activity : null;
        const midTurnStable = v.busy && (v.tools?.size > 0 || v.lastModelRequest?.phase === 'ended');
        const phaseLabel = singlePhase === 'retrying'
          ? 'Retrying'
          : midTurnStable
            ? 'Working'
            : ({ requesting: 'Connecting', waiting: 'Waiting for model' }[singlePhase] || 'Working');
        const stateText = v.stopping && v.busy ? 'Stopping' : waiting
          ? 'Needs approval'
          : isPlanning
            ? 'Planning'
            : working
              ? (singleActivity && singleActivity !== 'Response' ? singleActivity : phaseLabel)
              : v.lastAborted
                ? 'Stopped'
                : v.lastError
                  ? 'Error'
                  : hasPendingTodos
                    ? `Incomplete (${todoDone}/${todos.length})`
                    : hasMsgs
                      ? 'Done'
                      : 'Idle';
        const matchingLast = v.lastModelRequest && (!v.data?.model || v.lastModelRequest.model === v.data.model || v.data.model === 'auto' || v.data.model === 'fusion')
          ? v.lastModelRequest : null;
        const displayed = requests.length
          ? requests
          : !waiting && matchingLast
            ? [matchingLast]
            : !waiting && v.data?.model
              ? [{ model: v.data.model, activity: 'Selected', phase: 'ended', completed: true }]
              : [];
        const labelOf = (id) => (id === 'auto' ? 'Auto' : S.info?.models?.find((m) => m.id === id)?.label || id);
        const modelName = ({ model, reportedModel }) => {
          if (!reportedModel || model === reportedModel || model.slice(model.indexOf(':') + 1) === reportedModel) return labelOf(model);
          const resolved = model.includes(':') && !reportedModel.startsWith(model.slice(0, model.indexOf(':') + 1))
            ? model.slice(0, model.indexOf(':') + 1) + reportedModel : reportedModel;
          return labelOf(resolved);
        };
        const names = [...new Set(displayed.map(modelName))];
        let modelTag = names.length === 1 ? ` · ${names[0]}` : names.length ? ` · ${names.length} models` : '';
        if (requests.length && v.data?.model && v.data.model !== 'auto' && v.data.model !== 'fusion') {
          const nextLabel = labelOf(v.data.model);
          if (requests.every((request) => request.model !== v.data.model)) modelTag += ` → next: ${nextLabel}`;
        }
        const isWorking = working && !waiting;
        const fullText = stateText + modelTag;
        let indicator = sr.firstElementChild?.classList?.contains('ui-status') ? sr.firstElementChild : null;
        if (!indicator) {
          indicator = window.DROPsUI.StatusText({ working: isWorking, text: fullText });
          sr.replaceChildren(indicator);
        } else {
          indicator.classList.toggle('is-working', isWorking);
          const lbl = indicator.lastElementChild;
          if (lbl && lbl.textContent !== fullText) {
            lbl.textContent = fullText;
            if (!prefersReducedMotion()) {
              lbl.animate?.([{ opacity: 0.45 }, { opacity: 1 }], { duration: 180, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
            }
          }
        }
        if (displayed.length) {
          const details = displayed.map((request) => {
            const name = modelName(request);
            const source = request.reportedModel ? `Provider reported ${name}` : `Requested ${request.model}`;
            const route = request.reportedModel && name !== request.model ? ` (requested ${request.model})` : '';
            const phase = request.phase === 'ended' ? (request.completed ? 'Last completed' : 'Last attempt')
              : ({ requesting: 'Connecting', waiting: 'Waiting for model', streaming: 'Responding', retrying: 'Waiting to retry' }[request.phase] || 'Working');
            return `${request.activity} · ${phase} · ${source}${route}`;
          });
          const titleText = details.join('\n');
          const ariaText = [stateText, ...details].join('. ');
          if (indicator.title !== titleText) indicator.title = titleText;
          if (indicator.getAttribute('aria-label') !== ariaText) indicator.setAttribute('aria-label', ariaText);
          if (indicator.tabIndex !== 0) indicator.tabIndex = 0;
        } else {
          if (indicator.title) indicator.removeAttribute('title');
          if (indicator.hasAttribute('aria-label')) indicator.removeAttribute('aria-label');
          if (indicator.hasAttribute('tabindex')) indicator.removeAttribute('tabindex');
        }
      }
    }
    renderPreviewStatus(v);
    const sb = $('#statusbar');
    if (!sb) return;
    const o = currentOpts();
    const u = v?.data.usage;
    const running = v ? [...v.procs.values()].filter((p) => p.running).length : 0;
    S.sbYolo = o.mode === 'yolo';
    sb.innerHTML = '';
    const item = (html, title, onclick, cls = '') => { const e = h(onclick ? 'button' : 'span', 'sb ' + cls); e.innerHTML = html; if (title) e.title = title; if (onclick) e.onclick = onclick; sb.appendChild(e); };
    if (v?.data.worktree) item(`${icon('merge')}${esc(v.data.worktree.branch)}`, 'This session works in its own git worktree — see the Changes tab to merge it', () => switchTab('changes'), 'warn');
    if (S.git?.isRepo) item(`${icon('branch')}${esc(S.git.branch)}${S.git.files.length ? ` · ${S.git.files.length} changed` : ''}`, 'Source control', () => showSide('scm'));
    else if (S.project) item(`${icon('folder')}${esc(baseName(S.project))}`, S.project, pickProject);
    if (running) item(`${icon('terminal')}${running} process${running > 1 ? 'es' : ''} running`, 'Background processes', () => switchTab('terminal'));
    if (v?.busy) item(`${waterOrbSVG(14)}Agent working`, 'DROPs agent active', null, 'sb-water');
    if (o.model === 'auto' && v?.autoModel) item(`${icon('zap')}${esc(v.autoModel)}`, 'Auto-selected model', null);
    sb.appendChild(h('div', 'spacer'));
    const mcpOn = (S.mcp || []).filter((x) => x.status === 'connected').length;
    if ((S.mcp || []).length) item(`${icon('plug')}MCP ${mcpOn}/${S.mcp.length}`, (S.mcp || []).map((x) => `${x.name}: ${x.status}`).join('\n'), () => openSettings('tools'), mcpOn < S.mcp.length ? 'warn' : '');
    if (S.settings?.sandbox) item(`${icon('box')}Sandbox`, 'Commands run inside Docker', () => openSettings('safety'));
    renderBitTopBtn();
    if (S.settings?.responseLanguage && !['en', 'auto'].includes(S.settings.responseLanguage)) item(`${icon('languages')}${esc(S.settings.responseLanguage.toUpperCase())}${S.settings.explainMode ? ' · teach' : ''}`, 'Explanation language', () => openSettings('agent'));
    if (u) item(`${fmtTok(u.context)} ctx · ${u.costUnknown && !u.cost ? fmtTok(u.input + u.cacheRead + u.output) + ' tok' : fmtCost(u.cost)}`, 'Usage', () => switchTab('usage'));
    const LENS_NAMES = { default: 'IDE', focus: 'Focus', studio: 'Studio', mission: 'Mission' };
    item(`${icon('grid')}${LENS_NAMES[S.lens] || 'IDE'}`, 'Switch workspace layout lens (Ctrl+Shift+F / S / M)', () => {
      const order = ['default', 'focus', 'studio', 'mission'];
      setLens(order[(order.indexOf(S.lens || 'default') + 1) % order.length]);
    });
  }

  // ---------- codebase impact map ----------
  let mapSeq = 0, mapSelectedId = null, mapFilter = '', mapProject, mapViewportObserver;
  const mapCamera = { zoom: 1, x: 0, y: 0 };
  function resetMapCamera() { Object.assign(mapCamera, { zoom: 1, x: 0, y: 0 }); }

  function wireMapViewport(host, controls) {
    const zoomOut = $('[data-map-zoom="out"]', controls);
    const fit = $('[data-map-zoom="fit"]', controls);
    const zoomIn = $('[data-map-zoom="in"]', controls);
    const scaleLabel = $('.map-scale', controls);
    const minZoom = 0.001, maxZoom = 1000, step = 1.3;
    let graph, bounds, drag;
    const update = () => {
      const { zoom, x, y } = mapCamera;
      const width = host.clientWidth, height = host.clientHeight;
      if (graph && width > 0 && height > 0) {
        const fitted = Math.min(Math.max(1, width - 24) / bounds.width, Math.max(1, height - 24) / bounds.height);
        const w = width / (fitted * zoom), h = height / (fitted * zoom);
        graph.setAttribute('viewBox', `${bounds.width / 2 + x - w / 2} ${bounds.height / 2 + y - h / 2} ${w} ${h}`);
      }
      const label = graph ? `${Number((zoom * 100).toPrecision(4)).toLocaleString()}%` : '—';
      if (scaleLabel.textContent !== label) scaleLabel.textContent = label;
      zoomOut.disabled = !graph || zoom <= minZoom;
      zoomIn.disabled = !graph || zoom >= maxZoom;
      fit.disabled = !graph || (zoom === 1 && x === 0 && y === 0);
    };
    const zoomAt = (factor, clientX, clientY) => {
      if (!graph || !host.clientWidth) return;
      const old = mapCamera.zoom;
      const next = Math.min(maxZoom, Math.max(minZoom, old * factor));
      if (old === next) return;
      if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
        const rect = host.getBoundingClientRect();
        const delta = (1 - old / next) * graph.viewBox.baseVal.width / host.clientWidth;
        mapCamera.x += (clientX - rect.left - rect.width / 2) * delta;
        mapCamera.y += (clientY - rect.top - rect.height / 2) * delta;
      }
      mapCamera.zoom = next;
      update();
    };
    const reset = () => { resetMapCamera(); update(); };
    zoomOut.onclick = () => zoomAt(1 / step);
    zoomIn.onclick = () => zoomAt(step);
    fit.onclick = reset;
    host.addEventListener('wheel', (event) => {
      if (!graph || !event.deltaY) return;
      event.preventDefault();
      if (drag?.active) return;
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? host.clientHeight : 1);
      const exponent = Math.max(-1, Math.min(1, -pixels * 0.0025));
      zoomAt(Math.exp(exponent), event.clientX, event.clientY);
    }, { passive: false });
    host.onpointerdown = (event) => {
      if (!graph || !host.clientWidth || !event.isPrimary || event.button !== 0) return;
      drag = {
        id: event.pointerId, x: event.clientX, y: event.clientY, startX: mapCamera.x, startY: mapCamera.y,
        scale: graph.viewBox.baseVal.width / host.clientWidth, active: false,
      };
    };
    host.onpointermove = (event) => {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.active) {
        if (Math.hypot(dx, dy) < 4) return;
        drag.active = true;
        host.setPointerCapture(event.pointerId);
        host.classList.add('is-panning');
      }
      mapCamera.x = drag.startX - dx * drag.scale;
      mapCamera.y = drag.startY - dy * drag.scale;
      update();
    };
    const endDrag = (event) => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      host.classList.remove('is-panning');
    };
    host.onpointerup = host.onpointercancel = host.onlostpointercapture = endDrag;
    host.onpointerleave = (event) => { if (!drag?.active) endDrag(event); };
    host.onkeydown = (event) => {
      if (event.target !== host || !graph) return;
      if (event.key === '+' || event.key === '=') zoomAt(step);
      else if (event.key === '-') zoomAt(1 / step);
      else if (event.key === '0') reset();
      else return;
      event.preventDefault();
    };
    mapViewportObserver = new ResizeObserver(update);
    mapViewportObserver.observe(host);
    return (svg, size) => {
      graph = svg;
      bounds = size;
      host.tabIndex = graph ? 0 : -1;
      update();
    };
  }
  function sessionTouchedFiles(v) {
    const out = new Set();
    const normRel = (p) => {
      if (!p || typeof p !== 'string') return '';
      let s = p.replace(/\\/g, '/').replace(/^\.\//, '');
      if (S.project) {
        const root = S.project.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
        if (s.toLowerCase().startsWith(root.toLowerCase())) s = s.slice(root.length);
      }
      return s;
    };
    for (const k of Object.keys(v?.data?.changes || {})) out.add(normRel(k));
    for (const m of Object.values(v?.data?.toolMeta || {})) {
      const p = normRel(m?.input?.path);
      if (p) out.add(p);
    }
    for (const f of S.git?.files || []) { const p = normRel(f.path); if (p) out.add(p); }
    return [...out].filter(Boolean);
  }
  async function renderMap() {
    const box = $('#mapBody');
    if (!box) return;
    const seq = ++mapSeq;
    const project = S.project;
    if (mapProject !== project) {
      mapProject = project;
      mapFilter = '';
      mapSelectedId = null;
      resetMapCamera();
      mapViewportObserver?.disconnect();
      box.replaceChildren();
    }
    if (!project) {
      const emp = h('div', 'map-empty', 'Open a project folder to see its imports and dependents.');
      const b = h('button', 'btn sm', 'Open project folder');
      b.type = 'button';
      b.onclick = pickProject;
      emp.append(b);
      box.replaceChildren(emp);
      return;
    }
    if (!box.querySelector('.map-wrap')) box.replaceChildren(h('div', 'map-empty', 'Mapping imports and dependents…'));
    const v = currentView();
    const res = await api.codeMap?.(project, sessionTouchedFiles(v)).catch(() => null);
    if (seq !== mapSeq || S.project !== project) return;
    if (!res || !res.nodes?.length) {
      mapViewportObserver?.disconnect();
      const empty = h('div', 'map-empty', res ? 'No source modules were indexed in this folder.' : 'Could not load the dependency graph.');
      const refresh = h('button', 'btn sm', 'Refresh map');
      refresh.type = 'button';
      refresh.onclick = () => renderMap();
      empty.appendChild(refresh);
      box.replaceChildren(empty);
      return;
    }
    const ch = v?.data?.changes || {};
    const wrap = h('div', 'map-wrap');
    const impacted = res.blastRadius;
    const touched = res.nodes.filter((n) => n.touched).length;
    wrap.innerHTML = `
      <header class="map-head">
        <div class="map-heading">
          <span class="map-heading-icon" aria-hidden="true">${icon('network', 'sm')}</span>
          <div><h2>Codebase Impact Map</h2><p>${esc(baseName(project))}</p></div>
        </div>
        <button type="button" class="ui-icon-btn map-ref" title="Refresh map" aria-label="Refresh map">${icon('refresh', 'sm')}</button>
      </header>
      <div class="map-toolbar">
        <label class="map-search-row">${icon('search', 'sm')}<input class="map-filter" type="search" aria-label="Search mapped files or symbols" placeholder="Find files or symbols…" /></label>
        <div class="map-stats"><span><b>${res.totalFiles}</b> indexed${res.truncated ? ' (partial scan)' : ''}</span><span><b>${touched}</b> touched</span><span><b>${impacted.length}${impacted.length === 40 ? '+' : ''}</b> potential impact</span></div>
      </div>
      <div class="map-workspace">
        <section class="map-canvas" aria-label="Dependency graph">
          <div class="map-canvas-bar">
            <span class="map-count" role="status"></span>
            <div class="map-zoom" role="group" aria-label="Graph zoom">
              <button type="button" data-map-zoom="out" aria-label="Zoom out" title="Zoom out">−</button>
              <span class="map-scale" aria-label="Current zoom">100%</span>
              <button type="button" data-map-zoom="in" aria-label="Zoom in" title="Zoom in">+</button>
              <button type="button" data-map-zoom="fit" aria-label="Fit graph" title="Fit graph (0)">Fit</button>
            </div>
          </div>
          <div class="map-graph-host" tabindex="0" aria-label="Graph canvas. Scroll to zoom, drag to pan, or press plus, minus, and zero to zoom or fit."></div>
          <div class="map-legend"><span><i class="lg-dot mod"></i>Edited</span><span><i class="lg-dot tch"></i>Touched</span><span><i class="lg-dot bls"></i>Potential impact</span><span><i class="lg-dot hub"></i>Module</span><span class="map-legend-direction">${icon('arrowRight', 'xs')}Imports</span></div>
        </section>
        <aside class="map-inspector" aria-label="File details">
          <div class="map-detail-host"></div>
          <section class="map-related"></section>
        </aside>
      </div>`;
    $('.map-ref', wrap).onclick = () => renderMap();
    const filterInp = $('.map-filter', wrap);
    const svgHost = $('.map-graph-host', wrap);
    const detailHost = $('.map-detail-host', wrap);
    const related = $('.map-related', wrap);
    mapViewportObserver?.disconnect();
    const setGraph = wireMapViewport(svgHost, $('.map-zoom', wrap));

    const paintDetail = (node) => {
      detailHost.replaceChildren();
      if (!node) return;
      const d = h('div', 'map-detail');
      d.innerHTML = `
        <h3>Selected file</h3>
        <div class="map-detail-top"><span aria-hidden="true">${icon('fileCode', 'sm')}</span>
          <div><div class="map-detail-name">${esc(node.label)}</div><div class="map-detail-path">${esc(node.dir === '.' ? 'Project root' : node.dir)}</div></div>
        </div>
        <dl class="map-detail-meta"><div><dt>Dependents</dt><dd>${node.inDeg}</dd></div><div><dt>Imports</dt><dd>${node.outDeg}</dd></div></dl>
        ${node.syms?.length ? '<div class="map-symbols"><h4>Symbols</h4><div class="map-detail-syms"></div></div>' : ''}
        <div class="map-detail-acts">
          <button type="button" class="btn sm primary md-open" ${node.exists === false ? 'disabled' : ''}>${icon('fileCode', 'xs')}Open file</button>
          <button type="button" class="btn sm ghost md-at">${icon('at', 'xs')}Mention</button>
          ${ch[node.id] ? `<button type="button" class="btn sm ghost md-diff">${icon('diff', 'xs')}Diff</button>` : ''}
        </div>`;
      const symbols = $('.map-detail-syms', d);
      for (const symbol of node.syms || []) symbols.appendChild(h('code', '', symbol));
      $('.md-open', d).onclick = () => Editor.openFile(node.id);
      $('.md-at', d).onclick = () => insertAtCursor(`@${node.id} `);
      const diff = $('.md-diff', d);
      if (diff) diff.onclick = () => Editor.openSessionDiff(node.id);
      detailHost.appendChild(d);
    };

    const drawGraph = () => {
      const q = mapFilter.trim().toLowerCase();
      const filtered = q ? res.nodes.filter((n) => n.id.toLowerCase().includes(q) || (n.syms || []).some((symbol) => symbol.toLowerCase().includes(q))) : res.nodes;
      const shown = filtered.slice(0, 18);
      $('.map-count', wrap).textContent = q
        ? `${shown.length} of ${filtered.length} matches`
        : `${shown.length} shown · ${res.nodes.length} mapped`;
      svgHost.replaceChildren();
      if (!shown.length) {
        svgHost.appendChild(h('div', 'map-empty', 'No mapped files or symbols match this search.'));
        paintDetail(null);
        setGraph(null, null);
        return;
      }

      const selected = shown.find((n) => n.id === mapSelectedId) || shown.find((n) => n.touched) || shown[0];
      mapSelectedId = selected.id;
      const pos = new Map();
      const W = 540, NW = 148, NH = 40;
      let columns;
      if (shown.some((n) => n.touched || n.blast > 0)) {
        columns = [
          shown.filter((n) => !n.touched && n.blast > 0),
          shown.filter((n) => n.touched),
          shown.filter((n) => !n.touched && !n.blast),
        ].filter((col) => col.length);
      } else {
        const count = shown.length === 1 ? 1 : shown.length <= 6 ? 2 : 3;
        columns = Array.from({ length: count }, (_, i) => shown.filter((_, j) => j % count === i));
      }
      const maxRows = Math.max(...columns.map((col) => col.length));
      const H = Math.max(250, maxRows * 62 + 28);
      const centers = [[270], [152, 388], [91, 270, 449]][columns.length - 1];
      columns.forEach((col, i) => {
        const gap = (H - 36) / col.length;
        col.forEach((node, row) => pos.set(node.id, { x: centers[i], y: 18 + gap * (row + 0.5) }));
      });
      const graph = buildMapSvg(W, H, NW, NH, shown, res.edges, pos, ch, paintDetail);
      svgHost.appendChild(graph);
      paintDetail(selected);
      setGraph(graph, { width: W, height: H });
    };

    related.appendChild(h('h3', '', impacted.length ? 'Potential dependents' : 'Connected files'));
    const list = h('div', 'map-blast');
    for (const node of impacted.length ? impacted.slice(0, 12) : res.nodes.slice(0, 8)) {
      const row = h('button', 'row map-b-row');
      row.type = 'button';
      row.innerHTML = `${icon('fileCode', 'ficon')}<span class="t mono"></span><span class="meta"></span>`;
      $('.t', row).textContent = node.id;
      $('.meta', row).textContent = impacted.length ? (node.depth === 1 ? 'Direct' : 'Indirect') : `${node.inDeg} in · ${node.outDeg} out`;
      row.title = `Open ${node.id}`;
      row.onclick = () => Editor.openFile(node.id);
      list.appendChild(row);
    }
    related.appendChild(list);

    const oldFilter = $('.map-filter', box);
    const retainFilterFocus = oldFilter && document.activeElement === oldFilter;
    const caret = retainFilterFocus ? oldFilter.selectionStart : null;
    filterInp.value = mapFilter;
    filterInp.oninput = () => { mapFilter = filterInp.value; resetMapCamera(); drawGraph(); };
    box.replaceChildren(wrap);
    drawGraph();
    if (retainFilterFocus) {
      filterInp.focus({ preventScroll: true });
      if (caret !== null) filterInp.setSelectionRange(caret, caret);
    }
  }
  function buildMapSvg(W, H, NW, NH, nodes, edges, pos, ch, onSelect) {
    const el = (name) => document.createElementNS('http://www.w3.org/2000/svg', name);
    const svg = el('svg');
    svg.setAttribute('class', 'map-svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = '<defs><marker id="map-import-arrow" viewBox="0 0 9 9" refX="8" refY="4.5" markerWidth="7" markerHeight="7" orient="auto"><path d="M1 1.5 7 4.5 1 7.5" /></marker></defs>';
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const edgeEls = [];
    const nodeEls = new Map();
    for (const e of edges) {
      const a = pos.get(e.from), b = pos.get(e.to);
      if (!a || !b || e.from === e.to) continue;
      const from = byId.get(e.from), to = byId.get(e.to);
      const isBlast = from.blast > 0 && to.touched;
      const isActive = from.touched || to.touched;
      const path = el('path');
      let route;
      if (a.x === b.x) {
        const side = a.x < W / 2 ? -1 : 1;
        const start = a.x + side * NW / 2;
        const outside = start + side * 16;
        route = `M${start} ${a.y} C${outside} ${a.y}, ${outside} ${b.y}, ${start + side * 2} ${b.y}`;
      } else {
        const direction = Math.sign(b.x - a.x);
        const start = a.x + direction * NW / 2;
        const end = b.x - direction * (NW / 2 + 2);
        const mid = (start + end) / 2;
        route = `M${start} ${a.y} C${mid} ${a.y}, ${mid} ${b.y}, ${end} ${b.y}`;
      }
      path.setAttribute('d', route);
      path.setAttribute('class', 'map-edge' + (isBlast ? ' blast' : isActive ? ' active' : ''));
      path.setAttribute('marker-end', 'url(#map-import-arrow)');
      svg.appendChild(path);
      edgeEls.push({ el: path, from: e.from, to: e.to });
    }

    const highlight = (id) => {
      svg.classList.toggle('has-hover', !!id);
      const neighbors = new Set([id]);
      for (const edge of edgeEls) {
        const hit = edge.from === id || edge.to === id;
        edge.el.classList.toggle('hl', hit);
        if (hit) { neighbors.add(edge.from); neighbors.add(edge.to); }
      }
      for (const [nodeId, nodeEl] of nodeEls) nodeEl.classList.toggle('hl', neighbors.has(nodeId));
    };
    const select = (node) => {
      mapSelectedId = node.id;
      for (const [id, nodeEl] of nodeEls) {
        nodeEl.classList.toggle('selected', id === node.id);
        nodeEl.setAttribute('aria-pressed', String(id === node.id));
      }
      onSelect(node);
    };

    for (const n of nodes) {
      const p = pos.get(n.id);
      const cls = ch[n.id] ? 'modified' : n.touched ? 'touched' : n.blast > 0 ? 'blast' : 'hub';
      const g = el('g');
      const selected = n.id === mapSelectedId;
      g.setAttribute('class', `map-node ${cls}` + (selected ? ' selected' : ''));
      g.setAttribute('transform', `translate(${p.x - NW / 2}, ${p.y - NH / 2})`);
      g.setAttribute('role', 'button');
      g.setAttribute('tabindex', '0');
      g.setAttribute('aria-label', n.id);
      g.setAttribute('aria-pressed', String(selected));
      const tip = el('title');
      tip.textContent = `${n.id} · ${n.inDeg} dependents · ${n.outDeg} imports`;
      const rect = el('rect');
      rect.setAttribute('width', String(NW));
      rect.setAttribute('height', String(NH));
      rect.setAttribute('rx', '8');
      const dot = el('circle');
      dot.setAttribute('class', 'map-node-dot');
      dot.setAttribute('cx', '13');
      dot.setAttribute('cy', '20');
      dot.setAttribute('r', '3');
      const text = el('text');
      text.setAttribute('class', 'map-node-label');
      text.setAttribute('x', '23');
      text.setAttribute('y', '24');
      text.textContent = n.label.length > 18 ? n.label.slice(0, 17) + '…' : n.label;
      g.append(tip, rect, dot, text);
      g.onmouseenter = g.onfocus = () => highlight(n.id);
      g.onmouseleave = () => { if (document.activeElement !== g) highlight(null); };
      g.onblur = () => highlight(null);
      g.onclick = () => select(n);
      g.ondblclick = () => { if (n.exists !== false) Editor.openFile(n.id); };
      g.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select(n);
        }
      };
      svg.appendChild(g);
      nodeEls.set(n.id, g);
    }
    return svg;
  }

  // ---------- mission control fleet deck ----------
  let mcFilter = 'all', mcQuery = '';
  function renderMissionDeck() {
    const deck = $('#missionDeck');
    if (!deck) return;
    deck.innerHTML = '';
    const head = h('div', 'mc-head');
    // Merge live view state so titles/costs/changes are always up to date
    const allMerged = S.sessions.map((s) => {
      const live = S.views.get(s.id)?.data;
      return live ? { ...s, title: live.title || s.title, updated: Math.max(s.updated || 0, live.updated || 0), cost: live.usage?.cost ?? s.cost, model: live.model || s.model, worktree: live.worktree || s.worktree } : s;
    });
    const mine = S.project && mcFilter !== 'all-projects' ? allMerged.filter((s) => s.projectDir === S.project) : allMerged;
    const basePool = (mine.length ? mine : allMerged).slice().sort((a, b) => {
      const ab = S.views.get(a.id)?.busy ? 1 : 0, bb = S.views.get(b.id)?.busy ? 1 : 0;
      if (ab !== bb) return bb - ab;
      const aw = S.views.get(a.id)?.waiting?.size ? 1 : 0, bw = S.views.get(b.id)?.waiting?.size ? 1 : 0;
      if (aw !== bw) return bw - aw;
      return b.updated - a.updated;
    });
    const activeN = basePool.filter((s) => S.views.get(s.id)?.busy).length;
    const waitN = basePool.filter((s) => S.views.get(s.id)?.waiting?.size).length;
    const spent = basePool.reduce((sum, s) => sum + (s.cost || 0), 0);
    head.innerHTML = `<div class="mc-title-group"><h1>Mission Control</h1><p class="muted">${esc(S.project && mcFilter !== 'all-projects' ? baseName(S.project) : 'All projects')} · ${basePool.length} session${basePool.length === 1 ? '' : 's'}${activeN ? ` · ${activeN} running` : ''}${waitN ? ` · ${waitN} waiting` : ''}${spent ? ` · ${fmtCost(spent)} spent` : ''}</p></div>
      <div class="mc-actions"><button type="button" class="btn sm" id="mcNew">${icon('plus', 'xs')}New session</button><button type="button" class="btn sm" id="mcWorktree">${icon('merge', 'xs')}Parallel worktree</button><button type="button" class="btn sm primary" id="mcExit">Back to IDE</button></div>`;
    $('#mcNew', head).onclick = async () => { await newSession(); setLens('default'); };
    $('#mcWorktree', head).onclick = () => { newWorktreeSession(); };
    $('#mcExit', head).onclick = () => setLens('default');
    deck.appendChild(head);

    // Filter toolbar + quick task dispatch bar
    const toolbar = h('div', 'mc-toolbar');
    const filters = h('div', 'mc-filters');
    for (const [k, lbl] of [['all', 'Project'], ['active', 'Active'], ['worktrees', 'Worktrees'], ['all-projects', 'All projects']]) {
      const fb = h('button', 'mc-filter' + (mcFilter === k ? ' on' : ''), lbl);
      fb.type = 'button';
      fb.onclick = () => { mcFilter = k; renderMissionDeck(); };
      filters.appendChild(fb);
    }
    const searchInp = h('input', 'input sm mc-search');
    searchInp.placeholder = 'Filter sessions…';
    searchInp.value = mcQuery;
    searchInp.oninput = () => { mcQuery = searchInp.value; renderMissionDeck(); if ($('.mc-search', deck)) { const el = $('.mc-search', deck); el.focus(); el.selectionStart = el.selectionEnd = el.value.length; } };
    toolbar.append(filters, searchInp);
    deck.appendChild(toolbar);

    if (S.project) {
      const disp = h('div', 'mc-dispatch');
      disp.innerHTML = `${icon('zap', 'sm')}<input placeholder="Dispatch a new session in ${esc(baseName(S.project))}… (Enter to launch)" /><button type="button" class="btn sm primary">Dispatch</button>`;
      const dInp = $('input', disp), dBtn = $('button', disp);
      const launch = async () => {
        const prompt = dInp.value.trim();
        if (!prompt) return;
        await newSession();
        setLens('default');
        sendText(prompt);
      };
      dBtn.onclick = launch;
      dInp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); launch(); } };
      deck.appendChild(disp);
    }

    const q = mcQuery.trim().toLowerCase();
    const pool = basePool.filter((s) => {
      const v = S.views.get(s.id);
      if (mcFilter === 'active' && !v?.busy && !(v?.waiting?.size)) return false;
      if (mcFilter === 'worktrees' && !(v?.data?.worktree || s.worktree)) return false;
      if (q && !(s.title || '').toLowerCase().includes(q) && !baseName(s.projectDir || '').toLowerCase().includes(q)) return false;
      return true;
    });

    if (!pool.length) {
      const empty = h('div', 'empty', basePool.length ? 'No sessions match the current filter.' : 'No sessions in this project yet. Start a session or launch a parallel worktree agent.');
      deck.appendChild(empty);
      return;
    }

    const modelLabelOf = (id) => S.info?.models?.find((m) => m.id === id)?.label || id || 'Auto';
    const grid = h('div', 'mc-grid');
    for (const s of pool.slice(0, 16)) {
      const v = S.views.get(s.id);
      const busy = !!v?.busy && !(v.waiting?.size);
      const wait = !!(v?.waiting?.size);
      const ch = v?.data?.changes || {};
      const chKeys = Object.keys(ch);
      let add = 0, del = 0;
      for (const k of chKeys) { add += ch[k].added; del += ch[k].removed; }
      const wt = v?.data?.worktree || s.worktree;
      const statusText = busy ? (v.workLabel || 'Working') : wait ? 'Needs you' : s.failed ? 'Error' : 'Idle';
      const statusCls = busy ? 'busy' : wait ? 'waiting' : s.failed ? 'failed' : 'idle';
      const card = h('div', `mc-card ${statusCls}` + (s.id === S.current ? ' current' : ''));
      const mId = v?.data?.model || s.model || S.settings?.defaultModel || 'auto';
      card.innerHTML = `
        <div class="mc-card-top"><span class="mc-state ${statusCls}"><i class="mc-dot"></i><span></span></span><span class="mc-when">${esc(timeAgo(s.updated))}</span></div>
        <div class="mc-name"></div>
        <div class="mc-meta mono"><span>${esc(modelLabelOf(mId))}</span>${wt ? `<span class="mc-wt">${icon('branch', 'xs')}${esc(wt.branch)}</span>` : ''}${s.cost ? `<span>${fmtCost(s.cost)}</span>` : ''}</div>
        ${chKeys.length ? `<div class="mc-diff mono">${chKeys.length} file${chKeys.length === 1 ? '' : 's'} · <span class="add-n">+${add}</span> <span class="del-n">−${del}</span></div>` : '<div class="mc-diff muted">No uncommitted session changes</div>'}
        <div class="mc-card-acts"><button type="button" class="btn sm mc-open">${s.id === S.current ? 'Focus' : 'Open'}</button>${S.current && s.id !== S.current ? '<button type="button" class="btn sm ghost mc-split">Split view</button>' : ''}${busy ? '<button type="button" class="btn sm danger mc-stop">Stop</button>' : ''}</div>
      `;
      $('.mc-state span:last-child', card).textContent = statusText;
      $('.mc-name', card).textContent = s.title || 'Untitled session';
      $('.mc-open', card).onclick = async () => { if (s.id !== S.current) await openSession(s.id); setLens('default'); };
      const sp = $('.mc-split', card);
      if (sp) {
        sp.onclick = async () => {
          if (!S.views.get(s.id)) {
            const data = await api.loadSession(s.id);
            if (data) makeView(data);
          }
          setLens('default');
          setSplit(s.id);
        };
      }
      const st = $('.mc-stop', card);
      if (st) st.onclick = () => api.stop(s.id);
      grid.appendChild(card);
    }
    deck.appendChild(grid);
  }

  // ---------- hero (home) ----------
  const greeting = () => { const hr = new Date().getHours(); return hr < 12 ? 'Good morning.' : hr < 18 ? 'Good afternoon.' : 'Good evening.'; };
  function renderHomeContinue() {
    const target = $('#homeContinue');
    const UI = window.DROPsUI;
    if (!target || !UI?.TextButton) return;
    const last = (S.sessions || []).filter((session) => {
      if (session.projectExists === false || (S.project && session.projectDir !== S.project)) return false;
      const view = S.views.get(session.id);
      return view ? Boolean(view.data.messages?.length || view.data.archive?.length || view.busy) : session.hasHistory;
    }).map((session) => {
      const live = S.views.get(session.id)?.data;
      return live ? { ...session, title: live.title || session.title, updated: Math.max(session.updated || 0, live.updated || 0) } : session;
    }).sort((a, b) => (b.updated || 0) - (a.updated || 0))[0];
    if (!last) { target.replaceChildren(); return; }

    const title = last.title || 'Untitled';
    const age = shortAge(last.updated);
    const key = JSON.stringify([last.id, title, age]);
    if (target.firstElementChild?.dataset.sessionKey === key) return;
    const button = UI.TextButton({ text: '', trailingIcon: 'arrowRight', onClick: () => openSession(last.id) });
    button.dataset.sessionKey = key;
    button.querySelector('span')?.append('Continue ', h('span', 'hc-title', title), ` ${age}`);
    target.replaceChildren(button);
  }
  function renderHero() {
    const el = $('#hero');
    if (!el) return;
    const UI = window.DROPsUI;
    const heading = $('.hero-greet-1', el);
    if (heading) {
      heading.textContent = greeting();
    } else {
      if (UI?.DropletOrb) {
        const slot = h('div', 'hero-orb-slot');
        const focused = document.activeElement === $('#input');
        const orb = UI.DropletOrb({ size: 'hero', state: focused ? 'listening' : 'idle' });
        orb.id = 'heroOrb';
        slot.appendChild(orb);
        el.appendChild(slot);
      }
      el.append(h('span', 'sr-only', 'DROPs'), h('h1', 'hero-greet-1', greeting()), h('p', 'hero-greet-2', 'What shall we build?'));
    }
    const existingConnect = $('#connectModelBtn');
    const needsModel = !S.settings?.hasKey && !(S.info?.models || []).some((m) => !m.id.startsWith('__') && m.id !== 'auto' && !m.disabled);
    if (needsModel && !existingConnect) {
      const btn = h('button', 'ui-text-btn hero-connect-btn', 'Connect a model →');
      btn.id = 'connectModelBtn';
      btn.type = 'button';
      btn.onclick = () => openSettings('providers');
      el.appendChild(btn);
    } else if (!needsModel && existingConnect) {
      existingConnect.remove();
    }

    renderHomeContinue();
    const hd = $('#homeDock');
    if (hd && !hd.childElementCount && UI?.IconButton) {
      const openStageFromHome = (tab) => {
        document.body.classList.remove('is-home');
        if ($('#hero')) $('#hero').hidden = true;
        switchTab(tab, { auto: false });
      };
      hd.append(
        UI.IconButton({ icon: 'codeMap', label: 'Code Map', onClick: () => openStageFromHome('map') }),
        UI.IconButton({ icon: 'globe', label: 'Live Browser', onClick: () => openStageFromHome('browser') }),
        UI.IconButton({ icon: 'terminal', label: 'Terminal', onClick: () => openStageFromHome('terminal') }),
        UI.IconButton({ icon: 'git', label: 'Git Worktree', onClick: () => { $('#newWorktreeBtn')?.click(); } })
      );
    }
    const hm = $('#homeModelBtn');
    if (hm) {
      const mId = $('#modelSel')?.value || 'auto';
      const mObj = S.info?.models?.find((m) => m.id === mId);
      hm.textContent = mId === 'auto' ? 'Auto · cost-optimized' : (mObj?.label || mId);
      hm.onclick = () => window.openModelMenu?.(hm);
    }
    const hmd = $('#homeModeBtn');
    if (hmd) {
      const modeVal = S.settings?.mode || 'ask';
      const effVal = S.settings?.effort || 'high';
      hmd.textContent = `${modeVal.charAt(0).toUpperCase() + modeVal.slice(1)} · ${effVal}`;
      hmd.onclick = () => window.openOptsMenu?.(hmd);
    }
    return;
  }
  // Legacy unused tail kept commented-free:
  function _unusedHeroTail() {
    const el = $('#hero');
    const name = S.project ? baseName(S.project) : '';
    const hasUsableModel = !!S.settings?.hasKey || !!(S.info?.models || []).some((m) => !m.id.startsWith('__') && m.id !== 'auto' && !m.disabled && modelUsable(m));
    if (!hasUsableModel || !name) return;

    const recent = (S.settings.recentProjects || []).filter((p) => p !== S.project).slice(0, 4);
    if (recent.length) {
      const r = h('div', 'recent'); r.appendChild(h('div', 'group-label hero-label', 'Other projects'));
      const grid = h('div', 'project-tiles');
      for (const p of recent) {
        const tile = h('button', 'project-tile'); tile.innerHTML = `<span class="pt-ic">${icon('folder')}</span><span class="pt-t"></span><span class="pt-p"></span>`;
        $('.pt-t', tile).textContent = baseName(p); $('.pt-p', tile).textContent = p; tile.title = p; tile.onclick = () => setProject(p);
        grid.appendChild(tile);
      }
      r.appendChild(grid);
      el.appendChild(r);
    }
  }

  const openSettings = (...a) => window.SettingsUI.openSettings(...a);

  // ---------- command palette ----------
  function openPalette(initial = '') {
    if ($('.palette')) return;
    const o = h('div', 'overlay');
    const p = h('div', 'palette');
    p.setAttribute('role', 'dialog'); p.setAttribute('aria-modal', 'true'); p.setAttribute('aria-label', 'Command palette');
    const head = h('div', 'pal-head');
    head.innerHTML = icon('search', 'sm');
    const input = h('input'); input.placeholder = 'Type a command, file name or session…'; input.value = initial;
    head.appendChild(input);
    const list = h('div', 'list');
    const foot = h('div', 'pal-foot');
    foot.innerHTML = '<span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span><span><kbd>↵</kbd> Run</span><span><kbd>Esc</kbd> Close</span>';
    p.append(head, list, foot); o.appendChild(p); document.body.appendChild(o);
    const release = trapFocus(p);
    const close = () => { release(); o.remove(); };
    o.onclick = (e) => { if (e.target === o) close(); };
    /** @type {Array<[string, string, () => unknown, string]>} */
    const commands = [
      ['New session', 'Ctrl N', () => newSession(), 'plus'],
      ['Open project folder…', 'Ctrl O', () => pickProject(), 'folderOpen'],
      ['New scratch project', '', () => openScratchProject(), 'folderOpen'],
      ['Toggle light / dark theme', 'Ctrl Shift L', () => toggleTheme(), 'sun'],
      ['Settings', 'Ctrl ,', () => openSettings(), 'settings'],
      ['Settings: API keys & providers', '', () => openSettings('providers'), 'key'],
      ['Settings: models, Auto routing & budget', '', () => openSettings('models'), 'cpu'],
      ['Settings: MCP servers & sandbox', '', () => openSettings('tools'), 'plug'],
      ['Compact context now', '/compact', () => compactNow(), 'layers'],
      ['Export conversation to Markdown', '/export', () => exportSession('md'), 'download'],
      ['Export HTML review report (share with your team)', '', () => exportSession('html'), 'upload'],
      ['Export shareable session file (.drops.json)', '', () => exportSession('json'), 'upload'],
      ['Import a shared session…', '', () => importSession(), 'download'],
      ['New session in its own git worktree (parallel agent)', '', () => newWorktreeSession(), 'branch'],
      ['Lessons learned', '', () => lessonsBox(), 'brain'],
      ['Dream Mode: Morning Brief and run now', '', () => dreamBox(), 'moon'],
      ['Reconnect MCP servers', '', async () => { const st = await api.mcpReconnect(); toast(`MCP: ${st.filter((x) => x.status === 'connected').length}/${st.length} connected`); }, 'refresh'],
      ['Generate commit message', '/commit', () => generateCommitMessage(), 'sparkles'],
      ['Switch to Plan mode', '', () => { setMode('plan'); persistOpts(); }, 'list'],
      ['Switch to Full auto', '', () => { setMode('yolo'); persistOpts(); }, 'zap'],
      ['Check for updates', '', () => checkForUpdatesNow(), 'download'],
      ['Export diagnostics bundle…', '', async () => { const r = await api.diagnosticsExport?.(); if (r?.path) toast(`Exported diagnostics to ${baseName(r.path)}`); }, 'download'],
      ['Open logs folder', '', () => api.diagnosticsOpenLogs?.(), 'file'],
      ['Open crash reports folder', '', () => api.crashOpenFolder(), 'alert'],
      ['Split view: show another session beside this one', 'Ctrl \\', () => (S.split ? setSplit(null) : openSplitPicker()), 'panelRight'],
      ['Toggle sidebar', 'Ctrl B', () => toggleSide(), 'panelLeft'],
      ['Toggle right panel', 'Ctrl J', () => toggleInspector(), 'panelRight'],
      ['Show source control', '', () => showSide('scm'), 'branch'],
      ['Show explorer', '', () => showSide('explorer'), 'files'],
      ['Open Live Browser', '', () => switchTab('browser'), 'globe'],
      ['Open Interactive Terminal', '', () => switchTab('terminal'), 'terminal'],
      ['Open Tasks & Schedules', '', () => switchTab('tasks'), 'list'],
      ['Open Session Changes', '', () => switchTab('changes'), 'diff'],
      ['Open Codebase Impact Map', '', () => switchTab('map'), 'network'],
      ['Open Session Usage & Telemetry', '', () => switchTab('usage'), 'gauge'],
      ['Workspace: Focus mode (zen chat)', 'Ctrl Shift F', () => setLens(S.lens === 'focus' ? 'default' : 'focus'), 'minimize'],
      ['Workspace: Studio wide workbench', 'Ctrl Shift S', () => setLens(S.lens === 'studio' ? 'default' : 'studio'), 'panelRight'],
      ['Workspace: Mission Control fleet deck', 'Ctrl Shift M', () => setLens(S.lens === 'mission' ? 'default' : 'mission'), 'grid'],
      ['Initialize project memory (DROPs.md)', '/init', () => sendText('/init'), 'bookmark'],
      ['Review uncommitted changes', '/review', () => sendText('/review'), 'eye'],
    ];
    let items = [], idx = 0, seq = 0;
    const renderKeyHint = (d) => {
      if (!d) return '';
      if (d.startsWith('/')) return `<kbd>${esc(d)}</kbd>`;
      return d.split(' ').map((k) => `<kbd>${esc(k)}</kbd>`).join(' ');
    };
    const draw = async () => {
      const q = input.value.trim().toLowerCase();
      const my = ++seq;
      items = [];
      const cmds = commands.filter(([t]) => !q || t.toLowerCase().includes(q)).map(([t, k, run, ic]) => ({ sec: 'Commands', t, d: k, isKey: true, run, ic }));
      const sess = S.sessions.filter((s) => q && (s.title || '').toLowerCase().includes(q)).slice(0, 6).map((s) => ({ sec: 'Sessions', t: S.views.get(s.id)?.data?.title || s.title, d: timeAgo(s.updated), run: () => openSession(s.id), ic: 'chat' }));
      let files = [];
      if (q && S.project) files = (await api.searchFiles(S.project, q)).slice(0, 12).map((f) => ({ sec: 'Files', t: f, d: '', run: () => Editor.openFile(f), ic: 'file' }));
      if (my !== seq) return;
      items = [...cmds, ...sess, ...files];
      idx = Math.min(idx, Math.max(0, items.length - 1));
      list.innerHTML = '';
      let sec = '';
      items.forEach((it, i) => {
        if (it.sec !== sec) { sec = it.sec; list.appendChild(h('div', 'sec', sec)); }
        const r = h('div', 'opt' + (i === idx ? ' on' : ''));
        r.innerHTML = `${icon(it.ic, 'sm')}<span class="grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span><span class="d">${it.isKey ? renderKeyHint(it.d) : esc(it.d)}</span>`;
        $('.grow', r).textContent = it.t;
        r.onmousemove = () => { if (idx !== i) { idx = i; $$('.opt', list).forEach((x, j) => x.classList.toggle('on', j === i)); } };
        r.onclick = () => { close(); it.run(); };
        list.appendChild(r);
      });
      if (!items.length) list.appendChild(h('div', 'empty', 'No matches'));
    };
    input.oninput = () => { idx = 0; draw(); };
    input.onkeydown = (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowDown') { idx = Math.min(items.length - 1, idx + 1); e.preventDefault(); $$('.opt', list).forEach((x, j) => x.classList.toggle('on', j === idx)); $$('.opt', list)[idx]?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'ArrowUp') { idx = Math.max(0, idx - 1); e.preventDefault(); $$('.opt', list).forEach((x, j) => x.classList.toggle('on', j === idx)); $$('.opt', list)[idx]?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter') { const it = items[idx]; if (it) { close(); it.run(); } }
    };
    draw(); input.focus();
  }

  function promptBox(title, value) {
    if (typeof window.promptText === 'function') return window.promptText(title, '', value || '', 'Save');
    return Promise.resolve(null);
  }

  return { showSide, toggleSide, wireSearchView, runProjectSearch, renderSessions, markSession, loadTree, refreshTreeMarks, refreshTreeSoon, refreshGit, refreshGitSoon, activateOrCheckBit, renderBitTopBtn, onBitEvent, generateCommitMessage, openPrLaunchpad, switchTab, renderStageHeader, renderPlan, renderTasks, renderChanges, renderMap, renderMissionDeck, renderUsage, renderToolActivity, renderProof, renderProblemEvidence, renderProblems, onProc, renderProcs, renderStatus, renderHero, openSettings, openPalette, syncTermTheme, fitXtermSoon };
})();
window.Panels = Panels;

// ---------- theme ----------
function applyThemeAttr(t) {
  S.theme = t;
  document.documentElement.dataset.theme = t;
  Editor.setTheme(t);
  Panels.syncTermTheme?.(t);
  Panels.renderStatus();
}
async function setTheme(mode) { const t = await api.setTheme(mode); S.settings.theme = mode; applyThemeAttr(t); }
function toggleTheme() { setTheme(S.theme === 'dark' ? 'light' : 'dark'); }
// Appearance settings live as data attributes on <html>; styles.css reads them.
function applyAppearance(s = {}) {
  const d = document.documentElement.dataset;
  d.chatSize = s.chatSize || 'default';
  d.chatWidth = s.chatWidth || 'default';
  d.chatActivity = s.chatActivity === 'inline' ? 'inline' : 'inspector';
  d.density = s.density || 'default';
  d.accent = (!s.accent || s.accent === 'blue') ? 'mono' : s.accent;
}
const sendWithCtrl = () => S.settings?.sendKey === 'ctrl-enter';
function applySendKey() {
  const hint = $('#hint');
  if (hint) hint.textContent = sendWithCtrl()
    ? 'Ctrl+Enter to send · Enter for a new line · messages sent while the agent works steer it live'
    : 'Enter to send · Shift+Enter for a new line · messages sent while the agent works steer it live';
}
function toggleInspector() {
  const b = $('#body');
  if (S.lens === 'focus' || S.lens === 'mission') { setLens('default'); b.classList.remove('no-insp'); }
  else if (window.innerWidth <= 1280) b.classList.toggle('force-insp');
  else b.classList.toggle('no-insp');
  const open = (window.innerWidth <= 1280 ? b.classList.contains('force-insp') : !b.classList.contains('no-insp')) && S.lens !== 'focus' && S.lens !== 'mission';
  S.userClosedInsp = !open;
  S.userInspLock = true;
  $('#inspToggle').classList.toggle('on', open);
  const bOpen = open && $('#browserBody') && !$('#browserBody').hidden;
  b.classList.toggle('browser-stage', !!bOpen);
  if (!bOpen) {
    b.classList.remove('browser-wide');
    const wb = $('.stage-wide-btn');
    if (wb) { wb.classList.remove('on'); wb.innerHTML = icon('maximize', 'xs'); wb.title = S.activeStageTab === 'browser' ? 'Expand browser stage' : 'Expand panel'; wb.setAttribute('aria-label', wb.title); }
    api.browserStream?.(currentView()?.data?.projectDir || S.project || 'default', 'stop').catch(() => {});
  }
}
function fillModelSelect(sel) {
  sel.innerHTML = '';
  const provs = [...new Set(S.info.models.map((x) => x.provider))];
  for (const prov of provs) {
    const items = S.info.models.filter((x) => x.provider === prov);
    const usable = items.some(modelUsable);
    const g = h('optgroup'); g.label = prov + (usable ? '' : ' (add key in Settings)');
    for (const m of items) {
      const o = h('option', '', m.note ? `${m.label} · ${m.note}` : m.label);
      o.value = m.id;
      o.disabled = !!m.disabled;
      if (m.id.startsWith('__')) o.className = 'status-opt';
      g.appendChild(o);
    }
    sel.appendChild(g);
  }
}
let modelRefreshSeq = 0;
async function reloadModels(force = false) {
  const seq = ++modelRefreshSeq;
  const info = await api.info(force);
  if (seq !== modelRefreshSeq) return;
  S.info = info;
  const sel = $('#modelSel');
  const keep = sel.value || currentView()?.data.model || S.settings.defaultModel;
  fillModelSelect(sel);
  if (keep) sel.value = keep;
  if (!sel.value || sel.selectedOptions[0]?.disabled) sel.value = usableModel(S.settings.defaultModel);
  const defaultSelect = $('#setModel');
  if (defaultSelect) {
    const preferred = defaultSelect.value || S.settings.defaultModel;
    fillModelSelect(defaultSelect);
    defaultSelect.value = usableModel(preferred);
  }
  syncPills();
}
