function compareSemver(a, b) {
  const x = Number(String(a).split('.')[0]); const y = Number(String(b).split('.')[0]);
  return x === y ? 0 : x > y ? 1 : -1;
}
module.exports = { compareSemver };
