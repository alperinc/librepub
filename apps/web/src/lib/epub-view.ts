/**
 * Renders EPUB content documents for display in a sandboxed iframe.
 *
 * Safety: the iframe has sandbox="allow-same-origin" and no "allow-scripts",
 * so book scripts can never run. On top of that, scripts, event-handler
 * attributes, javascript: URLs, forms, embeds and remote resources are
 * removed here, and the document carries a CSP that only allows blob: and
 * data: resources. Book resources are served as blob: URLs created from the
 * EPUB itself — nothing is fetched from the network.
 */
import { resolve, safeDecode, type Container } from '@librepub/core';

/** Container path for an href written in `from` (no fragment). */
export function resolveHref(from: string, href: string): string | null {
  const q = href.indexOf('?');
  const clean = safeDecode(q >= 0 ? href.slice(0, q) : href);
  return clean ? resolve(from, clean) : from;
}

const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

export const CONTENT_CSP = "default-src 'none'; img-src blob: data:; style-src blob: 'unsafe-inline'; font-src blob: data:; media-src blob:";

const MEDIA: Record<string, string> = {
  css: 'text/css',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  m4a: 'audio/mp4',
};

const DANGEROUS = ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'base', 'meta', 'link[rel="import"]', 'portal'];

function mediaTypeOf(path: string): string {
  return MEDIA[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}

function splitHref(href: string): [string, string] {
  const i = href.indexOf('#');
  return i < 0 ? [href, ''] : [href.slice(0, i), href.slice(i + 1)];
}

function isExternal(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//');
}

/**
 * blob: URLs for a book's resources, created on demand and revoked together.
 * `override` lets the editor serve unsaved text for a path.
 */
export class ResourceUrls {
  private urls = new Map<string, string>();
  private cssDone = new Map<string, string>();
  constructor(
    private container: Container,
    private override: (path: string) => string | undefined = () => undefined,
  ) {}

  /** URL for a container path, or null when the file does not exist. */
  url(path: string): string | null {
    const cached = this.urls.get(path);
    if (cached) return cached;
    if (path.toLowerCase().endsWith('.css')) return this.cssUrl(path);
    const data = this.container.get(path);
    if (!data) return null;
    const u = URL.createObjectURL(new Blob([data as BlobPart], { type: mediaTypeOf(path) }));
    this.urls.set(path, u);
    return u;
  }

  private cssUrl(path: string, depth = 0): string | null {
    const text = this.override(path) ?? this.container.text(path);
    if (text === undefined) return null;
    const key = `${path}\u0000${text.length}\u0000${hash(text)}`;
    const done = this.cssDone.get(key);
    if (done) return done;
    const css = rewriteCss(text, path, (p) => (p.toLowerCase().endsWith('.css') ? (depth < 4 ? this.cssUrl(p, depth + 1) : null) : this.url(p)));
    const u = URL.createObjectURL(new Blob([css], { type: 'text/css' }));
    this.cssDone.set(key, u);
    this.urls.set(`css:${key}`, u);
    return u;
  }

  /** Forget cached CSS (after an edit). */
  invalidateCss(): void {
    for (const [k, u] of this.urls) if (k.startsWith('css:')) {
      URL.revokeObjectURL(u);
      this.urls.delete(k);
    }
    this.cssDone.clear();
  }

  /** Forget one binary resource (after it was replaced). */
  invalidate(path: string): void {
    const u = this.urls.get(path);
    if (u) URL.revokeObjectURL(u);
    this.urls.delete(path);
    this.invalidateCss();
  }

  revokeAll(): void {
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear();
    this.cssDone.clear();
  }
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i += Math.max(1, s.length >> 10)) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

/** Rewrite url(...) and @import in CSS to blob URLs; drop remote and javascript: URLs. */
export function rewriteCss(css: string, cssPath: string, urlFor: (path: string) => string | null): string {
  const fix = (raw: string): string => {
    const u = raw.trim().replace(/^['"]|['"]$/g, '');
    if (!u || u.startsWith('data:')) return u.startsWith('data:') ? `url("${u}")` : 'none';
    if (u.startsWith('#')) return `url("${u}")`;
    if (isExternal(u)) return 'none';
    const [file] = splitHref(u);
    const p = resolveHref(cssPath, file);
    const b = p ? urlFor(p) : null;
    return b ? `url("${b}")` : 'none';
  };
  return css
    .replace(/@import\s+(?:url\()?\s*(['"]?)([^'")\s;]+)\1\s*\)?([^;]*);/gi, (_m, _q, u: string, rest: string) => {
      const r = fix(u);
      return r === 'none' ? '' : `@import ${r}${rest};`;
    })
    .replace(/url\(\s*([^)]*?)\s*\)/gi, (_m, u: string) => fix(u))
    .replace(/expression\s*\(/gi, 'invalid(')
    .replace(/behavior\s*:/gi, 'invalid-behavior:');
}

export interface RenderOptions {
  /** Extra CSS appended after the book's own styles (reader themes). */
  extraCss?: string;
  /** Text to use instead of the stored document (editor). */
  source?: string;
}

export interface RenderedDoc {
  html: string;
  /** False when the XHTML was not well-formed and was parsed leniently. */
  wellFormed: boolean;
  parseError?: string;
}

/** Parse XHTML; falls back to the HTML parser when the XML is broken. */
export function parseContent(source: string): { doc: Document; wellFormed: boolean; error?: string } {
  const xml = new DOMParser().parseFromString(source, 'application/xhtml+xml');
  const err = xml.getElementsByTagName('parsererror')[0];
  if (!err) return { doc: xml, wellFormed: true };
  const msg = (err.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return { doc: new DOMParser().parseFromString(source, 'text/html'), wellFormed: false, error: msg };
}

/** Remove everything executable or remote from a content document, in place. */
export function sanitize(doc: Document): void {
  for (const sel of DANGEROUS) doc.querySelectorAll(sel).forEach((n) => n.remove());
  // SVG script and foreignObject handlers are covered by the attribute pass.
  const all = doc.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    for (const a of Array.from(el.attributes)) {
      const n = a.name.toLowerCase();
      const v = a.value.trim().toLowerCase().replace(/[\s\u0000-\u001f]+/g, '');
      if (n.startsWith('on') || n === 'formaction' || n === 'srcdoc' || n === 'ping') el.removeAttribute(a.name);
      else if ((n === 'href' || n === 'src' || n.endsWith(':href') || n === 'action' || n === 'xlink:href' || n === 'poster' || n === 'data') && (v.startsWith('javascript:') || v.startsWith('vbscript:') || (v.startsWith('data:') && !v.startsWith('data:image/') && !v.startsWith('data:font/')))) el.removeAttribute(a.name);
    }
  }
}

/** Build the srcdoc HTML for a content document. */
export function renderDocument(container: Container, docPath: string, urls: ResourceUrls, opts: RenderOptions = {}): RenderedDoc {
  const source = opts.source ?? container.text(docPath) ?? '';
  const { doc, wellFormed, error } = parseContent(source);
  sanitize(doc);

  const fixUrl = (raw: string | null): string | null => {
    if (!raw) return null;
    const v = raw.trim();
    if (v.startsWith('data:image/')) return v;
    if (isExternal(v) || v.startsWith('#')) return null;
    const [file] = splitHref(v);
    const p = resolveHref(docPath, file);
    return p ? urls.url(p) : null;
  };

  // Stylesheets → blob URLs.
  doc.querySelectorAll('link').forEach((l) => {
    const rel = (l.getAttribute('rel') ?? '').toLowerCase();
    if (!rel.includes('stylesheet')) return void l.remove();
    const u = fixUrl(l.getAttribute('href'));
    if (u) l.setAttribute('href', u);
    else l.remove();
  });
  doc.querySelectorAll('style').forEach((s) => {
    const orig = s.textContent ?? '';
    const css = rewriteCss(orig, docPath, (p) => urls.url(p));
    if (css !== orig) s.setAttribute('data-lp-orig-text', orig);
    s.textContent = css;
  });
  doc.querySelectorAll('[style]').forEach((el) => {
    const orig = el.getAttribute('style') ?? '';
    const css = rewriteCss(orig, docPath, (p) => urls.url(p));
    if (css !== orig) el.setAttribute('data-lp-orig-style', orig);
    el.setAttribute('style', css);
  });

  // Media.
  for (const el of Array.from(doc.querySelectorAll('img, source, video, audio, track, input[type="image"]'))) {
    for (const attr of ['src', 'poster']) {
      if (!el.hasAttribute(attr)) continue;
      el.setAttribute(`data-lp-orig-${attr}`, el.getAttribute(attr)!);
      const u = fixUrl(el.getAttribute(attr));
      if (u) el.setAttribute(attr, u);
      else el.removeAttribute(attr);
    }
    if (el.hasAttribute('srcset')) el.removeAttribute('srcset');
  }
  for (const el of new Set([...Array.from(doc.getElementsByTagNameNS(SVG_NS, 'image')), ...Array.from(doc.getElementsByTagName('image'))])) {
    const raw = el.getAttributeNS(XLINK_NS, 'href') ?? el.getAttribute('href');
    if (raw) el.setAttribute('data-lp-orig-xhref', raw);
    const u = fixUrl(raw);
    if (u) {
      el.setAttributeNS(XLINK_NS, 'xlink:href', u);
      el.setAttribute('href', u);
    } else {
      el.removeAttributeNS(XLINK_NS, 'href');
      el.removeAttribute('href');
    }
  }

  // Links: internal ones are handled by the host page; external ones open in a new tab from the host.
  doc.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href')!.trim();
    a.setAttribute('data-lp-orig-href', a.getAttribute('href')!);
    if (href.startsWith('#')) {
      a.setAttribute('data-lp-href', `${docPath}${href}`);
    } else if (isExternal(href)) {
      if (/^(https?|mailto):/i.test(href)) a.setAttribute('data-lp-external', href);
    } else {
      const [file, frag] = splitHref(href);
      const p = resolveHref(docPath, file);
      if (p) a.setAttribute('data-lp-href', frag ? `${p}#${frag}` : p);
    }
    a.setAttribute('href', '#');
  });

  // Head: charset, CSP, host styles.
  const head = doc.head ?? doc.documentElement.insertBefore(doc.createElementNS(XHTML_NS, 'head'), doc.documentElement.firstChild);
  const meta = doc.createElementNS(XHTML_NS, 'meta');
  meta.setAttribute('http-equiv', 'Content-Security-Policy');
  meta.setAttribute('content', CONTENT_CSP);
  head.insertBefore(meta, head.firstChild);
  const charset = doc.createElementNS(XHTML_NS, 'meta');
  charset.setAttribute('charset', 'utf-8');
  head.insertBefore(charset, head.firstChild);
  if (opts.extraCss) {
    const st = doc.createElementNS(XHTML_NS, 'style');
    st.setAttribute('data-lp', 'host');
    st.textContent = opts.extraCss;
    head.appendChild(st);
  }

  // Serialise as HTML for srcdoc (the iframe parses it with the HTML parser).
  const html = `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
  return { html, wellFormed, parseError: error };
}

/** Plain text of a content document, for search. */
export function documentText(source: string): string {
  const { doc } = parseContent(source);
  doc.querySelectorAll('script, style, head').forEach((n) => n.remove());
  return (doc.body ?? doc.documentElement).textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

/**
 * Turn the body of an edited preview back into the source document: restores
 * the original resource references and drops LibrePub's helper attributes.
 * Returns null when the source is not well-formed XHTML.
 */
export function bodyToSource(source: string, editedBody: HTMLElement): string | null {
  const xml = new DOMParser().parseFromString(source, 'application/xhtml+xml');
  if (xml.getElementsByTagName('parsererror').length) return null;
  const body = xml.getElementsByTagNameNS(XHTML_NS, 'body')[0];
  if (!body) return null;
  const clone = editedBody.cloneNode(true) as HTMLElement;
  for (const el of Array.from(clone.querySelectorAll('*'))) {
    for (const a of Array.from(el.attributes)) {
      if (!a.name.startsWith('data-lp-')) continue;
      if (a.name === 'data-lp-orig-text') el.textContent = a.value;
      else if (a.name === 'data-lp-orig-xhref') {
        el.removeAttribute('href');
        el.setAttributeNS(XLINK_NS, 'xlink:href', a.value);
      } else if (a.name.startsWith('data-lp-orig-')) el.setAttribute(a.name.slice('data-lp-orig-'.length), a.value);
      el.removeAttribute(a.name);
    }
    if (el.tagName === 'MARK' && el.classList.contains('lp-search')) el.replaceWith(...Array.from(el.childNodes));
  }
  while (body.firstChild) body.removeChild(body.firstChild);
  for (const n of Array.from(clone.childNodes)) body.appendChild(xml.importNode(n, true));
  const out = new XMLSerializer().serializeToString(xml);
  return source.trimStart().startsWith('<?xml') && !out.startsWith('<?xml') ? `<?xml version="1.0" encoding="UTF-8"?>
${out}` : out;
}

/** Elements the preview removes; a chapter that has them cannot be edited visually without losing them. */
export function hasUnsafeContent(source: string): boolean {
  return /<(script|iframe|object|embed|form|frameset|applet)/i.test(source);
}
