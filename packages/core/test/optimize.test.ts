import { describe, expect, it } from 'vitest';
import { optimizeEpub, stripJpegMetadata } from '../src/optimize/optimize.js';
import { Container } from '../src/epub/container.js';
import { openEpub } from '../src/epub/parse.js';
import { encodePng, decodePng, readPngChunks, writePngChunks } from '../src/image/png.js';
import { encodeUtf8 } from '../src/util/bytes.js';
import { validateEpubBytes } from '../src/validate/validate.js';
import { CONTAINER_XML } from './helpers/broken.js';

function exifApp1(orientation: number): number[] {
  // "Exif\0\0" + little-endian TIFF with one IFD entry (0x0112).
  const tiff = [0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0];
  const body = [...encodeUtf8('Exif'), 0, 0, ...tiff, ...new Array(200).fill(0x41)];
  return [0xff, 0xe1, ((body.length + 2) >> 8) & 255, (body.length + 2) & 255, ...body];
}

function jpeg(orientation: number | null): Uint8Array {
  const app0 = [0xff, 0xe0, 0, 16, ...encodeUtf8('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const com = [0xff, 0xfe, 0, 40, ...encodeUtf8('Created with SomeCamera 1.0, comments...').slice(0, 38)];
  const dqt = [0xff, 0xdb, 0, 67, 0, ...new Array(64).fill(1)];
  const sof = [0xff, 0xc0, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0];
  const sos = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0];
  return Uint8Array.from([0xff, 0xd8, ...app0, ...(orientation ? exifApp1(orientation) : []), ...com, ...dqt, ...sof, ...sos, 0x12, 0x34, 0x56, 0xff, 0xd9]);
}

function bloatedPng(): Uint8Array {
  const w = 120;
  const h = 80;
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set([(i % w) * 2, 40, 90, 255], i * 4);
  const plain = encodePng(px, w, h, 4, 0);
  const c = readPngChunks(plain)!;
  return writePngChunks([c[0], { type: 'tEXt', data: encodeUtf8('Software\0' + 'x'.repeat(300)) }, ...c.slice(1)]);
}

function testEpub(): Uint8Array {
  const dup = bloatedPng();
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:12345678-1234-4123-8123-123456789abc</dc:identifier>
    <dc:title>Optimize</dc:title>
    <dc:language>tr</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="a" href="img/a.png" media-type="image/png"/>
    <item id="b" href="img/b.png" media-type="image/png"/>
    <item id="j1" href="img/plain.jpg" media-type="image/jpeg"/>
    <item id="j6" href="img/rotated.jpg" media-type="image/jpeg"/>
    <item id="unused" href="img/unused.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`;
  const xhtml = (body: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="tr" lang="tr"><head><title>T</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body>${body}</body></html>`;
  const files: [string, Uint8Array | string][] = [
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', CONTAINER_XML],
    ['OEBPS/content.opf', opf],
    ['OEBPS/nav.xhtml', xhtml('<nav epub:type="toc"><ol><li><a href="c1.xhtml">Bir</a></li></ol></nav>')],
    ['OEBPS/c1.xhtml', xhtml('<h1 class="title">Bir</h1><p class="lead">Metin.</p><img src="img/a.png" alt="A"/><img src="img/b.png" alt="B"/><img src="img/plain.jpg" alt="J"/><img src="img/rotated.jpg" alt="R"/>')],
    ['OEBPS/style.css', '/* Ana stil dosyası — uzun bir açıklama */\n.title {  font-weight: bold;  }\n\n.lead { margin: 0 }\n.never-used { color: red }\n'],
    ['OEBPS/img/a.png', dup],
    ['OEBPS/img/b.png', dup.slice()],
    ['OEBPS/img/plain.jpg', jpeg(1)],
    ['OEBPS/img/rotated.jpg', jpeg(6)],
    ['OEBPS/img/unused.png', encodePng(new Uint8Array(16), 2, 2)],
    ['OEBPS/.DS_Store', new Uint8Array(64)],
  ];
  return Container.fromEntries(files.map(([p, d]) => [p, typeof d === 'string' ? encodeUtf8(d) : d])).toZip({ level: 0 });
}

describe('JPEG metadata removal', () => {
  it('drops EXIF with orientation 1 and comments, keeps rotated EXIF', () => {
    const a = jpeg(1);
    const ra = stripJpegMetadata(a).data;
    expect(ra.length).toBeLessThan(a.length);
    expect(Array.from(ra.subarray(-5))).toEqual([0x12, 0x34, 0x56, 0xff, 0xd9]);
    const b = jpeg(6);
    const rb = stripJpegMetadata(b).data;
    expect(rb.length).toBe(b.length - 42); // only the comment segment goes
  });
});

describe('EPUB optimizer', () => {
  it('applies safe optimizations losslessly and reports them', async () => {
    const src = testEpub();
    const copy = src.slice();
    const r = await optimizeEpub(src);
    expect(Array.from(src)).toEqual(Array.from(copy)); // input untouched
    expect(r.after).toBeLessThan(r.before);
    expect(r.saved).toBe(r.before - r.after);
    const ids = new Set(r.actions.map((a) => a.id));
    for (const id of ['junk', 'png', 'jpeg-metadata', 'dedupe', 'css-minify']) expect(ids.has(id)).toBe(true);
    expect(ids.has('css-unused')).toBe(false); // risky: off by default
    expect(ids.has('unused')).toBe(false);
    const book = openEpub(r.bytes);
    // Duplicate merged and the reference rewritten.
    expect(book.manifest.some((m) => m.href === 'img/b.png')).toBe(false);
    expect(book.container.text('OEBPS/c1.xhtml')).toContain('src="img/a.png" alt="B"');
    // Pixels identical after PNG recompression.
    const before = decodePng(openEpub(src).container.get('OEBPS/img/a.png')!)!;
    const after = decodePng(book.container.get('OEBPS/img/a.png')!)!;
    expect(Array.from(after.data)).toEqual(Array.from(before.data));
    // Rotated JPEG keeps its orientation segment.
    expect(Array.from(book.container.get('OEBPS/img/rotated.jpg')!).includes(0xe1)).toBe(true);
    expect(book.container.has('OEBPS/.DS_Store')).toBe(false);
    expect(r.validation.newErrors).toEqual([]);
    expect(validateEpubBytes(r.bytes).findings.filter((f) => f.severity === 'error' || f.severity === 'critical')).toEqual([]);
  });

  it('runs risky steps only when asked', async () => {
    const r = await optimizeEpub(testEpub(), { removeUnusedResources: true, removeUnusedCssRules: true, profile: 'kobo' });
    const ids = r.actions.map((a) => a.id);
    expect(ids).toContain('css-unused');
    expect(ids).toContain('unused');
    expect(r.actions.filter((a) => a.risk === 'risky').every((a) => ['css-unused', 'unused'].includes(a.id))).toBe(true);
    const book = openEpub(r.bytes);
    expect(book.container.text('OEBPS/style.css')).not.toContain('never-used');
    expect(book.container.text('OEBPS/style.css')).toContain('.title');
    expect(book.manifest.some((m) => m.id === 'unused')).toBe(false);
    expect(r.recommendations.some((x) => /KEPUB/.test(x))).toBe(true);
    expect(r.validation.newErrors).toEqual([]);
  });

  it('treats options given as undefined as their defaults', async () => {
    const r = await optimizeEpub(testEpub(), { profile: undefined, removeUnusedResources: undefined, removeFonts: undefined });
    expect(r.actions.some((a) => a.risk === 'risky')).toBe(false);
    expect(r.validation.newErrors).toEqual([]);
  });

  it('uses an injected resizer for lossy downscaling', async () => {
    const calls: number[] = [];
    const r = await optimizeEpub(testEpub(), {
      profile: 'kindle',
      resizeImages: true,
      resizer: async (d, mt, w, h) => {
        calls.push(w, h);
        return null; // images in the fixture are already small: never called
      },
    });
    expect(calls).toEqual([]);
    expect(r.actions.some((a) => a.id === 'resize')).toBe(false);
  });
});
