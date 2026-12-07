import { describe, it, expect } from 'vitest';
import { importTxtString, importMarkdownString, importHtmlString, importDocx, buildEpub, validateEpubBytes, epubToIr, exportTxt, exportMarkdown, exportHtml, epubToKepub, openEpub, splitSentences, encodeUtf8, importTxt } from '../src/index.js';
import type { BookDoc } from '../src/index.js';
import { sampleBook } from './helpers/sample.js';
import { sampleDocx } from './helpers/docx.js';

function assertValidEpub(book: BookDoc) {
  const bytes = buildEpub(book).toZip();
  const r = validateEpubBytes(bytes);
  expect(r.findings.filter((f) => f.severity === 'error' || f.severity === 'critical')).toEqual([]);
  return bytes;
}

describe('TXT import', () => {
  it('detects chapters, scene breaks and hard-wrapped paragraphs', () => {
    const text = `BÖLÜM 1\n\nUzun bir yolculuğun başında, kasabanın en yaşlı adamı kapının önüne çıktı ve göğe\nbaktı. Bulutlar ağır ağır geçiyordu.\n\nİkinci paragraf burada başlıyor ve bir süre devam ediyor; sonra bitiyor.\n\n* * *\n\nSahne değişti.\n\nBÖLÜM 2\n\nYeni bölüm başladı. Herkes sustu ve bekledi; kimse konuş-\nmadı bir süre.\n`;
    const book = importTxtString(text, { fileName: 'yolculuk.txt' });
    expect(book.meta.title).toBe('yolculuk');
    expect(book.meta.language).toBe('tr');
    expect(book.chapters.map((c) => c.title)).toEqual(['BÖLÜM 1', 'BÖLÜM 2']);
    const ch1 = book.chapters[0].blocks;
    expect(ch1.filter((b) => b.t === 'p')).toHaveLength(3);
    expect(ch1.some((b) => b.t === 'hr')).toBe(true);
    expect(JSON.stringify(ch1)).toContain('kapının önüne çıktı ve göğe baktı.');
    expect(JSON.stringify(book.chapters[1].blocks)).toContain('konuşmadı');
    assertValidEpub(book);
  });

  it('decodes Windows-1254 Turkish text', () => {
    // "Şişli ğüzel" in windows-1254: Ş=DE i ş=FE l i  ğ=F0 ü=FC z e l
    const bytes = Uint8Array.from([0xde, 0x69, 0xfe, 0x6c, 0x69, 0x20, 0xf0, 0xfc, 0x7a, 0x65, 0x6c, 0x2e, 0x0a]);
    const book = importTxt(bytes, { title: 'T', language: 'tr' });
    expect(JSON.stringify(book.chapters)).toContain('Şişli ğüzel.');
  });
});

describe('Markdown import', () => {
  it('reads front matter, headings, emphasis, footnotes and data images', () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const md = `---\ntitle: "Deneme Kitabı"\nauthor: Ayşe Yılmaz, Can Öz\nlang: tr\n---\n\n# Birinci\n\nMerhaba *dünya* ve **güçlü** metin[^a].\n\n![resim](data:image/png;base64,${png})\n\n# İkinci\n\n- bir\n- iki\n\n> alıntı\n\n<script>alert(1)</script>\n\n[^a]: Dipnot **metni**.\n`;
    const book = importMarkdownString(md);
    expect(book.meta.title).toBe('Deneme Kitabı');
    expect(book.meta.creators.map((c) => c.name)).toEqual(['Ayşe Yılmaz', 'Can Öz']);
    expect(book.chapters.map((c) => c.title)).toEqual(['Birinci', 'İkinci']);
    expect(book.chapters[0].notes).toHaveLength(1);
    expect(JSON.stringify(book.chapters[0].notes[0])).toContain('metni');
    expect(book.resources).toHaveLength(1);
    expect(JSON.stringify(book)).not.toContain('alert');
    const bytes = assertValidEpub(book);
    const epub = openEpub(bytes);
    const ch = epub.container.text(epub.manifest.find((m) => m.path?.includes('birinci'))!.path!)!;
    expect(ch).toContain('epub:type="noteref"');
    expect(ch).toContain('epub:type="footnote"');
  });
});

