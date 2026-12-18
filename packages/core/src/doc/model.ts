/**
 * LibrePub's intermediate document model (IR). Every importer produces it and
 * every exporter consumes it, so N formats need 2N converters rather than N².
 * It keeps what matters for books: structure, emphasis, notes, links, images,
 * metadata and reading order.
 */

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'em'; c: Inline[] }
  | { t: 'strong'; c: Inline[] }
  | { t: 'u'; c: Inline[] }
  | { t: 's'; c: Inline[] }
  | { t: 'sup'; c: Inline[] }
  | { t: 'sub'; c: Inline[] }
  | { t: 'smallcaps'; c: Inline[] }
  | { t: 'code'; v: string }
  /** href: absolute URL, or "#id" for an anchor anywhere in the book. */
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'noteref'; note: string; label: string }
  | { t: 'br' }
  | { t: 'img'; src: string; alt: string }
  | { t: 'anchor'; id: string }
  | { t: 'span'; lang?: string; c: Inline[] };

export type Align = 'center' | 'right' | 'left' | 'justify';

export type Block =
  | { t: 'p'; c: Inline[]; id?: string; align?: Align; noIndent?: boolean }
  | { t: 'h'; level: 1 | 2 | 3 | 4 | 5 | 6; c: Inline[]; id?: string }
  | { t: 'quote'; c: Block[]; id?: string }
  | { t: 'list'; ordered: boolean; start?: number; items: Block[][]; id?: string }
  | { t: 'pre'; v: string; id?: string }
  | { t: 'hr' }
  | { t: 'figure'; src: string; alt: string; caption?: Inline[]; id?: string }
  | { t: 'table'; rows: TableRow[]; id?: string }
  | { t: 'div'; c: Block[]; id?: string; role?: 'poem' | 'epigraph' | 'dedication' | 'aside' };

export interface TableRow {
  cells: { header: boolean; c: Inline[]; colspan?: number; rowspan?: number }[];
}

export interface Note {
  id: string;
  label: string;
  c: Block[];
}

export interface Chapter {
  id: string;
  title: string;
  blocks: Block[];
  notes: Note[];
  /** Nesting level for the table of contents (1 = top). */
  level?: number;
  /** Non-linear content (e.g. pop-up notes chapter). */
  linear?: boolean;
  /** Semantic type for landmarks (e.g. "bodymatter", "frontmatter", "colophon"). */
  type?: string;
}

export interface Resource {
  id: string;
  /** Suggested file name (unique within the book). */
  name: string;
  mediaType: string;
  data: Uint8Array;
}

export interface BookCreator {
  name: string;
  role: string;
  fileAs?: string;
}

export interface BookMeta {
  title: string;
  subtitle?: string;
  creators: BookCreator[];
  publisher?: string;
  date?: string;
  language: string;
  isbn?: string;
  /** Unique identifier (urn:uuid:…) — generated when absent. */
  identifier?: string;
  description?: string;
  subjects: string[];
  rights?: string;
  series?: string;
  seriesIndex?: string;
}

export interface BookDoc {
  /** One full-page illustration per chapter, including the cover. */
  fixedImagePages?: boolean;
  meta: BookMeta;
  chapters: Chapter[];
  resources: Resource[];
  /** Resource id of the cover image. */
  cover?: string;
  /** Free-form stylesheet to add after the default one. */
  extraCss?: string;
  /** Non-fatal problems met while importing, shown in reports. */
  warnings: string[];
}

export function emptyMeta(title = 'Untitled', language = 'en'): BookMeta {
  return { title, creators: [], language, subjects: [] };
}

export function text(v: string): Inline {
  return { t: 'text', v };
}

export function inlineText(c: Inline[]): string {
  let s = '';
  for (const i of c) {
    switch (i.t) {
      case 'text':
        s += i.v;
        break;
      case 'code':
        s += i.v;
        break;
      case 'br':
        s += '\n';
        break;
      case 'img':
        s += i.alt;
        break;
      case 'noteref':
      case 'anchor':
        break;
      default:
        s += inlineText(i.c);
    }
  }
  return s;
}

export function blockText(b: Block): string {
  switch (b.t) {
    case 'p':
    case 'h':
      return inlineText(b.c);
    case 'quote':
    case 'div':
      return b.c.map(blockText).join('\n');
    case 'list':
      return b.items.map((it) => it.map(blockText).join(' ')).join('\n');
    case 'pre':
      return b.v;
    case 'figure':
      return b.caption ? inlineText(b.caption) : b.alt;
    case 'table':
      return b.rows.map((r) => r.cells.map((c) => inlineText(c.c)).join('\t')).join('\n');
    default:
      return '';
  }
}

/** Merge adjacent text nodes and drop empty ones. */
export function normalizeInlines(c: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const i of c) {
    if (i.t === 'text') {
      if (!i.v) continue;
      const last = out[out.length - 1];
      if (last && last.t === 'text') last.v += i.v;
      else out.push({ t: 'text', v: i.v });
      continue;
    }
    if ('c' in i && Array.isArray(i.c)) {
      const kids = normalizeInlines(i.c);
      if (kids.length === 0 && i.t !== 'link') continue;
      out.push({ ...i, c: kids } as Inline);
      continue;
    }
    out.push(i);
  }
  return out;
}

/** Trim leading/trailing whitespace of an inline run. */
export function trimInlines(c: Inline[]): Inline[] {
  const out = normalizeInlines(c);
  const trimEdge = (arr: Inline[], start: boolean): void => {
    while (arr.length) {
      const idx = start ? 0 : arr.length - 1;
      const n = arr[idx];
      if (n.t === 'text') {
        n.v = start ? n.v.replace(/^\s+/, '') : n.v.replace(/\s+$/, '');
        if (!n.v) {
          arr.splice(idx, 1);
          continue;
        }
        return;
      }
      if (n.t === 'br') {
        arr.splice(idx, 1);
        continue;
      }
      if ('c' in n && Array.isArray(n.c)) {
        trimEdge(n.c, start);
        if (n.c.length === 0) {
          arr.splice(idx, 1);
          continue;
        }
      }
      return;
    }
  };
  trimEdge(out, true);
  trimEdge(out, false);
  return out;
}

let counter = 0;
export function uid(prefix = 'id'): string {
  counter = (counter + 1) % 1e9;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

/** RFC 4122 v4 UUID using Web Crypto when available. */
export function uuid(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
