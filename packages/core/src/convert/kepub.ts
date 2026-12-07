/**
 * EPUB → KEPUB (Kobo). A KEPUB is an EPUB whose text is wrapped in
 * <span class="koboSpan" id="kobo.P.S"> elements (P = block counter, S =
 * sentence counter) inside #book-columns / #book-inner wrappers. Kobo's
 * reader uses the spans for page turns, highlights and reading statistics.
 * The output file name should end in ".kepub.epub".
 */
import { openEpub } from '../epub/parse.js';
import type { EpubBook } from '../epub/model.js';
import { readingOrder } from '../epub/model.js';
import { parseXml, serializeDocument, NS, localName } from '../xml/dom.js';
import { DrmProtectedError } from './from-epub.js';

const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'dt', 'dd', 'td', 'th', 'caption', 'figcaption', 'blockquote', 'div', 'pre', 'address', 'section', 'aside', 'header', 'footer']);
const SKIP = new Set(['script', 'style', 'svg', 'math', 'pre', 'code', 'textarea', 'head', 'title']);

/** Split text into sentence-sized segments; whitespace stays attached to the preceding segment. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  const re = /[^.!?…。！？]*(?:[.!?…。！？]+["'”’»)\]]*\s*|$)/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && m[0]) {
    out.push(m[0]);
    if (re.lastIndex >= text.length) break;
  }
  return out.length ? out : [text];
}

export interface KepubResult {
  bytes: Uint8Array;
  spans: number;
  documents: number;
}

export function epubToKepub(input: Uint8Array | EpubBook): KepubResult {
  const book = input instanceof Uint8Array ? openEpub(input) : input;
  if (book.drm.protected) throw new DrmProtectedError(book.drm.scheme);
  let spans = 0;
  let documents = 0;
  for (const item of readingOrder(book)) {
    if (item.mediaType !== 'application/xhtml+xml' || !item.path || item.properties.includes('nav')) continue;
    const src = book.container.text(item.path);
    if (!src || src.includes('koboSpan')) continue;
    const { doc } = parseXml(src, { mode: 'xhtml' });
    if (!doc) continue;
    const body = doc.getElementsByTagNameNS(NS.xhtml, 'body')[0] ?? doc.getElementsByTagName('body')[0];
    if (!body) continue;
    let para = 0;
    let sentence = 0;
    const visit = (node: Node, inBlock: boolean) => {
      const kids = Array.from(node.childNodes);
      for (const k of kids) {
        if (k.nodeType === 1) {
          const el = k as Element;
          const name = localName(el);
          if (SKIP.has(name) || el.namespaceURI !== NS.xhtml) continue;
          if (name === 'img') {
            para++;
            sentence = 0;
            const span = doc.createElementNS(NS.xhtml, 'span');
            span.setAttribute('class', 'koboSpan');
            span.setAttribute('id', `kobo.${para}.${++sentence}`);
            el.parentNode!.replaceChild(span, el);
            span.appendChild(el);
            spans++;
            continue;
          }
          if (BLOCKS.has(name)) {
            para++;
            sentence = 0;
            visit(el, true);
          } else visit(el, inBlock);
        } else if (k.nodeType === 3) {
          const text = k.nodeValue ?? '';
          if (!text.trim()) continue;
          if (!inBlock) {
            para++;
            sentence = 0;
          }
          const frag = doc.createDocumentFragment();
          for (const seg of splitSentences(text)) {
            if (!seg.trim()) {
              frag.appendChild(doc.createTextNode(seg));
              continue;
            }
            const span = doc.createElementNS(NS.xhtml, 'span');
            span.setAttribute('class', 'koboSpan');
            span.setAttribute('id', `kobo.${para}.${++sentence}`);
            span.appendChild(doc.createTextNode(seg));
            frag.appendChild(span);
            spans++;
          }
          k.parentNode!.replaceChild(frag, k);
        }
      }
    };
    visit(body, false);
    // Wrap the body content in Kobo's column containers.
    const columns = doc.createElementNS(NS.xhtml, 'div');
    columns.setAttribute('id', 'book-columns');
    const inner = doc.createElementNS(NS.xhtml, 'div');
    inner.setAttribute('id', 'book-inner');
    while (body.firstChild) inner.appendChild(body.firstChild);
    columns.appendChild(inner);
    body.appendChild(columns);
    book.container.set(item.path, serializeDocument(doc));
    documents++;
  }
  return { bytes: book.container.toZip(), spans, documents };
}
