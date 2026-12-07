/**
 * An editable EPUB held in memory: files, chapters, table of contents,
 * resources, search and replace, and undo/redo. Every change is a
 * transaction that snapshots the container's file table (references, not
 * copies), so undo is exact and cheap. Nothing here touches the DOM of the
 * page, so it is tested in Node.
 */
import {
  buildNavDocument,
  buildNcx,
  contentRoot,
  decodeUtf8,
  dirname,
  encodeHref,
  manifestByPath,
  openContainer,
  openEpub,
  parseXml,
  relative,
  serializeDocument,
  tocFromContent,
  type Container,
  type EpubBook,
  type ManifestItem,
  type TocEntry,
} from '@librepub/core';

export type FileKind = 'chapter' | 'style' | 'image' | 'font' | 'nav' | 'other';

export interface SessionFile {
  path: string;
  id: string;
  mediaType: string;
  kind: FileKind;
  size: number;
  inSpine: boolean;
  properties: string[];
}

export interface FlatTocEntry {
  label: string;
  href: string;
  depth: number;
}

interface Snapshot {
  label: string;
  at: number;
  /** Paths touched (for coalescing text edits). */
  key?: string;
  before: Map<string, Uint8Array>;
  after?: Map<string, Uint8Array>;
}

const XHTML = 'application/xhtml+xml';
const OPF_NS = 'http://www.idpf.org/2007/opf';
const EXT_MEDIA: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  css: 'text/css',
  xhtml: XHTML,
  html: XHTML,
};

/** File-name slug; Turkish and other Latin letters are transliterated. */
export function slugify(title: string): string {
  const map: Record<string, string> = { ı: 'i', İ: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ç: 'c', Ç: 'c', ö: 'o', Ö: 'o', ü: 'u', Ü: 'u', ß: 'ss', æ: 'ae', ø: 'o', œ: 'oe' };
  const ascii = title
    .replace(/[ıİşŞğĞçÇöÖüÜßæøœ]/g, (c) => map[c] ?? c)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '');
  return ascii.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'chapter';
}

