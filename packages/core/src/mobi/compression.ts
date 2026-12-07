/**
 * Mobipocket text compression: PalmDOC (LZ77 variant) both ways, and
 * HUFF/CDIC decompression. Implemented from the published format
 * descriptions (MobileRead wiki).
 */

export class MobiFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MobiFormatError';
  }
}

/** PalmDOC decompression. `limit` caps output size (decompression bomb guard). */
export function palmdocDecompress(data: Uint8Array, limit = 1 << 20): Uint8Array {
  const out = new Uint8Array(Math.min(limit, Math.max(16, data.length * 8)));
  let o = 0;
  let buf = out;
  const push = (b: number) => {
    if (o >= buf.length) {
      if (buf.length >= limit) throw new MobiFormatError('PalmDOC record expands beyond the size limit');
      const n = new Uint8Array(Math.min(limit, buf.length * 2));
      n.set(buf);
      buf = n;
    }
    buf[o++] = b;
  };
  let i = 0;
  while (i < data.length) {
    const c = data[i++];
    if (c === 0 || (c >= 9 && c <= 0x7f)) push(c);
    else if (c >= 1 && c <= 8) {
      for (let k = 0; k < c && i < data.length; k++) push(data[i++]);
    } else if (c >= 0xc0) {
      push(0x20);
      push(c ^ 0x80);
    } else {
      if (i >= data.length) break;
      const m = ((c << 8) | data[i++]) & 0x3fff;
      const dist = m >> 3;
      const len = (m & 7) + 3;
      if (dist === 0 || dist > o) throw new MobiFormatError('Corrupt PalmDOC back-reference');
      for (let k = 0; k < len; k++) push(buf[o - dist]);
    }
  }
  return buf.subarray(0, o);
}

/** PalmDOC compression (greedy LZ77 with a 2047-byte window, matches 3–10 bytes). */
export function palmdocCompress(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  const n = data.length;
  // Hash chains on 3-byte prefixes for fast match search.
  const head = new Map<number, number[]>();
  const key = (p: number) => (data[p] << 16) | (data[p + 1] << 8) | data[p + 2];
  const remember = (p: number) => {
    if (p + 2 >= n) return;
    const k = key(p);
    let arr = head.get(k);
    if (!arr) head.set(k, (arr = []));
    arr.push(p);
    if (arr.length > 64) arr.shift();
  };
  let i = 0;
  while (i < n) {
    let bestLen = 0;
    let bestDist = 0;
    if (i + 3 <= n) {
      const cands = head.get(key(i));
      if (cands)
        for (let c = cands.length - 1; c >= 0; c--) {
          const p = cands[c];
          const dist = i - p;
          if (dist > 2047) break;
          let len = 0;
          while (len < 10 && i + len < n && data[p + len] === data[i + len]) len++;
          if (len > bestLen) {
            bestLen = len;
            bestDist = dist;
            if (len === 10) break;
          }
        }
    }
    if (bestLen >= 3) {
      const v = 0x8000 | (bestDist << 3) | (bestLen - 3);
      out.push(v >> 8, v & 0xff);
      for (let k = 0; k < bestLen; k++) remember(i + k);
      i += bestLen;
      continue;
    }
    const c = data[i];
    if (c === 0x20 && i + 1 < n && data[i + 1] >= 0x40 && data[i + 1] <= 0x7f) {
      out.push(data[i + 1] ^ 0x80);
      remember(i);
      remember(i + 1);
      i += 2;
      continue;
    }
    if (c === 0 || (c >= 9 && c <= 0x7f)) {
      out.push(c);
      remember(i);
      i++;
      continue;
    }
    // Literal run of up to 8 bytes that cannot be stored as themselves.
    let len = 1;
    while (len < 8 && i + len < n) {
      const d = data[i + len];
      if (d === 0 || (d >= 9 && d <= 0x7f)) break;
      len++;
    }
    out.push(len);
    for (let k = 0; k < len; k++) {
      out.push(data[i + k]);
      remember(i + k);
    }
    i += len;
  }
  return Uint8Array.from(out);
}

