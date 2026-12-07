// The functions of pdfindex.js, run in a worker thread (pdfworker.js). Same names, same results.
import { Worker } from 'node:worker_threads';

let worker = null, next = 0;
const pending = new Map();
function start() {
  worker = new Worker(new URL('./pdfworker.js', import.meta.url));
  worker.unref();
  worker.on('message', ({ id, result, error }) => {
    const p = pending.get(id);
    pending.delete(id);
    if (error !== undefined) p?.reject(new Error(error)); else p?.resolve(result);
  });
  // A crash fails the calls in progress; the next call starts a new worker.
  const fail = (e) => { for (const p of pending.values()) p.reject(e); pending.clear(); worker = null; };
  worker.on('error', fail);
  worker.on('exit', (code) => fail(new Error(`pdf worker stopped (${code})`)));
}
const call = (fn) => (...args) => new Promise((resolve, reject) => {
  if (!worker) start();
  const id = ++next;
  pending.set(id, { resolve, reject });
  worker.postMessage({ id, fn, args });
});

export const listPdfs = call('listPdfs');
export const pageCount = call('pageCount');
export const outline = call('outline');
export const printedOutline = call('printedOutline');
export const namedDestinations = call('namedDestinations');
export const resolveDestination = call('resolveDestination');
export const items = call('items');
export const pageText = call('pageText');
export const search = call('search');
export const pageLinks = call('pageLinks');
