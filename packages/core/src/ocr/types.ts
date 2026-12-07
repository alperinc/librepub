/**
 * Engine-neutral OCR contract. Engines (tesseract.js in the browser, the
 * Tesseract CLI, EasyOCR/PaddleOCR over HTTP on the server) adapt to this.
 */
import type { RasterImage } from '../image/preprocess.js';

export interface OcrBox {
  /** Pixels, top-left origin. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OcrWord extends OcrBox {
  text: string;
  /** 0–1 */
  confidence: number;
}

export interface OcrLine extends OcrBox {
  words: OcrWord[];
  confidence: number;
}

export interface OcrPageResult {
  engine: string;
  /** Mean word confidence 0–1. */
  confidence: number;
  lines: OcrLine[];
  /** Processing time in ms. */
  ms?: number;
}

export interface OcrContext {
  page: number;
  /** BCP 47 language of the book, e.g. "tr". */
  language: string;
  signal?: AbortSignal;
}

export type OcrFunction = (image: RasterImage, ctx: OcrContext) => Promise<OcrPageResult>;

/** Group loose words into lines by vertical overlap (for engines that only return words). */
export function groupWordsIntoLines(words: OcrWord[]): OcrLine[] {
  const sorted = [...words].filter((w) => w.text.trim()).sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x);
  const lines: OcrWord[][] = [];
  for (const w of sorted) {
    const cy = w.y + w.h / 2;
    const line = lines.find((l) => {
      const ly = l.reduce((s, x) => s + x.y + x.h / 2, 0) / l.length;
      const lh = l.reduce((s, x) => s + x.h, 0) / l.length;
      return Math.abs(ly - cy) < Math.max(lh, w.h) * 0.5;
    });
    if (line) line.push(w);
    else lines.push([w]);
  }
  return lines.map((ws) => {
    ws.sort((a, b) => a.x - b.x);
    const x = Math.min(...ws.map((w) => w.x));
    const y = Math.min(...ws.map((w) => w.y));
    return {
      words: ws,
      x,
      y,
      w: Math.max(...ws.map((w) => w.x + w.w)) - x,
      h: Math.max(...ws.map((w) => w.y + w.h)) - y,
      confidence: ws.reduce((s, w) => s + w.confidence, 0) / ws.length,
    };
  });
}
