/**
 * EPUB repair. Validation findings map to repair ids; each repair is either
 * "safe" (deterministic, cannot lose content, applied by default) or "risky"
 * (changes content or makes a guess, applied only with user approval).
 *
 * The original bytes are never modified: repairs run on a copy and the result
 * is validated again so the report shows before/after.
 */
import { decodeHTMLStrict } from 'entities/decode';
import { Container } from '../epub/container.js';
import { openContainer, reloadBook, findOpfPath, salvageXml } from '../epub/parse.js';
import type { EpubBook, ParseIssue, TocEntry } from '../epub/model.js';
import { readingOrder } from '../epub/model.js';
import { validateEpubBytes, validateBook } from '../validate/validate.js';
import type { Finding, ValidationReport } from '../validate/types.js';
import { readZip } from '../zip/zip.js';
import { parseXml, serializeDocument, NS, descendantsByName, localName, walkElements, textContent, firstChildByName, childrenByName, removeNode, escapeXml } from '../xml/dom.js';
import { htmlToXhtml } from '../xml/html.js';
import { metadataElement, metadataChildren } from '../metadata/read.js';
import { relative, resolve, parseHref, encodeHref, dirname, basename } from '../util/path.js';
import { mediaTypeForPath, FONT_TYPE_UPGRADES, isImageType } from '../util/mime.js';
import { decodeText, encodeUtf8 } from '../util/bytes.js';
import { imageInfo } from '../util/image-info.js';
import { buildNavDocument, buildNcx } from '../epub/nav.js';
import { tocFromContent } from '../epub/toc-from-content.js';
import { detectLanguage } from '../text/lang-detect.js';
import { uuid } from '../doc/model.js';
import { w3cDateTime, toNcName } from '../epub/build.js';
import { scanCss, flattenRules } from '../css/css.js';

export type Risk = 'safe' | 'risky';

export interface RepairPlanItem {
  id: string;
  risk: Risk;
  title: string;
  description: string;
  findings: Finding[];
}

export interface AppliedRepair {
  id: string;
  title: string;
  risk: Risk;
  changes: string[];
}

export interface RepairResult {
  bytes: Uint8Array;
  before: ValidationReport;
  after: ValidationReport;
  applied: AppliedRepair[];
  skipped: { id: string; title: string; risk: Risk; reason: string }[];
  /** Repairs that need approval and were not approved. */
  pending: RepairPlanItem[];
}

export interface RepairOptions {
  /** Which repairs to apply: "safe" (default), "all", or an explicit list of ids (safe ones are always included unless `onlyApproved`). */
  approve?: 'safe' | 'all' | string[];
  onlyApproved?: boolean;
  now?: Date;
}

interface RepairDef {
  id: string;
  risk: Risk;
  title: string;
  description: string;
  apply(rc: RepairContext, findings: Finding[]): string[];
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

class RepairContext {
  book!: EpubBook;
  constructor(readonly container: Container, readonly now: Date) {}

  get opfPath(): string {
    return this.book.opfPath;
  }
  get opf(): Document {
    return this.book.opfDoc;
  }
  open(): void {
    this.book = openContainer(this.container);
  }
  saveOpf(): void {
    this.container.set(this.opfPath, serializeDocument(this.opf));
    this.book = reloadBook(this.container, this.opfPath, this.opf, []);
  }
  metadata(): Element {
    let m = metadataElement(this.opf);
    if (!m) {
      m = this.opf.createElementNS(NS.opf, 'metadata');
      this.opf.documentElement.insertBefore(m, this.opf.documentElement.firstChild);
    }
    return m;
  }
  manifestEl(): Element {
    return firstChildByName(this.opf.documentElement, 'manifest') ?? descendantsByName(this.opf, 'manifest')[0];
  }
  spineEl(): Element {
    return firstChildByName(this.opf.documentElement, 'spine') ?? descendantsByName(this.opf, 'spine')[0];
  }
  itemEls(): Element[] {
    const m = this.manifestEl();
    return m ? childrenByName(m, 'item') : [];
  }
  itemrefEls(): Element[] {
    const s = this.spineEl();
    return s ? childrenByName(s, 'itemref') : [];
  }
  hrefFromOpf(path: string): string {
    return encodeHref(relative(this.opfPath, path));
  }
  uniqueId(base: string): string {
    const used = new Set<string>();
    walkElements(this.opf, (el) => {
      const id = el.getAttribute('id');
      if (id) used.add(id);
    });
    let id = toNcName(base);
    let n = 2;
    while (used.has(id)) id = `${toNcName(base)}-${n++}`;
    return id;
  }
  addManifestItem(path: string, mediaType: string, idBase: string, properties?: string): Element {
    const el = this.opf.createElementNS(NS.opf, 'item');
    el.setAttribute('id', this.uniqueId(idBase));
    el.setAttribute('href', this.hrefFromOpf(path));
    el.setAttribute('media-type', mediaType);
    if (properties) el.setAttribute('properties', properties);
    this.manifestEl().appendChild(el);
    return el;
  }
  xhtmlPaths(): string[] {
    return this.book.manifest.filter((m) => m.mediaType === 'application/xhtml+xml' && m.path && this.container.has(m.path)).map((m) => m.path!);
  }
  /** Edit a content document through the DOM. Returns true when saved. */
  editXhtml(path: string, fn: (doc: Document) => boolean): boolean {
    const src = this.container.text(path);
    if (src === undefined) return false;
    const { doc } = parseXml(src, { mode: 'xhtml' });
    if (!doc) return false;
    if (!fn(doc)) return false;
    const hadDecl = /^\s*<\?xml/.test(src);
    let out = serializeDocument(doc, true);
    if (!hadDecl && !out.startsWith('<?xml')) out = out;
    this.container.set(path, out);
    return true;
  }
  language(): string | undefined {
    return this.book.metadata.languages[0];
  }
}

function setText(el: Element, text: string): void {
  while (el.firstChild) el.removeChild(el.firstChild);
  el.appendChild(el.ownerDocument.createTextNode(text));
}

function dcChildren(rc: RepairContext, name: string): Element[] {
  return metadataChildren(rc.metadata()).filter((c) => localName(c) === name && (c.namespaceURI === NS.dc || c.nodeName.startsWith('dc:')));
}

function addDc(rc: RepairContext, name: string, value: string, id?: string): Element {
  const el = rc.opf.createElementNS(NS.dc, `dc:${name}`);
  if (id) el.setAttribute('id', id);
  setText(el, value);
  rc.metadata().appendChild(el);
  return el;
}

function addMetaProperty(rc: RepairContext, property: string, value: string, refines?: string): Element {
  const el = rc.opf.createElementNS(NS.opf, 'meta');
  if (refines) el.setAttribute('refines', refines);
  el.setAttribute('property', property);
  setText(el, value);
  rc.metadata().appendChild(el);
  return el;
}

/** Rewrite every href/src in content, nav and NCX that points at `path#oldId` to `#newId`. */
function rewriteFragmentRefs(rc: RepairContext, targetPath: string, oldId: string, newId: string): number {
  let n = 0;
  const docs = [...rc.xhtmlPaths()];
  if (rc.book.ncxPath) docs.push(rc.book.ncxPath);
  for (const p of docs) {
    const src = rc.container.text(p);
    if (!src) continue;
    const re = /(\s(?:href|src|xlink:href)\s*=\s*["'])([^"']*)(["'])/g;
    const out = src.replace(re, (m, a: string, v: string, z: string) => {
      const ph = parseHref(v.replace(/&amp;/g, '&'));
      if (ph.external || ph.fragment !== oldId) return m;
      const t = ph.path ? resolve(p, ph.path) : p;
      if (t !== targetPath) return m;
      n++;
      const base = v.slice(0, v.indexOf('#') >= 0 ? v.indexOf('#') : v.length);
      return `${a}${base}#${escapeXml(newId)}${z}`;
    });
    if (out !== src) rc.container.set(p, out);
  }
  return n;
}

// ---------------------------------------------------------------------------
// Date normalisation
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  oca: 1, şub: 2, sub: 2, nis: 4, haz: 6, tem: 7, ağu: 8, agu: 8, eyl: 9, eki: 10, kas: 11, ara: 12,
};

