/**
 * OCR engine adapters and result parsers. Every engine is turned into the
 * engine-neutral OcrPageResult (lines of words with boxes and 0–1
 * confidences), so the PDF importer and the comparison tools do not care
 * which engine ran.
 *
 *  - tesseract.js (browser and Node): pass a worker created by the caller
 *    with self-hosted worker, core and language files;
 *  - Tesseract CLI (server): `buildTesseractArgs` + `parseTesseractTsv`
 *    (the server runs it with execFile, never a shell);
 *  - EasyOCR and PaddleOCR (server sidecars over HTTP on localhost):
 *    `parseEasyOcr`, `parsePaddleOcr`, `httpOcr`.
 */
import type { RasterImage } from '../image/preprocess.js';
import { encodePng } from '../image/png.js';
import { groupWordsIntoLines, type OcrFunction, type OcrLine, type OcrPageResult, type OcrWord } from './types.js';
import { errorRates } from '../restore/diff.js';

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

function pageResult(engine: string, lines: OcrLine[], ms?: number): OcrPageResult {
  const words = lines.flatMap((l) => l.words);
  const confidence = words.length ? words.reduce((s, w) => s + w.confidence, 0) / words.length : 0;
  return { engine, confidence: Number(confidence.toFixed(4)), lines, ...(ms !== undefined ? { ms } : {}) };
}

function lineOf(words: OcrWord[]): OcrLine {
  const x = Math.min(...words.map((w) => w.x));
  const y = Math.min(...words.map((w) => w.y));
  return {
    words,
    x,
    y,
    w: Math.max(...words.map((w) => w.x + w.w)) - x,
    h: Math.max(...words.map((w) => w.y + w.h)) - y,
    confidence: words.reduce((s, w) => s + w.confidence, 0) / words.length,
  };
}

/** Plain text of a page result, one line per OCR line. */
export function ocrText(r: OcrPageResult): string {
  return r.lines.map((l) => l.words.map((w) => w.text).join(' ')).join('\n');
}

// ---------------------------------------------------------------------------
// Language codes

const TESSERACT: Record<string, string> = {
  tr: 'tur', en: 'eng', de: 'deu', fr: 'fra', es: 'spa', it: 'ita', pt: 'por', nl: 'nld', ru: 'rus', uk: 'ukr', pl: 'pol', cs: 'ces', ro: 'ron', hu: 'hun',
  el: 'ell', ar: 'ara', fa: 'fas', he: 'heb', az: 'aze', ku: 'kmr', bg: 'bul', sv: 'swe', da: 'dan', no: 'nor', fi: 'fin', ja: 'jpn', zh: 'chi_sim', ko: 'kor',
};

/** Tesseract language string for a BCP 47 tag; Latin-script books also get English for embedded quotes and names. */
export function tesseractLanguages(lang: string, withEnglish = true): string {
  const primary = TESSERACT[lang.split('-')[0].toLowerCase()] ?? 'eng';
  return withEnglish && primary !== 'eng' && !['ara', 'fas', 'heb', 'jpn', 'chi_sim', 'kor'].includes(primary) ? `${primary}+eng` : primary;
}

export interface TesseractCliOptions {
  /** Page segmentation mode (default 3: automatic). */
  psm?: number;
  /** OCR engine mode (default 1: LSTM only). */
  oem?: number;
  /** Image resolution hint, in DPI. */
  dpi?: number;
}

/**
 * Arguments for `tesseract <image> stdout -l <langs> --psm N --oem N tsv`.
 * Inputs are validated so nothing can be read as an extra option; the server
 * passes this array to execFile (no shell).
 */
