// @ts-check
'use strict';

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
      const { status, data } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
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

module.exports = { observePrometheus };
