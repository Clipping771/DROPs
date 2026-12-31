// @ts-check
// OpenAI-compatible providers: OpenAI, DeepSeek, Mistral, Groq, xAI, OpenRouter, Together, Fireworks,
// Cerebras, LM Studio and any custom endpoint. Model ids look like "<provider>:<model>", e.g. "openai:gpt-5".
// The OpenAI SDK is large (~0.6 s to load); require it on first use so start-up stays fast.
let _openaiPkg;
function openaiSdk() { if (!_openaiPkg) { _openaiPkg = require('openai'); } return _openaiPkg.default || _openaiPkg; }
const { parseToolJson, extractTextToolCalls } = require('./text-calls');
const { realTool } = require('./tool-names');
const { withLiveContext } = require('./provider-context');
const { timeoutPolicy, isOwnServer, createStreamWatchdog, sdkTransport } = require('./provider-timeout');

const { PROVIDERS, providerId, isOai } = require('./model-ids');
function resolveProvider(pid, settings) {
  if (Object.hasOwn(PROVIDERS, pid)) return PROVIDERS[pid];
  const cp = (settings?.customProviders || []).find((x) => x && x.id === pid);
  if (!cp) return null;
  return { id: cp.id, label: cp.label || 'Custom', baseURL: cp.baseURL || '', custom: true, models: Array.isArray(cp.models) ? cp.models : [] };
}
const bare = (model) => model.slice(model.indexOf(':') + 1);

// settings + key resolver -> { baseURL, apiKey } for a provider
function endpoint(pid, settings, getKey) {
  const p = resolveProvider(pid, settings);
  if (!p) return { baseURL: '', apiKey: null, headers: undefined };
  const raw = pid === 'custom' ? (settings?.customBaseUrl || process.env.DROPS_CUSTOM_BASE_URL) : pid === 'lmstudio' ? (settings?.lmstudioUrl || p.baseURL) : p.baseURL || '';
  const baseURL = String(raw || '').replace(/\/+$/, '').replace('//localhost', '//127.0.0.1');
  const apiKey = getKey(pid) || (p.noKey || p.custom ? 'not-needed' : null);
  return { baseURL, apiKey, headers: p.headers };
}

function client(pid, settings, getKey, timeouts) {
  const p = resolveProvider(pid, settings);
  const { baseURL, apiKey, headers } = endpoint(pid, settings, getKey);
  if (!baseURL) throw Object.assign(new Error('Set the base URL for the custom endpoint in Settings → Providers.'), { needsKey: true });
  if (!apiKey) throw Object.assign(new Error(`No ${p?.label || 'Provider'} API key. Add it in Settings → Providers.`), { needsKey: true });
  const OpenAICtor = /** @type {any} */ (openaiSdk());
  return new OpenAICtor({ apiKey, baseURL, defaultHeaders: headers, maxRetries: 0, timeout: timeouts.requestTimeoutMs, ...sdkTransport(timeouts) });
}

// Keep every entry visible. Models with a known non-chat output remain catalog-only.
const NON_CHAT = /(?:^|[/:.-])(?:embed(?:ding)?s?|whisper|tts|transcribe|transcription|moderation|rerank|realtime|dall-e|sora|imagen|veo)(?:$|[/:.-])/i;
// What a server says its models can take (model id -> tokens). A guess far too small makes DROPs summarise the chat
// in the middle of a task, which costs time and loses detail.
const statedContext = new Map();
const statedSize = (item) => [item?.context_window, item?.context_length, item?.max_model_len, item?.max_context_length, item?.top_provider?.context_length]
  .map(Number).find((n) => n >= 1024 && n <= 10_000_000) || 0;
