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
      else await openBitControlCenter('setup', res.monitoringError || '');
      return;
    }
    bitCheckInFlight = true;
    try {
      const live = ['checking', 'waiting'].includes(S.bit?.worker?.status) && S.bit?.configValid && S.bit?.state !== 'KILLED';
      await openBitControlCenter(live || S.bit?.state === 'KILLED' ? '' : 'setup');
    } finally {
      bitCheckInFlight = false;
    }
  }
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const COUNT = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
  const count = (n) => COUNT[n] || String(n);
  const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const DAY = 24 * 3600 * 1000;
  /** Everything Bit knows about, as drops: what it is called, how it stands, and since when. */
  function bitThings(data) {
    const things = [], history = data.history || [], time = (value) => Date.parse(value || '') || 0;
    for (const p of data.proposals || []) {
      const pending = p.status === 'pending', ready = Boolean(p.patch && p.usable), at = Boolean(p.fixing), applied = p.status === 'applied', done = applied ? time(history.find((e) => e.event === 'apply' && e.proposalId === p.proposalId)?.timestamp) : 0;
      if (!pending && !done) continue;
      things.push({
        id: `p:${p.proposalId}`, proposal: p, title: p.finding?.summary || p.diffSummary || p.action || 'A problem in the project', open: pending,
        rank: at ? 2 : ready ? 0 : 1, tone: at ? 2 : ready || applied ? 1 : 3, state: applied ? 'In your project' : at ? 'Being fixed' : ready ? 'Fix ready' : p.patch ? 'Needs a new test' : 'Needs your yes',
        found: time(p.createdAt), ready: p.patch ? time(p.createdAt) : 0, ended: done,
      });
    }
    const states = {
      'awaiting-approval': [3, 3, data.maintenanceEnabled ? 'Waits for the repair' : data.repairNeeds?.length ? 'Observed' : 'Needs your yes'], running: [2, 2, 'Testing the fix'],
      interrupted: [1, 3, 'Interrupted'], blocked: [1, 3, 'Not fixed'], verified: [0, 1, 'Verified'],
    };
    for (const i of data.incidents || []) {
      const [rank, tone, state] = i.failedRepair ? states.blocked : states[i.status] || [1, 3, 'Unknown state'];
      things.push({ id: `i:${i.id}`, incident: i, title: i.finding?.summary || 'A problem in the app', open: true, rank, tone, state, found: time(i.firstSeenAt || i.lastSeenAt), ready: time(i.verifiedAt), ended: 0 });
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

  async function openBitControlCenter(initialSide = '', initialError = '') {
    const project = S.project;
    if (bitControl?.project === project) return;
    bitControl?.close();
    const opener = /** @type {HTMLElement} */ (document.activeElement);
    /** @type {any} */
    let data = null;
    let side = initialSide, picked = '', T = 0, from = 0, now = Date.now(), setupAction = '', setupError = initialError, request = 0, drawn = '', scanning = false, alone = 0;
    const drops = new Map(), patches = new Map();

    const page = h('div', 'bit-page');
    page.tabIndex = -1;
    page.setAttribute('role', 'dialog'); page.setAttribute('aria-modal', 'true'); page.setAttribute('aria-label', 'Bit Manager');
    page.innerHTML = `<div class="bit-stage"><canvas aria-hidden="true"></canvas></div>
      <div class="bit-top"><b>DROPs</b><i>/</i><span>Bit</span><div><button type="button" id="bitPower">${icon('power')}</button><button type="button" id="bitGear" aria-label="Bit setup" title="Bit setup">${icon('sliders')}</button><button type="button" id="bitClose" aria-label="Close Bit Manager" title="Close">${icon('x')}</button></div></div>
      <div class="bit-names"></div>
      <div class="bit-say"><h1></h1><p></p><button type="button" id="bitAll"></button></div>
      <div class="bit-day" hidden><output for="bitWhen"></output><div class="bit-ticks" aria-hidden="true"></div><input id="bitWhen" type="range" min="0" max="1000" step="1" value="1000" aria-label="Look back"><span></span><button type="button" id="bitNow">Now</button></div>
      <section class="bit-side" aria-live="polite"></section>
      <div class="bit-note" role="status"></div>`;
    const sideEl = $('.bit-side', page), names = $('.bit-names', page), dayEl = $('.bit-day', page), when = /** @type {HTMLInputElement} */ ($('#bitWhen', page)), power = $('#bitPower', page);

    const closeModal = () => {
      if (bitControl?.close === closeModal) bitControl = null;
      clearInterval(alone); clearTimeout(noteTimer);
      water.stop(); releaseFocus();
      document.removeEventListener('keydown', onEsc, true);
      page.remove();
      opener?.focus();
    };
    const onEsc = (e) => { if (e.key === 'Escape' && !$('.overlay, .palette')) { e.preventDefault(); e.stopPropagation(); if (picked || side) back(); else closeModal(); } };
    let noteTimer;
    const note = (text) => { const el = $('.bit-note', page); el.textContent = text; el.classList.add('on'); clearTimeout(noteTimer); noteTimer = setTimeout(() => el.classList.remove('on'), Math.min(9000, 2200 + text.length * 45)); };
    const past = () => T > 0;
    const asleep = () => data?.status?.state === 'KILLED';
    const button = (label, run, kind = '') => { const b = /** @type {HTMLButtonElement} */ (h('button', kind, label)); b.type = 'button'; b.onclick = run; return b; };

    /* ---- the drops ---- */
    const there = (t) => past() ? t.found <= T && (!t.ended || t.ended > T) : t.open;
    const toneAt = (t) => !past() ? t.tone : t.ready && t.ready <= T ? 1 : 2;
    const stateAt = (t) => !past() ? t.state : toneAt(t) === 1 ? 'Fixed' : 'Not fixed yet';
    function float() {
      const list = [];
      for (const t of data.things) {
        let d = drops.get(t.id);
        if (!d) {
          const el = button('', () => choose(t.id));
          names.append(el);
          drops.set(t.id, d = { id: t.id, el, want: false, held: false });
        }
        const text = `${t.title}\n${stateAt(t)}`;
        if (d.text !== text) { d.text = text; d.el.replaceChildren(h('span', '', t.title), h('small', '', stateAt(t))); }
        d.tone = toneAt(t); d.want = there(t);
        list.push(d);
      }
      for (const [id, d] of drops) if (!list.includes(d)) { d.want = false; d.el.remove(); drops.delete(id); }
      water.set(list);
    }
    const thing = (id) => data?.things.find((t) => t.id === id);
    function words() {
      const list = data.things.filter(there), st = data.status || {}, ready = list.filter((t) => t.proposal?.patch && t.tone === 1).length, verified = list.filter((t) => t.incident && t.tone === 1).length, busy = list.filter((t) => t.tone === 2).length, waits = list.length - ready - verified - busy;
      const live = ['checking', 'waiting'].includes(st.worker?.status), many = (n) => n > 1;
      const [head, more] = past() ? [`At ${clock(T)}`, list.length ? `${plural(list.length, 'thing')} ${many(list.length) ? 'were' : 'was'} broken.`.replace(/^\d+/, (n) => count(Number(n))) : 'Bit knew of nothing broken.']
        : !st.configValid ? ['Bit cannot read its setup.', 'Correct bit.config.json, then Bit goes on.']
        : asleep() ? ['Bit is asleep.', 'Nothing is watched or changed. Touch the drop to wake it.']
        : ready ? [`${count(ready)} ${many(ready) ? 'fixes are' : 'fix is'} ready.`, 'Pull a bright drop back in to use its fix.']
        : verified ? [`${count(verified)} ${many(verified) ? 'fixes are' : 'fix is'} verified.`, 'Touch a bright drop to see the fix and its proof.']
        : waits ? [`${count(waits)} ${many(waits) ? 'things need' : 'thing needs'} you.`, many(waits) ? 'Touch a red drop.' : 'Touch the red drop.']
        : busy ? ['Bit is working on it.', 'Nothing for you to do now.']
        : !live ? ['Bit is not watching.', 'Touch the sliders above to start it.'] : ['Nothing is broken.', 'Bit keeps watching while you work.'];
      const say = $('.bit-say', page), all = $('#bitAll', page);
      $('h1', say).textContent = head; $('p', say).textContent = more;
      all.hidden = list.length <= water.seats(); all.textContent = `See all ${list.length}`;
      power.setAttribute('aria-pressed', String(asleep())); power.title = asleep() ? 'Wake Bit' : 'Let Bit sleep'; power.setAttribute('aria-label', power.title);
      power.hidden = !st.configValid;
    }
    /** Today as a line: from the first thing Bit saw in the last day until now. */
    function day() {
      now = Date.now();
      const times = data.things.flatMap((t) => [t.found, t.ended]).filter((t) => t > now - DAY && t < now);
      const none = !times.length || now - Math.min(...times) < 60_000;
      dayEl.hidden = none;
      if (none) { T = 0; return; }
      from = Math.min(...times); from = Math.max(now - DAY, from - (now - from) * .06);
      $('span', dayEl).textContent = clock(from);
      $('.bit-ticks', dayEl).replaceChildren(...data.things.filter((t) => t.found > from).map((t) => { const i = h('i', t.tone === 3 ? 'bad' : ''); i.style.left = `${(t.found - from) / (now - from) * 100}%`; return i; }));
      if (past()) { T = Math.max(from, Math.min(now, T)); when.value = String((T - from) / (now - from) * 1000); }
      slide();
    }
    function slide() {
      dayEl.style.setProperty('--at', `${Number(when.value) / 10}%`); dayEl.classList.toggle('past', past());
      const label = past() ? clock(T) : 'Now';
      $('output', dayEl).textContent = label; when.setAttribute('aria-valuetext', label);
    }
    when.oninput = () => { const v = Number(when.value); T = v > 995 ? 0 : from + (now - from) * v / 1000; slide(); float(); words(); };
    $('#bitNow', page).onclick = () => { when.value = '1000'; when.oninput(null); };

    /* ---- what stands beside the drop ---- */
    function choose(id) { if (!thing(id)) return; picked = id; side = ''; drawn = ''; beside(); const t = thing(id); if (t.incident?.status === 'verified') loadPatch(t.incident); }
    function back() { picked = ''; side = side && !['', 'setup', 'all'].includes(side) ? 'setup' : ''; drawn = ''; setupError = ''; beside(); if (!side) page.focus(); else refresh(); }
    function show(next) { picked = ''; side = next; drawn = ''; beside(); refresh(); }
    function beside() {
      const t = thing(picked);
      if (picked && !t) picked = '';
      page.classList.toggle('open', Boolean(picked || side));
      sideEl.inert = !(picked || side);
      water.aside(Boolean(picked || side), drops.get(picked) || null);
      if (!picked && !side) { drawn = ''; return; }
      // Drawn again only when something on it changed, so an open detail or a scroll place stays.
      const key = JSON.stringify([picked, side, past() && T, setupAction, setupError, t && [t.state, t.proposal, t.incident, patches.get(t.incident?.id)], side && [data.status, data.setup, data.dashboard, data.radar, data.history, data.queue, data.inbox, data.suppressed, data.playbook, side === 'all' && data.things]]);
      if (key === drawn) return;
      const fresh = !drawn, had = sideEl.contains(document.activeElement) ? document.activeElement.textContent : '', top = sideEl.scrollTop;
      drawn = key;
      const pages = { setup: ['Bit', setupPage], history: ['History', historyPage], learned: ['What Bit learned', learnedPage], plan: ['Planned work', planPage], all: ['Everything Bit found', allPage] };
      const parts = t ? thingPage(t) : pages[side][1](), acts = parts.pop();
      acts.append(button('Back', back));
      sideEl.replaceChildren(h('h1', '', t ? t.title : pages[side][0]), ...parts, acts);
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
      const parts = [], bar = acts();
      if (past()) { parts.push(para(toneAt(t) === 1 ? `At ${clock(T)} this was fixed.` : `At ${clock(T)} this was not fixed yet.`)); return [...parts, bar]; }
      if (t.proposal) {
        const p = t.proposal, busy = t.tone === 2;
        parts.push(para(busy ? 'Bit is writing and testing a fix.' : t.tone === 1 ? 'Bit wrote a fix and tested it. Nothing in your project changes before you say yes.' : p.patch ? 'This fix was tested before DROPs was started again. It cannot go in without a new test: Bit can write and test it again.' : 'Bit found this. With your yes it writes a fix and tests it.'));
        if (p.patch && p.diffSummary && p.diffSummary !== t.title) parts.push(para(p.diffSummary));
        if (p.pendingReason) parts.push(para(p.pendingReason, 'small'));
        if (p.filesChanged?.length) parts.push(para(p.filesChanged.join(', '), 'file'));
        if (p.patch) parts.push(patchView(p.patch));
        parts.push(para([p.verificationLevel && `Check: ${String(p.verificationLevel).toLowerCase().replaceAll('_', ' ')}`, Number.isFinite(p.riskScore) && `Risk ${p.riskScore} of 100`, p.proposalId].filter(Boolean).join(' · '), 'small'));
        if (!busy && p.patch && t.tone !== 1) bar.append(...(data.maintenanceEnabled || data.repairNeeds?.length ? [] : [button('Let Bit fix it again', () => use(t.id), 'go')]), button('Fix it in the chat', () => toChat(t), data.maintenanceEnabled || data.repairNeeds?.length ? 'go' : ''), button('Reject', () => reject(t.id)));
        else if (!busy) bar.append(button(p.patch ? 'Use this fix' : 'Let Bit fix it', () => use(t.id), 'go'), button('Reject', () => reject(t.id)));
        return [...parts, bar];
      }
      const i = t.incident, own = !data.maintenanceEnabled && ['awaiting-approval', 'blocked', 'interrupted'].includes(i.status), needs = data.repairNeeds || [];
      if (own) parts.push(para(i.failedRepair ? 'Bit tried to fix this, but it did not work. Your project is unchanged.' : 'Bit saw this in your project.'), para(needs.length ? `To fix it itself, Bit needs ${needs.join(' and ')}.` : 'With your yes it writes a fix in a copy, tests it there and shows it to you.'));
      else parts.push(para({
        'awaiting-approval': data.maintenanceEnabled ? 'Bit saw this. The approved maintenance command prepares and tests a fix.' : '',
        running: 'Bit is running the checks on its fix.', interrupted: 'The last try was cut short.', blocked: 'Bit tried and could not fix it.', verified: 'Bit fixed this in a copy, and the checks pass there. Your project is unchanged.',
      }[i.status] || 'Bit has no clear record of this one.', t.tone === 3 && i.status !== 'awaiting-approval' ? 'bad' : ''));
      if (i.failedRepair || i.reason) parts.push(para(i.failedRepair || i.reason, 'small'));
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
      parts.push(para(`Seen ${plural(i.occurrences || 0, 'time')} · ${plural(i.attempts || 0, 'try', 'tries')}`, 'small'));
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
      if (own && !needs.length) bar.append(button(i.failedRepair ? 'Let Bit try again' : 'Let Bit fix it', () => use(t.id), 'go'));
      if (t.tone === 3) bar.append(button('Fix it in the chat', () => toChat(t), own && !needs.length ? '' : 'go'));
      return [...parts, bar];
    }
    /** Puts the problem in the message box. The person reads it there and sends it. */
    function toChat(t) {
      const i = t.incident || {}, out = ['tests', 'after', 'before'].map((k) => i.checks?.[k]?.excerpt).find(Boolean), box = /** @type {HTMLTextAreaElement} */ ($('#input'));
      const text = [`Find and fix this problem in the project: ${t.title}`, i.reason && `Bit says: ${i.reason}`, out && `Last check:\n${String(out).slice(-900)}`].filter(Boolean).join('\n\n');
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
    function allPage() { return [rows(data.things.filter(there).map((t) => [t.title, stateAt(t), button('Open', () => choose(t.id))]), 'Nothing is broken.'), acts()]; }

    /* ---- what the person does ---- */
    async function act(name, invoke) {
      setupAction = name; setupError = ''; beside();
      try { const r = await invoke(); if (!r?.ok) setupError = r?.error || 'Bit could not complete this.'; }
      catch (error) { setupError = error.message; }
      setupAction = '';
      if (page.isConnected) await refresh();
    }
    async function use(id) {
      const t = thing(id), d = drops.get(id);
      if (!t || d.held) return;
      const ready = Boolean(t.proposal?.patch && t.tone === 1), again = t.proposal?.patch && !ready;
      back();
      d.held = true; d.used = ready; water.touch();
      const r = await (t.proposal && !again ? api.bitDecide(project, { proposalId: t.proposal.proposalId, decision: 'approve' }) : api.bitRepair(project, t.proposal?.proposalId || t.incident.id)).catch((error) => ({ error: error.message }));
      d.held = false;
      if (r?.status !== 'applied') d.used = false;
      if (r?.status === 'applied') loadTree();
      await refreshBit();
      if (!page.isConnected) return;
      note(!r?.ok ? r?.error || 'The fix could not be used.' : r.status === 'applied' ? 'The fix is in your project.' : 'Bit is writing a fix now.');
      await refresh();
    }
    async function reject(id) {
      const d = drops.get(id);
      Object.assign(d, { falls: true, vy: 2 }); // set first: Bit's own message may take the drop away before the answer is here
      const r = await api.bitDecide(project, { proposalId: thing(id).proposal.proposalId, decision: 'reject', reason: 'Rejected from Control Center' }).catch((error) => ({ error: error.message }));
      if (r?.ok) back(); else d.falls = false;
      note(r?.ok ? 'Nothing changed in your project.' : r?.error || 'Bit could not reject it.');
      await refreshBit(); await refresh();
    }
    async function sleep() {
      const r = await (asleep() ? api.bitResume(project) : api.bitKill(project)).catch((error) => ({ error: error.message }));
      if (!r?.ok) note(r?.error || 'Bit did not answer.');
      await refreshBit(); await refresh();
    }
    async function scan() {
      if (scanning || !data?.status?.configValid) return;
      scanning = true; drawn = ''; beside(); water.look(true); note('Bit is looking through your project.');
      const r = await api.bitCheck(project).catch((error) => ({ error: error.message }));
      scanning = false; drawn = '';
      if (S.project === project) await refreshBit();
      if (!page.isConnected) return;
      water.look(false);
      note(!r?.ok ? r?.error || 'The look failed.' : r.findings ? `Bit found ${plural(r.findings, 'problem')}.` : 'Bit found nothing new.');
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
      water.sleep(asleep());
      day(); float(); words(); beside();
    }

    power.onclick = sleep;
    $('#bitGear', page).onclick = () => { if (side) { side = 'setup'; back(); side = ''; beside(); } else show('setup'); };
    $('#bitClose', page).onclick = closeModal;
    $('#bitAll', page).onclick = () => show('all');
    document.body.append(page);
    const water = window.BitWater.open($('canvas', page), {
      pick: (d) => choose(d.id),
      pull(d) { const t = thing(d.id); if (past()) note('This is the past. Go back to now to use a fix.'); else if (t?.proposal?.patch && t.tone === 1) use(d.id); else choose(d.id); },
      main() { if (picked || side) back(); else if (asleep()) sleep(); else if (!past()) scan(); },
      away() { if (picked || side) back(); },
      sized() { if (data) words(); },
    });
    const releaseFocus = trapFocus(page);
    document.addEventListener('keydown', onEsc, true);
    bitControl = { project, close: closeModal, refresh };
    page.focus();
    data = { status: { ...S.bit }, things: [] };
    if (side) { page.classList.add('open'); water.aside(true); }
    words();
    await refresh();
    alone = window.setInterval(() => { if (!document.hidden && !setupAction) refresh(); }, 15_000);
    if (!page.isConnected) clearInterval(alone);
  }

  return { renderBitTopBtn, onBitEvent, activateOrCheckBit, control: () => bitControl };
})();
