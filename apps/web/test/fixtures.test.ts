/**
 * Writes sample books to test-output/fixtures for browser checks of the
 * studio (EPUB, broken EPUB, EPUB 2, digital and scanned PDF, text).
 */
import { it, expect } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildEpub, encodeUtf8 } from '@librepub/core';
import { sampleBook } from '../../../packages/core/test/helpers/sample';
import { brokenEpub2, validEpub2 } from '../../../packages/core/test/helpers/broken';
import { sampleBookPdf, scannedPdf } from '../../../packages/core/test/helpers/pdf';

it('writes fixtures', async () => {
  const dir = join(__dirname, '..', '..', '..', 'test-output', 'fixtures');
  mkdirSync(dir, { recursive: true });
  const files: Record<string, Uint8Array> = {
    'kayip-sehir.epub': buildEpub(sampleBook()).toZip(),
    'broken-epub2.epub': brokenEpub2(),
    'valid-epub2.epub': validEpub2(),
    'kitap.pdf': await sampleBookPdf(),
    'tarama.pdf': await scannedPdf(),
    'bozuk-ocr.txt': encodeUtf8('BÃ–LÃœM 1\n\nÅžehrin Ä±ÅŸÄ±klarÄ± sÃ¶ndÃ¼. Ã–ÄŸretmen evine dÃ¶ndÃ¼.\n\nKü-\ntüphanenin serin salonunda ﬁkirler dolaşıyordu .\n\n12\n\nSabah oldu.\n'),
  };
  for (const [n, b] of Object.entries(files)) writeFileSync(join(dir, n), b);
  expect(Object.keys(files)).toHaveLength(6);
});
