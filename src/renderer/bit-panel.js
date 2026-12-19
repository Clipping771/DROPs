/* DROPs renderer — the Bit button and its window. Moved out of panels.js unchanged. */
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
              pre.style.cssText = 'max-height:150px;overflow:auto;font-size:12px;padding:8px;border-radius:6px;background:var(--bg)';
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

  return { renderBitTopBtn, onBitEvent, activateOrCheckBit, control: () => bitControl };
})();
