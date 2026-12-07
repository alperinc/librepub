/**
 * End-to-end tests: the production build served by the production server
 * (scripts/serve-built.mjs), driven in a real browser.
 *
 *   npm run build && npm run test:e2e
 *
 * PW_CHANNEL picks an installed browser (msedge, chrome); without it the
 * Playwright-managed Chromium is used (npx playwright install chromium).
 */
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 8790);
const channel = process.env.PW_CHANNEL || undefined;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-output/e2e',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    acceptDownloads: true,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel }, testIgnore: /mobile.spec.ts/ },
    { name: 'mobile', use: { ...devices['Pixel 7'], channel }, testMatch: /mobile\.spec\.ts/ },
  ],
  webServer: {
    command: `node scripts/serve-built.mjs ${port}`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: { LIBREPUB_TESSERACT: process.env.LIBREPUB_TESSERACT ?? 'off', LIBREPUB_TMP_DIR: 'test-output/e2e-tmp', LIBREPUB_RATE_LIMIT: '1000', LIBREPUB_JOBS_PER_MINUTE: '100' },
  },
});
