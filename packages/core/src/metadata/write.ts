/**
 * Write metadata into a package document, following EPUB 3 conventions
 * (refines, title-type, belongs-to-collection) for EPUB 3 books and OPF 2
 * attributes (opf:role, opf:file-as, opf:scheme) for EPUB 2 books. Calibre's
 * series meta is written too, because many library tools read only that.
 */
import type { EpubBook, Creator } from '../epub/model.js';
import { reloadBook } from '../epub/parse.js';
import { NS, localName, removeNode, serializeDocument, walkElements, textContent } from '../xml/dom.js';
import { metadataElement, metadataChildren, normalizeIsbn, isValidIsbn } from './read.js';
import { w3cDateTime } from '../epub/build.js';
import { imageInfo } from '../util/image-info.js';
import { relative, encodeHref, dirname, basename } from '../util/path.js';
import { uuid } from '../doc/model.js';

export interface MetadataEdit {
  title?: string;
  subtitle?: string | null;
  /** Replaces all authors (role "aut"). */
  authors?: { name: string; fileAs?: string }[];
  /** Replaces all translators (role "trl"). */
  translators?: { name: string; fileAs?: string }[];
  /** Replaces all other contributors (edt, ill, …). */
  contributors?: Creator[];
  publisher?: string | null;
  date?: string | null;
  language?: string;
  isbn?: string | null;
  description?: string | null;
  series?: string | null;
  seriesIndex?: string | null;
  subjects?: string[];
  rights?: string | null;
  cover?: { data: Uint8Array; mediaType?: string } | null;
}

export interface MetadataWriteResult {
  changes: string[];
  warnings: string[];
}

interface W {
  book: EpubBook;
  doc: Document;
  meta: Element;
  v3: boolean;
}

function setText(el: Element, text: string): void {
  while (el.firstChild) el.removeChild(el.firstChild);
  el.appendChild(el.ownerDocument.createTextNode(text));
}

function isDc(el: Element, name: string): boolean {
  return localName(el) === name && (el.namespaceURI === NS.dc || el.nodeName.startsWith('dc:'));
}

function dcEls(w: W, name: string): Element[] {
  return metadataChildren(w.meta).filter((c) => isDc(c, name));
}

function usedIds(doc: Document): Set<string> {
  const s = new Set<string>();
  walkElements(doc, (el) => {
    const id = el.getAttribute('id');
    if (id) s.add(id);
  });
  return s;
}

function newId(doc: Document, base: string): string {
  const used = usedIds(doc);
  let i = 1;
  while (used.has(`${base}${i}`)) i++;
  return `${base}${i}`;
}

/** Remove an element and every <meta refines="#its-id">. */
function removeWithRefinements(w: W, el: Element): void {
  const id = el.getAttribute('id');
  if (id) for (const c of metadataChildren(w.meta)) if (c.getAttribute('refines') === `#${id}`) removeNode(c);
  removeNode(el);
}

function appendAfterLast(w: W, el: Element, sameAs?: string): void {
  const siblings = sameAs ? metadataChildren(w.meta).filter((c) => c.nodeName === sameAs) : [];
  const last = siblings[siblings.length - 1];
  if (last && last.parentNode === w.meta) w.meta.insertBefore(el, last.nextSibling);
  else w.meta.appendChild(el);
}

function addDc(w: W, name: string, value: string, id?: string): Element {
  const el = w.doc.createElementNS(NS.dc, `dc:${name}`);
  if (id) el.setAttribute('id', id);
  setText(el, value);
  appendAfterLast(w, el, `dc:${name}`);
  return el;
}

function addRefine(w: W, id: string, property: string, value: string, scheme?: string): void {
  const el = w.doc.createElementNS(NS.opf, 'meta');
  el.setAttribute('refines', `#${id}`);
  el.setAttribute('property', property);
  if (scheme) el.setAttribute('scheme', scheme);
  setText(el, value);
  w.meta.appendChild(el);
}

function roleOf(w: W, el: Element): string | undefined {
  const a = el.getAttributeNS(NS.opf, 'role') || el.getAttribute('opf:role');
  if (a) return a.toLowerCase();
  const id = el.getAttribute('id');
  if (!id) return undefined;
  const r = metadataChildren(w.meta).find((c) => c.getAttribute('refines') === `#${id}` && c.getAttribute('property') === 'role');
  return r ? textContent(r).toLowerCase() : undefined;
}

