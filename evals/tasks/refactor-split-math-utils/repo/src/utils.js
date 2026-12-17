function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }
function sum(arr) { return arr.reduce((a, b) => a + b, 0); }
function titleCase(s) { return String(s).replace(/\b\w/g, (c) => c.toUpperCase()); }
module.exports = { clamp, sum, titleCase };
