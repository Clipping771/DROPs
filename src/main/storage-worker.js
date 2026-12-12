// Session serialization, checkpoint blobs and diagnostic log rotation run off the Electron event loop.
const { parentPort, workerData } = require('node:worker_threads');
const { StructuredLogger } = require('./logger');
const store = require('./store');

const logger = new StructuredLogger(workerData.loggerOptions);
parentPort.on('message', ({ id, job, args }) => {
  try {
    let result;
    if (job === 'stageSession') result = store.stageSession(...args);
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