/** Normalise common date spellings to W3C form. Returns null when ambiguous. */
export function normalizeDate(v: string): string | null {
  const s = v.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}`;
  m = /^(\d{4})[./](\d{1,2})[./](\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  // Day.Month.Year (Turkish/European dotted form is unambiguous: day first)
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  // "May 3, 2010" / "3 May 2010" / "3 Mayıs 2010"
  m = /^([A-Za-zÇĞİÖŞÜçğıöşü]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s) ?? null;
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return `${m[3]}-${String(MONTHS[m[1].slice(0, 3).toLowerCase()]).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  m = /^(\d{1,2})\.?\s+([A-Za-zÇĞİÖŞÜçğıöşü]{3,})\.?\s+(\d{4})$/.exec(s);
  if (m && MONTHS[m[2].slice(0, 3).toLocaleLowerCase('tr')]) return `${m[3]}-${String(MONTHS[m[2].slice(0, 3).toLocaleLowerCase('tr')]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{4})\D*$/.exec(s);
  if (m) return m[1];
  const t = Date.parse(s);
  if (!Number.isNaN(t) && /[A-Za-z]/.test(s) && /\d{4}/.test(s)) return new Date(t).toISOString().slice(0, 10);
  return null;
}

const LANGUAGE_NAMES: Record<string, string> = {
  turkish: 'tr', türkçe: 'tr', turkce: 'tr', english: 'en', ingilizce: 'en', german: 'de', deutsch: 'de', french: 'fr', français: 'fr', spanish: 'es', español: 'es', italian: 'it', italiano: 'it', russian: 'ru', arabic: 'ar', portuguese: 'pt', dutch: 'nl', persian: 'fa', greek: 'el', japanese: 'ja', chinese: 'zh',
};

export function normalizeLanguageTag(v: string): string | null {
  const s = v.trim();
  const named = LANGUAGE_NAMES[s.toLocaleLowerCase('tr')];
  if (named) return named;
  const m = /^([a-zA-Z]{2,3})[_-]([a-zA-Z]{2})$/.exec(s);
  if (m) return `${m[1].toLowerCase()}-${m[2].toUpperCase()}`;
  if (/^[a-zA-Z]{2,3}$/.test(s)) return s.toLowerCase();
  return null;
}

// ---------------------------------------------------------------------------
// Repair definitions (in application order)
// ---------------------------------------------------------------------------

function bodyTextSample(rc: RepairContext, max = 20000): string {
  let s = '';
  for (const item of readingOrder(rc.book)) {
    if (!item.path) continue;
    const src = rc.container.text(item.path) ?? '';
    s += ' ' + src.replace(/<head[\s\S]*?<\/head>/i, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');
    if (s.length > max) break;
  }
  return s.slice(0, max);
}

function navTocEntries(rc: RepairContext): TocEntry[] {
  const validate = (entries: TocEntry[]): TocEntry[] =>
    entries
      .map((e) => ({ ...e, children: validate(e.children) }))
      .filter((e) => {
        const p = e.href.split('#')[0];
        return (!p && e.children.length) || (p && rc.container.has(p));
      });
  const existing = validate(rc.book.toc);
  if (existing.length) return existing;
  return tocFromContent(rc.book);
}

const DEFS: RepairDef[] = [
  {
    id: 'ocf.container-xml',
    risk: 'safe',
    title: 'Recreate META-INF/container.xml',
    description: 'Write a container.xml that points to the package document.',
    apply(rc) {
      const issues: ParseIssue[] = [];
      const opf = findOpfPath(rc.container, issues);
      if (!opf) return [];
      const cur = rc.container.text('META-INF/container.xml');
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n  <rootfiles>\n    <rootfile full-path="${escapeXml(opf)}" media-type="application/oebps-package+xml"/>\n  </rootfiles>\n</container>\n`;
      for (const p of rc.container.paths()) if (p.toLowerCase() === 'meta-inf/container.xml' && p !== 'META-INF/container.xml') rc.container.delete(p);
      if (cur === xml) return [];
      rc.container.set('META-INF/container.xml', xml);
      return [`Wrote META-INF/container.xml pointing to "${opf}"`];
    },
  },
  {
    id: 'ocf.remove-junk',
    risk: 'safe',
    title: 'Remove operating-system junk files',
    description: 'Delete __MACOSX folders, .DS_Store, Thumbs.db and desktop.ini.',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.container.paths()) {
        const n = basename(p);
        if (p.startsWith('__MACOSX/') || n === '.DS_Store' || n === 'Thumbs.db' || n === 'desktop.ini') {
          rc.container.delete(p);
          for (const el of rc.itemEls()) if (rc.book.manifest.find((m) => m.id === el.getAttribute('id'))?.path === p) removeNode(el);
          out.push(`Removed "${p}"`);
        }
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.rewrite',
    risk: 'safe',
    title: 'Rewrite the package document as well-formed XML',
    description: 'The OPF had stray characters (e.g. unescaped "&"); it is rewritten from the salvaged parse.',
    apply(rc) {
      rc.saveOpf();
      return [`Rewrote "${rc.opfPath}" as well-formed XML`];
    },
  },
  {
    id: 'opf.namespace',
    risk: 'safe',
    title: 'Put the package document in the OPF namespace',
    description: 'Adds xmlns="http://www.idpf.org/2007/opf" to <package>.',
    apply(rc) {
      const src = rc.container.text(rc.opfPath) ?? '';
      const fixed = src.replace(/<package\b([^>]*)>/, (m, attrs: string) => `<package xmlns="${NS.opf}"${attrs.replace(/\sxmlns="[^"]*"/, '')}>`);
      if (fixed === src) return [];
      rc.container.set(rc.opfPath, fixed);
      rc.open();
      return ['Declared the OPF namespace on <package>'];
    },
  },
  {
    id: 'opf.version',
    risk: 'safe',
    title: 'Fix the package version',
    description: 'Sets version to 3.0 when the book has an EPUB 3 navigation document, otherwise 2.0.',
    apply(rc) {
      const v = rc.book.manifest.some((m) => m.properties.includes('nav')) ? '3.0' : '2.0';
      rc.opf.documentElement.setAttribute('version', v);
      rc.saveOpf();
      return [`Set package version to ${v}`];
    },
  },
  {
    id: 'opf.unique-identifier',
    risk: 'safe',
    title: 'Fix the unique identifier',
    description: 'Points unique-identifier at an existing dc:identifier, creating a UUID one when there is none.',
    apply(rc) {
      const ids = dcChildren(rc, 'identifier').filter((i) => textContent(i));
      let target = ids.find((i) => /uuid/i.test(textContent(i))) ?? ids.find((i) => /isbn/i.test(textContent(i))) ?? ids[0];
      const out: string[] = [];
      if (!target) {
        target = addDc(rc, 'identifier', `urn:uuid:${uuid()}`, rc.uniqueId('pub-id'));
        out.push(`Added identifier ${textContent(target)}`);
      }
      if (!target.getAttribute('id')) target.setAttribute('id', rc.uniqueId('pub-id'));
      rc.opf.documentElement.setAttribute('unique-identifier', target.getAttribute('id')!);
      out.push(`unique-identifier now points to "${textContent(target)}"`);
      rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.remove-empty-metadata',
    risk: 'safe',
    title: 'Remove empty metadata elements',
    description: 'Empty dc:* elements and meta properties are invalid and carry no information.',
    apply(rc) {
      const out: string[] = [];
      for (const c of metadataChildren(rc.metadata())) {
        const isDcEl = c.namespaceURI === NS.dc || c.nodeName.startsWith('dc:');
        const isProp = localName(c) === 'meta' && c.hasAttribute('property');
        if ((isDcEl || isProp) && !textContent(c)) {
          if (isDcEl && localName(c) === 'identifier' && c.getAttribute('id') === rc.opf.documentElement.getAttribute('unique-identifier')) continue;
          out.push(`Removed empty <${c.nodeName}>`);
          removeNode(c);
        }
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.remove-dangling-refines',
    risk: 'safe',
    title: 'Remove refinements of missing elements',
    description: '<meta refines="#x"> where nothing has id "x".',
    apply(rc) {
      const ids = new Set<string>();
      walkElements(rc.opf, (el) => {
        const id = el.getAttribute('id');
        if (id) ids.add(id);
      });
      const out: string[] = [];
      for (const c of metadataChildren(rc.metadata())) {
        const r = c.getAttribute('refines');
        if (r && !ids.has(r.replace(/^#/, ''))) {
          out.push(`Removed <meta refines="${r}" property="${c.getAttribute('property')}">`);
          removeNode(c);
        }
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.date-format',
    risk: 'safe',
    title: 'Normalise publication dates',
    description: 'Rewrites dates such as "3 May 2010" or "03.05.2010" as 2010-05-03. Ambiguous dates are left alone.',
    apply(rc) {
      const out: string[] = [];
      for (const d of dcChildren(rc, 'date')) {
        const v = textContent(d);
        const n = normalizeDate(v);
        if (n && n !== v) {
          setText(d, n);
          out.push(`Date "${v}" → "${n}"`);
        }
        // EPUB 3 forbids opf:event; keep it only in EPUB 2.
        if (rc.book.majorVersion === 3) for (const a of ['opf:event']) if (d.hasAttribute(a)) d.removeAttribute(a);
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.modified',
    risk: 'safe',
    title: 'Set dcterms:modified',
    description: 'EPUB 3 needs exactly one last-modified timestamp; it is set to the time of this repair.',
    apply(rc) {
      if (rc.book.majorVersion !== 3) return [];
      for (const c of metadataChildren(rc.metadata())) if (localName(c) === 'meta' && c.getAttribute('property') === 'dcterms:modified' && !c.hasAttribute('refines')) removeNode(c);
      const v = w3cDateTime(rc.now);
      addMetaProperty(rc, 'dcterms:modified', v);
      rc.saveOpf();
      return [`dcterms:modified set to ${v}`];
    },
  },
  {
    id: 'opf.fix-ids',
    risk: 'safe',
    title: 'Fix invalid manifest ids',
    description: 'Rewrites ids that are not valid XML names, and every reference to them.',
    apply(rc, findings) {
      const out: string[] = [];
      const bad = new Set(findings.map((f) => f.data?.id as string).filter(Boolean));
      for (const el of rc.itemEls()) {
        const id = el.getAttribute('id') ?? '';
        if (!bad.has(id)) continue;
        const nid = rc.uniqueId(toNcName(id, 'item-'));
        el.setAttribute('id', nid);
        for (const ir of rc.itemrefEls()) if (ir.getAttribute('idref') === id) ir.setAttribute('idref', nid);
        for (const x of rc.itemEls()) {
          if (x.getAttribute('fallback') === id) x.setAttribute('fallback', nid);
          if (x.getAttribute('media-overlay') === id) x.setAttribute('media-overlay', nid);
        }
        const spine = rc.spineEl();
        if (spine?.getAttribute('toc') === id) spine.setAttribute('toc', nid);
        for (const c of metadataChildren(rc.metadata())) if (localName(c) === 'meta' && c.getAttribute('name') === 'cover' && c.getAttribute('content') === id) c.setAttribute('content', nid);
        out.push(`Manifest id "${id}" → "${nid}"`);
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.dedupe-manifest-id',
    risk: 'safe',
    title: 'Give every manifest item a unique id',
    description: 'Items without an id, or sharing one, get a new id. The spine keeps pointing at the first item.',
    apply(rc) {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const el of rc.itemEls()) {
        const id = el.getAttribute('id') ?? '';
        if (id && !seen.has(id)) {
          seen.add(id);
          continue;
        }
        const nid = rc.uniqueId(`item-${basename(el.getAttribute('href') ?? 'x')}`);
        el.setAttribute('id', nid);
        seen.add(nid);
        out.push(id ? `Duplicate id "${id}" on "${el.getAttribute('href')}" → "${nid}"` : `Added id "${nid}" to "${el.getAttribute('href')}"`);
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.dedupe-manifest-href',
    risk: 'safe',
    title: 'Remove duplicate manifest entries',
    description: 'When a file is declared twice, the second entry is removed and references are redirected to the first.',
    apply(rc) {
      const out: string[] = [];
      const byPath = new Map<string, string>();
      for (const el of rc.itemEls()) {
        const ph = parseHref(el.getAttribute('href') ?? '');
        if (ph.external) continue;
        const p = resolve(rc.opfPath, ph.path);
        if (!p) continue;
        const keep = byPath.get(p);
        const id = el.getAttribute('id') ?? '';
        if (keep === undefined) {
          byPath.set(p, id);
          continue;
        }
        for (const ir of rc.itemrefEls()) if (ir.getAttribute('idref') === id) ir.setAttribute('idref', keep);
        removeNode(el);
        out.push(`Removed duplicate entry "${id}" for "${p}" (kept "${keep}")`);
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.fix-href-case',
    risk: 'safe',
    title: 'Fix letter case of manifest hrefs',
    description: 'Points manifest hrefs at the file name as it actually exists.',
    apply(rc) {
      const out: string[] = [];
      for (const el of rc.itemEls()) {
        const ph = parseHref(el.getAttribute('href') ?? '');
        if (ph.external) continue;
        const p = resolve(rc.opfPath, ph.path);
        if (!p || rc.container.has(p)) continue;
        const ci = rc.container.findCaseInsensitive(p);
        if (ci) {
          el.setAttribute('href', rc.hrefFromOpf(ci));
          out.push(`"${p}" → "${ci}"`);
        }
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.remove-missing-item',
    risk: 'safe',
    title: 'Remove manifest entries for missing files',
    description: 'Entries whose file does not exist and that are not in the reading order are removed.',
    apply(rc) {
      const out: string[] = [];
      const spineIds = new Set(rc.itemrefEls().map((i) => i.getAttribute('idref')));
      for (const el of rc.itemEls()) {
        const href = el.getAttribute('href') ?? '';
        const ph = parseHref(href);
        if (ph.external) continue;
        const p = href ? resolve(rc.opfPath, ph.path) : null;
        if (p && rc.container.has(p)) continue;
        if (spineIds.has(el.getAttribute('id'))) continue;
        removeNode(el);
        out.push(`Removed entry "${el.getAttribute('id')}" for missing "${p ?? href}"`);
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.remove-missing-spine-item',
    risk: 'risky',
    title: 'Remove missing chapters from the reading order',
    description: 'Chapters listed in the spine whose files do not exist are removed from the manifest and spine. Content is already missing; this only removes the dangling references.',
    apply(rc) {
      const out: string[] = [];
      for (const el of rc.itemEls()) {
        const href = el.getAttribute('href') ?? '';
        const ph = parseHref(href);
        if (ph.external) continue;
        const p = href ? resolve(rc.opfPath, ph.path) : null;
        if (p && rc.container.has(p)) continue;
        const id = el.getAttribute('id');
        for (const ir of rc.itemrefEls()) if (ir.getAttribute('idref') === id) removeNode(ir);
        removeNode(el);
        out.push(`Removed missing chapter "${id}" ("${p ?? href}")`);
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.add-undeclared',
    risk: 'safe',
    title: 'Declare files missing from the manifest',
    description: 'Adds manifest entries for files that are in the container but undeclared.',
    apply(rc) {
      const out: string[] = [];
      const declared = new Set(rc.book.manifest.map((m) => m.path));
      for (const p of rc.container.paths()) {
        if (p === 'mimetype' || p.startsWith('META-INF/') || p === rc.opfPath || declared.has(p)) continue;
        const n = basename(p);
        if (p.startsWith('__MACOSX/') || n === '.DS_Store' || n === 'Thumbs.db') continue;
        const info = imageInfo(rc.container.get(p)!);
        const type = info?.mediaType ?? mediaTypeForPath(p) ?? 'application/octet-stream';
        rc.addManifestItem(p, type, `item-${n}`);
        out.push(`Declared "${p}" as ${type}`);
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.media-type',
    risk: 'safe',
    title: 'Correct media types',
    description: 'Sets each resource’s media-type to what its content actually is (and upgrades outdated font types).',
    apply(rc) {
      const out: string[] = [];
      for (const el of rc.itemEls()) {
        const id = el.getAttribute('id') ?? '';
        const m = rc.book.manifest.find((x) => x.id === id);
        if (!m?.path || !rc.container.has(m.path)) continue;
        const cur = (el.getAttribute('media-type') ?? '').trim();
        let next = cur;
        if (FONT_TYPE_UPGRADES[cur]) next = FONT_TYPE_UPGRADES[cur];
        const info = imageInfo(rc.container.get(m.path)!);
        if (info && (isImageType(cur) || isImageType(mediaTypeForPath(m.path) ?? '') || !cur)) next = info.mediaType;
        else if (cur === 'text/html') next = 'application/xhtml+xml';
        else if (!cur) next = mediaTypeForPath(m.path) ?? 'application/octet-stream';
        if (next !== cur) {
          el.setAttribute('media-type', next);
          out.push(`"${m.path}": ${cur || '(none)'} → ${next}`);
        }
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.remove-bad-fallback',
    risk: 'safe',
    title: 'Remove broken fallback references',
    description: 'Drops fallback attributes that point to non-existent items.',
    apply(rc) {
      const ids = new Set(rc.itemEls().map((e) => e.getAttribute('id')));
      const out: string[] = [];
      for (const el of rc.itemEls()) {
        const f = el.getAttribute('fallback');
        if (f && !ids.has(f)) {
          el.removeAttribute('fallback');
          out.push(`Removed fallback "${f}" from "${el.getAttribute('id')}"`);
        }
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.dedupe-itemref',
    risk: 'safe',
    title: 'Remove repeated spine entries',
    description: 'A chapter may appear only once in the reading order.',
    apply(rc) {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const ir of rc.itemrefEls()) {
        const id = ir.getAttribute('idref') ?? '';
        if (seen.has(id)) {
          removeNode(ir);
          out.push(`Removed repeated spine entry "${id}"`);
        }
        seen.add(id);
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.remove-bad-itemref',
    risk: 'safe',
    title: 'Remove invalid spine entries',
    description: 'Spine entries that point to nothing, or to non-content files without a fallback, are removed.',
    apply(rc) {
      const out: string[] = [];
      for (const ir of rc.itemrefEls()) {
        const id = ir.getAttribute('idref') ?? '';
        const m = rc.book.manifest.find((x) => x.id === id);
        if (!m || (m.mediaType !== 'application/xhtml+xml' && m.mediaType !== 'image/svg+xml' && !m.fallback && m.mediaType !== 'application/x-dtbook+xml')) {
          removeNode(ir);
          out.push(`Removed spine entry "${id}"${m ? ` (${m.mediaType})` : ''}`);
        }
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.add-to-spine',
    risk: 'safe',
    title: 'Add linked documents to the spine',
    description: 'Content documents reached by links but missing from the spine are added as non-linear items.',
    apply(rc, findings) {
      const out: string[] = [];
      const inSpine = new Set(rc.itemrefEls().map((i) => i.getAttribute('idref')));
      for (const id of new Set(findings.map((f) => f.data?.id as string).filter(Boolean))) {
        if (inSpine.has(id)) continue;
        const ir = rc.opf.createElementNS(NS.opf, 'itemref');
        ir.setAttribute('idref', id);
        ir.setAttribute('linear', 'no');
        rc.spineEl().appendChild(ir);
        inSpine.add(id);
        out.push(`Added "${id}" to the spine as non-linear`);
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.linear',
    risk: 'safe',
    title: 'Make the first chapter linear',
    description: 'A book needs at least one linear spine item.',
    apply(rc) {
      const first = rc.itemrefEls()[0];
      if (!first) return [];
      first.removeAttribute('linear');
      rc.saveOpf();
      return [`Spine item "${first.getAttribute('idref')}" is now linear`];
    },
  },
  {
    id: 'opf.rebuild-spine',
    risk: 'risky',
    title: 'Rebuild the reading order',
    description: 'The spine is empty; it is rebuilt from all content documents in file-name order. Check the chapter order afterwards.',
    apply(rc) {
      const spine = rc.spineEl() ?? rc.opf.documentElement.appendChild(rc.opf.createElementNS(NS.opf, 'spine'));
      const items = rc.book.manifest
        .filter((m) => m.mediaType === 'application/xhtml+xml' && !m.properties.includes('nav') && m.path)
        .sort((a, b) => a.path!.localeCompare(b.path!, undefined, { numeric: true }));
      for (const m of items) {
        const ir = rc.opf.createElementNS(NS.opf, 'itemref');
        ir.setAttribute('idref', m.id);
        spine.appendChild(ir);
      }
      rc.saveOpf();
      return [`Rebuilt the spine with ${items.length} documents`];
    },
  },
  {
    id: 'opf.guide',
    risk: 'safe',
    title: 'Remove broken guide references',
    description: 'EPUB 2 <guide> references to missing files are removed.',
    apply(rc) {
      const g = firstChildByName(rc.opf.documentElement, 'guide');
      if (!g) return [];
      const out: string[] = [];
      for (const r of childrenByName(g, 'reference')) {
        const ph = parseHref(r.getAttribute('href') ?? '');
        const p = ph.external ? null : resolve(rc.opfPath, ph.path);
        if (!p || !rc.container.has(p)) {
          removeNode(r);
          out.push(`Removed guide reference "${r.getAttribute('type')}"`);
        }
      }
      if (!childrenByName(g, 'reference').length) removeNode(g);
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.cover',
    risk: 'safe',
    title: 'Declare the cover image',
    description: 'Finds the cover image and declares it for both EPUB 3 (cover-image) and EPUB 2 (meta name="cover") readers.',
    apply(rc) {
      const images = rc.book.manifest.filter((m) => isImageType(m.mediaType) && m.path && rc.container.has(m.path));
      if (!images.length) return [];
      const metaCover = metadataChildren(rc.metadata()).find((c) => localName(c) === 'meta' && c.getAttribute('name') === 'cover');
      let cover =
        images.find((m) => m.properties.includes('cover-image')) ??
        images.find((m) => m.id === metaCover?.getAttribute('content')) ??
        images.find((m) => m.href === metaCover?.getAttribute('content')) ??
        images.find((m) => /cover|kapak/i.test(m.id)) ??
        images.find((m) => /cover|kapak/i.test(basename(m.path!)));
      if (!cover) {
        // First image of the first spine document, when that document is image-only.
        const first = readingOrder(rc.book)[0];
        const src = first?.path ? rc.container.text(first.path) ?? '' : '';
        const text = src.replace(/<head[\s\S]*?<\/head>/i, '').replace(/<[^>]+>/g, '').trim();
        const imgM = /<(?:img[^>]+src|image[^>]+(?:xlink:)?href)\s*=\s*["']([^"']+)["']/i.exec(src);
        if (imgM && text.length < 80 && first?.path) {
          const p = resolve(first.path, parseHref(imgM[1]).path);
          cover = images.find((m) => m.path === p);
        }
      }
      if (!cover) return [];
      const out: string[] = [];
      for (const el of rc.itemEls()) {
        const props = (el.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean);
        const isCover = el.getAttribute('id') === cover.id;
        if (rc.book.majorVersion === 3) {
          const has = props.includes('cover-image');
          if (isCover && !has) props.push('cover-image');
          if (!isCover && has) props.splice(props.indexOf('cover-image'), 1);
          if (props.length) el.setAttribute('properties', props.join(' '));
          else el.removeAttribute('properties');
        }
      }
      if (metaCover) metaCover.setAttribute('content', cover.id);
      else {
        const el = rc.opf.createElementNS(NS.opf, 'meta');
        el.setAttribute('name', 'cover');
        el.setAttribute('content', cover.id);
        rc.metadata().appendChild(el);
      }
      out.push(`Cover image is "${cover.path}"`);
      rc.saveOpf();
      return out;
    },
  },
  {
    id: 'opf.title',
    risk: 'risky',
    title: 'Add a title',
    description: 'The book has no title; one is taken from the first heading or document title. Review it in the metadata editor.',
    apply(rc) {
      let title = '';
      for (const item of readingOrder(rc.book)) {
        const src = item.path ? rc.container.text(item.path) ?? '' : '';
        const h = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(src) ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(src);
        if (h) title = decodeHTMLStrict(h[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
        if (title) break;
      }
      title ||= 'Untitled';
      const existing = dcChildren(rc, 'title')[0];
      if (existing) setText(existing, title);
      else addDc(rc, 'title', title);
      rc.saveOpf();
      return [`Title set to "${title}"`];
    },
  },
  {
    id: 'opf.language',
    risk: 'risky',
    title: 'Add the book language',
    description: 'The language is guessed from the text. Review it in the metadata editor.',
    apply(rc) {
      const guess = detectLanguage(bodyTextSample(rc));
      const lang = guess && guess.confidence >= 0.2 ? guess.language : 'und';
      addDc(rc, 'language', lang);
      rc.saveOpf();
      return [lang === 'und' ? 'Language could not be detected; set to "und" (undetermined)' : `Language detected as "${lang}" (confidence ${guess!.confidence})`];
    },
  },
  {
    id: 'opf.language-tag',
    risk: 'risky',
    title: 'Correct language tags',
    description: 'Rewrites values like "Turkish" or "en_US" as BCP 47 tags (tr, en-US).',
    apply(rc) {
      const out: string[] = [];
      for (const l of dcChildren(rc, 'language')) {
        const v = textContent(l);
        const n = normalizeLanguageTag(v);
        if (n && n !== v) {
          setText(l, n);
          out.push(`Language "${v}" → "${n}"`);
        }
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  // ---------------- Content documents ----------------
  {
    id: 'xhtml.encoding',
    risk: 'safe',
    title: 'Convert content to UTF-8',
    description: 'Content documents in legacy encodings (e.g. Windows-1254) are decoded and re-saved as UTF-8.',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        const bytes = rc.container.get(p)!;
        const dec = decodeText(bytes);
        const declared = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)/i.exec(dec.text.slice(0, 200))?.[1];
        if (dec.encoding === 'utf-8' && (!declared || /^utf-8$/i.test(declared))) continue;
        let text = dec.text.replace(/(<\?xml[^>]*encoding\s*=\s*["'])[^"']+(["'])/i, '$1UTF-8$2');
        text = text.replace(/(<meta[^>]*charset\s*=\s*["']?)[A-Za-z0-9_-]+/i, '$1UTF-8');
        rc.container.set(p, encodeUtf8(text));
        out.push(`"${p}": ${dec.encoding} → UTF-8`);
      }
      return out;
    },
  },
  {
    id: 'xhtml.entities',
    risk: 'safe',
    title: 'Replace HTML named entities',
    description: 'EPUB 3 content has no DTD, so entities like &nbsp; are errors; they become the characters themselves.',
    apply(rc) {
      const out: string[] = [];
      const all = [...rc.xhtmlPaths()];
      if (rc.book.navPath && !all.includes(rc.book.navPath)) all.push(rc.book.navPath);
      for (const p of all) {
        const src = rc.container.text(p);
        if (!src) continue;
        let n = 0;
        const fixed = src.replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (m, name: string) => {
          if (['amp', 'lt', 'gt', 'quot', 'apos'].includes(name)) return m;
          const ch = decodeHTMLStrict(m);
          if (ch === m) return m;
          n++;
          // Keep markup-significant results escaped.
          return ch.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        });
        if (n) {
          rc.container.set(p, fixed);
          out.push(`"${p}": replaced ${n} entit${n === 1 ? 'y' : 'ies'}`);
        }
      }
      return out;
    },
  },
  {
    id: 'xhtml.reparse',
    risk: 'risky',
    title: 'Rebuild malformed content documents',
    description: 'Documents that are not well-formed XML are re-read with the HTML parsing algorithm and rewritten as valid XHTML. Text is kept; broken markup may be restructured.',
    apply(rc, findings) {
      const out: string[] = [];
      const paths = new Set(findings.map((f) => f.path).filter(Boolean) as string[]);
      for (const p of paths) {
        const src = rc.container.text(p);
        if (src === undefined) continue;
        const { doc, problems } = parseXml(src, { mode: 'xhtml' });
        const ok = doc && !problems.some((x) => x.level === 'fatal') && firstChildByName(doc.documentElement, 'head') && firstChildByName(doc.documentElement, 'body');
        if (ok) continue;
        const fixed = htmlToXhtml(src, { lang: rc.language() });
        rc.container.set(p, fixed);
        out.push(`Rebuilt "${p}" as well-formed XHTML`);
      }
      return out;
    },
  },
  {
    id: 'xhtml.namespace',
    risk: 'safe',
    title: 'Put content in the XHTML namespace',
    description: 'Adds xmlns="http://www.w3.org/1999/xhtml" to <html>.',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        const src = rc.container.text(p) ?? '';
        if (/<html\b[^>]*\sxmlns\s*=\s*["']http:\/\/www\.w3\.org\/1999\/xhtml["']/.test(src)) continue;
        const fixed = src.replace(/<html\b([^>]*)>/, (m, a: string) => `<html xmlns="${NS.xhtml}"${a.replace(/\sxmlns\s*=\s*["'][^"']*["']/, '')}>`);
        if (fixed !== src) {
          rc.container.set(p, fixed);
          out.push(`Declared the XHTML namespace in "${p}"`);
        }
      }
      return out;
    },
  },
  {
    id: 'xhtml.epub-ns',
    risk: 'safe',
    title: 'Declare the epub namespace',
    description: 'Documents using epub:type get xmlns:epub declared on <html>.',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        const src = rc.container.text(p) ?? '';
        if (!/\sepub:type\s*=/.test(src) || /xmlns:epub\s*=\s*["']http:\/\/www\.idpf\.org\/2007\/ops["']/.test(src)) continue;
        const fixed = src.replace(/\sxmlns:epub\s*=\s*["'][^"']*["']/, '').replace(/<html\b/, `<html xmlns:epub="${NS.epub}"`);
        rc.container.set(p, fixed);
        out.push(`Declared xmlns:epub in "${p}"`);
      }
      return out;
    },
  },
  {
    id: 'xhtml.doctype',
    risk: 'safe',
    title: 'Use the right doctype',
    description: 'EPUB 3 content documents use <!DOCTYPE html>; EPUB 2 documents use the XHTML 1.1 doctype.',
    apply(rc) {
      const out: string[] = [];
      const v2 = rc.book.majorVersion === 2;
      for (const p of rc.xhtmlPaths()) {
        const src = rc.container.text(p) ?? '';
        const fixed = v2
          ? src.replace(/<!DOCTYPE\s+html\s*>/i, '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">')
          : src.replace(/<!DOCTYPE\s+html\s+PUBLIC[^>]*>/i, '<!DOCTYPE html>');
        if (fixed !== src) {
          rc.container.set(p, fixed);
          out.push(`Updated the doctype of "${p}"`);
        }
      }
      return out;
    },
  },
  {
    id: 'xhtml.title',
    risk: 'safe',
    title: 'Add document titles',
    description: 'Each content document gets a <title>, taken from its first heading or the book title.',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        rc.editXhtml(p, (doc) => {
          const html = doc.documentElement;
          let head = firstChildByName(html, 'head');
          if (!head) {
            head = doc.createElementNS(NS.xhtml, 'head');
            html.insertBefore(head, html.firstChild);
          }
          let title = firstChildByName(head, 'title');
          if (title && textContent(title)) return false;
          const h = descendantsByName(doc, 'h1')[0] ?? descendantsByName(doc, 'h2')[0];
          const text = (h && textContent(h)) || rc.book.metadata.title || basename(p);
          if (!title) {
            title = doc.createElementNS(NS.xhtml, 'title');
            head.insertBefore(title, head.firstChild);
          }
          setText(title, text);
          out.push(`"${p}": title "${text}"`);
          return true;
        });
      }
      return out;
    },
  },
  {
    id: 'xhtml.lang',
    risk: 'safe',
    title: 'Declare content language',
    description: 'Sets lang and xml:lang on each document from the book language.',
    apply(rc) {
      const lang = rc.language();
      if (!lang) return [];
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        rc.editXhtml(p, (doc) => {
          const html = doc.documentElement;
          const cur = html.getAttribute('lang') || html.getAttributeNS(NS.xml, 'lang');
          const valid = cur && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(cur);
          if (valid && html.getAttribute('lang') && html.getAttributeNS(NS.xml, 'lang')) return false;
          const v = valid ? cur! : lang;
          html.setAttribute('lang', v);
          html.setAttributeNS(NS.xml, 'xml:lang', v);
          out.push(`"${p}": language "${v}"`);
          return true;
        });
      }
      return out;
    },
  },
  {
    id: 'xhtml.ids',
    risk: 'safe',
    title: 'Fix duplicate and invalid ids',
    description: 'Repeated ids get a numeric suffix; invalid ids are rewritten together with the links that use them.',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        const renames: [string, string][] = [];
        rc.editXhtml(p, (doc) => {
          const seen = new Set<string>();
          const all: Element[] = [];
          walkElements(doc, (el) => {
            if (el.hasAttribute('id')) all.push(el);
          });
          for (const el of all) seen.add(el.getAttribute('id')!);
          const used = new Set<string>();
          let changed = false;
          for (const el of all) {
            const id = el.getAttribute('id')!;
            let nid = /^[A-Za-z_][\w.-]*$/.test(id) ? id : toNcName(id.trim().replace(/\s+/g, '_'), 'id-');
            if (used.has(nid)) {
              let n = 2;
              while (used.has(`${nid}-${n}`) || seen.has(`${nid}-${n}`)) n++;
              nid = `${nid}-${n}`;
              if (nid !== id) out.push(`"${p}": duplicate id "${id}" → "${nid}"`);
            } else if (nid !== id) {
              renames.push([id, nid]);
              out.push(`"${p}": invalid id "${id}" → "${nid}"`);
            }
            used.add(nid);
            if (nid !== id) {
              el.setAttribute('id', nid);
              changed = true;
            }
          }
          return changed;
        });
        for (const [a, b] of renames) rewriteFragmentRefs(rc, p, a, b);
      }
      return out;
    },
  },
  {
    id: 'xhtml.fix-ref-case',
    risk: 'safe',
    title: 'Fix letter case of links and image references',
    description: 'References whose file exists only with different letter case are corrected.',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        const src = rc.container.text(p) ?? '';
        const fixed = src.replace(/(\s(?:href|src|xlink:href)\s*=\s*["'])([^"']+)(["'])/g, (m, a: string, v: string, z: string) => {
          const ph = parseHref(v);
          if (ph.external || !ph.path) return m;
          const t = resolve(p, ph.path);
          if (!t || rc.container.has(t)) return m;
          const ci = rc.container.findCaseInsensitive(t);
          if (!ci) return m;
          out.push(`"${p}": "${v}" → "${relative(p, ci)}"`);
          return `${a}${encodeHref(relative(p, ci))}${ph.fragment ? `#${ph.fragment}` : ''}${z}`;
        });
        if (fixed !== src) rc.container.set(p, fixed);
      }
      return out;
    },
  },
  {
    id: 'xhtml.broken-link',
    risk: 'risky',
    title: 'Unlink broken hyperlinks',
    description: 'Links to files that do not exist are removed; their text stays.',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        rc.editXhtml(p, (doc) => {
          let changed = false;
          for (const a of descendantsByName(doc, 'a')) {
            const href = a.getAttribute('href');
            if (!href) continue;
            const ph = parseHref(href);
            if (ph.external || !ph.path) continue;
            const t = resolve(p, ph.path);
            if (t && rc.container.has(t)) continue;
            while (a.firstChild) a.parentNode!.insertBefore(a.firstChild, a);
            removeNode(a);
            out.push(`"${p}": unlinked "${href}"`);
            changed = true;
          }
          return changed;
        });
      }
      return out;
    },
  },
  {
    id: 'xhtml.broken-fragment',
    risk: 'risky',
    title: 'Fix links to missing anchors',
    description: 'A link to an anchor that does not exist then points to the start of its file; a missing anchor in the same file is unlinked (the text stays).',
    apply(rc) {
      const out: string[] = [];
      const ids = new Map<string, Set<string>>();
      const idsIn = (path: string): Set<string> => {
        if (!ids.has(path)) {
          const set = new Set<string>();
          for (const m of (rc.container.text(path) ?? '').matchAll(/\s(?:id|xml:id|name)\s*=\s*["']([^"']+)["']/g)) set.add(m[1]);
          ids.set(path, set);
        }
        return ids.get(path)!;
      };
      for (const p of rc.xhtmlPaths()) {
        rc.editXhtml(p, (doc) => {
          let changed = false;
          for (const a of descendantsByName(doc, 'a')) {
            const href = a.getAttribute('href');
            if (!href) continue;
            const ph = parseHref(href);
            if (ph.external || !ph.fragment || /^(epubcfi|page)/.test(ph.fragment)) continue;
            const target = ph.path ? resolve(p, ph.path) : p;
            if (!target || !rc.container.has(target) || idsIn(target).has(ph.fragment)) continue;
            if (ph.path && target !== p) {
              a.setAttribute('href', href.slice(0, href.indexOf('#')));
              out.push(`"${p}": "${href}" now points to the start of the file`);
            } else {
              while (a.firstChild) a.parentNode!.insertBefore(a.firstChild, a);
              removeNode(a);
              out.push(`"${p}": unlinked "${href}"`);
            }
            changed = true;
          }
          return changed;
        });
      }
      return out;
    },
  },
  {
    id: 'xhtml.broken-resource',
    risk: 'risky',
    title: 'Remove references to missing images and media',
    description: 'Images whose file does not exist are replaced by their alt text.',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        rc.editXhtml(p, (doc) => {
          let changed = false;
          for (const el of [...descendantsByName(doc, 'img'), ...descendantsByName(doc, 'source'), ...descendantsByName(doc, 'image'), ...descendantsByName(doc, 'link')]) {
            const v = el.getAttribute('src') || el.getAttributeNS(NS.xlink, 'href') || el.getAttribute('href');
            if (!v) continue;
            const ph = parseHref(v);
            if (ph.external || !ph.path) continue;
            const t = resolve(p, ph.path);
            if (t && rc.container.has(t)) continue;
            const alt = el.getAttribute('alt');
            if (alt) el.parentNode!.insertBefore(doc.createTextNode(alt), el);
            removeNode(el);
            out.push(`"${p}": removed missing "${v}"`);
            changed = true;
          }
          return changed;
        });
      }
      return out;
    },
  },
  {
    id: 'xhtml.img-alt',
    risk: 'risky',
    title: 'Add empty alt text to images',
    description: 'Marks images without alt text as decorative (alt=""). Images that carry meaning should get a real description instead.',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        let n = 0;
        rc.editXhtml(p, (doc) => {
          for (const img of descendantsByName(doc, 'img')) {
            if (!img.hasAttribute('alt')) {
              img.setAttribute('alt', '');
              n++;
            }
          }
          return n > 0;
        });
        if (n) out.push(`"${p}": ${n} image(s)`);
      }
      return out;
    },
  },
  {
    id: 'xhtml.obsolete',
    risk: 'safe',
    title: 'Replace obsolete HTML elements',
    description: '<center>, <font>, <big>, <tt>, <strike>, <acronym> become their modern equivalents; their look is kept with inline styles (font face, size and colour included).',
    apply(rc) {
      const map: Record<string, { tag: string; style?: string }> = {
        center: { tag: 'div', style: 'text-align: center' },
        font: { tag: 'span' },
        big: { tag: 'span', style: 'font-size: larger' },
        tt: { tag: 'code' },
        strike: { tag: 's' },
        acronym: { tag: 'abbr' },
        nobr: { tag: 'span', style: 'white-space: nowrap' },
        dir: { tag: 'ul' },
        listing: { tag: 'pre' },
        xmp: { tag: 'pre' },
      };
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        let n = 0;
        rc.editXhtml(p, (doc) => {
          const victims: Element[] = [];
          walkElements(doc, (el) => {
            if (el.namespaceURI === NS.xhtml && map[localName(el)]) victims.push(el);
          });
          for (const el of victims.reverse()) {
            const spec = map[localName(el)];
            const repl = doc.createElementNS(NS.xhtml, spec.tag);
            const css: string[] = spec.style ? [spec.style] : [];
            for (let i = 0; i < el.attributes.length; i++) {
              const a = el.attributes[i];
              if (localName(el) === 'font' && ['face', 'size', 'color'].includes(a.name)) {
                const v = a.value.trim().replace(/[;{}<>"]/g, '');
                if (v) css.push(fontCss(a.name, v));
                continue;
              }
              repl.setAttribute(a.name, a.value);
            }
            if (css.length) repl.setAttribute('style', [...css, repl.getAttribute('style')].filter(Boolean).join('; '));
            while (el.firstChild) repl.appendChild(el.firstChild);
            el.parentNode!.replaceChild(repl, el);
            n++;
          }
          return n > 0;
        });
        if (n) out.push(`"${p}": replaced ${n} element(s)`);
      }
      return out;
    },
  },
  {
    id: 'xhtml.roles',
    risk: 'safe',
    title: 'Remove misplaced ARIA roles',
    description: 'role="doc-cover" is only valid on images; it is removed from other elements (epub:type is kept).',
    apply(rc) {
      const out: string[] = [];
      for (const p of rc.xhtmlPaths()) {
        let n = 0;
        rc.editXhtml(p, (doc) => {
          walkElements(doc, (el) => {
            const role = el.getAttribute('role');
            if (!role || localName(el) === 'img' || !/(^|\s)doc-cover(\s|$)/.test(role)) return;
            const rest = role.split(/\s+/).filter((x) => x && x !== 'doc-cover').join(' ');
            if (rest) el.setAttribute('role', rest);
            else el.removeAttribute('role');
            n++;
          });
          return n > 0;
        });
        if (n) out.push(`"${p}": ${n} role(s)`);
      }
      return out;
    },
  },
  // ---------------- Stylesheets ----------------
  {
    id: 'css.encoding',
    risk: 'safe',
    title: 'Convert stylesheets to UTF-8',
    description: 'Re-encodes stylesheets as UTF-8 and fixes @charset.',
    apply(rc) {
      const out: string[] = [];
      for (const m of rc.book.manifest) {
        if (m.mediaType !== 'text/css' || !m.path || !rc.container.has(m.path)) continue;
        const dec = decodeText(rc.container.get(m.path)!);
        const hasBad = /^@charset\s+"(?!utf-8")[^"]+"/i.test(dec.text);
        if (dec.encoding === 'utf-8' && !hasBad && !dec.hadBom) continue;
        const text = dec.text.replace(/^@charset\s+"[^"]+"\s*;/i, '@charset "UTF-8";');
        rc.container.set(m.path, encodeUtf8(text));
        out.push(`"${m.path}": ${dec.encoding} → UTF-8`);
      }
      return out;
    },
  },
  {
    id: 'css.missing-refs',
    risk: 'risky',
    title: 'Remove stylesheet references to missing files',
    description: '@font-face rules and url() declarations that point to missing files are removed.',
    apply(rc) {
      const out: string[] = [];
      for (const m of rc.book.manifest) {
        if (m.mediaType !== 'text/css' || !m.path || !rc.container.has(m.path)) continue;
        const path = m.path;
        let src = rc.container.text(path) ?? '';
        const missing = (u: string) => {
          const ph = parseHref(u);
          if (ph.external || !ph.path) return false;
          const t = resolve(path, ph.path);
          return !t || !rc.container.has(t);
        };
        const scan = scanCss(src);
        const cuts: [number, number, string][] = [];
        for (const r of flattenRules(scan.rules)) {
          if (r.atRule === 'font-face') {
            const urls = [...r.body.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((x) => x[1]);
            if (urls.length && urls.every(missing)) cuts.push([r.start, r.end, `Removed @font-face for missing ${urls.join(', ')}`]);
          }
        }
        cuts.sort((a, b) => b[0] - a[0]);
        for (const [s, e, msg] of cuts) {
          src = src.slice(0, s) + src.slice(e);
          out.push(`"${path}": ${msg}`);
        }
        // Declarations with url(missing) outside @font-face.
        src = src.replace(/([;{]\s*)([-\w]+\s*:[^;{}]*url\(\s*["']?([^"')]+)["']?\s*\)[^;{}]*)(;?)/g, (mm, pre: string, decl: string, u: string) => {
          if (!missing(u)) return mm;
          out.push(`"${path}": removed "${decl.trim().slice(0, 60)}"`);
          return pre;
        });
        if (out.length) rc.container.set(path, src);
      }
      return out;
    },
  },
  // ---------------- Navigation ----------------
  {
    id: 'nav.dedupe',
    risk: 'safe',
    title: 'Keep a single navigation document',
    description: 'Only the first item keeps the "nav" property.',
    apply(rc) {
      let first = true;
      const out: string[] = [];
      for (const el of rc.itemEls()) {
        const props = (el.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean);
        if (!props.includes('nav')) continue;
        if (first) {
          first = false;
          continue;
        }
        const rest = props.filter((x) => x !== 'nav');
        if (rest.length) el.setAttribute('properties', rest.join(' '));
        else el.removeAttribute('properties');
        out.push(`Removed the nav property from "${el.getAttribute('id')}"`);
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'nav.generate',
    risk: 'safe',
    title: 'Create or rebuild the navigation document',
    description: 'Writes an EPUB 3 navigation document from the existing table of contents (or, if none, from chapter headings), dropping entries whose targets are missing.',
    apply(rc) {
      if (rc.book.majorVersion !== 3) return [];
      const toc = navTocEntries(rc);
      const navPath = rc.book.navPath ?? (dirname(rc.opfPath) ? `${dirname(rc.opfPath)}/nav.xhtml` : 'nav.xhtml');
      const lang = rc.language() ?? 'en';
      rc.container.set(navPath, buildNavDocument({ navPath, title: rc.book.metadata.title || 'Contents', lang, toc, tocHeading: lang.startsWith('tr') ? 'İçindekiler' : 'Contents' }));
      if (!rc.book.navPath) {
        const existing = rc.itemEls().find((e) => resolve(rc.opfPath, parseHref(e.getAttribute('href') ?? '').path) === navPath);
        if (existing) {
          const props = (existing.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean);
          if (!props.includes('nav')) existing.setAttribute('properties', [...props, 'nav'].join(' '));
          existing.setAttribute('media-type', 'application/xhtml+xml');
        } else rc.addManifestItem(navPath, 'application/xhtml+xml', 'nav', 'nav');
        rc.saveOpf();
      } else rc.book = reloadBook(rc.container, rc.opfPath, rc.opf, []);
      return [`Wrote "${navPath}" with ${toc.length} top-level entries`];
    },
  },
  {
    id: 'ncx.generate',
    risk: 'safe',
    title: 'Create or rebuild the NCX',
    description: 'Writes an NCX table of contents for EPUB 2 readers and points the spine at it.',
    apply(rc) {
      const toc = navTocEntries(rc);
      const ncxPath = rc.book.ncxPath ?? (dirname(rc.opfPath) ? `${dirname(rc.opfPath)}/toc.ncx` : 'toc.ncx');
      const uid = rc.book.metadata.uniqueIdentifier ?? rc.book.metadata.identifiers[0]?.value ?? `urn:uuid:${uuid()}`;
      const author = rc.book.metadata.creators[0]?.name;
      rc.container.set(ncxPath, buildNcx({ ncxPath, uid, title: rc.book.metadata.title || 'Untitled', author, toc }));
      let item = rc.itemEls().find((e) => resolve(rc.opfPath, parseHref(e.getAttribute('href') ?? '').path) === ncxPath);
      if (!item) item = rc.addManifestItem(ncxPath, 'application/x-dtbncx+xml', 'ncx');
      item.setAttribute('media-type', 'application/x-dtbncx+xml');
      rc.spineEl().setAttribute('toc', item.getAttribute('id')!);
      rc.saveOpf();
      return [`Wrote "${ncxPath}"`];
    },
  },
  {
    id: 'ncx.uid',
    risk: 'safe',
    title: 'Sync the NCX identifier',
    description: 'The NCX dtb:uid must equal the package unique identifier.',
    apply(rc) {
      const p = rc.book.ncxPath;
      const uid = rc.book.metadata.uniqueIdentifier;
      if (!p || !uid) return [];
      const src = rc.container.text(p) ?? '';
      const fixed = src.replace(/(<meta[^>]*name\s*=\s*["']dtb:uid["'][^>]*content\s*=\s*["'])[^"']*(["'])/, `$1${escapeXml(uid)}$2`).replace(/(<meta[^>]*content\s*=\s*["'])[^"']*(["'][^>]*name\s*=\s*["']dtb:uid["'])/, `$1${escapeXml(uid)}$2`);
      if (fixed === src) return [];
      rc.container.set(p, fixed);
      return [`NCX dtb:uid set to "${uid}"`];
    },
  },
  {
    id: 'ncx.remove-toc-attr',
    risk: 'safe',
    title: 'Remove a dangling spine toc attribute',
    description: '<spine toc> points to an item that does not exist.',
    apply(rc) {
      rc.spineEl()?.removeAttribute('toc');
      rc.saveOpf();
      return ['Removed the dangling spine toc attribute'];
    },
  },
  // ---------------- Final consistency ----------------
  {
    id: 'opf.properties',
    risk: 'safe',
    title: 'Correct manifest properties',
    description: 'Recomputes scripted / svg / mathml / remote-resources for each content document and removes unknown properties.',
    apply(rc) {
      if (rc.book.majorVersion !== 3) return [];
      const out: string[] = [];
      const allowed = new Set(['cover-image', 'mathml', 'nav', 'remote-resources', 'scripted', 'svg', 'switch']);
      for (const el of rc.itemEls()) {
        const id = el.getAttribute('id') ?? '';
        const m = rc.book.manifest.find((x) => x.id === id);
        const cur = (el.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean);
        let next = cur.filter((p) => allowed.has(p) || p.includes(':'));
        if (m?.mediaType === 'application/xhtml+xml' && m.path && rc.container.has(m.path)) {
          const src = rc.container.text(m.path) ?? '';
          const flags: Record<string, boolean> = {
            scripted: /<script[\s>]/i.test(src) || /\son[a-z]+\s*=\s*["']/i.test(src),
            svg: /<(?:svg:)?svg[\s>]/i.test(src),
            mathml: /<(?:m:|mml:|math:)?math[\s>]/i.test(src),
            'remote-resources': /<(?:img|audio|video|source|link|script|iframe|embed|object|image)\b[^>]*\s(?:src|href|data|xlink:href)\s*=\s*["']https?:/i.test(src),
          };
          next = next.filter((p) => !(p in flags));
          for (const [k, v] of Object.entries(flags)) if (v) next.push(k);
        }
        if (next.join(' ') !== cur.join(' ')) {
          if (next.length) el.setAttribute('properties', next.join(' '));
          else el.removeAttribute('properties');
          out.push(`"${id}": properties "${cur.join(' ')}" → "${next.join(' ')}"`);
        }
      }
      for (const ir of rc.itemrefEls()) {
        const props = (ir.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean);
        const keep = props.filter((p) => /^(page-spread-(left|right|center)|rendition:[\w-]+)$/.test(p));
        if (keep.length !== props.length) {
          if (keep.length) ir.setAttribute('properties', keep.join(' '));
          else ir.removeAttribute('properties');
          out.push(`Spine "${ir.getAttribute('idref')}": removed unknown properties`);
        }
      }
      if (out.length) rc.saveOpf();
      return out;
    },
  },
  {
    id: 'acc.metadata',
    risk: 'risky',
    title: 'Add basic accessibility metadata',
    description: 'Declares access modes, features found in the book (headings, table of contents) and that hazards are unknown. Review the summary before publishing.',
    apply(rc) {
      if (rc.book.majorVersion !== 3) return [];
      const have = new Set(metadataChildren(rc.metadata()).map((c) => c.getAttribute('property')).filter(Boolean));
      const out: string[] = [];
      const hasImages = rc.book.manifest.some((m) => isImageType(m.mediaType));
      const add = (prop: string, value: string) => {
        addMetaProperty(rc, prop, value);
        out.push(`${prop}: ${value}`);
      };
      if (!have.has('schema:accessMode')) {
        add('schema:accessMode', 'textual');
        if (hasImages) add('schema:accessMode', 'visual');
      }
      if (!have.has('schema:accessModeSufficient')) add('schema:accessModeSufficient', 'textual');
      if (!have.has('schema:accessibilityFeature')) {
        if (rc.book.toc.length) add('schema:accessibilityFeature', 'tableOfContents');
        add('schema:accessibilityFeature', 'readingOrder');
      }
      if (!have.has('schema:accessibilityHazard')) add('schema:accessibilityHazard', 'unknown');
      if (!have.has('schema:accessibilitySummary')) add('schema:accessibilitySummary', 'Reflowable EPUB. Accessibility has not been fully evaluated.');
      if (out.length) rc.saveOpf();
      return out;
    },
  },
];

const DEF_BY_ID = new Map(DEFS.map((d) => [d.id, d]));
/** ocf.rewrite is implicit: every repaired book is written as a fresh, correct OCF container. */
const IMPLICIT: Record<string, { title: string; description: string }> = {
  'ocf.rewrite': { title: 'Rewrite the ZIP container', description: 'Writes the book as a fresh OCF container: "mimetype" first and uncompressed, no duplicates, valid central directory.' },
};

export function listRepairs(): { id: string; risk: Risk; title: string; description: string }[] {
  return [
    { id: 'ocf.rewrite', risk: 'safe' as Risk, ...IMPLICIT['ocf.rewrite'] },
    ...DEFS.map(({ id, risk, title, description }) => ({ id, risk, title, description })),
  ];
}

/** Group a validation report's fixable findings into repair plan items. */
/** CSS for an attribute of the obsolete <font> element. */
function fontCss(name: string, v: string): string {
  if (name === 'color') return `color: ${v}`;
  if (name === 'face') return `font-family: ${v.split(',').map((f) => (/\s/.test(f.trim()) ? `'${f.trim().replace(/'/g, '')}'` : f.trim())).join(', ')}`;
  const n = /^[+-]/.test(v) ? 3 + Number(v) : Number(v);
  const sizes = ['x-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large'];
  return `font-size: ${sizes[Math.max(1, Math.min(7, Math.round(n) || 3))]}`;
}

export function planRepairs(report: ValidationReport): RepairPlanItem[] {
  const groups = new Map<string, Finding[]>();
  for (const f of report.findings) {
    if (!f.fix) continue;
    const list = groups.get(f.fix) ?? [];
    list.push(f);
    groups.set(f.fix, list);
  }
  const order = ['ocf.rewrite', ...DEFS.map((d) => d.id)];
  return [...groups.entries()]
    .filter(([id]) => DEF_BY_ID.has(id) || IMPLICIT[id])
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([id, findings]) => {
      const d = DEF_BY_ID.get(id);
      const meta = d ?? { risk: 'safe' as Risk, ...IMPLICIT[id] };
      return { id, risk: meta.risk, title: meta.title, description: meta.description, findings };
    });
}

/** Repair an EPUB. Safe repairs are applied by default; risky ones only when approved. */
export function repairEpub(bytes: Uint8Array, options: RepairOptions = {}): RepairResult {
  const now = options.now ?? new Date();
  const before = validateEpubBytes(bytes);
  if (before.drm.protected) {
    return { bytes, before, after: before, applied: [], skipped: [{ id: 'drm', title: 'DRM', risk: 'safe', reason: 'The book is DRM-protected; LibrePub does not modify protected books.' }], pending: [] };
  }
  const plan = planRepairs(before);
  const approve = options.approve ?? 'safe';
  const approved = (item: { id: string; risk: Risk }) => {
    if (approve === 'all') return true;
    if (Array.isArray(approve)) return approve.includes(item.id) || (!options.onlyApproved && item.risk === 'safe');
    return item.risk === 'safe';
  };

  const zip = readZip(bytes);
  const container = new Container();
  for (const e of zip.entries) if (e.data) container.set(e.name, e.data);
  const rc = new RepairContext(container, now);
  const applied: AppliedRepair[] = [];

  if (plan.some((p) => p.id === 'ocf.rewrite')) {
    applied.push({ id: 'ocf.rewrite', title: IMPLICIT['ocf.rewrite'].title, risk: 'safe', changes: ['Container rewritten with "mimetype" first and stored'] });
  }

  // Container-level repairs needed before the book can be opened at all.
  const containerFix = plan.find((p) => p.id === 'ocf.container-xml');
  try {
    rc.open();
  } catch {
    if (containerFix || !container.has('META-INF/container.xml')) {
      const changes = DEF_BY_ID.get('ocf.container-xml')!.apply(rc, containerFix?.findings ?? []);
      if (changes.length) applied.push({ id: 'ocf.container-xml', title: DEF_BY_ID.get('ocf.container-xml')!.title, risk: 'safe', changes });
    }
    try {
      rc.open();
    } catch (e) {
      return { bytes, before, after: before, applied: [], skipped: [{ id: 'open', title: 'Open book', risk: 'safe', reason: `The book cannot be opened even after container repair: ${(e as Error).message}` }], pending: [] };
    }
  }

  // Repairs can uncover new findings (a fixed href reveals a malformed chapter,
  // a declared file reveals a link outside the spine), so plan → apply →
  // re-validate runs for a few passes until nothing more changes.
  const appliedById = new Map<string, AppliedRepair>();
  for (const a of applied) appliedById.set(a.id, a);
  const pendingById = new Map<string, RepairPlanItem>();
  const skippedById = new Map<string, RepairResult['skipped'][number]>();
  let currentPlan = plan;
  let out = bytes;
  let after = before;
  const MAX_PASSES = 4;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let changedThisPass = false;
    let contentChanged = false;
    for (const def of DEFS) {
      if (pass === 0 && def.id === 'ocf.container-xml' && appliedById.has(def.id)) continue;
      const item = currentPlan.find((p) => p.id === def.id);
      // opf.properties also runs as a follow-up whenever content documents changed.
      const followUp = def.id === 'opf.properties' && contentChanged;
      if (!item && !followUp) continue;
      if (item && !approved(item)) {
        const prev = pendingById.get(item.id);
        pendingById.set(item.id, prev ? { ...prev, findings: [...prev.findings, ...item.findings] } : item);
        continue;
      }
      try {
        const changes = def.apply(rc, item?.findings ?? []);
        if (changes.length) {
          const prev = appliedById.get(def.id);
          if (prev) prev.changes.push(...changes);
          else appliedById.set(def.id, { id: def.id, title: def.title, risk: def.risk, changes });
          skippedById.delete(def.id);
          changedThisPass = true;
          if (def.id.startsWith('xhtml.')) contentChanged = true;
        } else if (item && !appliedById.has(def.id)) {
          skippedById.set(def.id, { id: def.id, title: def.title, risk: def.risk, reason: 'Nothing to change (already fixed by an earlier repair, or not safely fixable)' });
        }
      } catch (e) {
        skippedById.set(def.id, { id: def.id, title: def.title, risk: def.risk, reason: `Repair failed: ${(e as Error).message}` });
      }
    }
    // Any change to the book counts as a modification.
    if (changedThisPass && rc.book.majorVersion === 3) DEF_BY_ID.get('opf.modified')!.apply(rc, []);
    out = container.toZip();
    after = validateEpubBytes(out);
    if (!changedThisPass) break;
    currentPlan = planRepairs(after).filter((p) => p.id !== 'ocf.rewrite');
    if (!currentPlan.some((p) => approved(p))) {
      for (const p of currentPlan) {
        const prev = pendingById.get(p.id);
        pendingById.set(p.id, prev ? { ...prev, findings: [...prev.findings, ...p.findings] } : p);
      }
      break;
    }
  }
  // Pending items that were later fixed by other repairs are no longer pending.
  const stillOpen = new Set(planRepairs(after).map((p) => p.id));
  const pending = [...pendingById.values()].filter((p) => stillOpen.has(p.id) && !appliedById.has(p.id));
  return { bytes: out, before, after, applied: [...appliedById.values()], skipped: [...skippedById.values()].filter((s) => !appliedById.has(s.id)), pending };
}

/** Run named repairs on an opened book in place (used by the editor and modernizer). */
export function applyRepairsToBook(book: EpubBook, ids: string[], now = new Date()): AppliedRepair[] {
  const rc = new RepairContext(book.container, now);
  rc.book = book;
  const report = validateBook(book);
  const plan = planRepairs(report);
  const out: AppliedRepair[] = [];
  for (const def of DEFS) {
    if (!ids.includes(def.id)) continue;
    const item = plan.find((p) => p.id === def.id);
    const changes = def.apply(rc, item?.findings ?? []);
    if (changes.length) out.push({ id: def.id, title: def.title, risk: def.risk, changes });
  }
  Object.assign(book, rc.book);
  return out;
}

export { salvageXml };
