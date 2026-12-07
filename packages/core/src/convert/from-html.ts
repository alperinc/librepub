/**
 * HTML / XHTML → IR. Handles content documents from EPUBs, standalone HTML
 * files, Markdown output and MOBI markup. Scripts, forms and embedded objects
 * never reach the IR, so imported HTML is sanitised by construction.
 */
import type { Block, Inline, Note, Chapter, Align, TableRow } from '../doc/model.js';
import { normalizeInlines, trimInlines, inlineText, uid } from '../doc/model.js';
import { type LiteElement, type LiteNode, findAll, liteText } from './lite-dom.js';

export interface HtmlToIrOptions {
  /** Map an image src to a resource id (or null to drop the image). */
  resolveResource?(src: string): string | null;
  /** Map an href to "#id" (internal) or an absolute URL; return null to drop the link. */
  resolveLink?(href: string): string | null;
  /** Map an element id to the id used in the IR (e.g. to prefix ids per file). */
  mapId?(id: string): string;
  /** Collect non-fatal problems. */
  warn?(message: string): void;
}

export interface HtmlToIrResult {
  blocks: Block[];
  notes: Note[];
}

const SKIP = new Set(['script', 'style', 'head', 'noscript', 'template', 'iframe', 'object', 'embed', 'button', 'input', 'select', 'textarea', 'form', 'canvas', 'audio', 'video', 'map', 'title', 'meta', 'link', 'base']);
const BLOCK = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'li', 'pre', 'hr', 'figure', 'table', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'dl', 'dt', 'dd', 'address', 'body', 'html', 'center', 'figcaption', 'hgroup', 'details', 'summary', 'svg', 'math', 'img']);
const CONTAINER = new Set(['section', 'article', 'main', 'header', 'footer', 'body', 'html', 'hgroup', 'details', 'nav', 'address']);

function epubTypes(el: LiteElement): string[] {
  return (el.attrs['epub:type'] ?? '').split(/\s+/).filter(Boolean);
}

function classes(el: LiteElement): string[] {
  return (el.attrs['class'] ?? '').toLowerCase().split(/\s+/).filter(Boolean);
}

function isNoteElement(el: LiteElement): boolean {
  const t = epubTypes(el);
  const role = el.attrs['role'] ?? '';
  return t.some((x) => ['footnote', 'endnote', 'rearnote', 'note'].includes(x)) || role === 'doc-footnote' || role === 'doc-endnote';
}

function isNotesContainer(el: LiteElement): boolean {
  const t = epubTypes(el);
  const role = el.attrs['role'] ?? '';
  const c = classes(el);
  return t.includes('footnotes') || t.includes('endnotes') || t.includes('rearnotes') || role === 'doc-endnotes' || c.includes('footnotes') || c.includes('footnotes-list');
}

function alignOf(el: LiteElement): Align | undefined {
  const style = (el.attrs['style'] ?? '').toLowerCase();
  const m = /text-align\s*:\s*(center|right|left|justify)/.exec(style);
  if (m) return m[1] as Align;
  const c = classes(el);
  if (el.name === 'center' || c.some((x) => /^(center|centered|centre|text-center|ortala)$/.test(x) || /center/.test(x))) return 'center';
  if (c.some((x) => /^(right|text-right|align-right)$/.test(x))) return 'right';
  const align = el.attrs['align']?.toLowerCase();
  if (align === 'center' || align === 'right') return align;
  return undefined;
}

