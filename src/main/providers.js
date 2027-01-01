// @ts-check
// One interface over Claude (Anthropic) and Gemini.
// callModel() streams a turn and returns a canonical, Anthropic-shaped message:
//   { content: [blocks], raw?, model, stop_reason, stop_details, usage }
const { isGemini, isOllama, isOai, providerId } = require('./model-ids');
const { compactRepeatedReads, excerptOlderLogs, projectExecutionLedger, withLiveContext } = require('./provider-context');
const { timeoutPolicy, writingSpeed, createStreamWatchdog, sdkTransport, isRemote, transportFailureCode, DEFAULT_FIRST_TOKEN_TIMEOUT_MS, DEFAULT_STREAM_STALL_MS } = require('./provider-timeout');

// The Anthropic SDK is large (~0.7 s to load). It is required on first use, so app start-up does not pay
// for it unless a Claude model is actually called.
let _anthropic;
function anthropicSdk() { if (!_anthropic) _anthropic = require('@anthropic-ai/sdk'); return _anthropic; }

async function listAnthropicModels(apiKey, client = new (anthropicSdk().default || anthropicSdk())({ apiKey, maxRetries: 0, timeout: 15_000 })) {
  const models = new Map();
  for await (const model of client.models.list({ limit: 100 }, { signal: AbortSignal.timeout(30_000) })) {
    if (model.id) models.set(model.id, { id: model.id, label: model.display_name || model.id });
  }
  return [...models.values()];
}

// USD per million tokens. `cached`: the part of the input price that text read from the cache costs (0.1 where it is not named).
// `long`: the price of a request whose whole prompt is longer than `from` tokens.
const CLAUDE = {
  'claude-opus-5-6': { label: 'Claude Opus 5.6', in: 4, out: 20, cached: 0.05, web: true, fallback: true, ctx: 1_000_000 },
  'claude-sonnet-5-6': { label: 'Claude Sonnet 5.6', in: 2, out: 10, cached: 0.05, web: true, fallback: true, ctx: 1_000_000 },
  'claude-opus-5-5': { label: 'Claude Opus 5.5', in: 4, out: 20, cached: 0.05, web: true, fallback: true, ctx: 1_000_000 },
  'claude-sonnet-5-5': { label: 'Claude Sonnet 5.5', in: 2, out: 10, cached: 0.05, web: true, fallback: true, ctx: 1_000_000 },
  'claude-fable-5-2': { label: 'Claude Fable 5.2', in: 8, out: 40, cached: 0.025, web: true, fallback: true, ctx: 1_000_000 },
  'claude-haiku-5-5': { label: 'Claude Haiku 5.5', in: 0.1, out: 0.5, long: { from: 100_000, in: 0.5, out: 2.5 }, web: false, fallback: false, ctx: 1_000_000 },
};
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

// These models tie their thinking to the exact conversation before it, and refuse the request when that has changed. DROPs
// packs old messages and updates its instructions, so it asks the API to leave such thinking out instead.
const bindsThinking = (model) => /^claude-(?:(?:opus|sonnet|haiku)-(?:5-[5-9]|[6-9])|fable-(?:5-[1-9]|[6-9]))/.test(String(model));

const providerOf = (model, settings = undefined) => (isOllama(model) ? 'ollama' : isOai(model, settings) ? 'oai' : isGemini(model) ? 'gemini' : 'anthropic');

// ---------- Auto routing ----------
// Cheapest capable tier first; escalate when the task proves hard (failed checks, loops, errors).
const TIERS = {
  anthropic: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'],
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-4-hydrogen'],
  openai: ['openai:gpt-4.1-mini', 'openai:gpt-4.1', 'openai:gpt-5'],
  deepseek: ['deepseek:deepseek-chat', 'deepseek:deepseek-chat', 'deepseek:deepseek-reasoner'],
  ollama: ['ollama:muse-glimmer:latest', 'ollama:muse-glimmer:latest', 'ollama:muse-glimmer:latest'],
};
function familyOf(model) {
  const m = String(model || '');
  if (isOllama(m)) return 'ollama';
  const bare = m.includes(':') ? m.slice(m.indexOf(':') + 1) : m;
  if (/claude|haiku|sonnet|opus|fable/i.test(bare)) return 'anthropic';
  if (/gemini|gemma/i.test(bare)) return 'gemini';
  if (/gpt-|^(o[134])\b/i.test(bare)) return 'openai';
  if (/deepseek/i.test(bare)) return 'deepseek';
  if (/qwen/i.test(bare)) return 'qwen';
  if (/glm/i.test(bare)) return 'glm';
  if (/kimi|moonshot/i.test(bare)) return 'kimi';
  if (/grok/i.test(bare)) return 'xai';
  if (/hy4|hunyuan/i.test(bare)) return 'hunyuan';
  if (isGemini(m)) return 'gemini';
  if (isOai(m)) return providerId(m) || 'oai';
  return 'anthropic';
}
function autoProvider(settings = {}) {
  const pref = settings.autoProvider;
  if (pref === 'anthropic' && settings.hasAnthropic) return 'anthropic';
  if (pref === 'gemini' && settings.hasGemini) return 'gemini';
  if (pref === 'ollama') return 'ollama';
  if (settings.hasAnthropic) return 'anthropic';
  if (settings.hasGemini) return 'gemini';
  if (settings.ollamaEnabled) return 'ollama';
  return 'gemini';
}

function compatibleAutoModel(settings = {}) {
  const available = settings.providers || {};
  const configured = settings.oaiDefaultModel;
  if (configured && isOai(configured, settings) && available[providerId(configured)]?.enabled) return configured;
  const custom = (settings.customProviders || []).find((provider) =>
    available[provider?.id]?.enabled && Array.isArray(provider.models) && provider.models.some(Boolean));
  if (custom) return `${custom.id}:${custom.models.find(Boolean)}`;
  const builtin = ['openai', 'deepseek'].find((id) => available[id]?.enabled);
  return builtin ? TIERS[builtin][1] : null;
}
// 0 = quick question / small change, 1 = normal coding task, 2 = large or hard task.
// Words that mark a request, in English, Banglish (Bangla in Latin letters) and Bangla script. Bangla script is
// matched as plain text: \b does not see Bangla letters as word characters.
const HARD_WORDS = /\b(refactor|architecture|redesign|migrat|rewrite|concurren|race condition|deadlock|memory leak|performance|security|across the (code|repo)|entire|whole (project|codebase)|from scratch|build (an?|the) (app|system|service)|implement .{0,40}(system|engine|framework)|pura (project|code)|puro (project|code)|shob (file|module)|sob (file|module)|notun kore|gora theke)/;
const HARD_BN = ['পুরো প্রজেক্ট', 'সব ফাইল', 'নতুন করে', 'রিফ্যাক্টর', 'আর্কিটেকচার', 'নিরাপত্তা'];
const ACTION_WORDS = /\b(fix|add|implement|change|write|create|update|refactor|broken|bug|error|fail|crash|reversed|inverted|wrong|issue|not working|ulta|kaj (kore|korche|korena|kortese) ?na|kaj kore na|thik koro|thik kor|banao|bana|toiri|jog koro|add koro|lagao|bodlao|change koro|vul|bhul|somossa|problem|nosto)\b/;
const ACTION_BN = ['ঠিক কর', 'কাজ করছে না', 'কাজ করে না', 'বাগ', 'ভুল', 'সমস্যা', 'এরর', 'বানাও', 'তৈরি', 'যোগ কর', 'বদলাও', 'পরিবর্তন'];
const QUESTION_START = /^(what|why|how|where|which|explain|show|list|find|is|are|does|can|ki|keno|kivabe|kemne|kothay|kon|bolo|bujhao)\b/;
const QUESTION_BN = ['কী', 'কি ', 'কেন', 'কীভাবে', 'কিভাবে', 'কোথায়', 'কোন', 'বুঝিয়ে'];
const hasAny = (text, words) => words.some((w) => text.includes(w));

function initialTier(prompt) {
  const p = String(prompt || '').toLowerCase();
  const hard = HARD_WORDS.test(p) || hasAny(p, HARD_BN);
  const action = ACTION_WORDS.test(p) || hasAny(p, ACTION_BN);
  // Only a short plain question goes to the smallest model; one that spans modules or flows needs more.
  const trivial = (QUESTION_START.test(p) || QUESTION_BN.some((w) => p.startsWith(w)))
    && p.length < 160 && !action
    && !/\b(all|every|across|flow|architecture|whole|entire|modules|shob|sob)\b/.test(p);
  if (hard || prompt.length > 1500) return 2;
  if (trivial) return 0;
  return 1;
}
// Local models Ollama reports as installed (main.js refreshes this). Auto picks among these instead of a
// hard-coded model the user may never have pulled.
let installedOllama = [];
/** @param {{ id: string, params?: number|null, tools?: boolean|null, cloud?: boolean }[]} list */
function setInstalledOllama(list) {
  installedOllama = Array.isArray(list) ? list.filter((m) => m && typeof m.id === 'string') : [];
}

