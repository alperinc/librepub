import { Container } from './container.js';
import type { EpubBook, ManifestItem, SpineItem, TocEntry, GuideRef, DrmInfo, ParseIssue } from './model.js';
import { parseXml, NS, attr, attrNS, childrenByName, descendantsByName, elementChildren, firstChildByName, localName, textContent, lineOf } from '../xml/dom.js';
import { parseHref, resolve, dirname } from '../util/path.js';
import { readMetadata } from '../metadata/read.js';
import type { ReadZipOptions } from '../zip/zip.js';

export class EpubOpenError extends Error {
  constructor(message: string, readonly issues: ParseIssue[] = []) {
    super(message);
    this.name = 'EpubOpenError';
  }
}

export interface OpenEpubOptions extends ReadZipOptions {}

/** Escape bare ampersands and drop characters XML forbids. Used to salvage damaged OPF/NCX. */
export function salvageXml(source: string): string {
  return source
    .replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function parseWithSalvage(source: string, path: string, issues: ParseIssue[]): Document | null {
  const first = parseXml(source);
  if (first.doc && !first.problems.some((p) => p.level === 'error' || p.level === 'fatal')) return first.doc;
  const err = first.problems.find((p) => p.level === 'fatal' || p.level === 'error');
  const salvaged = salvageXml(source);
  const second = parseXml(salvaged);
  if (second.doc) {
    issues.push({ level: 'error', code: 'XML-SALVAGED', message: `${path} is not well-formed (${err?.message ?? 'parse error'}); it was read after escaping stray characters`, path, line: err?.line });
    return second.doc;
  }
  if (first.doc) {
    issues.push({ level: 'error', code: 'XML-NOT-WELL-FORMED', message: `${path}: ${err?.message ?? 'parse error'}`, path, line: err?.line });
    return first.doc;
  }
  issues.push({ level: 'critical', code: 'XML-UNPARSABLE', message: `${path} cannot be parsed: ${err?.message ?? 'unknown error'}`, path, line: err?.line });
  return null;
}

/** Locate the package document: container.xml first, then any .opf in the archive. */
export function findOpfPath(container: Container, issues: ParseIssue[]): string | null {
  const cxPath = container.has('META-INF/container.xml') ? 'META-INF/container.xml' : container.findCaseInsensitive('META-INF/container.xml');
  if (cxPath) {
    if (cxPath !== 'META-INF/container.xml') {
      issues.push({ level: 'error', code: 'OCF-CONTAINER-CASE', message: `container.xml found at "${cxPath}" with wrong letter case`, path: cxPath });
    }
    const doc = parseWithSalvage(container.text(cxPath) ?? '', cxPath, issues);
    if (doc) {
      const rootfiles = descendantsByName(doc, 'rootfile');
      const pkg = rootfiles.find((r) => (attr(r, 'media-type') ?? '').trim() === 'application/oebps-package+xml') ?? rootfiles[0];
      const fullPath = pkg ? attr(pkg, 'full-path') : null;
      if (fullPath) {
        const norm = resolve('', parseHref(fullPath).path);
        if (norm && container.has(norm)) return norm;
        const ci = norm ? container.findCaseInsensitive(norm) : undefined;
        if (ci) {
          issues.push({ level: 'error', code: 'OCF-ROOTFILE-CASE', message: `Package document "${fullPath}" exists only with different letter case ("${ci}")`, path: cxPath });
          return ci;
        }
        issues.push({ level: 'critical', code: 'OCF-ROOTFILE-MISSING', message: `container.xml points to "${fullPath}", which does not exist`, path: cxPath });
      } else {
        issues.push({ level: 'critical', code: 'OCF-NO-ROOTFILE', message: 'container.xml declares no package document', path: cxPath });
      }
    }
  } else {
    issues.push({ level: 'critical', code: 'OCF-CONTAINER-MISSING', message: 'META-INF/container.xml is missing' });
  }
  const opfs = container.paths().filter((p) => p.toLowerCase().endsWith('.opf'));
  if (opfs.length > 0) {
    issues.push({ level: 'warning', code: 'OCF-OPF-GUESSED', message: `Using "${opfs[0]}" as the package document`, path: opfs[0] });
    return opfs[0];
  }
  return null;
}

function splitProps(v: string | null): string[] {
  return (v ?? '').split(/\s+/).filter(Boolean);
}

function readManifest(pkg: Element, opfPath: string, issues: ParseIssue[]): ManifestItem[] {
  const manifest = firstChildByName(pkg, 'manifest') ?? descendantsByName(pkg, 'manifest')[0];
  if (!manifest) {
    issues.push({ level: 'critical', code: 'OPF-NO-MANIFEST', message: 'Package document has no <manifest>', path: opfPath });
    return [];
  }
  const out: ManifestItem[] = [];
  for (const it of childrenByName(manifest, 'item')) {
    const href = attr(it, 'href') ?? '';
    const ph = parseHref(href);
    const path = ph.external || !ph.path ? null : resolve(opfPath, ph.path);
    out.push({
      id: attr(it, 'id') ?? '',
      href,
      path,
      mediaType: (attr(it, 'media-type') ?? '').trim(),
      properties: splitProps(attr(it, 'properties')),
      fallback: attr(it, 'fallback') ?? undefined,
      mediaOverlay: attr(it, 'media-overlay') ?? undefined,
      line: lineOf(it),
    });
  }
  return out;
}

function readSpine(pkg: Element, opfPath: string, issues: ParseIssue[]): { spine: SpineItem[]; toc?: string; ppd?: string } {
  const spineEl = firstChildByName(pkg, 'spine') ?? descendantsByName(pkg, 'spine')[0];
  if (!spineEl) {
    issues.push({ level: 'critical', code: 'OPF-NO-SPINE', message: 'Package document has no <spine>', path: opfPath });
    return { spine: [] };
  }
  const spine = childrenByName(spineEl, 'itemref').map((ir) => ({
    idref: attr(ir, 'idref') ?? '',
    linear: (attr(ir, 'linear') ?? 'yes').trim() !== 'no',
    properties: splitProps(attr(ir, 'properties')),
    line: lineOf(ir),
  }));
  return { spine, toc: attr(spineEl, 'toc') ?? undefined, ppd: attr(spineEl, 'page-progression-direction') ?? undefined };
}

function readGuide(pkg: Element, opfPath: string): GuideRef[] {
  const g = firstChildByName(pkg, 'guide');
  if (!g) return [];
  return childrenByName(g, 'reference').map((r) => {
    const ph = parseHref(attr(r, 'href') ?? '');
    const p = ph.external ? ph.path : resolve(opfPath, ph.path) ?? ph.path;
    return { type: attr(r, 'type') ?? '', title: attr(r, 'title') ?? undefined, href: p + (ph.fragment ? `#${ph.fragment}` : '') };
  });
}

function hrefToPath(base: string, href: string): string {
  const ph = parseHref(href);
  if (ph.external) return href;
  const p = ph.path ? resolve(base, ph.path) ?? ph.path : base;
  return p + (ph.fragment ? `#${ph.fragment}` : '');
}

/** Parse the toc <nav> of an EPUB 3 navigation document. */
export function parseNavToc(doc: Document, navPath: string): TocEntry[] {
  const navs = descendantsByName(doc, 'nav');
  const toc =
    navs.find((n) => splitProps(attrNS(n, NS.epub, 'type') ?? attr(n, 'epub:type')).includes('toc')) ?? navs[0];
  if (!toc) return [];
  const ol = firstChildByName(toc, 'ol') ?? descendantsByName(toc, 'ol')[0];
  return ol ? readNavOl(ol, navPath) : [];
}

function readNavOl(ol: Element, base: string): TocEntry[] {
  const out: TocEntry[] = [];
  for (const li of childrenByName(ol, 'li')) {
    const a = firstChildByName(li, 'a') ?? firstChildByName(li, 'span');
    const sub = firstChildByName(li, 'ol');
    const href = a && localName(a) === 'a' ? attr(a, 'href') ?? '' : '';
    out.push({ label: textContent(a), href: href ? hrefToPath(base, href) : '', children: sub ? readNavOl(sub, base) : [] });
  }
  return out;
}

export function parseNcxToc(doc: Document, ncxPath: string): TocEntry[] {
  const navMap = descendantsByName(doc, 'navMap')[0];
  if (!navMap) return [];
  const read = (parent: Element): TocEntry[] =>
    childrenByName(parent, 'navPoint').map((np) => {
      const label = textContent(firstChildByName(firstChildByName(np, 'navLabel') ?? np, 'text'));
      const content = firstChildByName(np, 'content');
      const src = content ? attr(content, 'src') ?? '' : '';
      return { label, href: src ? hrefToPath(ncxPath, src) : '', children: read(np) };
    });
  return read(navMap);
}

const IDPF_OBFUSCATION = 'http://www.idpf.org/2008/embedding';
const ADOBE_OBFUSCATION = 'http://ns.adobe.com/pdf/enc#RC';

export function detectDrm(container: Container): DrmInfo {
  const info: DrmInfo = { protected: false, obfuscatedFonts: [], encryptedPaths: [] };
  if (container.has('META-INF/rights.xml')) {
    const t = container.text('META-INF/rights.xml') ?? '';
    info.protected = true;
    info.scheme = /adobe\.com\/adept/i.test(t) ? 'adobe-adept' : 'unknown';
  }
  if (container.has('META-INF/sinf.xml')) {
    info.protected = true;
    info.scheme = 'apple-fairplay';
  }
  if (container.has('META-INF/license.lcpl')) {
    info.protected = true;
    info.scheme = 'readium-lcp';
  }
  const enc = container.text('META-INF/encryption.xml');
  if (enc) {
    const { doc } = parseXml(enc);
    if (doc) {
      for (const ed of descendantsByName(doc, 'EncryptedData')) {
        const method = descendantsByName(ed, 'EncryptionMethod')[0];
        const alg = method ? attr(method, 'Algorithm') ?? '' : '';
        const ref = descendantsByName(ed, 'CipherReference')[0];
        const uri = ref ? attr(ref, 'URI') ?? '' : '';
        const p = resolve('', parseHref(uri).path) ?? uri;
        if (alg === IDPF_OBFUSCATION || alg === ADOBE_OBFUSCATION) info.obfuscatedFonts.push(p);
        else {
          info.encryptedPaths.push(p);
          info.protected = true;
          if (!info.scheme) info.scheme = /fairplay|apple/i.test(enc) ? 'apple-fairplay' : 'unknown';
        }
      }
    } else if (!info.protected) {
      info.protected = true;
      info.scheme = 'unknown';
    }
  }
  return info;
}

/** Re-read manifest, spine, metadata and TOC from the (possibly edited) OPF and container. */
export function reloadBook(container: Container, opfPath: string, opfDoc: Document, issues: ParseIssue[] = []): EpubBook {
  const pkg = opfDoc.documentElement;
  const version = (attr(pkg, 'version') ?? '').trim();
  const majorVersion: 2 | 3 = version.startsWith('3') ? 3 : version.startsWith('2') || version.startsWith('1') ? 2 : 3;
  if (localName(pkg) !== 'package') {
    issues.push({ level: 'critical', code: 'OPF-ROOT', message: `Package document root is <${pkg.nodeName}>, expected <package>`, path: opfPath });
  }
  const manifest = readManifest(pkg, opfPath, issues);
  const { spine, toc: spineToc, ppd } = readSpine(pkg, opfPath, issues);
  const metadata = readMetadata(opfDoc, manifest);
  const guide = readGuide(pkg, opfPath);

  let navPath: string | undefined;
  let ncxPath: string | undefined;
  let toc: TocEntry[] = [];
  const navItem = manifest.find((m) => m.properties.includes('nav'));
  if (navItem?.path && container.has(navItem.path)) {
    navPath = navItem.path;
    const { doc } = parseXml(container.text(navPath) ?? '', { mode: 'xhtml' });
    if (doc) toc = parseNavToc(doc, navPath);
  }
  const ncxItem =
    (spineToc ? manifest.find((m) => m.id === spineToc) : undefined) ??
    manifest.find((m) => m.mediaType === 'application/x-dtbncx+xml');
  if (ncxItem?.path && container.has(ncxItem.path)) {
    ncxPath = ncxItem.path;
    if (toc.length === 0) {
      const tx = container.text(ncxPath) ?? '';
      const { doc } = parseXml(salvageXml(tx));
      if (doc) toc = parseNcxToc(doc, ncxPath);
    }
  }

  return {
    container,
    opfPath,
    opfDoc,
    version,
    majorVersion,
    metadata,
    manifest,
    spine,
    spineToc,
    pageProgressionDirection: ppd,
    navPath,
    ncxPath,
    toc,
    guide,
    drm: detectDrm(container),
    issues,
  };
}

/** Open an EPUB from container bytes. Throws EpubOpenError when no package document can be read. */
export function openEpub(bytes: Uint8Array, options: OpenEpubOptions = {}): EpubBook {
  const { container, zip } = Container.fromZip(bytes, options);
  const book = openContainer(container);
  book.zip = zip;
  return book;
}

export function openContainer(container: Container): EpubBook {
  const issues: ParseIssue[] = [];
  const opfPath = findOpfPath(container, issues);
  if (!opfPath) throw new EpubOpenError('No package document (.opf) found; this is not a readable EPUB', issues);
  const opfDoc = parseWithSalvage(container.text(opfPath) ?? '', opfPath, issues);
  if (!opfDoc) throw new EpubOpenError(`The package document "${opfPath}" cannot be parsed`, issues);
  return reloadBook(container, opfPath, opfDoc, issues);
}

/** Directory of the package document ("OEBPS", "OPS", or ""). */
export function contentRoot(book: EpubBook): string {
  return dirname(book.opfPath);
}

export { elementChildren };
