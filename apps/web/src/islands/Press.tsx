/**
 * Home hero: pick a source and a target format, see the pair large, and open
 * the tool that really performs that conversion. Pairs with a dedicated page
 * go there; every other pair opens the general converter with ?to= preset.
 */
import { useState, useLayoutEffect } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { localePath, useT, type Locale } from '../i18n/ui';

/** The nine formats LibrePub writes; all of them can also be read. */
export const PRESS_FORMATS = ['epub', 'pdf', 'kepub', 'azw3', 'mobi', 'docx', 'html', 'markdown', 'txt'] as const;
export type PressFormat = (typeof PRESS_FORMATS)[number];

const SHORT: Record<PressFormat, string> = {
  epub: 'EPUB',
  pdf: 'PDF',
  kepub: 'KEPUB',
  azw3: 'AZW3',
  mobi: 'MOBI',
  docx: 'DOCX',
  html: 'HTML',
  markdown: 'MD',
  txt: 'TXT',
};

/** Width of each SHORT label in em, Archivo 900 with -0.05em tracking (measured from the font). */
const WIDTH_EM: Record<PressFormat, number> = {
  epub: 2.855,
  pdf: 2.017,
  kepub: 3.638,
  azw3: 2.967,
  mobi: 2.752,
  docx: 2.952,
  html: 2.994,
  markdown: 1.65,
  txt: 2.032,
};

const LONG: Record<PressFormat, string> = {
  epub: 'EPUB 3',
  pdf: 'PDF',
  kepub: 'Kobo KEPUB',
  azw3: 'Kindle AZW3',
  mobi: 'MOBI',
  docx: 'Word DOCX',
  html: 'HTML',
  markdown: 'Markdown',
  txt: 'Plain text',
};

/** The page that performs a conversion: a dedicated tool when one exists. */
export function toolFor(from: PressFormat, to: PressFormat): string {
  if (from === 'pdf' && to === 'epub') return 'pdf-to-epub';
  if (from === 'epub' && to === 'kepub') return 'epub-to-kepub';
  if (from === 'epub' && to === 'azw3') return 'epub-to-azw3';
  if (from === 'epub' && to === 'pdf') return 'epub-to-pdf';
  return `convert?to=${to}`;
}

function Arrow() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="square" aria-hidden="true">
      <path d="M3 12h17M13 5l7 7-7 7" />
    </svg>
  );
}

export default function Press(props: { locale: Locale; children?: ComponentChildren }) {
  const t = useT(props.locale);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => { setReady(true); }, []);
  const [from, setFrom] = useState<PressFormat>('pdf');
  const [to, setTo] = useState<PressFormat>('epub');

  function pickFrom(f: PressFormat) {
    setFrom(f);
    if (f === to) setTo(f === 'epub' ? 'kepub' : 'epub');
  }

  const href = localePath(props.locale, toolFor(from, to));
  const label = t('press.open', { from: SHORT[from], to: SHORT[to] });

  return (
    <div class="press__main">
      <div class="press__left">
        <p class="press__pair" aria-live="polite" style={`--w:${(WIDTH_EM[from] + WIDTH_EM[to]).toFixed(3)}`}>
          <span class="press__word">
            <b>{SHORT[from]}</b>
            <span>
              {t('press.source')} · {LONG[from]}
            </span>
          </span>
          <span class="press__arrow">
            <Arrow />
          </span>
          <span class="press__word">
            <b>{SHORT[to]}</b>
            <span>
              {t('press.target')} · {LONG[to]}
            </span>
          </span>
        </p>
        <div class="picker" role="group" aria-label={t('press.pick')}>
        <fieldset class="picker__row">
          <legend>{t('press.source')}</legend>
          {PRESS_FORMATS.map((f) => (
            <button type="button" disabled={!ready} aria-pressed={f === from} onClick={() => pickFrom(f)}>
              {SHORT[f]}
            </button>
          ))}
        </fieldset>
        <fieldset class="picker__row">
          <legend>{t('press.target')}</legend>
          {PRESS_FORMATS.map((f) => (
            <button type="button" aria-pressed={f === to} disabled={!ready || f === from} onClick={() => setTo(f)}>
              {SHORT[f]}
            </button>
          ))}
        </fieldset>

        </div>
      </div>
      <div class="press__side">
        {props.children}
        <a class="btn btn--accent press__cta" href={href}>
          {label}
          <Arrow />
        </a>
      </div>
    </div>
  );
}
