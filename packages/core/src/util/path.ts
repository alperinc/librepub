/**
 * POSIX-style path helpers for paths inside an OCF container. Container paths
 * never start with "/" and never contain "." or ".." segments once normalised.
 */

export function dirname(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

export function basename(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? p : p.slice(i + 1);
}

export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i).toLowerCase();
}

export function stripExt(p: string): string {
  const e = extname(p);
  return e ? p.slice(0, -e.length) : p;
}

/**
 * Normalise a path: collapse "." and "..", strip leading "/". Returns null when
 * ".." would climb above the container root (path traversal).
 */
export function normalize(p: string): string | null {
  const out: string[] = [];
  for (const seg of p.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.join('/');
}

/** Resolve `href` (already percent-decoded, no fragment) relative to the file `from`. */
export function resolve(from: string, href: string): string | null {
  if (href.startsWith('/')) return normalize(href);
  const base = dirname(from);
  return normalize(base ? `${base}/${href}` : href);
}

/** Relative href from file `from` to file `to` (both container paths). */
export function relative(from: string, to: string): string {
  const a = dirname(from).split('/').filter(Boolean);
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  const up = a.length - i;
  return '../'.repeat(up) + b.slice(i).join('/');
}

export interface ParsedHref {
  /** Percent-decoded path part (may be empty for same-document links). */
  path: string;
  fragment: string | null;
  /** The URL has a scheme (http:, mailto:, data:, …) and is not a container path. */
  external: boolean;
  scheme: string | null;
}

export function parseHref(href: string): ParsedHref {
  const trimmed = href.trim();
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (scheme) return { path: trimmed, fragment: null, external: true, scheme: scheme[1].toLowerCase() };
  if (trimmed.startsWith('//')) return { path: trimmed, fragment: null, external: true, scheme: null };
  const hash = trimmed.indexOf('#');
  const rawPath = hash >= 0 ? trimmed.slice(0, hash) : trimmed;
  const fragment = hash >= 0 ? safeDecode(trimmed.slice(hash + 1)) : null;
  const q = rawPath.indexOf('?');
  return { path: safeDecode(q >= 0 ? rawPath.slice(0, q) : rawPath), fragment, external: false, scheme: null };
}

export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Percent-encode a container path for use in an href (keeps "/"). */
export function encodeHref(p: string): string {
  return p
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/%40/g, '@').replace(/%2B/g, '+'))
    .join('/');
}

/** Make a string safe as a file name inside the container. */
export function safeFileName(name: string, fallback = 'file'): string {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}
