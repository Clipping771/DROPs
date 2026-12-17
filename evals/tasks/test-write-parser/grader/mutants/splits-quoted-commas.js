function parseCsvLine(line) {
  return line.split(',').map((f) => f.replace(/^"|"$/g, '').replace(/""/g, '"'));
}
module.exports = { parseCsvLine };
