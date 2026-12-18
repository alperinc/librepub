/**
 * PDF layout reconstruction on positioned text runs. Pure functions with no
 * pdf.js dependency, so they can be tested with synthetic pages and reused
 * for OCR output (which also yields positioned words).
 *
 * Coordinates: points, origin top-left, y grows downwards; `y` of a run is
 * its baseline.
 */
import type { Block, Inline } from '../doc/model.js';
import { normalizeInlines } from '../doc/model.js';

export interface TextRun {
  str: string;
  x: number;
  /** Baseline, top-down. */
  y: number;
  w: number;
  /** Font size (em height) in points. */
  size: number;
  bold?: boolean;
  italic?: boolean;
  /** OCR confidence 0–1, when the run comes from OCR. */
  confidence?: number;
}

export interface PageImageRef {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Resource id once extracted. */
  resource: string;
  alt?: string;
}

export interface PageContent {
  index: number;
  width: number;
  height: number;
  runs: TextRun[];
  images: PageImageRef[];
}

export interface Segment {
  kind: 'text' | 'image';
  page: number;
  runs: TextRun[];
  text: string;
  x0: number;
  x1: number;
  /** Dominant baseline. */
  y: number;
  top: number;
  bottom: number;
  /** Dominant font size. */
  size: number;
  bold: boolean;
  italic: boolean;
  /** Column index, -1 = spans columns. */
  col: number;
  image?: PageImageRef;
}

const WS = /\s/;

function dominant<T>(items: T[], weight: (t: T) => number, key: (t: T) => number): number {
  const m = new Map<number, number>();
  for (const t of items) m.set(key(t), (m.get(key(t)) ?? 0) + weight(t));
  let best = 0;
  let bestW = -1;
  for (const [k, w] of m)
    if (w > bestW) {
      best = k;
      bestW = w;
    }
  return best;
}

function makeSegment(runs: TextRun[], page: number): Segment {
  let text = '';
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (i > 0) {
      const p = runs[i - 1];
      const gap = r.x - (p.x + p.w);
      const size = Math.min(p.size, r.size);
      if (gap > size * 0.18 && !WS.test(text.slice(-1)) && !WS.test(r.str[0] ?? '')) text += ' ';
    }
    text += r.str;
  }
  const size = dominant(runs, (r) => r.str.length, (r) => Math.round(r.size * 2) / 2);
  const y = dominant(runs, (r) => r.str.length, (r) => Math.round(r.y * 2) / 2);
  const chars = runs.reduce((a, r) => a + r.str.replace(/\s/g, '').length, 0) || 1;
  const boldChars = runs.reduce((a, r) => a + (r.bold ? r.str.replace(/\s/g, '').length : 0), 0);
  const italicChars = runs.reduce((a, r) => a + (r.italic ? r.str.replace(/\s/g, '').length : 0), 0);
  return {
    kind: 'text',
    page,
    runs,
    text: text.replace(/\s+/g, ' ').trim(),
    x0: Math.min(...runs.map((r) => r.x)),
    x1: Math.max(...runs.map((r) => r.x + r.w)),
    y,
    top: Math.min(...runs.map((r) => r.y - r.size * 0.8)),
    bottom: Math.max(...runs.map((r) => r.y + r.size * 0.2)),
    size,
    bold: boldChars / chars > 0.8,
    italic: italicChars / chars > 0.8,
    col: 0,
  };
}

