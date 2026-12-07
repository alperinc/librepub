/**
 * The operations a job can run. This module runs inside a worker thread (or
 * inline in tests): it reads the upload from the job directory, calls the
 * core engine and writes the result next to it. It never sees HTTP.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
  analyzePdf,
  aiRestore,
  convertBook,
  detectFormat,
  epubToIr,
  importDocx,
  importHtml,
  importMarkdown,
  importTxt,
  mobiToIr,
  optimizeEpub,
  repairEpub,
  restoreEpub,
  validateEpubBytes,
  TARGETS,
  type AiProviderConfig,
  type BookDoc,
  type DeviceProfile,
  type OcrFunction,
  type PageSizeName,
  type TargetFormat,
} from '@librepub/core';
import { createTesseractOcr } from './tesseract.js';
import { guardedFetch } from './ssrf.js';

export const OPERATIONS = ['convert', 'validate', 'repair', 'optimize', 'restore', 'analyze-pdf', 'ai-restore'] as const;
export type Operation = (typeof OPERATIONS)[number];

export interface Task {
  op: Operation;
  options: Record<string, unknown>;
  /** Job directory (created by the server, private to this job). */
  dir: string;
  inputName: string;
  fileName: string;
  tesseractPath: string | null;
  tesseractPrefixArgs?: string[];
  ai: AiProviderConfig | null;
  aiAllowPrivate: boolean;
  /** Fixed clock for reproducible output in tests. */
  now?: string;
}

export interface TaskResult {
  /** File written in the job directory, if the operation produces one. */
  output?: { name: string; fileName: string; mediaType: string; size: number };
  /** JSON report shown to the user. */
  report: unknown;
}

export type Progress = (stage: string, done?: number, total?: number) => void;

export class OperationError extends Error {
  constructor(
    message: string,
    readonly code = 'OPERATION_FAILED',
  ) {
    super(message);
    this.name = 'OperationError';
  }
}

const coreRequire = createRequire(createRequire(import.meta.url).resolve('@librepub/core'));
let fontCache: Promise<{ regular: Uint8Array; italic: Uint8Array; bold: Uint8Array; boldItalic: Uint8Array }> | null = null;

/** Literata (SIL OFL 1.1), shipped through the core's dependency. */
function bookFonts() {
  fontCache ??= (async () => {
    const dir = dirname(coreRequire.resolve('@expo-google-fonts/literata/package.json'));
    const f = (w: string) => readFile(join(dir, w, `Literata_${w}.ttf`));
    const [regular, italic, bold, boldItalic] = await Promise.all([f('400Regular'), f('400Regular_Italic'), f('700Bold'), f('700Bold_Italic')]);
    return { regular, italic, bold, boldItalic };
  })();
  return fontCache;
}

export function pdfjsAssets(): { standardFontDataUrl: string; cMapUrl: string } {
  const dir = dirname(coreRequire.resolve('pdfjs-dist/package.json'));
  return { standardFontDataUrl: join(dir, 'standard_fonts') + '/', cMapUrl: join(dir, 'cmaps') + '/' };
}

const PAGE_SIZES: PageSizeName[] = ['A4', 'A5', 'B5', 'Letter', '6x9', '5x8'];
const PROFILES: DeviceProfile[] = ['generic', 'kobo', 'kindle', 'apple', 'tolino', 'pocketbook'];
const str = (v: unknown, max = 500): string | undefined => (typeof v === 'string' && v.length <= max ? v : undefined);
const strList = (v: unknown): string[] | undefined => (Array.isArray(v) && v.length <= 10000 && v.every((x) => typeof x === 'string' && x.length <= 2000) ? (v as string[]) : undefined);

function requireEpub(format: string, op: string): void {
  if (format !== 'epub' && format !== 'kepub') throw new OperationError(`${op} works on EPUB files; this file is ${format}.`, 'WRONG_FORMAT');
}

async function toBook(bytes: Uint8Array, format: string, fileName: string, language?: string): Promise<BookDoc> {
  const o = { fileName, language };
  switch (format) {
    case 'epub':
    case 'kepub':
      return epubToIr(bytes);
    case 'docx':
      return importDocx(bytes, o);
    case 'html':
      return importHtml(bytes, o);
    case 'markdown':
      return importMarkdown(bytes, o);
    case 'txt':
      return importTxt(bytes, o);
    case 'mobi':
    case 'azw3':
    case 'azw':
      return mobiToIr(bytes, o).book;
    default:
      throw new OperationError(`AI restoration cannot read ${format} files directly; convert them to EPUB first.`, 'WRONG_FORMAT');
  }
}

function stem(fileName: string): string {
  return (fileName.replace(/^.*[\\/]/, '').replace(/(\.kepub)?\.[^.]+$/i, '') || 'book').replace(/[^\p{L}\p{N} ._-]+/gu, '_').slice(0, 120);
}

