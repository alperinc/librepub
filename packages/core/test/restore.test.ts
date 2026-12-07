import { describe, expect, it } from 'vitest';
import { restoreBook, restoreText, restoreEpub, decodeMojibakeSequence, RULES } from '../src/restore/restore.js';
import { DrmProtectedError } from '../src/convert/from-epub.js';
import { Container } from '../src/epub/container.js';
import { openEpub } from '../src/epub/parse.js';
import { encodeUtf8 } from '../src/util/bytes.js';
import { validateEpubBytes } from '../src/validate/validate.js';
import type { Block, BookDoc } from '../src/doc/model.js';
import { blockText, inlineText } from '../src/doc/model.js';
import { CONTAINER_XML } from './helpers/broken.js';

/** UTF-8 bytes read as Windows-1252, using the platform's own decoder as the reference. */
const misread = (s: string) => new TextDecoder('windows-1252').decode(new TextEncoder().encode(s));
const p = (v: string, extra: Partial<Extract<Block, { t: 'p' }>> = {}): Block => ({ t: 'p', c: [{ t: 'text', v }], ...extra });
const book = (blocks: Block[], language = 'tr', notes: BookDoc['chapters'][number]['notes'] = []): BookDoc => ({
  meta: { title: 'T', creators: [], language, subjects: [] },
  chapters: [{ id: 'c1', title: 'Bir', blocks, notes }],
  resources: [],
  warnings: [],
});
const texts = (b: BookDoc) => b.chapters[0].blocks.map(blockText);

describe('encoding repairs', () => {
  it('re-decodes Turkish UTF-8 text that was read as Windows-1252', () => {
    const original = 'Çocuklar şehrin ışıklarına baktı. İstanbul’da hava güzeldi; öğretmen “gel” dedi. Ağaçların gölgesi uzundu.';
    const broken = misread(original);
    expect(broken).toContain('Ä±');
    const r = restoreText(broken, { language: 'tr' });
    expect(r.text).toBe(original);
    expect(r.byRule.mojibake).toBeGreaterThan(10);
    expect(r.changes.every((c) => c.applied)).toBe(true);
  });

  it('repairs text that was misread twice', () => {
    const original = 'Kışın ağaçlar çıplak kalır; şehir sessizleşir.';
    const twice = misread(misread(original));
    expect(twice).toContain('Ã„Â±');
    expect(restoreText(twice, { language: 'tr' }).text).toBe(original);
  });

  it('leaves look-alike sequences alone without evidence', () => {
    const t = 'The Finnish word PÄÄ… means head. SÃO PAULO is a city.';
    expect(decodeMojibakeSequence('Ä…')).toEqual({ text: 'ą', ambiguous: true });
    expect(restoreText(t, { language: 'en' }).text).toBe(t);
  });

  it('repairs Turkish letters read with a Western or Central European code page', () => {
    expect(restoreText("Ýstanbul'da kýþ çok soðuktu. Þimdi aðaçlar yeþil.", { language: 'tr' }).text).toBe("İstanbul'da kış çok soğuktu. Şimdi ağaçlar yeşil.");
    expect(restoreText('Kýţ geldi, ţehir sessizleţti. Dađlar beyaza büründü.', { language: 'tr' }).text).toBe('Kış geldi, şehir sessizleşti. Dağlar beyaza büründü.');
    // A foreign name in an otherwise correct Turkish text is not "repaired".
    const name = 'Björk Guðmundsdóttir İstanbul’da şarkı söyledi. Ağustos ayında ışıklar yandı.';
    expect(restoreText(name, { language: 'tr' }).text).toBe(name);
    // Not applied to other languages at all.
    expect(restoreText('Þórr og Ýmir í Ásgarði.', { language: 'is' }).text).toBe('Þórr og Ýmir í Ásgarði.');
  });

  it('expands ligatures, drops soft hyphens and invisible characters, composes NFC', () => {
    const r = restoreText('Bu ﬁnans o­larak​ ﬂüt ve Café i̇stanbul ﻿sonu.', { language: 'tr' });
    expect(r.text).toBe('Bu finans olarak flüt ve Café istanbul sonu.');
    // Zero-width joiners in emoji sequences are not touched.
    expect(restoreText('Aile: 👨‍👩‍👧 burada.', { language: 'tr' }).text).toBe('Aile: 👨‍👩‍👧 burada.');
  });
});

