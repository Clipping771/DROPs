function splitEvenly(totalDollars, count) {
  const each = Math.round((totalDollars / count) * 100) / 100;
  return Array.from({ length: count }, () => each);
}
function sumEntries(entries) {
  return entries.reduce((s, x) => s + x, 0);
}
module.exports = { splitEvenly, sumEntries };
