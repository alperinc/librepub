/**
 * Job store and queue. Each job has a private temporary directory, a random
 * id and a separate secret token (stored only as a SHA-256 hash). The queue
 * is bounded globally and per client; finished jobs and their files are
 * deleted after a TTL, on cancel, and on shutdown.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ServerConfig } from './config.js';
import type { Operation, TaskResult } from './operations.js';
import { JobCancelledError, JobTimeoutError, type Runner } from './runner.js';

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Job {
  id: string;
  tokenHash: Buffer;
  client: string;
  op: Operation;
  options: Record<string, unknown>;
  fileName: string;
  format: string;
  size: number;
  dir: string;
  status: JobStatus;
  stage: string;
  done?: number;
  total?: number;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  error?: { code: string; message: string };
  result?: TaskResult;
  events: EventEmitter;
  abort: AbortController;
}

/** What a client may see about its job. */
export interface JobView {
  id: string;
  operation: Operation;
  status: JobStatus;
  stage: string;
  progress: { done: number; total: number } | null;
  fileName: string;
  format: string;
  size: number;
  /** Always "server" here; the studio shows it next to the job. */
  processedOn: 'server';
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  expiresAt: string | null;
  position: number | null;
  error: { code: string; message: string } | null;
  result: { fileName: string; mediaType: string; size: number } | null;
  report: unknown;
}

export class QueueFullError extends Error {
  readonly code = 'QUEUE_FULL';
}
export class ClientLimitError extends Error {
  readonly code = 'TOO_MANY_JOBS';
}

const hash = (token: string) => createHash('sha256').update(token).digest();

const ERROR_CODES: Record<string, string> = {
  DrmProtectedError: 'DRM_PROTECTED',
  PdfProtectedError: 'PDF_PROTECTED',
  PdfPasswordError: 'PDF_PASSWORD',
  PdfCorruptError: 'PDF_CORRUPT',
  UnsupportedConversionError: 'UNSUPPORTED',
  EpubOpenError: 'UNREADABLE',
  MobiFormatError: 'UNREADABLE',
  ZipError: 'UNREADABLE',
  AiProviderError: 'AI_PROVIDER',
  AiConsentError: 'CONSENT_REQUIRED',
  BlockedAddressError: 'AI_BLOCKED',
  JobTimeoutError: 'TIMEOUT',
};

export interface NewJob {
  client: string;
  op: Operation;
  options: Record<string, unknown>;
  fileName: string;
  format: string;
  data: Uint8Array;
}

export class JobManager {
  private readonly jobs = new Map<string, Job>();
  private readonly pending: Job[] = [];
  private running = 0;
  private sweeper: NodeJS.Timeout;
  private closed = false;

  constructor(
    private readonly config: ServerConfig,
    private readonly runner: Runner,
    private readonly now: () => number = Date.now,
  ) {
    this.sweeper = setInterval(() => void this.sweep(), Math.min(60_000, config.resultTtlMs));
    this.sweeper.unref();
  }

  /** Remove job directories left behind by a previous process. */
  async init(): Promise<void> {
    await mkdir(this.config.tmpDir, { recursive: true, mode: 0o700 });
    for (const name of await readdir(this.config.tmpDir)) if (name.startsWith('job-')) await rm(join(this.config.tmpDir, name), { recursive: true, force: true });
  }

  async create(n: NewJob): Promise<{ job: Job; token: string }> {
    if (this.closed) throw new QueueFullError('The server is shutting down.');
    if (this.pending.length >= this.config.queueMax) throw new QueueFullError('The server is busy; try again in a few minutes.');
    const active = [...this.jobs.values()].filter((j) => j.client === n.client && (j.status === 'queued' || j.status === 'running')).length;
    if (active >= this.config.perClientJobs) throw new ClientLimitError(`You already have ${active} jobs in progress; wait for one to finish.`);
    const dir = await mkdtemp(join(this.config.tmpDir, 'job-'));
    await writeFile(join(dir, 'input.bin'), n.data, { mode: 0o600 });
    const token = randomBytes(32).toString('base64url');
    const job: Job = {
      id: randomUUID(),
      tokenHash: hash(token),
      client: n.client,
      op: n.op,
      options: n.options,
      fileName: n.fileName,
      format: n.format,
      size: n.data.length,
      dir,
      status: 'queued',
      stage: 'queued',
      createdAt: this.now(),
      events: new EventEmitter(),
      abort: new AbortController(),
    };
    job.events.setMaxListeners(20);
    this.jobs.set(job.id, job);
    this.pending.push(job);
    this.pump();
    return { job, token };
  }

