import type { Block, Inline, Note } from './model.js';
import { escapeXml } from '../xml/dom.js';

export interface XhtmlRenderContext {
  /** Resolve a resource id to an href relative to the current document. */
  resource(id: string): string | null;
  /** Resolve "#anchor" to an href (may point into another chapter file). */
  link(href: string): string;
  /** Note id → href of the note (same document by default). */
  noteHref?(noteId: string): string;
  /** Called for every noteref so the back-link id is stable. */
  noterefId?(noteId: string): string;
}

const esc = escapeXml;

function attrs(map: Record<string, string | undefined | null | false>): string {
  let s = '';
  for (const [k, v] of Object.entries(map)) if (v !== undefined && v !== null && v !== false) s += ` ${k}="${esc(String(v))}"`;
  return s;
}

export function renderInlines(c: Inline[], ctx: XhtmlRenderContext): string {
  let s = '';
  for (const i of c) s += renderInline(i, ctx);
  return s;
}

function renderInline(i: Inline, ctx: XhtmlRenderContext): string {
  switch (i.t) {
    case 'text':
      return esc(i.v);
    case 'em':
      return `<em>${renderInlines(i.c, ctx)}</em>`;
    case 'strong':
      return `<strong>${renderInlines(i.c, ctx)}</strong>`;
    case 'u':
      return `<span class="underline">${renderInlines(i.c, ctx)}</span>`;
    case 's':
      return `<s>${renderInlines(i.c, ctx)}</s>`;
    case 'sup':
      return `<sup>${renderInlines(i.c, ctx)}</sup>`;
    case 'sub':
      return `<sub>${renderInlines(i.c, ctx)}</sub>`;
    case 'smallcaps':
      return `<span class="smallcaps">${renderInlines(i.c, ctx)}</span>`;
    case 'code':
      return `<code>${esc(i.v)}</code>`;
    case 'br':
      return '<br/>';
    case 'anchor':
      return `<span${attrs({ id: i.id })}></span>`;
    case 'span':
      return `<span${attrs({ lang: i.lang, 'xml:lang': i.lang })}>${renderInlines(i.c, ctx)}</span>`;
    case 'img': {
      const src = ctx.resource(i.src);
      return src ? `<img${attrs({ src, alt: i.alt })}/>` : esc(i.alt);
    }
    case 'link': {
      const href = i.href.startsWith('#') ? ctx.link(i.href) : i.href;
      return `<a${attrs({ href })}>${renderInlines(i.c, ctx)}</a>`;
    }
    case 'noteref': {
      const href = ctx.noteHref ? ctx.noteHref(i.note) : `#${i.note}`;
      const id = ctx.noterefId ? ctx.noterefId(i.note) : `ref-${i.note}`;
      return `<sup class="noteref"><a${attrs({ href, id, 'epub:type': 'noteref', role: 'doc-noteref' })}>${esc(i.label)}</a></sup>`;
    }
  }
}

export function renderBlocks(blocks: Block[], ctx: XhtmlRenderContext, indent = '    '): string {
  return blocks.map((b) => renderBlock(b, ctx, indent)).join('\n');
}

function alignClass(b: Extract<Block, { t: 'p' }>): string | undefined {
  const cls: string[] = [];
  if (b.align === 'center') cls.push('center');
  else if (b.align === 'right') cls.push('right');
  if (b.noIndent) cls.push('noindent');
  return cls.length ? cls.join(' ') : undefined;
}

