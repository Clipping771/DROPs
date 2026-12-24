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

// The services' own marks, only to recognise them by (drawings: Simple Icons, CC0; Context7 shows its maker Upstash).
const SERVICE_LOGOS = {
  notion: '<path fill="#000000" d="M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z"/>',
  linear: '<path fill="#5E6AD2" d="M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z"/>',
  atlassian: '<path fill="#0052CC" d="M7.12 11.084a.683.683 0 00-1.16.126L.075 22.974a.703.703 0 00.63 1.018h8.19a.678.678 0 00.63-.39c1.767-3.65.696-9.203-2.406-12.52zM11.434.386a15.515 15.515 0 00-.906 15.317l3.95 7.9a.703.703 0 00.628.388h8.19a.703.703 0 00.63-1.017L12.63.38a.664.664 0 00-1.196.006z"/>',
  sentry: '<path fill="#362D59" d="M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.478 15.478 0 0 1 8.53 12.811h-2.221A13.301 13.301 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.16 5.16 0 0 0-1.614-.913L.296 19.275a2.182 2.182 0 0 0 .812 2.999 2.24 2.24 0 0 0 1.086.288h6.983a9.322 9.322 0 0 0-3.845-8.318l1.11-1.922a11.47 11.47 0 0 1 4.95 10.24h5.915a17.242 17.242 0 0 0-7.885-15.28l2.244-3.845a.37.37 0 0 1 .504-.13c.255.14 9.75 16.708 9.928 16.9a.365.365 0 0 1-.327.543h-2.287c.029.612.029 1.223 0 1.831h2.297a2.206 2.206 0 0 0 1.922-3.31z"/>',
  canva: '<path fill="#00A3AB" d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zM6.962 7.68c.754 0 1.337.549 1.405 1.2.069.583-.171 1.097-.822 1.406-.343.171-.48.172-.549.069-.034-.069 0-.137.069-.206.617-.514.617-.926.548-1.508-.034-.378-.308-.618-.583-.618-1.2 0-2.914 2.674-2.674 4.629.103.754.549 1.646 1.509 1.646.308 0 .65-.103.96-.24.5-.264.799-.47 1.097-.8-.073-.885.704-2.046 1.851-2.046.515 0 .926.205.96.583.068.514-.377.582-.514.582s-.378-.034-.378-.17c-.034-.138.309-.07.275-.378-.035-.206-.24-.274-.446-.274-.72 0-1.131.994-1.029 1.611.035.275.172.549.447.549.205 0 .514-.31.617-.755.068-.308.343-.514.583-.514.102 0 .17.034.205.171v.138c-.034.137-.137.548-.102.651 0 .069.034.171.17.171.092 0 .436-.18.777-.459.117-.59.253-1.298.253-1.357.034-.24.137-.48.617-.48.103 0 .171.034.205.171v.138l-.136.617c.445-.583 1.097-.994 1.508-.994.172 0 .309.102.309.274 0 .103 0 .274-.069.446-.137.377-.309.96-.412 1.474 0 .137.035.274.207.274.171 0 .685-.206 1.096-.754l.007-.004c-.002-.068-.007-.134-.007-.202 0-.411.035-.754.104-.994.068-.274.411-.514.617-.514.103 0 .205.069.205.171 0 .035 0 .103-.034.137-.137.446-.24.857-.24 1.269 0 .24.034.582.102.788 0 .034.035.069.07.069.068 0 .548-.445.89-1.028-.308-.206-.48-.549-.48-.96 0-.72.446-1.097.858-1.097.343 0 .617.24.617.72 0 .308-.103.65-.274.96h.102a.77.77 0 0 0 .584-.24.293.293 0 0 1 .134-.117c.335-.425.83-.74 1.41-.74.48 0 .924.205.959.582.068.515-.378.618-.515.618l-.002-.002c-.138 0-.377-.035-.377-.172 0-.137.309-.068.274-.376-.034-.206-.24-.275-.446-.275-.686 0-1.13.891-1.028 1.611.034.275.171.583.445.583.206 0 .515-.308.652-.754.068-.274.343-.514.583-.514.103 0 .17.034.205.171 0 .069 0 .206-.137.652-.17.308-.171.48-.137.617.034.274.171.48.309.583.034.034.068.102.068.102 0 .069-.034.138-.137.138-.034 0-.068 0-.103-.035-.514-.205-.72-.548-.789-.891-.205.24-.445.377-.72.377-.445 0-.89-.411-.96-.926a1.609 1.609 0 0 1 .075-.649c-.203.13-.422.203-.623.203h-.17c-.447.652-.927 1.098-1.27 1.303a.896.896 0 0 1-.377.104c-.068 0-.171-.035-.205-.104-.095-.152-.156-.392-.193-.667-.481.527-1.145.805-1.453.805-.343 0-.548-.206-.582-.55v-.376c.102-.754.377-1.2.377-1.337a.074.074 0 0 0-.069-.07c-.24 0-1.028.824-1.166 1.373l-.103.445c-.068.309-.377.515-.582.515-.103 0-.172-.035-.206-.172v-.137l.046-.233c-.435.31-.87.508-1.075.508-.308 0-.48-.172-.514-.412-.206.274-.445.412-.754.412-.352 0-.696-.24-.862-.593-.244.275-.523.553-.852.764-.48.309-1.028.549-1.68.549-.582 0-1.097-.309-1.371-.583-.412-.377-.651-.96-.686-1.509-.205-1.68.823-3.84 2.4-4.8.378-.205.755-.343 1.132-.343zm9.77 3.291c-.104 0-.172.172-.172.343 0 .274.137.583.309.755a1.74 1.74 0 0 0 .102-.583c0-.343-.137-.515-.24-.515z"/>',
  supabase: '<path fill="#249361" d="M11.9 1.036c-.015-.986-1.26-1.41-1.874-.637L.764 12.05C-.33 13.427.65 15.455 2.409 15.455h9.579l.113 7.51c.014.985 1.259 1.408 1.873.636l9.262-11.653c1.093-1.375.113-3.403-1.645-3.403h-9.642z"/>',
  cloudflare: '<path fill="#F38020" d="M16.5088 16.8447c.1475-.5068.0908-.9707-.1553-1.3154-.2246-.3164-.6045-.499-1.0615-.5205l-8.6592-.1123a.1559.1559 0 0 1-.1333-.0713c-.0283-.042-.0351-.0986-.021-.1553.0278-.084.1123-.1484.2036-.1562l8.7359-.1123c1.0351-.0489 2.1601-.8868 2.5537-1.9136l.499-1.3013c.0215-.0561.0293-.1128.0147-.168-.5625-2.5463-2.835-4.4453-5.5499-4.4453-2.5039 0-4.6284 1.6177-5.3876 3.8614-.4927-.3658-1.1187-.5625-1.794-.499-1.2026.119-2.1665 1.083-2.2861 2.2856-.0283.31-.0069.6128.0635.894C1.5683 13.171 0 14.7754 0 16.752c0 .1748.0142.3515.0352.5273.0141.083.0844.1475.1689.1475h15.9814c.0909 0 .1758-.0645.2032-.1553l.12-.4268zm2.7568-5.5634c-.0771 0-.1611 0-.2383.0112-.0566 0-.1054.0415-.127.0976l-.3378 1.1744c-.1475.5068-.0918.9707.1543 1.3164.2256.3164.6055.498 1.0625.5195l1.8437.1133c.0557 0 .1055.0263.1329.0703.0283.043.0351.1074.0214.1562-.0283.084-.1132.1485-.204.1553l-1.921.1123c-1.041.0488-2.1582.8867-2.5527 1.914l-.1406.3585c-.0283.0713.0215.1416.0986.1416h6.5977c.0771 0 .1474-.0489.169-.126.1122-.4082.1757-.837.1757-1.2803 0-2.6025-2.125-4.727-4.7344-4.727"/>',
  context7: '<path fill="#00A571" d="M13.8027 0C11.193 0 8.583.9952 6.5918 2.9863c-3.9823 3.9823-3.9823 10.4396 0 14.4219 1.9911 1.9911 5.2198 1.9911 7.211 0 1.991-1.9911 1.991-5.2198 0-7.211L12 12c.9956.9956.9956 2.6098 0 3.6055-.9956.9955-2.6099.9955-3.6055 0-2.9866-2.9868-2.9866-7.8297 0-10.8164 2.9868-2.9868 7.8297-2.9868 10.8164 0l1.8028-1.8028C19.0225.9952 16.4125 0 13.8027 0zM12 12c-.9956-.9956-.9956-2.6098 0-3.6055.9956-.9955 2.6098-.9955 3.6055 0 2.9867 2.9868 2.9867 7.8297 0 10.8164-2.9867 2.9868-7.8297 2.9868-10.8164 0l-1.8028 1.8028c3.9823 3.9822 10.4396 3.9822 14.4219 0 3.9823-3.9824 3.9823-10.4396 0-14.4219-.9956-.9956-2.3006-1.4922-3.6055-1.4922-1.3048 0-2.6099.4966-3.6054 1.4922-1.9912 1.9912-1.9912 5.2198 0 7.211z"/>',
  mslearn: '<path fill="#F25022" d="M1 1h10.5v10.5H1z"/><path fill="#7FBA00" d="M12.5 1H23v10.5H12.5z"/><path fill="#00A4EF" d="M1 12.5h10.5V23H1z"/><path fill="#FFB900" d="M12.5 12.5H23V23H12.5z"/>',
};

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
          <div class="plug-row"><span class="plug-logo" aria-hidden="true">${icon('folder')}</span><div class="plug-text"><b>Plugin from a folder</b><span class="muted">A folder with a plugin.json. You see what it may do before it is installed.</span></div><button type="button" class="btn sm" id="plugFolder">Choose folder</button></div>
          <div class="plug-row"><span class="plug-logo" aria-hidden="true">${icon('terminal')}</span><div class="plug-text"><b>Your own server</b><span class="muted">An MCP server: a web address, or a command that starts it.</span></div><button type="button" class="btn sm" id="plugServer" aria-expanded="false" aria-controls="plugForm">Add server</button></div>
          <form id="plugForm" class="plug-form" hidden>
            <label>Name<input class="input" id="plugName" required maxlength="40" pattern="[A-Za-z0-9_\\-]+" title="Letters, numbers, - and _" autocomplete="off"></label>
            <label>Address or command<input class="input" id="plugTarget" required placeholder="https://example.com/mcp, http://127.0.0.1:8080/mcp  or  npx -y some-mcp-server" autocomplete="off" spellcheck="false"></label>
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

    const plain = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    const button = (label, name, run, cls = 'btn sm') => {
      const b = h('button', cls, label); b.type = 'button'; b.setAttribute('aria-label', `${label}: ${name}`);
      b.onclick = async () => { b.disabled = true; try { await run(); } catch (e) { toast(plain(e)); } finally { b.disabled = false; } await refresh(); };
      return b;
    };
    const line = (type, id, name, what, state = '', tone = 'muted', actions = []) => {
      const r = h('div', 'plug-row'); r.dataset.kind = type; r.dataset.id = id; r.dataset.find = `${name} ${what}`.toLowerCase();
      const text = h('div', 'plug-text'); text.append(h('b', '', name), h('span', 'muted', what));
      const st = h('span', `plug-state ${tone}`, state); st.title = state;
      const logo = h('span', 'plug-logo'); logo.setAttribute('aria-hidden', 'true');
      const mark = type === 'service' && SERVICES.some((x) => x.id === id && x.name === name) && SERVICE_LOGOS[id];
      if (mark) { logo.classList.add('brand'); logo.innerHTML = `<svg viewBox="0 0 24 24">${mark}</svg>`; }
      else logo.innerHTML = icon(type === 'plugin' ? 'plug' : type === 'skill' ? 'sparkles' : id === 'deepwiki' ? 'bookmark' : 'globe');
      r.append(logo, text, st, ...actions);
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
      if (!on && !(await confirmBox(`Let DROPs use ${name} without asking?`, 'In Full auto, DROPs then does everything there by itself. That includes deleting and overwriting, and DROPs cannot undo it: keep a backup of your work.\n\nThe other modes still ask before anything the server marks as risky. Without this, Full auto does not use the server at all.', 'Let it'))) return;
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
      // A program on this PC (Unity, Blender, a server of your own) is reached only when the user says so; every other private address stays blocked.
      const local = web && /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(URL.parse(target)?.hostname || '');
      if (local && !(await confirmBox('Connect to a program on this computer?', `DROPs may then talk to:\n\n${target}\n\nThe program has to be running. Add it only when you know what it is.`, 'Connect'))) return;
      try { await addServer(id, web ? { url: target, ...(local ? { allowLocal: true } : {}) } : { command: words[0], args: words.slice(1) }); if (servers()[id]) { e.target.reset(); e.target.hidden = true; } } catch (err) { toast(plain(err)); }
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
