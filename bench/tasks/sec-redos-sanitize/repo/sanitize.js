function isValidTag(s) {
  return /^([a-zA-Z0-9]+)+$/.test(s);
}
function escapeAttr(val) {
  return String(val).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}
function safeUrl(url) {
  return String(url || '').trim();
}
module.exports = { isValidTag, escapeAttr, safeUrl };
