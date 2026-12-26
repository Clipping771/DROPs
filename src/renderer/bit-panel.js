/* DROPs renderer — the Bit button and its window: the project is a drop, what broke is a small drop beside it (bit-water.js draws them). */
'use strict';
const BitPanel = (() => {
  // panels.js loads after this file; these run only once the window is up.
  const loadTree = () => Panels.loadTree();
  const renderStatus = () => Panels.renderStatus();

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
      lbl.textContent = 'Bit Asleep';
      btn.title = 'Bit is asleep — click to open it';
    } else if (needsAttention) {
      lbl.textContent = 'Bit Attention';
      btn.title = 'Open Bit setup to review the monitoring error';
    } else if (st === 'PAUSED') {
      lbl.textContent = 'Bit Paused';
      btn.title = 'Bit Manager paused — click to run health check';
    } else if (st === 'WAITING_APPROVAL') {
      lbl.textContent = waiting > 0 ? `Bit: ${waiting} Waiting` : 'Bit Waiting';
      btn.title = 'Bit waits for your answer — click to open it';
    } else if (monitoring) {
      lbl.textContent = 'Bit Active';
      btn.title = 'Bit is monitoring this project — click to view status';
    } else {
      lbl.textContent = worker === 'checking' ? 'Bit Checking' : 'Bit Ready';
      btn.title = 'Open Bit setup to view or start monitoring';
    }
  }
  /** What the person is told while Bit's window is closed. Only what matters to them, in plain words. */
  function formatBitEventMessage(ev) {
    if (!ev) return '';
    if (ev.kind === 'state' && ev.state === 'WAITING_APPROVAL') return 'Bit has a fix ready. Open Bit to see it.';
    if (ev.kind === 'installed') return 'Bit is watching this project.';
    if (ev.kind === 'uninstalled') return 'Bit was removed from this project.';
    if (ev.kind === 'fix-start') return 'Bit is writing a fix…';
    if (ev.kind === 'fix-applied') return 'The fix is in your project.';
    if (ev.kind === 'fix-failed') return `Bit could not fix this one${ev.error ? `: ${ev.error}` : '.'}`;
    if (ev.kind === 'activity') return { 'maintenance-incident': 'Bit found something broken. Open Bit to see it.', 'config-invalid': 'Bit cannot read bit.config.json.', 'paused-circuit-breaker': 'Bit paused itself after several failed fixes.' }[ev.event] || '';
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
    if (!suppressUiCheckDup && bitControl?.project !== S.project) notifyBit(formatBitEventMessage(ev));
    await refreshBit();
    if (bitControl?.project === S.project) await bitControl.refresh();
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
      else await openBitControlCenter(res.monitoringError || '');
      return;
    }
    bitCheckInFlight = true;
    try {
      await openBitControlCenter();
    } finally {
      bitCheckInFlight = false;
    }
  }
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  /** Everything Bit knows about, as drops: what it is called in plain words and how it stands. */
  function bitThings(data) {
    const things = [], time = (value) => Date.parse(value || '') || 0;
    for (const p of data.proposals || []) {
      if (p.status !== 'pending') continue;
      const ready = Boolean(p.patch && p.usable), at = Boolean(p.fixing), say = window.BitWords.explain(p.finding, p.diffSummary || p.action);
      const incident = (data.seen || []).find((i) => i.finding?.fingerprint === p.findingFingerprint && p.findingFingerprint);
      things.push({
        id: incident ? `i:${incident.id}` : `p:${p.proposalId}`, proposal: p, say, // one problem stays one drop while it is fixed
         title: say.message || 'A problem in the project', seen: incident,
        rank: at ? 2 : ready ? 0 : 1, tone: at ? 2 : ready ? 1 : 3, state: at ? 'work' : ready ? 'ready' : p.patch ? 'old' : p.pendingReason ? 'failed' : 'broken', found: time(p.createdAt),
      });
    }
    const states = { 'awaiting-approval': [3, 3, 'broken'], running: [2, 2, 'work'], interrupted: [1, 3, 'failed'], blocked: [1, 3, 'failed'], verified: [0, 1, 'verified'] };
    for (const i of data.incidents || []) {
      const [rank, tone, state] = i.failedRepair ? states.blocked : states[i.status] || [1, 3, 'failed'], say = window.BitWords.explain(i.finding, 'A problem in the app');
      things.push({ id: `i:${i.id}`, incident: i, say, title: say.message, seen: i, rank, tone, state, found: time(i.firstSeenAt || i.lastSeenAt) });
    }
    return things.sort((a, b) => a.rank - b.rank || b.found - a.found);
  }

  /** A patch as text, with old and new lines in their colours; its technical head stays in the text but out of sight. */
  function patchView(patch) {
    const pre = h('pre', 'bit-code');
    const files = (patch.match(/^\+\+\+ /gm) || []).length, parts = (patch.match(/^@@/gm) || []).length;
    for (const line of patch.split(/(?<=\n)/)) {
      const kind = /^(diff |index |--- |new file|deleted file|similarity|rename |old mode|new mode)/.test(line) || (files < 2 && line.startsWith('+++ ')) || (parts < 2 && line.startsWith('@@')) ? 'head' : /^(\+\+\+ |@@)/.test(line) ? 'mark' : line[0] === '+' ? 'new' : line[0] === '-' ? 'old' : '';
      pre.append(h('span', kind, line));
    }
    return pre;
  }

  async function openBitControlCenter(initialError = '') {
    const project = S.project;
    if (bitControl?.project === project) return;
    bitControl?.close();
    const opener = /** @type {HTMLElement} */ (document.activeElement);
    /** @type {any} */
    let data = null;
    let side = '', picked = '', current = '', done = '', written = '', setupAction = '', setupError = initialError, request = 0, drawn = '', scanning = false, alone = 0, wordTimer = 0, doneTimer = 0;
    const drops = new Map(), patches = new Map(), trouble = new Map();

    const page = h('div', 'bit-page');
    page.tabIndex = -1;
    page.setAttribute('role', 'dialog'); page.setAttribute('aria-modal', 'true'); page.setAttribute('aria-label', 'Bit Manager');
    page.innerHTML = `<div class="bit-stage"><canvas aria-hidden="true"></canvas></div>
      <div class="bit-top"><b>DROPs</b><i>/</i><span>Bit</span><div><button type="button" id="bitPower">${icon('power')}</button><button type="button" id="bitClose" aria-label="Close Bit Manager" title="Close">${icon('x')}</button></div></div>
      <div class="bit-names"></div>
      <div class="bit-say" aria-live="polite"></div>
      <section class="bit-side" aria-live="polite"></section>
      <div class="bit-note" role="status"></div>`;
    const sideEl = $('.bit-side', page), names = $('.bit-names', page), sayEl = $('.bit-say', page), power = $('#bitPower', page);

    const closeModal = () => {
      if (bitControl?.close === closeModal) bitControl = null;
      clearInterval(alone); clearTimeout(noteTimer); clearTimeout(wordTimer); clearTimeout(doneTimer);
      water.stop(); releaseFocus();
      document.removeEventListener('keydown', onEsc, true);
      page.remove();
      opener?.focus();
    };
    const onEsc = (e) => { if (e.key === 'Escape' && !$('.overlay, .palette')) { e.preventDefault(); e.stopPropagation(); if (picked || side) back(); else closeModal(); } };
    let noteTimer;
    const note = (text) => { const el = $('.bit-note', page); el.textContent = text; el.classList.add('on'); clearTimeout(noteTimer); noteTimer = setTimeout(() => el.classList.remove('on'), Math.min(9000, 2200 + text.length * 45)); };
    const asleep = () => data?.status?.state === 'KILLED';
    const button = (label, run, kind = '') => { const b = /** @type {HTMLButtonElement} */ (h('button', kind, label)); b.type = 'button'; b.onclick = run; return b; };

    /* ---- the drops ---- */
    function float() {
      const list = [];
      for (const t of data.things) {
        let d = drops.get(t.id);
        if (!d) {
          const el = button('', () => choose(t.id));
          names.append(el);
          drops.set(t.id, d = { id: t.id, el, want: false, held: false });
        }
        if (d.text !== t.say.name) { d.text = t.say.name; d.el.replaceChildren(h('span', '', t.say.name)); d.el.title = t.title; }
        d.el.style.color = t === now() ? 'var(--ink)' : '';
        d.tone = t.tone; d.want = !asleep();
        list.push(d);
      }
      for (const [id, d] of drops) if (!list.includes(d)) { d.want = false; d.el.remove(); drops.delete(id); }
      names.classList.toggle('one', list.length < 2); // the sentence below already says what the only drop is
      water.set(list);
    }
    const thing = (id) => data?.things.find((t) => t.id === id);
    /** The problem the sentence is about: the chosen one, or the first. */
    const now = () => thing(current) || data?.things[0];

    /* ---- one sentence, one button ---- */
    /** What Bit says now: a head, a line below, the main button, then the quiet ones. */
    function sentence() {
      const st = data.status || {}, worker = st.worker || {}, t = now();
      if (!data.things.length && !st.installed) return ['', ''];
      if (!st.configValid) return ['Bit cannot read its setup.', (st.errors || []).join('; ') || 'There is a mistake in bit.config.json.', ['Open the file', () => { closeModal(); Editor.openFile('bit.config.json'); }]];
      if (asleep()) return ['Bit is asleep.', 'It watches nothing until you wake it.', ['Wake Bit', sleep]];
      if (scanning) return ['Bit is looking.', 'This takes a moment.'];
      if (done) return [done, 'The fix is in your project.'];
      if (t) return about(t);
      const more = data.maintenanceEnabled ? [['Bit setup', () => show('setup')]] : [];
      if (setupAction === 'worker') return ['Bit is starting.', 'This takes a moment.'];
      if (!['checking', 'waiting'].includes(worker.status)) return ['Bit is not watching.', setupError || worker.lastError || 'Start it, and it looks after this project.', ['Start Bit', start], ...more];
      return ['Everything works.', 'Bit keeps watching while you work.', null, ['Look now', scan], ...more];
    }
    function about(t) {
      const p = t.proposal, own = p || !data.maintenanceEnabled, needs = data.repairNeeds || [];
      const fix = (label) => [label, () => use(t.id)], chat = ['Solve it in the chat', () => toChat(t)], setup = ['Bit setup', () => show('setup')], details = ['Details', () => choose(t.id, true)], drop = ['Ignore', () => ignore(t.id)];
      if (t.state === 'work') return ['Bit is fixing it.', 'It works in a copy. Your project stays as it is.'];
      if (t.state === 'verified') return ['A fix is ready.', 'It passed its checks in a copy. Your project is unchanged.', ['See the fix', details[1]], setup];
      if (t.state === 'ready') return [p.result || 'The fix is ready.', p.untested ? 'This project has no test for it, so take a look yourself.' : 'The project’s own checks pass with it.', fix('Use this fix'), ['No, thanks', drop[1]], details];
      if (!own) return t.state === 'failed' ? ['Bit could not fix this one.', 'Nothing in your project changed.', chat, details, setup] : [t.say.broken, t.say.why, chat, details, setup];
      if (needs.length) return [t.say.broken, `To fix it, Bit needs ${needs.join(' and ')}.`, chat, drop, details];
      if (t.state === 'old') return ['This fix needs a new check.', 'DROPs was started again since Bit wrote it.', fix('Check it again'), ['No, thanks', drop[1]], details];
      if (t.state === 'failed' || trouble.has(t.id)) return ['Bit could not fix this one.', trouble.get(t.id) || 'Nothing in your project changed.', fix('Try again'), chat, drop, details];
      if (t.say.away) return [t.say.broken, t.say.why, ['All right', drop[1]], chat, details];
      return [t.say.broken, t.say.why, fix('Fix it'), drop, details];
    }
    function words() {
      const [head, text, main, ...rest] = sentence(), key = JSON.stringify([head, text, main?.[0], rest.map((r) => r[0]), now()?.id]);
      power.setAttribute('aria-pressed', String(asleep())); power.title = asleep() ? 'Wake Bit' : 'Let Bit sleep'; power.setAttribute('aria-label', power.title); power.hidden = !data.status?.configValid;
      if (key === written) return;
      const first = !written, had = sayEl.contains(document.activeElement);
      written = key;
      const write = () => {
        const bar = h('div', 'bit-do'), line = h('p', '', text);
        if (main) bar.append(button(main[0], main[1], 'go'));
        for (const [label, run] of rest) bar.append(button(label, run));
        if (data.status?.installed && !data.status.configValid) line.setAttribute('role', 'alert');
        sayEl.replaceChildren(h('h1', '', head), line, bar); sayEl.classList.remove('off');
        if (had && !page.classList.contains('open')) /** @type {HTMLElement} */ ($('.bit-do button', sayEl) || page).focus({ preventScroll: true });
      };
      clearTimeout(wordTimer);
      if (first || reducedChatMotion.matches) write(); else { sayEl.classList.add('off'); wordTimer = window.setTimeout(write, 200); }
    }

    /* ---- what stands beside the drop ---- */
    function choose(id, open = false) {
      const t = thing(id);
      if (!t || asleep() || scanning) return;
      current = id; done = ''; side = ''; picked = open ? id : ''; drawn = '';
      float(); words(); beside();
      if (open && t.incident?.status === 'verified') loadPatch(t.incident);
    }
    function back() { picked = ''; side = ['', 'setup'].includes(side) ? '' : 'setup'; drawn = ''; setupError = ''; beside(); if (side) refresh(); else /** @type {HTMLElement} */ ($('.bit-do button', sayEl) || page).focus({ preventScroll: true }); }
    function show(next) { picked = ''; side = next; drawn = ''; beside(); refresh(); }
    function beside() {
      const t = thing(picked);
      if (picked && !t) picked = '';
      page.classList.toggle('open', Boolean(picked || side));
      sideEl.inert = !(picked || side); sayEl.inert = Boolean(picked || side);
      water.aside(Boolean(picked || side), drops.get(picked) || null);
      if (!picked && !side) { drawn = ''; return; }
      // Drawn again only when something on it changed, so an open detail or a scroll place stays.
      const key = JSON.stringify([picked, side, setupAction, setupError, t && [t.state, t.proposal, t.incident, patches.get(t.incident?.id)], side && [data.status, data.setup, data.dashboard, data.radar, data.history, data.queue, data.inbox, data.suppressed, data.playbook]]);
      if (key === drawn) return;
      const fresh = !drawn, had = sideEl.contains(document.activeElement) ? document.activeElement.textContent : '', top = sideEl.scrollTop;
      const folds = () => [...sideEl.querySelectorAll('details')].map((d, i) => ({ d, name: `${i} ${$('summary strong', d)?.textContent}` }));
      const unfolded = fresh ? [] : folds().filter((f) => f.d.open).map((f) => f.name);
      drawn = key;
      const pages = { setup: ['Bit', setupPage], history: ['History', historyPage], learned: ['What Bit learned', learnedPage], plan: ['Planned work', planPage] };
      const parts = t ? thingPage(t) : pages[side][1](), acts = parts.pop();
      acts.append(button('Back', back, acts.childElementCount ? '' : 'go'));
      sideEl.replaceChildren(h('h1', '', t ? t.proposal?.patch && t.tone === 1 ? t.proposal.result || 'The fix is ready.' : t.say.broken : pages[side][0]), ...parts, acts);
      // What someone is reading stays unfolded when Bit has news.
      for (const f of folds()) if (unfolded.includes(f.name)) f.d.open = true;
      sideEl.scrollTop = fresh ? 0 : top;
      const again = /** @type {HTMLElement | undefined} */ (fresh ? $('.bit-acts button', sideEl) : had ? [...sideEl.querySelectorAll('button')].find((b) => b.textContent === had) : undefined);
      again?.focus({ preventScroll: true });
    }
    const acts = () => h('div', 'bit-acts');
    const para = (text, kind = '') => h('p', kind, text);
    function fold(title, more, text, kind = '') {
      const d = h('details', kind), s = h('summary');
      s.append(h('strong', '', title), h('span', '', more)); d.append(s);
      if (text) d.append(h('pre', 'bit-out', text));
      return d;
    }

    function thingPage(t) {
      const parts = [], bar = acts(), list = h('dl'), p = t.proposal, i = t.incident || {}, seen = t.seen;
      const row = (name, value) => { if (!value) return; const line = h('div'); line.append(h('dt', '', name), h('dd', '', String(value))); list.append(line); };
      row('Where', t.say.where); row('Message', t.title);
      if (seen) row('Seen', `${plural(seen.occurrences || 1, 'time')} since ${new Date(seen.firstSeenAt || seen.lastSeenAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`);
      row('Last try', trouble.get(t.id) || i.failedRepair || i.reason || (t.tone !== 1 && p?.pendingReason));
      if (p?.patch) row('Checked', p.untested ? 'No, this project has no tests' : t.tone === 1 ? 'Yes, the project’s own checks pass' : 'Not since DROPs was started again');
      if (p?.patch && p.filesChanged?.length) row('Changes', p.filesChanged.join(', '));
      parts.push(list);
      if (p?.patch) parts.push(patchView(p.patch));
      const patch = patches.get(i.id);
      if (patch?.patch) parts.push(patchView(patch.patch));
      if (patch?.error) { const e = para(patch.error, 'bad'); e.setAttribute('role', 'alert'); parts.push(e); }
      const checks = h('div', 'bit-checks'), labels = { before: 'Before the fix', after: 'After the fix', tests: 'Project tests', smoke: 'Smoke check' };
      for (const key of Object.keys(labels)) {
        const r = i.checks?.[key];
        if (!r) continue;
        const good = key === 'before' ? '' : r.exitCode === 0 && r.passed > 0 && r.failed === 0 ? 'ok' : 'bad';
        checks.append(fold(labels[key], `${r.failed} failed · ${r.passed} passed`, r.excerpt, good));
      }
      if (checks.childElementCount) parts.push(checks);
      if (i.deployment) parts.push(para([`Deployment: ${{ healthy: 'healthy', regressed: 'it got worse', 'version-mismatch': 'another version runs', unreachable: 'cannot be reached' }[i.deployment.status] || 'unknown'}`, i.deployment.httpStatus && `HTTP ${i.deployment.httpStatus}`, i.deployment.reason].filter(Boolean).join(' · '), 'small'));
      const pr = i.pullRequest;
      if (i.status === 'verified' && i.review?.body) bar.append(button('Copy PR summary', async () => {
        try { await navigator.clipboard.writeText(`# ${i.review.title}\n\n${i.review.body}`); note('PR summary copied.'); }
        catch { note('Clipboard access failed.'); }
      }, 'go'));
      if (Number.isSafeInteger(pr?.number) && pr.number > 0 && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(pr.repository)) {
        const link = h('a', '', `Open draft PR #${pr.number}`);
        link.href = `https://github.com/${pr.repository}/pull/${pr.number}`; link.target = '_blank'; link.rel = 'noopener noreferrer';
        bar.append(link);
      }
      return [...parts, bar];
    }
    /** Puts the problem in the message box. The person reads it there and sends it. */
    function toChat(t) {
      const i = t.incident || {}, out = ['tests', 'after', 'before'].map((k) => i.checks?.[k]?.excerpt).find(Boolean), box = /** @type {HTMLTextAreaElement} */ ($('#input'));
      const text = [`Find and fix this problem in the project: ${t.title}`, t.say.where && `Where: ${t.say.where}`, (i.reason || i.failedRepair) && `Bit says: ${i.reason || i.failedRepair}`, out && `Last check:\n${String(out).slice(-900)}`].filter(Boolean).join('\n\n');
      closeModal();
      box.value = box.value.trim() ? `${box.value.trim()}\n\n${text}` : text;
      autosize(); updateComposer(); box.focus();
    }
    async function loadPatch(i) {
      const result = await api.bitIncidentPatch(project, i.id).catch((error) => ({ error: error.message }));
      patches.set(i.id, result?.ok ? { patch: result.patch } : { error: result?.error || 'Could not load the patch.' });
      if (page.isConnected) beside();
    }

    function setupPage() {
      const setup = data.setup || {}, st = data.status || {}, record = setup.verification, worker = st.worker || {}, paused = ['KILLED', 'PAUSED'].includes(st.state), stuck = paused || !st.configValid || Boolean(setupAction);
      const list = h('dl'), parts = [];
      const row = (name, value, label = '', run = null, off = false, busy = '') => {
        const line = h('div'), dd = h('dd', '', busy && setupAction === busy ? 'Working…' : String(value));
        line.append(h('dt', '', name), dd);
        if (label) { const b = button(label, run); b.disabled = off; b.setAttribute('aria-label', label); line.append(b); }
        list.append(line);
        return line;
      };
      const under = (el) => { const line = h('div', 'under'); line.append(el); list.append(line); };
      if (setupError || !st.configValid) { const e = para(setupError || (st.errors || []).join('; ') || 'Bit configuration is invalid.', 'bad'); e.setAttribute('role', 'alert'); parts.push(e); }
      const running = ['running', 'checking', 'waiting', 'retrying'].includes(worker.status);
      const how = { checking: 'Checking now', waiting: 'Watching', retrying: 'Trying again after an error', stale: 'No sign of life', unreadable: 'Status unavailable' }[worker.status] || 'Not watching';
      if (asleep()) row('Bit is', 'Asleep', 'Wake Bit', sleep, Boolean(setupAction));
      else if (running) row('Bit is', how, 'Let Bit sleep', sleep, Boolean(setupAction));
      else row('Bit is', how, 'Start monitoring', () => act('worker', async () => { const r = await api.bitStartWorker(project); await refreshBit(); return r; }), stuck, 'worker');
      if (worker.lastSuccessAt) row('Last look', new Date(worker.lastSuccessAt).toLocaleString());
      if (worker.lastError || worker.lastResult?.reason) under(para(worker.lastError || worker.lastResult.reason, 'small'));
      if (st.configValid) {
        row('Tests', setup.command || 'No test command yet', record ? 'Run tests again' : 'Run tests', () => act('verification', () => api.bitVerifyProject(project, setup.command)), !setup.command || stuck, 'verification');
        if (record) {
          const word = { passed: 'Passed', failed: 'Failed', inconclusive: 'Inconclusive', stale: 'Stale' }[record.status] || record.status;
          under(fold(word, `${record.passed} passed · ${record.failed} failed${record.skipped === null ? '' : ` · ${record.skipped} skipped`}${record.checkedAt ? ` · ${new Date(record.checkedAt).toLocaleString()}` : ''}`, [record.reason, record.output].filter(Boolean).join('\n\n'), record.status === 'passed' ? 'ok' : record.status === 'failed' ? 'bad' : ''));
        }
        row('Reads', setup.logs?.length ? setup.logs.join(', ') : 'No logs yet');
        row('Watches', setup.healthUrl || 'No address yet');
      }
      if (setup.repairCli || setup.canConnectCli) row('Repairs with', setup.repairCli || 'Setup required', setup.canConnectCli ? 'Connect DROPs' : '', () => act('repair-cli', () => api.bitConnectBundledCli(project)), Boolean(setupAction), 'repair-cli');
      if (st.configValid) {
        const over = setup.handover, able = setup.handoverReady && !over?.accepted;
        if (!data.maintenanceEnabled) row('Can fix', data.repairNeeds?.length ? `Not yet: needs ${data.repairNeeds.join(' and ')}` : 'Yes, after you say yes');
        else row('Handover', over?.accepted ? 'Accepted' : 'Not accepted yet', able ? 'Verify and accept' : '', () => act('handover', () => api.bitAcceptHandover(project, setup.command, setup.smokeCommand)), stuck, 'handover');
        if (over?.accepted && over.revision) under(para(`Revision ${over.revision}`, 'small'));
        else if (able) under(para(`Runs ${setup.command} and ${setup.smokeCommand}`, 'small'));
        else if (over?.reason) under(para(over.reason, 'small'));
        row('Limit', `${data.dashboard?.daily?.fixesApplied ?? 0} of ${data.budget?.maxFixesPerDay ?? 3} fixes used today`);
        row('Packages', data.radar ? `${plural((data.radar.securityPatches || []).length, 'security update')} · ${plural((data.radar.featureIdeas || []).length, 'idea')}` : 'Not checked yet', 'Check packages', () => act('radar', async () => { const r = await api.bitRadar(project); return r?.error ? { ok: false, error: r.error } : { ok: true }; }), Boolean(setupAction), 'radar');
        const planned = (data.queue || []).length + (data.inbox || []).length;
        row('Planned work', planned ? plural(planned, 'thing') : 'Nothing planned', 'Open planned work', () => show('plan'));
        row('History', data.history?.length ? `Last: ${heard(data.history.at(-1))}` : 'Nothing yet', 'Open history', () => show('history'));
        row('Learned', plural((data.status.memorySummary?.topFingerprints || []).length, 'known problem'), 'Open what Bit learned', () => show('learned'));
      }
      row('Health', 'Checks Bit itself', 'Check Bit', doctor, Boolean(setupAction));
      row('Setup file', 'bit.config.json', 'Open the file', () => { closeModal(); Editor.openFile('bit.config.json'); });
      const bar = acts();
      if (st.configValid) { const look = button('Look for problems', scan, 'go'); look.disabled = scanning || paused; bar.append(look); }
      return [...parts, list, bar];
    }
    const heard = (e) => ({ wake: 'Bit looked', sleep: 'Bit finished looking', finding: 'Found a problem', proposal: 'Suggested a fix', apply: 'A fix went in', reject: 'A fix was rejected', rollback: 'A fix was taken back', 'kill-check': 'Bit was stopped', 'model-usage': 'Used the model', 'maintenance-incident': 'Recorded a problem', 'config-invalid': 'The setup file has a mistake', 'paused-circuit-breaker': 'Bit paused itself' }[e.event] || String(e.event).replaceAll('-', ' '));
    const rows = (list, empty) => { const box = h('div', 'bit-list'); if (!list.length) box.append(para(empty)); for (const [text, more, act = null] of list) { const line = h('div'); line.append(h('span', '', text), h('small', '', more)); if (act) line.append(act); box.append(line); } return box; };
    function historyPage() { return [rows([...(data.history || [])].reverse().slice(0, 60).map((e) => [`${heard(e)}${e.kind ? `: ${e.kind}` : ''}`, new Date(e.timestamp).toLocaleString()]), 'Bit has done nothing here yet.'), acts()]; }
    function learnedPage() {
      const known = (data.status.memorySummary?.topFingerprints || []).map((f) => [f.kind, `${Math.round((f.confidence || 0) * 100)}% sure`]);
      const left = (data.suppressed || []).map((s) => [`Left alone: ${s.kind}`, `failed ${plural(s.consecutiveFailures, 'time')}`, button('Try again', async () => { await api.bitUnsuppress(project, s.fingerprint); refresh(); })]);
      const rules = [...(data.playbook?.rejectionRules || []), ...(data.playbook?.conventions || [])].slice(0, 8).map((r) => [typeof r === 'string' ? r : r.text, 'rule']);
      return [rows([...known, ...left, ...rules], 'Bit has learned nothing here yet.'), acts()];
    }
    function planPage() {
      const list = [...(data.queue || []).map((q) => [`${q.kind}: ${String(q.text || '').slice(0, 120)}`, `priority ${q.priority}`]), ...(data.inbox || []).map((i) => [i.title, i.category || i.status || '']), ...(data.verifySteps || []).map((s) => [`${s.name}: ${s.cmd}`, s.required !== false ? 'checks every fix' : 'optional check'])];
      const gaps = h('div'), bar = acts();
      const find = button('Find missing tests', async () => {
        find.disabled = true;
        try { const plan = await api.bitTestPlan(project); gaps.replaceChildren(rows(plan.slice(0, 6).map((i) => [i.sourceFile, 'has no test']), 'Every file Bit knows has a test.')); }
        catch (error) { gaps.replaceChildren(para(error.message, 'bad')); }
        finally { find.disabled = false; }
      });
      bar.append(find);
      return [rows(list, 'Nothing is planned.'), gaps, bar];
    }

    /* ---- what the person does ---- */
    async function act(name, invoke) {
      setupAction = name; setupError = ''; beside();
      try { const r = await invoke(); if (!r?.ok) setupError = r?.error || 'Bit could not complete this.'; }
      catch (error) { setupError = error.message; }
      setupAction = '';
      if (page.isConnected) await refresh();
    }
    const start = () => act('worker', async () => { const r = await api.bitStartWorker(project); await refreshBit(); return r; });
    async function use(id) {
      const t = thing(id), d = drops.get(id);
      if (!t || d.held) return;
      const ready = Boolean(t.proposal?.patch && t.tone === 1), again = t.proposal?.patch && !ready;
      d.held = ready; d.used = ready; trouble.delete(id);
      if (!ready) { t.state = 'work'; t.tone = d.tone = 2; }
      current = id; picked = ''; drawn = ''; words(); beside(); water.touch();
      const r = await (t.proposal && !again ? api.bitDecide(project, { proposalId: t.proposal.proposalId, decision: 'approve' }) : api.bitRepair(project, t.proposal?.proposalId || t.incident.id)).catch((error) => ({ error: error.message }));
      d.held = false;
      if (r?.status !== 'applied') d.used = false;
      if (!r?.ok) trouble.set(id, r?.error || 'Bit did not answer.');
      if (r?.status === 'applied') { loadTree(); done = 'Fixed.'; doneTimer = window.setTimeout(() => { done = ''; if (page.isConnected) words(); }, 2600); }
      await refreshBit();
      if (page.isConnected) await refresh();
    }
    /** The person does not want this fix, or does not want to see this problem. It comes back when it happens again. */
    async function ignore(id) {
      const d = drops.get(id), t = thing(id);
      if (!t) return;
      Object.assign(d, { falls: true, vy: 2 }); // set first: Bit's own message may take the drop away before the answer is here
      const r = await (t.proposal ? api.bitDecide(project, { proposalId: t.proposal.proposalId, decision: 'reject', reason: 'Rejected from Control Center' }) : api.bitIgnore(project, t.incident.id)).catch((error) => ({ error: error.message }));
      if (!r?.ok) { d.falls = false; note(r?.error || 'Bit could not put it away.'); }
      await refreshBit();
      if (page.isConnected) await refresh();
    }
    async function sleep() {
      const r = await (asleep() ? api.bitResume(project) : api.bitKill(project)).catch((error) => ({ error: error.message }));
      if (!r?.ok) note(r?.error || 'Bit did not answer.');
      await refreshBit(); await refresh();
    }
    async function scan() {
      if (scanning || !data?.status?.configValid) return;
      scanning = true; drawn = ''; words(); beside(); water.look(true);
      const r = await api.bitCheck(project).catch((error) => ({ error: error.message }));
      scanning = false; drawn = '';
      if (S.project === project) await refreshBit();
      if (!page.isConnected) return;
      water.look(false);
      if (!r?.ok) note(r?.error || 'The look failed.'); else if (!r.findings) note('Nothing new is broken.');
      await refresh();
    }
    async function doctor() {
      const d = await api.bitDoctor(project).catch((error) => ({ error: error.message })), bad = (d?.checks || []).filter((c) => !c.ok).map((c) => c.name);
      note(d?.error || (d?.ok ? `Bit is healthy: all ${d.checks.length} checks pass.` : `Bit needs care: ${bad.join(', ')}`));
    }

    async function refresh() {
      const mine = ++request, next = await api.bitDetails(project, side ? 'all' : '').catch((error) => ({ error: error.message }));
      if (!page.isConnected || mine !== request) return;
      if (S.project !== project) { closeModal(); return; }
      if (!next?.installed) { closeModal(); toast(next?.error || 'Bit is not installed in this project'); return; }
      next.things = bitThings(next);
      data = next;
      if (!thing(current)) current = next.things[0]?.id || '';
      water.sleep(asleep());
      float(); words(); beside();
    }

    power.onclick = sleep;
    $('#bitClose', page).onclick = closeModal;
    document.body.append(page);
    const water = window.BitWater.open($('canvas', page), {
      pick: (d) => choose(d.id),
      pull(d) { const t = thing(d.id); if (t?.proposal?.patch && t.tone === 1) use(d.id); else choose(d.id); },
      main() { if (picked || side) back(); else if (asleep()) sleep(); else if (!data.things.length && ['checking', 'waiting'].includes(data.status?.worker?.status)) scan(); },
      away() { if (picked || side) back(); },
    });
    const releaseFocus = trapFocus(page);
    document.addEventListener('keydown', onEsc, true);
    bitControl = { project, close: closeModal, refresh };
    page.focus();
    data = { status: { ...S.bit }, things: [] };
    words();
    await refresh();
    alone = window.setInterval(() => { if (!document.hidden && !setupAction) refresh(); }, 15_000);
    if (!page.isConnected) clearInterval(alone);
  }

  return { renderBitTopBtn, onBitEvent, activateOrCheckBit, control: () => bitControl };
})();
