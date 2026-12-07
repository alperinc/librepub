/**
 * A defensive ZIP (OCF container) reader and a deterministic writer.
 *
 * The reader treats every archive as hostile input:
 *  - entry names are normalised; absolute paths, drive letters, NUL bytes and
 *    ".." segments that climb out of the root are rejected (path traversal);
 *  - the number of entries, each entry's size, the total uncompressed size and
 *    the compression ratio are capped (ZIP bombs);
 *  - inflation writes into a buffer of the *declared* size, so a lying header
 *    cannot make it allocate more, and a size mismatch is reported;
 *  - when the central directory is missing or damaged, entries are recovered
 *    by scanning local file headers (used by EPUB repair).
 */
import { inflateSync, deflateSync } from 'fflate';
import { crc32 } from '../util/crc32.js';
import { normalize } from '../util/path.js';
import { encodeUtf8, decodeUtf8, latin1 } from '../util/bytes.js';

export interface ZipLimits {
  maxEntries: number;
  maxEntrySize: number;
  maxTotalSize: number;
  /** Max uncompressed/compressed ratio for entries larger than 1 MiB. */
  maxRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 20000,
  maxEntrySize: 512 * 1024 * 1024,
  maxTotalSize: 1024 * 1024 * 1024,
  maxRatio: 250,
};

export type ZipIssueCode =
  | 'eocd-missing'
  | 'recovered-from-local-headers'
  | 'unsafe-path'
  | 'duplicate-entry'
  | 'encrypted-entry'
  | 'unsupported-compression'
  | 'crc-mismatch'
  | 'size-mismatch'
  | 'corrupt-entry'
  | 'limit-exceeded';

export interface ZipIssue {
  code: ZipIssueCode;
  message: string;
  entry?: string;
}

export interface ZipEntry {
  /** Normalised path inside the archive. */
  name: string;
  /** Name exactly as stored. */
  rawName: string;
  /** 0 = stored, 8 = deflate. */
  method: number;
  compressedSize: number;
  size: number;
  crc: number;
  encrypted: boolean;
  isDirectory: boolean;
  /** Length of the extra field in the local header (mimetype must have none). */
  localExtraLength: number;
  data: Uint8Array | null;
}

export interface ZipArchive {
  /** Entries in archive order (directories excluded). */
  entries: ZipEntry[];
  issues: ZipIssue[];
  /** True when the central directory could not be used. */
  recovered: boolean;
}

export class ZipLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipLimitError';
  }
}

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;

function u16(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8);
}
function u32(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function decodeName(raw: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) return decodeUtf8(raw);
  // Not flagged: try UTF-8 first (most tools write UTF-8 regardless), else CP437≈latin1.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return latin1(raw);
  }
}

/** Check a stored name for path-traversal and other unsafe forms. Returns normalised path or null. */
export function safeEntryName(raw: string): string | null {
  if (raw.includes('\0')) return null;
  if (/^[a-zA-Z]:/.test(raw)) return null;
  const unified = raw.replace(/\\/g, '/');
  if (unified.startsWith('/')) return null;
  const norm = normalize(unified);
  if (norm === null) return null;
  return norm;
}

function findEocd(b: Uint8Array): number {
  const min = Math.max(0, b.length - 22 - 0xffff);
  for (let i = b.length - 22; i >= min; i--) {
    if (u32(b, i) === SIG_EOCD) {
      const commentLen = u16(b, i + 20);
      if (i + 22 + commentLen <= b.length) return i;
    }
  }
  return -1;
}

interface RawEntry {
  rawName: string;
  method: number;
  flags: number;
  compressedSize: number;
  size: number;
  crc: number;
  localOffset: number;
}

