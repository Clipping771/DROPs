/* DROPs renderer — Flow: one request at a time, its real steps on a line below, the titles of older requests above. */
'use strict';

/**
 * The chat keeps its own elements and its own logic. Flow only decides which of them are on screen:
 * every request of a chat is a "turn"; a turn shows either its result, or one step of its work.
 * Nothing is copied: a step on the line shows the real tool card with its real diff, output and pictures.
 */
window.Flow = (() => {
  const AT_ONCE = 5, MARK = 20, MARK_MIN = 6; // px a request takes beside the chat, and the least it may shrink to
  const WORDS = {
    look: ['Read', 'পড়ল'], list: ['Looked', 'দেখল'], search: ['Searched', 'খুঁজল'], edit: ['Edited', 'বদলাল'], create: ['Created', 'বানাল'],
    again: ['Edited again', 'আবার বদলাল'], test: ['Tested', 'টেস্ট'], testbad: ['Test failed', 'টেস্ট ব্যর্থ'], run: ['Ran a command', 'কমান্ড চালাল'], ran: ['Ran {0}', '{0} চালাল'], install: ['Installed packages', 'প্যাকেজ বসাল'], web: ['Web', 'ওয়েব'],
    browser: ['Opened it', 'খুলে দেখল'], agent: ['Helper', 'সহকারী'], ask: ['Asked you', 'জিজ্ঞেস করল'], verify: ['Checked', 'যাচাই'], other: ['Used a tool', 'টুল চালাল'],
    file: ['file', 'ফাইল'], files: ['files', 'ফাইল'], result: ['Result', 'ফল'], now: ['Now', 'এখন'], stopped: ['Stopped', 'থেমেছে'],
    passed: ['passed', 'পাস'], failed: ['failed', 'ব্যর্থ'], output: ['Show output', 'আউটপুট দেখুন'], hide: ['Hide output', 'আউটপুট লুকান'],
    before: ['Before', 'আগে'], after: ['Now', 'এখন'], steps: ['Steps of this request', 'এই কাজের ধাপ'], all: ['All requests in this chat', 'এই চ্যাটের সব কাজ'],
    older: ['older', 'আগের'],
    drag: ['Compare before and now', 'আগের ও এখনকার তুলনা'], request: ['Request', 'অনুরোধ'], plan: ['Show the checklist', 'তালিকা দেখুন'],
  };
  // Steps that are no reading, editing or running, by what was done.
  const DONE = /** @type {[RegExp, string[]][]} */ ([
    [/^(?:todo_write|save_plan)$/, ['Updated the plan', 'পরিকল্পনা বদলাল']], [/^delete_file$/, ['Deleted a file', 'ফাইল মুছল']],
    [/^move_file$/, ['Moved a file', 'ফাইল সরাল']], [/^rename_symbol$/, ['Renamed', 'নাম বদলাল']], [/^notebook_edit$/, ['Edited', 'বদলাল']],
    [/^git_(?:status|diff)$/, ['Looked at changes', 'বদল দেখল']], [/^(?:find_references|code_search|lsp_query)$/, ['Searched', 'খুঁজল']],
    [/^(?:type_check|ship_check)$/, ['Checked', 'যাচাই']], [/^(?:remember|learn_lesson|record_decision)$/, ['Saved a note', 'মনে রাখল']],
    [/^skill$/, ['Used a skill', 'স্কিল চালাল']], [/^schedule$/, ['Set a schedule', 'সময় ঠিক করল']], [/^generate_image$/, ['Made a picture', 'ছবি বানাল']],
    [/^(?:swarm|run_workflow)$/, ['Helpers', 'সহকারী']],
  ]);
  const bn = () => S.settings?.uiLanguage === 'bn';
  const word = (key) => WORDS[key][bn() ? 1 : 0];
  const calm = () => reducedChatMotion.matches;
  let deck, card, wrap, peek, film, older, newer, rail, work, now, list, owner = null, on = false, frame = 0, drawnView = null, drawnTurn = null, asked = null;

  // ---------- which elements belong to which request ----------
  const isStart = (el) => el.classList.contains('msg-user') && (!!el.querySelector(':scope > .tools')
    || (!el.dataset.task && !el.querySelector(':scope > .tag') && !el.nextElementSibling?.classList.contains('inline-reply')));
  /** Turns in order. An archived page that is not on screen yet counts as one closed turn per request in it. */
  function turnsOf(v) {
    const turns = [], loose = [];
    const add = (el) => {
      if (el === v.working) return;
      if (isStart(el)) turns.push({ head: el, els: loose.splice(0).concat(el), page: null });
      else if (turns.length && !turns.at(-1).page) turns.at(-1).els.push(el);
      else loose.push(el);
    };
    const pages = new Map((v.historyPages || []).map((page) => [page.el, page]));
    for (const el of v.el.children) {
      const page = pages.get(el);
      if (!page) add(el);
      else if (page.mounted) for (const child of el.children) add(child);
      else for (const text of pageRequests(page)) turns.push({ head: null, els: [], page, text });
    }
    if (loose.length) { if (turns.length && !turns.at(-1).page) turns.at(-1).els.push(...loose); else turns.push({ head: null, els: loose, page: null }); }
    return turns;
  }
  function pageRequests(page) {
    return page.requests ||= page.messages.flatMap((m) => {
      if (m.role !== 'user' || m._summary) return [];
      const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
      if (blocks.some((b) => b.type === 'tool_result')) return [];
      return blocks.filter((b) => b.type === 'text' && !b._toolImage && !/^\[(?:DROPs|User steering)/.test(b.text)).slice(0, 1).map((b) => b.text);
    });
  }
  const titleOf = (turn) => (turn.text ?? turn.head?.querySelector('.bubble')?.textContent ?? '').replace(/\s+/g, ' ').trim() || word('request');

  // ---------- the steps of a request ----------
  const TEST_COMMAND = /\b(?:tests?|jest|vitest|pytest|mocha|playwright|ctest|phpunit|rspec|unittest)\b/i;
  const nameOf = (tool) => tool.dataset.name || '';
  function kindOf(tool) {
    const name = nameOf(tool);
    if (['edit_file', 'multi_edit', 'write_file', 'apply_patch'].includes(name)) return tool.dataset.isNew === '1' ? 'create' : 'edit';
    if (name === 'verify_build' || (isShellTool(name) && TEST_COMMAND.test(tool.querySelector('.cmd')?.textContent || tool.dataset.sum || ''))) return 'test';
    return { read: 'look', list: 'list', search: 'search', run: 'run', proc: 'run', fetch: 'web', asset: 'web', web: 'web', browser: 'browser', app: 'browser', computer: 'browser',
      agent: 'agent', ask: 'ask', verify: 'verify', audit: 'verify' }[STEP_KIND(name)] || 'other';
  }
  const INSTALL = /^(?:npm|pnpm|yarn|bun)\s+(?:i|install|ci|add)\b|^(?:pip3?|uv pip|python -m pip)\s+install\b/i;
  /** What a command ran: "Ran node" for `cd src && node build.js`. '' when it starts with no plain program name. */
  function runWord(tool) {
    const command = (tool.querySelector('.cmd')?.textContent || '').trim().replace(/^(?:(?:cd|Set-Location)\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;)\s*)+/i, '');
    if (INSTALL.test(command)) return word('install');
    const program = /^[a-z][\w.-]{0,19}(?=\s|$)/i.exec(command)?.[0].replace(/\.(?:exe|cmd)$/i, '');
    return program ? word('ran').replace('{0}', () => program) : '';
  }
  const otherWord = (tool) => DONE.find(([name]) => name.test(nameOf(tool)))?.[1][bn() ? 1 : 0] || '';
  const isBad = (tool) => tool.classList.contains('error') && !tool.classList.contains('recovered');
  /** Steps one after another of the same kind are one stop; the agent's remark before a step belongs to that step. */
  function stopsOf(turn) {
    const stops = [], notes = [];
    for (const row of turn.els) {
      if (!row.classList.contains('agent-turn-row')) continue;
      for (const group of row.querySelectorAll(':scope > .agent-turn-body > .step-group')) {
        for (const el of group._g.body.children) {
          if (!el.classList.contains('tool')) { notes.push(el); continue; }
          const kind = kindOf(el), last = stops.at(-1);
          // Every test run is a stop of its own: a failure and the pass after it are different news.
          if (last && last.kind === kind && kind !== 'test' && !notes.some((n) => n.classList.contains('step-note') && n.textContent.trim())) last.tools.push(el);
          else stops.push({ kind, tools: [el], notes: [] });
          stops.at(-1).notes.push(...notes.splice(0));
        }
      }
    }
    if (notes.length && stops.length) stops.at(-1).notes.push(...notes);
    let edited = false, failed = false;
    for (const stop of stops) {
      stop.bad = stop.kind === 'test' ? isBad(stop.tools.at(-1)) : stop.tools.some(isBad);
      stop.waiting = stop.tools.some((t) => t.classList.contains('waiting'));
      stop.running = stop.tools.some((t) => t.classList.contains('running'));
      const paths = new Set(stop.tools.map((t) => t.dataset.path || t.dataset.sum).filter(Boolean)).size;
      let label = word(stop.kind);
      // A program over MCP has a name: "Blender", not "Tool".
      const programs = new Set(stop.tools.map((t) => (nameOf(t).startsWith('mcp__') ? mcpWords(nameOf(t))[0] : '')));
      if (stop.kind === 'other' && programs.size === 1 && !programs.has('')) label = [...programs][0];
      else if (stop.kind === 'other' || stop.kind === 'run') {
        // Several different ones in a row keep the plain word.
        const said = new Set(stop.tools.map(stop.kind === 'run' ? runWord : otherWord));
        if (said.size === 1) label = [...said][0] || label;
      }
      if (stop.kind === 'edit' && edited && failed) label = word('again');
      if (stop.kind === 'test' && stop.bad) { label = word('testbad'); failed = true; }
      if (['edit', 'create'].includes(stop.kind)) edited = true;
      if (paths > 1 && ['look', 'edit', 'create'].includes(stop.kind)) label += `, ${bn() ? paths.toLocaleString('bn') : paths} ${word('files')}`;
      // A failure is said in words too, not only by a red dot.
      if (stop.bad && stop.kind !== 'test') { const n = stop.tools.filter(isBad).length; label += n === stop.tools.length ? ` ${word('failed')}` : `, ${bn() ? n.toLocaleString('bn') : n} ${word('failed')}`; }
      stop.label = label;
    }
    return stops;
  }

  // ---------- where the reader is ----------
  const spot = (v) => v.flow ||= { head: null, stop: null, seen: new WeakSet() };
  function where(v, turns) {
    const at = spot(v);
    let i = at.head ? turns.findIndex((t) => t.head === at.head) : turns.length - 1;
    if (i < 0) { i = turns.length - 1; at.head = null; at.stop = null; }
    return i;
  }
  const atLatest = (v) => !on || !v?.flow || (!v.flow.head && v.flow.stop === null);
  /** The way back to the newest: from an older request, or from an earlier step while DROPs works. */
  const away = (v) => on && !!v?.flow && (!!v.flow.head || (v.flow.stop !== null && v.busy));
  function latest(v) { if (v.flow && !atLatest(v)) { paged.end = null; v.flow.head = null; v.flow.stop = null; if (v === currentView()) draw(); } }

  function openTurn(v, i, stop = null, reading = false, fromBelow = false) {
    let turns = turnsOf(v);
    const turn = turns[i];
    if (!turn) return;
    if (turn.page) {
      const nth = turns.slice(0, i).filter((t) => t.page === turn.page).length;
      mountHistoryPage(v, turn.page);
      turns = turnsOf(v);
      i = Math.min(turns.length - 1, turns.findIndex((t) => t.head && turn.page.el.contains(t.head)) + nth);
    }
    const at = spot(v), before = where(v, turns);
    at.head = i === turns.length - 1 ? null : turns[i].head;
    at.stop = stop;
    if (before !== i) slide(i > before ? 1 : -1);
    // Another request starts at its top; the newest one keeps following the work. Reached by the wheel with nothing
    // at work, the newest starts at its top too: its end would be a jump over the whole answer.
    if (at.head || stop !== null || (reading && !v.busy)) { setChatFollow(v, false); draw(); wrap.scrollTop = 0; v.scroll.top = 0; updateFloatIsland(); }
    else { draw(); autoScroll(v, true); updateFloatIsland(); }
    // Scrolled up into an older request: reading goes on at its end, right above where it came from.
    if (fromBelow && wrap.scrollHeight > wrap.clientHeight) { setChatFollow(v, false); wrap.scrollTop = wrap.scrollHeight; v.scroll.top = wrap.scrollTop; updateFloatIsland(); }
  }
  /** Brings any element of a chat on screen: its request, and its step when it is part of one. */
  function show(el) {
    const v = currentView();
    if (!on || !v || !el || !v.el.contains(el)) return;
    const turns = turnsOf(v), i = turns.findIndex((t) => t.els.some((x) => x.contains(el)));
    if (i < 0) return;
    const stop = el.closest('.step-group') ? stopsOf(turns[i]).findIndex((s) => [...s.tools, ...s.notes].some((x) => x.contains(el))) : -1;
    const at = spot(v);
    at.head = i === turns.length - 1 ? null : turns[i].head;
    at.stop = stop < 0 ? (v.busy && !at.head ? null : 'end') : stop;
    if (at.stop === 'end' && !at.head) at.stop = null;
    draw();
  }
  let sliding = null, slid = 0;
  function slide(direction) {
    if (calm() || !card.animate) return;
    sliding?.cancel();
    // One request right after another: a short move without fading, or the card would stay half visible all the way.
    const quick = performance.now() - slid < 450;
    slid = performance.now();
    if (quick) { sliding = card.animate([{ transform: `translateY(${direction * 22}px)` }, { transform: 'none' }], { duration: 170, easing: 'cubic-bezier(.2,.8,.3,1)' }); return; }
    sliding = card.animate(direction > 0
      ? [{ transform: 'translateY(46%)', opacity: 0 }, { transform: 'none', opacity: 1 }]
      : [{ transform: 'translateY(-28px)', opacity: 0 }, { transform: 'none', opacity: 1 }],
    { duration: 360, easing: 'cubic-bezier(.22,.9,.26,1)' });
  }

  // ---------- what one step shows ----------
  function countTests(text) {
    const pick = (...rules) => { for (const rule of rules) { const m = [...text.matchAll(rule)].at(-1); if (m) return Number(m[1]); } return null; };
    const passed = pick(/^(?:#|ℹ) pass (\d+)/gm, /\b(\d+) pass(?:ed|ing)\b/g), failed = pick(/^(?:#|ℹ) fail (\d+)/gm, /\b(\d+) fail(?:ed|ing|ures?)\b/g);
    return passed === null && failed === null ? null : { passed: passed || 0, failed: failed || 0 };
  }
  const outputOf = (tool) => tool.querySelector(':scope > .tool-body > .tool-out:not(.cmd)')?.textContent || '';
  function rawButton(tool) {
    const b = h('button', 'flow-raw', word('output')); b.type = 'button';
    b.onclick = () => { b.textContent = word(tool.classList.toggle('flow-show-raw') ? 'hide' : 'output'); };
    return b;
  }
  /** A finished test run as its real numbers, and a search as the places it found. The full output stays one click away. */
  function dress(tool, kind) {
    if (tool.classList.contains('running') || tool.classList.contains('waiting') || tool._flowDressed) return;
    const text = outputOf(tool), body = tool.querySelector(':scope > .tool-body');
    if (!text) return;
    tool._flowDressed = true;
    if (kind === 'test') {
      const n = countTests(text);
      if (!n) return;
      const box = h('div', 'flow-tests'), total = Math.min(60, n.passed + n.failed), bad = n.failed ? Math.max(1, Math.round(total * n.failed / (n.passed + n.failed))) : 0;
      box.innerHTML = `<div class="flow-big"><b>${n.passed}</b><span>${word('passed')}<br><span class="${n.failed ? 'bad' : ''}">${n.failed} ${word('failed')}</span></span></div>
        <div class="flow-bars" aria-hidden="true">${Array.from({ length: total }, (_, i) => `<i class="${i >= total - bad ? 'bad' : ''}" style="--n:${i}"></i>`).join('')}</div>`;
      box.appendChild(rawButton(tool));
      body.prepend(box); tool.classList.add('flow-dressed');
    } else if (kind === 'search') {
      const rows = text.split('\n').map((line) => line.match(/^((?:[a-z]:)?[^:\n]{1,200}):(\d+):\s*(.*)$/i)).filter(Boolean);
      if (!rows.length) return;
      const box = h('div', 'flow-found');
      rows.slice(0, 6).forEach((m, i) => {
        const row = h('button', 'flow-place'); row.type = 'button'; row.style.setProperty('--n', String(i));
        row.append(h('b', '', baseName(m[1])), h('i', '', m[2]), h('code', '', m[3]));
        row.title = `${m[1]}:${m[2]}`; row.onclick = () => Editor.openFile(m[1], Number(m[2]));
        box.appendChild(row);
      });
      box.appendChild(rawButton(tool));
      body.prepend(box); tool.classList.add('flow-dressed');
    }
  }
  function countUp(box) {
    const n = Number(box.textContent), from = performance.now();
    if (!(n > 1)) return;
    const step = (t) => { if (!box.isConnected) return; const k = Math.min(1, Math.max(0, (t - from) / 1500)); box.textContent = String(Math.round(n * k)); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  /** Before and after are one picture with a line to drag. */
  function compare(gallery) {
    if (gallery._flow) return;
    const shots = [...gallery.querySelectorAll('img')];
    if (shots.length !== 2) return;
    gallery._flow = true;
    const box = h('div', 'flow-ba' + (calm() ? '' : ' play')), [a, b] = shots;
    const size = () => { if (b.naturalWidth) box.style.setProperty('--ratio', String(b.naturalWidth / b.naturalHeight)); };
    const pic = (img, cls) => { const i = h('img', cls); i.src = img.src; i.alt = img.alt; const o = new MutationObserver(() => { i.src = img.src; }); o.observe(img, { attributes: true, attributeFilter: ['src'] }); return i; };
    const range = h('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.value = '34'; range.setAttribute('aria-label', word('drag'));
    // The name of a picture opens it at full size.
    const big = (img, key) => { const from = img.closest('button'), t = h('button', `flow-ba-name ${key}`, word(key)); t.type = 'button'; t.setAttribute('aria-label', from?.getAttribute('aria-label') || img.alt); t.onclick = () => openImageLightbox(img, t); return t; };
    range.oninput = () => { box.classList.remove('play'); box.style.setProperty('--x', `${range.value}%`); };
    box.append(pic(a, ''), pic(b, 'after'), h('span', 'cut'), range, big(a, 'before'), big(b, 'after'));
    b.addEventListener('load', size); size();
    gallery.prepend(box); gallery.classList.add('flow-compared');
  }

  // ---------- drawing ----------
  const mark = (el, name, yes) => { if (el.classList.contains(name) !== yes) el.classList.toggle(name, yes); };
  /** What was made in a program (Blender, Unity) stands with the answer as a picture: the last one its steps brought. */
  function drawMade(turn, stops, done) {
    const body = turn.els.filter((el) => el.classList.contains('agent-turn-row')).at(-1)?.querySelector(':scope > .agent-turn-body');
    if (!body) return;
    const from = done ? stops.flatMap((s) => s.tools).filter((t) => nameOf(t).startsWith('mcp__') && !/This step has NOT run yet/.test(outputOf(t))).map((t) => [...t.querySelectorAll(':scope > .tool-shots img')].at(-1)).filter(Boolean).at(-1) : null;
    const old = /** @type {HTMLImageElement | null} */ (body.querySelector(':scope > .flow-made > img'));
    if (!from) { old?.parentElement?.remove(); return; }
    const src = /** @type {HTMLImageElement} */ (from).src;
    if (old) { if (old.src !== src) old.src = src; return; }
    const box = h('div', 'flow-made'), img = h('img');
    img.src = src; img.alt = bn() ? 'যা বানানো হয়েছে তার ছবি' : 'Picture of what was made';
    img.onclick = () => openImageLightbox(img);
    box.appendChild(img);
    const answer = body.querySelector(':scope > .chat-answer');
    if (answer) answer.before(box); else body.append(box);
  }
  /**
   * The end of a job shows the work itself: its pictures in the order they were taken, one bar for each, and a faint bar for
   * every step still open. Work without a picture shows its biggest change.
   */
  const BARS = 6;
  function drawResult(turn, stops, card) {
    const rows = turn.els.flatMap((el) => [...(el.matches('.chat-screenshot-gallery') ? [el] : el.querySelectorAll('.chat-screenshot-gallery'))]), names = new Map(), apart = new Set();
    for (const row of rows) for (const img of row.querySelectorAll('figure img')) (row.matches('.is-comparison') ? apart.add(img.src) : names.set(img.src, img.alt));
    const tools = stops.flatMap((s) => s.tools).filter((t) => !t.classList.contains('error') && !/This step has NOT run yet/.test(outputOf(t)));
    const seen = new Map();
    for (const t of tools) { const img = [...t.querySelectorAll(':scope > .tool-shots img')].at(-1); if (img?.src && !apart.has(img.src) && !seen.has(img.src)) seen.set(img.src, names.get(img.src) || t.dataset.shot || (nameOf(t).startsWith('mcp__') ? mcpWords(nameOf(t))[0] : '')); }
    for (const [src, name] of names) if (src && !apart.has(src) && !seen.has(src)) seen.set(src, name);
    let pics = [...seen]; if (pics.length > BARS) pics = Array.from({ length: BARS }, (_, i) => pics[Math.round(i * (pics.length - 1) / (BARS - 1))]);
    for (const row of rows) mark(row, 'flow-in-work', !row.matches('.is-comparison') && [...row.querySelectorAll('figure img')].every((i) => seen.has(i.src)));
    const diff = pics.length || apart.size ? null : tools.map((t) => t.querySelector('.diff')).filter((d) => d?.querySelector('.ln.d') || (d?.querySelector('.ln') && nameOf(d.closest('.tool')) !== 'write_file')).sort((a, b) => b.querySelectorAll('.ln.a').length - a.querySelectorAll('.ln.a').length)[0];
    const key = pics.map(([src, name]) => `${src.length}${src.slice(-60)}${name}`).join('|') || (diff ? `d${diff.querySelectorAll('.ln').length}${diff.textContent.length}` : '');
    if (card._work === key) return;
    card._work = key; card.querySelector(':scope > .rc-film')?.remove();
    if (!key) return;
    const box = h('div', 'rc-film');
    if (diff) {
      const code = h('div', 'rc-view rc-code'), lines = [...diff.querySelectorAll('.ln')], first = Math.max(0, lines.findIndex((l) => l.matches('.a, .d')) - 2);
      const file = diff.closest('.tool')?.dataset.path || diff.closest('.tool')?.dataset.sum || '';
      const part = h('div', 'diff'); part.append(...lines.slice(first, first + 8).map((l) => { const c = /** @type {HTMLElement} */ (l.cloneNode(true)); c.removeAttribute('title'); return c; }));
      code.append(h('p', '', `${bn() ? 'সবচেয়ে বড় বদল' : 'The biggest change'}${file ? `: ${file}` : ''}`), part);
      box.append(code); card.prepend(box); return;
    }
    const view = h('button', 'rc-view'), bars = h('div', 'rc-steps'), left = card._left ? Math.min(card._left.n, 4) : 0; view.type = 'button'; view.setAttribute('aria-label', bn() ? 'ছবিটি বড় করে দেখুন' : 'See this picture larger');
    const imgs = pics.map(([src, name], i) => { const img = h('img'); img.src = src; img.alt = name.replace(/^(?:before|after|আগে|পরে)\s*[:–—-]?\s*/i, '') || `${bn() ? 'ছবি' : 'Picture'} ${i + 1}`; img.onload = () => mark(img, 'tall', img.naturalHeight > img.naturalWidth); view.append(img); return img; });
    const now = h('div', 'rc-now'); now.setAttribute('aria-hidden', 'true'); // in a narrow chat the bars have no room for names
    const show = (i) => { now.textContent = imgs[i].alt; imgs.forEach((img, k) => mark(img, 'on', k === i)); [...bars.children].forEach((b, k) => { mark(b, 'on', k === i); if (b.tagName === 'BUTTON') b.setAttribute('aria-pressed', String(k === i)); }); };
    imgs.forEach((img, i) => { const b = h('button', '', img.alt); b.type = 'button'; b.title = img.alt; b.onfocus = b.onclick = () => show(i); b.onpointermove = (e) => { if (e.movementX || e.movementY) show(i); }; bars.append(b); });
    for (let i = 0; i < left; i++) bars.append(h('span', '', i ? '' : card._left.next));
    view.onclick = () => openImageLightbox(imgs.find((img) => img.classList.contains('on')), view);
    box.append(view); if (bars.children.length > 1) box.append(bars, now);
    show(imgs.length - 1); card.prepend(box);
  }
  /** Many steps of one kind in a row (24 searches) filled the whole screen with the same line. Only the one at work stays, with a button for all. */
  const ALIKE = 4;
  function foldAlike(tools, visible, opened) {
    const runs = [];
    for (const tool of tools) { const last = runs.at(-1); if (last && last[0].dataset.name === tool.dataset.name && last[0].parentElement === tool.parentElement) last.push(tool); else runs.push([tool]); }
    for (const run of runs) {
      if (run.length < ALIKE) continue;
      const first = run[0], open = opened.has(first), newest = run.find((t) => t.classList.contains('running')) || run.at(-1);
      if (!open) for (const t of run) if (t !== newest && !t.classList.contains('waiting')) visible.delete(t);
      let more = /** @type {HTMLButtonElement | null} */ (first._more || null);
      if (!more) {
        more = first._more = h('button', 'flow-alike'); more.type = 'button';
        more.onclick = () => { if (!opened.delete(first)) opened.add(first); refresh(); };
      }
      const bad = run.filter((t) => t.classList.contains('error') && !t.classList.contains('recovered')).length;
      const words = open ? window.uiText('Show less') : window.uiText('Show all {n}').replace('{n}', String(run.length)) + (bad ? `, ${window.uiText('{n} failed').replace('{n}', String(bad))}` : '');
      if (more.textContent !== words) more.textContent = words;
      if (more.getAttribute('aria-expanded') !== String(open)) more.setAttribute('aria-expanded', String(open));
      if (run.at(-1).nextElementSibling !== more) run.at(-1).after(more);
      visible.add(more);
    }
  }
  /** The thoughts of one step: the newest stands for all of them and, opened, brings the earlier ones. One that is being read stays. */
  function foldThoughts(notes, visible) {
    const all = notes.filter((n) => n.classList.contains('thinking')), newest = all.at(-1);
    for (const el of all) {
      if (!el._folds) { el._folds = true; el.addEventListener('toggle', refresh); }
      if (el !== newest && !newest.open && !el.open) visible.delete(el);
    }
  }
  function drawStage(v, turns, i) {
    const at = spot(v), turn = turns[i], stops = stopsOf(turn), last = i === turns.length - 1, busy = v.busy && last;
    if (typeof at.stop === 'number' && at.stop >= stops.length) at.stop = null;
    const body = turn.els.filter((el) => el.classList.contains('agent-turn-row')).at(-1);
    const answer = body && [...body.querySelectorAll('.chat-answer')].some((el) => el.textContent.trim());
    const live = busy && at.stop === null;
    // While DROPs works the newest step is on the card; once it writes the answer, the answer is.
    const shown = typeof at.stop === 'number' ? at.stop : live && !answer && stops.length ? (stops.findIndex((s) => s.waiting) + 1 || stops.length) - 1 : -1;
    const keep = new Set(turn.els), stop = stops[shown];
    const visible = new Set(stop ? [...stop.tools, ...stop.notes]
      // Work that ended without an answer: what DROPs said on the way is all there is to read.
      : !busy && !answer ? stops.flatMap((s) => s.notes.filter((n) => n.classList.contains('step-note'))) : []);
    if (stop) { foldAlike(stop.tools, visible, (at.opened ||= new Set())); foldThoughts(stop.notes, visible); }
    // A helper shows no work of its own on the card, so the line that says what it does now stands under it.
    const helping = live && !answer && stop?.kind === 'agent';
    for (const el of v.el.children) {
      if (el === v.working) continue;
      if (el.classList.contains('history-page')) { mark(el, 'flow-on', [...el.children].some((x) => keep.has(x))); for (const x of el.children) mark(x, 'flow-on', keep.has(x)); }
      else mark(el, 'flow-on', keep.has(el));
    }
    mark(turn.head || v.el, 'flow-head', !!turn.head);
    for (const el of v.el.querySelectorAll('.flow-head')) if (el !== turn.head) el.classList.remove('flow-head');
    if (turn.head) mark(turn.head, 'flow-long', titleOf(turn).length > 150);
    // The pencil stands right before the buttons of the answer, however many there are.
    if (turn.head) { const n = String(turn.els.find((el) => el.classList.contains('turn-footer'))?.querySelectorAll(':scope > .btn').length || 0); if (turn.head.style.getPropertyValue('--acts') !== n) turn.head.style.setProperty('--acts', n); }
    mark(v.el, 'flow-past', typeof at.stop === 'number'); // one step only
    mark(v.el, 'flow-live', live);
    mark(v.el, 'flow-stage', !!stop);
    mark(v.el, 'flow-think', (live && !stop && !answer) || helping);
    for (const row of turn.els) {
      if (!row.classList.contains('agent-turn-row')) continue;
      for (const group of row.querySelectorAll(':scope > .agent-turn-body > .step-group')) {
        let any = false;
        for (const el of group._g.body.children) { const yes = visible.has(el); any ||= yes; mark(el, 'flow-on', yes); }
        mark(group, 'flow-on', any);
        // Work without a single tool has no line: its notes stay with the answer.
        mark(group, 'flow-notes', !stops.length);
      }
    }
    if (stop) {
      const solo = stop.tools.length === 1;
      for (const tool of stop.tools) {
        mark(tool, 'flow-solo', solo);
        const verb = tool.querySelector(':scope > .tool-head > .tool-verb'); // a single step is always open: nothing to fold with the keyboard
        if (verb) verb.tabIndex = solo ? -1 : 0;
        if (solo) dress(tool, stop.kind);
        const fresh = live && !spot(v).seen.has(tool) && !tool.classList.contains('running');
        if (fresh) { spot(v).seen.add(tool); mark(tool, 'flow-now', !calm()); if (!calm()) { const n = tool.querySelector('.flow-big b'); if (n) countUp(n); } }
        else if (!live) tool.classList.remove('flow-now');
      }
    }
    for (const el of turn.els) if (el.matches('.is-comparison') || el.querySelector?.('.is-comparison')) for (const g of el.matches('.is-comparison') ? [el] : el.querySelectorAll('.is-comparison')) compare(g);
    const card = busy ? null : turn.els.filter((el) => el.classList.contains('result-card')).at(-1);
    if (card) drawResult(turn, stops, card);
    drawMade(turn, stops, !busy && !card?.querySelector('.rc-film'));
    mark(v.el, 'flow-side', !stop && turn.els.filter((el) => el.classList.contains('flow-compared')).length === 1);
    drawFilm(v, turn, stops, busy, shown, last);
    return stops;
  }
  function drawFilm(v, turn, stops, busy, shown, last) {
    const items = stops.map((s, i) => ({ label: busy && i === stops.length - 1 && s.kind === 'test' && s.running ? word('test') : s.label, bad: s.bad && !s.running, wait: s.waiting, i }));
    if (!busy && stops.length) items.push({ label: last && v.lastAborted ? word('stopped') : word('result'), i: null });
    else if (busy && stops.length && shown < 0) items.push({ label: word('now'), i: null });
    film.hidden = !items.length;
    if (!items.length) { film.replaceChildren(); named = null; older.hidden = newer.hidden = true; return; }
    let at = items.findIndex((x) => x.i === (shown < 0 ? null : shown));
    if (at < 0) at = items.length - 1;
    const head = items.length - 1, live = busy && at === head;
    if (!film.querySelector('.fill')) film.innerHTML = `<span class="fill"></span><span class="flow-here"></span>`;
    const from = pageFrom(v, turn, items.length, at), part = items.slice(from, from + AT_ONCE), inside = at >= from && at < from + part.length;
    const here = film.querySelector('.flow-here'), tabs = [...film.querySelectorAll('button')];
    while (tabs.length > part.length) tabs.pop().remove();
    while (tabs.length < part.length) { const b = h('button'); b.type = 'button'; b.setAttribute('role', 'tab'); here.before(b); tabs.push(b); }
    film.style.setProperty('--n', String(part.length)); film.style.setProperty('--at', String(Math.max(0, Math.min(part.length - 1, at - from))));
    mark(film, 'live', live && inside); mark(film, 'off', !inside);
    part.forEach((x, k) => {
      const b = tabs[k], i = from + k;
      if (b.firstChild?.data !== x.label) b.textContent = x.label;
      if (b.title !== x.label) b.title = x.label;
      mark(b, 'bad', !!x.bad); mark(b, 'run', busy && i === head);
      b.setAttribute('aria-selected', String(i === at)); b.tabIndex = (inside ? i === at : k === part.length - 1) ? 0 : -1;
      b._nth = i;
    });
    drawMore(items, from, from + part.length);
    named = { items, part, from, at, head, tabs };
    fitNames();
  }
  /** Long work: never more than a few steps at once. The page follows the newest until the reader turns back. */
  let paged = { turn: null, end: null, at: -1, last: 0 };
  function pageFrom(v, turn, count, at) {
    if (paged.turn !== (turn.head || turn)) paged = { turn: turn.head || turn, end: null, at, last: count - 1 };
    // An open step keeps its place while new steps arrive.
    let end = paged.end ?? (typeof spot(v).stop === 'number' && paged.at === at ? paged.last : count - 1);
    // A step that was chosen (by a click, the keys or a search) is on the page; new steps alone never turn it.
    if (paged.at !== at && spot(v).stop !== null) end = at < end - AT_ONCE + 1 ? at + AT_ONCE - 1 : Math.max(at, end);
    paged.at = at; paged.end = end >= count - 1 ? null : end; paged.last = Math.min(end, count - 1);
    return Math.max(0, Math.min(end, count - 1) - AT_ONCE + 1);
  }
  /** The first step on the page becomes the last one, so the reader sees where the pages meet. */
  function turnBack() { if (!named) return; paged.end = Math.max(AT_ONCE - 1, named.from); draw(); if (older.classList.contains('none')) film.querySelector('button[tabindex="0"]')?.focus(); }
  function turnToNow() { paged.end = null; draw(); film.querySelector('button[tabindex="0"]')?.focus(); }
  function drawMore(items, from, to) {
    older.hidden = newer.hidden = items.length <= AT_ONCE; // both keep their room on a long line, so that turning a page does not move it
    const count = (n) => (bn() ? n.toLocaleString('bn') : String(n)), bad = items.slice(0, from).filter((x) => x.bad).length;
    const say = (b, first, second, none) => { const key = `${first}|${second}`; mark(b, 'none', none); b.disabled = none; if (b.dataset.key === key) return; b.dataset.key = key; b.replaceChildren(h('b', '', first), h('span', '', second)); };
    say(older, `‹ ${count(from)} ${word('older')}`, bad ? `${count(bad)} ${word('failed')}` : '', !from);
    say(newer, `${word('now')} ›`, `+${count(items.length - to)}`, to >= items.length);
  }
  let named = null, filmWidth = 0;
  /** On a narrow line only the names that fit are written; every stop keeps its dot and its tooltip. */
  function fitNames() {
    if (!named || film.hidden) return;
    const { part: items, from: first, tabs } = named, at = named.at - first, head = named.head - first, gap = (filmWidth || 600) / items.length, taken = [], written = new Set();
    const order = items.map((x, i) => ({ i, rank: i === at ? 0 : i === head ? 1 : x.bad ? 2 : i === 0 ? 3 : 4 })).sort((a, b) => a.rank - b.rank || a.i - b.i);
    for (const { i } of order) {
      const half = items[i].label.length * 3.4 + 8, mid = (i + .5) * gap;
      if (taken.some(([from, to]) => mid + half > from && mid - half < to)) continue;
      taken.push([mid - half, mid + half]); written.add(i);
    }
    const tight = written.size < items.length;
    items.forEach((_, i) => { mark(tabs[i], 'quiet', !written.has(i)); mark(tabs[i], 'edge', tight); });
  }
  function drawDeck(v, turns, i) {
    const behind = turns.slice(Math.max(0, i - 2), i);
    deck.dataset.behind = String(behind.length);
    const rows = behind.map((turn, k) => {
      const files = turn.els.map((el) => el.querySelector?.('.rc-head .done-changes, .done-changes')?.textContent.trim()).find(Boolean) || '';
      const good = turn.els.some((el) => el.classList.contains('is-verified'));
      return { title: titleOf(turn), files, good, i: i - behind.length + k, deep: behind.length - k };
    });
    const key = JSON.stringify(rows);
    if (peek.dataset.key !== key) {
      peek.dataset.key = key;
      peek.replaceChildren(...rows.map((r) => {
        const b = h('button', 'flow-peek'); b.type = 'button'; b.dataset.deep = String(r.deep);
        b.append(h('b', '', r.title.slice(0, 200)));
        if (r.good) b.insertAdjacentHTML('beforeend', `<span class="ok">${icon('check', 'xs')}</span>`);
        if (r.files) b.append(h('span', '', r.files));
        b.onclick = () => openTurn(currentView(), r.i);
        return b;
      }));
    }
    drawRail(turns, i);
  }
  let deckHeight = 0, railFrom = 0;
  /** One mark for every request. The marks stay where they are and move closer when there are many; only the bright one moves. */
  function drawRail(turns, i) {
    rail.hidden = turns.length < 2;
    if (rail.hidden) { rail.replaceChildren(); return; }
    const room = Math.max(MARK * 5, (deckHeight || 400) - 48), size = Math.max(MARK_MIN, Math.min(MARK, Math.floor(room / turns.length)));
    // More than fit even then: a part of them, which moves on only when the reader comes to its edge.
    const count = Math.min(turns.length, Math.floor(room / size)), edge = count < turns.length ? 2 : 0;
    railFrom = Math.max(0, Math.min(turns.length - count, Math.max(i - count + 1 + edge, Math.min(railFrom, i - edge))));
    if (rail.style.getPropertyValue('--mark') !== `${size}px`) rail.style.setProperty('--mark', `${size}px`);
    const marks = /** @type {any[]} */ ([...rail.children]);
    while (marks.length > count) marks.pop().remove();
    while (marks.length < count) {
      const b = /** @type {any} */ (h('button')); b.type = 'button'; b.append(h('span'));
      b.onclick = () => openTurn(currentView(), b._i);
      rail.appendChild(b); marks.push(b);
    }
    let moved = null;
    marks.forEach((b, k) => {
      const turn = turns[railFrom + k], from = turn.head || turn.text, current = railFrom + k === i;
      b._i = railFrom + k;
      // The words of a request are read once, and again for the one on screen: that one can be edited.
      if (b._from !== from || current) {
        b._from = from;
        const title = titleOf(turn).slice(0, 80);
        if (b.firstChild.textContent !== title) { b.firstChild.textContent = title; b.setAttribute('aria-label', title); }
      }
      if (current === b.hasAttribute('aria-current')) return;
      if (current) { b.setAttribute('aria-current', 'true'); moved = b; } else b.removeAttribute('aria-current');
    });
    if (moved && rail.contains(document.activeElement)) moved.focus();
  }
  /** The checklist goes back to its own chat when the message box no longer shows it. */
  function release() {
    const box = list.firstElementChild, held = box.firstElementChild;
    if (!held) return;
    if (owner?.taskCard === held) owner.el.insertBefore(held, owner.working?.parentElement === owner.el ? owner.working : null);
    else held.remove();
    owner = null;
  }
  const holds = (el) => !!el && list.contains(el);
  /** The message box grows while DROPs works: what it does now, how far the list is, and the list itself on a click. */
  function drawWork(v) {
    // Until there is a first step the graph on the card says it all: one animation, no words.
    const quiet = !!v && v.el.classList.contains('flow-think') && !v.el.classList.contains('flow-stage') && !v.data.todos?.length && !v.stopping;
    const busy = on && !!v?.busy && !quiet;
    mark(work.parentElement, 'flow-working', busy);
    if (!busy) { now.setAttribute('aria-expanded', 'false'); mark(list, 'open', false); release(); return; }
    const todos = v.data.todos || [], at = todos.findIndex((t) => t.status === 'in_progress'), doing = todos[at];
    const text = `${v.workLabel || 'Working'}…`, label = now.querySelector('.tci-t');
    const full = doing && !/^(?:Stopping|Waiting)/.test(v.workLabel || '') ? `${doing.activeForm || doing.content}` : text;
    if (label.textContent !== full) label.textContent = full;
    now.title = text;
    const count = now.querySelector('.flow-count'), done = todos.filter((t) => t.status === 'completed').length;
    const said = [todos.length ? (bn() ? `${todos.length.toLocaleString('bn')}টির ${Math.min(todos.length, (at < 0 ? done : at) + 1).toLocaleString('bn')}` : `${Math.min(todos.length, (at < 0 ? done : at) + 1)} of ${todos.length}`) : '', v.started ? fmtElapsed(Date.now() - v.started) : ''].filter(Boolean).join(' · ');
    if (count.textContent !== said) count.textContent = said;
    const has = !!v.taskCard;
    now.disabled = !has; mark(now, 'plain', !has);
    if (!has || !holds(v.taskCard)) release();
    if (has && !holds(v.taskCard)) { list.firstElementChild.append(v.taskCard); owner = v; }
  }

  /** The graph grows while there is nothing to show yet, and turns into the answer when that comes first. */
  function drawGraph(v, turn) {
    const graph = window.FlowGraph;
    if (!turn) { graph.stop(true); return; }
    const quiet = v.el.classList.contains('flow-think') && !v.el.classList.contains('flow-stage');
    if (quiet) { if (asked !== turn.head) graph.stop(true); asked = turn.head; graph.think(card, v.working || null, titleOf(turn)); return; }
    if (graph.phase !== 'think') return;
    const text = turn.els.flatMap((el) => [...el.querySelectorAll('.chat-answer')]).findLast((el) => el.textContent.trim());
    if (text && asked === turn.head && !v.el.classList.contains('flow-stage')) graph.pour(/** @type {HTMLElement} */ (text), (n) => responsePaints.get(text)?.revealTo(n)); else graph.stop();
  }

  function draw() {
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    const v = currentView();
    const should = !!v && !document.body.classList.contains('is-home') && !S.split && S.lens !== 'mission' && v.el.childElementCount > 0;
    if (should !== on) {
      on = should;
      document.body.classList.toggle('flow', on);
      if (!on) { peek.replaceChildren(); delete peek.dataset.key; rail.hidden = true; film.hidden = true; }
    }
    const turns = on ? turnsOf(v) : [], i = on ? where(v, turns) : -1;
    if (i < 0) { drawGraph(v, null); drawWork(v); return; }
    const head = turns[i].head;
    if (drawnView === v && drawnTurn && head && drawnTurn !== head && !spot(v).head && i === turns.length - 1 && v.busy) slide(1);
    drawnView = v; drawnTurn = head;
    drawStage(v, turns, i);
    drawGraph(v, turns[i]);
    drawDeck(v, turns, i);
    drawWork(v);
  }
  function refresh() { if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); }); }

  // ---------- start ----------
  function init() {
    deck = $('#flowDeck'); card = $('#flowCard'); wrap = $('#threadWrap'); peek = $('#flowPeek'); film = $('#flowFilm'); rail = $('#flowRail'); work = $('#flowWork');
    older = $('#flowOlder'); newer = $('#flowNewer'); older.onclick = turnBack; newer.onclick = turnToNow;
    now = $('.flow-nowrow', work); list = $('.flow-list', work);
    now.insertAdjacentHTML('afterbegin', waterOrbSVG(24));
    now.insertAdjacentHTML('beforeend', icon('chevronDown', 'xs'));
    now.onclick = () => { const open = now.getAttribute('aria-expanded') !== 'true'; now.setAttribute('aria-expanded', String(open)); mark(list, 'open', open); };
    film.setAttribute('aria-label', word('steps')); rail.setAttribute('aria-label', word('all'));
    const seek = (nth) => {
      const v = currentView(), item = named?.items[nth];
      if (!v || !item || nth === named.at) return;
      const at = spot(v), forward = nth > named.at, end = nth === named.head;
      if (end) paged.end = null;
      at.stop = v.busy && !at.head && end ? null : item.i;
      draw();
      v.el.style.setProperty('--from', forward ? '14px' : '-14px');
      if (!calm()) for (const el of v.el.querySelectorAll('.flow-on.flow-solo, .step-group.flow-on')) el.animate([{ opacity: 0, transform: `translateX(${forward ? 14 : -14}px)` }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.3,1)' });
      if (atLatest(v) && v.busy) autoScroll(v, true); else { setChatFollow(v, false); wrap.scrollTop = 0; }
      updateFloatIsland();
    };
    const under = (e) => { const r = film.getBoundingClientRect(), tabs = [...film.querySelectorAll('button')]; return tabs[Math.max(0, Math.min(tabs.length - 1, Math.floor((e.clientX - r.x) / r.width * tabs.length)))]; };
    film.addEventListener('pointerdown', (e) => { if (e.button) return; film.setPointerCapture(e.pointerId); film.classList.add('drag'); seek(under(e)?._nth); });
    film.addEventListener('pointermove', (e) => { if (film.hasPointerCapture(e.pointerId)) seek(under(e)?._nth); });
    film.addEventListener('lostpointercapture', () => film.classList.remove('drag'));
    film.addEventListener('click', (e) => seek((/** @type {any} */ (e.target)).closest('button')?._nth));
    film.addEventListener('keydown', (e) => {
      const at = named?.at, to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: named?.head }[e.key];
      if (to === undefined || !named?.items[to]) return;
      e.preventDefault(); seek(to); film.querySelector('[aria-selected="true"]')?.focus();
    });
    // The whole chat is one way up and down: at the upper or lower end of a request the wheel goes on to the next one.
    // Not with the same turn of the wheel that reached the end, so nobody flies past it; who keeps turning means it.
    let turned = 0, moved = -Infinity, pushed = 0;
    // Beside the card there is nothing to read, so nothing to fly past: over the marks and the older titles every notch
    // of the wheel is one request, as fast as it is turned. What comes within one frame is drawn once.
    let owed = 0, going = 0, still = 0;
    const travel = (/** @type {WheelEvent} */ e) => {
      if (Math.sign(owed) !== Math.sign(e.deltaY)) owed = 0;
      owed += Math.abs(e.deltaY) >= 50 ? Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / 120)) : e.deltaY / 50; // a notch, or a small part from a touchpad
      rail.classList.add('turning'); clearTimeout(still); still = window.setTimeout(() => { rail.classList.remove('turning'); owed = 0; }, 700);
      going ||= requestAnimationFrame(() => {
        going = 0;
        const v = currentView(), steps = Math.trunc(owed);
        if (!on || !v || !steps) return;
        owed -= steps;
        const turns = turnsOf(v), from = where(v, turns), to = Math.max(0, Math.min(turns.length - 1, from + steps));
        if (to !== from) openTurn(v, to, null, true);
      });
    };
    deck.addEventListener('wheel', (e) => {
      const v = currentView();
      if (!on || !v || e.ctrlKey || !e.deltaY) return;
      if (!wrap.contains(/** @type {Node} */ (e.target))) { travel(e); return; }
      if (Math.abs(e.deltaY) < 8) return;
      const up = e.deltaY < 0, room = (/** @type {Element} */ el) => (up ? el.scrollTop > 1 : el.scrollHeight - el.clientHeight - el.scrollTop > 1);
      const long = wrap.scrollHeight > wrap.clientHeight + 2;
      const read = () => { moved = e.timeStamp; pushed = 0; };
      // Something under the pointer that still scrolls by itself: a long list, a big piece of code.
      for (let el = /** @type {Element | null} */ (e.target); el && el !== wrap; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(el).overflowY) && room(el)) { read(); return; }
      }
      if (long && room(wrap)) { read(); return; }
      if (e.timeStamp - moved < 260 && (pushed += Math.abs(e.deltaY)) < 900) { moved = e.timeStamp; return; }
      if (e.timeStamp - turned < 240) return;
      const turns = turnsOf(v), i = where(v, turns) + Math.sign(e.deltaY);
      if (i < 0 || i >= turns.length) return;
      turned = e.timeStamp; moved = -Infinity; pushed = 0; openTurn(v, i, null, true, up);
    }, { passive: true });
    // Measured here, after the layout: asking for the width while drawing made the page lay itself out twice.
    new ResizeObserver((seen) => { const w = seen.at(-1).contentRect.width; if (w && w !== filmWidth) { filmWidth = w; fitNames(); } }).observe(film);
    new ResizeObserver((seen) => { const y = seen.at(-1).borderBoxSize[0].blockSize; /* with the padding, which changes from card to card */ if (y && y !== deckHeight) { deckHeight = y; refresh(); } }).observe(deck);
    // Rows added to or taken from a chat; the steps inside a request tell Flow themselves.
    const matters = (/** @type {any} */ el) => el.id === 'threads' || el.parentElement?.id === 'threads' || el.matches('.msg-user, .history-page, .agent-turn-body');
    new MutationObserver((changes) => { if (changes.some((c) => matters(c.target))) refresh(); })
      .observe($('#threads'), { childList: true, subtree: true });
  }
  return { init, holds, draw, refresh, show, latest, atLatest, away, openTurn, drawWork: () => drawWork(currentView()), get on() { return on; }, countTests };
})();
