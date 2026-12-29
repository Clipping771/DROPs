#!/usr/bin/env node
// DROPs headless CLI — run the agent from a terminal, a script or CI (GitHub Actions, etc.).
//   node src/cli.js [options] "task description"
// Keys come from the environment or Settings. Use scripts/headless.js with Electron for the OS keyring.
const brand = require('./main/brand');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AgentSession } = require('./main/agent');
const { McpManager } = require('./main/mcp');
const store = require('./main/store');

const HELP = `DROPs — autonomous coding agent (headless)

Usage: drops [options] "<task>"

Options:
  -p, --project <dir>     Project folder (default: current directory)
      --scratch           Start a task in a fresh local workspace without a repository
  -m, --model <id>        auto | claude-opus-5-5 | gemini-4-hydrogen | ollama:<name> … (default: auto)
  -e, --effort <level>    low | medium | high | xhigh | max (default: high)
      --mode <mode>       plan | sandbox | auto-review | yolo | ask (default: ask). Approval requests require an interactive terminal.
      --allow-dangerous   Allow commands DROPs classifies as destructive (use only in throwaway environments)
      --sandbox [image]   Run shell commands inside a Docker container (default image node:22-bookworm)
      --sandbox-network   Allow network access inside the Docker sandbox
      --os-sandbox <m>    OS sandbox for host commands: off (default), auto (Full Auto only), always
      --os-sandbox-network  Allow network access inside the OS sandbox
      --max-cost <usd>    Stop after recorded cost reaches this amount (a request can exceed it)
      --fallback <m1,m2>  Models to switch to, in order, when the model is out of quota or credit
                          (or DROPS_FALLBACK_MODELS), e.g. openrouter:google/gemma-4-31b-it:free,ollama:gemma4:12b
      --fusion [m1,m2]    Cross-provider Fusion routing across families (explore → work → cross-family debug)
      --autonomous        Multi-hour autonomous mode (raises step limit to 2500, enables milestone git commits)
      --auto-commit       Auto-commit verified milestones with git (use --no-auto-commit to disable)
      --ship              Run autonomous PR Steward & Ship workflow (conflicts, CI fix, policy check, PR)
      --handover <file>  Verify a committed application and prepare Bit's handover record
      --never-again <file>  Register a file-scoped regression rule from JSON without calling a model
      --verify            Run local project checks without calling a model
      --dream             Run the project's due Dream cycle and write a Morning Brief
      --dream-config <file>  Save the project's local Dream probe configuration from JSON
      --dream-schedule <enable|disable>  Manage the project's background Dream schedule
      --check <name>      Select a stage for --verify (repeatable)
      --file <path>       Include the package containing this file (repeatable)
      --require-verification  Exit 2 if an editing task lacks fresh verification
      --hosted-review     Restrict the agent to local repository inspection tools
      --ship-check        Run deterministic Ship Policy & PR/CI check only (no model call; exit 2 on blockers)
      --max-steps <n>     Stop after n agent steps (default 250; 2500 with --autonomous; 0 = unlimited)
      --max-tokens <n>    Limit generated tokens per request and stop at the recorded task budget (0 = unlimited)
      --timeout <sec>     Stop the run after <sec> seconds and clean up
      --mcp-config <file> JSON file with { "mcpServers": { ... } }
      --lang <code>       Language for explanations (e.g. bn for Bengali)
      --json              Print a JSON summary at the end (for scripts)
      --jsonl             Stream JSONL events to stdout as the agent runs
      --save <file>       Save the full session JSON
      --resume <file>     Resume a previously saved session JSON file
  -q, --quiet             Only print the final answer
  -h, --help              Show this help

Exit codes: 0 done · 1 error · 2 failed or missing verification · 3 stopped by a limit · 130 interrupted`;

const SHIP_TASK = 'Run the full DROPs Ship workflow using the deterministic `ship_check` tool: (1) Call `ship_check` first to inspect git conflicts, `.drops/ship-policy.json` rules, and open GitHub PR/CI status. (2) Sync with the base branch (`git fetch origin`); if on the default branch, create a feature branch, and resolve any merge conflicts or conflict markers cleanly. (3) Fix every blocker and address policy warnings (update tests if source changed without tests, fix any security findings), then run lint, typecheck, build, and tests locally. (4) Commit and push the branch, create or update the PR (`gh pr create` / `gh pr view`), and fix any failing CI checks (`gh run view <id> --log-failed`) until green. (5) Run `ship_check` again; if `Auto-Approve: YES`, run `gh pr review --approve`. Report the PR URL, CI status, and final `ship_check` verdict. Do not merge unless explicitly asked.';