export function liteToBlocks(root: LiteElement, options: HtmlToIrOptions = {}): HtmlToIrResult {
  const mapId = options.mapId ?? ((id: string) => id);
  const notes: Note[] = [];
  const noteIds = new Set<string>();
  const noteEls = new Set<LiteElement>();

  // Pre-pass: find footnote bodies so links to them become note references.
  for (const el of findAll(root, (e) => isNoteElement(e) || isNotesContainer(e))) {
    if (isNoteElement(el) && el.attrs.id) {
      noteIds.add(el.attrs.id);
      noteEls.add(el);
    } else if (isNotesContainer(el)) {
      noteEls.add(el);
      for (const li of findAll(el, (e) => (e.name === 'li' || e.name === 'aside' || e.name === 'div' || e.name === 'p') && !!e.attrs.id)) {
        noteIds.add(li.attrs.id);
      }
    }
  }
  let noteCounter = 0;
  const noteLabel = new Map<string, string>();

  const resolveLink = (href: string): string | null => {
    if (options.resolveLink) return options.resolveLink(href);
    if (href.startsWith('#')) return `#${mapId(href.slice(1))}`;
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return /^javascript:/i.test(href) ? null : href;
    return null;
  };

  const noteTarget = (href: string): string | null => {
    const hash = href.indexOf('#');
    if (hash < 0) return null;
    const id = href.slice(hash + 1);
    return noteIds.has(id) ? id : null;
  };

  // ---- inline conversion ----
  const inlines = (nodes: LiteNode[], pre = false): Inline[] => {
    const out: Inline[] = [];
    for (const n of nodes) out.push(...inline(n, pre));
    return out;
  };

  const inline = (n: LiteNode, pre: boolean): Inline[] => {
    if (n.type === 'text') return [{ t: 'text', v: pre ? n.value : n.value.replace(/[\s\u000a]+/g, ' ') }];
    const el = n;
    if (SKIP.has(el.name) || noteEls.has(el)) return [];
    const kids = () => inlines(el.children, pre);
    const anchorFirst = (res: Inline[]): Inline[] => (el.attrs.id && !['a'].includes(el.name) ? [{ t: 'anchor', id: mapId(el.attrs.id) }, ...res] : res);
    switch (el.name) {
      case 'em':
      case 'i':
      case 'cite':
      case 'dfn':
      case 'var':
        return anchorFirst([{ t: 'em', c: kids() }]);
      case 'strong':
      case 'b':
        return anchorFirst([{ t: 'strong', c: kids() }]);
      case 'u':
      case 'ins':
        return anchorFirst([{ t: 'u', c: kids() }]);
      case 's':
      case 'strike':
      case 'del':
        return anchorFirst([{ t: 's', c: kids() }]);
      case 'sup': {
        // <sup><a href="#fn1">1</a></sup> is a note reference.
        const only = el.children.filter((c) => !(c.type === 'text' && !c.value.trim()));
        if (only.length === 1 && only[0].type === 'el' && only[0].name === 'a' && only[0].attrs.href && noteTarget(only[0].attrs.href)) return inline(only[0], pre);
        return anchorFirst([{ t: 'sup', c: kids() }]);
      }
      case 'sub':
        return anchorFirst([{ t: 'sub', c: kids() }]);
      case 'code':
      case 'kbd':
      case 'samp':
      case 'tt':
        return [{ t: 'code', v: liteText(el) }];
      case 'br':
        return [{ t: 'br' }];
      case 'img': {
        const src = el.attrs.src ?? '';
        const id = src && options.resolveResource ? options.resolveResource(src) : null;
        return id ? [{ t: 'img', src: id, alt: el.attrs.alt ?? '' }] : el.attrs.alt ? [{ t: 'text', v: el.attrs.alt }] : [];
      }
      case 'a': {
        const href = el.attrs.href;
        const out: Inline[] = [];
        const anchorId = el.attrs.id ?? el.attrs.name;
        const types = epubTypes(el);
        const role = el.attrs.role ?? '';
        const fragmentTarget = href ? (noteTarget(href) ?? (href.includes('#') ? href.slice(href.indexOf('#') + 1) : null)) : null;
        if (href && fragmentTarget && (types.includes('noteref') || role === 'doc-noteref' || noteTarget(href))) {
          const target = fragmentTarget;
          const label = liteText(el).replace(/[\[\]()\s]/g, '') || String(noteCounter + 1);
          if (!noteLabel.has(target)) noteLabel.set(target, label);
          noteCounter++;
          return [{ t: 'noteref', note: mapId(target), label }];
        }
        if (role === 'doc-backlink' || types.includes('backlink')) return [];
        if (anchorId) out.push({ t: 'anchor', id: mapId(anchorId) });
        const target = href ? resolveLink(href) : null;
        if (target) out.push({ t: 'link', href: target, c: kids() });
        else out.push(...kids());
        return out;
      }
      case 'span': {
        const style = (el.attrs.style ?? '').toLowerCase();
        const c = classes(el);
        let res: Inline[] = kids();
        if (/font-variant\s*:\s*small-caps/.test(style) || c.some((x) => /small-?caps|smcp/.test(x))) res = [{ t: 'smallcaps', c: res }];
        if (/font-style\s*:\s*italic/.test(style) || c.includes('italic')) res = [{ t: 'em', c: res }];
        if (/font-weight\s*:\s*(bold|[6-9]00)/.test(style) || c.includes('bold')) res = [{ t: 'strong', c: res }];
        if (/text-decoration[^;]*underline/.test(style) || c.includes('underline')) res = [{ t: 'u', c: res }];
        const lang = el.attrs.lang ?? el.attrs['xml:lang'];
        if (lang) res = [{ t: 'span', lang, c: res }];
        return anchorFirst(res);
      }
      default:
        // Unknown inline or block element met in inline context: keep its text.
        return anchorFirst(kids());
    }
  };

  // ---- block conversion ----
  const blocksOf = (el: LiteElement): Block[] => {
    const out: Block[] = [];
    let pending: Inline[] = [];
    let pendingAlign: Align | undefined;
    const flush = () => {
      const c = trimInlines(pending);
      pending = [];
      if (c.length && (inlineText(c).trim() || c.some((i) => i.t === 'img' || i.t === 'anchor'))) {
        // A paragraph that is only one image becomes a figure.
        if (c.length === 1 && c[0].t === 'img') out.push({ t: 'figure', src: c[0].src, alt: c[0].alt });
        else out.push({ t: 'p', c, align: pendingAlign });
      }
      pendingAlign = undefined;
    };
    for (const child of el.children) {
      if (child.type === 'text') {
        if (child.value.trim() || pending.length) pending.push(...inline(child, false));
        continue;
      }
      if (SKIP.has(child.name) || noteEls.has(child)) continue;
      if (child.name === 'nav' && epubTypes(child).some((t) => ['toc', 'landmarks', 'page-list'].includes(t))) continue;
      if (!BLOCK.has(child.name)) {
        pending.push(...inline(child, false));
        continue;
      }
      if (child.name === 'img') {
        const inl = inline(child, false);
        // An image amid text stays inline; alone it becomes a figure (handled in flush).
        pending.push(...inl);
        continue;
      }
      flush();
      out.push(...block(child));
    }
    flush();
    return out;
  };

  const hasBlockChildren = (el: LiteElement) => el.children.some((c) => c.type === 'el' && BLOCK.has(c.name) && c.name !== 'img' && !SKIP.has(c.name));

  const block = (el: LiteElement): Block[] => {
    const id = el.attrs.id ? mapId(el.attrs.id) : undefined;
    const types = epubTypes(el);
    const c = classes(el);
    const m = /^h([1-6])$/.exec(el.name);
    if (m) {
      const content = trimInlines(inlines(el.children));
      if (!inlineText(content).trim() && !content.some((x) => x.t === 'img')) return id ? [{ t: 'p', c: [{ t: 'anchor', id }] }] : [];
      return [{ t: 'h', level: Number(m[1]) as 1, c: content, id }];
    }
    switch (el.name) {
      case 'p': {
        if (hasBlockChildren(el)) return withId(blocksOf(el), id);
        const content = trimInlines(inlines(el.children));
        if (!content.length) return id ? [{ t: 'p', c: [{ t: 'anchor', id }] }] : [];
        if (content.length === 1 && content[0].t === 'img') return [{ t: 'figure', src: content[0].src, alt: content[0].alt, id }];
        const align = alignOf(el);
        const noIndent = c.some((x) => /no-?indent|first|noind/.test(x)) || undefined;
        return [{ t: 'p', c: content, id, align, noIndent }];
      }
      case 'hr':
        return [{ t: 'hr' }];
      case 'pre':
        return [{ t: 'pre', v: liteText(el).replace(/^\n/, ''), id }];
      case 'blockquote':
        return [{ t: 'quote', c: blocksOf(el), id }];
      case 'ul':
      case 'ol': {
        const items: Block[][] = [];
        for (const li of el.children) {
          if (li.type !== 'el') continue;
          if (li.name === 'li') {
            const b = blocksOf(li);
            if (li.attrs.id && b.length) withId(b, mapId(li.attrs.id));
            items.push(b.length ? b : [{ t: 'p', c: [] }]);
          } else if (li.name === 'ul' || li.name === 'ol') {
            const nested = block(li);
            if (items.length) items[items.length - 1].push(...nested);
            else items.push(nested);
          }
        }
        const start = el.attrs.start ? Number(el.attrs.start) : undefined;
        return items.length ? [{ t: 'list', ordered: el.name === 'ol', start: Number.isFinite(start) ? start : undefined, items, id }] : [];
      }
      case 'dl': {
        const out: Block[] = [];
        for (const d of el.children) {
          if (d.type !== 'el') continue;
          if (d.name === 'dt') out.push({ t: 'p', c: [{ t: 'strong', c: trimInlines(inlines(d.children)) }], noIndent: true });
          else if (d.name === 'dd') out.push({ t: 'quote', c: blocksOf(d) });
        }
        return out;
      }
      case 'figure': {
        const img = findAll(el, (e) => e.name === 'img')[0];
        const cap = findAll(el, (e) => e.name === 'figcaption')[0];
        const src = img?.attrs.src;
        const rid = src && options.resolveResource ? options.resolveResource(src) : null;
        const caption = cap ? trimInlines(inlines(cap.children)) : undefined;
        if (!rid) return caption?.length ? [{ t: 'p', c: caption, align: 'center', id }] : [];
        return [{ t: 'figure', src: rid, alt: img.attrs.alt ?? '', caption: caption?.length ? caption : undefined, id }];
      }
      case 'table':
        return [tableBlock(el, id)];
      case 'svg':
      case 'math': {
        options.warn?.(`An inline <${el.name}> could not be converted and was dropped`);
        return [];
      }
      case 'aside':
        return withId(blocksOf(el), id);
      case 'figcaption':
        return [{ t: 'p', c: trimInlines(inlines(el.children)), align: 'center', id }];
      case 'li':
        return blocksOf(el);
    }
    // div and friends
    const role = types.includes('epigraph') || c.includes('epigraph') ? 'epigraph' : types.includes('dedication') || c.includes('dedication') ? 'dedication' : c.some((x) => /poem|verse|stanza|siir|şiir/.test(x)) ? 'poem' : undefined;
    if (role) return [{ t: 'div', role, c: blocksOf(el), id }];
    if (CONTAINER.has(el.name) || hasBlockChildren(el)) return withId(blocksOf(el), id);
    // A div containing only inline content is a paragraph.
    const content = trimInlines(inlines(el.children));
    if (!content.length) return id ? [{ t: 'p', c: [{ t: 'anchor', id }] }] : [];
    if (content.length === 1 && content[0].t === 'img') return [{ t: 'figure', src: content[0].src, alt: content[0].alt, id }];
    return [{ t: 'p', c: content, id, align: alignOf(el) }];
  };

  const tableBlock = (el: LiteElement, id?: string): Block => {
    const rows: TableRow[] = [];
    for (const tr of findAll(el, (e) => e.name === 'tr')) {
      const cells = tr.children
        .filter((x): x is LiteElement => x.type === 'el' && (x.name === 'td' || x.name === 'th'))
        .map((cell) => ({
          header: cell.name === 'th',
          c: trimInlines(inlines(cell.children)),
          colspan: cell.attrs.colspan ? Number(cell.attrs.colspan) : undefined,
          rowspan: cell.attrs.rowspan ? Number(cell.attrs.rowspan) : undefined,
        }));
      if (cells.length) rows.push({ cells });
    }
    return { t: 'table', rows, id };
  };

  const blocks = blocksOf(root);

  // Notes: convert each note body, dropping back-links and leading labels.
  const collectNote = (el: LiteElement) => {
    const id = el.attrs.id;
    if (!id) return;
    const body = blocksOf(el);
    stripBacklinks(body);
    const label = noteLabel.get(id) ?? String(notes.length + 1);
    notes.push({ id: mapId(id), label, c: body.length ? body : [{ t: 'p', c: [{ t: 'text', v: '' }] }] });
  };
  const collected = new Set<string>();
  const collectOnce = (el: LiteElement) => {
    if (!el.attrs.id || collected.has(el.attrs.id)) return;
    collected.add(el.attrs.id);
    collectNote(el);
  };
  for (const el of noteEls) {
    if (isNoteElement(el)) collectOnce(el);
    else for (const li of el.children) if (li.type === 'el' && li.attrs.id) collectOnce(li);
  }
  // Drop notes nobody references? Keep them: an unreferenced endnote is still content.
  return { blocks, notes };
}

