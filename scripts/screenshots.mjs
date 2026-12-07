/**
 * Captures the README screenshots (docs/images/*.png) from a running build.
 *
 *   npm run build && npm run serve        # or any server of apps/web/dist
 *   node scripts/screenshots.mjs [baseUrl] # default http://127.0.0.1:8080
 *
 * Needs the fixtures from `npm test -w @librepub/web` and a browser:
 * PW_CHANNEL=msedge (or chrome) uses an installed one.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const base = (process.argv[2] ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const out = join(process.cwd(), 'docs', 'images');
const fixtures = join(process.cwd(), 'test-output', 'fixtures');
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
const shot = async (name, fn, { dark = false, width = 1440, height = 900 } = {}) => {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme: dark ? 'dark' : 'light' });
  await page.addInitScript((d) => localStorage.setItem('librepub-theme', d ? 'dark' : 'light'), dark);
  await fn(page);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, `${name}.png`) });
  await page.close();
  console.log('wrote', name);
};
const drop = (page, file) => page.locator('input[type=file]').first().setInputFiles(join(fixtures, file));

const only = process.env.ONLY;
const want = (n) => !only || only.split(',').includes(n);
if (want('home')) await shot('home', (p) => p.goto(`${base}/`));
if (want('home-dark')) await shot('home-dark', (p) => p.goto(`${base}/`), { dark: true });

if (want('validator')) await shot('validator', async (p) => {
  await p.goto(`${base}/epub-validator`);
  await drop(p, 'broken-epub2.epub');
  await p.getByRole('button', { name: 'Start', exact: true }).click();
  await p.locator('.tag--ok, .tag--error, .tag--danger').first().waitFor({ timeout: 45_000 });
  await p.locator('.studio').scrollIntoViewIfNeeded();
  await p.evaluate(() => window.scrollBy(0, -24));
});

if (want('editor')) await shot('editor', async (p) => {
  await p.goto(`${base}/epub-editor`);
  await drop(p, 'kayip-sehir.epub');
  await p.locator('.cm-editor').first().waitFor({ timeout: 30_000 });
  await p.locator('.cm-editor').first().scrollIntoViewIfNeeded();
  await p.evaluate(() => window.scrollBy(0, -140));
});

if (want('reader')) await shot('reader', async (p) => {
  await p.goto(`${base}/epub-reader`);
  await drop(p, 'kayip-sehir.epub');
  // Books open on their cover; turn to the first chapter so the page shows text.
  const frame = p.frameLocator('.reader iframe');
  await frame.locator('svg, img').first().waitFor({ timeout: 30_000 });
  await p.getByRole('button', { name: /^Next/ }).click();
  await frame.locator('body', { hasText: 'Birinci' }).waitFor({ timeout: 15_000 });
  await p.locator('.reader').scrollIntoViewIfNeeded();
}, { dark: true });

await browser.close();
