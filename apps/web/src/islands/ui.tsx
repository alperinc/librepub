/** Small shared interface pieces used by the islands. */
import { useLayoutEffect, useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { formatBytes, useT, type Locale, type UiKey } from '../i18n/ui';
import { readFile, takeHandOff, wantsHandOff, type LoadedFile } from '../lib/files';
import type { Where } from '../engine/where';

/** Top layer avoids clipping by the landing page and traps focus during work. */
export function Loading(props: { label: string; name?: string; children?: ComponentChildren; cancel?: () => void; locale: Locale }) {
  const ref = useRef<HTMLDialogElement>(null);
  const t = useT(props.locale);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog class="lp-loading" ref={ref} aria-label={props.label}
      onCancel={e => { e.preventDefault(); props.cancel?.(); }}>
      <strong role="status">{props.label}</strong>
      {props.name && <div class="hint" dir="auto">{props.name}</div>}
      {props.children || <div class="lp-track" role="progressbar" aria-label={props.label} />}
      {props.cancel && <button type="button" class="btn btn--ghost btn--small" onClick={props.cancel}>{t('run.cancel')}</button>}
    </dialog>
  );
}

export function DropZone(props: {
  landing?: boolean;
  locale: Locale;
  onFiles: (files: LoadedFile[]) => void | Promise<void>;
  multiple?: boolean;
  accept?: string;
  title?: string;
  compact?: boolean;
}) {
  const t = useT(props.locale);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => { setReady(true); }, []);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState('');
  const tr = props.locale === 'tr';
  const input = useRef<HTMLInputElement>(null);

  // A file handed over from another tool opens straight away.
  useEffect(() => {
    if (!wantsHandOff()) {
      if (input.current?.files?.length) void take(input.current.files);
      return;
    }
    setBusy('');
    void takeHandOff().then(async f => {
      history.replaceState(null, '', location.pathname);
      if (!f) setFailure(tr ? 'Dosya aktarılamadı. Buradan tekrar seçin.' : 'Could not transfer the file. Select it again here.');
      else await props.onFiles([f]);
    }).catch(() => setFailure(tr ? 'Kitap açılamadı.' : 'Unable to open book.')).finally(() => setBusy(null));
  }, []);

  async function take(list: FileList | null) {
    if (!list?.length || busy !== null) return;
    setFailure('');
    setBusy(list.length > 1 && props.multiple ? String(list.length) : list[0].name);
    try {
      const files = await Promise.all(Array.from(list).slice(0, props.multiple ? 500 : 1).map(readFile));
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      await props.onFiles(files);
    } catch {
      setFailure(tr ? 'Dosya okunamadı. Dosyayı cihazınıza kaydedip tekrar seçin.' : 'Could not read the file. Save it locally and try again.');
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  }

  return (<>
    {!ready && <div class="lp-start" role="status">
      {tr ? 'Dosya seçici hazırlanıyor… ' : 'Preparing file picker… '}
      <span>{tr ? 'Başlamadıysa ' : 'Still waiting? '}
        <a href="?retry=1">{tr ? 'Yeniden dene' : 'Try again'}</a>
      </span>
    </div>}
    {busy !== null && <Loading locale={props.locale} label={t('drop.reading')} name={busy} />}
    {failure && <p class="notice notice--danger" role="alert">{failure}</p>}
    <div
      class={props.landing ? "drop book-drop" : "drop"}
      data-over={over}
      hidden={!ready}
      style={props.compact ? 'min-height:160px' : undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void take(e.dataTransfer?.files ?? null);
      }}
    >
      {!props.landing && <>
        <span class="drop__corner" data-c="tl" aria-hidden="true" />
        <span class="drop__corner" data-c="tr" aria-hidden="true" />
        <span class="drop__corner" data-c="bl" aria-hidden="true" />
        <span class="drop__corner" data-c="br" aria-hidden="true" />
      </>}
      {props.landing ? <>
        <div class="book-row">
          <span class="book-files" aria-hidden="true">
            <i>PDF</i><i>TXT</i><i>EPUB</i>
          </span>
          <div class="book-instruction">
            <strong role="status">
              {busy ? t('drop.reading') : props.locale === 'tr'
                ? (over ? 'Buraya bırak' : 'Kitabını sürükleyip bırak')
                : (over ? 'Drop here' : 'Drag and drop your book')}
            </strong>
            {props.locale === 'tr' ? 'veya ' : 'or '}
            <span class="book-pick">{props.locale === 'tr' ? 'dosya seç' : 'choose a file'}</span>
          </div>
        </div>
        <span class="book-formats">EPUB · PDF · KEPUB · AZW3 · MOBI · DOCX · HTML · MD · TXT</span>
      </> : (
      <div>
        <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
          <path d="M8 10v28c5.5-1.6 10.8-1 16 2V12c-5.2-3-10.5-3.6-16-2Z" />
          <path d="M40 10v28c-5.5-1.6-10.8-1-16 2V12c5.2-3 10.5-3.6 16-2Z" />
          <path d="M24 30V20m0 0-4 4m4-4 4 4" />
        </svg>
        <p class="drop__title">{busy ? t('drop.reading') : (props.title ?? t('drop.title'))}</p>
        <p class="drop__hint">{props.multiple ? t('drop.hintMany') : t('drop.hint')}</p>
        <span class="btn btn--ghost" aria-hidden="true">{props.multiple ? t('drop.chooseMany') : t('drop.choose')}</span>
      </div>
      )}
      <input
        ref={input}
        disabled={!ready}
        type="file"
        multiple={props.multiple}
        accept={props.accept}
        aria-label={props.multiple ? t('drop.chooseMany') : t('drop.choose')}
        onChange={(e) => void take((e.target as HTMLInputElement).files)}
      />
    </div>
  </>);
}