const askedForSizes = new Set();
/** Reads the server's model list once when the size of this model is not known yet. Never fails, never waits long. */
async function learnStatedContext(model, settings, getKey, { waitMs = 3000, list = listModels } = {}) {
  if (!isOai(model) || statedContext.has(model)) return;
  const pid = providerId(model);
  if (askedForSizes.has(pid)) return;
  askedForSizes.add(pid);
  let timer;
  await Promise.race([
    Promise.resolve().then(() => list(pid, settings, getKey)).catch(() => {}),
    new Promise((resolve) => { timer = setTimeout(resolve, waitMs); }),
  ]);
  clearTimeout(timer);
}
// Ollama's OpenAI address does not state the size, and its model card names what the model could take. What the loaded
// model really runs with stands in /api/ps. Asked before the first request, again once the model is loaded, and every
// ten minutes, since the owner may restart the server with another size.
const runningSince = new Map(); // model id -> when it was read
const noRunningList = new Map(); // provider or model id -> when its server said nothing useful (tried again after ten minutes)
const notListed = new Map(); // model id -> how often the list came without it
async function learnRunningContext(model, settings, getKey, { waitMs = 2000 } = {}) {
  const pid = providerId(model);
  if (!isOai(model) || !resolveProvider(pid, settings)?.custom || [pid, model].some((id) => Date.now() - (noRunningList.get(id) || 0) < 600_000)) return false;
  const readAt = runningSince.get(model);
  if (readAt ? Date.now() - readAt < 600_000 : statedContext.has(model)) return false;
  const { baseURL, apiKey, headers } = endpoint(pid, settings, getKey);
  if (!baseURL) return false;
  try {
    const response = await fetch(`${baseURL.replace(/\/v\d+$/, '')}/api/ps`, { headers: { ...(headers || {}), authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal: AbortSignal.timeout(waitMs), redirect: 'error' });
    const list = response.ok ? (await response.json())?.models : null;
    if (!Array.isArray(list)) { noRunningList.set(pid, Date.now()); return false; }
    const running = list.find((m) => [bare(model), `${bare(model)}:latest`].some((id) => m?.name === id || m?.model === id));
    require('./model-size').rememberSize(model, running?.details?.parameter_size);
    const size = statedSize(running);
    if (!size) { // not loaded yet, or the server calls it something else
      const misses = (notListed.get(model) || 0) + 1;
      notListed.set(model, misses % 3);
      if (misses === 3) noRunningList.set(model, Date.now());
      return false;
    }
    runningSince.set(model, Date.now()); statedContext.set(model, size);
    return true;
  } catch { noRunningList.set(pid, Date.now()); return false; }
}
function forgetStated(match) {
  for (const id of statedContext.keys()) if (match(id)) { statedContext.delete(id); askedForSizes.delete(providerId(id)); }
  for (const id of runningSince.keys()) if (match(id)) runningSince.delete(id);
  for (const id of noRunningList.keys()) if (match(id) || match(`${id}:`)) noRunningList.delete(id);
}
async function listModels(pid, settings, getKey) {
  const p = resolveProvider(pid, settings);
  const manual = Array.isArray(p?.models) ? p.models.filter(Boolean).map((id) => ({ id })) : [];
  const { baseURL, apiKey, headers } = endpoint(pid, settings, getKey);
  if (!baseURL) throw Object.assign(new Error('Set the base URL for the custom endpoint in Settings → Providers.'), { needsKey: true });
  if (!apiKey) throw Object.assign(new Error(`No ${p?.label || 'Provider'} API key. Add it in Settings → Providers.`), { needsKey: true });
  const signal = AbortSignal.timeout(30_000);
  const fetchFrom = async (base) => {
    const catalog = new URL(`${base}/models`);
    const seen = new Set();
    const items = [];
    let page = catalog;
    while (page) {
      if (seen.has(page.href)) throw new Error('The provider returned a repeated model catalog page.');
      seen.add(page.href);
      const response = await fetch(page, { headers: { ...(headers || {}), authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal, redirect: 'error' });
      if (!response.ok) throw Object.assign(new Error(`Model catalog returned HTTP ${response.status}.`), { status: response.status });
      const body = await response.json();
      const batch = Array.isArray(body) ? body : (body?.data || body?.models);
      if (!Array.isArray(batch)) throw new Error('The provider returned an unreadable model catalog.');
      items.push(...batch);
      const nextLink = body.links?.next?.href || body.links?.next || body.next;
      const linkLike = typeof nextLink === 'string' && /^(?:https?:|\/|\?)/i.test(nextLink);
      if (linkLike) {
        const next = new URL(nextLink, page);
        if (next.origin !== catalog.origin || next.pathname !== catalog.pathname || next.username || next.password) {
          throw new Error('The provider returned a model catalog link outside its configured endpoint.');
        }
        next.hash = '';
        page = next;
      } else {
        const token = body.next_page_token || body.nextPageToken;
        const cursor = body.next_cursor || body.nextCursor || (typeof nextLink === 'string' ? nextLink : null);
        const last = batch.at(-1);
        const after = body.has_more && (body.last_id || last?.id || last?.name || (typeof last === 'string' ? last : null));
        page = token || cursor || after ? new URL(catalog) : null;
        if (page) {
          if (token) page.searchParams.set(body.nextPageToken ? 'pageToken' : 'page_token', token);
          else if (cursor) page.searchParams.set('cursor', cursor);
          else page.searchParams.set('after', after);
        } else if (body.has_more) throw new Error('The provider advertised another page without a model cursor.');
      }
    }
    return items;
  };
  let items;
  try {
    try { items = await fetchFrom(baseURL); }
    catch (error) {
      if (error.status !== 404 || /\/v\d+(?:beta)?$/i.test(baseURL)) throw error;
      items = await fetchFrom(`${baseURL}/v1`);
    }
    if (!items.length && !/\/v\d+(?:beta)?$/i.test(baseURL)) {
      items = await fetchFrom(`${baseURL}/v1`).catch(() => []);
    }
  } catch (error) {
    if (!manual.length) throw error;
    items = [];
  }
  const out = new Map();
  for (const item of [...manual, ...items]) {
    const id = typeof item === 'string' ? item : item?.id || item?.name;
    if (typeof id !== 'string' || !id.trim()) continue;
    if (statedSize(item)) statedContext.set(`${pid}:${id}`, statedSize(item));
    const output = item?.architecture?.output_modalities || item?.output_modalities;
    const nonChat = Array.isArray(output) && output.length ? !output.includes('text') : NON_CHAT.test(id) || /^gpt-image(?:-|$)/i.test(id);
    const tools = Array.isArray(item?.supported_parameters) ? item.supported_parameters.includes('tools') : undefined;
    const note = nonChat ? 'Not a chat model' : tools === false ? 'No tool support' : '';
    out.set(id, { id: `${pid}:${id}`, label: item?.id && item?.name || id, created: item?.created || 0, tools, ...(nonChat ? { disabled: true } : {}), ...(note ? { note } : {}) });
  }
  return [...out.values()].sort((a, b) => (b.created - a.created) || a.label.localeCompare(b.label));
}

// canonical (Anthropic-shaped) transcript -> OpenAI chat messages
function toMessages(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const calls = blocks.filter((b) => b.type === 'tool_use');
      const msg = { role: 'assistant', content: text || (calls.length ? null : '') };
      if (calls.length) msg.tool_calls = calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input || {}) } }));
      out.push(msg);
    } else {
      for (const b of blocks.filter((x) => x.type === 'tool_result')) {
        const text = typeof b.content === 'string' ? b.content : (b.content || []).map((c) => c.text || '').join('\n');
        out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.is_error ? 'ERROR: ' : '') + text });
      }
      const parts = [];
      for (const b of blocks) {
        if (b.type === 'text' && b.text) parts.push({ type: 'text', text: b.text });
        else if (b.type === 'image' && b.source?.data) parts.push({ type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } });
      }
      if (parts.length) out.push({ role: 'user', content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts });
    }
  }
  return out;
}

