/**
 * Tolerant HTML → well-formed XHTML conversion using the WHATWG HTML parsing
 * algorithm (parse5). Used to repair content documents that are not
 * well-formed XML and to import HTML.
 */
import { parse, parseFragment } from 'parse5';
import { escapeXml, NS } from './dom.js';

interface P5Node {
  nodeName: string;
  tagName?: string;
  attrs?: { name: string; value: string; prefix?: string; namespace?: string }[];
  childNodes?: P5Node[];
  namespaceURI?: string;
  value?: string;
  data?: string;
  content?: P5Node;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param', 'keygen']);
const XML_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;

export interface XhtmlSerializeOptions {
  /** Drop <script> elements, on* attributes and javascript: URLs. */
  stripScripts?: boolean;
  /** Language to set on <html> when it has none. */
  lang?: string;
}

function serializeAttrs(node: P5Node, opts: XhtmlSerializeOptions, isRoot: boolean): string {
  let s = '';
  const seen = new Set<string>();
  for (const a of node.attrs ?? []) {
    let name = a.prefix ? `${a.prefix}:${a.name}` : a.name;
    if (a.namespace === NS.xlink && !a.prefix) name = `xlink:${a.name}`;
    if (!XML_NAME.test(name) || name === 'xmlns' || name.startsWith('xmlns:')) continue;
    if (opts.stripScripts && /^on/i.test(name)) continue;
    if (opts.stripScripts && /^(href|src|action|formaction|xlink:href)$/i.test(name) && /^\s*javascript:/i.test(a.value)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    s += ` ${name}="${escapeXml(a.value)}"`;
  }
  if (isRoot) {
    if (!seen.has('lang') && opts.lang) s += ` lang="${escapeXml(opts.lang)}"`;
    if (!seen.has('xml:lang')) {
      const lang = (node.attrs ?? []).find((a) => a.name === 'lang')?.value ?? opts.lang;
      if (lang) s += ` xml:lang="${escapeXml(lang)}"`;
    }
  }
  return s;
}

function usesPrefix(node: P5Node, prefix: string): boolean {
  if ((node.attrs ?? []).some((a) => a.name.startsWith(prefix + ':') || a.prefix === prefix)) return true;
  for (const c of node.childNodes ?? []) if (usesPrefix(c, prefix)) return true;
  if (node.content && usesPrefix(node.content, prefix)) return true;
  return false;
}

function serializeNode(node: P5Node, opts: XhtmlSerializeOptions, parentNs: string, isRoot = false): string {
  switch (node.nodeName) {
    case '#text':
      return escapeXml(node.value ?? '').replace(/&quot;/g, '"');
    case '#comment': {
      const d = (node.data ?? '').replace(/--/g, '- -').replace(/-$/, '- ');
      return `<!--${d}-->`;
    }
    case '#documentType':
      return '';
    case '#document':
    case '#document-fragment':
      return (node.childNodes ?? []).map((c) => serializeNode(c, opts, parentNs)).join('');
  }
  const tag = node.tagName ?? node.nodeName;
  if (!XML_NAME.test(tag)) return (node.childNodes ?? []).map((c) => serializeNode(c, opts, parentNs)).join('');
  if (opts.stripScripts && tag.toLowerCase() === 'script') return '';
  const ns = node.namespaceURI ?? NS.xhtml;
  let nsDecl = '';
  if (isRoot) {
    nsDecl += ` xmlns="${NS.xhtml}"`;
    if (usesPrefix(node, 'epub')) nsDecl += ` xmlns:epub="${NS.epub}"`;
  } else if (ns !== parentNs) {
    nsDecl += ` xmlns="${ns}"`;
    if (ns === NS.svg && usesPrefix(node, 'xlink')) nsDecl += ` xmlns:xlink="${NS.xlink}"`;
  }
  const attrs = serializeAttrs(node, opts, isRoot);
  const kids = node.content ? node.content.childNodes ?? [] : node.childNodes ?? [];
  const lower = tag.toLowerCase();
  if (ns === NS.xhtml && VOID.has(lower)) return `<${lower}${nsDecl}${attrs}/>`;
  const name = ns === NS.xhtml ? lower : tag;
  if (kids.length === 0) {
    return ns === NS.xhtml ? `<${name}${nsDecl}${attrs}></${name}>` : `<${name}${nsDecl}${attrs}/>`;
  }
  const inner = kids.map((c) => serializeNode(c, opts, ns)).join('');
  if (ns === NS.xhtml && (lower === 'style' || lower === 'script')) {
    // Raw text: wrap in CDATA-safe form by escaping only what XML needs.
    const raw = kids.map((c) => c.value ?? '').join('');
    return `<${name}${nsDecl}${attrs}>${escapeXml(raw).replace(/&quot;/g, '"')}</${name}>`;
  }
  return `<${name}${nsDecl}${attrs}>${inner}</${name}>`;
}

/** Convert an HTML (or broken XHTML) string into a complete, well-formed XHTML document. */
export function htmlToXhtml(html: string, opts: XhtmlSerializeOptions = {}): string {
  // parse5 understands HTML, not XML: drop the XML declaration and CDATA wrappers first.
  const cleaned = html
    .replace(/^﻿/, '')
    .replace(/^\s*<\?xml[^>]*\?>/, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, c: string) => c.replace(/&/g, '&amp;').replace(/</g, '&lt;'));
  const doc = parse(selfClosingToHtml(cleaned)) as unknown as P5Node;
  const htmlEl = (doc.childNodes ?? []).find((n) => n.nodeName === 'html');
  if (!htmlEl) return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="${NS.xhtml}"><head><title></title></head><body></body></html>\n`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n${serializeNode(htmlEl, opts, NS.xhtml, true)}\n`;
}

/** Serialize an HTML fragment as XHTML markup (no document wrapper). */
export function htmlFragmentToXhtml(html: string, opts: XhtmlSerializeOptions = {}): string {
  const frag = parseFragment(selfClosingToHtml(html)) as unknown as P5Node;
  return (frag.childNodes ?? []).map((c) => serializeNode(c, opts, NS.xhtml)).join('');
}

/**
 * XHTML often writes non-void elements self-closed (<div/>, <a id="x"/>), which
 * an HTML parser reads as an open tag swallowing what follows. Expand them.
 */
export function selfClosingToHtml(src: string): string {
  return src.replace(/<([a-zA-Z][a-zA-Z0-9:-]*)(\s[^<>]*?)?\s*\/>/g, (m, tag: string, attrs: string | undefined) => {
    const lower = tag.toLowerCase();
    if (VOID.has(lower)) return m;
    // Keep SVG/MathML children self-closed (foreign content honours "/>").
    if (/^(path|circle|rect|line|polyline|polygon|ellipse|use|image|stop|mi|mo|mn|mspace|none|mprescripts)$/.test(lower)) return m;
    return `<${tag}${attrs ?? ''}></${tag}>`;
  });
}

export type { P5Node };
export { parse as parseHtmlDocument, parseFragment as parseHtmlFragment };
