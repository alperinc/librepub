/**
 * MOBI (Mobipocket 6), AZW and AZW3 (KF8) → IR.
 *
 * PalmDB container → record 0 headers (PalmDOC, MOBI, EXTH) → text records
 * (PalmDOC or HUFF/CDIC, trailing entries stripped) → markup:
 *   MOBI 6: one HTML stream; filepos links become anchors, recindex images
 *           become resources, the NCX index or page breaks give chapters.
 *   KF8:    skeleton + fragment indexes rebuild the original XHTML files;
 *           kindle:embed images and kindle:pos links are resolved.
 * Encrypted (DRM) books are detected and refused.
 */
import type { BookDoc, BookMeta, Chapter, Resource, Block, Note } from '../doc/model.js';
import { emptyMeta, uid, uuid, inlineText } from '../doc/model.js';
import { concatBytes, decodeUtf8, latin1 } from '../util/bytes.js';
import { imageInfo } from '../util/image-info.js';
import { detectLanguage } from '../text/lang-detect.js';
import { parseHtmlLite, find, liteText, type LiteElement } from './lite-dom.js';
import { liteToBlocks, splitChapters } from './from-html.js';
import { DrmProtectedError } from './from-epub.js';
import { titleFromFileName } from './import-text.js';
import { MobiFormatError, huffcdicReader, palmdocDecompress, trailingSize } from '../mobi/compression.js';
import { readIndex, type IndexTable } from '../mobi/indx.js';

export { MobiFormatError };

export interface PalmDb {
  name: string;
  type: string;
  records: Uint8Array[];
}

export function readPalmDb(bytes: Uint8Array): PalmDb {
  if (bytes.length < 86) throw new MobiFormatError('File too small for a PalmDB container');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = dv.getUint16(76);
  if (n < 1 || 78 + n * 8 > bytes.length) throw new MobiFormatError('Invalid PalmDB record count');
  const offsets: number[] = [];
  for (let i = 0; i < n; i++) offsets.push(dv.getUint32(78 + i * 8));
  const records: Uint8Array[] = [];
  for (let i = 0; i < n; i++) {
    const start = offsets[i];
    const end = i + 1 < n ? offsets[i + 1] : bytes.length;
    if (start > bytes.length || end > bytes.length || end < start) throw new MobiFormatError(`Record ${i} lies outside the file`);
    records.push(bytes.subarray(start, end));
  }
  const nameEnd = bytes.subarray(0, 32).indexOf(0);
  return { name: latin1(bytes.subarray(0, nameEnd < 0 ? 32 : nameEnd)), type: latin1(bytes.subarray(60, 68)), records };
}

export interface MobiHeader {
  compression: number;
  textLength: number;
  textRecords: number;
  recordSize: number;
  encryption: number;
  hasMobi: boolean;
  mobiType: number;
  encoding: number;
  version: number;
  headerLength: number;
  fullName: string;
  locale: number;
  firstImage: number;
  huffOffset: number;
  huffCount: number;
  extraFlags: number;
  ncxIndex: number;
  fdstIndex: number;
  fragmentIndex: number;
  skeletonIndex: number;
  guideIndex: number;
  exth: Map<number, Uint8Array[]>;
}

const NONE = 0xffffffff;