describe('hyphenation, spacing and OCR rules', () => {
  it('joins line-end hyphenation automatically only with evidence from the book', () => {
    const r = restoreBook(book([p('Şehrin ışık- ları söndü.'), p('Bütün ışıkları gördüm.'), p('Bu bir yarı- mada değil.')]));
    expect(texts(r.book)[0]).toBe('Şehrin ışıkları söndü.');
    expect(texts(r.book)[2]).toBe('Bu bir yarı- mada değil.');
    const pending = r.changes.find((c) => c.rule === 'hyphen-join' && !c.applied)!;
    expect(pending).toMatchObject({ before: 'yarı- mada', after: 'yarımada', risk: 'review', confidence: 0.6 });
    // Compounds the book writes with a hyphen keep it.
    const en = restoreBook(book([p('It is a well- known fact.'), p('A well-known story.')], 'en'));
    expect(en.changes.find((c) => c.rule === 'hyphen-join')).toMatchObject({ after: 'well-known', applied: false });
  });

  it('fixes spacing around punctuation, respecting French typography and spaced ellipses', () => {
    expect(restoreText('Merhaba , dünya ! Nasılsın ?', { language: 'tr' }).text).toBe('Merhaba, dünya! Nasılsın?');
    expect(restoreText('Bonjour ! Ça va ? Oui , merci.', { language: 'fr' }).text).toBe('Bonjour ! Ça va ? Oui, merci.');
    expect(restoreText('Bekle . . . geldi.', { language: 'tr' }).text).toBe('Bekle . . . geldi.');
    expect(restoreText('Bir  iki\tüç.', { language: 'tr' }).text).toBe('Bir iki üç.');
  });

  it('proposes a missing space after punctuation, never inside addresses', () => {
    const r = restoreText('Işıklar söndü.Sonra herkes gitti. Adres: www.ornek.Com sayfası.', { language: 'tr' });
    expect(r.text).toBe('Işıklar söndü.Sonra herkes gitti. Adres: www.ornek.Com sayfası.');
    expect(r.changes.filter((c) => c.rule === 'space-after-punct').map((c) => c.after)).toEqual(['söndü. Sonra']);
    expect(restoreText('Işıklar söndü.Sonra herkes gitti.', { language: 'tr', accept: ['space-after-punct'] }).text).toBe('Işıklar söndü. Sonra herkes gitti.');
  });

  it('proposes OCR digit/letter confusions and leaves real alphanumerics', () => {
    const r = restoreText('Bir ka1em ve D0ĞRU yol; H2O, MP3 ve COVID-19 değil. Yıl 19O5 idi.', { language: 'tr' });
    expect(r.text).toBe('Bir ka1em ve D0ĞRU yol; H2O, MP3 ve COVID-19 değil. Yıl 19O5 idi.');
    expect(r.changes.filter((c) => c.rule.startsWith('ocr-')).map((c) => [c.before, c.after])).toEqual([
      ['ka1em', 'kalem'],
      ['D0ĞRU', 'DOĞRU'],
      ['19O5', '1905'],
    ]);
    expect(restoreText('Bir ka1em.', { language: 'tr', accept: 'all' }).text).toBe('Bir kalem.');
  });

  it('closes spaces around Turkish apostrophes but not around quotations', () => {
    expect(restoreText("İstanbul ’da kaldık. Ankara 'ya gittik. Ali` nin kitabı. Ona 'gel' dedim.", { language: 'tr' }).text).toBe(
      "İstanbul’da kaldık. Ankara'ya gittik. Ali’nin kitabı. Ona 'gel' dedim.",
    );
  });

  it('applies typographic rules only when enabled', () => {
    const t = 'He said "hi"... ok - fine';
    expect(restoreText(t, { language: 'en' }).text).toBe(t);
    expect(restoreText(t, { language: 'en', enable: ['quotes', 'ellipsis', 'dashes'] }).text).toBe('He said “hi”… ok – fine');
  });
});

