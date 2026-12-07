/**
 * HTTP API.
 *
 *   GET    /api/health               engines, limits, queue
 *   POST   /api/jobs                 multipart: file, operation, options (JSON) → 202 { id, token }
 *   GET    /api/jobs/:id             status, progress, report       (Bearer token)
 *   GET    /api/jobs/:id/events      server-sent events             (Bearer or ?token=)
 *   GET    /api/jobs/:id/result      download                       (Bearer or ?token=)
 *   DELETE /api/jobs/:id             cancel and delete now          (Bearer token)
 *
 * Unknown ids and wrong tokens get the same 404. File types are decided by
 * content, not by name. Errors never include stack traces or paths.
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { detectFormat, targetsFor, TARGETS } from '@librepub/core';
import type { ServerConfig } from './config.js';
import { OPERATIONS, type Operation } from './operations.js';
import { JobManager, ClientLimitError, QueueFullError, type Job } from './jobs.js';
import type { Runner } from './runner.js';
import { createStaticSite } from './static.js';

export interface AppDeps {
  runner: Runner;
  /** Tesseract version string when it is available. */
  tesseract?: string | null;
  logger?: boolean;
}

const VERSION = '0.1.0';

/** Which detected formats each operation accepts. */
const ACCEPTS: Record<Operation, (format: string) => boolean> = {
  convert: (f) => targetsFor(f as never).length > 0,
  validate: (f) => f === 'epub' || f === 'kepub',
  repair: (f) => f === 'epub' || f === 'kepub',
  optimize: (f) => f === 'epub' || f === 'kepub',
  restore: (f) => f === 'epub' || f === 'kepub',
  'analyze-pdf': (f) => f === 'pdf',
  'ai-restore': (f) => ['epub', 'kepub', 'docx', 'html', 'markdown', 'txt', 'mobi', 'azw3', 'azw'].includes(f),
};

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function cleanFileName(name: string | undefined): string {
  const base = (name ?? '').replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f"]/g, '').trim();
  return base.slice(-200) || 'book';
}

