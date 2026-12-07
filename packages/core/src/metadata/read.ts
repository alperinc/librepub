import { NS, attr, attrNS, descendantsByName, elementChildren, localName, textContent, firstChildByName } from '../xml/dom.js';
import type { Creator, Identifier, Metadata, ManifestItem } from '../epub/model.js';

export function metadataElement(opf: Document): Element | null {
  const pkg = opf.documentElement;
  const direct = firstChildByName(pkg, 'metadata');
  if (direct) return direct;
  return descendantsByName(pkg, 'metadata')[0] ?? null;
}

/** All children of <metadata>, flattening legacy <dc-metadata>/<x-metadata> wrappers. */
export function metadataChildren(meta: Element): Element[] {
  const out: Element[] = [];
  for (const c of elementChildren(meta)) {
    const n = localName(c);
    if (n === 'dc-metadata' || n === 'x-metadata') out.push(...elementChildren(c));
    else out.push(c);
  }
  return out;
}

function isDc(el: Element, name: string): boolean {
  return localName(el) === name && (el.namespaceURI === NS.dc || el.nodeName.toLowerCase().startsWith('dc:'));
}

interface Refinements {
  /** id → property → values */
  map: Map<string, Map<string, { value: string; scheme?: string }[]>>;
}

function collectRefinements(children: Element[]): Refinements {
  const map: Refinements['map'] = new Map();
  for (const el of children) {
    if (localName(el) !== 'meta') continue;
    const refines = attr(el, 'refines');
    const property = attr(el, 'property');
    if (!refines || !property) continue;
    const id = refines.replace(/^#/, '');
    let props = map.get(id);
    if (!props) map.set(id, (props = new Map()));
    const list = props.get(property) ?? [];
    list.push({ value: textContent(el), scheme: attr(el, 'scheme') ?? undefined });
    props.set(property, list);
  }
  return { map };
}

function refined(r: Refinements, id: string | null, property: string): string | undefined {
  if (!id) return undefined;
  return r.map.get(id)?.get(property)?.[0]?.value;
}

function readCreator(el: Element, r: Refinements): Creator {
  const id = attr(el, 'id');
  const role = attrNS(el, NS.opf, 'role') ?? refined(r, id, 'role');
  const fileAs = attrNS(el, NS.opf, 'file-as') ?? refined(r, id, 'file-as');
  return {
    name: textContent(el),
    role: role ? role.trim().toLowerCase() : undefined,
    fileAs: fileAs || undefined,
    id: id ?? undefined,
  };
}

export function identifierScheme(value: string, declared?: string | null): string | undefined {
  if (declared) {
    const d = declared.toLowerCase().replace(/^marc:/, '').replace(/^onix:/, '');
    if (d === '15' || d === '02' || d.includes('isbn')) return 'isbn';
    if (d.includes('uuid')) return 'uuid';
    if (d.includes('doi') || d === '06') return 'doi';
    if (d.includes('asin') || d.includes('mobi')) return 'asin';
    return d;
  }
  const v = value.trim().toLowerCase();
  if (v.startsWith('urn:uuid:') || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)) return 'uuid';
  if (v.startsWith('urn:isbn:') || v.startsWith('isbn:')) return 'isbn';
  if (v.startsWith('urn:doi:') || v.startsWith('doi:') || v.startsWith('10.')) return 'doi';
  const digits = v.replace(/[-\s]/g, '');
  if (/^(97[89])?\d{9}[\dx]$/.test(digits) && isValidIsbn(digits)) return 'isbn';
  return undefined;
}

export function normalizeIsbn(value: string): string {
  return value.replace(/^(urn:)?isbn:/i, '').replace(/[-\s]/g, '').toUpperCase();
}

export function isValidIsbn(raw: string): boolean {
  const v = normalizeIsbn(raw);
  if (/^\d{9}[\dX]$/.test(v)) {
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += (v[i] === 'X' ? 10 : Number(v[i])) * (10 - i);
    return sum % 11 === 0;
  }
  if (/^\d{13}$/.test(v)) {
    let sum = 0;
    for (let i = 0; i < 13; i++) sum += Number(v[i]) * (i % 2 === 0 ? 1 : 3);
    return sum % 10 === 0;
  }
  return false;
}

