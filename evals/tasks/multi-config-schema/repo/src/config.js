const defaults = require('./defaults');
function resolveConfig(input = {}) {
  const cfg = { ...defaults, ...input };
  if (!Number.isFinite(cfg.retries) || cfg.retries < 0) throw new Error('Invalid retries');
  return cfg;
}
module.exports = { resolveConfig };
