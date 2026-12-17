const fs = require('fs');
function loadManifest(filePath) {
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return { ok: true, data };
}
module.exports = { loadManifest };
