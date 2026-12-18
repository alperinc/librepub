/**
 * Build a standards-conformant EPUB 3.3 publication from the IR.
 *
 * Output layout:
 *   mimetype
 *   META-INF/container.xml
 *   OEBPS/content.opf, nav.xhtml, toc.ncx
 *   OEBPS/text/*.xhtml, OEBPS/images/*, OEBPS/styles/book.css
 */
import type { BookDoc, Chapter, Block, Inline, Resource } from '../doc/model.js';
import { uuid, inlineText } from '../doc/model.js';
import { renderBlocks, renderNotes, xhtmlDocument, type XhtmlRenderContext } from '../doc/to-xhtml.js';
import { buildNavDocument, buildNcx, type Landmark } from './nav.js';
import { DEFAULT_BOOK_CSS, COVER_CSS } from './styles.js';
import { Container } from './container.js';
import { escapeXml as esc } from '../xml/dom.js';
import { relative, encodeHref, safeFileName, extname } from '../util/path.js';
import { imageInfo } from '../util/image-info.js';
import { normalizeIsbn } from '../metadata/read.js';
import type { TocEntry } from './model.js';

export interface BuildOptions {
  /** Heading used for chapter notes sections. */
  notesHeading?: string;
  tocHeading?: string;
  /** Include an EPUB 2 NCX for older readers (default true). */
  ncx?: boolean;
  /** Timestamp for dcterms:modified (default: now). */
  modified?: Date;
  /** Text direction of the content. */
  dir?: 'ltr' | 'rtl';
  /** Generator name written into the OPF. */
  generator?: string;
}

const LOCALIZED: Record<string, { notes: string; toc: string; cover: string; start: string }> = {
  tr: { notes: 'Notlar', toc: 'İçindekiler', cover: 'Kapak', start: 'Başlangıç' },
  en: { notes: 'Notes', toc: 'Contents', cover: 'Cover', start: 'Start' },
  de: { notes: 'Anmerkungen', toc: 'Inhalt', cover: 'Umschlag', start: 'Beginn' },
  fr: { notes: 'Notes', toc: 'Table des matières', cover: 'Couverture', start: 'Début' },
  es: { notes: 'Notas', toc: 'Índice', cover: 'Portada', start: 'Inicio' },
};

function strings(lang: string) {
  return LOCALIZED[lang.slice(0, 2).toLowerCase()] ?? LOCALIZED.en;
}

/** ISO 8601 without milliseconds, as dcterms:modified requires (CCYY-MM-DDThh:mm:ssZ). */
export function w3cDateTime(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function collectIds(blocks: Block[], into: Set<string>): void {
  const inl = (c: Inline[]) => {
    for (const i of c) {
      if (i.t === 'anchor') into.add(i.id);
      if ('c' in i && Array.isArray(i.c)) inl(i.c);
    }
  };
  for (const b of blocks) {
    if ('id' in b && b.id) into.add(b.id);
    if (b.t === 'p' || b.t === 'h') inl(b.c);
    if (b.t === 'quote' || b.t === 'div') collectIds(b.c, into);
    if (b.t === 'list') for (const it of b.items) collectIds(it, into);
  }
}

/** Ensure ids are valid XML NCNames. */
export function toNcName(s: string, prefix = 'id'): string {
  let v = s.replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!/^[A-Za-z_]/.test(v)) v = `${prefix}${v}`;
  return v;
}

