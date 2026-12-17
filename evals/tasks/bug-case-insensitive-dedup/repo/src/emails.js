function dedupeEmails(list) {
  return [...new Set(list)];
}
module.exports = { dedupeEmails };
