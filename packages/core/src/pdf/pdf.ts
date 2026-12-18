/**
 * PDF analysis and PDF → IR import on top of pdf.js (Apache-2.0).
 *
 * - Classifies pages (text / scanned / image / blank) and the document.
 * - Rebuilds reading order (columns), removes running headers/footers and
 *   page numbers, detects headings, paragraphs, hyphenation and footnotes.
 * - Splits chapters from the PDF outline, or from detected headings.
 * - Extracts images (original JPEG bytes when possible).
 * - Scanned pages go through an injected OCR function, or are kept as page
 *   images when none is given.
 * - Encrypted PDFs that forbid copying, and PDFs using a non-standard
 *   (DRM) security handler, are refused: LibrePub does not bypass protection.
 */
import type { BookDoc, Block, Chapter, Note, Resource } from '../doc/model.js';
import { emptyMeta, uid, uuid } from '../doc/model.js';
import { splitChapters } from '../convert/from-html.js';
import { titleFromFileName } from '../convert/import-text.js';
import { DrmProtectedError } from '../convert/from-epub.js';
import { detectLanguage } from '../text/lang-detect.js';
import { encodePng } from '../image/png.js';
import { grayToRgba, preprocessForOcr, type RasterImage } from '../image/preprocess.js';
import type { OcrFunction, OcrPageResult } from '../ocr/types.js';
import {
  buildSegments,
  columnEdges,
  detectColumns,
  detectMargins,
  flowStats,
  orderSegments,
  segmentsToBlocks,
  type PageContent,
  type PageImageRef,
  type Segment,
  type TextRun,
} from './layout.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Pdfjs = any;
type PdfDoc = any;
type PdfPage = any;

let pdfjsPromise: Promise<Pdfjs> | null = null;

/** Load pdf.js once. The legacy build runs in Node and in all browsers. */
export function loadPdfjs(): Promise<Pdfjs> {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

export class PdfPasswordError extends Error {
  constructor(public readonly incorrect: boolean) {
    super(incorrect ? 'The PDF password is incorrect.' : 'This PDF is password protected. Enter its password to open it.');
    this.name = 'PdfPasswordError';
  }
}

export class PdfProtectedError extends Error {
  constructor(reason: string) {
    super(`${reason} LibrePub does not bypass document protection.`);
    this.name = 'PdfProtectedError';
  }
}

export class PdfCorruptError extends Error {
  constructor(detail: string) {
    super(`The PDF could not be read: ${detail}`);
    this.name = 'PdfCorruptError';
  }
}

export interface PdfOpenOptions {
  password?: string;
  /** Directory (Node: file path, browser: URL) of pdf.js standard fonts, ending in "/". */
  standardFontDataUrl?: string;
  /** Directory of pdf.js CMaps, ending in "/". */
  cMapUrl?: string;
  signal?: AbortSignal;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const e = new Error('Cancelled');
    e.name = 'AbortError';
    throw e;
  }
}

// A dedicated browser worker has no document for pdf.js's DOMCanvasFactory.
class WorkerCanvasFactory {
  getNoAlphaContext(canvas: OffscreenCanvas) {
    return canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  }
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('2D canvas unavailable');
    return { canvas, context };
  }
  reset({ canvas }: { canvas: OffscreenCanvas }, width: number, height: number) {
    canvas.width = width;
    canvas.height = height;
  }
  destroy(target: { canvas: OffscreenCanvas }) {
    this.reset(target, 0, 0);
  }
}

export async function openPdf(bytes: Uint8Array, opts: PdfOpenOptions = {}): Promise<{ pdfjs: Pdfjs; pdf: PdfDoc; close: () => Promise<void> }> {
  const pdfjs = await loadPdfjs();
  try {
    const task = pdfjs.getDocument({
      // pdf.js transfers the buffer to its worker: give it a copy so the caller's bytes stay intact.
      data: bytes.slice(),
      password: opts.password,
      isEvalSupported: false,
      disableFontFace: true,
      fontExtraProperties: true,
      useSystemFonts: false,
      isOffscreenCanvasSupported: false,
      CanvasFactory: typeof document === 'undefined' && typeof OffscreenCanvas !== 'undefined' ? WorkerCanvasFactory : undefined,
      enableXfa: false,
      stopAtErrors: false,
      verbosity: 0,
      standardFontDataUrl: opts.standardFontDataUrl,
      cMapUrl: opts.cMapUrl,
      cMapPacked: true,
    });
    const pdf = await task.promise;
    return { pdfjs, pdf, close: () => task.destroy() };
  } catch (e: any) {
    if (e?.name === 'PasswordException') throw new PdfPasswordError(e.code === 2);
    throw new PdfCorruptError(e?.message ?? String(e));
  }
}

export type PdfPageKind = 'text' | 'scanned' | 'image' | 'blank';

export interface PdfPageInfo {
  index: number;
  width: number;
  height: number;
  kind: PdfPageKind;
  chars: number;
  images: number;
  /** Share of the page covered by images, 0–1. */
  imageCoverage: number;
  columns: number;
  /** Share of extracted characters that look broken (no Unicode mapping), 0–1. */
  garbled: number;
  /** Text drawn over a full-page image (an existing OCR layer). */
  textOverImage: boolean;
  rotatedTextDropped: number;
}

export interface PdfOutlineItem {
  title: string;
  page: number | null;
  /** Top of the destination, top-down points, when known. */
  y: number | null;
  level: number;
  children: PdfOutlineItem[];
}

export interface PdfMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
  created?: string;
  modified?: string;
  language?: string;
  pdfVersion?: string;
}

export interface PdfAnalysis {
  pages: number;
  kind: 'digital' | 'scanned' | 'mixed' | 'blank';
  encrypted: boolean;
  securityHandler: string | null;
  /** Copying text is allowed by the document's permissions. */
  copyAllowed: boolean;
  metadata: PdfMetadata;
  outline: PdfOutlineItem[];
  pageInfo: PdfPageInfo[];
  pagesNeedingOcr: number[];
  multiColumnPages: number;
  headerFooterLines: number;
  bodyFontSize: number;
  language: string | null;
  /** 0–1: how reliable the embedded text is. */
  textQuality: number;
  fonts: string[];
  hasForms: boolean;
  isTagged: boolean;
  issues: string[];
  recommendation: 'convert' | 'ocr' | 'ocr-partial' | 'reocr' | 'empty';
}

