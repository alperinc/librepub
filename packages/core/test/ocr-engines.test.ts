import { describe, expect, it } from 'vitest';
import {
  parseTesseractTsv,
  parseTesseractJs,
  parseEasyOcr,
  parsePaddleOcr,
  tesseractJsOcr,
  httpOcr,
  buildTesseractArgs,
  tesseractLanguages,
  ocrText,
  ocrMetrics,
  compareOcr,
  type TesseractJsWorker,
} from '../src/ocr/engines.js';
import { ocrToRuns } from '../src/pdf/pdf.js';
import { decodePng } from '../src/image/png.js';
import { restoreText } from '../src/restore/restore.js';
import type { RasterImage } from '../src/image/preprocess.js';

// Shape of `tesseract page.png stdout -l tur tsv` (tab separated, level 5 = word).
const TSV = [
  'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
  '1\t1\t0\t0\t0\t0\t0\t0\t1000\t800\t-1\t',
  '2\t1\t1\t0\t0\t0\t100\t100\t800\t100\t-1\t',
  '3\t1\t1\t1\t0\t0\t100\t100\t800\t100\t-1\t',
  '4\t1\t1\t1\t1\t0\t100\t100\t800\t40\t-1\t',
  '5\t1\t1\t1\t1\t1\t100\t100\t150\t40\t96.5\tŞehrin',
  '5\t1\t1\t1\t1\t2\t270\t100\t200\t40\t91.2\tışıkları',
  '5\t1\t1\t1\t1\t3\t490\t102\t160\t38\t88\tsöndü.',
  '4\t1\t1\t1\t2\t0\t100\t160\t600\t40\t-1\t',
  '5\t1\t1\t1\t2\t1\t100\t160\t120\t40\t45.25\tKa1em',
  '5\t1\t1\t1\t2\t2\t240\t160\t100\t40\t-1\t ',
  '',
].join('\n');

const box = (x: number, y: number, w: number, h: number) => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