/** The local model for a tier: the user's default if it is local, else installed models from small to large. */
function ollamaModelForTier(settings = {}, tier = 1) {
  const s = /** @type {any} */ (settings);
  if (s.ollamaDefaultModel) return s.ollamaDefaultModel;
  if (isOllama(s.defaultModel || '')) return s.defaultModel;
  const usable = installedOllama.filter((m) => !m.cloud && m.tools !== false)
    .sort((a, b) => (a.params ?? 1e9) - (b.params ?? 1e9));
  if (!usable.length) return null;
  const at = Math.round((Math.max(0, Math.min(2, tier)) / 2) * (usable.length - 1));
  return usable[at].id;
}

const resolveAuto = (settings = {}, tier = 1) => {
  if (!settings.hasAnthropic && !settings.hasGemini && settings.autoProvider !== 'ollama') {
    const compatible = compatibleAutoModel(settings);
    if (compatible) return compatible;
  }
  const prov = autoProvider(settings);
  if (prov === 'ollama') {
    const local = ollamaModelForTier(settings, tier);
    if (local) return local;
  }
  return TIERS[prov][Math.max(0, Math.min(2, tier))];
};

/**
 * Resolves `'auto'` or unset model identifiers to a concrete model id based on settings.
 * Returns any already-concrete model id unchanged.
 */
function resolveConcreteModel(model, settings = {}) {
  const raw = String(model || '').trim();
  if (raw === 'fusion') {
    return selectFusionModel({ phase: 'work', tier: 1, settings });
  }
  if (raw && raw !== 'auto' && !raw.startsWith('__')) return raw;
  if (settings.autoProvider === 'fusion' || settings.fusionRouting) {
    return selectFusionModel({ phase: 'work', tier: 1, settings });
  }
  const pref = settings.autoProvider;
  if (pref === 'anthropic' && settings.hasAnthropic) return resolveAuto(settings, 1);
  if (pref === 'gemini' && settings.hasGemini) return resolveAuto(settings, 1);
  if (pref === 'ollama' && settings.ollamaEnabled) return resolveAuto(settings, 1);
  if (settings.hasAnthropic || settings.hasGemini) return resolveAuto(settings, 1);
  const compatible = compatibleAutoModel(settings);
  if (compatible) return compatible;
  if (settings.ollamaEnabled && /** @type {any} */ (settings).ollamaDefaultModel) return /** @type {any} */ (settings).ollamaDefaultModel;
  return resolveAuto(settings, 1);
}

