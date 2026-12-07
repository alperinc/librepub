/**
 * EPUB optimizer. Safe steps are on by default; steps that can change how a
 * book looks or behaves on some readers are opt-in and marked risky.
 *
 *   safe:  lossless PNG recompression, JPEG metadata removal (orientation-
 *          aware, ICC and Adobe colour data kept), duplicate image merging,
 *          CSS comment/whitespace removal, junk file removal, maximum ZIP
 *          compression.
 *   risky: unused manifest resources, unused CSS rules, embedded fonts,
 *          image downscaling (needs an injected resizer — lossy).
 *
 * The original bytes are never modified; a new EPUB is returned with a
 * before/after report and a validation comparison.
 */
import { openContainer, openEpub } from '../epub/parse.js';
import type { EpubBook } from '../epub/model.js';
import { optimizePng } from '../image/png.js';
import { imageInfo } from '../util/image-info.js';
import { bytesEqual, encodeUtf8, fingerprint } from '../util/bytes.js';
import { parseHref, relative, resolve } from '../util/path.js';
import { scanCss, flattenRules, selectorTokens, minifyCss } from '../css/css.js';
import { serializeDocument, descendantsByName } from '../xml/dom.js';
import { validateEpubBytes } from '../validate/validate.js';
import { DrmProtectedError } from '../convert/from-epub.js';

export type DeviceProfile = 'generic' | 'kobo' | 'kindle' | 'apple' | 'tolino' | 'pocketbook';

export interface ImageResizer {
  (data: Uint8Array, mediaType: string, maxWidth: number, maxHeight: number, quality: number): Promise<Uint8Array | null>;
}

export interface OptimizeOptions {
  profile?: DeviceProfile;
  /** Safe steps (default true). */
  pngRecompress?: boolean;
  jpegStripMetadata?: boolean;
  dedupeImages?: boolean;
  minifyCss?: boolean;
  removeJunk?: boolean;
  /** Risky steps (default false). */
  removeUnusedResources?: boolean;
  removeUnusedCssRules?: boolean;
  removeFonts?: boolean;
  /** Lossy downscaling, only with a resizer. */
  resizeImages?: boolean;
  resizer?: ImageResizer;
  jpegQuality?: number;
}

export interface OptimizeAction {
  id: string;
  risk: 'safe' | 'risky';
  path?: string;
  detail: string;
  saved: number;
}

export interface OptimizeReport {
  bytes: Uint8Array;
  before: number;
  after: number;
  saved: number;
  actions: OptimizeAction[];
  byCategory: Record<string, number>;
  validation: { errorsBefore: number; errorsAfter: number; newErrors: string[] };
  recommendations: string[];
  profile: DeviceProfile;
}

const PROFILES: Record<DeviceProfile, { maxW: number; maxH: number; notes: string[] }> = {
  generic: { maxW: 1600, maxH: 2400, notes: [] },
  kobo: { maxW: 1264, maxH: 1680, notes: ['For Kobo devices, also convert to KEPUB for better page turns, statistics and footnote pop-ups.'] },
  kindle: { maxW: 1600, maxH: 2560, notes: ['Send to Kindle accepts EPUB; for side-loading use the AZW3 conversion.'] },
  apple: { maxW: 2048, maxH: 3072, notes: ['Apple Books shows embedded fonts only when “Original” fonts are chosen by the reader.'] },
  tolino: { maxW: 1264, maxH: 1680, notes: [] },
  pocketbook: { maxW: 1404, maxH: 1872, notes: [] },
};

const JUNK = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|__MACOSX\/.*|\.git\/.*|.*~)$/i;

