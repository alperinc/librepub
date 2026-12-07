/**
 * Native Kindle writers.
 *
 *   epubToAzw3 — EPUB → AZW3 (KF8): each XHTML file becomes one skeleton
 *                plus one fragment; images become resource records
 *                referenced as kindle:embed; internal links become
 *                kindle:pos references; CSS is stored as flow 1.
 *   irToMobi   — IR → MOBI 6 (legacy Mobipocket) for older Kindles: one
 *                HTML stream with filepos links and recindex images.
 *
 * Both write PalmDOC-compressed text with multibyte trailing data, EXTH
 * metadata, an NCX index (table of contents), FLIS/FCIS and EOF records.
 */
import type { BookDoc, Block, Inline } from '../doc/model.js';
import { inlineText } from '../doc/model.js';
import { encodeUtf8, decodeUtf8, concatBytes } from '../util/bytes.js';
import { imageInfo } from '../util/image-info.js';
import { isImageType } from '../util/mime.js';
import { parseHref, resolve as resolvePath } from '../util/path.js';
import { openEpub } from '../epub/parse.js';
import { readingOrder, type EpubBook, type TocEntry } from '../epub/model.js';
import { parseXml, descendantsByName, serializeXml, escapeXml, walkElements, localName, NS } from '../xml/dom.js';
import { htmlToXhtml } from '../xml/html.js';
import { authorsOf } from '../metadata/read.js';
import { DrmProtectedError } from './from-epub.js';
import { palmdocCompress } from '../mobi/compression.js';
import { writeIndex, buildCncx } from '../mobi/indx.js';

const RECORD_SIZE = 4096;
const NONE = 0xffffffff;

export interface KindleWriteResult {
  bytes: Uint8Array;
  warnings: string[];
  records: number;
  textLength: number;
  images: number;
}

export interface KindleWriteOptions {
  now?: Date;
}

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------

function be32(v: number): number[] {
  return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
}
function be16(v: number): number[] {
  return [(v >>> 8) & 255, v & 255];
}
function setU32(b: Uint8Array, p: number, v: number): void {
  b.set(be32(v >>> 0), p);
}
function setU16(b: Uint8Array, p: number, v: number): void {
  b.set(be16(v), p);
}

export function toBase32(n: number, width = 4): string {
  return n.toString(32).toUpperCase().padStart(width, '0');
}

/** Split text into 4096-byte PalmDOC records with multibyte trailing bytes. */
function textRecords(raw: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let off = 0; off < raw.length; off += RECORD_SIZE) {
    const end = Math.min(raw.length, off + RECORD_SIZE);
    const comp = palmdocCompress(raw.subarray(off, end));
    let extra: Uint8Array = new Uint8Array(0);
    if (end < raw.length) {
      let k = end - 1;
      let cont = 0;
      while (k >= off && (raw[k] & 0xc0) === 0x80) {
        k--;
        cont++;
      }
      const lead = raw[k];
      const need = lead >= 0xf0 ? 3 : lead >= 0xe0 ? 2 : lead >= 0xc0 ? 1 : 0;
      if (need > cont) extra = raw.subarray(end, end + (need - cont));
    }
    out.push(concatBytes([comp, extra, Uint8Array.of(extra.length)]));
  }
  return out;
}

function exthBlock(entries: [number, Uint8Array][]): Uint8Array {
  const body: number[] = [];
  for (const [type, data] of entries) body.push(...be32(type), ...be32(data.length + 8), ...data);
  const len = 12 + body.length;
  const pad = (4 - (len % 4)) % 4;
  return Uint8Array.from([...encodeUtf8('EXTH'), ...be32(len + pad), ...be32(entries.length), ...body, ...new Array(pad).fill(0)]);
}

const LCID: Record<string, number> = { en: 0x0409, tr: 0x041f, de: 0x0407, fr: 0x040c, es: 0x0c0a, it: 0x0410, pt: 0x0816, nl: 0x0413, ru: 0x0419, pl: 0x0415, cs: 0x0405, sv: 0x041d, nb: 0x0414, no: 0x0414, da: 0x0406, fi: 0x040b, el: 0x0408, hu: 0x040e, ro: 0x0418, ar: 0x0401, he: 0x040d, ja: 0x0411, ko: 0x0412, zh: 0x0804 };

