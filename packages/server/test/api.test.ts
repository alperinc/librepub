import { afterEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildEpub, detectFormat, encodeUtf8, openEpub } from '@librepub/core';
import { buildApp } from '../src/app.js';
import { InlineRunner } from '../src/runner.js';
import type { JobManager } from '../src/jobs.js';
import type { ServerConfig } from '../src/config.js';
import { sampleBook } from '../../core/test/helpers/sample.js';
import { HoldRunner, jobDirs, submit, testConfig, waitFor, form } from './helpers.js';

const epub = () => ({ name: 'Kayıp Şehir.epub', data: buildEpub(sampleBook()).toZip() });
let current: { app: FastifyInstance; jobs: JobManager; config: ServerConfig } | null = null;

async function start(over: Partial<ServerConfig> = {}, runner = new InlineRunner()) {
  const config = await testConfig(over);
  const { app, jobs } = await buildApp(config, { runner });
  current = { app, jobs, config };
  return current;
}

afterEach(async () => {
  await current?.app.close();
  current = null;
});

describe('jobs API', () => {
  it('converts a book end to end and serves the result to the token holder only', async () => {
    const { app, config } = await start();
    const health = (await app.inject('/api/health')).json();
    expect(health).toMatchObject({ ok: true, engines: { tesseract: null, ai: null } });
    const res = await submit(app, 'convert', epub(), { to: 'kepub' });
    expect(res.statusCode).toBe(202);
    const { id, token, job } = res.json();
    expect(job).toMatchObject({ operation: 'convert', processedOn: 'server', format: 'epub', fileName: 'Kayıp Şehir.epub' });
    expect(token).toMatch(/^[\w-]{43}$/);
    const done = await waitFor(app, id, token);
    expect(done.status).toBe('done');
    expect(done.result).toMatchObject({ fileName: 'Kayıp Şehir.kepub.epub', mediaType: 'application/kepub+zip' });
    expect(done.report.route).toEqual(['epub', 'kepub']);
    expect(done.expiresAt).not.toBeNull();
    // The upload is deleted as soon as the job is done.
    const [dir] = await jobDirs(config);
    expect(existsSync(join(config.tmpDir, dir, 'input.bin'))).toBe(false);

    for (const headers of [{}, { authorization: 'Bearer wrong' }]) expect((await app.inject({ url: `/api/jobs/${id}`, headers })).statusCode).toBe(404);
    expect((await app.inject(`/api/jobs/00000000-0000-4000-8000-000000000000`)).statusCode).toBe(404);

    const dl = await app.inject({ url: `/api/jobs/${id}/result?token=${token}` });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toBe('application/kepub+zip');
    expect(dl.headers['content-disposition']).toBe(`attachment; filename="Kay_p S_ehir.kepub.epub"; filename*=UTF-8''${encodeURIComponent('Kayıp Şehir.kepub.epub')}`);
    expect(dl.headers['cache-control']).toBe('no-store');
    expect(detectFormat(dl.rawPayload, 'x.kepub.epub').format).toBe('kepub');
    // Security headers.
    expect(dl.headers['content-security-policy']).toContain("default-src 'none'");
    expect(dl.headers['x-content-type-options']).toBe('nosniff');

    const del = await app.inject({ method: 'DELETE', url: `/api/jobs/${id}`, headers: { authorization: `Bearer ${token}` } });
    expect(del.statusCode).toBe(204);
    expect(await jobDirs(config)).toEqual([]);
    expect((await app.inject({ url: `/api/jobs/${id}`, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(404);
  });

  it('returns reports for validation, repair, optimisation and restoration', async () => {
    const { app } = await start();
    const v = await waitFor(app, ...(Object.values((await submit(app, 'validate', epub())).json()).slice(0, 2) as [string, string]));
    expect(v.status).toBe('done');
    expect(v.result).toBeNull();
    expect(v.report.findings).toBeInstanceOf(Array);
    for (const op of ['repair', 'optimize', 'restore']) {
      const { id, token } = (await submit(app, op, epub())).json();
      const r = await waitFor(app, id, token);
      expect(r.status, op).toBe('done');
      expect(r.result.mediaType, op).toBe('application/epub+zip');
      const dl = await app.inject({ url: `/api/jobs/${id}/result`, headers: { authorization: `Bearer ${token}` } });
      expect(openEpub(dl.rawPayload).metadata.title, op).toBe('Kayıp Şehir');
    }
  });

  it('decides by content and refuses what it cannot do', async () => {
    const { app } = await start({ maxUploadBytes: 64 * 1024 });
    const txt = { name: 'kitap.epub', data: encodeUtf8('Bu bir EPUB değil, düz metin.\n\nİkinci paragraf.') };
    const wrong = await submit(app, 'validate', txt);
    expect(wrong.statusCode).toBe(415);
    expect(wrong.json()).toMatchObject({ error: 'WRONG_FORMAT' });
    expect((await submit(app, 'convert', txt, { to: 'exe' })).json()).toMatchObject({ error: 'BAD_TARGET' });
    expect((await submit(app, 'format-disk', txt)).json()).toMatchObject({ error: 'BAD_OPERATION' });
    expect((await submit(app, 'convert', txt, { to: 'pdf', ocr: true })).statusCode).toBe(400);
    expect((await submit(app, 'ai-restore', txt, { consent: true })).json()).toMatchObject({ error: 'AI_UNAVAILABLE' });
    const big = await submit(app, 'convert', { name: 'big.txt', data: new Uint8Array(100 * 1024).fill(65) }, { to: 'epub' });
    expect(big.statusCode).toBe(413);
    expect(big.json()).toMatchObject({ error: 'TOO_LARGE' });
    const noFile = form({ operation: 'validate' });
    expect((await app.inject({ method: 'POST', url: '/api/jobs', payload: noFile.payload, headers: noFile.headers })).json()).toMatchObject({ error: 'NO_FILE' });
    expect((await app.inject({ method: 'POST', url: '/api/jobs', payload: { a: 1 } })).statusCode).toBe(415);
    const badOptions = form({ operation: 'convert', options: '[1,2]' }, txt);
    expect((await app.inject({ method: 'POST', url: '/api/jobs', payload: badOptions.payload, headers: badOptions.headers })).json()).toMatchObject({ error: 'BAD_OPTIONS' });
  });

  it('refuses AI restoration without explicit consent even when a provider is configured', async () => {
    const { app, config } = await start({ ai: { kind: 'ollama', model: 'test-model', baseUrl: 'http://127.0.0.1:9' }, aiAllowPrivate: true });
    for (const options of [{}, { consent: 'true' }, { consent: 1 }, { consent: false }]) {
      const res = await submit(app, 'ai-restore', epub(), options);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'CONSENT_REQUIRED' });
    }
    expect(await jobDirs(config)).toEqual([]); // nothing was stored
  });

  it('reports DRM-protected books as failed without touching them', async () => {
    const { app } = await start();
    const { Container } = await import('@librepub/core');
    const { container } = Container.fromZip(buildEpub(sampleBook()).toZip());
    container.set('META-INF/rights.xml', '<rights xmlns="http://ns.adobe.com/adept"/>');
    const { id, token } = (await submit(app, 'convert', { name: 'drm.epub', data: container.toZip() }, { to: 'txt' })).json();
    const r = await waitFor(app, id, token);
    expect(r.status).toBe('failed');
    expect(r.error.code).toBe('DRM_PROTECTED');
    expect(r.result).toBeNull();
  });

  it('limits jobs per client and the queue, and cancels on request', async () => {
    const hold = new HoldRunner();
    const { app, config } = await start({ concurrency: 1, perClientJobs: 2, queueMax: 2 }, hold);
    const a = (await submit(app, 'validate', epub(), {}, '10.0.0.1')).json();
    const b = (await submit(app, 'validate', epub(), {}, '10.0.0.1')).json();
    const third = await submit(app, 'validate', epub(), {}, '10.0.0.1');
    expect(third.statusCode).toBe(429);
    expect(third.json()).toMatchObject({ error: 'TOO_MANY_JOBS' });
    const c = (await submit(app, 'validate', epub(), {}, '10.0.0.2')).json();
    expect((await submit(app, 'validate', epub(), {}, '10.0.0.3')).json()).toMatchObject({ error: 'QUEUE_FULL' });
    expect(hold.started).toHaveLength(1);
    const bView = (await app.inject({ url: `/api/jobs/${b.id}`, headers: { authorization: `Bearer ${b.token}` } })).json();
    expect(bView).toMatchObject({ status: 'queued', position: 1 });
    // Cancelling the running job starts the next one and deletes its files.
    expect((await app.inject({ method: 'DELETE', url: `/api/jobs/${a.id}`, headers: { authorization: `Bearer ${a.token}` } })).statusCode).toBe(204);
    await new Promise((r) => setTimeout(r, 20));
    expect(hold.started).toHaveLength(2);
    expect((await app.inject({ url: `/api/jobs/${b.id}`, headers: { authorization: `Bearer ${b.token}` } })).json().status).toBe('running');
    expect(await jobDirs(config)).toHaveLength(2);
    for (const j of [b, c]) await app.inject({ method: 'DELETE', url: `/api/jobs/${j.id}`, headers: { authorization: `Bearer ${j.token}` } });
    expect(await jobDirs(config)).toEqual([]);
  });

  it('expires results and rate-limits job creation', async () => {
    const { app, jobs, config } = await start({ jobsPerMinute: 3, resultTtlMs: 60_000 });
    const { id, token } = (await submit(app, 'validate', epub())).json();
    const v = await waitFor(app, id, token);
    expect(v.status).toBe('done');
    // Expiry: pretend the TTL has passed.
    (jobs as unknown as { config: ServerConfig }).config.resultTtlMs = 0;
    expect(await jobs.sweep()).toBe(1);
    expect(await jobDirs(config)).toEqual([]);
    expect((await app.inject({ url: `/api/jobs/${id}`, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(404);
    await submit(app, 'validate', epub());
    await submit(app, 'validate', epub());
    const limited = await submit(app, 'validate', epub());
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: 'RATE_LIMITED' });
  });

  it('streams progress as server-sent events', async () => {
    const { app } = await start();
    const { id, token } = (await submit(app, 'convert', epub(), { to: 'txt' })).json();
    await waitFor(app, id, token);
    const sse = await app.inject({ url: `/api/jobs/${id}/events?token=${token}` });
    expect(sse.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    const events = sse.payload.split('\n\n').filter((e) => e.startsWith('event: job'));
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.parse(events[events.length - 1].split('data: ')[1])).toMatchObject({ id, status: 'done' });
    expect((await app.inject({ url: `/api/jobs/${id}/events?token=nope` })).statusCode).toBe(404);
  });
});
