// ---------- live browser pane (live CDP stream & stage) ----------
'use strict';
function ensureBrowserStageOpen(v, opts = {}) {
  if (opts.previewPopup && !v?._userHidPreviewStage) {
    if (document.body.classList.contains('stage-hidden')) {
      window.setStageHidden?.(false, false);
      S.stageAuto = true;
    }
    if ($('#browserBody')?.hidden) Panels.switchTab('browser', { auto: true });
    if (v) v._autoOpenedBrowser = true;
    return;
  }
  if (S.lens === 'mission' || S.lens === 'focus' || S.userClosedInsp || S.userInspLock || v?._autoOpenedBrowser) {
    const bd = $('#browserBadge');
    if (bd && $('#browserBody')?.hidden) bd.hidden = false;
    return;
  }
  if (v) v._autoOpenedBrowser = true;
  const b = $('#body');
  if (b?.classList.contains('no-insp') || (window.innerWidth <= 1280 && !b?.classList.contains('force-insp'))) {
    if (typeof toggleInspector === 'function') toggleInspector();
  }
  if ($('#browserBody')?.hidden) Panels.switchTab('browser', { auto: true });
}

const BROWSER_ACTION_LABELS = {
  open: 'Opening page',
  click: 'Testing a page interaction',
  fill: 'Testing a form',
  type: 'Testing text input',
  press: 'Testing keyboard input',
  screenshot: 'Capturing preview',
};

function renderPreviewStatus(v, stage = S.activeStageTab || 'browser') {
  const footer = $('#stagePreviewFooter');
  footer.hidden = stage !== 'browser';
  if (footer.hidden) return;
  const status = $('#stagePreviewStatus');
  const preview = v?.previewStatus?.state;
  const frame = v?.browserFrame || (!v ? $('#browserBody')?._bp?.frame : null);
  const action = v?.browserAction;
  const waiting = !!v?.waiting?.size;
  const running = !!v?.busy && !waiting;
  let tone = 'idle';
  let label = 'No page open';
  if (waiting && action?.state === 'running') {
    label = 'Browser action needs approval';
  } else if (action?.state === 'running' && running) {
    tone = 'working';
    label = action.label;
  } else if (preview === 'unreachable' || frame?.errorPage) {
    tone = 'error';
    label = 'Page could not be loaded';
  } else if (['building', 'writing', 'updating'].includes(preview)) {
    tone = 'working';
    label = 'Updating preview';
  } else if (action?.state === 'failed' || action?.state === 'blocked') {
    tone = 'error';
    label = action.state === 'blocked' ? 'Browser action blocked' : 'Browser action failed';
  } else if (action?.state === 'stopped' || action?.state === 'incomplete') {
    label = action.state === 'stopped' ? 'Browser action stopped' : 'Browser action did not finish';
  } else if (action?.state === 'completed') {
    tone = 'ready';
    label = 'Browser action completed';
  } else if (frame?.data && frame.url !== 'about:blank') {
    tone = 'ready';
    label = 'Preview ready';
  }
  status.dataset.tone = tone;
  if (status.textContent !== label) status.textContent = label;
  $('#stagePreviewStop').hidden = !running;
}

function recordBrowserActivity(v, entry) {
  (v.browserSteps ||= []).push(entry);
  if (v.browserSteps.length > 30) v.browserSteps.shift();
}

function beginBrowserAction(v, ev) {
  const action = ev.input?.action;
  v.browserAction = {
    id: ev.id,
    label: BROWSER_ACTION_LABELS[action] || 'Checking the page',
    step: ev.summary || action || 'Browser action',
    url: ev.input?.url || v.browserFrame?.url,
    state: 'running',
  };
  recordBrowserActivity(v, v.browserAction);
}