/** Remove EXIF/XMP/comments from a JPEG without re-encoding. Keeps APP0, ICC (APP2) and Adobe (APP14). */
export function stripJpegMetadata(b: Uint8Array): { data: Uint8Array; kept: string | null } {
  if (b[0] !== 0xff || b[1] !== 0xd8) return { data: b, kept: 'not a JPEG' };
  const keep: Uint8Array[] = [b.subarray(0, 2)];
  let p = 2;
  let changed = false;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return { data: b, kept: 'unexpected data' };
    const marker = b[p + 1];
    if (marker === 0xd9) break;
    if (marker === 0xda) {
      keep.push(b.subarray(p));
      p = b.length;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      keep.push(b.subarray(p, p + 2));
      p += 2;
      continue;
    }
    const len = (b[p + 2] << 8) | b[p + 3];
    const seg = b.subarray(p, p + 2 + len);
    let drop = false;
    if (marker === 0xe1) {
      // EXIF orientation other than 1 changes how the image is shown: keep the segment.
      const o = exifOrientation(seg.subarray(4));
      drop = o === null || o === 1;
    } else if (marker === 0xfe || (marker >= 0xe3 && marker <= 0xed) || marker === 0xef) drop = true; // comments, APP3–APP13, APP15
    if (drop) changed = true;
    else keep.push(seg);
    p += 2 + len;
  }
  if (!changed) return { data: b, kept: null };
  const total = keep.reduce((s, k) => s + k.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const k of keep) {
    out.set(k, o);
    o += k.length;
  }
  return { data: out, kept: null };
}

function exifOrientation(app1: Uint8Array): number | null {
  if (app1.length < 14 || String.fromCharCode(...app1.subarray(0, 4)) !== 'Exif') return null;
  const t = app1.subarray(6);
  const le = t[0] === 0x49;
  const u16 = (q: number) => (le ? t[q] | (t[q + 1] << 8) : (t[q] << 8) | t[q + 1]);
  const u32 = (q: number) => (le ? (t[q] | (t[q + 1] << 8) | (t[q + 2] << 16) | (t[q + 3] << 24)) >>> 0 : ((t[q] << 24) | (t[q + 1] << 16) | (t[q + 2] << 8) | t[q + 3]) >>> 0);
  const ifd = u32(4);
  if (ifd + 2 > t.length) return null;
  const n = u16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > t.length) break;
    if (u16(e) === 0x0112) return u16(e + 8);
  }
  return null;
}

