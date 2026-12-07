/**
 * Plain text, Markdown and standalone HTML importers.
 */
import MarkdownIt from 'markdown-it';
import type { BookDoc, BookMeta, Block, Resource } from '../doc/model.js';
import { emptyMeta, uid } from '../doc/model.js';
import { decodeText } from '../util/bytes.js';
import { parseHtmlLite, find, liteText } from './lite-dom.js';
import { liteToBlocks, splitChapters } from './from-html.js';
import { detectLanguage } from '../text/lang-detect.js';
import { imageInfo } from '../util/image-info.js';

export interface TextImportOptions {
  title?: string;
  author?: string;
  language?: string;
  /** File name, used for the title when none is given. */
  fileName?: string;
}

export function titleFromFileName(name?: string): string | undefined {
  if (!name) return undefined;
  const base = name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  const t = base.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t || undefined;
}

function finishMeta(meta: Partial<BookMeta>, opts: TextImportOptions, sampleText: string): BookMeta {
  const m = { ...emptyMeta(), ...meta } as BookMeta;
  if (opts.title) m.title = opts.title;
  if (!m.title || m.title === 'Untitled') m.title = titleFromFileName(opts.fileName) ?? 'Untitled';
  if (opts.author) m.creators = [{ name: opts.author, role: 'aut' }];
  if (opts.language) m.language = opts.language;
  else if (!meta.language) m.language = detectLanguage(sampleText)?.language ?? 'en';
  return m;
}

// ---------------------------------------------------------------------------
// Plain text
// ---------------------------------------------------------------------------

const HEADING_PATTERNS = [
  /^(?:BÖLÜM|Bölüm|BOLUM|KISIM|Kısım|CHAPTER|Chapter|PART|Part|BOOK|Book|KAPITEL|Kapitel|CHAPITRE|Chapitre|CAPÍTULO|Capítulo|PROLOGUE|Prologue|EPILOGUE|Epilogue|ÖNSÖZ|Önsöz|SONSÖZ|Sonsöz|GİRİŞ|Giriş|PROLOG|Prolog|EPİLOG|Epilog)\b[\s.:-]*([0-9IVXLCDM]+|[A-ZÇĞİÖŞÜa-zçğıöşü]+)?[\s.:-]*.{0,60}$/,
  /^([0-9]{1,3}|[IVXLCDM]{1,7})\.?$/,
  /^([0-9]{1,3}|[IVXLCDM]{1,7})[.)]\s+\S.{0,60}$/,
];
const SCENE_BREAK = /^\s*(?:\*\s*){3,}$|^\s*(?:-\s*){3,}$|^\s*#\s*$|^\s*~{3,}\s*$|^\s*(?:•\s*){3,}$/;

function isHeadingLine(line: string, prevBlank: boolean, nextBlank: boolean): boolean {
  const t = line.trim();
  if (!t || t.length > 80) return false;
  if (HEADING_PATTERNS.some((re) => re.test(t))) return prevBlank || nextBlank;
  // Short ALL-CAPS line set off by blank lines.
  const letters = t.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 3 && letters === letters.toLocaleUpperCase('tr') && letters !== letters.toLocaleLowerCase('tr') && prevBlank && nextBlank && !/[.,;]$/.test(t)) return true;
  return false;
}

function joinWrapped(lines: string[]): string {
  let s = '';
  for (const raw of lines) {
    const l = raw.trim();
    if (!s) {
      s = l;
      continue;
    }
    // De-hyphenate "kelime-\ndevam" when the next part starts lower-case.
    if (/[\p{L}]-$/u.test(s) && /^[\p{Ll}]/u.test(l)) s = s.slice(0, -1) + l;
    else s += ' ' + l;
  }
  return s;
}

export function importTxt(bytes: Uint8Array, opts: TextImportOptions = {}): BookDoc {
  const { text } = decodeText(bytes);
  return importTxtString(text, opts);
}