function renderBrowserActivity(v) {
  const activity = $('#stageActivity');
  if (!activity.open || activity.closest('[hidden]')) return;
  const list = $('#stageActivityList');
  const entries = (v?.browserSteps || []).slice(-10).reverse();
  const rows = entries.map((entry) => {
    const row = h('div', 'stage-activity-row');
    row.appendChild(h('span', 'stage-activity-detail', entry.step || 'Preview updated'));
    if (entry.state) {
      const state = h('span', 'stage-activity-result', entry.state);
      state.dataset.state = entry.state;
      row.appendChild(state);
    }
    if (entry.url) {
      let location = entry.url;
      try { location = new URL(entry.url).pathname; } catch { /* retain non-URL labels */ }
      row.appendChild(h('span', 'stage-activity-path', location));
    }
    return row;
  });
  list.replaceChildren(...(rows.length ? rows : [h('p', 'stage-activity-empty', 'No browser activity yet.')]));
}

function updatePreviewLaunchAction(v) {
  const box = $('#browserBody');
  const state = box?._bp;
  const action = box?.querySelector('.bp-launch');
  if (!state || !action || box.hidden) return;
  const procs = [...(v?.procs?.values() || [])].reverse();
  const reportedUrl = procs.filter((p) => p.running).map((p) => p.out.slice(-8000)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .match(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(?=\/|\s|$)/i)?.[0]).find(Boolean);
  const command = state.key === S.project ? state.startCommand : '';
  action.hidden = !reportedUrl && !command;
  if (action.hidden) return;
  $('.bp-launch-btn', action).textContent = reportedUrl ? 'Open preview' : 'Start preview…';
  $('.bp-launch-target', action).textContent = reportedUrl || command;
  state.openUrl = reportedUrl || '';
}

