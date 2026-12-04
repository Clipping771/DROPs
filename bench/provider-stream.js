'use strict';

// Run with a repository root to compare revisions using exactly the same loopback provider.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const target = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const quantiles = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  return Object.fromEntries([['median', 0.5], ['p95', 0.95]].map(([key, q]) => [key, Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(2))]));
};

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-provider-bench-'));
  process.env.APPDATA = temp;
  process.env.DROPS_USER_DIR = temp;
  const { callModel } = require(path.join(target, 'src/main/providers'));
  const { AgentSession } = require(path.join(target, 'src/main/agent'));
  const store = require(path.join(target, 'src/main/store'));
  let requests = 0;
  let bytes = 0;
  const codingPrefixes = new Set();
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const input = JSON.parse(raw);
    requests++;
    bytes += Buffer.byteLength(raw);
    if (input.model === 'offline') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end('{"error":{"message":"overloaded"}}');
    }
    if (input.model === 'stall') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.flushHeaders();
      return;
    }
    const results = input.messages.filter((message) => message.role === 'tool').length;
    let delta = { content: 'Verified fixture result.' };
    if (input.model === 'coding' && results < 3) {
      const name = results === 0 ? 'read_file' : 'write_file';
      const args = results === 0 ? { path: 'fixture.txt' } : { path: 'fixture.txt', content: 'fixed\n' };
      const calls = results === 0 ? 2 : 1;
      delta = { tool_calls: Array.from({ length: calls }, (_, index) => ({
        index, id: 'call_' + (results + index), type: 'function', function: { name, arguments: JSON.stringify(args) },
      })) };
    }
    if (input.model === 'coding') {
      // Strip the per-fixture workspace path to compare the repeated provider prefix.
      codingPrefixes.add(input.messages[0].content.replace(/code-[a-z0-9]+/gi, 'fixture'));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = { model: input.model, choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] };
    res.end('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const settings = { customProviders: [{ id: 'cp_bench', baseURL: `http://127.0.0.1:${server.address().port}/v1` }],
    maxSteps: 6, autoVerify: false, completionAudit: false, qaAgent: false, specFirst: false, lessons: false, autoFallback: false };
  const deps = { getSettings: () => settings, save: () => {}, send: () => {} };
  const call = (model, extra) => callModel({ model: 'cp_bench:' + model, system: 'Benchmark system.',
    messages: [{ role: 'user', content: 'Answer with the fixture result.' }], tools: [], emit() {},
    deps, state: {}, maxRetryBudgetMs: 0, ...extra });
  const first = [], total = [], coding = [], failure = [], cancellation = [];
  const memStart = process.memoryUsage();
  const cpuStart = process.cpuUsage();
  let codingPassed = 0;
  let cancellationRejected = 0;
  try {
    for (let i = 0; i < 8; i++) await call('fast');
    const requestStart = requests;
    const byteStart = bytes;
    for (let i = 0; i < 60; i++) {
      const start = performance.now();
      let firstMs;
      assert.equal((await call('fast', { emit(event) { if (event === 'text-delta') firstMs ??= performance.now() - start; } })).content[0].text, 'Verified fixture result.');
      first.push(firstMs);
      total.push(performance.now() - start);
    }
    for (let i = -1; i < 24; i++) {
      const folder = fs.mkdtempSync(path.join(temp, 'code-'));
      const file = path.join(folder, 'fixture.txt');
      fs.writeFileSync(file, 'broken\n' + ('fixture line '.repeat(100) + '\n').repeat(6));
      const agent = new AgentSession(store.newSession(folder, {}), deps);
      const start = performance.now();
      await agent.send('Fix fixture.txt', { model: 'cp_bench:coding', mode: 'yolo', effort: 'low' });
      if (i >= 0) {
        coding.push(performance.now() - start);
        if (fs.readFileSync(file, 'utf8') === 'fixed\n') codingPassed++;
      }
      await agent.dispose();
    }
    const completedRequests = requests - requestStart;
    const payloadBytes = bytes - byteStart;
    for (let i = 0; i < 10; i++) {
      let start = performance.now();
      await assert.rejects(call('offline'), { status: 503 });
      failure.push(performance.now() - start);
      const control = new AbortController();
      const pending = call('stall', { signal: control.signal });
      await new Promise((resolve) => setTimeout(resolve, 5));
      start = performance.now();
      control.abort();
      await pending.catch(() => { cancellationRejected++; });
      cancellation.push(performance.now() - start);
    }
    const cpu = process.cpuUsage(cpuStart);
    console.log(JSON.stringify({ firstTokenMs: quantiles(first), endToEndMs: quantiles(total), codingTaskMs: quantiles(coding),
      outageDetectionMs: quantiles(failure), cancellationMs: quantiles(cancellation), codingPassed, codingRuns: coding.length,
      completedRequests, payloadBytes, distinctCodingPrefixes: codingPrefixes.size, cancellationRejected, cpuMs: Math.round((cpu.user + cpu.system) / 1000), rssDeltaBytes: process.memoryUsage().rss - memStart.rss }, null, 2));
    assert.equal(codingPassed, coding.length);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
