/**
 * LibrePub EPUB validator. Checks EPUB 2.0.1 and EPUB 3.x publications against
 * the OCF, Package, Navigation and Content Document rules of EPUB 3.3, plus
 * accessibility, security and device-compatibility heuristics.
 *
 * Every finding carries a stable code, a severity, a location and — when a
 * deterministic fix exists — the id of the repair that fixes it.
 */
import type { Finding, Severity, Category, ValidationReport, ValidationStats } from './types.js';
import { countFindings, SEVERITY_ORDER } from './types.js';
import { readZip, firstLocalEntry, ZipFormatError, ZipLimitError, type ZipArchive, type ZipLimits } from '../zip/zip.js';
import { Container } from '../epub/container.js';
import { openContainer, EpubOpenError } from '../epub/parse.js';
import type { EpubBook, ManifestItem } from '../epub/model.js';
import { parseXml, NS, attr, descendantsByName, localName, walkElements, textContent, lineOf, columnOf, firstChildByName } from '../xml/dom.js';
import { metadataElement, metadataChildren, isValidIsbn, normalizeIsbn } from '../metadata/read.js';
import { parseHref, resolve, extname } from '../util/path.js';
import { mediaTypeForPath, CORE_MEDIA_TYPES, FONT_TYPE_UPGRADES, isImageType } from '../util/mime.js';
import { decodeText, isValidUtf8, latin1 } from '../util/bytes.js';
import { imageInfo } from '../util/image-info.js';
import { scanCss, flattenRules, declarations } from '../css/css.js';

export interface ValidateOptions {
  zipLimits?: Partial<ZipLimits>;
  /** Original file name, for extension checks. */
  fileName?: string;
  /** Skip word counting and other expensive statistics. */
  fast?: boolean;
}

class Ctx {
  findings: Finding[] = [];
  add(code: string, severity: Severity, category: Category, message: string, extra: Partial<Finding> = {}): void {
    this.findings.push({ code, severity, category, message, ...extra });
  }
}

