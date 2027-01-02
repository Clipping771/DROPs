'use strict';
(() => {
  const Box = window.Box, $ = (id) => document.getElementById(id), KEEP = 'drops-phone';
  const el = (tag, cls = '', text = '') => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  let me = null, chat = null, drawn = '', line = Promise.resolve(), timer = 0, n = 0, run = '';
  try { me = JSON.parse(localStorage.getItem(KEEP)); } catch { /* none */ }

  const note = (text = '') => { $('note').textContent = text; $('note').hidden = !text; };
  const post = async (id, box) => { const r = await fetch('/do', { method: 'POST', body: JSON.stringify({ id, box }), signal: AbortSignal.timeout(20_000) }); return { code: r.status, text: await r.text() }; };

  /** One request after the other: DROPs takes them only in rising order. */
  function ask(what) {
    const job = line.then(async () => {
      const key = Box.toBytes(me.key);
      for (let again = 0; again < 2; again++) {
        const mine = ++n, r = await post(me.id, Box.seal(key, 'ask', { ...what, n: mine, run }));
        if (r.code === 401) { localStorage.removeItem(KEEP); me = null; chat = null; draw(); throw new Error('This phone was removed.'); }
        const got = r.code === 200 ? Box.open(key, 'say', r.text) : null;
        if (!got || got.n !== mine) throw new Error(r.code === 429 ? r.text : 'DROPs did not answer.');
        if (!got.again) { if (got.value?.error) throw new Error(got.value.error); return got.value; }
        run = got.run; n = got.last; // DROPs was started again, or this page was
      }
      throw new Error('DROPs did not answer.');
    });
    line = job.catch(() => {}); return job;
  }

  async function join(code) {
    history.replaceState(null, '', '/');
    try {
      const k = Box.toBytes(code), key = Box.toText(Box.random(32)), name = /iPhone|iPad/.exec(navigator.userAgent)?.[0] || /Android[^;]*;\s*([^;)]+)/.exec(navigator.userAgent)?.[1] || 'Phone';
      const r = await post('join', Box.seal(k, 'ask', { key, name })), got = r.code === 200 && Box.open(k, 'say', r.text);
      if (!got) { note('This code is no longer valid. Make a new one in DROPs on the computer.'); return; }
      me = { id: got.id, key }; run = got.run; n = 0; localStorage.setItem(KEEP, JSON.stringify(me));
    } catch { note('DROPs cannot be reached. Is the phone in the same network?'); }
  }

  const when = (t) => { const m = Math.round((Date.now() - t) / 60_000); return m < 1 ? 'now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(); };
  function foot(on, fresh, projects = []) {
    $('foot').hidden = !on; $('project').hidden = !fresh;
    if (fresh && $('project').childElementCount !== projects.length) $('project').replaceChildren(...projects.map((p) => { const o = el('option', '', p.name); o.value = p.dir; return o; }));
  }

  function draw(d) {
    const main = $('main');
    if (!me) { $('title').textContent = 'DROPs'; for (const b of ['back', 'look', 'stop']) $(b).hidden = true; foot(false); drawn = ''; main.replaceChildren(el('p', 'empty', 'Open Settings in DROPs on your computer, choose "Use DROPs from my phone" and scan the code there with the camera of this phone.')); return; }
    if (!d) return;
    const same = JSON.stringify([chat, d]); if (same === drawn) return; drawn = same;
    $('back').hidden = !chat;
    if (!chat) {
      $('title').textContent = 'DROPs'; $('look').hidden = $('stop').hidden = true; foot(!!d.projects.length, true, d.projects);
      main.replaceChildren(...d.chats.map((c) => { const b = el('button', `row${c.busy ? ' busy' : ''}${c.asks ? ' asks' : ''}`); b.append(el('b', '', c.title), el('span', '', c.asks ? 'Needs your answer' : c.busy ? 'Working' : when(c.at)), el('span', '', ` · ${c.project}`)); b.onclick = () => go(c.id); return b; }));
      if (!d.chats.length) main.append(el('p', 'empty', d.projects.length ? 'No chats yet. Write below what DROPs should do.' : 'Open a project in DROPs on the computer first. Then you can write to it from here.'));
      return;
    }
    const low = main.scrollHeight - main.scrollTop - main.clientHeight < 80;
    $('title').textContent = d.title; $('stop').hidden = !d.busy; $('look').hidden = !d.picture; foot(true, false);
    const parts = d.lines.map((m) => el('div', `msg ${m.who}`, m.text));
    if (d.text) parts.push(el('div', 'msg drops', d.text));
    for (const a of d.asks) parts.push(question(a));
    if (d.busy) parts.push(el('div', 'step', d.step || 'Working…'));
    main.replaceChildren(...parts); if (low) main.scrollTop = main.scrollHeight;
  }

  function question(a) {
    const card = el('section', `ask${a.danger ? ' danger' : ''}`), row = el('div'); card.append(el('b', '', a.title));
    if (a.what) card.append(el('pre', '', a.what)); if (a.why) card.append(el('p', 'step', a.why));
    const give = (label, decision, text, cls = '') => { const b = el('button', cls, label); b.onclick = async () => { for (const x of row.children) /** @type {any} */ (x).disabled = true; await act({ do: 'answer', chat, ask: a.id, decision, text }); }; row.append(b); };
    if (a.kind === 'permission') { give('Allow once', 'allow', '', 'go'); give('Do not allow', 'deny', ''); } else { for (const o of a.options) give(o, 'answer', o); if (!a.options.length) card.append(el('p', 'step', 'Write your answer below.')); }
    card.append(row); return card;
  }

  async function tick() {
    clearTimeout(timer);
    if (me && !document.hidden) {
      const of = chat;
      try { const d = await ask(of ? { do: 'chat', chat: of } : { do: 'chats' }); if (of === chat) { draw(d); note(); } }
      catch (e) { if (me) note(e.name === 'TypeError' || e.name === 'TimeoutError' ? 'DROPs cannot be reached. Is the computer on, and the phone in its network?' : e.message); }
    }
    clearTimeout(timer); timer = setTimeout(tick, 1500);
  }
  async function act(what) { try { const r = await ask(what); drawn = ''; tick(); return r || true; } catch (e) { note(e.message); drawn = ''; return null; } }
  function go(id) { chat = id; drawn = ''; $('main').replaceChildren(el('p', 'empty', 'Loading…')); tick().then(() => { $('main').scrollTop = $('main').scrollHeight; }); }

  const grow = () => { const t = $('text'); t.style.height = 'auto'; t.style.height = `${t.scrollHeight + 2}px`; };
  $('text').oninput = grow; $('back').onclick = () => go(null);
  $('stop').onclick = () => act({ do: 'stop', chat });
  $('look').onclick = async () => { const p = await ask({ do: 'picture', chat }).catch((e) => { note(e.message); }); if (!p?.data) return; const img = el('img'); img.src = `data:${p.type};base64,${p.data}`; img.alt = 'The last picture DROPs made'; clearTimeout(timer); $('main').replaceChildren(img); drawn = ''; timer = setTimeout(tick, 15_000); };
  $('send').onclick = async () => {
    const text = $('text').value.trim(); if (!text) return; $('send').disabled = true;
    const r = await act(chat ? { do: 'send', chat, text } : { do: 'new', project: $('project').value, text }); $('send').disabled = false;
    if (!r) return; $('text').value = ''; grow(); if (r.chat && r.chat !== chat) go(r.chat); else $('main').scrollTop = $('main').scrollHeight;
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  const code = /^#p=([\w-]+)$/.exec(location.hash);
  (code ? join(code[1]) : Promise.resolve()).then(() => { draw(); tick(); });
  window.addEventListener('hashchange', () => { const c = /^#p=([\w-]+)$/.exec(location.hash); if (c) join(c[1]).then(() => { note(); draw(); tick(); }); });
})();
