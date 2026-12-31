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
  function pages() {
    const { pick, flip, field, say } = window.SettingsView;
    const langs = LANGS.filter(([code]) => code !== 'auto');
    const act = (id, text, cls = '') => `<button type="button" id="${esc(id)}" class="${cls}">${window.uiText(text)}</button>`;
    const area = (id, name, rows, placeholder) => `<textarea id="${esc(id)}" rows="${rows}" spellcheck="false" aria-label="${esc(name)}" placeholder="${esc(placeholder)}"></textarea>`;
    const status = (id) => `<span class="set-say" id="${id}" role="status"></span>`;
    return {
      general: ['How new chats start, and how DROPs behaves on this computer.', `<h3>New chats</h3>
        ${say(`A new chat starts with ${pick('setModel', 'Default model')}.`, 'Auto picks the cheapest model that fits each request.')}
        ${say(`It thinks with ${pick('setEffort', 'Default reasoning effort', S.info.efforts.map((e) => [e, e]))} effort.`, 'Higher effort thinks longer: better on hard problems, slower and more expensive.')}
        ${say(`It works in ${pick('setMode', 'Default permission profile', [['plan', 'Read only'], ['sandbox', 'Sandbox'], ['auto-review', 'Auto review'], ['yolo', 'Full auto']])}.`, 'How DROPs handles project edits and commands.', { find: 'permission mode' })}
        <h3>While you work</h3>
        ${say(`When DROPs starts, it ${flip('setRestore', 'Open the last project on startup', 'opens your last project', 'opens without a project')}.`, 'The folder you worked in last time.')}
        ${say(`When it needs you or is done, it ${flip('setNotify', 'Desktop notifications', 'shows a notification', 'stays quiet')}.`, 'Only while DROPs is in the background.')}
        ${say(`When you are away, it writes to your phone at ${field('setPhone', 'Phone address', 'placeholder="https://ntfy.sh/a-long-secret-name"')}.`, 'Free: install the ntfy app, subscribe to a long secret name, and put its address here. A Slack or Discord webhook works too. It only says that DROPs is done or needs you, nothing about your project.', { acts: act('testPhone', 'Test'), below: status('phoneStatus'), find: 'phone notification ntfy' })}
        ${say(`A message is sent with ${pick('setSendKey', 'Send messages with', [['enter', 'Enter'], ['ctrl-enter', 'Ctrl + Enter']])}.`, 'While a task runs, Enter replies, Ctrl+Enter queues, and Alt+Enter steers.')}
        ${say(`While DROPs works, this computer ${flip('setKeepAwake', 'Keep the computer awake while DROPs works', 'stays awake', 'may go to sleep')}.`, 'Only while it is plugged in. The screen may turn off, and closing the lid still puts it to sleep.')}
        ${say(`With scheduled tasks, closing the window ${flip('setBackground', 'Keep running for scheduled tasks', 'keeps DROPs in the tray', 'closes DROPs')}.`, 'Quit from the tray icon.')}
        ${say(`Once a day DROPs ${flip('setUpdateCheck', 'Check for updates', 'looks for a newer version', 'does not look for updates')}.`, 'It asks GitHub and tells you. It never downloads or installs anything by itself. Crash reports stay on this computer.')}
        <h3>Language</h3>
        ${say(`The buttons and menus are in ${pick('setUiLang', 'Interface language', langs)}.`)}
        ${say(`DROPs explains its work in ${pick('setLang', 'Explanations language', [['auto', 'the language you write in'], ...langs])}.`, 'Code stays as it is.')}
        ${say(`While working, it ${flip('setExplain', 'Teaching mode', 'teaches the idea behind every change', 'only says what it did')}.`, 'Useful when learning.')}`],
      appearance: ['You see every change at once.', `
        ${say(`DROPs looks ${pick('setTheme', 'Theme', [['system', 'like the system'], ['light', 'light'], ['dark', 'dark']])}.`)}
        ${say(`Messages are ${pick('setChatSize', 'Message text size', [['small', 'small'], ['default', 'normal'], ['large', 'large']])}.`, 'Chat messages and the message box.')}
        ${say(`Tool steps appear in ${pick('setChatActivity', 'Tool activity', [['inspector', 'the details only'], ['inline', 'the chat and the details']])}.`, 'Where to review tool calls and results.')}
        ${say(`The conversation is ${pick('setChatWidth', 'Conversation width', [['default', 'standard'], ['wide', 'wide']])}.`, 'Wide uses more of large screens.')}
        ${say(`Lists are ${pick('setDensity', 'Density', [['default', 'comfortable'], ['compact', 'compact']])}.`, 'Compact fits more rows in lists and tool output.')}
        ${say(`Buttons and tabs are highlighted in ${pick('setAccent', 'Accent color', [['mono', 'black and white'], ['ocean', 'ocean blue'], ['emerald', 'emerald'], ['violet', 'violet'], ['amber', 'amber']])}.`)}
        <div class="set-show" id="setShow" role="img" aria-label="Preview"><div><b>Add a cart to the shop</b><p>The cart is ready. You can add, change and remove products, and the total follows.</p><ul><li>Read shop.html<span>84 lines</span></li><li>Changed cart.js<span>+42 −6</span></li><li>npm test<span>12 passed</span></li></ul><em>Open the page</em></div></div>`],
      shortcuts: ['Click a shortcut, then press the new keys.', '<div id="setKbdList"></div>'],
      providers: ['Where the models come from. Keys are encrypted with this computer’s own key store.', `
        <div id="provActiveList"></div>
        <h3>Add a provider</h3>
        <div id="addBuiltIn">${say(`Connect ${pick('addProvPreset', 'Provider')} with the key ${field('addBuiltInKey', 'API key', 'type="password" placeholder="paste it here"')}.`, 'The key is tested, then saved encrypted.', { acts: `${act('confirmAddBuiltIn', 'Add and test')}<a id="addBuiltInLink" href="#" target="_blank" rel="noopener noreferrer" hidden>${window.uiText('Get a key')}</a>`, below: status('addBuiltInStatus') })}</div>
        <div id="addCustomFields">${say(`<span id="addCustomLead">Or connect</span> ${field('addCustomName', 'Name', 'placeholder="a name"')} at ${field('addCustomUrl', 'Base URL', 'placeholder="https://api.example.com/v1"')}, with the key ${field('addCustomKey', 'API key of this server', 'type="password" placeholder="optional"')}, the models ${field('addCustomModels', 'Models', 'placeholder="found automatically"')}<span id="addCustomSize"> and a context of ${field('addCustomContext', 'Context size', 'inputmode="numeric" placeholder="automatic"')} tokens</span>.`, 'Any OpenAI-compatible service. Separate models with a comma, or leave them empty to find them by themselves.', { acts: `${act('confirmAddCustom', 'Add and test')}${act('cancelAddCustom', 'Cancel')}`, below: status('addProvStatus'), find: 'custom provider openai compatible gateway' })}</div>
        <h3>On this computer</h3>
        ${say(`Models from LM Studio are ${flip('setLmStudio', 'Use LM Studio', 'used', 'not used')}, found at ${field('setLmUrl', 'LM Studio server URL')}.`, 'In LM Studio: Developer tab, then Start server.', { acts: act('testLm', 'Test'), below: status('lmStatus') })}`],
      models: ['With Auto, a request starts on the cheapest model that fits, and moves up when a check fails.', `<h3>Choosing a model</h3>
        ${say(`Auto chooses from ${pick('setAutoProv', 'Auto uses', [['auto', 'any provider'], ['fusion', 'Fusion'], ['anthropic', 'Claude'], ['gemini', 'Gemini'], ['ollama', 'Ollama']])}.`, 'Fusion picks from every provider you have, for each request.')}
        ${say(`Planning, editing and checking use ${flip('setFusionRouting', 'Fusion routing', 'the best provider for each', 'one provider')}.`, 'Fusion blends several providers.')}
        ${say(`Research helpers run on ${flip('setCheapSub', 'Cheap sub-agents', 'the cheapest model', 'the same model as the chat')}.`, 'From the same provider.')}
        <h3>Limits for one task</h3>
        ${say(`A task may cost ${field('setMaxCost', 'Maximum cost (USD)', 'type="number" min="0" step="0.5" placeholder="any amount of"')} dollars and use ${field('setMaxTok', 'Maximum tokens', 'type="number" min="0" step="50000" placeholder="any number of"')} tokens.`, 'Empty means no limit. At a limit DROPs stops cleanly, and you can type “continue”.', { find: 'budget limit' })}
        <h3>Models on this computer</h3>
        ${say(`Ollama is ${flip('setOllama', 'Use Ollama', 'used', 'not used')}, found at ${field('setOllamaUrl', 'Ollama URL')}.`, 'Private and free. Needs a model with tool support, such as qwen3 or llama3.1.', { acts: act('testOllama', 'Test'), below: status('ollamaStatus'), find: 'local offline' })}
        ${say(`It reads ${field('setOllamaCtx', 'Ollama context window (tokens)', 'type="number" min="4096" step="4096" placeholder="automatic"')} tokens at once.`, 'Automatic fits this computer’s memory. Bigger needs more memory.', { find: 'ollama context window' })}
        <div id="ollamaDl" hidden>${say(`Download ${pick('dlModel', 'Model to download')}, or any other: ${field('dlOther', 'Any model from ollama.com/library', 'placeholder="name of a model"')}.`, 'Runs fully offline: no key, no cost. Cloud models (names ending in “-cloud”) need paid Ollama credits.', { acts: act('dlStart', 'Download'), below: `${status('dlNote')}<div class="set-bar" id="dlBar" hidden><div></div></div>`, find: 'ollama local' })}</div>`],
      agent: ['How DROPs works, and how it checks its own work.', `<h3>Checking its work</h3>
        ${say(`After an edit, DROPs ${flip('setVerify', 'Verification guard', 'must pass a real test, build or type check', 'may finish without a check')}.`, 'Or it proves that the failure was already there.')}
        ${say(`For a task with a SPEC.md, ${flip('setQaAgent', 'Independent QA agent', 'a separate agent writes the checks first', 'no separate checks are written')}.`, 'It sees only the spec, before the coding starts.')}
        ${say(`Finished edits are ${flip('setCrossModelGate', 'Cross-model gate', 'reviewed by a model of another family', 'not reviewed by another model')}.`, 'On by itself when two or more model families are connected.')}
        ${say(`A changed page is ${flip('setDesignReview', 'Design second opinion', 'looked at by a model that can see', 'not looked at by a second model')}.`, 'Claude, Gemini or GPT compares the picture with your request. Costs one extra call each time, at most twice per request.')}
        ${say(`Under the answer you see ${flip('setPagePictures', 'Pictures of page changes', 'the page before and after', 'no pictures of the page')}.`, 'Only when the page really looks different.')}
        <h3>Way of working</h3>
        ${say(`A plain code task runs ${flip('setLightMode', 'Light mode', 'light: short instructions, no reminders', 'with all plans and checks')}.`, 'For small models. Pages, 3D, plans and reviews always get the full mode.')}
        ${say(`Before editing, DROPs ${flip('setSpecFirst', 'Spec-First workflow', 'waits for you to approve a saved plan', 'starts right away')}.`)}
        ${say(`For long tasks it ${flip('setAutonomous', 'Autonomous mode', 'takes more steps by itself', 'keeps the usual number of steps')}, up to ${field('setSteps', 'Maximum steps per request', 'type="number" min="10" step="10"')} steps for one message.`, 'It keeps to the chosen permission mode.')}
        ${say(`Steps that do not touch the same files run ${flip('setParallelPlanning', 'Parallel plan execution', 'at the same time, up to three', 'one after the other')}.`)}
        ${say(`After green tests, DROPs ${flip('setMilestoneCommit', 'Milestone commits', 'commits a checkpoint', 'commits nothing by itself')}.`)}
        ${say(`For the likely next step, DROPs ${pick('setPredictLevel', 'Predictive Coding', [['off', 'does nothing'], ['L0', 'watches'], ['L1', 'suggests'], ['L2', 'prepares it'], ['L3', 'prepares several']])}.`, 'It works in separate copies of the project.')}`],
      context: ['What DROPs is told in every chat, and how much of a long one it keeps.', `
        ${say('In every chat, DROPs knows this:', 'Project rules live in DROPs.md, AGENTS.md or CLAUDE.md, and team rules in <code>.drops/rules/*.md</code>. Commit them to share them.', { below: area('setInstr', 'Instructions for every session', 4, 'For example: use pnpm, and write tests with Vitest.'), find: 'instructions' })}
        ${say(`A chat longer than ${field('setCompact', 'Auto-compact context at (tokens)', 'type="number" min="20000" step="10000"')} tokens is summarised.`, 'Lower is cheaper; higher keeps more detail.', { find: 'compact context' })}
        ${say('DROPs learns from its own mistakes.', 'Read its lessons, or remove the ones you do not agree with.', { acts: act('ctxLessonsBtn', 'Open lessons'), find: 'lessons learned memory' })}`],
      tools: ['What DROPs may use besides your files.', `
        ${say('Notion, Linear and others come from Plugins.', 'Connect services, install plugins and see your skills. Also in the menu.', { acts: act('openPluginsBtn', 'Open Plugins') })}
        ${say(`DROPs ${flip('setComputer', 'Computer use', 'may use apps', 'may not use apps')} on this computer.`, 'Mouse and keyboard, when you ask. It asks before each app, never touches system programs or password fields, asks before delete, send or pay, and stops when you move the mouse. In Full auto it does not ask.')}
        ${say(`When it lacks know-how, DROPs ${flip('setSkillSearch', 'Find skills online', 'looks for a skill on skills.sh', 'does not look online')}.`, 'It asks before adding one. In Full auto it adds them by itself only from a few known publishers.')}
        ${say(`After a job with something new, DROPs ${flip('setOwnSkills', 'Learn skills from finished work', 'keeps what worked as a skill', 'keeps no skill')}.`, 'Only commands that really ran, and only when the check passes twice. See and remove them in Plugins, Skills.', { find: 'learn own skills' })}`],
      safety: ['Destructive commands, writing outside the project and network requests ask first. Full auto never asks: it blocks the first two and lets network requests run. Secrets are masked before a model sees them.', `<h3>Commands</h3>
        ${say('These run without asking:', 'One per line, <code>*</code> matches anything. Dangerous commands still ask, and a chained command is never approved by a rule.', { below: area('setAllowCmds', 'Always allow these commands', 4, 'npm test*\nnpm run lint*\ngit diff*'), find: 'allow' })}
        ${say('These never run:', 'One per line. Blocked in every mode, also inside a chained command.', { below: area('setDenyCmds', 'Never run these commands', 4, 'git push*\nnpm publish*'), find: 'deny block' })}
        <h3>Sandbox</h3>
        ${say(`The system’s own sandbox is used ${pick('setOsSandbox', 'Sandbox host commands', [['off', 'never'], ['auto', 'in Full auto'], ['always', 'in every mode']])}.`, 'Commands can write only to the project and the temp folder. The browser may not reach a dev server started inside it. On Windows, tools such as Node.js may need a one-time permission; DROPs shows the command. Docker, when on, is used instead.')}
        ${say(`In it, commands ${flip('setOsSandboxNet', 'Allow network in the OS sandbox', 'reach the internet', 'have no internet')}.`, 'Without the internet, installing packages fails.', { find: 'network' })}
        ${say(`Commands run ${flip('setSandbox', 'Run commands in a Docker sandbox', 'inside Docker', 'without Docker')}, in the image ${field('setSandboxImg', 'Container image')}.`, 'Any image with bash, such as python:3.12. Docker must be installed. Without it, commands run with your account’s file access.', { find: 'sandbox' })}
        ${say(`In Docker, commands ${flip('setSandboxNet', 'Allow network in the sandbox', 'reach the internet', 'have no internet')}.`, 'Without the internet, installing packages fails.', { find: 'network sandbox' })}`],
      privacy: ['What leaves this computer, and what is kept on it.', `
        ${say(`The model ${flip('setShareOtherProjects', 'Share other project names with the model', 'sees the names', 'does not see the names')} of your other projects.`, 'Names and paths, from recent projects and folders nearby.')}
        ${say('Your chats are kept on this computer only.', 'Clearing removes saved chats, checkpoints, task history, recent projects, unfinished work and learned lessons.', { acts: '<button type="button" class="bad" id="clearLocalHistory" aria-label="Clear history…" aria-describedby="clearHistoryStatus">Clear history…</button>'.replace('>Clear history…', `>${window.uiText('Clear history…')}`), below: '<span class="set-say" id="clearHistoryStatus" role="status" aria-atomic="true"></span>', find: 'delete' })}`],
      advanced: ['The deepest part. The defaults are right for most people.', `<h3>Your own commands</h3>
        ${say(`After every changed file, run ${field('setAfterEdit', 'After-edit command', 'placeholder="nothing"')}.`, 'A formatter, for example: <code>npx prettier --write {file}</code>. The output goes back to DROPs.')}
        ${say('At fixed points of the work, run these hooks:', 'SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, SubagentStop, PreCompact, Notification, SessionEnd and Stop. Each gets the event as JSON on stdin. Exit code 2 blocks, and what it prints to stderr is the reason; stdout is added as context.', { below: `${area('setHooks', 'Hooks (JSON)', 5, '{"hooks": {"PostToolUse": [{"matcher": "write_file|edit_file", "command": "npm run lint --silent"}]}}')}${status('hooksErr')}` })}
        ${say('Each file in your commands folder is a /command.', '<code>.drops/commands/review-pr.md</code> becomes <code>/review-pr</code>. <code>$ARGUMENTS</code> is what you type after it.', { acts: act('openUserCmds', 'Open my folder') + act('openProjCmds', 'Open project folder'), find: 'slash commands' })}
        <h3>Time limits</h3>
        ${say(`A command may run for ${field('setToolTimeoutSeconds', 'Shell tool timeout (seconds)', 'type="number" min="1" max="600" step="1" placeholder="usual"')} seconds.`, 'Empty: the usual time. A single call can ask for up to 600.', { find: 'timeout' })}
        ${say('Single providers and models can wait differently:', 'In milliseconds: connectionTimeoutMs, responseHeaderTimeoutMs, firstTokenTimeoutMs, streamStallMs, requestTimeoutMs. Use providers for a provider ID, or models for a full model ID.', { below: `${area('setProviderTimeouts', 'Provider and model overrides', 4, '')}<span class="set-say err-text" id="setTimeoutError" role="status" hidden></span>`, find: 'timeout' })}
        <h3>Errors from production</h3>
        ${say(`For errors in production, DROPs ${pick('setHealLevel', 'Self-Healing Production', [['H0', 'watches'], ['H1', 'tries a fix aside'], ['H2', 'tests it on a few'], ['H3', 'fixes more itself']])}.`)}
        ${say(`Read Sentry from ${field('setHealSentry', 'Sentry issue feed', 'type="url" placeholder="https://…"')}, and other errors from ${field('setHealOtel', 'Telemetry error feed', 'type="url" placeholder="https://…"')}.`, 'HTTPS addresses that return JSON.', { acts: act('pollHealSources', 'Import now') })}
        <h3>Servers by hand (MCP)</h3>
        ${say('These servers are connected:', '“command” and “args” for a program, “url” for HTTP. A loopback address also needs <code>"allowLocal": true</code>; approve the change.', { below: `<div id="mcpStatus"></div>${area('setMcp', 'MCP servers (JSON)', 7, MCP_EXAMPLE)}${status('mcpErr')}`, acts: `<span id="mcpPresets" hidden></span>${act('mcpReconnectBtn', 'Reconnect all')}` })}
        ${say(`The servers of an open project’s .mcp.json are ${flip('setProjMcp', 'Load the project’s .mcp.json', 'connected too', 'left out')}.`, 'Only for projects you trust: they can start programs.')}`],
      about: [`<span class="ver">DROPs ${esc(S.info.version || '')} on ${esc({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[S.info.platform] || S.info.platform || '')}.</span>`, `
        ${say('Your settings, chats and keys stay on this computer.', 'In the DROPs folder of your app data.', { acts: act('aboutLessonsBtn', 'Lessons learned') + act('aboutLogsBtn', 'Open logs') + act('aboutCrashBtn', 'Crash reports') + act('aboutExportDiagBtn', 'Export diagnostics') + act('aboutUpdateBtn', 'Check for updates'), find: 'version platform diagnostics' })}`],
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
    // The sentences are written in the saved language of the window.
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
      <div class="set-top"><b>DROPs</b><i>/</i><span class="set-title">Settings</span><div class="set-end"><div class="set-changes"><span id="setDirty" role="status"></span><button type="button" id="undoSettings">Undo</button><button type="button" id="saveSettings">Save</button></div><button type="button" class="set-ic" id="setSun" aria-label="Light or dark" title="Light or dark">${icon('sun')}</button><button type="button" class="set-ic" id="closeSettingsTop" data-close aria-label="Close settings" title="Close settings (Esc)">${icon('x')}</button></div></div>
      <div class="set-scroll"><div class="set-in">
        <div class="set-surface"><div class="set-orb"></div><input id="setSearch" type="text" placeholder="What do you want to change?" aria-label="Search settings" autocomplete="off" spellcheck="false"></div>
        <div class="set-body">${sections.map(([k, name]) => `<section class="set-sec" data-sp="${k}"><h2>${name}</h2><p class="set-desc">${window.uiText(words[k][0])}</p>${k === 'providers' ? keyWarning + keyFile : ''}${words[k][1].replace(/<h3>([^<]*)<\/h3>/g, (_, name) => `<h3>${window.uiText(name)}</h3>`)}</section>`).join('')}<div class="set-empty" id="setEmpty" role="status" hidden></div></div>
      </div></div>
      <nav class="set-nav" aria-label="Settings"><div><span class="set-rope"><i></i></span><span class="set-dive"><svg viewBox="0 0 24 30" aria-hidden="true"><path d="M12 2C9 6.6 3 12.6 3 18.4a9 9 0 0 0 18 0C21 12.6 15 6.6 12 2Z"/></svg></span>${groups.map(([id, name, list]) => `<small data-grp="${id}">${name}</small>${list.map(([k, l]) => `<button type="button" class="nav" data-nav="${k}">${l}</button>`).join('')}`).join('')}</div></nav>`;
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
    $('#undoSettings', m).onclick = () => { const back = activeTab; forceClose(); openSettings(back); };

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
      say(n ? `${n} change${n === 1 ? '' : 's'}` : '');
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
      const renderKeys = (combo) => esc(combo.split('+').join(' '));
      const rows = customDefs.map((sc) => {
        const cur = draftShortcuts[sc.id] || sc.combo;
        const isCustom = !!draftShortcuts[sc.id] && draftShortcuts[sc.id] !== sc.combo;
        return `<div class="set-key"><div>${esc(sc.label)}</div><div>${isCustom ? `<button type="button" class="kbd-reset" data-sc-reset="${esc(sc.id)}" title="Reset to ${esc(sc.combo)}">Reset</button>` : ''}<button type="button" class="kbd-edit set-word" data-sc="${esc(sc.id)}" aria-label="${esc(`${sc.label}: ${cur}`)}" title="Click and press a new shortcut">${renderKeys(cur)}</button></div></div>`;
      });
      const ro = SHORTCUTS.slice(12).map(([d, k]) => `<div class="set-key"><div>${esc(d)}</div><div>${esc(k)}</div></div>`);
      listEl.innerHTML = [...rows, ...ro].join('');
      for (const btn of $$('.kbd-edit', listEl)) {
        btn.onclick = () => {
          const id = btn.dataset.sc;
          window.__recordingShortcut = true;
          btn.classList.add('recording');
          btn.textContent = 'Press the keys';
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
      const saved = h('option', '', s.mode === 'ask' ? 'Ask first' : 'Previous setting');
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
      const b = h('button', '', `Add ${k}`);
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
      const st = $('#ollamaStatus', m); st.className = 'set-say'; st.textContent = 'Connecting…';
      const r = await api.ollamaTest();
      st.className = `set-say ${r.ok ? 'ok-text' : 'err-text'}`; st.textContent = r.ok ? r.detail : r.error;
      if (r.ok) await reloadModels();
    };

    const paintMcp = (list) => {
      const box = $('#mcpStatus', m); if (!box) return;
      box.innerHTML = '';
      for (const x of list || []) {
        const r = h('div', 'set-server');
        r.innerHTML = `<span class="state ${x.status === 'connected' ? 'on' : x.status === 'error' ? 'bad' : ''}"></span><b></b><span class="muted"></span>`;
        $('b', r).textContent = x.name;
        $('.muted', r).textContent = x.status === 'connected' ? `${x.tools.length} tool${x.tools.length === 1 ? '' : 's'}${x.trusted ? ' · trusted' : ''}` : x.status === 'error' || x.status === 'approval required' ? x.error : x.status;
        r.title = x.untrusted ? x.command : (x.tools || []).join(', ');
        if (x.signIn) {
          $('.muted', r).textContent = `${x.error} Opens ${x.signIn} in your browser.`;
          const b = h('button', '', 'Sign in'); b.type = 'button';
          b.onclick = async () => { b.disabled = true; paintMcp(await api.mcpSignIn(x.name, x.signIn)); };
          r.appendChild(b);
        }
        if (x.untrusted) {
          const b = h('button', '', 'Review and trust'); b.type = 'button';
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
        } finally { reconBtn.disabled = false; reconBtn.textContent = 'Reconnect all'; }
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
      st.className = 'set-say'; st.textContent = 'Testing…';
      const r = await api.testKey(provider);
      st.className = `set-say ${r.ok ? 'ok-text' : 'err-text'}`;
      st.textContent = r.ok ? `Connected — ${r.detail}.` : r.error;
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
      status.className = 'set-say'; status.textContent = 'Testing…';
      const r = await api.providerTest(pid);
      status.className = `set-say ${r.ok ? 'ok-text' : 'err-text'}`;
      status.textContent = r.ok ? `Connected — ${r.detail}` : r.error;
      if (r.ok) { if (input) { input.value = ''; input.placeholder = KEY_SAVED; } await reloadModels(); }
      else if (k && !prevHas) { S.settings = await api.setSettings({ providerKeys: { [pid]: '' } }); }
    };

    const KEY_SAVED = 'saved: paste a new one to replace it';
    /**
     * One connected provider, as a sentence with its actions.
     * @param {{ id: string, name: string, from?: string, more?: string, env?: string, keyUrl?: string, hasKey?: boolean, test: (input: any, status: any) => any, edit?: () => void, remove: () => any }} p
     */
    const providerRow = (p) => {
      const row = h('div'), { field, say } = window.SettingsView, id = `setProv_${p.id}`;
      row.innerHTML = say(p.env ? '<b></b> is connected.' : `<b></b> is connected, with the key ${field(id, `Key of ${p.name}`, `type="password" placeholder="${p.hasKey ? window.uiText(KEY_SAVED) : 'optional'}"`)}.`, '<span class="prov-more"></span>', { below: '<span class="set-say prov-status" role="status"></span>', acts: `<button type="button" class="prov-test">${window.uiText('Test')}</button><a target="_blank" hidden>${window.uiText('Get a key')}</a>${p.edit ? `<button type="button" class="prov-edit">${window.uiText('Change')}</button>` : ''}<button type="button" class="bad prov-rm">${window.uiText('Remove')}</button>` });
      row.className = 'prov-row';
      $('b', row).textContent = p.name;
      $('.prov-more', row).textContent = p.env ? `The key comes from ${p.env} on this computer.` : p.more || window.uiText('The key is saved encrypted.');
      const input = $('input', row), status = $('.prov-status', row), a = /** @type {HTMLAnchorElement} */ ($('a', row)), gone = $('.prov-rm', row);
      if (p.keyUrl && /^https?:\/\//i.test(p.keyUrl)) { a.href = p.keyUrl; a.rel = 'noopener noreferrer'; a.hidden = false; }
      $('.prov-test', row).onclick = () => p.test(input, status);
      if (p.edit) $('.prov-edit', row).onclick = p.edit;
      gone.hidden = !!p.env; // a key from the environment cannot be removed here
      gone.onclick = async () => {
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
        provInputs[cp.id] = providerRow({ id: cp.id, name: cp.label || 'Custom', more: `${cp.baseURL || ''}${n ? `, with ${n} model${n === 1 ? '' : 's'} set by hand` : ''}`, hasKey: !!cur.providers?.[cp.id]?.hasKey, test: (i, st) => testProvider(cp.id, i, st), edit: () => openEditCustomPanel(cp), remove: async () => { S.settings = await api.setSettings({ customProviders: (S.settings.customProviders || []).filter((x) => x.id !== cp.id), providerKeys: { [cp.id]: '' } }); } });
      }
      if (!box.children.length) box.innerHTML = window.SettingsView.say('No provider is connected yet. Add one below.');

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
    const resetAddCustomForm = () => {
      editingProvId = null;
      for (const id of ['#addCustomName', '#addCustomUrl', '#addCustomKey', '#addCustomModels', '#addCustomContext']) $(id, m).value = '';
      $('#addCustomKey', m).placeholder = 'optional';
      $('#addCustomContext', m).placeholder = 'automatic';
      $('#addCustomSize', m).hidden = false;
      $('#addCustomLead', m).textContent = 'Or connect';
      $('#confirmAddCustom', m).textContent = 'Add and test';
      $('#cancelAddCustom', m).hidden = true;
      $('#addProvStatus', m).textContent = '';
    };
    const openEditCustomPanel = (cp) => {
      resetAddCustomForm();
      editingProvId = cp.id;
      $('#addCustomLead', m).textContent = 'Change';
      $('#addCustomName', m).value = cp.label || '';
      $('#addCustomUrl', m).value = cp.baseURL || '';
      $('#addCustomKey', m).placeholder = 'unchanged';
      $('#addCustomModels', m).value = Array.isArray(cp.models) ? cp.models.join(', ') : '';
      $('#addCustomSize', m).hidden = cp.id === '__legacy_custom__'; // the old single endpoint has no own record
      const found = Object.entries(S.settings.learnedContext || {}).filter(([id]) => id.startsWith(`${cp.id}:`)).map(([, n]) => (Date.now() - Number(n?.at) < 24 * 3600_000 ? Number(n.size) : 0)).filter((n) => n > 0);
      $('#addCustomContext', m).value = cp.context ? String(cp.context) : '';
      $('#addCustomContext', m).placeholder = found.length ? `automatic (the server allows ${Math.min(...found).toLocaleString('en-US')})` : 'automatic';
      $('#confirmAddCustom', m).textContent = 'Save this provider';
      $('#cancelAddCustom', m).hidden = false;
      $('#addCustomName', m).focus({ preventScroll: true });
      $('#addCustomFields', m).scrollIntoView({ behavior: reducedChatMotion.matches ? 'instant' : 'smooth', block: 'center' });
    };
    $('#cancelAddCustom', m).onclick = resetAddCustomForm;
    resetAddCustomForm();
    $('#confirmAddBuiltIn', m).onclick = async () => {
      const pid = $('#addProvPreset', m).value;
      const k = $('#addBuiltInKey', m).value.trim();
      const st = $('#addBuiltInStatus', m);
      if (!k) { st.className = 'set-say err-text'; st.textContent = 'Paste an API key first.'; return; }
      st.className = 'set-say'; st.textContent = 'Testing…';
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
      if (!baseURL) { st.className = 'set-say err-text'; st.textContent = 'Enter a Base URL (e.g. https://api.example.com/v1).'; return; }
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
      st.className = 'set-say'; st.textContent = 'Testing…';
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
    const dlModel = $('#dlModel', m), dlOther = $('#dlOther', m), dlStart = $('#dlStart', m);
    api.ollamaRecommended().then(({ models, ramGb }) => {
      const best = models.find((x) => ramGb >= x.ram);
      dlModel.innerHTML = models.map((r) => `<option value="${esc(r.name)}">${esc(`${r.name} · ${r.size}${r === best ? ' · recommended for this PC' : ramGb >= r.ram ? '' : ` · needs about ${r.ram} GB RAM`}`)}</option>`).join('');
      const tell = () => { $('#dlNote', m).className = 'set-say'; $('#dlNote', m).textContent = models.find((r) => r.name === dlModel.value)?.note || ''; };
      if (best) dlModel.value = best.name;
      dlModel.onchange = tell;
      if (!dlStart.disabled) tell();
      $('#ollamaDl .set-more', m).prepend(`This PC has ${Number(ramGb) || 0} GB of memory. `);
      $('#ollamaDl', m).hidden = false;
    });
    dlStart.onclick = async () => {
      const name = dlOther.value.trim() || dlModel.value, bar = $('#dlBar', m), fill = $('div', bar), note = $('#dlNote', m);
      if (!name) return;
      dlStart.disabled = true; bar.hidden = false; fill.style.width = '0'; note.className = 'set-say'; note.textContent = 'Starting…';
      offProg(); offProg = api.onOllamaProgress((p) => {
        if (p.name !== name) return;
        const pct = p.total ? Math.round((p.completed / p.total) * 100) : 0;
        fill.style.width = (p.total ? pct : 5) + '%';
        note.textContent = p.total ? `${p.status}: ${pct}% of ${(p.total / 1e9).toFixed(1)} GB` : p.status;
      });
      let r = await api.ollamaPull(name);
      if (r.needsConfirm && await confirmBox('Download this Ollama model?', r.needsConfirm, 'Download')) r = await api.ollamaPull(name, true);
      dlStart.disabled = false;
      note.className = `set-say ${r.ok ? 'ok-text' : 'err-text'}`;
      if (r.ok) { fill.style.width = '100%'; note.textContent = `Downloaded. Pick “${name}” in the model menu.`; await reloadModels(); }
      else { note.textContent = r.error || 'Not downloaded.'; bar.hidden = true; }
    };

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
        view.go('advanced'); timeoutField.focus();
        timeoutError.hidden = false;
        timeoutError.textContent = 'Provider timeout overrides must be valid JSON.';
        return;
      }
      for (const id of ['#mcpErr', '#hooksErr']) $(id, m).textContent = '';
      let mcpServers = {};
      const raw = $('#setMcp', m).value.trim();
      if (raw) {
        try { mcpServers = JSON.parse(raw); if (mcpServers.mcpServers) mcpServers = mcpServers.mcpServers; if (typeof mcpServers !== 'object' || Array.isArray(mcpServers)) throw new Error('must be an object of servers'); }
        catch (e) { view.go('advanced'); $('#setMcp', m).focus(); $('#mcpErr', m).className = 'set-say err-text'; $('#mcpErr', m).textContent = 'Invalid JSON: ' + e.message; return; }
      }
      const rawHooks = $('#setHooks', m).value.trim();
      if (rawHooks) {
        try { const parsedHooks = JSON.parse(rawHooks); if (!parsedHooks || typeof parsedHooks !== 'object' || Array.isArray(parsedHooks)) throw new Error('must be a JSON object'); }
        catch (e) { view.go('advanced'); $('#setHooks', m).focus(); $('#hooksErr', m).className = 'set-say err-text'; $('#hooksErr', m).textContent = 'Invalid Hooks JSON: ' + e.message; return; }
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
  return { openSettings };
})();