function parseArgs(argv) {
  const o = { project: process.cwd(), model: 'auto', modelExplicit: false, effort: 'high', effortExplicit: false, mode: 'ask', modeExplicit: false, maxSteps: null, autonomous: false, autoCommit: null, ship: false, shipCheck: false, json: false, jsonl: false, quiet: false, checks: [], files: [], verificationOnly: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) { console.error(`Missing value for ${a}`); process.exit(2); }
      return argv[++i];
    };
    if (a === '--') { rest.push(...argv.slice(i + 1)); break; }
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '-p' || a === '--project') { o.project = path.resolve(next()); o.projectExplicit = true; }
    else if (a === '--scratch') o.scratch = true;
    else if (a === '-m' || a === '--model') { o.model = next(); o.modelExplicit = true; }
    else if (a === '-e' || a === '--effort') { o.effort = next(); o.effortExplicit = true; }
    else if (a === '--mode') { o.mode = next(); o.modeExplicit = true; }
    else if (a === '--allow-dangerous') o.allowDangerous = true;
    else if (a === '--autonomous') o.autonomous = true;
    else if (a === '--auto-commit') o.autoCommit = true;
    else if (a === '--no-auto-commit') o.autoCommit = false;
    else if (a === '--ship') { o.ship = true; o.autonomous = true; }
    else if (a === '--ship-check') o.shipCheck = true;
    else if (a === '--hosted-review') o.hostedReview = true;
    else if (a === '--verify') o.verificationOnly = true;
    else if (a === '--dream') o.dream = true;
    else if (a === '--dream-config') o.dreamConfig = path.resolve(next());
    else if (a === '--dream-schedule') o.dreamSchedule = next();
    else if (a === '--require-verification') o.requireVerification = true;
    else if (a === '--check') o.checks.push(next());
    else if (a === '--file') o.files.push(next());
    else if (a === '--handover') o.handover = path.resolve(next());
    else if (a === '--never-again') o.neverAgain = path.resolve(next());
    else if (a === '--sandbox') { o.sandbox = true; if (argv[i + 1] && /^[\w.-]+(\/[\w.-]+)*(:[\w.-]+)?$/.test(argv[i + 1]) && /[:/]/.test(argv[i + 1])) o.sandboxImage = next(); }
    else if (a === '--sandbox-network') o.sandboxNetwork = true;
    else if (a === '--os-sandbox') { const v = next(); if (!['auto', 'always', 'off'].includes(v)) { console.error('Invalid --os-sandbox (auto, always or off)'); process.exit(2); } o.osSandbox = v; }
    else if (a === '--os-sandbox-network') o.osSandboxNetwork = true;
    else if (a === '--max-cost') { const v = Number(next()); if (!Number.isFinite(v) || v < 0) { console.error('Invalid --max-cost'); process.exit(2); } o.maxCost = v; }
    else if (a === '--fallback') o.fallback = next();
    else if (a === '--fusion') {
      o.fusion = true;
      if (o.model === 'auto') { o.model = 'fusion'; o.modelExplicit = true; }
      if (argv[i + 1] && !argv[i + 1].startsWith('-') && argv[i + 1].includes(',')) o.fusionModels = next().split(',').map((x) => x.trim()).filter(Boolean);
    }
    else if (a === '--max-steps') { const v = Number(next()); if (!Number.isFinite(v) || v < 0) { console.error('Invalid --max-steps'); process.exit(2); } o.maxSteps = v; }
    else if (a === '--max-tokens') { const v = Number(next()); if (!Number.isFinite(v) || v < 0) { console.error('Invalid --max-tokens'); process.exit(2); } o.maxTokens = v; }
    else if (a === '--timeout') { const v = Number(next()); if (!Number.isFinite(v) || v < 0) { console.error('Invalid --timeout'); process.exit(2); } o.timeout = v; }
    else if (a === '--mcp-config') o.mcpConfig = path.resolve(next());
    else if (a === '--lang') o.lang = next();
    else if (a === '--json') o.json = true;
    else if (a === '--jsonl') o.jsonl = true;
    else if (a === '--save') o.save = path.resolve(next());
    else if (a === '--resume') o.resume = path.resolve(next());
    else if (a === '-q' || a === '--quiet') o.quiet = true;
    else rest.push(a);
  }
  const extra = rest.join(' ').trim();
  o.task = o.ship ? (extra ? `${SHIP_TASK}\n\nAdditional instructions: ${extra}` : SHIP_TASK) : extra;
  return o;
}

