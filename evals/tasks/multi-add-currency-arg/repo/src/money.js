function formatMoney(cents) { return `USD ${(cents / 100).toFixed(2)}`; }
module.exports = { formatMoney };
