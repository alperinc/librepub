import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { convertBook, targetsFor, TARGETS, UnsupportedConversionError, type TargetFormat } from '../src/convert/convert.js';
import { exportDocx } from '../src/convert/to-docx.js';
import { importDocx } from '../src/convert/from-docx.js';
import { detectFormat } from '../src/convert/detect.js';
import { buildEpub } from '../src/epub/build.js';
import { readZip } from '../src/zip/zip.js';
import { parseXml } from '../src/xml/dom.js';
import { decodeUtf8, encodeUtf8 } from '../src/util/bytes.js';
import { blockText } from '../src/doc/model.js';
import { sampleBook } from './helpers/sample.js';
import { sampleDocx } from './helpers/docx.js';
import { sampleBookPdf, STANDARD_FONTS } from './helpers/pdf.js';

const require = createRequire(import.meta.url);
const LIT = dirname(require.resolve('@expo-google-fonts/literata/package.json'));
const regular = readFileSync(join(LIT, '400Regular', 'Literata_400Regular.ttf'));
const NOW = new Date('2026-03-04T05:06:07Z');

describe('DOCX writer', () => {
  it('writes a well-formed package that reads back with structure intact', () => {
    const r = exportDocx(sampleBook(), { now: NOW });
    const zip = readZip(r.bytes);
    const names = zip.entries.map((e) => e.name);
    for (const n of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/footnotes.xml', 'word/_rels/document.xml.rels', 'docProps/core.xml']) expect(names).toContain(n);
    for (const e of zip.entries) if (e.name.endsWith('.xml') || e.name.endsWith('.rels')) expect(parseXml(decodeUtf8(e.data!)).problems.filter((p) => p.level !== 'warning'), e.name).toEqual([]);
    expect(detectFormat(r.bytes, 'x.docx').format).toBe('docx');
    const back = importDocx(r.bytes);
    expect(back.meta.title).toBe('Kayıp Şehir');
    expect(back.meta.language).toBe('tr');
    const titles = back.chapters.map((c) => c.title);
    expect(titles).toEqual(expect.arrayContaining(['Birinci Bölüm', 'İkinci Bölüm']));
    const all = back.chapters.flatMap((c) => [...c.blocks, ...c.notes.flatMap((n) => n.c)]).map(blockText).join('\n');
    expect(all).toContain('Güçlü & <özel> karakterler.');
    expect(all).toContain('Dipnot metni.');
    expect(JSON.stringify(back.chapters)).toContain('"t":"noteref"');
    expect(JSON.stringify(back.chapters)).toContain('"t":"strong"');
    expect(back.chapters.some((c) => c.blocks.some((b) => b.t === 'list' && b.ordered))).toBe(true);
  });
});

describe('conversion matrix', () => {
  const sources: [string, () => Uint8Array | Promise<Uint8Array>, string][] = [
    ['epub', () => buildEpub(sampleBook()).toZip(), 'book.epub'],
    ['docx', () => sampleDocx(), 'book.docx'],
    ['markdown', () => encodeUtf8('---\ntitle: Deneme\nlang: tr\n---\n\n# Bir\n\nŞehrin **ışıkları** söndü.[^1]\n\n[^1]: Not.\n\n# İki\n\nSon.\n'), 'book.md'],
    ['txt', () => encodeUtf8('BÖLÜM 1\n\nŞehrin ışıkları söndü.\n\nBÖLÜM 2\n\nSon.\n'), 'book.txt'],
    ['html', () => encodeUtf8('<!DOCTYPE html><html lang="tr"><head><title>Deneme</title></head><body><h1>Bir</h1><p>Şehrin ışıkları söndü.</p><h1>İki</h1><p>Son.</p></body></html>'), 'book.html'],
    ['pdf', () => sampleBookPdf(), 'book.pdf'],
  ];
  const targets = Object.keys(TARGETS) as TargetFormat[];

  for (const [name, make, fileName] of sources) {
    it(`converts ${name} to every target`, async () => {
      const input = await make();
      for (const to of targetsFor(detectFormat(input, fileName).format)) {
        const r = await convertBook(input, to, { fileName, now: NOW, typeset: { fonts: { regular } }, pdf: { standardFontDataUrl: STANDARD_FONTS } });
        expect(r.bytes.length, `${name} → ${to}`).toBeGreaterThan(20);
        expect(r.route[0]).toBe(name);
        expect(r.route[r.route.length - 1]).toBe(to === 'markdown' && r.fileName.endsWith('.zip') ? 'zip' : to);
        const back = detectFormat(r.bytes, r.fileName).format;
        const expected: Record<TargetFormat, string[]> = { epub: ['epub'], kepub: ['kepub'], azw3: ['azw3'], mobi: ['mobi'], pdf: ['pdf'], txt: ['txt', 'markdown'], markdown: ['markdown', 'txt', 'zip'], html: ['html'], docx: ['docx'] };
        expect(expected[to], `${name} → ${to} detected as ${back}`).toContain(back);
        if (r.validation) expect(r.validation.findings.filter((f) => f.severity === 'error' || f.severity === 'critical'), `${name} → ${to}`).toEqual([]);
      }
    }, 120_000);
  }

  it('lists targets and refuses what it cannot do', async () => {
    expect(targetsFor('epub')).not.toContain('epub');
    expect(targetsFor('pdf')).toContain('epub');
    expect(targetsFor('rtf')).toEqual([]);
    await expect(convertBook(encodeUtf8('{\\rtf1 x}'), 'epub')).rejects.toBeInstanceOf(UnsupportedConversionError);
    await expect(convertBook(buildEpub(sampleBook()).toZip(), 'pdf')).rejects.toThrow(/font/);
  });

  it('restores text on the way when asked', async () => {
    const misread = (s: string) => new TextDecoder('windows-1252').decode(new TextEncoder().encode(s));
    const sentence = 'Çocuklar şehrin ışıklarına baktı. Öğretmen güldü.';
    const txt = encodeUtf8(`BÖLÜM 1\n\n${misread(sentence)}\n`);
    const r = await convertBook(txt, 'html', { fileName: 'book.txt', restore: true, language: 'tr' });
    expect(r.route).toEqual(['txt', 'ir', 'restore', 'html']);
    expect(decodeUtf8(r.bytes)).toContain(sentence);
    expect(r.restoreReport!.byRule.mojibake).toBeGreaterThan(5);
    // Without the option the text goes through as it is.
    expect(decodeUtf8((await convertBook(txt, 'html', { fileName: 'book.txt' })).bytes)).toContain(misread(sentence));
    // EPUB sources are restored in place, then converted.
    const b = sampleBook();
    b.chapters[0].blocks[1] = { t: 'p', c: [{ t: 'text', v: misread(sentence) }] };
    const k = await convertBook(buildEpub(b).toZip(), 'kepub', { fileName: 'b.epub', restore: { accept: [] }, now: NOW });
    expect(k.route).toEqual(['epub', 'restore', 'kepub']);
    expect(k.validation!.findings.filter((f) => f.severity === 'error' || f.severity === 'critical')).toEqual([]);
    const zip = readZip(k.bytes);
    const text = zip.entries.filter((e) => e.name.endsWith('.xhtml')).map((e) => decodeUtf8(e.data!).replace(/<[^>]+>/g, '')).join('\n');
    expect(text).toContain(sentence);
  });

  it('keeps the original bytes untouched', async () => {
    const epub = buildEpub(sampleBook()).toZip();
    const copy = epub.slice();
    await convertBook(epub, 'azw3', { now: NOW });
    await convertBook(epub, 'kepub', { now: NOW });
    expect(Array.from(epub)).toEqual(Array.from(copy));
  });
});
