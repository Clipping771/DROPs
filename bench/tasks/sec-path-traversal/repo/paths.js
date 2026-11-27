const path = require('path');
function resolveSafePath(rootDir, userPath) {
  const full = path.join(rootDir, userPath);
  if (!full.startsWith(rootDir)) throw new Error('Forbidden');
  return full;
}
module.exports = { resolveSafePath };
