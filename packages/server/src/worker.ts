/** Worker-thread entry: runs one task and reports progress, the result or the error. */
import { parentPort, workerData } from 'node:worker_threads';
import { runOperation, type Task } from './operations.js';
import { toWireError } from './runner.js';

const port = parentPort!;
runOperation(workerData as Task, (stage, done, total) => port.postMessage({ type: 'progress', stage, done, total }))
  .then((result) => port.postMessage({ type: 'done', result }))
  .catch((e) => port.postMessage({ type: 'error', error: toWireError(e) }));
