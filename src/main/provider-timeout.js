'use strict';

const { PROVIDERS } = require('./model-ids');

const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 60_000;
const DEFAULT_STREAM_STALL_MS = 45_000;
// A server that answered and is silent is usually a model thinking without showing it: a small free model was
// measured at 167 s before its first word. Only a server that never answers is given up on early.
const QUIET_THINKING_MS = 300_000;
const TIMEOUT_FIELDS = ['connectionTimeoutMs', 'responseHeaderTimeoutMs', 'firstTokenTimeoutMs', 'streamStallMs', 'requestTimeoutMs'];
const REASONING = /(?:muse-glimmer|deepseek-r1|gpt-oss|reasoning|thinking|(?:^|:)o[134](?:-|$))/i;

/** @typedef {{connectionTimeoutMs?: number, responseHeaderTimeoutMs?: number, firstTokenTimeoutMs?: number, streamStallMs?: number, requestTimeoutMs?: number}} TimeoutValues */

const isLoopback = (host) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host);
function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}
function isRemote(url) {
  const host = hostOf(url);
  return Boolean(host) && !isLoopback(host);
}

// A tunnel or a rented GPU's own address: nobody sells a hosted API there.
const TUNNEL = /(?:^|\.)(?:trycloudflare\.com|ngrok(?:-free)?\.(?:dev|app|io)|loca\.lt|ts\.net|pinggy\.(?:link|io)|devtunnels\.ms|proxy\.runpod\.net|gradio\.live)$/;
const PRIVATE = /^(?:10|127)\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^\[f[cd]|\.(?:local|lan|internal|home\.arpa)$/;
// "qwen4:latest", "llama3:8b-q4": the names Ollama gives its models. A hosted API does not use them.
const OLLAMA_TAG = /^[^:]+:(?:latest|\d+(?:\.\d+)?[bm](?:-[\w.-]+)?)$/i;

const isCustom = (provider) => provider === 'custom' || (!Object.hasOwn(PROVIDERS, provider) && !['anthropic', 'gemini', 'ollama'].includes(provider));
/**
 * A model server the user runs or rents. It may load the model first and serves one request at a time, so it is waited
 * for longer. Other custom endpoints keep the short limit: one that never answers is given up on early.
 */
function isOwnServer(provider, model, baseURL) {
  const host = isCustom(provider) ? hostOf(baseURL) : '';
  if (!host) return false;
  return isLoopback(host) || PRIVATE.test(host) || TUNNEL.test(host) || /(?:^|[./-])kaggle(?:[./-]|$)/i.test(baseURL)
    || !host.includes('.') || OLLAMA_TAG.test(String(model).slice(String(model).indexOf(':') + 1));
}

function inputSize(system, messages) {
  let chars = system?.length || 0;
  for (const message of messages || []) {
    if (typeof message.content === 'string') chars += message.content.length;
    else for (const block of message.content || []) {
      if (typeof block.text === 'string') chars += block.text.length;
      if (typeof block.content === 'string') chars += block.content.length;
      if (block.type === 'image') chars += 4000;
    }
  }
  return Math.ceil(chars / 4);
}

function timeoutPolicy({ provider, model, baseURL = '', settings = /** @type {any} */ ({}), overrides = {}, history = undefined, system, messages, maxOutputTokens = undefined }) {
  const remote = isRemote(baseURL);
  const ownServer = isOwnServer(provider, model, baseURL);
  const compatibleRemote = remote && (ownServer || /muse-glimmer/i.test(model));
  const ollama = provider === 'ollama';
  const selfHosted = ollama || ownServer || compatibleRemote || provider === 'lmstudio';
  const reasoning = REASONING.test(model);
  const remoteInference = (ollama && remote) || compatibleRemote;
  const base = remoteInference ? 180_000 : selfHosted ? 120_000 : reasoning ? 90_000
    : provider === 'gemini' || provider === 'anthropic' ? 60_000 : 45_000;
  let first = base;
  // Any other custom endpoint: once it has been seen to be slow, that is allowed for.
  if (selfHosted || reasoning || (isCustom(provider) && history?.ttftMs > 0)) {
    const tokens = inputSize(system, messages);
    const processing = history?.promptTokensPerSecond > 0 ? (tokens / history.promptTokensPerSecond) * 1000 : 0;
    const estimate = Math.max((history?.ttftMs || 0) * 1.5, processing * 1.3 + (history?.loadMs || 0) + 10_000);
    const largePrompt = Math.max(0, tokens - 8192) * (remoteInference ? 4 : 2);
    first = Math.round(Math.min(600_000, base + 180_000, Math.max(base + largePrompt, estimate)));
  }
  const duration = selfHosted ? 900_000 : 600_000;
  const estimatedDuration = selfHosted && history?.generationTokensPerSecond > 0 && maxOutputTokens > 0
    ? first + Math.ceil((maxOutputTokens * 1250) / history.generationTokensPerSecond) : duration;
  // Many servers people run themselves send nothing while the model writes a tool call: a whole file is one long silence.
  // Cutting it off starts the same file again, and again. So the silence may last as long as a large file takes there.
  const quietWriting = selfHosted && history?.generationTokensPerSecond > 0 ? Math.min(600_000, Math.round(12_000_000 / history.generationTokensPerSecond)) : 0;
  const timeouts = {
    ...(remoteInference ? { connectionTimeoutMs: 30_000 } : {}),
    firstTokenTimeoutMs: first,
    streamStallMs: selfHosted ? Math.max(remoteInference ? 120_000 : 300_000, quietWriting) : provider === 'gemini' ? 60_000 : DEFAULT_STREAM_STALL_MS,
    requestTimeoutMs: Math.min(1_800_000, Math.max(duration, estimatedDuration)),
    ...pickTimeouts(settings),
    ...pickTimeouts(settings.providerTimeouts?.providers?.[provider]),
    ...pickTimeouts(settings.providerTimeouts?.models?.[model]),
    ...pickTimeouts(overrides),
  };
  if (remoteInference) timeouts.responseHeaderTimeoutMs ??= timeouts.firstTokenTimeoutMs;
  // Gemini and Claude show their thinking as it happens. A limit the user set is kept as it is.
  const userLimit = [settings, settings.providerTimeouts?.providers?.[provider], settings.providerTimeouts?.models?.[model], overrides]
    .some((values) => pickTimeouts(values).firstTokenTimeoutMs);
  if (!userLimit && provider !== 'gemini' && provider !== 'anthropic') {
    // Ollama behind a tunnel does not even answer before a tool call is written, so a file of 150 lines looks like a dead
    // server. It was cut off after two minutes and started again, four times. A server that still answers is waited for.
    const patientMs = selfHosted ? Math.max(QUIET_THINKING_MS, Math.min(600_000, timeouts.firstTokenTimeoutMs + quietWriting)) : 0;
    return { ...timeouts, quietThinkingMs: Math.max(QUIET_THINKING_MS, timeouts.firstTokenTimeoutMs), ...(patientMs > timeouts.firstTokenTimeoutMs ? { patientMs } : {}) };
  }
  return timeouts;
}

function pickTimeouts(values) {
  const result = /** @type {TimeoutValues} */ ({});
  for (const field of TIMEOUT_FIELDS) {
    const value = values?.[field];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) result[field] = value;
  }
  return result;
}

