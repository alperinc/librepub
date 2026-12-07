/**
 * IR → PDF typesetter (pdf-lib, MIT). Produces a print-ready, tagged-by-
 * structure-free but navigable PDF:
 *   - embedded Unicode fonts (supplied by the caller, e.g. Literata, OFL);
 *   - justified paragraphs with first-line indents, Turkish hyphenation
 *     (rule-based syllabification) and existing/soft hyphen breaks;
 *   - headings with keep-with-next, block quotes, lists, tables, figures
 *     with captions, horizontal rules, preformatted text;
 *   - chapter notes with links in both directions; internal links;
 *   - cover, title page, table of contents with page numbers, running
 *     heads, page numbers, PDF outline (bookmarks) and document metadata.
 */
import { PDFDocument, PDFFont, PDFPage, PDFImage, PDFName, PDFNumber, PDFHexString, PDFArray, PDFDict, PDFRef, PDFString, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { BookDoc, Block, Inline, Chapter } from '../doc/model.js';
import { inlineText } from '../doc/model.js';
import { imageInfo } from '../util/image-info.js';

export interface PdfFonts {
  regular: Uint8Array;
  italic?: Uint8Array;
  bold?: Uint8Array;
  boldItalic?: Uint8Array;
}

export type PageSizeName = 'A4' | 'A5' | 'B5' | 'Letter' | '6x9' | '5x8';

export interface TypesetOptions {
  fonts: PdfFonts;
  pageSize?: PageSizeName | [number, number];
  /** Points. Defaults scale with the page size. */
  margins?: { top: number; bottom: number; inner: number; outer: number };
  fontSize?: number;
  lineHeight?: number;
  justify?: boolean;
  hyphenate?: boolean;
  cover?: boolean;
  titlePage?: boolean;
  toc?: boolean;
  pageNumbers?: boolean;
  runningHeads?: boolean;
  now?: Date;
}

export interface TypesetResult {
  bytes: Uint8Array;
  pages: number;
  warnings: string[];
}

const SIZES: Record<PageSizeName, [number, number]> = {
  A4: [595.28, 841.89],
  A5: [419.53, 595.28],
  B5: [498.9, 708.66],
  Letter: [612, 792],
  '6x9': [432, 648],
  '5x8': [360, 576],
};

const STRINGS: Record<string, { contents: string; notes: string; by: string }> = {
  tr: { contents: 'İçindekiler', notes: 'Notlar', by: '' },
  en: { contents: 'Contents', notes: 'Notes', by: '' },
  de: { contents: 'Inhalt', notes: 'Anmerkungen', by: '' },
  fr: { contents: 'Table des matières', notes: 'Notes', by: '' },
  es: { contents: 'Índice', notes: 'Notas', by: '' },
};

// ---------------------------------------------------------------------------
// Hyphenation
// ---------------------------------------------------------------------------

const TR_VOWELS = new Set('aeıioöuüâîûAEIİOÖUÜÂÎÛ');

/** Turkish syllable boundaries: before a consonant that precedes a vowel, and between two vowels. */
export function turkishHyphenPoints(word: string): number[] {
  const letters = [...word];
  const pts: number[] = [];
  const isV = (c: string) => TR_VOWELS.has(c);
  const isL = (c: string) => /\p{L}/u.test(c);
  for (let i = 1; i < letters.length - 1; i++) {
    const c = letters[i];
    const n = letters[i + 1];
    if (!isL(c) || !isL(n) || !isL(letters[i - 1])) continue;
    if (!isV(c) && isV(n)) pts.push(i);
    else if (isV(c) && isV(letters[i - 1])) pts.push(i);
  }
  // Keep at least two letters on each side; convert code-point indexes to string offsets.
  const offsets: number[] = [];
  for (const p of pts) {
    if (p < 2 || letters.length - p < 2) continue;
    offsets.push(letters.slice(0, p).join('').length);
  }
  return offsets;
}

function hyphenPoints(word: string, lang: string, enabled: boolean): number[] {
  const pts = new Set<number>();
  for (let i = 0; i < word.length; i++) if ((word[i] === '-' || word[i] === '­') && i > 0 && i < word.length - 1) pts.add(i + 1);
  if (enabled && (lang === 'tr' || lang === 'az') && /^[\p{L}]+$/u.test(word)) for (const p of turkishHyphenPoints(word)) pts.add(p);
  return [...pts].sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// Inline flattening
// ---------------------------------------------------------------------------

interface Style {
  b: boolean;
  i: boolean;
  sup: boolean;
  sub: boolean;
  u: boolean;
  s: boolean;
  caps: boolean;
  link?: string;
  scale: number;
}

const PLAIN: Style = { b: false, i: false, sup: false, sub: false, u: false, s: false, caps: false, scale: 1 };

type Piece = { k: 'text'; text: string; style: Style } | { k: 'anchor'; id: string } | { k: 'br' } | { k: 'img'; src: string; alt: string; style: Style };

function flatten(c: Inline[], style: Style, out: Piece[], lang: string): void {
  for (const i of c) {
    switch (i.t) {
      case 'text':
        out.push({ k: 'text', text: style.caps ? i.v.toLocaleUpperCase(lang) : i.v, style });
        break;
      case 'code':
        out.push({ k: 'text', text: i.v, style });
        break;
      case 'em':
        flatten(i.c, { ...style, i: !style.i }, out, lang);
        break;
      case 'strong':
        flatten(i.c, { ...style, b: true }, out, lang);
        break;
      case 'u':
        flatten(i.c, { ...style, u: true }, out, lang);
        break;
      case 's':
        flatten(i.c, { ...style, s: true }, out, lang);
        break;
      case 'sup':
        flatten(i.c, { ...style, sup: true }, out, lang);
        break;
      case 'sub':
        flatten(i.c, { ...style, sub: true }, out, lang);
        break;
      case 'smallcaps':
        flatten(i.c, { ...style, caps: true, scale: style.scale * 0.82 }, out, lang);
        break;
      case 'link':
        flatten(i.c, { ...style, link: i.href }, out, lang);
        break;
      case 'noteref':
        out.push({ k: 'anchor', id: `ref-${i.note}` });
        out.push({ k: 'text', text: i.label, style: { ...style, sup: true, link: `#${i.note}` } });
        break;
      case 'br':
        out.push({ k: 'br' });
        break;
      case 'img':
        out.push({ k: 'img', src: i.src, alt: i.alt, style });
        break;
      case 'anchor':
        out.push({ k: 'anchor', id: i.id });
        break;
      case 'span':
        flatten(i.c, style, out, lang);
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// Typesetter
// ---------------------------------------------------------------------------

interface WordPart {
  text: string;
  style: Style;
  width: number;
  size: number;
  font: PDFFont;
  img?: { image: PDFImage; w: number; h: number };
}

interface Word {
  parts: WordPart[];
  width: number;
  anchors: string[];
  /** Hyphen added by line breaking. */
  hyphen?: boolean;
}

type Token = { k: 'word'; word: Word } | { k: 'space' } | { k: 'br' };

interface Line {
  words: Word[];
  natural: number;
  spaces: number;
  last: boolean;
  height: number;
  ascent: number;
  anchors: string[];
}

interface LinkRect {
  page: PDFPage;
  rect: [number, number, number, number];
  href: string;
}

interface ParaStyle {
  size: number;
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'right' | 'center' | 'justify';
  indent?: number;
  left?: number;
  right?: number;
  before?: number;
  after?: number;
  keepWithNext?: number;
  lineHeight?: number;
}

export async function typesetPdf(book: BookDoc, options: TypesetOptions): Promise<TypesetResult> {
  const o = { pageSize: 'A5' as PageSizeName | [number, number], fontSize: 10.5, lineHeight: 1.42, justify: true, hyphenate: true, cover: true, titlePage: true, toc: true, pageNumbers: true, runningHeads: true, ...options };
  const [W, H] = Array.isArray(o.pageSize) ? o.pageSize : SIZES[o.pageSize];
  const m = o.margins ?? { top: H * 0.085, bottom: H * 0.095, inner: W * 0.13, outer: W * 0.11 };
  const lang = (book.meta.language || 'en').split('-')[0].toLowerCase();
  const S = STRINGS[lang] ?? STRINGS.en;
  const warnings: string[] = [];

  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const fRegular = await pdf.embedFont(o.fonts.regular, { subset: true });
  const fItalic = o.fonts.italic ? await pdf.embedFont(o.fonts.italic, { subset: true }) : fRegular;
  const fBold = o.fonts.bold ? await pdf.embedFont(o.fonts.bold, { subset: true }) : fRegular;
  const fBoldItalic = o.fonts.boldItalic ? await pdf.embedFont(o.fonts.boldItalic, { subset: true }) : fBold;
  const charset = new Set(fRegular.getCharacterSet());
  let missingGlyphs = 0;
  const clean = (s: string): string => {
    let out = '';
    for (const ch of s.replace(/[\u0000-\u001F\u007F­​-‍﻿]/g, '')) {
      const cp = ch.codePointAt(0)!;
      if (charset.has(cp)) out += ch;
      else {
        // Common typographic fallbacks before giving up.
        const fb = ch === ' ' || ch === ' ' || ch === ' ' ? ' ' : ch === '‑' ? '-' : null;
        if (fb !== null && charset.has(fb.codePointAt(0)!)) out += fb;
        else {
          missingGlyphs++;
          out += charset.has(0x3f) ? '?' : '';
        }
      }
    }
    return out;
  };
  const fontFor = (st: Style, para: ParaStyle) => {
    const b = st.b || !!para.bold;
    const it = st.i !== !!para.italic;
    return b && it ? fBoldItalic : b ? fBold : it ? fItalic : fRegular;
  };

  // Images.
  const imageCache = new Map<string, PDFImage | null>();
  const embedImage = async (id: string): Promise<PDFImage | null> => {
    if (imageCache.has(id)) return imageCache.get(id)!;
    const r = book.resources.find((x) => x.id === id);
    let img: PDFImage | null = null;
    if (r) {
      const info = imageInfo(r.data);
      try {
        if (info?.mediaType === 'image/jpeg') img = await pdf.embedJpg(r.data);
        else if (info?.mediaType === 'image/png') img = await pdf.embedPng(r.data);
        else warnings.push(`Image "${r.name}" (${info?.mediaType ?? r.mediaType}) cannot be placed in a PDF and was left out`);
      } catch (e) {
        warnings.push(`Image "${r.name}" could not be embedded: ${(e as Error).message}`);
      }
    }
    imageCache.set(id, img);
    return img;
  };

  const pages: PDFPage[] = [];
  const pageLabels = new Map<PDFPage, number | null>();
  const anchors = new Map<string, { page: PDFPage; y: number }>();
  const links: LinkRect[] = [];
  let page!: PDFPage;
  let y = 0;
  let pageNo = 0;
  let currentHead = '';
  const heads = new Map<PDFPage, string>();
  const innerLeft = (p: number) => (p % 2 === 1 ? m.inner : m.outer);
  let left = 0;
  const textWidth = W - m.inner - m.outer;
  let pendingMarker: { text: string; size: number; offset: number } | null = null;

  const newPage = (numbered = true, head = currentHead) => {
    page = pdf.addPage([W, H]);
    pages.push(page);
    if (numbered) pageNo++;
    pageLabels.set(page, numbered ? pageNo : null);
    heads.set(page, head);
    left = innerLeft(pages.length);
    y = H - m.top;
  };

  // ---- inline layout ----
  const toWords = async (pieces: Piece[], para: ParaStyle): Promise<Token[]> => {
    const tokens: Token[] = [];
    let cur: Word | null = null;
    let pendingAnchors: string[] = [];
    const flush = () => {
      if (cur) tokens.push({ k: 'word', word: cur });
      cur = null;
    };
    for (const p of pieces) {
      if (p.k === 'anchor') {
        if (cur) (cur as Word).anchors.push(p.id);
        else pendingAnchors.push(p.id);
        continue;
      }
      if (p.k === 'br') {
        flush();
        tokens.push({ k: 'br' });
        continue;
      }
      if (p.k === 'img') {
        const image = await embedImage(p.src);
        if (!image) continue;
        const h = para.size * 1.2;
        const w = (image.width / image.height) * h;
        flush();
        cur = { parts: [{ text: '', style: p.style, width: w, size: para.size, font: fRegular, img: { image, w, h } }], width: w, anchors: pendingAnchors };
        pendingAnchors = [];
        flush();
        continue;
      }
      const size = para.size * p.style.scale * (p.style.sup || p.style.sub ? 0.66 : 1);
      const font = fontFor(p.style, para);
      const chunks = clean(p.text).split(/(\s+)/);
      for (const ch of chunks) {
        if (!ch) continue;
        if (/^\s+$/.test(ch)) {
          flush();
          if (tokens.length && tokens[tokens.length - 1].k !== 'space') tokens.push({ k: 'space' });
          continue;
        }
        const width = font.widthOfTextAtSize(ch, size);
        if (!cur) {
          cur = { parts: [], width: 0, anchors: pendingAnchors };
          pendingAnchors = [];
        }
        (cur as Word).parts.push({ text: ch, style: p.style, width, size, font });
        (cur as Word).width += width;
      }
    }
    flush();
    if (pendingAnchors.length) tokens.push({ k: 'word', word: { parts: [], width: 0, anchors: pendingAnchors } });
    while (tokens.length && tokens[tokens.length - 1].k === 'space') tokens.pop();
    while (tokens.length && tokens[0].k === 'space') tokens.shift();
    return tokens;
  };

  const splitWord = (w: Word, at: number): [Word, Word] => {
    // `at` is a character offset into the concatenated text of the word.
    const a: WordPart[] = [];
    const b: WordPart[] = [];
    let pos = 0;
    for (const p of w.parts) {
      const end = pos + p.text.length;
      if (end <= at) a.push(p);
      else if (pos >= at) b.push(p);
      else {
        const t1 = p.text.slice(0, at - pos);
        const t2 = p.text.slice(at - pos);
        a.push({ ...p, text: t1, width: p.font.widthOfTextAtSize(t1, p.size) });
        b.push({ ...p, text: t2, width: p.font.widthOfTextAtSize(t2, p.size) });
      }
      pos = end;
    }
    const last = a[a.length - 1];
    const needsHyphen = last && !/[-­]$/.test(last.text);
    if (last && /­$/.test(last.text)) {
      last.text = last.text.slice(0, -1) + '-';
      last.width = last.font.widthOfTextAtSize(last.text, last.size);
    }
    if (needsHyphen) {
      const t = last.text + '-';
      a[a.length - 1] = { ...last, text: t, width: last.font.widthOfTextAtSize(t, last.size) };
    }
    const wa: Word = { parts: a, width: a.reduce((s, p) => s + p.width, 0), anchors: w.anchors, hyphen: true };
    const wb: Word = { parts: b, width: b.reduce((s, p) => s + p.width, 0), anchors: [] };
    return [wa, wb];
  };

  const breakLines = (tokens: Token[], width: number, firstIndent: number, para: ParaStyle): Line[] => {
    const lines: Line[] = [];
    const spaceW = fRegular.widthOfTextAtSize(' ', para.size);
    let words: Word[] = [];
    let natural = 0;
    let lineWidth = width - firstIndent;
    const lh = para.size * (para.lineHeight ?? o.lineHeight);
    const push = (last: boolean) => {
      let height = lh;
      let ascent = para.size * 0.8;
      for (const w of words)
        for (const p of w.parts)
          if (p.img) {
            height = Math.max(height, p.img.h + para.size * 0.4);
            ascent = Math.max(ascent, p.img.h);
          }
      lines.push({ words, natural, spaces: Math.max(0, words.length - 1), last, height, ascent, anchors: words.flatMap((w) => w.anchors) });
      words = [];
      natural = 0;
      lineWidth = width;
    };
    const queue = [...tokens];
    while (queue.length) {
      const t = queue.shift()!;
      if (t.k === 'space') continue;
      if (t.k === 'br') {
        push(true);
        continue;
      }
      const w = t.word;
      const add = (words.length ? spaceW : 0) + w.width;
      if (natural + add <= lineWidth || (!words.length && w.width <= lineWidth)) {
        words.push(w);
        natural += add;
        continue;
      }
      // Try to hyphenate the word into the remaining space.
      const text = w.parts.map((p) => p.text).join('');
      const room = lineWidth - natural - (words.length ? spaceW : 0);
      const pts = room > para.size * 1.5 ? hyphenPoints(text, lang, o.hyphenate) : [];
      let placed = false;
      for (let k = pts.length - 1; k >= 0; k--) {
        const [a, b] = splitWord(w, pts[k]);
        if (a.width <= room) {
          words.push(a);
          natural += (words.length > 1 ? spaceW : 0) + a.width;
          queue.unshift({ k: 'word', word: b });
          placed = true;
          break;
        }
      }
      if (placed) {
        push(false);
        continue;
      }
      if (words.length) {
        push(false);
        queue.unshift(t);
        continue;
      }
      // A single word wider than the line: break it by characters.
      let cut = text.length - 1;
      while (cut > 1 && splitWord(w, cut)[0].width > lineWidth) cut--;
      const [a, b] = splitWord(w, cut);
      words.push(a);
      natural += a.width;
      push(false);
      queue.unshift({ k: 'word', word: b });
    }
    if (words.length || !lines.length) push(true);
    return lines;
  };

  const drawLine = (line: Line, x0: number, width: number, baseline: number, para: ParaStyle, indent: number) => {
    const spaceW = fRegular.widthOfTextAtSize(' ', para.size);
    const avail = width - indent;
    let extra = 0;
    let x = x0 + indent;
    const align = para.align ?? (o.justify ? 'justify' : 'left');
    if (align === 'justify' && !line.last && line.spaces > 0) {
      extra = (avail - line.natural) / line.spaces;
      if (extra > spaceW * 3) extra = 0;
    } else if (align === 'center') x += (avail - line.natural) / 2;
    else if (align === 'right') x += avail - line.natural;
    for (const a of line.anchors) if (!anchors.has(a)) anchors.set(a, { page, y: baseline + line.ascent + 2 });
    line.words.forEach((w, wi) => {
      if (wi > 0) x += spaceW + extra;
      for (const p of w.parts) {
        const dy = p.style.sup ? para.size * 0.33 : p.style.sub ? -para.size * 0.12 : 0;
        if (p.img) page.drawImage(p.img.image, { x, y: baseline - para.size * 0.2, width: p.img.w, height: p.img.h });
        else if (p.text) page.drawText(p.text, { x, y: baseline + dy, size: p.size, font: p.font, color: rgb(0.1, 0.1, 0.1) });
        if (p.style.u) page.drawLine({ start: { x, y: baseline - 1.2 }, end: { x: x + p.width, y: baseline - 1.2 }, thickness: 0.5, color: rgb(0.1, 0.1, 0.1) });
        if (p.style.s) page.drawLine({ start: { x, y: baseline + p.size * 0.28 }, end: { x: x + p.width, y: baseline + p.size * 0.28 }, thickness: 0.5, color: rgb(0.1, 0.1, 0.1) });
        if (p.style.link) links.push({ page, rect: [x, baseline - p.size * 0.25, x + p.width, baseline + p.size * 0.85 + dy], href: p.style.link });
        x += p.width;
      }
    });
  };

  const paragraph = async (pieces: Piece[], para: ParaStyle, blockId?: string) => {
    const tokens = await toWords(pieces, para);
    if (!tokens.length && !blockId) return;

    const width = textWidth - (para.left ?? 0) - (para.right ?? 0);
    const lines = breakLines(tokens, width, para.indent ?? 0, para);
    const before = para.before ?? 0;
    if (y < H - m.top - 1) y -= before;
    // Keep with next / orphan control.
    const need = lines.slice(0, Math.min(lines.length, 2)).reduce((s, ln) => s + ln.height, 0) + (para.keepWithNext ?? 0);
    if (y - need < m.bottom) newPage();
    if (blockId && !anchors.has(blockId)) anchors.set(blockId, { page, y: y + 2 });
    lines.forEach((ln, i) => {
      if (y - ln.height < m.bottom) {
        newPage();
      }
      const baseline = y - ln.ascent - (ln.height - para.size * (para.lineHeight ?? o.lineHeight)) / 2 - (para.size * ((para.lineHeight ?? o.lineHeight) - 1)) / 2;
      if (pendingMarker) {
        page.drawText(pendingMarker.text, { x: left + pendingMarker.offset, y: baseline, size: pendingMarker.size, font: fRegular, color: rgb(0.1, 0.1, 0.1) });
        pendingMarker = null;
      }
      drawLine(ln, left + (para.left ?? 0), width, baseline, para, i === 0 ? (para.indent ?? 0) : 0);
      y -= ln.height;
    });
    y -= para.after ?? 0;
  };

  const pieces = (c: Inline[], style: Style = PLAIN): Piece[] => {
    const out: Piece[] = [];
    flatten(c, style, out, lang);
    return out;
  };

  const base = o.fontSize;
  const hSize = (level: number) => base * ([0, 1.75, 1.4, 1.2, 1.08, 1, 1][level] ?? 1);

  const blocks = async (bs: Block[], ctx: { left: number; right: number; size: number; afterHeading: boolean }) => {
    let afterHeading = ctx.afterHeading;
    for (const b of bs) {
      switch (b.t) {
        case 'h': {
          const size = hSize(b.level) * (ctx.size / base);
          await paragraph(pieces(b.c), { size, bold: true, align: b.level === 1 ? 'left' : 'left', before: size * 1.1, after: size * 0.5, keepWithNext: base * o.lineHeight * 2, left: ctx.left, right: ctx.right, lineHeight: 1.25 }, b.id);
          afterHeading = true;
          break;
        }
        case 'p': {
          const onlyImage = b.c.length === 1 && b.c[0].t === 'img';
          if (onlyImage && b.c[0].t === 'img') {
            await figure(b.c[0].src, b.c[0].alt, undefined, b.id, ctx);
            afterHeading = false;
            break;
          }
          const indent = b.noIndent || afterHeading || b.align === 'center' || b.align === 'right' ? 0 : ctx.size * 1.3;
          await paragraph(pieces(b.c), { size: ctx.size, align: b.align ?? (o.justify ? 'justify' : 'left'), indent, left: ctx.left, right: ctx.right, after: 0 }, b.id);
          afterHeading = false;
          break;
        }
        case 'quote':
          y -= ctx.size * 0.4;
          await blocks(b.c, { ...ctx, left: ctx.left + ctx.size * 1.6, right: ctx.right + ctx.size * 1.6, afterHeading: true });
          y -= ctx.size * 0.4;
          afterHeading = false;
          break;
        case 'div':
          if (b.role === 'poem' || b.role === 'epigraph') {
            y -= ctx.size * 0.4;
            await blocks(b.c, { ...ctx, left: ctx.left + ctx.size * 2, right: ctx.right + ctx.size, afterHeading: true });
            y -= ctx.size * 0.4;
          } else await blocks(b.c, ctx);
          afterHeading = false;
          break;
        case 'list': {
          let n = b.start ?? 1;
          y -= ctx.size * 0.3;
          for (const item of b.items) {
            const marker = clean(b.ordered ? `${n++}.` : '•');
            const indent = ctx.size * 1.6;
            const mw = fRegular.widthOfTextAtSize(marker, ctx.size);
            // Drawn with the item's first line, wherever that lands.
            pendingMarker = { text: marker, size: ctx.size, offset: ctx.left + indent - mw - ctx.size * 0.4 };
            await blocks(item, { ...ctx, left: ctx.left + indent, afterHeading: true });
            pendingMarker = null;
          }
          y -= ctx.size * 0.3;
          afterHeading = false;
          break;
        }
        case 'pre':
          for (const lineText of b.v.split('\n')) await paragraph([{ k: 'text', text: lineText.replace(/ /g, ' ') || ' ', style: PLAIN }], { size: ctx.size * 0.88, align: 'left', left: ctx.left + ctx.size, right: ctx.right, lineHeight: 1.3 });
          afterHeading = false;
          break;
        case 'hr': {
          y -= ctx.size;
          if (y - ctx.size < m.bottom) newPage();
          const cx = left + textWidth / 2;
          page.drawText('*   *   *', { x: cx - fRegular.widthOfTextAtSize('*   *   *', ctx.size) / 2, y: y - ctx.size * 0.8, size: ctx.size, font: fRegular, color: rgb(0.35, 0.35, 0.35) });
          y -= ctx.size * 2;
          afterHeading = true;
          break;
        }
        case 'figure':
          await figure(b.src, b.alt, b.caption, b.id, ctx);
          afterHeading = false;
          break;
        case 'table':
          await table(b, ctx);
          afterHeading = false;
          break;
      }
    }
  };

  const figure = async (src: string, alt: string, caption: Inline[] | undefined, id: string | undefined, ctx: { left: number; right: number; size: number }) => {
    const img = await embedImage(src);
    if (!img) {
      if (alt) await paragraph([{ k: 'text', text: `[${alt}]`, style: { ...PLAIN, i: true } }], { size: ctx.size, align: 'center', left: ctx.left, right: ctx.right });
      return;
    }
    const maxW = textWidth - ctx.left - ctx.right;
    const maxH = (H - m.top - m.bottom) * 0.8;
    // Treat pixels as 1/96 in, never upscale beyond that.
    let w = Math.min(maxW, img.width * 0.75);
    let h = (w / img.width) * img.height;
    if (h > maxH) {
      h = maxH;
      w = (h / img.height) * img.width;
    }
    y -= ctx.size * 0.6;
    if (y - h < m.bottom) newPage();
    if (id) anchors.set(id, { page, y: y + 2 });
    page.drawImage(img, { x: left + ctx.left + (maxW - w) / 2, y: y - h, width: w, height: h });
    y -= h + ctx.size * 0.5;
    if (caption?.length) await paragraph(pieces(caption, { ...PLAIN, i: true }), { size: ctx.size * 0.9, align: 'center', left: ctx.left, right: ctx.right, after: ctx.size * 0.4 });
    else y -= ctx.size * 0.3;
  };

  const table = async (b: Extract<Block, { t: 'table' }>, ctx: { left: number; right: number; size: number }) => {
    const cols = Math.max(1, ...b.rows.map((r) => r.cells.reduce((s, c) => s + (c.colspan ?? 1), 0)));
    const totalW = textWidth - ctx.left - ctx.right;
    const colW = totalW / cols;
    const pad = 3;
    const size = ctx.size * 0.9;
    y -= size * 0.5;
    for (const row of b.rows) {
      const cells: { lines: Line[]; x: number; w: number; header: boolean }[] = [];
      let col = 0;
      for (const c of row.cells) {
        const span = c.colspan ?? 1;
        const w = colW * span;
        const para: ParaStyle = { size, bold: c.header, align: 'left' };
        const toks = await toWords(pieces(c.c), para);
        cells.push({ lines: breakLines(toks, w - pad * 2, 0, para), x: col * colW, w, header: c.header });
        col += span;
      }
      const rowH = Math.max(size * 1.4, ...cells.map((c) => c.lines.reduce((s, l) => s + l.height, 0))) + pad * 2;
      if (y - rowH < m.bottom) newPage();
      for (const c of cells) {
        const x0 = left + ctx.left + c.x;
        page.drawRectangle({ x: x0, y: y - rowH, width: c.w, height: rowH, borderColor: rgb(0.55, 0.55, 0.55), borderWidth: 0.5, color: c.header ? rgb(0.94, 0.94, 0.94) : undefined });
        let yy = y - pad;
        for (const ln of c.lines) {
          drawLine(ln, x0 + pad, c.w - pad * 2, yy - ln.ascent - (ln.height - size * o.lineHeight) / 2 - (size * (o.lineHeight - 1)) / 2, { size, bold: c.header, align: 'left' }, 0);
          yy -= ln.height;
        }
      }
      y -= rowH;
    }
    y -= size * 0.8;
  };

  // ---- front matter ----
  const meta = book.meta;
  const authors = meta.creators.filter((c) => c.role === 'aut').map((c) => c.name);
  if (o.cover && book.cover) {
    const img = await embedImage(book.cover);
    if (img) {
      newPage(false, '');
      const s = Math.min(W / img.width, H / img.height);
      page.drawImage(img, { x: (W - img.width * s) / 2, y: (H - img.height * s) / 2, width: img.width * s, height: img.height * s });
    }
  }
  if (o.titlePage) {
    newPage(false, '');
    y = H * 0.68;
    await paragraph(pieces([{ t: 'text', v: meta.title }]), { size: base * 2.2, bold: true, align: 'center', lineHeight: 1.2, after: base * 0.8 });
    if (meta.subtitle) await paragraph(pieces([{ t: 'text', v: meta.subtitle }]), { size: base * 1.3, italic: true, align: 'center', after: base * 2 });
    if (authors.length) await paragraph(pieces([{ t: 'text', v: authors.join(', ') }]), { size: base * 1.25, align: 'center' });
    if (meta.publisher) {
      y = m.bottom + base * 3;
      await paragraph(pieces([{ t: 'text', v: meta.publisher }]), { size: base, align: 'center' });
    }
  }
  // Reserve table-of-contents pages; they are filled in once page numbers are known.
  const tocEntries = book.chapters.filter((c) => c.title && c.linear !== false);
  const tocLine = base * 1.5;
  const tocPerPage = Math.floor((H - m.top - m.bottom - base * 4) / tocLine);
  const tocPages: PDFPage[] = [];
  if (o.toc && tocEntries.length > 1) for (let i = 0; i < Math.ceil(tocEntries.length / tocPerPage); i++) {
    newPage(false, '');
    tocPages.push(page);
  }

  // ---- body ----
  const chapterStarts = new Map<Chapter, { page: PDFPage; y: number; no: number }>();
  for (const ch of book.chapters) {
    currentHead = ch.title;
    newPage(true, '');
    heads.set(page, ''); // no running head on a chapter's first page
    chapterStarts.set(ch, { page, y: H, no: pageNo });
    anchors.set(ch.id, { page, y: H - m.top + 4 });
    y -= base * 2.5;
    const level = ch.level ?? 1;
    const startsWithHeading = ch.blocks[0]?.t === 'h';
    if (!startsWithHeading && ch.title && ch.linear !== false) await paragraph(pieces([{ t: 'text', v: ch.title }]), { size: hSize(Math.min(level, 3)), bold: true, after: base * 1.2, lineHeight: 1.25, keepWithNext: base * 3 });
    await blocks(ch.blocks, { left: 0, right: 0, size: base, afterHeading: !startsWithHeading });
    if (ch.notes.length) {
      y -= base;
      await paragraph(pieces([{ t: 'text', v: S.notes }]), { size: base * 1.05, bold: true, before: base, after: base * 0.5, keepWithNext: base * 3 });
      for (const n of ch.notes) {
        const first = n.c[0];
        const rest = n.c.slice(1);
        const label: Piece[] = [
          { k: 'anchor', id: n.id },
          { k: 'text', text: `${n.label} `, style: { ...PLAIN, b: true, link: `#ref-${n.id}` } },
        ];
        if (first && first.t === 'p') {
          await paragraph([...label, ...pieces(first.c)], { size: base * 0.88, align: o.justify ? 'justify' : 'left', after: base * 0.3 });
          await blocks(rest, { left: 0, right: 0, size: base * 0.88, afterHeading: true });
        } else {
          await paragraph(label, { size: base * 0.88 });
          await blocks(n.c, { left: 0, right: 0, size: base * 0.88, afterHeading: true });
        }
      }
    }
  }

  // ---- table of contents ----
  if (tocPages.length) {
    let ti = 0;
    for (const tp of tocPages) {
      page = tp;
      left = innerLeft(pages.indexOf(tp) + 1);
      y = H - m.top;
      if (ti === 0) {
        await paragraph(pieces([{ t: 'text', v: S.contents }]), { size: base * 1.6, bold: true, after: base * 1.5, lineHeight: 1.2 });
      }
      while (ti < tocEntries.length && y - tocLine >= m.bottom) {
        const ch = tocEntries[ti++];
        const start = chapterStarts.get(ch)!;
        const indent = ((ch.level ?? 1) - 1) * base * 1.4;
        const num = String(start.no);
        const numW = fRegular.widthOfTextAtSize(num, base);
        let title = clean(ch.title);
        const maxTitle = textWidth - indent - numW - base * 2;
        while (title.length > 3 && fRegular.widthOfTextAtSize(title, base) > maxTitle) title = title.slice(0, -2).trimEnd() + '…';
        const ty = y - base;
        page.drawText(title, { x: left + indent, y: ty, size: base, font: fRegular, color: rgb(0.1, 0.1, 0.1) });
        page.drawText(num, { x: left + textWidth - numW, y: ty, size: base, font: fRegular, color: rgb(0.1, 0.1, 0.1) });
        const tw = fRegular.widthOfTextAtSize(title, base);
        // Dot leaders filling the gap between title and page number.
        const unit = fRegular.widthOfTextAtSize('. ', base);
        const gap = textWidth - indent - tw - numW - base * 1.2;
        const n = Math.floor(gap / unit);
        if (n > 0) {
          const dots = '. '.repeat(n).trimEnd();
          page.drawText(dots, { x: left + textWidth - numW - base * 0.5 - fRegular.widthOfTextAtSize(dots, base), y: ty, size: base, font: fRegular, color: rgb(0.55, 0.55, 0.55) });
        }
        links.push({ page, rect: [left + indent, ty - base * 0.3, left + textWidth, ty + base * 0.9], href: `#${ch.id}` });
        y -= tocLine;
      }
    }
  }

  // ---- running heads and page numbers ----
  for (const p of pages) {
    const no = pageLabels.get(p);
    if (no === null || no === undefined) continue;
    const idx = pages.indexOf(p) + 1;
    const l = innerLeft(idx);
    const small = base * 0.8;
    if (o.pageNumbers) {
      const s = String(no);
      p.drawText(s, { x: l + textWidth / 2 - fRegular.widthOfTextAtSize(s, small) / 2, y: m.bottom * 0.45, size: small, font: fRegular, color: rgb(0.3, 0.3, 0.3) });
    }
    const head = heads.get(p);
    if (o.runningHeads && head) {
      let t = clean(head);
      while (t.length > 3 && fItalic.widthOfTextAtSize(t, small) > textWidth * 0.8) t = t.slice(0, -2).trimEnd() + '…';
      p.drawText(t, { x: l + textWidth / 2 - fItalic.widthOfTextAtSize(t, small) / 2, y: H - m.top * 0.55, size: small, font: fItalic, color: rgb(0.4, 0.4, 0.4) });
    }
  }

  // ---- link annotations ----
  const ctx = pdf.context;
  let brokenLinks = 0;
  for (const l of links) {
    const dict = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: l.rect.map((v) => Math.round(v * 100) / 100), Border: [0, 0, 0] }) as PDFDict;
    if (l.href.startsWith('#')) {
      const target = anchors.get(l.href.slice(1));
      if (!target) {
        brokenLinks++;
        continue;
      }
      dict.set(PDFName.of('Dest'), ctx.obj([target.page.ref, PDFName.of('XYZ'), PDFNumber.of(0), PDFNumber.of(Math.min(H, target.y)), PDFNumber.of(0)]));
    } else if (/^(https?|mailto):/i.test(l.href)) {
      dict.set(PDFName.of('A'), ctx.obj({ S: 'URI', URI: PDFString.of(l.href) }));
    } else continue;
    const ref = ctx.register(dict);
    const annots = l.page.node.lookup(PDFName.of('Annots'));
    if (annots instanceof PDFArray) annots.push(ref);
    else l.page.node.set(PDFName.of('Annots'), ctx.obj([ref]));
  }
  if (brokenLinks) warnings.push(`${brokenLinks} internal link(s) had no target and were left inactive`);

  // ---- outline (bookmarks) ----
  const outlineItems = book.chapters.filter((c) => c.title && chapterStarts.has(c)).map((c) => ({ title: c.title, level: c.level ?? 1, start: chapterStarts.get(c)! }));
  if (outlineItems.length) buildOutline(pdf, outlineItems.map((i) => ({ title: i.title, level: i.level, pageRef: i.start.page.ref, top: H })));

  if (missingGlyphs) warnings.push(`${missingGlyphs} character(s) are not in the selected font and were replaced with "?"`);

  // ---- metadata ----
  pdf.setTitle(meta.title, { showInWindowTitleBar: true });
  if (authors.length) pdf.setAuthor(authors.join(', '));
  if (meta.description) pdf.setSubject(meta.description);
  if (meta.subjects.length) pdf.setKeywords(meta.subjects);
  pdf.setLanguage(meta.language || 'en');
  pdf.setCreator('LibrePub');
  pdf.setProducer('LibrePub (pdf-lib)');
  const now = o.now ?? new Date();
  pdf.setCreationDate(now);
  pdf.setModificationDate(now);
  const bytes = await pdf.save({ useObjectStreams: true });
  return { bytes, pages: pages.length, warnings };
}

function buildOutline(pdf: PDFDocument, items: { title: string; level: number; pageRef: PDFRef; top: number }[]): void {
  const ctx = pdf.context;
  const rootRef = ctx.nextRef();
  interface Node {
    ref: PDFRef;
    dict: PDFDict;
    children: Node[];
    level: number;
  }
  const root: Node = { ref: rootRef, dict: ctx.obj({ Type: 'Outlines' }) as PDFDict, children: [], level: 0 };
  const stack: Node[] = [root];
  for (const it of items) {
    const level = Math.max(1, Math.min(it.level, 6));
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    const parent = stack[stack.length - 1];
    const node: Node = { ref: ctx.nextRef(), dict: ctx.obj({}) as PDFDict, children: [], level };
    node.dict.set(PDFName.of('Title'), PDFHexString.fromText(it.title));
    node.dict.set(PDFName.of('Parent'), parent.ref);
    node.dict.set(PDFName.of('Dest'), ctx.obj([it.pageRef, PDFName.of('XYZ'), PDFNumber.of(0), PDFNumber.of(it.top), PDFNumber.of(0)]));
    parent.children.push(node);
    stack.push(node);
  }
  const link = (n: Node): number => {
    let count = 0;
    n.children.forEach((c, i) => {
      if (i > 0) c.dict.set(PDFName.of('Prev'), n.children[i - 1].ref);
      if (i < n.children.length - 1) c.dict.set(PDFName.of('Next'), n.children[i + 1].ref);
      count += 1 + link(c);
    });
    if (n.children.length) {
      n.dict.set(PDFName.of('First'), n.children[0].ref);
      n.dict.set(PDFName.of('Last'), n.children[n.children.length - 1].ref);
      n.dict.set(PDFName.of('Count'), PDFNumber.of(n === root ? count : n.children.length));
    }
    ctx.assign(n.ref, n.dict);
    return count;
  };
  link(root);
  pdf.catalog.set(PDFName.of('Outlines'), rootRef);
  pdf.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
}

/** Plain helper: chapter text of a book (used for checks). */
export function chapterPlainText(ch: Chapter): string {
  return ch.blocks.map((b) => (b.t === 'p' || b.t === 'h' ? inlineText(b.c) : '')).join('\n');
}
