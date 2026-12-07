/**
 * Format detection from file signatures (magic bytes) and structure, never
 * from the extension alone. The extension only breaks ties between textual
 * formats (TXT vs Markdown) and is checked for mismatches.
 */
import { readZip } from '../zip/zip.js';
import { decodeText, isValidUtf8, latin1, startsWith } from '../util/bytes.js';
import { extname } from '../util/path.js';

export type BookFormat =
  | 'epub'
  | 'kepub'
  | 'pdf'
  | 'mobi'
  | 'azw3'
  | 'azw'
  | 'kfx'
  | 'docx'
  | 'html'
  | 'markdown'
  | 'txt'
  | 'fb2'
  | 'rtf'
  | 'djvu'
  | 'zip'
  | 'image'
  | 'unknown';

export interface DetectedFormat {
  format: BookFormat;
  /** Human-readable label. */
  label: string;
  mediaType: string;
  /** Can LibrePub open it? */
  supported: boolean;
  /** Signature found, or why the guess was made. */
  evidence: string;
  /** Declared extension disagrees with the content. */
  extensionMismatch?: string;
  /** Image subtype when format = image. */
  imageType?: string;
}

const LABELS: Record<BookFormat, [string, string, boolean]> = {
  epub: ['EPUB', 'application/epub+zip', true],
  kepub: ['Kobo EPUB (KEPUB)', 'application/kepub+zip', true],
  pdf: ['PDF', 'application/pdf', true],
  mobi: ['MOBI (Mobipocket)', 'application/x-mobipocket-ebook', true],
  azw3: ['AZW3 (Kindle KF8)', 'application/vnd.amazon.mobi8-ebook', true],
  azw: ['AZW (Kindle)', 'application/vnd.amazon.ebook', true],
  kfx: ['KFX (Kindle)', 'application/octet-stream', false],
  docx: ['Word (DOCX)', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', true],
  html: ['HTML', 'text/html', true],
  markdown: ['Markdown', 'text/markdown', true],
  txt: ['Plain text', 'text/plain', true],
  fb2: ['FictionBook (FB2)', 'application/x-fictionbook+xml', false],
  rtf: ['Rich Text (RTF)', 'application/rtf', false],
  djvu: ['DjVu', 'image/vnd.djvu', false],
  zip: ['ZIP archive', 'application/zip', false],
  image: ['Image', 'image/*', true],
  unknown: ['Unknown', 'application/octet-stream', false],
};

const EXT_FORMATS: Record<string, BookFormat[]> = {
  epub: ['epub', 'kepub'],
  kepub: ['kepub', 'epub'],
  pdf: ['pdf'],
  mobi: ['mobi', 'azw3', 'azw'],
  prc: ['mobi', 'azw3', 'azw'],
  azw: ['azw', 'mobi', 'azw3'],
  azw3: ['azw3', 'mobi'],
  kfx: ['kfx'],
  docx: ['docx'],
  html: ['html'],
  htm: ['html'],
  xhtml: ['html'],
  md: ['markdown', 'txt'],
  markdown: ['markdown', 'txt'],
  txt: ['txt', 'markdown'],
  text: ['txt', 'markdown'],
  fb2: ['fb2'],
  rtf: ['rtf'],
  djvu: ['djvu'],
  zip: ['zip'],
  png: ['image'],
  jpg: ['image'],
  jpeg: ['image'],
  tif: ['image'],
  tiff: ['image'],
  webp: ['image'],
};

function result(format: BookFormat, evidence: string, fileName?: string, extra: Partial<DetectedFormat> = {}): DetectedFormat {
  const [label, mediaType, supported] = LABELS[format];
  const out: DetectedFormat = { format, label, mediaType, supported, evidence, ...extra };
  if (fileName) {
    const lower = fileName.toLowerCase();
    const ext = lower.endsWith('.kepub.epub') ? 'kepub' : extname(lower).replace(/^\./, '');
    const expected = EXT_FORMATS[ext];
    if (ext && expected && !expected.includes(format)) out.extensionMismatch = `.${ext} file contains ${label}`;
  }
  return out;
}

function imageType(b: Uint8Array): string | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(b, 'GIF87a') || startsWith(b, 'GIF89a')) return 'gif';
  if (startsWith(b, 'RIFF') && startsWith(b, 'WEBP', 8)) return 'webp';
  if (startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || startsWith(b, [0x4d, 0x4d, 0x00, 0x2a])) return 'tiff';
  if (startsWith(b, 'BM') && b.length > 26) return 'bmp';
  return null;
}