// "error page", "bug report form", "crash screen": a word of trouble that only names a thing to build.
const TROUBLE_NAMES = /\b(?:errors?|bugs?|crash(?:es)?|fail(?:ed|ure|ures)?)[ -]+(?:pages?|screens?|messages?|handl(?:ing|ers?)|reports?|reporting|forms?|boundar(?:y|ies)|states?|logs?|logging|track(?:er|ing)|codes?|dialogs?|toasts?|banners?|alerts?|payments?|logins?|attempts?|requests?|uploads?|jobs?|orders?)\b/gi;
// "Do not fix it, explain it": what the user does not want. "They do not load" tells of trouble and stays.
const NOT_WANTED = /(^|[,.;:!\n]\s*|\b(?:please|but|and|just)\s+)(?:do not|don['’]?t|never)\s+\w+(?:\s+(?:it|this|that|them|anything|(?:the|my|any)\s+\w+))?|\b(?:fix|change|edit)\s+nothing\b/gi;
const POLITE = /^(?:(?:please|pls|hi|hey|hello|ok|okay|now|then|vai|bhai|bro|just|also|can you|could you|would you|will you|i want you to|i need you to|i want to|i need to|let['’]?s|we need to|you should)[\s,]+)*/i;
const MAKES = /^(?:add|implement|build|create|make|write|develop|design|generate|introduce|set ?up)\b/i;
const WRITES_TESTS = /^(?:add|write|create|make|generate|build|implement)\s+(?:[\w./-]+\s+){0,4}?(?:tests?|specs?|test (?:suites?|cases?)|(?:test )?coverage)(?=\s*(?:$|[.,;:!?])|\s+(?:for|to|that|which|in|of|covering|and|on|around|with|against)\b)/i;
// "Login is not working", "does nothing when I click", "shows the wrong total", "off by one"
const SYMPTOM = /(?:n['’]t|(?<!\b(?:should|must|may) )\b(?:not|dont|doesnt|wont|cant|never|no longer|stopped|stops))\s+(?:\w+ly\s+)?(?:work|load|open|show|sav|updat|respond|start|run|appear|render|display|clos|submit|send|connect|compil|build|match|chang|mov|play|click)(?:e|es|ed|ing|ning|s)?\b|\bdoes nothing\b|\bnothing happens\b|\boff by (?:one|\d+)\b|\b(?:is|are|was|were|shows?|gives?|returns?|displays?|prints?|calculates?|gets?|looks?)\s+(?:\w+\s+){0,2}?(?:wrong|incorrect|undefined|NaN)\b/i;

// "make the login work again", "make the tests pass"
const REPAIR = /^make\b[^.!?\n]*\b(?:work|pass)\b/i;
/** Classifies a user prompt into a coarse task category: what it asks for, not which words it contains. */
function inferTaskCategory(prompt = '') {
  const p = String(prompt || '').replace(NOT_WANTED, '$1 ').replace(/\b(?:not|isn['’]t) an? (?:bug|error)\b/gi, 'fine').replace(TROUBLE_NAMES, 'item')
    .replace(/\bno (?:errors?|bugs?|crash(?:es)?)\b(?=[^.!?\n]*\b(?:should|must|may)\b)/gi, 'nothing').replace(/^[\s,.;:!]+/, '').trim();
  // "MASTER PROMPT: CREATE ...": a title before the order. "Bug: create account fails" keeps its word.
  const asks = p.replace(/^(?![^\n:]*\b(?:bugs?|errors?|issues?|problems?|crash\w*|fail\w*|fix|broken|somossa)\b)[^\n:]{2,40}:\s*(?=\S)/i, (title) => (MAKES.test(p.slice(title.length)) ? '' : title)).replace(POLITE, '');
  if (WRITES_TESTS.test(asks) || /^test (?:the|my|this|it|if|whether|that)\b/i.test(asks)) return 'test';
  // "Make the login work again" is a repair; "add a page that is not shown to guests" is new work.
  if (MAKES.test(asks) && !REPAIR.test(asks) && !/\b(?:and|then|also)\s+(?:please\s+)?fix\b|[.!?\n]\s*(?:please\s+)?fix\b/i.test(asks.slice(0, 600))) return 'feature'; // far down in a long order "fix" is one point of the work
  if (/^(?:how (?:do|can|should|would) (?:i|we|you)|explain|describe)\b/i.test(asks) && !/\b(?:fix|solve|repair|debug)\b/i.test(asks)) return 'question';
  const low = p.toLowerCase();
  if (/\b(bug|fix|broken|crash|error|fail|regression|thik koro|thik kor|kaj kore na|kaj korche na|vul|bhul|somossa|nosto)\b/i.test(p)
    || hasAny(low, ['ঠিক কর', 'কাজ করছে না', 'কাজ করে না', 'বাগ', 'ভুল', 'সমস্যা', 'এরর']) || require('./turn-guards').bugInBangla(p)) return 'bugfix';
  if (/\b(refactor|clean ?up|extract|modular|rename|reorganize|gochao|gusiye)\b/i.test(p) || hasAny(low, ['রিফ্যাক্টর', 'গুছিয়ে'])) return 'refactor';
  if (SYMPTOM.test(p) || REPAIR.test(asks)) return 'bugfix';
  if (/\b(tests?|specs?|coverage|benchmark)\b/i.test(p) || hasAny(low, ['টেস্ট'])) return 'test';
  if (/\b(add|implement|build|create|feature|support|banao|bana|toiri|jog koro|lagao|lagbe(?! na))\b/i.test(p)
    || hasAny(low, ['বানাও', 'তৈরি', 'যোগ কর', 'ফিচার'])) return 'feature';
  if (QUESTION_START.test(asks.toLowerCase()) || QUESTION_BN.some((w) => low.trim().startsWith(w))) return 'question';
  // "ei code ta bujhao", "এই কোডটা কী করে?": the asking word stands at the end.
  if (/\b(?:bujhao|bujhiye|bujhaiya)\b|[,.;]\s*(?:just |only )?explain\b/i.test(p) || /বুঝাও|বোঝাও|বুঝিয়ে|(?:কী|কি) করে\s*\?/.test(p.normalize('NFC')) || /(?:কী|কি) করে\s*\?/.test(p)) return 'question';
  // "eta kivabe kaj kore?": in Bangla the question word stands in the middle. "korte parba?" is a request.
  if (/\?\s*$/.test(p) && /\b(?:kivabe|kibhabe|kemne|kemon|keno|kothay|kobe|kokhon|koto|kon|ki)\b/i.test(p) && !/\b(?:kor(?:o|te|ba|be|ben|bo|un|en)|dao|diba|dite|par(?:o|ba|be|ben))\b/i.test(p)) return 'question';
  return 'general';
}

/**
 * Scores a model candidate using historical verified pass rate and cost-per-success.
 * Higher is better; returns null when insufficient samples (< 3) exist.
 */
function scoreModelCandidate(stat) {
  if (!stat || (stat.total || 0) < 3) return null;
  const passRate = (stat.passed || 0) / stat.total;
  const costPerSuccess = stat.passed > 0 ? (stat.totalCost || 0) / stat.passed : (stat.totalCost || 1);
  return passRate * 100 - costPerSuccess * 25;
}

/**
 * Selects the lowest-cost model that maintains high verified success for the task tier,
 * using historical performance stats when available and falling back to resolveAuto().
 */
function unitCost(model) {
  if (!model || /:free$/i.test(model) || isOllama(model) || providerId(model) === 'lmstudio') return 0;
  const c = costOf(model, { input_tokens: 1_000_000, output_tokens: 250_000 });
  return c === null ? 2.5 : c;
}

/**
 * Builds the multi-provider Fusion candidate pool across all enabled model families,
 * excluding models currently on capacity/rate-limit cooldown.
 */
function fusionPool(settings = {}) {
  const now = Date.now();
  const raw = [];
  const addTiered = (family, list) => {
    list.forEach((model, idx) => {
      if (!model || (exhaustedUntil.get(model) || 0) > now) return;
      raw.push({ model, family, tier: Math.min(2, idx), cost: unitCost(model) });
    });
  };
  const explicit = Array.isArray(settings.fusionModels) ? settings.fusionModels.map((x) => String(x || '').trim()).filter(Boolean) : [];
  if (explicit.length) {
    const sorted = [...explicit].sort((a, b) => unitCost(a) - unitCost(b));
    sorted.forEach((m, i) => {
      if ((exhaustedUntil.get(m) || 0) > now) return;
      const tier = sorted.length === 1 ? 1 : i === 0 ? 0 : i === sorted.length - 1 ? 2 : 1;
      raw.push({ model: m, family: familyOf(m), tier, cost: unitCost(m) });
    });
  }
  if (settings.hasAnthropic) addTiered('anthropic', TIERS.anthropic);
  if (settings.hasGemini) addTiered('gemini', TIERS.gemini);
  const oaiProvs = settings.providers || {};
  if (oaiProvs.openai?.enabled || oaiProvs.openai?.hasKey) addTiered('openai', TIERS.openai);
  if (oaiProvs.deepseek?.enabled || oaiProvs.deepseek?.hasKey) addTiered('deepseek', TIERS.deepseek);
  const compatible = compatibleAutoModel(settings);
  if (compatible && (exhaustedUntil.get(compatible) || 0) <= now && !raw.some((candidate) => candidate.model === compatible)) {
    raw.push({ model: compatible, family: familyOf(compatible), tier: 1, cost: unitCost(compatible) });
  }
  if (!raw.length && settings.ollamaEnabled) {
    const om = /** @type {any} */ (settings).ollamaDefaultModel || TIERS.ollama[0];
    raw.push({ model: om, family: 'ollama', tier: 1, cost: 0 });
  }
  // Deduplicate by model id while keeping lowest assigned tier
  const seen = new Map();
  for (const item of raw) {
    if (!seen.has(item.model)) seen.set(item.model, item);
  }
  return [...seen.values()];
}

/**
 * Cross-provider Fusion router:
 * - phase "explore": picks lowest-cost scout (tier 0/1) for file search, grep, and log reading
 * - phase "work": picks best cost-adjusted workhorse across all enabled families
 * - phase "escalate" / "debug": breaks reasoning blind spots by switching to a DIFFERENT model family
 *   at high tier (tier 2/1) before falling back to same-family escalation.
 */
function selectFusionModel({ phase = 'work', tier = 1, currentModel = '', triedModels = new Set(), category = '', settings = {}, stats = {} } = {}) {
  const pool = fusionPool(settings);
  if (!pool.length) return resolveAuto(settings, tier);
  const tried = triedModels instanceof Set ? triedModels : new Set(Array.isArray(triedModels) ? triedModels : []);

  const scoreOf = (c) => {
    const key = category ? `${c.model}::${category}` : c.model;
    const st = stats[key] || stats[c.model];
    const hist = scoreModelCandidate(st);
    const passRate = st?.total >= 3 ? (st.passed || 0) / st.total : null;
    return { ...c, hist, passRate };
  };
  const candidates = pool.map(scoreOf);

  if (phase === 'explore') {
    const scouts = candidates.filter((c) => c.tier <= 1 && (c.passRate === null || c.passRate >= 0.7));
    const paidScouts = scouts.filter((c) => c.cost > 0);
    const list = paidScouts.length ? paidScouts : (scouts.length ? scouts : candidates);
    list.sort((a, b) => a.cost - b.cost || a.tier - b.tier);
    return list[0].model;
  }

  if (phase === 'escalate' || phase === 'debug') {
    const curFamily = currentModel ? familyOf(currentModel) : '';
    const untried = candidates.filter((c) => c.model !== currentModel && !tried.has(c.model));
    const source = untried.length ? untried : candidates.filter((c) => c.model !== currentModel);
    if (!source.length) return currentModel || candidates[candidates.length - 1].model;
    // Prefer a different family at tier >= 1 to break family-specific blind spots
    const crossHigh = source.filter((c) => curFamily && c.family !== curFamily && c.tier >= 1);
    if (crossHigh.length) {
      crossHigh.sort((a, b) => b.tier - a.tier || (b.hist ?? 50) - (a.hist ?? 50) || a.cost - b.cost);
      return crossHigh[0].model;
    }
    source.sort((a, b) => b.tier - a.tier || (b.hist ?? 50) - (a.hist ?? 50) || a.cost - b.cost);
    return source[0].model;
  }

  // phase === 'work'
  const paidCandidates = candidates.filter((c) => c.cost > 0);
  const workSource = (tier >= 1 && paidCandidates.length) ? paidCandidates : candidates;
  const minWorkTier = tier >= 2 ? 2 : Math.min(1, tier);
  const reliable = workSource.filter((c) => c.tier >= minWorkTier && c.passRate !== null && c.passRate >= 0.8);
  if (reliable.length) {
    reliable.sort((a, b) => (tier >= 2 ? (b.tier - a.tier || (b.hist ?? 0) - (a.hist ?? 0) || a.cost - b.cost) : (a.cost - b.cost || (b.hist ?? 0) - (a.hist ?? 0))));
    return reliable[0].model;
  }
  const atTier = workSource.filter((c) => c.tier === tier);
  const workPool = atTier.length ? atTier : workSource.filter((c) => c.tier >= 1);
  const finalPool = workPool.length ? workPool : workSource;
  finalPool.sort((a, b) => {
    if (a.hist !== null && b.hist !== null && Math.abs(b.hist - a.hist) > 5) return b.hist - a.hist;
    return tier >= 1 ? (b.tier - a.tier || a.cost - b.cost) : (a.cost - b.cost || b.tier - a.tier);
  });
  return finalPool[0].model;
}

function selectOptimalModel({ prompt = '', category = '', settings = /** @type {any} */ ({}), stats = {} } = {}) {
  const tier = initialTier(prompt);
  if (settings.fusionRouting || settings.autoProvider === 'fusion' || (Array.isArray(settings.fusionModels) && settings.fusionModels.length > 0)) {
    return selectFusionModel({ phase: tier === 0 ? 'explore' : 'work', tier, category, settings, stats });
  }
  if (!settings.hasAnthropic && !settings.hasGemini && settings.autoProvider !== 'ollama') {
    const compatible = compatibleAutoModel(settings);
    if (compatible) return compatible;
  }
  const prov = autoProvider(settings);
  if (prov === 'ollama') {
    const local = ollamaModelForTier(settings, tier);
    if (local) return local;
  }
  const candidates = TIERS[prov] || TIERS.gemini;
  const minIdx = tier >= 2 ? 1 : 0;
  const scored = candidates.map((m, idx) => {
    const key = category ? `${m}::${category}` : m;
    const s = stats[key] || stats[m];
    return { model: m, idx, score: scoreModelCandidate(s), passRate: s?.total ? (s.passed || 0) / s.total : null };
  }).filter((x) => x.score !== null && x.idx >= minIdx);
  if (!scored.length) return resolveAuto(settings, tier);
  // Prefer the cheapest tier within the task's minimum capability tier that achieves >= 80% verified pass rate,
  // or otherwise pick the highest score.
  const reliableAtTier = scored.find((x) => (x.passRate || 0) >= 0.8);
  if (reliableAtTier) return reliableAtTier.model;
  scored.sort((a, b) => b.score - a.score || b.idx - a.idx);
  return scored[0].model;
}
const cheapModelFor = (model, settings = {}) => {
  const prov = model === 'auto' ? autoProvider(settings) : providerOf(model, settings);
  if (prov === 'ollama') return model !== 'auto' ? model : (ollamaModelForTier(settings, 0) || TIERS.ollama[0]);
  return TIERS[prov] ? TIERS[prov][0] : model;
};
/**
 * Selects the best critic/QA model for a given worker model.
 * Prefers the strongest available model from a DIFFERENT family (cross-family),
 * falling back to same-family if only one family is configured, or unavailable if no second model exists.
 */
const criticSelectionFor = (workerModel, settings = {}, skip = /** @type {{ has: (model: string) => boolean }} */ (new Set())) => {
  const wFam = familyOf(workerModel);
  const pool = fusionPool(settings).filter((c) => c.model !== workerModel && providerOf(c.model, settings) !== 'ollama' && !skip.has(c.model));
  if (!pool.length) {
    return { model: null, workerModel, workerFamily: wFam, criticFamily: null, mode: 'unavailable' };
  }
  pool.sort((a, b) => {
    const aDiff = a.family !== wFam ? 1 : 0;
    const bDiff = b.family !== wFam ? 1 : 0;
    return (bDiff - aDiff) || (b.tier - a.tier) || (a.cost - b.cost);
  });
  const picked = pool[0];
  return {
    model: picked.model,
    workerModel,
    workerFamily: wFam,
    criticFamily: picked.family,
    mode: picked.family !== wFam ? 'cross-family' : 'same-family',
  };
};

/** Picks a cross-family critic/QA model for any worker (frontier or budget) when available. */
const criticModelFor = (workerModel, settings = {}) => criticSelectionFor(workerModel, settings).model || workerModel;
// The limit a server named when it refused a request as too long. It is the server's real setting (an own Ollama or
// llama.cpp often runs with far less than the model supports), so it beats every guess below.
// It counts for a day: the owner may give the server more, and learning it again costs one request.
const learnedContext = new Map(); // model id -> { size, at, min, minAt }
const LEARNED_FOR = 24 * 3600_000;
const stillEntry = (entry, vKey, tKey) => {
  const val = Number(entry?.[vKey]), at = Number(entry?.[tKey]);
  return val > 0 && Date.now() - at < LEARNED_FOR ? { val, at } : null;
};
const stillKnownMin = (entry) => stillEntry(entry, 'min', 'minAt')?.val || 0;
function contextLimitFrom(message) {
  const text = String(message || '');
  const hit = text.match(/context (?:size|length|window|limit)\D{0,24}(\d[\d,]{2,})/i) || text.match(/>\s*(\d[\d,]{2,})\s*(?:tokens\s*)?maximum/i);
  const limit = hit ? Number(hit[1].replace(/,/g, '')) : 0;
  return limit >= 1024 && limit <= 10_000_000 ? limit : 0;
}
function learnContextWindow(model, limit, kind = 'max') {
  if (!model || !(limit > 0)) return;
  const prev = learnedContext.get(model) || {}, now = Date.now();
  if (kind === 'min') {
    if (limit > stillKnownMin(prev)) learnedContext.set(model, { ...prev, min: limit, minAt: now });
    return;
  }
  learnedContext.set(model, { ...prev, size: limit, at: now });
}
function forgetContextWindows(match) {
  for (const id of learnedContext.keys()) if (match(id)) learnedContext.delete(id);
  require('./oai').forgetStated(match);
}
/** Tokens the model can take and whether the limit is known (user-set, stated, or learned from a refusal) rather than guessed/floored. */
const contextInfo = (model, settings = {}) => {
  const id = String(model || '');
  const own = (settings?.customProviders || []).find((p) => p?.id && id.startsWith(`${p.id}:`));
  const ownCtx = Number(own?.context) > 0 ? Number(own.context) : 0;
  const base = ownCtx ? { window: ownCtx, known: true, userSet: true } : defaultContextInfo(model, settings);
  const mem = learnedContext.get(id), disk = settings?.learnedContext?.[id];
  const uMem = stillEntry(mem, 'size', 'at'), uDisk = stillEntry(disk, 'size', 'at');
  const upper = uMem && uDisk ? (uMem.at >= uDisk.at ? uMem : uDisk) : (uMem || uDisk);
  const lMem = stillEntry(mem, 'min', 'minAt'), lDisk = stillEntry(disk, 'min', 'minAt');
  const lower = lMem && lDisk ? (lMem.val >= lDisk.val ? lMem : lDisk) : (lMem || lDisk);
  const effectiveUpper = upper && !(lower && lower.val > upper.val && lower.at > upper.at) ? upper.val : 0;
  const widened = !base.userSet && lower ? Math.max(base.window, lower.val) : base.window;
  return {
    window: effectiveUpper ? Math.min(widened, effectiveUpper) : widened,
    known: !!(base.known || effectiveUpper),
    userSet: !!base.userSet,
    proven: widened > base.window, // the size is what a request was answered at, not a guess
  };
};
const contextWindow = (model, settings = {}) => contextInfo(model, settings).window;
/** From how many tokens a chat is summarized. An unknown limit is tried one step above what was answered: a refusal is caught and learned. */
const compactFrom = (model, settings = {}) => {
  const { window, known, proven } = contextInfo(model, settings);
  return Math.min(settings?.compactAt || 180000, Math.floor(window * (!known && proven ? 1.25 : 0.75)));
};
const defaultContextInfo = (model, settings) => {
  const raw = String(model || '');
  if (raw.startsWith('lmstudio:')) {
    const v = Number(settings?.lmstudioCtx || settings?.oaiCtx) || 0;
    return { window: v || 32_768, known: v > 0, userSet: v > 0 };
  }
  const prov = providerOf(model, settings);
  if (prov === 'ollama') {
    const req = Number(settings?.ollamaCtx) || 0;
    const requested = req > 0 ? req : require('./ollama').autoCtx();
    return { window: isRemote(settings.ollamaUrl) ? requested : require('./ollama').effectiveCtx(model, requested), known: true, userSet: req > 0 };
  }
  if (prov === 'anthropic') return { window: CLAUDE[model]?.ctx || 200_000, known: true, userSet: false };
  if (prov === 'gemini') return { window: 1_000_000, known: true, userSet: false };
  const bare = raw.replace(/^(?:oai|openai):/, '').toLowerCase();
  if (settings?.oaiCtx) return { window: Number(settings.oaiCtx) || 65_536, known: Number(settings.oaiCtx) > 0, userSet: Number(settings.oaiCtx) > 0 };
  const stated = require('./oai').statedContext.get(raw);
  if (stated) return { window: stated, known: true, userSet: false };
  if (/deepseek/.test(bare)) return { window: 65_536, known: true, userSet: false };
  if (/^(?:gpt-4\.1|gpt-5)/.test(bare)) return { window: 1_000_000, known: true, userSet: false };
  if (/^(?:o1|o3|o4)/.test(bare)) return { window: 200_000, known: true, userSet: false };
  if (/^gpt-4o/.test(bare)) return { window: 128_000, known: true, userSet: false };
  return { window: 65_536, known: false, userSet: false };
};

const MODEL_PRICES = {
  'gemini-4-hydrogen': { in: 1.25, out: 5 },
  'gemini-3.8-flash': { in: 0.3, out: 1.2 },
  'gemini-3.6-flash': { in: 0.15, out: 0.6 },
  'gemini-3.5-flash': { in: 0.15, out: 0.6 },
  'gemini-3.5-flash-lite': { in: 0.075, out: 0.3 },
  'gemini-3.1-flash-lite': { in: 0.075, out: 0.3 },
  'gpt-5': { in: 2, out: 8 },
  'gpt-4.1-mini': { in: 0.4, out: 1.6 },
  'gpt-4.1': { in: 2, out: 8 },
  'gpt-4o-mini': { in: 0.15, out: 0.6 },
  'gpt-4o': { in: 2.5, out: 10 },
  o3: { in: 2, out: 8 },
  'o4-mini': { in: 1.1, out: 4.4 },
  'deepseek-chat': { in: 0.27, out: 1.1 },
  'deepseek-reasoner': { in: 0.55, out: 2.19 },
  'deepseek/deepseek-v4-flash': { in: 0.09, out: 0.18 },
  'deepseek/deepseek-v4.1-flash-1017': { in: 0.036, out: 0.5 },
  'deepseek/deepseek-chat': { in: 0.27, out: 1.1 },
  'qwen/qwen3.7-flash': { in: 0.03, out: 0.13 },
  'google/gemini-2.5-flash-lite': { in: 0.1, out: 0.4 },
};
const PRICE_PREFIXES = Object.entries(MODEL_PRICES).sort((a, b) => b[0].length - a[0].length);

function costOf(model, u) {
  if (!model || isOllama(model) || providerId(model) === 'lmstudio') return 0;
  if (typeof u?.cost === 'number' && Number.isFinite(u.cost)) return u.cost;
  const bare = model.includes(':') ? model.slice(model.indexOf(':') + 1) : model;
  const p = CLAUDE[model] || MODEL_PRICES[bare] || PRICE_PREFIXES.find(([k]) => bare.startsWith(k))?.[1];
  if (!p) return null;
  const fresh = u?.input_tokens || 0, read = u?.cache_read_input_tokens || 0, written = u?.cache_creation_input_tokens || 0;
  const rate = p.long && fresh + read + written > p.long.from ? p.long : p;
  return (fresh * rate.in + (u?.output_tokens || 0) * rate.out + read * rate.in * (p.cached ?? 0.1) + written * rate.in * 1.25) / 1e6;
}

// Strip provider-private data so a transcript is valid for the Anthropic API.
function anthropicMessages(messages) {
  return messages.map((m) => {
    if (typeof m.content === 'string') return { role: m.role, content: m.content };
    const content = m.content
      .filter((b) => !(b.type === 'thinking' && !b.signature))
      .map((b) => Object.fromEntries(Object.entries(b).filter(([k]) => !k.startsWith('_'))));
    return { role: m.role, content: content.length ? content : [{ type: 'text', text: '(no content)' }] };
  });
}

function anthropicClient(deps, timeouts) {
  const key = deps.getApiKey();
  if (!key) throw Object.assign(new Error('Claude is not connected. Add its API key in Settings, or pick another model: Ollama, LM Studio, your own server or another provider.'), { needsKey: true });
  const AnthropicCtor = /** @type {any} */ (anthropicSdk()).default || /** @type {any} */ (anthropicSdk());
  return new AnthropicCtor({ apiKey: key, maxRetries: 0, timeout: timeouts.requestTimeoutMs, ...sdkTransport(timeouts) });
}

const DEFAULT_RETRY_BUDGET_MS = 30_000;

async function anthropicTurn({ model, system, stableSystem = '', liveContext = '', messages, tools, effort, signal, emit: rawEmit, deps, state, web = true, maxOutputTokens = 64000, firstTokenTimeoutMs, streamStallMs, timeouts = undefined, onModel, observe = undefined, _client }) {
  // A Claude id that is not in the table yet (a newer release) is a current model: give it thinking, effort and
  // the long output limit instead of the 4,096-token legacy path.
  const m = CLAUDE[model] || (/^claude-(?:opus|sonnet|fable|haiku)-[5-9]/.test(String(model)) ? { web: !/haiku/.test(model), fallback: false } : null);
  const st = deps?.getSettings?.() || {};
  const plan = timeouts || timeoutPolicy({ provider: 'anthropic', model, settings: st, overrides: { firstTokenTimeoutMs, streamStallMs }, system, messages });
  const client = _client || anthropicClient(deps, plan);
  let emitted = false;
  const emit = (t, p) => {
    if (/delta|block-start/.test(t)) emitted = true;
    rawEmit?.(t, p);
  };
  for (; ;) {
    const serverWeb = web && m?.web && !state.compat;
    // Claude has its own server-side web_search/web_fetch; drop the client-side tool of the same
    // name so the request never carries two tools called "web_search".
    const toolList = tools.filter((t) => !(serverWeb && (t.name === 'web_search' || t.name === 'web_fetch'))).map((t) => m && !state.compat ? { ...t, eager_input_streaming: true } : t);
    if (serverWeb) {
      toolList.push({ type: 'web_search_20260209', name: 'web_search', max_uses: 8 });
      toolList.push({ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 8 });
    }
    // Pin the reusable tools and system prefix even when the live message
    // changes. Automatic caching can also retain the growing conversation.
    const caching = m && !state.compat;
    const cacheControl = /** @type {const} */ ({ type: 'ephemeral' });
    const cachedText = stableSystem || system;
    const cachedBlocks = caching && cachedText
      ? [{ type: 'text', text: cachedText, cache_control: cacheControl }, ...(stableSystem && liveContext ? [{ type: 'text', text: `# Model handoff\n<session_state>\n${liveContext}\n</session_state>` }] : [])]
      : (stableSystem || system);
    const binds = m && !state.compat && bindsThinking(model);
    const betas = [...(caching && m.fallback ? ['server-side-fallback-2026-07-01'] : []), ...(binds ? ['thinking-binding-controls-2026-08-01'] : [])];
    const p = {
      model, max_tokens: Math.min(m ? 64000 : 4096, maxOutputTokens),
      system: cachedBlocks,
      messages: anthropicMessages(messages), tools: toolList,
      ...(m ? { thinking: state.compat ? { type: 'adaptive' } : { type: 'adaptive', display: 'summarized', ...(binds ? { block_binding: { prefix_mismatch_behavior: 'drop_block' } } : {}) }, output_config: { effort: EFFORTS.includes(effort) ? effort : 'medium' } } : {}),
      ...(caching ? { cache_control: cacheControl, ...(m.fallback ? { fallbacks: 'default' } : {}) } : {}),
      ...(betas.length ? { betas } : {}),
    };
    if (!toolList.length) delete p.tools;
    const watchdog = createStreamWatchdog({ ...plan, signal, observe, onHeaders: () => onModel?.({ model, phase: 'waiting' }) });
    try {
      const stream = client.beta.messages.stream(p, { signal: watchdog.signal, timeout: plan.requestTimeoutMs });
      for await (const ev of stream) {
        if (ev.type === 'message_start') watchdog.onHeaders();
        if (ev.type === 'content_block_delta' && (ev.delta?.text || ev.delta?.thinking || ev.delta?.partial_json)) watchdog.onChunk();
        if (ev.type === 'content_block_start' && (ev.content_block?.text || ev.content_block?.thinking || ['tool_use', 'server_tool_use', 'web_search_tool_result', 'web_fetch_tool_result'].includes(ev.content_block?.type))) watchdog.onChunk();
        if (ev.type === 'message_start' && ev.message?.model) {
          onModel?.({ model, reportedModel: ev.message.model, phase: 'waiting' });
        } else if (ev.type === 'content_block_start') {
          const b = ev.content_block;
          if (b.type === 'fallback' && b.to?.model) onModel?.({ model, reportedModel: b.to.model, phase: 'streaming' });
          const payload = { index: ev.index, blockType: b.type, name: b.name, id: b.id };
          if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) payload.results = b.content.slice(0, 8).map((r) => ({ title: r.title, url: r.url }));
          emit('block-start', payload);
        } else if (ev.type === 'content_block_delta') {
          const d = ev.delta;
          if (d.type === 'text_delta') emit('text-delta', { index: ev.index, text: d.text });
          else if (d.type === 'thinking_delta') emit('thinking-delta', { index: ev.index, text: d.thinking });
          else if (d.type === 'input_json_delta') emit('input-delta', { index: ev.index, partial: d.partial_json });
        } else if (ev.type === 'content_block_stop') emit('block-stop', { index: ev.index });
      }
      const msg = await stream.finalMessage();
      watchdog.signal.throwIfAborted();
      watchdog.complete({ cachedInputTokens: msg.usage?.cache_read_input_tokens });
      for (const b of msg.content) if (b.type === 'fallback') emit('notice', { message: `${b.from?.model} declined; continued on ${b.to?.model}.` });
      return { content: msg.content, model, reportedModel: msg.content.filter((b) => b.type === 'fallback').at(-1)?.to?.model || msg.model, stop_reason: msg.stop_reason, stop_details: msg.stop_details, usage: msg.usage || {} };
    } catch (err) {
      if (watchdog.stalled) {
        const se = watchdog.toError(model);
        if (emitted) se.partialStream = true;
        throw se;
      }
      if (emitted && err && typeof err === 'object') err.partialStream = true;
      const compatibilityIssue = /\b(?:cache_control|eager_input_streaming|output_config|adaptive thinking|server.side.fallback|web_search|web_fetch|block_binding|thinking-binding-controls\S*)\b/i.test(err?.message || '');
      if (!signal?.aborted && !emitted && compatibilityIssue && err instanceof anthropicSdk().BadRequestError && !state.compat) {
        state.compat = true;
        emit('notice', { internal: true, message: 'The API rejected an advanced option; retrying in compatibility mode.' });
        continue;
      }
      throw err;
    } finally {
      watchdog.cleanup();
    }
  }
}

// ---- Fallback chain across providers ------------------------------------------------------------
// settings.fallbackModels (e.g. free models on other providers, then a local model) is tried in order
// when the chosen model is out of quota, rate-limited, out of credit or unreachable. A model that ran
// out is skipped for a while so later turns go straight to one that works.
const exhaustedUntil = new Map();
const modelHealth = new Map(); // model -> { calls, successes, failures, outages, totalLatencyMs, consecutiveFailures, lastStatus, lastErrorAt, lastOkAt }

function recordModelHealth(model, { ok = false, latencyMs = 0, err = null, metrics = null } = {}) {
  if (!model) return;
  const cur = modelHealth.get(model) || {
    calls: 0, successes: 0, failures: 0, outages: 0, totalLatencyMs: 0,
    consecutiveFailures: 0, lastStatus: null, lastErrorAt: 0, lastOkAt: 0,
  };
  cur.calls++;
  cur.totalLatencyMs += Math.max(0, Number(latencyMs) || 0);
  if (ok) {
    cur.successes++;
    cur.consecutiveFailures = 0;
    cur.lastStatus = 200;
    cur.lastOkAt = Date.now();
    if (metrics) {
      cur.telemetry ||= {};
      for (const [key, value] of Object.entries(metrics)) {
        if (Number.isFinite(value) && value >= 0) cur.telemetry[key] = cur.telemetry[key] === undefined
          ? value : Math.round((cur.telemetry[key] * 0.75 + value * 0.25) * 10) / 10;
      }
    }
  } else {
    cur.failures++;
    cur.consecutiveFailures++;
    cur.lastStatus = err?.status ?? null;
    cur.lastErrorAt = Date.now();
    cur.lastFailure = failureKind(err);
    if (isCapacityError(err) && err?.code !== 'ESTREAMSTALL') cur.outages++;
  }
  modelHealth.set(model, cur);
  if (modelHealth.size > 100) modelHealth.delete(modelHealth.keys().next().value);
}

function getModelHealth(model) {
  const cur = modelHealth.get(model);
  if (!cur) return null;
  return { ...cur, avgLatencyMs: cur.calls ? Math.round(cur.totalLatencyMs / cur.calls) : 0 };
}

function getProviderHealthSummary() {
  const out = {};
  for (const [m, cur] of modelHealth) {
    out[m] = { ...cur, avgLatencyMs: cur.calls ? Math.round(cur.totalLatencyMs / cur.calls) : 0 };
  }
  return out;
}
function failureKind(error) {
  const message = String(error?.message || '');
  if (error?.code === 'ESTREAMSTALL') return error.phase || 'timeout';
  if (transportFailureCode(error) === 'UND_ERR_CONNECT_TIMEOUT') return 'connection';
  if (require('./oai').tunnelOffline(error)) return 'gateway-or-tunnel';
  if (error?.needsKey || [401, 403].includes(error?.status)) return 'authentication';
  if (/context.{0,24}(length|limit|window|overflow|size)|too many tokens|prompt is too long/i.test(message)) return 'context-overflow';
  if (error?.status === 429) return 'rate-limit';
  if ([520, 521, 522, 523, 524, 525, 526, 530].includes(error?.status)) return 'gateway-or-tunnel';
  if ([500, 502, 503, 504, 529].includes(error?.status)) return 'overload-or-outage';
  if (error?.status === 0 || /ECONN|ENOTFOUND|EAI_AGAIN|socket|network|fetch failed/i.test(message)) return 'network';
  return 'request-rejected';
}

function isCapacityError(e) {
  const msg = String(e?.message || e);
  if (['authentication', 'context-overflow'].includes(failureKind(e))) return false;
  return [0, 402, 408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 529, 530].includes(e?.status)
    || e?.code === 'ESTREAMSTALL'
    || /quota|rate.?limit|credits?|overloaded|busy|unavailable|cannot reach|ECONNREFUSED|timed? ?out|no response|stream stalled/i.test(msg);
}
function cooldownMs(e) {
  return /daily|per.?day|credits?|\b402\b|insufficient_quota|billing/i.test(String(e?.message || e)) || e?.status === 402 ? 6 * 3600_000 : 2 * 60_000;
}

// A short outage (overloaded, 5xx, dropped connection, a per-minute rate limit) should not end the turn.
// Retried only when nothing has streamed yet, so the user never sees a reply twice. Quota and credit
// errors are not retried here: they go to the fallback chain.
const RETRY_DELAYS = [2000, 6000];
// The user's own server restarts, or its tunnel does: back within a minute or so, and no other model can take over.
const OFFLINE_DELAYS = [3000, 7000, 15_000, 30_000, 30_000];
const OFFLINE_BUDGET_MS = 110_000;
function retryAfterMs(e) {
  const getH = (h, k) => (h && typeof h.get === 'function' ? h.get(k) : h?.[k]);
  const raw = e?.retryAfterMs ?? getH(e?.headers, 'retry-after') ?? getH(e?.response?.headers, 'retry-after');
  if (raw == null || raw === '') return null;
  const num = Number(raw);
  if (Number.isFinite(num) && num >= 0) return Math.min(30_000, Math.round(num * (e?.retryAfterMs != null ? 1 : 1000)));
  const dt = Date.parse(String(raw));
  if (Number.isFinite(dt)) return Math.min(30_000, Math.max(0, dt - Date.now()));
  return null;
}
function isTransientError(e) {
  const msg = String(e?.message || e);
  if (/quota|daily|per.?day|credits?|billing|api.?key|unauthori[sz]ed|invalid|too many requests|persistent/i.test(msg) || [400, 401, 402, 403, 404].includes(e?.status)) return false;
  return ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET', 'EAI_AGAIN', 'EINCOMPLETESTREAM'].includes(transportFailureCode(e))
    || [408, 429, 500, 502, 503, 504, 520, 522, 523, 524, 529].includes(e?.status)
    || e?.code === 'ESTREAMSTALL'
    || /overloaded|temporarily|try again|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|network|terminated|timed? ?out|no response|stream stalled/i.test(msg);
}
/**
 * Detects degenerate token repetition loops in streamed output (e.g. a 35–450 char block
 * repeated 4+ times consecutively at the tail; 8+ times in thinking, which may go over a thing more often). Returns { repeated: true, prefixLen } or null.
 */
function detectRepetitionLoop(text, times = 4) {
  const s = String(text || '');
  if (s.length < 160) return null;
  const from = Math.max(0, s.length - 2400), size = s.length - from;
  // For each length of a unit: how far back does the text equal itself, shifted by that length? Almost always the first
  // comparison ends it. This runs for every piece of a streamed answer; as a regular expression it took 10 ms each time.
  for (let unit = 35; unit <= 450 && unit * times <= size; unit++) {
    let same = 0;
    while (s.length - 1 - same - unit >= from && s.charCodeAt(s.length - 1 - same) === s.charCodeAt(s.length - 1 - same - unit)) same++;
    if (same < unit * (times - 1)) continue;
    // A long line of dashes in a drawing is no loop of thoughts.
    if (times > 4 && !/\p{L}/u.test(s.slice(-unit))) return null;
    // Keep one copy of the repeated unit so the message stays readable, strip the rest.
    const copies = Math.floor(same / unit) + 1;
    return { repeated: true, keepUpTo: s.length - (copies - 1) * unit };
  }
  return null;
}

/**
 * The server itself could not read the tool call its model wrote ("500 parse Glimmer call to write_file: ...", Ollama's
 * "error parsing tool call"). The server is well and the model wrote badly: waiting helps nothing, saying so does.
 */
function unreadableCall(e) {
  if (e?.status && e.status < 500) return false;
  return /\b(?:pars(?:e|ing)|unmarshal\w*|malformed|invalid)\b[^\n]{0,60}\b(?:tool|function)[ _-]?calls?\b|\bparse \w+ call to \w+/i.test(String(e?.message || ''));
}

async function callWithRetry(opts) {
  const st = opts.deps?.getSettings?.() || {};
  const explicitDelays = Array.isArray(opts.retryDelays);
  let delays = explicitDelays ? opts.retryDelays : RETRY_DELAYS;
  let budgetMs = Math.max(0, Number(opts.maxRetryBudgetMs ?? st.retryBudgetMs ?? DEFAULT_RETRY_BUDGET_MS));
  const startedAt = opts.retryStartedAt ?? Date.now();
  const callFn = opts._callOne || callOne;

  for (let attempt = 0; ; attempt++) {
    let streamed = false;
    let streamText = '';
    let loopHit = null;
    let thought = '', thoughtSeen = 0;
    const attemptStart = Date.now();
    const loopAc = new AbortController();
    const onParentAbort = () => loopAc.abort();
    if (opts.signal?.aborted) loopAc.abort();
    else opts.signal?.addEventListener?.('abort', onParentAbort, { once: true });

    const emit = (type, p) => {
      if (loopHit) return;
      if (!streamed && /delta|block-start/.test(type)) {
        streamed = true;
        opts.onModel?.({ model: opts.model, phase: 'streaming' });
      }
      if (type === 'text-delta' && p?.text) {
        streamText += p.text;
        const hit = detectRepetitionLoop(streamText);
        if (hit) {
          loopHit = hit;
          opts.emit?.('notice', { internal: true, message: `Stopped runaway repetition loop from ${opts.model}.` });
          loopAc.abort();
          return;
        }
      }
      if (type === 'thinking-delta' && p?.text) {
        // Nobody sees where a model that thinks in circles stops: without this it goes on up to the output limit.
        thought = (thought + p.text).slice(-2400);
        thoughtSeen += p.text.length;
        if (thoughtSeen >= 400) {
          thoughtSeen = 0;
          if (detectRepetitionLoop(thought, 8)) {
            loopHit = { repeated: true, keepUpTo: streamText.length };
            opts.emit?.('notice', { internal: true, message: `Stopped runaway repetition in the thinking of ${opts.model}.` });
            loopAc.abort();
            return;
          }
        }
      }
      opts.emit?.(type, p);
    };
    try {
      if (!opts.signal?.aborted) opts.onModel?.({ model: opts.model, phase: 'requesting' });
      loopAc.signal.throwIfAborted();
      let metrics;
      const res = await callFn({ ...opts, signal: loopAc.signal, emit, observe: (snapshot) => { metrics = snapshot; } });
      loopAc.signal.throwIfAborted();
      if (metrics && metrics.generationTokensPerSecond === undefined) {
        const speed = writingSpeed(metrics, res.usage?.output_tokens);
        if (speed) metrics.generationTokensPerSecond = speed;
      }
      recordModelHealth(opts.model, { ok: true, latencyMs: Date.now() - attemptStart, metrics });
      return res;
    } catch (e) {
      if (loopHit && !opts.signal?.aborted) {
        const clean = streamText.slice(0, loopHit.keepUpTo).trimEnd();
        return {
          content: [{ type: 'text', text: `${clean}\n\n[DROPs stopped a model repetition loop.]`.trim() }],
          looped: true,
          model: opts.model,
          stop_reason: 'end_turn',
          usage: {},
        };
      }
      if (opts.signal?.aborted) throw opts.signal.reason || e;
      recordModelHealth(opts.model, { ok: false, latencyMs: Date.now() - attemptStart, err: e });
      if (streamed && e && typeof e === 'object') e.partialStream = true;
      const offline = require('./oai').tunnelOffline(e);
      if (offline && !explicitDelays && !opts.hasFallback && opts.maxRetryBudgetMs == null && st.retryBudgetMs == null) {
        delays = OFFLINE_DELAYS; budgetMs = OFFLINE_BUDGET_MS;
      }
      const elapsed = Date.now() - startedAt;
      const remainingBudget = budgetMs - elapsed;
      const baseWait = attempt < delays.length ? delays[attempt] : Infinity;
      const ra = retryAfterMs(e);
      const jittered = explicitDelays ? baseWait : Math.round(baseWait * (0.75 + Math.random() * 0.5));
      const rawWait = ra != null ? Math.max(ra, explicitDelays ? baseWait : 0) : jittered;
      // Waiting for a server that never answered uses up the whole retry budget by itself. It still gets one more try,
      // unless another model is ready to take over or the caller set its own limits.
      const tryOnceMore = attempt === 0 && e?.noReply && elapsed < 100_000 && !explicitDelays && !opts.hasFallback
        && opts.maxRetryBudgetMs == null && st.retryBudgetMs == null;
      if (opts.signal?.aborted || streamed || e?.partialStream || attempt >= delays.length || unreadableCall(e) || !(offline || isTransientError(e))
        || (!tryOnceMore && (remainingBudget <= 0 || rawWait > remainingBudget))) {
        throw e;
      }
      const wait = rawWait;
      opts.onModel?.({ model: opts.model, phase: 'retrying' });
      opts.emit?.('notice', { transient: true, message: `${opts.model}: ${offline ? 'the server is offline' : String(e.message || e).split('\n')[0].slice(0, 100)}. Trying again in ${(wait / 1000).toFixed(wait >= 1000 ? 0 : 1)}s…` });
      await new Promise((resolve) => {
        const onAbort = () => { clearTimeout(t); resolve(undefined); };
        const t = setTimeout(() => {
          opts.signal?.removeEventListener?.('abort', onAbort);
          resolve(undefined);
        }, wait);
        opts.signal?.addEventListener?.('abort', onAbort, { once: true });
      });
      if (opts.signal?.aborted) throw e;
    } finally {
      opts.signal?.removeEventListener?.('abort', onParentAbort);
    }
  }
}

async function callModel(opts) {
  const startedAt = Date.now();
  const ledger = opts.executionLedger;
  const ledgerSections = ledger?.sections
    ? (ledger.inline ? { ...ledger.sections, 'recent inline answers': ledger.inline } : ledger.sections)
    : null;
  const projected = ledgerSections && opts.stableSystem
    ? projectExecutionLedger(opts.messages || [], ledgerSections, ledger.projection, {
        maxChars: ledger.maxChars,
        workspaceContext: ledger.workspaceContext,
        smallWindowChars: ledger.smallWindowChars,
      })
    : null;
  const reads = compactRepeatedReads(projected || opts.messages || []);
  const logs = opts.tools?.some((tool) => tool.name === 'read_tool_output')
    ? excerptOlderLogs(reads.messages) : { messages: reads.messages, savedChars: 0 };
  let result;
  try {
    result = await callWithFallback({
      ...opts,
      ...(projected ? { system: opts.stableSystem, liveContext: '' } : {}),
      messages: logs.messages,
    });
    return result;
  } finally {
    const usage = result?.usage || {};
    const { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens } = usage;
    const metered = [input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens]
      .some((count) => Number.isFinite(count) && count > 0) || Number.isFinite(usage.cost);
    const model = result?.model || opts.model;
    require('./logger').info('model-usage', 'Model request finished', {
      activity: opts.activity || 'Model response', workload: opts.workload || 'utility',
      sessionId: opts.sessionId, turnIndex: opts.turnIndex,
      requestedModel: opts.model, model, reportedModel: result?.reportedModel,
      durationMs: Date.now() - startedAt, status: result ? 'completed' : opts.signal?.aborted ? 'aborted' : 'failed',
      metered, input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens,
      costUsd: metered ? costOf(model, usage) : null,
      repeatedReadCharsSaved: reads.savedChars, olderLogCharsSaved: logs.savedChars,
    });
  }
}

async function callWithFallback(opts) {
  const st = opts.deps?.getSettings?.() || {};
  const fusionFallbacks = (st.fusionRouting || st.autoProvider === 'fusion' || (Array.isArray(st.fusionModels) && st.fusionModels.length > 0))
    ? fusionPool(st).map((c) => c.model)
    : [];
  const fallbacks = [...new Set([...(st.fallbackModels || []), ...fusionFallbacks])].filter((m) => m && m !== opts.model);
  if (!fallbacks.length) return callWithRetry(opts);
  const chain = [opts.model, ...fallbacks].filter((model) => (exhaustedUntil.get(model) || 0) <= Date.now()).slice(0, 3);
  if (!chain.length) chain.push(opts.model);
  const retryStartedAt = Date.now();
  let lastErr;
  for (let i = 0; i < chain.length; i++) {
    const model = chain[i], last = i === chain.length - 1;
    try {
      const res = await callWithRetry({ ...opts, model, retryStartedAt, hasFallback: true });
      if (!res.model) res.model = model;
      return res;
    } catch (e) {
      // Never fall back after partial content or tool_use blocks were already streamed to the caller
      if (opts.signal?.aborted || e?.partialStream || unreadableCall(e) || !isCapacityError(e) || last) throw e;
      lastErr = e;
      if (e?.code !== 'ESTREAMSTALL') exhaustedUntil.set(model, Date.now() + cooldownMs(e));
      opts.emit?.('notice', { message: `${model}: ${String(e.message).split('\n')[0].slice(0, 120)} — falling back to ${chain[i + 1]}.` });
    }
  }
  throw lastErr || new Error('No model in the fallback chain could answer.');
}

async function callOne(opts) {
  const st = opts.deps?.getSettings?.() || {};
  if (st.maxCostPerTask > 0 && costOf(opts.model, {}) === null) {
    throw Object.assign(new Error(`Cost budget cannot be enforced because pricing for ${opts.model} is unknown.`), { status: 400 });
  }
  // Outer callWithRetry owns bounded exponential backoff + jitter + Retry-After; avoid nested retry multiplication.
  const transport = providerOf(opts.model, st);
  const provider = transport === 'oai' ? providerId(opts.model) : transport;
  const baseURL = transport === 'oai' ? require('./oai').endpoint(provider, st, () => null).baseURL
    : transport === 'ollama' ? (st.ollamaUrl || 'http://localhost:11434') : '';
  const timeouts = timeoutPolicy({ provider, model: opts.model, baseURL, settings: st, overrides: opts,
    history: getModelHealth(opts.model)?.telemetry, system: opts.system, messages: opts.messages, maxOutputTokens: opts.maxOutputTokens });
  opts = { ...opts, timeouts };
  const innerRetryBudgetMs = 0;
  if (transport === 'oai') {
    const chatOnly = opts.deps.getModelCapabilities?.(opts.model)?.tools === false;
    const chatNote = '\n\nThe selected model can answer chat questions. It has no tools in this turn, so explain any actions you cannot perform and report only results provided in the conversation.';
    return require('./oai').streamTurn({
      ...opts,
      ...(chatOnly ? { tools: [], system: `${opts.system}${chatNote}`, ...(opts.stableSystem ? { stableSystem: `${opts.stableSystem}${chatNote}` } : {}) } : {}),
      settings: st,
      getKey: (id) => opts.deps.getProviderKey?.(id),
      maxRetryBudgetMs: innerRetryBudgetMs,
    });
  }
  if (transport === 'ollama') {
    return require('./ollama').streamTurn({
      ...opts,
      baseUrl: (st.ollamaUrl || 'http://localhost:11434').replace(/\/+$/, ''),
      numCtx: contextWindow(opts.model, st),
      effort: opts.effort,
    });
  }
  if (transport === 'gemini') {
    const apiKey = opts.deps.getGeminiKey();
    if (!apiKey) throw Object.assign(new Error('No Gemini API key set. Open Settings and add one.'), { needsKey: true });
    return require('./gemini').streamTurn({
      ...opts,
      ...withLiveContext(opts.system, opts.messages, opts.stableSystem, opts.liveContext),
      liveContext: '',
      apiKey,
      getApiVersion: (model) => opts.deps.getModelCapabilities?.(model)?.apiVersion,
      maxRetryBudgetMs: innerRetryBudgetMs,
    });
  }
  return anthropicTurn({ ...opts, ...withLiveContext(opts.system, opts.messages, opts.stableSystem, opts.liveContext), liveContext: '' });
}

// Plain, tool-less completion (summaries, commit messages). Returns text.
async function complete({ model, system, prompt, deps, signal = new AbortController().signal, effort = undefined,
  onModel = undefined, onUsage = undefined, activity = 'Completion', sessionId = undefined, turnIndex = undefined, workload = undefined }) {
  const settings = deps?.getSettings?.() || {};
  const useModel = resolveConcreteModel(model, settings);
  const eff = effort !== undefined ? effort : (providerOf(useModel, settings) === 'ollama' ? false : 'low');
  const res = await callModel({
    model: useModel, activity, sessionId, turnIndex, workload, system,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], tools: [],
    effort: eff, signal, onModel, emit: () => { }, deps, state: { compat: false }, web: false,
  });
  if (res.model || res.reportedModel) onModel?.({ model: res.model || useModel, reportedModel: res.reportedModel, phase: 'streaming' });
  onUsage?.(res.usage, res.model || useModel);
  return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
}

// Low-stakes utilities can use a cheaper model in the selected provider. Keep
// the original model available if the cheaper model fails or returns no text.
async function completeEconomy(opts, completeRequest = complete) {
  const model = cheapModelFor(opts.model, opts.deps?.getSettings?.());
  if (model && model !== opts.model) {
    try {
      const text = await completeRequest({ ...opts, model });
      if (text) return text;
    } catch (error) {
      if (opts.signal?.aborted) throw error;
    }
  }
  return completeRequest(opts);
}

function friendlyError(err, model, settings = undefined) {
  const msg = err?.message || String(err);
  if (err?.code === 'ESTREAMSTALL') return { message: msg };
  if (transportFailureCode(err) === 'UND_ERR_CONNECT_TIMEOUT') return { message: 'Timed out connecting to the provider.' };
  const prov = providerOf(model, settings);
  if (prov === 'oai') { const f = require('./oai').friendly(err, model, settings); if (f) return f; }
  if (prov === 'ollama') { const f = require('./ollama').friendly(err, model); if (f) return f; }
  if (err instanceof anthropicSdk().AuthenticationError) return { message: 'Invalid Anthropic API key. Open Settings to update it.', needsKey: true };
  if (err instanceof anthropicSdk().RateLimitError) return { message: 'Rate limited by the Anthropic API. Wait a moment and send again.' };
  if (err instanceof anthropicSdk().APIConnectionError) return { message: 'Could not reach the Anthropic API. Check your internet connection.' };
  if (prov === 'gemini' && err?.status) {
    if (err.status === 429) return { message: msg };
    if (err.status === 401 || err.status === 403 || /API_KEY|API key/i.test(msg)) return { message: `The Gemini API key was rejected (HTTP ${err.status}: ${msg.slice(0, 200)}). Open Settings to update it.`, needsKey: true };
    return { message: `Gemini API error ${err.status}: ${msg.slice(0, 400)}` };
  }
  return { message: msg, needsKey: !!err?.needsKey };
}

module.exports = { contextLimitFrom, learnContextWindow, forgetContextWindows, failureKind, setInstalledOllama, ollamaModelForTier, listAnthropicModels, TIERS, familyOf, unitCost, fusionPool, selectFusionModel, autoProvider, initialTier, inferTaskCategory, resolveAuto, resolveConcreteModel, scoreModelCandidate, selectOptimalModel, cheapModelFor, criticModelFor, criticSelectionFor, CLAUDE, EFFORTS, providerOf, contextInfo, contextWindow, compactFrom, costOf, callModel, callWithRetry, unreadableCall, detectRepetitionLoop, retryAfterMs, recordModelHealth, getModelHealth, getProviderHealthSummary, anthropicTurn, createStreamWatchdog, DEFAULT_FIRST_TOKEN_TIMEOUT_MS, DEFAULT_STREAM_STALL_MS, DEFAULT_RETRY_BUDGET_MS, complete, completeEconomy, friendlyError, isGemini, isCapacityError, isTransientError, exhaustedUntil };
