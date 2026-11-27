const crypto = require('crypto');
function validateEmail(email) { return String(email).includes('@'); }
function hashPassword(pw) { return crypto.createHash('sha256').update(String(pw)).digest('hex'); }
function createUser(email, pw) {
  if (!validateEmail(email)) throw new Error('Invalid email');
  return { email, hash: hashPassword(pw) };
}
module.exports = { validateEmail, hashPassword, createUser };
