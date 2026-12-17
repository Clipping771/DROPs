const fs = require('fs');
function acquireLock(lockPath, staleMs = 30000, now = Date.now()) {
  if (fs.existsSync(lockPath)) throw new Error('ELOCKED');
  fs.writeFileSync(lockPath, String(now));
}
module.exports = { acquireLock };
