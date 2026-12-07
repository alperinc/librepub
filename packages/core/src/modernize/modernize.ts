/**
 * Upgrade an EPUB 2 publication to EPUB 3.3 (and tidy an existing EPUB 3).
 *
 *  - package version 3.0, dcterms:modified, OPF 2 attributes (opf:role,
 *    opf:file-as, opf:scheme, opf:event) converted to EPUB 3 refinements;
 *  - an EPUB 3 navigation document generated from the NCX, with landmarks
 *    taken from the <guide> (the NCX is kept for older readers);
 *  - content documents get the HTML5 doctype, the epub namespace, a charset
 *    meta and no undeclared entities;
 *  - cover-image, svg/scripted/mathml/remote-resources properties and font
 *    media types are set correctly; calibre series become belongs-to-collection.
 */
import { openEpub, reloadBook } from '../epub/parse.js';
import type { EpubBook, TocEntry } from '../epub/model.js';
import { NS, localName, removeNode, serializeDocument, textContent, firstChildByName, childrenByName } from '../xml/dom.js';
import { metadataElement, metadataChildren, identifierScheme, normalizeIsbn } from '../metadata/read.js';
import { applyRepairsToBook } from '../repair/repair.js';
import { buildNavDocument, type Landmark } from '../epub/nav.js';
import { tocFromContent } from '../epub/toc-from-content.js';
import { dirname } from '../util/path.js';
import { validateEpubBytes } from '../validate/validate.js';
import type { ValidationReport } from '../validate/types.js';

export interface ModernizeOptions {
  now?: Date;
  /** Replace obsolete HTML elements (<center>, <font>…) — changes appearance slightly. */
  replaceObsoleteElements?: boolean;
  /** Add basic accessibility metadata. */
  addAccessibilityMetadata?: boolean;
  /** Keep the EPUB 2 NCX for older readers (default true). */
  keepNcx?: boolean;
}

export interface ModernizeResult {
  bytes: Uint8Array;
  fromVersion: string;
  toVersion: string;
  changes: string[];
  before: ValidationReport;
  after: ValidationReport;
}

const GUIDE_TO_LANDMARK: Record<string, string> = {
  cover: 'cover',
  toc: 'toc',
  text: 'bodymatter',
  'title-page': 'titlepage',
  copyright: 'copyright-page',
  'copyright-page': 'copyright-page',
  dedication: 'dedication',
  preface: 'preface',
  foreword: 'foreword',
  acknowledgements: 'acknowledgments',
  colophon: 'colophon',
  bibliography: 'bibliography',
  glossary: 'glossary',
  index: 'index',
  epigraph: 'epigraph',
  'loi': 'loi',
  'lot': 'lot',
};

function setText(el: Element, text: string): void {
  while (el.firstChild) el.removeChild(el.firstChild);
  el.appendChild(el.ownerDocument.createTextNode(text));
}

