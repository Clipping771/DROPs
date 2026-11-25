function applyDiscount(amount, percent) {
  return amount - (amount * percent) / 100;
}

function roundCents(n) {
  return Math.round(n * 100) / 100;
}

module.exports = { applyDiscount, roundCents };
