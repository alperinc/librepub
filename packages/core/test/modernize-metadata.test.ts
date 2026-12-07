import { describe, it, expect } from 'vitest';
import { modernizeEpub, openEpub, validateEpubBytes, writeMetadata, buildEpub, authorsOf, translatorsOf } from '../src/index.js';
import { validEpub2 } from './helpers/broken.js';
import { sampleBook, PNG_1x1 } from './helpers/sample.js';

describe('modernize', () => {
  it('a clean EPUB 2 validates without errors before upgrading', () => {
    const r = validateEpubBytes(validEpub2());
    expect(r.findings.filter((f) => f.severity === 'error' || f.severity === 'critical')).toEqual([]);
  });

  it('upgrades EPUB 2 to a valid EPUB 3 keeping metadata and toc', () => {
    const res = modernizeEpub(validEpub2(), { now: new Date('2026-03-04T05:06:07Z') });
    expect(res.fromVersion).toBe('2.0');
    const errors = res.after.findings.filter((f) => f.severity === 'error' || f.severity === 'critical');
    expect(errors).toEqual([]);
    const book = openEpub(res.bytes);
    expect(book.version).toBe('3.0');
    expect(book.navPath).toBe('OEBPS/nav.xhtml');
    expect(book.ncxPath).toBe('OEBPS/toc.ncx');
    expect(book.toc.map((t) => t.label)).toEqual(['Birinci', 'İkinci']);
    expect(book.metadata.modified).toBe('2026-03-04T05:06:07Z');
    expect(authorsOf(book.metadata).map((a) => [a.name, a.fileAs])).toEqual([['Ali Kaya', 'Kaya, Ali']]);
    expect(translatorsOf(book.metadata).map((a) => a.name)).toEqual(['Zeynep Ak']);
    expect(book.metadata.series).toBe('Eskiler');
    expect(book.metadata.seriesIndex).toBe('3');
    expect(book.metadata.uniqueIdentifier).toBe('urn:uuid:0f8fad5b-d9cb-469f-a165-70867728950e');
    expect(book.metadata.identifiers.find((i) => i.scheme === 'isbn')?.value).toBe('urn:isbn:9780306406157');
    expect(book.manifest.find((m) => m.id === 'cover-img')?.properties).toContain('cover-image');
    const opf = book.container.text(book.opfPath)!;
    expect(opf).not.toMatch(/opf:role|opf:file-as|opf:scheme|opf:event/);
    const nav = book.container.text(book.navPath!)!;
    expect(nav).toContain('epub:type="landmarks"');
    expect(nav).toContain('epub:type="bodymatter"');
    const c1 = book.container.text('OEBPS/c1.xhtml')!;
    expect(c1).toContain('<!DOCTYPE html>');
    expect(c1).toContain('Birinci Bölüm');
    // EPUB 3 has no <big>: it always becomes a styled span.
    expect(c1).not.toContain('<big');
    expect(c1).toContain('font-size: larger');
    expect(res.after.valid).toBe(true);
    // The ncx uid must still match after the identifier became a URN.
    expect(res.after.findings.find((f) => f.code === 'NCX-005')).toBeUndefined();
  });

  it('can keep obsolete elements when asked, and adds accessibility metadata', () => {
    const res = modernizeEpub(validEpub2(), { replaceObsoleteElements: false, addAccessibilityMetadata: true });
    const book = openEpub(res.bytes);
    const c1 = book.container.text('OEBPS/c1.xhtml')!;
    expect(c1).toContain('<big>');
    expect(res.after.findings.find((f) => f.code === 'XHT-015')?.severity).toBe('error');
    expect(res.after.findings.find((f) => f.code === 'ACC-010')).toBeUndefined();
  });
});

describe('metadata editor', () => {
  it('writes EPUB 3 metadata and keeps the book valid', () => {
    const book = openEpub(buildEpub(sampleBook()).toZip());
    const res = writeMetadata(book, {
      title: 'Yeni Başlık',
      subtitle: null,
      authors: [{ name: 'Orhan Deniz', fileAs: 'Deniz, Orhan' }, { name: 'Elif Su' }],
      translators: [],
      publisher: 'Yeni Yayınevi',
      isbn: '0-306-40615-2',
      series: 'Yeni Seri',
      seriesIndex: '7',
      subjects: ['Tarih'],
      language: 'tr-TR',
      cover: { data: PNG_1x1 },
    }, new Date('2026-05-05T00:00:00Z'));
    expect(res.warnings).toEqual([]);
    const re = openEpub(book.container.toZip());
    expect(re.metadata.title).toBe('Yeni Başlık');
    expect(re.metadata.subtitle).toBeUndefined();
    expect(authorsOf(re.metadata).map((a) => a.name)).toEqual(['Orhan Deniz', 'Elif Su']);
    expect(translatorsOf(re.metadata)).toEqual([]);
    expect(re.metadata.series).toBe('Yeni Seri');
    expect(re.metadata.seriesIndex).toBe('7');
    expect(re.metadata.subjects).toEqual(['Tarih']);
    expect(re.metadata.languages).toEqual(['tr-TR']);
    expect(re.metadata.identifiers.some((i) => i.value === 'urn:isbn:0306406152')).toBe(true);
    expect(re.metadata.modified).toBe('2026-05-05T00:00:00Z');
    const v = validateEpubBytes(book.container.toZip());
    expect(v.findings.filter((f) => f.severity === 'error' || f.severity === 'critical')).toEqual([]);
  });

  it('writes EPUB 2 metadata with opf attributes', () => {
    const book = openEpub(validEpub2());
    writeMetadata(book, { authors: [{ name: 'Yeni Yazar', fileAs: 'Yazar, Yeni' }], series: 'S', seriesIndex: '1' });
    const opf = book.container.text(book.opfPath)!;
    expect(opf).toMatch(/opf:role="aut"/);
    expect(opf).toMatch(/opf:file-as="Yazar, Yeni"/);
    expect(opf).toContain('calibre:series');
    expect(opf).not.toContain('belongs-to-collection');
    const v = validateEpubBytes(book.container.toZip());
    expect(v.findings.filter((f) => f.severity === 'error' || f.severity === 'critical')).toEqual([]);
  });
});
