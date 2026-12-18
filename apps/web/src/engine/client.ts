/**
 * Runs engine requests in a dedicated worker. Each request gets progress
 * callbacks; cancelling terminates the worker (the only reliable way to stop
 * synchronous engine code) and a fresh one is started for the next request.
 */
import type { Incoming, Outgoing, Request } from './protocol';

export class EngineError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'EngineError';
  }
}

export interface RunHandle<T> {
  promise: Promise<T>;
  cancel: () => void;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void; onProgress?: (stage: string, done?: number, total?: number) => void };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function spawn(): Worker {
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'librepub-engine' });
  w.onmessage = (e: MessageEvent<Outgoing>) => {
    const m = e.data;
    const p = pending.get(m.id);
    if (!p) return;
    if (m.type === 'progress') p.onProgress?.(m.stage, m.done, m.total);
    else {
      pending.delete(m.id);
      if (m.type === 'result') p.resolve(m.value);
      else p.reject(new EngineError(m.code, m.message));
    }
  };
  w.onerror = (e) => {
    e.preventDefault();
    for (const [id, p] of pending) {
      pending.delete(id);
      p.reject(new EngineError('FAILED', e.message || 'The engine stopped unexpectedly.'));
    }
    worker?.terminate();
    worker = null;
  };
  return w;
}

/** Run a request. Bytes are copied before transfer so the caller keeps its file. */
export function runEngine<T>(req: Request, onProgress?: Pending['onProgress']): RunHandle<T> {
  worker ??= spawn();
  const id = nextId++;
  // The reader only needs the name and size once extraction starts.
  const copy = req.op === 'readerFiles' ? req : { ...req, bytes: req.bytes.slice() } as Request;
  const w = worker;
  const promise = new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
    w.postMessage({ id, req: copy } satisfies Incoming, [copy.bytes.buffer as ArrayBuffer]);
  });
  return {
    promise,
    cancel: () => {
      const p = pending.get(id);
      if (!p) return;
      // Stop everything running in this worker; other requests fail as cancelled too.
      for (const [pid, q] of pending) {
        pending.delete(pid);
        q.reject(new EngineError('CANCELLED', 'Cancelled'));
      }
      w.terminate();
      if (worker === w) worker = null;
    },
  };
}
