import { describe, expect, it } from 'vitest';
import { palmdocCompress, palmdocDecompress, huffcdicReader, trailingSize, readVwi, writeVwi } from '../src/mobi/compression.js';
import { readIndex, writeIndex } from '../src/mobi/indx.js';
import { epubToAzw3, irToMobi } from '../src/convert/to-mobi.js';
import { mobiToIr, inspectMobi, readPalmDb, MobiFormatError } from '../src/convert/from-mobi.js';
import { DrmProtectedError } from '../src/convert/from-epub.js';
import { buildEpub } from '../src/epub/build.js';
import { validateEpubBytes } from '../src/validate/validate.js';
import { detectFormat } from '../src/convert/detect.js';
import { blockText, type BookDoc, type Block } from '../src/doc/model.js';
import { encodeUtf8, decodeUtf8 } from '../src/util/bytes.js';
import { sampleBook } from './helpers/sample.js';

const NOW = new Date('2026-01-02T03:04:05Z');

function text(book: BookDoc): string {
  const all = (bs: Block[]): string => bs.map(blockText).join('\n');
  return book.chapters.map((c) => all(c.blocks) + '\n' + c.notes.map((n) => all(n.c)).join('\n')).join('\n');
}

/** A long Turkish book so text crosses many 4096-byte records (and splits multibyte characters). */
function longBook(): BookDoc {
  const b = sampleBook();
  const para = 'Çığ düşmüş dağların ötesinde, ılık rüzgârın getirdiği şarkıyı dinleyen İsmail Öğretmen gülümsedi. ';
  for (let i = 0; i < 6; i++) {
    b.chapters.push({
      id: `long${i}`,
      title: `Bölüm ${i + 3}`,
      blocks: [{ t: 'h', level: 1, c: [{ t: 'text', v: `Bölüm ${i + 3}` }] }, ...Array.from({ length: 30 }, (_, k) => ({ t: 'p' as const, c: [{ t: 'text' as const, v: `${k}. ${para.repeat(3)}` }] }))],
      notes: [],
    });
  }
  return b;
}

describe('PalmDOC and HUFF/CDIC', () => {
  it('round-trips PalmDOC compression on text and binary data', () => {
    const samples = [
      encodeUtf8('Şehrin ışıkları söndü. '.repeat(200)),
      Uint8Array.from({ length: 4096 }, (_, i) => (i * 131 + (i >> 3)) & 255),
      encodeUtf8('a b c d e f   x'),
      new Uint8Array(0),
      Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0x80, 0xc0, 0xff, 0x20, 0x41]),
    ];
    for (const s of samples) {
      const c = palmdocCompress(s);
      expect(Array.from(palmdocDecompress(c))).toEqual(Array.from(s));
    }
    const repetitive = encodeUtf8('tekrar '.repeat(500));
    expect(palmdocCompress(repetitive).length).toBeLessThan(repetitive.length / 3);
  });

  it('guards against corrupt back-references and expansion bombs', () => {
    expect(() => palmdocDecompress(Uint8Array.from([0x80, 0x09]))).toThrow(MobiFormatError);
    const bomb = new Uint8Array(4000);
    bomb[0] = 0x61;
    for (let i = 1; i < bomb.length; i += 2) {
      bomb[i] = 0x80;
      bomb[i + 1] = 0x0f; // distance 1, length 10
    }
    expect(() => palmdocDecompress(bomb, 4096)).toThrow(/size limit/);
  });

  it('decodes a hand-built HUFF/CDIC stream', () => {
    const huff = new Uint8Array(24 + 1024 + 256);
    const dv = new DataView(huff.buffer);
    huff.set(encodeUtf8('HUFF'));
    dv.setUint32(4, 24);
    dv.setUint32(8, 24);
    dv.setUint32(12, 24 + 1024);
    for (let i = 0; i < 256; i++) dv.setUint32(24 + i * 4, 1 | 0x80 | (1 << 8)); // 1-bit codes: '1' → 0, '0' → 1
    const cdic = new Uint8Array(16 + 4 + 4 + 3);
    const cv = new DataView(cdic.buffer);
    cdic.set(encodeUtf8('CDIC'));
    cv.setUint32(4, 16);
    cv.setUint32(8, 2);
    cv.setUint32(12, 1);
    cv.setUint16(16, 4);
    cv.setUint16(18, 8);
    cdic.set([0x80, 0x02, 0x61, 0x62], 20); // "ab"
    cdic.set([0x80, 0x01, 0x63], 24); // "c"
    const unpack = huffcdicReader(huff, [cdic]);
    expect(decodeUtf8(unpack(Uint8Array.of(0b10010000)))).toBe('abccabcccc');
  });

  it('measures trailing entries', () => {
    // Multibyte only: two trailing bytes plus the count byte.
    expect(trailingSize(Uint8Array.from([1, 2, 3, 0xaa, 0xbb, 2]), 1)).toBe(3);
    // One TBS entry of size 3 (backward VWI 0x83) then multibyte with zero extra bytes.
    expect(trailingSize(Uint8Array.from([1, 2, 3, 0, 9, 9, 0x83]), 3)).toBe(4);
    for (const v of [0, 1, 127, 128, 16383, 1 << 20]) expect(readVwi(Uint8Array.from(writeVwi(v)), 0)[0]).toBe(v);
  });
});

