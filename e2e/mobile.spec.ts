/** Phone-sized checks: navigation menu, drop zone and reader. */
import { expect, test } from '@playwright/test';
import { drop, fixture } from './helpers';

test('mobile: menu opens, tools are reachable, no horizontal scrolling', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.locator('#site-nav').getByRole('link', { name: /Convert/ }).first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('mobile: the reader opens a book and turns pages', async ({ page }) => {
  await page.goto('/tr/epub-reader');
  await drop(page, fixture('kayip-sehir.epub'));
  const frame = page.frameLocator('.reader iframe');
  await expect(frame.locator('svg, img').first()).toBeVisible();
  await page.getByRole('button', { name: /^Sonraki/ }).click();
  await expect(frame.locator('body')).toContainText('Birinci Bölüm');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
