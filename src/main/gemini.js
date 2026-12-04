// Gemini provider: converts DROPs' canonical (Anthropic-shaped) transcript to
// Gemini contents, streams a turn, and converts the reply back to canonical blocks.
const crypto = require('crypto');
// The Gemini SDK is required on first use so app start-up does not load it when no Gemini model is used.
let _genai;
function GoogleGenAI(opts) { if (!_genai) _genai = require('@google/genai').GoogleGenAI; return new _genai(opts); }

const isGemini = (model) => /^gemini|^gemma/.test(model || '');

const SPECIALIZED = /^(?:imagen|veo|lyria|aqa)|(?:^|-)(?:embedding|image|tts|live)(?:-|$)/i;
const DEVELOPER_API_VERSIONS = ['v1beta', 'v1'];
async function listModels(apiKey, createClient = GoogleGenAI) {
  const results = await Promise.allSettled(DEVELOPER_API_VERSIONS.map(async (apiVersion) => {
    const ai = createClient({ apiKey, apiVersion, vertexai: false, httpOptions: { timeout: 15_000 } });
    const pager = await ai.models.list({ config: { queryBase: true, pageSize: 200, abortSignal: AbortSignal.timeout(30_000) } });
    const entries = [];
    for await (const model of pager) entries.push(model);
    return entries;
  }));
  if (results[0].status === 'rejected' && results[1].status === 'rejected') throw results[0].reason;

  const models = new Map();
  const unavailable = [];
  for (const [index, result] of results.entries()) {
    const version = DEVELOPER_API_VERSIONS[index];
    if (result.status === 'rejected') { unavailable.push(version); continue; }
    for (const model of result.value) {
      const name = (model.name || '').replace(/^models\//, '');
      if (!name) continue;
      const id = isGemini(name) ? name : `gemini:${name}`;
      const canChat = !SPECIALIZED.test(name) && (!Array.isArray(model.supportedActions) || model.supportedActions.includes('generateContent'));
      const entry = models.get(id) || { id, label: model.displayName || name, apiVersions: [], chatVersions: [] };
      if (!entry.apiVersions.includes(version)) entry.apiVersions.push(version);
      if (canChat && !entry.chatVersions.includes(version)) entry.chatVersions.push(version);
      models.set(id, entry);
    }
  }
  const out = [...models.values()].map(({ chatVersions, ...model }) => ({ ...model,
    ...(chatVersions.length ? { apiVersion: chatVersions[0], ...(/^gemma/i.test(model.id) ? { note: 'No tool support' } : {}) }
      : { disabled: true, note: 'Not a chat model' }),
  }));
  // newest first: gemini-4 > 3.x (higher minor first) > 2.5
  const rank = (id) => { const m = id.match(/gemini-(\d+)(?:\.(\d+))?/); return m ? Number(m[1]) * 100 + Number(m[2] || 0) : 0; };
  const pref = (id) => { const i = FALLBACKS.indexOf(id); return i < 0 ? 99 : i; };
  out.sort((a, b) => pref(a.id) - pref(b.id) || rank(b.id) - rank(a.id) || a.id.localeCompare(b.id));
  return { models: out, warning: unavailable.length ? `Google’s ${unavailable.join(', ')} catalog did not load. Refresh to retry.` : null };
}

function thinkingConfig(model, effort) {
  if (/gemini-2\.5/.test(model)) {
    const budget = { low: 2048, medium: 8192, high: -1, xhigh: 24576, max: 32768 }[effort] ?? -1;
    return { includeThoughts: true, thinkingBudget: /pro/.test(model) && budget === 0 ? 128 : budget };
  }
  const level = { low: 'LOW', medium: 'MEDIUM' }[effort] || 'HIGH';
  return { includeThoughts: true, thinkingLevel: level };
}

// Gemini 3+ requires a thought signature on replayed function calls. For calls made by a
// different model (fallback switch, Claude history) Google documents this placeholder value.
const FOREIGN_SIGNATURE = 'skip_thought_signature_validator';

// canonical messages -> Gemini contents. Thought signatures only replay to the model that made them.
function toContents(messages, model) {
  const names = new Map();
  const contents = [];
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
    if (m.role === 'assistant') {
      for (const b of blocks) if (b.type === 'tool_use') names.set(b.id, b.name);
      if (Array.isArray(m._gemini) && m._gemini.length) {
        if (!m._geminiModel || m._geminiModel === model) { contents.push({ role: 'model', parts: m._gemini }); continue; }
        // Produced by another model: its signatures are not valid here.
        const parts = m._gemini.filter((p) => !p.thought).map(({ thoughtSignature, ...p }) => (p.functionCall ? { ...p, thoughtSignature: FOREIGN_SIGNATURE } : p));
        if (parts.length) { contents.push({ role: 'model', parts }); continue; }
      }
      const parts = [];
      for (const b of blocks) {
        if (b.type === 'text' && b.text) parts.push({ text: b.text });
        else if (b.type === 'tool_use') parts.push({ functionCall: { id: b.id, name: b.name, args: b.input || {} }, thoughtSignature: FOREIGN_SIGNATURE });
      }
      if (parts.length) contents.push({ role: 'model', parts });
    } else {
      const fnParts = [];
      const userParts = [];
      for (const b of blocks) {
        if (b.type === 'tool_result') {
          const text = typeof b.content === 'string' ? b.content : (b.content || []).map((c) => c.text || '').join('\n');
          fnParts.push({ functionResponse: { id: b.tool_use_id, name: names.get(b.tool_use_id) || 'tool', response: b.is_error ? { error: text } : { output: text } } });
        } else if (b.type === 'text' && b.text) {
          userParts.push({ text: b.text });
        } else if (b.type === 'image' && b.source?.data) {
          userParts.push({ inlineData: { mimeType: b.source.media_type, data: b.source.data } });
        }
      }
      if (fnParts.length) contents.push({ role: 'user', parts: fnParts });
      if (userParts.length) contents.push({ role: 'user', parts: userParts });
    }
  }
  return contents;
}

