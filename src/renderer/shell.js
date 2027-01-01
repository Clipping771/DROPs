// @ts-check
// The frame around the chat: the title bar and its menus, the small live panel on the right, the notifications,
// the Projects page and the Activity page, and where the side panel stands (beside a chat, or over the page).
// Classic script loaded before boot.js; the globals of app.js and panels.js are used at call time.
'use strict';

window.Shell = (() => {
  const body = document.body;
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked or full */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch { /* storage blocked */ } },
  };
  const DOCK_FROM = 901, LIVE_FROM = 1181; // narrower windows show these panels over the page
  let page = '', project = '';

  // ---------- side panel ----------
  const docked = () => window.innerWidth >= DOCK_FROM && !body.classList.contains('is-home') && !page;
  let place_ = 'home';
  /** Beside a chat the side panel is a column that stays as the user left it; elsewhere it opens over the page. */
  function place() {
    const now = page ? 'page' : body.classList.contains('is-home') ? 'home' : window.innerWidth >= DOCK_FROM ? 'dock' : 'over';
    if (now !== place_) {
      place_ = now;
      const open = now === 'dock' && store.get('drops.side.open') !== '0';
      body.classList.toggle('menu-open', open);
      $('#body').classList.toggle('force-side', open);
      $('#body').classList.toggle('no-side', !open);
    }
    sync();
  }
  function keepSide(open) {
    if (docked()) store.set('drops.side.open', open ? '1' : '0');
    railOff = open;
    sync();
  }
  let railOff = false; // the user opened the narrow list again while the wide panel is open

  // ---------- pictures of the pages a chat made ----------
  const pictures = () => { try { return /** @type {string[]} */ (JSON.parse(store.get('drops.pics') || '[]')); } catch { return []; } };
  const picture = (id) => store.get(`drops.pic.${id}`) || '';
  /** Drops the picture of one chat, or all of them (history cleared). */
  function forget(id) {
    const all = pictures();
    for (const x of id ? [id] : all) store.del(`drops.pic.${x}`);
    store.set('drops.pics', JSON.stringify(id ? all.filter((x) => x !== id) : []));
    if (!id) notices.length = 0;
  }
  const seenFrames = new WeakMap();
  /** Keeps a small picture of the last page of a chat, for the lists. It stays on this computer. */
  function keepPicture(v) {
    const f = v?.browserFrame;
    if (!f?.data || f.errorPage || /^(chrome-error:|about:blank)/i.test(f.url || '')) return;
    const last = seenFrames.get(v);
    if (last && (last.data === f.data || Date.now() - last.at < 5000)) return;
    seenFrames.set(v, { data: f.data, at: Date.now() });
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = 1000; c.height = 625;
      const x = c.getContext('2d');
      if (img.height > img.width) { // a phone page: the phone stands on a quiet ground
        const w = 460, l = (c.width - w) / 2, shape = (d) => { x.beginPath(); x.roundRect(l - d, 34 - d, w + 2 * d, 900, 46 + d); };
        x.fillStyle = '#cfd4d8'; x.fillRect(0, 0, c.width, c.height);
        x.fillStyle = '#17191c'; shape(14); x.fill(); shape(0); x.clip();
        x.drawImage(img, l, 34, w, (w * img.height) / img.width);
      } else {
        const k = Math.max(c.width / img.width, c.height / img.height);
        x.drawImage(img, (c.width - img.width * k) / 2, 0, img.width * k, img.height * k);
      }
      const all = [v.id, ...pictures().filter((x) => x !== v.id)];
      for (const x of all.splice(30)) store.del(`drops.pic.${x}`);
      const first = !picture(v.id);
      store.set(`drops.pic.${v.id}`, c.toDataURL('image/jpeg', 0.7));
      store.set('drops.pics', JSON.stringify(all));
      if (first) Panels.renderSessions(false);
    };
    img.src = frameSrc(f);
  }
  const frameSrc = (f) => (f.data.startsWith('data:') ? f.data : `data:image/jpeg;base64,${f.data}`);

  // ---------- live panel ----------
  const liveUser = () => store.get('drops.live'); // '0' hidden by the user, '1' wanted, null: shown when there is something
  const folds = { plan: true, files: false, checks: false, cost: false };
  let liveSig = '';
  const liveFacts = (v) => ({
    todos: v?.data.todos || [], files: Object.entries(v?.data.changes || {}), checks: v?.data.verificationChecks || [],
    usage: v?.data.usage, frame: v?.browserFrame?.data && !v.browserFrame.errorPage ? v.browserFrame : null,
  });
  const hasLive = (v) => { const f = liveFacts(v); return !!(f.todos.length || f.files.length || f.checks.length || f.frame); };
  const liveOpen = () => body.classList.contains('live-open');
  function setLive(on) {
    if (window.innerWidth >= LIVE_FROM) store.set('drops.live', on ? '1' : '0');
    overLive = on;
    if (on && !body.classList.contains('stage-hidden')) window.setStageHidden?.(true, true);
    sync();
  }
  let overLive = false; // open over a narrow window: only for now
  function drawLive() {
    const v = currentView(), box = $('#liveBody'), f = liveFacts(v), known = contextKnown();
    const pct = known && f.usage ? Math.min(100, Math.round(((f.usage.context || 0) / contextMax()) * 100)) : 0;
    const sig = JSON.stringify([v?.id, f.todos, f.files.map(([p, c]) => [p, c.added, c.removed]), f.checks, pct, f.usage?.cost, folds, S.git?.files?.length]) + (f.frame ? f.frame.data.length + f.frame.data.slice(-40) : '');
    if (sig === liveSig) return;
    liveSig = sig;
    const out = document.createDocumentFragment();
    if (f.frame) {
      const card = h('button', 'live-pic'); card.type = 'button'; card.title = 'Open the preview';
      const img = h('img'); img.draggable = false; img.alt = 'The page as it looks now'; img.src = frameSrc(f.frame); img.onload = () => card.classList.toggle('is-phone', img.naturalHeight > img.naturalWidth);
      const bar = h('span', 'live-pic-bar'); bar.innerHTML = `<span></span>${icon('maximize', 'xs')}`;
      $('span', bar).textContent = 'Live page'; card.title = `Open the preview: ${f.frame.title || f.frame.url || ''}`;
      card.append(img, bar); card.onclick = () => Panels.switchTab('browser');
      out.append(card);
    }
    const acts = h('div', 'live-acts');
    const act = (name, ic, count, run) => { const b = h('button'); b.type = 'button'; b.innerHTML = `<span class="live-ic">${icon(ic)}${count ? `<em>${count}</em>` : ''}</span><span>${name}</span>`; b.onclick = run; acts.append(b); };
    act('Changes', 'changes', f.files.length, () => Panels.switchTab('changes'));
    act('Terminal', 'terminal', 0, () => Panels.switchTab('terminal'));
    act('Checks', 'shieldCheck', 0, () => Panels.switchTab('checks'));
    out.append(acts);
    const fold = (id, name, note, fill) => {
      const sec = h('section', 'live-sec'), head = h('button', 'live-fold');
      head.type = 'button'; head.setAttribute('aria-expanded', String(folds[id]));
      head.innerHTML = `<span class="grow">${name}</span><span class="live-note"></span>${icon('chevronDown', 'xs')}`;
      $('.live-note', head).textContent = note;
      head.onclick = () => { folds[id] = !folds[id]; drawLive(); $(`.live-fold[data-f="${id}"]`, box)?.focus(); };
      head.dataset.f = id;
      sec.append(head);
      if (folds[id]) { const b = h('div', 'live-fold-body'); fill(b); sec.append(b); }
      out.append(sec);
    };
    const done = f.todos.filter((t) => t.status === 'completed').length;
    fold('plan', 'Plan', f.todos.length ? (done === f.todos.length ? 'Done' : `${done} of ${f.todos.length}`) : '', (b) => {
      if (!f.todos.length) b.append(h('p', 'live-empty', 'No plan for this chat yet.'));
      for (const t of f.todos) {
        const r = h('div', `live-step ${t.status}`);
        r.innerHTML = `<span class="live-mark">${t.status === 'completed' ? icon('okCircle') : ''}</span><span></span>`;
        r.lastElementChild.textContent = t.content || t.title || '';
        b.append(r);
      }
    });
    const sum = (k) => f.files.reduce((n, [, c]) => n + (Number(c[k]) || 0), 0);
    fold('files', 'Changed files', f.files.length ? `+${sum('added')} −${sum('removed')}` : '', (b) => {
      if (!f.files.length) b.append(h('p', 'live-empty', 'No file changed in this chat.'));
      for (const [p, c] of f.files.slice(0, 12)) {
        const r = h('button', 'live-file'); r.type = 'button'; r.title = p;
        r.innerHTML = `${icon('file', 'sm')}<span class="grow"></span><span class="add">+${Number(c.added) || 0}</span><span class="del">−${Number(c.removed) || 0}</span>`;
        $('.grow', r).textContent = baseName(p);
        r.onclick = () => Panels.switchTab('changes');
        b.append(r);
      }
      if (f.files.length > 12) { const m = h('button', 'more-btn', `Show all ${f.files.length}`); m.type = 'button'; m.onclick = () => Panels.switchTab('changes'); b.append(m); }
    });
    const bad = f.checks.filter((c) => c.failure).length;
    fold('checks', 'Checks', f.checks.length ? (bad ? `${bad} failed` : `${f.checks.length} passed`) : '', (b) => {
      if (!f.checks.length) b.append(h('p', 'live-empty', 'No test or check ran yet.'));
      for (const c of f.checks) {
        const r = h('div', `live-step ${c.failure ? 'failed' : 'completed'}`);
        r.innerHTML = `<span class="live-mark">${icon(c.failure ? 'alert' : 'okCircle')}</span><span></span>`;
        r.lastElementChild.textContent = c.failure ? `${c.display}: ${c.failure}` : c.display;
        b.append(r);
      }
    });
    const cost = f.usage ? (f.usage.costUnknown && !f.usage.cost ? 'No price' : fmtCost(f.usage.cost || 0)) : '';
    fold('cost', 'Context and cost', f.usage ? (known ? `${pct}%` : fmtTok(f.usage.context || 0)) : '', (b) => {
      if (!f.usage) { b.append(h('p', 'live-empty', 'Appears after the first answer.')); return; }
      b.innerHTML = `${known ? `<div class="live-bar"><i style="width:${pct}%"></i></div>` : ''}<div class="live-kv"><span>Context used</span><span>${known ? `${fmtTok(f.usage.context || 0)} of ${fmtTok(contextMax())}` : `${fmtTok(f.usage.context || 0)} (limit not known)`}</span></div><div class="live-kv"><span>Cost of this chat</span><span>${esc(cost)}</span></div>`;
      const all = h('button', 'more-btn', 'Show all numbers'); all.type = 'button'; all.onclick = () => openChatDetails('usage'); b.append(all);
    });
    box.replaceChildren(out);
  }

  // ---------- notifications ----------
  /** @type {Array<{ id: string, title: string, kind: 'done'|'waiting'|'failed', at: number, seen: boolean }>} */
  const notices = [];
  const lastState = new Map();
  /** A chat that finished, failed or needs an answer while the user looked elsewhere becomes a notification. */
  function watchChats() {
    for (const v of S.views.values()) {
      const state = v.waiting?.size ? 'waiting' : v.busy ? 'busy' : v.lastError ? 'failed' : 'done';
      const before = lastState.get(v.id);
      lastState.set(v.id, state);
      if (!before || before === state || state === 'busy' || (state === 'done' && before === 'failed')) continue;
      if (S.current === v.id && !page && document.hasFocus()) continue;
      const at = notices.findIndex((n) => n.id === v.id);
      if (at >= 0) notices.splice(at, 1);
      notices.unshift({ id: v.id, title: v.data.title, kind: /** @type {'done'|'waiting'|'failed'} */ (state), at: Date.now(), seen: false });
      notices.length = Math.min(notices.length, 20);
    }
    if (!page && document.hasFocus()) for (const n of notices) if (n.id === S.current) n.seen = true;
  }
  const NOTICE = { done: ['check', 'Finished'], waiting: ['clock', 'Needs your answer'], failed: ['alert', 'Stopped by an error'] };
  function drawBell() {
    const m = $('#bellMenu');
    m.replaceChildren(h('h2', '', 'Notifications'));
    if (!notices.length) m.append(h('p', 'live-empty', 'Nothing new. You are told here when a chat finishes or needs you.'));
    for (const n of notices) {
      const b = h('button', `tb-menu-item tb-notice ${n.kind}${n.seen ? '' : ' new'}`); b.type = 'button'; b.setAttribute('role', 'menuitem');
      b.innerHTML = `${icon(NOTICE[n.kind][0], 'sm')}<span class="tb-menu-lbl"><b></b><small></small></span>`;
      $('b', b).textContent = S.views.get(n.id)?.data.title || n.title;
      $('small', b).textContent = `${NOTICE[n.kind][1]} · ${timeAgo(n.at)}`;
      b.onclick = () => openSession(n.id);
      m.append(b);
      n.seen = true;
    }
    refresh();
  }

  // ---------- pages ----------
  const PAGE_NAME = { activity: 'Activity', plugins: 'Plugins' };
  let offPage = null; // ends what the page listens to
  /** @type {Array<{ el: HTMLElement, mark: Comment, hidden: boolean }>} */
  const lent = [];
  /** A part of the workspace (the file tree, Git, the map) stands in the page for now and goes back when it closes. */
  function lend(id, to) {
    const el = $(id), mark = document.createComment(id);
    lent.push({ el, mark, hidden: el.hidden });
    el.before(mark); to.append(el); el.hidden = false;
  }
  function giveBack() {
    for (const x of lent.splice(0)) { x.mark.replaceWith(x.el); x.el.hidden = x.el.id === 'mapBody' ? S.activeStageTab !== 'map' : x.hidden; }
    offPage?.(); offPage = null;
    $('#page').classList.remove('plugins-page');
  }
  function openPage(name, sub = '') {
    if (name !== 'projects' || sub !== project) projectTab = 'Chats';
    page = name; project = name === 'projects' ? sub : '';
    if (name === 'activity' && sub) activityTab = sub;
    if (name === 'plugins') pluginsTab = sub || 'discover';
    body.classList.remove('is-home', 'details-open');
    body.dataset.page = name;
    body.classList.add('page-open');
    $('#hero').hidden = true;
    $('#page').hidden = false;
    place();
    draw();
    $('#page').scrollTop = 0;
    comeIn($('#page'));
  }
  function leavePage() {
    if (!page) return;
    giveBack();
    page = ''; project = '';
    delete body.dataset.page;
    body.classList.remove('page-open');
    $('#page').hidden = true;
    $('#page').replaceChildren();
  }
  const button = (cls, label, ic, run) => { const b = h('button', cls); b.type = 'button'; b.innerHTML = (ic ? icon(ic, 'sm') : '') + '<span></span>'; b.lastElementChild.textContent = label; b.onclick = run; return b; };
  const iconButton = (cls, label, ic, run) => { const b = h('button', `ui-icon-btn ${cls}`); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.innerHTML = icon(ic, 'sm'); b.onclick = run; return b; };
  const card = (...rows) => { const c = h('div', 'bx'); c.append(...rows); return c; };
  const none = (title, text, ic = '') => { const e = h('div', 'st-empty'); e.innerHTML = ic ? icon(ic) : ''; e.append(h('b', '', title), h('span', '', text)); return e; };
  /** One line of a box: icon, title, small text, and what stands at its end. */
  const line = (ic, title, small, ...end) => {
    const r = h('div', 'bx-row'), t = h('div', 'bx-text'); r.innerHTML = ic ? icon(ic) : '';
    t.append(h('b', '', title)); if (small) t.append(h('small', '', small));
    r.append(t, ...end); return r;
  };
  function draw() {
    giveBack();
    if (page === 'projects') { if (project) drawProject(); else drawProjects(); }
    if (page === 'activity') drawActivity();
    if (page === 'plugins') drawPlugins();
  }
  /** Every project with chats, the open one and the ones opened lately; the open project first. */
  function projects() {
    const all = new Map();
    const add = (p) => { if (p && !all.has(p)) all.set(p, []); return all.get(p); };
    add(S.project);
    for (const s of [...S.sessions].sort((a, b) => b.updated - a.updated)) if (s.projectDir && s.projectExists !== false) add(s.projectDir).push(s);
    return all;
  }
  // What a project is, read once from the names in its folder.
  const KINDS = /** @type {Array<[RegExp, string]>} */ ([[/^ProjectSettings$/, 'Unity'], [/\.uproject$/, 'Unreal'], [/^project\.godot$/, 'Godot'], [/\.blend$/, 'Blender'], [/^pubspec\.yaml$/, 'Flutter'], [/^Cargo\.toml$/, 'Rust'],
    [/^go\.mod$/, 'Go'], [/\.(sln|csproj)$/, '.NET'], [/^(pom\.xml|build\.gradle(\.kts)?)$/, 'Java'], [/^index\.html$/, 'Website'], [/^(pyproject\.toml|requirements\.txt)$|\.py$/, 'Python'], [/^package\.json$/, 'JavaScript']]);
  const kinds = new Map();
  async function kindOf(p) {
    if (!kinds.has(p)) {
      const names = (await api.listDir(p, '').catch(() => [])).map((x) => x.name);
      kinds.set(p, KINDS.find(([re]) => names.some((n) => re.test(n)))?.[1] || '');
    }
    return kinds.get(p);
  }
  const cover = (chats) => chats.map((s) => picture(s.id)).find(Boolean) || '';
  function coverBox(p, chats) {
    const c = h('span', 'pj-cover'), src = cover(chats);
    if (src) { const i = h('img'); i.alt = ''; i.src = src; c.append(i); } else c.append(h('span', 'pj-letter', baseName(p).slice(0, 1).toUpperCase()));
    return c;
  }
  const chatsText = (n) => (n ? `${n} chat${n === 1 ? '' : 's'}` : 'No chats yet');
  /** Opens a folder that was dropped on the card, through the same check as the folder picker. */
  function takesFolder(el) {
    const over = (on) => (e) => { e.preventDefault(); el.classList.toggle('is-over', on); };
    el.ondragover = over(true); el.ondragleave = over(false);
    el.ondrop = async (e) => {
      over(false)(e);
      const dir = e.dataTransfer.files[0] && api.filePathFor(e.dataTransfer.files[0]);
      if (dir) await setProject(dir);
    };
  }
  function drawProjects() {
    const box = $('#page'), wrap = h('div', 'pg'), grid = h('div', 'pj-grid');
    const head = h('div', 'pg-head'); head.append(h('h1', '', 'Projects'), button('btn', 'Open a folder', 'folderPlus', () => pickProject()));
    const all = projects();
    for (const [p, chats] of all) {
      const c = h('button', 'pj-card'); c.type = 'button'; c.title = p;
      const t = h('span', 'pj-text'), small = h('small', '', chatsText(chats.length)); t.append(h('b', '', baseName(p)), small);
      kindOf(p).then((k) => { if (k) small.textContent = `${k}, ${chatsText(chats.length).replace(/^No/, 'no')}`; });
      c.append(coverBox(p, chats), t); c.onclick = () => openPage('projects', p);
      grid.append(c);
    }
    const open = h('button', 'pj-card pj-open'); open.type = 'button'; open.title = 'Open project folder (Ctrl+O)';
    open.innerHTML = `${icon('folderPlus')}<b>Open a folder</b><small>Or drop one here</small>`; open.onclick = () => pickProject(); takesFolder(open);
    grid.append(open); wrap.append(head, grid);
    const old = (S.settings?.recentProjects || []).filter((p) => p && !all.has(p));
    if (old.length) wrap.append(h('h3', 'pg-sub', 'Opened before'), card(...old.map((p) => {
      const r = line('folder', baseName(p), p, button('btn sm', 'Open', '', () => setProject(p))); r.lastElementChild.setAttribute('aria-label', `Open ${baseName(p)}`); return r;
    })));
    box.replaceChildren(wrap);
  }
  let projectTab = 'Chats';
  function drawProject() {
    const p = project, chats = projects().get(p) || [], wrap = h('div', 'pg pj-one'), box = $('#page');
    const go = async (run) => { if (S.project !== p) await setProject(p); if (S.project === p) run(); };
    const top = coverBox(p, chats); top.append(iconButton('pj-back', 'All projects', 'arrowLeft', () => openPage('projects')));
    const head = h('div', 'pg-head'), name = h('div', 'pg-name'), small = h('small', '', '\u00a0'); small.title = p; name.append(h('h1', '', baseName(p)), small);
    Promise.all([kindOf(p), api.gitStatus(p).catch(() => null)]).then(([k, g]) => { small.textContent = [k || p, g?.isRepo && `on branch ${g.branch}`].filter(Boolean).join(', '); });
    head.append(name, button('btn primary', 'New chat', 'compose', () => go(newSession)), button('btn', 'Terminal', 'terminal', () => go(() => Panels.switchTab('terminal'))));
    const tabs = h('div', 'pg-tabs'); tabs.setAttribute('role', 'tablist');
    for (const label of ['Chats', 'Files', 'Source control', 'Code map']) {
      const b = button(label === projectTab ? 'on' : '', label, '', async () => {
        // The tree, Git and the map belong to the open project: this one becomes it.
        if (label !== 'Chats' && S.project !== p) { await setProject(p); if (S.project !== p) return; }
        const at = box.scrollTop; openPage('projects', p); projectTab = label; draw(); box.scrollTop = at;
        $('.pg-tabs .on', box)?.focus({ preventScroll: true });
      });
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(label === projectTab)); tabs.append(b);
    }
    const part = h('div', 'pg-part'); part.setAttribute('role', 'tabpanel'); part.setAttribute('aria-label', projectTab);
    const foot = h('div', 'pg-foot'); foot.append(button('btn ghost sm', 'Remove project from DROPs', 'trash', () => removeProject(p, chats)));
    wrap.append(top, head, tabs, part, foot);
    box.replaceChildren(wrap);
    if (projectTab === 'Files') drawFiles(part, p);
    else if (projectTab === 'Source control') { const b = h('div', 'pg-git'); part.append(b); lend('#scm', b); Panels.refreshGit(); }
    else if (projectTab === 'Code map') { const b = h('div', 'bx pg-map'); part.append(b); lend('#mapBody', b); Panels.renderMap(); }
    else {
      const list = card(); list.classList.add('pg-list'); part.append(list);
      if (!chats.length) list.append(none('No chats yet', 'Start one with New chat.'));
      for (const s of chats) {
        const r = h('button', 'pg-row'); r.type = 'button'; r.innerHTML = `<span class="shell-pic">${icon('chatLines', 'sm')}</span><span class="pg-row-t"><b></b><small></small></span><small>${esc(timeAgo(s.updated))}</small>`;
        const pic = picture(s.id); if (pic) { const i = h('img'); i.alt = ''; i.src = pic; $('.shell-pic', r).replaceChildren(i); }
        $('b', r).textContent = S.views.get(s.id)?.data.title || s.title; $('small', r).textContent = s.last || ''; r.onclick = () => openSession(s.id); list.append(r);
      }
    }
  }
  /** The files of the project: the tree on the left, the chosen file on the right. */
  function drawFiles(part, p) {
    const b = h('div', 'bx pg-files'), left = h('div', 'pg-tree'), right = h('div', 'pg-code'); b.append(left, right); part.append(b);
    lend('#tree', left); Panels.loadTree();
    right.append(none('Choose a file', 'You read it here, and ask about it with one click.', 'fileCode'));
    let seq = 0;
    const show = async (rel, row) => {
      const mine = ++seq, f = await api.readFile(p, rel).catch((e) => ({ error: e.message }));
      if (mine !== seq || !right.isConnected) return;
      for (const x of $$('.tree-row', left)) x.classList.toggle('on', x === row);
      const head = h('header', 'pg-code-head'); head.innerHTML = icon('fileCode', 'sm'); head.append(h('b', '', rel),
        iconButton('', 'Open in the editor', 'pencil', () => Editor.openFile(rel)),
        button('btn sm', 'Ask about this file', '', async () => { await newSession(); insertAtCursor(`@${rel} `); $('#input').focus(); }));
      if (f?.error || typeof f?.content !== 'string') { right.replaceChildren(head, none('This file is not shown here', f?.error || 'It is not a text file.')); return; }
      const lines = f.content.split(/\r?\n/), ext = rel.split('.').pop(), pre = h('pre'), known = hljs.getLanguage(ext) && f.content.length < 200000;
      // Coloured as one piece, then cut into lines: a colour that runs over a line end is opened again on the next line.
      let open = [];
      const html = known ? hljs.highlight(f.content, { language: ext, ignoreIllegals: true }).value.split(/\r?\n/).map((l) => {
        const start = open.join('');
        for (const t of l.match(/<span[^>]*>|<\/span>/g) || []) if (t === '</span>') open.pop(); else open.push(t);
        return start + l + '</span>'.repeat(open.length);
      }) : lines.map(esc);
      pre.innerHTML = html.slice(0, 3000).map((l, i) => `<span class="l" data-n="${i + 1}">${l || ' '}</span>`).join('');
      right.replaceChildren(head, pre);
      if (lines.length > 3000) right.append(h('p', 'live-empty', `The first 3,000 of ${lines.length.toLocaleString()} lines. Open it in the editor to see all.`));
    };
    // In this page a click reads the file; a folder opens as it does in the side panel.
    left.addEventListener('click', (e) => {
      const row = /** @type {any} */ (/** @type {Element} */ (e.target).closest('.tree-row'));
      if (!row || /** @type {Element} */ (e.target).closest('.acts') || $('.caret svg', row)) return;
      e.stopPropagation(); show(row.dataset.rel, row);
    }, true);
  }
  /** From a page to the last chat, or to the home screen when there is none. */
  function toChat() {
    const v = currentView();
    if (v?.data.messages.length || v?.data.archive?.length || v?.busy) { showCurrent(); return; }
    const last = [...S.sessions].sort((a, b) => b.updated - a.updated).find((s) => s.hasHistory && s.projectExists !== false);
    if (last) openSession(last.id); else showCurrent();
  }
  async function removeProject(p, chats) {
    const text = chats.length
      ? `${chats.length === 1 ? 'The saved chat' : `All ${chats.length} saved chats`} in "${baseName(p)}" will be deleted. Files in your project folder are not touched.`
      : `Remove "${baseName(p)}" from the list? Files in your project folder are not touched.`;
    if (!(await confirmBox('Remove this project from DROPs?', text, 'Remove'))) return;
    for (const s of chats) {
      await api.deleteSession(s.id);
      forget(s.id);
      const v = S.views.get(s.id); v?.el.remove(); S.views.delete(s.id);
      if (S.current === s.id) S.current = null;
    }
    S.sessions = S.sessions.filter((s) => s.projectDir !== p);
    if (S.project === p) { S.project = null; $('#projectName').textContent = 'No project'; $('#projectBtn').title = 'Switch project (Ctrl+O)'; }
    await Panels.renderSessions();
    openPage('projects');
  }

  /** The pages with a list on the left: a name, its parts, and the chosen part with a big heading. */
  function twoColumns(title, items, current, pick, heading, about, wide = false) {
    const nav = h('nav', 'pg-nav'); nav.setAttribute('aria-label', title); nav.append(h('h1', '', title));
    for (const [id, label, ic, count] of items) {
      const b = button(id === current ? 'on' : '', label, ic, () => pick(id)); b.title = label;
      if (id === current) b.setAttribute('aria-current', 'page');
      if (count) b.append(h('span', 'tb-count', String(count)));
      nav.append(b);
    }
    const main = h('div', 'pg-main'), inner = h('div', wide ? 'pg-in wide' : 'pg-in'); main.append(inner);
    inner.append(h('h2', '', heading), h('p', 'pg-about', about));
    const box = $('#page'), had = box.contains(document.activeElement);
    box.replaceChildren(nav, main);
    if (had) $('.on', nav).focus({ preventScroll: true });
    return inner;
  }
  let activityTab = 'results', activitySeq = 0;
  const ABOUT = {
    results: ['Results', 'What DROPs finished lately.'],
    running: ['Running now', 'Chats and helpers that are at work.'],
    scheduled: ['Scheduled', 'Work that DROPs starts by itself. It keeps running in the tray when you close the window.'],
    brief: ['Morning brief', 'What DROPs looked at while you were away. It changed nothing.'],
    timeline: ['Timeline', 'Every finished change of this project, with its files and its checks.'],
    shared: ['Shared links', 'Reports you shared by a private link. Anyone who has the link can read them.'],
    lessons: ['Lessons learned', 'Your rules, and what DROPs learned from its own mistakes. It reads them before each task.'],
  };
  const WORK = '<span class="work-dot" aria-hidden="true"></span>';
  let briefNote = '', briefBusy = false;
  async function drawActivity() {
    const seq = ++activitySeq, tab = activityTab;
    const [tasks, data] = await Promise.all([api.taskList().catch(() => []),
      tab === 'scheduled' ? api.scheduleList().catch(() => []) : tab === 'lessons' ? api.lessonsList().catch(() => []) : tab === 'timeline' && S.project ? api.timelineList(S.project).catch(() => []) : tab === 'shared' ? api.shareList().catch(() => []) : tab === 'brief' && S.project ? api.dreamBrief(S.project).catch(() => null) : null]);
    if (seq !== activitySeq || page !== 'activity') return;
    const again = () => { if (page === 'activity') drawActivity(); };
    const running = tasks.filter((t) => ['running', 'queued'].includes(t.status));
    const scroll = $('.pg-main')?.scrollTop || 0, typed = $('#lessonNew')?.value || '';
    const box = twoColumns('Activity', [['results', 'Results', 'gallery'], ['running', 'Running now', 'activity', running.length], ['scheduled', 'Scheduled', 'clock'], ['brief', 'Morning brief', 'sunrise'], ['timeline', 'Timeline', 'history'], ['shared', 'Shared links', 'upload'], ['lessons', 'Lessons learned', 'bookmark']],
      tab, (id) => { activityTab = id; briefNote = ''; drawActivity(); $('.pg-main')?.scrollTo(0, 0); }, ABOUT[tab][0], ABOUT[tab][1]);
    if (tab === 'results') {
      const done = [...S.sessions].filter((s) => s.hasHistory && s.projectExists !== false && !S.views.get(s.id)?.busy).sort((a, b) => b.updated - a.updated).slice(0, 12);
      box.append(...(done.length ? done.map(post) : [card(none('No results yet', 'Finished work appears here.', 'gallery'))]));
    } else if (tab === 'running') {
      if (!running.length) box.append(card(none('Nothing is running', 'Send a message in a chat and follow the work here.', 'activity')));
      for (const t of running) {
        const known = S.sessions.some((s) => s.id === t.session_id);
        const r = line('', t.title || t.prompt?.slice(0, 80) || 'Task', t.status === 'queued' ? 'Waits for its turn' : t.progress?.currentAction || 'Working',
          button('btn ghost sm', 'Stop', '', async () => { await api.taskCancel(t.task_id); again(); }), ...(known ? [button('btn sm', 'Open', '', () => openSession(t.session_id))] : []));
        r.insertAdjacentHTML('afterbegin', WORK); box.append(card(r));
      }
    } else if (tab === 'scheduled') {
      const edit = (s) => Panels.editSchedule(s, again);
      const act = async (run) => { const r = await run(); if (r?.error) toast(r.error); again(); };
      box.append(data.length ? card(...data.map((s) => {
        const on = s.enabled !== false, sw = h('button', on ? 'toggle on' : 'toggle'); sw.type = 'button';
        sw.setAttribute('role', 'switch'); sw.setAttribute('aria-checked', String(on)); sw.setAttribute('aria-label', s.name); sw.onclick = () => act(() => api.scheduleSave({ ...s, enabled: !on }));
        const next = on && s.nextRun ? `, next ${new Date(s.nextRun).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : '';
        const r = line('clock', s.name, on ? `${s.when[0].toUpperCase()}${s.when.slice(1)}${next}, in ${baseName(s.projectDir)}` : 'Off', h('span', 'bx-acts'), sw);
        $('.bx-acts', r).append(iconButton('', `Run now: ${s.name}`, 'play', () => act(() => api.scheduleRunNow(s.id))), iconButton('', `Edit: ${s.name}`, 'pencil', () => edit(s)),
          iconButton('', `Delete: ${s.name}`, 'trash', async () => { if (await confirmBox('Delete this scheduled task?', s.name, 'Delete')) act(() => api.scheduleDelete(s.id)); }));
        if (s.lastError) $('.bx-text', r).append(h('small', 'err-text', `Last run failed: ${s.lastError}`));
        return r;
      })) : card(none('Nothing is scheduled', 'Say it in a chat, for example "run the tests every morning", or add it here.', 'clock')), button('btn', 'New schedule', 'plus', () => edit(null)));
    } else if (tab === 'brief') drawBrief(box, data, again);
    else if (tab === 'timeline') drawTimeline(box, data);
    else if (tab === 'shared') drawShared(box, data, again);
    else drawLessons(box, data, typed);
    if (scroll) $('.pg-main').scrollTop = scroll;
  }
  /** One finished chat as a post: who, what was said at the end, how it looks. */
  function post(s) {
    const a = h('article', 'bx post'), pic = picture(s.id), title = S.views.get(s.id)?.data.title || s.title;
    const head = h('div', 'post-head'), t = h('div', 'bx-text'); t.append(h('b', '', title), h('small', '', `${baseName(s.projectDir)}, ${timeAgo(s.updated)}`));
    head.append(window.DROPsUI.DropletOrb({ size: 'mini' }), t); a.append(head);
    if (s.last) a.append(h('p', '', s.last.length >= 300 ? `${s.last.replace(/\s\S*$/, '')}…` : s.last));
    if (pic) { const i = h('img'); i.alt = `The page of ${title}`; i.src = pic; a.append(i); }
    const acts = h('div', 'post-acts'), go = async (tab) => { await openSession(s.id); if (tab) Panels.switchTab(tab); else $('#input').focus(); };
    acts.append(button('', 'Change it', 'chatLines', () => go('')), button('', 'Changes', 'changes', () => go('changes')), button('', 'Open', 'maximize', () => go('browser')));
    a.append(acts); return a;
  }
  /** What was finished in this project, the newest first; each one can be looked over for weak spots. */
  function drawTimeline(box, list) {
    if (!S.project) { box.append(card(none('No project is open', 'Open a project first.', 'history'))); return; }
    if (!list?.length) { box.append(card(none('Nothing in the timeline yet', 'A finished change appears here.', 'history'))); return; }
    const project = S.project;
    box.append(card(...list.slice(0, 40).map((s) => {
      const files = s.changedFiles || [], tests = { passed: 'tests passed', failed: 'tests failed' }[s.testStatus] || '';
      const small = [timeAgo(s.ts), `${files.length} file${files.length === 1 ? '' : 's'}`, tests].filter(Boolean).join(', ');
      const check = button('btn ghost sm', 'Security check', 'shieldCheck', async () => {
        check.disabled = true;
        const r = await api.securityCheck(project, files).catch((e) => ({ error: e.message }));
        check.disabled = false;
        $$('.weak', row).forEach((x) => x.remove());
        const found = r.findings || [], say = (text, bad) => $('.bx-text', row).append(h('small', bad ? 'weak err-text' : 'weak', text));
        if (r.error) say(r.error, true);
        else if (!found.length) say('No known weak spot in these files as they are now.', false);
        for (const f of found.slice(0, 8)) say(`${f.file}${f.line ? `:${f.line}` : ''}. ${f.detail}`, true);
      });
      const known = S.sessions.some((x) => x.id === s.sessionId);
      const row = line('history', s.label, small, ...(files.length ? [check] : []), ...(known ? [button('btn sm', 'Open', '', () => openSession(s.sessionId))] : []));
      row.title = files.join('\n');
      return row;
    })));
  }
  function drawShared(box, list, again) {
    box.append(list?.length ? card(...list.map((s) => {
      const copy = button('btn sm', 'Copy link', 'copy', () => copyWithTick(copy, s.url));
      return line('upload', s.title, `${timeAgo(s.createdAt)}, ${s.url}`, copy, button('btn ghost sm', 'Take back', '', async () => {
        if (!(await confirmBox('Take this link back?', `"${s.title}" is deleted from GitHub, and the link stops working.`, 'Delete'))) return;
        try { await api.shareWithdraw(s.id); } catch (e) { toast(String(e?.message || e).replace(/^Error invoking[^:]*: (Error: )?/, '')); }
        again();
      }));
    })) : card(none('Nothing is shared', 'Share a chat from the command list (Ctrl+K).', 'upload')));
  }
  function drawBrief(box, brief, again) {
    if (!S.project) { box.append(card(none('No project is open', 'Open a project first.', 'sunrise'))); return; }
    const p = S.project;
    if (briefNote) box.append(h('p', 'dream-note', briefNote));
    if (!brief) box.append(card(none('No morning brief yet', `While DROPs is open and idle, it checks ${baseName(p)} on a copy about every six hours.`, 'sunrise')));
    else box.append(card(...String(brief.summary || '').split(' | ').filter(Boolean).map((text) => {
      const bad = /FLAKY|SURVIVED/.test(text), [name, ...rest] = text.split(': ');
      const r = line('sunrise', rest.length ? rest.join(': ') : text, `${baseName(p)}. ${rest.length ? name : 'Morning brief'}`);
      if (bad) r.append(button('btn sm', 'Fix it', '', async () => { await newSession(); insertAtCursor(`The morning brief found this in the project: ${text}. Find the cause and fix it.`); $('#input').focus(); }));
      return r;
    })), h('p', 'pg-about', `Last brief: ${new Date(brief.ts).toLocaleString()}`));
    const run = button('btn', briefBusy ? 'Running…' : 'Run now', briefBusy ? '' : 'play', async () => {
      briefBusy = true; briefNote = ''; again();
      try { const r = await api.dreamRun(p); briefNote = r?.skipped ? `Skipped: ${r.reason}.` : 'Cycle finished.'; } catch (e) { briefNote = `Dream failed: ${e.message}`; }
      briefBusy = false; again();
    });
    run.disabled = briefBusy; box.append(run);
  }
  function drawLessons(box, list, typed) {
    const again = (r) => { if (r?.error) { toast(r.error); return false; } drawActivity(); return true; };
    const form = h('form', 'bx-form'), inp = h('input', 'input'); inp.id = 'lessonNew'; inp.value = typed; inp.placeholder = 'Add a rule, for example: always use pnpm'; inp.setAttribute('aria-label', 'New rule'); inp.autocomplete = 'off';
    const add = button('btn primary', 'Add rule', '', null); add.type = 'submit'; form.append(inp, add);
    form.onsubmit = async (e) => { e.preventDefault(); const text = inp.value.trim(); if (!text) return; const r = await api.lessonsAdd(text); if (!r?.error) inp.value = ''; if (again(r)) toast('Lesson added'); };
    box.append(list.length ? card(...list.map((l) => {
      const from = l.source === 'user' ? 'You said this' : `${l.source === 'agent' ? 'DROPs wrote this down' : 'Noticed automatically'}, seen ${l.count || 1}×`;
      return line('bookmark', l.text, l.active ? from : `${from}, ${l.disabled ? 'switched off' : 'not used yet'}`,
        iconButton(l.pinned ? 'is-set' : '', l.pinned ? 'Do not keep this on top' : 'Always use this lesson', 'pin', async () => { await api.lessonsPin(l.text); drawActivity(); }),
        iconButton('', l.disabled ? 'Use this lesson again' : 'Switch this lesson off', l.disabled ? 'eyeOff' : 'eye', async () => { await api.lessonsDisable(l.text); drawActivity(); }),
        iconButton('', 'Forget this lesson', 'trash', async () => again(await api.lessonsRemove(l.text))));
    })) : card(none('No lessons yet', 'DROPs adds one when it learns something.', 'bookmark')), form);
    const files = h('div', 'btn-row pg-foot');
    files.append(button('btn ghost sm', 'Save to a file', 'download', async () => { const r = await api.lessonsExport(); if (r) toast(r.error || `Saved to ${baseName(r.path)}`); }),
      button('btn ghost sm', 'Read from a file', 'upload', async () => { const r = await api.lessonsImport(); if (r) { toast(r.error || `${r.added} lesson${r.added === 1 ? '' : 's'} added`); drawActivity(); } }));
    box.append(files);
  }

  let pluginsTab = 'discover';
  function drawPlugins() {
    const U = window.PluginsUI, tab = U.PARTS.find((x) => x[0] === pluginsTab) || U.PARTS[0];
    offPage?.();
    const box = twoColumns('Plugins', U.PARTS, tab[0], (id) => { pluginsTab = id; drawPlugins(); }, tab[4], tab[5], tab[0] === 'discover');
    box.closest('.shell-page').classList.add('plugins-page');
    offPage = U.fill(box, tab[0]);
  }

  // ---------- one place that follows every change ----------
  function sync() {
    const home = body.classList.contains('is-home'), v = currentView(), wideShown = !body.classList.contains('stage-hidden');
    const wide = window.innerWidth >= LIVE_FROM;
    const plain = !home && !page && !S.split && (S.lens || 'default') === 'default';
    const on = plain && !wideShown && !body.classList.contains('details-open') && !!v && (wide ? (liveUser() === '1' || (liveUser() !== '0' && hasLive(v))) : overLive);
    body.classList.toggle('live-open', on);
    if (wideShown && !page) overLive = false;
    // Beside the wide panel the chat list is a narrow row of pictures; Files and Git keep their width.
    body.classList.toggle('side-rail', docked() && wideShown && !railOff && (body.dataset.side || 'sessions') === 'sessions' && window.innerWidth < 1700);
    const rail = body.classList.contains('side-rail'), hide = $('#sideHideBtn');
    if (hide.dataset.rail !== String(rail)) {
      hide.dataset.rail = String(rail); hide.innerHTML = icon(rail ? 'sideIn' : 'sideOut');
      hide.title = rail ? 'Show the whole list' : 'Hide this panel (Ctrl+B)'; hide.setAttribute('aria-label', hide.title);
    }
    if (!wideShown) railOff = false;
    $('#livePanelBtn').setAttribute('aria-checked', String(on));
    for (const [id, here] of /** @type {Array<[string, boolean]>} */ ([['#navChats', !page], ['#navProjects', page === 'projects'], ['#navMore', !!PAGE_NAME[page]]])) { if (here) $(id).setAttribute('aria-current', 'page'); else $(id).removeAttribute('aria-current'); }
    const more = $('#navMore'), name = PAGE_NAME[page] || '';
    more.hidden = !name; $('span', more).textContent = name && window.uiText(name);
    if (on) drawLive();
  }
  let queued = false;
  /** Called on every change of a chat: draws once per frame at most. */
  function refresh() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const v = currentView();
      keepPicture(v);
      watchChats();
      const show = (el, n) => { el.hidden = !n; el.textContent = n > 99 ? '99+' : String(n || ''); };
      show($('#chatsCount'), new Set([...(S.unread || []), ...[...S.views.values()].filter((x) => x.waiting?.size && x.id !== S.current).map((x) => x.id)]).size);
      show($('#bellCount'), notices.filter((n) => !n.seen).length);
      sync();
    });
  }

  function init() {
    // The three menus: one is open at a time; Escape, a click elsewhere or a choice closes it.
    const menus = [['#tuneBtn', '#tuneMenu'], ['#moreMenuBtn', '#moreMenu'], ['#bellBtn', '#bellMenu']].map(([b, m]) => ({ btn: $(b), box: $(m) }));
    const shut = (focus = false) => { for (const m of menus) { if (focus && !m.box.hidden) m.btn.focus(); m.box.hidden = true; m.btn.setAttribute('aria-expanded', 'false'); } };
    const tunePage = (chat) => { $('#tuneMain').hidden = chat; $('#tuneChat').hidden = !chat; };
    for (const { btn, box } of menus) {
      btn.onclick = (e) => {
        e.stopPropagation();
        const open = box.hidden;
        shut();
        if (!open) return;
        if (box.id === 'tuneMenu') tunePage(false);
        if (box.id === 'bellMenu') drawBell();
        // Bit belongs to the project: on the home screen, where a chat has no options yet, it stands under Tools.
        if (box.id !== 'bellMenu') { const bit = $('#bitTopBtn'); if (body.classList.contains('is-home') || page) $('#fold-tools').append(bit); else $('#chatShareBtn').after(bit); }
        box.hidden = false; btn.setAttribute('aria-expanded', 'true');
        box.style.right = `${Math.max(8, window.innerWidth - btn.getBoundingClientRect().right)}px`;
      };
      box.addEventListener('click', (e) => {
        const b = /** @type {Element} */ (e.target).closest('button');
        if (b && !b.matches('.tb-fold, #chatOptionsBtn, #chatOptionsBack')) shut(); // the button itself has run by now
      });
      box.addEventListener('keydown', (e) => {
        if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
        const all = $$('button', box).filter((b) => b.offsetParent && !b.disabled), i = all.indexOf(document.activeElement);
        e.preventDefault(); all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
      });
    }
    document.addEventListener('mousedown', (e) => {
      const at = /** @type {Element} */ (e.target);
      if (!at.closest('.tb-more-menu, #tuneBtn, #moreMenuBtn, #bellBtn')) shut();
      if (window.innerWidth < LIVE_FROM && liveOpen() && !at.closest('#livePanel, .titlebar, .overlay')) { overLive = false; sync(); }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && menus.some((m) => !m.box.hidden)) { e.stopPropagation(); shut(true); }
    }, true);
    // Escape leaves a page, as it closes everything else that lies over the chat; an open dialog is closed first.
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && page && !e.defaultPrevented && !$('.overlay, .palette, .settings-page, .bit-page, .ctx-menu')) { e.preventDefault(); showCurrent(); }
    });
    for (const f of $$('.tb-fold')) f.onclick = () => {
      const open = f.getAttribute('aria-expanded') !== 'true';
      for (const x of $$('.tb-fold')) { const on = open && x === f; x.setAttribute('aria-expanded', String(on)); $(`#fold-${x.dataset.fold}`).hidden = !on; }
    };
    $('#chatOptionsBtn').onclick = () => {
      const pin = $('#chatPinBtn .tb-menu-lbl'); pin.dataset.en = currentView()?.data.pinned ? 'Unpin' : 'Pin'; pin.textContent = window.uiText(pin.dataset.en);
      for (const b of $$('#tuneChat [id^="chat"]:not(#chatOptionsBack)')) b.disabled = !currentView();
      tunePage(true); $('#chatOptionsBack').focus();
    };
    $('#chatOptionsBack').onclick = () => { tunePage(false); $('#chatOptionsBtn').focus(); };

    const on = (id, run) => { $(id).onclick = run; };
    /** A command of the menu: the side panel that lies over the page makes room for what it opens. */
    const go = (id, run) => on(id, () => { Panels.closeSide(); run(); });
    on('#livePanelBtn', () => setLive(!liveOpen()));
    on('#liveHideBtn', () => setLive(false));
    // The row of this chat has these actions already.
    const rowAct = (n) => $$(`#sessionList .row.session[data-id="${CSS.escape(S.current || '')}"] .acts button`)[n]?.click();
    on('#chatPinBtn', () => rowAct(0)); on('#chatRenameBtn', () => rowAct(1)); on('#chatDeleteBtn', () => rowAct(2));
    const split = () => (S.split ? setSplit(null) : openSplitPicker());
    on('#chatSplitBtn', split); go('#sideSplitBtn', split);
    on('#chatCompactBtn', () => compactNow()); on('#chatExportBtn', () => exportSession('md')); on('#chatShareBtn', () => exportSession('json'));
    on('#bitTopBtn', () => Panels.activateOrCheckBit());
    go('#menuFindBtn', () => Panels.openPalette()); go('#menuNewBtn', () => newSession());
    go('#menuProjectsBtn', () => openPage('projects')); go('#newWorktreeBtn', () => newWorktreeSession()); go('#sideImportBtn', () => importSession());
    go('#sideBrowserBtn', () => Panels.switchTab('browser')); go('#sideTerminalBtn', () => Panels.switchTab('terminal')); go('#stageMapBtn', () => Panels.switchTab('map'));
    go('#sidePluginsBtn', () => openPage('plugins'));
    go('#sideActivityBtn', () => openPage('activity', 'results')); go('#sideAutomationsBtn', () => openPage('activity', 'scheduled'));
    go('#sideDreamBtn', () => openPage('activity', 'brief')); go('#sideLessonsBtn', () => openPage('activity', 'lessons'));
    on('#menuThemeBtn', () => toggleTheme()); go('#menuShortcutsBtn', () => Panels.openSettings('shortcuts'));
    on('#sideHideBtn', () => { if (body.classList.contains('side-rail')) { railOff = true; sync(); } else Panels.toggleSide(); });
    // In a chat already: shows the list of chats, and puts it away when it is the one that is open.
    on('#navChats', () => {
      if (page) { toChat(); return; }
      if (body.classList.contains('menu-open') && $('#sideTitle').dataset.en === 'Chats') Panels.toggleSide(); else Panels.showSide('sessions');
    });
    on('#navProjects', () => openPage('projects'));

    // The live panel: drag its edge, or the arrow keys; a double click gives the first width back.
    const grip = $('#liveResize'), panel = $('#livePanel');
    // As wide as the user wants it, while the chat keeps its room (shell.css).
    const width = (w, keep) => { const px = Math.round(Math.max(240, Math.min(window.innerWidth * 0.65, w))); $('#body').style.setProperty('--live-w', `${px}px`); grip.setAttribute('aria-valuenow', String(px)); if (keep) store.set('drops.live.w', String(px)); };
    const saved = Number(store.get('drops.live.w')); if (saved) width(saved, false);
    let drag = null;
    const drop = () => { if (!drag) return; drag = null; body.classList.remove('is-resizing-col'); width(panel.offsetWidth, true); };
    grip.addEventListener('pointerdown', (e) => { if (e.button) return; drag = { x: e.clientX, w: panel.offsetWidth }; grip.setPointerCapture(e.pointerId); body.classList.add('is-resizing-col'); e.preventDefault(); });
    grip.addEventListener('pointermove', (e) => { if (drag) width(drag.w + drag.x - e.clientX, false); });
    grip.addEventListener('lostpointercapture', drop);
    grip.addEventListener('dblclick', () => { $('#body').style.removeProperty('--live-w'); store.del('drops.live.w'); });
    grip.addEventListener('keydown', (e) => { const d = { ArrowLeft: 16, ArrowRight: -16 }[e.key]; if (d) { e.preventDefault(); width(panel.offsetWidth + d, true); } });

    window.addEventListener('resize', place);
    new MutationObserver(() => sync()).observe(body, { attributes: true, attributeFilter: ['class', 'data-side'] });
    setInterval(() => { if (page === 'activity' && activityTab === 'running' && !document.hidden) drawActivity(); }, 4000);
    body.dataset.side = 'sessions';
    sync();
  }

  return { init, place, docked, keepSide, sync, refresh, picture, forget, openPage, leavePage };
})();
