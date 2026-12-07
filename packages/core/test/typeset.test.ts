import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { typesetPdf, turkishHyphenPoints } from '../src/pdf/typeset.js';
import { openPdf, pdfToIr } from '../src/pdf/pdf.js';
import { epubToIr } from '../src/convert/from-epub.js';
import { buildEpub } from '../src/epub/build.js';
import type { BookDoc } from '../src/doc/model.js';
import { sampleBook } from './helpers/sample.js';
import { STANDARD_FONTS } from './helpers/pdf.js';

const require = createRequire(import.meta.url);
const LIT = dirname(require.resolve('@expo-google-fonts/literata/package.json'));
const font = (dir: string) => readFileSync(join(LIT, dir, `Literata_${dir}.ttf`));
const FONTS = { regular: font('400Regular'), italic: font('400Regular_Italic'), bold: font('700Bold'), boldItalic: font('700Bold_Italic') };

function bigBook(): BookDoc {
  const b = sampleBook();
  const para = 'Kütüphanenin serin salonunda, raflar arasında dolaşırken aradığı kitabı buldu; sayfaları sararmıştı ama öğretmeninin notları hâlâ okunabiliyordu. ';
  for (let i = 0; i < 3; i++)
    b.chapters.push({
      id: `x${i}`,
      title: `Ek Bölüm ${i + 1}`,
      blocks: [
        { t: 'h', level: 1, c: [{ t: 'text', v: `Ek Bölüm ${i + 1}` }] },
        ...Array.from({ length: 25 }, () => ({ t: 'p' as const, c: [{ t: 'text' as const, v: para.repeat(2) }] })),
        {
          t: 'table',
          rows: [
            { cells: [{ header: true, c: [{ t: 'text', v: 'Şehir' }] }, { header: true, c: [{ t: 'text', v: 'Nüfus' }] }] },
            { cells: [{ header: false, c: [{ t: 'text', v: 'İzmir' }] }, { header: false, c: [{ t: 'text', v: '4,4 milyon' }] }] },
          ],
        },
      ],
      notes: [],
    });
  return b;
}

async function pdfText(bytes: Uint8Array): Promise<{ pages: string[]; outline: string[]; info: Record<string, unknown>; links: number }> {
  const { pdf, close } = await openPdf(bytes, { standardFontDataUrl: STANDARD_FONTS });
  const pages: string[] = [];
  let links = 0;
  for (let i = 1; i <= pdf.numPages; i++) {
    const p = await pdf.getPage(i);
    const tc = await p.getTextContent();
    pages.push(tc.items.map((it: { str?: string; hasEOL?: boolean }) => (it.str ?? '') + (it.hasEOL ? '\n' : '')).join(' '));
    links += (await p.getAnnotations()).filter((a: { subtype: string }) => a.subtype === 'Link').length;
  }
  const outline = ((await pdf.getOutline()) ?? []).map((o: { title: string }) => o.title);
  const info = (await pdf.getMetadata()).info as Record<string, unknown>;
  await close();
  return { pages, outline, info, links };
}

describe('Turkish hyphenation', () => {
  it('splits by syllable rules', () => {
    const split = (w: string) => {
      const pts = turkishHyphenPoints(w);
      const out: string[] = [];
      let prev = 0;
      for (const p of pts) {
        out.push(w.slice(prev, p));
        prev = p;
      }
      out.push(w.slice(prev));
      return out.join('-');
    };
    expect(split('kitaplarımızdan')).toBe('ki-tap-la-rı-mız-dan');
    expect(split('öğretmenlik')).toBe('öğ-ret-men-lik');
    expect(split('saat')).toBe('sa-at');
    expect(split('İstanbul')).toBe('is-tan-bul'.replace('is', 'İs'));
    expect(turkishHyphenPoints('ev')).toEqual([]);
  });
});

describe('PDF typesetter', () => {
  it('typesets a Turkish book with TOC, outline, links, notes and metadata', async () => {
    const book = bigBook();
    const r = await typesetPdf(book, { fonts: FONTS, now: new Date('2026-01-01T00:00:00Z') });
    expect(r.pages).toBeGreaterThan(8);
    const out = await pdfText(r.bytes);
    expect(out.pages).toHaveLength(r.pages);
    const all = out.pages.join('\n');
    // Turkish text survives embedding and extraction by an independent parser (pdf.js).
    expect(all).toContain('Kayıp Şehir');
    expect(all).toContain('İçindekiler');
    expect(all).toContain('Notlar');
    expect(all).toMatch(/Şehrin\s+ışıkları\s+söndü/);
    expect(all).toContain('İzmir');
    expect(all).not.toContain('?'.repeat(3));
    // Outline (bookmarks) and metadata.
    expect(out.outline).toEqual(['Birinci Bölüm', 'İkinci Bölüm', 'Ek Bölüm 1', 'Ek Bölüm 2', 'Ek Bölüm 3']);
    expect(out.info.Title).toBe('Kayıp Şehir');
    expect(out.info.Author).toBe('Ayşe Yılmaz');
    expect(out.info.Language).toBe('tr');
    // TOC entries, the #son link and the note links are clickable.
    expect(out.links).toBeGreaterThanOrEqual(5 + 1 + 2);
    expect(r.warnings).toEqual([]);
  });

  it('round-trips through the PDF importer', async () => {
    const r = await typesetPdf(bigBook(), { fonts: FONTS, cover: false, titlePage: false, toc: false });
    const { book, report } = await pdfToIr(r.bytes, { standardFontDataUrl: STANDARD_FONTS });
    expect(report.chapterSource).toBe('outline');
    expect(book.chapters.map((c) => c.title)).toEqual(['Birinci Bölüm', 'İkinci Bölüm', 'Ek Bölüm 1', 'Ek Bölüm 2', 'Ek Bölüm 3']);
    const text = book.chapters
      .flatMap((c) => c.blocks)
      .map((b) => (b.t === 'p' ? b.c.map((i) => ('v' in i ? i.v : '')).join('') : ''))
      .join('\n');
    // Hyphenated line ends are joined again and running heads / page numbers are gone.
    expect(text).toContain('öğretmeninin notları hâlâ okunabiliyordu.');
    expect(text).not.toMatch(/^\d+$/m);
  });

  it('typesets an EPUB via the IR in other page sizes', async () => {
    const ir = epubToIr(buildEpub(sampleBook()).toZip());
    for (const size of ['A4', 'Letter', '6x9'] as const) {
      const r = await typesetPdf(ir, { fonts: { regular: FONTS.regular }, pageSize: size, toc: false });
      const { pdf, close } = await openPdf(r.bytes);
      const vp = (await pdf.getPage(1)).getViewport({ scale: 1 });
      expect(Math.round(vp.width)).toBe({ A4: 595, Letter: 612, '6x9': 432 }[size]);
      await close();
    }
  });
});
