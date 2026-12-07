/**
 * EPUB → IR, used for EPUB → PDF / TXT / Markdown / HTML. Each spine document
 * becomes a chapter; ids are namespaced per file so cross-file links keep
 * working in single-file outputs.
 */
import type { EpubBook } from '../epub/model.js';
import { readingOrder } from '../epub/model.js';
import { openEpub } from '../epub/parse.js';
import type { BookDoc, Chapter, Resource, BookMeta } from '../doc/model.js';
import { parseXml, descendantsByName, textContent } from '../xml/dom.js';
import { htmlToXhtml } from '../xml/html.js';
import { liteFromDom, type LiteElement, find } from './lite-dom.js';
import { liteToBlocks } from './from-html.js';
import { parseHref, resolve, basename } from '../util/path.js';
import { isImageType } from '../util/mime.js';
import { authorsOf } from '../metadata/read.js';

export class DrmProtectedError extends Error {
  constructor(scheme?: string) {
    super(`This book is protected by DRM${scheme && scheme !== 'unknown' ? ` (${scheme})` : ''}. LibrePub does not remove DRM.`);
    this.name = 'DrmProtectedError';
  }
}

function fileKey(path: string, index: number): string {
  return `f${index}`;
}

export function epubToIr(input: Uint8Array | EpubBook): BookDoc {
  const book = input instanceof Uint8Array ? openEpub(input) : input;
  if (book.drm.protected) throw new DrmProtectedError(book.drm.scheme);
  const warnings: string[] = [];
  const md = book.metadata;
  const meta: BookMeta = {
    title: md.title || 'Untitled',
    subtitle: md.subtitle,
    creators: [
      ...authorsOf(md).map((c) => ({ name: c.name, role: 'aut', fileAs: c.fileAs })),
      ...[...md.creators, ...md.contributors].filter((c) => c.role && c.role !== 'aut').map((c) => ({ name: c.name, role: c.role!, fileAs: c.fileAs })),
    ],
    publisher: md.publisher,
    date: md.date,
    language: md.languages[0] ?? 'en',
    isbn: md.identifiers.find((i) => i.scheme === 'isbn')?.value.replace(/^urn:isbn:/i, ''),
    identifier: md.uniqueIdentifier,
    description: md.description,
    subjects: md.subjects,
    rights: md.rights,
    series: md.series,
    seriesIndex: md.seriesIndex,
  };

  const order = readingOrder(book).filter((m) => m.mediaType === 'application/xhtml+xml' && m.path);
  const fileIndex = new Map<string, number>();
  order.forEach((m, i) => fileIndex.set(m.path!, i));

  const resources: Resource[] = [];
  const resByPath = new Map<string, string>();
  const resource = (path: string): string | null => {
    if (resByPath.has(path)) return resByPath.get(path)!;
    const data = book.container.get(path);
    const item = book.manifest.find((m) => m.path === path);
    if (!data || !item || !isImageType(item.mediaType)) return null;
    const id = `r${resources.length + 1}`;
    resources.push({ id, name: basename(path), mediaType: item.mediaType, data });
    resByPath.set(path, id);
    return id;
  };

  // Chapter titles from the TOC where available.
  const tocTitle = new Map<string, string>();
  const walk = (es: typeof book.toc) => {
    for (const e of es) {
      const p = e.href.split('#')[0];
      if (p && !tocTitle.has(p) && e.label) tocTitle.set(p, e.label);
      walk(e.children);
    }
  };
  walk(book.toc);

  const chapters: Chapter[] = [];
  for (const item of order) {
    const path = item.path!;
    const idx = fileIndex.get(path)!;
    const key = fileKey(path, idx);
    let src = book.container.text(path) ?? '';
    let { doc } = parseXml(src, { mode: 'xhtml' });
    if (!doc) {
      // Malformed chapter: recover with the HTML parser rather than losing it.
      src = htmlToXhtml(src);
      doc = parseXml(src, { mode: 'xhtml' }).doc;
      warnings.push(`"${path}" was malformed and was read with the HTML parser`);
    }
    if (!doc) continue;
    const bodyEl = descendantsByName(doc, 'body')[0];
    if (!bodyEl) continue;
    const lite = liteFromDom(bodyEl) as LiteElement;
    const { blocks, notes } = liteToBlocks(lite, {
      mapId: (id) => `${key}-${id}`,
      resolveResource: (s) => {
        const ph = parseHref(s);
        if (ph.external) return null;
        const p = resolve(path, ph.path);
        return p ? resource(p) : null;
      },
      resolveLink: (href) => {
        const ph = parseHref(href);
        if (ph.external) return /^javascript:/i.test(href) ? null : href;
        const target = ph.path ? resolve(path, ph.path) : path;
        if (!target) return null;
        const ti = fileIndex.get(target);
        if (ti === undefined) return null;
        const tkey = fileKey(target, ti);
        return ph.fragment ? `#${tkey}-${ph.fragment}` : `#${tkey}`;
      },
      warn: (w) => warnings.push(`${path}: ${w}`),
    });
    // SVG cover pages: keep the image.
    if (!blocks.length) {
      const img = find(lite, (e) => e.name === 'image' || e.name === 'img');
      const href = img?.attrs['xlink:href'] ?? img?.attrs.href ?? img?.attrs.src;
      if (href) {
        const p = resolve(path, parseHref(href).path);
        const rid = p ? resource(p) : null;
        if (rid) blocks.push({ t: 'figure', src: rid, alt: '' });
      }
    }
    if (!blocks.length && !notes.length) continue;
    const h = blocks.find((b) => b.t === 'h');
    const title = tocTitle.get(path) ?? (h && h.t === 'h' ? h.c.map((c) => ('v' in c ? c.v : '')).join('').trim() : '') ?? '';
    const headTitle = textContent(descendantsByName(doc, 'title')[0]);
    chapters.push({
      id: key,
      title: title || headTitle || `${chapters.length + 1}`,
      blocks,
      notes,
      linear: book.spine.find((s) => s.idref === item.id)?.linear !== false,
      type: item.properties.includes('nav') ? 'toc' : undefined,
    });
  }
  const coverItem = md.coverImageId ? book.manifest.find((m) => m.id === md.coverImageId) : undefined;
  const cover = coverItem?.path ? resource(coverItem.path) ?? undefined : undefined;
  return { meta, chapters, resources, cover, warnings };
}
