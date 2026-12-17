const { formatMoney } = require('./money');
function formatReceipt(cents) { return `Total: ${formatMoney(cents)}`; }
module.exports = { formatReceipt };
