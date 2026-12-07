import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { InlineRunner } from '../src/runner.js';
import { testConfig } from './helpers.js';

let app: FastifyInstance;
let outside: string;

beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), 'librepub-site-'));
  outside = await mkdtemp(join(tmpdir(), 'librepub-outside-'));
  await writeFile(join(outside, 'secret.txt'), 'SECRET');
  await mkdir(join(root, 'tr'));
  await mkdir(join(root, '_astro'));
  await writeFile(join(root, 'index.html'), '<!doctype html><title>home</title>');
  await writeFile(join(root, 'epub-reader.html'), '<!doctype html><title>reader</title>');
  await writeFile(join(root, 'tr.html'), '<!doctype html><title>tr home</title>');
  await writeFile(join(root, 'tr', 'epub-reader.html'), '<!doctype html><title>tr reader</title>');
  await writeFile(join(root, '404.html'), '<!doctype html><title>not found</title>');
  await writeFile(join(root, '_astro', 'app.abc123.js'), 'console.log(1)');
  await writeFile(join(root, '.env'), 'TOKEN=x');
  try {
    await symlink(outside, join(root, 'link'), 'junction');
  } catch {
    /* symlinks may need privileges on Windows; the realpath check is still covered by traversal tests */
  }
  const config = await testConfig({ webRoot: root, rateLimitPerMinute: 5 });
  ({ app } = await buildApp(config, { runner: new InlineRunner() }));
});

afterAll(async () => app?.close());

describe('static web studio', () => {
  it('serves clean URLs for both locales', async () => {
    for (const [url, title] of [
      ['/', 'home'],
      ['/epub-reader', 'reader'],
      ['/tr', 'tr home'],
      ['/tr/epub-reader', 'tr reader'],
    ]) {
      const r = await app.inject({ url });
      expect(r.statusCode, url).toBe(200);
      expect(r.body).toContain(`<title>${title}</title>`);
      expect(r.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    }
  });

  it('redirects trailing slashes and .html to the canonical URL', async () => {
    const a = await app.inject({ url: '/epub-reader/' });
    expect(a.statusCode).toBe(301);
    expect(a.headers.location).toBe('/epub-reader');
    const b = await app.inject({ url: '/tr/epub-reader.html' });
    expect(b.statusCode).toBe(301);
    expect(b.headers.location).toBe('/tr/epub-reader');
  });

  it('gives hashed assets a long cache and a script policy for workers', async () => {
    const r = await app.inject({ url: '/_astro/app.abc123.js' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toContain('immutable');
    expect(r.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(r.headers['content-security-policy']).toContain("script-src 'self'");
    const again = await app.inject({ url: '/_astro/app.abc123.js', headers: { 'if-none-match': r.headers.etag as string } });
    expect(again.statusCode).toBe(304);
  });

  it('answers unknown pages with the 404 page and status', async () => {
    const r = await app.inject({ url: '/no-such-tool' });
    expect(r.statusCode).toBe(404);
    expect(r.body).toContain('not found');
  });

  it('never serves files outside the root, dotfiles or encoded traversal', async () => {
    for (const url of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%2e%2e%5csecret.txt', '/.env', '/link/secret.txt', '/x%00.html', '/%E0%A4%A']) {
      const r = await app.inject({ url });
      expect(r.body, url).not.toContain('SECRET');
      expect(r.body, url).not.toContain('TOKEN');
      expect([301, 400, 404], url).toContain(r.statusCode);
    }
  });

  it('keeps API 404s as JSON and does not serve pages for POST', async () => {
    const api = await app.inject({ url: '/api/nothing' });
    expect(api.statusCode).toBe(404);
    expect(api.json()).toMatchObject({ error: 'NOT_FOUND' });
    const post = await app.inject({ method: 'POST', url: '/epub-reader' });
    expect(post.statusCode).toBe(404);
    expect(post.headers['content-type']).toContain('application/json');
  });

  it('does not rate-limit page loads but still limits the API', async () => {
    for (let i = 0; i < 12; i++) expect((await app.inject({ url: '/', remoteAddress: '10.9.9.9' })).statusCode).toBe(200);
    const codes: number[] = [];
    for (let i = 0; i < 8; i++) codes.push((await app.inject({ url: '/api/health', remoteAddress: '10.9.9.8' })).statusCode);
    expect(codes).toContain(429);
  });
});
