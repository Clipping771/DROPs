const path = require('node:path');
const { Worker } = require('node:worker_threads');

let worker;
let options;
let nextId = 0;
const pending = new Map();

function enable(dataDir, loggerOptions) {
  options = { dropsStorageDir: dataDir, loggerOptions };
}

function startWorker() {
  const instance = new Worker(path.join(__dirname, 'storage-worker.js'), { workerData: options });
  worker = instance;
  const fail = (error) => {
    if (instance !== worker) return;
    worker = null;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  instance.on('error', fail);
  instance.on('exit', (code) => fail(new Error(`Storage worker exited (${code})`)));
  instance.on('message', ({ id, result, error }) => {
    const req = pending.get(id);
    if (!req) return;
    pending.delete(id);
    if (error) req.reject(new Error(error));
    else req.resolve(result);
    if (!pending.size) instance.unref();
  });
  return instance;
}

function run(job, ...args) {
  return new Promise((resolve, reject) => {
    const instance = worker || startWorker();
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    instance.ref();
    try { instance.postMessage({ id, job, args }); }
    catch (error) {
      pending.delete(id);
      if (!pending.size) instance.unref();
      reject(error);
    }
  });
}

module.exports = { enable, run, enabled: () => Boolean(options) };