export function importTxtString(text: string, opts: TextImportOptions = {}): BookDoc {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\u000c/g, '\n\n').split('\n');
  const nonEmpty = lines.filter((l) => l.trim());
  const blankRatio = lines.length ? (lines.length - nonEmpty.length) / lines.length : 0;
  const avgLen = nonEmpty.reduce((a, l) => a + l.trim().length, 0) / Math.max(1, nonEmpty.length);
  // Mode: "blank" = blank lines separate paragraphs; "line" = one paragraph per line; "wrapped" = hard-wrapped prose without blank lines.
  const mode = blankRatio > 0.15 ? 'blank' : avgLen > 100 ? 'line' : 'wrapped';
  const typical = (() => {
    const lens = nonEmpty.map((l) => l.trim().length).sort((a, b) => a - b);
    return lens[Math.floor(lens.length * 0.8)] ?? 70;
  })();

  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (!para.length) return;
    const t = joinWrapped(para);
    para = [];
    if (t) blocks.push({ t: 'p', c: [{ t: 'text', v: t }] });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    const prevBlank = i === 0 || !lines[i - 1].trim();
    const nextBlank = i === lines.length - 1 || !lines[i + 1].trim();
    if (!t) {
      if (mode !== 'wrapped') flush();
      else if (para.length) flush();
      continue;
    }
    if (SCENE_BREAK.test(t)) {
      flush();
      blocks.push({ t: 'hr' });
      continue;
    }
    if (isHeadingLine(t, prevBlank, nextBlank)) {
      flush();
      const prev = blocks[blocks.length - 1];
      // "BÖLÜM 1" followed by a title line: merge into one heading.
      if (prev && prev.t === 'h' && prev.level === 1 && HEADING_PATTERNS[0].test((prev.c[0] as { v: string }).v ?? '') && !HEADING_PATTERNS.some((re) => re.test(t))) {
        (prev.c[0] as { v: string }).v += `: ${t}`;
      } else blocks.push({ t: 'h', level: 1, c: [{ t: 'text', v: t }] });
      continue;
    }
    if (mode === 'line') {
      flush();
      para.push(t);
      flush();
      continue;
    }
    // Indented first line starts a new paragraph in wrapped text.
    if (mode === 'wrapped' && /^\s{2,}|^\t/.test(line) && para.length) flush();
    para.push(t);
    if (mode === 'wrapped' && t.length < typical * 0.65 && /[.!?…:"”»)]$/.test(t)) flush();
  }
  flush();
  const sample = nonEmpty.slice(0, 400).join(' ');
  const meta = finishMeta({}, opts, sample);
  const chapters = splitChapters(blocks, [], { level: 1, defaultTitle: meta.title });
  return { meta, chapters, resources: [], warnings: [] };
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

function parseFrontMatter(src: string): { meta: Partial<BookMeta>; body: string } {
  const meta: Partial<BookMeta> = {};
  let body = src;
  const fm = /^---\s*\n([\s\S]*?)\n(?:---|\.\.\.)\s*\n/.exec(src);
  if (fm) {
    body = src.slice(fm[0].length);
    const creators: BookMeta['creators'] = [];
    for (const line of fm[1].split('\n')) {
      const m = /^([A-Za-z_-]+)\s*:\s*(.*)$/.exec(line);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const value = m[2].trim().replace(/^["']|["']$/g, '');
      if (!value) continue;
      if (key === 'title') meta.title = value;
      else if (key === 'subtitle') meta.subtitle = value;
      else if (key === 'author' || key === 'creator') for (const a of value.replace(/^\[|\]$/g, '').split(/\s*[,;]\s*/)) creators.push({ name: a.replace(/^["']|["']$/g, ''), role: 'aut' });
      else if (key === 'translator') creators.push({ name: value, role: 'trl' });
      else if (key === 'lang' || key === 'language') meta.language = value;
      else if (key === 'publisher') meta.publisher = value;
      else if (key === 'date') meta.date = value;
      else if (key === 'description' || key === 'abstract') meta.description = value;
      else if (key === 'rights' || key === 'license') meta.rights = value;
      else if (key === 'isbn') meta.isbn = value;
      else if (key === 'series') meta.series = value;
      else if (key === 'tags' || key === 'subject' || key === 'keywords') meta.subjects = value.replace(/^\[|\]$/g, '').split(/\s*,\s*/).filter(Boolean);
    }
    if (creators.length) meta.creators = creators;
  } else {
    // Pandoc title block: "% Title\n% Author\n% Date"
    const pd = /^%\s*(.+)\n(?:%\s*(.*)\n)?(?:%\s*(.*)\n)?/.exec(src);
    if (pd) {
      body = src.slice(pd[0].length);
      meta.title = pd[1].trim();
      if (pd[2]) meta.creators = pd[2].split(/\s*;\s*/).map((name) => ({ name, role: 'aut' }));
      if (pd[3]) meta.date = pd[3].trim();
    }
  }
  return { meta, body };
}

/** Convert "[^id]" footnotes to note markup the HTML converter understands. */
function markdownFootnotes(body: string): { body: string; notesHtml: string } {
  const defs = new Map<string, string>();
  const lines = body.split('\n');
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\[\^([^\]\s]+)\]:\s?(.*)$/.exec(lines[i]);
    if (!m) {
      kept.push(lines[i]);
      continue;
    }
    let text = m[2];
    while (i + 1 < lines.length && /^( {2,}|\t)\S/.test(lines[i + 1])) text += '\n' + lines[++i].trim();
    defs.set(m[1], text);
  }
  let n = 0;
  const order: string[] = [];
  const out = kept.join('\n').replace(/\[\^([^\]\s]+)\](?!:)/g, (all, id: string) => {
    if (!defs.has(id)) return all;
    if (!order.includes(id)) order.push(id);
    n++;
    const label = order.indexOf(id) + 1;
    return `<sup><a epub:type="noteref" href="#fn-${encodeURIComponent(id)}">${label}</a></sup>`;
  });
  if (!n) return { body, notesHtml: '' };
  return { body: out, notesHtml: order.map((id) => ({ id, text: defs.get(id)! })).map((d) => `<aside epub:type="footnote" id="fn-${encodeURIComponent(d.id)}">\n\n${d.text}\n\n</aside>`).join('\n') };
}

export function importMarkdown(bytes: Uint8Array, opts: TextImportOptions & { images?: Map<string, Uint8Array> } = {}): BookDoc {
  const { text } = decodeText(bytes);
  return importMarkdownString(text, opts);
}

export function importMarkdownString(src: string, opts: TextImportOptions & { images?: Map<string, Uint8Array> } = {}): BookDoc {
  const { meta: fm, body } = parseFrontMatter(src.replace(/\r\n?/g, '\n'));
  const { body: withRefs, notesHtml } = markdownFootnotes(body);
  const md = new MarkdownIt({ html: true, linkify: true, typographer: false });
  const html = md.render(withRefs) + (notesHtml ? `\n<section epub:type="footnotes">${notesHtml.replace(/<aside([^>]*)>\n\n([\s\S]*?)\n\n<\/aside>/g, (_m, a: string, t: string) => `<aside${a}>${md.render(t)}</aside>`)}</section>` : '');
  const resources: Resource[] = [];
  const warnings: string[] = [];
  const resolveResource = imageResolver(resources, warnings, opts.images);
  const lite = parseHtmlLite(`<body>${html}</body>`);
  const { blocks, notes } = liteToBlocks(lite, { resolveResource, warn: (w) => warnings.push(w) });
  // The first H1 is the book title when front matter gave none.
  const firstH1 = blocks.find((b) => b.t === 'h' && b.level === 1);
  if (!fm.title && firstH1 && blocks.filter((b) => b.t === 'h' && b.level === 1).length === 1 && firstH1.t === 'h') fm.title = firstH1.c.map((c) => ('v' in c ? c.v : '')).join('');
  const meta = finishMeta(fm, opts, body.slice(0, 20000));
  const chapters = splitChapters(blocks, notes, { level: 'auto', defaultTitle: meta.title });
  return { meta, chapters, resources, warnings };
}

/** Resolve data: URIs and supplied image files into IR resources. */
export function imageResolver(resources: Resource[], warnings: string[], files?: Map<string, Uint8Array>): (src: string) => string | null {
  const bySrc = new Map<string, string>();
  return (src: string) => {
    if (bySrc.has(src)) return bySrc.get(src)!;
    let data: Uint8Array | undefined;
    let name = 'image';
    const dataUri = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src);
    if (dataUri) {
      try {
        data = Uint8Array.from(atob(dataUri[2].replace(/\s+/g, '')), (c) => c.charCodeAt(0));
      } catch {
        warnings.push('A malformed data: image was dropped');
        return null;
      }
    } else if (files) {
      const key = decodeURIComponent(src.replace(/^\.\//, '').split(/[?#]/)[0]);
      data = files.get(key) ?? files.get(key.replace(/^.*\//, ''));
      name = key.replace(/^.*\//, '');
    }
    if (!data) {
      if (/^https?:/i.test(src)) warnings.push(`Remote image "${src}" was not downloaded (LibrePub never fetches remote content during conversion)`);
      else warnings.push(`Image "${src}" was not found`);
      bySrc.set(src, '');
      return null;
    }
    const info = imageInfo(data);
    if (!info) {
      warnings.push(`"${src}" is not a supported image`);
      return null;
    }
    const id = uid('img');
    resources.push({ id, name: name.includes('.') ? name : `${name}.${info.type === 'jpeg' ? 'jpg' : info.type}`, mediaType: info.mediaType, data });
    bySrc.set(src, id);
    return id;
  };
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

export function importHtml(bytes: Uint8Array, opts: TextImportOptions & { images?: Map<string, Uint8Array> } = {}): BookDoc {
  const { text } = decodeText(bytes);
  return importHtmlString(text, opts);
}

export function importHtmlString(html: string, opts: TextImportOptions & { images?: Map<string, Uint8Array> } = {}): BookDoc {
  const lite = parseHtmlLite(html);
  const head = find(lite, (e) => e.name === 'head');
  const meta: Partial<BookMeta> = {};
  if (head) {
    const title = find(head, (e) => e.name === 'title');
    if (title) meta.title = liteText(title).trim() || undefined;
    for (const m of [head, ...headMetas(head)]) {
      if (m.name !== 'meta') continue;
      const name = (m.attrs.name ?? m.attrs.property ?? '').toLowerCase();
      const content = m.attrs.content?.trim();
      if (!content) continue;
      if (name === 'author' || name === 'dc.creator') meta.creators = [{ name: content, role: 'aut' }];
      else if (name === 'description' || name === 'dc.description') meta.description = content;
      else if (name === 'keywords') meta.subjects = content.split(/\s*,\s*/).filter(Boolean);
      else if (name === 'dc.publisher') meta.publisher = content;
      else if (name === 'dc.date') meta.date = content;
    }
  }
  const lang = lite.attrs.lang ?? lite.attrs['xml:lang'];
  if (lang) meta.language = lang;
  const body = find(lite, (e) => e.name === 'body') ?? lite;
  const resources: Resource[] = [];
  const warnings: string[] = [];
  const { blocks, notes } = liteToBlocks(body, { resolveResource: imageResolver(resources, warnings, opts.images), warn: (w) => warnings.push(w) });
  const m = finishMeta(meta, opts, liteText(body).slice(0, 20000));
  return { meta: m, chapters: splitChapters(blocks, notes, { level: 'auto', defaultTitle: m.title }), resources, warnings };
}

function headMetas(head: ReturnType<typeof find>): NonNullable<ReturnType<typeof find>>[] {
  if (!head) return [];
  return head.children.filter((c): c is NonNullable<ReturnType<typeof find>> => c.type === 'el' && c.name === 'meta');
}
