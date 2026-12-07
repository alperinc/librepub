// OCR accuracy benchmark through the real product path.
//
//   node scripts/ocr-benchmark.mjs [server-url]      (default http://127.0.0.1:8080)
//
// Renders known Turkish text in a real browser (Playwright; PW_CHANNEL=msedge
// or chrome to use an installed browser), "scans" each rendering into an
// image-only PDF page, sends it to a LibrePub server with OCR on (Tesseract),
// and measures character and word error rates of the EPUB that comes back.
// Results are printed and written to test-output/ocr-benchmark.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { convertBook, decodeUtf8, errorRates } from '@librepub/core';

const server = (process.argv[2] ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'test-output');
mkdirSync(out, { recursive: true });

// Original text written for this benchmark (no third-party content).
const TEXT = [
  'Sabah erkenden kalkan Ayşe, pencereden dışarı baktığında şehrin üzerine çökmüş sisi gördü. Çay demlenirken eski defterini açtı ve dün akşam yazdığı satırları yeniden okudu.',
  'Öğretmenimiz, ödevlerin çarşamba gününe kadar teslim edilmesi gerektiğini söyledi; ancak ışıkların sık sık kesildiği bu günlerde çalışmak hiç de kolay değildi.',
  'Kütüphanenin serin salonunda, yüzyıllık kitapların arasında dolaşan genç adam, aradığı belgeyi bulduğunda sevincini gizleyemedi. Sayfalar sararmış, mürekkep solmuştu.',
  'Değirmenin yanındaki köprüden geçerken ırmağın sesi giderek yükseldi. Güz yağmurları başlamış, yollar çamura dönmüştü.',
].join('\n\n');

const VARIANTS = [
  { name: 'serif 12 pt, clean', font: '"Times New Roman", Georgia, serif', pt: 12, skew: 0, noise: 0 },
  { name: 'sans 10 pt, clean', font: 'Arial, "Segoe UI", sans-serif', pt: 10, skew: 0, noise: 0 },
  { name: 'serif 9 pt, clean', font: '"Times New Roman", Georgia, serif', pt: 9, skew: 0, noise: 0 },
  { name: 'serif 12 pt, skewed 1.5° + noise', font: '"Times New Roman", Georgia, serif', pt: 12, skew: 1.5, noise: 0.06 },
];

const DPI = 200;
const W = Math.round(8.27 * DPI);
const H = Math.round(11.69 * DPI);

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
const page = await browser.newPage();
await page.setContent('<!doctype html><html><body></body></html>');

async function render(v) {
  const dataUrl = await page.evaluate(
    ({ text, v, W, H, DPI }) => {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d');
      g.fillStyle = v.noise ? '#f2efe8' : '#ffffff';
      g.fillRect(0, 0, W, H);
      g.translate(W / 2, H / 2);
      g.rotate((v.skew * Math.PI) / 180);
      g.translate(-W / 2, -H / 2);
      const px = (v.pt / 72) * DPI;
      g.font = `${px}px ${v.font}`;
      g.fillStyle = '#111';
      g.textBaseline = 'alphabetic';
      const margin = DPI;
      const maxW = W - 2 * margin;
      let y = margin + px;
      for (const para of text.split('\n\n')) {
        let line = '';
        for (const word of para.split(' ')) {
          const t = line ? `${line} ${word}` : word;
          if (g.measureText(t).width > maxW && line) {
            g.fillText(line, margin, y);
            y += px * 1.45;
            line = word;
          } else line = t;
        }
        if (line) g.fillText(line, margin, y);
        y += px * 1.45 * 1.6;
      }
      if (v.noise) {
        g.setTransform(1, 0, 0, 1, 0, 0);
        const img = g.getImageData(0, 0, W, H);
        let seed = 7;
        const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        for (let i = 0; i < img.data.length; i += 4) {
          if (rnd() < v.noise) {
            const d = rnd() < 0.5 ? -90 : 90;
            for (let k = 0; k < 3; k++) img.data[i + k] = Math.max(0, Math.min(255, img.data[i + k] + d));
          }
        }
        g.putImageData(img, 0, 0);
      }
      return c.toDataURL('image/png');
    },
    { text: TEXT, v, W, H, DPI },
  );
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

async function scanPdf(png) {
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(png);
  const p = doc.addPage([595.28, 841.89]);
  p.drawImage(img, { x: 0, y: 0, width: 595.28, height: 841.89 });
  return doc.save();
}

async function ocr(pdf, name) {
  const form = new FormData();
  form.set('operation', 'convert');
  form.set('options', JSON.stringify({ to: 'epub', ocr: true, language: 'tr' }));
  form.set('file', new Blob([pdf], { type: 'application/pdf' }), `${name}.pdf`);
  const started = Date.now();
  const res = await fetch(`${server}/api/jobs`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`upload failed: ${res.status} ${await res.text()}`);
  const { id, token } = await res.json();
  const auth = { authorization: `Bearer ${token}` };
  for (;;) {
    const s = await (await fetch(`${server}/api/jobs/${id}`, { headers: auth })).json();
    if (s.status === 'failed') throw new Error(s.error?.message ?? 'job failed');
    if (s.status === 'done') {
      const epub = new Uint8Array(await (await fetch(`${server}/api/jobs/${id}/result`, { headers: auth })).arrayBuffer());
      await fetch(`${server}/api/jobs/${id}`, { method: 'DELETE', headers: auth });
      writeFileSync(join(out, `ocr-${name}.epub`), epub);
      const txt = await convertBook(epub, "txt", { fileName: `${name}.epub` });
      return { text: decodeUtf8(txt.bytes), ms: Date.now() - started, warnings: s.report?.warnings ?? [] };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

const health = await (await fetch(`${server}/api/health`)).json();
if (!health.engines?.tesseract) throw new Error('The server has no Tesseract (engines.tesseract is empty).');
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const results = [];
for (const v of VARIANTS) {
  const png = await render(v);
  const pdf = await scanPdf(png);
  writeFileSync(join(out, `ocr-${v.name.replace(/[^a-z0-9]+/gi, '-')}.pdf`), pdf);
  writeFileSync(join(out, `ocr-${v.name.replace(/[^a-z0-9]+/gi, "-")}.png`), png);
  const r = await ocr(pdf, v.name.replace(/[^a-z0-9]+/gi, '-'));
  // The EPUB starts with the book title; compare only the body text.
  const body = norm(r.text).replace(/^.*?(?=Sabah)/, '');
  const { cer, wer } = errorRates(norm(TEXT), body);
  results.push({ variant: v.name, cer, wer, ms: r.ms, warnings: r.warnings, text: body });
  console.log(`${v.name.padEnd(36)} CER ${(cer * 100).toFixed(2).padStart(6)} %   WER ${(wer * 100).toFixed(2).padStart(6)} %   ${r.ms} ms`);
}
await browser.close();
writeFileSync(join(out, 'ocr-benchmark.json'), JSON.stringify({ engine: health.engines.tesseract, dpi: DPI, date: new Date().toISOString(), results }, null, 2));
console.log(`\nEngine: ${health.engines.tesseract}, ${DPI} dpi renderings, language tur+eng.`);
