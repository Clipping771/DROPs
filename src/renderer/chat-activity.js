/* DROPs renderer — the agent's work in the chat: step groups, tool cards, diffs and live events. Moved out of app.js unchanged; loads right after it. */
'use strict';

// ---------- step groups ----------
// Tool calls and thinking between two pieces of assistant text collapse into one line such as
// "Read 2 files, edited app.js, ran a command  +12 −3 ›". Click it to see each step. A group opens
// by itself while a step waits for the user (approval or a question) and closes again afterwards.
const STEP_KIND = (n) => (n === 'read_file' ? 'read' : n === 'list_dir' ? 'list' : ['glob', 'grep'].includes(n) ? 'search'
  : ['edit_file', 'multi_edit', 'write_file'].includes(n) ? 'edit' : isShellTool(n) || n === 'start_process' ? 'run'
    : n === 'fetch_url' || n === 'web_fetch' ? 'fetch' : n === 'free_asset' ? 'asset' : n === 'web_search' ? 'web' : n === 'task' ? 'agent'
      : n === 'browser' ? 'browser' : n === 'app' ? 'app' : n === 'computer' ? 'computer'
        : n === 'check_requirement' ? 'verify' : ['impact', 'find_breaking_change', 'audit'].includes(n) ? 'audit'
          : n === 'skill' ? 'skill' : n === 'schedule' ? 'schedule'
            : n.startsWith('mcp__') ? 'mcp' : n === 'ask_user' ? 'ask' : n === 'remember' ? 'note'
              : n === 'process_output' || n === 'stop_process' ? 'proc' : 'other');
const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);
function stepsPhrase(cards, thought) {
  const by = {};
  // Only finished steps are told in the past tense; one waiting for approval has not run yet.
  for (const c of cards) if (!c.classList.contains('waiting') && c.dataset.status !== 'denied') (by[STEP_KIND(c.dataset.name || '')] ||= []).push(c);
  const parts = [];
  if (thought) parts.push(thought);
  const files = (list) => [...new Set(list.map((c) => c.dataset.path || c.dataset.sum).filter(Boolean))];
  if (by.read) { const f = files(by.read); parts.push(f.length === 1 ? `read ${baseName(f[0])}` : `read ${f.length || by.read.length} files`); }
  if (by.list) parts.push(plural(by.list.length, 'listed a folder', 'folders').replace(/^(\d+)/, 'listed $1'));
  if (by.search) parts.push(by.search.length === 1 ? 'searched the code' : `searched the code ${by.search.length} times`);
  if (by.edit) {
    const f = files(by.edit);
    const created = by.edit.every((c) => c.dataset.isNew === '1');
    parts.push(f.length === 1 ? `${created ? 'created' : 'edited'} ${baseName(f[0])}` : `${created ? 'created' : 'edited'} ${f.length || by.edit.length} files`);
  }
  if (by.run) parts.push(plural(by.run.length, 'ran a command', 'commands').replace(/^(\d+)/, 'ran $1'));
  if (by.asset) parts.push('looked for free assets');
  if (by.fetch) parts.push(plural(by.fetch.length, 'fetched a page', 'pages').replace(/^(\d+)/, 'fetched $1'));
  if (by.web) parts.push('searched the web');
  if (by.agent) parts.push(plural(by.agent.length, 'ran a sub-agent', 'sub-agents').replace(/^(\d+)/, 'ran $1'));
  if (by.browser) parts.push(by.browser.length === 1 ? 'checked the browser' : `checked the browser ${by.browser.length} times`);
  if (by.app) parts.push(by.app.length === 1 ? 'checked the app' : `checked the app ${by.app.length} times`);
  if (by.computer) parts.push(by.computer.length === 1 ? 'used the desktop' : `used the desktop ${by.computer.length} times`);
  if (by.verify) parts.push('verified requirements');
  if (by.audit) parts.push('audited the code');
  if (by.skill) parts.push(by.skill.length === 1 ? 'used a skill' : 'used skills');
  if (by.schedule) parts.push('updated a schedule');
  if (by.mcp) parts.push(plural(by.mcp.length, 'called an MCP tool', 'MCP tools').replace(/^(\d+)/, 'called $1'));
  if (by.ask) parts.push('asked you a question');
  if (by.note) parts.push('saved a note');
  if (by.proc) parts.push('checked a background process');
  if (by.other) parts.push(plural(by.other.length, 'used a tool', 'tools').replace(/^(\d+)/, 'used $1'));
  const s = parts.join(', ');
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}
/**
 * Quiet chat: while a turn runs, the agent's remarks are shown as they come. When it ends, the steps and the routine
 * remarks fold into one line ("8 steps ›"); remarks that said something stay, quieter than the answer. Without an answer they stay: they are all the user got.
 */
function settleSteps(groups, hasAnswer) {
  for (const el of groups) {
    el.classList.remove('live');
    el.classList.toggle('keep-notes', !hasAnswer);
    const notes = [...el.querySelectorAll(':scope > .steps-body > .step-note')];
    const news = notes.filter((note) => !isRoutineRemark(responsePaints.get(note)?.buffer || note.textContent)).slice(-MAX_REMARKS);
    for (const note of notes) note.classList.toggle('routine', !news.includes(note));
    el.classList.toggle('has-talk', hasAnswer && news.length > 0);
  }
}
const MAX_REMARKS = 8;
/** "Let me read the file." says nothing once the file is read; "The date was in the wrong timezone." does. */
function isRoutineRemark(text) {
  const t = String(text || '').replace(/\u2019/g, "'").trim();
  if (!t) return true;
  if (t.length > 160 || /[.!?]\s+\S/.test(t)) return false;
  return /^(?:(?:ok(?:ay)?|now|next|first|then|great|good|perfect|alright|sure)\b[,.!]?\s+)*(?:(?:i(?:'ll| will| am going to|'m going to| need to| should)|let me|let's|we(?:'ll| will))\b|(?:reading|read|checking|looking|searching|opening|running|creating|writing|updating|editing|installing|starting|listing|exploring|examining|inspecting)\b)/i.test(t);
}
function stepsGroup(parent) {
  const el = h('div', 'step-group' + (parent.classList.contains('is-turn-live') ? ' live' : ''));
  const head = h('button', 'steps-head');
  head.innerHTML = `<span class="steps-st"></span><span class="steps-count"></span><span class="steps-bad"></span><span class="steps-sum"></span><span class="steps-now"></span><span class="steps-diff"></span><span class="steps-err"></span>${icon('chevronRight', 'xs steps-chev')}`;
  const body = h('div', 'steps-body');
  el.append(head, body);
  parent.appendChild(el);
  const g = {
    el, body, userToggled: false, autoOpened: false,
    open(on) { el.classList.toggle('open', on); head.setAttribute('aria-expanded', on ? 'true' : 'false'); },
    update() {
      const cards = [...body.querySelectorAll(':scope > .tool')];
      const thinks = [...body.querySelectorAll(':scope > .thinking')];
      const hasNotes = !!body.querySelector(':scope > .step-note:not(:empty)');
      el.hidden = !cards.length && !thinks.length && !hasNotes;
      const running = cards.find((c) => c.classList.contains('running')) || thinks.find((t) => t.classList.contains('is-live'));
      const waiting = cards.some((c) => c.classList.contains('waiting'));
      const lastThink = thinks[thinks.length - 1];
      const secs = thinks.reduce((n, t) => n + Number(t.dataset.secs || 0), 0);
      const thought = !thinks.length ? '' : lastThink.dataset.heading ? lastThink.dataset.heading.replace(/^./, (c) => c.toLowerCase()) : secs ? `thought for ${fmtElapsed(secs * 1000)}` : 'thought';
      const phrase = stepsPhrase(cards, thought);
      const waitFor = cards.some((c) => c.classList.contains('waiting') && c.dataset.name !== 'ask_user') ? 'approval' : 'answer';
      $('.steps-sum', head).textContent = waiting ? (phrase ? `${phrase} · waiting for your ${waitFor}` : `Waiting for your ${waitFor}`) : phrase || (cards.length || hasNotes ? 'Activity' : 'Thinking');
      const now = running?.classList.contains('tool') ? `${toolInfo(running.dataset.name)[0]} ${running.dataset.sum || ''}`.trim() : '';
      $('.steps-now', head).textContent = now ? (now.length > 60 ? now.slice(0, 60) + '…' : now) + '…' : '';
      const add = cards.reduce((n, c) => n + Number(c.dataset.added || 0), 0), del = cards.reduce((n, c) => n + Number(c.dataset.removed || 0), 0);
      $('.steps-diff', head).innerHTML = add || del ? `<span class="a">+${add}</span><span class="d">−${del}</span>` : '';
      const failed = cards.filter((c) => c.classList.contains('error') && !c.classList.contains('recovered') && c.dataset.status !== 'denied').length;
      const blocked = cards.filter((c) => c.dataset.status === 'denied').length;
      const recovered = cards.filter((c) => c.classList.contains('recovered')).length;
      $('.steps-err', head).textContent = [failed && `${failed} failed`, blocked && `${blocked} blocked`, recovered && `${recovered} recovered`].filter(Boolean).join(' · ');
      // The quiet line: how many steps, and only what went wrong and stayed wrong.
      const bn = S.settings?.uiLanguage === 'bn', total = body.querySelectorAll('.tool').length; // a sub-agent's steps count too
      el.classList.toggle('no-steps', !total && !hasNotes);
      $('.steps-count', head).textContent = !total ? (bn ? 'কাজের নোট' : 'Working notes') : bn ? `${total.toLocaleString('bn')}টি ধাপ` : plural(total, '1 step', 'steps');
      $('.steps-bad', head).textContent = [failed && (bn ? `${failed.toLocaleString('bn')}টি ব্যর্থ` : `${failed} failed`), blocked && (bn ? `${blocked.toLocaleString('bn')}টি আটকানো` : `${blocked} blocked`)].filter(Boolean).join(' · ');
      $('.steps-st', head).className = 'steps-st' + (running ? ' running' : waiting ? ' waiting' : '');
      el.classList.toggle('waiting', waiting);
      if (waiting && !el.classList.contains('open')) { g.autoOpened = true; g.open(true); }
      else if (!waiting && g.autoOpened && !g.userToggled) { g.autoOpened = false; g.open(false); }
      window.Flow.refresh();
    },
  };
  head.onclick = () => { g.userToggled = true; g.autoOpened = false; g.open(!el.classList.contains('open')); };
  el._g = g;
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; g.update(); });
  }).observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-sum', 'data-added', 'data-status'] });
  g.open(false);
  return g;
}
// Where the next step goes: the step group at the end of `parent`, or a new one after its text.
function stepsHost(parent) {
  const last = parent.lastElementChild;
  return (last?.classList.contains('step-group') ? last._g : stepsGroup(parent)).body;
}

