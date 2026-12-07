import { describe, expect, it } from 'vitest';
import { detectFormat, suggestActions } from '../src/convert/detect.js';
import { decodePng, encodePng, optimizePng, readPngChunks, writePngChunks } from '../src/image/png.js';
import { binarize, contentBox, estimateSkew, medianDenoise, otsuThreshold, preprocessForOcr, rotate, type GrayImage } from '../src/image/preprocess.js';
import { buildEpub } from '../src/epub/build.js';
import { encodeUtf8 } from '../src/util/bytes.js';
import { sampleBook } from './helpers/sample.js';
import { sampleDocx } from './helpers/docx.js';
import { sampleBookPdf } from './helpers/pdf.js';
import { zlibSync } from 'fflate';

function palmDb(type: string, mobiVersion: number): Uint8Array {
  const b = new Uint8Array(400);
  const dv = new DataView(b.buffer);
  b.set(encodeUtf8('Test Book'), 0);
  b.set(encodeUtf8(type), 60);
  dv.setUint16(76, 1);
  dv.setUint32(78, 96); // record 0 offset
  b.set(encodeUtf8('MOBI'), 96 + 16);
  dv.setUint32(96 + 16 + 4, 232);
  dv.setUint32(96 + 16 + 0x14, mobiVersion);
  return b;
}

describe('format detection', () => {
  it('identifies formats by content, not extension', async () => {
    const epub = buildEpub(sampleBook()).toZip();
    expect(detectFormat(epub, 'book.epub').format).toBe('epub');
    expect(detectFormat(epub, 'book.pdf')).toMatchObject({ format: 'epub', extensionMismatch: '.pdf file contains EPUB' });
    expect(detectFormat(await sampleBookPdf()).format).toBe('pdf');
    expect(detectFormat(sampleDocx(), 'x.docx').format).toBe('docx');
    expect(detectFormat(palmDb('BOOKMOBI', 6)).format).toBe('mobi');
    expect(detectFormat(palmDb('BOOKMOBI', 8)).format).toBe('azw3');
    expect(detectFormat(palmDb('TEXtREAd', 0)).format).toBe('mobi');
    expect(detectFormat(encodeUtf8('<!DOCTYPE html><html><body><p>x</p></body></html>')).format).toBe('html');
    expect(detectFormat(encodeUtf8('# Başlık\n\nMetin **kalın** ve [bağlantı](http://a.b).\n\n## İki\n')).format).toBe('markdown');
    expect(detectFormat(encodeUtf8('Düz metin satırı.\nİkinci satır.')).format).toBe('txt');
    expect(detectFormat(encodePng(new Uint8Array(4), 1, 1)).format).toBe('image');
    expect(detectFormat(encodeUtf8('{\\rtf1 hello}')).supported).toBe(false);
    expect(detectFormat(new Uint8Array([0, 1, 2, 3, 0, 0, 0, 9, 200, 1, 0, 0])).format).toBe('unknown');
    expect(detectFormat(new Uint8Array()).format).toBe('unknown');
  });

  it('suggests actions per format', () => {
    expect(suggestActions(detectFormat(buildEpub(sampleBook()).toZip())).map((a) => a.id)).toContain('validate');
    expect(suggestActions({ format: 'pdf', label: 'PDF', mediaType: 'application/pdf', supported: true, evidence: '' })[0]).toMatchObject({ id: 'convert', target: 'epub' });
  });
});