/** Run one job. `signal` aborts cooperative work; the pool kills the thread on timeout. */
export async function runOperation(task: Task, progress: Progress, signal?: AbortSignal): Promise<TaskResult> {
  const bytes = new Uint8Array(await readFile(join(task.dir, task.inputName)));
  const detected = detectFormat(bytes, task.fileName);
  const now = task.now ? new Date(task.now) : undefined;
  const o = task.options;
  const write = async (data: Uint8Array, fileName: string, mediaType: string): Promise<TaskResult['output']> => {
    const name = 'result.bin';
    await writeFile(join(task.dir, name), data);
    return { name, fileName, mediaType, size: data.length };
  };
  progress('started');

  switch (task.op) {
    case 'validate': {
      requireEpub(detected.format, 'Validation');
      return { report: validateEpubBytes(bytes, { fileName: task.fileName }) };
    }
    case 'repair': {
      requireEpub(detected.format, 'Repair');
      const approve = o.approve === 'all' ? 'all' : (strList(o.approve) ?? 'safe');
      const r = repairEpub(bytes, { approve, now });
      const { bytes: out, ...report } = r;
      return { output: await write(out, `${stem(task.fileName)}-repaired.epub`, 'application/epub+zip'), report };
    }
    case 'optimize': {
      requireEpub(detected.format, 'Optimization');
      const flag = (k: string) => (typeof o[k] === 'boolean' ? (o[k] as boolean) : undefined);
      const r = await optimizeEpub(bytes, {
        profile: PROFILES.includes(o.profile as DeviceProfile) ? (o.profile as DeviceProfile) : undefined,
        removeUnusedResources: flag('removeUnusedResources'),
        removeUnusedCssRules: flag('removeUnusedCssRules'),
        removeFonts: flag('removeFonts'),
      });
      const { bytes: out, ...report } = r;
      return { output: await write(out, `${stem(task.fileName)}-optimized.epub`, 'application/epub+zip'), report };
    }
    case 'restore': {
      requireEpub(detected.format, 'Restoration');
      const r = restoreEpub(bytes, {
        language: str(o.language, 35),
        accept: o.accept === 'all' ? 'all' : strList(o.accept),
        reject: strList(o.reject),
        enable: strList(o.enable),
        disable: strList(o.disable),
      });
      const { bytes: out, ...report } = r;
      return { output: await write(out, `${stem(task.fileName)}-restored.epub`, 'application/epub+zip'), report };
    }
    case 'analyze-pdf': {
      if (detected.format !== 'pdf') throw new OperationError(`PDF analysis needs a PDF; this file is ${detected.format}.`, 'WRONG_FORMAT');
      return { report: await analyzePdf(bytes, { ...pdfjsAssets(), onProgress: (d, t) => progress('analyzing', d, t) }) };
    }
    case 'convert': {
      const to = str(o.to, 20) as TargetFormat | undefined;
      if (!to || !TARGETS[to]) throw new OperationError('Choose a target format.', 'BAD_OPTIONS');
      let ocr: OcrFunction | undefined;
      if (detected.format === 'pdf' && o.ocr === true) {
        if (!task.tesseractPath) throw new OperationError('OCR is not enabled on this server.', 'OCR_UNAVAILABLE');
        ocr = createTesseractOcr({ command: task.tesseractPath, prefixArgs: task.tesseractPrefixArgs, tmpDir: task.dir });
      }
      const r = await convertBook(bytes, to, {
        fileName: task.fileName,
        title: str(o.title),
        author: str(o.author),
        language: str(o.language, 35),
        restore: o.restore === true ? true : undefined,
        now,
        signal,
        pdf: { ...pdfjsAssets(), ocr, onProgress: (d, t) => progress('reading PDF', d, t) },
        typeset: to === 'pdf' ? { fonts: await bookFonts(), pageSize: PAGE_SIZES.includes(o.pageSize as PageSizeName) ? (o.pageSize as PageSizeName) : undefined, now } : undefined,
      });
      const { bytes: out, ...report } = r;
      return { output: await write(out, `${stem(task.fileName)}.${r.fileName.split('.').slice(r.fileName.endsWith('.kepub.epub') ? -2 : -1).join('.')}`, r.mediaType), report };
    }
    case 'ai-restore': {
      if (!task.ai) throw new OperationError('AI restoration is not configured on this server.', 'AI_UNAVAILABLE');
      if (o.consent !== true) throw new OperationError('AI restoration needs your explicit consent.', 'CONSENT_REQUIRED');
      const book = await toBook(bytes, detected.format, task.fileName, str(o.language, 35));
      const report = await aiRestore(book, {
        provider: task.ai,
        consent: true,
        fetch: guardedFetch({ allowPrivate: task.aiAllowPrivate }),
        signal,
        only: strList(o.only),
        onProgress: (d, t) => progress('asking the AI service', d, t),
      });
      return { report: { ...report, endpoint: undefined } };
    }
  }
}