const tty = process.stdout.isTTY;
const c = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);

/** Loads a previously saved session JSON file for `--resume`, or creates a fresh session object. */
function initSessionData(o) {
  if (o.resume) {
    const raw = JSON.parse(fs.readFileSync(o.resume, 'utf8').replace(/^\uFEFF/, ''));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.messages)) {
      throw new Error(`Invalid session file: ${o.resume}`);
    }
    const ALLOWED_MODES = new Set(['plan', 'sandbox', 'auto-review', 'spec', 'ask', 'auto-edit', 'review', 'yolo']);
    const savedDir = typeof raw.projectDir === 'string' && raw.projectDir ? path.resolve(raw.projectDir) : null;
    const resumedDir = o.projectExplicit ? o.project : savedDir || o.project;
    if (!resumedDir || !fs.statSync(resumedDir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('The saved project folder is unavailable. Use --project to choose its current location.');
    }
    const sameProject = !savedDir || path.relative(savedDir, resumedDir) === '';
    const resumedMode = o.modeExplicit ? o.mode : (ALLOWED_MODES.has(raw.mode) ? raw.mode : o.mode);
    const savedModel = typeof raw.model === 'string' ? raw.model : '';
    const savedEffort = typeof raw.effort === 'string' ? raw.effort : '';
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : crypto.randomUUID(),
      title: typeof raw.title === 'string' ? raw.title : 'Resumed session',
      projectDir: resumedDir,
      created: Number.isFinite(raw.created) ? raw.created : Date.now(),
      updated: Date.now(),
      model: (o.modelExplicit ?? !!o.model) ? o.model : savedModel || o.model || 'auto',
      effort: (o.effortExplicit ?? !!o.effort) ? o.effort : savedEffort || o.effort || 'high',
      mode: resumedMode,
      messages: raw.messages,
      archive: Array.isArray(raw.archive) ? raw.archive : [],
      compactions: Array.isArray(raw.compactions) ? raw.compactions : [],
      turns: Array.isArray(raw.turns) ? raw.turns : [],
      verificationChecks: sameProject && Array.isArray(raw.verificationChecks) ? raw.verificationChecks.filter((check) =>
        check && typeof check.key === 'string' && typeof check.display === 'string') : [],
      unresolvedIssues: Array.isArray(raw.unresolvedIssues) ? raw.unresolvedIssues.filter((issue) => typeof issue === 'string') : [],
      plan: raw.plan && typeof raw.plan === 'object' ? raw.plan : null,
      decisions: Array.isArray(raw.decisions) ? raw.decisions.filter((entry) => typeof entry === 'string') : [],
      requirements: Array.isArray(raw.requirements) ? raw.requirements.filter((entry) => entry && typeof entry.id === 'string') : [],
      toolMeta: raw.toolMeta && typeof raw.toolMeta === 'object' && !Array.isArray(raw.toolMeta) ? raw.toolMeta : {},
      todos: Array.isArray(raw.todos) ? raw.todos : [],
      changes: raw.changes && typeof raw.changes === 'object' && !Array.isArray(raw.changes) ? raw.changes : {},
      usage: raw.usage && typeof raw.usage === 'object' && !Array.isArray(raw.usage)
        ? raw.usage
        : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 },
    };
  }
  return {
    id: crypto.randomUUID(), title: 'New session', projectDir: o.project, created: Date.now(), updated: Date.now(),
    model: o.model, effort: o.effort, mode: o.mode, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {},
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0, requestsStarted: 0 },
  };
}