function looksLikeMarkdown(text: string): boolean {
  const sample = text.slice(0, 20000);
  let score = 0;
  if (/^---\r?\n[\s\S]*?\r?\n---\r?\n/.test(sample)) score += 2;
  score += Math.min(3, (sample.match(/^#{1,6} \S/gm) ?? []).length);
  score += Math.min(2, (sample.match(/^\s*[-*+] \S/gm) ?? []).length > 2 ? 2 : 0);
  score += Math.min(2, (sample.match(/\[[^\]\n]+\]\([^)\s]+\)/g) ?? []).length);
  score += Math.min(2, (sample.match(/(\*\*|__)[^*_\n]+\1/g) ?? []).length);
  score += (sample.match(/^```/gm) ?? []).length >= 2 ? 2 : 0;
  score += /\[\^[^\]]+\]:/.test(sample) ? 2 : 0;
  return score >= 3;
}

/**
 * Identify a file. `fileName` is optional and only used for tie-breaks and
 * mismatch reporting.
 */
export function detectFormat(bytes: Uint8Array, fileName?: string): DetectedFormat {
  if (bytes.length === 0) return result('unknown', 'empty file', fileName);
  const head = latin1(bytes.subarray(0, Math.min(bytes.length, 1024)));

  if (head.includes('%PDF-')) return result('pdf', '%PDF- header', fileName);

  // PalmDB container: type/creator at offset 60.
  if (bytes.length > 78) {
    const typeCreator = latin1(bytes.subarray(60, 68));
    if (typeCreator === 'BOOKMOBI') {
      const kf8 = isKf8(bytes);
      return result(kf8 === 'kf8' ? 'azw3' : kf8 === 'joint' ? 'azw3' : 'mobi', `PalmDB BOOKMOBI${kf8 === 'joint' ? ' (MOBI + KF8)' : kf8 === 'kf8' ? ' (KF8)' : ''}`, fileName);
    }
    if (typeCreator === 'TEXtREAd') return result('mobi', 'PalmDB TEXtREAd (PalmDOC)', fileName);
  }
  if (startsWith(bytes, 'TPZ')) return result('azw', 'Topaz (TPZ) header', fileName, { supported: false });
  if (startsWith(bytes, 'CONT') || startsWith(bytes, [0xea, 0x44, 0x52, 0x4d, 0x49, 0x4f, 0x4e, 0xee])) return result('kfx', 'KFX container header', fileName);
  if (startsWith(bytes, 'AT&TFORM')) return result('djvu', 'AT&TFORM header', fileName);
  if (startsWith(bytes, '{\\rtf')) return result('rtf', '{\\rtf header', fileName);

  const img = imageType(bytes);
  if (img) return result('image', `${img.toUpperCase()} signature`, fileName, { imageType: img, mediaType: `image/${img}` });

  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) {
    try {
      const zip = readZip(bytes, {
        filter: (n) => n === 'mimetype' || n === '[Content_Types].xml' || n === 'word/document.xml' || n === 'META-INF/container.xml',
        verifyCrc: false,
      });
      const names = new Set(zip.entries.map((e) => e.name));
      const mime = zip.entries.find((e) => e.name === 'mimetype');
      const mimeText = mime?.data ? latin1(mime.data).trim() : '';
      if (mimeText === 'application/epub+zip' || names.has('META-INF/container.xml')) {
        const kepub = fileName?.toLowerCase().endsWith('.kepub.epub') || hasKoboSpans(bytes);
        return result(kepub ? 'kepub' : 'epub', mimeText ? `mimetype = ${mimeText}` : 'META-INF/container.xml present', fileName);
      }
      if (names.has('[Content_Types].xml') && names.has('word/document.xml')) return result('docx', 'OOXML word/document.xml', fileName);
      return result('zip', 'ZIP signature, no e-book structure', fileName);
    } catch {
      return result('zip', 'ZIP signature (unreadable directory)', fileName);
    }
  }

  // Textual formats.
  const sample = bytes.subarray(0, Math.min(bytes.length, 65536));
  let binary = 0;
  for (let i = 0; i < sample.length; i++) {
    const c = sample[i];
    if (c === 0 && !(sample[0] === 0xff || sample[0] === 0xfe || sample[1] === 0)) binary++;
    else if (c < 9 || (c > 13 && c < 32 && c !== 27)) binary++;
  }
  const isUtf16 = startsWith(bytes, [0xff, 0xfe]) || startsWith(bytes, [0xfe, 0xff]);
  if (!isUtf16 && binary > sample.length * 0.01) return result('unknown', 'binary content with no known signature', fileName);
  const text = decodeText(sample).text;
  const trimmed = text.replace(/^﻿/, '').trimStart().slice(0, 2000).toLowerCase();
  if (/^<\?xml[^>]*>\s*(<!--[\s\S]*?-->\s*)*<fictionbook/.test(trimmed) || trimmed.startsWith('<fictionbook')) return result('fb2', '<FictionBook> root', fileName);
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype html|<html[\s>])/.test(trimmed)) return result('html', 'HTML document element', fileName);
  const ext = fileName ? extname(fileName.toLowerCase()) : '';
  if (ext === '.html' || ext === '.htm' || ext === '.xhtml') {
    if (/<(p|div|body|h[1-6])[\s>]/.test(trimmed)) return result('html', 'HTML tags with .html extension', fileName);
  }
  if (ext === '.md' || ext === '.markdown') return result('markdown', 'text with Markdown extension', fileName);
  if (looksLikeMarkdown(text)) return result('markdown', 'Markdown syntax', fileName);
  return result('txt', isValidUtf8(sample) ? 'UTF-8 text' : 'text (legacy encoding)', fileName);
}

function hasKoboSpans(bytes: Uint8Array): boolean {
  try {
    const zip = readZip(bytes, { filter: (n) => /\.x?html?$/i.test(n), verifyCrc: false });
    for (const e of zip.entries.slice(0, 5)) if (e.data && latin1(e.data.subarray(0, 200000)).includes('class="koboSpan"')) return true;
  } catch {
    /* ignore */
  }
  return false;
}

/** 'kf8' = pure KF8, 'joint' = MOBI 6 + KF8, 'mobi' = MOBI 6 only. */
function isKf8(b: Uint8Array): 'kf8' | 'joint' | 'mobi' {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = dv.getUint16(76);
  if (n < 1 || 78 + n * 8 > b.length) return 'mobi';
  const rec0 = dv.getUint32(78);
  if (rec0 + 0x80 > b.length || latin1(b.subarray(rec0 + 16, rec0 + 20)) !== 'MOBI') return 'mobi';
  const version = dv.getUint32(rec0 + 16 + 0x14);
  if (version === 8) return 'kf8';
  const headerLen = dv.getUint32(rec0 + 16 + 4);
  const exthFlags = dv.getUint32(rec0 + 0x80);
  if (exthFlags & 0x40) {
    const exth = rec0 + 16 + headerLen;
    if (exth + 12 <= b.length && latin1(b.subarray(exth, exth + 4)) === 'EXTH') {
      const count = dv.getUint32(exth + 8);
      let p = exth + 12;
      for (let i = 0; i < count && p + 8 <= b.length; i++) {
        const type = dv.getUint32(p);
        const len = dv.getUint32(p + 4);
        if (len < 8) break;
        if (type === 121 && len >= 12 && dv.getUint32(p + 8) !== 0xffffffff) return 'joint';
        p += len;
      }
    }
  }
  return 'mobi';
}

export interface SuggestedAction {
  id: 'convert' | 'validate' | 'repair' | 'optimize' | 'edit' | 'metadata' | 'read' | 'ocr' | 'restore' | 'kepub' | 'modernize';
  /** Target format for conversions. */
  target?: string;
  /** Short reason shown in the UI. */
  reason: string;
}

/** Actions that make sense for a detected format, most useful first. */
export function suggestActions(f: DetectedFormat): SuggestedAction[] {
  switch (f.format) {
    case 'epub':
      return [
        { id: 'validate', reason: 'Check the book against EPUB rules' },
        { id: 'read', reason: 'Open it in the reader' },
        { id: 'repair', reason: 'Fix structural problems' },
        { id: 'edit', reason: 'Edit chapters, styles and the table of contents' },
        { id: 'metadata', reason: 'Edit title, author, cover and series' },
        { id: 'optimize', reason: 'Reduce size for e-readers' },
        { id: 'convert', target: 'kepub', reason: 'For Kobo e-readers' },
        { id: 'convert', target: 'azw3', reason: 'For Kindle devices' },
        { id: 'convert', target: 'pdf', reason: 'For printing' },
      ];
    case 'kepub':
      return [
        { id: 'validate', reason: 'Check the book against EPUB rules' },
        { id: 'read', reason: 'Open it in the reader' },
        { id: 'convert', target: 'epub', reason: 'Remove Kobo-specific markup' },
      ];
    case 'pdf':
      return [
        { id: 'convert', target: 'epub', reason: 'Reflowable e-book from the PDF' },
        { id: 'ocr', reason: 'Recognise text in scanned pages' },
        { id: 'convert', target: 'txt', reason: 'Plain text' },
        { id: 'convert', target: 'markdown', reason: 'Markdown' },
      ];
    case 'mobi':
    case 'azw3':
    case 'azw':
      return [
        { id: 'convert', target: 'epub', reason: 'Open standard e-book format' },
        { id: 'convert', target: 'txt', reason: 'Plain text' },
      ];
    case 'docx':
    case 'html':
    case 'markdown':
    case 'txt':
      return [
        { id: 'convert', target: 'epub', reason: 'Build an e-book' },
        ...(f.format === 'txt' ? [{ id: 'restore' as const, reason: 'Clean up OCR or encoding errors' }] : []),
      ];
    case 'image':
      return [{ id: 'ocr', reason: 'Recognise text in the image' }];
    default:
      return [];
  }
}