describe('structure and review flow', () => {
  const split = () => book([p('Şehrin bütün ışıkları'), p('12'), p('söndü ve herkes evine döndü.', { id: 'devam' }), p('Sonra sabah oldu.')]);

  it('proposes page-number removal and paragraph joins', () => {
    const r = restoreBook(split());
    expect(texts(r.book)).toEqual(['Şehrin bütün ışıkları', '12', 'söndü ve herkes evine döndü.', 'Sonra sabah oldu.']);
    expect(r.changes.map((c) => [c.id, c.applied])).toEqual([
      ['page-number:0:1', false],
      ['paragraph-join:0:2', false],
    ]);
    const all = restoreBook(split(), { accept: 'all' });
    expect(texts(all.book)).toEqual(['Şehrin bütün ışıkları söndü ve herkes evine döndü.', 'Sonra sabah oldu.']);
    // The joined paragraph's id stays a link target.
    expect(JSON.stringify(all.book.chapters[0].blocks[0])).toContain('"t":"anchor","id":"devam"');
    const joinOnly = restoreBook(split(), { accept: ['paragraph-join:0:2'] });
    expect(texts(joinOnly.book)).toEqual(['Şehrin bütün ışıkları söndü ve herkes evine döndü.', '12', 'Sonra sabah oldu.']);
  });

  it('joins a hyphenated word across paragraphs', () => {
    const r = restoreBook(book([p('Şehrin ışık-'), p('ları söndü.'), p('Bütün ışıkları gördüm.')]), { accept: ['paragraph-join'] });
    expect(texts(r.book)[0]).toBe('Şehrin ışıkları söndü.');
  });

  it('keeps change ids stable between the proposal run and the accepting run', () => {
    const b = book([p('Bir ka1em ve yarı- mada.'), p('Işıklar söndü.Sonra gitti ﬁkir.')]);
    const first = restoreBook(b);
    const pick = first.changes.find((c) => c.rule === 'ocr-digit-in-word')!;
    const second = restoreBook(b, { accept: [pick.id] });
    expect(second.changes.map((c) => c.id)).toEqual(first.changes.map((c) => c.id));
    expect(second.changes.find((c) => c.id === pick.id)!.applied).toBe(true);
    expect(texts(second.book)[0]).toBe('Bir kalem ve yarı- mada.');
    // Rejecting a safe change keeps the original text.
    const rejected = restoreBook(b, { reject: ['ligatures'] });
    expect(texts(rejected.book)[1]).toContain('ﬁkir');
    expect(rejected.changes.find((c) => c.rule === 'ligatures')!.applied).toBe(false);
  });

  it('restores notes, keeps inline structure and never touches the input', () => {
    const b = book([{ t: 'p', c: [{ t: 'text', v: 'Bu ' }, { t: 'em', c: [{ t: 'text', v: 'ﬁkir' }] }, { t: 'text', v: ' güzel , değil mi ?' }, { t: 'noteref', note: 'n1', label: '1' }] }], 'tr', [
      { id: 'n1', label: '1', c: [p('Dipnot ﬂütü.')] },
    ]);
    const snapshot = JSON.stringify(b);
    const r = restoreBook(b);
    expect(JSON.stringify(b)).toBe(snapshot);
    const para = r.book.chapters[0].blocks[0] as Extract<Block, { t: 'p' }>;
    expect(inlineText(para.c)).toBe('Bu fikir güzel, değil mi?');
    expect(para.c.map((i) => i.t)).toEqual(['text', 'em', 'text', 'noteref']);
    expect(blockText(r.book.chapters[0].notes[0].c[0])).toBe('Dipnot flütü.');
    expect(r.changes.some((c) => c.block === 'n0.0')).toBe(true);
  });

  it('lists every rule with a description', () => {
    expect(new Set(RULES.map((r) => r.id)).size).toBe(RULES.length);
    for (const r of RULES) expect(r.description.length).toBeGreaterThan(10);
  });
});