/** Group runs into line segments; a large horizontal gap splits a line (columns, tables). */
export function buildSegments(page: PageContent, gapFactor = 1.8): Segment[] {
  const runs = page.runs.filter((r) => r.str.length > 0 && r.size > 0).sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: TextRun[][] = [];
  let cur: TextRun[] = [];
  let refY = 0;
  let refSize = 0;
  for (const r of runs) {
    if (cur.length && Math.abs(r.y - refY) <= 0.5 * Math.max(refSize, r.size)) {
      cur.push(r);
      // Keep the reference on the larger text so superscripts do not drag it.
      if (r.size > refSize) {
        refSize = r.size;
        refY = r.y;
      }
      continue;
    }
    if (cur.length) lines.push(cur);
    cur = [r];
    refY = r.y;
    refSize = r.size;
  }
  if (cur.length) lines.push(cur);
  const out: Segment[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.x - b.x);
    let seg: TextRun[] = [];
    for (const r of line) {
      const last = seg[seg.length - 1];
      if (last && r.x - (last.x + last.w) > gapFactor * Math.max(last.size, r.size)) {
        if (seg.some((s) => s.str.trim())) out.push(makeSegment(seg, page.index));
        seg = [];
      }
      seg.push(r);
    }
    if (seg.some((s) => s.str.trim())) out.push(makeSegment(seg, page.index));
  }
  return out;
}

/**
 * Find column gutters: vertical bands in the middle of the page that almost
 * no segment crosses and that have substantial text on both sides.
 * Returns split x positions (empty = single column).
 */
export function detectColumns(segs: Segment[], pageWidth: number, maxColumns = 3): number[] {
  const text = segs.filter((s) => s.kind === 'text' && s.text.length >= 3);
  const find = (items: Segment[], lo: number, hi: number): number | null => {
    if (items.length < 8) return null;
    const x0 = Math.floor(lo);
    const n = Math.max(1, Math.ceil(hi - lo));
    const cover = new Uint16Array(n);
    for (const s of items) {
      const a = Math.max(0, Math.floor(s.x0 - x0));
      const b = Math.min(n - 1, Math.ceil(s.x1 - x0));
      for (let i = a; i <= b; i++) cover[i]++;
    }
    const allowed = Math.max(1, Math.floor(items.length * 0.04));
    let best: { a: number; b: number } | null = null;
    let start = -1;
    const minGutter = 8;
    const from = Math.floor(n * 0.2);
    const to = Math.ceil(n * 0.8);
    for (let i = from; i <= to; i++) {
      const free = i < to && cover[i] <= allowed;
      if (free && start < 0) start = i;
      if (!free && start >= 0) {
        if (i - start >= minGutter && (!best || i - start > best.b - best.a)) best = { a: start, b: i };
        start = -1;
      }
    }
    if (!best) return null;
    const ga = x0 + best.a;
    const gb = x0 + best.b;
    const left = items.filter((s) => s.x1 <= gb && s.x1 >= lo);
    const right = items.filter((s) => s.x0 >= ga);
    const need = Math.max(3, items.length * 0.15);
    if (left.length < need || right.length < need) return null;
    return (ga + gb) / 2;
  };
  const splits: number[] = [];
  const recurse = (lo: number, hi: number) => {
    if (splits.length >= maxColumns - 1) return;
    const items = text.filter((s) => s.x0 >= lo - 1 && s.x1 <= hi + 1);
    const g = find(items, lo, hi);
    if (g === null) return;
    splits.push(g);
    recurse(lo, g);
    recurse(g, hi);
  };
  recurse(0, pageWidth);
  return splits.sort((a, b) => a - b);
}

/** Assign columns and return segments in reading order (bands split by full-width lines). */
export function orderSegments(segs: Segment[], splits: number[]): Segment[] {
  if (!splits.length) return [...segs].sort((a, b) => a.top - b.top || a.x0 - b.x0);
  const bounds = [-Infinity, ...splits, Infinity];
  for (const s of segs) {
    s.col = -1;
    for (let i = 0; i < bounds.length - 1; i++)
      if (s.x0 >= bounds[i] - 2 && s.x1 <= bounds[i + 1] + 2) {
        s.col = i;
        break;
      }
  }
  const sorted = [...segs].sort((a, b) => a.top - b.top || a.x0 - b.x0);
  const out: Segment[] = [];
  let band: Segment[] = [];
  const flush = () => {
    band.sort((a, b) => a.col - b.col || a.top - b.top || a.x0 - b.x0);
    out.push(...band);
    band = [];
  };
  for (const s of sorted) {
    if (s.col === -1) {
      flush();
      out.push(s);
    } else band.push(s);
  }
  flush();
  return out;
}

