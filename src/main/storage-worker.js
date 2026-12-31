// Session serialization, checkpoint blobs, diagnostic log rotation and reading a project's code run off the Electron event loop.
const { parentPort, workerData } = require('node:worker_threads');
const { StructuredLogger } = require('./logger');
const store = require('./store');

const logger = new StructuredLogger(workerData.loggerOptions);
/** Work on a project's code, in a worker of its own (storage-queue.js, `code`). */
const CODE = {
  repoMap: (...args) => require('./context').repoMap(...args),
  searchCode: (...args) => require('./codegraph').searchCode(...args),
  impactReport: (...args) => require('./codegraph').impactReport(...args),
  links: (...args) => require('./codegraph').linksNow(...args),
  typeCheck: (...args) => require('./codegraph').typeCheckAsync(...args),
  codeChanged: (root) => require('./codegraph').invalidateGraph(root),
};
parentPort.on('message', async ({ id, job, args }) => {
  try {
    let result;
    if (Object.hasOwn(CODE, job)) result = await CODE[job](...args);
    else if (job === 'stageSession') result = store.stageSession(...args);
    else if (job === 'persistSessionIndex') store.persistSessionIndex(...args);
    else if (job === 'writeEntry') {
      if (!logger.writeEntry(...args)) throw new Error('Diagnostic log write failed');
    }
    else if (job === 'appendEvent') require('./event-bus').appendEvent(...args);
    else if (job === 'queryEvents') result = require('./event-bus').queryEvents(...args);
    else if (job !== 'barrier') throw new Error('Unknown storage job');
    parentPort.postMessage({ id, result });
  } catch (error) {
    parentPort.postMessage({ id, error: error.message });
  }
});
