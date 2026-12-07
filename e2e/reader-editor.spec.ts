/** Reader and editor in the browser. */
import { expect, test } from '@playwright/test';
import { openEpub, validateEpubBytes } from '@librepub/core';
import { downloadBytes, drop, fixture } from './helpers';

test('reader: paginates, searches, keeps the position', async ({ page }) => {
  await page.goto('/epub-reader');
  await drop(page, fixture('kayip-sehir.epub'));
  const frame = page.frameLocator('.reader iframe');
  // Books open on their cover page (an image), then the first chapter.
  await expect(frame.locator('svg, img').first()).toBeVisible();
  await page.getByRole('button', { name: /^Next/ }).click();
  await expect(frame.locator('body')).toContainText('Birinci Bölüm');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByPlaceholder('Find in book').fill('Dipnot');
  await page.getByPlaceholder('Find in book').press('Enter');
  await expect(page.locator('.reader__panel').getByText(/Dipnot/).first()).toBeVisible();
  // Reload: the position is stored locally and restored.
  const before = await page.locator('.reader').getByText(/% read/).textContent();
  await page.reload();
  await drop(page, fixture('kayip-sehir.epub'));
  await expect(page.locator('.reader').getByText(/% read/)).toHaveText(before!);
});

test('editor: edit source, add a chapter, undo/redo, export a valid EPUB', async ({ page }) => {
  await page.goto('/epub-editor');
  await drop(page, fixture('kayip-sehir.epub'));
  const preview = page.frameLocator('.editor__preview iframe');
  await expect(preview.locator('h1')).toHaveText('Birinci Bölüm');

  // Type into the source editor.
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('<!-- e2e -->');
  await expect(page.getByRole('button', { name: /Undo/ })).toBeEnabled();

  // New chapter appears in the list and the preview.
  await page.getByPlaceholder('Chapter title').fill('Üçüncü Bölüm');
  await page.getByRole('button', { name: 'New chapter' }).click();
  await expect(page.locator('.editor__path')).toHaveText(/ucuncu-bolum\.xhtml$/);
  await expect(preview.locator('h1')).toHaveText('Üçüncü Bölüm');

  await page.getByRole('button', { name: /Undo/ }).click();
  await expect(page.locator('.editor__chapters')).not.toContainText('Üçüncü Bölüm');
  await page.getByRole('button', { name: /Redo/ }).click();
  await expect(page.locator('.editor__chapters')).toContainText('Üçüncü Bölüm');

  await page.getByRole('button', { name: 'Export EPUB' }).click();
  await expect(page.locator('.editor__export')).toContainText(/no errors found/i);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.editor__export').getByRole('button', { name: /^Download / }).click()]);
  const bytes = await downloadBytes(dl);
  expect(validateEpubBytes(bytes).valid).toBe(true);
  expect(openEpub(bytes).spine.length).toBe(4);
});
