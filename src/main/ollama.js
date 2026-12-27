// Ollama provider: local models, fully offline. Uses Ollama's native /api/chat (NDJSON streaming).
const crypto = require('crypto');
const os = require('os');
const { withLiveContext } = require('./provider-context');
const { timeoutPolicy, createStreamWatchdog, isRemote } = require('./provider-timeout');

const { isOllama } = require('./model-ids');
const bare = (model) => String(model || '').replace(/^ollama:/, '');
// Ollama listens on IPv4 only, while Node resolves "localhost" to ::1 first — always use 127.0.0.1.
const fixUrl = (u) => (u || 'http://127.0.0.1:11434').replace(/\/+$/, '').replace('//localhost', '//127.0.0.1');

const isHeavyLocalModel = (model) => /(muse-glimmer|26b|27b|30b|31b|32b|34b|70b|72b)/i.test(bare(model));

/**
 * Context window used when the user has not set one ("Auto"): as large as this machine's memory comfortably
 * holds. 16k left local models summarising their own history every few steps.
 */
function autoCtx(totalMemBytes = os.totalmem()) {
  const totalGb = totalMemBytes / (1024 ** 3);
  return totalGb <= 12 ? 16384 : totalGb <= 24 ? 32768 : 65536;
}

function effectiveCtx(model, requestedCtx = 16384, totalMemBytes = os.totalmem()) {
  const req = Math.max(2048, Number(requestedCtx) || 16384);
  const totalGb = totalMemBytes / (1024 ** 3);
  if (isHeavyLocalModel(model) && totalGb <= 18) return Math.min(req, 8192);
  return req;
}

function mapEffortToThink(model, effort, totalMemBytes = os.totalmem()) {
  if (effort === false || effort === 'none' || effort === 'off') return false;
  if (!/(muse-glimmer|gpt-oss)/i.test(bare(model))) return undefined;
  if (effort === 'low') return 'low';
  if (effort === 'medium') return 'medium';
  if (effort === 'high') return 'high';
  if (effort === 'xhigh' || effort === 'max') return 'max';
  const totalGb = totalMemBytes / (1024 ** 3);
  return totalGb <= 18 ? 'low' : 'medium';
}

async function listModels(baseUrl) {
  baseUrl = fixUrl(baseUrl);
  const r = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`Ollama responded ${r.status}`);
  const { models = [] } = await r.json();
  const out = await Promise.all(models.map(async (m) => {
    let tools = null;
    try {
      const s = await (await fetch(`${baseUrl}/api/show`, { method: 'POST', body: JSON.stringify({ model: m.name }), signal: AbortSignal.timeout(1200) })).json();
      tools = Array.isArray(s.capabilities) ? s.capabilities.includes('tools') : null;
    } catch { /* older Ollama */ }
    const cloud = isCloud(m.name);
    const ps = String(m.details?.parameter_size || '').match(/^([\d.]+)\s*([BM])/i);
    const params = ps ? Number(ps[1]) / (ps[2].toUpperCase() === 'M' ? 1000 : 1) : null; // billions
    require('./model-size').rememberSize('ollama:' + m.name, m.details?.parameter_size);
    return { id: 'ollama:' + m.name, label: `${m.name}${m.details?.parameter_size ? ` (${m.details.parameter_size})` : ''}${cloud ? ' — cloud, needs Ollama credits' : ''}${tools === false ? ' — no tool support' : ''}`, tools, cloud, params };
  }));
  // Local models first; cloud models (paid) last.
  out.sort((a, b) => a.cloud - b.cloud);
  return out;
}

// Ollama "cloud" models run on ollama.com and need credits; local models are free.
const isCloud = (name) => /(^|[:-])cloud\b/i.test(name);

// Good free local models with tool support, with approximate download size.
const RECOMMENDED = [
  { name: 'qwen3:4b', size: '2.5 GB', ram: 8, note: 'Fast, good for most tasks on 8 GB RAM' },
  { name: 'qwen3:8b', size: '5.2 GB', ram: 16, note: 'Better quality, needs 16 GB RAM' },
  { name: 'qwen2.5-coder:7b', size: '4.7 GB', ram: 16, note: 'Tuned for code' },
  { name: 'llama3.1:8b', size: '4.9 GB', ram: 16, note: 'Solid general model' },
  { name: 'qwen3:14b', size: '9.3 GB', ram: 32, note: 'Strong, needs 32 GB RAM or a GPU' },
];