function updateBrowserFrameUi(f, v) {
  const box = $('#browserBody');
  const shell = box?.querySelector('.bp-shell');
  if (!shell) return;
  const img = $('.bp-shot', shell);
  const prevImg = $('.bp-shot-prev', shell);
  const empty = $('.bp-empty', shell);
  const buildBox = $('.bp-building', shell);
  const pagesBar = $('.bp-pages', shell);
  const addr = $('.bp-addr', shell);
  let currentUrl = f?.url && !/^(chrome-error:|about:blank)/i.test(f.url) ? f.url : '';
  const st = v?.previewStatus;
  const isErr = !!(f?.errorPage || /^chrome-error:|^about:blank$/i.test(f?.url || ''));
  if (pagesBar) {
    const pages = v?.previewPages || [];
    const pageKey = JSON.stringify(pages.map(({ label, rel, url }) => [label, rel, url]));
    if (pageKey !== pagesBar.dataset.pages) {
      pagesBar.dataset.pages = pageKey;
      pagesBar.replaceChildren(...pages.map((p) => {
        const b = h('button', 'bp-page-tab');
        b.type = 'button';
        b.textContent = p.label;
        b.title = p.rel;
        b.dataset.url = p.url;
        b.dataset.file = p.rel;
        b.onclick = async () => {
          const view = currentView();
          const key = box._bp.key;
          if (view) view._animateNextFrame = true;
          try {
            const next = await api.browserInteract?.(key, 'open', { url: p.url });
            if (next && view && view === currentView() && key === box._bp.key) {
              view.browserFrame = { ...next, step: `Preview ${p.label}`, livePreview: true, file: p.rel };
              view.previewStatus = { state: 'live', file: p.rel, url: p.url, activeHtml: p.rel, at: Date.now() };
              view._animateNextFrame = true;
              updateBrowserFrameUi(view.browserFrame, view);
            }
          } catch (e) { toast(e.message || 'Preview error'); }
        };
        return b;
      }));
    }
    pagesBar.hidden = !pages.length;
    for (const button of pagesBar.querySelectorAll('button')) {
      const active = currentUrl ? currentUrl === button.dataset.url : st?.activeHtml === button.dataset.file;
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  if (f?.data && !isErr) {
    empty.hidden = true;
    if (buildBox) buildBox.hidden = true;
    const nextSrc = `data:image/jpeg;base64,${f.data}`;
    if (v?._animateNextFrame) {
      v._animateNextFrame = false;
      if (prevImg && !img.hidden && img.src && img.src.startsWith('data:image/') && img.src !== nextSrc) {
        prevImg.src = img.src;
        prevImg.hidden = false;
        clearTimeout(box._prevTimer);
        box._prevTimer = setTimeout(() => { prevImg.hidden = true; }, 420);
      }
      img.hidden = false;
      img.src = nextSrc;
      img.classList.remove('reveal');
      void img.offsetWidth;
      img.classList.add('reveal');
    } else {
      img.hidden = false;
      if (img.src !== nextSrc) img.src = nextSrc;
    }
    img.alt = f.title || 'Browser page';
    currentUrl = f.url || '';
  } else {
    img.hidden = true;
    if (prevImg) prevImg.hidden = true;
    if ((f?.errorPage || ['writing', 'building', 'updating', 'unreachable'].includes(st?.state)) && buildBox) {
      empty.hidden = true;
      buildBox.hidden = false;
      const failed = f?.errorPage || st?.state === 'unreachable';
      currentUrl ||= st?.url && !/^chrome-error:/i.test(st.url) ? st.url : '';
      buildBox.dataset.tone = failed ? 'error' : 'working';
      $('.bp-build-title', buildBox).textContent = failed ? 'Page could not be loaded' : 'Updating preview';
      $('.bp-build-sub', buildBox).textContent = failed
        ? 'Check that the URL is correct and the server is running.'
        : (st?.file ? `Building ${st.file}…` : 'Waiting for the first frame…');
    } else {
      if (buildBox) buildBox.hidden = true;
      empty.hidden = false;
    }
  }
  if (document.activeElement !== addr) addr.value = currentUrl;
  const isPopup = !!f?.isPopup;
  const popupBadge = $('.bp-popup-badge', shell);
  const popupClose = $('.bp-popup-close', shell);
  if (popupBadge) popupBadge.hidden = !isPopup;
  if (popupClose) popupClose.hidden = !isPopup;
  $('.bp-ext-btn', shell).disabled = !/^https?:\/\//i.test(currentUrl);
  addr.dataset.currentUrl = currentUrl;
  if (!empty.hidden) updatePreviewLaunchAction(v);
  renderPreviewStatus(v);
}

// ---------- stay signed in: the user picks the sites, one by one ----------
function closeLogins(shell) {
  const card = $('.bp-logins', shell);
  if (!card || card.hidden) return;
  card.hidden = true;
  $('.bp-login-btn', shell).setAttribute('aria-expanded', 'false');
  document.removeEventListener('mousedown', card._away, true);
  document.removeEventListener('keydown', card._esc, true);
}

async function toggleLogins(shell, box) {
  const card = $('.bp-logins', shell), btn = $('.bp-login-btn', shell);
  if (!card.hidden) return closeLogins(shell);
  const key = box._bp.key;
  let info;
  try { info = await api.browserLogins(key); } catch (e) { toast(e.message || 'Could not read the saved sign-ins.'); return; }
  if (key !== box._bp.key) return;
  fillLogins(card, key, info);
  card.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  card._away = (e) => { if (!card.contains(e.target) && !btn.contains(e.target)) closeLogins(shell); };
  document.addEventListener('mousedown', card._away, true);
  // On the document: after a change the focused button may be gone, and Escape must still close the card.
  card._esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeLogins(shell); btn.focus(); } };
  document.addEventListener('keydown', card._esc, true);
  card.querySelector('button')?.focus();
}

