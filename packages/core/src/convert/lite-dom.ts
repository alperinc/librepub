/**
 * A minimal tree both parse5 (HTML) and xmldom (XHTML) documents convert to,
 * so a single converter turns either into IR.
 */
import { parse, parseFragment } from 'parse5';
import type { P5Node } from '../xml/html.js';
import { selfClosingToHtml } from '../xml/html.js';

export interface LiteText {
  type: 'text';
  value: string;
}

export interface LiteElement {
  type: 'el';
  /** Lower-case local name. */
  name: string;
  ns: string;
  attrs: Record<string, string>;
  children: LiteNode[];
}

export type LiteNode = LiteText | LiteElement;

export function liteFromP5(node: P5Node): LiteNode | null {
  if (node.nodeName === '#text') return { type: 'text', value: node.value ?? '' };
  if (node.nodeName.startsWith('#') && node.nodeName !== '#document' && node.nodeName !== '#document-fragment') return null;
  const attrs: Record<string, string> = {};
  for (const a of node.attrs ?? []) attrs[(a.prefix ? `${a.prefix}:` : '') + a.name] = a.value;
  const kids = (node.content ? node.content.childNodes : node.childNodes) ?? [];
  return {
    type: 'el',
    name: (node.tagName ?? node.nodeName).toLowerCase(),
    ns: node.namespaceURI ?? 'http://www.w3.org/1999/xhtml',
    attrs,
    children: kids.map(liteFromP5).filter((x): x is LiteNode => !!x),
  };
}

export function liteFromDom(node: Node): LiteNode | null {
  if (node.nodeType === 3 || node.nodeType === 4) return { type: 'text', value: node.nodeValue ?? '' };
  if (node.nodeType !== 1 && node.nodeType !== 9) return null;
  if (node.nodeType === 9) {
    const root = (node as Document).documentElement;
    return root ? liteFromDom(root) : null;
  }
  const el = node as Element;
  const attrs: Record<string, string> = {};
  for (let i = 0; i < el.attributes.length; i++) {
    const a = el.attributes[i];
    attrs[a.name] = a.value;
  }
  const children: LiteNode[] = [];
  for (let i = 0; i < el.childNodes.length; i++) {
    const c = liteFromDom(el.childNodes[i]);
    if (c) children.push(c);
  }
  return { type: 'el', name: (el.localName || el.nodeName).toLowerCase().replace(/^.*:/, ''), ns: el.namespaceURI ?? '', attrs, children };
}

/** Parse an HTML string (document or fragment) to a lite tree rooted at <html> or a fragment element. */
export function parseHtmlLite(html: string): LiteElement {
  const looksLikeDocument = /<html[\s>]|<body[\s>]|<!DOCTYPE/i.test(html.slice(0, 2000));
  const cleaned = selfClosingToHtml(html.replace(/^\s*<\?xml[^>]*\?>/, ''));
  if (looksLikeDocument) {
    const doc = parse(cleaned) as unknown as P5Node;
    const htmlEl = (doc.childNodes ?? []).find((n) => n.nodeName === 'html');
    const lite = htmlEl ? liteFromP5(htmlEl) : null;
    if (lite && lite.type === 'el') return lite;
  }
  const frag = parseFragment(cleaned) as unknown as P5Node;
  const lite = liteFromP5({ nodeName: 'body', tagName: 'body', childNodes: frag.childNodes, attrs: [] });
  return lite as LiteElement;
}

export function find(el: LiteElement, pred: (e: LiteElement) => boolean): LiteElement | null {
  for (const c of el.children) {
    if (c.type !== 'el') continue;
    if (pred(c)) return c;
    const r = find(c, pred);
    if (r) return r;
  }
  return null;
}

export function findAll(el: LiteElement, pred: (e: LiteElement) => boolean, out: LiteElement[] = []): LiteElement[] {
  for (const c of el.children) {
    if (c.type !== 'el') continue;
    if (pred(c)) out.push(c);
    findAll(c, pred, out);
  }
  return out;
}

export function liteText(n: LiteNode): string {
  if (n.type === 'text') return n.value;
  return n.children.map(liteText).join('');
}
