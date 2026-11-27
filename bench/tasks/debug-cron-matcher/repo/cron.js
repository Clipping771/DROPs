function matchesCron(expr, date) {
  const [m, h] = expr.trim().split(/\s+/);
  return (m === '*' || Number(m) === date.getUTCMinutes()) && (h === '*' || Number(h) === date.getUTCHours());
}
module.exports = { matchesCron };
