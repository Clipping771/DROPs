# Provider timeout and inference verification

Baseline Git revision `180a0a2`. Measurements use simulated providers and local fixture projects. The Kaggle endpoint, Cloudflare tunnel, and Tesla T4 GPUs were unavailable for live verification.

## Root cause and severity

| Severity | Finding | Evidence |
| --- | --- | --- |
| High | Muse Glimmer through an OpenAI-compatible tunnel inherited the generic 45-second first-token deadline. Native Ollama's longer deadline could never apply to that route. | [Baseline OpenAI adapter](https://github.com/Clipping771/DROPs/blob/180a0a2/src/main/oai.js#L156-L200), [baseline native Ollama adapter](https://github.com/Clipping771/DROPs/blob/180a0a2/src/main/ollama.js#L212-L246) |
| High | Empty or metadata-only SSE/NDJSON events reset stall timers. Some streams could complete locally after a cancelled HTTP request or before a remote tool-call completion marker. | [Baseline OpenAI stream parser](https://github.com/Clipping771/DROPs/blob/180a0a2/src/main/oai.js#L230-L282), [baseline Ollama stream parser](https://github.com/Clipping771/DROPs/blob/180a0a2/src/main/ollama.js#L283-L348) |
| High | Gemini could translate an underlying transport failure into generic HTTP 429 after one adapter attempt, concealing the original error from the shared retry classifier. The agent's last-resort local switch could also run after partial output. | [Baseline Gemini retries](https://github.com/Clipping771/DROPs/blob/180a0a2/src/main/gemini.js#L165-L204), [baseline agent recovery](https://github.com/Clipping771/DROPs/blob/180a0a2/src/main/agent.js#L917-L944) |
| Medium | The OpenAI-compatible and native Ollama system prefix changed with the execution ledger. A duplicate successful read reused execution while sending the same large result twice. The desktop RAM cap was also applied to native remote Ollama. | [Baseline context assembly](https://github.com/Clipping771/DROPs/blob/180a0a2/src/main/agent.js#L899-L909), [baseline duplicate reads](https://github.com/Clipping771/DROPs/blob/180a0a2/src/main/agent.js#L1506-L1528), [baseline context window policy](https://github.com/Clipping771/DROPs/blob/180a0a2/src/main/providers.js#L288-L303) |

Controlled-clock reproduction at the baseline, using OpenAI-compatible Muse Glimmer with a mock gateway that held response headers:

```text
{"phase":"first-token","code":"ESTREAMSTALL","message":"Provider timed out (no response for 45s)."}
✔ remote Muse Glimmer over OpenAI-compatible transport reproduces the default failure
```

## Changes

- [Provider policy](../../src/main/provider-timeout.js) and [routing](../../src/main/providers.js) use separate connection, response-header, first-token, stream idle, and total-request budgets. First-token includes time spent waiting for headers. Remote Ollama, Cloudflare tunnels, and Muse Glimmer-compatible remote endpoints start at 180 s for first token, 30 s to connect, 120 s of stream idle, and 900 s overall. Reasoning models start at 90 s, local Ollama at 120 s, and existing cloud transport defaults remain 45 or 60 s. Success-only telemetry and estimated prompt size can extend slower profiles within fixed bounds. Per-profile overrides take precedence over adaptation. Standard cloud requests keep their normal SDK transport when no transport override is needed.
- The [OpenAI-compatible](../../src/main/oai.js), [Gemini](../../src/main/gemini.js), [native Ollama](../../src/main/ollama.js), and [Anthropic](../../src/main/providers.js) streaming paths distinguish model output, reasoning, and tool calls from transport activity. Incomplete tool responses cannot execute. Cancellation reaches the request and stays a cancellation even when an SDK closes its iterator cleanly. The [shell tool](../../src/main/tools.js) has its own configurable default with the existing 600 s ceiling and individual overrides.
- The model orchestrator owns retry timing and `Retry-After`. The fallback chain considers up to three eligible models, including the requested model when available. Confirmed transport, authentication, context-size, rate-limit, overload, and inference-timeout failures are distinguished. Failed TTFT samples do not train the budget or trip the general outage counter. Partial streams cannot trigger transparent retry or fallback. A specific invalid tool JSON error can still trigger a corrected request before any tool executes.
- [Context serialization](../../src/main/provider-context.js) keeps the system prefix stable for Ollama and compatible endpoints, moves the live ledger to the current request, and preserves the original transcript. [The agent](../../src/main/agent.js) sends one full successful large read per identical read batch and retains the other tool result IDs. The existing relevance ranking, compaction, proof, verification, and tool permission logic remain in the request path. Observed cache and native evaluation metrics are used only when exposed by the provider.
- [Model settings](../../src/renderer/settings-ui.js) save validated per-provider and per-model timeout overrides for desktop and CLI. [Request status](../../src/renderer/panels.js) differentiates connecting, waiting for model output, responding, and retrying.

## Repeated before-and-after benchmark

[Benchmark runner](../../bench/provider-stream.js). Run `node bench/provider-stream.js /path/to/checkout` against each revision. Two separate processes per revision ran in alternating order on the same Linux environment. Each process used 60 fast SSE requests, 24 measured three-turn coding fixtures plus one warm-up, 10 explicit HTTP 503 requests, and 10 cancellations before model output. The coding fixture requests two identical reads before one write and verifies the file on disk. Ranges below span the two runs. CPU is process CPU time across the workload. RSS is end-minus-start process RSS, not peak or retained memory.

| Metric | Baseline | Candidate |
| --- | ---: | ---: |
| TTFT, median / P95 (ms) | 1.93–2.28 / 2.87–6.05 | 1.91–3.89 / 4.88–9.01 |
| Fast response, median / P95 (ms) | 2.00–2.48 / 3.03–6.16 | 1.98–4.11 / 5.02–9.18 |
| Coding task, median / P95 (ms) | 40.25–51.39 / 73.32–74.06 | 34.56–40.21 / 58.11–83.72 |
| HTTP 503 detection, median / P95 (ms) | 2.75–2.91 / 6.64–7.30 | 2.71–2.92 / 4.72–6.72 |
| Cancellation settle, median / P95 (ms) | 0.40–0.49 / 3.57–5.10 | 0.47–0.48 / 3.76–5.70 |
| Cancellation returned a cancellation error | 0/20 | 20/20 |
| Completed coding fixtures | 48/48 | 48/48 |
| Successful-workload HTTP requests per run | 135 | 135 |
| Request payload per run | 3,848,120 B | 3,457,095 B (10.2% lower) |
| Distinct normalized coding system prefixes per run | 16 | 8 |
| CPU per run | 2,259–3,038 ms | 2,390–2,922 ms |
| RSS delta per run | 157.2–158.2 MB | 153.2–159.8 MB |

The benchmark captures actual bytes sent and synthetic HTTP latency. It cannot measure live input tokenization, cache-hit rate, prompt evaluation time, model tokens/s, live timeout or retry frequency, or model coding quality. The fast measurements vary across runs. An equivalence or speedup claim needs a longer live paired benchmark.

## Configuration

In **Settings → Models & cost → Request timeouts**, use the full model ID from the picker. Try the built-in remote profile first. For a measured cold start near five minutes, an example override is:

```json
{
  "models": {
    "custom:muse-glimmer": {
      "firstTokenTimeoutMs": 330000,
      "responseHeaderTimeoutMs": 330000,
      "streamStallMs": 120000,
      "requestTimeoutMs": 900000
    }
  }
}
```

A tunnel-generated HTTP error can arrive sooner than a local deadline. If the tunnel fails while Ollama is still processing, inspect its logs and consider the native Ollama endpoint or a tunnel that can keep the response open. Increasing the DROPs deadline cannot extend an upstream limit.

## Acceptance

| Criterion | Verdict | Evidence |
| --- | --- | --- |
| Healthy slow providers avoid premature local timeouts | PASS in simulation, INCONCLUSIVE live | Virtual delays of 60, 120, and 300 s completed. The 300 s warm-up used a 330 s model override. |
| Healthy fast providers remain equally fast | INCONCLUSIVE | The loopback latency ranges overlap and the candidate had a higher P95 in these two runs. The normal SDK transport is retained for the fast path. |
| Confirmed failures handled efficiently | PASS in simulation | HTTP 503 detection stayed within a few milliseconds. Auth and invalid requests are excluded from transient retry. |
| Reduce context processing overhead | PASS for transmitted bytes, INCONCLUSIVE for inference | Request payload fell 10.2%. Live tokenizer, GPU evaluation time, and cache hits were unavailable. |
| Responsive streaming | PASS in simulation | Real split SSE, empty events, reasoning deltas, stalled streams, and interrupted completion are covered. |
| User cancellation | PASS in simulation | 20/20 candidate aborts rejected, with a sub-millisecond median. |
| Eliminate retry amplification | PASS in regression tests | The managed path suppresses adapter retries, bounds candidates and backoff, and protects partial responses and duplicate tool IDs. |
| Preserve coding intelligence and correctness | PASS for deterministic fixtures, INCONCLUSIVE for live model quality | 48/48 coding fixtures, tool, and compaction tests. |
| Preserve security and verification | PASS in repository tests | Existing tool permissions, LoopGuard, and proof checks remain in the execution path. |
| Relevant test suites pass | PASS | 494 CI tests and four focused Electron tests passed. |
| No additional paid infrastructure | PASS | Local policy, existing SDKs, and loopback tests. |

## Test output

```text
$ npm run test:ci
✔ OpenAI-compatible providers: streamed tool call + answer through the agent loop (mock server)
✔ remote inference survives 60s before a response
✔ remote inference survives 120s before a response
✔ remote inference survives 300s before a response
✔ empty SSE events do not extend warmup and reasoning deltas sustain long generation
✔ connection, headers, idle, total duration and user cancellation are independent
✔ the OpenAI SDK assembles split SSE chunks and aborts malformed or interrupted tool streams
✔ an output limit takes precedence over a parsed tool call
ℹ tests 494
ℹ pass 494
ℹ fail 0
ℹ skipped 0
```

The first CI run found a catalog assertion that also failed on the unchanged baseline. The corrected test verifies that embedding IDs stay visible in the catalog and are disabled for chat. It then exercises a real mock-provider tool round trip and cache usage accounting. Four focused Electron tests passed. ESLint, TypeScript, and `git diff --check` passed.

## Modified files

- Inference and transport: `src/main/provider-timeout.js`, `src/main/providers.js`, `src/main/oai.js`, `src/main/ollama.js`, `src/main/gemini.js`.
- Context and tools: `src/main/provider-context.js`, `src/main/agent.js`, `src/main/tools.js`.
- Settings and status: `src/main/store.js`, `src/renderer/settings-ui.js`, `src/renderer/panels.js`.
- Dependencies and verification: `package.json`, `package-lock.json`, `tests/provider-timeout.test.js`, `tests/features.test.js`, `bench/provider-stream.js`, `docs/audit/provider-timeouts.md`.
