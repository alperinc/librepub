/**
 * EPUB reader. Book documents are rendered into a sandboxed iframe (no
 * scripts) with blob: resources; pagination uses CSS columns inside the
 * iframe. Settings, positions and bookmarks are kept in localStorage.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { runEngine } from "../engine/client";
import { Container, openContainer, readingOrder, type EpubBook, type TocEntry } from '@librepub/core';
import { useT, type Locale } from '../i18n/ui';
import type { LoadedFile } from '../lib/files';
import { parseContent, renderDocument, ResourceUrls } from '../lib/epub-view';
import { Loading, DropZone, FileCard, Segmented, WhereBadge } from './ui';

type Theme = 'light' | 'sepia' | 'dark';
type Font = 'book' | 'serif' | 'sans';
type Mode = 'paged' | 'scroll';

interface Settings {
  theme: Theme;
  font: Font;
  size: number;
  lineHeight: number;
  margin: number;
  mode: Mode;
}

const DEFAULTS: Settings = { theme: 'light', font: 'book', size: 100, lineHeight: 1.5, margin: 6, mode: 'paged' };
const THEMES: Record<Theme, { bg: string; fg: string; link: string }> = {
  light: { bg: '#fbfaf7', fg: '#1f1f1d', link: '#0e5a8a' },
  sepia: { bg: '#f4ecd8', fg: '#4f3d2c', link: '#7a3e12' },
  dark: { bg: '#11161d', fg: '#d9d5cc', link: '#8fc4ef' },
};
const FONTS: Record<Exclude<Font, 'book'>, string> = {
  serif: "Georgia, 'Iowan Old Style', 'Palatino Linotype', 'Book Antiqua', serif",
  sans: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif",
};

interface Bookmark {
  chapter: number;
  fraction: number;
  label: string;
  at: number;
}

interface Position {
  chapter: number;
  fraction: number;
}

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? { ...fallback, ...JSON.parse(v) } : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage full or disabled */
  }
}

function bookKey(book: EpubBook): string {
  const id = book.metadata.uniqueIdentifier || book.metadata.identifiers[0]?.value || book.metadata.title;
  let h = 0;
  for (const c of id) h = (h * 33 + c.charCodeAt(0)) | 0;
  return `librepub-book-${(h >>> 0).toString(36)}`;
}

function flattenToc(toc: TocEntry[], depth = 0, out: { label: string; href: string; depth: number }[] = []) {
  for (const e of toc) {
    out.push({ label: e.label, href: e.href, depth });
    flattenToc(e.children, depth + 1, out);
  }
  return out;
}

function hostCss(s: Settings): string {
  const th = THEMES[s.theme];
  const pad = `${s.margin}vw`;
  const colours =
    s.theme === 'light'
      ? ''
      : `body, body * { color: ${th.fg} !important; background-color: transparent !important; border-color: ${th.fg}55 !important; }
         a, a * { color: ${th.link} !important; }`;
  const font = s.font === 'book' ? '' : `body, body *:not(code):not(pre):not(kbd):not(samp) { font-family: ${FONTS[s.font]} !important; }`;
  const layout =
    s.mode === 'paged'
      ? `html { height: 100%; overflow: hidden !important; }
         body { box-sizing: border-box !important; height: 100vh !important; margin: 0 !important; padding: 5vh ${pad} !important;
                column-width: calc(100vw - 2 * ${pad}) !important; column-gap: calc(2 * ${pad}) !important; column-fill: auto !important;
                max-width: none !important; }
         img, svg, video, table, figure { max-height: 88vh !important; break-inside: avoid; }`
      : `html { overflow-y: auto; }
         body { box-sizing: border-box; margin: 0 auto !important; padding: 4vh ${pad} 12vh !important; max-width: 46em; }`;
  return `
    html { background: ${th.bg} !important; -webkit-text-size-adjust: 100%; }
    body { background: ${th.bg} !important; color: ${th.fg}; font-size: ${s.size}% !important; line-height: ${s.lineHeight} !important;
           overflow-wrap: break-word; hyphens: auto; -webkit-hyphens: auto; }
    p, li, blockquote, dd { line-height: inherit !important; }
    img, svg, video { max-width: 100% !important; height: auto; object-fit: contain; }
    pre { white-space: pre-wrap; }
    ::highlight(lp-search) { background: #ffd54a; color: #000; }
    mark.lp-search { background: #ffd54a; color: #000; }
    ${colours}
    ${font}
    ${layout}
  `;
}