function isActivityBlock(type, name) {
  return type === 'tool_use' && name !== 'wrap_up' && name !== 'mark_chapter' && name !== 'show_visual' && name !== 'show_files';
}

function putNarrationInActivity(v, group) {
  if (v.progressHost?.closest('.assistant') === group) return;
  const textBlocks = [...v.blocks.values()].filter((block) => block.type === 'text' && block.el.parentElement === group);
  const previous = textBlocks[0]?.el.previousElementSibling;
  const last = group.lastElementChild;
  v.progressHost = last?.classList.contains('step-group') ? last._g.body
    : previous?.classList.contains('step-group') ? previous._g.body : stepsHost(group);
  for (const { el } of textBlocks) {
    el.classList.replace('chat-answer', 'step-note');
    v.progressHost.appendChild(el);
  }
}

// Thinking models write headings like "**Verifying the syntax**". The newest one is the best
// one-line description of what the agent is doing, so the step line shows it.
function thinkingHeading(text) {
  const all = [...String(text || '').matchAll(/^\s*\*\*(.{3,80}?)\*\*\s*$/gm)];
  return all.length ? all[all.length - 1][1].trim() : '';
}
function setThinkInfo(el, text, secs) {
  const head = thinkingHeading(text);
  el.dataset.heading = head;
  if (secs != null) el.dataset.secs = String(secs);
  const t = $('.think-title', el);
  if (t) t.textContent = head || (el.classList.contains('is-live') ? 'Thinking…' : 'Thought');
  const meta = $('.think-meta', el);
  if (meta) meta.textContent = secs != null ? fmtElapsed(secs * 1000) : (() => { const w = countWords(text); return w ? `${w} words` : ''; })();
}
function thinkingEl(text, live) {
  const d = h('details', 'thinking' + (live ? ' is-live' : ''));
  const s = h('summary');
  s.innerHTML = `${icon('chevronRight', 'xs caret')}<span class="think-title"></span><span class="think-meta"></span>`;
  s.addEventListener('click', () => { d.dataset.userToggled = '1'; });
  const body = h('div', 'think-body', text);
  d.append(s, body);
  setThinkInfo(d, text, null);
  return d;
}

/**
 * Where a tool card goes. A sub-agent's calls have ids like "<its own call>~<call>": they go inside its card, not
 * beside it. Work outside a reply (DROPs runs the steps of a plan itself) gets a step group too, never the bare chat.
 */
function toolHost(v, id, parent) {
  const cut = String(id).lastIndexOf('~');
  const owner = cut > 0 ? v.tools.get(String(id).slice(0, cut)) : null;
  if (owner) return owner.body;
  if (!parent) parent = v.group = v.group?.isConnected ? v.group : makeAssistantGroup(v, true);
  return stepsHost(parent);
}
function toolCard(v, id, name, parent) {
  const [verb, ic] = toolInfo(name);
  const el = h('div', 'tool');
  const head = h('div', 'tool-head');
  head.innerHTML = `<span class="ti">${icon(ic, 'sm')}</span><button type="button" class="tool-verb" aria-expanded="false">${esc(verb)}</button><span class="tool-sum"></span><span class="tool-meta"></span><span class="tool-acts"></span><span class="tool-time"></span><span class="st running"></span>`;
  const body = h('div', 'tool-body');
  const toggle = $('.tool-verb', head);
  const collapse = (on) => {
    el.classList.toggle('collapsed', on);
    toggle.setAttribute('aria-expanded', String(!on));
  };
  el.append(head, body);
  head.onclick = (e) => {
    const button = (/** @type {Element} */ (e.target)).closest('button');
    if (!button || button === toggle) collapse(!el.classList.contains('collapsed'));
  };
  el.dataset.name = name;
  el.classList.add('collapsed');
  toolHost(v, id, parent).appendChild(el);
  let out = null, raw = '', steps = null, file = null, outputNode = null, outputScroll = 0;
  /** @type {ReturnType<typeof window.LiveCode.view> | null} */
  let drawInput = null;
  let inputTimer = 0, inputWait = 0;
  let outputFrame = 0, pendingOutput = '';
  const scrollOutput = () => {
    if (outputScroll || el.classList.contains('collapsed') || v.el.hidden) return;
    outputScroll = requestAnimationFrame(() => {
      outputScroll = 0;
      if (body.offsetParent) body.scrollTop = body.scrollHeight;
    });
  };
  const discardPendingOutput = () => {
    if (outputFrame) cancelAnimationFrame(outputFrame);
    outputFrame = 0;
    pendingOutput = '';
  };
  const paintOutput = () => {
    outputFrame = 0;
    if (!el.isConnected || !pendingOutput) {
      pendingOutput = '';
      return;
    }
    if (!out) { out = h('pre', 'tool-out'); body.appendChild(out); }
    out.className = 'tool-out';
    if (!outputNode) {
      outputNode = document.createTextNode(out.textContent);
      out.replaceChildren(outputNode);
    }
    outputNode.appendData(pendingOutput);
    pendingOutput = '';
    if (outputNode.length > 60000) outputNode.deleteData(0, outputNode.length - 50000);
    scrollOutput();
    autoScroll(v);
  };
  // What the model writes into the tool, as code. A long file takes longer to colour, so it is drawn less often: never more than a tenth of the time.
  const paintInput = () => {
    inputTimer = 0;
    if (!el.isConnected) return;
    const from = performance.now();
    if (!out) { out = h('pre', 'tool-out live'); body.appendChild(out); drawInput = null; }
    drawInput ||= window.LiveCode.view(out, name);
    const path = drawInput(raw);
    meta.textContent = raw.length > 300 ? `${(raw.length / 1024).toFixed(1)} KB` : ''; // with the lines, not with every letter: each change costs a new layout
    if (path && el.dataset.sum !== path) c.setSummary(path);
    inputWait = Math.min(1000, Math.max(80, (performance.now() - from) * 10));
    scrollOutput();
  };
  // Elapsed time while a tool runs (shown from 2 s), kept after it ends when it took a while.
  let t0 = 0, timer = null;
  const timeEl = $('.tool-time', head);
  const fmt = fmtElapsed;
  const tickTime = (on) => {
    if (on && !timer) { t0 = t0 || Date.now(); timer = setInterval(() => { const ms = Date.now() - t0; if (ms >= 2000) timeEl.textContent = fmt(ms); }, 1000); }
    if (!on && timer) { clearInterval(timer); timer = null; const ms = Date.now() - t0; timeEl.textContent = ms >= 2000 ? fmt(ms) : ''; }
  };
  const meta = $('.tool-meta', head), acts = $('.tool-acts', head);
  const copyBtn = h('button'); copyBtn.innerHTML = icon('copy', 'xs'); copyBtn.title = 'Copy output';
  copyBtn.onclick = () => {
    const txt = (body.innerText || body.textContent || '').trim() || $('.tool-sum', head).textContent;
    if (!txt) return;
    copyWithTick(copyBtn, txt, 'Could not copy this output.');
  };
  acts.appendChild(copyBtn);
  const c = {
    el, name, body,
    setDuration: (ms) => { if (Number.isFinite(ms) && ms >= 2000) timeEl.textContent = fmt(ms); },
    setSummary: (s) => { const t = $('.tool-sum', head); t.textContent = s || ''; t.title = s || ''; el.dataset.sum = s || ''; },
    setStatus: (s) => {
      if (s === 'done' || s === 'error' || s === 'denied') discardPendingOutput();
      tickTime(s === 'running' || s === 'composing');
      const status = { error: 'failed', denied: 'blocked', done: 'completed', composing: 'preparing' }[s] || s;
      toggle.setAttribute('aria-label', `${verb}, ${status}`);
      const st = $('.st', head);
      st.className = 'st ' + (s === 'composing' ? 'running' : s);
      st.innerHTML = s === 'done' ? icon('check', 'xs') : s === 'error' || s === 'denied' ? icon('x', 'xs') : s === 'waiting' ? icon('clock', 'xs') : '';
      el.classList.toggle('running', s === 'running' || s === 'composing');
      el.classList.toggle('done', s === 'done');
      el.dataset.status = s;
      el.classList.toggle('error', s === 'error' || s === 'denied');
      el.classList.toggle('waiting', s === 'waiting');
    },
    collapse,
    setImages: (imgs) => {
      el.querySelector('.tool-shots')?.remove();
      if (!imgs?.length) return;
      const box = h('div', 'tool-shots');
      for (const b of imgs.slice(-2)) {
        const i = h('img'); i.src = `data:${b.source.media_type};base64,${b.source.data}`; i.alt = 'Screenshot'; i.loading = 'lazy';
        i.title = 'Click to enlarge';
        i.onclick = (e) => { e.stopPropagation(); openImageLightbox(i); };
        box.appendChild(i);
      }
      head.after(box);
    },
    setCommand: (cmd) => { body.querySelector('.cmd')?.remove(); const p = h('pre', 'tool-out cmd', cmd); body.prepend(p); },
    // What went to a program over MCP, as code and names, never as the raw data. Drawn when it comes into sight: a long chat has many.
    setInput: (input) => {
      body.querySelector('.cmd')?.remove();
      if (!input || !Object.keys(input).length) return;
      const p = h('pre', 'tool-out cmd cmd-code');
      p.style.minHeight = '46px';
      const eye = new IntersectionObserver((seen) => {
        if (!seen.some((x) => x.isIntersecting)) return;
        eye.disconnect();
        window.LiveCode.view(p, name)(JSON.stringify(input));
        p.scrollTop = 0;
      });
      eye.observe(p);
      body.prepend(p);
    },
    liveInput: (chunk) => {
      raw += chunk;
      if (!inputTimer) inputTimer = window.setTimeout(paintInput, inputWait);
    },
    clearLive: () => { discardPendingOutput(); clearTimeout(inputTimer); inputTimer = 0; out?.remove(); out = outputNode = drawInput = null; raw = ''; meta.textContent = ''; },
    setOutput: (text) => { discardPendingOutput(); if (!out) { out = h('pre', 'tool-out'); body.appendChild(out); } out.className = 'tool-out'; out.textContent = name.startsWith('mcp__') ? readableJson(text) : text; outputNode = null; },
    appendOutput: (chunk) => {
      pendingOutput = (pendingOutput + chunk).slice(-60000);
      if (!outputFrame) outputFrame = requestAnimationFrame(paintOutput);
    },
    setDiff: (diff) => {
      body.querySelector('.diff')?.remove();
      body.prepend(renderDiff(diff));
      meta.innerHTML = `${diff.isNew ? '<span>new</span>' : ''}<span class="a">+${Number(diff.added) || 0}</span><span class="d">−${Number(diff.removed) || 0}</span>`;
      file = diff.path;
      Object.assign(el.dataset, { path: diff.path || '', isNew: diff.isNew ? '1' : '', added: String(diff.added || 0), removed: String(diff.removed || 0) });
      if (file && !acts.querySelector('[data-file-act]') && S.project) {
        const o = h('button'); o.dataset.fileAct = '1'; o.innerHTML = icon('external', 'xs'); o.title = 'Open file'; o.onclick = () => Editor.openFile(file);
        const r = h('button'); r.dataset.fileAct = '1'; r.innerHTML = icon('diff', 'xs'); r.title = 'Review all session changes to this file'; r.onclick = () => Editor.openSessionDiff(file);
        acts.prepend(r, o);
      }
    },
    setSources: (list) => {
      body.querySelector('.sources')?.remove();
      const s = h('div', 'sources');
      for (const r of list) {
        let safeHref = '';
        try { const u = new URL(String(r?.url || '')); if (u.protocol === 'http:' || u.protocol === 'https:') safeHref = u.href; } catch { /* ignore */ }
        if (safeHref) { const a = h('a', '', r.title || safeHref); a.href = safeHref; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = safeHref; s.appendChild(a); }
        else { s.appendChild(h('span', '', String(r?.title || r?.url || ''))); }
      }
      body.appendChild(s);
    },
    addStep: (line) => {
      if (!steps) { steps = h('ul', 'steps'); body.prepend(steps); }
      steps.appendChild(h('li', '', line));
      meta.textContent = `${steps.childElementCount} steps`;
      body.scrollTop = body.scrollHeight;
    },
    setReport: (text) => { body.querySelector('.report')?.remove(); const r = h('div', 'report md'); renderMd(r, text, true, v.data.projectDir); body.appendChild(r); },
  };
  v.tools.set(id, c);
  return c;
}

