/**
 * Regressions found by running the W3C EPUBCheck 5.3.0 over LibrePub output
 * (scripts/epubcheck.mjs). Each case here was an EPUBCheck error that the
 * built-in validator did not report.
 */
import { describe, expect, it } from 'vitest';
import { buildEpub, openEpub, repairEpub, validateEpubBytes, modernizeEpub } from '../src/index.js';
import { brokenEpub2, validEpub2 } from './helpers/broken.js';
import { sampleBook } from './helpers/sample.js';

const codes = (bytes: Uint8Array) => validateEpubBytes(bytes).findings.filter((f) => f.severity === 'error' || f.severity === 'critical').map((f) => f.code);

function edit(bytes: Uint8Array, path: string, fn: (s: string) => string): Uint8Array {
  const book = openEpub(bytes);
  book.container.set(path, fn(book.container.text(path)!));
  return book.container.toZip();
}

describe('NCX playOrder (RSC-005)', () => {
  it('numbers nested entries in document order, starting at 1', () => {
    const c = buildEpub(sampleBook());
    const ncx = c.text('OEBPS/toc.ncx')!;
    const orders = [...ncx.matchAll(/playOrder="(\d+)"/g)].map((m) => Number(m[1]));
    expect(orders).toEqual(orders.map((_, i) => i + 1));
  });

  it('reports duplicate or gapped playOrder values and rebuilds the NCX', () => {
    const bytes = edit(buildEpub(sampleBook()).toZip(), 'OEBPS/toc.ncx', (s) => s.replace('playOrder="1"', 'playOrder="2"'));
    expect(codes(bytes)).toContain('NCX-007');
    expect(codes(repairEpub(bytes).bytes)).not.toContain('NCX-007');
  });
});

describe('navigation links to non-spine documents (RSC-011)', () => {
  it('built books have no landmark pointing at the navigation document', () => {
    const c = buildEpub(sampleBook());
    const nav = c.text('OEBPS/nav.xhtml')!;
    expect(nav).not.toMatch(/epub:type="toc" href=/);
    expect(codes(c.toZip())).toEqual([]);
  });

  it('flags a self-link from a nav document that is not in the spine', () => {
    const bytes = edit(buildEpub(sampleBook()).toZip(), 'OEBPS/nav.xhtml', (s) => s.replace('<li><a epub:type="bodymatter"', '<li><a epub:type="toc" href="nav.xhtml#toc">Contents</a></li><li><a epub:type="bodymatter"'));
    expect(codes(bytes)).toContain('XHT-026');
  });

  it('modernize does not create a toc landmark', () => {
    const nav = openEpub(modernizeEpub(validEpub2()).bytes);
    expect(nav.container.text(nav.navPath!)).not.toMatch(/epub:type="toc" href=/);
  });
});

describe('doc-cover role (RSC-005)', () => {
  it('cover pages carry no doc-cover role on non-image elements', () => {
    const c = buildEpub(sampleBook());
    for (const p of c.paths().filter((x) => x.endsWith('.xhtml'))) expect(c.text(p)).not.toMatch(/<(section|div|body)[^>]*role="doc-cover"/);
  });

  it('is reported and removed by a safe repair', () => {
    const c = buildEpub(sampleBook());
    const cover = c.paths().find((p) => /cover\.xhtml$/.test(p))!;
    const bytes = edit(c.toZip(), cover, (s) => s.replace('<section epub:type="cover"', '<section epub:type="cover" role="doc-cover"'));
    expect(codes(bytes)).toContain('XHT-029');
    const fixed = repairEpub(bytes);
    expect(codes(fixed.bytes)).not.toContain('XHT-029');
    expect(openEpub(fixed.bytes).container.text(cover)).toContain('epub:type="cover"');
  });
});

describe('EPUB 2 doctype (HTM-004)', () => {
  it('reports an HTML5 doctype in EPUB 2 and replaces it with XHTML 1.1', () => {
    const broken = brokenEpub2();
    expect(codes(broken)).toContain('XHT-028');
    const fixed = repairEpub(broken, { approve: 'all' });
    expect(codes(fixed.bytes)).not.toContain('XHT-028');
    expect(openEpub(fixed.bytes).container.text('OEBPS/Text/ch1.xhtml')).toContain('-//W3C//DTD XHTML 1.1//EN');
  });
});

describe('obsolete elements (RSC-005)', () => {
  it('are errors when the schema forbids them, warnings for XHTML 1.1 big/tt/acronym', () => {
    const big = validateEpubBytes(validEpub2()).findings.find((f) => f.code === 'XHT-015');
    expect(big?.severity).toBe('warning');
    const center = edit(validEpub2(), 'OEBPS/c1.xhtml', (s) => s.replace('<p>Metin bir.</p>', '<center>Ortalı</center>'));
    expect(codes(center)).toContain('XHT-015');
  });

  it('are replaced by a safe repair that keeps font face, size and colour', () => {
    const src = edit(validEpub2(), 'OEBPS/c1.xhtml', (s) => s.replace('<p>Metin bir.</p>', '<center>Ortalı</center><p><font face="Times New Roman, serif" size="+1" color="#900">Renkli</font></p>'));
    const out = repairEpub(src);
    const c1 = openEpub(out.bytes).container.text('OEBPS/c1.xhtml')!;
    expect(c1).not.toMatch(/<(center|font)\b/);
    expect(c1).toContain('text-align: center');
    expect(c1).toContain("font-family: 'Times New Roman', serif");
    expect(c1).toContain('font-size: large');
    expect(c1).toContain('color: #900');
    expect(codes(out.bytes)).toEqual([]);
  });
});

describe('links to missing anchors (RSC-012)', () => {
  it('are errors, and the approved repair retargets or unlinks them', () => {
    const c = buildEpub(sampleBook());
    const ch = 'OEBPS/text/001-birinci-bolum.xhtml';
    const bytes = edit(c.toZip(), ch, (s) => s.replace('</section>', '<p><a href="#nowhere">here</a> <a href="002-ikinci-bolum.xhtml#gone">there</a></p></section>'));
    expect(codes(bytes)).toContain('XHT-027');
    expect(codes(repairEpub(bytes).bytes)).toContain('XHT-027'); // risky: needs approval
    const fixed = repairEpub(bytes, { approve: ['xhtml.broken-fragment'] });
    expect(codes(fixed.bytes)).toEqual([]);
    const text = openEpub(fixed.bytes).container.text(ch)!;
    expect(text).toContain('href="002-ikinci-bolum.xhtml"');
    expect(text).not.toContain('#nowhere');
    expect(text).toContain('here');
  });
});