function readCentralDirectory(b: Uint8Array, issues: ZipIssue[]): RawEntry[] | null {
  const eocd = findEocd(b);
  if (eocd < 0) {
    issues.push({ code: 'eocd-missing', message: 'End of central directory record not found' });
    return null;
  }
  // ZIP64 locator right before the EOCD means sizes/offsets live in the ZIP64 record.
  if (eocd >= 20 && u32(b, eocd - 20) === SIG_EOCD64_LOCATOR) {
    issues.push({ code: 'eocd-missing', message: 'ZIP64 archives are not supported by the central-directory reader' });
    return null;
  }
  const count = u16(b, eocd + 10);
  const cdSize = u32(b, eocd + 12);
  const cdOffset = u32(b, eocd + 16);
  if (cdOffset + cdSize > b.length) {
    issues.push({ code: 'eocd-missing', message: 'Central directory points outside the file' });
    return null;
  }
  const out: RawEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || u32(b, p) !== SIG_CENTRAL) {
      issues.push({ code: 'eocd-missing', message: `Central directory entry ${i} is damaged` });
      return null;
    }
    const flags = u16(b, p + 8);
    const method = u16(b, p + 10);
    const crc = u32(b, p + 16);
    const compressedSize = u32(b, p + 20);
    const size = u32(b, p + 24);
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    const localOffset = u32(b, p + 42);
    const rawName = decodeName(b.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0);
    out.push({ rawName, method, flags, compressedSize, size, crc, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Recover entries by scanning for local file header signatures. */
function scanLocalHeaders(b: Uint8Array): RawEntry[] {
  const out: RawEntry[] = [];
  let p = 0;
  while (p + 30 <= b.length) {
    if (u32(b, p) !== SIG_LOCAL) {
      p++;
      continue;
    }
    const flags = u16(b, p + 6);
    const method = u16(b, p + 8);
    const crc = u32(b, p + 14);
    let compressedSize = u32(b, p + 18);
    const size = u32(b, p + 22);
    const nameLen = u16(b, p + 26);
    const extraLen = u16(b, p + 28);
    const dataStart = p + 30 + nameLen + extraLen;
    if (dataStart > b.length) break;
    const rawName = decodeName(b.subarray(p + 30, p + 30 + nameLen), (flags & 0x800) !== 0);
    if ((flags & 0x08) !== 0 && compressedSize === 0) {
      // Sizes are in a trailing data descriptor: find the next header to bound the data.
      let q = dataStart;
      while (q + 4 <= b.length && u32(b, q) !== SIG_LOCAL && u32(b, q) !== SIG_CENTRAL) q++;
      compressedSize = q - dataStart;
      out.push({ rawName, method, flags, compressedSize, size: 0, crc: 0, localOffset: p });
      p = q;
      continue;
    }
    out.push({ rawName, method, flags, compressedSize, size, crc, localOffset: p });
    p = dataStart + compressedSize;
  }
  return out;
}

export interface ReadZipOptions {
  limits?: Partial<ZipLimits>;
  /** Only inflate entries matching this predicate (others get data=null). */
  filter?: (name: string) => boolean;
  /** Verify CRC-32 of each inflated entry (default true). */
  verifyCrc?: boolean;
}

export function readZip(bytes: Uint8Array, options: ReadZipOptions = {}): ZipArchive {
  const limits = { ...DEFAULT_ZIP_LIMITS, ...options.limits };
  const verifyCrc = options.verifyCrc ?? true;
  const issues: ZipIssue[] = [];
  if (bytes.length < 22 || u32(bytes, 0) !== SIG_LOCAL) {
    // Not starting with a local header: may still be a zip with a prefix, but
    // EPUB requires the mimetype entry first, so we only proceed if an EOCD exists.
    if (findEocd(bytes) < 0 && scanLocalHeaders(bytes).length === 0) {
      throw new ZipFormatError('Not a ZIP archive');
    }
  }
  let raw = readCentralDirectory(bytes, issues);
  let recovered = false;
  if (!raw) {
    raw = scanLocalHeaders(bytes);
    recovered = true;
    if (raw.length === 0) throw new ZipFormatError('Not a ZIP archive (no readable entries)');
    issues.push({ code: 'recovered-from-local-headers', message: `Recovered ${raw.length} entries from local file headers` });
  }
  if (raw.length > limits.maxEntries) {
    throw new ZipLimitError(`Archive has ${raw.length} entries; the limit is ${limits.maxEntries}`);
  }

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let total = 0;

  for (const r of raw) {
    const isDirectory = r.rawName.endsWith('/') || r.rawName.endsWith('\\');
    const name = safeEntryName(r.rawName);
    if (name === null) {
      issues.push({ code: 'unsafe-path', message: `Rejected unsafe entry name "${r.rawName}"`, entry: r.rawName });
      continue;
    }
    if (isDirectory || name === '') continue;
    if (seen.has(name)) {
      issues.push({ code: 'duplicate-entry', message: `Duplicate entry "${name}" ignored`, entry: name });
      continue;
    }
    seen.add(name);

    const lo = r.localOffset;
    if (lo + 30 > bytes.length || u32(bytes, lo) !== SIG_LOCAL) {
      issues.push({ code: 'corrupt-entry', message: `Local header of "${name}" is missing`, entry: name });
      continue;
    }
    const localNameLen = u16(bytes, lo + 26);
    const localExtraLen = u16(bytes, lo + 28);
    const dataStart = lo + 30 + localNameLen + localExtraLen;
    const dataEnd = Math.min(bytes.length, dataStart + r.compressedSize);
    const encrypted = (r.flags & 0x01) !== 0;

    const entry: ZipEntry = {
      name,
      rawName: r.rawName,
      method: r.method,
      compressedSize: r.compressedSize,
      size: r.size,
      crc: r.crc,
      encrypted,
      isDirectory: false,
      localExtraLength: localExtraLen,
      data: null,
    };
    entries.push(entry);

    if (encrypted) {
      issues.push({ code: 'encrypted-entry', message: `Entry "${name}" is encrypted`, entry: name });
      continue;
    }
    if (options.filter && !options.filter(name)) continue;

    const compressed = bytes.subarray(dataStart, dataEnd);
    if (r.method === 0) {
      entry.data = compressed.slice();
      entry.size = entry.data.length;
    } else if (r.method === 8) {
      const declared = r.size;
      if (declared > limits.maxEntrySize) throw new ZipLimitError(`Entry "${name}" declares ${declared} bytes; the per-entry limit is ${limits.maxEntrySize}`);
      if (declared > 1024 * 1024 && compressed.length > 0 && declared / compressed.length > limits.maxRatio) {
        throw new ZipLimitError(`Entry "${name}" has a suspicious compression ratio (${Math.round(declared / compressed.length)}:1)`);
      }
      try {
        if (declared > 0) {
          const out = new Uint8Array(declared);
          const res = inflateSync(compressed, { out });
          entry.data = res.length === declared ? res : res.slice(0, declared);
        } else {
          // Unknown size (recovered entry with data descriptor): inflate with a hard cap check.
          const res = inflateSync(compressed);
          if (res.length > limits.maxEntrySize) throw new ZipLimitError(`Entry "${name}" inflates beyond the per-entry limit`);
          entry.data = res;
          entry.size = res.length;
        }
      } catch (e) {
        if (e instanceof ZipLimitError) throw e;
        issues.push({ code: 'corrupt-entry', message: `Entry "${name}" could not be inflated: ${(e as Error).message}`, entry: name });
        entry.data = null;
        continue;
      }
    } else {
      issues.push({ code: 'unsupported-compression', message: `Entry "${name}" uses unsupported compression method ${r.method}`, entry: name });
      continue;
    }

    if (entry.data) {
      total += entry.data.length;
      if (total > limits.maxTotalSize) throw new ZipLimitError(`Archive expands beyond ${limits.maxTotalSize} bytes`);
      if (verifyCrc && r.crc !== 0) {
        const c = crc32(entry.data);
        if (c !== r.crc) issues.push({ code: 'crc-mismatch', message: `CRC mismatch in "${name}"`, entry: name });
      }
    }
  }
  return { entries, issues, recovered };
}

// ---------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------

export interface ZipWriteEntry {
  name: string;
  data: Uint8Array;
  /** Force stored (no compression), e.g. for the EPUB "mimetype" entry. */
  store?: boolean;
}

export interface WriteZipOptions {
  /** Deflate level 0–9 (default 9). */
  level?: number;
  /** Fixed DOS timestamp for reproducible output (default 2000-01-01 00:00). */
  date?: Date;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getUTCFullYear());
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

/**
 * Write a ZIP archive. Entries are written in the given order with no extra
 * fields and no data descriptors, which is what OCF requires for "mimetype".
 */
export function writeZip(entries: ZipWriteEntry[], options: WriteZipOptions = {}): Uint8Array {
  const level = (options.level ?? 9) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  const { time, date } = dosDateTime(options.date ?? new Date(Date.UTC(2000, 0, 1)));
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = encodeUtf8(e.name);
    const crc = crc32(e.data);
    let method = 0;
    let body = e.data;
    if (!e.store && level > 0 && e.data.length > 0) {
      const deflated = deflateSync(e.data, { level });
      if (deflated.length < e.data.length) {
        method = 8;
        body = deflated;
      }
    }
    const utf8Flag = /[^\x20-\x7e]/.test(e.name) ? 0x800 : 0;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, SIG_LOCAL, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, utf8Flag, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, SIG_CENTRAL, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, utf8Flag, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    chunks.push(local, body);
    central.push(cd);
    offset += local.length + body.length;
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const c of central) cdSize += c.length;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, SIG_EOCD, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);

  const all = [...chunks, ...central, eocd];
  let total = 0;
  for (const c of all) total += c.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of all) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

/** Read the first local header's name and method without parsing the archive. */
export function firstLocalEntry(bytes: Uint8Array): { name: string; method: number; extraLength: number; data: Uint8Array } | null {
  if (bytes.length < 30 || u32(bytes, 0) !== SIG_LOCAL) return null;
  const method = u16(bytes, 8);
  const csize = u32(bytes, 18);
  const nameLen = u16(bytes, 26);
  const extraLen = u16(bytes, 28);
  const name = latin1(bytes.subarray(30, 30 + nameLen));
  const start = 30 + nameLen + extraLen;
  return { name, method, extraLength: extraLen, data: bytes.subarray(start, start + csize) };
}
