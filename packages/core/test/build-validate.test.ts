import { describe, it, expect } from 'vitest';
import { buildEpub, openEpub, validateEpubBytes, readZip, isValidIsbn } from '../src/index.js';
import { sampleBook } from './helpers/sample.js';

describe('EPUB builder', () => {
  it('builds a book that reopens with metadata, spine and toc intact', () => {
    const container = buildEpub(sampleBook());
    const bytes = container.toZip();
    const book = openEpub(bytes);
    expect(book.version).toBe('3.0');
    expect(book.metadata.title).toBe('Kayıp Şehir');
    expect(book.metadata.subtitle).toBe('Bir Deneme');
    expect(book.metadata.creators.map((c) => [c.name, c.role])).toEqual([['Ayşe Yılmaz', 'aut']]);
    expect(book.metadata.contributors.map((c) => [c.name, c.role])).toEqual([['Can Öz', 'trl']]);
    expect(book.metadata.series).toBe('Şehirler');
    expect(book.metadata.seriesIndex).toBe('2');
    expect(book.metadata.languages).toEqual(['tr']);
    expect(book.metadata.coverImageId).toBeTruthy();
    expect(book.spine.length).toBe(3);
    expect(book.toc.map((t) => t.label)).toEqual(['Birinci Bölüm', 'İkinci Bölüm']);
    expect(book.toc[0].children[0].label).toBe('Kısım');
    expect(book.drm.protected).toBe(false);
  });

  it('writes mimetype first and stored', () => {
    const bytes = buildEpub(sampleBook()).toZip();
    const zip = readZip(bytes);
    expect(zip.entries[0].name).toBe('mimetype');
    expect(zip.entries[0].method).toBe(0);
    expect(new TextDecoder().decode(bytes.subarray(30, 38))).toBe('mimetype');
  });

  it('produces a book with no validation errors', () => {
    const bytes = buildEpub(sampleBook()).toZip();
    const report = validateEpubBytes(bytes, { fileName: 'book.epub' });
    const problems = report.findings.filter((f) => f.severity !== 'info');
    expect(problems).toEqual([]);
    expect(report.valid).toBe(true);
    expect(report.stats.words).toBeGreaterThan(10);
  });

  it('validates ISBN checksums', () => {
    expect(isValidIsbn('9780306406157')).toBe(true);
    expect(isValidIsbn('0-306-40615-2')).toBe(true);
    expect(isValidIsbn('9780306406158')).toBe(false);
  });
});
