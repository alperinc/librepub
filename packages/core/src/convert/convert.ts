/**
 * Conversion dispatcher: detects the source format, picks the shortest
 * path (source → IR → target, or EPUB → target directly) and reports what
 * happened. Every route is implemented in this package; nothing is faked.
 */
import type { BookDoc } from '../doc/model.js';
import { detectFormat, type BookFormat } from './detect.js';
import { importTxt, importMarkdown, importHtml } from './import-text.js';
import { importDocx } from './from-docx.js';
import { epubToIr } from './from-epub.js';
import { mobiToIr } from './from-mobi.js';
import { exportTxt, exportMarkdownPackage, exportHtml } from './export-text.js';
import { epubToKepub } from './kepub.js';
import { epubToAzw3, irToMobi } from './to-mobi.js';
import { exportDocx } from './to-docx.js';
import { buildEpub } from '../epub/build.js';
import { openEpub } from '../epub/parse.js';
import { validateEpubBytes } from '../validate/validate.js';
import { repairEpub } from '../repair/repair.js';
import type { ValidationReport } from '../validate/types.js';
import { pdfToIr, type PdfImportOptions, type PdfImportReport } from '../pdf/pdf.js';
import { typesetPdf, type TypesetOptions } from '../pdf/typeset.js';
import { restoreBook, restoreEpub, type RestoreOptions, type RestoreSummary } from '../restore/restore.js';
import { encodeUtf8 } from '../util/bytes.js';
import { stripExt } from '../util/path.js';

export type TargetFormat = 'epub' | 'kepub' | 'azw3' | 'mobi' | 'pdf' | 'txt' | 'markdown' | 'html' | 'docx';

export const TARGETS: Record<TargetFormat, { label: string; extension: string; mediaType: string }> = {
  epub: { label: 'EPUB 3', extension: 'epub', mediaType: 'application/epub+zip' },
  kepub: { label: 'Kobo EPUB', extension: 'kepub.epub', mediaType: 'application/kepub+zip' },
  azw3: { label: 'AZW3 (Kindle)', extension: 'azw3', mediaType: 'application/vnd.amazon.mobi8-ebook' },
  mobi: { label: 'MOBI (older Kindles)', extension: 'mobi', mediaType: 'application/x-mobipocket-ebook' },
  pdf: { label: 'PDF', extension: 'pdf', mediaType: 'application/pdf' },
  txt: { label: 'Plain text', extension: 'txt', mediaType: 'text/plain; charset=utf-8' },
  markdown: { label: 'Markdown', extension: 'md', mediaType: 'text/markdown; charset=utf-8' },
  html: { label: 'HTML (single file)', extension: 'html', mediaType: 'text/html; charset=utf-8' },
  docx: { label: 'Word (DOCX)', extension: 'docx', mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
};

const SOURCES: BookFormat[] = ['epub', 'kepub', 'pdf', 'mobi', 'azw3', 'azw', 'docx', 'html', 'markdown', 'txt'];

/** Targets reachable from a source format. */
export function targetsFor(source: BookFormat): TargetFormat[] {
  if (!SOURCES.includes(source)) return [];
  const all = Object.keys(TARGETS) as TargetFormat[];
  return all.filter((t) => !(t === 'epub' && source === 'epub'));
}

export interface ConvertOptions {
  fileName?: string;
  /** Override detection. */
  from?: BookFormat;
  title?: string;
  author?: string;
  language?: string;
  /** PDF input options (OCR function, page limits, …). */
  pdf?: Omit<PdfImportOptions, 'fileName' | 'title' | 'author' | 'language'>;
  /** PDF output options; fonts are required for PDF output. */
  typeset?: TypesetOptions;
  /** Apply safe repairs to EPUB input before converting (default true). */
  repairInput?: boolean;
  /**
   * Deterministic text restoration before converting (safe rules plus any
   * accepted changes). EPUB sources are restored in place, keeping their markup.
   */
  restore?: boolean | RestoreOptions;
  now?: Date;
  signal?: AbortSignal;
}

export interface ConvertResult {
  bytes: Uint8Array;
  fileName: string;
  mediaType: string;
  from: BookFormat;
  to: TargetFormat;
  /** Route taken, e.g. ["pdf", "ir", "epub"]. */
  route: string[];
  warnings: string[];
  /** Validation of EPUB-based outputs. */
  validation?: ValidationReport;
  pdfReport?: PdfImportReport;
  /** What text restoration changed and proposed, when it ran. */
  restoreReport?: RestoreSummary;
}

export class UnsupportedConversionError extends Error {
  constructor(from: string, to: string, why?: string) {
    super(`Converting ${from} to ${to} is not supported${why ? `: ${why}` : ''}.`);
    this.name = 'UnsupportedConversionError';
  }
}

function aborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const e = new Error('Cancelled');
    e.name = 'AbortError';
    throw e;
  }
}

