import { test, expect } from '@playwright/test';
import { drop, fixture } from './helpers';

test('loading is visible and cancellable before the worker starts', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/worker[^/]*\.js$/, async route => { await gate; await route.continue().catch(() => {}); });
  try {
    await page.goto('/tr');
    await drop(page, fixture('kayip-sehir.epub'));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('kayip-sehir.epub');
    await expect(dialog.getByRole('progressbar')).toBeVisible();
    await dialog.getByRole('button').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.book-drop')).toBeVisible();
  } finally { release(); }
  await drop(page, fixture('kayip-sehir.epub'));
  await expect(page.locator('.suggest button').first()).toContainText('Oku');
});

test('unavailable storage offers another route into the reader', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { get() { throw Error('denied'); } }));
  await page.goto('/');
  await drop(page, fixture('kayip-sehir.epub'));
  await page.locator('.suggest button').filter({hasText:'Read'}).first().click();
  await page.getByRole('link', {name:'Open tool'}).click();
  await expect(page).toHaveURL(/epub-reader/);
  await drop(page, fixture('kayip-sehir.epub'));
  await expect(page.locator('.reader__frame')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('reader recovers after invalid input and missing handoff', async ({ page }) => {
  await page.goto('/tr/epub-reader?file=handoff');
  await expect(page.getByRole('alert')).toBeVisible();
  await drop(page, { name: 'bad.epub', mimeType: 'application/epub+zip', buffer: Buffer.from('bad') });
  await expect(page.locator('.notice--danger')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await drop(page, fixture('kayip-sehir.epub'));
  await expect(page.locator('.reader__frame')).toBeVisible();
});
