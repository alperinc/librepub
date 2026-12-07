/**
 * Job runners. ThreadRunner starts a fresh worker thread per job with a
 * memory cap and terminates it on timeout or cancel, so a runaway parser
 * cannot outlive its job. InlineRunner runs in the server process (tests,
 * development); it can only stop work that checks the abort signal.
 */
import { Worker } from 'node:worker_threads';
import { runOperation, OperationError, type Task, type TaskResult } from './operations.js';

export interface RunOptions {
  signal: AbortSignal;
  timeoutMs: number;
  onProgress: (stage: string, done?: number, total?: number) => void;
}

export interface Runner {
  run(task: Task, opts: RunOptions): Promise<TaskResult>;
}

export class JobTimeoutError extends Error {
  constructor(ms: number) {
    super(`The job did not finish within ${Math.round(ms / 1000)} s and was stopped.`);
    this.name = 'JobTimeoutError';
  }
}

export class JobCancelledError extends Error {
  constructor() {
    super('The job was cancelled.');
    this.name = 'AbortError';
  }
}

/** Errors crossing the thread boundary keep their name, message and code. */
export interface WireError {
  name: string;
  message: string;
  code?: string;
}

export function toWireError(e: unknown): WireError {
  const err = e as Error & { code?: unknown };
  return { name: err?.name ?? 'Error', message: String(err?.message ?? e), code: typeof err?.code === 'string' ? err.code : undefined };
}

export function fromWireError(w: WireError): Error {
  const e = w.name === 'OperationError' ? new OperationError(w.message, w.code) : Object.assign(new Error(w.message), { code: w.code });
  e.name = w.name;
  return e;
}

export class InlineRunner implements Runner {
  async run(task: Task, opts: RunOptions): Promise<TaskResult> {
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    opts.signal.addEventListener('abort', stop, { once: true });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctl.abort();
        reject(new JobTimeoutError(opts.timeoutMs));
      }, opts.timeoutMs);
    });
    const cancelled = new Promise<never>((_, reject) => ctl.signal.addEventListener('abort', () => opts.signal.aborted && reject(new JobCancelledError()), { once: true }));
    try {
      return await Promise.race([runOperation(task, opts.onProgress, ctl.signal), timeout, cancelled]);
    } finally {
      clearTimeout(timer);
      opts.signal.removeEventListener('abort', stop);
    }
  }
}

export interface ThreadRunnerOptions {
  /** Worker entry (built `worker.js`). */
  workerUrl?: URL;
  /** Old-generation heap cap per job, MB. */
  memoryMb?: number;
}

export class ThreadRunner implements Runner {
  private readonly url: URL;
  private readonly memoryMb: number;

  constructor(opts: ThreadRunnerOptions = {}) {
    this.url = opts.workerUrl ?? new URL('./worker.js', import.meta.url);
    this.memoryMb = opts.memoryMb ?? 1536;
  }

  run(task: Task, opts: RunOptions): Promise<TaskResult> {
    return new Promise((resolve, reject) => {
      if (opts.signal.aborted) return reject(new JobCancelledError());
      const worker = new Worker(this.url, { workerData: task, resourceLimits: { maxOldGenerationSizeMb: this.memoryMb }, stdout: false, stderr: false });
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal.removeEventListener('abort', onAbort);
        fn();
        void worker.terminate();
      };
      const timer = setTimeout(() => finish(() => reject(new JobTimeoutError(opts.timeoutMs))), opts.timeoutMs);
      const onAbort = () => finish(() => reject(new JobCancelledError()));
      opts.signal.addEventListener('abort', onAbort, { once: true });
      worker.on('message', (m: { type: 'progress'; stage: string; done?: number; total?: number } | { type: 'done'; result: TaskResult } | { type: 'error'; error: WireError }) => {
        if (m.type === 'progress') opts.onProgress(m.stage, m.done, m.total);
        else if (m.type === 'done') finish(() => resolve(m.result));
        else finish(() => reject(fromWireError(m.error)));
      });
      worker.on('error', (e) => finish(() => reject(/ERR_WORKER_OUT_OF_MEMORY/.test(String((e as NodeJS.ErrnoException).code)) ? new Error('The job ran out of memory.') : e)));
      worker.on('exit', (code) => finish(() => reject(new Error(`The worker stopped unexpectedly (exit code ${code}).`))));
    });
  }
}
