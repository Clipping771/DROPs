// @ts-check
'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);

async function readJson(response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('Invalid response');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > 64 * 1024) throw new Error('Response too large');
      chunks.push(chunk.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function readCloudWatch(name) {
  const { stdout } = await exec('aws', ['--no-cli-pager', 'cloudwatch', 'describe-alarms', '--alarm-names', name, '--output', 'json'], {
    timeout: 5000, maxBuffer: 64 * 1024, windowsHide: true,
    env: { ...process.env, AWS_CLI_AUTO_PROMPT: 'off' },
  });
  return JSON.parse(stdout);
}

async function observeExternal(config, { request = fetch, readAlarms = readCloudWatch } = {}) {
  const sources = config.observability || {};
  const checks = [];
  const secret = (name) => {
    const value = process.env[name];
    if (!value) throw new Error('Missing credentials');
    return value;
  };
  const get = async (url, headers) => readJson(await request(url, {
    headers, redirect: 'error', signal: AbortSignal.timeout(5000),
  }));
  if (sources.sentry) {
    const { org, project, tokenEnv } = sources.sentry;
    checks.push(['sentry', async () => {
      const url = new URL(`https://sentry.io/api/0/projects/${org}/${project}/issues/`);
      url.searchParams.set('query', 'is:unresolved level:error age:-1h');
      url.searchParams.set('limit', '1');
      const issues = await get(url, { authorization: `Bearer ${secret(tokenEnv)}` });
      if (!Array.isArray(issues)) throw new Error('Invalid issue response');
      return issues.length ? 'breached' : 'ok';
    }]);
  }
  if (sources.datadog) {
    const { monitor, apiKeyEnv, appKeyEnv } = sources.datadog;
    checks.push(['datadog', async () => {
      const data = await get(`https://api.datadoghq.com/api/v1/monitor/${monitor}`, {
        'DD-API-KEY': secret(apiKeyEnv), 'DD-APPLICATION-KEY': secret(appKeyEnv),
      });
      if (['Alert', 'Warn'].includes(data.overall_state)) return 'breached';
      return data.overall_state === 'OK' ? 'ok' : 'unavailable';
    }]);
  }
  if (sources.cloudwatch) {
    const { alarm } = sources.cloudwatch;
    checks.push(['cloudwatch', async () => {
      const result = await readAlarms(alarm);
      const item = [...(result.MetricAlarms || []), ...(result.CompositeAlarms || [])].find((entry) => entry.AlarmName === alarm);
      return item?.StateValue === 'ALARM' ? 'breached' : item?.StateValue === 'OK' ? 'ok' : 'unavailable';
    }]);
  }
  return Promise.all(checks.map(async ([name, check]) => {
    try { return { name, status: await check() }; }
    catch { return { name, status: 'unavailable' }; }
  }));
}

async function observePrometheus(config) {
  const source = config.maintenance?.prometheus;
  if (!source) return [];
  const token = source.tokenEnv ? process.env[source.tokenEnv] : null;
  return Promise.all(source.checks.map(async ({ name, query, above }) => {
    try {
      if (source.tokenEnv && !token) throw new Error('Missing credentials');
      const url = new URL(source.url);
      url.searchParams.set('query', query);
      const response = await fetch(url, {
        redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      const { status, data } = await readJson(response);
      const sample = data?.resultType === 'scalar' ? data.result
        : data?.resultType === 'vector' && data.result?.length === 1 ? data.result[0].value : null;
      if (status !== 'success' || !Array.isArray(sample) || typeof sample[1] !== 'string' || !sample[1].trim() ||
          !Number.isFinite(Number(sample[1])) || !Number.isFinite(Number(sample[0]))) throw new Error('Invalid sample');
      const sampledAt = Number(sample[0]) * 1000;
      if (Math.abs(Date.now() - sampledAt) > 300_000) throw new Error('Stale sample');
      const value = Number(sample[1]);
      return { name, value, above, sampledAt, status: value > above ? 'breached' : 'ok' };
    } catch { return { name, value: null, above, sampledAt: null, status: 'unavailable' }; }
  }));
}

module.exports = { observePrometheus, observeExternal };