interface Record0Options {
  version: 6 | 8;
  textLength: number;
  textRecordCount: number;
  title: string;
  language: string;
  exth: [number, Uint8Array][];
  firstNonBook: number;
  firstImage: number;
  lastContent: number;
  ncx: number;
  fdst?: number;
  fdstCount?: number;
  fragment?: number;
  skeleton?: number;
  flis: number;
  fcis: number;
  uid: number;
}

function record0(o: Record0Options): Uint8Array {
  const headerLen = o.version === 8 ? 264 : 232;
  const exth = exthBlock(o.exth);
  const name = encodeUtf8(o.title);
  const nameOffset = 16 + headerLen + exth.length;
  const total = nameOffset + name.length + 2;
  const size = total + ((4 - (total % 4)) % 4) + 1024; // spare room, as Kindle tools leave
  const r = new Uint8Array(size);
  // PalmDOC header.
  setU16(r, 0, 2); // PalmDOC compression
  setU32(r, 4, o.textLength);
  setU16(r, 8, o.textRecordCount);
  setU16(r, 10, RECORD_SIZE);
  setU16(r, 12, 0); // no encryption
  // MOBI header.
  r.set(encodeUtf8('MOBI'), 16);
  setU32(r, 0x14, headerLen);
  setU32(r, 0x18, 2); // Mobipocket book
  setU32(r, 0x1c, 65001);
  setU32(r, 0x20, o.uid);
  setU32(r, 0x24, o.version);
  for (let p = 0x28; p < 0x50; p += 4) setU32(r, p, NONE);
  setU32(r, 0x50, o.firstNonBook);
  setU32(r, 0x54, nameOffset);
  setU32(r, 0x58, name.length);
  setU32(r, 0x5c, LCID[o.language.split('-')[0].toLowerCase()] ?? 0x0409);
  setU32(r, 0x68, o.version);
  setU32(r, 0x6c, o.firstImage);
  setU32(r, 0x80, 0x50); // EXTH present
  setU32(r, 0xa4, NONE);
  setU32(r, 0xa8, NONE); // no DRM
  if (o.version === 8) {
    setU32(r, 0xc0, o.fdst ?? NONE);
    setU32(r, 0xc4, o.fdstCount ?? 0);
  } else {
    setU16(r, 0xc0, 1);
    setU16(r, 0xc2, o.lastContent);
    setU32(r, 0xc4, 1);
  }
  setU32(r, 0xc8, o.fcis);
  setU32(r, 0xcc, 1);
  setU32(r, 0xd0, o.flis);
  setU32(r, 0xd4, 1);
  setU32(r, 0xe0, NONE);
  setU32(r, 0xe8, NONE);
  setU32(r, 0xec, NONE);
  setU32(r, 0xf0, 1); // extra data flags: multibyte trailing bytes
  setU32(r, 0xf4, o.ncx);
  if (o.version === 8) {
    setU32(r, 0xf8, o.fragment ?? NONE);
    setU32(r, 0xfc, o.skeleton ?? NONE);
    setU32(r, 0x100, NONE);
    setU32(r, 0x104, NONE);
    for (let p = 0x108; p < 16 + headerLen; p += 4) setU32(r, p, NONE);
  } else {
    for (let p = 0xf8; p < 16 + headerLen; p += 4) setU32(r, p, NONE);
  }
  r.set(exth, 16 + headerLen);
  r.set(name, nameOffset);
  return r;
}

function flisRecord(): Uint8Array {
  return Uint8Array.from([...encodeUtf8('FLIS'), 0, 0, 0, 8, 0, 0x41, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0, 1, 0, 3, 0, 0, 0, 3, 0, 0, 0, 1, 0xff, 0xff, 0xff, 0xff]);
}
function fcisRecord(textLength: number): Uint8Array {
  return Uint8Array.from([...encodeUtf8('FCIS'), 0, 0, 0, 0x14, 0, 0, 0, 0x10, 0, 0, 0, 1, 0, 0, 0, 0, ...be32(textLength), 0, 0, 0, 0, 0, 0, 0, 0x20, 0, 0, 0, 8, 0, 1, 0, 1, 0, 0, 0, 0]);
}
const EOF_RECORD = Uint8Array.from([0xe9, 0x8e, 0x0d, 0x0a]);

