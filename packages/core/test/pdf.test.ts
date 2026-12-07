import { describe, expect, it } from 'vitest';
import { analyzePdf, pdfToIr, pdfToText, PdfCorruptError } from '../src/pdf/pdf.js';
import { buildEpub } from '../src/epub/build.js';
import { validateEpubBytes } from '../src/validate/validate.js';
import { blockText, inlineText, type Block } from '../src/doc/model.js';
import { outlinePdf, sampleBookPdf, scannedPdf, twoColumnPdf, STANDARD_FONTS } from './helpers/pdf.js';
import type { OcrFunction } from '../src/ocr/types.js';

const base = { standardFontDataUrl: STANDARD_FONTS };

function allText(blocks: Block[]): string {
  return blocks.map(blockText).join('\n');
}

describe('PDF analysis', () => {
  it('classifies a digital Turkish book and reads its metadata', async () => {
    const a = await analyzePdf(await sampleBookPdf(), base);
    expect(a.pages).toBe(3);
    expect(a.kind).toBe('digital');
    expect(a.metadata.title).toBe('Sisli Sabahlar');
    expect(a.metadata.author).toBe('Deniz Yılmaz');
    expect(a.language).toBe('tr');
    expect(a.encrypted).toBe(false);
    expect(a.copyAllowed).toBe(true);
    expect(a.textQuality).toBeGreaterThan(0.99);
    expect(a.headerFooterLines).toBeGreaterThanOrEqual(6); // 3 headers + 3 page numbers
    expect(a.recommendation).toBe('convert');
    expect(a.fonts.some((f) => /Liberation/.test(f))).toBe(true);
  });

  it('detects scanned pages', async () => {
    const a = await analyzePdf(await scannedPdf(), base);
    expect(a.kind).toBe('mixed');
    expect(a.pageInfo[1].kind).toBe('scanned');
    expect(a.pageInfo[1].imageCoverage).toBeGreaterThan(0.95);
    expect(a.pagesNeedingOcr).toEqual([1]);
    expect(a.recommendation).toBe('ocr-partial');
  });

  it('detects two columns', async () => {
    const a = await analyzePdf(await twoColumnPdf(), base);
    expect(a.pageInfo[0].columns).toBe(2);
    expect(a.multiColumnPages).toBe(1);
  });

  it('rejects garbage with a clear error', async () => {
    await expect(analyzePdf(new TextEncoder().encode('%PDF-1.7\nthis is not a pdf'), base)).rejects.toBeInstanceOf(PdfCorruptError);
  });
});

