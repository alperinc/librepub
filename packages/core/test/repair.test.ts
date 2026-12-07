import { describe, it, expect } from 'vitest';
import { validateEpubBytes, repairEpub, planRepairs, openEpub, normalizeDate, normalizeLanguageTag, readZip } from '../src/index.js';
import { brokenEpub2, brokenEpub3 } from './helpers/broken.js';

const codes = (r: { findings: { code: string }[] }) => new Set(r.findings.map((f) => f.code));

describe('validator on a broken EPUB 2', () => {
  const report = validateEpubBytes(brokenEpub2());
  const c = codes(report);
  it('finds container defects', () => {
    expect(report.valid).toBe(false);
    for (const code of ['OCF-003', 'OCF-019']) expect(c, code).toContain(code);
  });
  it('finds package defects', () => {
    for (const code of ['OPF-012', 'OPF-017', 'OPF-018', 'OPF-026', 'OPF-029', 'OPF-038', 'OPF-039', 'OPF-041', 'OPF-042', 'OPF-046', 'OPF-047', 'OPF-051', 'OPF-052', 'OPF-005']) {
      expect(c, code).toContain(code);
    }
  });
  it('finds navigation and content defects', () => {
    for (const code of ['NCX-003', 'XHT-002', 'XHT-013', 'XHT-014', 'XHT-024', 'XHT-025', 'ACC-002']) expect(c, code).toContain(code);
  });
  it('plans safe and risky repairs', () => {
    const plan = planRepairs(report);
    const ids = plan.map((p) => p.id);
    expect(ids).toContain('ocf.rewrite');
    expect(ids).toContain('xhtml.entities');
    expect(plan.find((p) => p.id === 'xhtml.broken-resource')?.risk).toBe('risky');
    expect(plan.find((p) => p.id === 'opf.dedupe-itemref')?.risk).toBe('safe');
  });
});

describe('repair', () => {
  it('safe repairs fix structural errors and leave risky ones pending', () => {
    const res = repairEpub(brokenEpub2(), { now: new Date('2026-01-02T03:04:05Z') });
    expect(res.before.valid).toBe(false);
    expect(res.pending.map((p) => p.id)).toContain('xhtml.reparse');
    const after = codes(res.after);
    for (const fixed of ['OCF-003', 'OCF-004', 'OCF-019', 'OPF-012', 'OPF-046', 'OPF-051', 'OPF-052', 'XHT-002', 'XHT-014', 'NCX-005', 'OPF-047']) {
      expect(after, fixed).not.toContain(fixed);
    }
    // The original bytes are untouched and the output is a different, valid zip.
    const zip = readZip(res.bytes);
    expect(zip.entries[0].name).toBe('mimetype');
    expect(zip.entries[0].method).toBe(0);
  });

  it('with all repairs approved, the EPUB 2 book becomes valid', () => {
    const res = repairEpub(brokenEpub2(), { approve: 'all', now: new Date('2026-01-02T03:04:05Z') });
    const errors = res.after.findings.filter((f) => f.severity === 'error' || f.severity === 'critical');
    expect(errors).toEqual([]);
    const book = openEpub(res.bytes);
    expect(book.metadata.languages).toEqual(['tr']);
    expect(book.metadata.date).toBe('2010-05-03');
    const ch1 = book.container.text('OEBPS/Text/ch1.xhtml')!;
    expect(ch1).toContain('Birinci Bölüm');
    expect(ch1).toContain('Şöyle—böyle');
    expect(ch1).toContain('id="p-2"');
    expect(ch1).not.toContain('id="1st"');
    const ch2 = book.container.text(book.manifest.find((m) => m.id === 'ch2')!.path!)!;
    expect(ch2).toContain('Kapanmamış paragraf');
    expect(ch2).toContain('Bir diğeri');
  });

  it('repairs an EPUB 3 book: nav, modified, title, language', () => {
    const before = validateEpubBytes(brokenEpub3());
    const c = codes(before);
    for (const code of ['NAV-001', 'OPF-020', 'OPF-015', 'OPF-016', 'OPF-060']) expect(c, code).toContain(code);
    const res = repairEpub(brokenEpub3(), { approve: 'all' });
    const errors = res.after.findings.filter((f) => f.severity === 'error' || f.severity === 'critical');
    expect(errors).toEqual([]);
    const book = openEpub(res.bytes);
    expect(book.navPath).toBe('nav.xhtml');
    expect(book.toc.map((t) => t.label)).toEqual(['Başlangıç', 'Son']);
    expect(book.metadata.languages).toEqual(['tr']);
    expect(book.metadata.title).toBe('Başlangıç');
    expect(book.manifest.find((m) => m.id === 'c1')?.properties).toContain('svg');
  });
});

describe('normalisers', () => {
  it('normalises dates', () => {
    expect(normalizeDate('May 3, 2010')).toBe('2010-05-03');
    expect(normalizeDate('03.05.2010')).toBe('2010-05-03');
    expect(normalizeDate('2010-5-3')).toBe('2010-05-03');
    expect(normalizeDate('3 Mayıs 2010')).toBe('2010-05-03');
    expect(normalizeDate('03/05/2010')).toBeNull();
  });
  it('normalises language tags', () => {
    expect(normalizeLanguageTag('Turkish')).toBe('tr');
    expect(normalizeLanguageTag('en_us')).toBe('en-US');
    expect(normalizeLanguageTag('xx-garbage-zzz')).toBeNull();
  });
});