describe('INDX records', () => {
  it('round-trips an index with multi-value tags and CNCX strings', () => {
    const recs = writeIndex(
      [
        { tag: 1, valuesPerEntry: 1, mask: 1 },
        { tag: 3, valuesPerEntry: 1, mask: 2 },
        { tag: 6, valuesPerEntry: 2, mask: 12 },
      ],
      Array.from({ length: 300 }, (_, i) => ({
        ident: String(i).padStart(4, '0'),
        tags: [
          [1, [i * 1000]],
          [3, [0]],
          [6, [i, i * 7]],
        ] as [number, number[]][],
      })),
      [encodeUtf8('Bölüm başlığı')],
    );
    const idx = readIndex(recs, 0);
    expect(idx.entries).toHaveLength(300);
    expect(idx.entries[299].ident).toBe('0299');
    expect(idx.entries[299].tags.get(1)).toEqual([299000]);
    expect(idx.entries[42].tags.get(6)).toEqual([42, 294]);
    expect(idx.cncx(0)).toBe('Bölüm başlığı');
  });
});

describe('AZW3 (KF8) writer and reader', () => {
  it('converts EPUB → AZW3 and reads it back', () => {
    const epub = buildEpub(longBook()).toZip();
    const azw3 = epubToAzw3(epub, { now: NOW });
    expect(detectFormat(azw3.bytes, 'x.azw3').format).toBe('azw3');
    const info = inspectMobi(azw3.bytes);
    expect(info).toMatchObject({ format: 'azw3', drm: false, compression: 'palmdoc', encoding: 'utf-8', version: 8 });
    expect(info.textRecords).toBeGreaterThan(10);
    const { book, report } = mobiToIr(azw3.bytes);
    expect(report.source).toBe('kf8');
    expect(report.chapterSource).toBe('ncx');
    expect(book.meta.title).toBe('Kayıp Şehir');
    expect(book.meta.creators.filter((c) => c.role === 'aut').map((c) => c.name)).toEqual(['Ayşe Yılmaz']);
    expect(book.meta.language).toBe('tr');
    expect(book.meta.isbn).toBe('9780306406157');
    expect(book.meta.publisher).toBe('Örnek Yayınları');
    const t = text(book);
    expect(t).toContain('Şehrin ışıkları söndü.');
    expect(t).toContain('Güçlü & <özel> karakterler.');
    // Multibyte characters split across record boundaries survive.
    expect(t.match(/Çığ düşmüş dağların ötesinde, ılık rüzgârın/g)!.length).toBe(6 * 30 * 3);
    expect(t).not.toContain('�');
    expect(book.chapters.map((c) => c.title)).toEqual(expect.arrayContaining(['Birinci Bölüm', 'İkinci Bölüm', 'Bölüm 8']));
    // Images and cover.
    expect(book.resources.length).toBeGreaterThanOrEqual(1);
    expect(book.cover).toBeDefined();
    expect(book.chapters.some((c) => c.blocks.some((b) => b.t === 'figure'))).toBe(true);
    // The cross-file link to "#son" resolves to the exact paragraph, and the footnote is linked.
    const json = JSON.stringify(book.chapters);
    const target = /"href":"#(kf8-p\d+-son)"/.exec(json)?.[1];
    expect(target).toBeDefined();
    expect(json).toContain(`"id":"${target}"`);
    expect(book.chapters[1].notes.map((n) => text({ ...book, chapters: [{ ...book.chapters[1], blocks: [], notes: [n] }] }).trim())).toEqual(['Dipnot metni.']);
    expect(json).toContain('"t":"noteref"');
    // And the result builds a valid EPUB again.
    const again = buildEpub(book).toZip();
    const v = validateEpubBytes(again);
    expect(v.findings.filter((f) => f.severity === 'error' || f.severity === 'critical')).toEqual([]);
  });

  it('writes a well-formed PalmDB', () => {
    const r = epubToAzw3(buildEpub(sampleBook()).toZip(), { now: NOW });
    const db = readPalmDb(r.bytes);
    expect(db.type).toBe('BOOKMOBI');
    expect(db.records).toHaveLength(r.records);
    expect(Array.from(db.records[db.records.length - 1])).toEqual([0xe9, 0x8e, 0x0d, 0x0a]);
    expect(decodeUtf8(db.records[db.records.length - 4].subarray(0, 4))).toBe('FDST');
  });
});