const PAGE_NUMBER = /^(?:[-–—]?\s*)?(?:(?:page|sayfa|seite|p\.)\s*)?(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s*(?:\/|of|\/|sur|von)\s*\d{1,4})?(?:\s*[-–—])?$/i;

export function isPageNumber(text: string): boolean {
  return PAGE_NUMBER.test(text.trim());
}

/**
 * Detect running headers/footers: text in the top/bottom margin band that
 * repeats (digits ignored) on several pages, plus lone page numbers there.
 * Returns a predicate over segments.
 */
export function detectMargins(pages: { page: PageContent; segs: Segment[] }[], band = 0.09, novel = false): (s: Segment) => boolean {
  const key = (s: Segment) => novel && chapterLabel(s.text) ? 'chapter|' + s.text : `${s.text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim()}|${Math.round(s.size)}`;
  const counts = new Map<string, Set<number>>();
  const inBand = (s: Segment, h: number) => s.top < h * band || s.bottom > h * (1 - band);
  for (const { page, segs } of pages)
    for (const s of segs) {
      if (s.kind !== 'text' || !inBand(s, page.height)) continue;
      const k = key(s);
      if (!counts.has(k)) counts.set(k, new Set());
      counts.get(k)!.add(page.index);
    }
  const textPages = pages.filter((p) => p.segs.some((s) => s.kind === 'text')).length;
  const minRepeat = Math.max(3, Math.ceil(textPages * 0.25));
  const heights = new Map(pages.map((p) => [p.page.index, p.page.height]));
  return (s: Segment) => {
    if (s.kind !== 'text') return false;
    const h = heights.get(s.page) ?? 0;
    if (!inBand(s, h)) return false;
    if (isPageNumber(s.text)) return true;
    return (counts.get(key(s))?.size ?? 0) >= minRepeat;
  };
}

export interface FlowStats {
  bodySize: number;
  lineGap: number;
  /** Distinct heading sizes, largest first. */
  headingSizes: number[];
}

export function flowStats(segs: Segment[]): FlowStats {
  const text = segs.filter((s) => s.kind === 'text');
  const bodySize = dominant(text, (s) => s.text.length, (s) => s.size) || 10;
  const gaps: number[] = [];
  for (let i = 1; i < text.length; i++) {
    const a = text[i - 1];
    const b = text[i];
    if (a.page === b.page && a.col === b.col && Math.abs(a.size - bodySize) < 0.6 && Math.abs(b.size - bodySize) < 0.6) {
      const d = b.y - a.y;
      if (d > bodySize * 0.8 && d < bodySize * 3) gaps.push(d);
    }
  }
  gaps.sort((x, y) => x - y);
  const lineGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : bodySize * 1.2;
  const big = new Map<number, number>();
  for (const s of text) if (s.size >= bodySize * 1.15 && s.text.length < 200) big.set(s.size, (big.get(s.size) ?? 0) + 1);
  const headingSizes = [...big.keys()].sort((a, b) => b - a).slice(0, 4);
  return { bodySize, lineGap, headingSizes };
}

// Prefer explicit labels over guesses based on capitals alone.
const CHAPTER_LABEL = /^(?:(?:bölüm|kisim|kitap|chapter|part|book)\s+(?:\d{1,3}|[ivxlcdm]{1,8}|bir|iki|üç|dört|beş|alti|yedi|sekiz|dokuz|on|one|two|three)|(?:\d{1,3}\.|birinci|ikinci|üçüncü|dördüncü|beşinci|altinci|yedinci|sekizinci|dokuzuncu|onuncu)\s+(?:bölüm|kisim)|giriş|önsöz|sonsöz|prologue|epilogue)(?:\s*[:–—-]\s*[^.!?]{1,60})?$/u;
function chapterLabel(text: string): boolean {
  return CHAPTER_LABEL.test(text.normalize('NFC').toLocaleLowerCase('tr').replace(/ı/g, 'i'));
}