export function FileCard(props: { locale: Locale; file: LoadedFile; label?: string; onReset?: () => void; children?: ComponentChildren }) {
  const t = useT(props.locale);
  return (
    <div class="result-head">
      <div class="filecard">
        <span class="filecard__name">{props.file.fileName}</span>
        <span class="filecard__meta">
          {props.label ? `${props.label} · ` : ''}
          {formatBytes(props.file.size, props.locale)}
        </span>
        {props.children}
      </div>
      {props.onReset && (
        <button class="btn btn--ghost btn--small" type="button" onClick={props.onReset}>
          {t('drop.another')}
        </button>
      )}
    </div>
  );
}

const ICON_DEVICE = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
    <rect x="3" y="4" width="18" height="12" rx="1.5" />
    <path d="M8 20h8M12 16v4" />
  </svg>
);
const ICON_SERVER = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
    <rect x="4" y="4" width="16" height="6" rx="1" />
    <rect x="4" y="14" width="16" height="6" rx="1" />
    <path d="M8 7h.01M8 17h.01" />
  </svg>
);

/** States plainly where the file is processed. */
export function WhereBadge(props: { locale: Locale; where: Where; ttlMs?: number }) {
  const t = useT(props.locale);
  const minutes = Math.round((props.ttlMs ?? 30 * 60_000) / 60_000);
  const ttl = props.locale === 'tr' ? `${minutes} dakika` : `${minutes} minutes`;
  return (
    <div class="where" data-where={props.where} role="note">
      {props.where === 'browser' ? ICON_DEVICE : ICON_SERVER}
      <div>
        <strong>{props.where === 'browser' ? t('where.browser') : t('where.server')}</strong>
        <span>{props.where === 'browser' ? t('where.browserNote') : t('where.serverNote', { ttl })}</span>
      </div>
    </div>
  );
}

export interface StageState {
  key: string;
  label: string;
  state: 'pending' | 'active' | 'done';
}

export function Progress(props: { locale: Locale; stages: StageState[]; done?: number; total?: number; note?: string; onCancel?: () => void; started: number }) {
  const t = useT(props.locale);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);
  const pct = props.total ? Math.min(100, Math.round(((props.done ?? 0) / props.total) * 100)) : null;
  return (
    <div class="progress" aria-live="polite">
      <div class="result-head">
        <strong>{props.note ?? t('run.running')}</strong>
        <span class="hint">
          {pct !== null ? `${pct}% · ` : ''}
          {t('run.elapsed', { s: Math.round((now - props.started) / 1000) })}
        </span>
      </div>
      <div class="progress__bar" data-indeterminate={pct === null} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
        <i style={{ width: `${pct ?? 0}%` }} />
      </div>
      <ol class="stages">
        {props.stages.map((s) => (
          <li key={s.key} data-state={s.state}>
            {s.label}
          </li>
        ))}
      </ol>
      {props.onCancel && (
        <div>
          <button class="btn btn--ghost btn--small" type="button" onClick={props.onCancel}>
            {t('run.cancel')}
          </button>
        </div>
      )}
    </div>
  );
}

/** Message for an engine or server error code. */
export function errorMessage(locale: Locale, code: string, message: string): string {
  const t = useT(locale);
  const key = `err.${code}` as UiKey;
  const known = t(key);
  return known !== key ? known : t('err.generic', { msg: message });
}

export function ErrorNotice(props: { locale: Locale; code: string; message: string }) {
  return (
    <div class="notice notice--danger" role="alert">
      {errorMessage(props.locale, props.code, props.message)}
      {props.code !== 'FAILED' && props.message && errorMessage(props.locale, props.code, props.message) !== props.message && (
        <div class="hint" style="margin-top:0.35rem">
          {props.message}
        </div>
      )}
    </div>
  );
}

export function SeverityTag(props: { locale: Locale; severity: 'critical' | 'error' | 'warning' | 'info' }) {
  const t = useT(props.locale);
  return <span class={`tag tag--${props.severity}`}>{t(`val.${props.severity}` as UiKey)}</span>;
}

export function Segmented<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div class="segmented" role="group" aria-label={props.label}>
      {props.options.map((o) => (
        <button key={o.value} type="button" aria-pressed={props.value === o.value} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const LANGUAGES: { code: string; en: string; tr: string }[] = [
  { code: 'tr', en: 'Turkish', tr: 'Türkçe' },
  { code: 'en', en: 'English', tr: 'İngilizce' },
  { code: 'de', en: 'German', tr: 'Almanca' },
  { code: 'fr', en: 'French', tr: 'Fransızca' },
  { code: 'es', en: 'Spanish', tr: 'İspanyolca' },
  { code: 'it', en: 'Italian', tr: 'İtalyanca' },
  { code: 'pt', en: 'Portuguese', tr: 'Portekizce' },
  { code: 'nl', en: 'Dutch', tr: 'Felemenkçe' },
  { code: 'az', en: 'Azerbaijani', tr: 'Azerbaycanca' },
];

export function LanguageSelect(props: { locale: Locale; value: string; onChange: (v: string) => void; ocr?: boolean; allowAuto?: boolean }) {
  const t = useT(props.locale);
  return (
    <label class="field">
      <span>{t('opt.language')}</span>
      <select value={props.value} onChange={(e) => props.onChange((e.target as HTMLSelectElement).value)}>
        {props.allowAuto !== false && <option value="">{props.ocr ? 'Türkçe + English' : t('opt.languageAuto')}</option>}
        {LANGUAGES.filter(l => !props.ocr || ['tr','en'].includes(l.code)).map((l) => (
          <option key={l.code} value={l.code}>
            {l[props.locale]}
          </option>
        ))}
      </select>
    </label>
  );
}