function renderBlock(b: Block, ctx: XhtmlRenderContext, ind: string): string {
  switch (b.t) {
    case 'p':
      return `${ind}<p${attrs({ id: b.id, class: alignClass(b) })}>${renderInlines(b.c, ctx)}</p>`;
    case 'h':
      return `${ind}<h${b.level}${attrs({ id: b.id })}>${renderInlines(b.c, ctx)}</h${b.level}>`;
    case 'quote':
      return `${ind}<blockquote${attrs({ id: b.id })}>\n${renderBlocks(b.c, ctx, ind + '  ')}\n${ind}</blockquote>`;
    case 'div': {
      const cls = b.role ?? undefined;
      const epubType = b.role === 'epigraph' ? 'epigraph' : b.role === 'dedication' ? 'dedication' : undefined;
      return `${ind}<div${attrs({ id: b.id, class: cls, 'epub:type': epubType })}>\n${renderBlocks(b.c, ctx, ind + '  ')}\n${ind}</div>`;
    }
    case 'list': {
      const tag = b.ordered ? 'ol' : 'ul';
      const items = b.items
        .map((it) => {
          // A single plain paragraph renders inline for compact lists.
          if (it.length === 1 && it[0].t === 'p' && !it[0].id) return `${ind}  <li>${renderInlines(it[0].c, ctx)}</li>`;
          return `${ind}  <li>\n${renderBlocks(it, ctx, ind + '    ')}\n${ind}  </li>`;
        })
        .join('\n');
      return `${ind}<${tag}${attrs({ id: b.id, start: b.ordered && b.start && b.start !== 1 ? String(b.start) : undefined })}>\n${items}\n${ind}</${tag}>`;
    }
    case 'pre':
      return `${ind}<pre${attrs({ id: b.id })}>${esc(b.v)}</pre>`;
    case 'hr':
      return `${ind}<hr class="scene-break"/>`;
    case 'figure': {
      const src = ctx.resource(b.src);
      if (!src) return '';
      const cap = b.caption && b.caption.length ? `\n${ind}  <figcaption>${renderInlines(b.caption, ctx)}</figcaption>` : '';
      return `${ind}<figure${attrs({ id: b.id })}>\n${ind}  <img${attrs({ src, alt: b.alt })}/>${cap}\n${ind}</figure>`;
    }
    case 'table': {
      const rows = b.rows
        .map((r) => {
          const cells = r.cells
            .map((c) => {
              const tag = c.header ? 'th' : 'td';
              return `<${tag}${attrs({ colspan: c.colspan && c.colspan > 1 ? String(c.colspan) : undefined, rowspan: c.rowspan && c.rowspan > 1 ? String(c.rowspan) : undefined })}>${renderInlines(c.c, ctx)}</${tag}>`;
            })
            .join('');
          return `${ind}    <tr>${cells}</tr>`;
        })
        .join('\n');
      return `${ind}<table${attrs({ id: b.id })}>\n${ind}  <tbody>\n${rows}\n${ind}  </tbody>\n${ind}</table>`;
    }
  }
}

export function renderNotes(notes: Note[], ctx: XhtmlRenderContext, heading: string): string {
  if (!notes.length) return '';
  const items = notes
    .map((n) => {
      const back = ctx.noterefId ? ctx.noterefId(n.id) : `ref-${n.id}`;
      const body = renderBlocks(n.c, ctx, '        ');
      return `      <aside id="${esc(n.id)}" epub:type="footnote" role="doc-footnote">\n        <p class="note-label"><a href="#${esc(back)}" role="doc-backlink">${esc(n.label)}</a></p>\n${body}\n      </aside>`;
    })
    .join('\n');
  return `    <section class="notes" epub:type="footnotes" role="doc-endnotes" aria-label="${esc(heading)}">\n      <h2 class="notes-heading">${esc(heading)}</h2>\n${items}\n    </section>`;
}

export function xhtmlDocument(opts: { viewport?: { width: number; height: number }; title: string; lang: string; css: string[]; body: string; bodyClass?: string; epubType?: string; dir?: string }): string {
  const links = opts.css.map((h) => `    <link rel="stylesheet" type="text/css" href="${esc(h)}"/>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${esc(opts.lang)}" xml:lang="${esc(opts.lang)}"${opts.dir ? ` dir="${esc(opts.dir)}"` : ''}>
  <head>
    <meta charset="UTF-8"/>${opts.viewport ? `\n    <meta name="viewport" content="width=${opts.viewport.width}, height=${opts.viewport.height}"/>` : ''}
    <title>${esc(opts.title)}</title>
${links}
  </head>
  <body${attrs({ class: opts.bodyClass, 'epub:type': opts.epubType })}>
${opts.body}
  </body>
</html>
`;
}
