/**
 * Minimal PNG codec (ISO/IEC 15948): encode RGBA/gray buffers, decode
 * non-interlaced 8-bit images, and rewrite PNG files losslessly.
 */
import { zlibSync, unzlibSync } from 'fflate';
import { crc32 } from '../util/crc32.js';

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export interface PngChunk {
  type: string;
  data: Uint8Array;
}

export function readPngChunks(b: Uint8Array): PngChunk[] | null {
  for (let i = 0; i < 8; i++) if (b[i] !== SIG[i]) return null;
  const out: PngChunk[] = [];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 8;
  while (p + 12 <= b.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (p + 12 + len > b.length) return null;
    out.push({ type, data: b.subarray(p + 8, p + 8 + len) });
    p += 12 + len;
    if (type === 'IEND') break;
  }
  return out;
}

export function writePngChunks(chunks: PngChunk[]): Uint8Array {
  let total = 8;
  for (const c of chunks) total += 12 + c.data.length;
  const out = new Uint8Array(total);
  out.set(SIG, 0);
  const dv = new DataView(out.buffer);
  let p = 8;
  for (const c of chunks) {
    dv.setUint32(p, c.data.length);
    for (let i = 0; i < 4; i++) out[p + 4 + i] = c.type.charCodeAt(i);
    out.set(c.data, p + 8);
    const crcInput = out.subarray(p + 4, p + 8 + c.data.length);
    dv.setUint32(p + 8 + c.data.length, crc32(crcInput));
    p += 12 + c.data.length;
  }
  return out;
}

function chunk(type: string, data: Uint8Array): PngChunk {
  return { type, data };
}

/** Encode an image. `channels`: 1 = gray, 3 = RGB, 4 = RGBA. */
export function encodePng(pixels: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: 1 | 3 | 4 = 4, level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6): Uint8Array {
  const colorType = channels === 1 ? 0 : channels === 3 ? 2 : 6;
  const stride = width * channels;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    // Filter type 1 (Sub) compresses photos and text scans well and is cheap.
    raw[y * (stride + 1)] = 1;
    const src = y * stride;
    const dst = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[src + x - channels] : 0;
      raw[dst + x] = (pixels[src + x] - left) & 0xff;
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  return writePngChunks([chunk('IHDR', ihdr), chunk('IDAT', zlibSync(raw, { level })), chunk('IEND', new Uint8Array(0))]);
}

export interface DecodedPng {
  width: number;
  height: number;
  /** Always RGBA 8-bit. */
  data: Uint8ClampedArray;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Decode 8-bit, non-interlaced PNGs (gray, RGB, palette, gray+alpha, RGBA). Returns null otherwise. */
export function decodePng(b: Uint8Array): DecodedPng | null {
  const chunks = readPngChunks(b);
  if (!chunks) return null;
  const ihdr = chunks.find((c) => c.type === 'IHDR')?.data;
  if (!ihdr) return null;
  const dv = new DataView(ihdr.buffer, ihdr.byteOffset, 13);
  const width = dv.getUint32(0);
  const height = dv.getUint32(4);
  const depth = ihdr[8];
  const ct = ihdr[9];
  const interlace = ihdr[12];
  if (depth !== 8 || interlace !== 0 || width * height > 100_000_000) return null;
  const channels = ct === 0 ? 1 : ct === 2 ? 3 : ct === 3 ? 1 : ct === 4 ? 2 : ct === 6 ? 4 : 0;
  if (!channels) return null;
  const idat = chunks.filter((c) => c.type === 'IDAT');
  let len = 0;
  for (const c of idat) len += c.data.length;
  const z = new Uint8Array(len);
  let o = 0;
  for (const c of idat) {
    z.set(c.data, o);
    o += c.data.length;
  }
  const stride = width * channels;
  const raw = unzlibSync(z, { out: new Uint8Array((stride + 1) * height) });
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const s = y * (stride + 1) + 1;
    const d = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[d + x - channels] : 0;
      const up = y > 0 ? px[d - stride + x] : 0;
      const c = x >= channels && y > 0 ? px[d - stride + x - channels] : 0;
      const v = raw[s + x];
      px[d + x] = (f === 0 ? v : f === 1 ? v + a : f === 2 ? v + up : f === 3 ? v + ((a + up) >> 1) : paeth(a, up, c) + v) & 0xff;
    }
  }
  const out = new Uint8ClampedArray(width * height * 4);
  const plte = chunks.find((c) => c.type === 'PLTE')?.data;
  const trns = chunks.find((c) => c.type === 'tRNS')?.data;
  for (let i = 0; i < width * height; i++) {
    if (ct === 0) {
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = px[i];
      out[i * 4 + 3] = 255;
    } else if (ct === 2) {
      out[i * 4] = px[i * 3];
      out[i * 4 + 1] = px[i * 3 + 1];
      out[i * 4 + 2] = px[i * 3 + 2];
      out[i * 4 + 3] = 255;
    } else if (ct === 3) {
      const idx = px[i];
      out[i * 4] = plte?.[idx * 3] ?? 0;
      out[i * 4 + 1] = plte?.[idx * 3 + 1] ?? 0;
      out[i * 4 + 2] = plte?.[idx * 3 + 2] ?? 0;
      out[i * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
    } else if (ct === 4) {
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = px[i * 2];
      out[i * 4 + 3] = px[i * 2 + 1];
    } else {
      out.set(px.subarray(i * 4, i * 4 + 4), i * 4);
    }
  }
  return { width, height, data: out };
}

const ANCILLARY_DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'tIME', 'eXIf', 'dSIG', 'prVW', 'mkBF', 'mkTS', 'mkBS', 'npTc', 'npOl']);

/**
 * Losslessly shrink a PNG: drop text/time/EXIF chunks and recompress the
 * image data at maximum level. Pixels, palette, transparency and colour
 * information (gAMA, cHRM, sRGB, iCCP) are untouched. Returns the original
 * when the result is not smaller.
 */
export function optimizePng(b: Uint8Array): Uint8Array {
  const chunks = readPngChunks(b);
  if (!chunks) return b;
  if (chunks.some((c) => c.type === 'acTL')) return b; // animated PNG: leave alone
  const idat = chunks.filter((c) => c.type === 'IDAT');
  if (!idat.length) return b;
  let len = 0;
  for (const c of idat) len += c.data.length;
  const z = new Uint8Array(len);
  let o = 0;
  for (const c of idat) {
    z.set(c.data, o);
    o += c.data.length;
  }
  let raw: Uint8Array;
  try {
    raw = unzlibSync(z);
  } catch {
    return b;
  }
  const recompressed = zlibSync(raw, { level: 9, mem: 12 });
  const out: PngChunk[] = [];
  let idatWritten = false;
  for (const c of chunks) {
    if (ANCILLARY_DROP.has(c.type)) continue;
    if (c.type === 'IDAT') {
      if (!idatWritten) out.push(chunk('IDAT', recompressed.length < z.length ? recompressed : z));
      idatWritten = true;
      continue;
    }
    out.push(c);
  }
  const result = writePngChunks(out);
  return result.length < b.length ? result : b;
}