const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);
const MANIFEST_PROPS = new Set(['cover-image', 'mathml', 'nav', 'remote-resources', 'scripted', 'svg', 'switch']);
/** Obsolete elements that XHTML 1.1 (EPUB 2) still allows. */
const XHTML11_ALLOWED = new Set(['big', 'tt', 'acronym']);
const OBSOLETE_ELEMENTS = new Set(['center', 'font', 'big', 'tt', 'strike', 'acronym', 'applet', 'basefont', 'dir', 'frame', 'frameset', 'noframes', 'marquee', 'blink', 'isindex', 'listing', 'xmp', 'plaintext', 'nobr', 'spacer']);
const NCNAME = /^[A-Za-z_À-˿Ͱ-῿][A-Za-z0-9_.\-·À-˿̀-ͯͰ-῿‿-⁀]*$/;
const LANG_TAG = /^(?:[a-zA-Z]{2,3}(?:-[a-zA-Z]{3}){0,3})(?:-[a-zA-Z]{4})?(?:-(?:[a-zA-Z]{2}|\d{3}))?(?:-(?:[a-zA-Z0-9]{5,8}|\d[a-zA-Z0-9]{3}))*(?:-[0-9a-wy-zA-WY-Z](?:-[a-zA-Z0-9]{2,8})+)*(?:-x(?:-[a-zA-Z0-9]{1,8})+)?$|^x(?:-[a-zA-Z0-9]{1,8})+$/;
const W3C_DATE = /^\d{4}(?:-\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?)?)?$/;
const MODIFIED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
// EPUB 3.3 §6.3.2 file name restrictions.
const FORBIDDEN_NAME_CHARS = /["*:<>?\\|\u0000-\u001f\u007f\u0080-\u009f-﷐-﷯￰-￿]/;

export function validateEpubBytes(bytes: Uint8Array, options: ValidateOptions = {}): ValidationReport {
  const started = Date.now();
  const ctx = new Ctx();
  const emptyStats: ValidationStats = { files: 0, bytes: bytes.length, contentDocuments: 0, images: 0, stylesheets: 0, fonts: 0, spineItems: 0, tocEntries: 0, words: 0 };

  if (options.fileName && !/\.epub$/.test(options.fileName)) {
    if (/\.epub$/i.test(options.fileName)) ctx.add('OCF-016', 'warning', 'container', 'The file extension should be lower-case ".epub"');
    else ctx.add('OCF-016', 'warning', 'container', `The file name "${options.fileName}" does not end in ".epub"`);
  }

  let zip: ZipArchive;
  try {
    zip = readZip(bytes, { limits: options.zipLimits });
  } catch (e) {
    if (e instanceof ZipLimitError) ctx.add('SEC-001', 'critical', 'security', `Refused: ${e.message}`);
    else if (e instanceof ZipFormatError) ctx.add('OCF-001', 'critical', 'container', `The file is not a ZIP container: ${e.message}`);
    else ctx.add('OCF-001', 'critical', 'container', `The container cannot be read: ${(e as Error).message}`);
    return finish(ctx, null, emptyStats, started, { protected: false });
  }
  checkZip(ctx, bytes, zip);
  const container = new Container();
  for (const e of zip.entries) if (e.data) container.set(e.name, e.data);

  let book: EpubBook;
  try {
    book = openContainer(container);
    book.zip = zip;
  } catch (e) {
    if (e instanceof EpubOpenError) for (const i of e.issues) ctx.add(mapIssueCode(i.code), i.level === 'critical' ? 'critical' : i.level, 'container', i.message, { path: i.path, line: i.line, fix: issueFix(i.code) });
    if (!ctx.findings.some((f) => f.severity === 'critical')) ctx.add('OPF-001', 'critical', 'package', (e as Error).message);
    return finish(ctx, null, { ...emptyStats, files: container.size }, started, { protected: false });
  }
  return validateBookInto(ctx, book, started, options);
}

/** Validate an already opened (possibly repaired) book. Container-level checks run on a fresh ZIP. */
export function validateBook(book: EpubBook, options: ValidateOptions = {}): ValidationReport {
  const started = Date.now();
  const ctx = new Ctx();
  return validateBookInto(ctx, book, started, options);
}

function validateBookInto(ctx: Ctx, book: EpubBook, started: number, options: ValidateOptions): ValidationReport {
  for (const i of book.issues) {
    ctx.add(mapIssueCode(i.code), i.level === 'critical' ? 'critical' : i.level, i.code.startsWith('OCF') ? 'container' : 'package', i.message, { path: i.path, line: i.line, fix: issueFix(i.code) });
  }
  checkFileNames(ctx, book.container);
  if (book.drm.protected) {
    ctx.add('DRM-001', 'critical', 'security', `This book is protected by DRM${book.drm.scheme && book.drm.scheme !== 'unknown' ? ` (${book.drm.scheme})` : ''}. LibrePub does not remove DRM; only the rights holder's reading app can open it.`, { path: 'META-INF/encryption.xml' });
  }
  if (book.drm.obfuscatedFonts.length) {
    ctx.add('DRM-002', 'info', 'compatibility', `${book.drm.obfuscatedFonts.length} embedded font(s) are obfuscated (font mangling, not DRM)`, { path: 'META-INF/encryption.xml' });
  }

  const stats: ValidationStats = {
    files: book.container.size,
    bytes: book.container.totalBytes(),
    contentDocuments: book.manifest.filter((m) => m.mediaType === 'application/xhtml+xml').length,
    images: book.manifest.filter((m) => isImageType(m.mediaType)).length,
    stylesheets: book.manifest.filter((m) => m.mediaType === 'text/css').length,
    fonts: book.manifest.filter((m) => /font/.test(m.mediaType)).length,
    spineItems: book.spine.length,
    tocEntries: countToc(book.toc),
    words: 0,
  };

  checkPackage(ctx, book);
  checkManifest(ctx, book);
  checkSpine(ctx, book);
  checkNavigation(ctx, book);
  if (!book.drm.protected) {
    stats.words = checkContentDocuments(ctx, book, options);
    checkStylesheets(ctx, book);
    checkImages(ctx, book);
  }
  checkAccessibilityMetadata(ctx, book);
  return finish(ctx, book, stats, started, { protected: book.drm.protected, scheme: book.drm.scheme });
}

function finish(ctx: Ctx, book: EpubBook | null, stats: ValidationStats, started: number, drm: ValidationReport['drm']): ValidationReport {
  // Deduplicate identical findings and sort by severity, then path.
  const seen = new Set<string>();
  const findings = ctx.findings.filter((f) => {
    const k = `${f.code}|${f.path}|${f.line}|${f.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.path ?? '').localeCompare(b.path ?? '') || (a.line ?? 0) - (b.line ?? 0));
  const counts = countFindings(findings);
  return {
    valid: counts.critical === 0 && counts.error === 0,
    version: book?.version ?? null,
    title: book?.metadata.title || null,
    findings,
    counts,
    stats,
    drm,
    elapsed: Date.now() - started,
  };
}

function countToc(entries: { children: unknown[] }[]): number {
  let n = 0;
  for (const e of entries) n += 1 + countToc(e.children as { children: unknown[] }[]);
  return n;
}

function mapIssueCode(code: string): string {
  const map: Record<string, string> = {
    'OCF-CONTAINER-MISSING': 'OCF-010',
    'OCF-CONTAINER-CASE': 'OCF-011',
    'OCF-NO-ROOTFILE': 'OCF-012',
    'OCF-ROOTFILE-MISSING': 'OCF-013',
    'OCF-ROOTFILE-CASE': 'OCF-013',
    'OCF-OPF-GUESSED': 'OCF-014',
    'XML-SALVAGED': 'OPF-001',
    'XML-NOT-WELL-FORMED': 'OPF-001',
    'XML-UNPARSABLE': 'OPF-001',
    'OPF-ROOT': 'OPF-002',
    'OPF-NO-MANIFEST': 'OPF-030',
    'OPF-NO-SPINE': 'OPF-040',
  };
  return map[code] ?? code;
}

function issueFix(code: string): string | undefined {
  if (code.startsWith('OCF-') || code === 'XML-SALVAGED') return code === 'XML-SALVAGED' ? 'opf.rewrite' : 'ocf.container-xml';
  return undefined;
}

// ---------------------------------------------------------------------------
// Container
// ---------------------------------------------------------------------------

function checkZip(ctx: Ctx, bytes: Uint8Array, zip: ZipArchive): void {
  const first = firstLocalEntry(bytes);
  const mimeEntry = zip.entries.find((e) => e.name === 'mimetype');
  if (!mimeEntry) {
    ctx.add('OCF-002', 'error', 'container', 'The "mimetype" file is missing', { fix: 'ocf.rewrite' });
  } else {
    if (!first || first.name !== 'mimetype') ctx.add('OCF-003', 'error', 'container', 'The "mimetype" file must be the first entry in the ZIP', { path: 'mimetype', fix: 'ocf.rewrite' });
    if (mimeEntry.method !== 0) ctx.add('OCF-004', 'error', 'container', 'The "mimetype" file must be stored without compression', { path: 'mimetype', fix: 'ocf.rewrite' });
    const content = mimeEntry.data ? latin1(mimeEntry.data) : '';
    if (content !== 'application/epub+zip') {
      ctx.add('OCF-005', 'error', 'container', `The "mimetype" file must contain exactly "application/epub+zip" (found "${content.trim().slice(0, 40)}")`, { path: 'mimetype', fix: 'ocf.rewrite' });
    }
    if (first && first.name === 'mimetype' && first.extraLength > 0) ctx.add('OCF-006', 'warning', 'container', 'The "mimetype" entry has an extra field in its ZIP header', { path: 'mimetype', fix: 'ocf.rewrite' });
  }
  for (const i of zip.issues) {
    switch (i.code) {
      case 'recovered-from-local-headers':
      case 'eocd-missing':
        ctx.add('OCF-007', 'error', 'container', `The ZIP central directory is damaged: ${i.message}`, { fix: 'ocf.rewrite' });
        break;
      case 'crc-mismatch':
      case 'corrupt-entry':
      case 'size-mismatch':
        ctx.add('OCF-008', 'error', 'container', i.message, { path: i.entry });
        break;
      case 'unsafe-path':
        ctx.add('SEC-002', 'error', 'security', i.message, { path: i.entry });
        break;
      case 'duplicate-entry':
        ctx.add('OCF-009', 'error', 'container', i.message, { path: i.entry, fix: 'ocf.rewrite' });
        break;
      case 'encrypted-entry':
        break; // reported via DRM detection
      case 'unsupported-compression':
        ctx.add('OCF-008', 'error', 'container', i.message, { path: i.entry });
        break;
    }
  }
}

function checkFileNames(ctx: Ctx, container: Container): void {
  const lower = new Map<string, string>();
  for (const p of container.paths()) {
    const name = p.split('/').pop() ?? p;
    if (FORBIDDEN_NAME_CHARS.test(p)) ctx.add('OCF-015', 'error', 'container', `File name "${p}" contains characters EPUB forbids`, { path: p });
    if (name.endsWith('.')) ctx.add('OCF-015', 'error', 'container', `File name "${p}" must not end with a full stop`, { path: p });
    if (/\s/.test(p)) ctx.add('OCF-017', 'info', 'compatibility', `File name "${p}" contains spaces, which some reading systems mishandle`, { path: p });
    const k = p.normalize('NFC').toLowerCase();
    const other = lower.get(k);
    if (other) ctx.add('OCF-018', 'error', 'container', `"${p}" and "${other}" differ only by letter case or Unicode normalisation`, { path: p });
    else lower.set(k, p);
    if (p.startsWith('__MACOSX/') || name === '.DS_Store' || name === 'Thumbs.db' || name === 'desktop.ini') {
      ctx.add('OCF-019', 'warning', 'container', `"${p}" is operating-system junk and does not belong in the book`, { path: p, fix: 'ocf.remove-junk' });
    }
  }
}

// ---------------------------------------------------------------------------
// Package document
// ---------------------------------------------------------------------------

function checkPackage(ctx: Ctx, book: EpubBook): void {
  const pkg = book.opfDoc.documentElement;
  const path = book.opfPath;
  if (pkg.namespaceURI !== NS.opf) ctx.add('OPF-003', 'error', 'package', `The <package> element must be in the OPF namespace (${NS.opf})`, { path, fix: 'opf.namespace' });
  if (!/^(2\.0|2\.0\.1|3\.0|3\.1|3\.2|3\.3)$/.test(book.version)) {
    ctx.add('OPF-004', 'error', 'package', book.version ? `Unknown package version "${book.version}"` : 'The <package> element has no version attribute', { path, fix: 'opf.version' });
  }
  if (book.majorVersion === 2) ctx.add('OPF-005', 'info', 'compatibility', 'This is an EPUB 2 publication. EPUB 2 is superseded; LibrePub can upgrade it to EPUB 3.3 (Modernize).', { path });

  const meta = metadataElement(book.opfDoc);
  if (!meta) {
    ctx.add('OPF-010', 'critical', 'package', 'The package document has no <metadata> element', { path });
    return;
  }
  const children = metadataChildren(meta);
  const dc = (n: string) => children.filter((c) => localName(c) === n && (c.namespaceURI === NS.dc || c.nodeName.startsWith('dc:')));

  // unique-identifier
  const uidRef = pkg.getAttribute('unique-identifier');
  const identifiers = dc('identifier');
  if (identifiers.length === 0) {
    ctx.add('OPF-011', 'error', 'package', 'The publication has no dc:identifier', { path, fix: 'opf.unique-identifier' });
  } else if (!uidRef) {
    ctx.add('OPF-012', 'error', 'package', 'The <package> element has no unique-identifier attribute', { path, fix: 'opf.unique-identifier' });
  } else if (!identifiers.some((i) => i.getAttribute('id') === uidRef)) {
    ctx.add('OPF-012', 'error', 'package', `unique-identifier="${uidRef}" does not point to a dc:identifier`, { path, fix: 'opf.unique-identifier' });
  }
  for (const id of book.metadata.identifiers) {
    if (id.scheme === 'isbn' && !isValidIsbn(id.value)) ctx.add('OPF-013', 'warning', 'package', `ISBN "${id.value}" has an invalid check digit`, { path });
    if (id.scheme === 'isbn' && isValidIsbn(id.value) && !/^urn:isbn:/i.test(id.value) && book.majorVersion === 3 && /^[\d\-X ]+$/i.test(id.value)) {
      ctx.add('OPF-014', 'info', 'package', `ISBN "${id.value}" could be written as a URN (urn:isbn:${normalizeIsbn(id.value)})`, { path });
    }
  }

  if (dc('title').length === 0 || !book.metadata.title) ctx.add('OPF-015', 'error', 'package', 'The publication has no title (dc:title)', { path, fix: 'opf.title' });
  const langs = dc('language');
  if (langs.length === 0) ctx.add('OPF-016', 'error', 'package', 'The publication has no language (dc:language)', { path, fix: 'opf.language' });
  for (const l of langs) {
    const v = textContent(l);
    if (v && !LANG_TAG.test(v)) ctx.add('OPF-017', 'error', 'package', `"${v}" is not a valid BCP 47 language tag`, { path, line: lineOf(l), fix: 'opf.language-tag', data: { value: v } });
  }

  // Empty elements
  for (const c of children) {
    const isDcEl = c.namespaceURI === NS.dc || c.nodeName.startsWith('dc:');
    const isProp = localName(c) === 'meta' && c.hasAttribute('property');
    if ((isDcEl || isProp) && !textContent(c)) {
      ctx.add('OPF-018', book.majorVersion === 3 ? 'error' : 'warning', 'package', `Empty metadata element <${c.nodeName}>`, { path, line: lineOf(c), fix: 'opf.remove-empty-metadata' });
    }
  }

  // Dates
  for (const d of dc('date')) {
    const v = textContent(d);
    if (v && !W3C_DATE.test(v)) ctx.add('OPF-019', book.majorVersion === 3 ? 'warning' : 'info', 'package', `Date "${v}" is not in W3C date format (YYYY[-MM[-DD]])`, { path, line: lineOf(d), fix: 'opf.date-format' });
  }
  if (book.majorVersion === 3) {
    const mods = children.filter((c) => localName(c) === 'meta' && c.getAttribute('property') === 'dcterms:modified' && !c.hasAttribute('refines'));
    if (mods.length === 0) ctx.add('OPF-020', 'error', 'package', 'EPUB 3 requires a dcterms:modified date', { path, fix: 'opf.modified' });
    else if (mods.length > 1) ctx.add('OPF-020', 'error', 'package', 'There must be exactly one dcterms:modified', { path, fix: 'opf.modified' });
    else if (!MODIFIED.test(textContent(mods[0]))) ctx.add('OPF-021', 'error', 'package', `dcterms:modified "${textContent(mods[0])}" must be CCYY-MM-DDThh:mm:ssZ`, { path, line: lineOf(mods[0]), fix: 'opf.modified' });

    // refines must point to existing ids
    const ids = new Set<string>();
    walkElements(book.opfDoc, (el) => {
      const id = el.getAttribute('id');
      if (id) ids.add(id);
    });
    for (const c of children) {
      const r = c.getAttribute('refines');
      if (r && !ids.has(r.replace(/^#/, ''))) ctx.add('OPF-022', 'error', 'package', `<meta refines="${r}"> points to an id that does not exist`, { path, line: lineOf(c), fix: 'opf.remove-dangling-refines' });
    }
    // Reserved prefix redeclaration
    const prefix = pkg.getAttribute('prefix') ?? '';
    for (const m of prefix.matchAll(/([a-zA-Z_][\w.-]*):\s*(\S+)/g)) {
      if (['dcterms', 'marc', 'media', 'onix', 'rendition', 'schema', 'xsd', 'a11y', 'msv', 'prism'].includes(m[1])) {
        ctx.add('OPF-023', 'warning', 'package', `The reserved prefix "${m[1]}" should not be redeclared`, { path });
      }
    }
  }

  if (!book.metadata.creators.length) ctx.add('OPF-024', 'warning', 'package', 'No author (dc:creator) is given', { path });
  if (!book.metadata.description) ctx.add('OPF-025', 'info', 'package', 'No description (dc:description) is given', { path });

  // Cover
  const coverMeta = children.find((c) => localName(c) === 'meta' && c.getAttribute('name') === 'cover');
  if (coverMeta) {
    const content = coverMeta.getAttribute('content') ?? '';
    const item = book.manifest.find((m) => m.id === content);
    if (!item) ctx.add('OPF-026', 'warning', 'package', `<meta name="cover"> points to "${content}", which is not a manifest id`, { path, line: lineOf(coverMeta), fix: 'opf.cover' });
    else if (!isImageType(item.mediaType)) ctx.add('OPF-026', 'warning', 'package', `<meta name="cover"> points to "${content}", which is not an image`, { path, fix: 'opf.cover' });
  }
  if (!book.metadata.coverImageId) ctx.add('OPF-027', 'info', 'package', 'No cover image is declared', { path, fix: 'opf.cover' });
  else if (book.majorVersion === 3 && !book.manifest.some((m) => m.properties.includes('cover-image'))) {
    ctx.add('OPF-028', 'warning', 'compatibility', 'The cover image is declared only the EPUB 2 way; add properties="cover-image" for EPUB 3 readers', { path, fix: 'opf.cover' });
  }

  // Guide (EPUB 2) references
  for (const g of book.guide) {
    const p = g.href.split('#')[0];
    if (p && !book.container.has(p)) ctx.add('OPF-029', 'warning', 'package', `<guide> reference "${g.type}" points to missing "${p}"`, { path, fix: 'opf.guide' });
  }
}

function checkManifest(ctx: Ctx, book: EpubBook): void {
  const path = book.opfPath;
  const ids = new Map<string, number>();
  const hrefs = new Map<string, string>();
  for (const m of book.manifest) {
    const loc = { path, line: m.line };
    if (!m.id) ctx.add('OPF-031', 'error', 'package', `Manifest item "${m.href}" has no id`, { ...loc, fix: 'opf.dedupe-manifest-id' });
    else {
      if (!NCNAME.test(m.id)) ctx.add('OPF-032', 'error', 'package', `Manifest id "${m.id}" is not a valid XML id`, { ...loc, fix: 'opf.fix-ids', data: { id: m.id } });
      ids.set(m.id, (ids.get(m.id) ?? 0) + 1);
    }
    if (!m.href) {
      ctx.add('OPF-033', 'error', 'package', `Manifest item "${m.id}" has no href`, { ...loc, fix: 'opf.remove-missing-item', data: { id: m.id } });
      continue;
    }
    if (!m.mediaType) ctx.add('OPF-034', 'error', 'package', `Manifest item "${m.id}" has no media-type`, { ...loc, fix: 'opf.media-type', data: { id: m.id } });
    const ph = parseHref(m.href);
    if (ph.external) {
      const remoteOk = /^(audio|video)\//.test(m.mediaType) || /font/.test(m.mediaType);
      ctx.add('OPF-035', remoteOk ? 'info' : 'error', 'package', `Manifest item "${m.id}" is a remote resource (${m.href})${remoteOk ? '' : '; only audio, video and fonts may be remote'}`, loc);
      continue;
    }
    if (!m.path) {
      ctx.add('OPF-036', 'error', 'package', `Manifest href "${m.href}" points outside the container`, { ...loc, fix: 'opf.remove-missing-item', data: { id: m.id } });
      continue;
    }
    const prev = hrefs.get(m.path);
    if (prev !== undefined) ctx.add('OPF-037', 'error', 'package', `"${m.path}" is declared twice in the manifest (ids "${prev}" and "${m.id}")`, { ...loc, fix: 'opf.dedupe-manifest-href', data: { id: m.id, keep: prev } });
    else hrefs.set(m.path, m.id);
    if (!book.container.has(m.path)) {
      const ci = book.container.findCaseInsensitive(m.path);
      const inSpine = book.spine.some((s) => s.idref === m.id);
      if (ci) ctx.add('OPF-038', 'error', 'package', `Manifest href "${m.href}" does not match the file name's letter case ("${ci}")`, { ...loc, fix: 'opf.fix-href-case', data: { id: m.id, actual: ci } });
      else ctx.add('OPF-039', 'error', 'package', `Manifest item "${m.id}" points to "${m.path}", which does not exist`, { ...loc, fix: inSpine ? 'opf.remove-missing-spine-item' : 'opf.remove-missing-item', data: { id: m.id, inSpine } });
      continue;
    }
    // Media type checks
    const expected = mediaTypeForPath(m.path);
    const upgraded = FONT_TYPE_UPGRADES[m.mediaType];
    if (upgraded) {
      ctx.add('OPF-041', 'info', 'package', `Media type "${m.mediaType}" of "${m.path}" is outdated; use "${upgraded}"`, { ...loc, fix: 'opf.media-type', data: { id: m.id, value: upgraded } });
    } else if (isImageType(m.mediaType) || isImageType(expected ?? '')) {
      const info = imageInfo(book.container.get(m.path)!);
      if (info && info.mediaType !== m.mediaType) {
        ctx.add('OPF-042', 'error', 'package', `"${m.path}" is declared as ${m.mediaType} but is actually ${info.mediaType}`, { ...loc, fix: 'opf.media-type', data: { id: m.id, value: info.mediaType } });
      }
    } else if (expected && m.mediaType && expected !== m.mediaType && !(expected === 'application/xhtml+xml' && m.mediaType === 'text/html')) {
      if (!(m.mediaType === 'application/x-dtbncx+xml' || expected === 'application/xml')) {
        ctx.add('OPF-042', 'warning', 'package', `"${m.path}" has media-type "${m.mediaType}"; its extension suggests "${expected}"`, { ...loc, fix: 'opf.media-type', data: { id: m.id, value: expected } });
      }
    }
    if (m.mediaType === 'text/html') ctx.add('OPF-042', 'error', 'package', `"${m.path}" must use media-type application/xhtml+xml, not text/html`, { ...loc, fix: 'opf.media-type', data: { id: m.id, value: 'application/xhtml+xml' } });
    // Non-core resources need a fallback when used as content
    if (m.mediaType && !CORE_MEDIA_TYPES.has(m.mediaType) && !m.fallback && /^(image|audio|video)\//.test(m.mediaType) && !['image/avif', 'image/jxl'].includes(m.mediaType)) {
      ctx.add('OPF-043', 'warning', 'compatibility', `"${m.path}" (${m.mediaType}) is not a core media type and has no fallback`, loc);
    }
    if (book.majorVersion === 3) {
      for (const p of m.properties) if (!MANIFEST_PROPS.has(p) && !p.includes(':')) ctx.add('OPF-044', 'error', 'package', `Unknown manifest property "${p}" on "${m.id}"`, { ...loc, fix: 'opf.properties', data: { id: m.id } });
    }
    if (m.fallback && !book.manifest.some((x) => x.id === m.fallback)) ctx.add('OPF-045', 'error', 'package', `Fallback "${m.fallback}" of "${m.id}" does not exist`, { ...loc, fix: 'opf.remove-bad-fallback', data: { id: m.id } });
  }
  for (const [id, n] of ids) if (n > 1) ctx.add('OPF-046', 'error', 'package', `Manifest id "${id}" is used ${n} times`, { path, fix: 'opf.dedupe-manifest-id', data: { id } });

  // Files in the container that the manifest does not list
  const declared = new Set(book.manifest.map((m) => m.path).filter(Boolean) as string[]);
  for (const p of book.container.paths()) {
    if (p === 'mimetype' || p.startsWith('META-INF/') || p === book.opfPath || declared.has(p)) continue;
    const name = p.split('/').pop() ?? '';
    if (p.startsWith('__MACOSX/') || name === '.DS_Store' || name === 'Thumbs.db') continue;
    ctx.add('OPF-047', 'warning', 'package', `"${p}" is in the container but not in the manifest`, { path: p, fix: 'opf.add-undeclared', data: { file: p } });
  }
  // nav
  if (book.majorVersion === 3) {
    const navs = book.manifest.filter((m) => m.properties.includes('nav'));
    if (navs.length === 0) ctx.add('NAV-001', 'error', 'navigation', 'EPUB 3 requires a navigation document (manifest item with properties="nav")', { path, fix: 'nav.generate' });
    else if (navs.length > 1) ctx.add('NAV-002', 'error', 'navigation', 'Only one manifest item may have the "nav" property', { path, fix: 'nav.dedupe' });
    else if (navs[0].mediaType !== 'application/xhtml+xml') ctx.add('NAV-003', 'error', 'navigation', 'The navigation document must be XHTML', { path });
    const covers = book.manifest.filter((m) => m.properties.includes('cover-image'));
    if (covers.length > 1) ctx.add('OPF-048', 'error', 'package', 'Only one manifest item may have the "cover-image" property', { path, fix: 'opf.cover' });
    for (const c of covers) if (!isImageType(c.mediaType)) ctx.add('OPF-048', 'error', 'package', `cover-image "${c.id}" is not an image`, { path, fix: 'opf.cover' });
  }
}

function checkSpine(ctx: Ctx, book: EpubBook): void {
  const path = book.opfPath;
  if (book.spine.length === 0) {
    ctx.add('OPF-050', 'critical', 'package', 'The spine is empty: the book has no reading order', { path, fix: 'opf.rebuild-spine' });
    return;
  }
  const seen = new Set<string>();
  let linear = 0;
  for (const s of book.spine) {
    const loc = { path, line: s.line };
    if (seen.has(s.idref)) ctx.add('OPF-051', 'error', 'package', `Spine references "${s.idref}" more than once`, { ...loc, fix: 'opf.dedupe-itemref', data: { idref: s.idref } });
    seen.add(s.idref);
    const m = book.manifest.find((x) => x.id === s.idref);
    if (!m) {
      ctx.add('OPF-052', 'error', 'package', `Spine itemref "${s.idref}" has no manifest item`, { ...loc, fix: 'opf.remove-bad-itemref', data: { idref: s.idref } });
      continue;
    }
    if (s.linear) linear++;
    if (m.mediaType !== 'application/xhtml+xml' && m.mediaType !== 'image/svg+xml' && !(book.majorVersion === 2 && m.mediaType === 'application/x-dtbook+xml')) {
      if (!m.fallback) ctx.add('OPF-053', 'error', 'package', `Spine item "${s.idref}" (${m.mediaType}) is not a content document and has no fallback`, { ...loc, fix: 'opf.remove-bad-itemref', data: { idref: s.idref } });
    }
    for (const p of s.properties) {
      if (!/^(page-spread-(left|right|center)|rendition:[\w-]+)$/.test(p)) ctx.add('OPF-054', 'error', 'package', `Unknown spine property "${p}"`, { ...loc, fix: 'opf.properties' });
    }
  }
  if (linear === 0) ctx.add('OPF-055', 'error', 'package', 'All spine items are non-linear; at least one must be linear', { path, fix: 'opf.linear' });
  if (book.majorVersion === 2) {
    if (!book.spineToc) ctx.add('NCX-001', 'error', 'navigation', 'EPUB 2 requires <spine toc="…"> pointing to the NCX', { path, fix: 'ncx.generate' });
    else if (!book.manifest.some((m) => m.id === book.spineToc)) ctx.add('NCX-001', 'error', 'navigation', `<spine toc="${book.spineToc}"> points to a missing manifest item`, { path, fix: 'ncx.generate' });
  } else if (book.spineToc && !book.manifest.some((m) => m.id === book.spineToc)) {
    ctx.add('NCX-001', 'error', 'navigation', `<spine toc="${book.spineToc}"> points to a missing manifest item`, { path, fix: 'ncx.remove-toc-attr' });
  }
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

function checkNavigation(ctx: Ctx, book: EpubBook): void {
  if (book.navPath) {
    const src = book.container.text(book.navPath) ?? '';
    const { doc, problems } = parseXml(src, { mode: 'xhtml' });
    if (!doc) {
      ctx.add('NAV-004', 'error', 'navigation', `The navigation document is not well-formed: ${problems[0]?.message ?? ''}`, { path: book.navPath, line: problems[0]?.line, fix: 'nav.generate' });
    } else {
      const navs = descendantsByName(doc, 'nav');
      const toc = navs.find((n) => (n.getAttributeNS(NS.epub, 'type') ?? n.getAttribute('epub:type') ?? '').split(/\s+/).includes('toc'));
      if (!toc) ctx.add('NAV-005', 'error', 'navigation', 'The navigation document has no <nav epub:type="toc">', { path: book.navPath, fix: 'nav.generate' });
      else if (!firstChildByName(toc, 'ol')) ctx.add('NAV-006', 'error', 'navigation', 'The toc <nav> must contain an <ol>', { path: book.navPath, fix: 'nav.generate' });
      // Every <li> needs an <a> or <span> child with text; <span> leaves need nested <ol>
      for (const li of descendantsByName(doc, 'li')) {
        const a = firstChildByName(li, 'a');
        const span = firstChildByName(li, 'span');
        if (!a && !span) ctx.add('NAV-007', 'error', 'navigation', 'A navigation <li> needs an <a> or <span> label', { path: book.navPath, line: lineOf(li), fix: 'nav.generate' });
        else if (!textContent(a ?? span) && !descendantsByName(a ?? span!, 'img').length) ctx.add('NAV-008', 'error', 'navigation', 'A navigation entry has an empty label', { path: book.navPath, line: lineOf(li), fix: 'nav.generate' });
        if (span && !a && !firstChildByName(li, 'ol')) ctx.add('NAV-009', 'error', 'navigation', 'A <span> heading in the navigation must be followed by a nested <ol>', { path: book.navPath, line: lineOf(li), fix: 'nav.generate' });
      }
    }
  }
  const checkEntries = (entries: typeof book.toc, source: 'nav' | 'ncx') => {
    const path = source === 'nav' ? book.navPath : book.ncxPath;
    for (const e of entries) {
      if (e.href && !/^[a-z][a-z0-9+.-]*:/i.test(e.href)) {
        const [p, frag] = e.href.split('#');
        if (p && !book.container.has(p)) ctx.add(source === 'nav' ? 'NAV-010' : 'NCX-003', 'error', 'navigation', `Table of contents entry "${e.label}" points to missing "${p}"`, { path, fix: source === 'nav' ? 'nav.generate' : 'ncx.generate', data: { href: e.href } });
        else if (p && frag) {
          const ids = idsOf(book, p);
          if (ids && !ids.has(frag)) ctx.add(source === 'nav' ? 'NAV-011' : 'NCX-004', source === 'nav' ? 'error' : 'warning', 'navigation', `Table of contents entry "${e.label}" points to "#${frag}", which does not exist in "${p}"`, { path, fix: source === 'nav' ? 'xhtml.broken-fragment' : undefined });
        }
      }
      checkEntries(e.children, source);
    }
  };
  if (book.navPath) checkEntries(book.toc, 'nav');
  if (book.ncxPath) {
    const src = book.container.text(book.ncxPath) ?? '';
    const { doc, problems } = parseXml(src);
    if (!doc) ctx.add('NCX-002', 'error', 'navigation', `The NCX is not well-formed: ${problems[0]?.message ?? ''}`, { path: book.ncxPath, fix: 'ncx.generate' });
    else {
      const uidMeta = descendantsByName(doc, 'meta').find((m) => m.getAttribute('name') === 'dtb:uid');
      const uid = uidMeta?.getAttribute('content')?.trim();
      if (book.metadata.uniqueIdentifier && uid !== undefined && uid !== book.metadata.uniqueIdentifier.trim()) {
        ctx.add('NCX-005', 'error', 'navigation', `The NCX dtb:uid "${uid}" does not match the package unique identifier "${book.metadata.uniqueIdentifier}"`, { path: book.ncxPath, fix: 'ncx.uid' });
      }
      if (!book.navPath) {
        // Read NCX entries for link checks when nav is absent (EPUB 2)
        checkEntries(book.toc, 'ncx');
      }
      for (const t of descendantsByName(doc, 'text')) if (!textContent(t)) ctx.add('NCX-006', 'warning', 'navigation', 'An NCX navLabel is empty', { path: book.ncxPath, line: lineOf(t) });
      // playOrder: starts at 1, no gaps, equal values only for the same target.
      const points = [...descendantsByName(doc, 'navPoint'), ...descendantsByName(doc, 'pageTarget'), ...descendantsByName(doc, 'navTarget')]
        .map((p) => ({ order: Number(p.getAttribute('playOrder')), src: firstChildByName(p, 'content')?.getAttribute('src') ?? '', line: lineOf(p) }))
        .filter((p) => Number.isInteger(p.order));
      if (points.length) {
        const values = [...new Set(points.map((p) => p.order))].sort((a, b) => a - b);
        const bySrc = new Map<number, string>();
        const clash = points.find((p) => (bySrc.has(p.order) ? bySrc.get(p.order) !== p.src : (bySrc.set(p.order, p.src), false)));
        if (values[0] !== 1 || values[values.length - 1] !== values.length || clash) {
          ctx.add('NCX-007', 'error', 'navigation', clash ? `Two NCX entries share playOrder ${clash.order} but point to different places` : 'NCX playOrder values must start at 1 and have no gaps', { path: book.ncxPath, line: clash?.line, fix: 'ncx.generate' });
        }
      }
    }
  }
  if (book.toc.length === 0 && (book.navPath || book.ncxPath)) ctx.add('NAV-012', 'warning', 'navigation', 'The table of contents is empty', { path: book.navPath ?? book.ncxPath, fix: 'nav.generate' });

  // TOC order vs spine order
  const spinePaths = book.spine.map((s) => book.manifest.find((m) => m.id === s.idref)?.path).filter(Boolean) as string[];
  const flat: string[] = [];
  const flatten = (es: typeof book.toc) => {
    for (const e of es) {
      const p = e.href.split('#')[0];
      if (p) flat.push(p);
      flatten(e.children);
    }
  };
  flatten(book.toc);
  let last = -1;
  let outOfOrder = 0;
  for (const p of flat) {
    const idx = spinePaths.indexOf(p);
    if (idx < 0) continue;
    if (idx < last) outOfOrder++;
    last = Math.max(last, idx);
  }
  if (outOfOrder > 0) ctx.add('NAV-013', 'warning', 'navigation', `The table of contents lists ${outOfOrder} entr${outOfOrder === 1 ? 'y' : 'ies'} out of reading order`, { path: book.navPath ?? book.ncxPath });
  for (const p of flat) {
    const m = book.manifest.find((x) => x.path === p);
    if (m && !book.spine.some((s) => s.idref === m.id)) {
      ctx.add('NAV-014', 'error', 'navigation', `The table of contents links to "${p}", which is not in the spine`, { path: book.navPath ?? book.ncxPath, fix: 'opf.add-to-spine', data: { id: m.id } });
    }
  }
}

const idCache = new WeakMap<EpubBook, Map<string, Set<string> | null>>();
function idsOf(book: EpubBook, path: string): Set<string> | null {
  let cache = idCache.get(book);
  if (!cache) idCache.set(book, (cache = new Map()));
  if (cache.has(path)) return cache.get(path)!;
  const src = book.container.text(path);
  let ids: Set<string> | null = null;
  if (src !== undefined) {
    ids = new Set();
    for (const m of src.matchAll(/\s(?:id|xml:id|name)\s*=\s*["']([^"']+)["']/g)) ids.add(m[1]);
  }
  cache.set(path, ids);
  return ids;
}

// ---------------------------------------------------------------------------
// Content documents
// ---------------------------------------------------------------------------

function checkContentDocuments(ctx: Ctx, book: EpubBook, options: ValidateOptions): number {
  let words = 0;
  const spineIds = new Set(book.spine.map((s) => s.idref));
  for (const m of book.manifest) {
    if (m.mediaType !== 'application/xhtml+xml' || !m.path || !book.container.has(m.path)) continue;
    const bytes = book.container.get(m.path)!;
    const path = m.path;
    if (!isValidUtf8(bytes)) {
      const dec = decodeText(bytes);
      if (!dec.encoding.startsWith('utf-16')) ctx.add('XHT-001', 'error', 'content', `"${path}" is not UTF-8 (looks like ${dec.encoding})`, { path, fix: 'xhtml.encoding' });
    }
    const src = decodeText(bytes).text;
    // Declared encoding must be UTF-8/16
    const declEnc = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)/i.exec(src.slice(0, 200));
    if (declEnc && !/^utf-(8|16)$/i.test(declEnc[1])) ctx.add('XHT-001', 'error', 'content', `"${path}" declares encoding "${declEnc[1]}"; EPUB requires UTF-8 or UTF-16`, { path, fix: 'xhtml.encoding' });

    // Undeclared entities (EPUB 3 has no DTD; EPUB 2 XHTML 1.1 DTD covers the HTML set)
    const hasDtd = /<!DOCTYPE[^>]*XHTML 1\.[01]/i.test(src.slice(0, 600));
    const ents = new Set<string>();
    for (const em of src.matchAll(/&([a-zA-Z][a-zA-Z0-9]*);/g)) if (!XML_ENTITIES.has(em[1])) ents.add(em[1]);
    if (ents.size && !(book.majorVersion === 2 && hasDtd)) {
      ctx.add('XHT-002', 'error', 'content', `"${path}" uses undeclared entities: ${[...ents].slice(0, 6).map((e) => `&${e};`).join(' ')}${ents.size > 6 ? ' …' : ''}`, { path, fix: 'xhtml.entities' });
    }
    const { doc, problems } = parseXml(src, { mode: 'xhtml' });
    const fatal = problems.find((p) => p.level === 'fatal');
    if (!doc || fatal) {
      ctx.add('XHT-003', 'error', 'content', `"${path}" is not well-formed XML: ${fatal?.message ?? problems[0]?.message ?? 'parse error'}`, { path, line: fatal?.line, column: fatal?.column, fix: 'xhtml.reparse' });
      continue;
    }
    for (const p of problems) {
      if (p.level === 'error' && !/entity not found/i.test(p.message)) ctx.add('XHT-004', 'warning', 'content', `"${path}": ${p.message}`, { path, line: p.line, column: p.column });
    }
    const root = doc.documentElement;
    if (localName(root) !== 'html') {
      ctx.add('XHT-005', 'error', 'content', `"${path}" root element is <${root.nodeName}>, expected <html>`, { path });
      continue;
    }
    if (root.namespaceURI !== NS.xhtml) ctx.add('XHT-006', 'error', 'content', `"${path}" <html> is not in the XHTML namespace`, { path, fix: 'xhtml.namespace' });
    if (book.majorVersion === 3 && /<!DOCTYPE\s+html\s+PUBLIC/i.test(src.slice(0, 600))) {
      ctx.add('XHT-007', 'info', 'content', `"${path}" uses an XHTML 1.1 doctype; EPUB 3 content documents use <!DOCTYPE html>`, { path, fix: 'xhtml.doctype' });
    }
    const head = firstChildByName(root, 'head');
    const body = firstChildByName(root, 'body');
    if (!head) ctx.add('XHT-008', 'error', 'content', `"${path}" has no <head>`, { path, fix: 'xhtml.reparse' });
    else {
      const title = firstChildByName(head, 'title');
      if (!title) ctx.add('XHT-009', book.majorVersion === 2 ? 'error' : 'warning', 'content', `"${path}" has no <title>`, { path, fix: 'xhtml.title' });
      else if (!textContent(title)) ctx.add('XHT-009', 'warning', 'accessibility', `"${path}" has an empty <title>`, { path, fix: 'xhtml.title' });
    }
    if (!body) ctx.add('XHT-010', 'error', 'content', `"${path}" has no <body>`, { path, fix: 'xhtml.reparse' });
    const lang = root.getAttribute('lang') || root.getAttributeNS(NS.xml, 'lang') || root.getAttribute('xml:lang');
    if (!lang) ctx.add('ACC-001', 'warning', 'accessibility', `"${path}" does not declare its language (lang / xml:lang on <html>)`, { path, fix: 'xhtml.lang' });
    else if (!LANG_TAG.test(lang)) ctx.add('XHT-011', 'error', 'content', `"${path}" has an invalid language tag "${lang}"`, { path, fix: 'xhtml.lang' });

    if (/\sepub:type\s*=/.test(src) && !/xmlns:epub\s*=\s*["']http:\/\/www\.idpf\.org\/2007\/ops["']/.test(src)) {
      ctx.add('XHT-012', 'error', 'content', `"${path}" uses epub:type without declaring the epub namespace`, { path, fix: 'xhtml.epub-ns' });
    }

    // Element walk
    const ids = new Map<string, number>();
    let hasScript = false;
    let hasSvg = false;
    let hasMath = false;
    let hasRemote = false;
    let headings = 0;
    const obsolete = new Set<string>();
    walkElements(root, (el) => {
      const name = localName(el);
      const loc = { path, line: lineOf(el), column: columnOf(el) };
      const id = el.getAttribute('id');
      if (id !== null) {
        ids.set(id, (ids.get(id) ?? 0) + 1);
        if (!NCNAME.test(id)) ctx.add('XHT-013', 'error', 'content', `Invalid id "${id}" (ids must start with a letter or "_" and contain no spaces)`, { ...loc, fix: 'xhtml.ids' });
      }
      if (/^h[1-6]$/.test(name)) headings++;
      if (name !== 'img' && /(^|\s)doc-cover(\s|$)/.test(el.getAttribute('role') ?? '')) ctx.add('XHT-029', 'error', 'accessibility', `role="doc-cover" is only allowed on <img> (found on <${name}>)`, { ...loc, fix: 'xhtml.roles' });
      if (el.namespaceURI === NS.xhtml && OBSOLETE_ELEMENTS.has(name)) obsolete.add(name);
      if (name === 'script') hasScript = true;
      if (el.namespaceURI === NS.svg && name === 'svg') hasSvg = true;
      if (el.namespaceURI === NS.mathml && name === 'math') hasMath = true;
      for (let i = 0; i < el.attributes.length; i++) {
        const a = el.attributes[i];
        if (/^on[a-z]+$/i.test(a.name)) {
          hasScript = true;
          ctx.add('SEC-010', 'warning', 'security', `Event handler attribute "${a.name}" on <${name}>; LibrePub never executes book scripts`, loc);
        }
        if (/^(href|src|xlink:href)$/i.test(a.name) && /^\s*javascript:/i.test(a.value)) ctx.add('SEC-011', 'warning', 'security', `javascript: URL in <${name}>`, loc);
      }
      if (el.namespaceURI === NS.xhtml && name === 'img') {
        if (!el.hasAttribute('alt')) ctx.add('ACC-002', 'warning', 'accessibility', `<img> without alt text (${el.getAttribute('src') ?? ''})`, { ...loc, fix: 'xhtml.img-alt' });
      }
      // References
      const refAttrs: [string, 'link' | 'resource'][] = [];
      if (name === 'a' || name === 'area') refAttrs.push(['href', 'link']);
      if (name === 'img' || name === 'audio' || name === 'video' || name === 'source' || name === 'track' || name === 'embed' || name === 'iframe' || name === 'script') refAttrs.push(['src', 'resource']);
      if (name === 'link') refAttrs.push(['href', 'resource']);
      if (name === 'object') refAttrs.push(['data', 'resource']);
      if (name === 'image' || (name === 'use' && el.namespaceURI === NS.svg)) refAttrs.push(['xlink:href', 'resource'], ['href', 'resource']);
      for (const [an, kind] of refAttrs) {
        const v = an === 'xlink:href' ? el.getAttributeNS(NS.xlink, 'href') || el.getAttribute('xlink:href') : el.getAttribute(an);
        if (!v) continue;
        const ph = parseHref(v);
        if (ph.external) {
          if (kind === 'resource' && (ph.scheme === 'http' || ph.scheme === 'https' || ph.scheme === null)) {
            hasRemote = true;
            const okRemote = name === 'audio' || name === 'video' || name === 'source';
            ctx.add('XHT-020', okRemote ? 'warning' : 'error', 'content', `Remote resource "${v}" in <${name}>${okRemote ? '' : '; only audio and video may be remote'}`, loc);
          }
          if (kind === 'link' && ph.scheme && !['http', 'https', 'mailto', 'tel', 'ftp', 'data', 'urn', 'doi', 'isbn', 'epubcfi', 'javascript'].includes(ph.scheme)) {
            ctx.add('XHT-021', 'info', 'content', `Link uses unusual scheme "${ph.scheme}:"`, loc);
          }
          continue;
        }
        if (!ph.path) {
          if (ph.fragment && kind === 'link' && !(ids.has(ph.fragment) || (idsOf(book, path)?.has(ph.fragment) ?? true))) {
            ctx.add('XHT-022', 'warning', 'content', `Link to "#${ph.fragment}", which does not exist in this document`, loc);
          }
          continue;
        }
        const target = resolve(path, ph.path);
        if (!target) {
          ctx.add('XHT-023', 'error', 'content', `Reference "${v}" points outside the container`, { ...loc, fix: 'xhtml.broken-link', data: { href: v } });
          continue;
        }
        if (!book.container.has(target)) {
          const ci = book.container.findCaseInsensitive(target);
          ctx.add('XHT-024', 'error', 'content', ci ? `Reference "${v}" has the wrong letter case (file is "${ci}")` : `Reference "${v}" points to "${target}", which does not exist`, { ...loc, fix: ci ? 'xhtml.fix-ref-case' : kind === 'link' ? 'xhtml.broken-link' : 'xhtml.broken-resource', data: { href: v, actual: ci } });
          continue;
        }
        const tm = book.manifest.find((x) => x.path === target);
        if (!tm) ctx.add('XHT-025', 'error', 'content', `"${target}" is referenced but not declared in the manifest`, { ...loc, fix: 'opf.add-undeclared', data: { file: target } });
        else if (kind === 'link' && tm.mediaType === 'application/xhtml+xml' && !spineIds.has(tm.id)) {
          ctx.add('XHT-026', 'error', 'content', `Hyperlink to "${target}", which is not in the spine`, { ...loc, fix: 'opf.add-to-spine', data: { id: tm.id } });
        }
        if (ph.fragment && kind === 'link') {
          const tids = idsOf(book, target);
          if (tids && !tids.has(ph.fragment) && !/^(epubcfi|page)/.test(ph.fragment)) ctx.add('XHT-027', 'error', 'content', `Fragment "#${ph.fragment}" does not exist in "${target}"`, { ...loc, fix: 'xhtml.broken-fragment', data: { href: v } });
        }
      }
      return true;
    });
    for (const [id, n] of ids) if (n > 1) ctx.add('XHT-014', 'error', 'content', `Duplicate id "${id}" (${n}×) in "${path}"`, { path, fix: 'xhtml.ids' });
    if (obsolete.size) {
      // Not in the EPUB 3 (HTML) or XHTML 1.1 schema: an error, as in EPUBCheck.
      const invalid = [...obsolete].some((e) => book.majorVersion !== 2 || !XHTML11_ALLOWED.has(e));
      ctx.add('XHT-015', invalid ? 'error' : 'warning', 'content', `"${path}" uses obsolete HTML elements: ${[...obsolete].map((e) => `<${e}>`).join(', ')}`, { path, fix: 'xhtml.obsolete' });
    }
    if (book.majorVersion === 2 && /<!DOCTYPE\s+html\s*>/i.test(src)) {
      ctx.add('XHT-028', 'error', 'content', `"${path}" uses the HTML5 doctype; EPUB 2 content documents use the XHTML 1.1 doctype`, { path, fix: 'xhtml.doctype' });
    }
    // Inline <style> url() and style attributes referencing files
    if (book.majorVersion === 3) {
      const needs: [boolean, string][] = [
        [hasScript, 'scripted'],
        [hasSvg, 'svg'],
        [hasMath, 'mathml'],
        [hasRemote, 'remote-resources'],
      ];
      for (const [has, prop] of needs) {
        if (has && !m.properties.includes(prop)) ctx.add('OPF-060', 'error', 'package', `"${path}" contains ${prop === 'remote-resources' ? 'remote resources' : prop === 'scripted' ? 'scripts' : prop.toUpperCase()} but its manifest item lacks properties="${prop}"`, { path: book.opfPath, fix: 'opf.properties', data: { id: m.id } });
        if (!has && m.properties.includes(prop)) ctx.add('OPF-061', 'error', 'package', `Manifest item "${m.id}" declares "${prop}" but "${path}" contains none`, { path: book.opfPath, fix: 'opf.properties', data: { id: m.id } });
      }
    }
    if (hasScript) ctx.add('SEC-012', 'info', 'security', `"${path}" contains scripts; LibrePub previews books with scripts disabled`, { path });
    if (spineIds.has(m.id) && headings === 0 && body && textContent(body).length > 2000) {
      ctx.add('ACC-003', 'info', 'accessibility', `"${path}" has a lot of text but no headings`, { path });
    }
    if (!options.fast && body) words += countWords(textContent(body));
  }
  return words;
}

export function countWords(s: string): number {
  const m = s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return m ? m.length : 0;
}

// ---------------------------------------------------------------------------
// Stylesheets
// ---------------------------------------------------------------------------

function checkStylesheets(ctx: Ctx, book: EpubBook): void {
  for (const m of book.manifest) {
    if (m.mediaType !== 'text/css' || !m.path || !book.container.has(m.path)) continue;
    const path = m.path;
    const bytes = book.container.get(path)!;
    if (!isValidUtf8(bytes)) ctx.add('CSS-001', 'warning', 'style', `"${path}" is not UTF-8`, { path, fix: 'css.encoding' });
    const src = decodeText(bytes).text;
    const scan = scanCss(src);
    if (scan.charset && scan.charset !== 'utf-8') ctx.add('CSS-001', 'warning', 'style', `"${path}" declares @charset "${scan.charset}"`, { path, fix: 'css.encoding' });
    for (const p of scan.problems.slice(0, 5)) ctx.add('CSS-002', 'warning', 'style', `"${path}": ${p.message}`, { path, line: p.line });
    for (const r of scan.refs) {
      const ph = parseHref(r.url);
      if (ph.external) {
        if (ph.scheme === 'data') continue;
        ctx.add('CSS-003', r.kind === 'import' ? 'error' : 'warning', 'style', `Remote ${r.kind === 'import' ? '@import' : 'url()'} "${r.url}"`, { path, line: r.line });
        continue;
      }
      if (!ph.path) continue;
      const target = resolve(path, ph.path);
      if (!target || !book.container.has(target)) {
        ctx.add('CSS-004', 'error', 'style', `"${path}" references "${r.url}", which does not exist`, { path, line: r.line, fix: 'css.missing-refs', data: { url: r.url } });
      } else if (!book.manifest.some((x) => x.path === target)) {
        ctx.add('CSS-005', 'error', 'style', `"${target}" is referenced from CSS but not declared in the manifest`, { path, line: r.line, fix: 'opf.add-undeclared', data: { file: target } });
      }
    }
    for (const rule of flattenRules(scan.rules)) {
      if (rule.atRule) continue;
      for (const d of declarations(rule.body)) {
        if (d.prop === 'position' && /fixed/.test(d.value)) ctx.add('CSS-006', 'info', 'compatibility', `"${path}" uses position: fixed, which most reading systems ignore`, { path });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

function checkImages(ctx: Ctx, book: EpubBook): void {
  for (const m of book.manifest) {
    if (!isImageType(m.mediaType) || !m.path || !book.container.has(m.path)) continue;
    const data = book.container.get(m.path)!;
    const info = imageInfo(data);
    if (!info) {
      ctx.add('IMG-001', 'error', 'media', `"${m.path}" is not a recognisable image`, { path: m.path });
      continue;
    }
    if (info.width && info.height && info.width * info.height > 4096 * 4096) {
      ctx.add('IMG-002', 'warning', 'compatibility', `"${m.path}" is ${info.width}×${info.height} pixels; images over 16 megapixels fail on many e-readers`, { path: m.path });
    } else if (data.length > 5 * 1024 * 1024) {
      ctx.add('IMG-003', 'info', 'compatibility', `"${m.path}" is ${(data.length / 1024 / 1024).toFixed(1)} MB`, { path: m.path });
    }
    if (info.type === 'webp') ctx.add('IMG-004', 'info', 'compatibility', `"${m.path}" is WebP, which Kobo e-ink readers and Kindle do not display`, { path: m.path });
    if (extname(m.path) && mediaTypeForPath(m.path) && mediaTypeForPath(m.path) !== info.mediaType) {
      ctx.add('IMG-005', 'warning', 'media', `"${m.path}" has a ${extname(m.path)} extension but contains ${info.type.toUpperCase()} data`, { path: m.path });
    }
  }
}

// ---------------------------------------------------------------------------
// Accessibility metadata
// ---------------------------------------------------------------------------

function checkAccessibilityMetadata(ctx: Ctx, book: EpubBook): void {
  if (book.majorVersion !== 3) return;
  const meta = metadataElement(book.opfDoc);
  if (!meta) return;
  const props = new Set(metadataChildren(meta).map((c) => attr(c, 'property')).filter(Boolean) as string[]);
  const missing = ['schema:accessMode', 'schema:accessModeSufficient', 'schema:accessibilityFeature', 'schema:accessibilityHazard', 'schema:accessibilitySummary'].filter((p) => !props.has(p));
  if (missing.length) {
    ctx.add('ACC-010', 'info', 'accessibility', `Accessibility metadata is missing: ${missing.join(', ')}`, { path: book.opfPath, fix: 'acc.metadata' });
  }
}

export type { ManifestItem };
