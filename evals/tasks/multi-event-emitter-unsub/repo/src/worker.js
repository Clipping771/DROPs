function attachWorker(bus, out) {
  bus.on('job', (v) => out.push(v));
  return { stop() {} };
}
module.exports = { attachWorker };
