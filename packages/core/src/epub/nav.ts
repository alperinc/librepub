import type { TocEntry } from './model.js';
import { escapeXml as esc } from '../xml/dom.js';
import { relative, encodeHref } from '../util/path.js';

export interface Landmark {
  type: string;
  label: string;
  /** Container path with optional fragment. */
  href: string;
}

function hrefFrom(navPath: string, target: string): string {
  const hash = target.indexOf('#');
  const p = hash >= 0 ? target.slice(0, hash) : target;
  const frag = hash >= 0 ? target.slice(hash) : '';
  return (p ? encodeHref(relative(navPath, p)) : '') + frag;
}

function renderOl(entries: TocEntry[], navPath: string, ind: string): string {
  const lis = entries
    .map((e) => {
      const label = esc(e.label || 'Untitled');
      const link = e.href ? `<a href="${esc(hrefFrom(navPath, e.href))}">${label}</a>` : `<span>${label}</span>`;
      const sub = e.children.length ? `\n${renderOl(e.children, navPath, ind + '    ')}\n${ind}  ` : '';
      return `${ind}  <li>${link}${sub}</li>`;
    })
    .join('\n');
  return `${ind}<ol>\n${lis}\n${ind}</ol>`;
}

/** Build an EPUB 3 navigation document. Paths in `toc`/`landmarks` are container paths. */
export function buildNavDocument(opts: {
  navPath: string;
  title: string;
  lang: string;
  toc: TocEntry[];
  landmarks?: Landmark[];
  pageList?: TocEntry[];
  css?: string[];
  tocHeading?: string;
}): string {
  const css = (opts.css ?? []).map((h) => `    <link rel="stylesheet" type="text/css" href="${esc(h)}"/>`).join('\n');
  const tocEntries = opts.toc.length ? opts.toc : [{ label: opts.title, href: '', children: [] }];
  const landmarks = opts.landmarks?.length
    ? `\n    <nav epub:type="landmarks" id="landmarks" hidden="hidden">\n      <h2>Landmarks</h2>\n      <ol>\n${opts.landmarks
        .map((l) => `        <li><a epub:type="${esc(l.type)}" href="${esc(hrefFrom(opts.navPath, l.href))}">${esc(l.label)}</a></li>`)
        .join('\n')}\n      </ol>\n    </nav>`
    : '';
  const pageList = opts.pageList?.length
    ? `\n    <nav epub:type="page-list" id="page-list" hidden="hidden">\n      <h2>Pages</h2>\n${renderOl(opts.pageList, opts.navPath, '      ')}\n    </nav>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${esc(opts.lang)}" xml:lang="${esc(opts.lang)}">
  <head>
    <meta charset="UTF-8"/>
    <title>${esc(opts.title)}</title>
${css}
  </head>
  <body>
    <nav epub:type="toc" id="toc" role="doc-toc">
      <h1>${esc(opts.tocHeading ?? 'Contents')}</h1>
${renderOl(tocEntries, opts.navPath, '      ')}
    </nav>${landmarks}${pageList}
  </body>
</html>
`;
}

/** Build an NCX (EPUB 2 table of contents), kept in EPUB 3 books for older readers. */
export function buildNcx(opts: { ncxPath: string; uid: string; title: string; author?: string; toc: TocEntry[] }): string {
  let order = 0;
  let maxDepth = 1;
  const render = (entries: TocEntry[], depth: number, ind: string): string =>
    entries
      .filter((e) => e.href)
      .map((e) => {
        // Number this entry before its children are rendered (they advance the counter).
        const n = ++order;
        maxDepth = Math.max(maxDepth, depth);
        const id = `np-${n}`;
        const kids = e.children.length ? `\n${render(e.children, depth + 1, ind + '  ')}` : '';
        return `${ind}<navPoint id="${id}" playOrder="${n}">\n${ind}  <navLabel><text>${esc(e.label || 'Untitled')}</text></navLabel>\n${ind}  <content src="${esc(hrefFrom(opts.ncxPath, e.href))}"/>${kids}\n${ind}</navPoint>`;
      })
      .join('\n');
  const points = render(opts.toc, 1, '    ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${esc(opts.uid)}"/>
    <meta name="dtb:depth" content="${maxDepth}"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${esc(opts.title)}</text></docTitle>${opts.author ? `\n  <docAuthor><text>${esc(opts.author)}</text></docAuthor>` : ''}
  <navMap>
${points}
  </navMap>
</ncx>
`;
}
