import { expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { convertBook } from '../src/convert/convert.js';
import { pdfToIr } from '../src/pdf/pdf.js';
import { blockText } from '../src/doc/model.js';
import { STANDARD_FONTS, sampleBookPdf } from './helpers/pdf.js';

async function novelPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const italic = await doc.embedFont(StandardFonts.TimesRomanItalic);
  for (const n of [1, 2, 3]) {
    const p = doc.addPage([420, 600]);
    const line = (text: string, y: number, x = 40, face = font) =>
      p.drawText(text, { x, y, size: 11, font: face });
    line('BÖLÜM ' + n, 560);
    line('Sabah erkenden yola koyuldular ve kentin dar sokaklarinda uzun süre', 514);
    line('sessizce yürüdüler. Sokaklarda onlardan önce uyanan kimse yoktu.', 500);
    line('— Nereye gidiyoruz?', 486);
    line('— Eve.', 472);
    line('Bir ses duydum', 430, 70, italic);
    line('Denizden geldi', 416, 70, italic);
    if (n !== 2) line('Sonra kayboldu', 402, 70, italic);
    line('Gün yeniden baslarken gökyüzünde tek bir bulut bile kalmamisti.', 364);
    line(String(n), 20);
  }
  return doc.save();
}

const pdf = { novel: true, standardFontDataUrl: STANDARD_FONTS };
it('keeps numbered headings in the margin, dialogue, verse and quotations distinct', async () => {
  const input = await novelPdf();
  const { book } = await pdfToIr(input, pdf);
  expect(book.chapters.map(ch => ch.title)).toEqual(['BÖLÜM 1', 'BÖLÜM 2', 'BÖLÜM 3']);
  const blocks = book.chapters[0].blocks;
  expect(blocks.map(b => b.t)).toEqual(['h', 'p', 'p', 'p', 'div', 'p']);
  expect(blocks.slice(2, 4).map(blockText)).toEqual(['— Nereye gidiyoruz?', '— Eve.']);
  expect(blocks[4]).toMatchObject({ role: 'poem' });
  expect(JSON.stringify(blocks[4]).match(/"t":"br"/g)).toHaveLength(2);
  expect(book.chapters[1].blocks[4].t).toBe('quote');
  expect((await pdfToIr(input, { ...pdf, novel: false })).report.headings).toBe(0);
});
it.each(['epub', 'kepub'] as const)('produces valid %s with novel mode', async to => {
  const result = await convertBook(await novelPdf(), to, { pdf, fileName: 'novel.pdf' });
  expect(result.pdfReport?.headings).toBe(3);
  expect(result.validation?.findings.filter(f => ['critical', 'error'].includes(f.severity))).toEqual([]);
});
it('keeps Turkish word joins and linked notes', async () => {
  const { report } = await pdfToIr(await sampleBookPdf(), pdf);
  expect(report.footnotes).toBeGreaterThan(0);
  expect(report.dehyphenated).toBeGreaterThan(0);
});