const FINISH_REFUSAL = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);

// Models tried, in order, when the chosen one is overloaded, over quota or retired.
const FALLBACKS = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
const { timeoutPolicy, createStreamWatchdog, sdkTransport } = require('./provider-timeout');

class Unavailable extends Error {
  /** @param {string} [message] */
  constructor(message) {
    super(message);
    /** @type {any} */ this.status = undefined;
    /** @type {any} */ this.code = undefined;
    /** @type {any} */ this.stalled = undefined;
    /** @type {any} */ this.phase = undefined;
    /** @type {any} */ this.emitted = undefined;
    /** @type {any} */ this.partialStream = undefined;
  }
}

// When every model is rate-limited or overloaded at once (typical for free-tier keys, whose limits
// are per minute), wait and go round again instead of failing the whole task.
const RETRY_WAITS_S = [20, 40, 60, 60];
/** @returns {Promise<void>} */
const abortableSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error('aborted'));
  const t = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(new Error('aborted')); };
  signal?.addEventListener?.('abort', onAbort, { once: true });
});

const DAILY_EXHAUSTED_TTL_MS = 24 * 3600_000;
const STALL_COOLDOWN_MS = 5 * 60_000;
const dailyExhausted = new Map(); // model -> expiresAt epoch ms
const stallCooldown = new Map(); // model -> expiresAt epoch ms
function pruneDailyExhausted(now = Date.now()) {
  for (const [m, exp] of dailyExhausted) {
    if (!Number.isFinite(exp) || exp <= now) dailyExhausted.delete(m);
  }
  for (const [m, exp] of stallCooldown) {
    if (!Number.isFinite(exp) || exp <= now) stallCooldown.delete(m);
  }
}
function isDailyExhausted(model, now = Date.now()) {
  pruneDailyExhausted(now);
  return (dailyExhausted.get(model) || 0) > now;
}
function isStallCooledDown(model, now = Date.now()) {
  pruneDailyExhausted(now);
  return (stallCooldown.get(model) || 0) > now;
}
function markDailyExhausted(model, ttlMs = DAILY_EXHAUSTED_TTL_MS, now = Date.now()) {
  pruneDailyExhausted(now);
  dailyExhausted.delete(model);
  dailyExhausted.set(model, now + ttlMs);
  while (dailyExhausted.size > 64) dailyExhausted.delete(dailyExhausted.keys().next().value);
}
function markStallCooldown(model, ttlMs = STALL_COOLDOWN_MS, now = Date.now()) {
  pruneDailyExhausted(now);
  stallCooldown.delete(model);
  stallCooldown.set(model, now + ttlMs);
  while (stallCooldown.size > 64) stallCooldown.delete(stallCooldown.keys().next().value);
}