function fillLogins(card, key, info) {
  const change = async (site, on, button) => {
    button.disabled = true;
    try {
      const next = await api.browserRememberLogin(key, site, on);
      fillLogins(card, key, { ...next, site: next.site || info.site });
      card.querySelector('button')?.focus();
    } catch (e) { button.disabled = false; toast(e.message || 'Could not change this sign-in.'); }
  };
  const rows = [h('div', 'bp-logins-t', 'Stay signed in')];
  if (info.site) {
    const on = info.sites.includes(info.site);
    const row = h('div', 'bp-login-row');
    const name = h('span', 'bp-login-site', info.site);
    const sw = h('button', on ? 'toggle on' : 'toggle');
    sw.type = 'button';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(on));
    sw.setAttribute('aria-label', `Stay signed in to ${info.site}`);
    sw.onclick = () => change(info.site, !on, sw);
    row.append(name, sw);
    rows.push(row);
  } else rows.push(h('p', 'bp-logins-note', 'Open a website and sign in. Then switch it on here.'));
  const others = info.sites.filter((s) => s !== info.site);
  if (others.length) {
    rows.push(h('div', 'bp-logins-sub', 'Also remembered'));
    for (const site of others) {
      const row = h('div', 'bp-login-row');
      const forget = h('button', 'btn sm', 'Forget');
      forget.type = 'button';
      forget.setAttribute('aria-label', `Forget ${site}`);
      forget.onclick = () => change(site, false, forget);
      row.append(h('span', 'bp-login-site', site), forget);
      rows.push(row);
    }
  }
  rows.push(h('p', 'bp-logins-note', 'Kept encrypted on this computer, for this project only. DROPs can use these sites as you while it works here.'));
  card.replaceChildren(...rows);
}