function writeCreators(w: W, list: { name: string; fileAs?: string; role: string }[], match: (role: string | undefined) => boolean, elName: 'creator' | 'contributor'): void {
  for (const el of [...dcEls(w, 'creator'), ...dcEls(w, 'contributor')]) if (match(roleOf(w, el))) removeWithRefinements(w, el);
  for (const c of list) {
    if (!c.name.trim()) continue;
    const id = newId(w.doc, elName === 'creator' ? 'creator' : 'contrib');
    const el = addDc(w, elName, c.name.trim(), id);
    if (w.v3) {
      addRefine(w, id, 'role', c.role, 'marc:relators');
      if (c.fileAs) addRefine(w, id, 'file-as', c.fileAs);
    } else {
      el.setAttributeNS(NS.opf, 'opf:role', c.role);
      if (c.fileAs) el.setAttributeNS(NS.opf, 'opf:file-as', c.fileAs);
    }
  }
}

function setSingleDc(w: W, name: string, value: string | null | undefined): boolean {
  if (value === undefined) return false;
  const els = dcEls(w, name);
  if (value === null || value.trim() === '') {
    for (const el of els) removeWithRefinements(w, el);
    return els.length > 0;
  }
  if (els.length) {
    setText(els[0], value.trim());
    for (const el of els.slice(1)) removeWithRefinements(w, el);
  } else addDc(w, name, value.trim());
  return true;
}