export interface ParagraphOptions {
  novel?: boolean;
  dehyphenate?: boolean;
  /** Treat bold, short, isolated body-size lines as headings. */
  boldHeadings?: boolean;
  /** Resolve a superscript marker on a page to a note id (footnote linking). */
  noteLookup?: (page: number, label: string) => string | null;
}

export interface FlowResult {
  blocks: Block[];
  dehyphenated: number;
  headings: number;
}

interface Piece {
  text: string;
  b: boolean;
  i: boolean;
  sup: boolean;
  note?: string;
}

function sameStyle(a: Piece, b: Piece): boolean {
  return a.b === b.b && a.i === b.i && a.sup === b.sup && !a.note && !b.note;
}

function piecesToInlines(pieces: Piece[]): Inline[] {
  const out: Inline[] = [];
  for (const p of pieces) {
    if (p.note) {
      if (/^\s/.test(p.text)) out.push({ t: 'text', v: ' ' });
      out.push({ t: 'noteref', note: p.note, label: p.text.trim() });
      continue;
    }
    let node: Inline = { t: 'text', v: p.text };
    if (p.sup) node = { t: 'sup', c: [node] };
    if (p.i) node = { t: 'em', c: [node] };
    if (p.b) node = { t: 'strong', c: [node] };
    out.push(node);
  }
  return normalizeInlines(out);
}

function segmentPieces(s: Segment, bodySize: number, styled: boolean, noteLookup?: (page: number, label: string) => string | null): Piece[] {
  const pieces: Piece[] = [];
  const baseY = s.y;
  for (let i = 0; i < s.runs.length; i++) {
    const r = s.runs[i];
    let str = r.str;
    if (i > 0) {
      const p = s.runs[i - 1];
      const gap = r.x - (p.x + p.w);
      if (gap > Math.min(p.size, r.size) * 0.18 && !WS.test(p.str.slice(-1)) && !WS.test(str[0] ?? '')) str = ' ' + str;
    }
    const sup = r.size < Math.min(s.size, bodySize) * 0.85 && baseY - r.y > r.size * 0.2;
    const piece: Piece = { text: str, b: styled && !!r.bold, i: styled && !!r.italic, sup };
    if (sup && noteLookup && /^\s*(\d{1,3}|[*†‡§])\s*$/.test(str)) {
      const id = noteLookup(s.page, str.trim());
      if (id) piece.note = id;
    }
    const last = pieces[pieces.length - 1];
    if (last && sameStyle(last, piece)) last.text += piece.text;
    else pieces.push(piece);
  }
  for (const p of pieces) if (!p.note) p.text = p.text.replace(/\s+/g, ' ');
  return pieces;
}