export function readMetadata(opf: Document, manifest: ManifestItem[]): Metadata {
  const meta = metadataElement(opf);
  const md: Metadata = { title: '', creators: [], contributors: [], languages: [], identifiers: [], subjects: [] };
  if (!meta) return md;
  const children = metadataChildren(meta);
  const r = collectRefinements(children);
  let calibreSeries: string | undefined;
  let calibreIndex: string | undefined;

  // Titles
  const titles = children.filter((c) => isDc(c, 'title'));
  let main: Element | undefined;
  let sub: Element | undefined;
  for (const t of titles) {
    const type = refined(r, attr(t, 'id'), 'title-type');
    if (type === 'main' && !main) main = t;
    else if (type === 'subtitle' && !sub) sub = t;
  }
  main ??= titles[0];
  if (!sub && titles.length > 1) {
    sub = titles.find((t) => t !== main && !refined(r, attr(t, 'id'), 'title-type'));
  }
  md.title = textContent(main);
  if (sub) md.subtitle = textContent(sub) || undefined;

  for (const c of children) {
    if (isDc(c, 'creator')) md.creators.push(readCreator(c, r));
    else if (isDc(c, 'contributor')) md.contributors.push(readCreator(c, r));
    else if (isDc(c, 'language')) {
      const l = textContent(c);
      if (l) md.languages.push(l);
    } else if (isDc(c, 'identifier')) {
      const value = textContent(c);
      const id = attr(c, 'id');
      const scheme = identifierScheme(value, attrNS(c, NS.opf, 'scheme') ?? refined(r, id, 'identifier-type'));
      const ident: Identifier = { value, scheme, id: id ?? undefined };
      md.identifiers.push(ident);
    } else if (isDc(c, 'subject')) {
      const s = textContent(c);
      if (s) md.subjects.push(s);
    } else if (isDc(c, 'publisher') && !md.publisher) md.publisher = textContent(c) || undefined;
    else if (isDc(c, 'description') && !md.description) md.description = (c.textContent ?? '').trim() || undefined;
    else if (isDc(c, 'rights') && !md.rights) md.rights = textContent(c) || undefined;
    else if (isDc(c, 'date')) {
      const ev = attrNS(c, NS.opf, 'event');
      const v = textContent(c);
      if (!md.date || ev === 'publication') md.date = v || md.date;
    } else if (localName(c) === 'meta') {
      const property = attr(c, 'property');
      const name = attr(c, 'name');
      if (property === 'dcterms:modified' && !attr(c, 'refines')) md.modified = textContent(c);
      if (property === 'belongs-to-collection' && !attr(c, 'refines') && !md.series) {
        const id = attr(c, 'id');
        const type = refined(r, id, 'collection-type');
        if (!type || type === 'series') {
          md.series = textContent(c);
          md.seriesIndex = refined(r, id, 'group-position');
        }
      }
      if (name === 'calibre:series') calibreSeries = attr(c, 'content') ?? undefined;
      if (name === 'calibre:series_index') calibreIndex = attr(c, 'content') ?? undefined;
      if (name === 'cover') {
        const content = attr(c, 'content');
        if (content) {
          const byId = manifest.find((m) => m.id === content);
          const byHref = manifest.find((m) => m.href === content);
          md.coverImageId = (byId ?? byHref)?.id ?? md.coverImageId;
        }
      }
    }
  }
  // EPUB 3 collections win over calibre's private series meta.
  if (!md.series && calibreSeries) {
    md.series = calibreSeries;
    md.seriesIndex = calibreIndex?.replace(/\.0+$/, '');
  }
  const coverProp = manifest.find((m) => m.properties.includes('cover-image'));
  if (coverProp) md.coverImageId = coverProp.id;

  const uid = opf.documentElement.getAttribute('unique-identifier');
  if (uid) md.uniqueIdentifier = md.identifiers.find((i) => i.id === uid)?.value;

  // Translators often hide in creators with role "trl": keep them there, UIs read by role.
  return md;
}

export function authorsOf(md: Metadata): Creator[] {
  return md.creators.filter((c) => !c.role || c.role === 'aut');
}

export function translatorsOf(md: Metadata): Creator[] {
  return [...md.creators, ...md.contributors].filter((c) => c.role === 'trl');
}
