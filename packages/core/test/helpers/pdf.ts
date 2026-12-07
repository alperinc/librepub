/**
 * Builds real PDF fixtures with pdf-lib: Turkish body text in Liberation Sans
 * (OFL, shipped with pdfjs-dist), running headers, page numbers, a
 * hyphenated line end, a footnote, an image, two-column pages and a
 * scanned (image-only) page.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PDFDocument, PDFFont, PDFPage, PDFName, PDFNumber, PDFString, PDFArray, PDFDict, PDFRef, StandardFonts, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { encodePng } from '../../src/image/png.js';

const require = createRequire(import.meta.url);
export const PDFJS_DIR = dirname(require.resolve('pdfjs-dist/package.json'));
export const STANDARD_FONTS = join(PDFJS_DIR, 'standard_fonts') + '/';
const FONT = readFileSync(join(PDFJS_DIR, 'standard_fonts', 'LiberationSans-Regular.ttf'));
const FONT_BOLD = readFileSync(join(PDFJS_DIR, 'standard_fonts', 'LiberationSans-Bold.ttf'));

function wrap(text: string, font: PDFFont, size: number, width: number, firstIndent: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    const avail = lines.length === 0 ? width - firstIndent : width;
    if (font.widthOfTextAtSize(cand, size) > avail && cur) {
      lines.push(cur);
      cur = w;
    } else cur = cand;
  }
  if (cur) lines.push(cur);
  return lines;
}

interface Ctx {
  page: PDFPage;
  y: number;
  x: number;
  width: number;
}

function para(ctx: Ctx, text: string, font: PDFFont, size = 11, indent = 18): void {
  const lines = wrap(text, font, size, ctx.width, indent);
  lines.forEach((l, i) => {
    ctx.page.drawText(l, { x: ctx.x + (i === 0 ? indent : 0), y: ctx.y, size, font });
    ctx.y -= size * 1.35;
  });
}

export const P1 =
  'Sabah erkenden kalkan Ayşe, pencereden dışarı baktığında şehrin üzerine çökmüş sisi gördü. Çay demlenirken eski defterini açtı ve dün akşam yazdığı satırları yeniden okudu. Her cümle ona başka bir şey hatırlatıyordu.';
export const P2 = 'İstanbul’un ışıkları bir bir sönerken, öğretmenlik yıllarından kalma alışkanlıkla günün planını çıkardı. Önce mektupları cevaplayacak, sonra kütüphaneye gidecekti.';
export const P3 = 'Kütüphanenin serin salonunda, raflar arasında dolaşırken aradığı kitabı buldu. Sayfaları sararmıştı ama notlar hâlâ okunabiliyordu.';

/** Three-page Turkish book with header/footer, headings, a hyphenated word, a footnote and an image. */
export async function sampleBookPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(FONT, { subset: true });
  const bold = await doc.embedFont(FONT_BOLD, { subset: true });
  doc.setTitle('Sisli Sabahlar');
  doc.setAuthor('Deniz Yılmaz');
  doc.setLanguage('tr-TR');
  doc.setSubject('Bir deneme kitabı');
  const png = await doc.embedPng(
    encodePng(
      (() => {
        const px = new Uint8Array(80 * 60 * 3);
        for (let i = 0; i < 80 * 60; i++) {
          px[i * 3] = (i * 7) & 255;
          px[i * 3 + 1] = (i * 3) & 255;
          px[i * 3 + 2] = 120;
        }
        return px;
      })(),
      80,
      60,
      3,
    ),
  );
  const W = 420;
  const H = 620;
  const chapters = [
    { title: 'Birinci Bölüm', paras: [P1, P2] },
    { title: 'İkinci Bölüm', paras: [P3, P1] },
    { title: 'Üçüncü Bölüm', paras: [P2, P3] },
  ];
  chapters.forEach((ch, idx) => {
    const page = doc.addPage([W, H]);
    // Running header and page number.
    page.drawText('Sisli Sabahlar', { x: 160, y: H - 30, size: 8, font });
    page.drawText(String(idx + 1), { x: W / 2 - 3, y: 24, size: 8, font });
    const ctx: Ctx = { page, x: 50, y: H - 90, width: W - 100 };
    page.drawText(ch.title, { x: 50, y: ctx.y, size: 18, font: bold });
    ctx.y -= 36;
    ch.paras.forEach((p) => {
      para(ctx, p, font);
      ctx.y -= 4;
    });
    if (idx === 0) {
      // A paragraph with a hand-placed hyphenated line end and a footnote marker.
      page.drawText('Bu satırın sonunda bölünen bir ke-', { x: 50 + 18, y: ctx.y, size: 11, font });
      ctx.y -= 11 * 1.35;
      page.drawText('lime var ve cümle burada biter', { x: 50, y: ctx.y, size: 11, font });
      const w = font.widthOfTextAtSize('lime var ve cümle burada biter', 11);
      page.drawText('1', { x: 50 + w + 0.5, y: ctx.y + 4, size: 7, font });
      page.drawText('.', { x: 50 + w + 5, y: ctx.y, size: 11, font });
      ctx.y -= 30;
      page.drawImage(png, { x: 130, y: ctx.y - 120, width: 160, height: 120 });
      // Footnote at the bottom.
      page.drawLine({ start: { x: 50, y: 92 }, end: { x: 150, y: 92 }, thickness: 0.5, color: rgb(0, 0, 0) });
      page.drawText('1 Dipnot: bu kelime iki satıra bölünmüştür.', { x: 50, y: 80, size: 8, font });
    }
  });
  return doc.save();
}