export function buildEpub(book: BookDoc, options: BuildOptions = {}): Container {
  const lang = book.meta.language || 'en';
  const L = strings(lang);
  const notesHeading = options.notesHeading ?? L.notes;
  const container = new Container();
  const root = 'OEBPS';
  const opfPath = `${root}/content.opf`;
  const navPath = `${root}/nav.xhtml`;
  const ncxPath = `${root}/toc.ncx`;
  const cssPath = `${root}/styles/book.css`;
  const identifier = book.meta.identifier || `urn:uuid:${uuid()}`;

  container.set('mimetype', 'application/epub+zip');
  container.set(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`,
  );

  // Resources: give each a unique, safe file name.
  const resPath = new Map<string, string>();
  const usedNames = new Set<string>();
  const manifestRes: { id: string; path: string; mediaType: string; props?: string }[] = [];
  for (const r of book.resources) {
    const folder = r.mediaType.startsWith('image/') ? 'images' : r.mediaType.startsWith('font/') ? 'fonts' : r.mediaType === 'text/css' ? 'styles' : 'misc';
    const ext = extname(r.name) || guessExt(r);
    let base = safeFileName(r.name.replace(/\.[^.]+$/, ''), 'res');
    let name = `${base}${ext}`;
    let n = 2;
    while (usedNames.has(`${folder}/${name}`.toLowerCase())) name = `${base}-${n++}${ext}`;
    usedNames.add(`${folder}/${name}`.toLowerCase());
    const p = `${root}/${folder}/${name}`;
    resPath.set(r.id, p);
    container.set(p, r.data);
    manifestRes.push({ id: toNcName(`res-${r.id}`), path: p, mediaType: r.mediaType, props: book.cover === r.id ? 'cover-image' : undefined });
  }
  const pageCss = 'html,body,section,figure{width:100%;height:100%;padding:0;margin:0}img{display:block;width:100%;height:100%;object-fit:contain}';
  container.set(cssPath, (book.fixedImagePages ? pageCss : DEFAULT_BOOK_CSS) + (book.extraCss ? `\n/* Book-specific styles */\n${book.extraCss}\n` : ''));

  // Chapter files and anchor map (anchor id → chapter path) for cross-chapter links.
  const chapters = book.chapters.filter((c) => c.blocks.length > 0 || c.notes.length > 0);
  const chapterPath = new Map<Chapter, string>();
  const anchorFile = new Map<string, string>();
  chapters.forEach((ch, i) => {
    const p = `${root}/text/${String(i + 1).padStart(3, '0')}-${safeFileName(ch.title || 'chapter', 'chapter').slice(0, 40).toLowerCase()}.xhtml`;
    chapterPath.set(ch, p);
    const ids = new Set<string>();
    collectIds(ch.blocks, ids);
    for (const n of ch.notes) ids.add(n.id);
    ids.add(ch.id);
    for (const id of ids) if (!anchorFile.has(id)) anchorFile.set(id, p);
  });

  // Cover page.
  let coverPagePath: string | undefined;
  const coverRes = book.cover ? book.resources.find((r) => r.id === book.cover) : undefined;
  if (coverRes && !book.fixedImagePages) {
    coverPagePath = `${root}/text/000-cover.xhtml`;
    const imgHref = encodeHref(relative(coverPagePath, resPath.get(coverRes.id)!));
    const info = imageInfo(coverRes.data);
    const w = info?.width ?? 1200;
    const h = info?.height ?? 1800;
    container.set(
      coverPagePath,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${esc(lang)}" xml:lang="${esc(lang)}">
  <head>
    <meta charset="UTF-8"/>
    <title>${esc(L.cover)}</title>
    <style>${COVER_CSS}</style>
  </head>
  <body class="cover" epub:type="cover">
    <section epub:type="cover">
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="100%" height="100%" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(book.meta.title)}">
        <image width="${w}" height="${h}" xlink:href="${esc(imgHref)}"/>
      </svg>
    </section>
  </body>
</html>
`,
    );
  }

  const xhtmlPages: { id: string; path: string; props?: string; linear: boolean }[] = [];
  if (coverPagePath) xhtmlPages.push({ id: 'cover-page', path: coverPagePath, props: 'svg', linear: true });

  const resourcesById = new Map(book.resources.map(r => [r.id, r]));
  for (const ch of chapters) {
    const p = chapterPath.get(ch)!;
    let viewport: { width: number; height: number } | undefined;
    if (book.fixedImagePages) {
      const block = ch.blocks[0];
      const resource = block?.t === 'figure' && resourcesById.get(block.src);
      const size = resource ? imageInfo(resource.data) : null;
      if (!size?.width || !size.height) throw new Error('Invalid page image: ' + ch.title);
      viewport = { width: size.width, height: size.height };
    }
    const ctx: XhtmlRenderContext = {
      resource: (id) => {
        const rp = resPath.get(id);
        return rp ? encodeHref(relative(p, rp)) : null;
      },
      link: (href) => {
        const id = href.slice(1);
        const f = anchorFile.get(id);
        if (!f) return href;
        return f === p ? `#${id}` : `${encodeHref(relative(p, f))}#${id}`;
      },
      noteHref: (noteId) => {
        const f = anchorFile.get(noteId);
        return f && f !== p ? `${encodeHref(relative(p, f))}#${noteId}` : `#${noteId}`;
      },
      noterefId: (noteId) => `ref-${noteId}`,
    };
    const body = `    <section id="${esc(toNcName(ch.id))}" epub:type="${esc(ch.type ?? 'chapter')}" role="${ch.type === 'chapter' || !ch.type ? 'doc-chapter' : 'region'}"${ch.type && ch.type !== 'chapter' ? ` aria-label="${esc(ch.title)}"` : ''}>\n${renderBlocks(ch.blocks, ctx, '      ')}\n    </section>${ch.notes.length ? '\n' + renderNotes(ch.notes, ctx, notesHeading) : ''}`;
    container.set(
      p,
      xhtmlDocument({ viewport, title: ch.title || book.meta.title, lang, css: [encodeHref(relative(p, cssPath))], body, dir: options.dir }),
    );
    const hasSvg = /<svg[\s>]/.test(body);
    xhtmlPages.push({ id: toNcName(`ch-${ch.id}`), path: p, props: hasSvg ? 'svg' : undefined, linear: ch.linear !== false });
  }

  // Table of contents from chapter levels, with h2 sub-entries.
  const toc: TocEntry[] = [];
  const stack: { level: number; entry: TocEntry }[] = [];
  for (const ch of chapters) {
    if (ch.linear === false) continue;
    const p = chapterPath.get(ch)!;
    const entry: TocEntry = { label: ch.title || 'Untitled', href: p, children: [] };
    for (const b of ch.blocks) {
      if (b.t === 'h' && b.level === 2 && b.id) entry.children.push({ label: inlineText(b.c).trim(), href: `${p}#${b.id}`, children: [] });
    }
    const level = Math.max(1, ch.level ?? 1);
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    if (stack.length) stack[stack.length - 1].entry.children.push(entry);
    else toc.push(entry);
    stack.push({ level, entry });
  }

  const firstBody = chapters.find((c) => c.linear !== false && (c.type ?? 'chapter') !== 'frontmatter');
  const landmarks: Landmark[] = [];
  if (book.fixedImagePages && coverRes && chapters.length) coverPagePath = chapterPath.get(chapters[0]);
  if (coverPagePath) landmarks.push({ type: 'cover', label: L.cover, href: coverPagePath });
  // No "toc" landmark: the navigation document is not in the spine, and links
  // to non-spine documents are invalid (EPUBCheck RSC-011).
  if (firstBody) landmarks.push({ type: 'bodymatter', label: L.start, href: chapterPath.get(firstBody)! });

  container.set(
    navPath,
    buildNavDocument({ navPath, title: book.meta.title, lang, toc, landmarks, css: [encodeHref(relative(navPath, cssPath))], tocHeading: options.tocHeading ?? L.toc }),
  );
  const withNcx = options.ncx !== false;
  if (withNcx) {
    const author = book.meta.creators.find((c) => c.role === 'aut')?.name;
    container.set(ncxPath, buildNcx({ ncxPath, uid: identifier, title: book.meta.title, author, toc }));
  }

  container.set(opfPath, buildOpf({ book, identifier, opfPath, navPath, ncxPath: withNcx ? ncxPath : undefined, cssPath, manifestRes, xhtmlPages, modified: options.modified ?? new Date(), dir: options.dir, generator: options.generator }));
  return container;
}

