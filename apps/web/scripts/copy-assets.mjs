// Copies pdf.js data files (standard fonts, CMaps) and the favicon into
// public/ before dev and build. They are generated, not committed.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, '..', 'public');
const require = createRequire(import.meta.url);
const pdfjs = dirname(require.resolve('pdfjs-dist/package.json', { paths: [require.resolve('@librepub/core')] }));
for (const d of ['standard_fonts', 'cmaps']) {
  const to = join(pub, 'pdfjs', d);
  mkdirSync(to, { recursive: true });
  cpSync(join(pdfjs, d), to, { recursive: true });
}
if (!existsSync(join(pub, 'favicon.png'))) console.warn('public/favicon.png is missing (run: node scripts/make-icons.mjs)');
console.log('pdf.js assets copied to public/pdfjs');