/** One page with two text columns. */
export async function twoColumnPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const page = doc.addPage([600, 800]);
  page.drawText('Two Column Article', { x: 150, y: 740, size: 22, font });
  const left: Ctx = { page, x: 50, y: 690, width: 230 };
  const right: Ctx = { page, x: 320, y: 690, width: 230 };
  const L = 'Left column text begins the article and continues for several lines so that the column is clearly visible on the page. ';
  const R = 'Right column text comes second in reading order and also runs for several lines on the right half of the page. ';
  for (let i = 0; i < 3; i++) {
    para(left, `LEFT${i + 1} ${L}${L}`, font, 11, 12);
    left.y -= 6;
    para(right, `RIGHT${i + 1} ${R}${R}`, font, 11, 12);
    right.y -= 6;
  }
  return doc.save();
}

/** A text page followed by an image-only ("scanned") page. */
export async function scannedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([400, 600]);
  p1.drawText('A normal page with enough text to count as digital content.', { x: 30, y: 500, size: 10, font });
  const w = 200;
  const h = 300;
  const px = new Uint8Array(w * h).fill(255);
  // Dark bars imitating lines of print.
  for (let line = 0; line < 12; line++) for (let y = 30 + line * 20; y < 38 + line * 20; y++) for (let x = 20; x < 180; x++) px[y * w + x] = 20;
  const img = await doc.embedPng(encodePng(px, w, h, 1));
  const p2 = doc.addPage([400, 600]);
  p2.drawImage(img, { x: 0, y: 0, width: 400, height: 600 });
  return doc.save();
}

/** A PDF with a two-entry outline (bookmarks) pointing at pages 1 and 2. */
export async function outlinePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = [doc.addPage([400, 600]), doc.addPage([400, 600])];
  pages[0].drawText('Preface text that sits on the first page of the document.', { x: 40, y: 500, size: 11, font });
  pages[1].drawText('Main text that sits on the second page of the document.', { x: 40, y: 500, size: 11, font });
  const ctx = doc.context;
  const outlinesRef = ctx.nextRef();
  const itemRefs = [ctx.nextRef(), ctx.nextRef()];
  const titles = ['Preface', 'Main Part'];
  itemRefs.forEach((ref, i) => {
    const d = ctx.obj({}) as PDFDict;
    d.set(PDFName.of('Title'), PDFString.of(titles[i]));
    d.set(PDFName.of('Parent'), outlinesRef);
    const dest = ctx.obj([pages[i].ref, PDFName.of('XYZ'), PDFNumber.of(0), PDFNumber.of(600), PDFNumber.of(0)]) as PDFArray;
    d.set(PDFName.of('Dest'), dest);
    if (i > 0) d.set(PDFName.of('Prev'), itemRefs[i - 1]);
    if (i < itemRefs.length - 1) d.set(PDFName.of('Next'), itemRefs[i + 1]);
    ctx.assign(ref, d);
  });
  const outlines = ctx.obj({}) as PDFDict;
  outlines.set(PDFName.of('Type'), PDFName.of('Outlines'));
  outlines.set(PDFName.of('First'), itemRefs[0] as PDFRef);
  outlines.set(PDFName.of('Last'), itemRefs[1] as PDFRef);
  outlines.set(PDFName.of('Count'), PDFNumber.of(2));
  ctx.assign(outlinesRef, outlines);
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
  return doc.save();
}
