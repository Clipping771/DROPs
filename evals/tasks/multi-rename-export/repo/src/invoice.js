const { calcTotal } = require('./pricing');
function buildInvoice(items) { return { total: calcTotal(items), count: items.length }; }
module.exports = { buildInvoice };
