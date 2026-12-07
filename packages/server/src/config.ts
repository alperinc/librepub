/**
 * Server configuration from environment variables. Every limit has a safe
 * default; nothing is read from requests.
 */
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiProviderConfig, AiProviderKind } from '@librepub/core';

export interface ServerConfig {
  host: string;
  port: number;
  /** Largest upload in bytes. */
  maxUploadBytes: number;
  /** Wall-clock limit per job in ms; the worker is terminated after it. */
  jobTimeoutMs: number;
  /** Jobs running at once. */
  concurrency: number;
  /** Jobs one client may have queued or running. */
  perClientJobs: number;
  /** Jobs waiting at most. */
  queueMax: number;
  /** Uploads and results are deleted this long after the job finished. */
  resultTtlMs: number;
  /** Parent directory for per-job temporary directories. */
  tmpDir: string;
  /** Requests per minute per client (all routes) and job creations per minute. */
  rateLimitPerMinute: number;
  jobsPerMinute: number;
  /** Tesseract executable, or null when OCR on the server is off. */
  tesseractPath: string | null;
  /** Arguments placed before Tesseract's own (a wrapper script); configuration only. */
  tesseractPrefixArgs: string[];
  /** Server-side AI provider (operator configuration only). */
  ai: AiProviderConfig | null;
  /** Allow the AI provider on a private/loopback address (e.g. Ollama on the same host). */
  aiAllowPrivate: boolean;
  /** Origins allowed to call the API from a browser; empty = same origin only. */
  corsOrigins: string[];
  /** Trust X-Forwarded-For from a reverse proxy. */
  trustProxy: boolean;
  /** Built web studio to serve next to the API (apps/web/dist), or null for API only. */
  webRoot: string | null;
  /** Run jobs in worker threads (true in production; tests may run them inline). */
  threads: boolean;
}

const num = (v: string | undefined, d: number, min: number, max: number): number => {
  const n = v === undefined || v === '' ? d : Number(v);
  if (!Number.isFinite(n)) throw new Error(`Invalid number in configuration: ${v}`);
  return Math.min(max, Math.max(min, n));
};

export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const kind = env.LIBREPUB_AI_PROVIDER as AiProviderKind | undefined;
  if (kind && !['openai', 'qwen', 'ollama'].includes(kind)) throw new Error(`Unknown AI provider: ${kind}`);
  if (kind && !env.LIBREPUB_AI_MODEL) throw new Error('LIBREPUB_AI_MODEL is required when an AI provider is configured');
  return {
    host: env.LIBREPUB_HOST ?? '127.0.0.1',
    port: num(env.LIBREPUB_PORT, 8787, 0, 65535),
    maxUploadBytes: num(env.LIBREPUB_MAX_UPLOAD_MB, 100, 1, 2048) * 1024 * 1024,
    jobTimeoutMs: num(env.LIBREPUB_JOB_TIMEOUT_S, 300, 5, 3600) * 1000,
    concurrency: num(env.LIBREPUB_CONCURRENCY, Math.max(1, availableParallelism() - 1), 1, 64),
    perClientJobs: num(env.LIBREPUB_PER_CLIENT_JOBS, 2, 1, 100),
    queueMax: num(env.LIBREPUB_QUEUE_MAX, 50, 1, 10000),
    resultTtlMs: num(env.LIBREPUB_RESULT_TTL_MIN, 30, 1, 1440) * 60_000,
    tmpDir: env.LIBREPUB_TMP_DIR ?? join(tmpdir(), 'librepub'),
    rateLimitPerMinute: num(env.LIBREPUB_RATE_LIMIT, 120, 1, 100000),
    jobsPerMinute: num(env.LIBREPUB_JOBS_PER_MINUTE, 10, 1, 10000),
    tesseractPath: env.LIBREPUB_TESSERACT === 'off' ? null : (env.LIBREPUB_TESSERACT ?? 'tesseract'),
    tesseractPrefixArgs: [],
    ai: kind ? { kind, model: env.LIBREPUB_AI_MODEL!, baseUrl: env.LIBREPUB_AI_BASE_URL || undefined, apiKey: env.LIBREPUB_AI_API_KEY || undefined } : null,
    aiAllowPrivate: env.LIBREPUB_AI_ALLOW_PRIVATE === '1',
    corsOrigins: (env.LIBREPUB_CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    trustProxy: env.LIBREPUB_TRUST_PROXY === '1',
    threads: env.LIBREPUB_THREADS !== '0',
    webRoot: env.LIBREPUB_WEB_ROOT || null,
  };
}