export function buildTesseractArgs(imagePath: string, languages: string, opts: TesseractCliOptions = {}): string[] {
  if (!/^[a-z]{3}(?:_[a-z]{3,4})?(?:\+[a-z]{3}(?:_[a-z]{3,4})?)*$/.test(languages)) throw new Error(`Invalid Tesseract language list: ${languages}`);
  if (!imagePath || imagePath.startsWith('-') || /[\0\r\n]/.test(imagePath)) throw new Error('Invalid image path');
  const psm = opts.psm ?? 3;
  const oem = opts.oem ?? 1;
  if (!Number.isInteger(psm) || psm < 0 || psm > 13) throw new Error('Invalid page segmentation mode');
  if (!Number.isInteger(oem) || oem < 0 || oem > 3) throw new Error('Invalid OCR engine mode');
  const args = [imagePath, 'stdout', '-l', languages, '--psm', String(psm), '--oem', String(oem)];
  if (opts.dpi !== undefined) {
    if (!Number.isInteger(opts.dpi) || opts.dpi < 70 || opts.dpi > 2400) throw new Error('Invalid DPI');
    args.push('--dpi', String(opts.dpi));
  }
  args.push('tsv');
  return args;
}

// ---------------------------------------------------------------------------
// Tesseract TSV (CLI "tsv" config, tesseract.js "tsv" output)

/** Parse Tesseract's TSV output (level 5 rows are words). */
export function parseTesseractTsv(tsv: string, engine = 'tesseract'): OcrPageResult {
  const rows = tsv.split(/\r?\n/);
  const header = rows.shift()?.split('\t') ?? [];
  const col = (name: string) => header.indexOf(name);
  const c = { level: col('level'), block: col('block_num'), par: col('par_num'), line: col('line_num'), left: col('left'), top: col('top'), width: col('width'), height: col('height'), conf: col('conf'), text: col('text') };
  if (Object.values(c).some((i) => i < 0)) throw new Error('Not Tesseract TSV output: missing columns');
  const lines = new Map<string, OcrWord[]>();
  for (const row of rows) {
    if (!row) continue;
    const f = row.split('\t');
    if (f[c.level] !== '5') continue;
    const text = (f.slice(c.text).join('\t') ?? '').trim();
    if (!text) continue;
    const key = `${f[c.block]}:${f[c.par]}:${f[c.line]}`;
    const word: OcrWord = { text, x: Number(f[c.left]), y: Number(f[c.top]), w: Number(f[c.width]), h: Number(f[c.height]), confidence: clamp01(Number(f[c.conf]) / 100) };
    const list = lines.get(key);
    if (list) list.push(word);
    else lines.set(key, [word]);
  }
  return pageResult(engine, [...lines.values()].map(lineOf));
}

// ---------------------------------------------------------------------------
// tesseract.js

interface TjsBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface TjsWord {
  text: string;
  confidence: number;
  bbox: TjsBox;
}
interface TjsLine {
  words: TjsWord[];
}
interface TjsPage {
  blocks?: { paragraphs: { lines: TjsLine[] }[] }[] | null;
  lines?: TjsLine[];
  words?: TjsWord[];
  tsv?: string | null;
}

/** The part of a tesseract.js Worker that LibrePub uses. */
export interface TesseractJsWorker {
  recognize(image: unknown, options?: Record<string, unknown>, output?: Record<string, boolean>): Promise<{ data: TjsPage }>;
}

const tjsWord = (w: TjsWord): OcrWord => ({ text: w.text.trim(), x: w.bbox.x0, y: w.bbox.y0, w: w.bbox.x1 - w.bbox.x0, h: w.bbox.y1 - w.bbox.y0, confidence: clamp01(w.confidence / 100) });

/** Convert a tesseract.js result (`blocks` output of v5/v6, `lines`/`words` of v4, or `tsv`). */
export function parseTesseractJs(data: TjsPage, engine = 'tesseract.js'): OcrPageResult {
  const fromLines = (ls: TjsLine[]) => ls.map((l) => l.words.map(tjsWord).filter((w) => w.text)).filter((ws) => ws.length).map(lineOf);
  if (data.blocks?.length) return pageResult(engine, fromLines(data.blocks.flatMap((b) => b.paragraphs.flatMap((p) => p.lines))));
  if (data.lines?.length) return pageResult(engine, fromLines(data.lines));
  if (data.words?.length) return pageResult(engine, groupWordsIntoLines(data.words.map(tjsWord).filter((w) => w.text)));
  if (data.tsv) return parseTesseractTsv(data.tsv, engine);
  return pageResult(engine, []);
}