// Streams one turn, falling back to another model if the first can't serve it.
async function streamTurn(opts, { waits = RETRY_WAITS_S, once = streamOnce } = {}) {
  const budgetMs = opts.maxRetryBudgetMs !== undefined ? Number(opts.maxRetryBudgetMs) : Infinity;
  if (budgetMs === 0) {
    const res = await once({ ...opts, apiVersion: opts.getApiVersion?.(opts.model) || 'v1beta' });
    res.model = opts.model;
    return res;
  }
  let chain = [opts.model, ...FALLBACKS.filter((m) => m !== opts.model)];
  if (once === streamOnce) {
    const fresh = chain.filter((m) => !isDailyExhausted(m) && !isStallCooledDown(m));
    if (!fresh.length) {
      throw Object.assign(new Error('All Gemini models are temporarily cooled down or daily-exhausted.'), { status: 429 });
    }
    chain = fresh;
  }
  const startedAt = Date.now();
  let lastErr;
  for (let round = 0; round <= waits.length; round++) {
    const missing = new Set();
    for (let i = 0; i < chain.length; i++) {
      const model = chain[i];
      try {
        if (model !== opts.model || round > 0) opts.onModel?.({ model, phase: 'requesting' });
        const res = await once({ ...opts, model, apiVersion: opts.getApiVersion?.(model) || 'v1beta' });
        res.model = model;
        return res;
      } catch (e) {
        if (e?.emitted && typeof e === 'object') e.partialStream = true;
        if (opts.signal?.aborted || e?.partialStream || !(e instanceof Unavailable)) throw e;
        lastErr = e;
        if (e.message === 'not available for this key' || e.message === 'daily quota reached') missing.add(model);
        if (e.stalled || e.code === 'ESTREAMSTALL') markStallCooldown(model);
        if (i + 1 < chain.length) opts.emit('notice', { message: `${model}: ${e.message} — switching to ${chain[i + 1]}.` });
      }
    }
    chain = chain.filter((m) => !missing.has(m));
    const remaining = budgetMs - (Date.now() - startedAt);
    if (!chain.length || round === waits.length || remaining <= 0) break;
    const waitMs = Math.min(waits[round] * 1000, remaining);
    const waitSec = waitMs === waits[round] * 1000 ? waits[round] : Math.round(waitMs / 1000);
    opts.emit('notice', { message: `Every Gemini model is busy or rate-limited; waiting ${waitSec}s before trying again (${round + 1}/${waits.length}).` });
    await abortableSleep(waitMs, opts.signal);
  }
  throw Object.assign(new Error(`Every Gemini model is busy or over quota right now (last: ${lastErr?.message}). Free-tier keys have per-minute limits — wait a minute and send again, or add billing in Google AI Studio.`), { status: 429 });
}