interface PageExtract {
  info: PdfPageInfo;
  content: PageContent;
  /** Raw image draws for extraction. */
  imageDraws: { name: string | null; inline: any; box: { x: number; y: number; w: number; h: number } }[];
}

const BAD_CHAR = /[�-\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

function fontStyle(page: PdfPage, fontName: string, cache: Map<string, { bold: boolean; italic: boolean; name: string }>) {
  let s = cache.get(fontName);
  if (s) return s;
  let name = '';
  try {
    name = page.commonObjs.get(fontName)?.name ?? '';
  } catch {
    name = '';
  }
  const base = name.replace(/^[A-Z]{6}\+/, '');
  s = { name: base, bold: /bold|black|heavy|semibold|demi|[-,]bd\b/i.test(base), italic: /italic|oblique|[-,]it\b|kursiv/i.test(base) };
  cache.set(fontName, s);
  return s;
}

function mulMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

async function extractPage(pdfjs: Pdfjs, page: PdfPage, index: number, fonts: Set<string>): Promise<PageExtract> {
  const vp = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList();
  const tc = await page.getTextContent({ disableNormalization: false });
  const cache = new Map<string, { bold: boolean; italic: boolean; name: string }>();
  const runs: TextRun[] = [];
  let rotated = 0;
  let chars = 0;
  let bad = 0;
  for (const item of tc.items as any[]) {
    if (typeof item.str !== 'string' || !item.str) continue;
    const tx = pdfjs.Util.transform(vp.transform, item.transform);
    const size = Math.hypot(tx[2], tx[3]);
    if (size <= 0.5) continue;
    // Keep horizontal text only; rotated text is usually a watermark or a margin note.
    if (Math.abs(tx[1]) > size * 0.1 || tx[0] < 0) {
      rotated++;
      continue;
    }
    const st = fontStyle(page, item.fontName, cache);
    if (st.name) fonts.add(st.name);
    const str = item.str as string;
    chars += str.replace(/\s/g, '').length;
    bad += (str.match(BAD_CHAR) ?? []).length;
    runs.push({ str: str.replace(BAD_CHAR, ''), x: tx[4], y: tx[5], w: item.width * vp.scale, size, bold: st.bold, italic: st.italic });
  }

  // Walk the operator list for image draws, tracking the transformation matrix.
  const OPS = pdfjs.OPS;
  const stack: number[][] = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const draws: PageExtract['imageDraws'] = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = mulMatrix(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (Array.isArray(args?.[0]) && args[0].length === 6) ctm = mulMatrix(ctm, args[0]);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      const m = mulMatrix(vp.transform, ctm);
      const pts = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ].map(([u, v]) => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]]);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      if (fn === OPS.paintImageXObject) draws.push({ name: args[0], inline: null, box });
      else if (fn === OPS.paintInlineImageXObject) draws.push({ name: null, inline: args[0], box });
      else draws.push({ name: null, inline: null, box }); // stencil mask: counts for coverage only
    }
  }
  const area = vp.width * vp.height || 1;
  let covered = 0;
  for (const d of draws) {
    const w = Math.max(0, Math.min(vp.width, d.box.x + d.box.w) - Math.max(0, d.box.x));
    const h = Math.max(0, Math.min(vp.height, d.box.y + d.box.h) - Math.max(0, d.box.y));
    covered += w * h;
  }
  const imageCoverage = Math.min(1, covered / area);
  const garbled = chars ? bad / (chars + bad) : 0;
  const kind: PdfPageKind = chars >= 20 ? 'text' : imageCoverage > 0.45 ? 'scanned' : draws.length ? 'image' : chars > 0 ? 'text' : 'blank';
  return {
    info: {
      index,
      width: vp.width,
      height: vp.height,
      kind,
      chars,
      images: draws.filter((d) => d.name || d.inline).length,
      imageCoverage,
      columns: 1,
      garbled,
      textOverImage: kind === 'text' && imageCoverage > 0.85,
      rotatedTextDropped: rotated,
    },
    content: { index, width: vp.width, height: vp.height, runs, images: [] },
    imageDraws: draws,
  };
}

async function readOutline(pdf: PdfDoc, pageHeights: number[]): Promise<PdfOutlineItem[]> {
  let raw: any[] | null = null;
  try {
    raw = await pdf.getOutline();
  } catch {
    raw = null;
  }
  if (!raw) return [];
  let count = 0;
  const walk = async (items: any[], level: number): Promise<PdfOutlineItem[]> => {
    const out: PdfOutlineItem[] = [];
    for (const it of items) {
      if (++count > 5000) break;
      let page: number | null = null;
      let y: number | null = null;
      try {
        const dest = typeof it.dest === 'string' ? await pdf.getDestination(it.dest) : it.dest;
        if (Array.isArray(dest) && dest[0]) {
          page = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
          const mode = dest[1]?.name;
          const top = mode === 'XYZ' ? dest[3] : mode === 'FitH' || mode === 'FitBH' ? dest[2] : mode === 'FitR' ? dest[5] : null;
          if (typeof top === 'number' && page !== null && pageHeights[page]) y = Math.max(0, pageHeights[page] - top);
        }
      } catch {
        page = null;
      }
      out.push({ title: String(it.title ?? '').replace(/\s+/g, ' ').trim(), page, y, level, children: it.items?.length ? await walk(it.items, level + 1) : [] });
    }
    return out;
  };
  return walk(raw, 1);
}

function pdfDate(pdfjs: Pdfjs, s: unknown): string | undefined {
  if (typeof s !== 'string' || !s) return undefined;
  try {
    const d = pdfjs.PDFDateString.toDateObject(s);
    return d && !isNaN(d.getTime()) ? d.toISOString() : undefined;
  } catch {
    return undefined;
  }
}

