/* DROPs Settings: the words of every page, and how each setting is read and saved. How it looks and moves is in settings-view.js. */
'use strict';

window.SettingsUI = (() => {
  const LANGS = [['auto', 'Auto: the language you write in'], ['en', 'English'], ['bn', 'বাংলা (Bengali)'], ['hi', 'हिन्दी (Hindi)'], ['ur', 'اردو (Urdu)'], ['ar', 'العربية (Arabic)'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'], ['pt', 'Português'], ['zh', '中文'], ['ja', '日本語'], ['id', 'Bahasa Indonesia']];
  const MCP_EXAMPLE = `{
  "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:/data"] },
  "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "…" } },
  "docs": { "url": "https://example.com/mcp", "trust": true }
}`;
  const SHORTCUTS = [
    ['Command palette', 'Ctrl K'], ['New chat', 'Ctrl N'], ['Open project', 'Ctrl O'], ['Settings', 'Ctrl ,'],
    ['Toggle sidebar', 'Ctrl B'], ['Toggle right panel', 'Ctrl J'], ['Two chats side by side', 'Ctrl \\'], ['Focus the message box', 'Ctrl L'],
    ['Light / dark theme', 'Ctrl Shift L'], ['Focus mode', 'Ctrl Shift F'], ['Studio mode', 'Ctrl Shift S'], ['Mission Control', 'Ctrl Shift M'],
    ['Inline AI edit in editor', 'Ctrl K'], ['Save file in editor', 'Ctrl S'], ['Cycle permission mode', 'Shift Tab'],
    ['New line in a message', 'Shift Enter'], ['Stop the agent', 'Esc'], ['While the agent works: queue a message for later (Enter sends now)', 'Ctrl Enter'],
  ];

  /** The words of every page: what is saved, what it is called, and what it means. */
  /** Joining, seeing and removing phones. These act at once and have nothing to do with Save. */
  function phonePart(m) {
    const t = window.uiText, say = $('#phonePageSay', m), onOff = $('#phoneSwitch', m), add = $('#phoneAdd', m), spot = $('#phoneJoin', m), list = $('#phoneList', m);
    let state = { on: false, phones: [], addresses: [] };
    const draw = (now) => {
      state = now; onOff.textContent = t(now.on ? 'Switch off' : 'Switch on'); add.hidden = !now.on; if (!now.on) spot.hidden = true;
      say.className = 'set-say';
      say.textContent = !now.on ? '' : !now.addresses.length ? t('This computer is in no network that a phone could reach. Connect it to your Wi-Fi.') : t(now.addresses[0].kind === 'tailscale' ? 'On. Works from everywhere through Tailscale.' : 'On. Works in the same Wi-Fi. To use it on the way, install the free app Tailscale on this computer and on the phone.');
      list.replaceChildren(...now.phones.map((p) => {
        const row = h('div', 'set-item'), text = h('div', 'set-text'), out = h('button', 'set-btn', t('Remove'));
        text.append(h('b', '', p.name), h('p', '', new Date(p.seen || p.at).toLocaleString())); out.type = 'button'; out.setAttribute('aria-label', `${t('Remove')} ${p.name}`);
        out.onclick = async () => draw(await api.phoneRemove(p.id)); row.append(text, out); return row;
      }));
    };
    const run = async (work) => { try { await work(); } catch (e) { say.className = 'set-say err-text'; say.textContent = t(String(e.message || e).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '')); } };
    const code = (ip) => run(async () => {
      const j = await api.phoneJoin(ip), img = h('img'); img.src = `data:image/svg+xml;utf8,${encodeURIComponent(j.svg)}`; img.alt = t('Code to scan with the phone');
      const words = h('div'); words.append(h('b', '', t('Scan this with the camera of your phone')), h('p', '', t('It works for one phone and for five minutes. Show it to nobody else: who scans it can give DROPs orders on this computer. Use it only in a Wi-Fi you trust; in a foreign one take Tailscale.')));
      if (state.addresses.length > 1) for (const a of state.addresses) { const b = h('button', 'set-btn', t(a.kind === 'tailscale' ? 'Works everywhere (Tailscale)' : 'Only at home (Wi-Fi)')); b.type = 'button'; b.title = a.ip; b.setAttribute('aria-pressed', String(j.url.includes(`//${a.ip}:`))); b.onclick = () => code(a.ip); words.append(b); }
      words.append(h('p', '', t('If the page does not open: Windows asks once whether DROPs may be reached, allow it. At home also set your Wi-Fi to Private in the Windows network settings, else Windows keeps the phone out.')));
      spot.replaceChildren(img, words); spot.hidden = false; spot.scrollIntoView({ block: 'nearest' });
    });
    onOff.onclick = () => run(async () => draw(await api.phoneSwitch(!state.on)));
    add.onclick = () => code();
    const off = api.onPhones(async (ev) => { if (!m.isConnected) { off?.(); return; } if (ev.what === 'joined') { spot.hidden = true; toast(`${t('Joined:')} ${ev.name}`); } draw(await api.phonePage()); });
    run(async () => draw(await api.phonePage()));
  }

  function pages() {
    const { row, flip, pick, seg, dots, line, list, input, field, num, area, chips, btn, does, fold, part } = window.SettingsView;
    const langs = LANGS.filter(([code]) => code !== 'auto'), t = window.uiText;
    const status = (id) => `<span class="set-say" id="${id}" role="status"></span>`;
    const label = (title, control) => `<label class="set-field">${t(title)}${control}</label>`;
    const note = (text) => `<p class="set-note">${t(text)}</p>`;
    const link = (id, text) => `<a id="${id}" class="set-btn quiet" href="#" target="_blank" rel="noopener noreferrer" hidden>${t(text)}</a>`;
    const thinking = { low: 'Short', medium: 'Normal', high: 'Long', xhigh: 'Longer', max: 'Longest' };
    const step = (id, text) => `<li${id ? ` data-of="${id}"` : ' class="on"'}><i></i>${t(text)}</li>`;
    const names = `${t('Names of your other projects')}</li>`;
    return {
      general: ['How new chats start, and how DROPs behaves on this computer.', `
        ${part('How freely may DROPs work?')}${note('From left to right it does more by itself. You can change it in every chat.')}
        ${line('setMode', 'How freely may DROPs work?', ['plan', 'sandbox', 'auto-review', 'yolo'].map((k) => [k, MODES[k].label, MODES[k].desc]))}
        ${part('New chats')}
        ${pick('setModel', 'Model', 'Auto picks the cheapest model that fits each request.', [], { find: 'default model' })}
        ${seg('setEffort', 'How long it thinks', 'Longer is better for hard problems, but slower and more expensive.', S.info.efforts.map((e) => [e, thinking[e] || e]), { find: 'reasoning effort' })}
        ${part('Language')}
        ${pick('setUiLang', 'Buttons and menus', '', langs, { find: 'interface language' })}
        ${pick('setLang', 'Answers from DROPs', 'Code stays as it is.', [['auto', 'The language you write in'], ...langs], { find: 'explanations language' })}
        ${flip('setExplain', 'Teach me while working', 'DROPs explains the idea behind every change.')}
        ${part('While you are away')}
        ${flip('setNotify', 'Show a notification', 'When DROPs is done or needs you, and its window is in the background.')}
        ${field('setPhone', 'Write to my phone', 'Free: install the ntfy app, subscribe to a long secret name, and put its address here. A Slack or Discord webhook works too. It only says that DROPs is done or needs you, nothing about your project.', 'placeholder="https://ntfy.sh/a-long-secret-name"', { end: btn('testPhone', 'Send a test'), status: 'phoneStatus', find: 'phone notification ntfy' })}
        ${does('Use DROPs from my phone', 'Write to DROPs, see what it does, answer and stop it, from a page in the browser of your phone. This computer must be on. Only phones you join here get in, and nothing of it is on the open internet.', btn('phoneSwitch', 'Switch on') + btn('phoneAdd', 'Join a phone'), { status: 'phonePageSay', find: 'phone mobile remote qr tailscale wifi' })}
        <div id="phoneJoin" class="set-phone" hidden></div><div id="phoneList"></div>
        ${flip('setKeepAwake', 'Keep the computer awake', 'Only while DROPs works and the computer is plugged in. Closing the lid still puts it to sleep.')}
        ${part('Opening and closing')}
        ${flip('setRestore', 'Open the last project', 'When DROPs starts.')}
        ${flip('setBackground', 'Keep running after closing the window', 'So scheduled tasks can start. Quit from the tray icon.')}
        ${flip('setUpdateCheck', 'Tell me about new versions', 'It asks GitHub once a day. Nothing is downloaded or installed by itself.')}
        ${seg('setSendKey', 'Send a message with', 'While a task runs, Enter replies, Ctrl+Enter queues, and Alt+Enter steers.', [['enter', 'Enter'], ['ctrl-enter', 'Ctrl + Enter']])}`],
      appearance: ['Change something and see it here at once.', `
        <div class="set-scene set-show" id="setShow" role="img" aria-label="${t('Preview')}"><div><b>Add a cart to the shop</b><p>The cart is ready. You can add, change and remove products, and the total follows.</p><ul><li>Read shop.html<span>84 lines</span></li><li>Changed cart.js<span>+42 −6</span></li><li>npm test<span>12 passed</span></li></ul><em>Open the page</em></div></div>
        ${seg('setTheme', 'Theme', '', [['system', 'Like the system'], ['light', 'Light'], ['dark', 'Dark']])}
        ${seg('setChatSize', 'Text size', 'Of the chat and the message box.', [['small', 'Small'], ['default', 'Normal'], ['large', 'Large']])}
        ${dots('setAccent', 'Accent color', 'For buttons and tabs.', [['mono', 'Black and white', 'var(--ink)'], ['ocean', 'Ocean blue', '#2f6fe4'], ['emerald', 'Emerald', '#159a6c'], ['violet', 'Violet', '#7f5ae0'], ['amber', 'Amber', '#e0a02c']])}
        ${seg('setChatWidth', 'Chat width', 'Wide uses more of a large screen.', [['default', 'Standard'], ['wide', 'Wide']])}
        ${seg('setDensity', 'Space between lines', 'Compact shows more at once.', [['default', 'Comfortable'], ['compact', 'Compact']])}
        ${seg('setChatActivity', 'Steps DROPs takes', 'Files it read, tests it ran.', [['inspector', 'Only in the details'], ['inline', 'Also in the chat']])}`],
      shortcuts: ['Click the keys, then press the new ones.', '<div id="setKbdList"></div>'],
      providers: ['A provider is a service whose models DROPs can use. You need at least one.', `
        ${part('Connected')}<div id="provActiveList"></div>
        ${part('Add a provider')}
        <div id="addBuiltIn"><div class="set-item wide" data-find="add provider api key connect claude gemini"><div class="set-two">${label('1. Choose a service', list('addProvPreset', 'Provider'))}${label('2. Paste its key', input('addBuiltInKey', 'API key', 'type="password" placeholder="Paste your key here"'))}</div><div class="set-acts">${btn('confirmAddBuiltIn', 'Connect', 'main')}${link('addBuiltInLink', 'I have no key yet')}${status('addBuiltInStatus')}</div><p class="set-more">${t('The key is tested, then saved encrypted on this computer.')}</p></div></div>
        ${fold('addCustomFields', 'My service is not in the list', 'any OpenAI-compatible address', `<div class="set-item wide" data-find="custom provider openai compatible gateway base url context size"><div class="set-two">${label('Name', input('addCustomName', 'Name', 'placeholder="For example Colab"'))}${label('Address', input('addCustomUrl', 'Base URL', 'placeholder="https://api.example.com/v1"'))}${label('Key, if it needs one', input('addCustomKey', 'API key of this server', 'type="password" placeholder="optional"'))}${label('Models, with commas between them', input('addCustomModels', 'Models', 'placeholder="found automatically"'))}<span id="addCustomSize">${label('Tokens it can read at once', input('addCustomContext', 'Context size', 'inputmode="numeric" placeholder="automatic"'))}</span></div><div class="set-acts">${btn('confirmAddCustom', 'Connect', 'main')}${btn('cancelAddCustom', 'Cancel', 'quiet')}${status('addProvStatus')}</div></div>`)}
        ${part('On this computer')}
        ${flip('setLmStudio', 'LM Studio', 'Free and private. In LM Studio, open Developer and press Start server.', { find: 'local offline' })}
        ${field('setLmUrl', 'Address of LM Studio', '', '', { end: btn('testLm', 'Test'), status: 'lmStatus', when: 'setLmStudio' })}`],
      models: ['DROPs starts with the cheapest model that fits, and takes a stronger one when a check fails.', `
        ${part('Limits for one task')}
        ${num('setMaxCost', 'It may cost at most', 'Then DROPs stops cleanly, and you can type “continue”.', 'min="0" step="0.5" placeholder="No limit"', 'dollars', { find: 'maximum cost budget limit usd' })}
        ${num('setMaxTok', 'It may use at most', 'About 750 words are 1,000 tokens.', 'min="0" step="50000" placeholder="No limit"', 'tokens', { find: 'maximum tokens budget limit' })}
        ${part('Choosing a model')}
        ${pick('setAutoProv', 'Auto chooses from', '', [['auto', 'Every provider'], ['fusion', 'Fusion: the best for each request'], ['anthropic', 'Claude'], ['gemini', 'Gemini'], ['ollama', 'Ollama']])}
        ${flip('setCheapSub', 'Cheap helpers', 'Research runs on the cheapest model of the same provider.')}
        ${flip('setFusionRouting', 'Mix providers in one task', 'Planning, editing and checking each get the best one.', { find: 'fusion routing' })}
        ${part('Models on this computer')}
        ${flip('setOllama', 'Ollama', 'Free and private, also without the internet.', { find: 'local offline' })}
        <div data-when="setOllama"><div id="ollamaDl" hidden>${row('Get a model', 'It is downloaded once.', `<div class="set-acts">${list('dlModel', 'Model to download')}${btn('dlStart', 'Download')}</div>`, { wide: true, status: 'dlNote', find: 'ollama local download' })}<div class="set-bar" id="dlBar" hidden><div></div></div></div>
        ${fold('ollamaMore', 'More about Ollama', 'address, memory and other models', `${field('setOllamaUrl', 'Address of Ollama', '', '', { end: btn('testOllama', 'Test'), status: 'ollamaStatus' })}
          ${num('setOllamaCtx', 'It reads at once', 'Automatic fits the memory of this computer.', 'min="4096" step="4096" placeholder="Automatic"', 'tokens', { find: 'ollama context window' })}
          ${field('dlOther', 'Another model', 'Any name from ollama.com/library. It needs tool support, such as qwen3 or llama3.1. Names ending in “-cloud” need paid Ollama credits.', 'placeholder="name of a model"', { end: btn('dlOtherStart', 'Download'), find: 'ollama download' })}`)}</div>`],
      agent: ['The way your task goes. The three checks can be switched on or off below.', `
        <div class="set-scene"><ol class="set-steps">${step('', 'It writes')}${step('setVerify', 'It tests')}${step('setCrossModelGate', 'Another model reads it')}${step('setDesignReview', 'A model looks at the page')}${step('', 'You see it')}</ol></div>
        ${part('Checking its work')}
        ${flip('setVerify', 'It tests before it says “done”', 'A real test, build or type check must pass, or it proves that the failure was already there.', { find: 'verification guard' })}
        ${flip('setCrossModelGate', 'Another model reads the changes', 'Needs two kinds of models connected.', { find: 'cross-model gate review' })}
        ${flip('setDesignReview', 'A model looks at changed pages', 'It compares a picture with your wish. One more call each time, at most two for one message.', { find: 'design second opinion' })}
        ${flip('setPagePictures', 'Show me the page before and after', 'Only when it looks different.')}
        ${part('Way of working')}
        ${flip('setSpecFirst', 'Show me a plan first', 'DROPs waits until you say yes.', { find: 'spec-first' })}
        ${flip('setAutonomous', 'Work longer by itself', 'More steps before it stops. It keeps to what it may do.', { find: 'autonomous mode' })}
        ${num('setSteps', 'Steps for one message', '', 'min="10" step="10"', 'steps', { find: 'maximum' })}
        ${fold('agentMore', 'For experts', '5 settings', `
          ${flip('setLightMode', 'Light mode', 'For small models and plain code tasks: short instructions, no reminders.')}
          ${flip('setQaAgent', 'A separate agent writes the checks', 'Before the coding starts, for a task with a SPEC.md.', { find: 'independent qa agent' })}
          ${flip('setParallelPlanning', 'Work on several files at once', 'Up to three steps that do not touch the same files.', { find: 'parallel' })}
          ${flip('setMilestoneCommit', 'Commit a checkpoint', 'After green tests.', { find: 'milestone git' })}
          ${pick('setPredictLevel', 'Think ahead', 'What DROPs does with the likely next step, in a copy of the project.', [['off', 'Nothing'], ['L0', 'Watch'], ['L1', 'Suggest it'], ['L2', 'Prepare it'], ['L3', 'Prepare several']], { find: 'predictive coding' })}`)}`],
      context: ['What DROPs knows in every chat.', `
        ${area('setInstr', 'Always remember this', 'Write it as you would tell a colleague.', 'For example: use pnpm, and write tests with Vitest.', { find: 'instructions' })}
        ${does('What it has learned', 'From its own mistakes. Remove what you do not agree with.', btn('ctxLessonsBtn', 'Open'), { find: 'lessons memory' })}
        ${num('setCompact', 'Summarise a long chat from', 'Lower is cheaper. Higher keeps more detail.', 'min="20000" step="10000"', 'tokens', { find: 'compact context' })}
        ${note('Rules for one project live in its DROPs.md, AGENTS.md or CLAUDE.md, and team rules in <code>.drops/rules/*.md</code>.')}`],
      tools: ['What DROPs may use besides your files.', `
        ${does('Plugins', 'Notion, Linear and other services. Also in the menu.', btn('openPluginsBtn', 'Open Plugins'))}
        ${flip('setComputer', 'Use apps on this computer', 'Mouse and keyboard, when you ask. It asks before each app and before delete, send or pay, never touches password fields, and stops when you move the mouse. In Full auto it does not ask first.', { find: 'computer use' })}
        ${flip('setSkillSearch', 'Look for skills online', 'From skills.sh, when it lacks know-how. It asks before adding one. In Full auto it adds them by itself, only from a few known publishers.')}
        ${flip('setOwnSkills', 'Keep what worked as a skill', 'Only commands that really ran, and only when the check passes twice. See and remove them in Plugins, Skills.', { find: 'learn own skills' })}`],
      safety: ['Destructive commands, writing outside the project and network requests ask first. Full auto never asks: it blocks the first two and lets network requests run. Secrets are masked before a model sees them.', `
        ${part('Commands')}
        ${chips('setAllowCmds', 'Run without asking', 'A * stands for anything. Dangerous commands still ask, and so does a chain of commands.', 'npm run build*', { find: 'allow always' })}
        ${chips('setDenyCmds', 'Never run', 'Blocked in every mode, also inside a chain of commands.', 'rm -rf*', { find: 'deny block' })}
        ${part('A closed room for commands')}
        ${seg('setOsSandbox', 'Sandbox of the system', 'Commands can write only to the project and the temp folder. The browser may not reach a server started inside it. On Windows some tools need a one-time permission; DROPs shows the command.', [['off', 'Never'], ['auto', 'In Full auto'], ['always', 'Always']])}
        ${flip('setOsSandboxNet', 'Internet in the sandbox', 'Without it, installing packages fails.', { find: 'network' })}
        ${fold('dockerMore', 'Docker', `<small data-when="setSandbox">${t('on')}</small><small data-unless="setSandbox">${t('off')}</small>`, `
          ${flip('setSandbox', 'Run commands in Docker', 'Docker must be installed. It is then used instead of the sandbox of the system.', { find: 'sandbox container' })}
          ${field('setSandboxImg', 'Docker image', 'Any image with bash, such as python:3.12.', '', { find: 'container' })}
          ${flip('setSandboxNet', 'Internet in Docker', 'Without it, installing packages fails.', { find: 'network sandbox' })}`)}`],
      privacy: ['What leaves this computer, and what stays.', `
        <div class="set-scene set-sides"><div><b>${t('Stays on this computer')}</b><ul><li>${t('Your chats')}</li><li>${t('Your keys, encrypted')}</li><li>${t('What DROPs has learned')}</li><li data-unless="setShareOtherProjects">${names}</ul></div><div><b>${t('Goes to the model you use')}</b><ul><li>${t('Your messages')}</li><li>${t('Files it reads for the task, with secrets masked')}</li><li data-when="setShareOtherProjects">${names}</ul></div></div>
        ${flip('setShareOtherProjects', 'Tell the model the names of my other projects', 'Names and folders only, from recent projects and folders nearby.')}
        ${row('Clear history', 'Removes chats, checkpoints, tasks, recent projects, unfinished work and what DROPs has learned.', `<div class="set-acts"><button type="button" class="set-btn bad" id="clearLocalHistory" aria-describedby="clearHistoryStatus">${t('Clear history…')}</button></div>`, { status: 'clearHistoryStatus', find: 'delete' })}`],
      advanced: ['Most people never need this page.', `
        ${fold('ownCommands', 'Your own commands', 'run something after each change', `
          ${field('setAfterEdit', 'After every changed file, run', 'A formatter, for example: <code>npx prettier --write {file}</code>. The output goes back to DROPs.', 'placeholder="nothing"')}
          ${area('setHooks', 'Hooks', 'Commands at fixed points of the work, as JSON: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, SubagentStop, PreCompact, Notification, SessionEnd and Stop. Each gets the event as JSON on stdin. Exit code 2 blocks, and what it prints to stderr is the reason; stdout is added as context.', '{"hooks": {"PostToolUse": [{"matcher": "write_file|edit_file", "command": "npm run lint --silent"}]}}', { mono: true, rows: 5, after: status('hooksErr') })}
          ${does('Slash commands', '<code>.drops/commands/review-pr.md</code> becomes <code>/review-pr</code>. <code>$ARGUMENTS</code> is what you type after it.', btn('openUserCmds', 'My folder') + btn('openProjCmds', 'Project folder'))}`)}
        ${fold('timeLimits', 'Time limits', 'how long DROPs waits', `
          ${num('setToolTimeoutSeconds', 'A command may run for', 'Empty: the usual time. A single call can ask for up to 600.', 'min="1" max="600" step="1" placeholder="Usual"', 'seconds', { find: 'timeout shell' })}
          ${area('setProviderTimeouts', 'Single providers and models', 'In milliseconds, as JSON: connectionTimeoutMs, responseHeaderTimeoutMs, firstTokenTimeoutMs, streamStallMs, requestTimeoutMs. Use providers for a provider ID, or models for a full model ID.', '', { mono: true, find: 'timeout', after: '<span class="set-say err-text" id="setTimeoutError" role="status" hidden></span>' })}`)}
        ${fold('prodErrors', 'Errors from production', 'Sentry and others', `
          ${pick('setHealLevel', 'When an error comes in, DROPs', '', [['H0', 'Watches'], ['H1', 'Tries a fix aside'], ['H2', 'Tests it on a few'], ['H3', 'Fixes more itself']], { find: 'self-healing' })}
          ${field('setHealSentry', 'Address of Sentry', 'An HTTPS address that returns JSON.', 'type="url" placeholder="https://…"')}
          ${field('setHealOtel', 'Address of other errors', 'An HTTPS address that returns JSON.', 'type="url" placeholder="https://…"', { end: btn('pollHealSources', 'Import now'), find: 'telemetry' })}`)}
        ${fold('mcpFold', 'Servers by hand (MCP)', 'for what is not in Plugins', `
          <div id="mcpStatus"></div>
          ${area('setMcp', 'MCP servers', 'As JSON: “command” and “args” for a program, “url” for HTTP. A loopback address also needs <code>"allowLocal": true</code>; approve the change.', MCP_EXAMPLE, { mono: true, rows: 7, after: `${status('mcpErr')}<div class="set-acts"><span id="mcpPresets" hidden></span></div>` })}
          ${flip('setProjMcp', 'Servers of the open project', 'From its .mcp.json. Only for projects you trust: they can start programs.')}
          ${does('Connection', '', btn('mcpReconnectBtn', 'Reconnect all'), { find: 'mcp' })}`)}`],
      about: [`<span class="ver">DROPs ${esc(S.info.version || '')} on ${esc({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[S.info.platform] || S.info.platform || '')}.</span>`, `
        ${does('New version', 'Look for one now.', btn('aboutUpdateBtn', 'Check now'), { find: 'update version' })}
        ${does('Something went wrong?', 'These files stay on this computer until you send them.', btn('aboutCrashBtn', 'Crash reports') + btn('aboutLogsBtn', 'Logs') + btn('aboutExportDiagBtn', 'Save diagnostics'), { find: 'diagnostics logs' })}
        ${does('Lessons', 'What DROPs has learned from its mistakes.', btn('aboutLessonsBtn', 'Open'))}
        ${note('Your settings, chats and keys are in the DROPs folder of your app data, on this computer only.')}`],
    };
  }

  let historyFeedback = { phase: '', message: '' };
  function showHistoryFeedback(feedback = historyFeedback) {
    historyFeedback = feedback;
    const status = $('#clearHistoryStatus');
    const button = $('#clearLocalHistory');
    if (!status || !button) return;
    status.dataset.phase = feedback.phase;
    status.textContent = feedback.message;
    const clearing = feedback.phase === 'clearing';
    button.disabled = clearing;
    button.textContent = clearing ? 'Clearing…' : window.uiText('Clear history…');
    button.setAttribute('aria-label', button.textContent);
  }

  function openSettings(tab = 'general') {
    // The words are written in the saved language of the window.
    window.applyI18n?.(S.settings.uiLanguage || 'en');
    if ($('.settings-page')) { $(`[data-nav="${tab}"]`)?.click(); return; }
    const s = S.settings;
    let initialThemeAttr = S.theme || 'dark';
    let activeTab = tab || 'general';
    /** @type {Array<[string, string, Array<[string, string]>]>} */
    const groups = [['basics', 'Basics', [['general', 'General'], ['appearance', 'Appearance'], ['shortcuts', 'Shortcuts']]],
      ['ai', 'AI', [['providers', 'Providers'], ['models', 'Models and cost'], ['agent', 'Agent'], ['context', 'Memory']]],
      ['permissions', 'Permissions', [['tools', 'Tools'], ['safety', 'Safety'], ['privacy', 'Privacy']]], ['more', 'More', [['advanced', 'Advanced'], ['about', 'About']]]];
    const sections = groups.flatMap(([, , list]) => list), words = pages();
    if (!sections.some(([k]) => k === activeTab)) activeTab = 'general';

    const o = h('div', 'settings-page'), m = o;
    o.tabIndex = -1;
    o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-label', 'Settings');
    const keyWarning = !s.keyStoreAvailable || s.plainKeysSaved ? `<p class="set-desc err-text"><b>Warning:</b> ${s.plainKeysSaved ? 'some saved keys are not encrypted' : 'keys you save here will not be encrypted'}: this system has no key store (on Linux, install and unlock a keyring such as GNOME Keyring or KWallet). Until then, prefer environment variables, and re-save your keys once the key store works.</p>` : '';
    const keyFile = s.plainKeyFile ? `<p class="set-desc err-text"><b>Plain-text key file:</b> ${esc(s.plainKeyFile)} holds an API key anyone with access to this computer can read. DROPs has copied it into its encrypted store${s.keyStoreAvailable ? '' : ' (once the key store works)'}: delete the file.</p>` : '';
    o.innerHTML = `<canvas class="set-sea" aria-hidden="true"></canvas>
      <div class="set-top"><b>DROPs</b><span class="set-title">Settings</span><div class="set-end"><button type="button" class="set-btn" id="setSun" title="Light or dark"></button><button type="button" class="set-ic" id="closeSettingsTop" data-close aria-label="Close settings" title="Close settings (Esc)">${icon('x')}</button></div></div>
      <div class="set-scroll"><div class="set-in">
        <div class="set-surface"><div class="set-orb"></div><input id="setSearch" type="text" placeholder="What do you want to change?" aria-label="Search settings" autocomplete="off" spellcheck="false"></div>
        <div class="set-body"><nav class="set-nav" aria-label="Settings"><span class="set-rope"></span><span class="set-dive"></span>${groups.map(([id, name, list]) => `<small data-grp="${id}">${name}</small>${list.map(([k, l]) => `<button type="button" class="nav" data-nav="${k}">${l}</button>`).join('')}`).join('')}</nav>
          <div class="set-pages">${sections.map(([k, name]) => `<section class="set-sec" data-sp="${k}"><button type="button" class="set-goto" data-goto="${k}"></button><h2>${name}</h2><p class="set-desc">${window.uiText(words[k][0])}</p>${k === 'providers' ? keyWarning + keyFile : ''}${words[k][1]}</section>`).join('')}<p class="set-empty" id="setEmpty" role="status" hidden></p></div></div>
      </div></div>
      <div class="set-changes"><span id="setDirty" role="status"></span><button type="button" class="set-btn quiet" id="undoSettings">Undo</button><button type="button" class="set-btn main" id="saveSettings">Save</button></div>`;
    $('.set-orb', o).append(window.DROPsUI.DropletOrb({ size: 'mini' }));
    document.body.appendChild(o);
    window.applyI18n?.(s.uiLanguage || 'en');
    const release = trapFocus(o);
    const scroller = $('.set-scroll', m);
    const view = window.SettingsView.mount(o, (k) => { activeTab = k; });
    let offMcp = () => {}, offProg = () => {};

    const onEsc = (e) => {
      if (e.key === 'Escape' && document.body.contains(o) && !document.querySelector('.overlay') && !window.__recordingShortcut) {
        e.preventDefault(); e.stopPropagation(); if (!view.back()) close(); // asks first when there are unsaved changes
      }
    };
    const forceClose = () => {
      document.removeEventListener('keydown', onEsc, true);
      offMcp(); offProg(); view.stop();
      release();
      o.remove();
      applyThemeAttr(initialThemeAttr);
      window.applyI18n?.(S.settings.uiLanguage || 'en');
      applyAppearance(S.settings);
      $('#input')?.focus();
    };
    const close = async () => {
      const dirty = !!$('#setDirty', m)?.textContent;
      if (dirty && typeof confirmBox === 'function') {
        const ok = await confirmBox('Discard unsaved settings changes?', 'Your edits in Settings have not been saved yet.');
        if (!ok) return;
      }
      forceClose();
    };
    document.addEventListener('keydown', onEsc, true);
    $$('[data-close]', m).forEach((b) => (b.onclick = close));
    $('#undoSettings', m).onclick = () => { const back = activeTab, at = scroller.scrollTop; forceClose(); openSettings(back); $('.set-scroll').scrollTop = at; };

    // What differs from the saved settings, field by field: put back by hand, it is no change any more.
    const read = () => Object.fromEntries($$('input[id^="set"]:not(#setSearch), textarea[id^="set"], select[id^="set"], .set-flip', m).map((el) => [el.id, el.classList.contains('set-flip') ? el.classList.contains('on') : /** @type {HTMLInputElement} */ (el).value]));
    /** @type {Record<string, any> | null} */
    let first = null;
    let modelChosen = false;
    const say = (text) => { $('#setDirty', m).textContent = text; $('.set-changes', m).classList.toggle('on', !!text); };
    const markDirty = () => {
      if (!first) return;
      const now = read(), was = first;
      if (!modelChosen) was.setModel = now.setModel; // the list was read again, nobody chose
      const n = Object.keys(now).filter((id) => now[id] !== (was[id] ?? '')).length + (kbdMgr?.DEFAULT_SHORTCUTS || []).filter((k) => (draftShortcuts[k.id] || '') !== (s.shortcuts?.[k.id] || '')).length;
      say(n ? window.uiText(n === 1 ? '1 change' : '{n} changes').replace('{n}', String(n)) : '');
    };
    /** Some buttons save their own setting at once: that is no open change. */
    const kept = (...ids) => { const now = read(); if (first) for (const id of ids) first[id] = now[id]; view.paint(); markDirty(); };
    const complain = (e) => { const text = (e?.message || 'Failed to save settings').replace(/^Error invoking remote method[^:]*: (Error: )?/, ''); say(text); toast(text); };
    scroller.addEventListener('input', markDirty);
    scroller.addEventListener('change', markDirty);
    scroller.addEventListener('click', (e) => { if (/** @type {Element} */ (e.target).closest('.set-flip')) markDirty(); });

    // Appearance previews live
    const draftShortcuts = { ...(s.shortcuts || {}) };
    const kbdMgr = window.DROPS_SHORTCUTS;
    const renderKbdList = () => {
      const listEl = $('#setKbdList', m);
      if (!listEl) return;
      const customDefs = kbdMgr?.DEFAULT_SHORTCUTS || [];
      const renderKeys = (combo) => combo.split(/[+ ]/).map((k) => `<kbd>${esc(k)}</kbd>`).join(' ');
      const rows = customDefs.map((sc) => {
        const cur = draftShortcuts[sc.id] || sc.combo;
        const isCustom = !!draftShortcuts[sc.id] && draftShortcuts[sc.id] !== sc.combo;
        return `<div class="set-key"><div>${esc(sc.label)}</div><div>${isCustom ? `<button type="button" class="kbd-reset" data-sc-reset="${esc(sc.id)}" title="Reset to ${esc(sc.combo)}">${window.uiText('Reset')}</button>` : ''}<button type="button" class="kbd-edit" data-sc="${esc(sc.id)}" aria-label="${esc(`${sc.label}: ${cur}`)}" title="Click and press a new shortcut">${renderKeys(cur)}</button></div></div>`;
      });
      const ro = SHORTCUTS.slice(12).map(([d, k]) => `<div class="set-key"><div>${esc(d)}</div><div>${renderKeys(k)}</div></div>`);
      listEl.innerHTML = [...rows, ...ro].join('');
      for (const btn of $$('.kbd-edit', listEl)) {
        btn.onclick = () => {
          const id = btn.dataset.sc;
          window.__recordingShortcut = true;
          btn.classList.add('recording');
          btn.textContent = window.uiText('Press the new keys');
          const onKey = (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.key === 'Escape') {
              document.removeEventListener('keydown', onKey, true);
              window.__recordingShortcut = false;
              renderKbdList();
              return;
            }
            const combo = kbdMgr?.formatShortcutEvent(ev);
            if (!combo) return;
            document.removeEventListener('keydown', onKey, true);
            window.__recordingShortcut = false;
            const def = customDefs.find((x) => x.id === id)?.combo;
            if (combo === def) delete draftShortcuts[id];
            else draftShortcuts[id] = combo;
            markDirty();
            renderKbdList();
          };
          document.addEventListener('keydown', onKey, true);
        };
      }
      for (const rbtn of $$('.kbd-reset', listEl)) {
        rbtn.onclick = () => { delete draftShortcuts[rbtn.dataset.scReset]; markDirty(); renderKbdList(); };
      }
    };
    renderKbdList();

    const appear = () => {
      const look = { chatSize: $('#setChatSize', m).value, chatWidth: $('#setChatWidth', m).value, chatActivity: $('#setChatActivity', m).value, density: $('#setDensity', m).value, accent: $('#setAccent', m).value };
      applyAppearance(look);
      paintShow(look);
    };
    const paintShow = (look) => {
      const show = $('#setShow', m), small = look.density === 'compact';
      for (const [name, value] of [['--t', { small: '13.5px', large: '17.5px' }[look.chatSize] || '15px'], ['--wide', look.chatWidth === 'wide' ? '620px' : '440px'], ['--pad', small ? '3px' : '8px'], ['--gap', small ? '8px' : '14px']]) show.style.setProperty(name, value);
      show.classList.toggle('quiet', look.chatActivity !== 'inline');
    };
    paintShow(s);
    ['#setChatSize', '#setChatWidth', '#setChatActivity', '#setDensity', '#setAccent'].forEach((id) => $(id, m).addEventListener('change', appear));

    const sel = $('#setModel', m);
    fillModelSelect(sel);
    sel.addEventListener('change', () => { modelChosen = true; });
    sel.value = usableModel(s.defaultModel);
    // A value the list does not offer (from an older version) would leave the box empty: the first choice is shown.
    const val = (id, v) => { const el = $(id, m); el.value = v ?? ''; if (el.tagName === 'SELECT' && el.selectedIndex < 0) el.selectedIndex = 0; };
    val('#setEffort', s.effort); const profiles = $('#setMode', m);
    if (!['plan', 'sandbox', 'auto-review', 'yolo'].includes(s.mode)) {
      const saved = h('option', '', window.uiText(s.mode === 'ask' ? 'Ask first' : s.mode === 'auto-edit' ? 'Auto edit' : 'Previous setting'));
      saved.value = '';
      saved.hidden = true;
      profiles.prepend(saved);
    }
    val('#setMode', ['plan', 'sandbox', 'auto-review', 'yolo'].includes(s.mode) ? s.mode : ''); val('#setCompact', s.compactAt); val('#setSteps', s.maxSteps); val('#setInstr', s.customInstructions);
    val('#setUiLang', s.uiLanguage || 'en');
    $('#setUiLang', m).onchange = () => { window.applyI18n?.($('#setUiLang', m).value); }; val('#setLang', s.responseLanguage || 'auto'); val('#setAutoProv', s.autoProvider || 'auto'); val('#setMaxCost', s.maxCostPerTask || ''); val('#setMaxTok', s.maxTokensPerTask || '');
    const timeoutField = $('#setProviderTimeouts', m);
    timeoutField.placeholder = '{"models":{"custom:my-model":{"firstTokenTimeoutMs":300000}}}';
    timeoutField.value = Object.keys(s.providerTimeouts || {}).length ? JSON.stringify(s.providerTimeouts, null, 2) : '';
    val('#setToolTimeoutSeconds', s.toolTimeoutSeconds || '');
    val('#setOllamaUrl', s.ollamaUrl || 'http://127.0.0.1:11434'); val('#setOllamaCtx', s.ollamaCtx || ''); val('#setSandboxImg', s.sandboxImage || 'node:22-bookworm'); val('#setOsSandbox', s.osSandbox || 'off');
    val('#setPredictLevel', s.predictEnabled === false ? 'off' : (s.predictLevel || 'L1'));
    val('#setHealLevel', s.healLevel || 'H1');
    val('#setHealSentry', s.healSentryUrl || '');
    val('#setHealOtel', s.healOtelUrl || '');
    const pollHeal = $('#pollHealSources', m);
    pollHeal.disabled = !S.project;
    pollHeal.onclick = async () => {
      const project = S.project;
      const urls = [...new Set(['#setHealSentry', '#setHealOtel'].map((selector) => $(selector, m).value.trim()).filter(Boolean))];
      if (!project || !urls.length) return toast('Open a project and enter an incident feed URL.');
      pollHeal.disabled = true;
      try {
        const results = await Promise.allSettled(urls.map((url) => api.healPoll(project, { url })));
        const added = results.reduce((sum, result) => sum + (result.status === 'fulfilled' ? result.value.ingested : 0), 0);
        const failed = results.filter((result) => result.status === 'rejected').length;
        toast(`Imported ${added} new incident(s)${failed ? ` · ${failed} feed(s) failed` : ''}`);
      } finally { pollHeal.disabled = !S.project; }
    };
    val('#setAllowCmds', (s.allowCommands || '')); val('#setDenyCmds', (s.denyCommands || '')); val('#setAfterEdit', s.afterEditCommand || ''); val('#setHooks', typeof s.hooks === 'string' ? s.hooks : s.hooks ? JSON.stringify(s.hooks, null, 2) : '');
    $('#openPluginsBtn', m).onclick = async () => { await close(); if (!$('.settings-page')) window.PluginsUI.openPlugins(); };
    $('#openUserCmds', m).onclick = () => api.openCommandsFolder('user');
    $('#openProjCmds', m).onclick = () => (S.project ? api.openCommandsFolder('project') : toast('Open a project first'));
    $('#openProjCmds', m).disabled = !S.project;
    val('#setPhone', s.phoneAddress || '');
    $('#testPhone', m).onclick = async () => {
      const say = $('#phoneStatus', m); say.textContent = window.uiText('Sending…');
      const r = await api.testPhone($('#setPhone', m).value.trim()).catch((e) => ({ ok: false, error: e.message }));
      say.textContent = window.uiText(r.ok ? 'Sent. Look at your phone.' : r.error);
    };
    phonePart(m);
    val('#setSendKey', s.sendKey || 'enter'); val('#setChatSize', s.chatSize || 'default'); val('#setChatWidth', s.chatWidth || 'default'); val('#setDensity', s.density || 'default'); val('#setAccent', s.accent || 'mono');
    val('#setChatActivity', s.chatActivity === 'inline' ? 'inline' : 'inspector');
    val('#setMcp', Object.keys(s.mcpServers || {}).length ? JSON.stringify(s.mcpServers, null, 2) : '');

    // Only packages their makers still look after: npx runs whatever is published under the name.
    const PRESETS = {
      filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', S.project || '.'] },
      github: { url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer YOUR_TOKEN' } },
      playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
    };
    for (const [k, cfg] of Object.entries(PRESETS)) {
      const b = h('button', 'set-btn', `${window.uiText('Add')} ${k}`);
      b.type = 'button';
      b.onclick = () => {
        let cur = {};
        try { const raw = $('#setMcp', m).value.trim(); if (raw) cur = JSON.parse(raw); } catch { cur = {}; }
        if (cur.mcpServers) cur = cur.mcpServers;
        cur[k] = cfg;
        $('#setMcp', m).value = JSON.stringify(cur, null, 2);
        markDirty();
        toast(`Added ${k}. Save to connect it.`);
      };
      $('#mcpPresets', m).before(b);
    }

    const syncToggleA11y = (t) => t.setAttribute('aria-checked', t.classList.contains('on') ? 'true' : 'false');
    const tog = (id, on) => {
      const t = $(id, m);
      t.classList.toggle('on', !!on);
      syncToggleA11y(t);
      t.onclick = () => { t.classList.toggle('on'); syncToggleA11y(t); };
      return t;
    };
    const defaultCrossModelGate = (cfg) => {
      const fams = new Set();
      if (cfg.hasAnthropic) fams.add('anthropic');
      if (cfg.hasGemini) fams.add('gemini');
      for (const [pid, info] of Object.entries(cfg.providers || {})) {
        if (info?.enabled || info?.hasKey) fams.add(pid);
      }
      if (Array.isArray(cfg.fusionModels)) {
        for (const m of cfg.fusionModels) {
          const s0 = String(m || '').toLowerCase();
          if (s0.includes('claude') || s0.includes('haiku') || s0.includes('sonnet') || s0.includes('opus')) fams.add('anthropic');
          else if (s0.includes('gemini')) fams.add('gemini');
          else if (s0.includes(':')) fams.add(s0.split(':')[0]);
        }
      }
      return fams.size >= 2;
    };
    const gateDefaultOn = defaultCrossModelGate(s);
    const T = {
      restore: tog('#setRestore', s.restoreLastProject !== false), notify: tog('#setNotify', s.notifyApproval !== false),
      light: tog('#setLightMode', s.lightMode === true), verify: tog('#setVerify', s.autoVerify !== false), qa: tog('#setQaAgent', s.qaAgent !== false), crossModelGate: tog('#setCrossModelGate', typeof s.crossModelGate === 'boolean' ? s.crossModelGate : gateDefaultOn), designReview: tog('#setDesignReview', s.designReview !== false), pagePictures: tog('#setPagePictures', s.pagePictures !== false), computer: tog('#setComputer', s.computerUse !== false), upd: tog('#setUpdateCheck', s.updateCheck !== false), bg: tog('#setBackground', s.runInBackground !== false), awake: tog('#setKeepAwake', s.keepAwake !== false), explain: tog('#setExplain', s.explainMode), cheap: tog('#setCheapSub', s.cheapSubagents !== false),
      ollama: tog('#setOllama', s.ollamaEnabled !== false), projMcp: tog('#setProjMcp', s.allowProjectMcp), skillSearch: tog('#setSkillSearch', s.skillSearch !== false), ownSkills: tog('#setOwnSkills', s.ownSkills !== false), sandbox: tog('#setSandbox', s.sandbox), net: tog('#setSandboxNet', s.sandboxNetwork !== false), osNet: tog('#setOsSandboxNet', s.osSandboxNetwork === true),
      specFirst: tog('#setSpecFirst', s.specFirst), parallelPlanning: tog('#setParallelPlanning', s.parallelPlanning !== false), autonomous: tog('#setAutonomous', s.autonomousMode), milestoneCommit: tog('#setMilestoneCommit', s.milestoneCommit), fusionRouting: tog('#setFusionRouting', s.fusionRouting),
    };
    const toggleAutonomous = T.autonomous.onclick;
    T.autonomous.onclick = (event) => {
      toggleAutonomous.call(T.autonomous, event);
      const steps = $('#setSteps', m);
      const enabled = T.autonomous.classList.contains('on');
      if (steps.value === (enabled ? '250' : '2500')) steps.value = enabled ? '2500' : '250';
    };

    const themeBox = $('#setTheme', m);
    val('#setTheme', s.theme || 'dark');
    themeBox.addEventListener('change', () => applyThemeAttr(themeBox.value === 'system' ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : themeBox.value));
    $('#setSun', m).onclick = () => { themeBox.value = S.theme === 'light' ? 'dark' : 'light'; themeBox.dispatchEvent(new Event('change', { bubbles: true })); };

    $('#testOllama', m).onclick = async () => {
      S.settings = await api.setSettings({ ollamaUrl: $('#setOllamaUrl', m).value.trim(), ollamaEnabled: true });
      T.ollama.classList.add('on'); syncToggleA11y(T.ollama); kept('setOllama', 'setOllamaUrl');
      const st = $('#ollamaStatus', m); st.className = 'set-say'; st.textContent = window.uiText('Connecting…');
      const r = await api.ollamaTest();
      st.className = `set-say ${r.ok ? 'ok-text' : 'err-text'}`; st.textContent = r.ok ? r.detail : r.error;
      if (r.ok) await reloadModels();
    };

    const paintMcp = (list) => {
      const box = $('#mcpStatus', m); if (!box) return;
      box.innerHTML = '';
      // A server that waits for the user is not left out of sight.
      if ((list || []).some((x) => x.signIn || x.untrusted || x.status === 'error')) $('#mcpFold', m).open = true;
      for (const x of list || []) {
        const r = h('div', 'set-server');
        r.innerHTML = `<span class="state ${x.status === 'connected' ? 'on' : x.status === 'error' ? 'bad' : ''}"></span><b></b><span class="muted"></span>`;
        $('b', r).textContent = x.name;
        $('.muted', r).textContent = x.status === 'connected' ? `${x.tools.length} tool${x.tools.length === 1 ? '' : 's'}${x.trusted ? ' · trusted' : ''}` : x.status === 'error' || x.status === 'approval required' ? x.error : x.status;
        r.title = x.untrusted ? x.command : (x.tools || []).join(', ');
        if (x.signIn) {
          $('.muted', r).textContent = `${x.error} Opens ${x.signIn} in your browser.`;
          const b = h('button', 'set-btn', 'Sign in'); b.type = 'button';
          b.onclick = async () => { b.disabled = true; paintMcp(await api.mcpSignIn(x.name, x.signIn)); };
          r.appendChild(b);
        }
        if (x.untrusted) {
          const b = h('button', 'set-btn', 'Review and trust'); b.type = 'button';
          b.onclick = async () => {
            const cmds = (list || []).filter((y) => y.untrusted).map((y) => {
              const warns = y.policy?.warnings?.length ? `\n  Warnings: ${y.policy.warnings.join(' | ')}` : '';
              return `${y.name}: ${y.command}${warns}`;
            }).join('\n');
            if (!(await confirmBox("Trust this project's MCP servers?", `These programs will start on your computer with your permissions:\n\n${cmds}\n\nTrust only projects you know. Any change to .mcp.json asks again.`, 'Trust and start'))) return;
            paintMcp(await api.mcpTrustProject());
          };
          r.appendChild(b);
        }
        if (x.policy?.warnings?.length) {
          const warnEl = h('small', '', `⚠ ${x.policy.warnings[0]}`);
          warnEl.title = x.policy.warnings.join('\n');
          r.appendChild(warnEl);
        }
        if (x.status === 'connected' && x.tools?.length) r.appendChild(h('small', '', x.tools.slice(0, 18).join(', ') + (x.tools.length > 18 ? ` and ${x.tools.length - 18} more` : '')));
        box.appendChild(r);
      }
    };
    api.mcpStatus().then(paintMcp);
    offMcp = api.onMcp(paintMcp);
    const reconBtn = $('#mcpReconnectBtn', m);
    if (reconBtn) {
      reconBtn.onclick = async () => {
        reconBtn.disabled = true; reconBtn.textContent = 'Reconnecting…';
        try {
          const st = await api.mcpReconnect();
          paintMcp(st);
          toast(`MCP: ${st.filter((x) => x.status === 'connected').length}/${st.length} connected`);
        } finally { reconBtn.disabled = false; reconBtn.textContent = window.uiText('Reconnect all'); }
      };
    }

    // ----- providers tab (dynamic active list + Add Provider) -----
    let provInputs = {};
    /** @type {Record<string, any>} */
    const sdkInputs = {};
    const GEMINI_KEYS = 'https://aistudio.google.com/apikey';
    let providerCatalog = [];
    const testSdkKey = async (provider, inp, st) => {
      const k = inp?.value.trim();
      const prevHas = provider === 'gemini' ? !!S.settings?.hasGemini : !!S.settings?.hasAnthropic;
      if (k) S.settings = await api.setSettings(provider === 'gemini' ? { geminiKey: k } : { apiKey: k });
      st.className = 'set-say'; st.textContent = window.uiText('Testing…');
      const r = await api.testKey(provider);
      st.className = `set-say ${r.ok ? 'ok-text' : 'err-text'}`;
      st.textContent = r.ok ? `${window.uiText('Connected')}: ${r.detail}.` : r.error;
      if (r.ok) { if (inp) { inp.value = ''; inp.placeholder = KEY_SAVED; } await reloadModels(); }
      else if (k && !prevHas) { S.settings = await api.setSettings(provider === 'gemini' ? { geminiKey: '' } : { apiKey: '' }); }
    };
    const testProvider = async (pid, input, status, extra = {}) => {
      const k = input?.value.trim();
      const prevHas = !!S.settings?.providers?.[pid]?.hasKey;
      /** @type {{providerKeys?: Record<string, string>}} */
      const patch = { ...extra };
      if (k) patch.providerKeys = { [pid]: k };
      if (Object.keys(patch).length) S.settings = await api.setSettings(patch);
      status.className = 'set-say'; status.textContent = window.uiText('Testing…');
      const r = await api.providerTest(pid);
      status.className = `set-say ${r.ok ? 'ok-text' : 'err-text'}`;
      status.textContent = r.ok ? `${window.uiText('Connected')}: ${r.detail}` : r.error;
      if (r.ok) { if (input) { input.value = ''; input.placeholder = KEY_SAVED; } await reloadModels(); }
      else if (k && !prevHas) { S.settings = await api.setSettings({ providerKeys: { [pid]: '' } }); }
    };

    const KEY_SAVED = 'saved: paste a new one to replace it';
    /**
     * One connected provider with its actions.
     * @param {{ id: string, name: string, from?: string, more?: string, env?: string, keyUrl?: string, hasKey?: boolean, test: (input: any, status: any) => any, edit?: () => void, remove: () => any }} p
     */
    const providerRow = (p) => {
      const row = h('div', 'set-item prov-row'), t = window.uiText, id = `setProv_${p.id}`;
      row.dataset.find = 'provider key connected';
      row.innerHTML = `<div class="set-text"><b class="set-label"></b><span class="set-st">${t('Connected')}</span><p class="prov-more"></p><span class="set-say prov-status" role="status"></span></div>
        <div class="set-acts"><button type="button" class="set-btn prov-test">${t('Test')}</button>${p.env ? '' : `<button type="button" class="set-btn prov-edit" aria-expanded="false">${t(p.edit ? 'Change' : 'Change key')}</button><button type="button" class="set-btn quiet prov-rm">${t('Remove')}</button>`}</div>
        <div class="set-adder prov-key" hidden><input class="set-box" id="${esc(id)}" type="password" autocomplete="off" spellcheck="false" aria-label="${esc(`${t('Key of')} ${p.name}`)}" placeholder="${esc(t(p.hasKey ? KEY_SAVED : 'optional'))}"><a class="set-btn quiet" target="_blank" hidden>${t('Get a key')}</a></div>`;
      $('.set-label', row).textContent = p.name;
      $('.prov-more', row).textContent = p.env ? t('The key comes from {x} on this computer.').replace('{x}', p.env) : p.more || '';
      const input = $('input', row), status = $('.prov-status', row), a = /** @type {HTMLAnchorElement} */ ($('a', row)), gone = $('.prov-rm', row), edit = $('.prov-edit', row);
      if (p.keyUrl && /^https?:\/\//i.test(p.keyUrl)) { a.href = p.keyUrl; a.rel = 'noopener noreferrer'; a.hidden = false; }
      $('.prov-test', row).onclick = () => p.test(input, status);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') p.test(input, status); });
      // A key from the environment cannot be changed or removed here.
      if (edit) edit.onclick = p.edit || (() => { const box = $('.prov-key', row); box.hidden = !box.hidden; edit.setAttribute('aria-expanded', String(!box.hidden)); if (!box.hidden) input.focus(); });
      if (gone) gone.onclick = async () => {
        gone.disabled = true;
        try { await p.remove(); renderDynamicProviders(); toast(`Removed ${p.name}`); reloadModels().catch(() => {}); }
        catch (err) { gone.disabled = false; toast(err?.message || `Could not remove ${p.name}`); }
      };
      $('#provActiveList', m)?.append(row);
      return input;
    };

    const renderDynamicProviders = async () => {
      providerCatalog = await api.providerList();
      const cur = S.settings || s, box = $('#provActiveList', m), known = providerCatalog.filter((x) => !x.local && !x.dynamic && x.id !== 'custom');
      box.replaceChildren();
      provInputs = {};
      if (cur.hasAnthropic) sdkInputs.anthropic = providerRow({ id: 'anthropic', name: 'Anthropic (Claude)', hasKey: true, env: cur.keyFromEnv ? 'ANTHROPIC_API_KEY' : '', test: (i, st) => testSdkKey('anthropic', i, st), remove: async () => { S.settings = await api.setSettings({ apiKey: '' }); } });
      if (cur.hasGemini) sdkInputs.gemini = providerRow({ id: 'gemini', name: 'Google Gemini', hasKey: true, env: cur.geminiFromEnv ? 'GEMINI_API_KEY' : '', keyUrl: GEMINI_KEYS, test: (i, st) => testSdkKey('gemini', i, st), remove: async () => { S.settings = await api.setSettings({ geminiKey: '' }); } });
      for (const p of known) {
        const st = cur.providers?.[p.id] || {};
        if (st.hasKey) provInputs[p.id] = providerRow({ id: p.id, name: p.label, hasKey: true, env: st.fromEnv ? p.env : '', keyUrl: p.keyUrl, test: (i, el) => testProvider(p.id, i, el), remove: async () => { S.settings = await api.setSettings({ providerKeys: { [p.id]: '' } }); } });
      }
      if (cur.customBaseUrl) provInputs.custom = providerRow({ id: 'custom', name: cur.customLabel || 'Custom', more: cur.customBaseUrl, hasKey: !!cur.providers?.custom?.hasKey, test: (i, st) => testProvider('custom', i, st), edit: () => openEditCustomPanel({ id: '__legacy_custom__', label: cur.customLabel || 'Custom', baseURL: cur.customBaseUrl || '', models: [] }), remove: async () => { S.settings = await api.setSettings({ customBaseUrl: '', providerKeys: { custom: '' } }); } });
      for (const cp of cur.customProviders || []) {
        const n = cp.models?.length;
        provInputs[cp.id] = providerRow({ id: cp.id, name: cp.label || 'Custom', more: `${cp.baseURL || ''}${n ? `, ${window.uiText(n === 1 ? 'with 1 model set by hand' : 'with {n} models set by hand').replace('{n}', String(n))}` : ''}`, hasKey: !!cur.providers?.[cp.id]?.hasKey, test: (i, st) => testProvider(cp.id, i, st), edit: () => openEditCustomPanel(cp), remove: async () => { S.settings = await api.setSettings({ customProviders: (S.settings.customProviders || []).filter((x) => x.id !== cp.id), providerKeys: { [cp.id]: '' } }); } });
      }
      if (!box.children.length) box.append(h('p', 'set-note', window.uiText('No provider is connected yet. Add one below.')));

      const preset = $('#addProvPreset', m), opts = [];
      if (!cur.hasAnthropic) opts.push({ id: 'anthropic', label: 'Anthropic (Claude)' });
      if (!cur.hasGemini) opts.push({ id: 'gemini', label: 'Google Gemini', keyUrl: GEMINI_KEYS });
      opts.push(...known.filter((p) => !cur.providers?.[p.id]?.hasKey));
      $('#addBuiltIn', m).hidden = !opts.length;
      preset.innerHTML = opts.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('');
      preset.onchange = () => {
        const url = opts.find((p) => p.id === preset.value)?.keyUrl, link = $('#addBuiltInLink', m);
        link.hidden = !url;
        if (url) link.href = url;
        $('#addBuiltInStatus', m).textContent = '';
      };
      preset.onchange();
      markDirty();
    };

    let editingProvId = null;
    const customForm = /** @type {HTMLDetailsElement} */ ($('#addCustomFields', m));
    const resetAddCustomForm = () => {
      editingProvId = null;
      for (const id of ['#addCustomName', '#addCustomUrl', '#addCustomKey', '#addCustomModels', '#addCustomContext']) $(id, m).value = '';
      $('#addCustomKey', m).placeholder = window.uiText('optional');
      $('#addCustomContext', m).placeholder = window.uiText('automatic');
      $('#addCustomSize', m).hidden = false;
      customForm.open = false;
      customForm.querySelector('summary span').textContent = window.uiText('My service is not in the list');
      $('#confirmAddCustom', m).textContent = window.uiText('Connect');
      $('#cancelAddCustom', m).hidden = true;
      $('#addProvStatus', m).textContent = '';
    };
    const openEditCustomPanel = (cp) => {
      resetAddCustomForm();
      editingProvId = cp.id;
      customForm.open = true;
      customForm.querySelector('summary span').textContent = `${window.uiText('Change')} ${cp.label || ''}`;
      $('#addCustomName', m).value = cp.label || '';
      $('#addCustomUrl', m).value = cp.baseURL || '';
      $('#addCustomKey', m).placeholder = 'unchanged';
      $('#addCustomModels', m).value = Array.isArray(cp.models) ? cp.models.join(', ') : '';
      $('#addCustomSize', m).hidden = cp.id === '__legacy_custom__'; // the old single endpoint has no own record
      const found = Object.entries(S.settings.learnedContext || {}).filter(([id]) => id.startsWith(`${cp.id}:`)).map(([, n]) => (Date.now() - Number(n?.at) < 24 * 3600_000 ? Number(n.size) : 0)).filter((n) => n > 0);
      $('#addCustomContext', m).value = cp.context ? String(cp.context) : '';
      $('#addCustomContext', m).placeholder = found.length ? `automatic (the server allows ${Math.min(...found).toLocaleString('en-US')})` : 'automatic';
      $('#confirmAddCustom', m).textContent = window.uiText('Save this provider');
      $('#cancelAddCustom', m).hidden = false;
      $('#addCustomName', m).focus({ preventScroll: true });
      customForm.scrollIntoView({ behavior: reducedChatMotion.matches ? 'instant' : 'smooth', block: 'center' });
    };
    $('#cancelAddCustom', m).onclick = resetAddCustomForm;
    resetAddCustomForm();
    $('#confirmAddBuiltIn', m).onclick = async () => {
      const pid = $('#addProvPreset', m).value;
      const k = $('#addBuiltInKey', m).value.trim();
      const st = $('#addBuiltInStatus', m);
      if (!k) { st.className = 'set-say err-text'; st.textContent = window.uiText('Paste the key first.'); return; }
      st.className = 'set-say'; st.textContent = window.uiText('Testing…');
      const own = pid === 'anthropic' || pid === 'gemini';
      S.settings = await api.setSettings(own ? (pid === 'gemini' ? { geminiKey: k } : { apiKey: k }) : { providerKeys: { [pid]: k } });
      const r = await (own ? api.testKey(pid) : api.providerTest(pid));
      if (!r.ok) { st.className = 'set-say err-text'; st.textContent = r.error; return; }
      $('#addBuiltInKey', m).value = '';
      await reloadModels();
      await renderDynamicProviders();
    };
    $('#confirmAddCustom', m).onclick = async () => {
      const label = $('#addCustomName', m).value.trim() || 'Custom';
      const baseURL = $('#addCustomUrl', m).value.trim().replace(/\/+$/, '');
      const apiKey = $('#addCustomKey', m).value.trim();
      const models = $('#addCustomModels', m).value.split(',').map((x) => x.trim()).filter(Boolean);
      const st = $('#addProvStatus', m);
      if (!baseURL) { st.className = 'set-say err-text'; st.textContent = window.uiText('Enter the address first, for example https://api.example.com/v1.'); return; }
      // "32768", "32,768" and "32k" all work; empty means DROPs finds out by itself.
      const typed = $('#addCustomContext', m).value.trim().replace(/[,\s]/g, '');
      const size = typed.match(/^(\d+)(k?)$/i);
      if (typed && !size) { st.className = 'set-say err-text'; st.textContent = 'Enter the context size in tokens, for example 32768, or leave it empty.'; return; }
      const context = size ? Number(size[1]) * (size[2] ? 1024 : 1) : undefined;
      const isEdit = Boolean(editingProvId);
      const id = editingProvId === '__legacy_custom__' ? 'custom' : (editingProvId || `cp_${Date.now().toString(36)}`);
      let patch;
      if (editingProvId === '__legacy_custom__') {
        patch = { customLabel: label, customBaseUrl: baseURL };
        if (apiKey) patch.providerKeys = { custom: apiKey };
      } else if (editingProvId) {
        const next = (S.settings.customProviders || []).map((x) => (x.id === editingProvId ? { ...x, label, baseURL, models, context } : x));
        patch = { customProviders: next };
        if (apiKey) patch.providerKeys = { [editingProvId]: apiKey };
      } else {
        const next = [...(S.settings.customProviders || []), { id, label, baseURL, models, ...(context ? { context } : {}) }];
        patch = { customProviders: next };
        if (apiKey) patch.providerKeys = { [id]: apiKey };
      }
      try {
        S.settings = await api.setSettings(patch);
      } catch (e) {
        complain(e);
        return;
      }
      if (isEdit) {
        resetAddCustomForm();
        renderDynamicProviders();
        toast(`Updated ${label}`);
        reloadModels().catch(() => {});
        return;
      }
      st.className = 'set-say'; st.textContent = window.uiText('Testing…');
      const r = await api.providerTest(id);
      if (!r.ok) { st.className = 'set-say err-text'; st.textContent = r.error; return; }
      resetAddCustomForm();
      await reloadModels();
      await renderDynamicProviders();
    };

    renderDynamicProviders();

    const lmTog = tog('#setLmStudio', s.lmstudioEnabled);
    val('#setLmUrl', s.lmstudioUrl || 'http://127.0.0.1:1234/v1');
    $('#testLm', m).onclick = () => { lmTog.classList.add('on'); syncToggleA11y(lmTog); kept('setLmStudio', 'setLmUrl'); testProvider('lmstudio', null, $('#lmStatus', m), { lmstudioEnabled: true, lmstudioUrl: $('#setLmUrl', m).value.trim() }); };

    // ----- Ollama downloads -----
    const dlModel = $('#dlModel', m), dlOther = $('#dlOther', m), dlStart = $('#dlStart', m), dlOtherStart = $('#dlOtherStart', m);
    api.ollamaRecommended().then(({ models, ramGb }) => {
      const best = models.find((x) => ramGb >= x.ram);
      dlModel.innerHTML = models.map((r) => `<option value="${esc(r.name)}">${esc(`${r.name} · ${r.size}${r === best ? ' · recommended for this PC' : ramGb >= r.ram ? '' : ` · needs about ${r.ram} GB RAM`}`)}</option>`).join('');
      const tell = () => { $('#dlNote', m).className = 'set-say'; $('#dlNote', m).textContent = models.find((r) => r.name === dlModel.value)?.note || ''; };
      if (best) dlModel.value = best.name;
      dlModel.onchange = tell;
      if (!dlStart.disabled) tell();
      $('#ollamaDl .set-more', m).append(` ${window.uiText('This PC has {n} GB of memory.').replace('{n}', String(Number(ramGb) || 0))}`);
      $('#ollamaDl', m).hidden = false;
    });
    const pull = async (name) => {
      const bar = $('#dlBar', m), fill = $('div', bar), note = $('#dlNote', m);
      if (!name) return;
      dlStart.disabled = dlOtherStart.disabled = true; bar.hidden = false; fill.style.width = '0'; note.className = 'set-say'; note.textContent = 'Starting…';
      offProg(); offProg = api.onOllamaProgress((p) => {
        if (p.name !== name) return;
        const pct = p.total ? Math.round((p.completed / p.total) * 100) : 0;
        fill.style.width = (p.total ? pct : 5) + '%';
        note.textContent = p.total ? `${p.status}: ${pct}% of ${(p.total / 1e9).toFixed(1)} GB` : p.status;
      });
      let r = await api.ollamaPull(name);
      if (r.needsConfirm && await confirmBox('Download this Ollama model?', r.needsConfirm, 'Download')) r = await api.ollamaPull(name, true);
      dlStart.disabled = dlOtherStart.disabled = false;
      note.className = `set-say ${r.ok ? 'ok-text' : 'err-text'}`;
      if (r.ok) { fill.style.width = '100%'; note.textContent = `Downloaded. Pick “${name}” in the model menu.`; await reloadModels(); }
      else { note.textContent = r.error || 'Not downloaded.'; bar.hidden = true; }
    };
    dlStart.onclick = () => pull(dlModel.value);
    dlOtherStart.onclick = () => pull(dlOther.value.trim());

    const shareOtherProjects = tog('#setShareOtherProjects', s.shareOtherProjectNames !== false);
    const clearHistory = $('#clearLocalHistory', m);
    showHistoryFeedback();
    clearHistory.onclick = async () => {
      clearHistory.disabled = true;
      try {
        const confirmed = await confirmBox('Clear local history?', 'This permanently removes chats, checkpoints, queued and past tasks, recent projects, unfinished work, and learned lessons. It turns off sharing other project names with the model.\n\nYour current project, source files, API keys and schedules are kept.', 'Clear history');
        if (!confirmed) {
          showHistoryFeedback({ phase: 'cancelled', message: 'Cancelled. Local history was kept.' });
          return;
        }
        showHistoryFeedback({ phase: 'clearing', message: 'Clearing local history…' });
        const result = await api.clearLocalHistory();
        if (!result?.ok) {
          showHistoryFeedback({ phase: 'error', message: result?.error || 'DROPs could not clear local history.' });
          return;
        }
        Object.assign(S.settings, { recentProjects: [], lastProject: null, shareOtherProjectNames: false });
        for (const view of S.views.values()) view.el.remove();
        S.views.clear();
        S.unread?.clear();
        window.Shell.forget();
        S.sessions = [];
        S.current = null;
        S.split = null;
        clearComposerDrafts();
        showCurrent();
        Panels.renderTasks?.();
        const projectSharing = $('#setShareOtherProjects');
        projectSharing?.classList.remove('on');
        if (projectSharing) { syncToggleA11y(projectSharing); if (projectSharing.closest('.settings-page') === o) kept('setShareOtherProjects'); }
        showHistoryFeedback({ phase: 'done', message: 'Local history cleared.' });
      } catch (error) {
        const detail = error.message.replace(/^Error invoking remote method[^:]*: (Error: )?/, '');
        showHistoryFeedback({ phase: 'error', message: `Could not finish clearing local history. ${detail}` });
      }
    };

    // About section utility buttons
    $('#ctxLessonsBtn', m).onclick = $('#aboutLessonsBtn', m).onclick = async () => { await close(); if (!$('.settings-page') && typeof lessonsBox === 'function') lessonsBox(); };
    $('#aboutLogsBtn', m).onclick = () => api.diagnosticsOpenLogs?.();
    $('#aboutExportDiagBtn', m).onclick = async () => {
      const r = await api.diagnosticsExport?.();
      if (r?.path) toast(`Exported diagnostics bundle`);
    };
    $('#aboutCrashBtn', m).onclick = () => api.crashOpenFolder();
    $('#aboutUpdateBtn', m).onclick = () => { if (typeof checkForUpdatesNow === 'function') checkForUpdatesNow(); };

    $('#saveSettings', m).onclick = async () => {
      let providerTimeouts;
      const timeoutError = $('#setTimeoutError', m);
      timeoutError.hidden = true;
      try { providerTimeouts = JSON.parse(timeoutField.value.trim() || '{}'); }
      catch {
        view.reveal(timeoutField);
        timeoutError.hidden = false;
        timeoutError.textContent = 'Provider timeout overrides must be valid JSON.';
        return;
      }
      for (const id of ['#mcpErr', '#hooksErr']) $(id, m).textContent = '';
      let mcpServers = {};
      const raw = $('#setMcp', m).value.trim();
      if (raw) {
        try { mcpServers = JSON.parse(raw); if (mcpServers.mcpServers) mcpServers = mcpServers.mcpServers; if (typeof mcpServers !== 'object' || Array.isArray(mcpServers)) throw new Error('must be an object of servers'); }
        catch (e) { view.reveal($('#setMcp', m)); $('#mcpErr', m).className = 'set-say err-text'; $('#mcpErr', m).textContent = 'Invalid JSON: ' + e.message; return; }
      }
      const rawHooks = $('#setHooks', m).value.trim();
      if (rawHooks) {
        try { const parsedHooks = JSON.parse(rawHooks); if (!parsedHooks || typeof parsedHooks !== 'object' || Array.isArray(parsedHooks)) throw new Error('must be a JSON object'); }
        catch (e) { view.reveal($('#setHooks', m)); $('#hooksErr', m).className = 'set-say err-text'; $('#hooksErr', m).textContent = 'Invalid Hooks JSON: ' + e.message; return; }
      }
      const num = (id, d, min = 0) => Math.max(min, Number($(id, m).value) || d);
      /** @type {Record<string, any>} */
      const patch = {
        theme: themeBox.value,
        providerTimeouts, toolTimeoutSeconds: Number($('#setToolTimeoutSeconds', m).value),
        shareOtherProjectNames: shareOtherProjects.classList.contains('on'),
        defaultModel: sel.value, effort: $('#setEffort', m).value, mode: $('#setMode', m).value || s.mode,
        compactAt: num('#setCompact', 180000, 20000), maxSteps: num('#setSteps', 250, 10), customInstructions: $('#setInstr', m).value,
        lightMode: T.light.classList.contains('on'), autoVerify: T.verify.classList.contains('on'), qaAgent: T.qa.classList.contains('on'),
        computerUse: T.computer.classList.contains('on'), updateCheck: T.upd.classList.contains('on'), runInBackground: T.bg.classList.contains('on'), keepAwake: T.awake.classList.contains('on'), explainMode: T.explain.classList.contains('on'), uiLanguage: $('#setUiLang', m).value, responseLanguage: $('#setLang', m).value, languageMigrated: true,
        autoProvider: $('#setAutoProv', m).value, cheapSubagents: T.cheap.classList.contains('on'),
        maxCostPerTask: Math.max(0, Number($('#setMaxCost', m).value) || 0), maxTokensPerTask: Math.max(0, Number($('#setMaxTok', m).value) || 0),
        ollamaEnabled: T.ollama.classList.contains('on'), ollamaUrl: $('#setOllamaUrl', m).value.trim() || 'http://127.0.0.1:11434', ollamaCtx: Number($('#setOllamaCtx', m).value) > 0 ? Math.max(4096, Number($('#setOllamaCtx', m).value)) : 0,
        specFirst: $('#setSpecFirst', m).classList.contains('on'),
        parallelPlanning: T.parallelPlanning.classList.contains('on'),
        autonomousMode: T.autonomous.classList.contains('on'),
        predictEnabled: $('#setPredictLevel', m).value !== 'off',
        predictLevel: $('#setPredictLevel', m).value === 'off' ? 'L1' : $('#setPredictLevel', m).value,
        healLevel: $('#setHealLevel', m).value || 'H1',
        healSentryUrl: $('#setHealSentry', m).value.trim(),
        healOtelUrl: $('#setHealOtel', m).value.trim(),
        milestoneCommit: $('#setMilestoneCommit', m).classList.contains('on'),
        fusionRouting: $('#setFusionRouting', m).classList.contains('on'),
        mcpServers, allowProjectMcp: T.projMcp.classList.contains('on'), skillSearch: T.skillSearch.classList.contains('on'), ownSkills: T.ownSkills.classList.contains('on'),
        allowCommands: $('#setAllowCmds', m).value.trim(), denyCommands: $('#setDenyCmds', m).value.trim(), afterEditCommand: $('#setAfterEdit', m).value.trim(), hooks: rawHooks,
        restoreLastProject: T.restore.classList.contains('on'), notifyApproval: T.notify.classList.contains('on'), phoneAddress: $('#setPhone', m).value.trim(), sendKey: $('#setSendKey', m).value,
        chatSize: $('#setChatSize', m).value, chatWidth: $('#setChatWidth', m).value, density: $('#setDensity', m).value, accent: $('#setAccent', m).value,
        shortcuts: draftShortcuts,
        chatActivity: $('#setChatActivity', m).value,
        designReview: T.designReview.classList.contains('on'), pagePictures: T.pagePictures.classList.contains('on'),
        sandbox: T.sandbox.classList.contains('on'), sandboxImage: $('#setSandboxImg', m).value.trim() || 'node:22-bookworm', sandboxNetwork: T.net.classList.contains('on'),
        osSandbox: $('#setOsSandbox', m).value, osSandboxNetwork: T.osNet.classList.contains('on'),
      };
      if (typeof s.crossModelGate === 'boolean' || T.crossModelGate.classList.contains('on') !== gateDefaultOn) {
        patch.crossModelGate = T.crossModelGate.classList.contains('on');
      }
      const provKeys = {};
      for (const [pid, inp] of Object.entries(provInputs)) { const k = inp?.value.trim(); if (k) provKeys[pid] = k; }
      if (Object.keys(provKeys).length) patch.providerKeys = provKeys;
      patch.lmstudioEnabled = lmTog.classList.contains('on'); patch.lmstudioUrl = $('#setLmUrl', m).value.trim() || 'http://127.0.0.1:1234/v1';
      const a = sdkInputs.anthropic?.value.trim(); if (a) patch.apiKey = a;
      const g = sdkInputs.gemini?.value.trim(); if (g) patch.geminiKey = g;
      try {
        S.settings = await api.setSettings(patch);
      } catch (e) {
        complain(e);
        return;
      }
      // Settings stay open: from here on, this is what is saved.
      Object.assign(s, S.settings);
      for (const [id, v] of Object.entries({ setCompact: patch.compactAt, setSteps: patch.maxSteps, setMaxCost: patch.maxCostPerTask || '', setMaxTok: patch.maxTokensPerTask || '', setOllamaUrl: patch.ollamaUrl, setOllamaCtx: patch.ollamaCtx || '', setLmUrl: patch.lmstudioUrl, setSandboxImg: patch.sandboxImage })) val(`#${id}`, v);
      for (const input of [...Object.values(provInputs), ...Object.values(sdkInputs)]) if (input) input.value = '';
      first = read(); modelChosen = false; markDirty();
      await setTheme(patch.theme);
      applyAppearance(S.settings); applySendKey(); loadCustomCommands(); window.applyI18n?.(S.settings.uiLanguage || 'en');
      await reloadModels();
      if (!currentView()) { $('#modelSel').value = usableModel(S.settings.defaultModel); syncPills(); }
      if (!$('#hero').hidden) Panels.renderHero();
      updateCtx(); Panels.renderUsage(); Panels.renderStatus();
      initialThemeAttr = S.theme;
      if (patch.providerKeys || patch.apiKey || patch.geminiKey) await renderDynamicProviders();
      toast('Settings saved');
    };
    first = read();
    view.paint();
    view.go(activeTab, false);
    o.focus({ preventScroll: true });
  }
  return { openSettings, pages };
})();