function palmDb(title: string, records: Uint8Array[], now: Date): Uint8Array {
  const n = records.length;
  const headerLen = 78 + n * 8 + 2;
  const head = new Uint8Array(headerLen);
  const name = title.replace(/[^A-Za-z0-9 _-]/g, '_').replace(/ /g, '_').slice(0, 31) || 'book';
  for (let i = 0; i < name.length; i++) head[i] = name.charCodeAt(i);
  const t = Math.floor(now.getTime() / 1000);
  setU32(head, 36, t);
  setU32(head, 40, t);
  head.set(encodeUtf8('BOOKMOBI'), 60);
  setU32(head, 68, 2 * n - 1);
  setU16(head, 76, n);
  let off = headerLen;
  records.forEach((rec, i) => {
    setU32(head, 78 + i * 8, off);
    setU32(head, 78 + i * 8 + 4, (2 * i) & 0xffffff);
    off += rec.length;
  });
  return concatBytes([head, ...records]);
}

function metaExth(m: { title: string; authors: string[]; publisher?: string; description?: string; isbn?: string; subjects: string[]; date?: string; rights?: string; language: string }): [number, Uint8Array][] {
  const e: [number, Uint8Array][] = [];
  for (const a of m.authors) e.push([100, encodeUtf8(a)]);
  if (m.publisher) e.push([101, encodeUtf8(m.publisher)]);
  if (m.description) e.push([103, encodeUtf8(m.description)]);
  if (m.isbn) e.push([104, encodeUtf8(m.isbn)]);
  for (const s of m.subjects) e.push([105, encodeUtf8(s)]);
  if (m.date) e.push([106, encodeUtf8(m.date)]);
  if (m.rights) e.push([109, encodeUtf8(m.rights)]);
  e.push([501, encodeUtf8('EBOK')]);
  e.push([503, encodeUtf8(m.title)]);
  e.push([524, encodeUtf8(m.language)]);
  e.push([535, encodeUtf8('LibrePub')]);
  return e;
}

function num32(v: number): Uint8Array {
  return Uint8Array.from(be32(v));
}

const NCX_TAGS_KF8 = [
  { tag: 1, valuesPerEntry: 1, mask: 0x01 },
  { tag: 2, valuesPerEntry: 1, mask: 0x02 },
  { tag: 3, valuesPerEntry: 1, mask: 0x04 },
  { tag: 4, valuesPerEntry: 1, mask: 0x08 },
  { tag: 6, valuesPerEntry: 2, mask: 0x10 },
  { tag: 21, valuesPerEntry: 1, mask: 0x20 },
  { tag: 22, valuesPerEntry: 1, mask: 0x40 },
  { tag: 23, valuesPerEntry: 1, mask: 0x80 },
];
const NCX_TAGS_MOBI6 = NCX_TAGS_KF8.filter((t) => t.tag !== 6);

interface NcxEntry {
  pos: number;
  title: string;
  depth: number;
  fid?: number;
  off?: number;
}

/** NCX index records with parent/child links; labels in a CNCX pool. */
function ncxIndex(entries: NcxEntry[], textLength: number, kf8: boolean): Uint8Array[] {
  // Keep the label pool within one CNCX record.
  let budget = 0xfc00;
  const labels = entries.map((e) => {
    let b = encodeUtf8(e.title.slice(0, 200));
    if (b.length + 4 > budget) b = encodeUtf8(`${entries.indexOf(e) + 1}`);
    budget -= b.length + 4;
    return b;
  });
  const { offsets } = buildCncx(labels);
  const parent: number[] = entries.map(() => -1);
  const stack: number[] = [];
  entries.forEach((e, i) => {
    while (stack.length && entries[stack[stack.length - 1]].depth >= e.depth) stack.pop();
    parent[i] = stack.length ? stack[stack.length - 1] : -1;
    stack.push(i);
  });
  const width = String(entries.length).length + 1;
  const rows = entries.map((e, i) => {
    const next = entries.slice(i + 1).find((x) => x.depth <= e.depth);
    const len = Math.max(1, (next ? next.pos : textLength) - e.pos);
    const kids = entries.map((_, k) => k).filter((k) => parent[k] === i);
    const tags: [number, number[]][] = [
      [1, [e.pos]],
      [2, [len]],
      [3, [offsets[i]]],
      [4, [e.depth]],
    ];
    if (kf8) tags.push([6, [e.fid ?? 0, e.off ?? 0]]);
    if (parent[i] >= 0) tags.push([21, [parent[i]]]);
    if (kids.length) tags.push([22, [kids[0]]], [23, [kids[kids.length - 1]]]);
    return { ident: String(i).padStart(width, '0'), tags };
  });
  return writeIndex(kf8 ? NCX_TAGS_KF8 : NCX_TAGS_MOBI6, rows, labels);
}