function cleanTitle(t: string | undefined): string | undefined {
  if (!t) return undefined;
  let s = t.replace(/\s+/g, ' ').trim();
  s = s.replace(/^Microsoft (Word|PowerPoint) - /i, '').replace(/\.(docx?|odt|rtf|indd|tex|pdf)$/i, '');
  if (!s || /^(untitled|adsız|unknown|document\d*|title)$/i.test(s)) return undefined;
  return s;
}

async function readMetadataInfo(pdfjs: Pdfjs, pdf: PdfDoc): Promise<{ meta: PdfMetadata; encrypted: boolean; handler: string | null; forms: boolean }> {
  const md = await pdf.getMetadata().catch(() => ({ info: {}, metadata: null }));
  const info = md.info ?? {};
  const xmp = md.metadata;
  const x = (k: string): string | undefined => {
    try {
      const v = xmp?.get(k);
      return typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : undefined;
    } catch {
      return undefined;
    }
  };
  const meta: PdfMetadata = {
    title: cleanTitle(info.Title) ?? cleanTitle(x('dc:title')),
    author: (typeof info.Author === 'string' && info.Author.trim()) || x('dc:creator'),
    subject: (typeof info.Subject === 'string' && info.Subject.trim()) || x('dc:description'),
    keywords: typeof info.Keywords === 'string' ? info.Keywords : undefined,
    creator: info.Creator,
    producer: info.Producer,
    created: pdfDate(pdfjs, info.CreationDate),
    modified: pdfDate(pdfjs, info.ModDate),
    language: typeof info.Language === 'string' && info.Language ? info.Language : undefined,
    pdfVersion: info.PDFFormatVersion,
  };
  return { meta, encrypted: !!info.EncryptFilterName, handler: info.EncryptFilterName ?? null, forms: !!info.IsAcroFormPresent || !!info.IsXFAPresent };
}

export interface AnalyzeOptions extends PdfOpenOptions {
  maxPages?: number;
  onProgress?: (done: number, total: number) => void;
}

/** Inspect a PDF without converting it. */
export async function analyzePdf(bytes: Uint8Array, opts: AnalyzeOptions = {}): Promise<PdfAnalysis> {
  const { pdfjs, pdf, close } = await openPdf(bytes, opts);
  try {
    const r = await analyzeOpen(pdfjs, pdf, opts);
    return r.analysis;
  } finally {
    await close();
  }
}

async function analyzeOpen(pdfjs: Pdfjs, pdf: PdfDoc, opts: AnalyzeOptions) {
  const { meta, encrypted, handler, forms } = await readMetadataInfo(pdfjs, pdf);
  const perms: number[] | null = await pdf.getPermissions().catch(() => null);
  const copyAllowed = !perms || perms.includes(pdfjs.PermissionFlag.COPY);
  const total = Math.min(pdf.numPages, opts.maxPages ?? 5000);
  const issues: string[] = [];
  if (pdf.numPages > total) issues.push(`Only the first ${total} of ${pdf.numPages} pages were processed.`);
  const fonts = new Set<string>();
  const pages: PageExtract[] = [];
  const pdfPages: PdfPage[] = [];
  for (let i = 0; i < total; i++) {
    throwIfAborted(opts.signal);
    let page: PdfPage;
    try {
      page = await pdf.getPage(i + 1);
      pages.push(await extractPage(pdfjs, page, i, fonts));
      pdfPages.push(page);
    } catch (e: any) {
      issues.push(`Page ${i + 1} could not be read: ${e?.message ?? e}`);
      pages.push({
        info: { index: i, width: 612, height: 792, kind: 'blank', chars: 0, images: 0, imageCoverage: 0, columns: 1, garbled: 0, textOverImage: false, rotatedTextDropped: 0 },
        content: { index: i, width: 612, height: 792, runs: [], images: [] },
        imageDraws: [],
      });
      pdfPages.push(null);
    }
    opts.onProgress?.(i + 1, total);
  }
  const outline = await readOutline(
    pdf,
    pages.map((p) => p.info.height),
  );
  let isTagged = false;
  try {
    isTagged = !!(await pdf.getMarkInfo())?.Marked;
  } catch {
    isTagged = false;
  }

  // Layout statistics over the whole document.
  const segPages = pages.map((p) => ({ page: p.content, segs: buildSegments(p.content) }));
  for (const sp of segPages) {
    const splits = detectColumns(sp.segs, sp.page.width);
    pages[sp.page.index].info.columns = splits.length + 1;
  }
  const isMargin = detectMargins(segPages);
  let headerFooterLines = 0;
  for (const sp of segPages) for (const s of sp.segs) if (isMargin(s)) headerFooterLines++;
  const allSegs = segPages.flatMap((p) => p.segs.filter((s) => !isMargin(s)));
  const stats = flowStats(allSegs);

  const kinds = pages.map((p) => p.info.kind);
  const textPages = kinds.filter((k) => k === 'text').length;
  const scanned = kinds.filter((k) => k === 'scanned').length;
  const kind: PdfAnalysis['kind'] = textPages && scanned ? 'mixed' : scanned ? 'scanned' : textPages ? 'digital' : 'blank';
  const totalChars = pages.reduce((a, p) => a + p.info.chars, 0);
  const garbledChars = pages.reduce((a, p) => a + p.info.garbled * p.info.chars, 0);
  const textQuality = totalChars ? Math.max(0, 1 - garbledChars / totalChars) : 0;
  const pagesNeedingOcr = pages.filter((p) => p.info.kind === 'scanned' || (p.info.kind === 'text' && p.info.garbled > 0.15)).map((p) => p.info.index);
  const sampleText = allSegs
    .slice(0, 400)
    .map((s) => s.text)
    .join(' ');
  const language = meta.language?.split(/[-_]/)[0]?.toLowerCase() || detectLanguage(sampleText)?.language || null;
  if (encrypted) issues.push(`The PDF is encrypted (${handler ?? 'unknown handler'}).`);
  if (!copyAllowed) issues.push('The document permissions forbid copying its text.');
  if (forms) issues.push('The PDF contains form fields; their values are not converted.');
  if (textQuality < 0.9 && totalChars) issues.push('Part of the embedded text has no Unicode mapping (garbled); OCR is recommended for those pages.');
  const rotatedDropped = pages.reduce((a, p) => a + p.info.rotatedTextDropped, 0);
  if (rotatedDropped) issues.push(`${rotatedDropped} rotated text fragments (watermarks or margin notes) are ignored.`);
  const recommendation: PdfAnalysis['recommendation'] =
    kind === 'blank' ? 'empty' : kind === 'scanned' ? 'ocr' : kind === 'mixed' ? 'ocr-partial' : textQuality < 0.85 ? 'reocr' : 'convert';
  const analysis: PdfAnalysis = {
    pages: pdf.numPages,
    kind,
    encrypted,
    securityHandler: handler,
    copyAllowed,
    metadata: meta,
    outline,
    pageInfo: pages.map((p) => p.info),
    pagesNeedingOcr,
    multiColumnPages: pages.filter((p) => p.info.columns > 1).length,
    headerFooterLines,
    bodyFontSize: Math.round(stats.bodySize * 10) / 10,
    language,
    textQuality: Math.round(textQuality * 1000) / 1000,
    fonts: [...fonts].sort(),
    hasForms: forms,
    isTagged,
    issues,
    recommendation,
  };
  return { analysis, pages, pdfPages };
}