/** An answer that is one line of JSON, with its lines; anything else as it is. */
function readableJson(text) {
  const s = String(text ?? '');
  if (!/^\s*[{[]/.test(s) || s.length > 200000) return s;
  try { return JSON.stringify(JSON.parse(s), null, 2).replace(/\\n/g, '\n'); } catch { return s; }
}

function openDiffCommentBox(container, afterEl, filePath, lineNo, lineText) {
  container.querySelectorAll('.diff-comment-box').forEach((n) => n.remove());
  const box = h('div', 'diff-comment-box');
  const loc = h('span', 'diff-comment-loc mono', `${filePath ? `@${filePath}` : 'line'}:${lineNo}`);
  const inp = h('input', 'diff-comment-input');
  inp.type = 'text';
  inp.placeholder = 'Write a note for DROPs to fix this spot…';
  const sendBtn = h('button', 'btn sm primary', 'Fix');
  sendBtn.type = 'button';
  const cancelBtn = h('button', 'btn sm ghost', 'Cancel');
  cancelBtn.type = 'button';
  const submit = () => {
    const note = inp.value.trim();
    if (!note) return;
    box.remove();
    const locRef = filePath ? `@${filePath}:${lineNo}` : `line ${lineNo}`;
    const snippet = String(lineText || '').trim();
    const msg = `Fix ${locRef}${snippet ? `\nLine: \`${snippet}\`` : ''}\nNote: ${note}`;
    if (typeof sendText === 'function') sendText(msg);
  };
  sendBtn.onclick = submit;
  cancelBtn.onclick = () => box.remove();
  inp.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    else if (e.key === 'Escape') { e.preventDefault(); box.remove(); }
  };
  box.append(loc, inp, sendBtn, cancelBtn);
  afterEl.after(box);
  inp.focus();
}

function renderDiff(diff) {
  const d = h('div', 'diff');
  for (const hk of diff.hunks) {
    d.appendChild(h('div', 'hh', hk.header));
    for (const l of hk.lines) {
      const row = h('div', 'ln' + (l.t === '+' ? ' a' : l.t === '-' ? ' d' : ''));
      row.innerHTML = `<span class="no">${esc(l.o ?? '')}</span><span class="no">${esc(l.n ?? '')}</span><span class="sg">${l.t === ' ' ? '' : l.t === '-' ? '−' : '+'}</span><span>${esc(l.s)}</span>`;
      const lineNo = l.n ?? l.o ?? '';
      if (lineNo !== '') {
        row.title = 'Click to write a note on this line for DROPs to fix';
        row.onclick = () => {
          if (window.getSelection()?.toString()) return;
          openDiffCommentBox(d, row, diff.path || '', lineNo, l.s);
        };
      }
      d.appendChild(row);
    }
  }
  if (diff.truncated) d.appendChild(h('div', 'more', '… diff truncated — open the review to see everything'));
  if (!diff.hunks.length) d.appendChild(h('div', 'more', 'No changes'));
  window.LiveCode.colourDiff(d, diff.path || '');
  return d;
}

// ---------- live events ----------
function onEvent(ev) {
  if (ev.type === 'settings-changed') { // the agent changed one: the window shows it at once
    S.settings = { ...S.settings, ...ev.settings };
    applyAppearance(S.settings); applySendKey(); window.applyI18n?.(S.settings.uiLanguage || 'en');
    return;
  }
  const v = S.views.get(ev.sessionId);
  if (!v) { if (ev.type === 'status' || ev.type === 'done' || ev.type === 'session-title') Panels.renderSessions(); return; }
  const cur = S.current === v.id;
  switch (ev.type) {
    case 'turn-start': {
      for (const b of v.el.querySelectorAll('.rc-action')) b.remove();
      v.data.activeRun = null; // the turn that was cut off is over, whatever the user wrote next
      v.activity = [];
      v.activityTurnIndex = ev.turnIndex;
      v.proof = [];
      if (cur) { Panels.renderToolActivity(); Panels.renderProof(true); Panels.renderProblemEvidence(); renderVerificationStatus(v); }
      v.browserAction = null;
      v.turnVerification = null;
      v.turnChangedPaths = new Set();
      v.turnSources = [];
      v.turnAnswerElements = [];
      v.turnSteps = 0;
      v.turnScreenshots = [];
      v.group = null;
      v._docCards = new Map();
      v.lastTurnIndex = ev.turnIndex;
      v.lastModelRequest = null;
      v.turnStartedAt = Date.now();
      v.turnEndedAt = null;
      const u = v.el.querySelector('.msg-user.pending');
      if (u) { u.classList.remove('pending'); u.querySelector('.tag')?.remove(); addRewind(v, u, ev.turnIndex); }
      v.data.title = ev.title;
      if (cur) $('#sessionTitle').textContent = chatName(ev.title);
      v.el.querySelector('.plan-cta')?.remove();
      Panels.renderSessions();
      if (cur) Panels.renderStatus();
      break;
    }
    case 'user-elsewhere': // written on the phone: the window shows it like a message of its own
      appendUser(v, ev.text, null);
      if (cur) autoScroll(v);
      break;
    case 'session-title':
      v.data.title = ev.title;
      if (cur) $('#sessionTitle').textContent = chatName(ev.title);
      Panels.renderSessions();
      break;
    case 'status':
      v.busy = ev.busy;
      setWorking(v, ev.busy);
      showFollowUpStates(v);
      if (ev.busy) { v.lastAborted = false; v.lastError = false; v.turnStartCost = v.data.usage.cost; v.turnStartOut = v.data.usage.output || 0; }
      if (cur) { updateComposer(); Panels.renderStatus(); Panels.renderPlan(); renderMissionBar(v); }
      Panels.markSession(v);
      Panels.renderTasks?.({ badgeOnly: true });
      if (S.lens === 'mission') Panels.renderMissionDeck?.();
      break;
    case 'task-started':
    case 'task-queued':
    case 'task-ended':
    case 'task-cancelled':
    case 'task-event': {
      // A message that waited in the queue: when it starts, it moves below the previous answer;
      // if it is cancelled, it says so.
      const u = ev.task_id && v.el.querySelector(`.msg-user[data-task="${CSS.escape(ev.task_id)}"]`);
      if (u && (ev.type === 'task-started' || ev.type === 'task-cancelled')) u.querySelector('.send-now')?.remove();
      if (u && ev.type === 'task-started') {
        u.querySelector('.tag')?.remove();
        delete u.dataset.sent; v.sentStates?.delete(ev.task_id); showFollowUpState(v, u);
        u.classList.add('pending'); // its turn-start adds the Rewind button
        v.group = null;
        place(v, u);
      } else if (u && ev.type === 'task-cancelled') {
        const t = u.querySelector('.tag');
        if (t) t.innerHTML = icon('x', 'xs') + 'Cancelled — not sent';
        delete u.dataset.sent; v.sentStates?.delete(ev.task_id); showFollowUpState(v, u);
      } else if (u && ev.type === 'task-ended' && ev.status === 'failed') {
        const tag = u.querySelector('.tag');
        if (tag && !tag.classList.contains('done')) {
          tag.setAttribute('role', 'status');
          tag.textContent = 'Failed to complete';
          tag.title = ev.error || '';
        }
      }
      if (ev.type === 'task-ended' && (ev.isBackground || v.data?.isBackground) && S.current !== ev.sessionId) {
        showBgDoneCard(ev);
      }
      Panels.renderTasks?.();
      if (cur) renderQueue();
      break;
    }
    case 'agent-split':
      Panels.renderSessions?.();
      Panels.renderTasks?.();
      break;
    case 'iteration-start':
      if (!v.group || !v.group.isConnected) v.group = makeAssistantGroup(v, true);
      v.blocks.clear();
      v.progressHost = null;
      setWorking(v, true, 'Thinking');
      break;
    case 'block-start': {
      const g = v.group || makeAssistantGroup(v, true);
      const rec = { type: ev.blockType, name: ev.name, text: '' };
      if (ev.blockType === 'server_tool_use' || isActivityBlock(ev.blockType, ev.name)) putNarrationInActivity(v, g);
      if (ev.blockType === 'text') {
        const activity = v.progressHost?.closest('.assistant') === g ? v.progressHost : null;
        rec.el = h('div', `md is-streaming ${activity ? 'step-note' : 'chat-answer'}`);
        v.turnAnswerElements?.push(rec.el);
        (activity || g).appendChild(rec.el);
        paintResponse(v, rec.el, '', false);
        setWorking(v, true, 'Writing');
      }
      else if (ev.blockType === 'thinking') { rec.el = thinkingEl('', true); rec.started = Date.now(); stepsHost(g).appendChild(rec.el); setWorking(v, true, 'Thinking'); }
      else if (ev.blockType === 'tool_use') {
        if (isActivityBlock(ev.blockType, ev.name) && ev.name !== 'todo_write') {
          rec.card = toolCard(v, ev.id, ev.name, g);
          rec.card.setStatus('composing'); rec.card.setSummary('');
        }
        setWorking(v, true, toolInfo(ev.name)[0]);
        if (ev.name?.startsWith('mcp__')) v.tools.get(ev.id)?.setSummary(summarize(ev.name));
      } else if (ev.blockType === 'server_tool_use') {
        rec.card = toolCard(v, ev.id, ev.name, g); rec.card.setStatus('running'); rec.card.collapse(true);
        v.lastWeb = rec.card;
        setWorking(v, true, ev.name === 'web_search' ? 'Searching the web' : 'Fetching');
      } else if (ev.blockType === 'web_search_tool_result') {
        v.progressHost = null;
        if (v.lastWeb) { v.lastWeb.setStatus('done'); if (ev.results) v.lastWeb.setSources(ev.results); }
        if (Array.isArray(ev.results)) v.turnSources?.push(...ev.results);
      } else if (ev.blockType === 'web_fetch_tool_result') {
        v.progressHost = null;
        v.lastWeb?.setStatus('done');
      }
      v.blocks.set(ev.index, rec);
      autoScroll(v);
      break;
    }
    case 'text-delta': {
      const r = v.blocks.get(ev.index); if (!r) break;
      r.text += ev.text;
      paintResponse(v, r.el, r.text);
      break;
    }
    case 'thinking-delta': {
      const r = v.blocks.get(ev.index); if (!r) break;
      r.text += ev.text;
      if (!r.pending) {
        r.pending = true;
        requestAnimationFrame(() => {
          r.pending = false;
          const body = $('.think-body', r.el);
          if (body) { body.textContent = r.text; body.scrollTop = body.scrollHeight; }
          const now = performance.now();
          if (!r.infoAt || now - r.infoAt >= 200) {
            r.infoAt = now;
            setThinkInfo(r.el, r.text, Math.round((Date.now() - (r.started || Date.now())) / 1000));
          }
          autoScroll(v);
        });
      }
      break;
    }
    case 'input-delta': { const r = v.blocks.get(ev.index); if (!r) break; r.text += ev.partial; if (r.card && r.type === 'tool_use') r.card.liveInput(ev.partial); if (r.type === 'tool_use' && !(performance.now() - r.labelAt < 250)) { r.labelAt = performance.now(); const doing = writingLabel(r.name, r.text); if (doing) setWorking(v, true, doing); } break; }
    case 'block-stop': {
      const r = v.blocks.get(ev.index); if (!r) break;
      if (r.type === 'text') paintResponse(v, r.el, r.text, true);
      else if (r.type === 'thinking') {
        r.el.classList.remove('is-live');
        setThinkInfo(r.el, r.text, Math.round((Date.now() - (r.started || Date.now())) / 1000));
        if (!r.el.dataset.userToggled) r.el.open = false;
        if (!r.text.trim()) r.el.remove();
      }
      else if (r.type === 'server_tool_use' && r.card) { try { const inp = JSON.parse(r.text || '{}'); r.card.setSummary(inp.query || inp.url || ''); } catch { /* partial */ } }
      else if (r.type === 'tool_use') v.progressHost = null;
      setWorking(v, true, 'Working');
      break;
    }
    case 'tool-start': {
      if (ev.name === 'todo_write' || ev.name === 'wrap_up' || ev.name === 'mark_chapter') break;
      v.turnSteps = (v.turnSteps || 0) + 1;
      if (ev.name === 'browser') {
        beginBrowserAction(v, ev);
        if (cur) renderBrowserActivity(v);
      }
      let c = v.tools.get(ev.id);
      if (!c) c = toolCard(v, ev.id, ev.name, v.group);
      c.clearLive();
      // "step_3d: Build the board" is a plan step: its id means nothing to the user.
      const summary = ev.name === 'task' ? String(ev.summary || '').replace(/^[\w-]+: (?=\S)/, '')
        : ev.name === 'delete_file' ? String(ev.summary || '').replace(/^delete /, '') : ev.summary;
      c.setSummary((!ev.mcp && summary) || summarize(ev.name, ev.input));
      c.setStatus('running');
      if (isShellTool(ev.name) || ev.name === 'start_process') c.setCommand(ev.input.command);
      if (ev.mcp) c.setInput(ev.input);
      if (ev.diff) c.setDiff(ev.diff);
      {
        const rawPath = ev.input?.path || ev.input?.file || ev.diff?.path;
        if (rawPath && typeof rawPath === 'string' && ev.name !== 'list_dir' && ev.name !== 'glob') {
          const root = (S.project || '').replace(/\\/g, '/').replace(/\/+$/, '');
          let rel = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
          if (root && rel.toLowerCase().startsWith(root.toLowerCase() + '/')) rel = rel.slice(root.length + 1);
          if (rel && rel !== '.') {
            v.activeFiles = v.activeFiles || new Map();
            v.recentFiles = v.recentFiles || new Map();
            const mode = ['edit_file', 'write_file', 'multi_edit', 'apply_patch', 'delete_file'].includes(ev.name) ? 'edit' : 'read';
            const entry = v.activeFiles.get(rel) || { mode, ids: new Set() };
            if (mode === 'edit') entry.mode = 'edit';
            entry.ids.add(ev.id);
            v.activeFiles.set(rel, entry);
            v.recentFiles.set(rel, { mode: entry.mode, at: Date.now() });
            if (v.recentFiles.size > 5) {
              const oldest = v.recentFiles.keys().next().value;
              v.recentFiles.delete(oldest);
            }
            if (cur) Panels.refreshTreeMarks({ expand: true });
          }
        }
      }
      if (cur) {
        // A file address is refused, so there is no page to show: the empty panel covered the chat.
        const noPage = ev.name === 'browser' && ev.input?.action === 'open' && !/^https?:/i.test(String(ev.input.url || ''));
        if (ev.name === 'browser') { if (!noPage) Panels.switchTab('browser', { auto: true }); }
        else if ($('#browserBody').hidden || (!v.browserFrame?.data && !v.previewStatus)) {
          if (isShellTool(ev.name) || ev.name === 'start_process') Panels.switchTab('terminal', { auto: true });
          else if (['edit_file', 'write_file', 'multi_edit', 'apply_patch'].includes(ev.name)) Panels.switchTab('changes', { auto: true });
        }
      }
      {
        const what = String(summary || '').replace(/\s+/g, ' ').slice(0, 60);
        setWorking(v, true, isShellTool(ev.name) ? (what ? `Running ${what}` : 'Running a command') : ev.mcp ? mcpWords(ev.name).join(': ') : ev.name === 'task' ? (what ? `Sub-agent: ${what}` : 'Sub-agent working') : what ? `${{ write_file: 'Writing', edit_file: 'Editing', multi_edit: 'Editing', delete_file: 'Deleting' }[ev.name] || toolInfo(ev.name)[0]} ${what}` : toolInfo(ev.name)[0]);
      }
      break;
    }
    case 'sub-step': {
      v.tools.get(ev.id)?.addStep(ev.line);
      if (ev.file && typeof ev.file === 'string') {
        const root = (S.project || '').replace(/\\/g, '/').replace(/\/+$/, '');
        let rel = ev.file.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
        if (root && rel.toLowerCase().startsWith(root.toLowerCase() + '/')) rel = rel.slice(root.length + 1);
        if (rel && rel !== '.') {
          v.recentFiles = v.recentFiles || new Map();
          v.recentFiles.set(rel, { mode: ev.mode === 'edit' ? 'edit' : 'read', at: Date.now() });
          if (v.recentFiles.size > 5) v.recentFiles.delete(v.recentFiles.keys().next().value);
          if (cur) Panels.refreshTreeMarks({ expand: true });
        }
      }
      break;
    }
    case 'tool-running': v.tools.get(ev.id)?.setStatus('running'); break;
    case 'tool-output': v.tools.get(ev.id)?.appendOutput(ev.chunk); break;
    // A step DROPs takes itself before the model works, in words.
    case 'doing': if (v.busy) setWorking(v, true, ev.text); break;
    case 'mcp-call-start': {
      v.activeMcpCall = { id: ev.id, started: Date.now() };
      setWorking(v, true, mcpWords(ev.name ? `mcp__${v.tools.get(ev.id)?.name.split('__')[1] || ''}__${ev.name}` : '').join(': '));
      break;
    }
    case 'tool-end': {
      if (v.activeMcpCall?.id === ev.id) {
        v.activeMcpCall = null;
        if (v.busy) setWorking(v, true);
      }
      if (ev.step) {
        (v.activity ||= []).push(ev.step);
        if (v.activity.length > 200) v.activity.shift();
        if (cur) {
          Panels.renderToolActivity();
          if (!ev.step.ok) { Panels.renderProblemEvidence(); renderVerificationStatus(v); }
        }
      }
      const c = v.tools.get(ev.id);
      v.waiting.delete(ev.id);
      if (c?.name === 'browser') {
        const entry = v.browserSteps?.findLast((step) => step.id === ev.id);
        if (entry) {
          entry.state = ev.denied ? 'blocked' : ev.ok ? 'completed' : 'failed';
          if (cur) { renderPreviewStatus(v); renderBrowserActivity(v); }
        }
      }
      if (v.activeFiles?.size) {
        let removed = false;
        for (const [p, entry] of v.activeFiles) {
          if (entry.ids.delete(ev.id) && !entry.ids.size) {
            v.activeFiles.delete(p);
            removed = true;
          }
        }
        if (cur && removed) Panels.refreshTreeMarks();
      }
      if (!c) break;
      removePendingPrompt(v, ev.id);
      const toolStatus = ev.denied ? 'denied' : ev.ok ? 'done' : 'error';
      c.setStatus(toolStatus);
      c.setDuration(ev.step?.durationMs);
      if (ev.diff && ev.ok) {
        v.turnVerification = null;
        if (ev.diff.path) v.turnChangedPaths?.add(ev.diff.path);
      }
      if (isShellTool(c.name) || ['start_process', 'apply_patch'].includes(c.name)) v.turnVerification = null;
      if (c.name === 'verify_build' && ev.output) v.turnVerification = { card: c, status: toolStatus };
      if (c.name === 'task') { if (ev.ok) c.setReport(ev.output); else c.setOutput(ev.output); }
      else if (ev.diff && ev.ok) { c.body.querySelectorAll('.tool-out:not(.cmd)').forEach((x) => x.remove()); const note = (ev.output.match(/Diagnostics:[\s\S]*/) || [])[0]; if (note) c.setOutput(note); }
      else c.setOutput(ev.output);
      if (Array.isArray(ev.sources)) { c.setSources(ev.sources); v.turnSources?.push(...ev.sources); }
      if (ev.images) c.setImages(ev.images);
      if (ev.screenshotLabel) rememberScreenshot(v, ev.screenshotLabel, ev.images?.[0]?.source, ev.screenshotComparisonId);
      if (ev.diff && ev.ok) Editor.reloadFile(ev.diff.path);
      if (ev.checkpointId && ev.ok && typeof api?.checkpointsRestore === 'function') {
        const undoBtn = h('button', 'btn ghost sm tool-cp-undo');
        undoBtn.textContent = 'Undo edit';
        undoBtn.title = 'Restore file to pre-action checkpoint';
        undoBtn.onclick = async (e) => {
          e.stopPropagation();
          undoBtn.disabled = true;
          try {
            const res = await api.checkpointsRestore(v.id, S.project, ev.checkpointId);
            if (res?.ok) {
              toast(`Checkpoint restored (${res.rel})`);
              if (res.rel) Editor.reloadFile?.(res.rel);
              undoBtn.textContent = 'Restored';
            }
          } catch (err) {
            toast(`Restore failed: ${err.message || err}`);
            undoBtn.disabled = false;
          }
        };
        c.el.querySelector('.tool-head')?.appendChild(undoBtn);
      }
      if (ev.ok && ['write_file', 'edit_file', 'multi_edit', 'apply_patch', 'generate_wiki'].includes(c.name)) {
        const docPath = ev.diff?.path || c.el?.dataset?.path;
        if (docPath && /\.(md|markdown|mdx|docx|xlsx|pdf)$/i.test(docPath)) {
          renderDocArtifact(v, {
            path: docPath,
            isNew: !!ev.diff?.isNew,
            added: ev.diff?.added || 0,
            removed: ev.diff?.removed || 0,
          });
        }
      }
      c.collapse(ev.ok);
      Panels.markSession(v);
      if (cur) {
        renderMissionBar(v);
        if (['read_file', 'write_file', 'edit_file', 'multi_edit'].includes(c.name) && $('#mapBody') && !$('#mapBody').hidden) Panels.renderMap?.();
      }
      break;
    }
    case 'permission': showPermission(v, ev); break;
    case 'question': showQuestion(v, ev); break;
    case 'todos': {
      const follows = (v.data.todos || []).some(isUserFollowUp) || ev.todos.some(isUserFollowUp);
      v.data.todos = ev.todos;
      if (ev.removedPlanItems) v.data.removedPlanItems = ev.removedPlanItems;
      renderTaskCard(v);
      showFollowUpStates(v);
      if (follows && v.data.plan) renderPlanArtifact(v, v.data.plan);
      if (cur) { Panels.renderPlan(); renderMissionBar(v); }
      break;
    }
    case 'plan-updated': {
      v.data.plan = ev.plan;
      renderTaskCard(v);
      renderPlanArtifact(v, ev.plan);
      if (cur) { Panels.renderPlan(); renderMissionBar(v); renderVerificationStatus(v); }
      break;
    }
    case 'predict-ready': {
      if (ev.prediction) renderGhostPrediction(v, ev.prediction);
      break;
    }
    case 'chapter': {
      place(v, chapterEl(ev.id, ev.title, ev.summary));
      v.group = null;
      if (cur) renderToc(v);
      break;
    }
    case 'preview-status': {
      if (['building', 'updating'].includes(ev.state) && v.previewStatus?.state !== ev.state) {
        v._userHidPreviewStage = false;
      }
      v.previewStatus = ev;
      if (Array.isArray(ev.pages) && ev.pages.length) v.previewPages = ev.pages;
      if (cur) {
        ensureBrowserStageOpen(v, { previewPopup: ['building', 'updating', 'live'].includes(ev.state) });
        renderBrowserPane(v, true);
      }
      break;
    }
    case 'visual': {
      v.el.querySelector(`[data-visual="${CSS.escape(ev.id)}"]`)?.remove();
      place(v, visualEl(ev.id, ev.title, ev.html, true));
      v.group = null;
      break;
    }
    case 'files':
      v.el.querySelector(`[data-files="${CSS.escape(ev.id)}"]`)?.remove();
      place(v, filesEl(v, ev.id, ev));
      v.group = null;
      break;
    case 'visual-gone': v.el.querySelector(`[data-visual="${CSS.escape(ev.id)}"]`)?.remove(); break;
    case 'page-pictures':
      for (const p of ev.pictures || []) rememberScreenshot(v, p.label, p.source, p.comparisonId);
      break;
    case 'browser-frame': {
      v.browserFrame = ev;
      if (Array.isArray(ev.pages) && ev.pages.length) v.previewPages = ev.pages;
      if (ev.livePreview) {
        v.previewStatus = { state: 'live', file: ev.file, url: ev.url, at: ev.at };
        v._animateNextFrame = true;
      } else {
        v.previewStatus = null;
      }
      if (ev.livePreview || v.browserAction?.state !== 'running') {
        recordBrowserActivity(v, { step: ev.step, url: ev.url });
      }
      if (cur) {
        ensureBrowserStageOpen(v, { previewPopup: !!ev.livePreview });
        renderBrowserPane(v, true);
      }
      break;
    }
    case 'wrap-up': {
      v.el.querySelectorAll('.wrapup button').forEach((b) => { b.disabled = true; });
      v.pendingWrapUp = { recap: ev.recap, ask: ev.ask, options: ev.options };
      break;
    }
    case 'changes': {
      v.data.changes = ev.changes;
      if (ev.path) { v.turnChangedPaths?.add(ev.path); v.turnVerification = null; }
      if (cur) { Panels.renderChanges(); Panels.refreshTreeMarks(); Panels.refreshTreeSoon?.(); Panels.refreshGitSoon(); renderMissionBar(v); if ($('#mapBody') && !$('#mapBody').hidden) Panels.renderMap?.(); }
      if (S.lens === 'mission') Panels.renderMissionDeck?.();
      break;
    }
    case 'requirements': v.data.requirements = ev.requirements; if (cur) { Panels.renderPlan(); renderMissionBar(v); } break;
    case 'verification': {
      v.data.verificationChecks = ev.checks;
      if (v === currentView()) { Panels.renderChecks(); window.Shell.refresh(); }
      v.data.unresolvedIssues = ev.issues;
      for (const id of ev.recovered || []) {
        const original = v.tools.get(id);
        original?.el.classList.add('recovered');
        if (v.data.toolMeta?.[id]) v.data.toolMeta[id].recovered = true;
      }
      if (cur) { renderVerificationStatus(v); Panels.renderToolActivity(); Panels.renderProblemEvidence(); }
      break;
    }
    case 'answer-superseded':
      supersedeAnswers(v.group, [...v.blocks.values()].filter((b) => b.type === 'text' && b.el?.classList.contains('chat-answer')).map((b) => b.el));
      break;
    case 'verify-scorecard': {
      if (v.busy && !ev.drawNow) { v.turnScore = ev; break; }
      // Only what needs a look: a clean result is not news. The full result is in Details.
      const card = h('div', 'verify-pill');
      const warn = (text) => {
        const b = h('button', 'verify-pill-item warn', text);
        b.type = 'button'; b.title = 'Open Problems'; b.onclick = () => Panels.switchTab?.('problems');
        card.append(b);
      };
      if (ev.redTeamFindings) warn(`Security check: ${ev.redTeamFindings} issue${ev.redTeamFindings === 1 ? '' : 's'}`);
      if (ev.contractViolations) warn(`Contracts: ${ev.contractViolations} issue${ev.contractViolations === 1 ? '' : 's'}`);
      if (ev.criticMode === 'unavailable' || ev.gateVerdict === 'unavailable') card.append(h('span', 'verify-pill-item warn', 'Independent check unavailable'));
      if (!card.childElementCount) break;
      place(v, card);
      autoScroll(v);
      break;
    }
    case 'gate-verdict': {
      if (ev.escalated) {
        const box = h('div', 'gate-escalation-card');
        box.innerHTML = `<div class="ge-head"><strong>Cross-Model Gate Escalation</strong></div>`
          + `<div class="ge-cols"><div class="ge-col"><div class="ge-lbl">Worker</div><div class="ge-val"></div></div>`
          + `<div class="ge-col"><div class="ge-lbl">Critic</div><div class="ge-val"></div></div></div>`;
        const cols = box.querySelectorAll('.ge-val');
        if (cols[0]) cols[0].textContent = ev.workerClaim || ev.workerModel || '';
        if (cols[1]) cols[1].textContent = ev.criticFindings || ev.criticModel || '';
        place(v, box);
        autoScroll(v);
      }
      break;
    }
    case 'usage':
      v.data.usage = ev.usage;
      if (cur) {
        Panels.renderUsage();
        renderContextMeter();
        updateCtx();
        Panels.renderStatus();
        if (document.body.classList.contains('details-open') && !$('#planBody').hidden) Panels.renderPlan();
      }
      break;
    case 'notice': {
      if (ev.planBlocked || ev.onCard) break;
      const msg = String(ev.message || '');
      // DROPs sending the agent back to work is its own business; a short wait shows on the working line.
      if (ev.internal) break;
      if (ev.skill) {
        const line = h('div', 'memory-note');
        line.innerHTML = `${icon('bookmark', 'xs')}<span></span><button type="button" class="link">See skills</button>`;
        $('span', line).textContent = msg;
        $('button', line).onclick = () => window.PluginsUI.openPlugins('skills');
        place(v, line);
        break;
      }
      if (ev.memory) {
        const line = h('div', 'memory-note');
        line.innerHTML = `${icon('bookmark', 'xs')}<span></span><button type="button" class="link">See memory</button>`;
        $('span', line).textContent = 'Added to memory'; line.title = ev.memory;
        $('button', line).onclick = () => lessonsBox();
        (v.group || makeAssistantGroup(v)).appendChild(line);
        break;
      }
      if (ev.transient) { if (v.busy) setWorking(v, true, msg.replace(/[.…]+$/, '')); break; }
      // The result card says it when the turn ends; without a card it is drawn then.
      if (ev.label && v.busy && !ev.drawNow) { (v.turnLabels ||= []).push(ev); break; }
      if (ev.label) {
        const note = h('div', 'md chat-answer');
        if (v.el.querySelector('.md.is-streaming:not(.inline-reply .md)')) note.classList.add('turn-tail-pending');
        renderMd(note, ev.label, true, v.data.projectDir);
        (v.group || makeAssistantGroup(v)).appendChild(note);
        break;
      }
      const key = /(?:switching to|falling back to)\s+\S+/i.test(msg)
        ? 'switch-notice'
        : `notice:${msg.replace(/\d+/g, '#')}`;
      upsertNotice(v, key, 'info', msg);
      break;
    }
    case 'model-request': {
      v.activeModelRequests ||= new Map();
      if (ev.phase === 'ended') {
        v.activeModelRequests.delete(ev.id);
        if (ev.activity === 'Response' || !v.lastModelRequest) v.lastModelRequest = ev;
      } else {
        v.activeModelRequests.set(ev.id, ev);
        // The retry is under way: the line no longer says it will start in two seconds.
        if (ev.phase === 'requesting' && v.busy && /Trying again in/.test(v.workLabel || '')) setWorking(v, true, 'Thinking');
      }
      if (cur) Panels.renderStatus();
      break;
    }
    case 'model-switched': v.data.model = ev.model; if (cur) { $('#modelSel').value = ev.model; syncPills(); } toast(`Switched to ${ev.model}`); break;
    case 'steer-queued': {
      if (ev.taskId && ev.followUpId && ev.quiet) {
        (v.followUpOf ||= new Map()).set(ev.taskId, ev.followUpId);
        showFollowUpStates(v);
      } else if (ev.quiet) noteSentState(v, ev.taskId, 'waiting');
      if (!ev.taskId || ev.quiet) break;
      const existing = v.el.querySelector(`.msg-user[data-task="${CSS.escape(ev.taskId)}"]`);
      const tag = existing?.querySelector('.tag') || $('.msg-user:not([data-task]) .tag.steer:not(.done)', v.el);
      if (tag && !tag.classList.contains('done')) {
        tag.closest('.msg-user').dataset.task = ev.taskId;
        tag.classList.add('steer');
        tag.setAttribute('role', 'status');
        tag.innerHTML = icon('zap', 'xs') + 'Waiting for the next agent step';
      }
      break;
    }
    case 'permission-expired': {
      // The agent no longer waits on this prompt (stopped, timed out, or answered by a typed message):
      // a card left on screen would take clicks that do nothing.
      const item = (v.pendingPrompts || []).find((x) => x.reqId === ev.reqId);
      const toolId = ev.toolId || item?.toolId;
      if (toolId) { removePendingPrompt(v, toolId); v.waiting.delete(toolId); Panels.markSession(v); }
      $$('.bg-approval').forEach((c) => { if (c.dataset.reqId === ev.reqId) c.remove(); });
      if (ev.reason === 'timeout' && item) place(v, h('div', 'notice', 'Approval expired. The action can be requested again if still needed.'));
      break;
    }
    case 'steer-delivered':
    case 'steer-returned':
    case 'steer-resend': {
      for (const id of ev.taskIds || []) {
        if (!id) continue;
        if (v.sentStates?.has(id)) noteSentState(v, id, { 'steer-delivered': 'read', 'steer-resend': 'later' }[ev.type] || 'back');
        const tag = v.el.querySelector(`.msg-user[data-task="${CSS.escape(id)}"] .tag.steer`);
        if (tag) applySteerStatus(tag, ev.type);
        else {
          const early = v.earlySteerStatus ||= new Map();
          early.set(id, ev.type);
          if (early.size > 50) early.delete(early.keys().next().value);
        }
      }
      if (ev.type === 'steer-returned') {
        if (cur) { const t = $('#input'); t.value = (t.value.trim() ? t.value.trim() + '\n\n' : '') + ev.text; autosize(); updateComposer(); t.focus(); }
        toast(ev.error ? 'Your message could not be sent: it is back in the box' : 'Stopped before the agent read your message: it is back in the box');
      }
      break;
    }
    case 'queue-updated': {
      const u = ev.steeredTask && v.el.querySelector(`.msg-user[data-task="${CSS.escape(ev.steeredTask)}"]`);
      u?.querySelector('.send-now')?.remove();
      renderQueue();
      break;
    }
    case 'inline-start': {
      const replies = v.data.inlineExchanges ||= [];
      if (!replies.some((reply) => reply.replyId === ev.replyId)) {
        replies.push({ replyId: ev.replyId, prompt: ev.prompt, images: ev.images, turnIndex: ev.turnIndex, messageOffset: ev.messageOffset });
      }
      (v.activeInlineIds ||= new Set()).add(ev.replyId);
      if (!v.inlineReplies) v.inlineReplies = new Map();
      let entry = v.inlineReplies.get(ev.replyId);
      if (!entry) {
        entry = createInlineReply(ev.prompt, ev.images || []);
        const { wrap } = entry;
        wrap.dataset.inlineId = ev.replyId;
        const user = ev.queuedTaskId && v.el.querySelector(`.msg-user[data-task="${CSS.escape(ev.queuedTaskId)}"]`);
        const tag = user?.querySelector('.tag');
        if (user) {
          if (tag) { tag.setAttribute('role', 'status'); tag.textContent = 'Answering now'; }
          user.after(wrap);
        } else {
          appendUser(v, ev.prompt, null, ev.images || []);
          place(v, wrap);
        }
        entry.tag = tag;
        v.inlineReplies.set(ev.replyId, entry);
      }
      break;
    }
    case 'inline-delta': {
      const entry = v.inlineReplies?.get(ev.replyId);
      if (!entry) break;
      entry.text += ev.text || '';
      paintResponse(v, entry.md, entry.text);
      break;
    }
    case 'inline-done': {
      v.activeInlineIds?.delete(ev.replyId);
      if (ev.handedOver) v.data.inlineExchanges = (v.data.inlineExchanges || []).filter((reply) => reply.replyId !== ev.replyId);
      const savedReply = v.data.inlineExchanges?.find((reply) => reply.replyId === ev.replyId);
      if (savedReply) Object.assign(savedReply, { text: ev.text, error: ev.error, partial: ev.partial });
      const entry = v.inlineReplies?.get(ev.replyId);
      if (!entry) break;
      v.inlineReplies.delete(ev.replyId);
      if (ev.handedOver) {
        const message = entry.wrap.previousElementSibling;
        entry.tag?.remove();
        entry.wrap.remove();
        if (message?.classList.contains('msg-user')) {
          message.dataset.task = ev.taskId;
          // Neither a plan step nor on its way to the running task: it waits for its own turn.
          if (message.dataset.sent && !v.followUpOf?.has(ev.taskId) && !v.sentStates?.has(ev.taskId)) noteSentState(v, ev.taskId, 'later');
          showFollowUpState(v, message);
        }
        break;
      }
      if (cur) announceChat(ev.error ? 'Quick reply failed.' : 'Quick reply ready.');
      const asked = entry.wrap.previousElementSibling;
      if (asked?.matches('.msg-user[data-sent]')) {
        if (ev.error) delete asked.dataset.sent; else asked.dataset.sent = 'answered';
        showFollowUpState(v, asked);
      }
      if (ev.error) {
        showInlineReplyError(v, entry, ev.error, ev.partial || entry.text);
      } else {
        entry.tag?.remove();
        paintResponse(v, entry.md, ev.text, true);
      }
      if (ev.saveError) place(v, noticeEl('alert', ev.saveError));
      if (v.busy) {
        if (v.taskCard?.isConnected) place(v, v.taskCard);
        setWorking(v, true, v.workLabel || 'Working');
      }
      autoScroll(v);
      break;
    }
    case 'compact-start': setWorking(v, true, 'Compacting context'); break;
    case 'compacted': {
      v.data.usage = ev.usage || v.data.usage;
      if (cur) { updateCtx(); Panels.renderUsage(); }
      break;
    }
    case 'proc': Panels.onProc(v, ev); break;
    case 'error': {
      // Keep the reason (first line, short) so the status strip can say what went wrong.
      v.lastError = String(ev.message || '').split('\n')[0].trim().slice(0, 140) || 'The last reply ended with an error';
      if (cur) Panels.renderStatus();
      const e = h('div', 'err-card');
      e.setAttribute('role', 'status');
      const row = h('div', 'err-card-row');
      row.innerHTML = icon('alert');
      row.append(h('span', 'grow err-summary', friendlyErrorSummary(ev.message)));
      const detailsBtn = h('button', 'ui-text-btn err-details-btn', 'Show details');
      detailsBtn.type = 'button';
      detailsBtn.setAttribute('aria-expanded', 'false');
      const rawPre = h('pre', 'err-raw t-mono', ev.message || '');
      rawPre.hidden = true;
      detailsBtn.onclick = () => {
        rawPre.hidden = !rawPre.hidden;
        detailsBtn.setAttribute('aria-expanded', String(!rawPre.hidden));
        detailsBtn.textContent = rawPre.hidden ? 'Show details' : 'Hide details';
      };
      row.appendChild(detailsBtn);
      const prompt = v.turnPrompts?.get(v.lastTurnIndex);
      if (prompt) {
        const retry = h('button', 'ui-text-btn', 'Restore draft');
        retry.type = 'button'; retry.onclick = () => restoreComposerPrompt(v, prompt);
        row.appendChild(retry);
      }
      if (ev.action === 'ollama-download') { const b = h('button', 'btn sm primary'); b.innerHTML = icon('download', 'xs') + 'Download a free local model'; b.onclick = () => Panels.openSettings('models'); row.appendChild(b); }
      else if (ev.needsKey) { const b = h('button', 'btn sm', 'Open settings'); b.onclick = () => Panels.openSettings('providers'); row.appendChild(b); }
      e.append(row, rawPre);
      place(v, e);
      break;
    }
    case 'done': {
      if (!ev.result) {
        for (const held of [...(v.turnLabels || []), v.turnScore].filter(Boolean)) onEvent({ ...held, sessionId: v.id, drawNow: true });
      }
      v.turnLabels = []; v.turnScore = null;
      if (!ev.quiet && v.activityTurnIndex >= 0 && v.activity.length) {
        v.activityTurns.set(v.activityTurnIndex, v.activity.slice());
        if (cur) Panels.renderToolActivity();
      }
      if (Array.isArray(ev.proof)) {
        v.proof = ev.proof;
        if (cur) { Panels.renderProof(false); Panels.renderProblemEvidence(); }
      }
      v.busy = false;
      v.turnEndedAt = Date.now();
      v.lastAborted = !!ev.aborted;
      for (const entry of v.browserSteps || []) {
        if (entry.state === 'running') entry.state = ev.aborted ? 'stopped' : 'incomplete';
      }
      if (cur) renderBrowserActivity(v);
      setWorking(v, false);
      for (const el of v.el.querySelectorAll('.md.is-streaming')) {
        if (el.closest('.inline-reply')) continue;
        const tw = responsePaints.get(el);
        if (tw && !tw.streamEnded) paintResponse(v, el, tw.buffer || '', true);
      }
      for (const el of v.el.querySelectorAll('.thinking.is-live')) el.classList.remove('is-live');
      settleSteps(v.el.querySelectorAll('.step-group.live'), (v.turnAnswerElements || []).some((el) => el.classList.contains('chat-answer')
        && (responsePaints.get(el)?.buffer || el.textContent).trim()));
      for (const el of v.el.querySelectorAll('.is-turn-live')) el.classList.remove('is-turn-live');
      renderTaskCard(v);
      // Finished while you were looking at another session: mark it unread in the sidebar.
      if (S.current !== v.id) (S.unread ||= new Set()).add(v.id);
      v.waiting.clear();
      appendTurnScreenshots(v);
      if (!ev.quiet) {
        const spent = v.data.usage.cost - v.turnStartCost;
        const secs = v.started ? Math.round((Date.now() - v.started) / 1000) : 0;
        const f = turnFooterMetrics({ at: Date.now(), seconds: secs, cost: spent, context: v.data.usage.context, costUnknown: v.data.usage.costUnknown });
        const written = v.turnAnswerElements || [];
        const answered = written.filter((element) => element.classList.contains('chat-answer'));
        // A stopped or failed turn has no final answer: what the agent wrote on the way can still be copied.
        const responseParts = (answered.length ? answered : written)
          .map(writtenText).filter((text) => text.trim());
        const lastTurn = v.lastTurnIndex ?? v.data.turns.length - 1;
        v.holdTail = !!v.el.querySelector('.md.is-streaming:not(.inline-reply .md)');
        if (ev.emptyResponse) place(v, emptyResponseEl(v, v.turnPrompts?.get(lastTurn)));
        if (ev.result) {
          if (v.data.turns[lastTurn]) v.data.turns[lastTurn].result = ev.result;
          place(v, resultCard(v, ev.result, ev.aborted ? null : v.pendingWrapUp, true));
        } else if (!ev.aborted) turnEvidenceChips(v, {
          changes: v.turnChangedPaths?.size || 0,
        });
        if (ev.aborted && !ev.result && v.turnChangedPaths?.size) {
          const review = h('button', 'btn-review-solid', 'Review changes');
          review.onclick = () => openSessionChanges(v);
          f.appendChild(review);
        }
        place(v, responseFooter(v, lastTurn, responseParts, f, v.turnSources, v.activity));
        // An order that was spoken gets a spoken answer; the same button ends it.
        if (v.spokenOrder && cur && !ev.aborted) f.querySelector('.speak-btn')?.click();
        v.spokenOrder = false;
        if (cur) announceChat(ev.aborted ? 'Task stopped.' : v.lastError ? 'The response ended with an error.' : 'DROPs responded.');
        // The next-step box goes last, after the answer and its footer (skip when stopped by user).
        if (ev.aborted && v.taskCard) { v.taskCard.remove(); v.taskCard = null; }
        if (!ev.aborted && v.pendingWrapUp && !ev.result) { place(v, wrapUpCard(v, v.pendingWrapUp, true)); }
        if (v.holdTail) {
          v.holdTail = false;
          clearTimeout(v.tailTimer);
          v.tailTimer = setTimeout(() => { for (const el of v.el.querySelectorAll('.turn-tail-pending')) el.classList.remove('turn-tail-pending'); }, 15000);
          revealTurnTail(v);
        }
        v.pendingWrapUp = null;
        v.started = null;
        maybePlanCta(v);
        if (!ev.aborted && S.bitPending?.project === S.project && S.bitPending?.sessionId === v.id && !S.bit?.installed) {
          Panels.activateOrCheckBit?.({ fromArmed: true });
        }
        if (!ev.aborted) {
          const answer = (v.turnAnswerElements || []).filter((element) => element.classList.contains('chat-answer') && element.textContent.trim()).at(-1);
          const bn = S.settings.uiLanguage === 'bn';
          const status = v.lastError
            ? (bn ? 'কাজটি শেষ করতে পারেনি।' : 'The task ended with an error.')
            : ev.emptyResponse
              ? (bn ? 'কোনো উত্তর পাওয়া যায়নি।' : 'No reply was received.')
              : (bn ? 'DROPs উত্তর দিয়েছে।' : 'DROPs responded.');
          notifyDesktop(v.data.title, v.lastError ? status : answer?.textContent.trim() || status, v.id, true, true);
        }
      }
      Panels.markSession(v);
      Panels.renderSessions();
      if (cur) { updateComposer(); Panels.renderStatus(); Panels.refreshGitSoon(); Panels.renderPlan(); renderMissionBar(v); renderVerificationStatus(v); updateFloatIsland(); }
      if (S.lens === 'mission') Panels.renderMissionDeck?.();
      break;
    }
  }
}

function announceChat(message) {
  const status = $('#chatAnnouncement');
  if (status) status.replaceChildren(document.createTextNode(message));
}

function turnFooterMetrics(metrics) {
  const footer = h('div', 'turn-footer');
  if (!metrics) return footer;
  footer.appendChild(h('span', 'tf-metrics', [
    metrics.at > 0 && messageTime(metrics.at),
    metrics.seconds > 0 && fmtElapsed(metrics.seconds * 1000),
    (!metrics.costUnknown || metrics.cost) && fmtCost(metrics.cost),
    Number.isFinite(metrics.context) && `${fmtTok(metrics.context)} context`,
  ].filter(Boolean).join(' · ')));
  return footer;
}

/** The Markdown of a reply on screen. Once its typing ends the text belongs to the body inside it, not to the reply itself. */
function writtenText(md) {
  const paint = responsePaints.get(md);
  const body = md.querySelector(':scope > .tw-body');
  return paint?.buffer ?? paint?.text ?? renderedMarkdown.get(md) ?? (body && renderedMarkdown.get(body)) ?? md.textContent ?? '';
}

let quietNow = null; // ends what is being read aloud

/** Reads an answer aloud, or ends it when this button is already reading. */
function readAloud(button, written) {
  const same = button.classList.contains('speaking');
  quietNow?.();
  if (same) return;
  const look = (on) => {
    button.classList.toggle('speaking', on);
    button.innerHTML = icon(on ? 'square' : 'volume', 'xs');
    button.setAttribute('aria-label', on ? 'Stop reading aloud' : 'Read response aloud');
  };
  const synth = window.speechSynthesis;
  let sound = null, url = '', over = false;
  const end = () => {
    if (over) return;
    over = true; quietNow = null;
    synth?.cancel(); sound?.pause();
    if (url) URL.revokeObjectURL(url);
    look(false);
  };
  const text = written.replace(/```[\s\S]*?```/g, ' code block ').replace(/`([^`]+)`/g, '$1').trim();
  const isBangla = (text.match(/[\u0980-\u09FF]/g) || []).length * 2 > (text.match(/[a-z]/gi) || []).length;
  const lang = isBangla ? 'bn' : 'en';
  const voice = (synth?.getVoices?.() || []).find((vo) => vo.lang?.toLowerCase().startsWith(lang));
  quietNow = end; look(true);
  // Without a Bangla voice the system says nothing and reports that it has finished.
  if (isBangla && !voice) {
    api.speakAloud(written).then((got) => {
      if (over) return;
      if (!got?.ok) { end(); toast(got?.error || 'This answer could not be read aloud.'); return; }
      url = URL.createObjectURL(new Blob([Uint8Array.from(atob(got.base64), (c) => c.charCodeAt(0))], { type: got.mimeType }));
      sound = new Audio(url); sound.onended = end; sound.onerror = end;
      return sound.play();
    }).catch((error) => { if (!over) { end(); toast(error?.message || 'This answer could not be read aloud.'); } });
    return;
  }
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') { end(); toast('Read aloud is not supported on this system.'); return; }
  synth.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = isBangla ? 'bn-BD' : 'en-US';
  if (voice) utter.voice = voice;
  utter.onend = end; utter.onerror = end;
  synth.speak(utter);
}

function responseFooter(v, turnIndex, parts, footer = h('div', 'turn-footer'), sources = [], steps = []) {
  const links = h('ul', 'chat-source-links');
  const seen = new Set();
  for (const source of sources) {
    let url;
    try { url = new URL(String(source?.url || '')); } catch { continue; }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || seen.has(url.href)) continue;
    seen.add(url.href);
    const li = h('li');
    const link = h('a', '', String(source.title || url.hostname));
    link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
    li.appendChild(link); links.appendChild(li);
    if (seen.size === 12) break;
  }
  if (links.childElementCount) {
    const details = h('details', 'chat-response-sources');
    details.append(h('summary', '', `Sources · ${links.childElementCount}`), links);
    footer.appendChild(details);
  }
  if (parts.length) {
    const copy = h('button', 'btn ghost sm');
    copy.type = 'button'; copy.title = 'Copy response';
    copy.setAttribute('aria-label', 'Copy response');
    copy.innerHTML = icon('copy', 'xs');
    copy.onclick = () => copyWithTick(copy, parts.join('\n\n'), 'Could not copy this response.');
    footer.appendChild(copy);
    const speak = h('button', 'btn ghost sm speak-btn');
    speak.type = 'button'; speak.title = 'Read response aloud';
    speak.setAttribute('aria-label', 'Read response aloud');
    speak.innerHTML = icon('volume', 'xs');
    speak.onclick = () => readAloud(speak, parts.join('\n\n'));
    footer.appendChild(speak);
  }
  if (turnIndex >= 0) {
    const retry = h('button', 'btn ghost sm');
    retry.type = 'button'; retry.innerHTML = icon('refresh', 'xs');
    retry.setAttribute('aria-label', 'Retry');
    retry.title = 'Send this prompt and its attachments again as a new turn';
    retry.onclick = () => retryTurn(v, turnIndex);
    const undo = h('button', 'btn ghost sm');
    undo.type = 'button'; undo.innerHTML = icon('undo', 'xs');
    undo.title = 'Undo to checkpoint'; undo.setAttribute('aria-label', 'Undo to checkpoint');
    undo.onclick = () => rewind(v, turnIndex);
    footer.append(retry, undo);
  }
  const fork = h('button', 'btn ghost sm');
  fork.type = 'button'; fork.innerHTML = icon('branch', 'xs');
  fork.setAttribute('aria-label', 'Fork');
  fork.title = 'Start a new session with this conversation';
  fork.onclick = () => forkSession(v);
  footer.appendChild(fork);
  if (steps?.length) {
    const activity = h('button', 'btn ghost sm quiet-activity-link');
    activity.type = 'button'; activity.innerHTML = icon('list', 'xs');
    activity.title = 'See every step of this turn';
    activity.setAttribute('aria-label', 'Activity');
    activity.setAttribute('aria-controls', 'activityBody');
    activity.onclick = () => {
      v.selectedActivityTurn = turnIndex < v.activityTurnIndex && v.activityTurns.has(turnIndex) ? turnIndex : null;
      openChatDetails('activity');
    };
    footer.appendChild(activity);
  }
  return footer;
}

/** The next-step box: recap, optional question, answer buttons (a click sends the answer). */
function wrapUpCard(v, box, live) {
  const card = h('div', 'wrapup');
  card.setAttribute('role', 'group'); card.setAttribute('aria-label', 'Next step');
  if (box.recap) card.appendChild(h('div', 'wu-recap t-summary', box.recap));
  if (box.ask) card.appendChild(h('div', 'wu-ask', box.ask));
  if (box.options?.length) {
    const nextWrap = h('div', 'next-wrap');
    nextWrap.appendChild(h('div', 'next-label', 'NEXT'));
    box.options.slice(0, 3).forEach((o) => {
      const b = h('button', 'ui-text-btn next-line', o);
      b.type = 'button';
      b.disabled = !live;
      b.onclick = () => { nextWrap.querySelectorAll('button').forEach((x) => { x.disabled = true; }); b.classList.add('chosen'); doSend(v, o, []); };
      nextWrap.appendChild(b);
    });
    card.appendChild(nextWrap);
  }
  return card;
}

/** The task list under the latest message, updated live while the agent works. */
/** The task state mark: a dashed circle (to do), three dots around each other (now), a filled circle with a tick (done). */
function taskMark(status) {
  if (status === 'completed') return '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" class="tm-done"/><path d="M4.8 8.2l2.1 2.1 4.3-4.6" fill="none" class="tm-tick" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  if (status === 'in_progress') return '<i class="tm-now"><b></b><b></b><b></b></i>';
  return '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" class="tm-todo" stroke-width="1.3" stroke-dasharray="2.6 2.4"/></svg>';
}
window.taskMark = taskMark;

function renderTaskCard(v) {
  const todos = v.data.todos || [];
  const removed = v.data.removedPlanItems || [];
  if (!todos.length && !removed.length) {
    v.taskCard?.remove();
    v.taskCard = null;
    return;
  }
  const done = todos.filter((t) => t.status === 'completed').length;
  const blocked = todos.filter((t) => t.status === 'blocked' || t.status === 'failed').length;
  const actionable = todos.some((t) => t.status === 'pending' || t.status === 'in_progress');
  const allDone = todos.length > 0 && done === todos.length;
  // The finished list has done its job: the answer says what was done.
  if (!v.busy && allDone && !removed.length) { v.taskCard?.remove(); v.taskCard = null; return; }
  if (!v.taskCard) v.taskCard = h('div', 'task-card-inline');
  const collapsed = !!v._taskCardCollapsed;
  const previousFollowUps = new Set([...v.taskCard.querySelectorAll('[data-follow-up]')].map((row) => row.dataset.followUp));
  v.taskCard.innerHTML = '';
  v.taskCard.classList.toggle('is-done', allDone);
  v.taskCard.classList.toggle('is-collapsed', collapsed);
  v.taskCard.setAttribute('aria-label', `Tasks: ${done} of ${todos.length} done`);
  const head = h('div', 'tci-head');
  const runnable = v.data.plan?.structuredDag || v.data.specApproved;
  const executionIds = new Set(runnable ? (v.data.plan?.tasks || []).map((task) => task.id) : []);
  const executionCount = todos.filter((task) => executionIds.has(task.id)).length;
  const mixed = executionCount > 0 && executionCount < todos.length;
  const label = executionCount === todos.length ? 'Execution plan' : mixed ? 'Work progress'
    : todos.every(isUserFollowUp) ? 'Follow-up requests' : 'Activity checklist';
  const titleText = !todos.length ? 'Removed items' : allDone ? label + ' completed' : blocked ? label + ' (' + blocked + ' blocked)' : label;
  head.innerHTML = `<span class="tci-title">${esc(titleText)}</span><span class="tci-head-r">${todos.length ? `<span class="tci-count">${done}/${todos.length}</span>` : ""}${!v.busy && !allDone && actionable ? '<button type="button" class="btn sm primary tci-continue" title="Continue remaining tasks">Continue</button>' : ''}<button type="button" class="ui-icon-btn sm tci-toggle" title="${collapsed ? 'Expand plan' : 'Collapse plan'}" aria-expanded="${collapsed ? 'false' : 'true'}">${icon(collapsed ? 'chevronRight' : 'chevronDown', 'xs')}</button></span>`;
  const contBtn = $('.tci-continue', head);
  if (contBtn) {
    contBtn.onclick = () => {
      const inp = $('#input');
      if (inp) {
        inp.value = 'Continue and finish the remaining tasks in the execution plan.';
        send();
      }
    };
  }
  const togBtn = $('.tci-toggle', head);
  if (togBtn) {
    togBtn.onclick = () => {
      v._taskCardCollapsed = !v._taskCardCollapsed;
      renderTaskCard(v);
    };
  }
  v.taskCard.append(head);
  if (!collapsed) {
    const list = h('div', 'tci-list');
    for (const t of todos) {
      const visualStatus = (t.status === 'in_progress' && !v.busy) ? 'pending'
        : (['completed', 'in_progress', 'pending', 'blocked', 'failed'].includes(t.status) ? t.status : 'pending');
      const r = h('div', 'tci-row ' + visualStatus);
      if (isUserFollowUp(t)) {
        r.dataset.followUp = t.id;
        if (v.busy && !previousFollowUps.has(t.id)) r.classList.add('tci-new-follow-up');
      }
      r.innerHTML = `<span class="tci-ic">${taskMark(visualStatus)}</span>`;
      const body = h('div', 'tci-body');
      const rawText = t.status === 'in_progress' && t.activeForm && !isUserFollowUp(t) ? t.activeForm : t.content;
      const main = h('span', 'tci-t', rawText);
      if (rawText && String(rawText).length > 80) main.title = String(rawText);
      body.appendChild(main);
      // Only a problem gets a second line; the order of the steps already says what waits for what.
      if (mixed) body.appendChild(h('span', 'tci-meta', executionIds.has(t.id) ? 'Execution step' : isUserFollowUp(t) ? 'Follow-up request' : 'Checklist item'));
      if (t.blocker) body.appendChild(h('span', 'tci-meta err-text', `Blocked: ${t.blocker}`));
      else if (visualStatus === 'completed' && t.evidence) main.title = String(t.evidence);
      if (visualStatus === 'completed' && t.unchecked) body.appendChild(h('span', 'tci-meta', 'Not checked'));
      r.appendChild(body);
      list.appendChild(r);
    }
    for (const item of removed) {
      const row = h('div', 'tci-row tci-removed');
      row.innerHTML = '<span class="tci-ic" aria-hidden="true">' + icon('x', 'xs') + '</span>';
      const body = h('div', 'tci-body');
      const name = h('del', 'tci-t', item.content);
      name.title = 'Removed from the plan: ' + item.content;
      body.appendChild(name);
      row.appendChild(body);
      list.appendChild(row);
    }
    v.taskCard.appendChild(list);
  }
  // Flow keeps the list of running work in the message box; everywhere else it is a card in the chat.
  if (v.busy ? !window.Flow.holds(v.taskCard) : !v.el.contains(v.taskCard)) place(v, v.taskCard);
  if (S.current === v.id) window.Flow.refresh();
}
