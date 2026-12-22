// @ts-check
// The Plugins page: everything that gives DROPs more abilities, in one place that the side menu shows.
// Connect a service with one click, install a plugin from a folder, add a server of your own, see and remove skills.
// Classic script loaded before panels.js; app.js globals are used at call time.
'use strict';

// They publish an MCP server and let an app register itself (checked 2026-12-22), or need no account (`open`).
const SERVICES = [
  { id: 'notion', name: 'Notion', what: 'Read and write your pages and databases', url: 'https://mcp.notion.com/mcp' },
  { id: 'linear', name: 'Linear', what: 'Issues, projects and comments', url: 'https://mcp.linear.app/mcp' },
  { id: 'atlassian', name: 'Jira and Confluence', what: 'Issues and pages from Atlassian', url: 'https://mcp.atlassian.com/v1/mcp' },
  { id: 'sentry', name: 'Sentry', what: 'Errors from your running apps', url: 'https://mcp.sentry.dev/mcp' },
  { id: 'canva', name: 'Canva', what: 'Find, create and export designs', url: 'https://mcp.canva.com/mcp' },
  { id: 'supabase', name: 'Supabase', what: 'Your databases and projects', url: 'https://mcp.supabase.com/mcp' },
  { id: 'cloudflare', name: 'Cloudflare', what: 'Workers, storage and databases', url: 'https://bindings.mcp.cloudflare.com/mcp' },
  { id: 'context7', name: 'Context7', what: 'Current documentation of code libraries', url: 'https://mcp.context7.com/mcp', open: true },
  { id: 'deepwiki', name: 'DeepWiki', what: 'Explains public GitHub projects', url: 'https://mcp.deepwiki.com/mcp', open: true },
  { id: 'mslearn', name: 'Microsoft Learn', what: 'Official Microsoft documentation', url: 'https://learn.microsoft.com/api/mcp', open: true },
];