describe('MOBI 6 writer and reader', () => {
  it('converts IR → MOBI and reads it back with links, notes and images', () => {
    const src = longBook();
    const mobi = irToMobi(src, { now: NOW });
    expect(detectFormat(mobi.bytes, 'x.mobi').format).toBe('mobi');
    const info = inspectMobi(mobi.bytes);
    expect(info).toMatchObject({ format: 'mobi', version: 6, hasKf8: false });
    const { book, report } = mobiToIr(mobi.bytes);
    expect(report.source).toBe('mobi6');
    expect(report.chapterSource).toBe('ncx');
    expect(book.chapters.map((c) => c.title).slice(0, 2)).toEqual(['Birinci Bölüm', 'İkinci Bölüm']);
    expect(book.chapters).toHaveLength(8);
    const t = text(book);
    expect(t).toContain('Güçlü & <özel> karakterler.');
    expect(t.match(/Çığ düşmüş/g)!.length).toBe(6 * 30 * 3);
    // filepos link to "#son" lands on the target paragraph's anchor.
    const json = JSON.stringify(book.chapters);
    const href = /"href":"#(fp\d+)"/.exec(json)?.[1];
    expect(href).toBeDefined();
    expect(json).toContain(`"id":"${href}"`);
    expect(book.cover).toBeDefined();
    expect(book.resources.every((r) => r.mediaType === 'image/png')).toBe(true);
  });

  it('refuses DRM-protected books', () => {
    const mobi = irToMobi(sampleBook(), { now: NOW }).bytes.slice();
    const db = readPalmDb(mobi);
    const rec0Offset = db.records[0].byteOffset - mobi.byteOffset;
    mobi[rec0Offset + 13] = 2; // encryption type: Mobipocket
    expect(inspectMobi(mobi).drm).toBe(true);
    expect(() => mobiToIr(mobi)).toThrow(DrmProtectedError);
  });

  it('rejects truncated files', () => {
    const mobi = irToMobi(sampleBook(), { now: NOW }).bytes;
    expect(() => mobiToIr(mobi.subarray(0, 60))).toThrow(MobiFormatError);
  });
});