export function parseMobiHeader(rec0: Uint8Array): MobiHeader {
  const dv = new DataView(rec0.buffer, rec0.byteOffset, rec0.byteLength);
  const u32 = (p: number) => (p + 4 <= rec0.length ? dv.getUint32(p) : NONE);
  const hasMobi = latin1(rec0.subarray(16, 20)) === 'MOBI';
  const headerLength = hasMobi ? u32(20) : 0;
  const has = (off: number) => hasMobi && off + 4 <= 16 + headerLength;
  const encoding = hasMobi ? u32(28) : 1252;
  const exth = new Map<number, Uint8Array[]>();
  if (hasMobi && u32(0x80) & 0x40) {
    const p = 16 + headerLength;
    if (latin1(rec0.subarray(p, p + 4)) === 'EXTH') {
      const count = u32(p + 8);
      let q = p + 12;
      for (let i = 0; i < count && q + 8 <= rec0.length; i++) {
        const type = u32(q);
        const len = u32(q + 4);
        if (len < 8 || q + len > rec0.length) break;
        if (!exth.has(type)) exth.set(type, []);
        exth.get(type)!.push(rec0.subarray(q + 8, q + len));
        q += len;
      }
    }
  }
  const nameOff = hasMobi ? u32(0x54) : 0;
  const nameLen = hasMobi ? u32(0x58) : 0;
  const nameBytes = hasMobi && nameOff + nameLen <= rec0.length ? rec0.subarray(nameOff, nameOff + nameLen) : new Uint8Array();
  return {
    compression: dv.getUint16(0),
    textLength: dv.getUint32(4),
    textRecords: dv.getUint16(8),
    recordSize: dv.getUint16(10),
    encryption: dv.getUint16(12),
    hasMobi,
    mobiType: hasMobi ? u32(24) : 0,
    encoding,
    version: hasMobi ? u32(36) : 0,
    headerLength,
    fullName: decodeWith(nameBytes, encoding),
    locale: has(0x5c) ? u32(0x5c) : 0,
    firstImage: has(0x6c) ? u32(0x6c) : NONE,
    huffOffset: has(0x70) ? u32(0x70) : 0,
    huffCount: has(0x74) ? u32(0x74) : 0,
    extraFlags: hasMobi && headerLength >= 0xe4 ? dv.getUint16(0xf2) : 0,
    ncxIndex: has(0xf4) ? u32(0xf4) : NONE,
    fdstIndex: has(0xc0) ? u32(0xc0) : NONE,
    fragmentIndex: has(0xf8) ? u32(0xf8) : NONE,
    skeletonIndex: has(0xfc) ? u32(0xfc) : NONE,
    guideIndex: has(0x104) ? u32(0x104) : NONE,
    exth,
  };
}

function decodeWith(bytes: Uint8Array, encoding: number): string {
  if (encoding === 65001) return decodeUtf8(bytes);
  try {
    return new TextDecoder('windows-1252').decode(bytes);
  } catch {
    return latin1(bytes);
  }
}

function exthString(h: MobiHeader, type: number): string | undefined {
  const v = h.exth.get(type)?.[0];
  return v ? decodeWith(v, h.encoding).replace(/\0+$/, '').trim() || undefined : undefined;
}
function exthStrings(h: MobiHeader, type: number): string[] {
  return (h.exth.get(type) ?? []).map((v) => decodeWith(v, h.encoding).replace(/\0+$/, '').trim()).filter(Boolean);
}
function exthNumber(h: MobiHeader, type: number): number | undefined {
  const v = h.exth.get(type)?.[0];
  if (!v || v.length < 4) return undefined;
  return new DataView(v.buffer, v.byteOffset, v.byteLength).getUint32(0);
}

const LOCALES: Record<number, string> = { 0x09: 'en', 0x1f: 'tr', 0x07: 'de', 0x0c: 'fr', 0x0a: 'es', 0x10: 'it', 0x16: 'pt', 0x13: 'nl', 0x19: 'ru', 0x15: 'pl', 0x05: 'cs', 0x1d: 'sv', 0x14: 'no', 0x06: 'da', 0x0b: 'fi', 0x08: 'el', 0x0e: 'hu', 0x18: 'ro', 0x01: 'ar', 0x0d: 'he', 0x11: 'ja', 0x12: 'ko', 0x04: 'zh' };

export interface MobiInspection {
  format: 'mobi' | 'azw3' | 'joint' | 'palmdoc';
  title: string;
  drm: boolean;
  compression: 'none' | 'palmdoc' | 'huffcdic' | 'unknown';
  encoding: 'utf-8' | 'windows-1252';
  version: number;
  hasKf8: boolean;
  kf8Boundary: number | null;
  textRecords: number;
  imageCount: number;
  exth: { type: number; value: string }[];
}

function compressionName(c: number): MobiInspection['compression'] {
  return c === 1 ? 'none' : c === 2 ? 'palmdoc' : c === 17480 ? 'huffcdic' : 'unknown';
}

function kf8Boundary(db: PalmDb, h: MobiHeader): number | null {
  const b = exthNumber(h, 121);
  if (b === undefined || b === NONE || b >= db.records.length) return null;
  const rec = db.records[b];
  if (rec && parseMobiHeader(rec).hasMobi) return b;
  // EXTH 121 points at the BOUNDARY record; KF8 record 0 follows it.
  if (db.records[b + 1] && parseMobiHeader(db.records[b + 1]).hasMobi) return b + 1;
  return null;
}

