const path = require('node:path');
const { Worker } = require('node:worker_threads');

let options;

function enable(dataDir, loggerOptions) {
  options = { dropsStorageDir: dataDir, loggerOptions };
}

function queue(name) {
  let worker;
  let nextId = 0;
  const pending = new Map();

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
    instance.on('exit', (code) => fail(new Error(`${name} worker exited (${code})`)));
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

  return { run, started: () => Boolean(worker) };
}

const saving = queue('Storage');
// Reading a whole project (its map, a code search, a type check) takes a second or more. It has a worker of its own,
// so chats are still saved meanwhile.
const reading = queue('Code');
/** Runs a job on the project's code beside the window's process; without workers (the command line, tests) `here` does it. */
async function code(job, args, here) {
  if (!options) return here();
  return reading.run(job, ...args);
}
/** Files changed: the code worker must not answer from what it read before. */
function codeChanged(root) { if (reading.started()) reading.run('codeChanged', root).catch(() => {}); }

module.exports = { enable, run: saving.run, code, codeChanged, enabled: () => Boolean(options) };
