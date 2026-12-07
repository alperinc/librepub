/**
 * Metadata editor: reads the book's metadata in the worker, lets the user
 * edit every field, and writes a new EPUB with only the changed fields.
 * The optional ISBN look-up sends only the ISBN to Open Library.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import { authorsOf, translatorsOf, isValidIsbn, normalizeIsbn, type MetadataEdit } from '@librepub/core';
import { useT, type Locale, type UiKey } from '../i18n/ui';
import { runEngine, type EngineError } from '../engine/client';
import type { MetadataRead, WorkerResult } from '../engine/protocol';
import { download, openIn, type LoadedFile } from '../lib/files';
import { localePath } from '../i18n/ui';
import { DropZone, ErrorNotice, FileCard, WhereBadge } from './ui';

interface Form {
  title: string;
  subtitle: string;
  authors: string;
  translators: string;
  publisher: string;
  date: string;
  language: string;
  isbn: string;
  description: string;
  series: string;
  seriesIndex: string;
  subjects: string;
  rights: string;
}

const EMPTY: Form = { title: '', subtitle: '', authors: '', translators: '', publisher: '', date: '', language: '', isbn: '', description: '', series: '', seriesIndex: '', subjects: '', rights: '' };

function toForm(r: MetadataRead): Form {
  const m = r.metadata;
  return {
    title: m.title ?? '',
    subtitle: m.subtitle ?? '',
    authors: authorsOf(m).map((c) => c.name).join('\n'),
    translators: translatorsOf(m).map((c) => c.name).join('\n'),
    publisher: m.publisher ?? '',
    date: m.date ?? '',
    language: m.languages[0] ?? '',
    isbn: r.isbn ? normalizeIsbn(r.isbn) : '',
    description: m.description ?? '',
    series: m.series ?? '',
    seriesIndex: m.seriesIndex ?? '',
    subjects: m.subjects.join('\n'),
    rights: m.rights ?? '',
  };
}

const lines = (s: string) =>
  s
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);

/** Only the fields that differ from the original become part of the edit. */
export function diffForm(orig: Form, f: Form): MetadataEdit {
  const e: MetadataEdit = {};
  const opt = (v: string) => (v.trim() ? v.trim() : null);
  if (f.title !== orig.title && f.title.trim()) e.title = f.title.trim();
  if (f.subtitle !== orig.subtitle) e.subtitle = opt(f.subtitle);
  if (f.authors !== orig.authors) e.authors = lines(f.authors).map((name) => ({ name }));
  if (f.translators !== orig.translators) e.translators = lines(f.translators).map((name) => ({ name }));
  if (f.publisher !== orig.publisher) e.publisher = opt(f.publisher);
  if (f.date !== orig.date) e.date = opt(f.date);
  if (f.language !== orig.language && f.language.trim()) e.language = f.language.trim();
  if (f.isbn !== orig.isbn) e.isbn = opt(f.isbn);
  if (f.description !== orig.description) e.description = opt(f.description);
  if (f.series !== orig.series) e.series = opt(f.series);
  if (f.seriesIndex !== orig.seriesIndex) e.seriesIndex = opt(f.seriesIndex);
  if (f.subjects !== orig.subjects) e.subjects = lines(f.subjects);
  if (f.rights !== orig.rights) e.rights = opt(f.rights);
  return e;
}

interface Lookup {
  title?: string;
  subtitle?: string;
  authors?: string[];
  publisher?: string;
  date?: string;
  subjects?: string[];
}

