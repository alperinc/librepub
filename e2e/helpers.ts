import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, type Download } from '@playwright/test';

export const FIXTURES = join(process.cwd(), 'test-output', 'fixtures');

export function fixture(name: string): string {
  const p = join(FIXTURES, name);
  if (!existsSync(p)) throw new Error(`Missing fixture ${name}: run \`npm test -w @librepub/web\` first`);
  return p;
}

/** Drops a file (path or bytes) on the page's drop zone. */
export async function drop(page: Page, file: string | { name: string; mimeType: string; buffer: Buffer }) {
  await page.locator('input[type=file]').first().setInputFiles(file);
}

export async function downloadBytes(download: Download): Promise<Buffer> {
  const path = await download.path();
  return readFileSync(path!);
}

/** Collects console errors and CSP violations so tests can assert there are none. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

export async function startAndWait(page: Page) {
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('.tag--ok').first()).toBeVisible({ timeout: 45_000 });
}