export function writeMetadata(book: EpubBook, edit: MetadataEdit, now = new Date()): MetadataWriteResult {
  const doc = book.opfDoc;
  let meta = metadataElement(doc);
  if (!meta) {
    meta = doc.createElementNS(NS.opf, 'metadata');
    doc.documentElement.insertBefore(meta, doc.documentElement.firstChild);
  }
  if (!meta.getAttribute('xmlns:dc') && meta.lookupNamespaceURI('dc') !== NS.dc) meta.setAttribute('xmlns:dc', NS.dc);
  if (book.majorVersion === 2 && meta.lookupNamespaceURI('opf') !== NS.opf) meta.setAttribute('xmlns:opf', NS.opf);
  const w: W = { book, doc, meta, v3: book.majorVersion === 3 };
  const changes: string[] = [];
  const warnings: string[] = [];

  if (edit.title !== undefined || edit.subtitle !== undefined) {
    const titles = dcEls(w, 'title');
    const title = edit.title ?? book.metadata.title;
    const subtitle = edit.subtitle === undefined ? book.metadata.subtitle : edit.subtitle;
    for (const t of titles) removeWithRefinements(w, t);
    const id = newId(doc, 'title');
    addDc(w, 'title', title || 'Untitled', id);
    if (w.v3) addRefine(w, id, 'title-type', 'main');
    if (subtitle) {
      if (w.v3) {
        const sid = newId(doc, 'subtitle');
        addDc(w, 'title', subtitle, sid);
        addRefine(w, sid, 'title-type', 'subtitle');
      } else addDc(w, 'title', subtitle);
    }
    changes.push(`Title: ${title}${subtitle ? ` — ${subtitle}` : ''}`);
  }
  if (edit.authors) {
    writeCreators(w, edit.authors.map((a) => ({ ...a, role: 'aut' })), (r) => !r || r === 'aut', 'creator');
    changes.push(`Authors: ${edit.authors.map((a) => a.name).join(', ') || '(none)'}`);
  }
  if (edit.translators) {
    writeCreators(w, edit.translators.map((a) => ({ ...a, role: 'trl' })), (r) => r === 'trl', 'contributor');
    changes.push(`Translators: ${edit.translators.map((a) => a.name).join(', ') || '(none)'}`);
  }
  if (edit.contributors) {
    writeCreators(w, edit.contributors.map((c) => ({ name: c.name, fileAs: c.fileAs, role: c.role ?? 'ctb' })), (r) => !!r && r !== 'aut' && r !== 'trl', 'contributor');
    changes.push(`Contributors: ${edit.contributors.map((a) => `${a.name} (${a.role})`).join(', ') || '(none)'}`);
  }
  if (setSingleDc(w, 'publisher', edit.publisher)) changes.push(`Publisher: ${edit.publisher ?? '(removed)'}`);
  if (edit.date !== undefined) {
    if (edit.date && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(edit.date.trim())) warnings.push(`Date "${edit.date}" is not in YYYY[-MM[-DD]] form`);
    if (setSingleDc(w, 'date', edit.date)) changes.push(`Date: ${edit.date ?? '(removed)'}`);
  }
  if (edit.language !== undefined) {
    for (const el of dcEls(w, 'language')) removeWithRefinements(w, el);
    addDc(w, 'language', edit.language.trim() || 'und');
    changes.push(`Language: ${edit.language}`);
  }
  if (setSingleDc(w, 'description', edit.description)) changes.push('Description updated');
  if (setSingleDc(w, 'rights', edit.rights)) changes.push(`Rights: ${edit.rights ?? '(removed)'}`);
  if (edit.subjects) {
    for (const el of dcEls(w, 'subject')) removeWithRefinements(w, el);
    for (const s of edit.subjects.map((x) => x.trim()).filter(Boolean)) addDc(w, 'subject', s);
    changes.push(`Subjects: ${edit.subjects.join(', ') || '(none)'}`);
  }
  if (edit.isbn !== undefined) {
    const uidRef = doc.documentElement.getAttribute('unique-identifier');
    for (const el of dcEls(w, 'identifier')) {
      const v = textContent(el);
      const scheme = (el.getAttributeNS(NS.opf, 'scheme') || el.getAttribute('opf:scheme') || '').toLowerCase();
      const isIsbn = scheme === 'isbn' || /^(urn:)?isbn:/i.test(v) || (isValidIsbn(v) && !/uuid/i.test(v));
      if (isIsbn && el.getAttribute('id') !== uidRef) removeWithRefinements(w, el);
      else if (isIsbn && edit.isbn) setText(el, w.v3 ? `urn:isbn:${normalizeIsbn(edit.isbn)}` : normalizeIsbn(edit.isbn));
    }
    if (edit.isbn) {
      if (!isValidIsbn(edit.isbn)) warnings.push(`ISBN "${edit.isbn}" has an invalid check digit`);
      const exists = dcEls(w, 'identifier').some((el) => normalizeIsbn(textContent(el)) === normalizeIsbn(edit.isbn!));
      if (!exists) {
        const id = newId(doc, 'isbn');
        const el = addDc(w, 'identifier', w.v3 ? `urn:isbn:${normalizeIsbn(edit.isbn)}` : normalizeIsbn(edit.isbn), id);
        if (w.v3) addRefine(w, id, 'identifier-type', '15', 'onix:codelist5');
        else el.setAttributeNS(NS.opf, 'opf:scheme', 'ISBN');
      }
      changes.push(`ISBN: ${normalizeIsbn(edit.isbn)}`);
    } else changes.push('ISBN removed');
    // Never leave the package without its unique identifier.
    if (!dcEls(w, 'identifier').some((el) => el.getAttribute('id') === uidRef)) {
      const id = uidRef || 'pub-id';
      addDc(w, 'identifier', `urn:uuid:${uuid()}`, id);
      doc.documentElement.setAttribute('unique-identifier', id);
    }
  }
  if (edit.series !== undefined || edit.seriesIndex !== undefined) {
    const series = edit.series === undefined ? book.metadata.series : edit.series;
    const index = edit.seriesIndex === undefined ? book.metadata.seriesIndex : edit.seriesIndex;
    for (const c of metadataChildren(meta)) {
      const prop = c.getAttribute('property');
      const name = c.getAttribute('name');
      if ((prop === 'belongs-to-collection' && !c.hasAttribute('refines')) || name === 'calibre:series' || name === 'calibre:series_index') removeWithRefinements(w, c);
    }
    if (series) {
      if (w.v3) {
        const id = newId(doc, 'series');
        const el = doc.createElementNS(NS.opf, 'meta');
        el.setAttribute('property', 'belongs-to-collection');
        el.setAttribute('id', id);
        setText(el, series);
        meta.appendChild(el);
        addRefine(w, id, 'collection-type', 'series');
        if (index) addRefine(w, id, 'group-position', index);
      }
      const cs = doc.createElementNS(NS.opf, 'meta');
      cs.setAttribute('name', 'calibre:series');
      cs.setAttribute('content', series);
      meta.appendChild(cs);
      if (index) {
        const ci = doc.createElementNS(NS.opf, 'meta');
        ci.setAttribute('name', 'calibre:series_index');
        ci.setAttribute('content', index);
        meta.appendChild(ci);
      }
      changes.push(`Series: ${series}${index ? ` #${index}` : ''}`);
    } else changes.push('Series removed');
  }
  if (edit.cover !== undefined) changes.push(...writeCover(w, edit.cover, warnings));

  if (w.v3) {
    for (const c of metadataChildren(meta)) if (c.getAttribute('property') === 'dcterms:modified' && !c.hasAttribute('refines')) removeNode(c);
    const el = doc.createElementNS(NS.opf, 'meta');
    el.setAttribute('property', 'dcterms:modified');
    setText(el, w3cDateTime(now));
    meta.appendChild(el);
  }
  book.container.set(book.opfPath, serializeDocument(doc));
  Object.assign(book, reloadBook(book.container, book.opfPath, doc, book.issues));
  return { changes, warnings };
}

function writeCover(w: W, cover: { data: Uint8Array; mediaType?: string } | null, warnings: string[]): string[] {
  const { book, doc, meta } = w;
  const manifestEl = doc.getElementsByTagNameNS(NS.opf, 'manifest')[0] ?? doc.getElementsByTagName('manifest')[0];
  const items = Array.from(manifestEl?.getElementsByTagName('item') ?? []) as Element[];
  const current = book.metadata.coverImageId ? items.find((i) => i.getAttribute('id') === book.metadata.coverImageId) : undefined;
  const metaCover = metadataChildren(meta).find((c) => localName(c) === 'meta' && c.getAttribute('name') === 'cover');
  if (cover === null) {
    if (current) {
      const props = (current.getAttribute('properties') ?? '').split(/\s+/).filter((p) => p && p !== 'cover-image');
      if (props.length) current.setAttribute('properties', props.join(' '));
      else current.removeAttribute('properties');
    }
    if (metaCover) removeNode(metaCover);
    return ['Cover declaration removed (the image file is kept)'];
  }
  const info = imageInfo(cover.data);
  const mediaType = info?.mediaType ?? cover.mediaType;
  if (!mediaType || !['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml'].includes(mediaType)) {
    warnings.push('The cover must be a JPEG, PNG, GIF, WebP or SVG image');
    return [];
  }
  if (mediaType === 'image/webp') warnings.push('WebP covers are not shown by Kobo e-ink readers or Kindle; JPEG is the safest choice');
  const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg' }[mediaType]!;
  const currentItem = current ? book.manifest.find((m) => m.id === current.getAttribute('id')) : undefined;
  let path: string;
  let item: Element;
  if (currentItem?.path && currentItem.mediaType === mediaType) {
    path = currentItem.path;
    item = current!;
  } else {
    const dir = currentItem?.path ? dirname(currentItem.path) : dirname(book.opfPath) ? `${dirname(book.opfPath)}/images` : 'images';
    path = `${dir}/cover${ext}`;
    let n = 2;
    while (book.container.has(path) && path !== currentItem?.path) path = `${dir}/cover-${n++}${ext}`;
    item = doc.createElementNS(NS.opf, 'item');
    item.setAttribute('id', newId(doc, 'cover-image'));
    item.setAttribute('href', encodeHref(relative(book.opfPath, path)));
    item.setAttribute('media-type', mediaType);
    manifestEl.appendChild(item);
    // Point existing references to the old cover at the new file.
    if (currentItem?.path) {
      const oldPath = currentItem.path;
      for (const m of book.manifest) {
        if (m.mediaType !== 'application/xhtml+xml' || !m.path) continue;
        const src = book.container.text(m.path);
        if (!src || !src.includes(basename(oldPath))) continue;
        const oldRel = encodeHref(relative(m.path, oldPath));
        const newRel = encodeHref(relative(m.path, path));
        const replaced = src.split(`"${oldRel}"`).join(`"${newRel}"`);
        if (replaced !== src) book.container.set(m.path, replaced);
      }
      const props = (current!.getAttribute('properties') ?? '').split(/\s+/).filter((p) => p && p !== 'cover-image');
      if (props.length) current!.setAttribute('properties', props.join(' '));
      else current!.removeAttribute('properties');
    }
  }
  book.container.set(path, cover.data);
  if (w.v3) {
    const props = (item.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean);
    if (!props.includes('cover-image')) item.setAttribute('properties', [...props, 'cover-image'].join(' '));
  }
  if (metaCover) metaCover.setAttribute('content', item.getAttribute('id')!);
  else {
    const el = doc.createElementNS(NS.opf, 'meta');
    el.setAttribute('name', 'cover');
    el.setAttribute('content', item.getAttribute('id')!);
    meta.appendChild(el);
  }
  return [`Cover image set (${mediaType}${info?.width ? `, ${info.width}×${info.height}` : ''})`];
}
