function parseFlags(argv = []) {
  return { verbose: false, limit: 10, rest: [...argv] };
}
module.exports = { parseFlags };