// Runs one task to completion. Used by the CLI and by the benchmark runner.
async function runHeadless(o, { print = /** @type {(...args: any[]) => void} */ (() => {}), onEvent = null, signal = null, approve = null } = {}) {
  const data = initSessionData(o);
  // Order: a key passed for this run (DROPS_*_API_KEY, or the older H2O_*_API_KEY) → the key saved in
  // DROPs Settings → the usual environment variable. The DROPS_ variables let scripts override a stale saved key or a stale
  // user-level GEMINI_API_KEY without touching either.
  const geminiKey = brand.env('GEMINI_API_KEY') || store.getGeminiKey() || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null;
  const anthropicKey = brand.env('ANTHROPIC_API_KEY') || store.getApiKey() || process.env.ANTHROPIC_API_KEY || null;
  const oai = require('./main/oai');
  const saved = store.getSettings();
  const getProviderKey = (id) => {
    const env = oai.PROVIDERS[id]?.env;
    return brand.env(`${String(id).toUpperCase()}_API_KEY`) || (env && process.env[env]) || store.getProviderKey(id);
  };
  const customBaseUrl = brand.env('CUSTOM_BASE_URL') || saved.customBaseUrl || '';
  const compatibleProviders = Object.fromEntries(Object.entries(oai.PROVIDERS).map(([id, provider]) => {
    const hasKey = Boolean(getProviderKey(id));
    const enabled = provider.local ? Boolean(process.env.LMSTUDIO_URL || saved.lmstudioEnabled) : provider.custom ? Boolean(customBaseUrl) : hasKey;
    return [id, { hasKey, enabled }];
  }));
  const customProviders = (saved.customProviders || []).filter((provider) => provider?.id && provider.baseURL);
  for (const provider of customProviders) {
    compatibleProviders[provider.id] = { enabled: true, hasKey: Boolean(getProviderKey(provider.id)) };
  }
  if ((!anthropicKey && store.hasUnreadableOsKey?.('apiKeyEnc')) || (!geminiKey && store.hasUnreadableOsKey?.('geminiKeyEnc')) || store.hasUnreadableOsKey?.('providerKeysEnc')) {
    print('notice', 'Saved API key is encrypted with the OS keyring. Run npm run headless:desktop -- [options] locally, or set the environment variable for the selected provider when running plain Node.');
  }
  const settings = {
    hasAnthropic: !!anthropicKey, hasGemini: !!geminiKey, autoProvider: 'auto', cheapSubagents: true,
    providers: compatibleProviders, customProviders, providerTimeouts: saved.providerTimeouts,
    oaiDefaultModel: saved.oaiDefaultModel || (oai.isOai(saved.defaultModel) ? saved.defaultModel : ''),
    hostedReview: !!o.hostedReview, autoVerify: true, requireVerification: !!o.requireVerification, verificationOutput: o.save, compactAt: 180000,
    autonomousMode: !!o.autonomous,
    milestoneCommit: o.autoCommit !== null && o.autoCommit !== undefined ? !!o.autoCommit : !!o.autonomous,
    maxSteps: o.maxSteps === 0 ? 0 : (o.maxSteps || (o.autonomous ? 2500 : 250)),
    maxCostPerTask: o.maxCost || 0, maxTokensPerTask: o.maxTokens || 0,
    stopOnUnknownCost: process.env.DROPS_BIT_METERED_REPAIR === '1',
    ollamaEnabled: true,
    ollamaUrl: process.env.OLLAMA_HOST ? (/^https?:/.test(process.env.OLLAMA_HOST) ? process.env.OLLAMA_HOST : `http://${process.env.OLLAMA_HOST}`) : 'http://127.0.0.1:11434',
    ollamaCtx: Number(brand.env('OLLAMA_CTX')) || 16384, sandbox: !!o.sandbox, sandboxImage: o.sandboxImage || 'node:22-bookworm', sandboxNetwork: o.sandboxNetwork === true,
    osSandbox: o.osSandbox, osSandboxNetwork: o.osSandboxNetwork === true,
    responseLanguage: o.lang || 'en', explainMode: false, customInstructions: '',
    // Models to try, in order, when the chosen one is out of quota or credit (e.g. free models elsewhere).
    fallbackModels: (o.fallback || brand.env('FALLBACK_MODELS') || '').split(',').map((m) => m.trim()).filter(Boolean),
    fusionRouting: !!(o.fusion || data.model === 'fusion'),
    fusionModels: Array.isArray(o.fusionModels) ? o.fusionModels : (brand.env('FUSION_MODELS') || '').split(',').map((m) => m.trim()).filter(Boolean),
    customBaseUrl, lmstudioUrl: process.env.LMSTUDIO_URL || saved.lmstudioUrl || 'http://127.0.0.1:1234/v1',
  };
  if ((data.model === 'auto' || data.model === 'fusion') && !anthropicKey && !geminiKey && !settings.fusionModels.length) {
    const compatible = require('./main/providers').resolveConcreteModel('auto', settings);
    if (!oai.isOai(compatible, settings)) {
      let localModels = [];
      try { localModels = await require('./main/ollama').listModels(settings.ollamaUrl); } catch { /* Ollama not running */ }
      if (localModels.length) {
        const preferred = localModels.find((m) => !m.cloud && m.tools !== false) || localModels[0];
        settings.ollamaDefaultModel = preferred.id;
      } else {
        throw new Error('No model is ready for Auto. Configure a provider key and model, start Ollama locally, or select a specific model with --model.');
      }
    }
  }
  let mcp = null;
  if (o.mcpConfig) {
    mcp = new McpManager();
    const servers = JSON.parse(fs.readFileSync(o.mcpConfig, 'utf8').replace(/^\uFEFF/, '')).mcpServers || {};
    if (!require('./main/mcp').isProjectTrusted(data.projectDir, servers)) {
      throw new Error('This MCP configuration is not trusted for the project. Review and trust the same configuration in DROPs before running it.');
    }
    for (const st of await mcp.sync(servers)) print('notice', `MCP ${st.name}: ${st.status}${st.error ? ' — ' + st.error : ` (${st.tools.length} tools)`}`);
  }

  if (o.tools?.length) await require('./sdk').connectTools(mcp ||= new McpManager(), o.tools);
  const result = { errors: [], notices: [], tools: 0, toolErrors: 0, questions: 0, approvalRequests: 0, models: new Set(), stoppedByLimit: false };
  let agent;
  const approvalSignal = new AbortController();
  let approvals = Promise.resolve();
  const deps = { noChat: true,
    getSettings: () => settings, getApiKey: () => anthropicKey, getGeminiKey: () => geminiKey, mcp,
    // In the headless CLI a key set in the environment wins over one saved in the app's Settings.
    getProviderKey,
    ...(o.isolateModelHistory ? { getModelStats: () => ({}), recordModelOutcome: () => {} } : {}),
    save: () => { if (o.save) { try { store.writeJson(o.save, data, { privateFile: true }); } catch { /* the final save reports failures */ } } },
    send: (_id, type, p) => {
      if (type === 'status' && typeof p.busy === 'boolean') {
        try { require('./main/dream').markAgentBusy(_id, p.busy); }
        catch (error) { print('notice', `Could not save Dream activity status: ${error.message}`); }
      }
      if (onEvent && ['text-delta', 'tool-start', 'tool-end', 'notice', 'auto-model', 'error'].includes(type)) {
        onEvent({ type, ...(p || {}), ts: Date.now() });
      }
      switch (type) {
        case 'text-delta': print('text', p.text); break;
        case 'tool-start': result.tools++; print('tool', `${p.name} ${p.summary || ''}`); break;
        case 'tool-end': if (!p.ok) { result.toolErrors++; print('toolerr', String(p.output || '').split('\n')[0].slice(0, 160)); } break;
        case 'notice': result.notices.push(p.message); print('notice', p.message); break;
        case 'auto-model': result.models.add(p.model); print('notice', `${p.escalated ? 'Escalated' : 'Auto'}: ${p.model} (${p.reason})`); break;
        case 'error': result.errors.push(p.message); if (/^(Budget limit|Token budget|Stopped after)/.test(p.message)) result.stoppedByLimit = true; print('error', p.message); break;
        case 'permission': {
          result.approvalRequests++;
          // Computer use needs a person watching: headless runs never get it.
          if (p.kind === 'computer') { print('notice', 'Computer use refused: nobody is here to approve it (headless).'); setImmediate(() => agent.respond(p.reqId, 'deny', 'Computer use needs a person to approve it; it is not available in headless runs.')); break; }
          const canAsk = approve && (!p.dangerous || o.allowDangerous);
          approvals = approvals.then(async () => {
            if (!canAsk || approvalSignal.signal.aborted) return false;
            return approve(p, approvalSignal.signal);
          }).catch(() => false).then((allowed) => {
            if (!allowed) print('notice', 'Permission denied. This action requires explicit approval.');
            agent.respond(p.reqId, allowed ? 'allow' : 'deny', allowed ? '' : 'Explicit approval was not granted.');
          });
          break;
        }
        case 'question': {
          result.questions++;
          // Nobody to ask in headless mode: the agent is told to assume and say so.
          result.notices.push(`Question skipped (headless): ${p.question}`);
          print('notice', `Question skipped (headless): ${p.question}`);
          setImmediate(() => agent.respond(p.reqId, 'skip', ''));
          break;
        }
        default: break;
      }
    },
  };
  agent = new AgentSession(data, deps);
  const t0 = Date.now();
  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : (Number(o.timeout) > 0 ? Number(o.timeout) * 1000 : 0);
  let timedOut = false;
  let turnResult;
  const onAbort = () => { approvalSignal.abort(); agent.stop(); };
  signal?.addEventListener?.('abort', onAbort, { once: true });
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; onAbort(); }, timeoutMs) : null;
  try {
    if (!signal?.aborted) {
      turnResult = await agent.send(o.task, { model: data.model, effort: data.effort, mode: data.mode || 'ask' });
    }
  } finally {
    approvalSignal.abort();
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
    await Promise.race([
      Promise.allSettled([
        agent.dispose(),
        mcp?.closeAll(),
        require('./main/shell').destroyAllSandboxes(),
        require('./main/store').flushIndex(),
      ]).then(() => require('./main/shell').killsSettled()),
      new Promise((r) => { const t = setTimeout(r, 3000); t.unref?.(); }),
    ]);
  }
  if (timedOut && !result.errors.some((e) => /timeout/i.test(e))) result.errors.push('timeout');
  const last = [...data.messages].reverse().find((m) => m.role === 'assistant');
  const answer = (last?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  const outstandingChecks = Array.isArray(data.unresolvedIssues) ? data.unresolvedIssues : [];
  const verifyFailed = outstandingChecks.length > 0 || turnResult?.verification === 'failed';
  const verification = verifyFailed ? 'failed' : turnResult?.verification || 'not-run';
  const interrupted = Boolean(signal?.aborted) && !timedOut;
  const blockedOnVerification = verifyFailed || (o.requireVerification && verification === 'missing');
  return {
    ok: !result.errors.length && !interrupted && !blockedOnVerification, project: data.projectDir, answer, seconds: Math.round((Date.now() - t0) / 1000), usage: data.usage, tools: result.tools, toolErrors: result.toolErrors,
    questions: result.questions, approvalRequests: result.approvalRequests,
    changes: data.changes, errors: result.errors, notices: result.notices, models: [...result.models], verifyFailed, verification, outstandingChecks, stoppedByLimit: result.stoppedByLimit, timedOut, interrupted, session: data,
  };
}