function upgradePackageMetadata(book: EpubBook, changes: string[]): void {
  const doc = book.opfDoc;
  const pkg = doc.documentElement;
  const meta = metadataElement(doc);
  if (!meta) return;
  if (pkg.getAttribute('version') !== '3.0') {
    changes.push(`Package version ${pkg.getAttribute('version') || '(none)'} → 3.0`);
    pkg.setAttribute('version', '3.0');
  }
  // Flatten legacy <dc-metadata>/<x-metadata> wrappers.
  for (const wrapper of [...childrenByName(meta, 'dc-metadata'), ...childrenByName(meta, 'x-metadata')]) {
    while (wrapper.firstChild) meta.insertBefore(wrapper.firstChild, wrapper);
    removeNode(wrapper);
    changes.push(`Removed legacy <${wrapper.nodeName}> wrapper`);
  }
  let counter = 0;
  const used = new Set<string>();
  for (const el of metadataChildren(meta)) if (el.getAttribute('id')) used.add(el.getAttribute('id')!);
  const ensureId = (el: Element, base: string) => {
    let id = el.getAttribute('id');
    if (id) return id;
    do id = `${base}${++counter}`;
    while (used.has(id));
    used.add(id);
    el.setAttribute('id', id);
    return id;
  };
  const refine = (id: string, property: string, value: string, scheme?: string) => {
    const m = doc.createElementNS(NS.opf, 'meta');
    m.setAttribute('refines', `#${id}`);
    m.setAttribute('property', property);
    if (scheme) m.setAttribute('scheme', scheme);
    setText(m, value);
    meta.appendChild(m);
  };
  const takeAttr = (el: Element, local: string): string | null => {
    let v: string | null = null;
    for (let i = el.attributes.length - 1; i >= 0; i--) {
      const a = el.attributes[i];
      const ln = a.localName || a.name.replace(/^.*:/, '');
      if (ln === local && (a.namespaceURI === NS.opf || a.name.startsWith('opf:'))) {
        v = a.value;
        el.removeAttributeNode(a);
      }
    }
    return v;
  };
  let converted = 0;
  const titleEls = metadataChildren(meta).filter((c) => localName(c) === 'title' && c.namespaceURI === NS.dc);
  if (titleEls.length) {
    const tid = ensureId(titleEls[0], 'title');
    if (!metadataChildren(meta).some((c) => c.getAttribute('refines') === `#${tid}` && c.getAttribute('property') === 'title-type')) refine(tid, 'title-type', 'main');
  }
  for (const el of metadataChildren(meta)) {
    const isDc = el.namespaceURI === NS.dc || el.nodeName.startsWith('dc:');
    if (!isDc) continue;
    const name = localName(el);
    if (name === 'creator' || name === 'contributor') {
      const role = takeAttr(el, 'role');
      const fileAs = takeAttr(el, 'file-as');
      if (role || fileAs) {
        const id = ensureId(el, name === 'creator' ? 'creator' : 'contrib');
        if (role) refine(id, 'role', role.toLowerCase(), 'marc:relators');
        if (fileAs) refine(id, 'file-as', fileAs);
        converted++;
      }
    } else if (name === 'identifier') {
      const scheme = takeAttr(el, 'scheme');
      const value = textContent(el);
      const kind = identifierScheme(value, scheme);
      if (kind === 'isbn' && !/^urn:isbn:/i.test(value)) {
        setText(el, `urn:isbn:${normalizeIsbn(value)}`);
        converted++;
      } else if (kind === 'uuid' && !/^urn:uuid:/i.test(value)) {
        setText(el, `urn:uuid:${value.replace(/^uuid:/i, '')}`);
        converted++;
      } else if (scheme) converted++;
    } else if (name === 'date') {
      const event = takeAttr(el, 'event');
      if (event && event !== 'publication' && event !== 'original-publication' && metadataChildren(meta).filter((c) => localName(c) === 'date').length > 1) {
        removeNode(el);
        changes.push(`Removed secondary date (event "${event}"); EPUB 3 allows a single publication date`);
      } else if (event) converted++;
    }
    // Any remaining opf:* attribute is not allowed in EPUB 3.
    for (let i = el.attributes.length - 1; i >= 0; i--) {
      const a = el.attributes[i];
      if (a.namespaceURI === NS.opf || a.name.startsWith('opf:')) el.removeAttributeNode(a);
    }
  }
  if (converted) changes.push(`Converted ${converted} OPF 2 metadata attribute${converted === 1 ? '' : 's'} to EPUB 3 refinements`);

  // calibre:series → belongs-to-collection
  const cSeries = metadataChildren(meta).find((c) => c.getAttribute('name') === 'calibre:series');
  const hasCollection = metadataChildren(meta).some((c) => c.getAttribute('property') === 'belongs-to-collection');
  if (cSeries && !hasCollection) {
    const idx = metadataChildren(meta).find((c) => c.getAttribute('name') === 'calibre:series_index')?.getAttribute('content');
    const m = doc.createElementNS(NS.opf, 'meta');
    m.setAttribute('property', 'belongs-to-collection');
    const id = ensureId(m, 'series');
    setText(m, cSeries.getAttribute('content') ?? '');
    meta.appendChild(m);
    refine(id, 'collection-type', 'series');
    if (idx) refine(id, 'group-position', idx.replace(/\.0+$/, ''));
    changes.push(`Series "${cSeries.getAttribute('content')}" declared as an EPUB 3 collection`);
  }
  // xmlns:opf on <metadata> is no longer needed once opf:* attributes are gone.
  if (meta.hasAttribute('xmlns:opf')) meta.removeAttribute('xmlns:opf');
}

function guideLandmarks(book: EpubBook): Landmark[] {
  const out: Landmark[] = [];
  const seen = new Set<string>();
  for (const g of book.guide) {
    const type = GUIDE_TO_LANDMARK[g.type.toLowerCase()];
    const p = g.href.split('#')[0];
    // Landmarks may only point to spine documents (EPUBCheck RSC-011).
    const inSpine = book.spine.some((s) => book.manifest.find((m) => m.id === s.idref)?.path === p);
    if (!type || type === 'toc' || seen.has(type) || !p || !inSpine) continue;
    seen.add(type);
    out.push({ type, label: g.title || type, href: g.href });
  }
  return out;
}

function validToc(book: EpubBook, entries: TocEntry[]): TocEntry[] {
  return entries
    .map((e) => ({ ...e, children: validToc(book, e.children) }))
    .filter((e) => {
      const p = e.href.split('#')[0];
      return (p && book.container.has(p)) || (!p && e.children.length);
    });
}