function renderBrowserPane(v, fresh) {
  const box = $('#browserBody');
  if (!box) return;
  const badge = $('#browserBadge');
  if (badge) badge.hidden = !(fresh && !$('#browserBody').offsetParent);
  const key = v?.data?.projectDir || S.project || 'default';

  let shell = box.querySelector('.bp-shell');
  if (!shell) {
    box.innerHTML = '';
    shell = h('div', 'bp-shell');
    shell.innerHTML = `
      <div class="bp-toolbar">
        <form class="bp-nav" aria-label="Preview navigation">
          <div class="bp-nav-group">
            <button type="button" class="ui-icon-btn bp-btn" data-act="back" title="Back" aria-label="Back">${icon('arrowLeft', 'xs')}</button>
            <button type="button" class="ui-icon-btn bp-btn" data-act="forward" title="Forward" aria-label="Forward">${icon('arrowRight', 'xs')}</button>
            <button type="button" class="ui-icon-btn bp-btn" data-act="reload" title="Reload preview" aria-label="Reload preview">${icon('refresh', 'xs')}</button>
          </div>
          <div class="bp-address">
            ${icon('globe', 'xs')}
            <input class="bp-addr mono" type="text" aria-label="Preview URL" placeholder="Enter a preview URL" spellcheck="false" />
            <button class="ui-icon-btn bp-open-btn" type="submit" title="Open URL" aria-label="Open URL">${icon('arrowRight', 'xs')}</button>
          </div>
          <span class="bp-popup-badge" hidden>Pop-up</span>
          <button type="button" class="ui-icon-btn bp-popup-close" title="Close pop-up" aria-label="Close pop-up" hidden>${icon('x', 'xs')}</button>
          <button type="button" class="ui-icon-btn bp-btn bp-stop" data-act="stop" title="Stop loading" aria-label="Stop loading" hidden>${icon('square', 'xs')}</button>
          <button type="button" class="ui-icon-btn bp-login-btn" title="Stay signed in" aria-label="Stay signed in" aria-haspopup="dialog" aria-expanded="false">${icon('key', 'xs')}</button>
          <button type="button" class="ui-icon-btn bp-ext-btn" title="Open in system browser" aria-label="Open in system browser">${icon('external', 'xs')}</button>
        </form>
        <div class="bp-pages" role="group" aria-label="Project pages" hidden></div>
        <div class="bp-logins" role="dialog" aria-label="Stay signed in" hidden></div>
      </div>
      <div class="bp-stage">
        <div class="bp-empty">
          <div class="bp-empty-ic">${icon('globe', 'md')}</div>
          <h2 class="bp-empty-t">Preview</h2>
          <p>Enter a URL above or start your app to preview it here.</p>
          <div class="bp-launch" hidden>
            <button type="button" class="btn sm primary bp-launch-btn"></button>
            <span class="mono bp-launch-target"></span>
          </div>
        </div>
        <div class="bp-building" role="status" hidden>
          <div class="bp-build-badge">
            <i class="bp-build-dot"></i>
            <div class="bp-build-txt"><b class="bp-build-title"></b><span class="bp-build-sub mono"></span></div>
          </div>
        </div>
        <img class="bp-shot-prev" aria-hidden="true" hidden />
        <img class="bp-shot interactive" draggable="false" tabindex="0" title="Live browser — click, drag, scroll or type directly" hidden />
        <div class="bp-agent-cursor" aria-hidden="true" hidden>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 3l14 9-6.2 1.4L10 19.5z" fill="#6ea8fe" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/></svg>
        </div>
      </div>
    `;
    box.appendChild(shell);

    const nav = $('.bp-nav', shell);
    const stopBtn = $('.bp-stop', nav);
    const addr = $('.bp-addr', nav);
    const img = $('.bp-shot', shell);
    const stage = $('.bp-stage', shell);
    box._bp = { key };

    let navigation = 0;
    const runNav = async (action, payload = {}) => {
      const key = box._bp.key;
      const view = currentView();
      const showBusy = ['open', 'back', 'forward', 'reload'].includes(action);
      const ticket = showBusy ? ++navigation : navigation;
      if (showBusy) stopBtn.hidden = false;
      try {
        const next = await api.browserInteract?.(key, action, payload);
        if (next && key === box._bp.key && view === currentView() && ticket === navigation) {
          const frame = { ...next, step: action };
          if (view) view.browserFrame = frame;
          else box._bp.frame = frame;
          updateBrowserFrameUi(frame, view);
        }
      } catch (e) { toast(e.message || 'Browser error'); } finally {
        if (showBusy && ticket === navigation) stopBtn.hidden = true;
      }
    };

    nav.onsubmit = (event) => {
      event.preventDefault();
      const url = addr.value.trim();
      if (url) runNav('open', { url });
      else addr.focus();
    };
    nav.querySelectorAll('.bp-btn').forEach((b) => (b.onclick = () => runNav(b.dataset.act)));
    $('.bp-popup-close', shell).onclick = () => runNav('closePopup');
    $('.bp-launch-btn', shell).onclick = () => {
      const { openUrl, startCommand, key } = box._bp;
      if (openUrl) runNav('open', { url: openUrl });
      else if (startCommand && key === S.project) {
        Panels.switchTab('terminal');
        const input = $('#termBody .term-in');
        if (input && !input.value.trim()) input.value = startCommand;
        input?.focus();
      }
    };
    shell.querySelectorAll('.bp-q').forEach((b) => (b.onclick = () => { addr.value = b.dataset.url; runNav('open', { url: b.dataset.url }); }));
    $('.bp-ext-btn', shell).onclick = () => {
      const url = addr.dataset.currentUrl;
      if (/^https?:\/\//i.test(url || '')) window.open(url, '_blank');
    };

    $('.bp-login-btn', shell).onclick = () => toggleLogins(shell, box);

    let downPt = null, moveAt = 0;
    img.onmousedown = (e) => {
      img.focus();
      const r = img.getBoundingClientRect();
      if (r.width && r.height) downPt = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, cx: e.clientX, cy: e.clientY };
    };
    img.onmouseup = (e) => {
      const r = img.getBoundingClientRect();
      if (!downPt || !r.width || !r.height) return;
      const x2 = (e.clientX - r.left) / r.width, y2 = (e.clientY - r.top) / r.height;
      const dist = Math.hypot(e.clientX - downPt.cx, e.clientY - downPt.cy);
      const p = downPt; downPt = null;
      if (dist > 6) runNav('drag', { x1: p.x, y1: p.y, x2, y2 });
      else runNav('clickAt', { xRatio: x2, yRatio: y2 });
    };
    img.onmousemove = (e) => {
      if (downPt) return;
      const now = Date.now();
      if (now - moveAt < 180) return;
      moveAt = now;
      const r = img.getBoundingClientRect();
      if (r.width && r.height) api.browserInteract?.(box._bp.key, 'move', { xRatio: (e.clientX - r.left) / r.width, yRatio: (e.clientY - r.top) / r.height }).catch(() => { });
    };
    let wheelTimer = null, wheelDelta = 0;
    img.onwheel = (e) => {
      e.preventDefault();
      wheelDelta += e.deltaY;
      if (wheelTimer) return;
      wheelTimer = setTimeout(() => {
        const d = wheelDelta; wheelDelta = 0; wheelTimer = null;
        runNav('scroll', { deltaY: d });
      }, 90);
    };
    img.onkeydown = (e) => {
      if (['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault(); runNav('type', { key: e.key });
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault(); runNav('type', { text: e.key });
      }
    };

    if (typeof ResizeObserver !== 'undefined') {
      let rTimer = null;
      new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (!rect || rect.width < 220 || rect.height < 200 || box.hidden) return;
        clearTimeout(rTimer);
        rTimer = setTimeout(() => {
          const w = Math.max(640, Math.round(rect.width * 1.15));
          const h = Math.max(480, Math.round(rect.height * 1.15));
          api.browserStream?.(box._bp.key, 'resize', { width: w, height: h }).then((r) => {
            const cv = currentView();
            if (r?.frame && cv && !box.hidden) { cv.browserFrame = { ...r.frame, step: cv.browserFrame?.step || 'live' }; updateBrowserFrameUi(cv.browserFrame, cv); }
          }).catch(() => { });
        }, 220);
      }).observe(stage);
    }
  }
  if (box._bp.key !== key) { box._bp = { key }; closeLogins(shell); }
  const state = box._bp;
  if (!box.hidden && key === S.project && !state.readingPackage) {
    state.readingPackage = true;
    api.readFile(key, 'package.json').then((file) => {
      const pkg = JSON.parse(file?.content || '{}');
      const manager = String(pkg.packageManager || 'npm').split('@')[0];
      const script = ['dev', 'start'].find((name) => typeof pkg.scripts?.[name] === 'string' && pkg.scripts[name].trim());
      state.startCommand = script && ['npm', 'pnpm', 'yarn', 'bun'].includes(manager) ? `${manager} run ${script}` : '';
    }).catch(() => { state.startCommand = ''; }).finally(() => {
      state.readingPackage = false;
      if (box._bp === state) updatePreviewLaunchAction(currentView());
    });
  }
  updateBrowserFrameUi(v?.browserFrame || (!v ? box._bp.frame : null), v);
  renderBrowserActivity(v);
}

let browserCursorHideTimer = null;
function onBrowserStream(ev) {
  if (!ev) return;
  const v = currentView();
  const activeKey = v?.data?.projectDir || S.project || 'default';
  if (ev.key && ev.key !== activeKey) return;
  if (ev.type === 'frame') {
    const box = $('#browserBody');
    const frame = { url: ev.url, title: ev.title, data: ev.data, step: v?.browserFrame?.step || 'live' };
    if (v) v.browserFrame = frame;
    else if (box?._bp?.key === activeKey) box._bp.frame = frame;
    if (box && !box.hidden) updateBrowserFrameUi(frame, v);
  } else if (ev.type === 'cursor') {
    const curEl = $('#browserBody .bp-agent-cursor');
    if (!curEl) return;
    if (!ev.active) {
      clearTimeout(browserCursorHideTimer);
      browserCursorHideTimer = setTimeout(() => { curEl.hidden = true; }, 850);
      return;
    }
    clearTimeout(browserCursorHideTimer);
    curEl.hidden = false;
    curEl.style.left = `${Math.max(2, Math.min(98, (ev.xRatio || 0.5) * 100))}%`;
    curEl.style.top = `${Math.max(2, Math.min(98, (ev.yRatio || 0.5) * 100))}%`;
  }
}