function withId(blocks: Block[], id?: string): Block[] {
  if (!id) return blocks;
  const first = blocks[0];
  if (first && 'id' in first && !first.id) (first as { id?: string }).id = id;
  else blocks.unshift({ t: 'p', c: [{ t: 'anchor', id }] });
  return blocks;
}

function stripBacklinks(blocks: Block[]): void {
  for (const b of blocks) {
    if (b.t !== 'p') continue;
    b.c = trimInlines(
      b.c.filter((i) => !(i.t === 'link' && (/^[↩↑⇧^]+$/.test(inlineText(i.c).trim()) || /^#(fnref|ref|noteref)/.test(i.href)))),
    );
    // Leading "1." / "[1]" labels duplicate the note label.
    const first = b.c[0];
    if (first?.t === 'text') first.v = first.v.replace(/^\s*(\[\d+\]|\d+[.)])\s+/, '');
    else if (first?.t === 'link' && /^\[?\d+\]?\.?$/.test(inlineText(first.c).trim())) b.c.shift();
  }
  while (blocks.length && blocks[0].t === 'p' && !inlineText((blocks[0] as { c: Inline[] }).c).trim()) blocks.shift();
}

/**
 * Split a flat block list into chapters at headings of `level` (or the
 * highest heading level present when `level` is "auto"). Notes go to the
 * chapter that references them.
 */
export function splitChapters(blocks: Block[], notes: Note[], opts: { level?: number | 'auto'; defaultTitle?: string } = {}): Chapter[] {
  let level = opts.level ?? 'auto';
  if (level === 'auto') {
    const levels = blocks.filter((b): b is Extract<Block, { t: 'h' }> => b.t === 'h').map((b) => b.level);
    const min = levels.length ? Math.min(...levels) : 0;
    // Only split at a level that occurs more than once (a lone h1 is the book title).
    const count = (l: number) => levels.filter((x) => x === l).length;
    level = min && count(min) > 1 ? min : min && levels.some((l) => l === min + 1 && count(min + 1) > 1) ? min + 1 : min || 1;
  }
  const chapters: Chapter[] = [];
  let cur: Chapter | null = null;
  for (const b of blocks) {
    if (b.t === 'h' && b.level <= (level as number)) {
      cur = { id: b.id ?? uid('ch'), title: inlineText(b.c).trim() || opts.defaultTitle || 'Chapter', blocks: [], notes: [], level: Math.max(1, b.level - (level as number) + 1) };
      if (b.level < (level as number)) cur.level = 1;
      chapters.push(cur);
    }
    if (!cur) {
      cur = { id: uid('ch'), title: opts.defaultTitle ?? '', blocks: [], notes: [] };
      chapters.push(cur);
    }
    cur.blocks.push(b);
  }
  // Attach notes to the chapter that references them (first reference wins).
  const owner = new Map<string, Chapter>();
  const visit = (ch: Chapter, c: Inline[]) => {
    for (const i of c) {
      if (i.t === 'noteref' && !owner.has(i.note)) owner.set(i.note, ch);
      if ('c' in i && Array.isArray(i.c)) visit(ch, i.c);
    }
  };
  const visitBlocks = (ch: Chapter, bs: Block[]) => {
    for (const b of bs) {
      if (b.t === 'p' || b.t === 'h') visit(ch, b.c);
      else if (b.t === 'quote' || b.t === 'div') visitBlocks(ch, b.c);
      else if (b.t === 'list') for (const it of b.items) visitBlocks(ch, it);
      else if (b.t === 'figure' && b.caption) visit(ch, b.caption);
      else if (b.t === 'table') for (const r of b.rows) for (const cell of r.cells) visit(ch, cell.c);
    }
  };
  for (const ch of chapters) visitBlocks(ch, ch.blocks);
  for (const n of notes) (owner.get(n.id) ?? chapters[chapters.length - 1] ?? chapters[0])?.notes.push(n);
  if (!chapters.length && notes.length) chapters.push({ id: uid('ch'), title: opts.defaultTitle ?? 'Notes', blocks: [], notes });
  // Untitled leading chapter (front matter before the first heading).
  for (const ch of chapters) if (!ch.title) ch.title = opts.defaultTitle ?? 'Start';
  return chapters;
}

export function normalizeBlocks(blocks: Block[]): Block[] {
  return blocks.map((b) => (b.t === 'p' || b.t === 'h' ? { ...b, c: normalizeInlines(b.c) } : b));
}