export function kindOf(item: Pick<ManifestItem, 'mediaType' | 'properties'>): FileKind {
  if (item.properties.includes('nav')) return 'nav';
  const mt = item.mediaType;
  if (mt === XHTML || mt === 'text/html') return 'chapter';
  if (mt === 'text/css') return 'style';
  if (mt.startsWith('image/')) return 'image';
  if (mt.startsWith('font/') || /opentype|truetype|woff|font/.test(mt)) return 'font';
  return 'other';
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class BookSession {
  container: Container;
  book: EpubBook;
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private listeners = new Set<() => void>();
  /** Increments on every change; UIs use it to re-render. */
  version = 0;

  constructor(bytes: Uint8Array) {
    const original = openEpub(bytes);
    if (original.drm.protected) throw Object.assign(new Error('This book is protected by DRM.'), { name: 'DrmProtectedError' });
    this.container = original.container.clone();
    this.book = openContainer(this.container);
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /* ——— snapshots ——— */

  private table(): Map<string, Uint8Array> {
    const m = new Map<string, Uint8Array>();
    for (const p of this.container.paths()) m.set(p, this.container.get(p)!);
    return m;
  }

  private restore(t: Map<string, Uint8Array>) {
    for (const p of this.container.paths()) if (!t.has(p)) this.container.delete(p);
    for (const [p, d] of t) if (this.container.get(p) !== d) this.container.set(p, d);
    this.book = openContainer(this.container);
  }

  /** Run a change as one undoable step. `key` merges consecutive edits of the same file. */
  transaction<T>(label: string, fn: () => T, key?: string): T {
    const last = this.undoStack[this.undoStack.length - 1];
    const merge = !!key && last?.key === key && Date.now() - last.at < 2500 && this.redoStack.length === 0;
    const before = merge ? last.before : this.table();
    let result: T;
    try {
      result = fn();
    } catch (e) {
      this.restore(before);
      throw e;
    }
    this.book = openContainer(this.container);
    if (merge) {
      last.at = Date.now();
    } else {
      this.undoStack.push({ label, at: Date.now(), key, before });
      if (this.undoStack.length > 200) this.undoStack.shift();
    }
    this.redoStack = [];
    this.emit();
    return result;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  history(): { label: string; at: number; undone: boolean }[] {
    return [...this.undoStack.map((s) => ({ label: s.label, at: s.at, undone: false })), ...[...this.redoStack].reverse().map((s) => ({ label: s.label, at: s.at, undone: true }))];
  }

  undo(): boolean {
    const s = this.undoStack.pop();
    if (!s) return false;
    s.after = this.table();
    this.restore(s.before);
    this.redoStack.push(s);
    this.emit();
    return true;
  }

  redo(): boolean {
    const s = this.redoStack.pop();
    if (!s?.after) return false;
    const before = this.table();
    this.restore(s.after);
    this.undoStack.push({ ...s, before, key: undefined });
    this.emit();
    return true;
  }

  /* ——— reading ——— */

  get root(): string {
    return contentRoot(this.book);
  }

  files(): SessionFile[] {
    const spineIds = new Set(this.book.spine.map((s) => s.idref));
    return this.book.manifest
      .filter((m) => m.path && this.container.has(m.path))
      .map((m) => ({ path: m.path!, id: m.id, mediaType: m.mediaType, kind: kindOf(m), size: this.container.get(m.path!)!.length, inSpine: spineIds.has(m.id), properties: m.properties }));
  }

  chapters(): { id: string; path: string; title: string }[] {
    const titles = new Map<string, string>();
    const walk = (es: TocEntry[]) => es.forEach((e) => (titles.has(e.href.split('#')[0]) || titles.set(e.href.split('#')[0], e.label), walk(e.children)));
    walk(this.book.toc);
    const out: { id: string; path: string; title: string }[] = [];
    for (const s of this.book.spine) {
      const m = this.book.manifest.find((x) => x.id === s.idref);
      if (!m?.path) continue;
      out.push({ id: m.id, path: m.path, title: titles.get(m.path) ?? this.headingOf(m.path) ?? m.path.split('/').pop()! });
    }
    return out;
  }

  private headingOf(path: string): string | null {
    const m = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(this.read(path));
    return m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() || null : null;
  }

  read(path: string): string {
    const d = this.container.get(path);
    return d ? decodeUtf8(d) : '';
  }

  bytes(path: string): Uint8Array | undefined {
    return this.container.get(path);
  }

  /* ——— text edits ——— */

  write(path: string, text: string): void {
    if (this.read(path) === text) return;
    this.transaction(`Edit ${path.split('/').pop()}`, () => this.container.set(path, text), `edit:${path}`);
  }

  /* ——— OPF helpers ——— */

  private opf(): Document {
    const doc = parseXml(this.container.text(this.book.opfPath) ?? '').doc;
    if (!doc) throw new Error('The package document cannot be parsed.');
    return doc;
  }

  private saveOpf(doc: Document) {
    this.container.set(this.book.opfPath, serializeDocument(doc));
  }

  private el(doc: Document, name: string): Element {
    return doc.getElementsByTagNameNS(OPF_NS, name)[0] ?? doc.getElementsByTagName(name)[0];
  }

  private href(path: string): string {
    return encodeHref(relative(this.book.opfPath, path));
  }

  private uniqueId(doc: Document, base: string): string {
    const ids = new Set(Array.from(doc.getElementsByTagName('*')).map((e) => e.getAttribute('id')).filter(Boolean) as string[]);
    const clean = base.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^[^A-Za-z_]/, 'x$&');
    let id = clean;
    for (let n = 2; ids.has(id); n++) id = `${clean}-${n}`;
    return id;
  }

  private uniquePath(dir: string, name: string): string {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    const join = (n: string) => (dir ? `${dir}/${n}` : n);
    let p = join(name);
    for (let n = 2; this.container.findCaseInsensitive(p); n++) p = join(`${stem}-${n}${ext}`);
    return p;
  }

  private addManifest(doc: Document, path: string, mediaType: string, properties?: string): string {
    const manifest = this.el(doc, 'manifest');
    const item = doc.createElementNS(OPF_NS, 'item');
    const id = this.uniqueId(doc, path.split('/').pop()!.replace(/\.[^.]+$/, ''));
    item.setAttribute('id', id);
    item.setAttribute('href', this.href(path));
    item.setAttribute('media-type', mediaType);
    if (properties) item.setAttribute('properties', properties);
    manifest.appendChild(item);
    return id;
  }

  /** Folder chapters live in (the folder of the first chapter). */
  private chapterDir(): string {
    const first = this.chapters()[0];
    return first ? dirname(first.path) : this.root;
  }

  private resourceDir(kind: 'image' | 'font'): string {
    const existing = this.files().find((f) => f.kind === kind);
    if (existing) return dirname(existing.path);
    return [this.root, kind === 'image' ? 'images' : 'fonts'].filter(Boolean).join('/');
  }

  /* ——— chapters ——— */

  addChapter(title: string, afterIndex = this.book.spine.length - 1): string {
    return this.transaction(`Add chapter “${title}”`, () => {
      const dir = this.chapterDir();
      const path = this.uniquePath(dir, `${slugify(title)}.xhtml`);
      const css = this.files().filter((f) => f.kind === 'style').map((f) => relative(path, f.path));
      const lang = this.book.metadata.languages[0] ?? 'en';
      const links = css.map((h) => `  <link rel="stylesheet" type="text/css" href="${escapeXml(encodeHref(h))}"/>\n`).join('');
      const t = escapeXml(title);
      const l = escapeXml(lang);
      // EPUB 2 content is XHTML 1.1: its doctype, no <section>, no epub:type.
      this.container.set(
        path,
        this.book.majorVersion === 2
          ? `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${l}">\n<head>\n  <title>${t}</title>\n${links}</head>\n<body>\n  <div class="chapter">\n    <h1>${t}</h1>\n    <p></p>\n  </div>\n</body>\n</html>\n`
          : `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${l}" xml:lang="${l}">\n<head>\n  <meta charset="UTF-8"/>\n  <title>${t}</title>\n${links}</head>\n<body>\n  <section epub:type="chapter">\n    <h1>${t}</h1>\n    <p></p>\n  </section>\n</body>\n</html>\n`,
      );
      const doc = this.opf();
      const id = this.addManifest(doc, path, XHTML);
      const spine = this.el(doc, 'spine');
      const refs = Array.from(spine.getElementsByTagNameNS(OPF_NS, 'itemref'));
      const ref = doc.createElementNS(OPF_NS, 'itemref');
      ref.setAttribute('idref', id);
      const after = refs[Math.min(afterIndex, refs.length - 1)];
      if (after?.nextSibling) spine.insertBefore(ref, after.nextSibling);
      else spine.appendChild(ref);
      this.saveOpf(doc);
      this.book = openContainer(this.container);
      this.writeToc(this.withEntry(this.flatToc(), { label: title, href: path, depth: 0 }, path));
      return path;
    });
  }

  private withEntry(flat: FlatTocEntry[], entry: FlatTocEntry, path: string): FlatTocEntry[] {
    // Insert after the entries of the chapter before it in the spine.
    const order = this.chapters().map((c) => c.path);
    const idx = order.indexOf(path);
    const prev = order.slice(0, idx).reverse();
    for (const p of prev) {
      const last = flat.map((e) => e.href.split('#')[0]).lastIndexOf(p);
      if (last >= 0) return [...flat.slice(0, last + 1), entry, ...flat.slice(last + 1)];
    }
    return [entry, ...flat];
  }

  deleteFile(path: string): void {
    this.transaction(`Delete ${path.split('/').pop()}`, () => {
      const item = manifestByPath(this.book, path);
      this.container.delete(path);
      const doc = this.opf();
      if (item) {
        for (const el of Array.from(doc.getElementsByTagName('*'))) {
          if ((el.localName === 'item' && el.getAttribute('id') === item.id) || (el.localName === 'itemref' && el.getAttribute('idref') === item.id)) el.parentNode?.removeChild(el);
          if (el.localName === 'meta' && el.getAttribute('name') === 'cover' && el.getAttribute('content') === item.id) el.parentNode?.removeChild(el);
        }
      }
      this.saveOpf(doc);
      this.book = openContainer(this.container);
      if (item && kindOf(item) === 'chapter') this.writeToc(this.flatToc().filter((e) => e.href.split('#')[0] !== path));
    });
  }

  moveChapter(from: number, to: number): void {
    if (from === to) return;
    this.transaction('Reorder chapters', () => {
      const doc = this.opf();
      const spine = this.el(doc, 'spine');
      const refs = Array.from(spine.getElementsByTagNameNS(OPF_NS, 'itemref'));
      const moving = refs[from];
      if (!moving) return;
      spine.removeChild(moving);
      const rest = Array.from(spine.getElementsByTagNameNS(OPF_NS, 'itemref'));
      const before = rest[to];
      if (before) spine.insertBefore(moving, before);
      else spine.appendChild(moving);
      this.saveOpf(doc);
    });
  }

  /* ——— table of contents ——— */

  flatToc(): FlatTocEntry[] {
    const out: FlatTocEntry[] = [];
    const walk = (es: TocEntry[], depth: number) =>
      es.forEach((e) => {
        out.push({ label: e.label, href: e.href, depth });
        walk(e.children, depth + 1);
      });
    walk(this.book.toc, 0);
    return out;
  }

  static nest(flat: FlatTocEntry[]): TocEntry[] {
    const root: TocEntry[] = [];
    const stack: { depth: number; list: TocEntry[] }[] = [{ depth: -1, list: root }];
    for (const f of flat) {
      const e: TocEntry = { label: f.label, href: f.href, children: [] };
      while (stack.length > 1 && stack[stack.length - 1].depth >= f.depth) stack.pop();
      stack[stack.length - 1].list.push(e);
      stack.push({ depth: f.depth, list: e.children });
    }
    return root;
  }

  headingToc(): FlatTocEntry[] {
    const out: FlatTocEntry[] = [];
    const walk = (es: TocEntry[], depth: number) =>
      es.forEach((e) => {
        out.push({ label: e.label, href: e.href, depth });
        walk(e.children, depth + 1);
      });
    walk(tocFromContent(this.book), 0);
    return out;
  }

  saveToc(flat: FlatTocEntry[]): void {
    this.transaction('Edit table of contents', () => this.writeToc(flat));
  }

  /** Write the toc into the nav document (keeping landmarks and page list) and the NCX. */
  private writeToc(flat: FlatTocEntry[]): void {
    const toc = BookSession.nest(flat.filter((e) => e.label.trim()));
    const title = this.book.metadata.title || 'Contents';
    const lang = this.book.metadata.languages[0] ?? 'en';
    if (this.book.navPath) {
      const navPath = this.book.navPath;
      const fresh = parseXml(buildNavDocument({ navPath, title, lang, toc })).doc!;
      const current = parseXml(this.container.text(navPath) ?? '').doc;
      const isToc = (n: Element) => n.localName === 'nav' && (n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ?? n.getAttribute('epub:type') ?? '').split(/\s+/).includes('toc');
      const oldNav = current ? Array.from(current.getElementsByTagName('*')).find(isToc) : undefined;
      const newNav = Array.from(fresh.getElementsByTagName('*')).find(isToc)!;
      const newOl = Array.from(newNav.childNodes).find((n) => (n as Element).localName === 'ol')!;
      if (current && oldNav) {
        const oldOl = Array.from(oldNav.childNodes).find((n) => (n as Element).localName === 'ol');
        const imported = current.importNode(newOl, true);
        if (oldOl) oldNav.replaceChild(imported, oldOl);
        else oldNav.appendChild(imported);
        this.container.set(navPath, serializeDocument(current));
      } else this.container.set(navPath, serializeDocument(fresh));
    }
    if (this.book.ncxPath) {
      this.container.set(this.book.ncxPath, buildNcx({ ncxPath: this.book.ncxPath, uid: this.book.metadata.uniqueIdentifier ?? '', title, author: this.book.metadata.creators[0]?.name, toc }));
    }
    this.book = openContainer(this.container);
  }

  /* ——— resources ——— */

  addResource(name: string, data: Uint8Array): string {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    const mediaType = EXT_MEDIA[ext];
    if (!mediaType) throw new Error(`Unsupported file type: .${ext}`);
    const kind = mediaType.startsWith('image/') ? 'image' : mediaType.startsWith('font/') ? 'font' : mediaType === 'text/css' ? 'style' : 'chapter';
    return this.transaction(`Add ${name}`, () => {
      const dir = kind === 'image' || kind === 'font' ? this.resourceDir(kind) : kind === 'style' ? dirname(this.files().find((f) => f.kind === 'style')?.path ?? `${this.root}/x`) : this.chapterDir();
      const path = this.uniquePath(dir, name.replace(/[^\w.\-]+/g, '_'));
      this.container.set(path, data);
      const doc = this.opf();
      const id = this.addManifest(doc, path, mediaType);
      if (kind === 'chapter') {
        const ref = doc.createElementNS(OPF_NS, 'itemref');
        ref.setAttribute('idref', id);
        this.el(doc, 'spine').appendChild(ref);
      }
      this.saveOpf(doc);
      return path;
    });
  }

  replaceResource(path: string, data: Uint8Array): void {
    this.transaction(`Replace ${path.split('/').pop()}`, () => this.container.set(path, data));
  }

  setCover(path: string): void {
    this.transaction('Set cover', () => {
      const item = manifestByPath(this.book, path);
      if (!item) throw new Error('Not in the manifest');
      const doc = this.opf();
      for (const el of Array.from(doc.getElementsByTagNameNS(OPF_NS, 'item'))) {
        const props = (el.getAttribute('properties') ?? '').split(/\s+/).filter((p) => p && p !== 'cover-image');
        if (el.getAttribute('id') === item.id && this.book.majorVersion === 3) props.push('cover-image');
        if (props.length) el.setAttribute('properties', props.join(' '));
        else el.removeAttribute('properties');
      }
      const meta = this.el(doc, 'metadata');
      for (const m of Array.from(meta.getElementsByTagName('meta'))) if (m.getAttribute('name') === 'cover') meta.removeChild(m);
      const m = doc.createElementNS(OPF_NS, 'meta');
      m.setAttribute('name', 'cover');
      m.setAttribute('content', item.id);
      meta.appendChild(m);
      this.saveOpf(doc);
    });
  }

  coverPath(): string | null {
    const id = this.book.metadata.coverImageId;
    return id ? (this.book.manifest.find((m) => m.id === id)?.path ?? null) : null;
  }

  /* ——— search and replace ——— */

  /**
   * Replace in the text of every chapter (never inside markup). Returns the
   * number of replacements and files changed. Throws on an invalid regex.
   */
  replaceAll(find: string, replacement: string, opts: { regex?: boolean; matchCase?: boolean } = {}): { count: number; files: number } {
    if (!find) return { count: 0, files: 0 };
    const re = new RegExp(opts.regex ? find : escapeRegExp(find), opts.matchCase ? 'g' : 'gi');
    let count = 0;
    let files = 0;
    const work = () => {
      for (const ch of this.chapters()) {
        const src = this.read(ch.path);
        const { doc, problems } = parseXml(src);
        if (!doc || problems.some((p) => p.level === 'fatal' || p.level === 'error') || !doc.documentElement) continue;
        let changed = false;
        const walk = (n: Node) => {
          if (n.nodeType === 3) {
            const v = (n as Text).data;
            const nv = v.replace(re, (...args) => {
              count++;
              return opts.regex ? expand(replacement, args) : replacement;
            });
            if (nv !== v) {
              (n as Text).data = nv;
              changed = true;
            }
            return;
          }
          const name = (n as Element).localName;
          if (name === 'script' || name === 'style' || name === 'head') return;
          for (let c = n.firstChild; c; c = c.nextSibling) walk(c);
        };
        walk(doc.documentElement);
        if (changed) {
          files++;
          this.container.set(ch.path, serializeDocument(doc, src.trimStart().startsWith('<?xml')));
        }
      }
    };
    this.transaction(`Replace “${find}”`, work);
    if (count === 0) this.undoStack.pop();
    return { count, files };
  }

  /** Count matches without changing anything. */
  countMatches(find: string, opts: { regex?: boolean; matchCase?: boolean } = {}): number {
    if (!find) return 0;
    const re = new RegExp(opts.regex ? find : escapeRegExp(find), opts.matchCase ? 'g' : 'gi');
    let n = 0;
    for (const ch of this.chapters()) {
      const { doc } = parseXml(this.read(ch.path));
      const body = doc?.getElementsByTagName('body')[0];
      n += (body?.textContent ?? '').match(re)?.length ?? 0;
    }
    return n;
  }

  /* ——— export ——— */

  toZip(): Uint8Array {
    return this.container.toZip();
  }
}

/** $1, $2 and $& in a regex replacement. */
function expand(rep: string, args: unknown[]): string {
  const groups = args.slice(0, -2).filter((a) => typeof a === 'string' || a === undefined) as (string | undefined)[];
  return rep.replace(/\$(\d{1,2}|&)/g, (m, g: string) => (g === '&' ? (groups[0] ?? '') : (groups[Number(g)] ?? m)));
}
