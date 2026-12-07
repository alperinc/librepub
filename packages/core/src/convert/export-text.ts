/**
 * IR → plain text, Markdown and single-file HTML.
 */
import type { BookDoc, Block, Inline, Chapter } from '../doc/model.js';
import { inlineText } from '../doc/model.js';
import { renderBlocks, renderNotes, type XhtmlRenderContext } from '../doc/to-xhtml.js';
import { DEFAULT_BOOK_CSS } from '../epub/styles.js';
import { escapeXml } from '../xml/dom.js';
import { writeZip } from '../zip/zip.js';
import { encodeUtf8 } from '../util/bytes.js';
import { safeFileName, extname } from '../util/path.js';

// ---------------------------------------------------------------------------
// Plain text
// ---------------------------------------------------------------------------

export interface TxtExportOptions {
  /** Wrap lines at this width (0 = no wrapping, default). */
  wrap?: number;
  /** Line ending (default "\n"). */
  eol?: '\n' | '\r\n';
}

function wrapText(s: string, width: number, indent = ''): string {
  if (!width) return indent + s;
  const words = s.split(/ +/);
  const lines: string[] = [];
  let cur = indent;
  for (const w of words) {
    if (cur.trim() && (cur + ' ' + w).length > width) {
      lines.push(cur);
      cur = indent + w;
    } else cur = cur.trim() ? `${cur} ${w}` : indent + w;
  }
  if (cur.trim()) lines.push(cur);
  return lines.join('\n');
}

function txtInlines(c: Inline[]): string {
  let s = '';
  for (const i of c) {
    if (i.t === 'noteref') s += `[${i.label}]`;
    else if (i.t === 'text' || i.t === 'code') s += i.v;
    else if (i.t === 'br') s += '\n';
    else if (i.t === 'img') s += i.alt ? `[${i.alt}]` : '';
    else if ('c' in i) s += txtInlines(i.c);
  }
  return s.replace(/[ \t]+/g, ' ');
}

function txtBlocks(blocks: Block[], width: number, indent = '', lang = 'en'): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    switch (b.t) {
      case 'h': {
        const t = txtInlines(b.c).trim();
        out.push(b.level <= 1 ? t.toLocaleUpperCase(lang) : t);
        break;
      }
      case 'p':
        out.push(wrapText(txtInlines(b.c).trim(), width, indent));
        break;
      case 'quote':
        out.push(...txtBlocks(b.c, width, indent + '    ', lang));
        break;
      case 'div':
        out.push(...txtBlocks(b.c, width, indent, lang));
        break;
      case 'list':
        b.items.forEach((it, i) => {
          const marker = b.ordered ? `${(b.start ?? 1) + i}. ` : '- ';
          const inner = txtBlocks(it, width, indent + '   ').join('\n').trimStart();
          out.push(indent + marker + inner);
        });
        break;
      case 'pre':
        out.push(b.v.replace(/^/gm, indent));
        break;
      case 'hr':
        out.push(`${indent}* * *`);
        break;
      case 'figure':
        out.push(`${indent}[${b.caption ? txtInlines(b.caption) : b.alt || 'Image'}]`);
        break;
      case 'table':
        out.push(b.rows.map((r) => indent + r.cells.map((c) => txtInlines(c.c).trim()).join(' | ')).join('\n'));
        break;
    }
  }
  return out.filter((x) => x.trim() !== '');
}

