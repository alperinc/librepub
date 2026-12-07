import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeUtf8, openEpub } from '@librepub/core';
import { ThreadRunner, JobTimeoutError, InlineRunner } from '../src/runner.js';
import { runOperation, type Task } from '../src/operations.js';
import { createTesseractOcr, tesseractVersion } from '../src/tesseract.js';
import { guardedFetch, isPrivateAddress, BlockedAddressError } from '../src/ssrf.js';
import { scannedPdf } from '../../core/test/helpers/pdf.js';
import { BUILT_WORKER, FAKE_TESSERACT, SPIN_WORKER } from './helpers.js';
import { readFile } from 'node:fs/promises';

async function task(op: Task['op'], data: Uint8Array, fileName: string, options: Record<string, unknown> = {}, extra: Partial<Task> = {}): Promise<Task> {
  const dir = await mkdtemp(join(tmpdir(), 'librepub-task-'));
  await writeFile(join(dir, 'input.bin'), data);
  return { op, options, dir, inputName: 'input.bin', fileName, tesseractPath: null, ai: null, aiAllowPrivate: false, ...extra };
}
const noop = { onProgress: () => {} };

describe('worker threads', () => {
  it('runs a real conversion in a worker thread and reports progress', async () => {
    const stages: string[] = [];
    const t = await task('convert', encodeUtf8('BÖLÜM 1\n\nŞehrin ışıkları söndü.\n\nBÖLÜM 2\n\nSon.\n'), 'kitap.txt', { to: 'epub', language: 'tr' });
    const r = await new ThreadRunner({ workerUrl: BUILT_WORKER }).run(t, { signal: new AbortController().signal, timeoutMs: 60_000, onProgress: (s) => stages.push(s) });
    expect(stages).toContain('started');
    expect(r.output).toMatchObject({ fileName: 'kitap.epub', mediaType: 'application/epub+zip' });
    const book = openEpub(new Uint8Array(await readFile(join(t.dir, r.output!.name))));
    expect(book.metadata.languages).toEqual(['tr']);
  });

  it('kills a worker that runs past its time limit, and on cancel', async () => {
    const t = await task('validate', new Uint8Array(1), 'x.epub');
    const runner = new ThreadRunner({ workerUrl: SPIN_WORKER });
    const started = Date.now();
    await expect(runner.run(t, { signal: new AbortController().signal, timeoutMs: 300, ...noop })).rejects.toBeInstanceOf(JobTimeoutError);
    expect(Date.now() - started).toBeLessThan(5000);
    const ctl = new AbortController();
    const p = runner.run(t, { signal: ctl.signal, timeoutMs: 60_000, ...noop });
    setTimeout(() => ctl.abort(), 100);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('carries engine errors across the thread boundary', async () => {
    const t = await task('validate', encodeUtf8('not a book'), 'x.txt');
    await expect(new ThreadRunner({ workerUrl: BUILT_WORKER }).run(t, { signal: new AbortController().signal, timeoutMs: 60_000, ...noop })).rejects.toMatchObject({ name: 'OperationError', code: 'WRONG_FORMAT' });
    await expect(new InlineRunner().run(t, { signal: new AbortController().signal, timeoutMs: 60_000, ...noop })).rejects.toMatchObject({ code: 'WRONG_FORMAT' });
  });
});

describe('Tesseract runner', () => {
  const fake = { command: process.execPath, prefixArgs: [FAKE_TESSERACT] };

  it('runs the executable with validated arguments and parses its TSV', async () => {
    expect(await tesseractVersion(fake.command, fake.prefixArgs)).toBe('tesseract 5.5.0 (fake)');
    expect(await tesseractVersion('librepub-no-such-tesseract')).toBeNull();
    const dir = await mkdtemp(join(tmpdir(), 'librepub-ocr-'));
    const ocr = createTesseractOcr({ ...fake, tmpDir: dir });
    const r = await ocr({ width: 20, height: 10, data: new Uint8Array(800).fill(255) }, { page: 1, language: 'tr' });
    expect(r.lines[0].words.map((w) => w.text)).toEqual(['Taranmış', 'sayfa', 'tur-eng']);
    expect(r.confidence).toBeCloseTo(0.9267, 3);
    const missing = createTesseractOcr({ command: 'librepub-no-such-tesseract', tmpDir: dir });
    await expect(missing({ width: 2, height: 2, data: new Uint8Array(16) }, { page: 1, language: 'tr' })).rejects.toThrow(/not installed/);
    // The child gets a minimal environment, so options travel as arguments.
    const slow = createTesseractOcr({ command: fake.command, prefixArgs: [FAKE_TESSERACT, '--sleep=3000'], tmpDir: dir, timeoutMs: 300 });
    await expect(slow({ width: 2, height: 2, data: new Uint8Array(16) }, { page: 1, language: 'tr' })).rejects.toThrow(/too long/);
  });

  it('OCRs the scanned pages of a PDF during conversion', async () => {
    const t = await task('convert', await scannedPdf(), 'tarama.pdf', { to: 'txt', ocr: true, language: 'tr' }, { tesseractPath: fake.command, tesseractPrefixArgs: fake.prefixArgs });
    const r = await runOperation(t, () => {});
    const text = new TextDecoder().decode(await readFile(join(t.dir, r.output!.name)));
    expect(text).toContain('Taranmış sayfa');
    expect((r.report as { pdfReport: { ocrPages: { page: number; engine: string }[] } }).pdfReport.ocrPages).toMatchObject([{ page: 1, engine: 'tesseract' }]);
    expect(r.output!.fileName).toBe('tarama.txt');
    // Without a configured engine the request is refused clearly.
    const off = await task('convert', await scannedPdf(), 'tarama.pdf', { to: 'txt', ocr: true });
    await expect(runOperation(off, () => {})).rejects.toMatchObject({ code: 'OCR_UNAVAILABLE' });
  });
});

describe('outbound request guard', () => {
  it('classifies private addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', 'not-an-ip']) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('refuses private targets, odd schemes, credentials and redirects', async () => {
    const seen: RequestInit[] = [];
    const inner = (async (_u: string | URL, init?: RequestInit) => {
      seen.push(init!);
      return new Response('{}');
    }) as typeof fetch;
    const lookup = async (host: string) => [{ address: host === 'metadata.internal' ? '169.254.169.254' : host === 'api.example' ? '93.184.216.34' : '127.0.0.1' }];
    const f = guardedFetch({ lookup, fetch: inner });
    await expect(f('http://metadata.internal/latest')).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(f('http://localhost:11434/api/chat')).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(f('http://[::1]/')).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(f('file:///etc/passwd')).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(f('https://user:pw@api.example/')).rejects.toBeInstanceOf(BlockedAddressError);
    await f('https://api.example/v1/chat/completions', { method: 'POST', redirect: 'follow' });
    expect(seen[0].redirect).toBe('error');
    // An operator may allow a local model server explicitly.
    await guardedFetch({ lookup, fetch: inner, allowPrivate: true })('http://localhost:11434/api/chat');
    expect(seen).toHaveLength(2);
  });
});
