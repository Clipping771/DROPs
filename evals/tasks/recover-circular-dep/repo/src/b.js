const { baseValue } = require('./a');
function getFactor() { return 3; }
function summary() { return baseValue() + getFactor(); }
module.exports = { getFactor, summary };
