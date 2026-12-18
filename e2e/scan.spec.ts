import { test, expect } from '@playwright/test';
import { fixture, drop, startAndWait } from './helpers';
test('scanned PDF without OCR in a browser worker', async ({ page }) => {
  await page.goto('/pdf-to-epub');
  await drop(page, fixture('tarama.pdf'));
  await startAndWait(page);
  await expect(page.locator('.btn--file').first()).toBeVisible();
});
