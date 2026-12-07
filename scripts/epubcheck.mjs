// Independent validation with the W3C EPUBCheck.
//
//   node scripts/epubcheck.mjs            build samples, then run EPUBCheck
//   node scripts/epubcheck.mjs --samples  only build the samples
//
// Samples are EPUBs produced by every LibrePub pipeline (conversions from each
// input format, repair, modernize, optimize, restore, metadata edit), written
// to test-output/epubcheck/. EPUBCheck runs with Java (EPUBCHECK_JAR=/path/to/
// epubcheck.jar) or, without Java, in Docker (scripts/epubcheck.Dockerfile).
// Requires: npm run build -w @librepub/core, and the web fixtures
// (npm test -w @librepub/web writes test-output/fixtures).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertBook, modernizeEpub, openEpub, optimizeEpub, repairEpub, restoreEpub, writeMetadata } from '@librepub/core';

const root = fileURLToPath(new URL('..', import.meta.url));
const fx = join(root, 'test-output', 'fixtures');
const out = join(root, 'test-output', 'epubcheck');
const NOW = new Date('2026-01-01T00:00:00Z');

if (!existsSync(join(fx, 'kayip-sehir.epub'))) {
  console.error('Fixtures missing: run `npm test -w @librepub/web` first.');
  process.exit(2);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const read = (n) => new Uint8Array(readFileSync(join(fx, n)));
const save = (name, bytes) => writeFileSync(join(out, name), bytes);

const MD = `# Kayıp Şehir\n\n## Birinci Bölüm\n\nŞehrin *ışıkları* söndü.[^1]\n\n- bir\n- iki\n\n> Alıntı.\n\n[^1]: Dipnot.\n\n## İkinci Bölüm\n\nSon.\n`;
const HTML = `<!doctype html><html lang="tr"><head><title>Deneme</title><style>p{margin:0}</style></head><body><h1>Deneme</h1><p>Bir <b>paragraf</b>.</p><table><tr><td>a</td><td>b</td></tr></table><h2>İkinci</h2><p>Son.</p><script>alert(1)</script></body></html>`;

const epub = read('kayip-sehir.epub');
const samples = [];
async function conv(name, input, fileName, to = 'epub', opts = {}) {
  const r = await convertBook(input, to, { fileName, now: NOW, ...opts });
  save(name, r.bytes);
  samples.push(name);
  return r.bytes;
}

await conv('txt-to-epub.epub', read('bozuk-ocr.txt'), 'bozuk-ocr.txt', 'epub', { restore: true });
await conv('md-to-epub.epub', new TextEncoder().encode(MD), 'kitap.md');
await conv('html-to-epub.epub', new TextEncoder().encode(HTML), 'deneme.html');
await conv('pdf-to-epub.epub', read('kitap.pdf'), 'kitap.pdf');
const docx = (await convertBook(epub, 'docx', { fileName: 'kayip-sehir.epub', now: NOW })).bytes;
await conv('docx-to-epub.epub', docx, 'kayip-sehir.docx');
const mobi = (await convertBook(epub, 'mobi', { fileName: 'kayip-sehir.epub', now: NOW })).bytes;
await conv('mobi-to-epub.epub', mobi, 'kayip-sehir.mobi');
await conv('epub-to-kepub.kepub.epub', epub, 'kayip-sehir.epub', 'kepub');
await conv('epub2-to-epub.epub', read('valid-epub2.epub'), 'valid-epub2.epub');

save('repaired-safe.epub', repairEpub(read('broken-epub2.epub'), { now: NOW }).bytes);
save('repaired-all.epub', repairEpub(read('broken-epub2.epub'), { approve: 'all', now: NOW }).bytes);
save('modernized-epub3.epub', modernizeEpub(read('valid-epub2.epub'), { now: NOW }).bytes);
save('optimized-kobo.epub', (await optimizeEpub(epub, { profile: 'kobo' })).bytes);
save('restored.epub', restoreEpub(epub).bytes);
const book = openEpub(epub);
writeMetadata(book, { title: 'Kayıp Şehir (Yeni)', series: 'Şehirler', seriesIndex: '3', subjects: ['Roman'] }, NOW);
save('metadata-edited.epub', book.container.toZip());
samples.push('repaired-safe.epub', 'repaired-all.epub', 'modernized-epub3.epub', 'optimized-kobo.epub', 'restored.epub', 'metadata-edited.epub');

// The web editor's book model (TypeScript, loaded with Node's type stripping).
const { BookSession } = await import('../apps/web/src/lib/book-session.ts');
for (const [name, src] of [
  ['editor-epub3.epub', epub],
  ['editor-epub2.epub', read('valid-epub2.epub')],
]) {
  const s = new BookSession(src);
  const ch = s.chapters();
  const added = s.addChapter('Üçüncü Bölüm', ch.length - 1);
  s.write(added, s.read(added).replace('<p></p>', '<p id="top">Yeni <em>metin</em> &amp; <a href="#top">bağlantı</a>.</p>'));
  s.moveChapter(s.chapters().length - 1, 1);
  s.replaceAll('Bölüm', 'Kısım');
  s.saveToc(s.headingToc());
  save(name, s.toZip());
  samples.push(name);
}
console.log(`${samples.length} samples in ${out}`);
if (process.argv.includes('--samples')) process.exit(0);

/* ——— run EPUBCheck ——— */
let reports;
const jar = process.env.EPUBCHECK_JAR;
if (jar) {
  reports = samples.map((s) => {
    const json = join(out, `${s}.json`);
    spawnSync('java', ['-jar', resolve(jar), join(out, s), '--json', json], { stdio: 'ignore' });
    return [s, JSON.parse(readFileSync(json, 'utf8'))];
  });
} else {
  const docker = spawnSync('docker', ['info'], { stdio: 'ignore' });
  if (docker.status !== 0) {
    console.error('Neither EPUBCHECK_JAR (with Java) nor a running Docker is available.');
    process.exit(2);
  }
  execFileSync('docker', ['build', '-q', '-t', 'librepub-epubcheck', '-f', join(root, 'scripts', 'epubcheck.Dockerfile'), join(root, 'scripts')], { stdio: 'inherit' });
  execFileSync('docker', ['run', '--rm', '--network', 'none', '-v', `${out}:/data`, 'librepub-epubcheck'], { stdio: 'inherit' });
  reports = samples.map((s) => [s, JSON.parse(readFileSync(join(out, `${s}.json`), 'utf8'))]);
}

// Safe repairs alone cannot fix what needs the user's approval (re-parsing
// broken markup, unlinking, alt text): errors remain there by design.
const EXPECTED_ERRORS = new Set(['repaired-safe.epub']);
let failed = 0;
console.log('');
for (const [name, r] of reports) {
  const msgs = r.messages ?? [];
  const count = (sev) => msgs.filter((m) => m.severity === sev).reduce((n, m) => n + (m.locations?.length || 1), 0);
  const fatal = count('FATAL');
  const errors = count('ERROR');
  const warnings = count('WARNING');
  const expected = EXPECTED_ERRORS.has(name);
  const bad = fatal + errors > 0 && !expected;
  if (bad) failed++;
  console.log(`${bad ? '✗' : expected ? '·' : '✓'} ${name.padEnd(28)} ${fatal} fatal, ${errors} errors, ${warnings} warnings  (EPUB ${r.publication?.ePubVersion ?? '?'})`);
  for (const m of msgs.filter((m) => ['FATAL', 'ERROR', 'WARNING'].includes(m.severity)).slice(0, 8))
    console.log(`    ${m.severity} ${m.ID}: ${m.message}${m.locations?.[0] ? ` [${m.locations[0].path}${m.locations[0].line > 0 ? `:${m.locations[0].line}` : ''}]` : ''}`);
}
const version = reports[0]?.[1]?.checker?.checkerVersion;
console.log(`\nEPUBCheck ${version ?? ''}: ${reports.length - failed}/${reports.length} samples pass (· = errors expected: approval-only repairs not applied).`);
writeFileSync(join(out, 'summary.json'), JSON.stringify({ checker: version, results: reports.map(([n, r]) => ({ name: n, messages: (r.messages ?? []).filter((m) => m.severity !== 'USAGE' && m.severity !== 'INFO') })) }, null, 2));
process.exit(failed ? 1 : 0);