/** HUFF/CDIC decompressor built from the HUFF record and its CDIC records. */
export function huffcdicReader(huff: Uint8Array, cdics: Uint8Array[]): (data: Uint8Array) => Uint8Array {
  const dv = new DataView(huff.buffer, huff.byteOffset, huff.byteLength);
  if (huff.length < 24 || String.fromCharCode(...huff.subarray(0, 4)) !== 'HUFF') throw new MobiFormatError('Missing HUFF record');
  const off1 = dv.getUint32(8);
  const off2 = dv.getUint32(12);
  const dict1: [number, boolean, number][] = [];
  for (let i = 0; i < 256; i++) {
    const v = dv.getUint32(off1 + i * 4);
    const codelen = v & 0x1f;
    const term = (v & 0x80) !== 0;
    const maxcode = v >>> 8;
    if (codelen === 0) throw new MobiFormatError('Bad HUFF table');
    dict1.push([codelen, term, (maxcode + 1) * 2 ** (32 - codelen) - 1]);
  }
  const mincode: number[] = [0];
  const maxcode: number[] = [0];
  for (let len = 1; len <= 32; len++) {
    const lo = dv.getUint32(off2 + (len - 1) * 8);
    const hi = dv.getUint32(off2 + (len - 1) * 8 + 4);
    mincode.push(lo * 2 ** (32 - len));
    maxcode.push((hi + 1) * 2 ** (32 - len) - 1);
  }
  const dictionary: { data: Uint8Array; done: boolean }[] = [];
  for (const c of cdics) {
    const cv = new DataView(c.buffer, c.byteOffset, c.byteLength);
    if (String.fromCharCode(...c.subarray(0, 4)) !== 'CDIC') throw new MobiFormatError('Missing CDIC record');
    const hlen = cv.getUint32(4);
    const total = cv.getUint32(8);
    const bits = cv.getUint32(12);
    const n = Math.min(1 << bits, total - dictionary.length);
    for (let i = 0; i < n; i++) {
      const off = cv.getUint16(hlen + i * 2);
      const blen = cv.getUint16(hlen + off);
      const len = blen & 0x7fff;
      dictionary.push({ data: c.subarray(hlen + off + 2, hlen + off + 2 + len), done: (blen & 0x8000) !== 0 });
    }
  }
  let depth = 0;
  const unpack = (input: Uint8Array): Uint8Array => {
    if (++depth > 32) throw new MobiFormatError('HUFF/CDIC recursion too deep');
    const data = new Uint8Array(input.length + 8);
    data.set(input);
    let bitsLeft = input.length * 8;
    let pos = 0;
    const parts: Uint8Array[] = [];
    let total = 0;
    const read32 = (bit: number) => {
      const b = bit >> 3;
      const s = bit & 7;
      const hi = ((data[b] << 24) | (data[b + 1] << 16) | (data[b + 2] << 8) | data[b + 3]) >>> 0;
      return s ? ((hi << s) | (data[b + 4] >>> (8 - s))) >>> 0 : hi;
    };
    while (true) {
      const code = read32(pos);
      let [codelen, term, max] = dict1[code >>> 24];
      if (!term) {
        while (codelen < 32 && code < mincode[codelen]) codelen++;
        max = maxcode[codelen];
      }
      pos += codelen;
      bitsLeft -= codelen;
      if (bitsLeft < 0) break;
      const r = Math.floor((max - code) / 2 ** (32 - codelen));
      const entry = dictionary[r];
      if (!entry) throw new MobiFormatError('HUFF/CDIC code out of range');
      if (!entry.done) {
        entry.data = unpack(entry.data);
        entry.done = true;
      }
      parts.push(entry.data);
      total += entry.data.length;
      if (total > 1 << 22) throw new MobiFormatError('HUFF/CDIC record expands beyond the size limit');
    }
    depth--;
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  };
  return (d) => {
    depth = 0;
    return unpack(d);
  };
}

/** Size of the trailing entries of a text record, per the extra-data flags. */
export function trailingSize(data: Uint8Array, flags: number): number {
  let num = 0;
  const size = data.length;
  let f = flags >> 1;
  while (f) {
    if (f & 1) {
      // Backward variable-width integer that includes its own length.
      let bitpos = 0;
      let result = 0;
      let p = size - num;
      while (p > 0) {
        const v = data[p - 1];
        result |= (v & 0x7f) << bitpos;
        bitpos += 7;
        p--;
        if (v & 0x80 || bitpos >= 28) break;
      }
      num += result;
    }
    f >>= 1;
  }
  if (flags & 1 && size - num - 1 >= 0) num += (data[size - num - 1] & 3) + 1;
  return Math.min(num, size);
}

/** Forward variable-width integer (last byte has the high bit set). */
export function readVwi(data: Uint8Array, pos: number): [value: number, length: number] {
  let value = 0;
  let len = 0;
  while (pos + len < data.length) {
    const b = data[pos + len++];
    value = value * 128 + (b & 0x7f);
    if (b & 0x80) break;
  }
  return [value, len];
}

export function writeVwi(value: number): number[] {
  const bytes: number[] = [value & 0x7f];
  value = Math.floor(value / 128);
  while (value > 0) {
    bytes.unshift(value & 0x7f);
    value = Math.floor(value / 128);
  }
  bytes[bytes.length - 1] |= 0x80;
  return bytes;
}
