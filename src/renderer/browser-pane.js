// ---------- live browser pane (live CDP stream & stage) ----------
function ensureBrowserStageOpen(v) {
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
  } else if (preview === 'unreachable' || v?.browserFrame?.errorPage) {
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
  } else if (v?.browserFrame?.data && v.browserFrame.url !== 'about:blank') {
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

function updateBrowserFrameUi(f, v) {
  const box = $('#browserBody');
  const shell = box?.querySelector('.bp-shell');
  if (!shell) return;
  const img = $('.bp-shot', shell);
  const prevImg = $('.bp-shot-prev', shell);
  const empty = $('.bp-empty', shell);
  const buildBox = $('.bp-building', shell);
  const sweep = $('.bp-sweep', shell);
  const pagesBar = $('.bp-pages', shell);
  const addr = $('.bp-addr', shell);
  const urlLbl = $('.bp-url', shell);
  const tabTitle = $('.bp-tab-title', shell);

  const st = v?.previewStatus;
  const isErr = !!(f?.errorPage || /^chrome-error:|^about:blank$/i.test(f?.url || ''));
  if (sweep) sweep.hidden = !['writing', 'building', 'updating'].includes(st?.state);

  if (pagesBar) {
    const pages = v?.previewPages || [];
    if (pages.length) {
      pagesBar.hidden = false;
      pagesBar.innerHTML = '';
      for (const p of pages) {
        const b = h('button', 'bp-page-tab');
        b.type = 'button';
        b.textContent = p.label;
        b.title = p.rel;
        if (f?.url === p.url || st?.url === p.url || st?.activeHtml === p.rel) b.classList.add('on');
        b.onclick = async () => {
          if (v) v._animateNextFrame = true;
          try {
            const next = await api.browserInteract?.(box._bp.key, 'open', { url: p.url });
            const cv = currentView();
            if (next && cv) {
              cv.browserFrame = { ...next, step: `Preview ${p.label}`, livePreview: true, file: p.rel };
              cv.previewStatus = { state: 'live', file: p.rel, url: p.url, activeHtml: p.rel, at: Date.now() };
              cv._animateNextFrame = true;
              updateBrowserFrameUi(cv.browserFrame, cv);
            }
          } catch (e) { toast(e.message || 'Preview error'); }
        };
        pagesBar.appendChild(b);
      }
    } else {
      pagesBar.hidden = true;
      pagesBar.innerHTML = '';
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
    if (document.activeElement !== addr) addr.value = f.url || '';
    urlLbl.textContent = f.url || '';
    tabTitle.textContent = (f.title || '').trim() || (() => { try { return new URL(f.url).hostname; } catch { return 'Browser'; } })();
  } else {
    img.hidden = true;
    if (prevImg) prevImg.hidden = true;
    if (st && ['writing', 'building', 'updating', 'unreachable'].includes(st.state) && buildBox) {
      empty.hidden = true;
      buildBox.hidden = false;
      $('.bp-build-title', buildBox).textContent = st.state === 'unreachable' ? 'Page could not be loaded' : 'Rendering live UI preview';
      $('.bp-build-sub', buildBox).textContent = st.state === 'unreachable'
        ? (st.url && !/^chrome-error:/i.test(st.url) ? st.url : 'Waiting for local live UI preview…')
        : (st.file ? `Building ${st.file}…` : 'Preparing live preview…');
      if (document.activeElement !== addr) addr.value = st.url && !/^chrome-error:/i.test(st.url) ? st.url : '';
      urlLbl.textContent = st.url && !/^chrome-error:/i.test(st.url) ? st.url : '';
      tabTitle.textContent = st.state === 'unreachable' ? 'Preview' : 'Live Preview';
    } else {
      if (buildBox) buildBox.hidden = true;
      empty.hidden = false;
      if (document.activeElement !== addr) addr.value = '';
      urlLbl.textContent = '';
      tabTitle.textContent = 'Live Browser';
    }
  }
  const stageAddr = $('.stage-url-input');
  if (stageAddr && document.activeElement !== stageAddr) stageAddr.value = urlLbl.textContent;
  renderPreviewStatus(v);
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
      <div class="bp-chrome">
        <div class="bp-tab-row">
          <div class="bp-tab" title="Live headless Chromium stream">
            <i class="bp-live-dot"></i>
            <span class="bp-tab-title">Live Browser</span>
          </div>
          <span class="bp-url mono"></span>
          <div class="bp-tab-acts">
            <button type="button" class="icon-btn bp-ext-btn" title="Open in system browser">${icon('external', 'xs')}</button>
            <button type="button" class="icon-btn bp-wide-btn" title="Expand browser stage">${icon('maximize', 'xs')}</button>
          </div>
        </div>
        <div class="bp-nav">
          <button type="button" class="icon-btn bp-btn" data-act="back" title="Back">←</button>
          <button type="button" class="icon-btn bp-btn" data-act="forward" title="Forward">→</button>
          <button type="button" class="icon-btn bp-btn" data-act="reload" title="Reload">↻</button>
          <button type="button" class="icon-btn bp-btn bp-stop" data-act="stop" title="Stop loading" hidden>✕</button>
          <input class="input sm bp-addr mono" type="text" placeholder="Enter URL (e.g. http://localhost:3000)" />
        </div>
        <div class="bp-pages" hidden></div>
      </div>
      <div class="bp-stage">
        <div class="bp-sweep" hidden></div>
        <div class="bp-empty">
          ${icon('globe', 'sm')}
          <div class="bp-empty-t">Live browser</div>
          <p class="muted">Enter a URL above or ask DROPs to open your app.</p>
          <div class="bp-quick-urls">
            <button type="button" class="ui-text-btn t-mono bp-q" data-url="http://localhost:3000">localhost:3000</button>
            <button type="button" class="ui-text-btn t-mono bp-q" data-url="http://localhost:5173">localhost:5173</button>
            <button type="button" class="ui-text-btn t-mono bp-q" data-url="http://localhost:8080">localhost:8080</button>
          </div>
        </div>
        <div class="bp-building" hidden>
          <div class="bp-skel">
            <div class="bp-sk-bar"></div>
            <div class="bp-sk-hero"></div>
            <div class="bp-sk-cols"><span></span><span></span></div>
          </div>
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

    const runNav = async (action, payload = {}) => {
      const showBusy = action !== 'move';
      if (showBusy) { nav.classList.add('loading'); if (stopBtn) stopBtn.hidden = false; }
      try {
        const next = await api.browserInteract?.(box._bp.key, action, payload);
        const cv = currentView();
        if (next && cv) {
          cv.browserFrame = { ...next, step: action };
          updateBrowserFrameUi(cv.browserFrame, cv);
        }
      } catch (e) { toast(e.message || 'Browser error'); } finally {
        if (showBusy) { nav.classList.remove('loading'); if (stopBtn) stopBtn.hidden = true; }
      }
    };

    addr.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); runNav('open', { url: addr.value }); } };
    nav.querySelectorAll('.bp-btn').forEach((b) => (b.onclick = () => runNav(b.dataset.act)));
    shell.querySelectorAll('.bp-q').forEach((b) => (b.onclick = () => { addr.value = b.dataset.url; runNav('open', { url: b.dataset.url }); }));
    const wideBtn = $('.bp-wide-btn', shell);
    wideBtn.onclick = () => {
      const b = $('#body');
      if (!b) return;
      b.style.removeProperty('--insp-custom-w');
      const wide = b.classList.toggle('browser-wide');
      b.classList.add('browser-stage');
      if (wide) b.classList.remove('force-side');
      wideBtn.classList.toggle('on', wide);
      wideBtn.innerHTML = icon(wide ? 'minimize' : 'maximize', 'xs');
      wideBtn.title = wide ? 'Restore browser width' : 'Expand browser stage';
      wideBtn.setAttribute('aria-label', wideBtn.title);
    };
    $('.bp-ext-btn', shell).onclick = () => { const u = addr.value.trim(); if (/^https?:\/\//i.test(u)) window.open(u, '_blank'); else toast('Open or enter a URL first'); };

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
  box._bp.key = key;
  updateBrowserFrameUi(v?.browserFrame, v);
  renderBrowserActivity(v);
}

let browserCursorHideTimer = null;
function onBrowserStream(ev) {
  if (!ev) return;
  const v = currentView();
  const activeKey = v?.data?.projectDir || S.project || 'default';
  if (ev.key && ev.key !== activeKey) return;
  if (ev.type === 'frame' && v) {
    v.browserFrame = { url: ev.url, title: ev.title, data: ev.data, step: v.browserFrame?.step || 'live' };
    if ($('#browserBody') && !$('#browserBody').hidden) updateBrowserFrameUi(v.browserFrame, v);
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