/** Summarise a MOBI/AZW3 file without converting it. */
export function inspectMobi(bytes: Uint8Array): MobiInspection {
  const db = readPalmDb(bytes);
  if (db.type !== 'BOOKMOBI' && db.type !== 'TEXtREAd') throw new MobiFormatError(`Not a Mobipocket book (${db.type})`);
  const h = parseMobiHeader(db.records[0]);
  const boundary = h.version === 8 ? 0 : kf8Boundary(db, h);
  let images = 0;
  if (h.firstImage !== NONE) for (let i = h.firstImage; i < db.records.length; i++) if (imageInfo(db.records[i])) images++;
  const exth: { type: number; value: string }[] = [];
  for (const [type, vals] of h.exth) for (const v of vals) exth.push({ type, value: v.length === 4 && ![100, 101, 103, 105, 503, 524].includes(type) ? String(new DataView(v.buffer, v.byteOffset, 4).getUint32(0)) : decodeWith(v, h.encoding) });
  return {
    format: db.type === 'TEXtREAd' ? 'palmdoc' : h.version === 8 ? 'azw3' : boundary !== null ? 'joint' : 'mobi',
    title: exthString(h, 503) ?? (h.fullName || db.name),
    drm: h.encryption !== 0 || (boundary ? parseMobiHeader(db.records[boundary]).encryption !== 0 : false),
    compression: compressionName(h.compression),
    encoding: h.encoding === 65001 ? 'utf-8' : 'windows-1252',
    version: h.version,
    hasKf8: h.version === 8 || boundary !== null,
    kf8Boundary: boundary,
    textRecords: h.textRecords,
    imageCount: images,
    exth,
  };
}

function extractText(db: PalmDb, base: number, h: MobiHeader): Uint8Array {
  if (h.encryption !== 0) throw new DrmProtectedError('Mobipocket');
  let decompress: (d: Uint8Array) => Uint8Array;
  if (h.compression === 1) decompress = (d) => d;
  else if (h.compression === 2) decompress = (d) => palmdocDecompress(d, Math.max(8192, h.recordSize * 4));
  else if (h.compression === 17480) {
    const hb = base + h.huffOffset;
    const recs = db.records.slice(hb, hb + h.huffCount);
    if (!recs.length) throw new MobiFormatError('HUFF/CDIC records missing');
    decompress = huffcdicReader(recs[0], recs.slice(1));
  } else throw new MobiFormatError(`Unknown compression ${h.compression}`);
  const parts: Uint8Array[] = [];
  let total = 0;
  const maxTotal = Math.min(h.textLength + 65536, 512 * 1024 * 1024);
  for (let i = 1; i <= h.textRecords; i++) {
    const rec = db.records[base + i];
    if (!rec) break;
    const body = rec.subarray(0, rec.length - trailingSize(rec, h.extraFlags));
    const d = decompress(body);
    parts.push(d);
    total += d.length;
    if (total > maxTotal) throw new MobiFormatError('Text expands beyond its declared length');
  }
  const all = concatBytes(parts);
  return all.subarray(0, Math.min(all.length, h.textLength || all.length));
}

/** Resource handling shared by MOBI 6 and KF8: image records, deduplicated. */
function resourceTable(db: PalmDb, firstImage: number, warnings: string[]) {
  const resources: Resource[] = [];
  const byRecord = new Map<number, string>();
  const get = (recordIndex: number): string | null => {
    if (byRecord.has(recordIndex)) return byRecord.get(recordIndex)!;
    const data = db.records[recordIndex];
    const info = data ? imageInfo(data) : null;
    if (!data || !info) return null;
    if (!['image/jpeg', 'image/png', 'image/gif', 'image/svg+xml', 'image/webp'].includes(info.mediaType)) {
      warnings.push(`Image record ${recordIndex} (${info.mediaType}) is not an EPUB image type and was skipped`);
      return null;
    }
    const id = `img${resources.length + 1}`;
    const ext = info.mediaType.split('/')[1].replace('jpeg', 'jpg').replace('svg+xml', 'svg');
    resources.push({ id, name: `image-${String(resources.length + 1).padStart(3, '0')}.${ext}`, mediaType: info.mediaType, data: data.slice() });
    byRecord.set(recordIndex, id);
    return id;
  };
  return { resources, byIndex: (oneBased: number) => (firstImage === NONE || oneBased < 1 ? null : get(firstImage + oneBased - 1)), byRecord: get };
}