describe('PNG codec', () => {
  it('round-trips RGBA, RGB and gray images', () => {
    const w = 7;
    const h = 5;
    const rgba = new Uint8Array(w * h * 4).map((_, i) => (i * 37) & 255);
    const d = decodePng(encodePng(rgba, w, h, 4))!;
    expect(d.width).toBe(w);
    expect(Array.from(d.data)).toEqual(Array.from(rgba));
    const gray = new Uint8Array(w * h).map((_, i) => i * 7);
    const g = decodePng(encodePng(gray, w, h, 1))!;
    expect(Array.from({ length: w * h }, (_, i) => g.data[i * 4])).toEqual(Array.from(gray));
  });

  it('decodes all five filter types', () => {
    // Build a 4×5 RGB image whose rows use filters 0–4.
    const w = 4;
    const h = 5;
    const px = new Uint8Array(w * h * 3).map((_, i) => (i * 29 + 11) & 255);
    const stride = w * 3;
    const raw = new Uint8Array((stride + 1) * h);
    for (let y = 0; y < h; y++) {
      const f = y;
      raw[y * (stride + 1)] = f;
      for (let x = 0; x < stride; x++) {
        const v = px[y * stride + x];
        const a = x >= 3 ? px[y * stride + x - 3] : 0;
        const b = y > 0 ? px[(y - 1) * stride + x] : 0;
        const c = x >= 3 && y > 0 ? px[(y - 1) * stride + x - 3] : 0;
        const p = a + b - c;
        const pr = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
        const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pr;
        raw[y * (stride + 1) + 1 + x] = (v - pred) & 255;
      }
    }
    const ihdr = new Uint8Array(13);
    new DataView(ihdr.buffer).setUint32(0, w);
    new DataView(ihdr.buffer).setUint32(4, h);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const file = writePngChunks([
      { type: 'IHDR', data: ihdr },
      { type: 'IDAT', data: zlibSync(raw) },
      { type: 'IEND', data: new Uint8Array() },
    ]);
    const d = decodePng(file)!;
    const back = Array.from({ length: w * h * 3 }, (_, i) => d.data[Math.floor(i / 3) * 4 + (i % 3)]);
    expect(back).toEqual(Array.from(px));
  });

  it('optimizes losslessly and drops metadata chunks', () => {
    const w = 64;
    const h = 64;
    const px = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) px.set([i % 64 < 32 ? 255 : 0, 0, 0, 255], i * 4);
    const plain = encodePng(px, w, h, 4, 0);
    const chunks = readPngChunks(plain)!;
    const withText = writePngChunks([chunks[0], { type: 'tEXt', data: encodeUtf8('Comment\0' + 'x'.repeat(500)) }, ...chunks.slice(1)]);
    const opt = optimizePng(withText);
    expect(opt.length).toBeLessThan(withText.length);
    expect(readPngChunks(opt)!.some((c) => c.type === 'tEXt')).toBe(false);
    expect(Array.from(decodePng(opt)!.data)).toEqual(Array.from(decodePng(withText)!.data));
  });
});

function textLikePage(w: number, h: number): GrayImage {
  const data = new Uint8Array(w * h).fill(250);
  for (let line = 0; line < 14; line++) {
    const y0 = 60 + line * 28;
    for (let y = y0; y < y0 + 10; y++) for (let x = 60; x < w - 60; x++) if (x % 23 < 17) data[y * w + x] = 15;
  }
  return { width: w, height: h, data };
}

describe('OCR pre-processing', () => {
  it('estimates and corrects skew', () => {
    const page = textLikePage(500, 500);
    expect(Math.abs(estimateSkew(page))).toBeLessThanOrEqual(0.25);
    const skewed = rotate(page, -2);
    const est = estimateSkew(skewed);
    expect(Math.abs(est - 2)).toBeLessThanOrEqual(0.5);
  });

  it('removes salt-and-pepper noise, binarizes and finds the content box', () => {
    const page = textLikePage(300, 500);
    const noisy = { ...page, data: page.data.slice() };
    const specks: number[] = [];
    for (let i = 0; i < 400; i++) {
      const idx = (i * 7919) % noisy.data.length;
      const v = page.data[idx] > 128 ? 0 : 255; // opposite of the true pixel
      noisy.data[idx] = v;
      specks.push(idx);
    }
    const clean = medianDenoise(noisy);
    const stillWrong = specks.filter((i) => Math.abs(clean.data[i] - page.data[i]) > 100).length;
    expect(stillWrong).toBeLessThan(400 * 0.05);
    const t = otsuThreshold(page);
    expect(t).toBeGreaterThanOrEqual(15);
    expect(t).toBeLessThan(250);
    expect(new Set(binarize(page).data)).toEqual(new Set([0, 255]));
    const box = contentBox(page, 0);
    expect(box.x).toBeGreaterThanOrEqual(55);
    expect(box.x).toBeLessThanOrEqual(62);
    expect(box.y).toBeGreaterThanOrEqual(55);
  });

  it('runs the full pipeline on RGBA input', () => {
    const g = rotate(textLikePage(400, 500), -1.5);
    const rgba = new Uint8ClampedArray(g.data.length * 4);
    for (let i = 0; i < g.data.length; i++) rgba.set([g.data[i], g.data[i], g.data[i], 255], i * 4);
    const r = preprocessForOcr({ width: g.width, height: g.height, data: rgba });
    expect(r.steps).toContain('grayscale');
    expect(r.steps.some((s) => s.startsWith('deskew'))).toBe(true);
    expect(r.image.width).toBeLessThan(400);
  });
});