async function streamOnce({ apiKey, apiVersion = 'v1beta', model, system, messages, tools, effort, signal, emit, maxOutputTokens = 65536, firstTokenTimeoutMs, streamStallMs, timeouts = undefined, onModel, observe = undefined, _client }) {
  const plan = timeouts || timeoutPolicy({ provider: 'gemini', model, overrides: { firstTokenTimeoutMs, streamStallMs }, system, messages });
  const transport = _client ? null : sdkTransport(plan);
  // The provider orchestrator owns retry, including Retry-After.
  const ai = _client || GoogleGenAI({ apiKey, apiVersion, vertexai: false, httpOptions: {
    retryOptions: { attempts: 1 },
    ...(transport?.fetch ? { fetch: (url, init) => transport.fetch(url, { ...init, ...transport.fetchOptions }) } : {}),
  } });
  const watchdog = createStreamWatchdog({ ...plan, signal, observe, onHeaders: () => onModel?.({ model, phase: 'waiting' }) });
  const unavailable = (e) => {
    const st = e?.status ?? e?.code;
    const msg = String(e?.message || '');
    const wrap = (reason, extra = {}) => {
      const u = new Unavailable(reason);
      u.status = e?.status;
      Object.assign(u, { headers: e?.headers || e?.response?.headers });
      Object.assign(u, extra);
      if (e?.emitted) { u.emitted = true; u.partialStream = true; }
      return u;
    };
    if (watchdog.stalled) {
      const timeout = watchdog.toError(model);
      return wrap(timeout.message, { status: timeout.status, code: timeout.code, stalled: true, phase: timeout.phase });
    }
    if (st === 503 || st === 500 || st === 502 || /"code":\s*50[023]|"status":\s*"UNAVAILABLE"|overloaded|high demand/i.test(msg)) return wrap('overloaded');
    if (st === 429 || /"code":\s*429|"status":\s*"RESOURCE_EXHAUSTED"|quota/i.test(msg)) {
      if (/per day limit exceeded|GenerateRequestsPerDay/i.test(msg)) {
        markDailyExhausted(model);
        return wrap('daily quota reached');
      }
      return wrap('quota/rate limit reached');
    }
    if (st === 404) return wrap('not available for this key');
    if (/fetch failed|ECONNRESET|ETIMEDOUT|socket hang up/i.test(msg)) return wrap('connection dropped');
    return null;
  };

  let stream;
  try {
    const contents = toContents(messages, model);
    const gemma = /^gemma/i.test(model);
    if (gemma && system) {
      const instruction = { text: `${system}\n\nThis model has no tools in this turn. Answer in chat and only report actions you can verify from the conversation.` };
      if (contents[0]?.role === 'user') contents[0] = { ...contents[0], parts: [instruction, ...contents[0].parts] };
      else contents.unshift({ role: 'user', parts: [instruction] });
    }
    stream = await ai.models.generateContentStream({
      model: model.replace(/^gemini:/, ''),
      contents,
      config: {
        ...(!gemma ? { systemInstruction: system } : {}),
        ...(!gemma && tools.length ? { tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.input_schema })) }] } : {}),
        ...(/^gemini-(?:2\.5|[3-9])/.test(model) ? { thinkingConfig: thinkingConfig(model, effort) } : {}),
        maxOutputTokens: Math.min(65536, maxOutputTokens),
        abortSignal: watchdog.signal,
      },
    });
  } catch (e) { watchdog.cleanup(); throw unavailable(e) || e; }

  try {
    watchdog.onHeaders();
    const result = await consume(stream, emit, watchdog.onChunk, (reportedModel) => onModel?.({ model, reportedModel, phase: 'waiting' }));
    watchdog.signal.throwIfAborted();
    watchdog.complete({ cachedInputTokens: result.cachedInputTokens });
    return result;
  } catch (e) {
    const u = unavailable(e);
    if (u) throw u;
    throw e;
  } finally { watchdog.cleanup(); }
}

