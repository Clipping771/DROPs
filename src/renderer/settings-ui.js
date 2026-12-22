/* DROPs Settings modal (tabbed section architecture with live cross-section search). */
'use strict';

window.SettingsUI = (() => {
  const LANGS = [['auto', 'Auto: the language you write in'], ['en', 'English'], ['bn', 'বাংলা (Bengali)'], ['hi', 'हिन्दी (Hindi)'], ['ur', 'اردو (Urdu)'], ['ar', 'العربية (Arabic)'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'], ['pt', 'Português'], ['zh', '中文'], ['ja', '日本語'], ['id', 'Bahasa Indonesia']];
  const MCP_EXAMPLE = `{
  "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:/data"] },
  "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "…" } },
  "docs": { "url": "https://example.com/mcp", "trust": true }
}`;
  const SHORTCUTS = [
    ['Command palette', 'Ctrl K'], ['New session', 'Ctrl N'], ['Open project', 'Ctrl O'], ['Settings', 'Ctrl ,'],
    ['Toggle sidebar', 'Ctrl B'], ['Toggle right panel', 'Ctrl J'], ['Split view (two sessions)', 'Ctrl \\'], ['Focus the message box', 'Ctrl L'],
    ['Light / dark theme', 'Ctrl Shift L'], ['Focus mode (zen chat)', 'Ctrl Shift F'], ['Studio mode (wide workbench)', 'Ctrl Shift S'], ['Mission Control (fleet deck)', 'Ctrl Shift M'],
    ['Inline AI edit in editor', 'Ctrl K'], ['Save file in editor', 'Ctrl S'], ['Cycle permission mode', 'Shift Tab'],
    ['New line in a message', 'Shift Enter'], ['Stop the agent', 'Esc'], ['While the agent works: queue a message for later (Enter sends now)', 'Ctrl Enter'],
  ];

  const setItem = (label, desc, ctrl, cls = '') => `<div class="set-item ${cls}"><div class="set-label">${label}${desc ? `<small>${desc}</small>` : ''}</div><div class="set-ctrl">${ctrl}</div></div>`;
  const tgl = (id) => `<button type="button" class="toggle" id="${esc(id)}" role="switch" aria-checked="false"></button>`;
  const selectOf = (id, opts) => `<select class="select" id="${esc(id)}">${opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`;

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
    button.textContent = clearing ? 'Clearing…' : 'Clear history…';
    button.setAttribute('aria-label', button.textContent);
  }

  function makeKeyInputHtml(id, placeholder, canClear) {
    return `<div class="prov-key-wrap"><input class="input" type="password" id="${esc(id)}" autocomplete="off" placeholder="${esc(placeholder)}"><div class="prov-key-acts"><button type="button" class="icon-btn eye-btn" title="Show or hide key">${icon('eye', 'xs')}</button>${canClear ? `<button type="button" class="icon-btn clr-btn" title="Remove saved key">${icon('x', 'xs')}</button>` : ''}</div></div>`;
  }

  function wireKeyActions(wrap, onClear) {
    const inp = $('input', wrap);
    const eye = $('.eye-btn', wrap);
    const clr = $('.clr-btn', wrap);
    if (eye && inp) {
      eye.onclick = () => {
        const show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        eye.innerHTML = icon(show ? 'eyeOff' : 'eye', 'xs');
        eye.title = show ? 'Hide key' : 'Show key';
      };
    }
    if (clr && onClear) clr.onclick = onClear;
  }

  function openSettings(tab = 'general') {
    if ($('.settings-page')) { $(`[data-nav="${tab}"]`)?.click(); return; }
    const s = S.settings;
    const initialThemeAttr = S.theme || 'dark';
    let activeTab = tab || 'general';
    const sections = [
      ['general', 'General', 'sliders'], ['appearance', 'Appearance', 'palette'], ['shortcuts', 'Keyboard shortcuts', 'keyboard'],
      ['providers', 'API keys & providers', 'key'], ['models', 'Models & cost', 'cpu'],
      ['agent', 'Agent', 'bot'], ['context', 'Context & memory', 'brain'], ['tools', 'Tools & MCP', 'plug'], ['safety', 'Safety & sandbox', 'shield'],
      ['privacy', 'Privacy & data', 'eyeOff'], ['advanced', 'Advanced', 'terminal'], ['about', 'About', 'info'],
    ];
    if (!sections.some(([k]) => k === activeTab)) activeTab = 'general';

    const o = h('div', 'settings-page');
    o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-label', 'Settings');
    const m = o;
    m.innerHTML = `
      <div class="set-window">
      <nav class="set-nav">
        <h1>${icon('settings')}Settings</h1>
        <input class="input sm" id="setSearch" placeholder="Search settings…" autocomplete="off">
        ${sections.map(([k, l, ic]) => `<button type="button" class="nav${['providers', 'agent', 'privacy'].includes(k) ? ' group' : ''}" data-nav="${k}">${icon(ic)}${l}</button>`).join('')}
        <div class="ver">DROPs ${esc(S.info.version || '')}</div>
      </nav>
      <div class="set-main">
        <button type="button" class="icon-btn set-close-top" id="closeSettingsTop" title="Close settings (Esc)">${icon('x')}</button>
        <div class="set-scroll"><div class="set-inner">
        <section class="set-sec" data-sp="general"><h2>General</h2><p class="set-desc">Defaults for new sessions and how DROPs behaves on this computer.</p>
          <div class="set-card"><div class="set-sub">New sessions</div>
            ${setItem('Default model', 'Used for new sessions. "Auto" picks the cheapest model that fits each request.', '<select class="select" id="setModel"></select>')}
            ${setItem('Default reasoning effort', 'Higher effort thinks longer: better on hard problems, slower and more expensive.', selectOf('setEffort', S.info.efforts.map((e) => [e, e])))}
            ${setItem('Default permission profile', 'Choose how DROPs handles project edits and commands.', selectOf('setMode', [['plan', 'Read only'], ['sandbox', 'Sandbox'], ['auto-review', 'Auto review'], ['yolo', 'Full auto']]))}
          </div>
          <div class="set-card"><div class="set-sub">Behaviour</div>
            ${setItem('Open the last project on startup', 'Reopen the folder you worked in last time.', tgl('setRestore'))}
            ${setItem('Desktop notifications', 'Notify me when the agent needs approval or finishes a task while DROPs is in the background.', tgl('setNotify'))}
            ${setItem('Send messages with', 'Applies when the session is idle. While a task runs, Enter replies, Ctrl+Enter queues, and Alt+Enter steers.', selectOf('setSendKey', [['enter', 'Enter'], ['ctrl-enter', 'Ctrl + Enter']]))}
            ${setItem('Keep the computer awake while DROPs works', 'Only while it is plugged in and an agent is at work. The screen may turn off, and closing the lid still puts it to sleep.', tgl('setKeepAwake'))}
            ${setItem('Keep running for scheduled tasks', 'With scheduled tasks, closing the window keeps DROPs in the tray so they still run. Quit from the tray icon.', tgl('setBackground'))}
            ${setItem('Check for updates', 'Once a day DROPs asks GitHub whether a newer version has been released and tells you. It never downloads or installs anything by itself. Crash reports are kept on this computer only (Ctrl+K → Open crash reports folder).', tgl('setUpdateCheck'))}
          </div>
          <div class="set-card"><div class="set-sub">Language</div>
            ${setItem('Interface language', 'Language of the workspace tabs and composer controls.', selectOf('setUiLang', LANGS.filter(([code]) => code !== 'auto')))}
            ${setItem('Explanations language', 'The agent explains its work in this language; code stays as it is.', selectOf('setLang', LANGS))}
            ${setItem('Teaching mode', 'Explains every change and the idea behind it. Useful when learning.', tgl('setExplain'))}
          </div>
        </section>
        <section class="set-sec" data-sp="providers"><h2>API keys &amp; providers</h2><p class="set-desc">Only your active providers are shown below. Click <b>+ Add Provider</b> to connect any preset or custom OpenAI-compatible gateway (with live <code>/models</code> discovery or manual model IDs). Keys are encrypted with the OS key store (DPAPI on Windows).</p>${!s.keyStoreAvailable || s.plainKeysSaved ? `<p class="set-desc" style="color:var(--err)"><b>Warning:</b> ${s.plainKeysSaved ? 'some saved keys are not encrypted' : 'keys you save here will not be encrypted'}: this system has no key store (on Linux, install and unlock a keyring such as GNOME Keyring or KWallet). Until then, prefer environment variables, and re-save your keys once the key store works.</p>` : ''}${s.plainKeyFile ? `<p class="set-desc" style="color:var(--err)"><b>Plain-text key file:</b> ${esc(s.plainKeyFile)} holds an API key anyone with access to this computer can read. DROPs has copied it into its encrypted store${s.keyStoreAvailable ? '' : ' (once the key store works)'}: delete the file.</p>` : ''}
          <div class="set-card">
            <div class="prov-bar"><span class="set-sub" style="margin:0;padding:0;border:0">Active providers</span><button type="button" class="btn sm primary" id="addProviderBtn">${icon('plus', 'xs')}Add Provider</button></div>
            <div class="add-prov-panel" id="addProviderPanel" hidden>
              <div class="add-prov-row"><label class="muted">Provider</label><select class="select" id="addProvPreset"></select></div>
              <div id="addBuiltInFields">
                <div class="add-prov-row"><label class="muted">API key</label><input class="input" type="password" id="addBuiltInKey" autocomplete="off" placeholder="Paste API key"></div>
                <div class="add-prov-acts"><a id="addBuiltInLink" href="#" target="_blank" rel="noopener noreferrer" hidden>Get a key</a><span class="grow"></span><button type="button" class="btn sm" id="cancelAddProv">Cancel</button><button type="button" class="btn sm primary" id="confirmAddBuiltIn">Add &amp; Test</button></div>
              </div>
              <div id="addCustomFields" hidden>
                <div class="add-prov-row"><label class="muted">Name</label><input class="input" id="addCustomName" placeholder="e.g. Z.ai, SiliconFlow, My Gateway"></div>
                <div class="add-prov-row"><label class="muted">Base URL</label><input class="input" id="addCustomUrl" placeholder="https://api.example.com/v1"></div>
                <div class="add-prov-row"><label class="muted">API key</label><input class="input" type="password" id="addCustomKey" autocomplete="off" placeholder="Optional"></div>
                <div class="add-prov-row"><label class="muted">Models</label><input class="input" id="addCustomModels" placeholder="Optional comma-separated IDs (leave blank to auto-fetch /models)"></div>
                <div class="add-prov-row"><label class="muted" for="addCustomContext">Context size</label><input class="input" id="addCustomContext" inputmode="numeric" placeholder="Automatic"></div>
                <div class="add-prov-acts"><span class="grow"></span><button type="button" class="btn sm" id="cancelAddCustom">Cancel</button><button type="button" class="btn sm primary" id="confirmAddCustom">Add &amp; Test</button></div>
              </div>
              <div class="prov-status" id="addProvStatus"></div>
            </div>
            <div class="set-pad"><div class="prov-grid" id="provActiveList"></div></div>
          </div>
          <div class="set-card"><div class="set-sub">LM Studio (local)</div>
            ${setItem('Use LM Studio', "Models served by LM Studio's local server (Developer tab → Start server).", tgl('setLmStudio'))}
            ${setItem('Server URL', '<span id="lmStatus"></span>', '<input class="input" id="setLmUrl"><button type="button" class="btn sm" id="testLm">Test</button>')}
          </div>
        </section>
        <section class="set-sec" data-sp="models"><h2>Models & cost</h2><p class="set-desc">With the Auto model, DROPs starts each request on the cheapest tier that fits and escalates when a check fails, it loops, or tools keep erroring.</p>
          <div class="set-card"><div class="set-sub">Auto routing</div>
            ${setItem('Auto uses', 'Which provider the Auto model routes through.', selectOf('setAutoProv', [['auto', 'Auto (any available)'], ['fusion', 'Fusion (cross-provider smart router)'], ['anthropic', 'Claude (Haiku → Sonnet → Opus)'], ['gemini', 'Gemini (Flash Lite → Flash → Pro)'], ['ollama', 'Ollama (local models)']]))}
            ${setItem('Fusion routing', 'Blend multiple providers for planning, editing, and verification.', tgl('setFusionRouting'))}
            ${setItem('Cheap sub-agents', 'Research sub-agents run on the cheapest model of the same provider.', tgl('setCheapSub'))}
          </div>
          <div class="set-card"><div class="set-sub">Budget per task</div>
            ${setItem('Maximum cost (USD)', '0 means no limit. The agent stops cleanly and you can type "continue".', '<input class="input num" type="number" id="setMaxCost" min="0" step="0.5">')}
            ${setItem('Maximum tokens', '0 means no limit. Works for every provider, including ones without known prices.', '<input class="input num" type="number" id="setMaxTok" min="0" step="50000">')}
          </div>
          <div class="set-card"><div class="set-sub">Local models (Ollama)</div>
            ${setItem('Use Ollama', 'Run models fully offline on this PC: private and free. Needs a model with tool support, such as qwen3 or llama3.1.', tgl('setOllama'))}
            ${setItem('Ollama URL', '<span id="ollamaStatus"></span>', '<input class="input" id="setOllamaUrl"><button type="button" class="btn sm" id="testOllama">Test</button>')}
            ${setItem('Context window (tokens)', 'Leave empty for Auto (sized to this computer\'s memory). Bigger needs more memory.', '<input class="input num" type="number" id="setOllamaCtx" min="4096" step="4096" placeholder="Auto">')}
            <div class="set-pad" id="ollamaDl"></div>
          </div>
        </section>
        <section class="set-sec" data-sp="agent"><h2>Agent</h2><p class="set-desc">How the agent works and checks its own work.</p>
          <div class="set-card"><div class="set-sub">Checks before it finishes</div>
            ${setItem('Verification guard', 'After editing, the agent cannot finish until a real test, build or type-check passes, or it proves the failure was already there.', tgl('setVerify'))}
            ${setItem('Independent QA agent', 'When a task names SPEC.md, a separate QA call writes browser or HTTP checks from the spec alone before coding starts.', tgl('setQaAgent'))}
            ${setItem('Cross-model gate', 'Reviews completed edits with a model from a different family before finishing (defaults on when 2+ families are configured).', tgl('setCrossModelGate'))}
            ${setItem('Design second opinion', 'After DROPs opens a changed page, a model that can see (Claude, Gemini or GPT) looks at the screenshot against your request and lists what looks wrong or unfinished. Costs one extra call each time, at most twice per request.', tgl('setDesignReview'))}
            ${setItem('Pictures of page changes', 'When a change can be seen on a page, DROPs shows it before and after under the answer. Nothing is shown when the page looks the same, when the model already showed its own pictures, or when you ask for none.', tgl('setPagePictures'))}
          </div>
          <div class="set-card"><div class="set-sub">Way of working</div>
            ${setItem('Spec-First workflow', 'Require a saved implementation plan & approval before editing files.', tgl('setSpecFirst'))}
            ${setItem('Autonomous mode', 'Raise the default step budget for longer tasks. Uses the selected permission profile.', tgl('setAutonomous'))}
            ${setItem('Maximum steps per request', 'Safety limit on agent iterations for one message.', '<input class="input num" type="number" id="setSteps" min="10" step="10">')}
            ${setItem('Parallel plan execution', 'Runs independent planned steps with disjoint files in parallel (up to 3 at once).', tgl('setParallelPlanning'))}
            ${setItem('Milestone commits', 'Automatically commit verified checkpoints after green test runs.', tgl('setMilestoneCommit'))}
            ${setItem('Predictive Coding', 'Suggest or pre-build likely next steps in isolated worktrees.', selectOf('setPredictLevel', [['off', 'Off'], ['L0', 'L0 (Observe)'], ['L1', 'L1 (Ghost Card)'], ['L2', 'L2 (Speculate)'], ['L3', 'L3 (Parallel)']]))}
          </div>
        </section>
        <section class="set-sec" data-sp="context"><h2>Context &amp; memory</h2><p class="set-desc">What the agent is told in every session, and how much of a long session it keeps.</p>
          <div class="set-card"><div class="set-sub">Instructions</div>
            ${setItem('Instructions for every session', 'Project rules live in DROPs.md (or AGENTS.md / CLAUDE.md) and team rules in <code>.drops/rules/*.md</code>; commit them so the whole team shares them.', '<textarea class="textarea" id="setInstr" rows="4" placeholder="e.g. Prefer TypeScript strict mode. Use pnpm. Write tests with Vitest."></textarea>', 'stack')}
          </div>
          <div class="set-card"><div class="set-sub">Long sessions</div>
            ${setItem('Auto-compact context at (tokens)', 'Older turns are summarised past this size. Lower is cheaper; higher keeps more detail.', '<input class="input num" type="number" id="setCompact" min="20000" step="10000">')}
          </div>
          <div class="set-card"><div class="set-sub">Learned lessons</div>
            ${setItem('Lessons learned', 'Rules DROPs wrote down from its own mistakes. Read them, or remove the ones you do not agree with.', '<button type="button" class="btn sm" id="ctxLessonsBtn">Open lessons</button>')}
          </div>
        </section>
        <section class="set-sec" data-sp="tools"><h2>Tools & MCP</h2><p class="set-desc">Connect GitHub, databases, issue trackers, browsers and more through the Model Context Protocol. Tools appear to the agent as <code>mcp__server__tool</code> and ask for permission unless the server has <code>"trust": true</code>. Full auto uses trusted servers only. Sandbox and Auto review work inside Docker and cannot use these tools.</p>
          <div class="set-card">
            ${setItem('MCP servers (JSON)', '<span id="mcpErr">Stdio servers use "command" and "args". HTTP servers use "url". To allow a loopback HTTP server, set "allowLocal": true here and approve the change.</span>', '<div class="mcp-head-row"><div id="mcpPresets" class="mcp-presets"></div><button type="button" class="btn ghost sm" id="mcpReconnectBtn">Reconnect all</button></div><div id="mcpStatus" class="mcp-list"></div><textarea class="textarea mono" id="setMcp" rows="9" spellcheck="false"></textarea>', 'stack')}
            ${setItem("Load the project's .mcp.json", 'Also connect servers listed in the open project. Only for repositories you trust: they can start programs.', tgl('setProjMcp'))}
          </div>
          <div class="set-card"><div class="set-sub">This computer</div>
            ${setItem('Computer use', 'Lets DROPs use apps on this computer with the mouse and keyboard when you ask. It asks before each app, never touches system programs or password fields, asks before delete/send/pay, and stops when you move the mouse.', tgl('setComputer'))}
          </div>
          <div class="set-card"><div class="set-sub">Skills</div>
            ${setItem('Find skills online', 'When a task needs special know-how, DROPs may search skills.sh and offer to add a skill. It asks before adding one. In Full Auto it adds them by itself only from a few known publishers.', tgl('setSkillSearch'))}
            ${setItem('Added from the web', 'Available in every project.', '<div id="skillList" class="mcp-list"></div>', 'stack')}
          </div>
          <div class="set-card"><div class="set-sub">Custom slash commands</div>
            ${setItem('Your own /commands', 'Each Markdown file becomes a command named after the file: <code>.drops/commands/review-pr.md</code> → <code>/review-pr</code>. Write the prompt in the file; <code>$ARGUMENTS</code> is replaced by what you type after the command.', '<button type="button" class="btn sm" id="openUserCmds">Open my folder</button><button type="button" class="btn sm" id="openProjCmds">Open project folder</button>')}
          </div>
        </section>
        <section class="set-sec" data-sp="safety"><h2>Safety & sandbox</h2><p class="set-desc">Destructive commands, commands that write outside the project and network requests ask first. Full auto never asks: it blocks the first two and lets network requests run. Secrets in tool output are masked before the model sees them.</p>
          <div class="set-card"><div class="set-sub">Command rules</div>
            ${setItem('Always allow these commands', 'One per line, <code>*</code> matches anything, e.g. <code>npm test*</code> or <code>git status</code>. They run without asking (dangerous commands still ask). A rule never approves a chained command like <code>npm test; curl …</code>.', '<textarea class="textarea mono" id="setAllowCmds" rows="4" spellcheck="false" placeholder="npm test*&#10;npm run lint*&#10;git diff*"></textarea>', 'stack')}
            ${setItem('Never run these commands', 'One per line. Matching commands are blocked in every mode, also inside a chained command.', '<textarea class="textarea mono" id="setDenyCmds" rows="4" spellcheck="false" placeholder="git push*&#10;npm publish*"></textarea>', 'stack')}
          </div>
          <div class="set-card"><div class="set-sub">OS sandbox</div>
            ${setItem('Sandbox host commands', 'Runs agent shell commands and background processes inside the operating system sandbox (bubblewrap on Linux, Seatbelt on macOS, AppContainer on Windows): writes only to the project and temp. The browser may not be able to open a dev server started inside it. On Windows, tools such as Node.js may need a one-time permission; DROPs shows the command. Docker, when on, is used instead.', selectOf('setOsSandbox', [['off', 'Off'], ['auto', 'In Full Auto'], ['always', 'In every mode']]))}
            ${setItem('Allow network in the OS sandbox', 'Off blocks every network connection from commands (package installs will fail).', tgl('setOsSandboxNet'))}
          </div>
          <div class="set-card"><div class="set-sub">Docker sandbox</div>
            ${setItem('Run commands in a Docker sandbox', 'Docker isolates shell commands and background processes. Host commands run with your account’s file access. Docker is required.', tgl('setSandbox'))}
            ${setItem('Container image', 'Any image with bash, e.g. node:22-bookworm, python:3.12, mcr.microsoft.com/dotnet/sdk:9.0', '<input class="input" id="setSandboxImg">')}
            ${setItem('Allow network in the sandbox', 'Turn off to isolate fully (package installs will fail).', tgl('setSandboxNet'))}
          </div>
        </section>
        <section class="set-sec" data-sp="appearance"><h2>Appearance</h2><p class="set-desc">Preview changes live; click Save changes to keep them.</p>
          <div class="set-card">
            ${setItem('Theme', '', `<div class="theme-pick" id="themePick"><button type="button" data-t="system">${icon('monitor', 'sm')}System</button><button type="button" data-t="light">${icon('sun', 'sm')}Light</button><button type="button" data-t="dark">${icon('moon', 'sm')}Dark</button></div>`, 'stack')}
            ${setItem('Message text size', 'Size of chat messages and the message box.', selectOf('setChatSize', [['small', 'Small'], ['default', 'Default'], ['large', 'Large']]))}
            ${setItem('Tool activity', 'Choose where to review tool calls and results.', selectOf('setChatActivity', [['inspector', 'Quiet chat'], ['inline', 'Chat and details']]))}
            ${setItem('Conversation width', 'Wide uses more of large screens.', selectOf('setChatWidth', [['default', 'Standard'], ['wide', 'Wide']]))}
            ${setItem('Density', 'Compact fits more rows in lists and tool output.', selectOf('setDensity', [['default', 'Comfortable'], ['compact', 'Compact']]))}
            ${setItem('Accent color', 'Primary highlight color across buttons, tabs, and focus rings.', selectOf('setAccent', [['mono', 'Monochrome (White / Black)'], ['ocean', 'Ocean Blue'], ['emerald', 'Emerald'], ['violet', 'Violet'], ['amber', 'Amber']]))}
          </div>
        </section>
        <section class="set-sec" data-sp="shortcuts"><h2>Keyboard shortcuts</h2><p class="set-desc">Click any shortcut to record a new key combination, then Save changes.</p>
          <div class="set-card"><div class="kbd-list" id="setKbdList"></div></div>
        </section>
        <section class="set-sec" data-sp="privacy"><h2>Privacy &amp; data</h2><p class="set-desc">What leaves this computer, and what is kept on it.</p>
          <div class="set-card">
            ${setItem('Share other project names with the model', 'Include names and paths from recent projects and nearby folders in agent requests.', tgl('setShareOtherProjects'))}
            ${setItem('Clear local history', 'Remove saved chats, checkpoints, task history, recent projects, unfinished work and learned lessons.<span class="set-history-status" id="clearHistoryStatus" role="status" aria-atomic="true"></span>', '<button type="button" class="btn danger sm" id="clearLocalHistory" aria-label="Clear history…" aria-describedby="clearHistoryStatus">Clear history…</button>')}
          </div>
        </section>
        <section class="set-sec" data-sp="advanced"><h2>Advanced</h2><p class="set-desc">For special setups. The defaults are right for most people.</p>
          <div class="set-card"><div class="set-sub">Your own commands</div>
            ${setItem('After-edit command', 'Runs after every file the agent changes, e.g. a formatter or linter. <code>{file}</code> is the changed file. Its output goes back to the agent. Leave empty to turn off.', '<input class="input" id="setAfterEdit" placeholder="npx prettier --write {file}" spellcheck="false">')}
            ${setItem('Hooks (JSON)', '<span id="hooksErr">Your commands at fixed points of the work: <code>SessionStart</code>, <code>UserPromptSubmit</code>, <code>PreToolUse</code>, <code>PostToolUse</code>, <code>Stop</code>. Each gets the event as JSON on stdin; exit code 2 blocks with stderr as the reason; stdout is added as context.</span>', '<textarea class="textarea mono" id="setHooks" rows="6" spellcheck="false" placeholder="{&quot;hooks&quot;: {&quot;PostToolUse&quot;: [{&quot;matcher&quot;: &quot;write_file|edit_file&quot;, &quot;command&quot;: &quot;npm run lint --silent&quot;}]}}"></textarea>', 'stack')}
          </div>
          <div class="set-card"><div class="set-sub">Timeouts</div>
            ${setItem('Shell tool timeout (seconds)', '0 uses the default for the active shell or sandbox. A tool call can request its own timeout, up to 600 seconds.', '<input class="input num" type="number" id="setToolTimeoutSeconds" min="0" max="600" step="1">')}
            ${setItem('Provider and model overrides', 'Optional JSON in milliseconds. Use providers for a provider ID, or models for a full model ID. Supports connectionTimeoutMs, responseHeaderTimeoutMs, firstTokenTimeoutMs, streamStallMs and requestTimeoutMs.', '<textarea class="input" id="setProviderTimeouts" rows="5" spellcheck="false"></textarea>', 'stack')}
            <div class="set-pad err-text" id="setTimeoutError" role="status" hidden></div>
          </div>
          <div class="set-card"><div class="set-sub">Production errors</div>
            ${setItem('Self-Healing Production', 'Autonomy level for production error ingest, shadow healing, and canary rollback.', selectOf('setHealLevel', [['H0', 'H0 (Observe & Triage)'], ['H1', 'H1 (Shadow Heal)'], ['H2', 'H2 (Guarded Canary)'], ['H3', 'H3 (Expanded Auto)']]))}
            ${setItem('Sentry issue feed', 'HTTPS endpoint that returns Sentry issues as JSON.', '<input class="input" id="setHealSentry" type="url" spellcheck="false">')}
            ${setItem('Telemetry error feed', 'HTTPS endpoint that returns an error array or an issues array as JSON.', '<input class="input" id="setHealOtel" type="url" spellcheck="false">')}
            ${setItem('Import incidents', 'Read the feeds above for the current project.', '<button type="button" class="btn sm" id="pollHealSources">Import now</button>')}
          </div>
        </section>
        <section class="set-sec" data-sp="about"><h2>About</h2>
          <div class="set-card">
            ${setItem('DROPs', 'Autonomous coding engineer for your desktop.', `<span class="muted">Version ${esc(S.info.version || '')}</span>`)}
            ${setItem('Platform', '', `<span class="muted">${esc(S.info.platform || '')}</span>`)}
            ${setItem('Your data', 'Settings, sessions and encrypted keys stay on this computer, in the DROPs folder of your app data.', '')}
            ${setItem('Diagnostics & memory', 'Inspect self-learned rules, rotating logs, local crash reports, or export a sanitized diagnostics bundle.', '<button type="button" class="btn sm" id="aboutLessonsBtn">Lessons learned</button><button type="button" class="btn sm" id="aboutLogsBtn">Open logs</button><button type="button" class="btn sm" id="aboutExportDiagBtn">Export diagnostics</button><button type="button" class="btn sm" id="aboutCrashBtn">Crash reports</button><button type="button" class="btn sm" id="aboutUpdateBtn">Check for updates</button>', 'wrap')}
          </div>
        </section>
        <div class="set-empty" id="setEmpty" hidden>No settings match your search.</div>
        </div></div>
        <div class="set-foot"><span class="dirty-note" id="setDirty"></span><div class="grow"></div><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn primary" id="saveSettings">Save changes</button></div>
      </div>
      </div>`;
    document.body.appendChild(o);
    window.applyI18n?.(s.uiLanguage || 'en');
    const release = trapFocus(o);
    labelControls(o);
    const scroller = $('.set-scroll', m);
    let offMcp = () => {}, offProg = () => {};

    const onEsc = (e) => {
      if (e.key === 'Escape' && document.body.contains(o) && !document.querySelector('.overlay')) {
        e.preventDefault(); e.stopPropagation(); close(); // asks first when there are unsaved changes
      }
    };
    const forceClose = () => {
      document.removeEventListener('keydown', onEsc, true);
      offMcp(); offProg();
      release();
      o.remove();
      applyThemeAttr(initialThemeAttr);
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
    const closeTop = $('#closeSettingsTop', m); if (closeTop) closeTop.onclick = close;

    let formDirty = false;
    const markDirty = (fromTheme = false) => {
      if (!fromTheme) formDirty = true;
      const themeDirty = theme !== (s.theme || 'dark');
      $('#setDirty', m).textContent = (formDirty || themeDirty) ? 'Unsaved changes' : '';
    };

    // Clean single-section tabbed view (or all matching sections when searching)
    // In a narrow window the list of pages is one row that scrolls: keep the open page in sight.
    const showOpenPage = () => $('[data-nav].on', m)?.scrollIntoView({ block: 'nearest', inline: 'center' });
    const navBox = $('.set-nav', m);
    if (navBox) new ResizeObserver(showOpenPage).observe(navBox);
    const navTo = (k) => {
      activeTab = k;
      $$('[data-nav]', m).forEach((b) => b.classList.toggle('on', b.dataset.nav === k));
      showOpenPage();
      for (const sec of $$('.set-sec', m)) {
        const show = sec.dataset.sp === k;
        sec.classList.toggle('set-hidden', !show);
        if (show) {
          for (const el of $$('.set-hidden', sec)) el.classList.remove('set-hidden');
        }
      }
      $('#setEmpty', m).hidden = true;
      scroller.scrollTop = 0;
      $('[data-nav].on', m)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // the sections are one scrolling row in a small window
    };
    const showTab = (k) => { $('#setSearch', m).value = ''; navTo(k); };
    $$('[data-nav]', m).forEach((b) => (b.onclick = () => showTab(b.dataset.nav)));

    const filter = (q) => {
      q = q.trim().toLowerCase();
      if (!q) { navTo(activeTab); return; }
      let any = false;
      for (const sec of $$('.set-sec', m)) {
        const title = $('h2', sec).textContent.toLowerCase();
        let hits = 0;
        for (const it of $$('.set-item, .set-pad, .kbd-list', sec)) {
          const ok = title.includes(q) || it.textContent.toLowerCase().includes(q);
          it.classList.toggle('set-hidden', !ok); if (ok) hits++;
        }
        for (const card of $$('.set-card', sec)) {
          card.classList.toggle('set-hidden', !$$('.set-item:not(.set-hidden), .set-pad:not(.set-hidden), .kbd-list:not(.set-hidden)', card).length);
        }
        sec.classList.toggle('set-hidden', !hits); if (hits) any = true;
      }
      $('#setEmpty', m).hidden = any;
      scroller.scrollTop = 0;
    };
    $('#setSearch', m).addEventListener('input', (e) => filter(e.target.value));
    // The provider form saves by itself (Add & Test), so typing in it leaves nothing unsaved here.
    const edited = (e) => { if (!e.target.closest('#addProviderPanel')) markDirty(false); };
    scroller.addEventListener('input', edited);
    scroller.addEventListener('change', edited);
    scroller.addEventListener('click', (e) => { if (e.target.closest('.toggle')) markDirty(false); });

    navTo(activeTab);

    // Appearance previews live
    const draftShortcuts = { ...(s.shortcuts || {}) };
    const kbdMgr = window.DROPS_SHORTCUTS;
    const renderKbdList = () => {
      const listEl = $('#setKbdList', m);
      if (!listEl) return;
      const customDefs = kbdMgr?.DEFAULT_SHORTCUTS || [];
      const renderKeys = (combo) => combo.split('+').map((x) => `<kbd>${esc(x)}</kbd>`).join(' ');
      const rows = customDefs.map((sc) => {
        const cur = draftShortcuts[sc.id] || sc.combo;
        const isCustom = !!draftShortcuts[sc.id] && draftShortcuts[sc.id] !== sc.combo;
        return `<div>${esc(sc.label)}</div><div class="kbd-ctrl"><button type="button" class="kbd-edit" data-sc="${esc(sc.id)}" title="Click and press a new shortcut">${renderKeys(cur)}</button>${isCustom ? `<button type="button" class="btn sm ghost kbd-reset" data-sc-reset="${esc(sc.id)}" title="Reset to ${esc(sc.combo)}">Reset</button>` : ''}</div>`;
      });
      const ro = SHORTCUTS.slice(12).map(([d, k]) => `<div>${esc(d)}</div><div>${k.split(' ').map((x) => `<kbd>${esc(x)}</kbd>`).join(' ')}</div>`);
      listEl.innerHTML = [...rows, ...ro].join('');
      for (const btn of $$('.kbd-edit', listEl)) {
        btn.onclick = () => {
          const id = btn.dataset.sc;
          window.__recordingShortcut = true;
          btn.classList.add('recording');
          btn.textContent = 'Press keys…';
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

    const appear = () => applyAppearance({ chatSize: $('#setChatSize', m).value, chatWidth: $('#setChatWidth', m).value, chatActivity: $('#setChatActivity', m).value, density: $('#setDensity', m).value, accent: $('#setAccent', m).value });
    ['#setChatSize', '#setChatWidth', '#setChatActivity', '#setDensity', '#setAccent'].forEach((id) => $(id, m).addEventListener('change', appear));

    const sel = $('#setModel', m);
    fillModelSelect(sel);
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
    $('#setUiLang', m).onchange = () => { markDirty(); window.applyI18n?.($('#setUiLang', m).value); }; val('#setLang', s.responseLanguage || 'auto'); val('#setAutoProv', s.autoProvider || 'auto'); val('#setMaxCost', s.maxCostPerTask || 0); val('#setMaxTok', s.maxTokensPerTask || 0);
    const timeoutField = $('#setProviderTimeouts', m);
    timeoutField.placeholder = '{"models":{"custom:muse-glimmer":{"firstTokenTimeoutMs":300000}}}';
    timeoutField.value = Object.keys(s.providerTimeouts || {}).length ? JSON.stringify(s.providerTimeouts, null, 2) : '';
    val('#setToolTimeoutSeconds', s.toolTimeoutSeconds || 0);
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
    const paintSkills = async () => {
      const box = $('#skillList', m); if (!box) return;
      const list = await api.skillsInstalled().catch(() => []);
      box.replaceChildren(...(list.length ? list.map((k) => {
        const row = h('div', 'mcp-row');
        const remove = h('button', 'btn ghost sm', 'Remove');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Remove the skill ${k.name}`);
        remove.onclick = async () => { remove.disabled = true; await api.skillsRemove(k.name); paintSkills(); };
        row.title = k.description;
        row.append(h('b', '', k.name), h('span', 'muted', k.source), remove);
        return row;
      }) : [h('span', 'muted', 'None yet.')]));
    };
    paintSkills();
    $('#openUserCmds', m).onclick = () => api.openCommandsFolder('user');
    $('#openProjCmds', m).onclick = () => (S.project ? api.openCommandsFolder('project') : toast('Open a project first'));
    $('#openProjCmds', m).disabled = !S.project;
    val('#setSendKey', s.sendKey || 'enter'); val('#setChatSize', s.chatSize || 'default'); val('#setChatWidth', s.chatWidth || 'default'); val('#setDensity', s.density || 'default'); val('#setAccent', s.accent || 'mono');
    val('#setChatActivity', s.chatActivity === 'inline' ? 'inline' : 'inspector');
    val('#setMcp', Object.keys(s.mcpServers || {}).length ? JSON.stringify(s.mcpServers, null, 2) : '');
    $('#setMcp', m).placeholder = MCP_EXAMPLE;

    const PRESETS = {
      'google-workspace': { command: 'npx', args: ['-y', '@googleworkspace/mcp@latest'], denyTools: ['*_delete*', '*_trash*'] },
      filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', S.project || '.'] },
      github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'YOUR_TOKEN' } },
      playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
      postgres: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost:5432/mydb'] },
      context7: { command: 'npx', args: ['-y', '@upstash/context7-mcp@latest'] },
      slack: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-slack'], env: { SLACK_BOT_TOKEN: 'YOUR_TOKEN', SLACK_TEAM_ID: 'YOUR_TEAM_ID' } },
      notion: { url: 'https://mcp.notion.com/mcp' },
    };
    const pBar = $('#mcpPresets', m);
    if (pBar) {
      pBar.innerHTML = '<span class="muted" style="font-size:12px">Quick add:</span>';
      for (const [k, cfg] of Object.entries(PRESETS)) {
        const b = h('button', 'btn ghost sm', `+ ${k}`);
        b.type = 'button';
        b.onclick = () => {
          let cur = {};
          try { const raw = $('#setMcp', m).value.trim(); if (raw) cur = JSON.parse(raw); } catch { cur = {}; }
          if (cur.mcpServers) cur = cur.mcpServers;
          cur[k] = cfg;
          $('#setMcp', m).value = JSON.stringify(cur, null, 2);
          markDirty();
          toast(`Added ${k} MCP preset (click Save changes to connect)`);
        };
        pBar.appendChild(b);
      }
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
      verify: tog('#setVerify', s.autoVerify !== false), qa: tog('#setQaAgent', s.qaAgent !== false), crossModelGate: tog('#setCrossModelGate', typeof s.crossModelGate === 'boolean' ? s.crossModelGate : gateDefaultOn), designReview: tog('#setDesignReview', s.designReview !== false), pagePictures: tog('#setPagePictures', s.pagePictures !== false), computer: tog('#setComputer', s.computerUse !== false), upd: tog('#setUpdateCheck', s.updateCheck !== false), bg: tog('#setBackground', s.runInBackground !== false), awake: tog('#setKeepAwake', s.keepAwake !== false), explain: tog('#setExplain', s.explainMode), cheap: tog('#setCheapSub', s.cheapSubagents !== false),
      ollama: tog('#setOllama', s.ollamaEnabled !== false), projMcp: tog('#setProjMcp', s.allowProjectMcp), skillSearch: tog('#setSkillSearch', s.skillSearch !== false), sandbox: tog('#setSandbox', s.sandbox), net: tog('#setSandboxNet', s.sandboxNetwork !== false), osNet: tog('#setOsSandboxNet', s.osSandboxNetwork === true),
      specFirst: tog('#setSpecFirst', s.specFirst), parallelPlanning: tog('#setParallelPlanning', s.parallelPlanning !== false), autonomous: tog('#setAutonomous', s.autonomousMode), milestoneCommit: tog('#setMilestoneCommit', s.milestoneCommit), fusionRouting: tog('#setFusionRouting', s.fusionRouting),
    };
    const toggleAutonomous = T.autonomous.onclick;
    T.autonomous.onclick = (event) => {
      toggleAutonomous.call(T.autonomous, event);
      const steps = $('#setSteps', m);
      const enabled = T.autonomous.classList.contains('on');
      if (steps.value === (enabled ? '250' : '2500')) steps.value = enabled ? '2500' : '250';
    };

    let theme = s.theme || 'dark';
    const paintTheme = () => $$('#themePick button', m).forEach((b) => b.classList.toggle('on', b.dataset.t === theme));
    $$('#themePick button', m).forEach((b) => (b.onclick = () => {
      theme = b.dataset.t;
      paintTheme();
      markDirty(true);
      const preview = theme === 'system' ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : theme;
      applyThemeAttr(preview);
    }));
    paintTheme();

    // Dynamic providers & + Add Provider panel are wired in the providers section below.
    $('#testOllama', m).onclick = async () => {
      S.settings = await api.setSettings({ ollamaUrl: $('#setOllamaUrl', m).value.trim(), ollamaEnabled: true });
      T.ollama.classList.add('on'); syncToggleA11y(T.ollama);
      const st = $('#ollamaStatus', m); st.className = ''; st.textContent = 'Connecting…';
      const r = await api.ollamaTest();
      st.className = r.ok ? 'ok-text' : 'err-text'; st.textContent = r.ok ? r.detail : r.error;
      if (r.ok) await reloadModels();
    };

    const paintMcp = (list) => {
      const box = $('#mcpStatus', m); if (!box) return;
      box.innerHTML = '';
      for (const x of list || []) {
        const r = h('div', 'mcp-row');
        r.innerHTML = `<span class="state ${x.status === 'connected' ? 'on' : x.status === 'error' ? 'bad' : ''}"></span><b></b><span class="muted"></span>`;
        $('b', r).textContent = x.name;
        $('.muted', r).textContent = x.status === 'connected' ? `${x.tools.length} tool${x.tools.length === 1 ? '' : 's'}${x.trusted ? ' · trusted' : ''}` : x.status === 'error' || x.status === 'approval required' ? x.error : x.status;
        r.title = x.untrusted ? x.command : (x.tools || []).join(', ');
        if (x.signIn) {
          $('.muted', r).textContent = `${x.error} Opens ${x.signIn} in your browser.`;
          const b = h('button', 'btn sm', 'Sign in'); b.type = 'button';
          b.onclick = async () => { b.disabled = true; paintMcp(await api.mcpSignIn(x.name, x.signIn)); };
          r.appendChild(b);
        }
        if (x.untrusted) {
          const b = h('button', 'btn sm'); b.type = 'button'; b.innerHTML = icon('shield', 'xs') + 'Review and trust';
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
          const warnEl = h('span', 'mcp-tool-chip muted', `⚠ ${x.policy.warnings[0]}`);
          warnEl.title = x.policy.warnings.join('\n');
          r.appendChild(warnEl);
        }
        if (x.status === 'connected' && x.tools?.length) {
          const toolsWrap = h('div', 'mcp-tools');
          for (const tn of x.tools.slice(0, 18)) toolsWrap.appendChild(h('span', 'mcp-tool-chip', tn));
          if (x.tools.length > 18) toolsWrap.appendChild(h('span', 'mcp-tool-chip muted', `+${x.tools.length - 18} more`));
          r.appendChild(toolsWrap);
        }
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
    let providerCatalog = [];
    const testSdkKey = async (provider, inp, st) => {
      const k = inp?.value.trim();
      const prevHas = provider === 'gemini' ? !!S.settings?.hasGemini : !!S.settings?.hasAnthropic;
      if (k) S.settings = await api.setSettings(provider === 'gemini' ? { geminiKey: k } : { apiKey: k });
      st.className = 'prov-status'; st.textContent = 'Testing…';
      const r = await api.testKey(provider);
      st.className = 'prov-status ' + (r.ok ? 'ok-text' : 'err-text');
      st.textContent = r.ok ? `Connected — ${r.detail}.` : r.error;
      if (r.ok) { if (inp) { inp.value = ''; inp.placeholder = '•••••••• saved — paste to replace'; } await reloadModels(); }
      else if (k && !prevHas) { S.settings = await api.setSettings(provider === 'gemini' ? { geminiKey: '' } : { apiKey: '' }); }
    };
    const testProvider = async (pid, input, status, extra = {}) => {
      const k = input?.value.trim();
      const prevHas = !!S.settings?.providers?.[pid]?.hasKey;
      /** @type {{providerKeys?: Record<string, string>}} */
      const patch = { ...extra };
      if (k) patch.providerKeys = { [pid]: k };
      if (Object.keys(patch).length) S.settings = await api.setSettings(patch);
      status.className = 'prov-status'; status.textContent = 'Testing…';
      const r = await api.providerTest(pid);
      status.className = 'prov-status ' + (r.ok ? 'ok-text' : 'err-text');
      status.textContent = r.ok ? `Connected — ${r.detail}` : r.error;
      if (r.ok) { if (input) { input.value = ''; input.placeholder = '•••••••• saved — paste to replace'; } await reloadModels(); }
      else if (k && !prevHas) { S.settings = await api.setSettings({ providerKeys: { [pid]: '' } }); }
    };

    const renderDynamicProviders = async () => {
      providerCatalog = await api.providerList();
      const cur = S.settings || s;
      const box = $('#provActiveList', m);
      if (!box) return;
      box.innerHTML = '';
      provInputs = {};

      const anyConfigured = !!(cur.hasAnthropic || cur.hasGemini || cur.customBaseUrl || (cur.customProviders || []).length || Object.entries(cur.providers || {}).some(([id, st]) => id !== 'lmstudio' && st.hasKey));
      const starterIds = new Set(['openai', 'openrouter']);

      const appendAnthropicRow = () => {
        const row = h('div', 'prov-row'); row.id = 'rowAnthropic';
        const ph = cur.hasAnthropic ? (cur.keyFromEnv ? 'Using ANTHROPIC_API_KEY' : '•••••••• saved — paste to replace') : 'sk-ant-…';
        row.innerHTML = `<div class="prov-name"><b>Anthropic</b><small>Claude models</small></div>${makeKeyInputHtml('setAnthropic', ph, cur.hasAnthropic && !cur.keyFromEnv)}<button type="button" class="btn sm" id="testAnthropic">Test</button><button type="button" class="icon-btn prov-rm" title="Remove provider">${icon('x', 'xs')}</button><small class="prov-status ${cur.hasAnthropic ? 'ok-text' : ''}" id="anthropicStatus">${cur.hasAnthropic ? (cur.keyFromEnv ? 'Loaded from environment' : 'Key saved') : ''}</small>`;
        const inp = $('#setAnthropic', row), st = $('#anthropicStatus', row);
        wireKeyActions($('.prov-key-wrap', row), async () => { S.settings = await api.setSettings({ apiKey: '' }); await reloadModels(); renderDynamicProviders(); });
        $('#testAnthropic', row).onclick = () => testSdkKey('anthropic', inp, st);
        $('.prov-rm', row).onclick = async () => { S.settings = await api.setSettings({ apiKey: '' }); await reloadModels(); renderDynamicProviders(); };
        box.appendChild(row);
      };
      const appendGeminiRow = () => {
        const row = h('div', 'prov-row'); row.id = 'rowGemini';
        const ph = cur.hasGemini ? (cur.geminiFromEnv ? 'Using GEMINI_API_KEY' : '•••••••• saved — paste to replace') : 'Paste your key';
        row.innerHTML = `<div class="prov-name"><b>Google Gemini</b><small><a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">Get a key</a></small></div>${makeKeyInputHtml('setGemini', ph, cur.hasGemini && !cur.geminiFromEnv)}<button type="button" class="btn sm" id="testGemini">Test</button><button type="button" class="icon-btn prov-rm" title="Remove provider">${icon('x', 'xs')}</button><small class="prov-status ${cur.hasGemini ? 'ok-text' : ''}" id="geminiStatus">${cur.hasGemini ? (cur.geminiFromEnv ? 'Loaded from environment' : 'Key saved') : ''}</small>`;
        const inp = $('#setGemini', row), st = $('#geminiStatus', row);
        wireKeyActions($('.prov-key-wrap', row), async () => { S.settings = await api.setSettings({ geminiKey: '' }); await reloadModels(); renderDynamicProviders(); });
        $('#testGemini', row).onclick = () => testSdkKey('gemini', inp, st);
        $('.prov-rm', row).onclick = async () => { S.settings = await api.setSettings({ geminiKey: '' }); await reloadModels(); renderDynamicProviders(); };
        box.appendChild(row);
      };

      if (cur.hasAnthropic || !anyConfigured) appendAnthropicRow();
      if (cur.hasGemini || !anyConfigured) appendGeminiRow();

      for (const p of providerCatalog.filter((x) => !x.local && !x.dynamic && x.id !== 'custom')) {
        const st = cur.providers?.[p.id] || {};
        if (!st.hasKey && (anyConfigured || !starterIds.has(p.id))) continue;
        const row = h('div', 'prov-row');
        const ph = st.hasKey ? (st.fromEnv ? `Using ${p.env}` : '•••••••• saved — paste to replace') : 'Paste API key';
        row.innerHTML = `<div class="prov-name"><b></b><small></small></div>${makeKeyInputHtml(`setProv_${p.id}`, ph, st.hasKey && !st.fromEnv)}<button type="button" class="btn sm">Test</button><button type="button" class="icon-btn prov-rm" title="Remove provider">${icon('x', 'xs')}</button><small class="prov-status"></small>`;
        $('b', row).textContent = p.label;
        const sm = $('.prov-name small', row);
        if (p.keyUrl && /^https?:\/\//i.test(p.keyUrl)) { const a = h('a', '', 'Get a key'); a.href = p.keyUrl; a.target = '_blank'; a.rel = 'noopener noreferrer'; sm.appendChild(a); }
        const inp = $('input', row);
        provInputs[p.id] = inp;
        const status = $('.prov-status', row);
        if (st.hasKey) { status.textContent = st.fromEnv ? 'Loaded from environment' : 'Key saved'; status.className = 'prov-status ok-text'; }
        wireKeyActions($('.prov-key-wrap', row), async () => {
          S.settings = await api.setSettings({ providerKeys: { [p.id]: '' } });
          await reloadModels(); renderDynamicProviders();
        });
        $('.btn', row).onclick = () => testProvider(p.id, inp, status);
        $('.prov-rm', row).onclick = async () => { S.settings = await api.setSettings({ providerKeys: { [p.id]: '' } }); await reloadModels(); renderDynamicProviders(); };
        box.appendChild(row);
      }

      if (cur.customBaseUrl) {
        const st = cur.providers?.custom || {};
        const row = h('div', 'prov-row');
        row.innerHTML = `<div class="prov-name"><b></b><small></small></div>${makeKeyInputHtml('setLegacyCustomKey', st.hasKey ? '•••••••• saved' : 'Optional API key', st.hasKey)}<button type="button" class="btn sm prov-test">Test</button><div class="prov-row-acts" style="display:flex;align-items:center;gap:2px;"><button type="button" class="icon-btn prov-edit" title="Edit custom endpoint">${icon('pencil', 'xs')}</button><button type="button" class="icon-btn prov-rm" title="Remove custom endpoint">${icon('x', 'xs')}</button></div><small class="prov-status ${st.hasKey ? 'ok-text' : ''}">${st.hasKey ? 'Custom endpoint active' : 'No key'}</small>`;
        $('b', row).textContent = cur.customLabel || 'Custom';
        $('.prov-name small', row).textContent = cur.customBaseUrl;
        const inp = $('input', row), status = $('.prov-status', row);
        provInputs.custom = inp;
        $('.prov-test', row).onclick = () => testProvider('custom', inp, status);
        $('.prov-edit', row).onclick = () => openEditCustomPanel({
          id: '__legacy_custom__',
          label: cur.customLabel || 'Custom',
          baseURL: cur.customBaseUrl || '',
          models: [],
        });
        $('.prov-rm', row).onclick = async () => {
          const rmBtn = $('.prov-rm', row);
          if (rmBtn) rmBtn.disabled = true;
          try {
            S.settings = await api.setSettings({ customBaseUrl: '', providerKeys: { custom: '' } });
            renderDynamicProviders();
            toast('Custom endpoint removed');
            reloadModels().catch(() => {});
          } catch (err) {
            if (rmBtn) rmBtn.disabled = false;
            toast(err?.message || 'Could not remove custom endpoint');
          }
        };
        box.appendChild(row);
      }

      for (const cp of cur.customProviders || []) {
        const st = cur.providers?.[cp.id] || {};
        const row = h('div', 'prov-row');
        row.innerHTML = `<div class="prov-name"><b></b><small></small></div>${makeKeyInputHtml(`setProv_${cp.id}`, st.hasKey ? '•••••••• saved — paste to replace' : 'Optional API key', st.hasKey)}<button type="button" class="btn sm prov-test">Test</button><div class="prov-row-acts" style="display:flex;align-items:center;gap:2px;"><button type="button" class="icon-btn prov-edit" title="Edit provider (Name, Base URL, Models)">${icon('pencil', 'xs')}</button><button type="button" class="icon-btn prov-rm" title="Delete custom provider">${icon('x', 'xs')}</button></div><small class="prov-status ok-text"></small>`;
        $('b', row).textContent = cp.label || 'Custom';
        $('.prov-name small', row).textContent = cp.baseURL || '';
        const inp = $('input', row), status = $('.prov-status', row);
        status.textContent = cp.models?.length ? `${cp.models.length} manual model${cp.models.length === 1 ? '' : 's'}` : (st.hasKey ? 'Key saved' : 'Custom endpoint');
        provInputs[cp.id] = inp;
        wireKeyActions($('.prov-key-wrap', row), async () => {
          S.settings = await api.setSettings({ providerKeys: { [cp.id]: '' } });
          await reloadModels(); renderDynamicProviders();
        });
        $('.prov-test', row).onclick = () => testProvider(cp.id, inp, status);
        $('.prov-edit', row).onclick = () => openEditCustomPanel(cp);
        $('.prov-rm', row).onclick = async () => {
          const rmBtn = $('.prov-rm', row);
          if (rmBtn) rmBtn.disabled = true;
          try {
            const next = (S.settings.customProviders || []).filter((x) => x.id !== cp.id);
            S.settings = await api.setSettings({ customProviders: next, providerKeys: { [cp.id]: '' } });
            renderDynamicProviders();
            toast(`Removed ${cp.label || 'provider'}`);
            reloadModels().catch(() => {});
          } catch (err) {
            if (rmBtn) rmBtn.disabled = false;
            toast(err?.message || 'Could not delete provider');
          }
        };
        box.appendChild(row);
      }

      const selPreset = $('#addProvPreset', m);
      if (selPreset) {
        const opts = [];
        if (!cur.hasAnthropic) opts.push({ id: 'anthropic', label: 'Anthropic (Claude)' });
        if (!cur.hasGemini) opts.push({ id: 'gemini', label: 'Google Gemini', keyUrl: 'https://aistudio.google.com/apikey' });
        for (const p of providerCatalog.filter((x) => !x.local && !x.dynamic && x.id !== 'custom')) {
          if (!cur.providers?.[p.id]?.hasKey) opts.push(p);
        }
        opts.push({ id: '__custom__', label: '+ Custom OpenAI-compatible provider…' });
        selPreset.innerHTML = opts.map((o2) => `<option value="${esc(o2.id)}">${esc(o2.label)}</option>`).join('');
        const syncAddForm = () => {
          const v = selPreset.value;
          const isCustom = v === '__custom__';
          $('#addBuiltInFields', m).hidden = isCustom;
          $('#addCustomFields', m).hidden = !isCustom;
          const meta = opts.find((o2) => o2.id === v);
          const link = $('#addBuiltInLink', m);
          if (link) {
            if (meta?.keyUrl) { link.href = meta.keyUrl; link.hidden = false; }
            else link.hidden = true;
          }
          $('#addProvStatus', m).textContent = '';
        };
        selPreset.onchange = syncAddForm;
        syncAddForm();
      }
    };

    const addPanel = $('#addProviderPanel', m);
    let editingProvId = null;
    const resetAddCustomForm = () => {
      editingProvId = null;
      $('#addCustomName', m).value = '';
      $('#addCustomUrl', m).value = '';
      $('#addCustomKey', m).value = '';
      $('#addCustomKey', m).placeholder = 'sk-... (optional for local servers)';
      $('#addCustomModels', m).value = '';
      $('#addCustomContext', m).value = '';
      $('#addCustomContext', m).closest('.add-prov-row').hidden = false;
      $('#addCustomContext', m).placeholder = 'Automatic';
      $('#confirmAddCustom', m).textContent = 'Add Provider';
      $('#addProvStatus', m).textContent = '';
      const sel = $('#addProvPreset', m);
      if (sel) sel.disabled = false;
    };
    const openEditCustomPanel = (cp) => {
      editingProvId = cp.id;
      const sel = $('#addProvPreset', m);
      if (sel) {
        sel.value = '__custom__';
        sel.onchange?.();
        sel.disabled = true;
      }
      $('#addBuiltInFields', m).hidden = true;
      $('#addCustomFields', m).hidden = false;
      $('#addCustomName', m).value = cp.label || '';
      $('#addCustomUrl', m).value = cp.baseURL || '';
      $('#addCustomKey', m).value = '';
      $('#addCustomKey', m).placeholder = 'Leave blank to keep existing key';
      $('#addCustomModels', m).value = Array.isArray(cp.models) ? cp.models.join(', ') : '';
      $('#addCustomContext', m).closest('.add-prov-row').hidden = cp.id === '__legacy_custom__'; // the old single endpoint has no own record
      const found = Object.entries(S.settings.learnedContext || {}).filter(([id]) => id.startsWith(`${cp.id}:`)).map(([, n]) => Number(n));
      $('#addCustomContext', m).value = cp.context ? String(cp.context) : '';
      $('#addCustomContext', m).placeholder = found.length ? `Automatic (the server allows ${Math.min(...found).toLocaleString('en-US')})` : 'Automatic';
      $('#confirmAddCustom', m).textContent = 'Save Changes';
      $('#addProvStatus', m).textContent = '';
      addPanel.hidden = false;
      addPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      $('#addCustomName', m)?.focus();
    };
    $('#addProviderBtn', m).onclick = () => {
      if (editingProvId) {
        resetAddCustomForm();
        addPanel.hidden = false;
      } else {
        addPanel.hidden = !addPanel.hidden;
      }
      if (!addPanel.hidden) ($('#addBuiltInFields', m).hidden ? $('#addCustomName', m) : $('#addBuiltInKey', m))?.focus();
    };
    $('#cancelAddProv', m).onclick = () => { resetAddCustomForm(); addPanel.hidden = true; };
    $('#cancelAddCustom', m).onclick = () => { resetAddCustomForm(); addPanel.hidden = true; };
    $('#confirmAddBuiltIn', m).onclick = async () => {
      const pid = $('#addProvPreset', m).value;
      const k = $('#addBuiltInKey', m).value.trim();
      const st = $('#addProvStatus', m);
      if (!k) { st.className = 'prov-status err-text'; st.textContent = 'Paste an API key first.'; return; }
      st.className = 'prov-status'; st.textContent = 'Testing…';
      if (pid === 'anthropic' || pid === 'gemini') {
        S.settings = await api.setSettings(pid === 'gemini' ? { geminiKey: k } : { apiKey: k });
        const r = await api.testKey(pid);
        if (!r.ok) { st.className = 'prov-status err-text'; st.textContent = r.error; return; }
      } else {
        S.settings = await api.setSettings({ providerKeys: { [pid]: k } });
        const r = await api.providerTest(pid);
        if (!r.ok) { st.className = 'prov-status err-text'; st.textContent = r.error; return; }
      }
      $('#addBuiltInKey', m).value = '';
      addPanel.hidden = true;
      await reloadModels();
      await renderDynamicProviders();
    };
    $('#confirmAddCustom', m).onclick = async () => {
      const label = $('#addCustomName', m).value.trim() || 'Custom';
      const baseURL = $('#addCustomUrl', m).value.trim().replace(/\/+$/, '');
      const apiKey = $('#addCustomKey', m).value.trim();
      const models = $('#addCustomModels', m).value.split(',').map((x) => x.trim()).filter(Boolean);
      const st = $('#addProvStatus', m);
      if (!baseURL) { st.className = 'prov-status err-text'; st.textContent = 'Enter a Base URL (e.g. https://api.example.com/v1).'; return; }
      // "32768", "32,768" and "32k" all work; empty means DROPs finds out by itself.
      const typed = $('#addCustomContext', m).value.trim().replace(/[,\s]/g, '');
      const size = typed.match(/^(\d+)(k?)$/i);
      if (typed && !size) { st.className = 'prov-status err-text'; st.textContent = 'Enter the context size in tokens, for example 32768, or leave it empty.'; return; }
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
        const msg = (e?.message || 'Failed to save settings').replace(/^Error invoking remote method[^:]*: (Error: )?/, '');
        $('#setDirty', m).textContent = msg;
        toast(msg);
        return;
      }
      if (isEdit) {
        resetAddCustomForm();
        addPanel.hidden = true;
        renderDynamicProviders();
        toast(`Updated ${label}`);
        reloadModels().catch(() => {});
        return;
      }
      st.className = 'prov-status'; st.textContent = 'Testing…';
      const r = await api.providerTest(id);
      if (!r.ok) { st.className = 'prov-status err-text'; st.textContent = r.error; return; }
      resetAddCustomForm();
      addPanel.hidden = true;
      await reloadModels();
      await renderDynamicProviders();
    };

    renderDynamicProviders();

    const lmTog = tog('#setLmStudio', s.lmstudioEnabled);
    val('#setLmUrl', s.lmstudioUrl || 'http://127.0.0.1:1234/v1');
    $('#testLm', m).onclick = () => { lmTog.classList.add('on'); syncToggleA11y(lmTog); testProvider('lmstudio', null, $('#lmStatus', m), { lmstudioEnabled: true, lmstudioUrl: $('#setLmUrl', m).value.trim() }); };

    // ----- Ollama downloads -----
    const dl = $('#ollamaDl', m);
    api.ollamaRecommended().then(({ models, ramGb }) => {
      if (!dl) return;
      dl.innerHTML = `<div class="section-title">Download a free local model</div><p class="hint-p">This PC has <b>${Number(ramGb) || 0} GB</b> RAM. Models run 100% offline — no key, no cost. Cloud models (names ending in "-cloud") need paid Ollama credits.</p>`;
      const list = h('div', 'dl-list');
      for (const r of models) {
        const fits = ramGb >= r.ram;
        const row = h('div', 'dl-row');
        row.innerHTML = `<div class="grow"><b></b> <span class="muted"></span><div class="dl-note"></div><div class="dl-bar" hidden><div></div></div></div><button type="button" class="btn sm">${icon('download', 'xs')}Download</button>`;
        $('b', row).textContent = r.name; $('.muted', row).textContent = r.size; $('.dl-note', row).textContent = r.note + (fits ? (r === models.find((x) => ramGb >= x.ram) ? ' · recommended for this PC' : '') : ` · needs ~${r.ram} GB RAM`);
        if (!fits) row.classList.add('dim');
        $('button', row).onclick = () => startPull(r.name, row);
        list.appendChild(row);
      }
      const custom = h('div', 'dl-row');
      custom.innerHTML = `<input class="input grow" placeholder="Any model from ollama.com/library, e.g. llama3.2:3b"><button type="button" class="btn sm">${icon('download', 'xs')}Download</button><div class="dl-bar" hidden><div></div></div>`;
      $('button', custom).onclick = () => { const n = $('input', custom).value.trim(); if (n) startPull(n, custom); };
      list.appendChild(custom);
      dl.appendChild(list);
    });
    const startPull = async (name, row) => {
      const btn = $('button', row), bar = $('.dl-bar', row), fill = $('.dl-bar div', row);
      const note = $('.dl-note', row) || h('div', 'dl-note');
      if (!note.parentElement) row.appendChild(note);
      btn.disabled = true; bar.hidden = false; note.textContent = 'Starting…';
      offProg(); offProg = api.onOllamaProgress((p) => {
        if (p.name !== name) return;
        const pct = p.total ? Math.round((p.completed / p.total) * 100) : 0;
        fill.style.width = (p.total ? pct : 5) + '%';
        note.textContent = p.total ? `${p.status} — ${pct}% of ${(p.total / 1e9).toFixed(1)} GB` : p.status;
      });
      let r = await api.ollamaPull(name);
      if (r.needsConfirm && await confirmBox('Download this Ollama model?', r.needsConfirm, 'Download')) r = await api.ollamaPull(name, true);
      btn.disabled = false;
      if (r.ok) { fill.style.width = '100%'; note.textContent = `Downloaded — pick "${name}" in the model menu.`; note.className = 'dl-note ok-text'; await reloadModels(); }
      else { note.textContent = r.error; note.className = 'dl-note err-text'; bar.hidden = true; }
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
        S.sessions = [];
        S.current = null;
        S.split = null;
        clearComposerDrafts();
        showCurrent();
        Panels.renderTasks?.();
        const projectSharing = $('#setShareOtherProjects');
        projectSharing?.classList.remove('on');
        if (projectSharing) syncToggleA11y(projectSharing);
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
        showTab('models');
        timeoutError.hidden = false;
        timeoutError.textContent = 'Provider timeout overrides must be valid JSON.';
        return;
      }
      let mcpServers = {};
      const raw = $('#setMcp', m).value.trim();
      if (raw) {
        try { mcpServers = JSON.parse(raw); if (mcpServers.mcpServers) mcpServers = mcpServers.mcpServers; if (typeof mcpServers !== 'object' || Array.isArray(mcpServers)) throw new Error('must be an object of servers'); }
        catch (e) { showTab('tools'); $('#mcpErr', m).className = 'err-text'; $('#mcpErr', m).textContent = 'Invalid JSON: ' + e.message; return; }
      }
      const rawHooks = $('#setHooks', m).value.trim();
      if (rawHooks) {
        try { const parsedHooks = JSON.parse(rawHooks); if (!parsedHooks || typeof parsedHooks !== 'object' || Array.isArray(parsedHooks)) throw new Error('must be a JSON object'); }
        catch (e) { showTab('agent'); $('#hooksErr', m).className = 'err-text'; $('#hooksErr', m).textContent = 'Invalid Hooks JSON: ' + e.message; return; }
      }
      const num = (id, d, min = 0) => Math.max(min, Number($(id, m).value) || d);
      /** @type {Record<string, any>} */
      const patch = {
        theme,
        providerTimeouts, toolTimeoutSeconds: Number($('#setToolTimeoutSeconds', m).value),
        shareOtherProjectNames: shareOtherProjects.classList.contains('on'),
        defaultModel: sel.value, effort: $('#setEffort', m).value, mode: $('#setMode', m).value || s.mode,
        compactAt: num('#setCompact', 180000, 20000), maxSteps: num('#setSteps', 250, 10), customInstructions: $('#setInstr', m).value,
        autoVerify: T.verify.classList.contains('on'), qaAgent: T.qa.classList.contains('on'),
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
        mcpServers, allowProjectMcp: T.projMcp.classList.contains('on'), skillSearch: T.skillSearch.classList.contains('on'),
        allowCommands: $('#setAllowCmds', m).value.trim(), denyCommands: $('#setDenyCmds', m).value.trim(), afterEditCommand: $('#setAfterEdit', m).value.trim(), hooks: rawHooks,
        restoreLastProject: T.restore.classList.contains('on'), notifyApproval: T.notify.classList.contains('on'), sendKey: $('#setSendKey', m).value,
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
      const a = $('#setAnthropic', m)?.value.trim(); if (a) patch.apiKey = a;
      const g = $('#setGemini', m)?.value.trim(); if (g) patch.geminiKey = g;
      try {
        S.settings = await api.setSettings(patch);
      } catch (e) {
        const msg = (e?.message || 'Failed to save settings').replace(/^Error invoking remote method[^:]*: (Error: )?/, '');
        $('#setDirty', m).textContent = msg;
        toast(msg);
        return;
      }
      await setTheme(theme);
      applyAppearance(S.settings); applySendKey(); loadCustomCommands(); window.applyI18n?.(S.settings.uiLanguage || 'en');
      await reloadModels();
      if (!currentView()) { $('#modelSel').value = usableModel(S.settings.defaultModel); syncPills(); }
      if (!$('#hero').hidden) Panels.renderHero();
      updateCtx(); Panels.renderUsage(); Panels.renderStatus();
      document.removeEventListener('keydown', onEsc, true);
      offMcp(); offProg();
      release();
      o.remove();
      $('#input')?.focus();
      toast('Settings saved');
    };
    setTimeout(() => {
      const f = activeTab === 'providers' ? ($('#setAnthropic', m) || $('#addProviderBtn', m)) : $('#setSearch', m);
      if (f && f.offsetParent) f.focus({ preventScroll: true });
      else { o.tabIndex = -1; o.focus({ preventScroll: true }); }
    }, 60);
  }
  return { openSettings };
})();