describe('HTML import', () => {
  it('sanitises scripts and handlers and keeps structure', () => {
    const html = `<!DOCTYPE html><html lang="en"><head><title>Page</title><meta name="author" content="Jane Doe"></head><body onload="evil()"><h1>One</h1><p onclick="x()">Hello <b>bold</b> <a href="javascript:alert(1)">bad</a> <a href="https://ok.example">good</a></p><iframe src="https://x"></iframe><h1>Two</h1><p>Bye<br>line</p></body></html>`;
    const book = importHtmlString(html);
    expect(book.meta.title).toBe('Page');
    expect(book.meta.creators[0].name).toBe('Jane Doe');
    const s = JSON.stringify(book);
    expect(s).not.toMatch(/evil|alert|javascript|iframe/);
    expect(s).toContain('https://ok.example');
    expect(book.chapters).toHaveLength(2);
    assertValidEpub(book);
  });
});

describe('DOCX import', () => {
  it('reads styles, lists, notes, links, images, tables and metadata', () => {
    const book = importDocx(sampleDocx());
    expect(book.meta.title).toBe('Belge Başlığı');
    expect(book.meta.creators[0].name).toBe('Mehmet Yazar');
    expect(book.meta.language).toBe('tr-TR');
    const s = JSON.stringify(book.chapters);
    expect(s).toContain('"t":"strong"');
    expect(s).toContain('"t":"em"');
    expect(s).toContain('https://example.org/');
    expect(s).toContain('"ordered":true');
    expect(s).toContain('"t":"table"');
    expect(s).not.toContain('silinmiş');
    expect(book.resources).toHaveLength(1);
    expect(book.chapters.flatMap((c) => c.notes)).toHaveLength(1);
    expect(book.chapters.map((c) => c.title)).toContain('İkinci Bölüm');
    assertValidEpub(book);
  });
});

describe('EPUB exports', () => {
  const epub = buildEpub(sampleBook()).toZip();
  it('EPUB → IR keeps chapters, notes, images and internal links', () => {
    const ir = epubToIr(epub);
    expect(ir.meta.title).toBe('Kayıp Şehir');
    expect(ir.chapters.map((c) => c.title)).toEqual(['Kapak', 'Birinci Bölüm', 'İkinci Bölüm'].slice(ir.chapters.length === 3 ? 0 : 1));
    const all = JSON.stringify(ir.chapters);
    expect(all).toContain('"t":"noteref"');
    expect(ir.chapters.flatMap((c) => c.notes)).toHaveLength(1);
    expect(ir.cover).toBeTruthy();
    // Cross-chapter link to #son points to the namespaced id.
    expect(all).toMatch(/"href":"#f\d-son"/);
    assertValidEpub(ir);
  });
  it('EPUB → TXT', () => {
    const txt = exportTxt(epubToIr(epub));
    expect(txt).toContain('Kayıp Şehir');
    expect(txt).toContain('BİRİNCİ BÖLÜM');
    expect(txt).toContain('Şehrin ışıkları söndü.[1]');
    expect(txt).toContain('[1] Dipnot metni.');
    expect(txt).toContain('* * *');
  });
  it('EPUB → Markdown', () => {
    const { markdown, files } = exportMarkdown(epubToIr(epub));
    expect(markdown).toContain('title: "Kayıp Şehir"');
    expect(markdown).toContain('# Birinci Bölüm');
    expect(markdown).toContain('*ışıkları*');
    expect(markdown).toContain('**Güçlü** & \\<özel\\> karakterler.');
    expect(markdown).toMatch(/\[\^1\]: Dipnot metni\./);
    expect(files.size).toBeGreaterThan(0);
    // Round trip back to an EPUB.
    const back = importMarkdownString(markdown, { images: files });
    expect(back.meta.title).toBe('Kayıp Şehir');
    expect(back.chapters.flatMap((c) => c.notes)).toHaveLength(1);
    assertValidEpub(back);
  });
  it('EPUB → HTML is a single self-contained file without scripts', () => {
    const html = exportHtml(epubToIr(epub));
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('data:image/png;base64,');
    expect(html).not.toContain('<script');
    expect(html).toContain('Dipnot metni.');
  });
  it('EPUB → KEPUB wraps sentences in kobo spans and stays valid', () => {
    expect(splitSentences('Bir. İki! Üç? Dört')).toEqual(['Bir. ', 'İki! ', 'Üç? ', 'Dört']);
    const res = epubToKepub(epub);
    expect(res.spans).toBeGreaterThan(5);
    const book = openEpub(res.bytes);
    const ch = book.container.text(book.manifest.find((m) => m.path?.includes('birinci'))!.path!)!;
    expect(ch).toContain('class="koboSpan" id="kobo.');
    expect(ch).toContain('id="book-columns"');
    const r = validateEpubBytes(res.bytes);
    expect(r.findings.filter((f) => f.severity === 'error' || f.severity === 'critical')).toEqual([]);
  });
});
