function compareSemver(a, b) {
  return a === b ? 0 : String(a) > String(b) ? 1 : -1;
}
module.exports = { compareSemver };