function validPullName(name) {
  return typeof name === 'string' && name.length <= 160 && !/\s/.test(name)
    && /^(?:[a-z\d][a-z\d._-]*\/)*[a-z\d][a-z\d._-]*(?::[a-z\d][a-z\d._-]*)?$/i.test(name);
}

function escapeControlCharsInJsonStrings(str) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (esc) { out += ch; esc = false; continue; }
    if (ch === '\\' && inStr) { out += ch; esc = true; continue; }
    if (ch === '"') { inStr = !inStr; out += ch; continue; }
    if (inStr && ch === '\n') { out += '\\n'; continue; }
    if (inStr && ch === '\r') { out += '\\r'; continue; }
    if (inStr && ch === '\t') { out += '\\t'; continue; }
    out += ch;
  }
  return out;
}

const { CUT_OFF } = require('./tool-input');
function parseToolJson(raw) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const cleaned = raw.trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .replace(/,\s*([}\]])/g, '$1');
    try { return JSON.parse(cleaned); } catch { /* continue repair */ }
    const escaped = escapeControlCharsInJsonStrings(cleaned).replace(/,\s*([}\]])/g, '$1');
    try { return JSON.parse(escaped); } catch { /* continue truncated brace repair */ }
    let repaired = escaped;
    let inStr = false, esc = false;
    const stack = [];
    for (let i = 0; i < repaired.length; i++) {
      const ch = repaired[i];
      if (esc) { esc = false; continue; }
      if (ch === '\\' && inStr) { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if ((ch === '}' || ch === ']') && stack.length && stack[stack.length - 1] === ch) stack.pop();
    }
    const cut = inStr; // the text itself was cut: closing it would run half a command or write half a file
    if (inStr) repaired += '"';
    repaired = repaired.replace(/,\s*$/, '');
    while (stack.length) repaired += stack.pop();
    const input = JSON.parse(repaired);
    if (cut && input && typeof input === 'object' && !Array.isArray(input)) input[CUT_OFF] = true;
    return input;
  }
}

