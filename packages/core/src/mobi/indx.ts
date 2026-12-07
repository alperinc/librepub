/**
 * Mobipocket INDX (index) records: reading and writing. Used for the NCX
 * (table of contents) and, in KF8, the skeleton, fragment and guide tables.
 *
 * Layout (from the published format notes):
 *   primary INDX record: header, TAGX table, then count of data records;
 *   data INDX records: header, entries, IDXT offset table;
 *   entry: ident length byte, ident, control byte(s), tag values (VWIs);
 *   CNCX records: string pool (VWI length + UTF-8).
 */
import { readVwi, writeVwi, MobiFormatError } from './compression.js';
import { decodeUtf8, encodeUtf8, latin1 } from '../util/bytes.js';

export interface TagDef {
  tag: number;
  valuesPerEntry: number;
  mask: number;
  endFlag: number;
}

export interface IndexEntry {
  ident: string;
  tags: Map<number, number[]>;
}

export interface IndexTable {
  entries: IndexEntry[];
  /** CNCX string lookup by offset. */
  cncx: (offset: number) => string;
}

function u32(d: Uint8Array, p: number): number {
  return ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
}
function u16(d: Uint8Array, p: number): number {
  return (d[p] << 8) | d[p + 1];
}

function bitCount(n: number): number {
  let c = 0;
  while (n) {
    c += n & 1;
    n >>= 1;
  }
  return c;
}

function parseTagx(rec: Uint8Array, start: number): { tags: TagDef[]; controlBytes: number } {
  if (latin1(rec.subarray(start, start + 4)) !== 'TAGX') throw new MobiFormatError('INDX without TAGX');
  const len = u32(rec, start + 4);
  const controlBytes = u32(rec, start + 8);
  const tags: TagDef[] = [];
  for (let p = start + 12; p + 4 <= start + len; p += 4) tags.push({ tag: rec[p], valuesPerEntry: rec[p + 1], mask: rec[p + 2], endFlag: rec[p + 3] });
  return { tags, controlBytes };
}

function parseEntry(rec: Uint8Array, start: number, end: number, tagx: { tags: TagDef[]; controlBytes: number }): IndexEntry {
  const identLen = rec[start];
  const ident = latin1(rec.subarray(start + 1, start + 1 + identLen));
  let p = start + 1 + identLen;
  const control = rec.subarray(p, p + tagx.controlBytes);
  p += tagx.controlBytes;
  const heads: { tag: number; count: number | null; bytes: number | null; per: number }[] = [];
  let ci = 0;
  for (const t of tagx.tags) {
    if (t.endFlag === 1) {
      ci++;
      continue;
    }
    let value = (control[ci] ?? 0) & t.mask;
    if (value === 0) continue;
    if (value === t.mask) {
      if (bitCount(t.mask) > 1) {
        const [v, l] = readVwi(rec, p);
        p += l;
        heads.push({ tag: t.tag, count: null, bytes: v, per: t.valuesPerEntry });
      } else heads.push({ tag: t.tag, count: 1, bytes: null, per: t.valuesPerEntry });
    } else {
      let mask = t.mask;
      while ((mask & 1) === 0) {
        mask >>= 1;
        value >>= 1;
      }
      heads.push({ tag: t.tag, count: value, bytes: null, per: t.valuesPerEntry });
    }
  }
  const tags = new Map<number, number[]>();
  for (const h of heads) {
    const values: number[] = [];
    if (h.count !== null) {
      for (let k = 0; k < h.count * h.per && p < end; k++) {
        const [v, l] = readVwi(rec, p);
        values.push(v);
        p += l;
      }
    } else {
      let consumed = 0;
      while (consumed < (h.bytes ?? 0) && p < end) {
        const [v, l] = readVwi(rec, p);
        values.push(v);
        p += l;
        consumed += l;
      }
    }
    tags.set(h.tag, values);
  }
  return { ident, tags };
}

