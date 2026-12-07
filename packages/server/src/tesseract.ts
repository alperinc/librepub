/**
 * Native Tesseract runner: one `tesseract` process per page, started with
 * execFile and an argument array (never a shell), inside the job's private
 * directory, with a timeout, a single OpenMP thread and a minimal environment.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildTesseractArgs, encodePng, parseTesseractTsv, tesseractLanguages, type OcrFunction } from '@librepub/core';

export interface TesseractRunnerOptions {
  /** Executable path or name on PATH. */
  command: string;
  /** Arguments placed before Tesseract's own (lets tests run a stand-in script through node). */
  prefixArgs?: string[];
  /** Directory for page images (the job directory). */
  tmpDir: string;
  timeoutMs?: number;
  psm?: number;
}

function minimalEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { OMP_THREAD_LIMIT: '1' };
  for (const k of ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'TESSDATA_PREFIX', 'LANG', 'LC_ALL']) if (process.env[k]) env[k] = process.env[k];
  return env;
}

function run(command: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: minimalEnv(), windowsHide: true, shell: false, signal, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        if (e.name === 'AbortError') return reject(e);
        if (e.code === 'ENOENT') return reject(new Error('Tesseract is not installed on this server'));
        if (e.killed) return reject(new Error('Tesseract took too long on a page'));
        return reject(new Error(`Tesseract failed: ${String(stderr).trim().split('\n').pop()?.slice(0, 200) ?? e.message}`));
      }
      resolve(stdout);
    });
  });
}

export function createTesseractOcr(opts: TesseractRunnerOptions): OcrFunction {
  return async (image, ctx) => {
    const t0 = Date.now();
    const path = join(opts.tmpDir, `ocr-${ctx.page}-${randomBytes(6).toString('hex')}.png`);
    await writeFile(path, encodePng(image.data, image.width, image.height, 4, 1));
    try {
      const args = [...(opts.prefixArgs ?? []), ...buildTesseractArgs(path, tesseractLanguages(ctx.language), { psm: opts.psm })];
      const tsv = await run(opts.command, args, opts.timeoutMs ?? 120_000, ctx.signal);
      return { ...parseTesseractTsv(tsv), ms: Date.now() - t0 };
    } finally {
      await rm(path, { force: true });
    }
  };
}

/** Tesseract's version line, or null when it cannot be started. */
export async function tesseractVersion(command: string, prefixArgs: string[] = []): Promise<string | null> {
  try {
    const out = await run(command, [...prefixArgs, '--version'], 10_000);
    return out.split('\n')[0].trim() || null;
  } catch {
    return null;
  }
}
