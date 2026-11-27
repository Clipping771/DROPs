async function requestWithRetry(fetchFn, { retries = 2 } = {}) {
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await fetchFn();
      if (r.status >= 400) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
      return r;
    } catch (e) { last = e; }
  }
  throw last;
}
module.exports = { requestWithRetry };