/** Whether the server answers a small question while it writes. A closed tunnel or a dead server does not. */
async function stillThere(pid, settings, getKey) {
  const { baseURL, apiKey, headers } = endpoint(pid, settings, getKey);
  const response = await fetch(`${baseURL.replace(/\/+$/, '')}/models`, { headers: { ...(headers || {}), authorization: `Bearer ${apiKey}`, accept: 'application/json', 'ngrok-skip-browser-warning': '1' }, signal: AbortSignal.timeout(10_000), redirect: 'error' });
  await response.body?.cancel();
  return response.ok;
}

async function streamOnce({ model, system, messages, tools, effort, signal, emit: rawEmit, settings, getKey, state, maxOutputTokens = undefined, firstTokenTimeoutMs, streamStallMs, timeouts = undefined, stableSystem = undefined, liveContext = undefined, onModel, observe = undefined, _client }) {
  const prompt = withLiveContext(system, messages, stableSystem, liveContext);
  const pid = providerId(model);
  let emitted = false;
  const emit = (t, p) => {
    if (/delta|block-start/.test(t)) emitted = true;
    rawEmit?.(t, p);
  };
  /** @type {any} */
  const params = {
    model: bare(model), stream: true, messages: toMessages(prompt.system, prompt.messages),
    ...(maxOutputTokens ? { max_completion_tokens: maxOutputTokens } : {}),
    ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) } : {}),
  };
  const compat = (state.oaiCompat ||= {});
  if (!compat[pid]?.noUsage) params.stream_options = { include_usage: true };
  // Left alone, this kind of model on the user's own server thinks at full length whatever the slider says.
  const ownThinker = /^(muse-glimmer|gpt-oss)/i.test(params.model) && isOwnServer(pid, model, endpoint(pid, settings, () => null).baseURL);
  // The same goes for a server the user added: one free model thought 272 s about a request that took 7 s at medium, and the
  // slider had not reached it. A server that does not know the field answers 400 and is asked again without it, below.
  const thinker = /^(?:[\w.-]+\/)*(o\d|gpt-[56]|hy4|deepseek-r|glm-5|kimi-k3|qwen3)/i.test(params.model);
  const provider = resolveProvider(pid, settings);
  if (!compat[pid]?.noEffort && (ownThinker || (provider?.reasoning || provider?.custom || effort === 'low') && thinker)) {
    params.reasoning_effort = effort === 'low' ? 'low' : effort === 'medium' ? 'medium' : 'high';
  }

  const plan = timeouts || timeoutPolicy({ provider: pid, model, baseURL: endpoint(pid, settings, () => null).baseURL,
    settings, overrides: { firstTokenTimeoutMs, streamStallMs }, system, messages });
  const c = _client || client(pid, settings, getKey, plan);
  const watchdog = createStreamWatchdog({ ...plan, signal, observe, onHeaders: () => onModel?.({ model, phase: 'waiting' }), stillThere: () => stillThere(pid, settings, getKey) });
  const requestOpts = { signal: watchdog.signal, timeout: plan.requestTimeoutMs };

  try {
    let stream;
    try { stream = await c.chat.completions.create(params, requestOpts); } catch (e) {
      if (watchdog.stalled) throw watchdog.toError(model);
      // Some compatible APIs reject optional fields: retry once without them.
      if (e?.status === 400 && (params.stream_options || params.reasoning_effort) && !signal?.aborted) {
        const msg = String(e?.message || '');
        const unspecified = /unsupported (?:field|parameter)|unknown (?:field|parameter)/i.test(msg);
        const named = /reasoning_effort|stream_options|include_usage/i.test(msg);
        const dropEffort = /reasoning_effort/i.test(msg) || (unspecified && !named && !!params.reasoning_effort);
        const dropUsage = /stream_options|include_usage/i.test(msg) || (unspecified && !named && !!params.stream_options);
        // An added server may refuse the thinking level in words of its own: that is known only when it answers without it.
        const guess = !dropEffort && !dropUsage;
        if (guess && !(provider?.custom && params.reasoning_effort && !compat[pid]?.effortTaken)) throw e;
        const next = {
          noUsage: !!compat[pid]?.noUsage || dropUsage,
          noEffort: !!compat[pid]?.noEffort || dropEffort || guess,
        };
        if (next.noUsage) delete params.stream_options;
        if (next.noEffort) delete params.reasoning_effort;
        try { stream = await c.chat.completions.create(params, requestOpts); } catch (second) { throw guess && !watchdog.stalled ? e : second; }
        compat[pid] = next;
      } else throw e;
    }

    if (params.reasoning_effort) (compat[pid] ||= {}).effortTaken = true;
    watchdog.onHeaders();
    const offered = tools.map((t) => t.name);
    const content = [];
    let textIdx = -1, thinkIdx = -1, usage = {}, finish = null;
    let reportedModel;
    const calls = new Map(); // index -> { id, name, args, blockIndex }
    try {
      for await (const chunk of stream) {
        if (chunk.model && chunk.model !== reportedModel) {
          reportedModel = chunk.model;
          onModel?.({ model, reportedModel, phase: emitted ? 'streaming' : 'waiting' });
        }
        if (chunk.usage) usage = chunk.usage;
        const ch = chunk.choices?.[0];
        if (!ch) continue;
        if (ch.finish_reason) finish = ch.finish_reason;
        const d = ch.delta || {};
        const reasoning = d.reasoning_content ?? d.reasoning;
        if (reasoning || d.content || d.refusal || d.tool_calls?.some((call) => call.id || call.function?.name || call.function?.arguments)) watchdog.onChunk();
        if (typeof reasoning === 'string' && reasoning) {
          if (thinkIdx < 0) { content.push({ type: 'thinking', thinking: '' }); thinkIdx = content.length - 1; emit('block-start', { index: thinkIdx, blockType: 'thinking' }); }
          content[thinkIdx].thinking += reasoning; emit('thinking-delta', { index: thinkIdx, text: reasoning });
        }
        const text = typeof d.content === 'string' ? d.content : d.refusal;
        if (text) {
          if (textIdx < 0) {
            if (thinkIdx >= 0) emit('block-stop', { index: thinkIdx });
            content.push({ type: 'text', text: '' }); textIdx = content.length - 1; emit('block-start', { index: textIdx, blockType: 'text' });
          }
          content[textIdx].text += text; emit('text-delta', { index: textIdx, text });
        }
        for (const tc of d.tool_calls || []) {
          const key = tc.index ?? calls.size;
          let c2 = calls.get(key);
          if (!c2) {
            content.push({ type: 'tool_use', id: tc.id || `oa_${Date.now().toString(36)}_${key}`, name: realTool(tc.function?.name || '', offered), input: {} });
            c2 = { blockIndex: content.length - 1, args: '' };
            calls.set(key, c2);
            emit('block-start', { index: c2.blockIndex, blockType: 'tool_use', name: content[c2.blockIndex].name, id: content[c2.blockIndex].id });
          }
          if (tc.function?.name && !content[c2.blockIndex].name) content[c2.blockIndex].name = realTool(tc.function.name, offered);
          if (tc.function?.arguments) { c2.args += tc.function.arguments; emit('input-delta', { index: c2.blockIndex, partial: tc.function.arguments }); }
        }
      }
    } catch (e) {
      if (emitted && e && typeof e === 'object') e.partialStream = true;
      throw e;
    }
    watchdog.signal.throwIfAborted();
    // Some small servers never say that they are finished: their plain text counts. From a model that did say so before,
    // the missing mark means a cut-off answer.
    const ends = (compat[pid] ||= {}).ends ||= {};
    if (finish) ends[model] = true;
    if (!finish && (ends[model] || calls.size || !content.length || content.some((b) => b.type === 'text' && b.text.includes('<tool_call>')))) throw Object.assign(new Error('Provider stream ended before a complete response.'), { code: 'EINCOMPLETESTREAM', partialStream: emitted });
    if (textIdx >= 0) emit('block-stop', { index: textIdx }); else if (thinkIdx >= 0) emit('block-stop', { index: thinkIdx });
    for (const c2 of calls.values()) {
      const b = content[c2.blockIndex];
      try { b.input = c2.args ? parseToolJson(c2.args) : {}; } catch { throw new Error(`Malformed tool call JSON from ${model}`); }
      emit('block-stop', { index: c2.blockIndex });
    }
    if (!content.some((b) => b.type === 'tool_use')) {
      for (const b of content) {
        if (b.type !== 'text') continue;
        const { calls: extracted, cleanedText } = extractTextToolCalls(b.text, offered);
        if (extracted.length) {
          b.text = cleanedText;
          for (const c of extracted) {
            const block = { type: 'tool_use', id: `oa_${Date.now().toString(36)}_${content.length}`, name: c.name, input: c.input };
            content.push(block);
            const index = content.length - 1;
            emit('block-start', { index, blockType: 'tool_use', name: block.name, id: block.id });
            emit('input-delta', { index, partial: JSON.stringify(c.input) });
            emit('block-stop', { index });
          }
        }
      }
    }
    const hasTools = content.some((b) => b.type === 'tool_use');
    watchdog.complete({ cachedInputTokens: usage.prompt_tokens_details?.cached_tokens });
    return {
      content: content.filter((b) => !(b.type === 'text' && !b.text)), model, reportedModel,
      stop_reason: finish === 'length' ? 'max_tokens' : finish === 'content_filter' ? 'refusal' : hasTools ? 'tool_use' : 'end_turn',
      usage: {
        input_tokens: (usage.prompt_tokens || 0) - (usage.prompt_tokens_details?.cached_tokens || 0),
        cache_read_input_tokens: usage.prompt_tokens_details?.cached_tokens || 0,
        output_tokens: usage.completion_tokens || 0,
        ...(typeof usage.cost === 'number' ? { cost: usage.cost } : {}),
      },
    };
  } catch (err) {
    const error = watchdog.stalled ? watchdog.toError(model) : err;
    if (emitted && error && typeof error === 'object') error.partialStream = true;
    throw error;
  } finally { watchdog.cleanup(); }

}