function generateNav(book: EpubBook, changes: string[]): void {
  if (book.navPath) return;
  const navPath = dirname(book.opfPath) ? `${dirname(book.opfPath)}/nav.xhtml` : 'nav.xhtml';
  let toc = validToc(book, book.toc);
  const source = toc.length ? 'the NCX' : 'chapter headings';
  if (!toc.length) toc = tocFromContent(book);
  const lang = book.metadata.languages[0] ?? 'en';
  const finalPath = book.container.has(navPath) ? navPath.replace(/nav\.xhtml$/, 'nav-epub3.xhtml') : navPath;
  book.container.set(
    finalPath,
    buildNavDocument({ navPath: finalPath, title: book.metadata.title || 'Contents', lang, toc, landmarks: guideLandmarks(book), tocHeading: lang.startsWith('tr') ? 'İçindekiler' : 'Contents' }),
  );
  const manifest = firstChildByName(book.opfDoc.documentElement, 'manifest')!;
  const item = book.opfDoc.createElementNS(NS.opf, 'item');
  item.setAttribute('id', book.manifest.some((m) => m.id === 'nav') ? 'nav-epub3' : 'nav');
  item.setAttribute('href', finalPath.slice(dirname(book.opfPath) ? dirname(book.opfPath).length + 1 : 0));
  item.setAttribute('media-type', 'application/xhtml+xml');
  item.setAttribute('properties', 'nav');
  manifest.appendChild(item);
  changes.push(`Generated the EPUB 3 navigation document "${finalPath}" from ${source} (${toc.length} entries)`);
}

function modernizeContentHead(book: EpubBook, changes: string[]): void {
  let n = 0;
  for (const m of book.manifest) {
    if (m.mediaType !== 'application/xhtml+xml' || !m.path || !book.container.has(m.path)) continue;
    const src = book.container.text(m.path)!;
    let out = src.replace(/<meta\s+http-equiv\s*=\s*["']Content-Type["'][^>]*\/?>/i, '<meta charset="UTF-8"/>');
    out = out.replace(/<!DOCTYPE\s+html\s+PUBLIC[^>]*>/i, '<!DOCTYPE html>');
    if (!/<!DOCTYPE/i.test(out)) out = out.replace(/(<\?xml[^>]*\?>\s*)?/, (d) => `${d || '<?xml version="1.0" encoding="UTF-8"?>\n'}<!DOCTYPE html>\n`);
    if (out !== src) {
      book.container.set(m.path, out);
      n++;
    }
  }
  if (n) changes.push(`Updated ${n} content document head${n === 1 ? '' : 's'} (HTML5 doctype, charset)`);
}

export function modernizeEpub(bytes: Uint8Array, options: ModernizeOptions = {}): ModernizeResult {
  const now = options.now ?? new Date();
  const before = validateEpubBytes(bytes);
  if (before.drm.protected) throw new Error('This book is DRM-protected; LibrePub does not modify protected books.');
  const book = openEpub(bytes);
  const fromVersion = book.version;
  const changes: string[] = [];

  upgradePackageMetadata(book, changes);
  book.container.set(book.opfPath, serializeDocument(book.opfDoc));
  Object.assign(book, reloadBook(book.container, book.opfPath, book.opfDoc, []));

  modernizeContentHead(book, changes);
  generateNav(book, changes);
  book.container.set(book.opfPath, serializeDocument(book.opfDoc));
  Object.assign(book, reloadBook(book.container, book.opfPath, book.opfDoc, []));

  const ids = [
    'ocf.remove-junk',
    'opf.unique-identifier',
    'opf.remove-empty-metadata',
    'opf.date-format',
    'opf.media-type',
    'opf.cover',
    'opf.remove-dangling-refines',
    'xhtml.encoding',
    'xhtml.entities',
    'xhtml.epub-ns',
    'xhtml.lang',
    'xhtml.title',
    'ncx.uid',
  ];
  if (options.replaceObsoleteElements !== false) ids.push('xhtml.obsolete');
  if (options.addAccessibilityMetadata) ids.push('acc.metadata');
  ids.push('opf.properties', 'opf.modified');
  for (const a of applyRepairsToBook(book, ids, now)) changes.push(`${a.title}: ${a.changes.length} change${a.changes.length === 1 ? '' : 's'}`);

  if (options.keepNcx === false && book.ncxPath) {
    const ncxItem = book.manifest.find((m) => m.path === book.ncxPath);
    const manifest = firstChildByName(book.opfDoc.documentElement, 'manifest')!;
    for (const it of childrenByName(manifest, 'item')) if (it.getAttribute('id') === ncxItem?.id) removeNode(it);
    firstChildByName(book.opfDoc.documentElement, 'spine')?.removeAttribute('toc');
    book.container.delete(book.ncxPath);
    book.container.set(book.opfPath, serializeDocument(book.opfDoc));
    changes.push('Removed the EPUB 2 NCX');
  }
  const out = book.container.toZip();
  const after = validateEpubBytes(out);
  return { bytes: out, fromVersion, toVersion: '3.0', changes, before, after };
}
