/**
 * EPUB editor: chapters, styles, images, fonts, table of contents, search
 * and replace, history; XHTML/CSS source editing with a live sandboxed
 * preview, or visual editing in the preview itself. Export is validated.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { EditorView, basicSetup } from 'codemirror';
import { EditorState, type Extension } from '@codemirror/state';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { formatBytes, useT, type Locale, type UiKey } from '../i18n/ui';
import { localePath } from '../i18n/ui';
import { BookSession, type FlatTocEntry } from '../lib/book-session';
import { bodyToSource, hasUnsafeContent, renderDocument, ResourceUrls } from '../lib/epub-view';
import { download, openIn, type LoadedFile } from '../lib/files';
import { runEngine, type EngineError } from '../engine/client';
import type { WorkerResult } from '../engine/protocol';
import type { ValidationReport } from '@librepub/core';
import { DropZone, ErrorNotice, Segmented, WhereBadge } from './ui';

type Panel = 'chapters' | 'styles' | 'images' | 'fonts' | 'toc' | 'find' | 'history';
type Mode = 'source' | 'visual';

const editorTheme = EditorView.theme({
  '&': { height: '100%', fontSize: '13.5px', backgroundColor: 'var(--paper)', color: 'var(--ink)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.55' },
  '.cm-gutters': { backgroundColor: 'var(--paper-2)', color: 'var(--ink-3)', border: 'none', borderRight: '1px solid var(--rule)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--paper-2) 70%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--paper-2)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor': { borderLeftColor: 'var(--ink)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: 'color-mix(in srgb, var(--accent) 30%, transparent) !important' },
  '.cm-panels': { backgroundColor: 'var(--paper-2)', color: 'var(--ink)' },
});

export default function Editor(props: { locale: Locale }) {
  const { locale } = props;
  const t = useT(locale);
  const [session, setSession] = useState<BookSession | null>(null);
  const [fileName, setFileName] = useState('');
  const [, setVersion] = useState(0);
  const [current, setCurrent] = useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>('chapters');
  const [mode, setMode] = useState<Mode>('source');
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<null | 'busy' | { report: ValidationReport; bytes: Uint8Array }>(null);
  const editorHost = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const states = useRef(new Map<string, EditorState>());
  const frame = useRef<HTMLIFrameElement>(null);
  const urls = useRef<ResourceUrls | null>(null);
  const writeTimer = useRef<number | undefined>(undefined);
  const previewTimer = useRef<number | undefined>(undefined);
  const visualTimer = useRef<number | undefined>(undefined);
  const dragFrom = useRef<number | null>(null);

  /* ——— opening ——— */
  function onFiles([f]: LoadedFile[]) {
    if (!f) return;
    setError(null);
    try {
      const s = new BookSession(f.bytes);
      urls.current?.revokeAll();
      urls.current = new ResourceUrls(s.container);
      states.current.clear();
      setSession(s);
      setFileName(f.fileName);
      const first = s.chapters().find((c) => !/cover|nav/i.test(c.path)) ?? s.chapters()[0];
      setCurrent(first?.path ?? null);
      setPreviewDoc(first?.path ?? null);
    } catch (e) {
      const err = e as Error;
      setError({ code: err.name === 'DrmProtectedError' ? 'DRM_PROTECTED' : 'UNREADABLE', message: err.message });
    }
  }

  useEffect(() => {
    if (!session) return;
    return session.onChange(() => {
      setVersion(session.version);
      urls.current?.invalidateCss();
      // External changes (undo, replace, toc) refresh the open editor.
      if (current && view.current) {
        const text = session.read(current);
        if (text !== view.current.state.doc.toString()) view.current.dispatch({ changes: { from: 0, to: view.current.state.doc.length, insert: text } });
      }
      schedulePreview(0);
    });
  }, [session, current]);

  useEffect(() => () => urls.current?.revokeAll(), []);

  const files = session ? session.files() : [];
  const chapters = session ? session.chapters() : [];
  const currentFile = files.find((f) => f.path === current);
  const isStyle = currentFile?.kind === 'style';
  const isText = !!currentFile && (currentFile.kind === 'chapter' || currentFile.kind === 'style' || currentFile.kind === 'nav');

  /* ——— CodeMirror ——— */
  function extensions(path: string): Extension[] {
    return [
      basicSetup,
      path.endsWith('.css') ? css() : html({ matchClosingTags: true, selfClosingTags: true }),
      EditorView.lineWrapping,
      editorTheme,
      EditorView.updateListener.of((u) => {
        if (!u.docChanged || !session) return;
        const text = u.state.doc.toString();
        clearTimeout(writeTimer.current);
        writeTimer.current = window.setTimeout(() => {
          session.write(path, text);
        }, 250);
        schedulePreview(350, text, path);
      }),
    ];
  }

  useEffect(() => {
    if (!session || !current || !isText || !editorHost.current) return;
    const state = states.current.get(current);
    const text = session.read(current);
    const next = state && state.doc.toString() === text ? state : EditorState.create({ doc: text, extensions: extensions(current) });
    if (!view.current) view.current = new EditorView({ state: next, parent: editorHost.current });
    else view.current.setState(next);
    return () => {
      if (view.current) states.current.set(current, view.current.state);
    };
  }, [session, current, isText, mode]);

  useEffect(
    () => () => {
      view.current?.destroy();
      view.current = null;
    },
    [],
  );

  /* ——— preview ——— */
  function schedulePreview(delay: number, text?: string, path?: string) {
    clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => renderPreview(text, path), delay);
  }

  function renderPreview(text?: string, path?: string) {
    if (!session || !frame.current || !urls.current) return;
    const doc = previewDoc && session.container.has(previewDoc) ? previewDoc : chapters[0]?.path;
    if (!doc) return;
    if (path?.endsWith('.css')) urls.current.invalidateCss();
    const source = path === doc ? text : undefined;
    const r = renderDocument(session.container, doc, urls.current, { source, extraCss: 'body{margin:1.5rem auto;max-width:44em;padding:0 1.25rem}' });
    setParseError(r.wellFormed ? null : r.parseError ?? 'XML');
    const keep = frame.current.contentDocument?.scrollingElement?.scrollTop ?? 0;
    frame.current.srcdoc = r.html;
    frame.current.onload = () => {
      const d = frame.current?.contentDocument;
      if (!d) return;
      d.scrollingElement && (d.scrollingElement.scrollTop = keep);
      d.addEventListener('click', (e) => {
        const a = (e.target as Element).closest?.('a');
        if (a && mode !== 'visual') e.preventDefault();
      });
      if (mode === 'visual' && previewDoc === current && !hasUnsafeContent(session.read(doc))) {
        d.designMode = 'on';
        d.addEventListener('input', () => {
          clearTimeout(visualTimer.current);
          visualTimer.current = window.setTimeout(() => {
            const src = bodyToSource(session.read(doc), d.body);
            if (src !== null) session.write(doc, src);
          }, 500);
        });
      }
    };
  }

  useEffect(() => schedulePreview(0), [session, previewDoc, mode]);

  function open(path: string) {
    if (view.current && current) states.current.set(current, view.current.state);
    setCurrent(path);
    const f = session?.files().find((x) => x.path === path);
    if (f?.kind === 'chapter' || f?.kind === 'nav') setPreviewDoc(path);
    setNotice(null);
  }

  /* ——— actions ——— */
  function act(fn: () => void) {
    setError(null);
    try {
      fn();
    } catch (e) {
      setError({ code: 'FAILED', message: (e as Error).message });
    }
  }

  async function exportBook() {
    if (!session) return;
    const bytes = session.toZip();
    setExporting('busy');
    try {
      const r = await runEngine<WorkerResult>({ op: 'validate', bytes }).promise;
      setExporting({ report: r.report as ValidationReport, bytes });
    } catch (e) {
      setExporting(null);
      setError({ code: (e as EngineError).code ?? 'FAILED', message: (e as Error).message });
    }
  }

  if (!session)
    return (
      <div class="studio">
        <div class="panel">
          <DropZone locale={locale} onFiles={onFiles} accept=".epub,.kepub,application/epub+zip" />
          {error && <ErrorNotice locale={locale} code={error.code} message={error.message} />}
          <div style="margin-top:1rem">
            <WhereBadge locale={locale} where="browser" />
          </div>
        </div>
      </div>
    );

  const outName = fileName.replace(/(\.kepub)?\.epub$/i, '') + '-edited.epub';
  const visualBlocked = mode === 'visual' && current && hasUnsafeContent(session.read(current));

  return (
    <div class="editor">
      <div class="editor__top">
        <div class="filecard">
          <span class="filecard__name">{session.book.metadata.title || fileName}</span>
          <span class="filecard__meta">
            EPUB {session.book.version} · {chapters.length} {t('ed.chapters').toLowerCase()}
          </span>
        </div>
        <div class="actions">
          <button class="btn btn--ghost btn--small" type="button" disabled={!session.canUndo} onClick={() => session.undo()}>
            ↶ {t('ed.undo')}
          </button>
          <button class="btn btn--ghost btn--small" type="button" disabled={!session.canRedo} onClick={() => session.redo()}>
            ↷ {t('ed.redo')}
          </button>
          <button class="btn btn--accent btn--small" type="button" onClick={() => void exportBook()}>
            {t('ed.export')}
          </button>
          <button
            class="btn btn--ghost btn--small"
            type="button"
            onClick={() => {
              if (!session.canUndo || confirm(t('ed.unsaved') + ' — ' + t('drop.another') + '?')) setSession(null);
            }}
          >
            {t('drop.another')}
          </button>
        </div>
      </div>
      {error && (
        <div style="padding:0 1rem">
          <ErrorNotice locale={locale} code={error.code} message={error.message} />
        </div>
      )}
      {exporting && (
        <div class="editor__export">
          {exporting === 'busy' ? (
            <span>{t('stage.validating')}…</span>
          ) : (
            <div class="result-head">
              <span>
                {exporting.report.valid ? <span class="tag tag--ok">{t('val.valid')}</span> : <span class="tag tag--error">{t('val.invalid', { n: exporting.report.counts.critical + exporting.report.counts.error })}</span>}{' '}
                <span class="hint">
                  {exporting.report.counts.warning} {t('val.warning').toLowerCase()} · {formatBytes(exporting.bytes.length, locale)}
                </span>
              </span>
              <div class="actions">
                <button class="btn btn--small btn--file" type="button" onClick={() => download(exporting.bytes, outName, 'application/epub+zip')}>
                  {t('result.download', { name: outName })}
                </button>
                <button class="btn btn--ghost btn--small" type="button" onClick={() => void openIn({ bytes: exporting.bytes, fileName: outName, size: exporting.bytes.length }, localePath(locale, 'epub-validator'))}>
                  {t('result.validate')}
                </button>
                <button class="btn btn--ghost btn--small" type="button" onClick={() => void openIn({ bytes: exporting.bytes, fileName: outName, size: exporting.bytes.length }, localePath(locale, 'epub-reader'))}>
                  {t('result.openReader')}
                </button>
                <button class="btn btn--link" type="button" onClick={() => setExporting(null)}>
                  ×
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <div class="editor__body">
        <aside class="editor__side">
          <nav class="editor__tabs" aria-label={t('ed.files')}>
            {(['chapters', 'styles', 'images', 'fonts', 'toc', 'find', 'history'] as Panel[]).map((p) => (
              <button key={p} type="button" aria-pressed={panel === p} onClick={() => setPanel(p)}>
                {t(p === 'find' ? 'ed.find' : (`ed.${p}` as UiKey))}
              </button>
            ))}
          </nav>
          <div class="editor__panel">
            {panel === 'chapters' && <ChaptersPanel />}
            {panel === 'styles' && <FileList kind="style" />}
            {panel === 'images' && <ImagesPanel />}
            {panel === 'fonts' && <FontsPanel />}
            {panel === 'toc' && <TocPanel key={session.version} />}
            {panel === 'find' && <FindPanel />}
            {panel === 'history' && (
              <ol class="list-plain">
                {session
                  .history()
                  .slice()
                  .reverse()
                  .map((h, i) => (
                    <li key={i} style={h.undone ? 'opacity:0.5;text-decoration:line-through' : undefined}>
                      {h.label}
                      <div class="hint">{new Date(h.at).toLocaleTimeString(locale === 'tr' ? 'tr-TR' : 'en-GB')}</div>
                    </li>
                  ))}
                {session.history().length === 0 && <li class="hint">—</li>}
              </ol>
            )}
          </div>
        </aside>
        <section class="editor__main">
          <div class="editor__bar">
            <span class="editor__path">{current ?? '—'}</span>
            {currentFile?.kind === 'chapter' && (
              <Segmented
                label={t('ed.source')}
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'source', label: t('ed.source') },
                  { value: 'visual', label: t('ed.visual') },
                ]}
              />
            )}
          </div>
          {parseError && <div class="notice notice--warn" style="margin:0">{t('ed.wellFormed', { msg: parseError })}</div>}
          {visualBlocked && <div class="notice notice--warn" style="margin:0">{locale === 'tr' ? 'Bu bölüm betik veya form içeriyor; içerik kaybını önlemek için görsel düzenleme kapalı. Kaynak modunu kullanın.' : 'This chapter contains scripts or forms; visual editing is off to avoid losing them. Use source mode.'}</div>}
          {notice && <div class="notice notice--ok" style="margin:0">{notice}</div>}
          <div class={`editor__split ${mode === 'visual' && !isStyle ? 'editor__split--visual' : ''}`}>
            <div class="editor__code" ref={editorHost} hidden={!isText || (mode === 'visual' && !isStyle)} />
            {!isText && currentFile && <BinaryView />}
            <div class="editor__preview">
              <div class="editor__previewbar">
                {t('ed.preview')}
                {previewDoc && <span class="hint"> · {previewDoc.split('/').pop()}</span>}
              </div>
              <iframe ref={frame} title={t('ed.preview')} sandbox="allow-same-origin" referrerpolicy="no-referrer" />
            </div>
          </div>
        </section>
      </div>
    </div>
  );

  /* ——— panels ——— */

  function ChaptersPanel() {
    const [title, setTitle] = useState('');
    return (
      <div>
        <ol class="editor__chapters">
          {chapters.map((c, i) => (
            <li
              key={c.path}
              draggable
              aria-current={c.path === current ? 'true' : undefined}
              onDragStart={(e) => {
                dragFrom.current = i;
                e.dataTransfer?.setData('text/plain', String(i));
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragFrom.current !== null) act(() => session!.moveChapter(dragFrom.current!, i));
                dragFrom.current = null;
              }}
            >
              <span class="editor__grip" aria-hidden="true">⋮⋮</span>
              <button type="button" class="editor__open" onClick={() => open(c.path)}>
                <span>{c.title}</span>
                <small>{c.path.split('/').pop()}</small>
              </button>
              <span class="editor__rowtools">
                <button type="button" title={t('ed.moveUp')} aria-label={t('ed.moveUp')} disabled={i === 0} onClick={() => act(() => session!.moveChapter(i, i - 1))}>
                  ↑
                </button>
                <button type="button" title={t('ed.moveDown')} aria-label={t('ed.moveDown')} disabled={i === chapters.length - 1} onClick={() => act(() => session!.moveChapter(i, i + 1))}>
                  ↓
                </button>
                <button
                  type="button"
                  title={t('ed.deleteChapter')}
                  aria-label={t('ed.deleteChapter')}
                  onClick={() => {
                    if (confirm(t('ed.confirmDelete', { name: c.title }))) act(() => session!.deleteFile(c.path));
                  }}
                >
                  ×
                </button>
              </span>
            </li>
          ))}
        </ol>
        <form
          style="display:flex;gap:0.4rem;margin-top:0.75rem"
          onSubmit={(e) => {
            e.preventDefault();
            const name = title.trim() || t('ed.newChapterTitle');
            const idx = Math.max(0, chapters.findIndex((c) => c.path === current));
            act(() => {
              const p = session!.addChapter(name, idx);
              open(p);
            });
            setTitle('');
          }}
        >
          <input type="text" placeholder={t('ed.chapterTitle')} value={title} onInput={(e) => setTitle((e.target as HTMLInputElement).value)} />
          <button class="btn btn--small" type="submit">
            {t('ed.addChapter')}
          </button>
        </form>
      </div>
    );
  }

  function FileList(p: { kind: 'style' }) {
    const list = files.filter((f) => f.kind === p.kind);
    return (
      <div>
        <ul class="list-plain">
          {list.map((f) => (
            <li key={f.path} style="display:flex;justify-content:space-between;gap:0.5rem">
              <button type="button" class="btn--link editor__linkbtn" aria-current={f.path === current ? 'true' : undefined} onClick={() => open(f.path)}>
                {f.path.split('/').pop()}
              </button>
              <span class="hint">{formatBytes(f.size, locale)}</span>
            </li>
          ))}
        </ul>
        <AddFile accept=".css,text/css" />
      </div>
    );
  }

  function AddFile(p: { accept: string }) {
    return (
      <label class="btn btn--ghost btn--small" style="position:relative;overflow:hidden;margin-top:0.75rem">
        {t('ed.addFile')}
        <input
          type="file"
          multiple
          accept={p.accept}
          style="position:absolute;inset:0;opacity:0;cursor:pointer"
          onChange={async (e) => {
            const input = e.target as HTMLInputElement;
            for (const f of Array.from(input.files ?? [])) {
              const data = new Uint8Array(await f.arrayBuffer());
              act(() => void session!.addResource(f.name, data));
            }
            input.value = '';
          }}
        />
      </label>
    );
  }

  function ImagesPanel() {
    const list = files.filter((f) => f.kind === 'image');
    const cover = session!.coverPath();
    const insert = (path: string) => {
      if (!view.current || !current || currentFile?.kind !== 'chapter') return;
      const rel = relativeHref(current, path);
      const sel = view.current.state.selection.main;
      view.current.dispatch({ changes: { from: sel.from, to: sel.to, insert: `<img src="${rel}" alt=""/>` } });
      setMode('source');
    };
    return (
      <div>
        <ul class="editor__images">
          {list.map((f) => (
            <li key={f.path}>
              <img src={urls.current!.url(f.path) ?? ''} alt="" loading="lazy" />
              <div>
                <strong title={f.path}>{f.path.split('/').pop()}</strong>
                <span class="hint">
                  {formatBytes(f.size, locale)}
                  {f.path === cover && ` · ${t('meta.cover')}`}
                </span>
                <span class="editor__rowtools" style="opacity:1">
                  {currentFile?.kind === 'chapter' && (
                    <button type="button" title="Insert" onClick={() => insert(f.path)}>
                      +
                    </button>
                  )}
                  {f.path !== cover && (
                    <button type="button" onClick={() => act(() => session!.setCover(f.path))}>
                      {t('ed.setCover')}
                    </button>
                  )}
                  <label style="position:relative;overflow:hidden;cursor:pointer">
                    {t('ed.replace')}
                    <input
                      type="file"
                      accept="image/*"
                      style="position:absolute;inset:0;opacity:0"
                      onChange={async (e) => {
                        const file = (e.target as HTMLInputElement).files?.[0];
                        if (!file) return;
                        const data = new Uint8Array(await file.arrayBuffer());
                        act(() => {
                          session!.replaceResource(f.path, data);
                          urls.current!.invalidate(f.path);
                        });
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirm(t('ed.confirmDelete', { name: f.path.split('/').pop()! }))) act(() => session!.deleteFile(f.path));
                    }}
                  >
                    {t('ed.delete')}
                  </button>
                </span>
              </div>
            </li>
          ))}
        </ul>
        <AddFile accept="image/jpeg,image/png,image/gif,image/webp,image/svg+xml" />
      </div>
    );
  }

  function FontsPanel() {
    const list = files.filter((f) => f.kind === 'font');
    const obf = new Set(session!.book.drm.obfuscatedFonts);
    return (
      <div>
        {list.length === 0 && <p class="hint">—</p>}
        <ul class="list-plain">
          {list.map((f) => (
            <li key={f.path} style="display:flex;justify-content:space-between;gap:0.5rem">
              <span style="word-break:break-all">
                {f.path.split('/').pop()}
                <span class="hint" style="display:block">
                  {f.mediaType} · {formatBytes(f.size, locale)}
                  {obf.has(f.path) && (locale === 'tr' ? ' · gizlenmiş (obfuscated)' : ' · obfuscated')}
                </span>
              </span>
              <button
                type="button"
                class="btn btn--link"
                onClick={() => {
                  if (confirm(t('ed.confirmDelete', { name: f.path.split('/').pop()! }))) act(() => session!.deleteFile(f.path));
                }}
              >
                {t('ed.delete')}
              </button>
            </li>
          ))}
        </ul>
        <AddFile accept=".ttf,.otf,.woff,.woff2" />
      </div>
    );
  }

  function TocPanel() {
    const [rows, setRows] = useState<FlatTocEntry[]>(() => session!.flatToc());
    const set = (i: number, patch: Partial<FlatTocEntry>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    return (
      <div>
        <ol class="editor__toc">
          {rows.map((r, i) => (
            <li key={i} style={{ paddingLeft: `${r.depth * 0.9}rem` }}>
              <input type="text" value={r.label} aria-label={t('ed.chapterTitle')} onInput={(e) => set(i, { label: (e.target as HTMLInputElement).value })} />
              <select value={r.href.split('#')[0]} aria-label="href" onChange={(e) => set(i, { href: (e.target as HTMLSelectElement).value })}>
                {!chapters.some((c) => c.path === r.href.split('#')[0]) && <option value={r.href}>{r.href}</option>}
                {chapters.map((c) => (
                  <option key={c.path} value={c.path}>
                    {c.path.split('/').pop()}
                  </option>
                ))}
              </select>
              <span class="editor__rowtools" style="opacity:1">
                <button type="button" aria-label="outdent" disabled={r.depth === 0} onClick={() => set(i, { depth: r.depth - 1 })}>
                  ←
                </button>
                <button type="button" aria-label="indent" disabled={i === 0 || r.depth > rows[i - 1].depth} onClick={() => set(i, { depth: r.depth + 1 })}>
                  →
                </button>
                <button type="button" aria-label={t('meta.remove')} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                  ×
                </button>
              </span>
            </li>
          ))}
        </ol>
        <div class="actions" style="margin-top:0.75rem">
          <button class="btn btn--ghost btn--small" type="button" onClick={() => setRows([...rows, { label: t('ed.newChapterTitle'), href: chapters[0]?.path ?? '', depth: 0 }])}>
            {t('meta.add')}
          </button>
          <button class="btn btn--ghost btn--small" type="button" onClick={() => setRows(session!.headingToc())}>
            {t('ed.rebuildToc')}
          </button>
          <button class="btn btn--small" type="button" onClick={() => act(() => session!.saveToc(rows))}>
            {t('ed.saveToc')}
          </button>
        </div>
      </div>
    );
  }

  function FindPanel() {
    const [find, setFind] = useState('');
    const [rep, setRep] = useState('');
    const [regex, setRegex] = useState(false);
    const [matchCase, setMatchCase] = useState(false);
    const count = useMemo(() => {
      try {
        return find ? session!.countMatches(find, { regex, matchCase }) : null;
      } catch {
        return -1;
      }
    }, [find, regex, matchCase, session!.version]);
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          act(() => {
            const r = session!.replaceAll(find, rep, { regex, matchCase });
            setNotice(t('ed.replaced', { n: r.count, files: r.files }));
          });
        }}
      >
        <label class="field">
          <span>{t('ed.find')}</span>
          <input type="text" value={find} aria-invalid={count === -1 ? 'true' : undefined} onInput={(e) => setFind((e.target as HTMLInputElement).value)} />
          {count !== null && <span class="hint">{count === -1 ? 'RegExp ✗' : t('read.results', { n: count })}</span>}
        </label>
        <label class="field">
          <span>{t('ed.replaceWith')}</span>
          <input type="text" value={rep} onInput={(e) => setRep((e.target as HTMLInputElement).value)} />
        </label>
        <label class="check">
          <input type="checkbox" checked={regex} onChange={(e) => setRegex((e.target as HTMLInputElement).checked)} />
          <span>{t('ed.regex')}</span>
        </label>
        <label class="check">
          <input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase((e.target as HTMLInputElement).checked)} />
          <span>{t('ed.matchCase')}</span>
        </label>
        <button class="btn btn--small" type="submit" disabled={!find || count === -1 || count === 0} style="margin-top:0.5rem">
          {t('ed.replaceAll')}
        </button>
        <p class="hint" style="margin-top:0.6rem">
          {locale === 'tr' ? 'Yalnızca metin değiştirilir; etiketler ve öznitelikler korunur. Geri alınabilir.' : 'Only text is changed; tags and attributes are kept. Can be undone.'}
        </p>
      </form>
    );
  }

  function BinaryView() {
    const f = currentFile!;
    return (
      <div class="editor__binary">
        {f.kind === 'image' ? <img src={urls.current!.url(f.path) ?? ''} alt="" /> : <p class="hint">{f.mediaType}</p>}
        <p class="hint">
          {f.path} · {formatBytes(f.size, locale)}
        </p>
      </div>
    );
  }
}

function relativeHref(from: string, to: string): string {
  const a = from.split('/').slice(0, -1);
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return '../'.repeat(a.length - i) + b.slice(i).map(encodeURIComponent).join('/');
}