// Rate limits and overloads are normal on free and low-tier keys (OpenRouter free models allow about
// 20 requests a minute). Wait and try again instead of failing the task, as long as nothing has been
// streamed yet (a retry after partial output would show it twice). A daily cap is not worth waiting for.
const RETRY_WAITS_S = [20, 40, 60, 60];
const RETRYABLE = new Set([429, 500, 502, 503]);
const isDailyCap = (e) => /per[- ]day|daily|free-models-per-day|free pool|used up|resets at|insufficient_quota|exceeded your current quota|credits?/i.test(String(e?.message || '') + JSON.stringify(e?.error || ''));
const waitFor = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error('aborted'));
  const t = setTimeout(() => { signal?.removeEventListener?.('abort', on); resolve(undefined); }, ms);
  const on = () => { clearTimeout(t); reject(new Error('aborted')); };
  signal?.addEventListener?.('abort', on, { once: true });
});

async function streamTurn(opts, { waits = RETRY_WAITS_S, once = streamOnce } = {}) {
  const budgetMs = opts.maxRetryBudgetMs !== undefined ? Number(opts.maxRetryBudgetMs) : Infinity;
  const startedAt = Date.now();
  for (let attempt = 0; ; attempt++) {
    let emitted = false;
    const emit = (t, p) => { emitted = true; opts.emit(t, p); };
    try {
      return await once({ ...opts, emit });
    } catch (e) {
      if (emitted && e && typeof e === 'object') e.partialStream = true;
      const st = e?.status;
      const elapsed = Date.now() - startedAt;
      const remaining = budgetMs - elapsed;
      const retryable = RETRYABLE.has(st) && !emitted && !opts.signal?.aborted && attempt < waits.length && remaining > 0 && !(st === 429 && isDailyCap(e));
      if (!retryable) {
        if (st === 429 && isDailyCap(e)) throw Object.assign(new Error(`${resolveProvider(providerId(opts.model), opts.settings)?.label || 'Provider'}: daily limit for this model reached. Try again tomorrow, add credits, or pick another model.`), { status: 429 });
        throw e;
      }
      const waitMs = Math.min(waits[attempt] * 1000, remaining);
      const waitSec = waitMs === waits[attempt] * 1000 ? waits[attempt] : Math.round(waitMs / 1000);
      opts.emit('notice', { transient: true, message: `${bare(opts.model)}: ${st === 429 ? 'rate limit reached' : 'temporarily unavailable'}; waiting ${waitSec}s before trying again (${attempt + 1}/${waits.length}).` });
      await waitFor(waitMs, opts.signal);
    }
  }
}