function baseMeta(h: MobiHeader, db: PalmDb, opts: MobiImportOptions): BookMeta {
  const title = opts.title ?? exthString(h, 503) ?? (h.fullName || db.name || titleFromFileName(opts.fileName) || 'Untitled');
  const meta = emptyMeta(title, 'en');
  for (const a of exthStrings(h, 100)) for (const name of a.split(/\s*;\s*|\s*&\s*/).filter(Boolean)) meta.creators.push({ name, role: 'aut' });
  for (const c of exthStrings(h, 108)) meta.creators.push({ name: c, role: 'ctb' });
  if (opts.author) meta.creators = [{ name: opts.author, role: 'aut' }];
  meta.publisher = exthString(h, 101);
  const desc = exthString(h, 103);
  if (desc) meta.description = desc.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const isbn = exthString(h, 104)?.replace(/[^0-9Xx]/g, '');
  if (isbn && (isbn.length === 10 || isbn.length === 13)) meta.isbn = isbn;
  meta.subjects = exthStrings(h, 105);
  const date = exthString(h, 106);
  if (date) meta.date = date.slice(0, 10);
  meta.rights = exthString(h, 109);
  const lang = exthString(h, 524) ?? LOCALES[h.locale & 0xff];
  if (lang) meta.language = lang.split(/[-_]/)[0].toLowerCase() === lang.toLowerCase() ? lang.toLowerCase() : lang;
  meta.identifier = `urn:uuid:${uuid()}`;
  return meta;
}

export interface MobiImportOptions {
  fileName?: string;
  title?: string;
  author?: string;
  language?: string;
  /** In dual-format (MOBI 6 + KF8) files, read this part (default 'kf8'). */
  prefer?: 'kf8' | 'mobi6';
}

export interface MobiImportReport {
  source: 'mobi6' | 'kf8';
  compression: MobiInspection['compression'];
  chapterSource: 'ncx' | 'pagebreaks' | 'headings' | 'parts';
}

/** Convert a MOBI / AZW / AZW3 book to the IR. */
export function mobiToIr(bytes: Uint8Array, opts: MobiImportOptions = {}): { book: BookDoc; report: MobiImportReport } {
  const db = readPalmDb(bytes);
  if (db.type === 'TEXtREAd') return palmDocToIr(db, opts);
  if (db.type !== 'BOOKMOBI') throw new MobiFormatError(`Not a Mobipocket book (${db.type})`);
  const h0 = parseMobiHeader(db.records[0]);
  if (h0.encryption !== 0) throw new DrmProtectedError('Mobipocket');
  if (h0.version === 8) return kf8ToIr(db, 0, h0, opts);
  const boundary = kf8Boundary(db, h0);
  if (boundary !== null && (opts.prefer ?? 'kf8') === 'kf8') {
    const h8 = parseMobiHeader(db.records[boundary]);
    if (h8.encryption !== 0) throw new DrmProtectedError('Mobipocket');
    try {
      return kf8ToIr(db, boundary, h8, opts, h0);
    } catch (e) {
      if (e instanceof DrmProtectedError) throw e;
      const r = mobi6ToIr(db, h0, opts);
      r.book.warnings.push(`The KF8 part could not be read (${(e as Error).message}); the MOBI 6 part was used instead.`);
      return r;
    }
  }
  return mobi6ToIr(db, h0, opts);
}

