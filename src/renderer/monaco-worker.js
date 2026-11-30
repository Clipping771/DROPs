/* Bootstraps Monaco's AMD editor worker; buffers messages until the module is loaded. */
var queue = [];
self.onmessage = function (e) { queue.push(e); };
importScripts('../../node_modules/monaco-editor/min/vs/loader.js');
const workerLoader = /** @type {MonacoLoader} */ (/** @type {unknown} */ (self.require));
workerLoader.config({ baseUrl: '../../node_modules/monaco-editor/min/' });
workerLoader(['vs/editor/editor.worker'], function () {
  var handler = self.onmessage;
  queue.forEach(function (e) { handler.call(self, e); });
  queue = null;
});