/**
 * The tunnel in front of the user's own server answers, the server behind it does not. ngrok says that with a 404,
 * which reads like "this model does not exist"; Cloudflare with 521, 523 or 530.
 */
function tunnelOffline(err) {
  // 502, 503, 504: the tunnel is there and gave up waiting. The server is busy, not gone.
  if ([502, 503, 504].includes(err?.status)) return false;
  const code = err?.headers?.get?.('ngrok-error-code') || err?.headers?.['ngrok-error-code'] || '';
  return /^ERR_NGROK_/.test(code) || /\bERR_NGROK_\d+/.test(String(err?.message || '')) || [521, 523, 530].includes(err?.status);
}

/** What the server itself says about its limit and when it is over ("Your week resets Mon 00:00 UTC."), or ''. */
function limitWords(err) {
  const text = require('./shell').redact(String(err?.message || '').slice(0, 2000)).text.replace(/https?:\/\/\S+/g, '').replace(/^\s*\d{3}\s+/, '');
  const told = (text.match(/(?:[^.!?\n]|\.(?=\d))+(?:[.!?](?=\s|$)|$)/g) || []).map((s) => s.trim()).filter((s) => /\bresets?\b|\btry again (?:in|at|after)\b|\bused up\b|\bper (?:minute|hour|day|week)\b/i.test(s) && s.length < 160);
  return told.length ? ` The server says: "${told.slice(0, 2).join(' ')}"` : '';
}