describe('PDF → IR', () => {
  it('rebuilds headings, paragraphs, hyphenation, footnotes and images', async () => {
    const { book, report } = await pdfToIr(await sampleBookPdf(), base);
    expect(book.meta.title).toBe('Sisli Sabahlar');
    expect(book.meta.language).toBe('tr');
    expect(book.meta.creators[0]).toEqual({ name: 'Deniz Yılmaz', role: 'aut' });
    expect(book.chapters.map((c) => c.title)).toEqual(['Birinci Bölüm', 'İkinci Bölüm', 'Üçüncü Bölüm']);
    expect(report.chapterSource).toBe('headings');
    const ch1 = book.chapters[0];
    const text = allText(ch1.blocks);
    // Running header and page numbers are gone.
    expect(text).not.toContain('Sisli Sabahlar');
    expect(book.chapters.every((c) => !c.blocks.some((b) => b.t === 'p' && /^\d+$/.test(inlineText(b.c).trim())))).toBe(true);
    // Paragraphs are joined lines, Turkish letters intact.
    const paras = ch1.blocks.flatMap((b) => (b.t === 'p' ? [inlineText(b.c)] : []));
    expect(paras[0]).toBe(
      'Sabah erkenden kalkan Ayşe, pencereden dışarı baktığında şehrin üzerine çökmüş sisi gördü. Çay demlenirken eski defterini açtı ve dün akşam yazdığı satırları yeniden okudu. Her cümle ona başka bir şey hatırlatıyordu.',
    );
    expect(paras[1]).toMatch(/^İstanbul’un ışıkları/);
    // De-hyphenation across the line end.
    expect(text).toContain('bölünen bir kelime var ve cümle burada biter');
    expect(report.dehyphenated).toBeGreaterThanOrEqual(1);
    // Footnote linked from the superscript marker.
    expect(report.footnotes).toBe(1);
    expect(ch1.notes).toHaveLength(1);
    expect(allText(ch1.notes[0].c)).toBe('Dipnot: bu kelime iki satıra bölünmüştür.');
    const hasRef = JSON.stringify(ch1.blocks).includes('"t":"noteref"');
    expect(hasRef).toBe(true);
    // Image extracted as a figure.
    expect(report.images).toBe(1);
    expect(book.resources[0].mediaType).toBe('image/png');
    expect(ch1.blocks.some((b) => b.t === 'figure')).toBe(true);
  });

  it('produces an EPUB that passes validation', async () => {
    const { book } = await pdfToIr(await sampleBookPdf(), base);
    const bytes = await buildEpub(book).toZip();
    const report = validateEpubBytes(bytes);
    const serious = report.findings.filter((f) => f.severity === 'critical' || f.severity === 'error');
    expect(serious).toEqual([]);
  });

  it('reads two columns in order', async () => {
    const txt = await pdfToText(await twoColumnPdf(), base);
    const order = ['LEFT1', 'LEFT2', 'LEFT3', 'RIGHT1', 'RIGHT2', 'RIGHT3'].map((k) => txt.indexOf(k));
    expect(order.every((v) => v >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(txt.indexOf('Two Column Article')).toBeLessThan(order[0]);
  });

  it('splits chapters from the outline', async () => {
    const { book, report } = await pdfToIr(await outlinePdf(), base);
    expect(report.chapterSource).toBe('outline');
    expect(book.chapters.map((c) => c.title)).toEqual(['Preface', 'Main Part']);
    expect(allText(book.chapters[1].blocks)).toContain('Main text');
  });

  it('keeps scanned pages as images without OCR, and runs an injected OCR engine', async () => {
    const pdf = await scannedPdf();
    const noOcr = await pdfToIr(pdf, base);
    expect(noOcr.report.imagePages).toEqual([1]);
    expect(noOcr.book.warnings.some((w) => /need OCR/.test(w))).toBe(true);
    expect(noOcr.book.resources.some((r) => r.id === 'page2' && r.mediaType === 'image/png')).toBe(true);

    // Test double for an OCR engine: returns two recognised lines in pixel coordinates.
    const seen: { w: number; h: number; lang: string }[] = [];
    const ocr: OcrFunction = async (img, ctx) => {
      seen.push({ w: img.width, h: img.height, lang: ctx.language });
      const s = img.width / 400;
      const word = (text: string, x: number, y: number) => ({ text, x: x * s, y: y * s, w: text.length * 6 * s, h: 12 * s, confidence: 0.9 });
      const line = (words: ReturnType<typeof word>[]) => ({ words, x: words[0].x, y: words[0].y, w: 300 * s, h: 12 * s, confidence: 0.9 });
      return { engine: 'stub', confidence: 0.9, lines: [line([word('Recognised', 30, 100), word('words', 100, 100)]), line([word('second', 30, 116), word('line.', 80, 116)])] };
    };
    const withOcr = await pdfToIr(pdf, { ...base, ocr, ocrDpi: 100 });
    expect(seen).toHaveLength(1);
    // The engine gets a cleaned page cropped to its content (the page is 556 px wide at 100 dpi).
    expect(seen[0].w).toBeGreaterThan(300);
    expect(seen[0].w).toBeLessThan(540);
    expect(withOcr.report.ocrPages[0]).toMatchObject({ page: 1, engine: 'stub' });
    expect(withOcr.report.ocrPages[0].preprocessing).toEqual(expect.arrayContaining(['grayscale', 'denoise', 'crop margins']));
    const raw = await pdfToIr(pdf, { ...base, ocr, ocrDpi: 100, ocrPreprocess: false });
    expect(seen[1].w).toBeGreaterThanOrEqual(555); // the whole rendered page
    expect(raw.report.ocrPages[0].preprocessing).toBeUndefined();
    const t = withOcr.book.chapters.flatMap((c) => c.blocks).map(blockText).join('\n');
    expect(t).toContain('Recognised words second line.');
  });
});