  /** The job, if the token matches; unknown ids and wrong tokens look the same. */
  authorize(id: string, token: string | undefined): Job | null {
    const job = this.jobs.get(id);
    if (!job || !token) return null;
    const h = hash(token);
    return h.length === job.tokenHash.length && timingSafeEqual(h, job.tokenHash) ? job : null;
  }

  view(job: Job): JobView {
    const iso = (t?: number) => (t ? new Date(t).toISOString() : null);
    const position = job.status === 'queued' ? this.pending.indexOf(job) + 1 : null;
    return {
      id: job.id,
      operation: job.op,
      status: job.status,
      stage: job.stage,
      progress: job.total ? { done: job.done ?? 0, total: job.total } : null,
      fileName: job.fileName,
      format: job.format,
      size: job.size,
      processedOn: 'server',
      createdAt: iso(job.createdAt)!,
      startedAt: iso(job.startedAt),
      finishedAt: iso(job.finishedAt),
      expiresAt: job.finishedAt ? iso(job.finishedAt + this.config.resultTtlMs) : null,
      position,
      error: job.error ?? null,
      result: job.result?.output ? { fileName: job.result.output.fileName, mediaType: job.result.output.mediaType, size: job.result.output.size } : null,
      report: job.status === 'done' ? (job.result?.report ?? null) : null,
    };
  }

  /** Cancel (if still working) and delete everything that belongs to the job. */
  async remove(job: Job): Promise<void> {
    if (job.status === 'queued' || job.status === 'running') {
      const i = this.pending.indexOf(job);
      if (i >= 0) this.pending.splice(i, 1);
      job.abort.abort();
      this.finish(job, 'cancelled', { code: 'CANCELLED', message: 'The job was cancelled.' });
    }
    this.jobs.delete(job.id);
    job.events.removeAllListeners();
    await rm(job.dir, { recursive: true, force: true });
  }

  stats(): { queued: number; running: number; jobs: number } {
    return { queued: this.pending.length, running: this.running, jobs: this.jobs.size };
  }

  /** Delete finished jobs older than the TTL. */
  async sweep(): Promise<number> {
    const limit = this.now() - this.config.resultTtlMs;
    const old = [...this.jobs.values()].filter((j) => j.finishedAt !== undefined && j.finishedAt <= limit);
    for (const j of old) await this.remove(j);
    return old.length;
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.sweeper);
    await Promise.all([...this.jobs.values()].map((j) => this.remove(j)));
  }

  private emit(job: Job): void {
    job.events.emit('update', this.view(job));
  }

  private finish(job: Job, status: JobStatus, error?: { code: string; message: string }): void {
    job.status = status;
    job.stage = status;
    job.finishedAt = this.now();
    job.error = error;
    this.emit(job);
  }

  private pump(): void {
    while (this.running < this.config.concurrency && this.pending.length) {
      const job = this.pending.shift()!;
      this.running++;
      void this.execute(job).finally(() => {
        this.running--;
        this.pump();
      });
    }
    for (const j of this.pending) this.emit(j); // queue positions moved
  }

  private async execute(job: Job): Promise<void> {
    job.status = 'running';
    job.stage = 'starting';
    job.startedAt = this.now();
    this.emit(job);
    try {
      const result = await this.runner.run(
        {
          op: job.op,
          options: job.options,
          dir: job.dir,
          inputName: 'input.bin',
          fileName: job.fileName,
          tesseractPath: this.config.tesseractPath,
          tesseractPrefixArgs: this.config.tesseractPrefixArgs,
          ai: this.config.ai,
          aiAllowPrivate: this.config.aiAllowPrivate,
        },
        {
          signal: job.abort.signal,
          timeoutMs: this.config.jobTimeoutMs,
          onProgress: (stage, done, total) => {
            if (job.status !== 'running') return;
            Object.assign(job, { stage, done, total });
            this.emit(job);
          },
        },
      );
      if (job.status !== 'running') return; // cancelled meanwhile
      job.result = result;
      await rm(join(job.dir, 'input.bin'), { force: true }); // the upload is no longer needed
      this.finish(job, 'done');
    } catch (e) {
      if (job.status !== 'running') return;
      if (e instanceof JobCancelledError) return this.finish(job, 'cancelled', { code: 'CANCELLED', message: e.message });
      const err = e as Error & { code?: string };
      const code = err instanceof JobTimeoutError ? 'TIMEOUT' : (ERROR_CODES[err.name] ?? (typeof err.code === 'string' && /^[A-Z_]+$/.test(err.code) ? err.code : 'FAILED'));
      // Messages from the engine are written for users; anything else is replaced.
      const known = code !== 'FAILED' || err.name === 'OperationError';
      this.finish(job, 'failed', { code, message: known ? err.message : 'The file could not be processed.' });
    }
  }
}