async function verifyFromCli(o, signalController) {
  const { Sandbox } = require('./main/shell');
  const { runBuildVerification } = require('./main/verify');
  if (['plan', 'review', 'spec'].includes(o.mode)) throw new Error('The selected mode blocks running project verification scripts.');
  const root = fs.realpathSync(o.project);
  const isolated = o.mode === 'sandbox' || o.mode === 'auto-review';
  const sandbox = o.sandbox || isolated ? new Sandbox(root, { image: o.sandboxImage, network: !isolated && !!o.sandboxNetwork }) : null;
  let timedOut = false;
  const timer = o.timeout > 0 ? setTimeout(() => { timedOut = true; signalController.abort(); }, o.timeout * 1000) : null;
  let result;
  try {
    result = await runBuildVerification(root, { stages: o.checks, files: o.files, sandbox, signal: signalController.signal });
  } catch (error) {
    if (!signalController.signal.aborted) throw error;
    result = { ok: false, error: timedOut ? 'Verification timed out.' : 'Verification interrupted.', stages: [] };
  } finally {
    clearTimeout(timer);
    await sandbox?.destroy().catch(() => {});
    await require('./main/shell').killsSettled(); // a stopped check must not outlive this process
  }
  if (o.jsonl) console.log(JSON.stringify({ type: 'verification', ...result, ts: Date.now() }));
  else if (o.json) console.log(JSON.stringify(result, null, 2));
  else {
    for (const stage of result.stages) {
      console.log(`${stage.failed ? 'FAIL' : 'PASS'} ${stage.scope} · ${stage.command}${stage.lastFailure ? '\n' + stage.lastFailure : ''}`);
    }
    if (result.error) console.error(result.error);
  }
  return timedOut ? 3 : signalController.signal.aborted ? 130 : result.ok ? 0 : 2;
}