export interface PdfImportOptions extends AnalyzeOptions {
  fileName?: string;
  title?: string;
  author?: string;
  language?: string;
  /** Extract embedded images (default true). */
  images?: boolean;
  /** Recognize novel headings, dialogue, inset quotations and verse. */
  novel?: boolean;
  /** Join words hyphenated at line ends (default true). */
  dehyphenate?: boolean;
  /** Remove running headers, footers and page numbers (default true). */
  removeHeadersFooters?: boolean;
  /** Link superscript markers to footnotes at the bottom of the page (default true). */
  footnotes?: boolean;
  /** Chapter source (default 'auto': outline when it has 2+ entries, else headings). */
  chapters?: 'auto' | 'outline' | 'headings' | 'pages';
  /** OCR for scanned pages. */
  ocr?: OcrFunction;
  /** Also OCR pages whose embedded text is garbled (default true when ocr is given). */
  ocrGarbled?: boolean;
  /** Render resolution for OCR (default 300). */
  ocrDpi?: number;
  /** Clean pages before OCR: contrast, median denoise, deskew, margin crop (default true). */
  ocrPreprocess?: boolean;
  /** What to do with scanned pages when no OCR is available (default 'image'). */
  scannedFallback?: 'image' | 'skip';
  /** Below this mean confidence (0–1) an OCR page is flagged in warnings (default 0.7). */
  lowConfidence?: number;
}

export interface PdfImportReport {
  analysis: PdfAnalysis;
  ocrPages: { page: number; engine: string; confidence: number; ms?: number; preprocessing?: string[] }[];
  imagePages: number[];
  dehyphenated: number;
  headings: number;
  footnotes: number;
  images: number;
  chapterSource: 'outline' | 'headings' | 'pages' | 'single';
}

/** Render a page to RGBA pixels (for OCR or previews). */
export async function renderPdfPage(pdf: PdfDoc, page: PdfPage, dpi = 150, maxPixels = 25_000_000): Promise<RasterImage> {
  let scale = dpi / 72;
  const base = page.getViewport({ scale: 1 });
  if (base.width * base.height * scale * scale > maxPixels) scale = Math.sqrt(maxPixels / (base.width * base.height));
  const vp = page.getViewport({ scale });
  const w = Math.max(1, Math.floor(vp.width));
  const h = Math.max(1, Math.floor(vp.height));
  const { canvas, context } = pdf.canvasFactory.create(w, h);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, w, h);
  await page.render({ canvasContext: context, canvas, viewport: vp, background: '#ffffff' }).promise;
  const img = context.getImageData(0, 0, w, h);
  pdf.canvasFactory.destroy?.({ canvas, context });
  return { width: img.width, height: img.height, data: img.data };
}

/** Convert OCR output (pixels) into text runs (points) for the layout engine. */
export function ocrToRuns(res: OcrPageResult, scale: number): TextRun[] {
  const runs: TextRun[] = [];
  // One font size per line: word boxes vary with ascenders/descenders, and a
  // line with accented capitals (Ö, Ğ, Ü, Ç, Ş, İ) is boxed taller than its
  // neighbours. Sizes within ±25 % of the page's typical line snap to it, so
  // only clearly larger lines can become headings.
  const raw = res.lines.map((l) => Math.max(4, (l.h / scale) * 0.78));
  const body = weightedMedian(res.lines.map((l, i) => [raw[i], l.words.length] as [number, number]));
  res.lines.forEach((line, li) => {
    const size = body && raw[li] / body > 0.8 && raw[li] / body < 1.25 ? body : raw[li];
    const baseline = (line.y + line.h) / scale - size * 0.18;
    for (const w of line.words) {
      if (!w.text.trim()) continue;
      runs.push({ str: w.text, x: w.x / scale, y: baseline, w: w.w / scale, size, confidence: w.confidence });
    }
  });
  return runs;
}

/** Moves OCR boxes from a cropped image back into page coordinates. */
function shiftOcr(res: OcrPageResult, dx: number, dy: number): void {
  for (const l of res.lines) {
    l.x += dx;
    l.y += dy;
    for (const w of l.words) {
      w.x += dx;
      w.y += dy;
    }
  }
}

/** Median of values weighted by counts (0 when empty). */
function weightedMedian(pairs: [number, number][]): number {
  const list = pairs.filter(([, n]) => n > 0).sort((a, b) => a[0] - b[0]);
  const total = list.reduce((s, [, n]) => s + n, 0);
  let acc = 0;
  for (const [v, n] of list) if ((acc += n) >= total / 2) return v;
  return 0;
}

