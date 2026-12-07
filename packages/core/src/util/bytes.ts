/**
 * Byte and text helpers that behave identically in browsers and Node.
 */

const utf8Encoder = new TextEncoder();

export function encodeUtf8(text: string): Uint8Array {
  return utf8Encoder.encode(text);
}

/** Decode UTF-8, stripping a BOM. Invalid sequences become U+FFFD. */
export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false, ignoreBOM: false }).decode(bytes);
}

/** True when the bytes are valid UTF-8. */
export function isValidUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export type DetectedEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1254' | 'windows-1252' | 'iso-8859-9';

export interface DecodedText {
  text: string;
  encoding: DetectedEncoding | string;
  hadBom: boolean;
  /** Whether the encoding was guessed rather than declared by a BOM or valid UTF-8. */
  guessed: boolean;
}

/**
 * Decode bytes of unknown encoding. Order: BOM → valid UTF-8 → declared
 * charset (XML/HTML) → single-byte heuristics (Turkish code pages first,
 * because LibrePub prioritises Turkish material, then Western).
 */
export function decodeText(bytes: Uint8Array, declared?: string | null): DecodedText {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: decodeUtf8(bytes.subarray(3)), encoding: 'utf-8', hadBom: true, guessed: false };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le', hadBom: true, guessed: false };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be', hadBom: true, guessed: false };
  }
  // UTF-16 without BOM: many NULs at alternating positions.
  const utf16 = sniffUtf16(bytes);
  if (utf16) return { text: new TextDecoder(utf16).decode(bytes), encoding: utf16, hadBom: false, guessed: true };

  if (isValidUtf8(bytes)) return { text: decodeUtf8(bytes), encoding: 'utf-8', hadBom: false, guessed: false };

  const label = declared ?? sniffDeclaredCharset(bytes);
  if (label) {
    try {
      const dec = new TextDecoder(label);
      return { text: dec.decode(bytes), encoding: dec.encoding, hadBom: false, guessed: false };
    } catch {
      /* unknown label: fall through to heuristics */
    }
  }
  const guess = guessSingleByte(bytes);
  return { text: new TextDecoder(guess).decode(bytes), encoding: guess, hadBom: false, guessed: true };
}

function sniffUtf16(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const n = Math.min(bytes.length, 4096) & ~1;
  if (n < 8) return null;
  let evenNul = 0;
  let oddNul = 0;
  for (let i = 0; i < n; i += 2) {
    if (bytes[i] === 0) evenNul++;
    if (bytes[i + 1] === 0) oddNul++;
  }
  const pairs = n / 2;
  if (oddNul / pairs > 0.3 && evenNul / pairs < 0.05) return 'utf-16le';
  if (evenNul / pairs > 0.3 && oddNul / pairs < 0.05) return 'utf-16be';
  return null;
}

/** Look for `encoding="…"` (XML) or `charset=…` (HTML) in the first bytes. */
export function sniffDeclaredCharset(bytes: Uint8Array): string | null {
  const head = latin1(bytes.subarray(0, 2048));
  const xml = /<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9._:-]+)["']/i.exec(head);
  if (xml) return xml[1].toLowerCase();
  const meta = /<meta[^>]*charset\s*=\s*["']?([A-Za-z0-9._:-]+)/i.exec(head);
  if (meta) return meta[1].toLowerCase();
  return null;
}

/**
 * Pick between windows-1254 (Turkish) and windows-1252 (Western) by counting
 * bytes that decode to Turkish letters in 1254 (ğ ı ş İ Ş Ğ live at
 * 0xF0/0xFD/0xFE/0xDD/0xDE/0xD0) vs. what they would be in 1252 (ð ý þ Ý Þ Ð),
 * which are rare in Western European prose.
 */
function guessSingleByte(bytes: Uint8Array): DetectedEncoding {
  let turkishOnly = 0;
  let high = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0x80) high++;
    if (b === 0xf0 || b === 0xfd || b === 0xfe || b === 0xdd || b === 0xde || b === 0xd0) turkishOnly++;
  }
  if (high === 0) return 'windows-1252';
  return turkishOnly / high > 0.08 ? 'windows-1254' : 'windows-1252';
}

export function latin1(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
  }
  return s;
}

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function startsWith(bytes: Uint8Array, sig: number[] | string, offset = 0): boolean {
  const arr = typeof sig === 'string' ? Array.from(sig, (c) => c.charCodeAt(0)) : sig;
  if (bytes.length < offset + arr.length) return false;
  for (let i = 0; i < arr.length; i++) if (bytes[offset + i] !== arr[i]) return false;
  return true;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function toHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

/** Fast non-cryptographic 64-bit-ish hash (two FNV-1a lanes) for duplicate detection. */
export function fingerprint(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193);
    h2 = Math.imul(h2 ^ bytes[i], 0x5bd1e995);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0') + bytes.length.toString(16);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