export default function MetadataEditor(props: { locale: Locale }) {
  const { locale } = props;
  const t = useT(locale);
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [read, setRead] = useState<MetadataRead | null>(null);
  const [orig, setOrig] = useState<Form>(EMPTY);
  const [form, setForm] = useState<Form>(EMPTY);
  const [cover, setCover] = useState<{ bytes: Uint8Array; mediaType: string } | null | undefined>(undefined);
  const [err, setErr] = useState<{ code: string; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ changes: string[]; warnings: string[]; output: WorkerResult['output'] } | null>(null);
  const [lookup, setLookup] = useState<Lookup | null | 'none' | 'busy'>(null);

  const coverUrl = useMemo(() => {
    const c = cover === undefined ? read?.cover : cover;
    return c ? URL.createObjectURL(new Blob([c.bytes as BlobPart], { type: c.mediaType })) : null;
  }, [cover, read]);
  useEffect(() => () => void (coverUrl && URL.revokeObjectURL(coverUrl)), [coverUrl]);

  async function onFiles([f]: LoadedFile[]) {
    if (!f) return;
    setErr(null);
    setSaved(null);
    setCover(undefined);
    try {
      const r = await runEngine<MetadataRead>({ op: 'metadataRead', bytes: f.bytes }).promise;
      setFile(f);
      setRead(r);
      const fm = toForm(r);
      setOrig(fm);
      setForm(fm);
    } catch (e) {
      setErr({ code: (e as EngineError).code ?? 'FAILED', message: (e as Error).message });
    }
  }

  const isbnInvalid = !!form.isbn.trim() && !isValidIsbn(form.isbn);
  const edit = useMemo(() => {
    const e = diffForm(orig, form);
    if (cover !== undefined) e.cover = cover ? { data: cover.bytes, mediaType: cover.mediaType } : null;
    return e;
  }, [orig, form, cover]);
  const changed = Object.keys(edit).length > 0;

  async function saveBook() {
    if (!file) return;
    setSaving(true);
    setErr(null);
    try {
      const r = await runEngine<WorkerResult>({ op: 'metadataWrite', bytes: file.bytes, fileName: file.fileName, edit }).promise;
      setSaved({ ...(r.report as { changes: string[]; warnings: string[] }), output: r.output });
    } catch (e) {
      setErr({ code: (e as EngineError).code ?? 'FAILED', message: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function lookUp() {
    const isbn = normalizeIsbn(form.isbn);
    if (!isValidIsbn(isbn)) return;
    setLookup('busy');
    try {
      const r = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(isbn)}&format=json&jscmd=data`, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      const j = (await r.json()) as Record<string, { title?: string; subtitle?: string; authors?: { name: string }[]; publishers?: { name: string }[]; publish_date?: string; subjects?: { name: string }[] }>;
      const d = j[`ISBN:${isbn}`];
      if (!d) return setLookup('none');
      setLookup({
        title: d.title,
        subtitle: d.subtitle,
        authors: d.authors?.map((a) => a.name),
        publisher: d.publishers?.[0]?.name,
        date: d.publish_date,
        subjects: d.subjects?.slice(0, 8).map((s) => s.name),
      });
    } catch {
      setLookup('none');
    }
  }

  function applyLookup(l: Lookup) {
    setForm((f) => ({
      ...f,
      title: l.title ?? f.title,
      subtitle: l.subtitle ?? f.subtitle,
      authors: l.authors?.length ? l.authors.join('\n') : f.authors,
      publisher: l.publisher ?? f.publisher,
      date: l.date && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(l.date) ? l.date : f.date,
      subjects: l.subjects?.length ? l.subjects.join('\n') : f.subjects,
    }));
    setLookup(null);
  }

  async function pickCover(input: HTMLInputElement) {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const jpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (!png && !jpg) {
      setErr({ code: 'WRONG_FORMAT', message: 'JPEG / PNG' });
      return;
    }
    setCover({ bytes, mediaType: png ? 'image/png' : 'image/jpeg' });
  }

  if (!file || !read)
    return (
      <div class="studio">
        <div class="panel">
          <DropZone locale={locale} onFiles={onFiles} accept=".epub,.kepub,application/epub+zip" />
          {err && <ErrorNotice locale={locale} code={err.code} message={err.message} />}
          <div style="margin-top:1rem">
            <WhereBadge locale={locale} where="browser" />
          </div>
        </div>
      </div>
    );

  const field = (k: keyof Form, label: UiKey, opts: { multi?: boolean; hint?: string; rows?: number } = {}) => (
    <label class="field" key={k}>
      <span>{t(label)}</span>
      {opts.multi ? (
        <textarea rows={opts.rows ?? 3} value={form[k]} onInput={(e) => setForm({ ...form, [k]: (e.target as HTMLTextAreaElement).value })} />
      ) : (
        <input
          type="text"
          value={form[k]}
          aria-invalid={k === 'isbn' && isbnInvalid ? 'true' : undefined}
          onInput={(e) => setForm({ ...form, [k]: (e.target as HTMLInputElement).value })}
        />
      )}
      {opts.hint && <span class="hint">{opts.hint}</span>}
      {k === 'isbn' && isbnInvalid && <span class="hint" style="color:var(--danger)">{t('meta.invalidIsbn')}</span>}
    </label>
  );

  return (
    <div class="studio">
      <div class="panel">
        <FileCard
          locale={locale}
          file={file}
          label={`EPUB ${read.version}`}
          onReset={() => {
            setFile(null);
            setRead(null);
          }}
        />
      </div>
      <div class="panel meta-grid">
        <div>
          <span class="label">{t('meta.cover')}</span>
          <div style="margin:0.4rem 0 0.75rem">{coverUrl ? <img class="cover-preview" src={coverUrl} alt="" /> : <div class="empty-cover">—</div>}</div>
          <label class="btn btn--ghost btn--small" style="position:relative;overflow:hidden">
            {t('meta.coverReplace')}
            <input type="file" accept="image/jpeg,image/png" style="position:absolute;inset:0;opacity:0;cursor:pointer" onChange={(e) => void pickCover(e.target as HTMLInputElement)} />
          </label>
          {(cover ?? read.cover) && (
            <button class="btn btn--link" type="button" style="display:block;margin-top:0.5rem;font-size:0.85rem" onClick={() => setCover(null)}>
              {t('meta.coverRemove')}
            </button>
          )}
        </div>
        <div class="options" style="grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr))">
          {field('title', 'meta.title')}
          {field('subtitle', 'meta.subtitle')}
          {field('authors', 'meta.authors', { multi: true, hint: t('meta.onePerLine'), rows: 2 })}
          {field('translators', 'meta.translators', { multi: true, hint: t('meta.onePerLine'), rows: 2 })}
          {field('publisher', 'meta.publisher')}
          {field('date', 'meta.date', { hint: 'YYYY-MM-DD' })}
          {field('language', 'meta.language', { hint: 'tr, en, de-AT …' })}
          <div>
            {field('isbn', 'meta.isbn')}
            <button class="btn btn--ghost btn--small" type="button" disabled={!form.isbn.trim() || isbnInvalid || lookup === 'busy'} onClick={() => void lookUp()}>
              {t('meta.lookup')}
            </button>
            <p class="hint" style="margin-top:0.35rem">{t('meta.lookupNote')}</p>
          </div>
          {field('series', 'meta.series')}
          {field('seriesIndex', 'meta.seriesIndex')}
          <div style="grid-column:1/-1">{field('description', 'meta.description', { multi: true, rows: 4 })}</div>
          {field('subjects', 'meta.subjects', { multi: true, hint: t('meta.onePerLine') })}
          {field('rights', 'meta.rights', { multi: true, rows: 2 })}
        </div>
      </div>
      {lookup && lookup !== 'busy' && (
        <div class="panel">
          {lookup === 'none' ? (
            <p class="hint">{t('meta.lookupNone')}</p>
          ) : (
            <div>
              <table class="table">
                <tbody>
                  {lookup.title && (<tr><th>{t('meta.title')}</th><td>{lookup.title}</td></tr>)}
                  {lookup.subtitle && (<tr><th>{t('meta.subtitle')}</th><td>{lookup.subtitle}</td></tr>)}
                  {lookup.authors?.length ? (<tr><th>{t('meta.authors')}</th><td>{lookup.authors.join(', ')}</td></tr>) : null}
                  {lookup.publisher && (<tr><th>{t('meta.publisher')}</th><td>{lookup.publisher}</td></tr>)}
                  {lookup.date && (<tr><th>{t('meta.date')}</th><td>{lookup.date}</td></tr>)}
                  {lookup.subjects?.length ? (<tr><th>{t('meta.subjects')}</th><td>{lookup.subjects.join(', ')}</td></tr>) : null}
                </tbody>
              </table>
              <div class="actions" style="margin-top:0.75rem">
                <button class="btn btn--small" type="button" onClick={() => applyLookup(lookup)}>
                  {t('meta.lookupApply')}
                </button>
                <button class="btn btn--ghost btn--small" type="button" onClick={() => setLookup(null)}>
                  {t('common.close')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <div class="panel">
        {err && <ErrorNotice locale={locale} code={err.code} message={err.message} />}
        <div class="actions">
          <button class="btn btn--accent" type="button" disabled={!changed || saving || isbnInvalid} onClick={() => void saveBook()}>
            {t('meta.save')}
          </button>
          {!changed && <span class="hint">—</span>}
        </div>
        {saved && saved.output && (
          <div style="margin-top:1.25rem">
            <div class="notice notice--ok">
              <strong>{t('meta.changes')}:</strong>
              <ul style="margin:0.4rem 0 0">
                {saved.changes.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
              {saved.warnings.length > 0 && (
                <ul class="hint" style="margin:0.4rem 0 0">
                  {saved.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
            <div class="actions">
              <button class="btn btn--file" type="button" onClick={() => download(saved.output!.bytes, saved.output!.fileName, saved.output!.mediaType)}>
                {t('result.download', { name: saved.output.fileName })}
              </button>
              <button class="btn btn--ghost" type="button" onClick={() => void openIn({ bytes: saved.output!.bytes, fileName: saved.output!.fileName, size: saved.output!.bytes.length }, localePath(locale, 'epub-validator'))}>
                {t('result.validate')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
