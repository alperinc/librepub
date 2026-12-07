/**
 * IR → DOCX (Office Open XML, ECMA-376). Writes a minimal, standards-
 * conformant package: document, styles, numbering, footnotes, hyperlinks,
 * bookmarks for internal links, inline images and tables. Chapters start on
 * a new page.
 */
import type { BookDoc, Block, Inline } from '../doc/model.js';

import { writeZip } from '../zip/zip.js';
import { encodeUtf8 } from '../util/bytes.js';
import { imageInfo } from '../util/image-info.js';
import { escapeXml } from '../xml/dom.js';

const W_NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

interface RunStyle {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  s?: boolean;
  sup?: boolean;
  sub?: boolean;
  caps?: boolean;
  code?: boolean;
}

export interface DocxResult {
  bytes: Uint8Array;
  warnings: string[];
}

/** Characters XML 1.0 forbids. */
function xmlText(s: string): string {
  return escapeXml(s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, ''));
}

export function exportDocx(book: BookDoc, opts: { now?: Date } = {}): DocxResult {
  const warnings: string[] = [];
  const rels: string[] = [];
  let relId = 10;
  const media: [string, Uint8Array][] = [];
  const imageRel = new Map<string, { rid: string; w: number; h: number; name: string }>();
  const footnotes: string[] = [];
  const noteNumber = new Map<string, number>();
  const bookmarks = new Map<string, number>();
  let bookmarkId = 0;
  let drawingId = 1;
  const lang = book.meta.language || 'en';

  // Footnote numbers in order of first reference.
  const allNotes = new Map(book.chapters.flatMap((c) => c.notes.map((n) => [n.id, n] as const)));

  const bookmarkName = (id: string) => {
    if (!bookmarks.has(id)) bookmarks.set(id, bookmarkId++);
    // Word bookmark names: start with a letter, ≤ 40 chars, letters/digits/underscore.
    return `_lp${bookmarks.get(id)}_${id.replace(/[^A-Za-z0-9_]/g, '_')}`.slice(0, 40);
  };
  const bookmark = (id: string | undefined) => {
    if (!id) return '';
    const n = bookmarkName(id);
    const num = bookmarks.get(id)!;
    return `<w:bookmarkStart w:id="${num}" w:name="${n}"/><w:bookmarkEnd w:id="${num}"/>`;
  };

  const image = (src: string): { rid: string; w: number; h: number; name: string } | null => {
    if (imageRel.has(src)) return imageRel.get(src)!;
    const r = book.resources.find((x) => x.id === src);
    if (!r) return null;
    const info = imageInfo(r.data);
    const ext = info?.mediaType === 'image/jpeg' ? 'jpeg' : info?.mediaType === 'image/png' ? 'png' : info?.mediaType === 'image/gif' ? 'gif' : null;
    if (!ext || !info?.width || !info.height) {
      warnings.push(`Image "${r.name}" (${info?.mediaType ?? r.mediaType}) is not supported in DOCX and was left out`);
      imageRel.set(src, null as never);
      return null;
    }
    const name = `image${media.length + 1}.${ext}`;
    media.push([`word/media/${name}`, r.data]);
    const rid = `rId${relId++}`;
    rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`);
    const e = { rid, w: info.width, h: info.height, name };
    imageRel.set(src, e);
    return e;
  };

  const drawing = (src: string, alt: string, maxWidthEmu = 5486400): string => {
    const im = image(src);
    if (!im) return '';
    // 96 dpi → EMU (914400 per inch), limited to the text width (~6 in).
    let cx = Math.round((im.w / 96) * 914400);
    let cy = Math.round((im.h / 96) * 914400);
    if (cx > maxWidthEmu) {
      cy = Math.round((cy * maxWidthEmu) / cx);
      cx = maxWidthEmu;
    }
    const id = drawingId++;
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Picture ${id}" descr="${xmlText(alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${im.name}" descr="${xmlText(alt)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${im.rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  };

  const rPr = (s: RunStyle) => {
    const p = [s.b && '<w:b/>', s.i && '<w:i/>', s.caps && '<w:smallCaps/>', s.s && '<w:strike/>', s.u && '<w:u w:val="single"/>', s.sup && '<w:vertAlign w:val="superscript"/>', s.sub && '<w:vertAlign w:val="subscript"/>', s.code && '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>'].filter(Boolean).join('');
    return p ? `<w:rPr>${p}</w:rPr>` : '';
  };
  const run = (text: string, s: RunStyle) => {
    if (!text) return '';
    return `<w:r>${rPr(s)}<w:t xml:space="preserve">${xmlText(text)}</w:t></w:r>`;
  };

  const runs = (c: Inline[], s: RunStyle = {}): string =>
    c
      .map((i) => {
        switch (i.t) {
          case 'text':
            return run(i.v, s);
          case 'code':
            return run(i.v, { ...s, code: true });
          case 'em':
            return runs(i.c, { ...s, i: !s.i });
          case 'strong':
            return runs(i.c, { ...s, b: true });
          case 'u':
            return runs(i.c, { ...s, u: true });
          case 's':
            return runs(i.c, { ...s, s: true });
          case 'sup':
            return runs(i.c, { ...s, sup: true });
          case 'sub':
            return runs(i.c, { ...s, sub: true });
          case 'smallcaps':
            return runs(i.c, { ...s, caps: true });
          case 'span':
            return runs(i.c, s);
          case 'br':
            return '<w:r><w:br/></w:r>';
          case 'anchor':
            return bookmark(i.id);
          case 'img':
            return drawing(i.src, i.alt, 914400);
          case 'link': {
            if (i.href.startsWith('#')) return `<w:hyperlink w:anchor="${bookmarkName(i.href.slice(1))}">${runs(i.c, { ...s, u: true })}</w:hyperlink>`;
            if (/^(https?|mailto):/i.test(i.href)) {
              const rid = `rId${relId++}`;
              rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlText(i.href)}" TargetMode="External"/>`);
              return `<w:hyperlink r:id="${rid}">${runs(i.c, { ...s, u: true })}</w:hyperlink>`;
            }
            return runs(i.c, s);
          }
          case 'noteref': {
            const note = allNotes.get(i.note);
            if (!note) return run(i.label, { ...s, sup: true });
            let n = noteNumber.get(i.note);
            if (n === undefined) {
              n = footnotes.length + 1;
              noteNumber.set(i.note, n);
              const body = note.c.map((b, k) => block(b, 'FootnoteText', k === 0 ? '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>' : '')).join('');
              footnotes.push(`<w:footnote w:id="${n}">${body || '<w:p/>'}</w:footnote>`);
            }
            return `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${n}"/></w:r>`;
          }
          default:
            return '';
        }
      })
      .join('');

  const para = (content: string, style?: string, extra = '', pPrExtra = '') => `<w:p>${style || pPrExtra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${pPrExtra}</w:pPr>` : ''}${extra}${content}</w:p>`;

  const block = (b: Block, style?: string, lead = ''): string => {
    switch (b.t) {
      case 'p': {
        const jc = b.align ? `<w:jc w:val="${b.align === 'justify' ? 'both' : b.align}"/>` : '';
        return para(runs(b.c), style, lead + bookmark(b.id), jc);
      }
      case 'h':
        return para(runs(b.c), `Heading${Math.min(b.level, 6)}`, bookmark(b.id));
      case 'quote':
        return b.c.map((x) => block(x, 'Quote')).join('');
      case 'div':
        return b.c.map((x) => block(x, b.role === 'poem' || b.role === 'epigraph' ? 'Quote' : style)).join('');
      case 'list': {
        const numId = b.ordered ? 2 : 1;
        return b.items
          .map((item) =>
            item
              .map((x, k) => (k === 0 && x.t === 'p' ? para(runs(x.c), 'ListParagraph', bookmark(x.id), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>`) : block(x, 'ListParagraph')))
              .join(''),
          )
          .join('');
      }
      case 'pre':
        return b.v
          .split('\n')
          .map((l) => para(run(l, { code: true }), 'Code'))
          .join('');
      case 'hr':
        return para(run('*   *   *', {}), undefined, '', '<w:jc w:val="center"/>');
      case 'figure': {
        const d = drawing(b.src, b.alt);
        return para(d, undefined, bookmark(b.id), '<w:jc w:val="center"/>') + (b.caption ? para(runs(b.caption), 'Caption') : '');
      }
      case 'table': {
        const cols = Math.max(1, ...b.rows.map((r) => r.cells.reduce((s, c) => s + (c.colspan ?? 1), 0)));
        const grid = `<w:tblGrid>${'<w:gridCol w:w="' + Math.floor(9000 / cols) + '"/>'.repeat(cols)}</w:tblGrid>`;
        const rows = b.rows
          .map(
            (r) =>
              `<w:tr>${r.cells
                .map((c) => `<w:tc><w:tcPr>${c.colspan && c.colspan > 1 ? `<w:gridSpan w:val="${c.colspan}"/>` : ''}<w:tcW w:w="${Math.floor((9000 / cols) * (c.colspan ?? 1))}" w:type="dxa"/></w:tcPr>${para(runs(c.c, c.header ? { b: true } : {}))}</w:tc>`)
                .join('')}</w:tr>`,
          )
          .join('');
        return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:left w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:right w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="999999"/></w:tblBorders></w:tblPr>${grid}${rows}</w:tbl><w:p/>`;
      }
      default:
        return '';
    }
  };

  const body: string[] = [];
  const m = book.meta;
  body.push(para(run(m.title, {}), 'Title'));
  if (m.subtitle) body.push(para(run(m.subtitle, {}), 'Subtitle'));
  const authors = m.creators.filter((c) => c.role === 'aut').map((c) => c.name);
  if (authors.length) body.push(para(run(authors.join(', '), {}), 'Subtitle'));
  book.chapters.forEach((ch) => {
    const startsWithHeading = ch.blocks[0]?.t === 'h';
    const pageBreak = '<w:r><w:br w:type="page"/></w:r>';
    if (startsWithHeading) {
      const [first, ...rest] = ch.blocks;
      body.push(para('', undefined, pageBreak));
      body.push(para(runs((first as Extract<Block, { t: 'h' }>).c), `Heading${Math.min((first as Extract<Block, { t: 'h' }>).level, 6)}`, bookmark(ch.id) + bookmark((first as Extract<Block, { t: 'h' }>).id)));
      body.push(...rest.map((b) => block(b)));
    } else {
      body.push(para('', undefined, pageBreak));
      body.push(para(run(ch.title, {}), `Heading${Math.min(ch.level ?? 1, 3)}`, bookmark(ch.id)));
      body.push(...ch.blocks.map((b) => block(b)));
    }
    // Notes that were never referenced still belong to the text.
    const orphan = ch.notes.filter((n) => !noteNumber.has(n.id) && !JSON.stringify(book.chapters).includes(`"note":"${n.id}"`));
    for (const n of orphan) body.push(...n.c.map((b, k) => block(b, 'FootnoteText', k === 0 ? bookmark(n.id) + run(`${n.label} `, { b: true }) : '')));
  });

  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W_NS}><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="Georgia" w:cs="Georgia"/><w:sz w:val="22"/><w:lang w:val="${xmlText(lang)}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/><w:spacing w:before="2400" w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="52"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:i/><w:sz w:val="28"/></w:rPr></w:style>
${[1, 2, 3, 4, 5, 6].map((l) => `<w:style w:type="paragraph" w:styleId="Heading${l}"><w:name w:val="heading ${l}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${l === 1 ? 480 : 240}" w:after="120"/><w:outlineLvl w:val="${l - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${[0, 36, 30, 26, 24, 22, 22][l]}"/></w:rPr></w:style>`).join('\n')}
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720" w:right="720"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:i/><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style>
</w:styles>`;

  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

  const footnotesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes ${W_NS}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>${footnotes.join('')}</w:footnotes>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>
${rels.join('\n')}
</Relationships>`;

  const now = (opts.now ?? new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${xmlText(m.title)}</dc:title>${authors.length ? `<dc:creator>${xmlText(authors.join('; '))}</dc:creator>` : ''}${m.description ? `<dc:description>${xmlText(m.description)}</dc:description>` : ''}${m.subjects.length ? `<cp:keywords>${xmlText(m.subjects.join(', '))}</cp:keywords>` : ''}<dc:language>${xmlText(lang)}</dc:language>
<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="jpeg" ContentType="image/jpeg"/>
<Default Extension="gif" ContentType="image/gif"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`;

  const entries: { name: string; data: Uint8Array }[] = [
    { name: '[Content_Types].xml', data: encodeUtf8(contentTypes) },
    { name: '_rels/.rels', data: encodeUtf8(rootRels) },
    { name: 'docProps/core.xml', data: encodeUtf8(core) },
    { name: 'word/document.xml', data: encodeUtf8(document) },
    { name: 'word/styles.xml', data: encodeUtf8(styles) },
    { name: 'word/numbering.xml', data: encodeUtf8(numbering) },
    { name: 'word/footnotes.xml', data: encodeUtf8(footnotesXml) },
    { name: 'word/_rels/document.xml.rels', data: encodeUtf8(docRels) },
    ...media.map(([name, data]) => ({ name, data })),
  ];
  return { bytes: writeZip(entries, { level: 6, date: opts.now }), warnings };
}
