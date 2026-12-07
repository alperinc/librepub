import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { loadConfig, type ServerConfig } from '../src/config.js';
import { JobCancelledError, type Runner, type RunOptions } from '../src/runner.js';
import type { Task, TaskResult } from '../src/operations.js';

export const FAKE_TESSERACT = fileURLToPath(new URL('./fixtures/fake-tesseract.mjs', import.meta.url));
export const SPIN_WORKER = new URL('./fixtures/spin-worker.mjs', import.meta.url);
export const BUILT_WORKER = new URL('../dist/worker.js', import.meta.url);

export async function testConfig(over: Partial<ServerConfig> = {}): Promise<ServerConfig> {
  const tmpDir = await mkdtemp(join(tmpdir(), 'librepub-test-'));
  return { ...loadConfig({ LIBREPUB_TESSERACT: 'off' }), tmpDir, concurrency: 2, perClientJobs: 5, queueMax: 10, jobsPerMinute: 1000, rateLimitPerMinute: 10000, threads: false, ...over };
}

export async function jobDirs(config: ServerConfig): Promise<string[]> {
  return (await readdir(config.tmpDir)).filter((n) => n.startsWith('job-'));
}

/** multipart/form-data body for app.inject. */
export function form(fields: Record<string, string>, file?: { name: string; data: Uint8Array }): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----librepub${Math.random().toString(16).slice(2)}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  if (file) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`));
    parts.push(Buffer.from(file.data));
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

export async function submit(app: FastifyInstance, operation: string, file: { name: string; data: Uint8Array }, options: Record<string, unknown> = {}, ip = '10.0.0.1') {
  const f = form({ operation, options: JSON.stringify(options) }, file);
  return app.inject({ method: 'POST', url: '/api/jobs', payload: f.payload, headers: f.headers, remoteAddress: ip });
}

/** Poll until the job reaches a final state. */
export async function waitFor(app: FastifyInstance, id: string, token: string, timeoutMs = 60_000): Promise<Record<string, any>> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const r = await app.inject({ method: 'GET', url: `/api/jobs/${id}`, headers: { authorization: `Bearer ${token}` } });
    const v = r.json();
    if (['done', 'failed', 'cancelled'].includes(v.status)) return v;
    if (Date.now() > end) throw new Error(`job still ${v.status}`);
    await new Promise((res) => setTimeout(res, 20));
  }
}

/** A runner that holds every job until it is cancelled (for queue tests). */
export class HoldRunner implements Runner {
  started: Task[] = [];
  run(task: Task, opts: RunOptions): Promise<TaskResult> {
    this.started.push(task);
    return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new JobCancelledError()), { once: true }));
  }
}
