/** Security behaviour visible from the browser, and the SEO surface. */
import { expect, test } from '@playwright/test';
import { buildEpub, openEpub } from '@librepub/core';
import { sampleBook } from '../packages/core/test/helpers/sample';
import { drop, watchErrors } from './helpers';

/** An EPUB whose chapter tries every way to run script. */
function hostileEpub(): Buffer {
  const c = buildEpub(sampleBook());
  const p = 'OEBPS/text/001-birinci-bolum.xhtml';
  const evil = `<script>parent.__pwned = 'script'</script>
<img src="x" onerror="parent.__pwned = 'onerror'" alt=""/>
<a id="jsl" href="javascript:parent.__pwned='href'">click</a>
<iframe src="data:text/html,&lt;script&gt;parent.parent.__pwned='iframe'&lt;/script&gt;"></iframe>
<object data="data:text/html,x"></object>
<form action="https://example.invalid/steal"><input name="q"/></form>
<img src="https://example.invalid/track.png" alt=""/>`;
  c.set(p, c.text(p)!.replace('</section>', `${evil}</section>`));
  return Buffer.from(c.toZip());
}

test('book content cannot run script, load remote resources or submit forms', async ({ page }) => {
  const remote: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('example.invalid')) remote.push(r.url());
  });
  await page.goto('/epub-reader');
  await drop(page, { name: 'hostile.epub', mimeType: 'application/epub+zip', buffer: hostileEpub() });
  const frame = page.frameLocator('.reader iframe');
  await page.getByRole('button', { name: /^Next/ }).click();
  await expect(frame.locator('body')).toContainText('Birinci Bölüm');
  // The preview iframe is sandboxed without allow-scripts.
  const sandbox = await page.locator('.reader iframe').getAttribute('sandbox');
  expect(sandbox).not.toContain('allow-scripts');
  // Sanitised: no script, handlers, iframes, objects or forms remain.
  expect(await frame.locator('script, iframe, object, embed, form').count()).toBe(0);
  expect(await frame.locator('[onerror]').count()).toBe(0);
  await frame.locator('#jsl').click({ force: true }).catch(() => undefined);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: string }).__pwned)).toBeUndefined();
  expect(remote).toEqual([]);
});

test('pages carry a CSP and the server forbids framing', async ({ page, request }) => {
  const errors = watchErrors(page);
  await page.goto('/epub-validator');
  const csp = await page.locator('meta[http-equiv="content-security-policy"]').getAttribute('content');
  expect(csp).toContain("script-src 'self' 'sha256-");
  expect(csp).toContain("object-src 'none'");
  const res = await request.get('/epub-validator');
  expect(res.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(res.headers()['x-content-type-options']).toBe('nosniff');
  expect(errors.filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test('DRM-protected books are detected and refused', async ({ page }) => {
  const c = buildEpub(sampleBook());
  c.set('META-INF/encryption.xml', `<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><enc:CipherData><enc:CipherReference URI="OEBPS/text/001-birinci-bolum.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>`);
  c.set('META-INF/rights.xml', '<rights/>');
  expect(openEpub(c.toZip()).drm.protected).toBe(true);
  await page.goto('/epub-repair');
  await drop(page, { name: 'drm.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(c.toZip()) });
  await expect(page.getByText(/DRM/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toHaveCount(0);
});

test('SEO: canonical, hreflang, Open Graph, JSON-LD on every tool page; sitemap and robots', async ({ page, request }) => {
  const sitemap = await (await request.get('/sitemap.xml')).text();
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
  expect(urls.length).toBeGreaterThanOrEqual(30);
  for (const slug of ['/pdf-to-epub', '/epub-to-pdf', '/epub-validator', '/epub-repair', '/epub-editor', '/epub-optimizer', '/epub-to-kepub', '/epub-to-azw3', '/epub-metadata-editor', '/ocr-to-epub', '/epub-reader']) {
    expect(urls).toContain(slug);
    expect(urls).toContain(`/tr${slug}`);
  }
  for (const path of ['/pdf-to-epub', '/tr/epub-validator']) {
    await page.goto(path);
    const canonical = await page.locator('link[rel=canonical]').getAttribute('href');
    expect(new URL(canonical!).pathname).toBe(path);
    expect(await page.locator('link[rel=alternate][hreflang]').count()).toBe(3);
    expect(await page.locator('meta[property="og:image"]').getAttribute('content')).toMatch(/\/og\.png$/);
    const ld = await page.locator('script[type="application/ld+json"]').allTextContents();
    const types = ld.map((t) => JSON.parse(t)['@type']);
    expect(types).toEqual(expect.arrayContaining(['WebApplication', 'BreadcrumbList', 'FAQPage']));
    expect(await page.locator('html').getAttribute('lang')).toBe(path.startsWith('/tr') ? 'tr' : 'en');
  }
  const robots = await (await request.get('/robots.txt')).text();
  expect(robots).toContain('Disallow: /api/');
  expect(robots).toMatch(/Sitemap: .*\/sitemap\.xml/);
  const missing = await request.get('/definitely-not-a-page');
  expect(missing.status()).toBe(404);
  expect(await missing.text()).toContain('noindex');
});
