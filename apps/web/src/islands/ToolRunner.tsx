/**
 * The tool island for convert / validate / repair / optimize pages:
 * drop → detect → options → where it runs → progress → report and download.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { DeviceProfile, PageSizeName, ValidationReport } from '@librepub/core';
import { localePath, useT, type Locale, type UiKey } from '../i18n/ui';
import type { ToolConfig } from '../i18n/tools';
import { runEngine, EngineError, type RunHandle } from '../engine/client';
import { STATIC, serverHealth, type ServerHealth } from '../engine/server';
import { decideWhere, type Where } from '../engine/where';
import type { DetectResult } from '../engine/protocol';
import { download, openIn, type LoadedFile } from '../lib/files';
import { normaliseStage, stagesFor, startJob, type JobOutcome, type JobSpec } from '../lib/jobs';
import { Loading, DropZone, ErrorNotice, FileCard, LanguageSelect, Progress, Segmented, WhereBadge, type StageState } from './ui';
import { ConvertView, OptimizeView, RepairView, ValidationView } from './reports';

const TARGET_LABELS: Record<string, string> = {
  epub: 'EPUB 3',
  kepub: 'Kobo KEPUB',
  azw3: 'Kindle AZW3',
  mobi: 'MOBI',
  pdf: 'PDF',
  docx: 'Word DOCX',
  html: 'HTML',
  markdown: 'Markdown',
  txt: 'TXT',
};
const PAGE_SIZES: PageSizeName[] = ['A5', 'A4', 'B5', 'Letter', '6x9', '5x8'];
const PROFILES: { value: DeviceProfile; label: string }[] = [
  { value: 'generic', label: 'Generic' },
  { value: 'kobo', label: 'Kobo' },
  { value: 'kindle', label: 'Kindle' },
  { value: 'apple', label: 'Apple Books' },
  { value: 'tolino', label: 'Tolino' },
  { value: 'pocketbook', label: 'PocketBook' },
];
const TEXT_SOURCES = ['pdf', 'txt', 'markdown', 'html', 'docx'];

type Phase =
  | { name: 'idle' }
  | { name: 'detecting' }
  | { name: 'ready' }
  | { name: 'running'; started: number; stage: string; done?: number; total?: number; position?: number | null; seen: string[] }
  | { name: 'done'; outcome: JobOutcome; elapsed: number }
  | { name: 'error'; code: string; message: string };

export default function ToolRunner(props: { locale: Locale; config: ToolConfig }) {
  const { locale, config } = props;
  const t = useT(locale);
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [det, setDet] = useState<DetectResult | null>(null);
  const [phase, setPhase] = useState<Phase>({ name: 'idle' });
  const [health, setHealth] = useState<ServerHealth | null | undefined>(undefined);
  const [choice, setChoice] = useState<Where | null>(null);
  const job = useRef<RunHandle<JobOutcome> | null>(null);

  // Options
  const [target, setTarget] = useState(config.target ?? '');
  const [language, setLanguage] = useState('');
  const [restore, setRestore] = useState(false);
  const [novel, setNovel] = useState(true);
  const [ocr, setOcr] = useState(!!config.ocr);
  const [pageSize, setPageSize] = useState<PageSizeName>('A5');
  const [password, setPassword] = useState('');
  const [approve, setApprove] = useState<string[]>([]);
  const [modernize, setModernize] = useState(false);
  const [profile, setProfile] = useState<DeviceProfile>('generic');
  const [risky, setRisky] = useState({ removeUnusedResources: false, removeUnusedCssRules: false, removeFonts: false });

  useEffect(() => {
    void serverHealth().then(setHealth);
    // The home format picker links here with ?to=<format>; only known targets are taken.
    const wanted = new URLSearchParams(location.search).get('to');
    if (!config.target && wanted && Object.hasOwn(TARGET_LABELS, wanted)) setTarget(wanted);
  }, []);

  function reset() {
    job.current?.cancel();
    setFile(null);
    setDet(null);
    setPhase({ name: 'idle' });
    setChoice(null);
    setApprove([]);
    setPassword('');
    setOcr(!!config.ocr);
  }

  async function onFiles([f]: LoadedFile[]) {
    if (!f) return;
    setFile(f);
    setDet(null);
    setChoice(null);
    setPhase({ name: 'detecting' });
    try {
      const d = await runEngine<DetectResult>({ op: 'detect', repair: config.op === 'repair', bytes: f.bytes, fileName: f.fileName }).promise;
      setDet(d);
      if (!config.target) setTarget((cur) => (cur && d.targets.includes(cur) ? cur : (d.targets.find((x) => x !== d.detected.format) ?? '')));
      setPhase({ name: 'ready' });
    } catch (e) {
      const err = e as EngineError;
      setPhase({ name: 'error', code: err.code ?? 'FAILED', message: err.message });
    }
  }

  const accepted = !!det && (config.accept.length ? config.accept.includes(det.detected.format) : det.targets.length > 0);
  const isPdf = det?.detected.format === 'pdf';
  const wantsOcr = config.op === 'convert' && isPdf && ocr;
  const decision = useMemo(
    () =>
      file && det
        ? decideWhere({
            op: config.op,
            format: det.detected.format,
            size: file.size,
            ocr: wantsOcr && !STATIC,
            serverAvailable: !!health,
            serverHasOcr: !!health?.engines.tesseract,
            serverMaxUpload: health?.limits.maxUploadBytes,
          })
        : null,
    [file, det, health, wantsOcr, config.op],
  );
  const where: Where | null = decision ? (choice && decision.choice.includes(choice) ? choice : decision.where) : null;
  const showNovel = where === 'browser' && isPdf && (target === 'epub' || target === 'kepub') && (det?.pdf?.kind !== 'scanned' || wantsOcr);

  function spec(): JobSpec {
    switch (config.op) {
      case 'validate':
        return { op: 'validate' };
      case 'repair':
        return { op: 'repair', args: { approve, modernize: where === 'browser' && modernize } };
      case 'optimize':
        return { op: 'optimize', args: { profile, ...risky } };
      case 'convert':
        return { op: 'convert', args: { to: target, language: language || undefined, restore: restore || undefined, novel: showNovel ? novel : undefined, ocr: wantsOcr || undefined, pageSize: target === 'pdf' ? pageSize : undefined, password: password || undefined } };
    }
  }

  function run() {
    if (!file || !where) return;
    const s = spec();
    const started = Date.now();
    setPhase({ name: 'running', started, stage: where === 'server' ? 'uploading' : 'reading', seen: [] });
    const h = startJob(file, s, where, (p) =>
      setPhase((cur) => {
        if (cur.name !== 'running') return cur;
        const stage = normaliseStage(s.op, p.stage);
        const seen = cur.stage !== stage && !cur.seen.includes(cur.stage) ? [...cur.seen, cur.stage] : cur.seen;
        return { ...cur, stage, done: p.done, total: p.total, position: p.position ?? null, seen };
      }),
    );
    job.current = h;
    h.promise.then(
      (outcome) => setPhase({ name: 'done', outcome, elapsed: Date.now() - started }),
      (e: EngineError) => setPhase(e.code === 'CANCELLED' ? { name: 'ready' } : { name: 'error', code: e.code ?? 'FAILED', message: e.message }),
    );
  }

  const canRun = !!file && !!det && accepted && !!where && (config.op !== 'convert' || !!target) && !(det.epub?.drm.protected && config.op !== 'validate');

  /* ——— Rendering ——— */
  if (!file) return <div class="studio"><div class="panel"><DropZone locale={locale} onFiles={onFiles} /></div></div>;

  const fmtLabel = det ? det.detected.label : '';
  return (
    <div class="studio">
      <div class="panel">
        <FileCard locale={locale} file={file} label={fmtLabel} onReset={phase.name === 'running' ? undefined : reset} />
        {det?.detected.extensionMismatch && <div class="notice notice--warn">{t('detect.mismatch', { ext: det.detected.extensionMismatch, format: det.detected.label })}</div>}
        {det && !det.detected.supported && <div class="notice notice--danger">{t('detect.unsupported')}</div>}
        {det && det.detected.supported && !accepted && <div class="notice notice--danger">{t('err.WRONG_FORMAT')} ({det.detected.label})</div>}
        {det?.epub?.drm.protected && <div class="notice notice--danger">{t('val.drm', { scheme: det.epub.drm.scheme ?? 'DRM' })}</div>}
      </div>

      {phase.name === 'detecting' && <Loading locale={locale} name={file.fileName} label={t('stage.detecting')} />}

      {det && accepted && (phase.name === 'ready' || phase.name === 'error') && (
        <div class="panel">
          {renderOptions()}
          {decision && renderWhere()}
          {phase.name === 'error' && <ErrorNotice locale={locale} code={phase.code} message={phase.message} />}
          <div class="actions" style="margin-top:1.25rem">
            <button class="btn btn--accent" type="button" disabled={!canRun} onClick={run}>
              {t('run.start')}
            </button>
          </div>
        </div>
      )}

      {phase.name === 'error' && !(det && accepted) && (
        <div class="panel">
          <ErrorNotice locale={locale} code={phase.code} message={phase.message} />
        </div>
      )}

      {phase.name === 'running' && where && (
        <Loading locale={locale} name={file.fileName} label={t('run.running')}>
          <WhereBadge locale={locale} where={where} ttlMs={health?.limits.resultTtlMs} />
          <div style="margin-top:1rem">
            <Progress
              locale={locale}
              started={phase.started}
              done={phase.done}
              total={phase.total}
              note={phase.stage === 'ocr' ? (locale === 'tr' ? 'Sayfa ' : 'Page ') + phase.done + ' / ' + phase.total : phase.stage === 'waiting' && phase.position ? t('run.queued', { n: phase.position }) : undefined}
              stages={(STATIC && wantsOcr ? ['reading', 'converting', 'ocr', 'packaging'] : stagesFor(config.op, where)).map(
                (k): StageState => ({ key: k, label: t(`stage.${k}` as UiKey), state: k === phase.stage ? 'active' : phase.seen.includes(k) || stagesFor(config.op, where).indexOf(k) < stagesFor(config.op, where).indexOf(phase.stage) ? 'done' : 'pending' }),
              )}
              onCancel={() => job.current?.cancel()}
            />
          </div>
        </Loading>
      )}

      {phase.name === 'done' && renderResult(phase.outcome)}
    </div>
  );

  function renderWhere() {
    if (!decision) return null;
    if (!decision.where) return <div class="notice notice--danger">{decision.reason === 'too-large-for-server' ? t('err.TOO_LARGE') : t('where.needsServer')}</div>;
    return (
      <div style="margin-top:1rem;display:grid;gap:0.75rem">
        {decision.choice.length > 1 && (
          <div>
            <span class="label" style="display:block;margin-bottom:0.35rem">{t('where.choose')}</span>
            <Segmented
              label={t('where.choose')}
              value={where!}
              onChange={setChoice}
              options={decision.choice.map((c) => ({ value: c, label: c === 'browser' ? t('where.chooseBrowser') : t('where.chooseServer') }))}
            />
          </div>
        )}
        <WhereBadge locale={locale} where={where!} ttlMs={health?.limits.resultTtlMs} />
        {!STATIC && health === null && config.op !== 'validate' && <p class="hint">{t('where.serverOff')}</p>}
      </div>
    );
  }

  function renderOptions() {
    if (!det) return null;
    switch (config.op) {
      case 'convert': {
        const targets = det.targets.filter((x) => !config.target || x === config.target);
        return (
          <div class="options">
            {!config.target ? (
              <label class="field">
                <span>{t('opt.target')}</span>
                <select value={target} onChange={(e) => setTarget((e.target as HTMLSelectElement).value)}>
                  {targets.map((x) => (
                    <option key={x} value={x}>
                      {TARGET_LABELS[x] ?? x}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div class="field">
                <span>{t('opt.target')}</span>
                <strong style="padding:0.55rem 0">{TARGET_LABELS[config.target]}</strong>
              </div>
            )}
            {TEXT_SOURCES.includes(det.detected.format) && <LanguageSelect ocr={STATIC && wantsOcr} locale={locale} value={language} onChange={setLanguage} />}
            {target === 'pdf' && (
              <label class="field">
                <span>{t('opt.pageSize')}</span>
                <select value={pageSize} onChange={(e) => setPageSize((e.target as HTMLSelectElement).value as PageSizeName)}>
                  {PAGE_SIZES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {isPdf && det.pdf?.encrypted && (
              <label class="field">
                <span>{locale === 'tr' ? 'PDF parolası' : 'PDF password'}</span>
                <input type="text" autocomplete="off" value={password} onInput={(e) => setPassword((e.target as HTMLInputElement).value)} />
              </label>
            )}
            <div style="grid-column:1/-1">
              {isPdf && det.pdf && (
                <p class="hint">
                  {det.pdf.pages} {locale === 'tr' ? 'sayfa' : 'pages'}
                  {det.pdf.pagesNeedingOcr.length > 0 && (locale === 'tr'
                    ? ' · Taranmış sayfalar bulundu' : ' · Scanned pages detected')}
                </p>
              )}
              {showNovel && (
                <label class="check">
                  <input type="checkbox" checked={novel} onChange={e => setNovel(e.currentTarget.checked)} />
                  <span>{locale === 'tr' ? 'Roman düzeni' : 'Novel layout'}
                    <span class="hint" style="display:block">{locale === 'tr'
                      ? 'Bölüm başlıklarını ve diyalogları ayırır. Girintili italik alıntıları ve şiir dizelerini tanımaya çalışır.'
                      : 'Separates chapter headings and dialogue. Looks for indented italic quotations and verse.'}</span>
                  </span>
                </label>
              )}
              {isPdf && target === 'epub' && det.pdf?.kind === 'scanned' ? (
                <>
                  <Segmented
                    label={locale === 'tr' ? 'Taranmış PDF' : 'Scanned PDF'}
                    value={ocr ? 'text' : 'pages'}
                    options={[
                      { value: 'pages', label: locale === 'tr' ? 'Sayfaları koru' : 'Keep page images' },
                      { value: 'text', label: locale === 'tr' ? 'Metne çevir (OCR)' : 'Extract text (OCR)' },
                    ]}
                    onChange={v => {
                      setOcr(v === 'text');
                      if (STATIC && !['tr','en'].includes(language)) setLanguage('');
                    }}
                  />
                  <p class={ocr ? 'notice notice--warn' : 'hint'}>
                    {ocr
                      ? (locale === 'tr' ? 'OCR, çizimlerin yerine tanınan metni koyar. Manga için “Sayfaları koru” seçin.' : 'OCR replaces artwork with recognized text. For comics, choose “Keep page images”.')
                      : (locale === 'tr' ? 'Manga ve çizgi roman için. Tamamen taranmış kitaplarda her sayfa ayrı açılır.' : 'For comics and manga. Fully scanned books open one page at a time.')}
                  </p>
                </>
              ) : isPdf && (
                <label class="check">
                  <input type="checkbox" checked={ocr} onChange={(e) => { setOcr((e.target as HTMLInputElement).checked); if (STATIC && !['tr','en'].includes(language)) setLanguage(''); }} />
                  <span>{t('opt.ocr')}<span class="hint" style="display:block">{t('opt.ocrNote')}</span></span>
                </label>
              )}
              {TEXT_SOURCES.includes(det.detected.format) && (
                <label class="check">
                  <input type="checkbox" checked={restore} onChange={(e) => setRestore((e.target as HTMLInputElement).checked)} />
                  <span>{t('opt.restore')}</span>
                </label>
              )}
            </div>
          </div>
        );
      }
      case 'repair': {
        const pending = det.epub?.pendingRisky ?? [];
        return (
          <div>
            {pending.length > 0 && (
              <fieldset style="border:0;padding:0;margin:0 0 1rem">
                <legend class="label" style="margin-bottom:0.4rem">{t('opt.approveRisky')}</legend>
                {pending.map((p) => (
                  <label class="check" key={p.id}>
                    <input
                      type="checkbox"
                      checked={approve.includes(p.id)}
                      onChange={(e) => setApprove((a) => ((e.target as HTMLInputElement).checked ? [...a, p.id] : a.filter((x) => x !== p.id)))}
                    />
                    <span>
                      {p.title} <span class="hint">({p.findings.length})</span>
                      <span class="hint" style="display:block">{p.description}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {det.epub?.version?.startsWith('2') && (
              <label class="check">
                <input type="checkbox" checked={modernize} disabled={where === 'server'} onChange={(e) => setModernize((e.target as HTMLInputElement).checked)} />
                <span>{t('opt.modernize')}</span>
              </label>
            )}
          </div>
        );
      }
      case 'optimize':
        return (
          <div class="options">
            <label class="field">
              <span>{t('opt.profile')}</span>
              <select value={profile} onChange={(e) => setProfile((e.target as HTMLSelectElement).value as DeviceProfile)}>
                {PROFILES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.value === 'generic' && locale === 'tr' ? 'Genel' : p.label}
                  </option>
                ))}
              </select>
            </label>
            <fieldset style="border:0;padding:0;margin:0;grid-column:1/-1">
              <legend class="label" style="margin-bottom:0.4rem">{t('opt.risky')}</legend>
              {(['removeUnusedResources', 'removeUnusedCssRules', 'removeFonts'] as const).map((k) => (
                <label class="check" key={k}>
                  <input type="checkbox" checked={risky[k]} onChange={(e) => setRisky({ ...risky, [k]: (e.target as HTMLInputElement).checked })} />
                  <span>{t(`opt.${k}`)}</span>
                </label>
              ))}
            </fieldset>
          </div>
        );
      default:
        return null;
    }
  }

  function renderResult(outcome: JobOutcome) {
    const out = outcome.output;
    const isBook = !!out && /epub/.test(out.mediaType + out.fileName);
    const resultFile = out ? { bytes: out.bytes, fileName: out.fileName, size: out.bytes.length } : null;
    return (
      <div class="panel">
        <div class="result-head">
          <div>
            <span class="tag tag--ok">{t('run.done')}</span>{' '}
            <span class="hint">{outcome.where === 'browser' ? t('where.browser') : t('where.server')}</span>
          </div>
          <div class="actions">
            {out && (
              <button class="btn btn--accent btn--file" type="button" onClick={() => download(out.bytes, out.fileName, out.mediaType)}>
                {t('result.download', { name: out.fileName })}
              </button>
            )}
            {isBook && resultFile && (
              <>
                <button class="btn btn--ghost" type="button" onClick={() => void openIn(resultFile, localePath(locale, 'epub-reader'))}>
                  {t('result.openReader')}
                </button>
                {config.op !== 'validate' && (
                  <button class="btn btn--ghost" type="button" onClick={() => void openIn(resultFile, localePath(locale, 'epub-validator'))}>
                    {t('result.validate')}
                  </button>
                )}
              </>
            )}
            <button class="btn btn--ghost" type="button" onClick={() => setPhase({ name: 'ready' })}>
              {t('run.again')}
            </button>
          </div>
        </div>
        <div style="margin-top:1.5rem">
          {config.op === 'validate' && (
            <ValidationView locale={locale} report={outcome.report as ValidationReport} onRepair={() => file && void openIn(file, localePath(locale, 'epub-repair'))} />
          )}
          {config.op === 'repair' && <RepairView locale={locale} report={outcome.report as never} />}
          {config.op === 'optimize' && <OptimizeView locale={locale} report={outcome.report as never} />}
          {config.op === 'convert' && <ConvertView locale={locale} report={outcome.report as never} />}
        </div>
      </div>
    );
  }
}
