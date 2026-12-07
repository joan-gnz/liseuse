// Runs pdfindex.js in a worker thread: reading a big PDF (the first indexing of a 500-page course takes
// about ten seconds) no longer blocks the main process, so the window keeps opening files and saving.
import { parentPort } from 'node:worker_threads';
import * as pdf from './pdfindex.js';

parentPort.on('message', async ({ id, fn, args }) => {
  try { parentPort.postMessage({ id, result: await pdf[fn](...args) }); }
  catch (e) { parentPort.postMessage({ id, error: String(e?.message || e) }); }
});