function palmDocToIr(db: PalmDb, opts: MobiImportOptions): { book: BookDoc; report: MobiImportReport } {
  const h = parseMobiHeader(db.records[0]);
  const text = decodeWith(extractText(db, 0, { ...h, extraFlags: 0 }), 1252);
  const meta = emptyMeta(opts.title ?? db.name ?? 'Untitled', opts.language ?? detectLanguage(text.slice(0, 20000))?.language ?? 'en');
  meta.identifier = `urn:uuid:${uuid()}`;
  const blocks: Block[] = text
    .split(/\r?\n\s*\r?\n|\r?\n(?=\s)/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((p) => ({ t: 'p', c: [{ t: 'text', v: p }] }));
  return { book: { meta, chapters: [{ id: uid('ch'), title: meta.title, blocks, notes: [] }], resources: [], warnings: [] }, report: { source: 'mobi6', compression: compressionName(h.compression), chapterSource: 'headings' } };
}

/** Byte position adjusted so that it never falls inside a tag. */
function tagSafe(raw: Uint8Array, pos: number): number {
  let p = Math.min(pos, raw.length);
  for (let k = p - 1; k >= 0 && p - k < 4096; k--) {
    if (raw[k] === 0x3e) return p; // '>' first: we are in text
    if (raw[k] === 0x3c) return k; // '<' first: inside a tag, move before it
  }
  return p;
}

function mobi6ToIr(db: PalmDb, h: MobiHeader, opts: MobiImportOptions): { book: BookDoc; report: MobiImportReport } {
  const warnings: string[] = [];
  const raw = extractText(db, 0, h);
  const rawStr = latin1(raw);
  // Link targets.
  const targets = new Set<number>();
  for (const m of rawStr.matchAll(/filepos\s*=\s*["']?0*(\d+)/gi)) targets.add(Number(m[1]));
  // Table of contents from the NCX index.
  let toc: { pos: number; title: string; depth: number }[] = [];
  if (h.ncxIndex !== NONE && h.ncxIndex < db.records.length) {
    try {
      const idx = readIndex(db.records, h.ncxIndex);
      toc = idx.entries
        .map((e) => ({ pos: e.tags.get(1)?.[0] ?? -1, title: idx.cncx(e.tags.get(3)?.[0] ?? -1), depth: e.tags.get(4)?.[0] ?? 0 }))
        .filter((e) => e.pos >= 0 && e.pos <= raw.length && e.title);
    } catch (e) {
      warnings.push(`The table of contents index could not be read: ${(e as Error).message}`);
    }
  }
  // Insert anchors and chapter markers at byte positions (from the end, so earlier positions stay valid).
  const inserts: { pos: number; kind: 'anchor' | 'split'; value: string }[] = [];
  for (const t of targets) if (t <= raw.length) inserts.push({ pos: tagSafe(raw, t), kind: 'anchor', value: `fp${t}` });
  toc.forEach((e, i) => inserts.push({ pos: tagSafe(raw, e.pos), kind: 'split', value: String(i) }));
  inserts.sort((a, b) => b.pos - a.pos || (a.kind === 'split' ? -1 : 1));
  const pieces: Uint8Array[] = [];
  let end = raw.length;
  const enc = new TextEncoder();
  for (const ins of inserts) {
    pieces.push(raw.subarray(ins.pos, end));
    end = ins.pos;
    pieces.push(enc.encode(ins.kind === 'anchor' ? `<a id="${ins.value}"></a>` : `<!--LPSPLIT:${ins.value}-->`));
  }
  pieces.push(raw.subarray(0, end));
  pieces.reverse();
  let html = decodeWith(concatBytes(pieces), h.encoding);
  // Normalise Mobipocket markup.
  html = html
    .replace(/<mbp:pagebreak\s*\/?>(\s*<\/mbp:pagebreak>)?/gi, '<!--LPSPLIT:pb-->')
    .replace(/<\/?mbp:[a-z]+[^>]*>/gi, '')
    .replace(/\bfilepos\s*=\s*["']?0*(\d+)["']?/gi, 'href="#fp$1"')
    .replace(/<img([^>]*?)\b(?:hi|lo)?recindex\s*=\s*["']?0*(\d+)["']?/gi, '<img$1 src="recindex:$2"');
  const anchors = new Set([...targets].filter((t) => t <= raw.length).map((t) => `fp${t}`));
  const res = resourceTable(db, h.firstImage, warnings);
  const meta = baseMeta(h, db, opts);
  const convert = (fragment: string): { blocks: Block[]; notes: Note[] } => {
    const lite = parseHtmlLite(fragment);
    const body = find(lite, (e) => e.name === 'body') ?? lite;
    return liteToBlocks(body, {
      resolveResource: (src) => (src.startsWith('recindex:') ? res.byIndex(Number(src.slice(9))) : null),
      resolveLink: (href) => (href.startsWith('#') ? (anchors.has(href.slice(1)) ? href : null) : /^(https?|mailto):/i.test(href) ? href : null),
      mapId: (id) => id,
      warn: (w) => warnings.push(w),
    });
  };
  let chapters: Chapter[] = [];
  let chapterSource: MobiImportReport['chapterSource'] = 'headings';
  const sections = html.split(/<!--LPSPLIT:([^>]*?)-->/);
  // sections = [before, marker1, after1, marker2, after2, …]
  if (toc.length >= 2) {
    chapterSource = 'ncx';
    const head = sections[0];
    const pre = convert(head);
    if (pre.blocks.some((b) => b.t !== 'hr')) chapters.push(...splitChapters(pre.blocks, pre.notes, { level: 'auto', defaultTitle: meta.title }));
    let current: { title: string; level: number; html: string } | null = null;
    const flush = () => {
      if (!current) return;
      const r = convert(current.html);
      chapters.push({ id: uid('ch'), title: current.title, blocks: r.blocks, notes: r.notes, level: current.level });
    };
    for (let i = 1; i < sections.length; i += 2) {
      const marker = sections[i];
      const content = sections[i + 1] ?? '';
      if (marker === 'pb') {
        if (current) current.html += content;
        continue;
      }
      flush();
      const e = toc[Number(marker)];
      current = { title: e.title, level: Math.min(3, e.depth + 1), html: content };
    }
    flush();
  } else {
    const pageBreaks = sections.filter((_, i) => i % 2 === 1 && sections[i] === 'pb').length;
    const parts: string[] = [sections[0]];
    for (let i = 1; i < sections.length; i += 2) {
      if (sections[i] === 'pb') parts.push(sections[i + 1] ?? '');
      else parts[parts.length - 1] += sections[i + 1] ?? '';
    }
    const converted = parts.map(convert).filter((r) => r.blocks.length || r.notes.length);
    const all = converted.flatMap((r) => r.blocks);
    const headingSplit = splitChapters(all, converted.flatMap((r) => r.notes), { level: 'auto', defaultTitle: meta.title });
    if (pageBreaks >= 2 && headingSplit.length < converted.length) {
      chapterSource = 'pagebreaks';
      chapters = converted.map((r, i) => ({ id: uid('ch'), title: titleOf(r.blocks) ?? `${i + 1}`, blocks: r.blocks, notes: r.notes }));
    } else chapters = headingSplit;
  }
  chapters = chapters.filter((c) => c.blocks.length || c.notes.length);
  if (!chapters.length) chapters.push({ id: uid('ch'), title: meta.title, blocks: [{ t: 'p', c: [{ t: 'text', v: '' }] }], notes: [] });
  finishLanguage(meta, opts, chapters);
  const book: BookDoc = { meta, chapters, resources: res.resources, warnings };
  const coverOff = exthNumber(h, 201);
  if (coverOff !== undefined && coverOff !== NONE && h.firstImage !== NONE) book.cover = res.byRecord(h.firstImage + coverOff) ?? undefined;
  return { book, report: { source: 'mobi6', compression: compressionName(h.compression), chapterSource } };
}

function titleOf(blocks: Block[]): string | undefined {
  const h = blocks.find((b) => b.t === 'h');
  const t = h && h.t === 'h' ? inlineText(h.c).trim() : '';
  return t || undefined;
}

function finishLanguage(meta: BookMeta, opts: MobiImportOptions, chapters: Chapter[]): void {
  if (opts.language) meta.language = opts.language;
  else if (!meta.language || meta.language === 'en' || meta.language === 'und') {
    const sample = chapters
      .flatMap((c) => c.blocks)
      .slice(0, 200)
      .map((b) => (b.t === 'p' || b.t === 'h' ? inlineText(b.c) : ''))
      .join(' ');
    const guess = detectLanguage(sample);
    if (guess && guess.confidence > 0.5) meta.language = guess.language;
  }
}

function base32(s: string): number {
  return parseInt(s, 32);
}

function kf8ToIr(db: PalmDb, base: number, h: MobiHeader, opts: MobiImportOptions, h6?: MobiHeader): { book: BookDoc; report: MobiImportReport } {
  const warnings: string[] = [];
  const raw = extractText(db, base, h);
  const rel = (i: number) => (i === NONE ? NONE : i + base < db.records.length ? i + base : NONE);
  const indexAt = (i: number): IndexTable | null => {
    for (const cand of [rel(i), i]) {
      if (cand === NONE || cand >= db.records.length) continue;
      if (latin1(db.records[cand].subarray(0, 4)) !== 'INDX') continue;
      return readIndex(db.records, cand);
    }
    return null;
  };
  // Flow 0 is the XHTML text; other flows hold CSS/SVG.
  let flow0 = raw;
  const fdstRec = [rel(h.fdstIndex), h.fdstIndex].map((i) => (i !== NONE ? db.records[i] : undefined)).find((r) => r && latin1(r.subarray(0, 4)) === 'FDST');
  if (fdstRec) {
    const dv = new DataView(fdstRec.buffer, fdstRec.byteOffset, fdstRec.byteLength);
    const off = dv.getUint32(4);
    const count = dv.getUint32(8);
    if (count >= 1 && off + 8 <= fdstRec.length) {
      const s = dv.getUint32(off);
      const e = dv.getUint32(off + 4);
      if (s <= e && e <= raw.length) flow0 = raw.subarray(s, e);
    }
  }
  // Rebuild files from skeletons and fragments.
  const parts: { html: Uint8Array; fragStart: number; fragEnd: number }[] = [];
  const fragPart: number[] = [];
  /** Byte offset of each fragment inside its rebuilt file. */
  const fragOffset: number[] = [];
  let usedFallback = false;
  try {
    const skel = indexAt(h.skeletonIndex);
    const frag = indexAt(h.fragmentIndex);
    if (!skel || !frag) throw new MobiFormatError('skeleton/fragment index missing');
    let fp = 0;
    for (const s of skel.entries) {
      const fragCount = s.tags.get(1)?.[0] ?? 0;
      const [skelPos, skelLen] = s.tags.get(6) ?? [0, 0];
      if (skelPos + skelLen > flow0.length) throw new MobiFormatError('skeleton outside text');
      let skeleton = flow0.subarray(skelPos, skelPos + skelLen);
      let baseptr = skelPos + skelLen;
      const first = fp;
      for (let j = 0; j < fragCount; j++, fp++) {
        const f = frag.entries[fp];
        if (!f) throw new MobiFormatError('fragment index too short');
        const insertPos = Number(f.ident) - skelPos;
        const len = f.tags.get(6)?.[1] ?? 0;
        const slice = flow0.subarray(baseptr, baseptr + len);
        if (insertPos < 0 || insertPos > skeleton.length) throw new MobiFormatError('fragment insert position outside its skeleton');
        skeleton = concatBytes([skeleton.subarray(0, insertPos), slice, skeleton.subarray(insertPos)]);
        baseptr += len;
        fragPart[fp] = parts.length;
        fragOffset[fp] = insertPos;
      }
      parts.push({ html: skeleton, fragStart: first, fragEnd: fp });
    }
  } catch (e) {
    usedFallback = true;
    warnings.push(`KF8 file structure could not be rebuilt exactly (${(e as Error).message}); the text was read in stored order.`);
    parts.length = 0;
    const text = decodeUtf8(flow0);
    for (const chunk of text.split(/(?<=<\/html>)/i)) if (chunk.trim()) parts.push({ html: new TextEncoder().encode(chunk), fragStart: 0, fragEnd: 0 });
  }
  // NCX: titles for parts.
  const partTitle = new Map<number, string>();
  try {
    const ncx = indexAt(h.ncxIndex);
    if (ncx) {
      for (const e of ncx.entries) {
        const depth = e.tags.get(4)?.[0] ?? 0;
        const label = ncx.cncx(e.tags.get(3)?.[0] ?? -1);
        const posFid = e.tags.get(6)?.[0];
        if (posFid === undefined || !label) continue;
        const part = fragPart[posFid];
        if (part !== undefined && (!partTitle.has(part) || depth === 0)) if (!partTitle.has(part)) partTitle.set(part, label);
      }
    }
  } catch (e) {
    warnings.push(`The table of contents index could not be read: ${(e as Error).message}`);
  }
  const firstImage = h.firstImage !== NONE ? (rel(h.firstImage) !== NONE && imageInfo(db.records[rel(h.firstImage)] ?? new Uint8Array()) ? rel(h.firstImage) : h.firstImage) : NONE;
  const res = resourceTable(db, firstImage, warnings);
  const meta = baseMeta(h6 && h.exth.size === 0 ? h6 : h, db, opts);
  const chapters: Chapter[] = [];
  // kindle:pos:fid:F:off:O → the element at that byte position (its id), else the file start.
  const posTarget = (fid: number, off: number): { part: number; id: string | null } | null => {
    const part = fragPart[fid];
    if (part === undefined) return null;
    const at = (fragOffset[fid] ?? 0) + off;
    const bytes = parts[part].html;
    if (bytes[at] === 0x3c) {
      const end = bytes.indexOf(0x3e, at);
      const tag = decodeUtf8(bytes.subarray(at, end < 0 ? at : end));
      const m = /\sid\s*=\s*["']([^"']+)["']/.exec(tag);
      if (m) return { part, id: m[1] };
    }
    return { part, id: null };
  };
  parts.forEach((p, i) => {
    const html = decodeUtf8(p.html).replace(/kindle:pos:fid:([0-9A-Va-v]{4}):off:([0-9A-Va-v]{10})/g, (all, f, o) => {
      const t = posTarget(base32(f), base32(o));
      if (!t) return all;
      return t.part === i && t.id ? `#${t.id}` : `lpkf8:${t.part}${t.id ? '#' + t.id : ''}`;
    });
    const lite = parseHtmlLite(html);
    const body = find(lite, (e) => e.name === 'body') ?? lite;
    const key = `kf8-p${i}`;
    const r = liteToBlocks(body as LiteElement, {
      resolveResource: (src) => {
        const m = /kindle:embed:([0-9A-Va-v]{4})/.exec(src);
        return m ? res.byIndex(base32(m[1])) : null;
      },
      resolveLink: (href) => {
        if (href.startsWith('#')) return `#${key}-${href.slice(1)}`;
        const m = /^lpkf8:(\d+)(?:#(.+))?$/.exec(href);
        if (m) return m[2] ? `#kf8-p${m[1]}-${m[2]}` : `#kf8-p${m[1]}`;
        return /^(https?|mailto):/i.test(href) ? href : null;
      },
      mapId: (id) => `${key}-${id}`,
      warn: (w) => warnings.push(w),
    });
    if (!r.blocks.length && !r.notes.length) {
      // Image-only pages (covers) built from SVG.
      const img = find(body as LiteElement, (e) => e.name === 'image' || e.name === 'img');
      const src = img?.attrs['xlink:href'] ?? img?.attrs.href ?? img?.attrs.src ?? '';
      const m = /kindle:embed:([0-9A-Va-v]{4})/.exec(src);
      const id = m ? res.byIndex(base32(m[1])) : null;
      if (id) r.blocks.push({ t: 'figure', src: id, alt: '' });
    }
    if (!r.blocks.length && !r.notes.length) return;
    const headTitle = (() => {
      const t = find(lite, (e) => e.name === 'title');
      return t ? liteText(t).trim() : '';
    })();
    chapters.push({ id: key, title: partTitle.get(i) ?? titleOf(r.blocks) ?? (headTitle || `${chapters.length + 1}`), blocks: r.blocks, notes: r.notes });
  });
  if (!chapters.length) chapters.push({ id: uid('ch'), title: meta.title, blocks: [{ t: 'p', c: [{ t: 'text', v: '' }] }], notes: [] });
  finishLanguage(meta, opts, chapters);
  const book: BookDoc = { meta, chapters, resources: res.resources, warnings };
  const coverOff = exthNumber(h, 201) ?? (h6 ? exthNumber(h6, 201) : undefined);
  if (coverOff !== undefined && coverOff !== NONE && firstImage !== NONE) book.cover = res.byRecord(firstImage + coverOff) ?? undefined;
  return { book, report: { source: 'kf8', compression: compressionName(h.compression), chapterSource: usedFallback ? 'headings' : partTitle.size ? 'ncx' : 'parts' } };
}
