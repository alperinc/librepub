import type { EpubBook, TocEntry } from './model.js';
import { readingOrder } from './model.js';
import { parseXml, descendantsByName, textContent, walkElements, localName, firstChildByName } from '../xml/dom.js';

/**
 * Derive a table of contents from the content itself: the first heading of
 * each spine document (or its <title>), with h2 headings that carry ids as
 * children.
 */
export function tocFromContent(book: EpubBook): TocEntry[] {
  const out: TocEntry[] = [];
  for (const item of readingOrder(book)) {
    if (!item.path || item.properties.includes('nav') || item.mediaType !== 'application/xhtml+xml') continue;
    const src = book.container.text(item.path);
    if (!src) continue;
    const { doc } = parseXml(src, { mode: 'xhtml' });
    if (!doc) continue;
    const body = descendantsByName(doc, 'body')[0];
    if (!body) continue;
    let title = '';
    let titleLevel = 9;
    const subs: TocEntry[] = [];
    walkElements(body, (el) => {
      const n = localName(el);
      const m = /^h([1-6])$/.exec(n);
      if (!m) return;
      const level = Number(m[1]);
      const t = textContent(el);
      if (!t) return false;
      if (!title || (level < titleLevel && subs.length === 0)) {
        if (!title) {
          title = t;
          titleLevel = level;
        }
        return false;
      }
      const id = el.getAttribute('id');
      if (level === titleLevel + 1 && id) subs.push({ label: t, href: `${item.path}#${id}`, children: [] });
      return false;
    });
    if (!title) {
      const head = descendantsByName(doc, 'head')[0];
      const t = head ? textContent(firstChildByName(head, 'title')) : '';
      // Skip untitled, nearly-empty documents (cover pages, separators).
      const bodyText = textContent(body);
      if (!t && bodyText.length < 40) continue;
      title = t || bodyText.slice(0, 60).trim() + (bodyText.length > 60 ? '…' : '');
    }
    out.push({ label: title, href: item.path, children: subs });
  }
  return out;
}
