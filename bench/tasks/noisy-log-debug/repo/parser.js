function parseCsvLine(line) {
  if (!line) return [];
  // Bug: does not trim surrounding quotes or whitespace on fields
  return line.split(',').map((s) => s.trim());
}

module.exports = { parseCsvLine };
