/**
 * Home page studio: drop any book, see what it really is, and jump to the
 * tools that make sense for it (the file goes along, without uploading).
 */
import { useState } from 'preact/hooks';
import type { SuggestedAction } from '@librepub/core';
import { localePath, useT, type Locale, type UiKey } from '../i18n/ui';
import { runEngine, type EngineError } from '../engine/client';
import type { DetectResult } from '../engine/protocol';
import { openIn, type LoadedFile } from '../lib/files';
import { DropZone, ErrorNotice, FileCard, Progress, WhereBadge } from './ui';

const TARGET: Record<string, string> = { epub: 'EPUB', kepub: 'KEPUB', azw3: 'AZW3', pdf: 'PDF', txt: 'TXT', markdown: 'Markdown', html: 'HTML', docx: 'DOCX', mobi: 'MOBI' };

/** Which page handles a suggested action. */
export function slugFor(a: SuggestedAction, format: string): string {
  switch (a.id) {
    case 'validate':
      return 'epub-validator';
    case 'read':
      return 'epub-reader';
    case 'repair':
    case 'modernize':
      return 'epub-repair';
    case 'edit':
      return 'epub-editor';
    case 'metadata':
      return 'epub-metadata-editor';
    case 'optimize':
      return 'epub-optimizer';
    case 'ocr':
      return 'ocr-to-epub';
    case 'restore':
      return 'text-restoration';
    case 'kepub':
      return 'epub-to-kepub';
    case 'convert':
      if (a.target === 'kepub' && format === 'epub') return 'epub-to-kepub';
      if (a.target === 'azw3' && (format === 'epub' || format === 'kepub')) return 'epub-to-azw3';
      if (a.target === 'pdf' && (format === 'epub' || format === 'kepub')) return 'epub-to-pdf';
      if (a.target === 'epub' && format === 'pdf') return 'pdf-to-epub';
      return 'convert';
  }
}

const TR_REASONS: Record<string, string> = {
  validate: 'Kitabı EPUB kurallarına göre denetleyin',
  read: 'Okuyucuda açın',
  repair: 'Yapısal sorunları düzeltin',
  edit: 'Bölümleri, stilleri ve içindekileri düzenleyin',
  metadata: 'Başlık, yazar, kapak ve seriyi düzenleyin',
  optimize: 'E-okuyucular için boyutu küçültün',
  'convert:kepub': 'Kobo e-okuyucular için',
  'convert:azw3': 'Kindle cihazlar için',
  'convert:pdf': 'Baskı için',
  'convert:epub': 'Açık standart e-kitap formatı',
  'convert:txt': 'Düz metin',
  'convert:markdown': 'Markdown',
  ocr: 'Taranmış sayfalardaki metni tanıyın',
  restore: 'OCR veya kodlama hatalarını temizleyin',
};

export default function Studio(props: { locale: Locale }) {
  const { locale } = props;
  const t = useT(locale);
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [det, setDet] = useState<DetectResult | null>(null);
  const [err, setErr] = useState<{ code: string; message: string } | null>(null);

  async function onFiles([f]: LoadedFile[]) {
    if (!f) return;
    setFile(f);
    setDet(null);
    setErr(null);
    try {
      setDet(await runEngine<DetectResult>({ op: 'detect', bytes: f.bytes, fileName: f.fileName }).promise);
    } catch (e) {
      setErr({ code: (e as EngineError).code ?? 'FAILED', message: (e as Error).message });
    }
  }

  if (!file)
    return (
      <div class="studio">
        <div class="panel">
          <DropZone locale={locale} onFiles={onFiles} />
          <div style="margin-top:1rem">
            <WhereBadge locale={locale} where="browser" />
          </div>
        </div>
      </div>
    );

  const actions = det?.suggestions ?? [];
  return (
    <div class="studio">
      <div class="panel">
        <FileCard
          locale={locale}
          file={file}
          label={det?.detected.label}
          onReset={() => {
            setFile(null);
            setDet(null);
          }}
        >
          {det?.epub?.version && <span class="tag">EPUB {det.epub.version}</span>}
        </FileCard>
        {!det && !err && (
          <div style="margin-top:1rem">
            <Progress locale={locale} started={Date.now()} stages={[{ key: 'd', label: t('stage.detecting'), state: 'active' }]} />
          </div>
        )}
        {err && <ErrorNotice locale={locale} code={err.code} message={err.message} />}
        {det?.detected.extensionMismatch && <div class="notice notice--warn">{t('detect.mismatch', { ext: det.detected.extensionMismatch, format: det.detected.label })}</div>}
        {det?.epub?.drm.protected && <div class="notice notice--danger">{t('val.drm', { scheme: det.epub.drm.scheme ?? 'DRM' })}</div>}
        {det && !det.detected.supported && <div class="notice notice--danger">{t('detect.unsupported')}</div>}
        {det?.pdf && (
          <p class="hint" style="margin-top:0.75rem">
            {locale === 'tr' ? `${det.pdf.pages} sayfa` : `${det.pdf.pages} pages`}
            {det.pdf.pagesNeedingOcr.length > 0 && (locale === 'tr' ? ` · ${det.pdf.pagesNeedingOcr.length} sayfa OCR gerektiriyor` : ` · ${det.pdf.pagesNeedingOcr.length} pages need OCR`)}
          </p>
        )}
      </div>
      {det && actions.length > 0 && !det.epub?.drm.protected && (
        <div class="panel">
          <h2 style="font-size:1.25rem">{t('detect.suggested')}</h2>
          <ul class="suggest">
            {actions.map((a, i) => {
              const key = a.id === 'convert' ? `convert:${a.target}` : a.id;
              const label = a.id === 'convert' ? `${t('op.convert')} → ${TARGET[a.target ?? ''] ?? a.target}` : t(`op.${a.id === 'kepub' ? 'convert' : a.id}` as UiKey);
              return (
                <li key={i}>
                  <button type="button" onClick={() => void openIn(file, localePath(locale, slugFor(a, det.detected.format)))}>
                    {label}
                    <small>{locale === 'tr' ? (TR_REASONS[key] ?? a.reason) : a.reason}</small>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
