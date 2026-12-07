/**
 * Safe XML parsing and DOM helpers built on @xmldom/xmldom.
 *
 * Security: xmldom never fetches external entities or DTDs and does not expand
 * entity declarations from an internal subset, so XXE and "billion laughs"
 * payloads cannot trigger network access or exponential expansion. We
 * additionally refuse documents with an internal DTD subset that declares
 * entities, because no legitimate EPUB needs one.
 */
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

export const NS = {
  xhtml: 'http://www.w3.org/1999/xhtml',
  opf: 'http://www.idpf.org/2007/opf',
  dc: 'http://purl.org/dc/elements/1.1/',
  dcterms: 'http://purl.org/dc/terms/',
  ncx: 'http://www.daisy.org/z3986/2005/ncx/',
  ocf: 'urn:oasis:names:tc:opendocument:xmlns:container',
  epub: 'http://www.idpf.org/2007/ops',
  svg: 'http://www.w3.org/2000/svg',
  xlink: 'http://www.w3.org/1999/xlink',
  mathml: 'http://www.w3.org/1998/Math/MathML',
  xml: 'http://www.w3.org/XML/1998/namespace',
  enc: 'http://www.w3.org/2001/04/xmlenc#',
} as const;

export interface XmlProblem {
  level: 'warning' | 'error' | 'fatal';
  message: string;
  line?: number;
  column?: number;
}

export interface ParsedXml {
  doc: Document | null;
  problems: XmlProblem[];
}

const LOCATION_RE = /@#\[line:(\d+),col:(\d+)\]/;

function cleanMessage(msg: string): { message: string; line?: number; column?: number } {
  const m = LOCATION_RE.exec(msg);
  const message = msg.replace(/\n?@#\[line:\d+,col:\d+\]/, '').replace(/^\[xmldom [a-zA-Z]+\]\s*/, '').trim();
  return m ? { message, line: Number(m[1]), column: Number(m[2]) } : { message };
}

/** Matches an internal DTD subset that declares entities. */
const ENTITY_DECL_RE = /<!DOCTYPE[^>[]*\[[\s\S]*?<!ENTITY/i;

export interface ParseXmlOptions {
  /** 'xml' (default) or 'xhtml' — xhtml knows the HTML named entities. */
  mode?: 'xml' | 'xhtml';
}

/**
 * Parse XML, collecting problems instead of throwing. `doc` is null only when
 * parsing failed fatally.
 */
export function parseXml(source: string, options: ParseXmlOptions = {}): ParsedXml {
  const problems: XmlProblem[] = [];
  if (ENTITY_DECL_RE.test(source.slice(0, 64 * 1024))) {
    problems.push({ level: 'fatal', message: 'Document declares entities in an internal DTD subset; refused for security (XXE / entity expansion)' });
    return { doc: null, problems };
  }
  const parser = new DOMParser({
    locator: true,
    onError: (level, msg) => {
      const c = cleanMessage(String(msg));
      problems.push({ level: level === 'fatalError' ? 'fatal' : level, ...c });
    },
  });
  const mime = options.mode === 'xhtml' ? 'application/xhtml+xml' : 'text/xml';
  try {
    const doc = parser.parseFromString(source, mime) as unknown as Document;
    if (!doc || !doc.documentElement) {
      if (!problems.some((p) => p.level === 'fatal')) problems.push({ level: 'fatal', message: 'No root element' });
      return { doc: null, problems };
    }
    return { doc, problems };
  } catch (e) {
    const c = cleanMessage((e as Error).message);
    if (!problems.some((p) => p.level === 'fatal' && p.message === c.message)) problems.push({ level: 'fatal', ...c });
    return { doc: null, problems };
  }
}

/** Parse, throwing on fatal errors. */
export function parseXmlStrict(source: string, options: ParseXmlOptions = {}): Document {
  const { doc, problems } = parseXml(source, options);
  if (!doc) {
    const p = problems.find((x) => x.level === 'fatal') ?? problems[0];
    throw new Error(`XML parse error${p?.line ? ` at ${p.line}:${p.column}` : ''}: ${p?.message ?? 'unknown'}`);
  }
  return doc;
}

export function serializeXml(node: Node): string {
  return new XMLSerializer().serializeToString(node as never);
}

/** Serialize a document with an XML declaration (and keep its doctype). */
export function serializeDocument(doc: Document, withDeclaration = true): string {
  let body = serializeXml(doc);
  body = body.replace(/^<\?xml[^>]*\?>\s*/, '');
  return (withDeclaration ? '<?xml version="1.0" encoding="UTF-8"?>\n' : '') + body;
}

export function elementChildren(el: Element | Document): Element[] {
  const out: Element[] = [];
  const kids = el.childNodes;
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k.nodeType === 1) out.push(k as Element);
  }
  return out;
}

export function localName(el: Element): string {
  return (el.localName || el.nodeName.replace(/^.*:/, '')).toLowerCase();
}

/** Direct children with the given local name (namespace-agnostic, case-insensitive). */
export function childrenByName(el: Element | Document, name: string): Element[] {
  const n = name.toLowerCase();
  return elementChildren(el).filter((c) => localName(c) === n);
}

export function firstChildByName(el: Element | Document, name: string): Element | null {
  return childrenByName(el, name)[0] ?? null;
}

/** All descendants with the given local name, in document order. */
export function descendantsByName(root: Element | Document, name: string): Element[] {
  const n = name.toLowerCase();
  const out: Element[] = [];
  walkElements(root, (el) => {
    if (localName(el) === n) out.push(el);
  });
  return out;
}

/** Depth-first walk over elements. Return false from `fn` to skip an element's children. */
export function walkElements(root: Element | Document, fn: (el: Element) => boolean | void): void {
  const stack: Element[] = elementChildren(root).reverse();
  while (stack.length) {
    const el = stack.pop()!;
    if (fn(el) === false) continue;
    const kids = elementChildren(el);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

export function textContent(node: Node | null | undefined): string {
  return (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function attr(el: Element, name: string): string | null {
  if (el.hasAttribute(name)) return el.getAttribute(name);
  return null;
}

/** Get an attribute that may be prefixed (opf:role) or namespaced. */
export function attrNS(el: Element, ns: string, local: string): string | null {
  const v = el.getAttributeNS(ns, local);
  if (v !== null && v !== '') return v;
  // Fall back to any prefix with that local name (badly namespaced EPUB 2 files).
  const attrs = el.attributes;
  for (let i = 0; i < attrs.length; i++) {
    const a = attrs[i];
    if ((a.localName || a.name.replace(/^.*:/, '')) === local && a.name.includes(':')) return a.value;
  }
  return null;
}

export function lineOf(el: Node): number | undefined {
  const n = (el as unknown as { lineNumber?: number }).lineNumber;
  return typeof n === 'number' ? n : undefined;
}

export function columnOf(el: Node): number | undefined {
  const n = (el as unknown as { columnNumber?: number }).columnNumber;
  return typeof n === 'number' ? n : undefined;
}

/** Escape text for inclusion in XML content or attribute values. */
export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');
}

/** Remove characters that are not allowed in XML 1.0. */
export function stripInvalidXmlChars(s: string): string {
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');
}

export function createDocument(rootNs: string | null, rootName: string): Document {
  const doc = new DOMParser().parseFromString(`<${rootName}${rootNs ? ` xmlns="${rootNs}"` : ''}/>`, 'text/xml') as unknown as Document;
  return doc;
}

export function removeNode(n: Node): void {
  n.parentNode?.removeChild(n);
}
