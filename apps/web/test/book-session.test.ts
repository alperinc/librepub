import { describe, expect, it } from 'vitest';
import { buildEpub, openEpub, validateEpubBytes } from '@librepub/core';
import { sampleBook } from '../../../packages/core/test/helpers/sample';
import { validEpub2 } from '../../../packages/core/test/helpers/broken';
import { BookSession } from '../src/lib/book-session';

const epub3 = () => buildEpub(sampleBook()).toZip();
const errors = (b: Uint8Array) => {
  const r = validateEpubBytes(b);
  return r.findings.filter((f) => f.severity === 'error' || f.severity === 'critical').map((f) => `${f.code} ${f.message}`);
};

describe('BookSession', () => {
  it('adds, reorders and deletes chapters and keeps the book valid', () => {
    const s = new BookSession(epub3());
    const before = s.chapters().map((c) => c.path);
    const path = s.addChapter('Epilog');
    expect(s.chapters().map((c) => c.path)).toEqual([...before, path]);
    expect(s.flatToc().some((e) => e.href === path && e.label === 'Epilog')).toBe(true);
    expect(errors(s.toZip())).toEqual([]);

    s.moveChapter(s.chapters().length - 1, 0);
    expect(s.chapters()[0].path).toBe(path);
    expect(openEpub(s.toZip()).spine[0].idref).toBe(s.chapters()[0].id);

    s.deleteFile(path);
    expect(s.chapters().map((c) => c.path)).toEqual(before);
    expect(s.flatToc().some((e) => e.href === path)).toBe(false);
    expect(s.container.has(path)).toBe(false);
    expect(errors(s.toZip())).toEqual([]);
  });

  it('undoes and redoes every kind of change exactly', () => {
    const s = new BookSession(epub3());
    const original = s.chapters().map((c) => c.path);
    const ch = original[1];
    const text = s.read(ch);
    s.write(ch, text.replace('söndü', 'yandı'));
    s.addChapter('Ek');
    s.moveChapter(0, 1);
    expect(s.history()).toHaveLength(3);
    s.undo();
    s.undo();
    s.undo();
    expect(s.read(ch)).toBe(text);
    expect(s.chapters().map((c) => c.path)).toEqual(original);
    expect(s.canUndo).toBe(false);
    s.redo();
    expect(s.read(ch)).toContain('yandı');
    s.redo();
    expect(s.chapters()).toHaveLength(original.length + 1);
    // A new change clears the redo stack.
    s.write(ch, 'x');
    expect(s.canRedo).toBe(false);
  });

  it('merges quick consecutive edits of one file into one step', () => {
    const s = new BookSession(epub3());
    const ch = s.chapters()[1].path;
    const t0 = s.read(ch);
    s.write(ch, t0 + ' ');
    s.write(ch, t0 + '  ');
    s.write(ch, t0 + '   ');
    expect(s.history()).toHaveLength(1);
    s.undo();
    expect(s.read(ch)).toBe(t0);
  });

  it('replaces in text only, with regex groups, and never inside markup', () => {
    const s = new BookSession(epub3());
    const ch = s.chapters()[1].path;
    expect(s.countMatches('ışıklar')).toBe(1);
    const r = s.replaceAll('(ı)şıkları', '$1ŞIKLARI', { regex: true, matchCase: true });
    expect(r).toEqual({ count: 1, files: 1 });
    expect(s.read(ch)).toContain('ıŞIKLARI');
    // "section" appears only in markup: nothing changes and no history entry is added.
    const n = s.history().length;
    expect(s.replaceAll('section', 'X')).toEqual({ count: 0, files: 0 });
    expect(s.history()).toHaveLength(n);
    expect(s.read(ch)).toContain('<section');
    expect(() => s.replaceAll('(', 'x', { regex: true })).toThrow();
    expect(errors(s.toZip())).toEqual([]);
  });

  it('edits the table of contents in the nav document and the NCX', () => {
    const s = new BookSession(epub3());
    const flat = s.flatToc();
    const edited = flat.map((e, i) => (i === 0 ? { ...e, label: 'Önsöz' } : { ...e, depth: Math.min(e.depth, 1) }));
    s.saveToc(edited);
    expect(s.flatToc()[0].label).toBe('Önsöz');
    const book = openEpub(s.toZip());
    expect(book.toc[0].label).toBe('Önsöz');
    if (book.ncxPath) expect(book.container.text(book.ncxPath)).toContain('Önsöz');
    // Landmarks survive the rewrite.
    const nav = book.container.text(book.navPath!)!;
    if (s.read(s.book.navPath!).includes('landmarks')) expect(nav).toContain('landmarks');
    expect(errors(s.toZip())).toEqual([]);
    // Rebuild from headings.
    expect(s.headingToc().length).toBeGreaterThan(0);
  });

  it('adds images and fonts, sets the cover and deletes resources', () => {
    const s = new BookSession(epub3());
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const img = s.addResource('Yeni Kapak.png', png);
    expect(img).toMatch(/Yeni_Kapak\.png$/);
    expect(s.files().find((f) => f.path === img)?.kind).toBe('image');
    s.setCover(img);
    expect(s.coverPath()).toBe(img);
    expect(openEpub(s.toZip()).metadata.coverImageId).toBe(s.files().find((f) => f.path === img)!.id);
    const font = s.addResource('kitap.ttf', new Uint8Array([0, 1, 0, 0, 0, 0]));
    expect(s.files().find((f) => f.path === font)?.kind).toBe('font');
    s.deleteFile(font);
    expect(s.container.has(font)).toBe(false);
    expect(() => s.addResource('virus.exe', new Uint8Array(1))).toThrow(/Unsupported/);
    expect(errors(s.toZip())).toEqual([]);
  });

  it('works on EPUB 2 books (NCX only)', () => {
    const s = new BookSession(validEpub2());
    const p = s.addChapter('Yeni');
    const book = openEpub(s.toZip());
    expect(book.container.text(book.ncxPath!)).toContain('Yeni');
    expect(s.chapters().some((c) => c.path === p)).toBe(true);
    expect(errors(s.toZip())).toEqual([]);
  });
});

describe('slugify', () => {
  it('transliterates Turkish letters for chapter file names', async () => {
    const { slugify } = await import('../src/lib/book-session');
    expect(slugify('Üçüncü Bölüm')).toBe('ucuncu-bolum');
    expect(slugify('Işık ve Gölge')).toBe('isik-ve-golge');
    expect(slugify('Café déjà vu')).toBe('cafe-deja-vu');
    expect(slugify('***')).toBe('chapter');
  });
});