async function main(argv = process.argv.slice(2)) {
  const o = parseArgs(argv);
  if (!o.help && ((o.verificationOnly && (o.task || o.handover || o.shipCheck || o.resume)) ||
      (!o.verificationOnly && (o.checks.length || o.files.length)))) {
    console.error('Use --verify on its own with optional --check and --file selections.');
    process.exitCode = 1;
    return;
  }
  const dreamActions = [o.dream, o.dreamConfig, o.dreamSchedule].filter(Boolean);
  if (o.help || (!o.task && !o.shipCheck && !o.handover && !o.verificationOnly && !o.neverAgain && !dreamActions.length)) { console.log(HELP); process.exit(o.help ? 0 : 1); }
  if (dreamActions.length) {
    try {
      if (o.task || o.shipCheck || o.handover || o.verificationOnly || o.scratch || o.resume || o.neverAgain || dreamActions.length !== 1) {
        throw new Error('Use one Dream option at a time, with an optional --project.');
      }
      const project = fs.realpathSync(o.project);
      if (!fs.statSync(project).isDirectory()) throw new Error('Expected a project directory.');
      const dream = require('./main/dream');
      if (o.dreamConfig) {
        const stat = fs.statSync(o.dreamConfig);
        if (!stat.isFile() || stat.size > 128 * 1024) throw new Error('Expected a Dream probe JSON file up to 128 KiB.');
        dream.saveProbeConfig(project, JSON.parse(fs.readFileSync(o.dreamConfig, 'utf8')));
        console.log('Dream probe configuration saved.');
      } else if (o.dreamSchedule) {
        const schedule = await require('./main/dream-schedule').updateSchedule(project, o.dreamSchedule);
        console.log(JSON.stringify(schedule, null, 2));
      } else {
        console.log(JSON.stringify(await dream.runConfiguredCycle(project, { dueOnly: true }), null, 2));
      }
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }
  if (o.neverAgain) {
    try {
      if (o.task || o.shipCheck || o.handover || o.verificationOnly || o.scratch || o.resume) {
        throw new Error('Use --never-again on its own with an optional --project.');
      }
      const stat = fs.statSync(o.neverAgain);
      if (!stat.isFile() || stat.size > 128 * 1024) throw new Error('Expected a rule JSON file up to 128 KiB.');
      const { pattern, reason, filePath, failingSnippet } = JSON.parse(fs.readFileSync(o.neverAgain, 'utf8'));
      if (typeof filePath !== 'string') throw new Error('The rule JSON must include a project-relative filePath.');
      if (!fs.statSync(o.project).isDirectory()) throw new Error('Expected a project directory.');
      const rule = require('./main/never-again').registerFailureRule(o.project, { pattern, reason, filePath, failingSnippet, approved: true });
      console.log(JSON.stringify(rule, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }
  if (o.scratch) {
    if (!o.task || o.projectExplicit || o.resume || o.verificationOnly || o.handover || o.shipCheck || o.ship) {
      console.error('--scratch is for a new task without --project or --resume.');
      process.exitCode = 1;
      return;
    }
    try {
      const parent = path.join(brand.appDataDir(), 'scratch-projects');
      fs.mkdirSync(parent, { recursive: true });
      o.project = fs.mkdtempSync(path.join(parent, 'Scratch-'));
      if (!o.json && !o.jsonl) console.error(`DROPs scratch workspace: ${o.project}`);
    } catch (error) {
      console.error(`Could not create a scratch workspace: ${error.message}`);
      process.exitCode = 1;
      return;
    }
  }
  if (!fs.existsSync(o.project) || !fs.statSync(o.project).isDirectory()) { console.error(`Project folder not found: ${o.project}`); process.exit(1); }
  if (o.handover) {
    try {
      const manifest = await require('./main/handover').prepareHandover(o.project, o.handover);
      console.log(JSON.stringify(manifest, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }
  if (o.shipCheck) {
    const ship = require('./main/ship');
    const r = await ship.evaluateShipReadiness(o.project);
    if (o.json) console.log(JSON.stringify(r, null, 2));
    else console.log(await ship.shipReport(o.project));
    process.exit(r.blockers.length ? 2 : 0);
  }
  const print = (kind, s) => {
    if (o.json || o.jsonl || (o.quiet && kind !== 'error')) return;
    if (kind === 'text') process.stdout.write(s);
    else if (kind === 'tool') process.stdout.write(`\n${c('36', '→')} ${c('2', s)}\n`);
    else if (kind === 'toolerr') process.stdout.write(`  ${c('31', '✗')} ${c('2', s)}\n`);
    else if (kind === 'notice') process.stdout.write(`${c('2', '· ' + s)}\n`);
    else if (kind === 'error') process.stderr.write(`${c('31', 'error:')} ${s}\n`);
  };
  const onEvent = o.jsonl ? (ev) => process.stdout.write(JSON.stringify(ev) + '\n') : null;
  const sigController = new AbortController();
  const onSig = () => sigController.abort();
  process.on('SIGINT', onSig);
  process.on('SIGTERM', onSig);
  try {
    if (o.verificationOnly) {
      process.exitCode = await verifyFromCli(o, sigController);
      return;
    }
    const approve = process.stdin.isTTY && process.stderr.isTTY && !o.json && !o.jsonl && !o.quiet
      ? async (request, promptSignal) => {
        const rl = require('node:readline/promises').createInterface({ input: process.stdin, output: process.stderr });
        const summary = require('node:util').stripVTControlCharacters(String(request.summary || request.kind)).replace(/[\r\n]/g, ' ');
        try {
          const answer = await rl.question(`\nAllow ${summary}? [y/N] `, { signal: promptSignal });
          return /^y(?:es)?$/i.test(answer.trim());
        } finally { rl.close(); }
      }
      : null;
    const r = await runHeadless(o, { print, onEvent, signal: sigController.signal, approve });
    if (o.save) store.writeJson(o.save, r.session, { pretty: true, privateFile: true });
    if (o.jsonl) {
      onEvent({ type: 'done', ok: r.ok, project: r.project, seconds: r.seconds, usage: r.usage, tools: r.tools, toolErrors: r.toolErrors, changes: Object.keys(r.changes || {}), verifyFailed: r.verifyFailed, verification: r.verification, outstandingChecks: r.outstandingChecks, stoppedByLimit: r.stoppedByLimit, timedOut: r.timedOut, interrupted: r.interrupted, ts: Date.now() });
    } else if (o.json) {
      const { session, ...rest } = r;
      console.log(JSON.stringify(rest, null, 2));
    } else if (o.quiet) console.log(r.answer);
    else {
      const u = r.usage;
      console.log(`\n\n${c('2', `— ${r.seconds}s · ${r.tools} tool calls · ${u.input + u.cacheRead} in / ${u.output} out tokens${u.cost ? ` · $${u.cost.toFixed(3)}` : ''} · ${Object.keys(r.changes).length} files changed`)}`);
    }
    if (!o.json && !o.jsonl && r.verifyFailed) {
      process.stderr.write('Verification failed.\n' + r.outstandingChecks.map((issue) => `- ${issue}\n`).join(''));
    } else if (!o.json && !o.jsonl && o.requireVerification && r.verification === 'missing') {
      process.stderr.write('Changes were made without fresh verification.\n');
    }
    process.exitCode = r.interrupted ? 130 : (r.stoppedByLimit || r.timedOut) ? 3
      : r.errors.length ? 1 : !r.ok ? 2 : 0;
  } catch (e) {
    console.error(c('31', 'error: ') + e.message);
    process.exit(1);
  } finally {
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
  }
}

if (require.main === module) main();
module.exports = { main, runHeadless, parseArgs, initSessionData };