// emit(type, payload) mirrors the Anthropic stream events the UI understands.
async function consume(stream, emit, onFirstChunk, onModelVersion) {
  let emitted = false;
  const rawEmit = emit;
  emit = (t, p) => { emitted = true; rawEmit(t, p); };

  const content = [];   // canonical blocks
  const raw = [];       // exact model parts, replayed verbatim next turn (keeps thought signatures)
  let cur = null;       // { kind: 'text'|'thinking', index }
  let usage = null, finish = null, blocked = null;

  const pushRaw = (p) => {
    const last = raw[raw.length - 1];
    const textual = (x) => x && typeof x.text === 'string' && !x.functionCall;
    if (textual(p) && textual(last) && !!last.thought === !!p.thought && !(last.thoughtSignature && p.thoughtSignature)) {
      last.text += p.text;
      if (p.thoughtSignature) last.thoughtSignature = p.thoughtSignature;
    } else raw.push({ ...p });
  };
  const closeCur = () => { if (cur) { emit('block-stop', { index: cur.index }); cur = null; } };

  let reportedModel;
  try {
    for await (const chunk of stream) {
      if (chunk.modelVersion && chunk.modelVersion !== reportedModel) {
        reportedModel = chunk.modelVersion;
        onModelVersion(reportedModel);
      }
      handle(chunk);
    }
  } catch (e) { e.emitted = emitted; throw e; }
  function handle(chunk) {
    if (chunk.usageMetadata) usage = chunk.usageMetadata;
    if (chunk.promptFeedback?.blockReason) blocked = chunk.promptFeedback.blockReason;
    const cand = chunk.candidates?.[0];
    if (!cand) return;
    if (cand.finishReason) finish = cand.finishReason;
    for (const p of cand.content?.parts || []) {
      if (p.functionCall || p.text) onFirstChunk();
      pushRaw(p);
      if (p.functionCall) {
        closeCur();
        const id = p.functionCall.id || 'gfc_' + crypto.randomBytes(6).toString('hex');
        const block = { type: 'tool_use', id, name: p.functionCall.name, input: p.functionCall.args || {} };
        if (!p.functionCall.id) raw[raw.length - 1] = { ...raw[raw.length - 1], functionCall: { ...p.functionCall, id } };
        content.push(block);
        const index = content.length - 1;
        emit('block-start', { index, blockType: 'tool_use', name: block.name, id });
        emit('input-delta', { index, partial: JSON.stringify(block.input) });
        emit('block-stop', { index });
      } else if (typeof p.text === 'string' && p.text) {
        const kind = p.thought ? 'thinking' : 'text';
        if (!cur || cur.kind !== kind) {
          closeCur();
          content.push(kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' });
          cur = { kind, index: content.length - 1 };
          emit('block-start', { index: cur.index, blockType: kind });
        }
        const b = content[cur.index];
        if (kind === 'text') { b.text += p.text; emit('text-delta', { index: cur.index, text: p.text }); }
        else { b.thinking += p.text; emit('thinking-delta', { index: cur.index, text: p.text }); }
      }
    }
  }
  closeCur();

  const hasTools = content.some((b) => b.type === 'tool_use');
  if (!blocked && !finish && (hasTools || !content.length)) throw Object.assign(new Error('Gemini stream ended before a complete response.'), { code: 'EINCOMPLETESTREAM', partialStream: emitted });
  let stop_reason = 'end_turn';
  let stop_details = null;
  if (blocked || FINISH_REFUSAL.has(finish)) { stop_reason = 'refusal'; stop_details = { category: (blocked || finish).toLowerCase() }; }
  else if (finish === 'MAX_TOKENS') stop_reason = 'max_tokens';
  else if (finish === 'MALFORMED_FUNCTION_CALL') throw Object.assign(new Error('Gemini produced a malformed function call (json)'), { code: 'ETOOLJSON' });
  else if (hasTools) stop_reason = 'tool_use';

  const cached = usage?.cachedContentTokenCount || 0;
  return {
    content: content.filter((b) => !(b.type === 'text' && !b.text)),
    raw, reportedModel, cachedInputTokens: usage?.cachedContentTokenCount,
    stop_reason,
    stop_details,
    usage: {
      input_tokens: Math.max(0, (usage?.promptTokenCount || 0) - cached),
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: 0,
      output_tokens: (usage?.candidatesTokenCount || 0) + (usage?.thoughtsTokenCount || 0),
    },
  };
}

// Google-Search-grounded answer, used as the `web_search` tool for Gemini sessions.
async function webSearch(apiKey, model, query, signal, onModel) {
  const ai = GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 2 } } });
  const chain = [model, ...FALLBACKS.filter((m) => m !== model)];
  let last;
  for (const m of chain) {
    try {
      onModel?.({ model: m, phase: 'requesting' });
      const r = await ai.models.generateContent({
        model: m.replace(/^gemini:/, ''),
        contents: `Search the web and answer concisely with concrete facts, versions and code where relevant:\n${query}`,
        config: { tools: [{ googleSearch: {} }], abortSignal: signal },
      });
      onModel?.({ model: m, reportedModel: r.modelVersion, phase: 'streaming' });
      const g = r.candidates?.[0]?.groundingMetadata;
      const sources = (g?.groundingChunks || []).map((c) => c.web).filter(Boolean).slice(0, 8);
      return { text: r.text || '(no answer)', sources: sources.map((s) => ({ title: s.title, url: s.uri })) };
    } catch (e) {
      last = e;
      if (signal?.aborted || ![429, 500, 503, 404].includes(e?.status)) throw e;
    }
  }
  throw last;
}

module.exports = { isGemini, listModels, streamTurn, streamOnce, webSearch, FALLBACKS, Unavailable, dailyExhausted, isDailyExhausted, markDailyExhausted, stallCooldown, isStallCooledDown, markStallCooldown };