const TERMINAL = /[.!?:;…"'»”’)\]]$/;
const HYPHEN_END = /[A-Za-zÀ-ÖØ-öø-ÿĀ-žƀ-ɏЀ-ӿ][-­‐]$/;
const LOWER_START = /^\p{Ll}/u;

/**
 * Turn ordered segments into blocks: headings, paragraphs (indent, gap,
 * short-line rules), de-hyphenation across line ends, and figures.
 */
export function segmentsToBlocks(segs: Segment[], stats: FlowStats, colEdges: (s: Segment) => { left: number; right: number }, opts: ParagraphOptions = {}): FlowResult {
  const o = { dehyphenate: true, boldHeadings: true, ...opts };
  const blocks: Block[] = [];
  let para: Piece[] | null = null;
  let paraAlign: 'center' | undefined;
  let prev: Segment | null = null;
  let dehyphenated = 0;
  let headings = 0;
  let heading: { level: 1 | 2 | 3 | 4 | 5 | 6; pieces: Piece[]; last: Segment } | null = null;

  const flushPara = () => {
    if (para) {
      const c = piecesToInlines(para);
      if (c.length) blocks.push(paraAlign ? { t: 'p', c, align: paraAlign } : { t: 'p', c });
    }
    para = null;
    paraAlign = undefined;
  };
  const flushHeading = () => {
    if (heading) {
      const c = piecesToInlines(heading.pieces.map((p) => ({ ...p, b: false })));
      if (c.length) {
        blocks.push({ t: 'h', level: heading.level, c });
        headings++;
      }
    }
    heading = null;
  };

  const levelFor = (s: Segment): 1 | 2 | 3 | 4 | 5 | 6 | 0 => {
    if (s.text.length > 160 || /^\d+$/.test(s.text)) return 0;
    const idx = stats.headingSizes.findIndex((h) => Math.abs(h - s.size) < 0.3);
    if (idx >= 0) return (Math.min(idx, 2) + 1) as 1 | 2 | 3;
    return 0;
  };

  for (let index = 0; index < segs.length; index++) {
    const s = segs[index];
    if (s.kind === 'image' && s.image) {
      flushPara();
      flushHeading();
      blocks.push({ t: 'figure', src: s.image.resource, alt: s.image.alt ?? '' });
      prev = null;
      continue;
    }
    const sameFlow = prev && prev.kind === 'text' && prev.page === s.page && prev.col === s.col;
    const gap = sameFlow && prev ? s.y - prev.y : Infinity;
    const next = segs[index + 1];
    const isolated = !sameFlow || gap > stats.lineGap * 1.45;
    const novelHeading = o.novel && isolated && s.text.length < 100 && chapterLabel(s.text) &&
      (!next || next.page !== s.page || next.y - s.y > stats.lineGap * 1.3 || s.bold);
    let level = novelHeading ? 1 : levelFor(s);

    // Isolated inset italic passages. Require surrounding whitespace so inline
    // emphasis and ordinary first-line indents cannot swallow following prose.
    if (o.novel && isolated && !level && s.italic) {
      const { left, right } = colEdges(s);
      const inset = s.x0 - left;
      if (inset >= stats.bodySize * 1.5 && inset < (right - left) * 0.35) {
        let end = index;
        while (end < segs.length) {
          const line = segs[end];
          if (line.kind !== 'text' || !line.italic || line.page !== s.page || line.col !== s.col ||
              Math.abs(line.x0 - s.x0) > stats.bodySize || line.x1 > right - stats.bodySize ||
              (end > index && line.y - segs[end - 1].y > stats.lineGap * 1.45)) break;
          end++;
        }
        const after = segs[end];
        if (end - index >= 2 && (!after || after.page !== s.page || after.y - segs[end - 1].y > stats.lineGap * 1.45)) {
          flushPara();
          flushHeading();
          const lines = segs.slice(index, end);
          const verse = lines.length >= 3 && lines.every(l => l.x1 - l.x0 < (right - left) * 0.6);
          if (verse) {
            const c: Inline[] = [];
            for (const line of lines) {
              if (c.length) c.push({ t: 'br' });
              c.push(...piecesToInlines(segmentPieces(line, stats.bodySize, true, o.noteLookup)));
            }
            blocks.push({ t: 'div', role: 'poem', c: [{ t: 'p', c }] });
          } else {
            const quote = segmentsToBlocks(lines, stats, columnEdges(lines), { ...o, novel: false, boldHeadings: false });
            blocks.push({ t: 'quote', c: quote.blocks });
            dehyphenated += quote.dehyphenated;
          }
          index = end - 1;
          prev = null;
          continue;
        }
      }
    }
    if (!level && o.boldHeadings && s.bold && s.text.length < 90 && !TERMINAL.test(s.text) && Math.abs(s.size - stats.bodySize) < 0.6) {
      // Bold body-size line standing on its own: extra space before it.
      const spaced = !sameFlow || gap > stats.lineGap * 1.5;
      if (spaced) level = (Math.min(stats.headingSizes.length, 2) + 1) as 1 | 2 | 3;
    }
    if (level) {
      flushPara();
      const pieces = segmentPieces(s, stats.bodySize, false);
      if (heading && heading.level === level && heading.last.page === s.page && s.y - heading.last.y < s.size * 1.8) {
        heading.pieces.push({ text: ' ', b: false, i: false, sup: false }, ...pieces);
        heading.last = s;
      } else {
        flushHeading();
        heading = { level, pieces, last: s };
      }
      prev = s;
      continue;
    }
    flushHeading();
    const edges = colEdges(s);
    const width = Math.max(1, edges.right - edges.left);
    const indent = s.x0 - edges.left;
    const rightSpace = edges.right - s.x1;
    const centered = indent > width * 0.12 && rightSpace > width * 0.12 && Math.abs(indent - rightSpace) < width * 0.08;
    let start = !para;
    if (para && prev) {
      const prevEdges = colEdges(prev);
      const prevShort = prevEdges.right - prev.x1 > (prevEdges.right - prevEdges.left) * 0.15;
      if (o.novel && /^[—–]\s*\p{L}/u.test(s.text)) start = true;
      else if (o.novel && indent > s.size * 0.6 && indent < width * 0.3 && TERMINAL.test(prev.text)) start = true;
      else if (sameFlow && gap > stats.lineGap * 1.45) start = true;
      else if (indent > s.size * 0.6 && indent < width * 0.3 && prev.x0 - prevEdges.left < s.size * 0.6) start = true;
      else if (prevShort && TERMINAL.test(prev.text)) start = true;
      else if (centered || paraAlign === 'center') start = true;
      else if (Math.abs(s.size - prev.size) > 1.5) start = true;
    }
    const pieces = segmentPieces(s, stats.bodySize, true, o.noteLookup);
    if (start) {
      flushPara();
      para = pieces;
      if (centered) paraAlign = 'center';
    } else if (para) {
      const last: Piece = para[para.length - 1];
      const first = pieces[0];
      const joinNoSpace = o.dehyphenate && !last.note && HYPHEN_END.test(last.text.trimEnd()) && first && LOWER_START.test(first.text.trimStart());
      if (joinNoSpace) {
        last.text = last.text.trimEnd().slice(0, -1);
        first.text = first.text.trimStart();
        dehyphenated++;
      } else if (!last.text.endsWith(' ') && first && !first.text.startsWith(' ')) {
        last.text += ' ';
      }
      for (const p of pieces) {
        const tail: Piece = para[para.length - 1];
        if (sameStyle(tail, p)) tail.text += p.text;
        else para.push(p);
      }
    }
    prev = s;
  }
  flushPara();
  flushHeading();
  return { blocks, dehyphenated, headings };
}

/** Left/right text edges per page column (robust percentiles). */
export function columnEdges(segs: Segment[]): (s: Segment) => { left: number; right: number } {
  const groups = new Map<string, Segment[]>();
  for (const s of segs) {
    if (s.kind !== 'text') continue;
    const k = `${s.page}:${s.col}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(s);
  }
  const edges = new Map<string, { left: number; right: number }>();
  for (const [k, g] of groups) {
    const body = g.filter((s) => s.text.length > 20);
    const use = body.length >= 3 ? body : g;
    const lefts = use.map((s) => s.x0).sort((a, b) => a - b);
    const rights = use.map((s) => s.x1).sort((a, b) => a - b);
    // The most common left edge (lines that are not indented) and a high percentile of right edges.
    const left = dominant(lefts, () => 1, (x) => Math.round(x));
    edges.set(k, { left: Math.min(left, lefts[Math.floor(lefts.length * 0.5)]), right: rights[Math.floor(rights.length * 0.9)] ?? rights[rights.length - 1] });
  }
  return (s) => edges.get(`${s.page}:${s.col}`) ?? { left: s.x0, right: s.x1 };
}