function rawToRgba(img: any): RasterImage | null {
  const { width: w, height: h, kind, data } = img ?? {};
  if (!w || !h || !data) return null;
  const out = new Uint8ClampedArray(w * h * 4);
  if (kind === 3) out.set(data.subarray ? data.subarray(0, w * h * 4) : data);
  else if (kind === 2) {
    for (let i = 0; i < w * h; i++) {
      out[i * 4] = data[i * 3];
      out[i * 4 + 1] = data[i * 3 + 1];
      out[i * 4 + 2] = data[i * 3 + 2];
      out[i * 4 + 3] = 255;
    }
  } else if (kind === 1) {
    const rowBytes = (w + 7) >> 3;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const bit = (data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
        const v = bit ? 255 : 0;
        const i = (y * w + x) * 4;
        out[i] = out[i + 1] = out[i + 2] = v;
        out[i + 3] = 255;
      }
  } else return null;
  return { width: w, height: h, data: out };
}

function getObj(page: PdfPage, name: string, timeoutMs = 5000): Promise<any> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    try {
      page.objs.get(name, (o: any) => {
        clearTimeout(timer);
        resolve(o);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/** Original JPEG bytes of an image XObject, via pdf-lib (unencrypted files only). */
async function jpegExtractor(bytes: Uint8Array): Promise<((ref: string | number) => Uint8Array | null) | null> {
  try {
    const { PDFDocument, PDFName, PDFRawStream, PDFRef, PDFArray, PDFDict, decodePDFRawStream } = await import('pdf-lib');
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false, throwOnInvalidObject: false });
    return (ref: string | number) => {
      // Only reuse a standalone upright JPEG. Composite artwork, clipping,
      // overlays and rotated pages must go through the renderer.
      if (typeof ref === 'number') {
        try {
          const page = doc.getPage(ref);
          if (page.getRotation().angle || page.node.Annots()?.size()) return null;
          const contents = page.node.Contents();
          const stream = contents instanceof PDFArray && contents.size() === 1 ? contents.lookup(0) : contents;
          if (!(stream instanceof PDFRawStream) || stream.contents.length > 2048) return null;
          const commands = new TextDecoder().decode(decodePDFRawStream(stream).decode()).trim().replace(/\s+/g, ' ');
          const match = /^(?:q )?([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) cm (?:0 0 m 1 0 l 1 1 l 0 1 l h W n q )?\/([A-Za-z0-9_]+) Do Q$/.exec(commands);
          if (!match) return null;
          const [w, h, x, y] = match.slice(1, 5).map(Number);
          const box = page.getCropBox();
          if (!(w > 0 && h > 0 && x >= box.x - 0.01 && y >= box.y - 0.01 && x+w <= box.x+box.width+0.01 && y+h <= box.y+box.height+0.01)) return null;
          const objects = page.node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
          const image = objects?.get(PDFName.of(match[5]));
          if (!(image instanceof PDFRef)) return null;
          const obj = doc.context.lookup(image);
          if (!(obj instanceof PDFRawStream)) return null;
          const field = (key: string) => obj.dict.get(PDFName.of(key));
          if (field('Subtype') !== PDFName.of('Image') || field('SMask') || field('Mask') || field('ImageMask')) return null;
          if (!['/DeviceGray', '/DeviceRGB'].includes(String(field('ColorSpace')))) return null;
          if (!(Math.abs(Number(String(field('Width'))) * h / (Number(String(field('Height'))) * w) - 1) < 0.01)) return null;
          ref = image.objectNumber + 'R' + image.generationNumber;
        } catch { return null; }
      }
      const m = /^(\d+)R(\d*)$/.exec(ref);
      if (!m) return null;
      const obj = doc.context.lookup(PDFRef.of(Number(m[1]), Number(m[2] || 0)));
      if (!(obj instanceof PDFRawStream)) return null;
      const filter = obj.dict.get(PDFName.of('Filter'));
      const isDct = filter === PDFName.of('DCTDecode') || (filter instanceof PDFArray && filter.size() === 1 && filter.get(0) === PDFName.of('DCTDecode'));
      if (!isDct) return null;
      const cs = obj.dict.get(PDFName.of('ColorSpace'));
      // CMYK JPEGs (and Decode arrays) render differently outside PDF: re-encode those instead.
      if (cs === PDFName.of('DeviceCMYK') || obj.dict.get(PDFName.of('Decode'))) return null;
      const data = obj.contents;
      return data[0] === 0xff && data[1] === 0xd8 ? data : null;
    };
  } catch {
    return null;
  }
}

/** Convert a PDF to the intermediate document model. */
export async function pdfToIr(bytes: Uint8Array, opts: PdfImportOptions = {}): Promise<{ book: BookDoc; report: PdfImportReport }> {
  const o = { images: true, dehyphenate: true, removeHeadersFooters: true, footnotes: true, chapters: 'auto' as const, scannedFallback: 'image' as const, ocrDpi: 300, lowConfidence: 0.7, ...opts };
  const { pdfjs, pdf, close } = await openPdf(bytes, o);
  try {
    const { meta: pmeta, encrypted, handler } = await readMetadataInfo(pdfjs, pdf);
    if (encrypted && handler && handler !== 'Standard') throw new DrmProtectedError(handler);
    const perms: number[] | null = await pdf.getPermissions().catch(() => null);
    if (perms && !perms.includes(pdfjs.PermissionFlag.COPY)) throw new PdfProtectedError('The PDF’s permissions forbid copying its content.');
    void pmeta;

    const { analysis, pages, pdfPages } = await analyzeOpen(pdfjs, pdf, o);
    const warnings: string[] = [...analysis.issues];
    const resources: Resource[] = [];
    const report: PdfImportReport = { analysis, ocrPages: [], imagePages: [], dehyphenated: 0, headings: 0, footnotes: 0, images: 0, chapterSource: 'single' };
    const language = o.language ?? analysis.language ?? 'en';

    const jpeg = analysis.encrypted || !(o.images || o.scannedFallback === 'image') ? null : await jpegExtractor(bytes);
    // A comic can contain small illustrations and blank separators between scans.
    // Preserve those pages too, without switching mixed or digital books to image mode.
    const preserveScans = !o.ocr && o.scannedFallback === 'image' && o.chapters === 'auto' &&
      analysis.kind === 'scanned' && pages.length === analysis.pages &&
      pages.every(p => p.info.chars === 0 && pdfPages[p.info.index]);
    // OCR scanned (and optionally garbled) pages.
    for (const p of pages) {
      const needs = preserveScans || p.info.kind === 'scanned' || (p.info.kind === 'text' && p.info.garbled > 0.15 && (o.ocrGarbled ?? true));
      if (!needs || !pdfPages[p.info.index]) continue;
      throwIfAborted(o.signal);
      if (o.ocr) {
        const img = await renderPdfPage(pdf, pdfPages[p.info.index], o.ocrDpi);
        const scale = img.width / p.info.width;
        // Scans with noise, a tinted background or a slight tilt can defeat the
        // engine's page segmentation entirely; cleaning first fixes most of them.
        const pre = o.ocrPreprocess === false ? null : preprocessForOcr(img);
        const res = await o.ocr(pre ? grayToRgba(pre.image) : img, { page: p.info.index, language, signal: o.signal });
        if (pre?.box && (pre.box.x || pre.box.y)) shiftOcr(res, pre.box.x, pre.box.y);
        const runs = ocrToRuns(res, scale);
        report.ocrPages.push({ page: p.info.index, engine: res.engine, confidence: res.confidence, ms: res.ms, preprocessing: pre?.steps });
        if (res.confidence < o.lowConfidence) warnings.push(`Page ${p.info.index + 1}: low OCR confidence (${Math.round(res.confidence * 100)}%). Review this page.`);
        if (runs.length) {
          p.content.runs = runs;
          p.imageDraws = [];
          pdfPages[p.info.index].cleanup?.();
          continue;
        }
        // An empty OCR response must not erase artwork or existing text.
      }
      if (preserveScans || p.info.kind === 'scanned') {
        if (o.scannedFallback === 'image') {
          const raw = p.info.kind === 'scanned' ? jpeg?.(p.info.index) : null;
          const img = raw ? null : await renderPdfPage(pdf, pdfPages[p.info.index], 150);
          const id = `page${p.info.index + 1}`;
          resources.push({ id, name: `page-${String(p.info.index + 1).padStart(4, '0')}.${raw ? 'jpg' : 'png'}`, mediaType: raw ? 'image/jpeg' : 'image/png', data: raw ?? encodePng(img!.data, img!.width, img!.height, 4, 6) });
          p.content.runs = [];
          p.imageDraws = [];
          p.content.images = [{ x: 0, y: 0, w: p.info.width, h: p.info.height, resource: id, alt: `Page ${p.info.index + 1}` }];
          report.imagePages.push(p.info.index);
          pdfPages[p.info.index].cleanup?.();
        }
      }
    }
    const fixedImagePages = !o.ocr && o.chapters === 'auto' && analysis.pages > 0 &&
      report.imagePages.length === analysis.pages;
    if (!fixedImagePages && !o.ocr && analysis.pagesNeedingOcr.length)
      warnings.push(`${analysis.pagesNeedingOcr.length} page(s) need OCR (scanned or garbled text). ${o.scannedFallback === 'image' ? 'Scanned pages were kept as images.' : 'They were skipped.'}`);

    // Images.
    if (o.images) {

      const seen = new Map<string, { id: string; pages: Set<number> }>();
      let n = 0;
      for (const p of pages) {
        const page = pdfPages[p.info.index];
        if (!page) continue;
        for (const d of p.imageDraws) {
          if (!d.name && !d.inline) continue;
          if (d.box.w < 24 || d.box.h < 24) continue; // rules, bullets, specks
          if (p.info.kind === 'text' && d.box.w * d.box.h > p.info.width * p.info.height * 0.85) continue; // page background / scan under OCR text
          const key = d.name ?? `inline-${p.info.index}-${n}`;
          const obj = d.name ? await getObj(page, d.name) : d.inline;
          if (!obj) continue;
          const refKey = typeof obj.ref === 'string' ? obj.ref : key;
          let entry = seen.get(refKey);
          if (!entry) {
            const raw = obj.ref && jpeg ? jpeg(obj.ref) : null;
            let data: Uint8Array | null = raw;
            let mediaType = 'image/jpeg';
            if (!data) {
              const rgba = rawToRgba(obj);
              if (!rgba || rgba.width * rgba.height > 40_000_000) continue;
              data = encodePng(rgba.data, rgba.width, rgba.height, 4, 6);
              mediaType = 'image/png';
            }
            n++;
            const id = `img${n}`;
            resources.push({ id, name: `image-${String(n).padStart(3, '0')}.${mediaType === 'image/png' ? 'png' : 'jpg'}`, mediaType, data });
            entry = { id, pages: new Set() };
            seen.set(refKey, entry);
          }
          entry.pages.add(p.info.index);
          p.content.images.push({ ...d.box, resource: entry.id });
        }
      }
      // An image repeated on many pages is a logo or ornament: drop it from the flow.
      const repeated = new Set([...seen.values()].filter((e) => e.pages.size >= 3 && e.pages.size >= pages.length * 0.3).map((e) => e.id));
      if (repeated.size) {
        for (const p of pages) p.content.images = p.content.images.filter((im) => !repeated.has(im.resource));
        for (let i = resources.length - 1; i >= 0; i--) if (repeated.has(resources[i].id)) resources.splice(i, 1);
      }
      report.images = report.imagePages.length + resources.filter((r) => r.id.startsWith('img')).length;
    }

    // Layout.
    const segPages = pages.map((p) => ({ page: p.content, segs: buildSegments(p.content) }));
    const isMargin = o.removeHeadersFooters ? detectMargins(segPages, 0.09, o.novel) : () => false;
    const ordered: Segment[] = [];
    const notes: Note[] = [];
    const noteIndex = new Map<string, string>();
    const notePage = new Map<string, number>();
    const pre = segPages.map((sp) => ({ ...sp, segs: sp.segs.filter((s) => !isMargin(s)) }));
    const prelimStats = flowStats(pre.flatMap((p) => p.segs));
    for (const sp of pre) {
      let segs = sp.segs;
      if (o.footnotes) {
        const { body, noteSegs } = splitFootnotes(segs, sp.page, prelimStats.bodySize);
        segs = body;
        for (const group of noteSegs) {
          const label = group.label;
          const id = `pdfnote-${sp.page.index + 1}-${notes.length + 1}`;
          const r = segmentsToBlocks(group.segs, { ...prelimStats, headingSizes: [] }, columnEdges(group.segs), { dehyphenate: o.dehyphenate, boldHeadings: false });
          stripLabel(r.blocks, label);
          notes.push({ id, label, c: r.blocks.length ? r.blocks : [{ t: 'p', c: [{ t: 'text', v: '' }] }] });
          noteIndex.set(`${sp.page.index}:${label}`, id);
          notePage.set(id, sp.page.index);
        }
      }
      for (const im of sp.page.images) {
        segs.push({ kind: 'image', page: sp.page.index, runs: [], text: '', x0: im.x, x1: im.x + im.w, y: im.y + im.h, top: im.y, bottom: im.y + im.h, size: 0, bold: false, italic: false, col: 0, image: im });
      }
      const splits = detectColumns(segs, sp.page.width);
      ordered.push(...orderSegments(segs, splits));
    }
    const stats = flowStats(ordered);
    const edges = columnEdges(ordered);
    const usedNotes = new Set<string>();
    const noteLookup = (page: number, label: string) => {
      const id = noteIndex.get(`${page}:${label}`) ?? null;
      if (id) usedNotes.add(id);
      return id;
    };
    const flow = (segs: Segment[]) => {
      const r = segmentsToBlocks(segs, stats, edges, { novel: o.novel, dehyphenate: o.dehyphenate, noteLookup: o.footnotes ? noteLookup : undefined });
      report.dehyphenated += r.dehyphenated;
      report.headings += r.headings;
      return r.blocks;
    };

    // Chapters.
    const outlineEntries = flattenOutline(analysis.outline).filter((e) => e.page !== null && e.title);
    const useOutline = o.chapters === 'outline' || (o.chapters === 'auto' && outlineEntries.length >= 2);
    let chapters: Chapter[];
    const meta = emptyMeta(o.title ?? analysis.metadata.title ?? titleFromFileName(o.fileName) ?? 'Untitled', language);
    if (fixedImagePages) {
      report.chapterSource = 'pages';
      chapters = pages.map(({ info, content }) => ({
        id: 'scan-' + (info.index + 1),
        title: String(info.index + 1),
        blocks: [{ t: 'figure', src: content.images[0].resource, alt: content.images[0].alt ?? '' }],
        notes: [],
      }));
    } else if (useOutline && outlineEntries.length) {
      report.chapterSource = 'outline';
      chapters = [];
      const cuts = outlineEntries
        .map((e) => ({ ...e, pos: e.page! * 1e6 + Math.max(0, (e.y ?? 0) - 4) }))
        .sort((a, b) => a.pos - b.pos);
      const posOf = (s: Segment) => s.page * 1e6 + s.top;
      let k = 0;
      let current: { title: string; level: number; segs: Segment[] } = { title: '', level: 1, segs: [] };
      const groups: (typeof current)[] = [current];
      for (const s of ordered) {
        while (k < cuts.length && posOf(s) >= cuts[k].pos) {
          current = { title: cuts[k].title, level: Math.min(cuts[k].level, 3), segs: [] };
          groups.push(current);
          k++;
        }
        current.segs.push(s);
      }
      for (const g of groups) {
        if (!g.segs.length && !g.title) continue;
        const blocks = flow(g.segs);
        if (!blocks.length && !g.title) continue;
        chapters.push({ id: uid('ch'), title: g.title || (blocks.find((b) => b.t === 'h') ? textOf(blocks.find((b) => b.t === 'h')!) : meta.title), blocks, notes: [], level: g.level });
      }
      // Notes go to the chapter that references them, else the chapter containing their page.
      assignNotes(chapters, notes, notePage, groups);
    } else if (o.chapters === 'pages') {
      report.chapterSource = 'pages';
      chapters = [];
      for (const p of pages) {
        const segs = ordered.filter((s) => s.page === p.info.index);
        const blocks = flow(segs);
        if (blocks.length) chapters.push({ id: uid('ch'), title: `${p.info.index + 1}`, blocks, notes: [] });
      }
      assignNotesByPage(chapters, notes, notePage, pages.map((p) => p.info.index));
    } else {
      const blocks = flow(ordered);
      chapters = splitChapters(blocks, notes, { level: 'auto', defaultTitle: meta.title });
      report.chapterSource = chapters.length > 1 ? 'headings' : 'single';
    }
    if (!chapters.length) chapters.push({ id: uid('ch'), title: meta.title, blocks: [{ t: 'p', c: [{ t: 'text', v: '' }] }], notes: [] });
    report.footnotes = usedNotes.size;

    // Metadata.
    if (o.author ?? analysis.metadata.author) {
      for (const name of splitAuthors(o.author ?? analysis.metadata.author!)) meta.creators.push({ name, role: 'aut' });
    }
    if (analysis.metadata.subject) meta.description = analysis.metadata.subject;
    if (analysis.metadata.keywords)
      meta.subjects = analysis.metadata.keywords
        .split(/[;,]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 20);
    if (analysis.metadata.created) meta.date = analysis.metadata.created.slice(0, 10);
    meta.identifier = `urn:uuid:${uuid()}`;
    const book: BookDoc = { meta, chapters, resources, warnings };
    // First page that is a single full-page image becomes the cover.
    const firstImagePage = report.imagePages[0] === 0 ? 'page1' : null;
    if (fixedImagePages) book.fixedImagePages = true;
    if (firstImagePage) book.cover = firstImagePage;
    return { book, report };
  } finally {
    await close();
  }
}

function textOf(b: Block): string {
  return b.t === 'h' || b.t === 'p' ? b.c.map((i) => ('v' in i ? i.v : 'c' in i ? (i.c as any[]).map((x) => x.v ?? '').join('') : '')).join('') : '';
}

function splitAuthors(s: string): string[] {
  return s
    .split(/\s*(?:;|&|\band\b|\bve\b|\bund\b|\bet\b)\s*/i)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 10);
}

function flattenOutline(items: PdfOutlineItem[], maxLevel = 2): PdfOutlineItem[] {
  const out: PdfOutlineItem[] = [];
  const walk = (list: PdfOutlineItem[]) => {
    for (const it of list) {
      if (it.level > maxLevel) continue;
      out.push(it);
      walk(it.children);
    }
  };
  walk(items);
  // A huge outline (e.g. every paragraph) is not a chapter list: keep the top level only.
  return out.length > 400 ? out.filter((e) => e.level === 1) : out;
}

const NOTE_START = /^(\d{1,3}|[*†‡§])[.)]?\s*(?=\S)/;