function damagedEpub(extra: [string, string][] = []): Uint8Array {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:12345678-1234-4123-8123-123456789abc</dc:identifier>
    <dc:title>Onarım</dc:title>
    <dc:language>tr</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`;
  const xhtml = (body: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="tr" lang="tr">\n<head>\n  <title>Bir</title>\n</head>\n<body>\n${body}\n</body>\n</html>`;
  const body = [
    '  <h1>Birinci Bölüm</h1>',
    `  <p>${misread('Çocuklar şehrin ışıklarına baktı. İstanbul')} ’da ${misread('kaldılar')}.</p>`,
    '  <p>Bu paragraf <em>bölün</em>müş ve</p>',
    '  <p>12</p>',
    '  <p id="devam">devam ediyor. Kelime-\n    ler de var.</p>',
    '  <p>Kelimeler burada tam. Kod: <code>ﬁ</code> ve yu­muşak tire.</p>',
  ].join('\n');
  const files: [string, string][] = [
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', CONTAINER_XML],
    ['OEBPS/content.opf', opf],
    ['OEBPS/nav.xhtml', xhtml('<nav epub:type="toc"><ol><li><a href="c1.xhtml">Bir</a></li></ol></nav>')],
    ['OEBPS/c1.xhtml', xhtml(body)],
    ...extra,
  ];
  return Container.fromEntries(files.map(([path, d]) => [path, encodeUtf8(d)])).toZip();
}

describe('EPUB restoration in place', () => {
  it('fixes text inside the existing markup and proposes structural changes', () => {
    const input = damagedEpub();
    const copy = input.slice();
    const r = restoreEpub(input);
    expect(Array.from(input)).toEqual(Array.from(copy));
    expect(r.language).toBe('tr');
    expect(r.files).toEqual(['OEBPS/c1.xhtml']);
    const html = openEpub(r.bytes).container.text('OEBPS/c1.xhtml')!;
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<p>Çocuklar şehrin ışıklarına baktı. İstanbul’da kaldılar.</p>');
    expect(html).toContain('Kelimeler de var.');
    expect(html).toContain('<code>ﬁ</code>'); // code is never changed
    expect(html).toContain('yu­muşak'); // soft hyphens are rendering hints in EPUBs
    expect(html).toContain('<p>12</p>');
    expect(r.changes.filter((c) => !c.applied).map((c) => c.rule).sort()).toEqual(['page-number', 'paragraph-join']);
    expect(r.changes.every((c) => c.file === 'OEBPS/c1.xhtml')).toBe(true);
    expect(r.validation.newErrors).toEqual([]);
    expect(validateEpubBytes(r.bytes).findings.filter((f) => f.severity === 'error' || f.severity === 'critical')).toEqual([]);
  });

  it('applies accepted structural changes and keeps link targets', () => {
    const r = restoreEpub(damagedEpub(), { accept: 'all' });
    const html = openEpub(r.bytes).container.text('OEBPS/c1.xhtml')!;
    expect(html).not.toContain('<p>12</p>');
    expect(html).toMatch(/<p>Bu paragraf <em>bölün<\/em>müş ve<span id="devam"\/?>(<\/span>)? devam ediyor\. Kelimeler de var\.<\/p>/);
    expect(r.validation.newErrors).toEqual([]);
  });

  it('refuses DRM-protected publications', () => {
    expect(() => restoreEpub(damagedEpub([['META-INF/rights.xml', '<rights xmlns="http://ns.adobe.com/adept"/>']]))).toThrow(DrmProtectedError);
  });
});
