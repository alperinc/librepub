/**
 * DOCX (Office Open XML, ECMA-376) → IR.
 *
 * Reads paragraphs, heading styles (by style name or outline level), lists,
 * bold/italic/underline/strike/super/subscript/small caps, hyperlinks
 * (external and bookmarks), footnotes and endnotes, images, tables, page
 * breaks and core document properties.
 */
import { readZip } from '../zip/zip.js';
import type { BookDoc, Block, Inline, Note, Resource, BookMeta, TableRow } from '../doc/model.js';
import { trimInlines, normalizeInlines, emptyMeta } from '../doc/model.js';
import { parseXml, elementChildren, textContent, attr } from '../xml/dom.js';

/** Case-sensitive local name (OOXML names are camelCase). */
function localName(el: Element): string {
  return el.localName || el.nodeName.replace(/^.*:/, '');
}

function descendantsByName(root: Element | Document, name: string): Element[] {
  const out: Element[] = [];
  const stack: Element[] = [...elementChildren(root)].reverse();
  while (stack.length) {
    const el = stack.pop()!;
    if (localName(el) === name) out.push(el);
    const kids = elementChildren(el);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
  return out;
}
import { decodeText } from '../util/bytes.js';
import { resolve, basename } from '../util/path.js';
import { imageInfo } from '../util/image-info.js';
import { splitChapters } from './from-html.js';
import { titleFromFileName, type TextImportOptions } from './import-text.js';
import { detectLanguage } from '../text/lang-detect.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

interface Rel {
  type: string;
  target: string;
  external: boolean;
}

function wAttr(el: Element, name: string): string | null {
  return el.getAttributeNS(W, name) || el.getAttribute(`w:${name}`) || null;
}

function child(el: Element, name: string): Element | null {
  return elementChildren(el).find((c) => localName(c) === name) ?? null;
}

function onOff(el: Element | null): boolean {
  if (!el) return false;
  const v = wAttr(el, 'val');
  return v === null || !/^(0|false|off|none)$/i.test(v);
}

function readRels(files: Map<string, Uint8Array>, path: string): Map<string, Rel> {
  const relsPath = path.replace(/([^/]+)$/, '_rels/$1.rels');
  const out = new Map<string, Rel>();
  const src = files.get(relsPath);
  if (!src) return out;
  const { doc } = parseXml(decodeText(src).text);
  if (!doc) return out;
  for (const r of descendantsByName(doc, 'Relationship')) {
    const external = attr(r, 'TargetMode') === 'External';
    const target = attr(r, 'Target') ?? '';
    out.set(attr(r, 'Id') ?? '', { type: attr(r, 'Type') ?? '', target: external ? target : resolve(path, target) ?? target, external });
  }
  return out;
}

interface Ctx {
  files: Map<string, Uint8Array>;
  rels: Map<string, Rel>;
  styles: Map<string, { name: string; outline?: number; basedOn?: string }>;
  numFmt: Map<string, Map<number, string>>;
  resources: Resource[];
  resByTarget: Map<string, string>;
  footnotes: Map<string, Element>;
  endnotes: Map<string, Element>;
  notes: Note[];
  noteCounter: number;
  warnings: string[];
}

function headingLevel(ctx: Ctx, pPr: Element | null): number {
  if (!pPr) return 0;
  const ol = child(pPr, 'outlineLvl');
  if (ol) {
    const v = Number(wAttr(ol, 'val'));
    if (v >= 0 && v < 6) return v + 1;
  }
  const ps = child(pPr, 'pStyle');
  let id = ps ? wAttr(ps, 'val') : null;
  for (let depth = 0; id && depth < 5; depth++) {
    const s = ctx.styles.get(id);
    const name = (s?.name ?? id).toLowerCase().replace(/\s+/g, '');
    let m = /^(?:heading|başlık|baslik|titre|überschrift|ueberschrift)(\d)$/.exec(name);
    if (m) return Math.min(6, Number(m[1]));
    if (name === 'title' || name === 'konubaşlığı' || name === 'puesto') return 1;
    if (s?.outline !== undefined) return s.outline + 1;
    id = s?.basedOn ?? null;
    m = null;
  }
  return 0;
}

function styleName(ctx: Ctx, pPr: Element | null): string {
  const ps = pPr ? child(pPr, 'pStyle') : null;
  const id = ps ? wAttr(ps, 'val') : null;
  return id ? (ctx.styles.get(id)?.name ?? id).toLowerCase() : '';
}

function imageFromBlip(ctx: Ctx, el: Element): Inline | null {
  const blip = descendantsByName(el, 'blip')[0];
  const rid = blip ? blip.getAttributeNS(R, 'embed') || blip.getAttribute('r:embed') : null;
  if (!rid) return null;
  const rel = ctx.rels.get(rid);
  if (!rel || rel.external) return null;
  let id = ctx.resByTarget.get(rel.target);
  if (!id) {
    const data = ctx.files.get(rel.target);
    const info = data ? imageInfo(data) : null;
    if (!data || !info || !['png', 'jpeg', 'gif', 'webp', 'svg'].includes(info.type)) {
      ctx.warnings.push(`Image "${basename(rel.target)}" is in an unsupported format (e.g. EMF/WMF) and was skipped`);
      return null;
    }
    id = `img${ctx.resources.length + 1}`;
    ctx.resources.push({ id, name: basename(rel.target), mediaType: info.mediaType, data });
    ctx.resByTarget.set(rel.target, id);
  }
  const docPr = descendantsByName(el, 'docPr')[0];
  return { t: 'img', src: id, alt: (docPr && (attr(docPr, 'descr') || attr(docPr, 'title'))) || '' };
}

function runInlines(ctx: Ctx, r: Element): Inline[] {
  const rPr = child(r, 'rPr');
  const out: Inline[] = [];
  for (const k of elementChildren(r)) {
    const n = localName(k);
    if (n === 't') out.push({ t: 'text', v: k.textContent ?? '' });
    else if (n === 'tab') out.push({ t: 'text', v: '\t' });
    else if (n === 'br' || n === 'cr') {
      if (wAttr(k, 'type') !== 'page') out.push({ t: 'br' });
    } else if (n === 'noBreakHyphen') out.push({ t: 'text', v: '‑' });
    else if (n === 'softHyphen') out.push({ t: 'text', v: '­' });
    else if (n === 'sym') {
      const ch = wAttr(k, 'char');
      if (ch) out.push({ t: 'text', v: String.fromCodePoint(parseInt(ch, 16) & 0xffff) });
    } else if (n === 'drawing' || n === 'pict' || n === 'object') {
      const img = imageFromBlip(ctx, k) ?? (() => {
        const imagedata = descendantsByName(k, 'imagedata')[0];
        const rid = imagedata ? imagedata.getAttributeNS(R, 'id') || imagedata.getAttribute('r:id') : null;
        if (!rid) return null;
        const rel = ctx.rels.get(rid);
        if (!rel) return null;
        const data = ctx.files.get(rel.target);
        const info = data ? imageInfo(data) : null;
        if (!data || !info) return null;
        const id = `img${ctx.resources.length + 1}`;
        ctx.resources.push({ id, name: basename(rel.target), mediaType: info.mediaType, data });
        return { t: 'img', src: id, alt: '' } as Inline;
      })();
      if (img) out.push(img);
    } else if (n === 'footnoteReference' || n === 'endnoteReference') {
      const id = wAttr(k, 'id') ?? '';
      const map = n === 'footnoteReference' ? ctx.footnotes : ctx.endnotes;
      const body = map.get(id);
      if (!body) continue;
      const noteId = `${n === 'footnoteReference' ? 'fn' : 'en'}${id}`;
      const label = String(++ctx.noteCounter);
      out.push({ t: 'noteref', note: noteId, label });
      const blocks = bodyBlocks(ctx, body);
      ctx.notes.push({ id: noteId, label, c: blocks.length ? blocks : [{ t: 'p', c: [] }] });
    }
  }
  if (!rPr) return out;
  let res = out;
  const vert = child(rPr, 'vertAlign');
  const va = vert ? wAttr(vert, 'val') : null;
  // Note reference runs are styled superscript already.
  if (res.some((i) => i.t === 'noteref')) return res;
  if (onOff(child(rPr, 'smallCaps'))) res = [{ t: 'smallcaps', c: res }];
  if (onOff(child(rPr, 'strike')) || onOff(child(rPr, 'dstrike'))) res = [{ t: 's', c: res }];
  const u = child(rPr, 'u');
  if (u && wAttr(u, 'val') !== 'none') res = [{ t: 'u', c: res }];
  if (onOff(child(rPr, 'i')) || onOff(child(rPr, 'iCs'))) res = [{ t: 'em', c: res }];
  if (onOff(child(rPr, 'b')) || onOff(child(rPr, 'bCs'))) res = [{ t: 'strong', c: res }];
  if (va === 'superscript') res = [{ t: 'sup', c: res }];
  else if (va === 'subscript') res = [{ t: 'sub', c: res }];
  return res;
}

function paragraphInlines(ctx: Ctx, p: Element): Inline[] {
  const out: Inline[] = [];
  const walk = (el: Element) => {
    for (const k of elementChildren(el)) {
      const n = localName(k);
      if (n === 'r') out.push(...runInlines(ctx, k));
      else if (n === 'hyperlink') {
        const rid = k.getAttributeNS(R, 'id') || k.getAttribute('r:id');
        const anchor = wAttr(k, 'anchor');
        const inner: Inline[] = [];
        for (const r of elementChildren(k)) if (localName(r) === 'r') inner.push(...runInlines(ctx, r));
        const rel = rid ? ctx.rels.get(rid) : undefined;
        const href = rel?.external ? rel.target : anchor ? `#${anchor}` : null;
        if (href && !/^javascript:/i.test(href)) out.push({ t: 'link', href, c: inner });
        else out.push(...inner);
      } else if (n === 'bookmarkStart') {
        const name = wAttr(k, 'name');
        if (name && name !== '_GoBack') out.push({ t: 'anchor', id: name });
      } else if (n === 'ins' || n === 'smartTag' || n === 'sdt' || n === 'sdtContent' || n === 'customXml' || n === 'fldSimple') walk(k);
      // w:del (tracked deletions) is intentionally skipped.
    }
  };
  walk(p);
  return trimInlines(normalizeInlines(out));
}

function bodyBlocks(ctx: Ctx, body: Element): Block[] {
  const blocks: Block[] = [];
  let list: { numId: string; ordered: boolean; items: Block[][] } | null = null;
  const flushList = () => {
    if (list) blocks.push({ t: 'list', ordered: list.ordered, items: list.items });
    list = null;
  };
  for (const el of elementChildren(body)) {
    const n = localName(el);
    if (n === 'sdt') {
      const content = child(el, 'sdtContent');
      if (content) blocks.push(...bodyBlocks(ctx, content));
      continue;
    }
    if (n === 'tbl') {
      flushList();
      const rows: TableRow[] = [];
      for (const tr of elementChildren(el).filter((x) => localName(x) === 'tr')) {
        const cells = elementChildren(tr)
          .filter((x) => localName(x) === 'tc')
          .map((tc) => {
            const span = child(child(tc, 'tcPr') ?? tc, 'gridSpan');
            const inl: Inline[] = [];
            for (const p of elementChildren(tc).filter((x) => localName(x) === 'p')) {
              if (inl.length) inl.push({ t: 'br' });
              inl.push(...paragraphInlines(ctx, p));
            }
            return { header: !!child(child(tr, 'trPr') ?? tr, 'tblHeader'), c: inl, colspan: span ? Number(wAttr(span, 'val')) : undefined };
          });
        rows.push({ cells });
      }
      blocks.push({ t: 'table', rows });
      continue;
    }
    if (n !== 'p') continue;
    const pPr = child(el, 'pPr');
    // Page breaks before the paragraph mark a chapter boundary only via headings; keep text flow.
    const inl = paragraphInlines(ctx, el);
    const level = headingLevel(ctx, pPr);
    const numPr = pPr ? child(pPr, 'numPr') : null;
    const sname = styleName(ctx, pPr);
    if (numPr && !level) {
      const numIdEl = child(numPr, 'numId');
      const ilvlEl = child(numPr, 'ilvl');
      const numId = numIdEl ? wAttr(numIdEl, 'val') ?? '' : '';
      const ilvl = ilvlEl ? Number(wAttr(ilvlEl, 'val')) : 0;
      if (numId !== '0') {
        const fmt = ctx.numFmt.get(numId)?.get(ilvl) ?? 'bullet';
        const ordered = fmt !== 'bullet' && fmt !== 'none';
        if (!list || list.numId !== numId) {
          flushList();
          list = { numId, ordered, items: [] };
        }
        list.items.push([{ t: 'p', c: inl }]);
        continue;
      }
    }
    flushList();
    if (!inl.length) continue;
    if (level) {
      blocks.push({ t: 'h', level: level as 1, c: inl });
      continue;
    }
    if (inl.length === 1 && inl[0].t === 'img') {
      blocks.push({ t: 'figure', src: inl[0].src, alt: inl[0].alt });
      continue;
    }
    const jc = pPr ? child(pPr, 'jc') : null;
    const align = jc ? wAttr(jc, 'val') : null;
    const p: Block = { t: 'p', c: inl, align: align === 'center' ? 'center' : align === 'right' || align === 'end' ? 'right' : undefined };
    if (/quote|alıntı|citation|zitat/.test(sname)) blocks.push({ t: 'quote', c: [p] });
    else blocks.push(p);
  }
  flushList();
  return blocks;
}

export function importDocx(bytes: Uint8Array, opts: TextImportOptions = {}): BookDoc {
  const zip = readZip(bytes);
  const files = new Map<string, Uint8Array>();
  for (const e of zip.entries) if (e.data) files.set(e.name, e.data);
  const ct = files.get('[Content_Types].xml');
  if (!ct || !decodeText(ct).text.includes('wordprocessingml')) throw new Error('Not a Word (DOCX) document');
  // Find the main document through the package relationships.
  const pkgRels = readRels(files, '');
  const mainRel = [...pkgRels.values()].find((r) => r.type.endsWith('/officeDocument'));
  const mainPath = mainRel?.target ?? 'word/document.xml';
  const mainSrc = files.get(mainPath);
  if (!mainSrc) throw new Error('The DOCX has no main document part');
  const { doc } = parseXml(decodeText(mainSrc).text);
  if (!doc) throw new Error('The DOCX main document is not well-formed XML');
  const rels = readRels(files, mainPath);
  const ctx: Ctx = { files, rels, styles: new Map(), numFmt: new Map(), resources: [], resByTarget: new Map(), footnotes: new Map(), endnotes: new Map(), notes: [], noteCounter: 0, warnings: [] };

  const part = (type: string) => [...rels.values()].find((r) => r.type.endsWith(`/${type}`))?.target;
  const stylesSrc = part('styles') ? files.get(part('styles')!) : undefined;
  if (stylesSrc) {
    const sd = parseXml(decodeText(stylesSrc).text).doc;
    for (const s of sd ? descendantsByName(sd, 'style') : []) {
      const id = wAttr(s, 'styleId');
      if (!id) continue;
      const name = child(s, 'name');
      const pPr = child(s, 'pPr');
      const ol = pPr ? child(pPr, 'outlineLvl') : null;
      const based = child(s, 'basedOn');
      ctx.styles.set(id, { name: name ? wAttr(name, 'val') ?? id : id, outline: ol ? Number(wAttr(ol, 'val')) : undefined, basedOn: based ? wAttr(based, 'val') ?? undefined : undefined });
    }
  }
  const numSrc = part('numbering') ? files.get(part('numbering')!) : undefined;
  if (numSrc) {
    const nd = parseXml(decodeText(numSrc).text).doc;
    if (nd) {
      const abstract = new Map<string, Map<number, string>>();
      for (const a of descendantsByName(nd, 'abstractNum')) {
        const levels = new Map<number, string>();
        for (const lvl of elementChildren(a).filter((x) => localName(x) === 'lvl')) {
          const fmt = child(lvl, 'numFmt');
          levels.set(Number(wAttr(lvl, 'ilvl')), fmt ? wAttr(fmt, 'val') ?? 'bullet' : 'bullet');
        }
        abstract.set(wAttr(a, 'abstractNumId') ?? '', levels);
      }
      for (const num of descendantsByName(nd, 'num')) {
        const ref = child(num, 'abstractNumId');
        const lv = ref ? abstract.get(wAttr(ref, 'val') ?? '') : undefined;
        if (lv) ctx.numFmt.set(wAttr(num, 'numId') ?? '', lv);
      }
    }
  }
  for (const [type, map] of [['footnotes', ctx.footnotes], ['endnotes', ctx.endnotes]] as const) {
    const p = part(type);
    const src = p ? files.get(p) : undefined;
    if (!src) continue;
    const nd = parseXml(decodeText(src).text).doc;
    for (const n of nd ? descendantsByName(nd, type === 'footnotes' ? 'footnote' : 'endnote') : []) {
      const t = wAttr(n, 'type');
      if (t === 'separator' || t === 'continuationSeparator' || t === 'continuationNotice') continue;
      map.set(wAttr(n, 'id') ?? '', n);
    }
    // Note bodies use their own relationships for hyperlinks/images.
  }

  const body = descendantsByName(doc, 'body')[0];
  if (!body) throw new Error('The DOCX has no body');
  const blocks = bodyBlocks(ctx, body);

  // Core properties.
  const meta: Partial<BookMeta> = {};
  const core = files.get('docProps/core.xml');
  if (core) {
    const cd = parseXml(decodeText(core).text).doc;
    if (cd) {
      const get = (n: string) => textContent(descendantsByName(cd, n)[0]) || undefined;
      meta.title = get('title');
      const creator = get('creator');
      if (creator && !/^(user|admin|administrator|kullanıcı|microsoft|owner)$/i.test(creator)) meta.creators = [{ name: creator, role: 'aut' }];
      meta.description = get('description');
      meta.language = get('language');
      const subject = get('subject');
      const kw = get('keywords');
      meta.subjects = [subject, ...(kw ? kw.split(/\s*[,;]\s*/) : [])].filter(Boolean) as string[];
    }
  }
  const m = { ...emptyMeta(), ...Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined)) } as BookMeta;
  if (opts.title) m.title = opts.title;
  if (!m.title || m.title === 'Untitled') {
    const firstTitle = blocks.find((b) => b.t === 'h');
    m.title = titleFromFileName(opts.fileName) ?? (firstTitle && firstTitle.t === 'h' ? firstTitle.c.map((c) => ('v' in c ? c.v : '')).join('') : 'Untitled');
  }
  if (opts.author) m.creators = [{ name: opts.author, role: 'aut' }];
  if (opts.language) m.language = opts.language;
  else if (!meta.language) {
    const sample = blocks.slice(0, 200).map((b) => (b.t === 'p' ? b.c.map((c) => ('v' in c ? c.v : '')).join('') : '')).join(' ');
    m.language = detectLanguage(sample)?.language ?? 'en';
  }
  return { meta: m, chapters: splitChapters(blocks, ctx.notes, { level: 'auto', defaultTitle: m.title }), resources: ctx.resources, warnings: ctx.warnings };
}
