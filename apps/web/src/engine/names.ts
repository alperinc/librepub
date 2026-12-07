/** Pure helpers shared by the worker, the server client and the UI. */

/** Name of a result file: "Book.epub" + ("repaired", "epub") → "Book-repaired.epub". The original name is never reused as-is. */
export function outputName(fileName: string, suffix: string, ext: string): string {
  const base = (fileName || 'book').replace(/[\/]/g, '_');
  const stem = base.replace(/\.kepub\.epub$/i, '').replace(/\.[^.]+$/, '') || 'book';
  const name = `${stem}${suffix ? `-${suffix}` : ''}.${ext}`;
  return name.toLowerCase() === base.toLowerCase() ? `${stem}-librepub.${ext}` : name;
}

const CODES: Record<string, string> = {
  DrmProtectedError: 'DRM_PROTECTED',
  PdfProtectedError: 'PDF_PROTECTED',
  PdfPasswordError: 'PDF_PASSWORD',
  PdfCorruptError: 'PDF_CORRUPT',
  UnsupportedConversionError: 'UNSUPPORTED',
  EpubOpenError: 'UNREADABLE',
  MobiFormatError: 'UNREADABLE',
  ZipFormatError: 'UNREADABLE',
  ZipLimitError: 'TOO_LARGE',
  AbortError: 'CANCELLED',
};

/** Error → { code, message } for the UI. Engine messages are written for users. */
export function errorCode(err: unknown): { code: string; message: string } {
  const e = err as { name?: string; message?: string; code?: unknown };
  const code = CODES[e?.name ?? ''] ?? (typeof e?.code === 'string' && /^[A-Z_]+$/.test(e.code) ? e.code : 'FAILED');
  return { code, message: e?.message || String(err) };
}