/** Split small-type text at the bottom of a page into footnotes. */
function splitFootnotes(segs: Segment[], page: PageContent, bodySize: number): { body: Segment[]; noteSegs: { label: string; segs: Segment[] }[] } {
  const text = segs.filter((s) => s.kind === 'text').sort((a, b) => a.top - b.top);
  if (text.length < 3) return { body: segs, noteSegs: [] };
  // Find the start of a trailing block of small text in the lower part of the page.
  let start = text.length;
  for (let i = text.length - 1; i >= 0; i--) {
    const s = text[i];
    if (s.size <= bodySize * 0.88 && s.top > page.height * 0.5) start = i;
    else break;
  }
  if (start >= text.length || start === 0) return { body: segs, noteSegs: [] };
  const zone = text.slice(start);
  const first = zone[0];
  const firstLabel = noteLabel(first);
  if (!firstLabel) return { body: segs, noteSegs: [] };
  const groups: { label: string; segs: Segment[] }[] = [];
  for (const s of zone) {
    const label = noteLabel(s);
    if (label) groups.push({ label, segs: [s] });
    else groups[groups.length - 1]?.segs.push(s);
  }
  const zoneSet = new Set(zone);
  return { body: segs.filter((s) => !zoneSet.has(s)), noteSegs: groups };
}