describe('Tesseract', () => {
  it('parses TSV into lines with 0–1 confidences', () => {
    const r = parseTesseractTsv(TSV);
    expect(r.engine).toBe('tesseract');
    expect(r.lines.map((l) => l.words.map((w) => w.text))).toEqual([['Şehrin', 'ışıkları', 'söndü.'], ['Ka1em']]);
    expect(r.lines[0].words[0]).toEqual({ text: 'Şehrin', x: 100, y: 100, w: 150, h: 40, confidence: 0.965 });
    expect(r.lines[0]).toMatchObject({ x: 100, y: 100, w: 550, h: 40 });
    expect(r.confidence).toBeCloseTo((0.965 + 0.912 + 0.88 + 0.4525) / 4, 4);
    expect(ocrText(r)).toBe('Şehrin ışıkları söndü.\nKa1em');
    expect(() => parseTesseractTsv('a\tb\n1\t2')).toThrow(/Tesseract/);
  });

  it('feeds the PDF importer and the restoration rules', () => {
    const r = parseTesseractTsv(TSV);
    const runs = ocrToRuns(r, 300 / 72);
    expect(runs.map((x) => x.str)).toEqual(['Şehrin', 'ışıkları', 'söndü.', 'Ka1em']);
    expect(runs[3].confidence).toBeCloseTo(0.4525);
    const fixed = restoreText(ocrText(r).replace('\n', '\n\n'), { language: 'tr' });
    expect(fixed.changes.find((c) => c.rule === 'ocr-digit-in-word')).toMatchObject({ before: 'Ka1em', after: 'Kalem', applied: false });
  });

  it('does not turn a line with accented capitals into a heading, but keeps real headings', () => {
    const word = (text: string, x: number) => ({ text, x, y: 0, w: 50, h: 40, confidence: 0.95 });
    const line = (y: number, h: number, texts: string[]) => ({ x: 0, y, w: 600, h, confidence: 0.95, words: texts.map((t, i) => ({ ...word(t, i * 60), y, h })) });
    const r = { engine: 'tesseract', confidence: 0.95, width: 1000, height: 2000, lines: [
      line(100, 80, ['Bölüm', 'Bir']), // a real heading: twice the body size
      line(300, 40, ['sabah', 'erken', 'kalktı', 've']),
      line(360, 46, ['Öğretmen', 'ödev', 'çarşamba', 'günü']), // taller box: accents above capitals
      line(420, 40, ['dedi', 'ki', 'yarın', 'gel']),
    ] };
    const runs = ocrToRuns(r as never, 1);
    const size = (t: string) => runs.find((x) => x.str === t)!.size;
    expect(size('Öğretmen')).toBe(size('sabah'));
    expect(size('Bölüm')).toBeGreaterThan(size('sabah') * 1.5);
  });

  it('builds safe CLI arguments and maps languages', () => {
    expect(buildTesseractArgs('/tmp/job/p1.png', 'tur+eng')).toEqual(['/tmp/job/p1.png', 'stdout', '-l', 'tur+eng', '--psm', '3', '--oem', '1', 'tsv']);
    expect(buildTesseractArgs('p.png', 'chi_sim', { psm: 6, dpi: 300 })).toEqual(['p.png', 'stdout', '-l', 'chi_sim', '--psm', '6', '--oem', '1', '--dpi', '300', 'tsv']);
    for (const bad of ['tur; rm -rf /', '--psm', 'TUR', '', 'tur+', '../eng']) expect(() => buildTesseractArgs('p.png', bad), bad).toThrow();
    expect(() => buildTesseractArgs('-v', 'tur')).toThrow();
    expect(() => buildTesseractArgs('p.png', 'tur', { psm: 99 })).toThrow();
    expect(() => buildTesseractArgs('p.png', 'tur', { dpi: 10 })).toThrow();
    expect(tesseractLanguages('tr')).toBe('tur+eng');
    expect(tesseractLanguages('tr-TR', false)).toBe('tur');
    expect(tesseractLanguages('ar')).toBe('ara');
    expect(tesseractLanguages('xx')).toBe('eng');
  });

  it('wraps a tesseract.js worker', async () => {
    let received: unknown;
    let output: Record<string, boolean> | undefined;
    const worker: TesseractJsWorker = {
      recognize: async (image, _opts, out) => {
        received = image;
        output = out;
        return {
          data: {
            blocks: [
              {
                paragraphs: [
                  {
                    lines: [
                      {
                        words: [
                          { text: 'Kayıp', confidence: 93, bbox: { x0: 10, y0: 20, x1: 90, y1: 50 } },
                          { text: 'Şehir', confidence: 71.5, bbox: { x0: 100, y0: 21, x1: 180, y1: 50 } },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        };
      },
    };
    const image: RasterImage = { width: 40, height: 30, data: new Uint8Array(40 * 30 * 4).fill(255) };
    const r = await tesseractJsOcr(worker)(image, { page: 1, language: 'tr' });
    const png = decodePng(received as Uint8Array)!;
    expect([png.width, png.height]).toEqual([40, 30]);
    expect(output).toMatchObject({ blocks: true });
    expect(r.engine).toBe('tesseract.js');
    expect(r.lines[0].words.map((w) => [w.text, w.confidence])).toEqual([
      ['Kayıp', 0.93],
      ['Şehir', 0.715],
    ]);
    expect(r.lines[0].words[0]).toMatchObject({ x: 10, y: 20, w: 80, h: 30 });
    expect(typeof r.ms).toBe('number');
    // Older output shapes.
    expect(parseTesseractJs({ words: [{ text: 'Bir', confidence: 50, bbox: { x0: 0, y0: 0, x1: 10, y1: 10 } }] }).lines[0].words[0].text).toBe('Bir');
    expect(parseTesseractJs({ blocks: null, tsv: TSV }).lines).toHaveLength(2);
  });
});

describe('EasyOCR and PaddleOCR', () => {
  it('parses EasyOCR readtext output in list and object form', () => {
    const r = parseEasyOcr([
      [box(10, 10, 100, 30), 'Merhaba', 0.98],
      [box(120, 12, 100, 30), 'dünya', 0.91],
      [box(10, 60, 190, 30), 'ikinci satır', 0.75],
    ]);
    expect(ocrText(r)).toBe('Merhaba dünya\nikinci satır');
    expect(r.lines[0].confidence).toBeCloseTo(0.945);
    const o = parseEasyOcr({ results: [{ bbox: [5, 5, 50, 20], text: 'Tek', confidence: 0.5 }] });
    expect(o.lines[0].words[0]).toMatchObject({ text: 'Tek', x: 5, y: 5, w: 45, h: 15, confidence: 0.5 });
    expect(() => parseEasyOcr({ nope: true })).toThrow();
  });

  it('parses PaddleOCR 2.x and 3.x results', () => {
    const v2 = [
      [
        [box(10, 10, 100, 30), ['Merhaba', 0.98]],
        [box(120, 12, 100, 30), ['dünya', 0.91]],
      ],
    ];
    expect(ocrText(parsePaddleOcr(v2))).toBe('Merhaba dünya');
    expect(ocrText(parsePaddleOcr(v2[0]))).toBe('Merhaba dünya');
    const v3 = { res: { rec_texts: ['Merhaba', 'dünya', ''], rec_scores: [0.98, 0.91, 0.1], rec_polys: [box(10, 10, 100, 30), box(120, 12, 100, 30), box(0, 0, 1, 1)] } };
    const r3 = parsePaddleOcr(v3);
    expect(ocrText(r3)).toBe('Merhaba dünya');
    expect(r3.confidence).toBeCloseTo(0.945);
    const boxes = parsePaddleOcr({ rec_texts: ['Bir'], rec_scores: [0.9], rec_boxes: [[1, 2, 31, 22]] });
    expect(boxes.lines[0].words[0]).toMatchObject({ x: 1, y: 2, w: 30, h: 20 });
  });

  it('calls a sidecar over HTTP with a PNG and the language', async () => {
    let seen: { url: string; type: string; body: Uint8Array } | null = null;
    const fetchStub = (async (url: string | URL, init?: RequestInit) => {
      seen = { url: String(url), type: (init?.headers as Record<string, string>)['content-type'], body: init?.body as Uint8Array };
      return new Response(JSON.stringify({ res: { rec_texts: ['Kayıp'], rec_scores: [0.88], rec_boxes: [[0, 0, 20, 10]] } }), { status: 200 });
    }) as typeof fetch;
    const ocr = httpOcr({ url: 'http://127.0.0.1:8868/ocr', engine: 'paddleocr', fetch: fetchStub });
    const r = await ocr({ width: 8, height: 8, data: new Uint8Array(256).fill(200) }, { page: 1, language: 'tr-TR' });
    expect(seen!.url).toBe('http://127.0.0.1:8868/ocr?lang=tr');
    expect(seen!.type).toBe('image/png');
    expect(decodePng(seen!.body)!.width).toBe(8);
    expect(r).toMatchObject({ engine: 'paddleocr', confidence: 0.88 });
  });
});

describe('engine comparison', () => {
  it('ranks engines by error rate against a reference, else by confidence', () => {
    const reference = 'Şehrin ışıkları söndü.';
    const good = parseEasyOcr([[box(0, 0, 50, 10), 'Şehrin ışıkları söndü.', 0.8]], 'tesseract');
    const bad = parseEasyOcr([[box(0, 0, 50, 10), 'Sehrin isiklari sondu.', 0.95]], 'easyocr');
    const ranked = compareOcr([bad, good], reference);
    expect(ranked.map((m) => m.engine)).toEqual(['tesseract', 'easyocr']);
    expect(ranked[0]).toMatchObject({ cer: 0, wer: 0 });
    expect(ranked[1].cer).toBeCloseTo(7 / 22, 5);
    expect(ranked[1].wer).toBe(1);
    expect(compareOcr([good, bad]).map((m) => m.engine)).toEqual(['easyocr', 'tesseract']);
    expect(ocrMetrics(parseTesseractTsv(TSV)).lowConfidenceWords).toBe(1);
  });
});