function validateTimeoutOverrides(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Provider timeouts must be a JSON object.');
  for (const [scope, entries] of Object.entries(value)) {
    if (!['providers', 'models'].includes(scope) || !entries || typeof entries !== 'object' || Array.isArray(entries)) {
      throw new Error('Provider timeouts accept providers and models objects.');
    }
    if (Object.keys(entries).length > 200) throw new Error('Too many timeout overrides.');
    for (const entry of Object.values(entries)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Each timeout override must be an object.');
      for (const [field, ms] of Object.entries(entry)) {
        if (!TIMEOUT_FIELDS.includes(field) || typeof ms !== 'number' || !Number.isFinite(ms) || ms < 50 || ms > 3_600_000) {
          throw new Error(`Invalid ${field}. Use milliseconds between 50 and 3600000.`);
        }
      }
    }
  }
}

/**
 * First-token time runs from dispatch. An optional header deadline runs alongside it. With quietThinkingMs, the
 * server's answer (its headers) moves the first-token limit to that time, also counted from dispatch.
 * idle starts only with model output. Transport events never extend either budget.
 * @param {TimeoutValues & {quietThinkingMs?: number, patientMs?: number, stillThere?: () => Promise<boolean>, signal?: AbortSignal, onHeaders?: () => void, observe?: (metrics: any) => void}} [opts]
 */