const REF_ATTR = /\b(src|href|xlink:href|poster|data)\s*=\s*(["'])([^"']*)\2/g;

function rewriteRefs(text: string, filePath: string, isCss: boolean, map: Map<string, string>): string {
  const fix = (value: string): string => {
    const ph = parseHref(value);
    if (ph.external || !ph.path) return value;
    const abs = resolve(filePath, ph.path);
    const to = abs ? map.get(abs) : undefined;
    if (!to) return value;
    return relative(filePath, to) + (ph.fragment ? `#${ph.fragment}` : '');
  };
  let out = text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (all, q, u) => `url(${q}${fix(u)}${q})`);
  if (!isCss) out = out.replace(REF_ATTR, (all, a, q, v) => `${a}=${q}${fix(v)}${q}`);
  return out;
}

function collectRefs(text: string, filePath: string, isCss: boolean, into: Set<string>): void {
  const add = (v: string) => {
    const ph = parseHref(v);
    if (ph.external || !ph.path) return;
    const abs = resolve(filePath, ph.path);
    if (abs) into.add(abs);
  };
  for (const m of text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) add(m[2]);
  for (const m of text.matchAll(/@import\s+(['"])([^'"]+)\1/g)) add(m[2]);
  if (!isCss) for (const m of text.matchAll(REF_ATTR)) add(m[3]);
}

/** Optimize an EPUB. */
export async function optimizeEpub(bytes: Uint8Array, opts: OptimizeOptions = {}): Promise<OptimizeReport> {
  const o = {
    profile: 'generic' as DeviceProfile,
    pngRecompress: true,
    jpegStripMetadata: true,
    dedupeImages: true,
    minifyCss: true,
    removeJunk: true,
    removeUnusedResources: false,
    removeUnusedCssRules: false,
    removeFonts: false,
    resizeImages: false,
    jpegQuality: 82,
    // An option given as undefined keeps its default.
    ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)),
  } as Required<Omit<OptimizeOptions, "resizer">> & Pick<OptimizeOptions, "resizer">;
  const original = openEpub(bytes);
  if (original.drm.protected) throw new DrmProtectedError(original.drm.scheme);
  const reportBefore = validateEpubBytes(bytes, { fast: true });
  const container = original.container.clone();
  let book: EpubBook = openContainer(container);
  const actions: OptimizeAction[] = [];
  const act = (a: OptimizeAction) => actions.push(a);
  const isText = (mt: string) => mt === 'application/xhtml+xml' || mt === 'image/svg+xml' || mt === 'text/html';
  const profile = PROFILES[o.profile] ?? PROFILES.generic;

  // Junk files outside the manifest.
  if (o.removeJunk) {
    const declared = new Set(book.manifest.map((m) => m.path).filter(Boolean) as string[]);
    for (const p of container.paths()) {
      if (p === 'mimetype' || p.startsWith('META-INF/') || p === book.opfPath || declared.has(p)) continue;
      if (JUNK.test(p)) {
        const size = container.get(p)!.length;
        container.delete(p);
        act({ id: 'junk', risk: 'safe', path: p, detail: 'Removed a system/junk file', saved: size });
      }
    }
  }

  // Images.
  for (const item of book.manifest) {
    if (!item.path || !item.mediaType.startsWith('image/')) continue;
    let data = container.get(item.path);
    if (!data) continue;
    const info = imageInfo(data);
    if (o.resizeImages && o.resizer && info && (info.mediaType === 'image/jpeg' || info.mediaType === 'image/png') && info.width && info.height && (info.width > profile.maxW || info.height > profile.maxH)) {
      const r = await o.resizer(data, info.mediaType, profile.maxW, profile.maxH, o.jpegQuality);
      if (r && r.length < data.length) {
        act({ id: 'resize', risk: 'risky', path: item.path, detail: `Downscaled from ${info.width}×${info.height} to fit ${profile.maxW}×${profile.maxH}`, saved: data.length - r.length });
        data = r;
        container.set(item.path, data);
      }
    }
    if (o.pngRecompress && info?.mediaType === 'image/png') {
      const r = optimizePng(data);
      if (r.length < data.length) {
        act({ id: 'png', risk: 'safe', path: item.path, detail: 'Recompressed PNG losslessly', saved: data.length - r.length });
        container.set(item.path, r);
      }
    } else if (o.jpegStripMetadata && info?.mediaType === 'image/jpeg') {
      const r = stripJpegMetadata(data);
      if (r.data.length < data.length) {
        act({ id: 'jpeg-metadata', risk: 'safe', path: item.path, detail: 'Removed EXIF/XMP/comment metadata (pixels unchanged)', saved: data.length - r.data.length });
        container.set(item.path, r.data);
      }
    }
  }

  // Duplicate images.
  if (o.dedupeImages) {
    const coverPath = book.metadata.coverImageId ? book.manifest.find((m) => m.id === book.metadata.coverImageId)?.path : undefined;
    const groups = new Map<string, string[]>();
    for (const item of book.manifest) {
      if (!item.path || !item.mediaType.startsWith('image/')) continue;
      const d = container.get(item.path);
      if (!d) continue;
      const key = `${d.length}:${fingerprint(d)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(item.path);
    }
    const map = new Map<string, string>();
    for (const paths of groups.values()) {
      if (paths.length < 2) continue;
      const keeper = paths.includes(coverPath ?? '') ? coverPath! : paths[0];
      const kd = container.get(keeper)!;
      for (const p of paths) if (p !== keeper && bytesEqual(container.get(p)!, kd)) map.set(p, keeper);
    }
    if (map.size) {
      for (const item of book.manifest) {
        if (!item.path || !(isText(item.mediaType) || item.mediaType === 'text/css')) continue;
        const t = container.text(item.path);
        if (t === undefined) continue;
        const r = rewriteRefs(t, item.path, item.mediaType === 'text/css', map);
        if (r !== t) container.set(item.path, r);
      }
      const opf = book.opfDoc;
      for (const el of descendantsByName(opf, 'item')) {
        const href = el.getAttribute('href') ?? '';
        const abs = resolve(book.opfPath, parseHref(href).path);
        if (abs && map.has(abs)) {
          const size = container.get(abs)?.length ?? 0;
          el.parentNode?.removeChild(el);
          container.delete(abs);
          act({ id: 'dedupe', risk: 'safe', path: abs, detail: `Identical to ${map.get(abs)}; references now point there`, saved: size });
        }
      }
      container.set(book.opfPath, serializeDocument(opf));
      book = openContainer(container);
    }
  }

  // CSS.
  const cssItems = book.manifest.filter((m) => m.path && m.mediaType === 'text/css');
  if (o.removeUnusedCssRules) {
    const used = { classes: new Set<string>(), ids: new Set<string>(), elements: new Set<string>() };
    for (const item of book.manifest) {
      if (!item.path || !isText(item.mediaType)) continue;
      const t = container.text(item.path) ?? '';
      for (const m of t.matchAll(/\bclass\s*=\s*(["'])([^"']*)\1/g)) for (const c of m[2].split(/\s+/)) if (c) used.classes.add(c);
      for (const m of t.matchAll(/\bid\s*=\s*(["'])([^"']*)\1/g)) used.ids.add(m[2]);
      for (const m of t.matchAll(/<([a-zA-Z][\w:-]*)/g)) used.elements.add(m[1].toLowerCase().replace(/^.*:/, ''));
      // Inline <style> blocks can reference anything; be conservative.
    }
    for (const item of cssItems) {
      const src = container.text(item.path!) ?? '';
      const scan = scanCss(src);
      const remove: [number, number][] = [];
      for (const r of flattenRules(scan.rules)) {
        if (r.atRule || r.children.length) continue;
        const selectors = r.prelude.split(',').map((s) => s.trim()).filter(Boolean);
        const dead = selectors.every((sel) => {
          const t = selectorTokens(sel);
          return t.classes.some((c) => !used.classes.has(c)) || t.ids.some((i) => !used.ids.has(i)) || t.elements.some((e) => !used.elements.has(e) && !['html', 'body'].includes(e));
        });
        if (dead && selectors.length) remove.push([r.start, r.end]);
      }
      if (remove.length) {
        let out = src;
        for (const [s, e] of remove.sort((a, b) => b[0] - a[0])) out = out.slice(0, s) + out.slice(e);
        const saved = encodeUtf8(src).length - encodeUtf8(out).length;
        container.set(item.path!, out);
        act({ id: 'css-unused', risk: 'risky', path: item.path!, detail: `Removed ${remove.length} rule(s) that match no element`, saved });
      }
    }
  }
  if (o.minifyCss)
    for (const item of cssItems) {
      const src = container.text(item.path!) ?? '';
      const min = minifyCss(src);
      const saved = encodeUtf8(src).length - encodeUtf8(min).length;
      if (saved > 0) {
        container.set(item.path!, min);
        act({ id: 'css-minify', risk: 'safe', path: item.path!, detail: 'Removed comments and redundant whitespace', saved });
      }
    }

  // Unused resources / fonts.
  if (o.removeUnusedResources || o.removeFonts) {
    const refs = new Set<string>();
    for (const item of book.manifest) {
      if (!item.path || !(isText(item.mediaType) || item.mediaType === 'text/css')) continue;
      collectRefs(container.text(item.path) ?? '', item.path, item.mediaType === 'text/css', refs);
    }
    const protectedIds = new Set([book.metadata.coverImageId, ...book.spine.map((s) => s.idref), book.spineToc].filter(Boolean) as string[]);
    const opf = book.opfDoc;
    let changed = false;
    for (const el of descendantsByName(opf, 'item')) {
      const id = el.getAttribute('id') ?? '';
      const mt = el.getAttribute('media-type') ?? '';
      const props = (el.getAttribute('properties') ?? '').split(/\s+/);
      const abs = resolve(book.opfPath, parseHref(el.getAttribute('href') ?? '').path);
      if (!abs || protectedIds.has(id) || props.includes('nav') || props.includes('cover-image')) continue;
      const isFont = /font|opentype|truetype|woff/.test(mt);
      const unused = !refs.has(abs) && (mt.startsWith('image/') || mt === 'text/css' || isFont);
      if ((o.removeFonts && isFont) || (o.removeUnusedResources && unused)) {
        const size = container.get(abs)?.length ?? 0;
        el.parentNode?.removeChild(el);
        container.delete(abs);
        changed = true;
        act({ id: isFont && o.removeFonts ? 'fonts' : 'unused', risk: 'risky', path: abs, detail: isFont && o.removeFonts ? 'Removed embedded font (readers fall back to their own fonts)' : 'Removed a resource nothing refers to', saved: size });
      }
    }
    if (changed) {
      if (o.removeFonts)
        for (const item of book.manifest.filter((m) => m.path && m.mediaType === 'text/css')) {
          if (!container.has(item.path!)) continue;
          const t = container.text(item.path!) ?? '';
          const r = t.replace(/@font-face\s*\{[^}]*\}/gi, '');
          if (r !== t) container.set(item.path!, r);
        }
      container.set(book.opfPath, serializeDocument(opf));
      book = openContainer(container);
    }
  }

  // Repack at maximum compression (mimetype first, stored).
  const result = container.toZip({ level: 9 });
  const finalBytes = result.length < bytes.length || actions.length ? result : bytes;
  const zipSaved = bytes.length - finalBytes.length - actions.reduce((s, a) => s + a.saved, 0);
  if (zipSaved > 0) act({ id: 'zip', risk: 'safe', detail: 'Recompressed the archive at maximum level', saved: zipSaved });

  const after = validateEpubBytes(finalBytes, { fast: true });
  const errs = (r: typeof after) => r.findings.filter((f) => f.severity === 'error' || f.severity === 'critical');
  const beforeCodes = new Set(errs(reportBefore).map((f) => `${f.code}|${f.path ?? ''}`));
  const newErrors = errs(after)
    .filter((f) => !beforeCodes.has(`${f.code}|${f.path ?? ''}`))
    .map((f) => `${f.code} ${f.path ?? ''}: ${f.message}`);
  const byCategory: Record<string, number> = {};
  for (const a of actions) byCategory[a.id] = (byCategory[a.id] ?? 0) + a.saved;
  const recommendations = [...profile.notes];
  if (!o.resizeImages) {
    const big = book.manifest.filter((m) => {
      const d = m.path && m.mediaType.startsWith('image/') ? container.get(m.path) : undefined;
      const i = d ? imageInfo(d) : null;
      return i?.width && i.height && (i.width > profile.maxW || i.height > profile.maxH);
    });
    if (big.length) recommendations.push(`${big.length} image(s) are larger than this device profile needs (${profile.maxW}×${profile.maxH}); downscaling them (lossy) would save more space.`);
  }
  return {
    bytes: finalBytes,
    before: bytes.length,
    after: finalBytes.length,
    saved: bytes.length - finalBytes.length,
    actions,
    byCategory,
    validation: { errorsBefore: errs(reportBefore).length, errorsAfter: errs(after).length, newErrors },
    recommendations,
    profile: o.profile,
  };
}
