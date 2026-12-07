import type { Container } from './container.js';
import type { ZipArchive } from '../zip/zip.js';

export interface Creator {
  name: string;
  /** MARC relator code, e.g. "aut", "trl", "edt", "ill". */
  role?: string;
  fileAs?: string;
  id?: string;
}

export interface Identifier {
  value: string;
  /** "isbn", "uuid", "doi", "asin", … (lower-case) when known. */
  scheme?: string;
  id?: string;
}

export interface Metadata {
  title: string;
  subtitle?: string;
  creators: Creator[];
  contributors: Creator[];
  publisher?: string;
  date?: string;
  languages: string[];
  identifiers: Identifier[];
  /** Value of the identifier the package's unique-identifier attribute points at. */
  uniqueIdentifier?: string;
  description?: string;
  subjects: string[];
  rights?: string;
  series?: string;
  seriesIndex?: string;
  modified?: string;
  /** Manifest id of the cover image, when one is declared. */
  coverImageId?: string;
}

export interface ManifestItem {
  id: string;
  /** href exactly as written in the OPF. */
  href: string;
  /** Resolved, decoded container path (null when the href is external or invalid). */
  path: string | null;
  mediaType: string;
  properties: string[];
  fallback?: string;
  mediaOverlay?: string;
  line?: number;
}

export interface SpineItem {
  idref: string;
  linear: boolean;
  properties: string[];
  line?: number;
}

export interface TocEntry {
  label: string;
  /** Container path, optionally with "#fragment". */
  href: string;
  children: TocEntry[];
}

export interface GuideRef {
  type: string;
  title?: string;
  href: string;
}

export interface DrmInfo {
  /** Content files are encrypted by a DRM scheme (not just font obfuscation). */
  protected: boolean;
  scheme?: 'adobe-adept' | 'apple-fairplay' | 'barnes-noble' | 'readium-lcp' | 'kobo' | 'unknown';
  /** Fonts obfuscated with the IDPF or Adobe algorithm (legal, not DRM). */
  obfuscatedFonts: string[];
  encryptedPaths: string[];
}

export type ParseIssueLevel = 'critical' | 'error' | 'warning';

export interface ParseIssue {
  level: ParseIssueLevel;
  code: string;
  message: string;
  path?: string;
  line?: number;
}

export interface EpubBook {
  container: Container;
  zip?: ZipArchive;
  opfPath: string;
  opfDoc: Document;
  /** Package version attribute as written ("2.0", "3.0", …). */
  version: string;
  majorVersion: 2 | 3;
  metadata: Metadata;
  manifest: ManifestItem[];
  spine: SpineItem[];
  /** idref of the NCX from <spine toc="…">. */
  spineToc?: string;
  pageProgressionDirection?: string;
  navPath?: string;
  ncxPath?: string;
  toc: TocEntry[];
  guide: GuideRef[];
  drm: DrmInfo;
  issues: ParseIssue[];
}

export function manifestById(book: EpubBook, id: string): ManifestItem | undefined {
  return book.manifest.find((m) => m.id === id);
}

export function manifestByPath(book: EpubBook, path: string): ManifestItem | undefined {
  return book.manifest.find((m) => m.path === path);
}

/** Spine items resolved to manifest items, in reading order. */
export function readingOrder(book: EpubBook): ManifestItem[] {
  const out: ManifestItem[] = [];
  for (const s of book.spine) {
    const m = manifestById(book, s.idref);
    if (m && m.path) out.push(m);
  }
  return out;
}
