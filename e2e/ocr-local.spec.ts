import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import { unzipSync, strFromU8 } from 'fflate';
import { validateEpubBytes } from '@librepub/core';
test.skip(process.env.PUBLIC_LIBREPUB_STATIC !== '1', 'Static Plesk build only');
for (const lang of ['tr', 'en', '', 'blank'])
  test('OCR local ' + (lang || 'both'), async ({ page }) => {
    test.setTimeout(90000);
    const doc = await PDFDocument.create();
    const c = createCanvas(1400, 950),
      ctx = c.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 1400, 950);
    ctx.fillStyle = 'black';
    ctx.font = '46px Arial';
    const lines =
      lang === 'en'
        ? [
            'This is a printed book about the sea.',
            'A small boat is waiting in the harbour.',
            'The captain reads a letter every evening.',
          ]
        : [
            'İstanbul güzel bir şehirdir.',
            'Küçük çocuk çiçekleri çok seviyor.',
            'Öğretmen bugün yeni bir kitap okudu.',
          ];
    if (lang !== 'blank') lines.forEach((s, i) => ctx.fillText(s, 100, 250 + i * 110));
    const img = await doc.embedPng(c.toBuffer('image/png'));
    doc.addPage([504, 342]).drawImage(img, { width: 504, height: 342 });
    const requests: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/ocr/')) console.log(r.url());
      if (
        r.url().includes('/api/') ||
        r.method() !== 'GET' ||
        new URL(r.url()).origin !== new URL(page.url() === 'about:blank' ? r.url() : page.url()).origin
      )
        requests.push(r.url());
    });
    page.on('console', (m) => {
      if (m.type() === 'error') console.log(m.text().slice(0, 300));
    });
    await page.goto(lang === 'tr' ? '/tr/ocr-to-epub' : '/ocr-to-epub');
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
    await page
      .locator('main select')
      .last()
      .selectOption(lang === 'blank' ? 'en' : lang);
    await page.getByRole('button', { name: lang === 'tr' ? 'Başlat' : 'Start', exact: true }).click();
    await page.locator('.notice--danger,.btn--file').first().waitFor({ timeout: 60000 });
    if (await page.locator('.notice--danger').count())
      throw Error(await page.locator('.notice--danger').first().innerText());
    const dl = page.waitForEvent('download');
    await page.locator('.btn--file').first().click();
    const bytes = readFileSync(await (await dl).path());
    const text = Object.entries(unzipSync(bytes))
      .filter(([k]) => k.endsWith('xhtml'))
      .map(([, v]) => strFromU8(v).replace(/<[^>]+>/g, ' '))
      .join(' ');
    console.log(text.slice(0, 390));
    if (lang === 'blank') expect(Object.keys(unzipSync(bytes)).some((k) => k.endsWith('page-0001.png'))).toBe(true);
    else expect(text).toContain(lang === 'en' ? 'harbour' : 'çiçekleri');
    expect(validateEpubBytes(bytes).valid).toBe(true);
    expect(requests).toEqual([]);
  });