function contentDisposition(fileName: string): string {
  const ascii = fileName.normalize('NFKD').replace(/[^\x20-\x7e]/g, '_').replace(/[\\"]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export async function buildApp(config: ServerConfig, deps: AppDeps): Promise<{ app: FastifyInstance; jobs: JobManager }> {
  const jobs = new JobManager(config, deps.runner);
  await jobs.init();
  const app = Fastify({
    trustProxy: config.trustProxy,
    bodyLimit: 64 * 1024,
    logger: deps.logger
      ? {
          // Never log query strings (they can carry job tokens) or bodies.
          serializers: { req: (req) => ({ method: req.method, url: req.url.split('?')[0], id: req.id }) },
        }
      : false,
  });

  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] } },
    crossOriginResourcePolicy: { policy: config.corsOrigins.length ? 'cross-origin' : 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' },
  });
  if (config.corsOrigins.length) await app.register(cors, { origin: config.corsOrigins, methods: ['GET', 'POST', 'DELETE'], allowedHeaders: ['Authorization', 'Content-Type'], maxAge: 600 });
  // Static pages and assets are not rate limited; every API route is.
  await app.register(rateLimit, { max: config.rateLimitPerMinute, timeWindow: '1 minute', allowList: (req) => !req.url.startsWith('/api') });
  await app.register(multipart, { limits: { fileSize: config.maxUploadBytes, files: 1, fields: 4, fieldSize: 64 * 1024, parts: 6, headerPairs: 200 } });

  app.setErrorHandler((err, _req, reply) => {
    const e = err as Error & { statusCode?: number; code?: string };
    if (e instanceof HttpError) return reply.code(e.statusCode).send({ error: e.code, message: e.message });
    if (e.code === 'FST_REQ_FILE_TOO_LARGE' || e.statusCode === 413) return reply.code(413).send({ error: 'TOO_LARGE', message: `Files up to ${Math.round(config.maxUploadBytes / 1048576)} MB are accepted.` });
    if (e.statusCode === 429) return reply.code(429).send({ error: 'RATE_LIMITED', message: 'Too many requests; slow down a little.' });
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) return reply.code(e.statusCode).send({ error: 'BAD_REQUEST', message: e.message });
    app.log.error({ err: { name: e.name, message: e.message } }, 'request failed');
    return reply.code(500).send({ error: 'INTERNAL', message: 'Something went wrong on the server.' });
  });
  const site = config.webRoot ? await createStaticSite(config.webRoot) : null;
  app.setNotFoundHandler(async (req, reply) => {
    if (site && (await site.handle(req, reply))) return reply;
    return reply.code(404).send({ error: 'NOT_FOUND', message: 'Not found.' });
  });

  const tokenOf = (req: FastifyRequest, allowQuery: boolean): string | undefined => {
    const h = req.headers.authorization;
    if (h?.startsWith('Bearer ')) return h.slice(7).trim();
    if (allowQuery) {
      const q = (req.query as Record<string, unknown>)?.token;
      if (typeof q === 'string') return q;
    }
    return undefined;
  };
  const jobOf = (req: FastifyRequest, allowQuery = false): Job => {
    const { id } = req.params as { id: string };
    const job = jobs.authorize(id, tokenOf(req, allowQuery));
    if (!job) throw new HttpError(404, 'NOT_FOUND', 'No such job, or it has expired.');
    return job;
  };

  app.get('/api/health', async () => ({
    ok: true,
    version: VERSION,
    engines: { tesseract: deps.tesseract ?? null, ai: config.ai ? { provider: config.ai.kind, model: config.ai.model } : null },
    limits: { maxUploadBytes: config.maxUploadBytes, jobTimeoutMs: config.jobTimeoutMs, perClientJobs: config.perClientJobs, resultTtlMs: config.resultTtlMs },
    queue: jobs.stats(),
  }));

  app.get('/api/operations', async () => ({
    operations: OPERATIONS.filter((o) => (o === 'ai-restore' ? !!config.ai : true)),
    targets: Object.fromEntries(Object.entries(TARGETS).map(([k, v]) => [k, v.label])),
    ocr: !!deps.tesseract,
  }));

  app.post('/api/jobs', { config: { rateLimit: { max: config.jobsPerMinute, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!req.isMultipart()) throw new HttpError(415, 'MULTIPART_REQUIRED', 'Send the file as multipart/form-data.');
    let data: Buffer | null = null;
    let fileName = 'book';
    let operation: string | undefined;
    let optionsText = '{}';
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        if (part.fieldname !== 'file' || data) throw new HttpError(400, 'BAD_REQUEST', 'Send exactly one file in the "file" field.');
        data = await part.toBuffer();
        fileName = cleanFileName(part.filename);
      } else if (part.fieldname === 'operation') operation = String(part.value);
      else if (part.fieldname === 'options') optionsText = String(part.value);
    }
    if (!data || !data.length) throw new HttpError(400, 'NO_FILE', 'No file was sent.');
    if (!operation || !(OPERATIONS as readonly string[]).includes(operation)) throw new HttpError(400, 'BAD_OPERATION', `Unknown operation; use one of: ${OPERATIONS.join(', ')}.`);
    const op = operation as Operation;
    if (op === 'ai-restore' && !config.ai) throw new HttpError(400, 'AI_UNAVAILABLE', 'AI restoration is not configured on this server.');
    let options: Record<string, unknown>;
    try {
      const parsed = JSON.parse(optionsText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      options = Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([k]) => /^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(k)));
    } catch {
      throw new HttpError(400, 'BAD_OPTIONS', 'Options must be a JSON object.');
    }
    if (op === 'ai-restore' && options.consent !== true) throw new HttpError(400, 'CONSENT_REQUIRED', 'AI restoration needs your explicit consent (options.consent = true).');
    const detected = detectFormat(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), fileName);
    if (!ACCEPTS[op](detected.format)) throw new HttpError(415, 'WRONG_FORMAT', `This file looks like ${detected.label}, which "${op}" cannot use.`);
    if (op === 'convert') {
      const to = options.to;
      if (typeof to !== 'string' || !targetsFor(detected.format).includes(to as never)) throw new HttpError(400, 'BAD_TARGET', `${detected.label} can be converted to: ${targetsFor(detected.format).join(', ')}.`);
      if (options.ocr === true && !deps.tesseract) throw new HttpError(400, 'OCR_UNAVAILABLE', 'OCR is not available on this server.');
    }
    try {
      const { job, token } = await jobs.create({ client: req.ip, op, options, fileName, format: detected.format, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) });
      return reply.code(202).send({ id: job.id, token, job: jobs.view(job) });
    } catch (e) {
      if (e instanceof QueueFullError) throw new HttpError(503, e.code, e.message);
      if (e instanceof ClientLimitError) throw new HttpError(429, e.code, e.message);
      throw e;
    }
  });

  app.get('/api/jobs/:id', async (req) => jobs.view(jobOf(req)));

  app.delete('/api/jobs/:id', async (req, reply) => {
    await jobs.remove(jobOf(req));
    return reply.code(204).send();
  });

  app.get('/api/jobs/:id/result', async (req, reply: FastifyReply) => {
    const job = jobOf(req, true);
    const out = job.result?.output;
    if (job.status !== 'done' || !out) throw new HttpError(409, 'NO_RESULT', job.status === 'done' ? 'This operation produces a report, not a file.' : 'The job has not finished yet.');
    const path = join(job.dir, out.name);
    const info = await stat(path).catch(() => null);
    if (!info) throw new HttpError(404, 'NOT_FOUND', 'The result has expired.');
    reply.header('content-type', out.mediaType).header('content-length', info.size).header('content-disposition', contentDisposition(out.fileName)).header('cache-control', 'no-store');
    return reply.send(createReadStream(path));
  });

  app.get('/api/jobs/:id/events', async (req, reply) => {
    const job = jobOf(req, true);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const send = (view: unknown) => res.write(`event: job\ndata: ${JSON.stringify(view)}\n\n`);
    const terminal = (s: string) => s === 'done' || s === 'failed' || s === 'cancelled';
    const close = () => {
      clearInterval(ping);
      job.events.off('update', onUpdate);
      res.end();
    };
    const onUpdate = (view: { status: string }) => {
      send(view);
      if (terminal(view.status)) close();
    };
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    job.events.on('update', onUpdate);
    req.raw.on('close', close);
    const now = jobs.view(job);
    send(now);
    if (terminal(now.status)) close();
  });

  app.addHook('onClose', async () => jobs.close());
  return { app, jobs };
}
