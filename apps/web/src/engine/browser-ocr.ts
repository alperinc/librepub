import type { OcrFunction, OcrLine } from '@librepub/core';

type Box = { x0: number; y0: number; x1: number; y1: number };
type Word = { text: string; confidence: number; bbox: Box };
type Line = { bbox: Box; confidence: number; words: Word[] };
type Result = { confidence: number; blocks?: { paragraphs: { lines: Line[] }[] }[] };
const bounds = ({ x0, y0, x1, y1 }: Box) => ({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
const score = (n: number) => Math.max(0, Math.min(1, (n || 0) / 100));

// Tesseract.js 6.0.1 worker protocol. One nested worker per conversion,
// initialized only when the first scan is encountered. No remote URLs.
export function browserOcr(language: string | undefined, onPage: (n: number) => void) {
  const langs = language === 'tr' ? 'tur' : language === 'en' ? 'eng' : 'tur+eng';
  const root = self.location.origin + '/ocr';
  let worker: Worker | undefined;
  let seq = 0;
  function request<T>(action: string, payload: unknown): Promise<T> {
    const w = worker!;
    const jobId = String(++seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('OCR timeout')), 180000);
      w.onerror = (e) => {
        clearTimeout(timer);
        reject(new Error(e.message || 'OCR worker unavailable'));
      };
      w.onmessage = ({ data: m }) => {
        if (m.jobId !== jobId || m.status === 'progress') return;
        clearTimeout(timer);
        if (m.status === 'resolve') resolve(m.data);
        else reject(new Error(String(m.data)));
      };
      w.postMessage({ action, payload, jobId, workerId: 'librepub' });
    });
  }
  const run: OcrFunction = async (img, ctx) => {
    onPage(ctx.page + 1);
    const start = performance.now();
    if (!worker) {
      worker = new Worker(root + '/worker.min.js');
      await request('load', { options: { lstmOnly: true, corePath: root } });
      await request('loadLanguage', {
        langs,
        options: { langPath: root, gzip: true, lstmOnly: true, cacheMethod: 'none' },
      });
      await request('initialize', { langs, oem: 1, config: {} });
    }
    const canvas = new OffscreenCanvas(img.width, img.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('OCR canvas unavailable');
    context.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    const image = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
    canvas.width = canvas.height = 0;
    const result = await request<Result>('recognize', { image, options: {}, output: { blocks: true, text: true } });
    const lines: OcrLine[] = [];
    for (const block of result.blocks ?? [])
      for (const p of block.paragraphs)
        for (const line of p.lines) {
          const words = line.words
            .filter((w) => w.text.trim())
            .map((w) => ({ text: w.text.trim(), confidence: score(w.confidence), ...bounds(w.bbox) }));
          if (words.length) lines.push({ ...bounds(line.bbox), words, confidence: score(line.confidence) });
        }
    return {
      lines,
      confidence: score(result.confidence),
      engine: 'Tesseract.js',
      ms: Math.round(performance.now() - start),
    };
  };
  const recognize: OcrFunction = async (img, ctx) => {
    try {
      return await run(img, ctx);
    } catch (err) {
      throw Object.assign(new Error(String(err)), { code: 'OCR_UNAVAILABLE' });
    }
  };
  return { recognize, close: () => worker?.terminate() };
}