window.PluginsUI = (() => {
  let offMcp = null;

  function openPlugins() {
    if ($('.plugins-page')) return;
    $('.settings-page #closeSettingsTop')?.click();
    const o = h('div', 'settings-page plugins-page');
    o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-label', 'Plugins');
    o.innerHTML = `<div class="set-window plug-window"><div class="set-main">
      <button type="button" class="icon-btn set-close-top" id="closePlugins" title="Close (Esc)" aria-label="Close plugins">${icon('x')}</button>
      <div class="set-scroll"><div class="set-inner">
        <h2 class="plug-title">Plugins</h2><p class="set-desc">Give DROPs more abilities: connect the services you use, or add your own.</p>
        <div class="plug-bar">
          <input class="input" id="plugSearch" type="search" placeholder="Search" aria-label="Search plugins" autocomplete="off">
          <div class="plug-tabs" role="group" aria-label="Show">${[['all', 'All'], ['service', 'Services'], ['plugin', 'Plugins'], ['skill', 'Skills']].map(([k, l]) => `<button type="button" data-kind="${k}" aria-pressed="${k === 'all'}">${l}</button>`).join('')}</div>
        </div>
        <section id="plugMine"><h3>Yours</h3><div class="plug-list"></div></section>
        <section id="plugMore"><h3>Connect a service</h3><div class="plug-list"></div>
          <p class="muted plug-note">You sign in on the service's own page, in your browser. DROPs never sees your password. Gmail, Google Calendar, Slack and GitHub only accept apps registered with them, so they are not here yet.</p></section>
        <section id="plugAdd"><h3>Add your own</h3><div class="plug-list">
          <div class="plug-row"><div class="plug-text"><b>Plugin from a folder</b><span class="muted">A folder with a plugin.json. You see what it may do before it is installed.</span></div><button type="button" class="btn sm" id="plugFolder">Choose folder</button></div>
          <div class="plug-row"><div class="plug-text"><b>Your own server</b><span class="muted">An MCP server: a web address, or a command that starts it.</span></div><button type="button" class="btn sm" id="plugServer" aria-expanded="false" aria-controls="plugForm">Add server</button></div>
          <form id="plugForm" class="plug-form" hidden>
            <label>Name<input class="input" id="plugName" required maxlength="40" pattern="[A-Za-z0-9_\\-]+" title="Letters, numbers, - and _" autocomplete="off"></label>
            <label>Address or command<input class="input" id="plugTarget" required placeholder="https://example.com/mcp  or  npx -y some-mcp-server" autocomplete="off" spellcheck="false"></label>
            <button class="btn sm primary">Add</button>
          </form></div></section>
        <p class="muted" id="plugNone" hidden>Nothing found.</p>
      </div></div></div></div>`;
    document.body.appendChild(o);
    const release = trapFocus(o);
    const before = document.activeElement;
    const close = () => { release(); offMcp?.(); offMcp = null; document.removeEventListener('keydown', onKey, true); o.remove(); /** @type {HTMLElement | null} */ (before)?.focus?.(); };
    const onKey = (e) => { if (e.key === 'Escape' && !$('.overlay')) { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    $('#closePlugins', o).onclick = close;
    o.onclick = (e) => { if (e.target === o) close(); };

    let kind = 'all', rows = [], plugins = [], skills = [];
    const servers = () => S.settings?.mcpServers || {};
    const saveServers = async (next) => { S.settings = await api.setSettings({ mcpServers: next }); };

    const button = (label, name, run, cls = 'btn sm') => {
      const b = h('button', cls, label); b.type = 'button'; b.setAttribute('aria-label', `${label}: ${name}`);
      b.onclick = async () => { b.disabled = true; try { await run(); } catch (e) { toast(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); } finally { b.disabled = false; } await refresh(); };
      return b;
    };
    const line = (type, id, name, what, state = '', tone = 'muted', actions = []) => {
      const r = h('div', 'plug-row'); r.dataset.kind = type; r.dataset.id = id; r.dataset.find = `${name} ${what}`.toLowerCase();
      const text = h('div', 'plug-text'); text.append(h('b', '', name), h('span', 'muted', what));
      const st = h('span', `plug-state ${tone}`, state); st.title = state;
      r.append(text, st, ...actions);
      return r;
    };

    // Saving approves every saved server, so one that still waits for approval has to be looked at first.
    const mayAdd = () => { const w = rows.find((x) => x.status === 'approval required'); if (w) toast(`"${w.name}" waits for your approval. Approve or remove it first.`); return !w; };
    const addServer = async (id, cfg) => { if (mayAdd()) await saveServers({ ...servers(), [id]: cfg }); };
    const removeServer = async (id, svc) => {
      const next = { ...servers() }; delete next[id];
      await saveServers(next);
      toast(svc && !svc.open ? `${svc.name} is disconnected here. To end its access for good, also remove DROPs in your account there.` : `"${id}" is removed.`);
    };
    const approve = async () => {
      const wait = rows.filter((x) => x.status === 'approval required');
      const list = wait.map((x) => `${x.name}: ${x.command || servers()[x.name]?.url || ''}`).join('\n');
      if (await confirmBox('Allow these servers?', `A command among them starts as a program on your computer, with your permissions:\n\n${list}`, 'Allow')) await saveServers({ ...servers() });
    };
    const toggleTrust = async (id, name) => {
      const cfg = servers()[id], on = cfg.trust === true;
      if (!on && !(await confirmBox(`Let DROPs use ${name} without asking?`, 'DROPs may then read and change things there by itself, in every mode, also in Full auto. Without this, Full auto does not use it and the other modes ask first.', 'Let it'))) return;
      const next = { ...cfg }; if (on) delete next.trust; else next.trust = true;
      if (mayAdd()) await saveServers({ ...servers(), [id]: next });
    };

    const serverLine = (id) => {
      const cfg = servers()[id], svc = SERVICES.find((x) => x.id === id && x.url === cfg.url), row = rows.find((x) => x.name === id), name = svc?.name || id;
      const acts = [];
      let state = 'Connecting…', tone = 'muted';
      if (cfg.disabled) state = 'Switched off';
      else if (row?.signIn) { state = `Opens ${row.signIn}`; acts.push(button('Sign in', name, () => api.mcpSignIn(id, row.signIn))); }
      else if (row?.status === 'connected') {
        state = `Connected · ${row.tools.length} tool${row.tools.length === 1 ? '' : 's'}`; tone = 'ok-text';
        acts.push(button(cfg.trust === true ? 'Asks nothing' : 'Asks first', name, () => toggleTrust(id, name), 'btn ghost sm'));
      } else if (row?.status === 'approval required') { state = 'Waits for your approval'; acts.push(button('Approve', name, approve)); }
      else if (row?.status === 'signing in') state = 'Finish in your browser';
      else if (row?.status === 'error') { state = row.error; tone = 'err-text'; acts.push(button('Try again', name, () => api.mcpReconnect())); }
      acts.push(button(svc ? 'Disconnect' : 'Remove', name, () => removeServer(id, svc), 'btn ghost sm'));
      return line('service', id, name, svc?.what || cfg.url || [cfg.command, ...(cfg.args || [])].join(' '), state, tone, acts);
    };
    const accessText = (list) => (list?.length ? list.map((a) => `• ${a}`).join('\n') : '• Nothing beyond its own files');
    const updatePlugin = async (p) => {
      const u = await api.pluginsInspectUpdate(p.name);
      if (!u.changed) return toast(`${p.name} is up to date.`);
      if (await confirmBox(`Update ${p.name} to ${u.newVersion}?`, `After the update it may:\n${accessText(u.access)}${u.addedAccess.length ? `\n\nNew:\n${accessText(u.addedAccess)}` : ''}`, 'Update')) await api.pluginsUpdate(p.name, { approve: true, expectedDigest: u.digest });
    };
    const mine = () => [
      ...plugins.map((p) => line('plugin', p.name, p.name, p.description || 'Plugin', `Version ${p.version}`, 'muted', [
        button('Update', p.name, () => updatePlugin(p), 'btn ghost sm'),
        button('Remove', p.name, async () => { if (await confirmBox(`Remove ${p.name}?`, 'Its skills, commands, servers and hooks are removed too.', 'Remove')) await api.pluginsRemove(p.name); }, 'btn ghost sm')])),
      ...Object.keys(servers()).map(serverLine),
      ...skills.map((k) => line('skill', k.name, k.name, k.description || 'Skill', k.source || '', 'muted', [button('Remove', k.name, () => api.skillsRemove(k.name), 'btn ghost sm')])),
    ];

    const paint = () => {
      const q = $('#plugSearch', o).value.trim().toLowerCase();
      const show = (r) => (kind === 'all' || r.dataset.kind === kind) && (!q || r.dataset.find.includes(q));
      const own = mine(), shown = own.filter(show);
      const more = SERVICES.filter((x) => !servers()[x.id]).map((x) => line('service', x.id, x.name, x.what, x.open ? 'No account needed' : '', 'muted', [button('Connect', x.name, () => addServer(x.id, { url: x.url, ...(x.allowLocal ? { allowLocal: true } : {}) }))])).filter(show);
      const focus = /** @type {HTMLElement | null | undefined} */ (document.activeElement?.closest?.('.plugins-page .plug-row'))?.dataset.id;
      const empty = { all: 'Nothing yet. Connect a service below.', service: 'Nothing connected yet.', plugin: 'No plugin installed yet.', skill: 'No skill added yet. Ask in a chat, for example "find a skill for release notes".' }[kind];
      $('#plugMine .plug-list', o).replaceChildren(...(shown.length ? shown : [h('p', 'muted plug-empty', empty)]));
      $('#plugMine', o).hidden = !!q && !shown.length;
      $('#plugMore .plug-list', o).replaceChildren(...more);
      $('#plugMore', o).hidden = !more.length;
      $('#plugAdd', o).hidden = !!q || kind === 'skill';
      $('#plugNone', o).hidden = !q || !!(shown.length || more.length);
      if (focus) $(`.plug-row[data-id="${CSS.escape(focus)}"] button`, o)?.focus();
    };
    const refresh = async () => {
      if (!o.isConnected) return;
      [rows, plugins, skills] = await Promise.all([api.mcpStatus(), api.pluginsList().catch(() => []), api.skillsInstalled().catch(() => [])]);
      if (o.isConnected) paint();
    };

    $('#plugSearch', o).oninput = paint;
    for (const b of $$('.plug-tabs button', o)) b.onclick = () => { kind = b.dataset.kind; for (const x of $$('.plug-tabs button', o)) x.setAttribute('aria-pressed', String(x === b)); paint(); };
    $('#plugServer', o).onclick = (e) => { const f = $('#plugForm', o); f.hidden = !f.hidden; e.currentTarget.setAttribute('aria-expanded', String(!f.hidden)); if (!f.hidden) $('#plugName', o).focus(); };
    $('#plugForm', o).onsubmit = async (e) => {
      e.preventDefault();
      const id = $('#plugName', o).value.trim(), target = $('#plugTarget', o).value.trim();
      if (servers()[id]) return toast(`"${id}" exists already. Choose another name.`);
      const web = /^https?:\/\//i.test(target), words = [...target.matchAll(/"([^"]*)"|(\S+)/g)].map((x) => x[1] ?? x[2]);
      if (!web && !(await confirmBox('Start this program?', `It runs on your computer with your permissions every time DROPs starts:\n\n${target}\n\nAdd it only when you trust its maker.`, 'Add and start'))) return;
      try { await addServer(id, web ? { url: target } : { command: words[0], args: words.slice(1) }); if (servers()[id]) { e.target.reset(); e.target.hidden = true; } } catch (err) { toast(String(err?.message || err)); }
      await refresh();
    };
    $('#plugFolder', o).onclick = async () => {
      try {
        const info = await api.pluginsPick();
        if (!info) return;
        if (!(await confirmBox(`Install ${info.name} ${info.version}?`, `${info.description ? `${info.description}\n\n` : ''}This plugin:\n${accessText(info.access)}\n\nInstall it only when you trust its maker.`, 'Install'))) return;
        await api.pluginsInstall(info.sourceDir, { approve: true, expectedDigest: info.digest });
        S.settings = await api.getSettings();
        toast(`${info.name} is installed.`);
      } catch (err) { toast(String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
      await refresh();
    };
    offMcp = api.onMcp((list) => { rows = list || []; paint(); });
    paint(); refresh();
    $('#plugSearch', o).focus();
  }

  return { openPlugins };
})();