/** Read the index starting at record `first` of `records`. */
export function readIndex(records: Uint8Array[], first: number): IndexTable {
  const primary = records[first];
  if (!primary || latin1(primary.subarray(0, 4)) !== 'INDX') throw new MobiFormatError('Not an INDX record');
  const headerLen = u32(primary, 4);
  const count = u32(primary, 24);
  const cncxCount = u32(primary, 52);
  const tagx = parseTagx(primary, headerLen);
  const entries: IndexEntry[] = [];
  for (let r = first + 1; r <= first + count; r++) {
    const rec = records[r];
    if (!rec || latin1(rec.subarray(0, 4)) !== 'INDX') throw new MobiFormatError('Missing INDX data record');
    const idxt = u32(rec, 20);
    const n = u32(rec, 24);
    if (latin1(rec.subarray(idxt, idxt + 4)) !== 'IDXT') throw new MobiFormatError('INDX data record without IDXT');
    const offsets: number[] = [];
    for (let k = 0; k < n; k++) offsets.push(u16(rec, idxt + 4 + k * 2));
    for (let k = 0; k < n; k++) entries.push(parseEntry(rec, offsets[k], k + 1 < n ? offsets[k + 1] : idxt, tagx));
  }
  const pools = records.slice(first + count + 1, first + count + 1 + cncxCount);
  const cncx = (offset: number) => {
    const rec = pools[Math.floor(offset / 0x10000)];
    if (!rec) return '';
    const p = offset & 0xffff;
    const [len, l] = readVwi(rec, p);
    return decodeUtf8(rec.subarray(p + l, p + l + len));
  };
  return { entries, cncx };
}

export interface IndexEntryInput {
  ident: string;
  /** Values per tag, in TAGX order. */
  tags: [tag: number, values: number[]][];
}

/**
 * Build INDX records for `entries` with the given tag definitions (single
 * control byte, each tag one value group). Returns [primary, data…, cncx…].
 */