// ---------------------------------------------------------------------------
// EPUB → AZW3 (KF8)
// ---------------------------------------------------------------------------

const LINK_PLACEHOLDER = /kindle:pos:fid:ZZZZ:off:Z(\d{9})/g;

/** Convert an EPUB to AZW3 (KF8). */
export function epubToAzw3(input: Uint8Array | EpubBook, opts: KindleWriteOptions = {}): KindleWriteResult {
  const book = input instanceof Uint8Array ? openEpub(input) : input;
  if (book.drm.protected) throw new DrmProtectedError(book.drm.scheme);
  const now = opts.now ?? new Date();
  const warnings: string[] = [];
  const files = readingOrder(book).filter((m) => m.path && (m.mediaType === 'application/xhtml+xml' || m.mediaType === 'text/html'));
  if (!files.length) throw new Error('The EPUB has no readable content documents');
  const fileIndex = new Map(files.map((f, i) => [f.path!, i]));
  const md = book.metadata;
  const language = md.languages[0] ?? 'en';

  // Images: cover first so EXTH 201 is 0.
  const images: { path: string; data: Uint8Array; mediaType: string }[] = [];
  const imageIndex = new Map<string, number>();
  const image = (path: string): number | null => {
    if (imageIndex.has(path)) return imageIndex.get(path)!;
    const data = book.container.get(path);
    if (!data) return null;
    const info = imageInfo(data);
    const item = book.manifest.find((m) => m.path === path);
    const mediaType = info?.mediaType ?? item?.mediaType ?? '';
    if (!isImageType(mediaType) || mediaType === 'image/svg+xml') {
      if (mediaType === 'image/svg+xml') warnings.push(`SVG image "${path}" is not supported as a Kindle resource and was left out`);
      return null;
    }
    images.push({ path, data, mediaType });
    imageIndex.set(path, images.length); // 1-based
    return images.length;
  };
  const coverItem = md.coverImageId ? book.manifest.find((m) => m.id === md.coverImageId) : undefined;
  const coverIndex = coverItem?.path ? image(coverItem.path) : null;

  // Stylesheets, in first-use order.
  const cssPaths: string[] = [];
  const links: { from: number; path: string; fragment: string | null }[] = [];
  const parts: { head: string; tail: string; body: string; ids: Map<string, number> }[] = [];

  files.forEach((f, fi) => {
    let src = book.container.text(f.path!) ?? '';
    let { doc } = parseXml(src, { mode: 'xhtml' });
    if (!doc) {
      src = htmlToXhtml(src);
      doc = parseXml(src, { mode: 'xhtml' }).doc;
      warnings.push(`"${f.path}" was malformed and was read with the HTML parser`);
    }
    if (!doc) return;
    const body = descendantsByName(doc, 'body')[0];
    if (!body) return;
    for (const l of descendantsByName(doc, 'link')) {
      if ((l.getAttribute('rel') ?? '').toLowerCase().includes('stylesheet')) {
        const p = resolvePath(f.path!, parseHref(l.getAttribute('href') ?? '').path);
        if (p && !cssPaths.includes(p) && book.container.has(p)) cssPaths.push(p);
      }
    }
    const title = descendantsByName(doc, 'title')[0]?.textContent?.trim() ?? '';
    const remove: Element[] = [];
    walkElements(body, (el) => {
      const name = localName(el);
      if (['script', 'iframe', 'object', 'embed', 'form', 'audio', 'video', 'input', 'button', 'textarea', 'select'].includes(name)) {
        remove.push(el);
        return false;
      }
      // epub:* attributes mean nothing to Kindle readers.
      for (const a of Array.from(el.attributes)) if (a.namespaceURI === NS.epub || a.name.startsWith('epub:') || a.name.startsWith('xmlns:epub')) el.removeAttribute(a.name);
      if (name === 'img' || name === 'image') {
        const attrName = name === 'img' ? 'src' : el.hasAttribute('xlink:href') ? 'xlink:href' : 'href';
        const href = el.getAttribute(attrName) ?? el.getAttributeNS(NS.xlink, 'href') ?? '';
        const ph = parseHref(href);
        const p = ph.external ? null : resolvePath(f.path!, ph.path);
        const idx = p ? image(p) : null;
        if (idx) el.setAttribute(attrName, `kindle:embed:${toBase32(idx)}?mime=${images[idx - 1].mediaType}`);
        else if (name === 'img') remove.push(el);
      } else if (name === 'a' && el.hasAttribute('href')) {
        const href = el.getAttribute('href')!;
        const ph = parseHref(href);
        if (ph.external) {
          if (/^javascript:/i.test(href)) el.removeAttribute('href');
        } else {
          const target = ph.path ? resolvePath(f.path!, ph.path) : f.path!;
          if (target && fileIndex.has(target)) {
            links.push({ from: fi, path: target, fragment: ph.fragment || null });
            el.setAttribute('href', `kindle:pos:fid:ZZZZ:off:Z${String(links.length - 1).padStart(9, '0')}`);
          } else el.removeAttribute('href');
        }
      }
    });
    for (const el of remove) el.parentNode?.removeChild(el);
    const bodyAttrs: string[] = [`aid="${toBase32(fi, 1)}"`];
    for (const a of Array.from(body.attributes)) if (['class', 'dir', 'lang', 'xml:lang'].includes(a.name)) bodyAttrs.push(`${a.name}="${escapeXml(a.value)}"`);
    const inner = Array.from(body.childNodes)
      .map((n) => serializeXml(n))
      .join('')
      .replace(/ xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g, '')
      .replace(/ xmlns:epub="[^"]*"/g, '');
    const head = `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escapeXml(language)}"><head><title>${escapeXml(title || md.title || '')}</title><link href="kindle:flow:0001?mime=text/css" rel="stylesheet" type="text/css"/></head><body ${bodyAttrs.join(' ')}>`;
    parts.push({ head, tail: '</body></html>', body: inner, ids: new Map() });
  });
  if (parts.length !== files.length) warnings.push('Some content documents could not be parsed and were left out');

  // Byte offsets of ids inside each fragment (placeholders keep their final length).
  const fragBytes = parts.map((p) => encodeUtf8(p.body));
  const idOffset = (fi: number, id: string | null): number => {
    if (!id) return 0;
    const text = parts[fi].body;
    const m = new RegExp(`<[^<>]*\\sid="${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`).exec(text);
    return m ? encodeUtf8(text.slice(0, m.index)).length : 0;
  };
  parts.forEach((p, fi) => {
    p.body = p.body.replace(LINK_PLACEHOLDER, (_, n) => {
      const l = links[Number(n)];
      const target = fileIndex.get(l.path) ?? 0;
      return `kindle:pos:fid:${toBase32(target)}:off:${toBase32(idOffset(target, l.fragment), 10)}`;
    });
    fragBytes[fi] = encodeUtf8(p.body);
  });

  // CSS flow: drop @font-face/@import, point image urls at resources.
  let css = '';
  for (const p of cssPaths) {
    let t = book.container.text(p) ?? '';
    t = t.replace(/@font-face\s*\{[^}]*\}/gi, '').replace(/@import[^;]+;/gi, '').replace(/@charset[^;]+;/gi, '');
    t = t.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (all, _q, u) => {
      const rp = resolvePath(p, parseHref(u).path);
      const idx = rp ? image(rp) : null;
      return idx ? `url(kindle:embed:${toBase32(idx)}?mime=${images[idx - 1].mediaType})` : 'none';
    });
    css += t + '\n';
  }
  if (/@font-face/i.test(cssPaths.map((p) => book.container.text(p) ?? '').join(''))) warnings.push('Embedded fonts are not carried into the Kindle file; the reader’s fonts are used');

  // Assemble flow 0: skeleton, then its fragment, per file.
  const chunks: Uint8Array[] = [];
  const skel: { pos: number; len: number }[] = [];
  const frag: { insert: number; len: number; start: number }[] = [];
  let pos = 0;
  parts.forEach((p, i) => {
    const head = encodeUtf8(p.head);
    const tail = encodeUtf8(p.tail);
    skel.push({ pos, len: head.length + tail.length });
    frag.push({ insert: pos + head.length, len: fragBytes[i].length, start: pos + head.length + tail.length });
    chunks.push(head, tail, fragBytes[i]);
    pos += head.length + tail.length + fragBytes[i].length;
  });
  const flow0 = concatBytes(chunks);
  const cssBytes = encodeUtf8(css);
  const raw = concatBytes([flow0, cssBytes]);
  const text = textRecords(raw);

  // Indexes.
  const selector = encodeUtf8("P-//*[@aid='0']");
  const fragIdx = writeIndex(
    [
      { tag: 2, valuesPerEntry: 1, mask: 1 },
      { tag: 3, valuesPerEntry: 1, mask: 2 },
      { tag: 4, valuesPerEntry: 1, mask: 4 },
      { tag: 6, valuesPerEntry: 2, mask: 8 },
    ],
    frag.map((f, i) => ({
      ident: String(f.insert).padStart(10, '0'),
      tags: [
        [2, [0]],
        [3, [i]],
        [4, [i]],
        [6, [f.insert - skel[i].pos, f.len]],
      ],
    })),
    [selector],
  );
  const skelIdx = writeIndex(
    [
      { tag: 1, valuesPerEntry: 1, mask: 3 },
      { tag: 6, valuesPerEntry: 2, mask: 12 },
    ],
    skel.map((s, i) => ({
      ident: `SKEL${String(i).padStart(10, '0')}`,
      tags: [
        [1, [1]],
        [6, [s.pos, s.len]],
      ],
    })),
  );
  // Table of contents.
  const ncxEntries: NcxEntry[] = [];
  const walkToc = (es: TocEntry[], depth: number) => {
    for (const e of es) {
      const ph = parseHref(e.href);
      const fi = ph.path ? fileIndex.get(ph.path) : undefined;
      if (fi !== undefined && fi < parts.length && e.label) {
        const off = idOffset(fi, ph.fragment || null);
        ncxEntries.push({ pos: frag[fi].start + off, title: e.label, depth, fid: fi, off });
      }
      walkToc(e.children, depth + 1);
    }
  };
  walkToc(book.toc, 0);
  if (!ncxEntries.length) parts.forEach((p, i) => ncxEntries.push({ pos: frag[i].start, title: /<title>([^<]*)<\/title>/.exec(p.head)?.[1] || `${i + 1}`, depth: 0, fid: i, off: 0 }));
  ncxEntries.sort((a, b) => a.pos - b.pos);
  const ncx = ncxIndex(ncxEntries, flow0.length, true);

  // Layout.
  const firstNonBook = 1 + text.length;
  const fragmentAt = firstNonBook;
  const skeletonAt = fragmentAt + fragIdx.length;
  const ncxAt = skeletonAt + skelIdx.length;
  const firstImage = ncxAt + ncx.length;
  const fdstAt = firstImage + images.length;
  const flisAt = fdstAt + 1;
  const fcisAt = flisAt + 1;
  const fdst = Uint8Array.from([...encodeUtf8('FDST'), ...be32(12), ...be32(2), ...be32(0), ...be32(flow0.length), ...be32(flow0.length), ...be32(raw.length)]);
  const authors = authorsOf(md).map((a) => a.name);
  const exth = metaExth({
    title: md.title || 'Untitled',
    authors,
    publisher: md.publisher,
    description: md.description,
    isbn: md.identifiers.find((i) => i.scheme === 'isbn')?.value.replace(/^urn:isbn:/i, ''),
    subjects: md.subjects,
    date: md.date,
    rights: md.rights,
    language,
  });
  exth.push([125, num32(images.length)]);
  if (coverIndex) {
    exth.push([201, num32(coverIndex - 1)]);
    exth.push([129, encodeUtf8(`kindle:embed:${toBase32(coverIndex)}`)]);
  }
  const r0 = record0({
    version: 8,
    textLength: raw.length,
    textRecordCount: text.length,
    title: md.title || 'Untitled',
    language,
    exth,
    firstNonBook,
    firstImage: images.length ? firstImage : NONE,
    lastContent: fdstAt - 1,
    ncx: ncxAt,
    fdst: fdstAt,
    fdstCount: 2,
    fragment: fragmentAt,
    skeleton: skeletonAt,
    flis: flisAt,
    fcis: fcisAt,
    uid: uidFrom(md.uniqueIdentifier ?? md.title ?? ''),
  });
  const records = [r0, ...text, ...fragIdx, ...skelIdx, ...ncx, ...images.map((i) => i.data), fdst, flisRecord(), fcisRecord(raw.length), EOF_RECORD];
  return { bytes: palmDb(md.title || 'book', records, now), warnings, records: records.length, textLength: raw.length, images: images.length };
}

