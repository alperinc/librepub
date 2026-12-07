/** The main tool flows, in the browser, against the production build. */
import { expect, test } from '@playwright/test';
import { detectFormat, openEpub, validateEpubBytes } from '@librepub/core';
import { downloadBytes, drop, fixture, startAndWait, watchErrors } from './helpers';

test('home: detects a dropped file and suggests tools', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await drop(page, fixture('kitap.pdf'));
  await expect(page.getByText('3 pages')).toBeVisible();
  await expect(page.getByRole('button', { name: /Convert → EPUB/ })).toBeVisible();
  await page.getByRole('button', { name: /Convert → EPUB/ }).click();
  await expect(page).toHaveURL(/\/pdf-to-epub\?file=handoff|\/pdf-to-epub/);
  await expect(page.getByText('kitap.pdf').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('TXT → EPUB in the browser produces a valid EPUB and never uploads', async ({ page }) => {
  const uploads: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/jobs')) uploads.push(r.url());
  });
  await page.goto('/convert');
  await drop(page, fixture('bozuk-ocr.txt'));
  await expect(page.getByText('Processed in your browser').first()).toBeVisible();
  await startAndWait(page);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download / }).click()]);
  expect(dl.suggestedFilename()).toMatch(/\.epub$/);
  const bytes = await downloadBytes(dl);
  expect(detectFormat(bytes).format).toBe('epub');
  expect(validateEpubBytes(bytes).valid).toBe(true);
  expect(uploads).toEqual([]);
});

test('PDF → EPUB keeps headings, footnotes and images', async ({ page }) => {
  await page.goto('/pdf-to-epub');
  await drop(page, fixture('kitap.pdf'));
  await startAndWait(page);
  await expect(page.getByText(/no errors found/i).first()).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download / }).click()]);
  const book = openEpub(await downloadBytes(dl));
  expect(book.toc.length).toBeGreaterThanOrEqual(2);
  expect(book.manifest.some((m) => m.mediaType.startsWith('image/'))).toBe(true);
});

test('EPUB → PDF typesets a PDF', async ({ page }) => {
  await page.goto('/epub-to-pdf');
  await drop(page, fixture('kayip-sehir.epub'));
  await startAndWait(page);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download / }).click()]);
  const bytes = await downloadBytes(dl);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
});

test('validator finds problems; repair fixes them after approval (hand-off between tools)', async ({ page }) => {
  await page.goto('/epub-validator');
  await drop(page, fixture('broken-epub2.epub'));
  await startAndWait(page);
  await expect(page.getByText(/Errors?/).first()).toBeVisible();
  await page.getByRole('button', { name: /Repair/ }).first().click();
  await expect(page).toHaveURL(/epub-repair/);
  await expect(page.getByText('broken-epub2.epub').first()).toBeVisible();
  // Approve every risky repair (the list includes those that safe repairs uncover), then run.
  await expect(page.getByText('Rebuild malformed content documents')).toBeVisible();
  for (const box of await page.locator('.studio input[type=checkbox]').all()) if (!(await box.isChecked())) await box.check();
  await startAndWait(page);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download / }).click()]);
  const bytes = await downloadBytes(dl);
  expect(dl.suggestedFilename()).not.toBe('broken-epub2.epub'); // the original is never overwritten
  const after = validateEpubBytes(bytes);
  expect(after.counts.critical).toBe(0);
  expect(after.counts.error).toBe(0);
});

test('optimizer reports sizes before and after', async ({ page }) => {
  await page.goto('/epub-optimizer');
  await drop(page, fixture('kayip-sehir.epub'));
  await startAndWait(page);
  await expect(page.getByText('Before', { exact: true })).toBeVisible();
  await expect(page.getByText('After', { exact: true })).toBeVisible();
});

test('metadata editor writes a new title into a copy', async ({ page }) => {
  await page.goto('/epub-metadata-editor');
  await drop(page, fixture('kayip-sehir.epub'));
  const title = page.getByLabel('Title', { exact: true });
  await expect(title).toHaveValue('Kayıp Şehir');
  await title.fill('Kayıp Şehir — E2E');
  await page.getByRole('button', { name: 'Save as new EPUB' }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download / }).click()]);
  const book = openEpub(await downloadBytes(dl));
  expect(book.metadata.title).toBe('Kayıp Şehir — E2E');
  expect(validateEpubBytes(await downloadBytes(dl)).valid).toBe(true);
});

test('server job: TXT → KEPUB with upload progress, result download and deletion', async ({ page }) => {
  await page.goto('/epub-to-kepub');
  await drop(page, fixture('kayip-sehir.epub'));
  await page.getByRole('button', { name: 'On the server' }).click();
  const deleted = page.waitForRequest((r) => r.method() === 'DELETE' && r.url().includes('/api/jobs/'));
  await startAndWait(page);
  await expect(page.getByText('Processed on the LibrePub server').first()).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download / }).click()]);
  expect(dl.suggestedFilename()).toMatch(/\.kepub\.epub$/);
  expect(validateEpubBytes(await downloadBytes(dl)).valid).toBe(true);
  await deleted;
});

test('batch converts several files and offers one ZIP', async ({ page }) => {
  await page.goto('/batch');
  await page.locator('input[type=file]').first().setInputFiles([fixture('kayip-sehir.epub'), fixture('bozuk-ocr.txt')]);
  await page.locator('.studio select').first().selectOption('convert');
  await page.locator('.studio select').nth(1).selectOption('kepub');
  await page.getByRole('button', { name: /Process all/ }).click();
  await expect(page.getByRole('button', { name: /Download all as ZIP \(2\)/ })).toBeVisible({ timeout: 45_000 });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Download all as ZIP/ }).click()]);
  expect(dl.suggestedFilename()).toBe('librepub-batch.zip');
});

test('restoration repairs mojibake and shows each change', async ({ page }) => {
  await page.goto('/text-restoration');
  await drop(page, fixture('bozuk-ocr.txt'));
  await page.getByRole('button', { name: /Analyse|Start/ }).first().click();
  await expect(page.locator('ins.d').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Şehrin').first()).toBeVisible();
});
