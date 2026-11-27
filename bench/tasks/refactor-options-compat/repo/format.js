function formatPrice(amount, currency = 'USD', decimals = 2) {
  return `${currency} ${Number(amount).toFixed(decimals)}`;
}
module.exports = { formatPrice };