export default function Reader(props: { locale: Locale }) {
  const { locale } = props;
  const t = useT(locale);
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [book, setBook] = useState<EpubBook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings>(() => (typeof localStorage === 'undefined' ? DEFAULTS : load('librepub-reader', DEFAULTS)));
  const [chapter, setChapter] = useState(0);
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState(1);
  const [scrollFrac, setScrollFrac] = useState(0);
  const [panel, setPanel] = useState<null | 'toc' | 'search' | 'bookmarks' | 'settings'>(null);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ chapter: number; index: number; context: string; at: number }[] | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const urls = useRef<ResourceUrls | null>(null);
  const nav = useRef<{ next: () => void; prev: () => void; key: (e: KeyboardEvent) => void }>({ next: () => {}, prev: () => {}, key: () => {} });
  const pending = useRef<{ fraction?: number; last?: boolean; anchor?: string; search?: { query: string; index: number } } | null>(null);

  const spine = useMemo(() => (book ? readingOrder(book).filter((m) => m.path && /html|xml/.test(m.mediaType)) : []), [book]);
  const toc = useMemo(() => (book ? flattenToc(book.toc) : []), [book]);
  const key = useMemo(() => (book ? bookKey(book) : ''), [book]);
  const chapterTitle = useCallback(
    (i: number) => {
      const p = spine[i]?.path;
      return toc.find((e) => e.href.split('#')[0] === p)?.label ?? `${i + 1}`;
    },
    [spine, toc],
  );

  const [rendering, setRendering] = useState(false);
  const [opening, setOpening] = useState('');
  const stop = useRef<(() => void) | null>(null);
  async function onFiles([f]: LoadedFile[]) {
    if (!f) return;
    setError(null);
    try {
      setOpening(f.fileName);
      const task = runEngine<{ files: [string, Uint8Array][] }>({ op: 'readerFiles', bytes: f.bytes });
      stop.current = task.cancel;
      const { files } = await task.promise;
      const b = openContainer(Container.fromEntries(files));
      if (b.drm.protected) {
        setError(t('val.drm', { scheme: b.drm.scheme ?? 'DRM' }));
        return;
      }
      const readable = readingOrder(b).filter(m => m.path && /html|xml/.test(m.mediaType));
      if (!readable.length)
        throw new Error(locale === 'tr' ? 'Okunabilir bölüm bulunamadı.' : 'No readable chapters found.');
      urls.current?.revokeAll();
      urls.current = new ResourceUrls(b.container);
      setRendering(true);
      setFile(f);
      setBook(b);
      const k = bookKey(b);
      const pos = load<Position>(`${k}-pos`, { chapter: 0, fraction: 0 });
      setBookmarks(load<{ list: Bookmark[] }>(`${k}-marks`, { list: [] }).list);
      pending.current = { fraction: pos.fraction };
      setChapter(Math.max(0, Math.min(Number.isInteger(pos.chapter) ? pos.chapter : 0, readable.length - 1)));
    } catch (e) {
      if ((e as { code?: string }).code !== "CANCELLED") setError((e as Error).message);
    } finally {
      stop.current = null;
      setOpening("");
    }
  }

  useEffect(() => () => urls.current?.revokeAll(), []);
  useEffect(() => save('librepub-reader', settings), [settings]);

  /* Render the current chapter. */
  useEffect(() => {
    if (!book || !spine[chapter] || !frame.current || !urls.current) return;
    try {
      const r = renderDocument(book.container, spine[chapter].path!, urls.current, { extraCss: hostCss(settings) });
      frame.current.srcdoc = r.html;
    } catch (e) {
      setRendering(false);
      setError((e as Error).message);
      setBook(null);
      setFile(null);
    }
  }, [book, spine, chapter, settings]);

  const measure = useCallback(() => {
    const doc = frame.current?.contentDocument;
    const win = frame.current?.contentWindow;
    if (!doc?.documentElement || !win || doc.URL === 'about:blank') return;
    const el = doc.scrollingElement ?? doc.documentElement;
    if (settings.mode === 'paged') {
      const w = win.innerWidth || 1;
      const n = Math.max(1, Math.round(el.scrollWidth / w));
      setPages(n);
      return { n, w, el };
    }
    return { n: 1, w: win.innerWidth, el };
  }, [settings.mode]);

  const goToPage = useCallback(
    (p: number) => {
      const m = measure();
      if (!m) return;
      const clamped = Math.max(0, Math.min(m.n - 1, p));
      if (settings.mode === 'paged') m.el.scrollLeft = clamped * m.w;
      setPage(clamped);
    },
    [measure, settings.mode],
  );

  /* After each load: wire events, restore the pending position. */
  const onLoad = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.documentElement || doc.URL === 'about:blank') return;
    setRendering(false);
    const finish = () => {
      if (frame.current?.contentDocument !== doc) return;
      const m = measure();
      if (!m) return;
      const p = pending.current;
      pending.current = null;
      let target = 0;
      if (p?.anchor) {
        const el = doc.getElementById(p.anchor) ?? doc.getElementsByName(p.anchor)[0];
        if (el) {
          if (settings.mode === 'paged') target = Math.floor((el.getBoundingClientRect().left + m.el.scrollLeft) / m.w);
          else el.scrollIntoView();
        }
      } else if (p?.search) {
        const range = findOccurrence(doc, p.search.query, p.search.index);
        if (range) {
          highlight(doc, range);
          if (settings.mode === 'paged') target = Math.floor((range.getBoundingClientRect().left + m.el.scrollLeft) / m.w);
          else (range.startContainer.parentElement ?? doc.body).scrollIntoView({ block: 'center' });
        }
      } else if (p?.last) target = m.n - 1;
      else if (p?.fraction) {
        if (settings.mode === 'paged') target = Math.round(p.fraction * (m.n - 1));
        else m.el.scrollTop = p.fraction * (m.el.scrollHeight - m.el.clientHeight);
      }
      goToPage(target);
    };
    // Wait for images and fonts so the page count is right.
    const imgs = Array.from(doc.images).filter((i) => !i.complete);
    Promise.all(imgs.map((i) => new Promise((r) => ((i.onload = r), (i.onerror = r))))).then(() => requestAnimationFrame(finish));

    doc.addEventListener('click', (e) => {
      const a = (e.target as Element).closest?.('a');
      if (a) {
        e.preventDefault();
        const ext = a.getAttribute('data-lp-external');
        if (ext) window.open(ext, '_blank', 'noopener,noreferrer');
        const href = a.getAttribute('data-lp-href');
        if (href) openHref(href);
        return;
      }
      if (settings.mode !== 'paged') return;
      const x = (e as MouseEvent).clientX / (frame.current?.contentWindow?.innerWidth || 1);
      if (x < 0.3) nav.current.prev();
      else if (x > 0.7) nav.current.next();
    });
    doc.addEventListener('keydown', (e) => nav.current.key(e));
    let sx = 0;
    let sy = 0;
    doc.addEventListener('touchstart', (e) => ((sx = e.touches[0].clientX), (sy = e.touches[0].clientY)), { passive: true });
    doc.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      if (settings.mode === 'paged' && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) (dx < 0 ? nav.current.next : nav.current.prev)();
    });
    if (settings.mode === 'scroll') {
      const el = doc.scrollingElement ?? doc.documentElement;
      doc.addEventListener('scroll', () => setScrollFrac(el.scrollHeight > el.clientHeight ? el.scrollTop / (el.scrollHeight - el.clientHeight) : 1), { passive: true });
    }
  }, [measure, goToPage, settings.mode, spine]);

  /* Keep the position as the reader moves. */
  const fraction = settings.mode === 'paged' ? (pages > 1 ? page / (pages - 1) : 0) : scrollFrac;
  useEffect(() => {
    if (key) save(`${key}-pos`, { chapter, fraction } satisfies Position);
  }, [key, chapter, fraction]);

  /* Re-measure on resize. */
  useEffect(() => {
    if (!frame.current) return;
    const ro = new ResizeObserver(() => {
      const f = fraction;
      requestAnimationFrame(() => {
        const m = measure();
        if (m && settings.mode === 'paged') goToPage(Math.round(f * (m.n - 1)));
      });
    });
    ro.observe(frame.current);
    return () => ro.disconnect();
  }, [book, measure, goToPage, settings.mode, fraction]);

  function openChapter(i: number, p: typeof pending.current = null) {
    if (i < 0 || i >= spine.length) return;
    pending.current = p;
    if (i === chapter && frame.current?.contentDocument) {
      // Same chapter: re-render to apply the anchor or search position.
      const r = renderDocument(book!.container, spine[i].path!, urls.current!, { extraCss: hostCss(settings) });
      frame.current.srcdoc = r.html;
    } else setChapter(i);
    setPage(0);
  }

  function openHref(href: string) {
    const [path, frag] = href.split('#');
    const i = spine.findIndex((m) => m.path === path);
    if (i >= 0) openChapter(i, frag ? { anchor: frag } : null);
  }

  function next() {
    if (settings.mode === 'paged' && page < pages - 1) goToPage(page + 1);
    else if (chapter < spine.length - 1) openChapter(chapter + 1);
  }
  function prev() {
    if (settings.mode === 'paged' && page > 0) goToPage(page - 1);
    else if (chapter > 0) openChapter(chapter - 1, { last: true });
  }

  function onKey(e: KeyboardEvent) {
    if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && settings.mode === 'paged')) {
      e.preventDefault();
      next();
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      prev();
    }
  }
  nav.current = { next, prev, key: onKey };
  useEffect(() => {
    if (!book) return;
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function search() {
    if (!book || query.trim().length < 2) return;
    const q = query.trim().toLocaleLowerCase(locale);
    const out: { chapter: number; index: number; context: string; at: number }[] = [];
    spine.forEach((m, ci) => {
      const raw = searchableText(book.container.text(m.path!) ?? '');
      const low = raw.toLocaleLowerCase(locale);
      let i = low.indexOf(q);
      let k = 0;
      while (i >= 0 && out.length < 300) {
        out.push({ chapter: ci, index: k++, at: i, context: `${raw.slice(Math.max(0, i - 50), i)}\u0001${raw.slice(i, i + q.length)}\u0002${raw.slice(i + q.length, i + q.length + 60)}`.replace(/\s+/g, ' ') });
        i = low.indexOf(q, i + q.length);
      }
    });
    setResults(out);
  }

  function addBookmark() {
    const b: Bookmark = { chapter, fraction, label: `${chapterTitle(chapter)} · ${Math.round(fraction * 100)}%`, at: Date.now() };
    const list = [...bookmarks, b].sort((x, y) => x.chapter - y.chapter || x.fraction - y.fraction);
    setBookmarks(list);
    save(`${key}-marks`, { list });
  }
  function removeBookmark(i: number) {
    const list = bookmarks.filter((_, j) => j !== i);
    setBookmarks(list);
    save(`${key}-marks`, { list });
  }

  if (!book || !file)
    return (
      <div class="studio">
        <div class="panel">
          {opening && <Loading locale={locale} name={opening} label={locale === 'tr' ? 'Kitap açılıyor…' : 'Opening book…'} cancel={() => stop.current?.()} />}
          {!opening && <DropZone locale={locale} onFiles={onFiles} accept=".epub,.kepub,application/epub+zip" />}
          {error && <div class="notice notice--danger">{error}</div>}
          <div style="margin-top:1rem">
            <WhereBadge locale={locale} where="browser" />
          </div>
        </div>
      </div>
    );

  const overall = spine.length ? (chapter + fraction) / spine.length : 0;
  const th = THEMES[settings.theme];
  return (
    <div class="reader" ref={shell} data-theme-reader={settings.theme}>
      {rendering && <Loading locale={locale} name={file.fileName} label={locale === 'tr' ? 'Sayfa hazırlanıyor…' : 'Preparing page…'} cancel={() => { setRendering(false); setBook(null); setFile(null); }} />}
      <div class="reader__top">
        <FileCard
          locale={locale}
          file={file}
          label={book.metadata.title}
          onReset={() => {
            setBook(null);
            setFile(null);
          }}
        />
        <div class="toolbar" role="toolbar" style="margin:0.75rem 0 0">
          {(['toc', 'search', 'bookmarks', 'settings'] as const).map((p) => (
            <button key={p} type="button" class="btn btn--ghost btn--small" aria-pressed={panel === p} onClick={() => setPanel(panel === p ? null : p)}>
              {t(p === 'toc' ? 'read.toc' : p === 'search' ? 'read.search' : p === 'bookmarks' ? 'read.bookmarks' : 'read.settings')}
            </button>
          ))}
          <button type="button" class="btn btn--ghost btn--small" onClick={addBookmark}>
            {t('read.addBookmark')}
          </button>
          <button type="button" class="btn btn--ghost btn--small" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : shell.current?.requestFullscreen())}>
            {t('read.fullscreen')}
          </button>
        </div>
      </div>
      <div class="reader__body">
        {panel && (
          <aside class="reader__panel" aria-label={t(panel === 'toc' ? 'read.toc' : panel === 'search' ? 'read.search' : panel === 'bookmarks' ? 'read.bookmarks' : 'read.settings')}>
            <button type="button" class="btn btn--link reader__close" onClick={() => setPanel(null)}>
              {t('read.close')}
            </button>
            {panel === 'toc' && (
              <ol class="reader__toc">
                {(toc.length ? toc : spine.map((m, i) => ({ label: chapterTitle(i), href: m.path!, depth: 0 }))).map((e, i) => (
                  <li key={i} style={{ paddingLeft: `${e.depth}rem` }}>
                    <button
                      type="button"
                      class="btn--link"
                      aria-current={spine[chapter]?.path === e.href.split('#')[0] ? 'true' : undefined}
                      onClick={() => {
                        openHref(e.href);
                        if (matchMedia('(max-width: 860px)').matches) setPanel(null);
                      }}
                    >
                      {e.label}
                    </button>
                  </li>
                ))}
              </ol>
            )}
            {panel === 'search' && (
              <div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    search();
                  }}
                  style="display:flex;gap:0.5rem"
                >
                  <input type="search" placeholder={t('read.searchPlaceholder')} value={query} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
                  <button class="btn btn--small" type="submit">
                    {t('read.search')}
                  </button>
                </form>
                {results && <p class="hint">{t('read.results', { n: results.length })}</p>}
                <ol class="reader__results">
                  {results?.map((r, i) => {
                    const [a, rest] = r.context.split('\u0001');
                    const [hit, b] = (rest ?? '').split('\u0002');
                    return (
                      <li key={i}>
                        <button type="button" onClick={() => openChapter(r.chapter, { search: { query: query.trim(), index: r.index } })}>
                          <small>{chapterTitle(r.chapter)}</small>
                          <span>
                            …{a}
                            <mark>{hit}</mark>
                            {b}…
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}
            {panel === 'bookmarks' && (
              <div>
                {bookmarks.length === 0 && <p class="hint">{t('read.noBookmarks')}</p>}
                <ol class="list-plain">
                  {bookmarks.map((b, i) => (
                    <li key={i} style="display:flex;justify-content:space-between;gap:0.5rem">
                      <button type="button" class="btn--link" onClick={() => openChapter(b.chapter, { fraction: b.fraction })}>
                        {b.label}
                      </button>
                      <button type="button" class="btn btn--link" aria-label={t('meta.remove')} onClick={() => removeBookmark(i)}>
                        ×
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {panel === 'settings' && (
              <div class="reader__settings">
                <div class="field">
                  <span>{t('read.theme')}</span>
                  <Segmented
                    label={t('read.theme')}
                    value={settings.theme}
                    onChange={(v) => setSettings({ ...settings, theme: v })}
                    options={[
                      { value: 'light', label: t('theme.light') },
                      { value: 'sepia', label: t('read.sepia') },
                      { value: 'dark', label: t('theme.dark') },
                    ]}
                  />
                </div>
                <div class="field">
                  <span>{t('read.mode')}</span>
                  <Segmented
                    label={t('read.mode')}
                    value={settings.mode}
                    onChange={(v) => {
                      pending.current = { fraction };
                      setSettings({ ...settings, mode: v });
                    }}
                    options={[
                      { value: 'paged', label: t('read.paged') },
                      { value: 'scroll', label: t('read.scroll') },
                    ]}
                  />
                </div>
                <label class="field">
                  <span>{t('read.font')}</span>
                  <select value={settings.font} onChange={(e) => setSettings({ ...settings, font: (e.target as HTMLSelectElement).value as Font })}>
                    <option value="book">{t('read.fontBook')}</option>
                    <option value="serif">{t('read.fontSerif')}</option>
                    <option value="sans">{t('read.fontSans')}</option>
                  </select>
                </label>
                {(
                  [
                    ['size', 'read.size', 70, 200, 5, '%'],
                    ['lineHeight', 'read.lineHeight', 1.1, 2.2, 0.1, ''],
                    ['margin', 'read.margins', 0, 16, 1, 'vw'],
                  ] as const
                ).map(([k, label, min, max, step, unit]) => (
                  <label class="field" key={k}>
                    <span>
                      {t(label)}: {k === 'lineHeight' ? settings[k].toFixed(1) : settings[k]}
                      {unit === '%' ? '%' : ''}
                    </span>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={settings[k]}
                      onInput={(e) => {
                        pending.current = { fraction };
                        setSettings({ ...settings, [k]: Number((e.target as HTMLInputElement).value) });
                      }}
                    />
                  </label>
                ))}
              </div>
            )}
          </aside>
        )}
        <div class="reader__page" style={{ background: th.bg }}>
          <iframe ref={frame} class="reader__frame" title={book.metadata.title || 'Book'} sandbox="allow-same-origin" referrerpolicy="no-referrer" onLoad={onLoad} />
        </div>
      </div>
      <div class="reader__bar">
        <button type="button" class="btn btn--ghost btn--small" onClick={prev} disabled={chapter === 0 && page === 0}>
          ← {t('read.prev')}
        </button>
        <div class="reader__status">
          <span>{t('read.chapter', { n: chapter + 1, total: spine.length })}</span>
          <span class="hint">
            {chapterTitle(chapter)} · {t('read.progress', { pct: Math.round(overall * 100) })}
          </span>
          <div class="progress__bar" style="width:100%">
            <i style={{ width: `${Math.round(overall * 100)}%` }} />
          </div>
        </div>
        <button type="button" class="btn btn--ghost btn--small" onClick={next} disabled={chapter >= spine.length - 1 && page >= pages - 1}>
          {t('read.next')} →
        </button>
      </div>
    </div>
  );
}

/** Body text as the iframe will hold it (scripts and styles removed). */
export function searchableText(source: string): string {
  const { doc } = parseContent(source);
  doc.querySelectorAll('script, style, noscript').forEach((n) => n.remove());
  return doc.body?.textContent ?? '';
}

/** Range of the k-th case-insensitive occurrence of `query` in the document body. */
function findOccurrence(doc: Document, query: string, k: number): Range | null {
  const body = doc.body;
  if (!body) return null;
  const nodes: Text[] = [];
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let text = '';
  const starts: number[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if ((n.parentElement?.closest('style, script'))) continue;
    nodes.push(n as Text);
    starts.push(text.length);
    text += (n as Text).data;
  }
  const low = text.toLocaleLowerCase();
  const q = query.toLocaleLowerCase();
  let i = low.indexOf(q);
  for (let c = 0; c < k && i >= 0; c++) i = low.indexOf(q, i + q.length);
  if (i < 0) return null;
  const locate = (pos: number): [Text, number] => {
    let j = starts.length - 1;
    while (j > 0 && starts[j] > pos) j--;
    return [nodes[j], pos - starts[j]];
  };
  const [sn, so] = locate(i);
  const [en, eo] = locate(i + q.length);
  const r = doc.createRange();
  r.setStart(sn, so);
  r.setEnd(en, Math.min(eo, en.data.length));
  return r;
}

function highlight(doc: Document, range: Range): void {
  const w = doc.defaultView as (Window & { Highlight?: new (r: Range) => unknown; CSS?: { highlights?: Map<string, unknown> } }) | null;
  const hl = w?.CSS?.highlights;
  if (hl && w?.Highlight) {
    hl.set('lp-search', new w.Highlight(range));
    return;
  }
  try {
    const m = doc.createElement('mark');
    m.className = 'lp-search';
    range.surroundContents(m);
  } catch {
    /* range crosses elements: no highlight */
  }
}
