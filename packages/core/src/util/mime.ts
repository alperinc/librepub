/** Media types for publication resources (EPUB 3.3 §3.2 core media types + common extras). */
const BY_EXT: Record<string, string> = {
  '.xhtml': 'application/xhtml+xml',
  '.xht': 'application/xhtml+xml',
  '.html': 'application/xhtml+xml',
  '.htm': 'application/xhtml+xml',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.ncx': 'application/x-dtbncx+xml',
  '.opf': 'application/oebps-package+xml',
  '.smil': 'application/smil+xml',
  '.pls': 'application/pls+xml',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.jxl': 'image/jxl',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.webm': 'video/webm',
  '.vtt': 'text/vtt',
  '.xml': 'application/xml',
  '.txt': 'text/plain',
};

export function mediaTypeForPath(path: string): string | null {
  const m = /\.[^./]+$/.exec(path.toLowerCase());
  return m ? (BY_EXT[m[0]] ?? null) : null;
}

/** Core media types that need no fallback (EPUB 3.3 §3.2). */
export const CORE_MEDIA_TYPES = new Set([
  'image/gif', 'image/jpeg', 'image/png', 'image/svg+xml', 'image/webp',
  'audio/mpeg', 'audio/mp4', 'audio/ogg; codecs=opus', 'audio/opus',
  'text/css', 'font/ttf', 'font/otf', 'font/woff', 'font/woff2',
  'application/font-sfnt', 'application/vnd.ms-opentype', 'application/font-woff',
  'application/xhtml+xml', 'application/javascript', 'text/javascript', 'application/ecmascript',
  'application/x-dtbncx+xml', 'application/smil+xml', 'application/pls+xml', 'text/vtt',
]);

/** Font media types EPUB 2 books commonly carry, mapped to the current registered type. */
export const FONT_TYPE_UPGRADES: Record<string, string> = {
  'application/x-font-ttf': 'font/ttf',
  'application/x-font-truetype': 'font/ttf',
  'application/font-sfnt': 'font/ttf',
  'application/x-font-otf': 'font/otf',
  'application/x-font-opentype': 'font/otf',
  'application/vnd.ms-opentype': 'font/otf',
  'application/font-woff': 'font/woff',
  'application/x-font-woff': 'font/woff',
  'font/opentype': 'font/otf',
  'text/javascript': 'application/javascript',
};

export function isImageType(t: string): boolean {
  return t.startsWith('image/');
}

export function isRasterImageType(t: string): boolean {
  return t.startsWith('image/') && t !== 'image/svg+xml';
}

export function isFontType(t: string): boolean {
  return t.startsWith('font/') || /font|opentype/.test(t);
}