function noteLabel(s: Segment): string | null {
  const firstRun = s.runs[0];
  if (firstRun && /^\s*(\d{1,3}|[*†‡§])\s*$/.test(firstRun.str) && s.runs.length > 1) return firstRun.str.trim();
  const m = NOTE_START.exec(s.text);
  return m ? m[1] : null;
}

function stripLabel(blocks: Block[], label: string): void {
  const b = blocks[0];
  if (!b || b.t !== 'p') return;
  const walk = (c: any[]): boolean => {
    for (let i = 0; i < c.length; i++) {
      const n = c[i];
      if (n.t === 'text') {
        const re = new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[.)]?\\s*`);
        if (re.test(n.v)) {
          n.v = n.v.replace(re, '');
          if (!n.v) c.splice(i, 1);
          return true;
        }
        if (n.v.trim()) return true;
      } else if (Array.isArray(n.c)) {
        if (walk(n.c)) {
          if (!n.c.length) c.splice(i, 1);
          return true;
        }
      }
    }
    return false;
  };
  walk(b.c);
}

function referencedNotes(ch: Chapter): Set<string> {
  const ids = new Set<string>();
  const visit = (c: any[]) => {
    for (const i of c) {
      if (i.t === 'noteref') ids.add(i.note);
      if (Array.isArray(i.c)) visit(i.c);
    }
  };
  const vb = (bs: Block[]) => {
    for (const b of bs) {
      if (b.t === 'p' || b.t === 'h') visit(b.c);
      else if (b.t === 'quote' || b.t === 'div') vb(b.c);
      else if (b.t === 'list') b.items.forEach(vb);
    }
  };
  vb(ch.blocks);
  return ids;
}

function assignNotes(chapters: Chapter[], notes: Note[], notePage: Map<string, number>, groups: { segs: Segment[] }[]): void {
  const refs = chapters.map(referencedNotes);
  const pageChapter = new Map<number, number>();
  let ci = 0;
  for (const g of groups) {
    if (!g.segs.length) continue;
    for (const s of g.segs) if (!pageChapter.has(s.page)) pageChapter.set(s.page, Math.min(ci, chapters.length - 1));
    ci++;
  }
  for (const n of notes) {
    let idx = refs.findIndex((r) => r.has(n.id));
    if (idx < 0) idx = pageChapter.get(notePage.get(n.id) ?? -1) ?? chapters.length - 1;
    chapters[Math.max(0, idx)].notes.push(n);
  }
}

function assignNotesByPage(chapters: Chapter[], notes: Note[], notePage: Map<string, number>, pageIds: number[]): void {
  void pageIds;
  const refs = chapters.map(referencedNotes);
  for (const n of notes) {
    let idx = refs.findIndex((r) => r.has(n.id));
    if (idx < 0) idx = chapters.findIndex((c) => c.title === String((notePage.get(n.id) ?? 0) + 1));
    chapters[Math.max(0, idx)]?.notes.push(n);
  }
}

/** Plain text of a PDF (reading order, headers/footers removed). */
export async function pdfToText(bytes: Uint8Array, opts: PdfImportOptions = {}): Promise<string> {
  const { book } = await pdfToIr(bytes, { ...opts, images: false, scannedFallback: 'skip' });
  const { exportTxt } = await import('../convert/export-text.js');
  return exportTxt(book);
}