export function writeIndex(tagDefs: { tag: number; valuesPerEntry: number; mask: number }[], entries: IndexEntryInput[], cncxStrings: Uint8Array[] = []): Uint8Array[] {
  const tagx: number[] = [...encodeAscii('TAGX'), ...be32(12 + (tagDefs.length + 1) * 4), ...be32(1)];
  for (const t of tagDefs) tagx.push(t.tag, t.valuesPerEntry, t.mask, 0);
  tagx.push(0, 0, 0, 1);
  // Entries.
  const encoded: Uint8Array[] = entries.map((e) => {
    const ident = encodeAscii(e.ident);
    let control = 0;
    const values: number[] = [];
    for (const def of tagDefs) {
      const v = e.tags.find(([t]) => t === def.tag)?.[1];
      if (!v || !v.length) continue;
      const groups = v.length / def.valuesPerEntry;
      if (!Number.isInteger(groups) || groups < 1) throw new Error(`Tag ${def.tag}: wrong value count`);
      if (bitCount(def.mask) === 1) {
        if (groups !== 1) throw new Error(`Tag ${def.tag}: one group allowed`);
        control |= def.mask;
      } else {
        let shift = 0;
        while (((def.mask >> shift) & 1) === 0) shift++;
        if (groups >= def.mask >> shift) throw new Error(`Tag ${def.tag}: too many groups`);
        control |= groups << shift;
      }
      for (const x of v) values.push(...writeVwi(x));
    }
    return Uint8Array.from([ident.length, ...ident, control, ...values]);
  });
  // Pack entries into data records (max ~ 0x10000 bytes each, stay well below).
  const dataRecords: Uint8Array[] = [];
  const lastIdents: string[] = [];
  let batch: Uint8Array[] = [];
  let batchSize = 0;
  const flush = (last: string) => {
    if (!batch.length) return;
    const headerLen = 192;
    let body = headerLen;
    const offsets: number[] = [];
    for (const e of batch) {
      offsets.push(body);
      body += e.length;
    }
    const idxtPos = body;
    const idxtLen = 4 + offsets.length * 2;
    const total = align4(idxtPos + idxtLen);
    const rec = new Uint8Array(total);
    rec.set(encodeAscii('INDX'), 0);
    setU32(rec, 4, headerLen);
    setU32(rec, 8, 0);
    setU32(rec, 12, 1); // type: data record
    setU32(rec, 20, idxtPos);
    setU32(rec, 24, batch.length);
    setU32(rec, 28, 0xffffffff);
    setU32(rec, 32, 0xffffffff);
    let p = headerLen;
    for (const e of batch) {
      rec.set(e, p);
      p += e.length;
    }
    rec.set(encodeAscii('IDXT'), idxtPos);
    offsets.forEach((o, k) => setU16(rec, idxtPos + 4 + k * 2, o));
    dataRecords.push(rec);
    lastIdents.push(last);
    batch = [];
    batchSize = 0;
  };
  entries.forEach((e, k) => {
    if (batchSize + encoded[k].length > 0xf000) flush(entries[k - 1].ident);
    batch.push(encoded[k]);
    batchSize += encoded[k].length + 2;
  });
  flush(entries[entries.length - 1]?.ident ?? '');
  // Primary record: header + TAGX + per-data-record last-ident list (IDXT).
  const headerLen = 192;
  const geo: number[] = [];
  const geoOffsets: number[] = [];
  let pos = headerLen + tagx.length;
  for (let k = 0; k < dataRecords.length; k++) {
    const ident = encodeAscii(lastIdents[k]);
    geoOffsets.push(pos + geo.length);
    geo.push(ident.length, ...ident, ...be16(countIn(dataRecords[k])));
  }
  const idxtPos = align4(pos + geo.length);
  const total = align4(idxtPos + 4 + geoOffsets.length * 2);
  const primary = new Uint8Array(total);
  primary.set(encodeAscii('INDX'), 0);
  setU32(primary, 4, headerLen);
  setU32(primary, 8, 0);
  setU32(primary, 12, 0);
  setU32(primary, 16, 2);
  setU32(primary, 20, idxtPos);
  setU32(primary, 24, dataRecords.length);
  setU32(primary, 28, 65001);
  setU32(primary, 32, 0xffffffff);
  setU32(primary, 36, entries.length);
  setU32(primary, 52, cncxStrings.length ? 1 : 0);
  primary.set(tagx, headerLen);
  primary.set(geo, headerLen + tagx.length);
  primary.set(encodeAscii('IDXT'), idxtPos);
  geoOffsets.forEach((o, k) => setU16(primary, idxtPos + 4 + k * 2, o));
  const out = [primary, ...dataRecords];
  if (cncxStrings.length) out.push(buildCncx(cncxStrings).record);
  return out;
}

function countIn(rec: Uint8Array): number {
  return u32(rec, 24);
}

/** Pack strings into one CNCX record; returns offsets. (Writers keep the pool under 64 KiB.) */
export function buildCncx(strings: Uint8Array[]): { record: Uint8Array; offsets: number[] } {
  const bytes: number[] = [];
  const offsets: number[] = [];
  for (const s of strings) {
    offsets.push(bytes.length);
    bytes.push(...writeVwi(s.length), ...s);
  }
  while (bytes.length % 4) bytes.push(0);
  if (bytes.length > 0xffff) throw new Error('CNCX pool too large');
  return { record: Uint8Array.from(bytes), offsets };
}

export function cncxOffsets(strings: string[]): { encoded: Uint8Array[]; offsets: number[] } {
  const encoded = strings.map((s) => encodeUtf8(s));
  return { encoded, offsets: buildCncx(encoded).offsets };
}

function encodeAscii(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}
function be32(v: number): number[] {
  return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
}
function be16(v: number): number[] {
  return [(v >>> 8) & 255, v & 255];
}
function setU32(b: Uint8Array, p: number, v: number): void {
  b.set(be32(v), p);
}
function setU16(b: Uint8Array, p: number, v: number): void {
  b.set(be16(v), p);
}
function align4(n: number): number {
  return (n + 3) & ~3;
}