function createStreamWatchdog(opts = {}) {
  const first = Math.max(50, opts.firstTokenTimeoutMs || DEFAULT_FIRST_TOKEN_TIMEOUT_MS);
  const idle = Math.max(50, opts.streamStallMs || DEFAULT_STREAM_STALL_MS);
  const ac = new AbortController();
  const started = performance.now();
  let phase = 'first-token';
  let budget = first;
  let failure = null;
  let ttftMs;
  let lastProgress;
  let headersMs;
  let asked = false;
  const timers = new Map();
  const disarm = (name) => { clearTimeout(timers.get(name)); timers.delete(name); };
  const cleanup = () => {
    for (const name of timers.keys()) disarm(name);
    opts.signal?.removeEventListener('abort', cancel);
  };
  const cancel = () => { cleanup(); ac.abort(opts.signal?.reason); };
  const arm = (name, ms, deadline, limit = ms) => {
    disarm(name);
    if (!ms || ac.signal.aborted) return;
    const giveUp = () => {
      failure = { phase: deadline, ms: limit };
      cleanup();
      ac.abort();
    };
    timers.set(name, setTimeout(() => {
      // Silence of a server the user runs: once it is asked whether it is still there, and then waited for.
      const silent = headersMs === undefined && phase === 'first-token' && (name === 'progress' || name === 'headers');
      if (!silent || asked || !opts.stillThere || !(opts.patientMs > limit)) return giveUp();
      asked = true;
      disarm('progress');
      disarm('headers');
      Promise.resolve().then(opts.stillThere).catch(() => false).then((alive) => {
        if (ac.signal.aborted || headersMs !== undefined || phase !== 'first-token') return;
        if (!alive) return giveUp();
        budget = opts.patientMs;
        arm('progress', Math.max(1, budget - (performance.now() - started)), phase, budget);
      });
    }, ms));
  };
  if (opts.signal?.aborted) cancel();
  else opts.signal?.addEventListener('abort', cancel, { once: true });
  arm('maximum', opts.requestTimeoutMs, 'maximum-duration');
  arm('progress', first, phase);
  arm('headers', opts.responseHeaderTimeoutMs, 'response-headers');
  const onHeaders = () => {
    disarm('connection');
    disarm('headers');
    if (headersMs !== undefined) return;
    headersMs = performance.now() - started;
    if (phase === 'first-token' && opts.quietThinkingMs > first) {
      budget = opts.quietThinkingMs;
      arm('progress', Math.max(1, budget - headersMs), phase, budget);
    }
    opts.onHeaders?.();
  };
  const onChunk = () => {
    if (ac.signal.aborted) return;
    if (headersMs === undefined) onHeaders();
    const now = performance.now();
    ttftMs ??= now - started;
    lastProgress = Date.now();
    if (phase === 'inter-chunk') return;
    phase = 'inter-chunk';
    budget = idle;
    disarm('progress');
    scheduleIdle(idle);
  };
  // Use one running idle timer during generation instead of allocating a timer for every token.
  function scheduleIdle(ms) {
    timers.set('progress', setTimeout(() => {
      const left = idle - (Date.now() - lastProgress);
      if (left > 1) return scheduleIdle(left);
      failure = { phase, ms: budget };
      cleanup();
      ac.abort();
    }, ms));
  }
  return {
    signal: ac.signal,
    get stalled() { return !!failure && !opts.signal?.aborted; },
    get phase() { return failure?.phase || phase; },
    onConnectStart: () => arm('connection', opts.connectionTimeoutMs, 'connection'),
    onConnected: () => disarm('connection'),
    onHeaders,
    onChunk,
    complete: (extra = {}) => opts.observe?.({ ttftMs, headersMs, generationMs: lastProgress === undefined ? undefined : performance.now() - started - ttftMs, ...extra }),
    toError(model = '') {
      const { phase: stage, ms } = failure || { phase, ms: budget };
      const sec = Math.max(1, Math.round(ms / 1000));
      return Object.assign(new Error(`${model ? 'Provider ' + model : 'Provider'} timed out (${stage} after ${sec}s).`), {
        status: 408, code: 'ESTREAMSTALL', stalled: true, phase: stage, partialStream: false, noReply: headersMs === undefined,
      });
    },
    cleanup,
  };
}

// Use pooled connections with a TCP/TLS deadline and no hidden fetch body/header
// deadline. The request watchdog owns inference deadlines.
const dispatchers = new Map();
function sdkTransport(timeouts) {
  if (!timeouts.connectionTimeoutMs && timeouts.firstTokenTimeoutMs < 300_000 && timeouts.streamStallMs < 300_000) return {};
  const connectionTimeoutMs = timeouts.connectionTimeoutMs || 15_000;
  const { Agent, fetch } = require('undici');
  let dispatcher = dispatchers.get(connectionTimeoutMs);
  if (!dispatcher) {
    dispatcher = new Agent({ connect: { timeout: connectionTimeoutMs }, headersTimeout: 0, bodyTimeout: 0 });
    dispatchers.set(connectionTimeoutMs, dispatcher);
    if (dispatchers.size > 8) {
      const oldest = dispatchers.keys().next().value;
      dispatchers.get(oldest).close().catch(() => {});
      dispatchers.delete(oldest);
    }
  }
  return { fetch, fetchOptions: { dispatcher } };
}

function transportFailureCode(error) {
  for (let cause = error, i = 0; cause && i < 5; cause = cause.cause, i++) {
    if (typeof cause.code === 'string') return cause.code;
  }
  return '';
}

/**
 * Tokens a second of one answer. A server that sends a tool call only when it is complete shows its first sign at the
 * very end: then the whole wait was writing, and the time after the first sign says nothing.
 */
function writingSpeed({ ttftMs = 0, generationMs = 0 }, tokens) {
  if (!(tokens > 0)) return undefined;
  if (tokens >= 10 && generationMs < 1000 && ttftMs > generationMs * 5) return tokens * 1000 / (ttftMs + generationMs);
  return generationMs >= 100 ? tokens * 1000 / generationMs : undefined;
}

module.exports = { timeoutPolicy, writingSpeed, isRemote, isOwnServer, sdkTransport, transportFailureCode, validateTimeoutOverrides, createStreamWatchdog, DEFAULT_FIRST_TOKEN_TIMEOUT_MS, DEFAULT_STREAM_STALL_MS };