export interface TesseractJsOptions {
  /** How the PNG bytes are handed to the worker (default: Buffer in Node, Blob in browsers). */
  toImage?: (png: Uint8Array) => unknown;
}

/**
 * OCR with a tesseract.js worker the caller created, e.g.
 * `createWorker(tesseractLanguages('tr'), 1, { workerPath, corePath, langPath })`
 * with self-hosted files. The worker's languages are fixed when it is created.
 */
export function tesseractJsOcr(worker: TesseractJsWorker, opts: TesseractJsOptions = {}): OcrFunction {
  const toImage =
    opts.toImage ??
    ((png: Uint8Array) => {
      const B = (globalThis as { Buffer?: { from(b: Uint8Array): unknown } }).Buffer;
      return B ? B.from(png) : new Blob([png as BlobPart], { type: 'image/png' });
    });
  return async (image: RasterImage, ctx) => {
    if (ctx.signal?.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    const t0 = Date.now();
    const png = encodePng(image.data, image.width, image.height, 4, 1);
    const { data } = await worker.recognize(toImage(png), {}, { text: true, blocks: true, tsv: true });
    return { ...parseTesseractJs(data), ms: Date.now() - t0 };
  };
}

// ---------------------------------------------------------------------------
// EasyOCR and PaddleOCR

type Point = [number, number];
const isPoint = (p: unknown): p is Point => Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number';

function boxFromPoints(points: Point[]): { x: number; y: number; w: number; h: number } {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function boxFrom(value: unknown): { x: number; y: number; w: number; h: number } | null {
  if (Array.isArray(value) && value.length && value.every(isPoint)) return boxFromPoints(value as Point[]);
  // [x1, y1, x2, y2]
  if (Array.isArray(value) && value.length === 4 && value.every((n) => typeof n === 'number')) {
    const [x1, y1, x2, y2] = value as number[];
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  }
  return null;
}

/**
 * EasyOCR `reader.readtext()` output as JSON: `[[box, text, confidence], …]`
 * with box = four [x, y] points, or objects `{ box | bbox, text, confidence | conf }`,
 * optionally wrapped as `{ results: […] }`.
 */
export function parseEasyOcr(json: unknown, engine = 'easyocr'): OcrPageResult {
  const list = Array.isArray(json) ? json : Array.isArray((json as { results?: unknown })?.results) ? (json as { results: unknown[] }).results : null;
  if (!list) throw new Error('Not EasyOCR output');
  const words: OcrWord[] = [];
  for (const item of list) {
    let box: unknown;
    let text: unknown;
    let conf: unknown;
    if (Array.isArray(item)) [box, text, conf] = item;
    else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>;
      box = o.box ?? o.bbox;
      text = o.text;
      conf = o.confidence ?? o.conf;
    }
    const b = boxFrom(box);
    if (!b || typeof text !== 'string' || !text.trim()) continue;
    words.push({ text: text.trim(), ...b, confidence: clamp01(Number(conf)) });
  }
  return pageResult(engine, groupWordsIntoLines(words));
}

/**
 * PaddleOCR output as JSON. Accepts the 2.x shape (`[[box, [text, score]], …]`,
 * optionally one array per page — the first page is used) and the 3.x result
 * objects (`{ rec_texts, rec_scores, rec_polys | rec_boxes }`, optionally under `res`).
 */
export function parsePaddleOcr(json: unknown, engine = 'paddleocr'): OcrPageResult {
  const words: OcrWord[] = [];
  const obj = json && typeof json === 'object' && !Array.isArray(json) ? ((json as { res?: unknown }).res ?? json) : null;
  if (obj && typeof obj === 'object' && Array.isArray((obj as { rec_texts?: unknown }).rec_texts)) {
    const o = obj as { rec_texts: unknown[]; rec_scores?: unknown[]; rec_polys?: unknown[]; rec_boxes?: unknown[]; dt_polys?: unknown[] };
    const boxes = o.rec_polys ?? o.rec_boxes ?? o.dt_polys ?? [];
    o.rec_texts.forEach((text, i) => {
      const b = boxFrom(boxes[i]);
      if (!b || typeof text !== 'string' || !text.trim()) return;
      words.push({ text: text.trim(), ...b, confidence: clamp01(Number(o.rec_scores?.[i])) });
    });
    return pageResult(engine, groupWordsIntoLines(words));
  }
  if (!Array.isArray(json)) throw new Error('Not PaddleOCR output');
  // One page ([[box, [text, score]], …]) or a list of pages.
  const isEntry = (e: unknown) => Array.isArray(e) && e.length === 2 && boxFrom(e[0]) !== null && Array.isArray(e[1]);
  const page: unknown[] = json.length && !isEntry(json[0]) && Array.isArray(json[0]) ? (json[0] as unknown[]) : json;
  for (const e of page ?? []) {
    if (!isEntry(e)) continue;
    const [box, [text, score]] = e as [unknown, [unknown, unknown]];
    const b = boxFrom(box);
    if (!b || typeof text !== 'string' || !text.trim()) continue;
    words.push({ text: text.trim(), ...b, confidence: clamp01(Number(score)) });
  }
  return pageResult(engine, groupWordsIntoLines(words));
}

export interface HttpOcrOptions {
  /** Sidecar endpoint, e.g. http://127.0.0.1:8868/ocr (operator configuration, never user input). */
  url: string;
  engine: 'easyocr' | 'paddleocr';
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Language code for the engine; default: the book language's primary subtag. */
  language?: (bcp47: string) => string;
}

/**
 * OCR through a local EasyOCR/PaddleOCR sidecar: POST image/png to
 * `<url>?lang=<code>`, JSON answer in the engine's native shape.
 */
export function httpOcr(opts: HttpOcrOptions): OcrFunction {
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  return async (image, ctx) => {
    const t0 = Date.now();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 120_000);
    const onAbort = () => ctl.abort();
    ctx.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const lang = opts.language ? opts.language(ctx.language) : ctx.language.split('-')[0].toLowerCase();
      const url = new URL(opts.url);
      url.searchParams.set('lang', lang);
      const png = encodePng(image.data, image.width, image.height, 4, 1);
      const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'image/png' }, body: png as BodyInit, signal: ctl.signal, redirect: 'error' });
      if (!res.ok) throw new Error(`${opts.engine} sidecar answered HTTP ${res.status}`);
      const json = await res.json();
      const r = opts.engine === 'easyocr' ? parseEasyOcr(json) : parsePaddleOcr(json);
      return { ...r, ms: Date.now() - t0 };
    } finally {
      clearTimeout(timer);
      ctx.signal?.removeEventListener('abort', onAbort);
    }
  };
}

// ---------------------------------------------------------------------------
// Comparing engines

export interface OcrMetrics {
  engine: string;
  confidence: number;
  words: number;
  lowConfidenceWords: number;
  ms?: number;
  /** Against a reference transcription, when one is given. */
  cer?: number;
  wer?: number;
}

/** Metrics for one result; CER/WER need a reference text. */
export function ocrMetrics(r: OcrPageResult, reference?: string, lowConfidence = 0.7): OcrMetrics {
  const words = r.lines.flatMap((l) => l.words);
  const m: OcrMetrics = { engine: r.engine, confidence: r.confidence, words: words.length, lowConfidenceWords: words.filter((w) => w.confidence < lowConfidence).length, ms: r.ms };
  if (reference !== undefined) Object.assign(m, errorRates(reference, ocrText(r)));
  return m;
}

/** Rank engines on the same page: by CER when a reference exists, otherwise by mean confidence. */
export function compareOcr(results: OcrPageResult[], reference?: string): OcrMetrics[] {
  const ms = results.map((r) => ocrMetrics(r, reference));
  return ms.sort((a, b) => (reference !== undefined ? (a.cer ?? 1) - (b.cer ?? 1) : b.confidence - a.confidence));
}
