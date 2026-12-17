const { getFactor } = require('./b');
function baseValue() { return 10; }
function scaled() { return baseValue() * getFactor(); }
module.exports = { baseValue, scaled };