export function exportTxt(book: BookDoc, opts: TxtExportOptions = {}): string {
  const width = opts.wrap ?? 0;
  const parts: string[] = [];
  const authors = book.meta.creators.filter((c) => c.role === 'aut').map((c) => c.name);
  parts.push(book.meta.title + (book.meta.subtitle ? `\n${book.meta.subtitle}` : '') + (authors.length ? `\n${authors.join(', ')}` : ''));
  for (const ch of book.chapters) {
    const lang = book.meta.language || 'en';
    const body = txtBlocks(ch.blocks, width, '', lang);
    if (!body.length && !ch.notes.length) continue;
    // Chapters whose first block is not a heading still get their title.
    if (ch.blocks[0]?.t !== 'h' && ch.title && body.length) body.unshift(ch.title.toLocaleUpperCase(lang));
    parts.push(body.join('\n\n'));
    if (ch.notes.length) parts.push(ch.notes.map((n) => `[${n.label}] ${txtBlocks(n.c, width, '', lang).join('\n')}`).join('\n'));
  }
  const text = parts.join('\n\n\n') + '\n';
  return opts.eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text;
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

function mdEscape(s: string): string {
  return s.replace(/([\\`*_[\]<>#|])/g, '\\$1').replace(/^(\s*)([-+]|\d+\.)(\s)/gm, '$1\\$2$3');
}

interface MdCtx {
  resource(id: string): string;
  noteNumber(id: string): string;
}

function mdInlines(c: Inline[], ctx: MdCtx): string {
  let s = '';
  for (const i of c) {
    switch (i.t) {
      case 'text':
        s += mdEscape(i.v);
        break;
      case 'em': {
        const inner = mdInlines(i.c, ctx);
        s += inner.trim() ? `*${inner}*` : inner;
        break;
      }
      case 'strong': {
        const inner = mdInlines(i.c, ctx);
        s += inner.trim() ? `**${inner}**` : inner;
        break;
      }
      case 's':
        s += `~~${mdInlines(i.c, ctx)}~~`;
        break;
      case 'code':
        s += i.v.includes('`') ? `\`\` ${i.v} \`\`` : `\`${i.v}\``;
        break;
      case 'br':
        s += '\\\n';
        break;
      case 'link':
        s += `[${mdInlines(i.c, ctx)}](${i.href.replace(/[()\s]/g, encodeURIComponent)})`;
        break;
      case 'img':
        s += `![${mdEscape(i.alt)}](${ctx.resource(i.src)})`;
        break;
      case 'noteref':
        s += `[^${ctx.noteNumber(i.note)}]`;
        break;
      case 'anchor':
        break;
      case 'sup':
        s += `<sup>${mdInlines(i.c, ctx)}</sup>`;
        break;
      case 'sub':
        s += `<sub>${mdInlines(i.c, ctx)}</sub>`;
        break;
      default:
        s += mdInlines(i.c, ctx);
    }
  }
  return s;
}

function mdBlocks(blocks: Block[], ctx: MdCtx): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    switch (b.t) {
      case 'h':
        out.push(`${'#'.repeat(b.level)} ${mdInlines(b.c, ctx).trim()}`);
        break;
      case 'p':
        out.push(mdInlines(b.c, ctx).trim());
        break;
      case 'quote':
      case 'div': {
        const inner = mdBlocks(b.c, ctx).join('\n\n');
        out.push(b.t === 'quote' || b.role === 'epigraph' ? inner.replace(/^/gm, '> ') : inner);
        break;
      }
      case 'list':
        out.push(
          b.items
            .map((it, i) => {
              const marker = b.ordered ? `${(b.start ?? 1) + i}.` : '-';
              const inner = mdBlocks(it, ctx).join('\n\n');
              return `${marker} ${inner.replace(/\n/g, '\n' + ' '.repeat(marker.length + 1))}`;
            })
            .join('\n'),
        );
        break;
      case 'pre':
        out.push('```\n' + b.v.replace(/```/g, '`\u200b``') + '\n```');
        break;
      case 'hr':
        out.push('* * *');
        break;
      case 'figure':
        out.push(`![${mdEscape(b.caption ? inlineText(b.caption) : b.alt)}](${ctx.resource(b.src)})`);
        break;
      case 'table': {
        if (!b.rows.length) break;
        const width = Math.max(...b.rows.map((r) => r.cells.length));
        const row = (cells: string[]) => `| ${[...cells, ...Array(width - cells.length).fill('')].join(' | ')} |`;
        const lines = [row(b.rows[0].cells.map((c) => mdInlines(c.c, ctx).replace(/\|/g, '\\|'))), row(Array(width).fill('---'))];
        for (const r of b.rows.slice(1)) lines.push(row(r.cells.map((c) => mdInlines(c.c, ctx).replace(/\|/g, '\\|'))));
        out.push(lines.join('\n'));
        break;
      }
    }
  }
  return out.filter((x) => x !== '');
}

export interface MarkdownExport {
  /** The Markdown document. */
  markdown: string;
  /** Image files referenced from the Markdown (path → bytes). */
  files: Map<string, Uint8Array>;
}

export function exportMarkdown(book: BookDoc): MarkdownExport {
  const files = new Map<string, Uint8Array>();
  const names = new Map<string, string>();
  const used = new Set<string>();
  const resource = (id: string) => {
    if (names.has(id)) return names.get(id)!;
    const r = book.resources.find((x) => x.id === id);
    if (!r) return '';
    const ext = extname(r.name) || '.bin';
    let n = `images/${safeFileName(r.name.replace(/\.[^.]+$/, ''), 'image')}${ext}`;
    let k = 2;
    while (used.has(n)) n = `images/${safeFileName(r.name.replace(/\.[^.]+$/, ''), 'image')}-${k++}${ext}`;
    used.add(n);
    files.set(n, r.data);
    names.set(id, n);
    return n;
  };
  let noteNo = 0;
  const noteNum = new Map<string, string>();
  const ctx: MdCtx = {
    resource,
    noteNumber: (id) => {
      if (!noteNum.has(id)) noteNum.set(id, String(++noteNo));
      return noteNum.get(id)!;
    },
  };
  const fm: string[] = ['---', `title: ${JSON.stringify(book.meta.title)}`];
  if (book.meta.subtitle) fm.push(`subtitle: ${JSON.stringify(book.meta.subtitle)}`);
  const authors = book.meta.creators.filter((c) => c.role === 'aut').map((c) => c.name);
  if (authors.length) fm.push(`author: ${JSON.stringify(authors.join(', '))}`);
  const trl = book.meta.creators.filter((c) => c.role === 'trl').map((c) => c.name);
  if (trl.length) fm.push(`translator: ${JSON.stringify(trl.join(', '))}`);
  fm.push(`lang: ${book.meta.language}`);
  if (book.meta.publisher) fm.push(`publisher: ${JSON.stringify(book.meta.publisher)}`);
  if (book.meta.date) fm.push(`date: ${JSON.stringify(book.meta.date)}`);
  if (book.meta.isbn) fm.push(`isbn: ${JSON.stringify(book.meta.isbn)}`);
  if (book.meta.description) fm.push(`description: ${JSON.stringify(book.meta.description)}`);
  fm.push('---');
  const parts: string[] = [fm.join('\n')];
  const noteDefs: string[] = [];
  for (const ch of book.chapters) {
    const body = mdBlocks(ch.blocks, ctx);
    if (!body.length) continue;
    if (ch.blocks[0]?.t !== 'h' && ch.title) body.unshift(`# ${mdEscape(ch.title)}`);
    parts.push(body.join('\n\n'));
    for (const n of ch.notes) {
      const num = ctx.noteNumber(n.id);
      const text = mdBlocks(n.c, ctx).join('\n\n    ');
      noteDefs.push(`[^${num}]: ${text}`);
    }
  }
  if (noteDefs.length) parts.push(noteDefs.join('\n'));
  return { markdown: parts.join('\n\n') + '\n', files };
}

/** Markdown plus its images as a ZIP (when the book has images). */
export function exportMarkdownPackage(book: BookDoc, baseName = 'book'): { data: Uint8Array; mediaType: string; extension: string } {
  const { markdown, files } = exportMarkdown(book);
  if (!files.size) return { data: encodeUtf8(markdown), mediaType: 'text/markdown', extension: '.md' };
  const entries = [{ name: `${baseName}.md`, data: encodeUtf8(markdown) }, ...[...files].map(([name, data]) => ({ name, data }))];
  return { data: writeZip(entries), mediaType: 'application/zip', extension: '.zip' };
}

// ---------------------------------------------------------------------------
// Single-file HTML
// ---------------------------------------------------------------------------

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  return btoa(s);
}

export function exportHtml(book: BookDoc, opts: { embedImages?: boolean } = {}): string {
  const embed = opts.embedImages !== false;
  const dataUri = new Map<string, string>();
  const ctx: XhtmlRenderContext = {
    resource: (id) => {
      if (!embed) return null;
      if (dataUri.has(id)) return dataUri.get(id)!;
      const r = book.resources.find((x) => x.id === id);
      if (!r) return null;
      const uri = `data:${r.mediaType};base64,${toBase64(r.data)}`;
      dataUri.set(id, uri);
      return uri;
    },
    link: (href) => href,
    noterefId: (id) => `ref-${id}`,
  };
  const lang = book.meta.language || 'en';
  const authors = book.meta.creators.filter((c) => c.role === 'aut').map((c) => c.name);
  const toc = book.chapters
    .filter((c) => c.linear !== false && c.blocks.length)
    .map((c) => `      <li><a href="#${escapeXml(c.id)}">${escapeXml(c.title)}</a></li>`)
    .join('\n');
  const chapters = book.chapters
    .filter((c: Chapter) => c.blocks.length || c.notes.length)
    .map((c) => `  <section id="${escapeXml(c.id)}" class="chapter">\n${renderBlocks(c.blocks, ctx, '    ')}\n${renderNotes(c.notes, ctx, lang.startsWith('tr') ? 'Notlar' : 'Notes').replace(/ epub:type="[^"]*"/g, '')}\n  </section>`)
    .join('\n');
  const cover = book.cover ? ctx.resource(book.cover) : null;
  const css = DEFAULT_BOOK_CSS.replace(/h1 \{([^}]*)page-break-before: always; break-before: page;/, 'h1 {$1');
  return `<!DOCTYPE html>
<html lang="${escapeXml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeXml(book.meta.title)}</title>
${authors.length ? `<meta name="author" content="${escapeXml(authors.join(', '))}">\n` : ''}${book.meta.description ? `<meta name="description" content="${escapeXml(book.meta.description)}">\n` : ''}<meta name="generator" content="LibrePub">
<style>
${css}
body { max-width: 38em; margin: 2em auto; padding: 0 1.2em; font-family: Georgia, "Times New Roman", serif; font-size: 1.1em; }
header.book { text-align: center; margin: 3em 0; }
header.book img { max-width: 60%; height: auto; }
nav.toc ol { padding-left: 1.2em; }
</style>
</head>
<body>
  <header class="book">
${cover ? `    <img src="${cover}" alt="">\n` : ''}    <h1>${escapeXml(book.meta.title)}</h1>
${book.meta.subtitle ? `    <p>${escapeXml(book.meta.subtitle)}</p>\n` : ''}${authors.length ? `    <p>${escapeXml(authors.join(', '))}</p>\n` : ''}  </header>
  <nav class="toc">
    <ol>
${toc}
    </ol>
  </nav>
${chapters.replace(/ epub:type="[^"]*"/g, '')}
</body>
</html>
`;
}