function friendly(err, model, settings) {
  const p = resolveProvider(providerId(model), settings);
  const label = p?.label || 'Provider';
  const st = err?.status;
  if (tunnelOffline(err)) return { message: `${label}: the server is not reachable right now, its tunnel is offline. Start it again on that computer, then press Retry.` };
  if ([502, 503, 504].includes(st) && isOwnServer(providerId(model), model, endpoint(providerId(model), settings, () => null).baseURL)) {
    return { message: `${label}: the server did not answer in time. It is probably still busy with an earlier, long answer. Wait a moment and press Retry, or restart the model server.` };
  }
  if (st === 401 || st === 403) return { message: `${label} rejected the API key (${st}). Check it in Settings → Providers.`, needsKey: true };
  if (st === 402) {
    const told = limitWords(err);
    return { message: told ? `${label}: your plan or credit there is used up (402).${told}` : `${label}: out of credits or billing not set up (402). Add credits in your ${label} account.` };
  }
  if (st === 429 && /daily limit for this model reached/.test(err.message || '')) return { message: err.message };
  if (st === 429) return { message: `${label} rate limit or quota reached. Wait a moment, or pick another model.${limitWords(err)}` };
  if (st === 404) {
    if (bare(model) === '?') return { message: `${label}: /models endpoint was not found (404). Check the Base URL (e.g. add /v1) or enter model IDs manually.` };
    return { message: `${label}: model "${bare(model)}" was not found (404). Pick another model from the list.` };
  }
  if ([500, 502, 503, 504, 529].includes(st)) {
    const said = String(err.message || '').split('\n')[0].replace(/^\d{3}\s+/, '').slice(0, 160);
    return { message: `${label}: the server cannot answer right now (${st}${said ? `: ${said}` : ''}). The fault is on that server and your work is kept. Try again later, or pick another model.` };
  }
  if (st === 400 && /tool|function/i.test(err.message || '')) return { message: `${label}: the model "${bare(model)}" does not support tool calling, which DROPs needs. Pick a different model.` };
  if (!st && /ECONNREFUSED|fetch failed|Connection error/i.test(err?.message || '')) return { message: `Cannot reach ${label}${p?.local ? ' — is the local server running?' : ''}.` };
  return null;
}

module.exports = { statedContext, learnStatedContext, learnRunningContext, forgetStated, PROVIDERS, providerId, resolveProvider, isOai, listModels, streamTurn, streamOnce, friendly, tunnelOffline, endpoint };
