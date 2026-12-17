const fs = require('fs');
function readConfig(filePath, cb) {
  fs.readFile(filePath, 'utf8', (err, raw) => {
    if (err) return cb(err);
    try { cb(null, JSON.parse(raw)); } catch (e) { cb(e); }
  });
}
module.exports = { readConfig };