const TAGGED = /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|(?=<tool_call>)|$)/gi;
// <function=read_file><parameter=path>a.js</parameter></function>, and the same with <invoke name="…">
const NAMED = /<(?:function=|invoke name=["'])([\w.-]+)["']?>([\s\S]*?)<\/(?:function|invoke)>/gi;
const PARAMETER = /<parameter(?:=| name=["'])([\w.-]+)["']?>([\s\S]*?)<\/parameter>/gi;
const SAYS_CALL = /<tool_call>|<function=|<invoke name=|\[TOOL_CALLS\]/i;

/** The calls one JSON text holds: { name, arguments }, { function: { name, arguments } }, or a list of them. */
function jsonCalls(raw) {
  let parsed;
  try { parsed = parseToolJson(raw); } catch { return []; }
  const calls = (Array.isArray(parsed) ? parsed : [parsed]).map((one) => {
    const name = one?.name || one?.function?.name, cut = one?.[CUT_OFF];
    let args = one?.arguments ?? one?.input ?? one?.parameters ?? one?.function?.arguments ?? {};
    if (typeof args === 'string') { try { args = parseToolJson(args); } catch { return null; } }
    if (!name || typeof name !== 'string') return null;
    return { name: name.trim(), input: { ...(args && typeof args === 'object' ? args : {}), ...(cut ? { [CUT_OFF]: true } : {}) } };
  });
  return calls.every(Boolean) ? calls : [];
}

function namedCalls(raw) {
  const calls = [];
  for (const [, name, body] of raw.matchAll(NAMED)) {
    const input = {};
    // One line break belongs to the tag on each side; indentation belongs to the text.
    for (const [, key, value] of body.matchAll(PARAMETER)) input[key] = value.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    calls.push({ name, input });
  }
  return calls;
}

/**
 * Tool calls that a small model wrote into its answer instead of sending them: <tool_call> with JSON or with
 * <function=…>, <invoke name=…>, [TOOL_CALLS], or an answer that is nothing but the JSON of a call.
 * @param {string} text
 * @param {string[]} [known] the tools that were offered; outside <tool_call> only these are taken for calls
 */
function extractTextToolCalls(text, known = []) {
  const src = String(text || '');
  const calls = [];
  const offered = (list) => list.length > 0 && list.every((c) => known.includes(c.name));
  // An answer that is only JSON, also inside one fence.
  const whole = src.trim().replace(/^```(?:json|tool_call|tool_code)?\s*\n([\s\S]*?)\n\s*```$/i, '$1').trim();
  if (/^[[{]/.test(whole) && /"name"\s*:/.test(whole)) {
    const found = jsonCalls(whole);
    if (offered(found) && !found.some((c) => c.input[CUT_OFF])) return { calls: found, cleanedText: '' };
  }
  if (!SAYS_CALL.test(src)) return { calls, cleanedText: src };
  const rest = src.replace(TAGGED, (full, body) => {
    const found = /<function=|<invoke name=/i.test(body) ? namedCalls(body) : jsonCalls(body);
    if (!found.length) return full;
    calls.push(...found);
    return '';
  });
  // Without <tool_call> around it, only what ends the answer is a call: a quoted page or an example in a code block
  // ("write <function=…> like this") is something to read.
  const tail = rest.match(/(?:\s*(?:<\/?(?:function_calls|tool_calls?)>|<(?:function=|invoke name=["'])[\w.-]+["']?>(?:(?!<(?:function=|invoke name=))[\s\S])*?<\/(?:function|invoke)>))+\s*$/i)?.[0]
    || rest.match(/\[TOOL_CALLS\]\s*(?:\[[\s\S]*\]|\{[\s\S]*\})\s*$/)?.[0] || '';
  const before = rest.slice(0, rest.length - tail.length);
  const inCodeBlock = (before.match(/```/g) || []).length % 2 === 1;
  const found = !tail || inCodeBlock ? [] : /^\s*\[TOOL_CALLS\]/i.test(tail) ? jsonCalls(tail.replace(/^\s*\[TOOL_CALLS\]\s*/i, '')) : namedCalls(tail);
  const cleaned = offered(found) ? before : rest;
  if (offered(found)) calls.push(...found);
  return { calls, cleanedText: calls.length ? cleaned.replace(/<\/?(?:function_calls|tool_calls?)>/gi, '').trim() : src };
}

// Downloads a model; onProgress({ status, completed, total }).
async function pull(baseUrl, name, onProgress, signal) {
  baseUrl = fixUrl(baseUrl);
  const r = await fetch(`${baseUrl}/api/pull`, { method: 'POST', body: JSON.stringify({ model: name, stream: true }), signal });
  if (!r.ok) throw new Error(`Ollama responded ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const dec = new TextDecoder();
  let buf = '', last = null;
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      if (ev.error) throw new Error(ev.error);
      last = ev;
      onProgress?.({ status: ev.status, completed: ev.completed || 0, total: ev.total || 0 });
    }
  }
  if (last?.status !== 'success') throw new Error('Download did not finish.');
  return true;
}

function friendly(err, model) {
  const msg = err?.message || '';
  if (err?.status === 402 || /402|usage credits|subscribe/i.test(msg)) {
    return { message: `"${bare(model)}" is an Ollama cloud model — it runs on ollama.com and needs paid credits. Pick a free local model instead: Settings → Models & cost → Download a local model (e.g. qwen3:4b).`, needsKey: false, action: 'ollama-download' };
  }
  if (/not found|pull/i.test(msg) && err?.status === 404) return { message: `Model "${bare(model)}" is not downloaded. Download it in Settings → Models & cost.`, action: 'ollama-download' };
  return null;
}

// canonical (Anthropic-shaped) transcript -> Ollama messages
function toMessages(system, messages) {
  const out = [{ role: 'system', content: system }];
  const names = new Map();
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const thinking = blocks.filter((b) => b.type === 'thinking').map((b) => b.thinking).join('');
      const calls = blocks.filter((b) => b.type === 'tool_use');
      calls.forEach((c) => names.set(c.id, c.name));
      out.push({
        role: 'assistant',
        content: text,
        ...(thinking ? { thinking } : {}),
        ...(calls.length ? { tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.input || {} } })) } : {}),
      });
    } else {
      for (const b of blocks.filter((x) => x.type === 'tool_result')) {
        const text = typeof b.content === 'string' ? b.content : (b.content || []).map((c) => c.text || '').join('\n');
        out.push({ role: 'tool', content: (b.is_error ? 'ERROR: ' : '') + text, tool_name: names.get(b.tool_use_id) });
      }
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const images = blocks.filter((b) => b.type === 'image').map((b) => b.source.data);
      if (text || images.length) out.push({ role: 'user', content: text, ...(images.length ? { images } : {}) });
    }
  }
  return out;
}

// POST with no idle timeout. Node's fetch (undici) aborts a response body that stays silent for 300 s
// ("terminated"); Ollama sends a tool call only once it is fully generated, which on a slow local model
// can take far longer. node:http has no such timeout; the caller's AbortSignal still cancels the request.
function postNoTimeout(url, payload, watchdog) {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? require('node:https') : require('node:http');
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }, signal: watchdog.signal }, (res) => {
      watchdog.onHeaders();
      resolve({
        ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: res,
        text: async () => { let t = ''; for await (const c of res) t += c; return t; },
      });
    });
    watchdog.onConnectStart();
    req.on('socket', (socket) => {
      if (!socket.connecting && (u.protocol !== 'https:' || /** @type {import("node:tls").TLSSocket} */ (socket).authorized || req.reusedSocket)) watchdog.onConnected();
      else socket.once(u.protocol === 'https:' ? 'secureConnect' : 'connect', watchdog.onConnected);
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function* readNDJSON(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) yield JSON.parse(line);
    }
    if (buffer.length > 16 * 1024 * 1024) throw new Error('Ollama stream record exceeds 16 MiB.');
  }
  buffer += decoder.decode();
  if (buffer.trim()) yield JSON.parse(buffer.trim());
}

async function streamTurn({ baseUrl: rawUrl, model, system, messages, tools = [], signal, emit, numCtx = 16384, effort, maxOutputTokens = undefined, firstTokenTimeoutMs, streamStallMs, timeouts = undefined, stableSystem = undefined, liveContext = undefined, onModel, observe = undefined }) {
  const prompt = withLiveContext(system, messages, stableSystem, liveContext);
  const baseUrl = fixUrl(rawUrl);
  const actualCtx = isRemote(baseUrl) ? numCtx : effectiveCtx(model, numCtx);
  const think = mapEffortToThink(model, effort);
  const body = {
    model: bare(model), stream: true, messages: toMessages(prompt.system, prompt.messages),
    options: { num_ctx: actualCtx, ...(maxOutputTokens ? { num_predict: maxOutputTokens } : {}) },
    ...(think !== undefined ? { think } : {}),
    ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) } : {}),
  };

  const plan = timeouts || timeoutPolicy({ provider: 'ollama', model, baseURL: baseUrl,
    overrides: { firstTokenTimeoutMs, streamStallMs }, system, messages });
  const watchdog = createStreamWatchdog({ ...plan, signal, observe, onHeaders: () => onModel?.({ model, phase: 'waiting' }),
    stillThere: async () => { const r = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(10_000) }); await r.body?.cancel(); return r.ok; } });

  let emitted = false;
  const rawEmit = emit;
  emit = (t, p) => {
    if (/delta|block-start/.test(t)) emitted = true;
    rawEmit?.(t, p);
  };

  try {
    let r;
    try { r = await postNoTimeout(`${baseUrl}/api/chat`, JSON.stringify(body), watchdog); } catch (e) {
      if (watchdog.stalled) throw watchdog.toError(model);
      if (signal?.aborted) throw e;
      throw Object.assign(new Error(`Cannot reach Ollama at ${baseUrl}. Start Ollama (or check the URL in Settings).`), { status: 0, cause: e });
    }
    if (!r.ok) {
      let t = await r.text();
      if (r.status === 400 && think !== undefined && /think/i.test(t)) {
        delete body.think;
        r = await postNoTimeout(`${baseUrl}/api/chat`, JSON.stringify(body), watchdog);
        if (!r.ok) t = await r.text();
      }
      if (!r.ok) {
        throw Object.assign(new Error(`Ollama error ${r.status}: ${t.slice(0, 300)}${/does not support tools/i.test(t) ? ' — pick a model with tool support (e.g. qwen3, llama3.1, mistral-nemo).' : ''}`), { status: r.status });
      }
    }
    const content = [];
    let textIdx = -1, thinkIdx = -1, usage = {}, doneReason = null, reportedModel;
    let done;
    for await (const ev of readNDJSON(r.body)) {
      if (ev.error) throw new Error(`Ollama: ${ev.error}`);
      if (ev.model && ev.model !== reportedModel) {
        reportedModel = ev.model;
        onModel?.({ model, reportedModel, phase: emitted ? 'streaming' : 'waiting' });
      }
      const msg = ev.message || {};
      if (msg.content || msg.thinking || msg.tool_calls?.length) watchdog.onChunk();
      if (msg.thinking) {
        if (thinkIdx < 0) { content.push({ type: 'thinking', thinking: '' }); thinkIdx = content.length - 1; emit('block-start', { index: thinkIdx, blockType: 'thinking' }); }
        content[thinkIdx].thinking += msg.thinking; emit('thinking-delta', { index: thinkIdx, text: msg.thinking });
      }
      if (msg.content) {
        if (thinkIdx >= 0 && textIdx < 0) emit('block-stop', { index: thinkIdx });
        if (textIdx < 0) { content.push({ type: 'text', text: '' }); textIdx = content.length - 1; emit('block-start', { index: textIdx, blockType: 'text' }); }
        content[textIdx].text += msg.content; emit('text-delta', { index: textIdx, text: msg.content });
      }
      for (const tc of msg.tool_calls || []) {
        let args = tc.function?.arguments ?? {};
        if (typeof args === 'string') {
          try { args = parseToolJson(args); }
          catch { throw new Error(`Malformed tool call JSON from ${model}`); }
        }
        const block = { type: 'tool_use', id: 'ol_' + crypto.randomBytes(6).toString('hex'), name: tc.function?.name, input: args };
        content.push(block);
        const index = content.length - 1;
        emit('block-start', { index, blockType: 'tool_use', name: block.name, id: block.id });
        emit('input-delta', { index, partial: JSON.stringify(args) });
        emit('block-stop', { index });
      }
      if (ev.done) {
        done = ev;
        const cached = Number(ev.cached_prompt_eval_count) || 0;
        usage = { input_tokens: Math.max(0, (ev.prompt_eval_count || 0) - cached), output_tokens: ev.eval_count || 0,
          ...(cached ? { cache_read_input_tokens: cached } : {}) };
        doneReason = ev.done_reason;
        break;
      }
    }
    watchdog.signal.throwIfAborted();
    if (!done) throw Object.assign(new Error('Ollama connection ended before its completion event.'), { code: 'EINCOMPLETESTREAM' });
    watchdog.complete({
      ...(typeof done.cached_prompt_eval_count === 'number' ? { cachedInputTokens: done.cached_prompt_eval_count } : {}),
      ...(done.eval_duration > 0 ? { generationTokensPerSecond: (done.eval_count || 0) * 1e9 / done.eval_duration } : {}),
      ...(done.load_duration != null ? { loadMs: done.load_duration / 1e6 } : {}),
      ...(done.prompt_eval_duration > 0 ? { promptMs: done.prompt_eval_duration / 1e6,
        promptTokensPerSecond: (done.prompt_eval_count || 0) * 1e9 / done.prompt_eval_duration } : {}),
    });
    if (textIdx >= 0) emit('block-stop', { index: textIdx });
    else if (thinkIdx >= 0) emit('block-stop', { index: thinkIdx });
    if (!content.some((b) => b.type === 'tool_use')) {
      for (const b of content) {
        if (b.type !== 'text') continue;
        const { calls, cleanedText } = extractTextToolCalls(b.text, tools.map((t) => t.name));
        if (calls.length) {
          b.text = cleanedText;
          for (const c of calls) {
            const block = { type: 'tool_use', id: 'ol_' + crypto.randomBytes(6).toString('hex'), name: c.name, input: c.input };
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
    return { content: content.filter((b) => !(b.type === 'text' && !b.text)), model, reportedModel, stop_reason: doneReason === 'length' ? 'max_tokens' : hasTools ? 'tool_use' : 'end_turn', usage };
  } catch (err) {
    const error = watchdog.stalled ? watchdog.toError(model) : err;
    if (emitted && error && typeof error === 'object') error.partialStream = true;
    throw error;
  } finally { watchdog.cleanup(); }

}

module.exports = { autoCtx, isOllama, isCloud, listModels, streamTurn, pull, validPullName, friendly, RECOMMENDED, parseToolJson, extractTextToolCalls, effectiveCtx, mapEffortToThink, toMessages };
