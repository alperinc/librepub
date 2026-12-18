import { PDFDocument } from 'pdf-lib';
import { it, expect } from 'vitest';
import { scannedPdf, STANDARD_FONTS } from './helpers/pdf.js';
import { pdfToIr } from '../src/pdf/pdf.js';
import { buildEpub } from '../src/epub/build.js';
import { validateEpubBytes } from '../src/validate/validate.js';

it('preserves one spine item per scanned page without repeating the cover', async () => {
  const source = await PDFDocument.load(await scannedPdf());
  const doc = await PDFDocument.create();
  for (const p of await doc.copyPages(source, [1, 1])) doc.addPage(p);
  const { book } = await pdfToIr(await doc.save(), { standardFontDataUrl: STANDARD_FONTS });
  const epub = buildEpub(book);
  const opf = epub.text('OEBPS/content.opf')!;
  expect(opf).toContain('pre-paginated');
  expect(opf).toContain('cover-image');
  expect(opf.match(/<itemref /g)).toHaveLength(2);
  expect(opf).not.toContain('000-cover');
  const pages = epub.paths().filter(p => p.startsWith('OEBPS/text/'));
  expect(pages).toHaveLength(2);
  for (const page of pages) {
    const xhtml = epub.text(page)!;
    expect(xhtml).toContain('name="viewport"');
    expect(xhtml.match(/<img /g)).toHaveLength(1);
  }
  expect(validateEpubBytes(epub.toZip()).valid).toBe(true);
});