function guessExt(r: Resource): string {
  const m: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg', 'font/ttf': '.ttf', 'font/otf': '.otf', 'font/woff': '.woff', 'font/woff2': '.woff2', 'text/css': '.css' };
  return m[r.mediaType] ?? '.bin';
}

function buildOpf(o: {
  book: BookDoc;
  identifier: string;
  opfPath: string;
  navPath: string;
  ncxPath?: string;
  cssPath: string;
  manifestRes: { id: string; path: string; mediaType: string; props?: string }[];
  xhtmlPages: { id: string; path: string; props?: string; linear: boolean }[];
  modified: Date;
  dir?: string;
  generator?: string;
}): string {
  const { book } = o;
  const m = book.meta;
  const rel = (p: string) => esc(encodeHref(relative(o.opfPath, p)));
  const md: string[] = [];
  md.push(`    <dc:identifier id="pub-id">${esc(o.identifier)}</dc:identifier>`);
  if (m.isbn) {
    md.push(`    <dc:identifier id="isbn">urn:isbn:${esc(normalizeIsbn(m.isbn))}</dc:identifier>`);
    md.push(`    <meta refines="#isbn" property="identifier-type" scheme="onix:codelist5">15</meta>`);
  }
  md.push(`    <dc:title id="title">${esc(m.title || 'Untitled')}</dc:title>`);
  md.push(`    <meta refines="#title" property="title-type">main</meta>`);
  if (m.subtitle) {
    md.push(`    <dc:title id="subtitle">${esc(m.subtitle)}</dc:title>`);
    md.push(`    <meta refines="#subtitle" property="title-type">subtitle</meta>`);
  }
  md.push(`    <dc:language>${esc(m.language || 'en')}</dc:language>`);
  m.creators.forEach((c, i) => {
    const id = `creator-${i + 1}`;
    const el = c.role === 'aut' || !c.role ? 'dc:creator' : 'dc:contributor';
    md.push(`    <${el} id="${id}">${esc(c.name)}</${el}>`);
    md.push(`    <meta refines="#${id}" property="role" scheme="marc:relators">${esc(c.role || 'aut')}</meta>`);
    if (c.fileAs) md.push(`    <meta refines="#${id}" property="file-as">${esc(c.fileAs)}</meta>`);
  });
  if (m.publisher) md.push(`    <dc:publisher>${esc(m.publisher)}</dc:publisher>`);
  if (m.date) md.push(`    <dc:date>${esc(m.date)}</dc:date>`);
  if (m.description) md.push(`    <dc:description>${esc(m.description)}</dc:description>`);
  for (const s of m.subjects) md.push(`    <dc:subject>${esc(s)}</dc:subject>`);
  if (m.rights) md.push(`    <dc:rights>${esc(m.rights)}</dc:rights>`);
  if (m.series) {
    md.push(`    <meta property="belongs-to-collection" id="series">${esc(m.series)}</meta>`);
    md.push(`    <meta refines="#series" property="collection-type">series</meta>`);
    if (m.seriesIndex) md.push(`    <meta refines="#series" property="group-position">${esc(m.seriesIndex)}</meta>`);
  }
  md.push(`    <meta property="dcterms:modified">${w3cDateTime(o.modified)}</meta>`);
  // Accessibility metadata (EPUB Accessibility 1.1 discovery properties).
  const hasImages = o.manifestRes.some((r) => r.mediaType.startsWith('image/'));
  if (book.fixedImagePages) {
    md.push('    <meta property="rendition:layout">pre-paginated</meta>');
    md.push('    <meta property="rendition:spread">none</meta>');
  } else md.push('    <meta property="schema:accessMode">textual</meta>');
  if (hasImages) md.push(`    <meta property="schema:accessMode">visual</meta>`);
  md.push(`    <meta property="schema:accessModeSufficient">${book.fixedImagePages ? 'visual' : 'textual'}</meta>`);
  md.push(`    <meta property="schema:accessibilityFeature">structuralNavigation</meta>`);
  md.push(`    <meta property="schema:accessibilityFeature">tableOfContents</meta>`);
  md.push(`    <meta property="schema:accessibilityFeature">readingOrder</meta>`);
  md.push(`    <meta property="schema:accessibilityHazard">none</meta>`);
  md.push(`    <meta property="schema:accessibilitySummary">${book.fixedImagePages ? 'Scanned page images without a text layer.' : 'Reflowable text with a navigable table of contents and structured headings.'}</meta>`);
  const cover = o.manifestRes.find((r) => r.props === 'cover-image');
  if (cover) md.push(`    <meta name="cover" content="${esc(cover.id)}"/>`);
  if (o.generator !== '') md.push(`    <meta name="generator" content="${esc(o.generator ?? 'LibrePub')}"/>`);

  const items: string[] = [];
  items.push(`    <item id="nav" href="${rel(o.navPath)}" media-type="application/xhtml+xml" properties="nav"/>`);
  if (o.ncxPath) items.push(`    <item id="ncx" href="${rel(o.ncxPath)}" media-type="application/x-dtbncx+xml"/>`);
  items.push(`    <item id="css" href="${rel(o.cssPath)}" media-type="text/css"/>`);
  for (const p of o.xhtmlPages) items.push(`    <item id="${esc(p.id)}" href="${rel(p.path)}" media-type="application/xhtml+xml"${p.props ? ` properties="${p.props}"` : ''}/>`);
  for (const r of o.manifestRes) items.push(`    <item id="${esc(r.id)}" href="${rel(r.path)}" media-type="${esc(r.mediaType)}"${r.props ? ` properties="${r.props}"` : ''}/>`);

  const spine = o.xhtmlPages.map((p) => `    <itemref idref="${esc(p.id)}"${p.linear ? '' : ' linear="no"'}/>`);
  const ppd = o.dir === 'rtl' ? ' page-progression-direction="rtl"' : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="${esc(m.language || 'en')}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
${md.join('\n')}
  </metadata>
  <manifest>
${items.join('\n')}
  </manifest>
  <spine${o.ncxPath ? ' toc="ncx"' : ''}${ppd}>
${spine.join('\n')}
  </spine>
</package>
`;
}
