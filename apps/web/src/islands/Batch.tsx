/**
 * Batch tools: one operation over many files, one file at a time in the
 * engine worker (keeps memory low), with per-file status and a ZIP of all
 * results.
 */
import { useRef, useState } from 'preact/hooks';
import { writeZip, type DeviceProfile, type MetadataEdit, type ValidationReport } from '@librepub/core';
import { formatBytes, useT, type Locale } from '../i18n/ui';
import { runEngine, type EngineError, type RunHandle } from '../engine/client';
import type { DetectResult, WorkerResult } from '../engine/protocol';
import { download, type LoadedFile } from '../lib/files';
import { DropZone, LanguageSelect, WhereBadge, errorMessage } from './ui';

type Op = 'convert' | 'validate' | 'repair' | 'modernize' | 'optimize' | 'metadata';

interface Item {
  file: LoadedFile;
  status: 'waiting' | 'running' | 'done' | 'failed';
  summary?: string;
  output?: WorkerResult['output'];
  error?: string;
}

const TARGETS = ['epub', 'kepub', 'azw3', 'mobi', 'pdf', 'docx', 'markdown', 'html', 'txt'];
const EPUB_ONLY: Op[] = ['validate', 'repair', 'modernize', 'optimize', 'metadata'];

export default function Batch(props: { locale: Locale }) {
  const { locale } = props;
  const t = useT(locale);
  const [items, setItems] = useState<Item[]>([]);
  const [op, setOp] = useState<Op>('convert');
  const [target, setTarget] = useState('epub');
  const [profile, setProfile] = useState<DeviceProfile>('generic');
  const [meta, setMeta] = useState({ publisher: '', language: '', series: '', rights: '' });
  const [running, setRunning] = useState(false);
  const handle = useRef<RunHandle<unknown> | null>(null);
  const stop = useRef(false);

  function add(files: LoadedFile[]) {
    setItems((cur) => [...cur, ...files.map((file): Item => ({ file, status: 'waiting' }))]);
  }

  /** A different operation or option makes earlier results stale. */
  function reset() {
    setItems((cur) => cur.map((x): Item => ({ file: x.file, status: 'waiting' })));
  }

  function update(i: number, patch: Partial<Item>) {
    setItems((cur) => cur.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }

  async function runOne(item: Item): Promise<Partial<Item>> {
    const { file } = item;
    const det = await (handle.current = runEngine<DetectResult>({ op: 'detect', bytes: file.bytes, fileName: file.fileName })).promise;
    const fmt = det.detected.format;
    if (EPUB_ONLY.includes(op) && fmt !== 'epub' && fmt !== 'kepub') return { status: 'failed', error: `${t('err.WRONG_FORMAT')} (${det.detected.label})` };
    let h: RunHandle<WorkerResult>;
    switch (op) {
      case 'convert':
        if (!det.targets.includes(target)) return { status: 'failed', error: `${det.detected.label} → ${target.toUpperCase()}: ${t('detect.unsupported')}` };
        h = runEngine({ op: 'convert', bytes: file.bytes, args: { to: target, fileName: file.fileName } });
        break;
      case 'validate':
        h = runEngine({ op: 'validate', bytes: file.bytes });
        break;
      case 'repair':
        h = runEngine({ op: 'repair', bytes: file.bytes, fileName: file.fileName, args: { approve: [], modernize: false } });
        break;
      case 'modernize':
        h = runEngine({ op: 'modernize', bytes: file.bytes, fileName: file.fileName });
        break;
      case 'optimize':
        h = runEngine({ op: 'optimize', bytes: file.bytes, fileName: file.fileName, args: { profile } });
        break;
      case 'metadata': {
        const edit: MetadataEdit = {};
        if (meta.publisher.trim()) edit.publisher = meta.publisher.trim();
        if (meta.language.trim()) edit.language = meta.language.trim();
        if (meta.series.trim()) edit.series = meta.series.trim();
        if (meta.rights.trim()) edit.rights = meta.rights.trim();
        h = runEngine({ op: 'metadataWrite', bytes: file.bytes, fileName: file.fileName, edit });
        break;
      }
    }
    handle.current = h;
    const r = await h.promise;
    return { status: 'done', output: r.output, summary: summarise(op, r) };
  }

  function summarise(o: Op, r: WorkerResult): string {
    const rep = r.report as Record<string, unknown>;
    if (o === 'validate') {
      const v = rep as unknown as ValidationReport;
      return `${v.counts.critical + v.counts.error} ${t('val.error').toLowerCase()}, ${v.counts.warning} ${t('val.warning').toLowerCase()}`;
    }
    if (o === 'repair') {
      const a = rep as { before: ValidationReport; after: ValidationReport };
      const e = (v: ValidationReport) => v.counts.critical + v.counts.error;
      return `${t('val.error')}: ${e(a.before)} → ${e(a.after)}`;
    }
    if (o === 'optimize') {
      const a = rep as { before: number; after: number };
      return `${formatBytes(a.before, locale)} → ${formatBytes(a.after, locale)}`;
    }
    if (o === 'modernize') {
      const a = rep as { fromVersion: string; toVersion: string };
      return `EPUB ${a.fromVersion} → ${a.toVersion}`;
    }
    if (o === 'metadata') return ((rep as { changes: string[] }).changes ?? []).join(' · ');
    return r.output ? formatBytes(r.output.bytes.length, locale) : '';
  }

  async function runAll() {
    setRunning(true);
    stop.current = false;
    for (let i = 0; i < items.length; i++) {
      if (stop.current) break;
      if (items[i].status === 'done') continue;
      update(i, { status: 'running', error: undefined });
      try {
        update(i, await runOne(items[i]));
      } catch (e) {
        const err = e as EngineError;
        if (err.code === 'CANCELLED') {
          update(i, { status: 'waiting' });
          break;
        }
        update(i, { status: 'failed', error: errorMessage(locale, err.code ?? 'FAILED', err.message) });
      }
    }
    setRunning(false);
  }

  function downloadZip() {
    const used = new Set<string>();
    const entries = items
      .filter((x) => x.output)
      .map((x) => {
        let name = x.output!.fileName;
        for (let n = 2; used.has(name.toLowerCase()); n++) name = x.output!.fileName.replace(/(\.[^.]+(?:\.epub)?)$/, `-${n}$1`);
        used.add(name.toLowerCase());
        return { name, data: x.output!.bytes };
      });
    download(writeZip(entries, { level: 6 }), 'librepub-batch.zip', 'application/zip');
  }

  const done = items.filter((x) => x.output).length;
  return (
    <div class="studio">
      <div class="panel">
        <DropZone locale={locale} onFiles={add} multiple compact={items.length > 0} />
        <div style="margin-top:1rem">
          <WhereBadge locale={locale} where="browser" />
        </div>
      </div>
      {items.length > 0 && (
        <>
          <div class="panel">
            <div class="options">
              <label class="field">
                <span>{t('batch.operation')}</span>
                <select value={op} disabled={running} onChange={(e) => {
                    setOp((e.target as HTMLSelectElement).value as Op);
                    reset();
                  }}>
                  {(['convert', 'validate', 'repair', 'modernize', 'optimize', 'metadata'] as Op[]).map((o) => (
                    <option key={o} value={o}>
                      {t(`op.${o}`)}
                    </option>
                  ))}
                </select>
              </label>
              {op === 'convert' && (
                <label class="field">
                  <span>{t('opt.target')}</span>
                  <select value={target} disabled={running} onChange={(e) => {
                      setTarget((e.target as HTMLSelectElement).value);
                      reset();
                    }}>
                    {TARGETS.map((x) => (
                      <option key={x} value={x}>
                        {x.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {op === 'optimize' && (
                <label class="field">
                  <span>{t('opt.profile')}</span>
                  <select value={profile} disabled={running} onChange={(e) => {
                      setProfile((e.target as HTMLSelectElement).value as DeviceProfile);
                      reset();
                    }}>
                    {['generic', 'kobo', 'kindle', 'apple', 'tolino', 'pocketbook'].map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {op === 'metadata' && (
              <div>
                <p class="hint">{t('batch.metaNote')}</p>
                <div class="options">
                  <label class="field">
                    <span>{t('meta.publisher')}</span>
                    <input type="text" value={meta.publisher} onInput={(e) => setMeta({ ...meta, publisher: (e.target as HTMLInputElement).value })} />
                  </label>
                  <LanguageSelect locale={locale} value={meta.language} onChange={(v) => setMeta({ ...meta, language: v })} />
                  <label class="field">
                    <span>{t('meta.series')}</span>
                    <input type="text" value={meta.series} onInput={(e) => setMeta({ ...meta, series: (e.target as HTMLInputElement).value })} />
                  </label>
                  <label class="field">
                    <span>{t('meta.rights')}</span>
                    <input type="text" value={meta.rights} onInput={(e) => setMeta({ ...meta, rights: (e.target as HTMLInputElement).value })} />
                  </label>
                </div>
              </div>
            )}
            <div class="actions">
              {!running ? (
                <button class="btn btn--accent" type="button" onClick={() => void runAll()}>
                  {t('batch.run')} ({items.filter((x) => x.status !== 'done').length})
                </button>
              ) : (
                <button
                  class="btn btn--ghost"
                  type="button"
                  onClick={() => {
                    stop.current = true;
                    handle.current?.cancel();
                  }}
                >
                  {t('run.cancel')}
                </button>
              )}
              {done > 0 && !running && (
                <button class="btn" type="button" onClick={downloadZip}>
                  {t('batch.downloadZip')} ({done})
                </button>
              )}
              {!running && (
                <button class="btn btn--ghost" type="button" onClick={() => setItems([])}>
                  {t('batch.clear')}
                </button>
              )}
            </div>
          </div>
          <div class="panel">
            <table class="table">
              <thead>
                <tr>
                  <th>{t('batch.title')}</th>
                  <th>{t('result.report')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((x, i) => (
                  <tr key={i}>
                    <td style="word-break:break-word">
                      {x.file.fileName}
                      <div class="hint">{formatBytes(x.file.size, locale)}</div>
                    </td>
                    <td>
                      <span class={`tag ${x.status === 'done' ? 'tag--ok' : x.status === 'failed' ? 'tag--error' : ''}`}>{t(`batch.status.${x.status}`)}</span>
                      {x.summary && <div class="hint">{x.summary}</div>}
                      {x.error && <div class="hint" style="color:var(--danger)">{x.error}</div>}
                    </td>
                    <td style="text-align:right;white-space:nowrap">
                      {x.output && (
                        <button class="btn btn--ghost btn--small" type="button" onClick={() => download(x.output!.bytes, x.output!.fileName, x.output!.mediaType)}>
                          ↓ {x.output.fileName}
                        </button>
                      )}
                      {!running && (
                        <button class="btn btn--link" type="button" style="margin-left:0.5rem" aria-label={t('batch.remove')} onClick={() => setItems(items.filter((_, j) => j !== i))}>
                          ×
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