/** Convert any supported input to `to`. */
export async function convertBook(input: Uint8Array, to: TargetFormat, opts: ConvertOptions = {}): Promise<ConvertResult> {
  const detected = detectFormat(input, opts.fileName);
  const from = opts.from ?? detected.format;
  if (!SOURCES.includes(from)) throw new UnsupportedConversionError(detected.label, TARGETS[to]?.label ?? to, detected.supported ? undefined : 'this input format cannot be opened');
  if (!TARGETS[to]) throw new UnsupportedConversionError(from, to);
  const warnings: string[] = [];
  const route: string[] = [from];
  const base = stripExt(stripExt((opts.fileName ?? 'book').replace(/^.*[\\/]/, ''))) || 'book';
  const textOpts = { fileName: opts.fileName, title: opts.title, author: opts.author, language: opts.language };
  let pdfReport: PdfImportReport | undefined;
  let restoreReport: RestoreSummary | undefined;
  const restoreOpts: RestoreOptions | null = opts.restore ? { ...(opts.restore === true ? {} : opts.restore), language: (opts.restore === true ? undefined : opts.restore.language) ?? opts.language } : null;
  const summary = (r: RestoreSummary): RestoreSummary => ({ changes: r.changes, applied: r.applied, proposed: r.proposed, byRule: r.byRule, language: r.language });

  // EPUB sources go to EPUB-native targets without the IR when possible.
  let epubBytes: Uint8Array | null = null;
  if (from === 'epub' || from === 'kepub') {
    epubBytes = input;
    if (opts.repairInput ?? true) {
      const before = validateEpubBytes(input, { fast: true });
      if (before.findings.some((f) => f.severity === 'critical' || f.severity === 'error')) {
        const r = repairEpub(input, { approve: 'safe', now: opts.now });
        if (r.applied.length) {
          epubBytes = r.bytes;
          route.push('repair');
          warnings.push(`Applied ${r.applied.length} safe repair(s) to the input before converting.`);
        }
      }
    }
    if (restoreOpts) {
      aborted(opts.signal);
      const r = restoreEpub(epubBytes, restoreOpts);
      if (r.files.length) epubBytes = r.bytes;
      restoreReport = summary(r);
      route.push('restore');
    }
  }

  let ir: BookDoc | null = null;
  const getIr = async (): Promise<BookDoc> => {
    if (ir) return ir;
    aborted(opts.signal);
    switch (from) {
      case 'epub':
      case 'kepub':
        ir = epubToIr(epubBytes!);
        break;
      case 'pdf': {
        const r = await pdfToIr(input, { ...opts.pdf, ...textOpts, signal: opts.signal ?? opts.pdf?.signal });
        ir = r.book;
        pdfReport = r.report;
        break;
      }
      case 'mobi':
      case 'azw3':
      case 'azw':
        ir = mobiToIr(input, textOpts).book;
        break;
      case 'docx':
        ir = importDocx(input, textOpts);
        break;
      case 'html':
        ir = importHtml(input, textOpts);
        break;
      case 'markdown':
        ir = importMarkdown(input, textOpts);
        break;
      case 'txt':
        ir = importTxt(input, textOpts);
        break;
      default:
        throw new UnsupportedConversionError(from, to);
    }
    if (opts.title) ir.meta.title = opts.title;
    if (opts.author) ir.meta.creators = [{ name: opts.author, role: 'aut' }, ...ir.meta.creators.filter((c) => c.role !== 'aut')];
    if (opts.language) ir.meta.language = opts.language;
    warnings.push(...ir.warnings);
    route.push('ir');
    if (restoreOpts && from !== 'epub' && from !== 'kepub') {
      const r = restoreBook(ir, restoreOpts);
      ir = r.book;
      restoreReport = summary(r);
      route.push('restore');
    }
    return ir;
  };
  const getEpub = async (): Promise<Uint8Array> => {
    if (epubBytes) return epubBytes;
    const book = await getIr();
    epubBytes = buildEpub(book, { modified: opts.now }).toZip();
    route.push('epub');
    return epubBytes;
  };

  let bytes: Uint8Array;
  let validation: ValidationReport | undefined;
  switch (to) {
    case 'epub':
      bytes = await getEpub();
      validation = validateEpubBytes(bytes);
      break;
    case 'kepub': {
      const e = await getEpub();
      bytes = epubToKepub(openEpub(e)).bytes;
      validation = validateEpubBytes(bytes);
      break;
    }
    case 'azw3': {
      const r = epubToAzw3(await getEpub(), { now: opts.now });
      warnings.push(...r.warnings);
      bytes = r.bytes;
      break;
    }
    case 'mobi': {
      const r = irToMobi(await getIr(), { now: opts.now });
      warnings.push(...r.warnings);
      bytes = r.bytes;
      break;
    }
    case 'pdf': {
      if (!opts.typeset?.fonts?.regular) throw new UnsupportedConversionError(from, 'PDF', 'no font was supplied for typesetting');
      const r = await typesetPdf(await getIr(), { ...opts.typeset, now: opts.now ?? opts.typeset.now });
      warnings.push(...r.warnings);
      bytes = r.bytes;
      break;
    }
    case 'txt':
      bytes = encodeUtf8(exportTxt(await getIr()));
      break;
    case 'markdown': {
      const r = exportMarkdownPackage(await getIr(), base);
      bytes = r.data;
      route.push(r.extension);
      if (r.extension === 'zip') return finish(bytes, `${base}.zip`, r.mediaType);
      break;
    }
    case 'html':
      bytes = encodeUtf8(exportHtml(await getIr()));
      break;
    case 'docx': {
      const r = exportDocx(await getIr(), { now: opts.now });
      warnings.push(...r.warnings);
      bytes = r.bytes;
      break;
    }
  }
  route.push(to);
  return finish(bytes, `${base}.${TARGETS[to].extension}`, TARGETS[to].mediaType);

  function finish(b: Uint8Array, fileName: string, mediaType: string): ConvertResult {
    const r = route.filter((s, i) => s !== route[i - 1]);
    return { bytes: b, fileName, mediaType, from, to, route: r, warnings: [...new Set(warnings)], validation, pdfReport, restoreReport };
  }
}