function uidFrom(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ---------------------------------------------------------------------------
// IR → MOBI 6
// ---------------------------------------------------------------------------

const ID_MARK = '\u0001';
const FILEPOS_PLACEHOLDER = /filepos=\u0002([^\u0002]*)\u0002/g;

/** Convert the IR to a MOBI 6 (legacy Mobipocket) book. */
export function irToMobi(book: BookDoc, opts: KindleWriteOptions = {}): KindleWriteResult {
  const now = opts.now ?? new Date();
  const warnings: string[] = [];
  const resIndex = new Map<string, number>();
  const images: Uint8Array[] = [];
  const recIndex = (id: string): number | null => {
    if (resIndex.has(id)) return resIndex.get(id)!;
    const r = book.resources.find((x) => x.id === id);
    if (!r || !['image/jpeg', 'image/png', 'image/gif'].includes(r.mediaType)) return null;
    if (r.data.length > 127 * 1024) warnings.push(`Image "${r.name}" is larger than 127 KB; older Kindles may not show it`);
    images.push(r.data);
    resIndex.set(id, images.length);
    return images.length;
  };
  const cover = book.cover ? recIndex(book.cover) : null;
  const mark = (id: string | undefined) => (id ? `${ID_MARK}${id}${ID_MARK}` : '');
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const inl = (c: Inline[]): string =>
    c
      .map((i) => {
        switch (i.t) {
          case 'text':
            return esc(i.v);
          case 'em':
            return `<i>${inl(i.c)}</i>`;
          case 'strong':
            return `<b>${inl(i.c)}</b>`;
          case 'u':
            return `<u>${inl(i.c)}</u>`;
          case 's':
            return `<strike>${inl(i.c)}</strike>`;
          case 'sup':
            return `<sup>${inl(i.c)}</sup>`;
          case 'sub':
            return `<sub>${inl(i.c)}</sub>`;
          case 'smallcaps':
            return `<font size="-1">${esc(inlineText(i.c).toLocaleUpperCase(book.meta.language))}</font>`;
          case 'code':
            return `<code>${esc(i.v)}</code>`;
          case 'link':
            return i.href.startsWith('#') ? `<a filepos=\u0002${i.href.slice(1)}\u0002>${inl(i.c)}</a>` : /^(https?|mailto):/i.test(i.href) ? `<a href="${esc(i.href)}">${inl(i.c)}</a>` : inl(i.c);
          case 'noteref':
            return `${mark(`ref-${i.note}`)}<sup><a filepos=\u0002${i.note}\u0002>${esc(i.label)}</a></sup>`;
          case 'br':
            return '<br/>';
          case 'img': {
            const n = recIndex(i.src);
            return n ? `<img recindex="${String(n).padStart(5, '0')}" alt="${esc(i.alt)}"/>` : esc(i.alt);
          }
          case 'anchor':
            return mark(i.id);
          case 'span':
            return inl(i.c);
          default:
            return '';
        }
      })
      .join('');
  const blk = (bs: Block[]): string =>
    bs
      .map((b) => {
        switch (b.t) {
          case 'p':
            return `${mark(b.id)}<p${b.align && b.align !== 'justify' ? ` align="${b.align}"` : ''}${b.noIndent ? ' width="0"' : ''}>${inl(b.c)}</p>`;
          case 'h':
            return `${mark(b.id)}<h${b.level}>${inl(b.c)}</h${b.level}>`;
          case 'quote':
            return `${mark(b.id)}<blockquote>${blk(b.c)}</blockquote>`;
          case 'list': {
            const tag = b.ordered ? 'ol' : 'ul';
            return `${mark(b.id)}<${tag}>${b.items.map((it) => `<li>${blk(it).replace(/^<p>|<\/p>$/g, '')}</li>`).join('')}</${tag}>`;
          }
          case 'pre':
            return `${mark(b.id)}<pre>${esc(b.v)}</pre>`;
          case 'hr':
            return '<hr/>';
          case 'figure': {
            const n = recIndex(b.src);
            const img = n ? `<p align="center"><img recindex="${String(n).padStart(5, '0')}" alt="${esc(b.alt)}"/></p>` : '';
            return `${mark(b.id)}${img}${b.caption ? `<p align="center"><i>${inl(b.caption)}</i></p>` : ''}`;
          }
          case 'table':
            return `${mark(b.id)}<table border="1">${b.rows.map((r) => `<tr>${r.cells.map((c) => `<${c.header ? 'th' : 'td'}${c.colspan ? ` colspan="${c.colspan}"` : ''}${c.rowspan ? ` rowspan="${c.rowspan}"` : ''}>${inl(c.c)}</${c.header ? 'th' : 'td'}>`).join('')}</tr>`).join('')}</table>`;
          case 'div':
            return `${mark(b.id)}${b.role === 'poem' || b.role === 'epigraph' ? `<blockquote>${blk(b.c)}</blockquote>` : blk(b.c)}`;
          default:
            return '';
        }
      })
      .join('');

  const chapterHtml: string[] = [];
  book.chapters.forEach((ch) => {
    let h = mark(ch.id);
    const startsWithHeading = ch.blocks[0]?.t === 'h';
    if (!startsWithHeading && ch.title) h += `<h${Math.min(3, ch.level ?? 1)}>${esc(ch.title)}</h${Math.min(3, ch.level ?? 1)}>`;
    h += blk(ch.blocks);
    if (ch.notes.length) {
      h += '<hr/>';
      for (const n of ch.notes) h += `${mark(n.id)}<p><font size="-1"><a filepos=\u0002ref-${n.id}\u0002>${esc(n.label)}</a> ${blk(n.c).replace(/<\/?p[^>]*>/g, ' ')}</font></p>`;
    }
    chapterHtml.push(h);
  });
  const doc = `<html><head><guide></guide></head><body>${chapterHtml.join('<mbp:pagebreak/>')}</body></html>`;

  // Strip id marks, recording byte positions; then fill fixed-width filepos values.
  const ids = new Map<string, number>();
  let out = '';
  let bytePos = 0;
  const segments = doc.split(ID_MARK);
  segments.forEach((seg, i) => {
    if (i % 2 === 1) {
      if (!ids.has(seg)) ids.set(seg, bytePos);
      return;
    }
    // Replace placeholders with 10-digit dummies first so byte counts are final.
    const fixed = seg.replace(FILEPOS_PLACEHOLDER, (_, id) => `filepos=\u0003${id}\u0003`);
    out += fixed;
    bytePos += encodeUtf8(fixed.replace(/filepos=\u0003[^\u0003]*\u0003/g, 'filepos=0000000000')).length;
  });
  let missing = 0;
  const html = out.replace(/filepos=\u0003([^\u0003]*)\u0003/g, (_, id) => {
    const p = ids.get(id);
    if (p === undefined) missing++;
    return `filepos=${String(p ?? 0).padStart(10, '0')}`;
  });
  if (missing) warnings.push(`${missing} internal link(s) had no target and point to the start of the book`);
  const raw = encodeUtf8(html);
  if (decodeUtf8(raw).length !== html.length) throw new Error('internal encoding error');
  const text = textRecords(raw);

  const ncxEntries: NcxEntry[] = book.chapters.map((ch) => ({ pos: ids.get(ch.id) ?? 0, title: ch.title || '•', depth: Math.max(0, (ch.level ?? 1) - 1) }));
  ncxEntries.sort((a, b) => a.pos - b.pos);
  const ncx = ncxIndex(ncxEntries, raw.length, false);
  const firstNonBook = 1 + text.length;
  const ncxAt = firstNonBook;
  const firstImage = ncxAt + ncx.length;
  const flisAt = firstImage + images.length;
  const fcisAt = flisAt + 1;
  const m = book.meta;
  const exth = metaExth({
    title: m.title,
    authors: m.creators.filter((c) => c.role === 'aut').map((c) => c.name),
    publisher: m.publisher,
    description: m.description,
    isbn: m.isbn,
    subjects: m.subjects,
    date: m.date,
    rights: m.rights,
    language: m.language,
  });
  if (cover) exth.push([201, num32(cover - 1)]);
  const r0 = record0({
    version: 6,
    textLength: raw.length,
    textRecordCount: text.length,
    title: m.title,
    language: m.language,
    exth,
    firstNonBook,
    firstImage: images.length ? firstImage : NONE,
    lastContent: images.length ? firstImage + images.length - 1 : text.length,
    ncx: ncxAt,
    flis: flisAt,
    fcis: fcisAt,
    uid: uidFrom(m.identifier ?? m.title),
  });
  const records = [r0, ...text, ...ncx, ...images, flisRecord(), fcisRecord(raw.length), EOF_RECORD];
  return { bytes: palmDb(m.title, records, now), warnings, records: records.length, textLength: raw.length, images: images.length };
}
