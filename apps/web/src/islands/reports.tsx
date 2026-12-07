/** Report views for each operation. They show what the engine returned, nothing more. */
import { useMemo, useState } from 'preact/hooks';
import type { Finding, ValidationReport, RepairPlanItem, OptimizeAction } from '@librepub/core';
import { formatBytes, useT, type Locale } from '../i18n/ui';
import { SeverityTag, Segmented } from './ui';

type Sev = Finding['severity'];
const ORDER: Sev[] = ['critical', 'error', 'warning', 'info'];

export function ValidationView(props: { locale: Locale; report: ValidationReport; onRepair?: () => void }) {
  const t = useT(props.locale);
  const r = props.report;
  const [filter, setFilter] = useState<'all' | Sev>('all');
  const [limit, setLimit] = useState(200);
  const shown = useMemo(
    () => r.findings.filter((f) => filter === 'all' || f.severity === filter).sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity)),
    [r, filter],
  );
  const problems = r.counts.critical + r.counts.error;
  const fixable = r.findings.filter((f) => f.fix).length;
  return (
    <div>
      {r.drm.protected && <div class="notice notice--danger">{t('val.drm', { scheme: r.drm.scheme ?? 'DRM' })}</div>}
      <div class={`notice ${problems ? 'notice--warn' : 'notice--ok'}`}>
        <strong>{problems ? t('val.invalid', { n: problems }) : t('val.valid')}</strong>
        {r.title && <span> — {r.title}</span>}
        {r.version && <span class="hint"> · EPUB {r.version}</span>}
      </div>
      <div class="stats">
        {ORDER.map((s) => (
          <div class="stat" key={s}>
            <b>{r.counts[s]}</b>
            <span>{t(`val.${s}`)}</span>
          </div>
        ))}
        <div class="stat">
          <b>{fixable}</b>
          <span>{t('val.fixable')}</span>
        </div>
      </div>
      <div class="toolbar">
        <Segmented
          label={t('val.filter')}
          value={filter}
          onChange={setFilter}
          options={[{ value: 'all', label: `${t('val.all')} (${r.findings.length})` }, ...ORDER.filter((s) => r.counts[s]).map((s) => ({ value: s, label: `${t(`val.${s}`)} (${r.counts[s]})` }))]}
        />
        {props.onRepair && fixable > 0 && (
          <button class="btn btn--accent btn--small" type="button" onClick={props.onRepair}>
            {t('val.repairNow')}
          </button>
        )}
      </div>
      <ul class="findings">
        {shown.slice(0, limit).map((f, i) => (
          <li key={i}>
            <div>
              <SeverityTag locale={props.locale} severity={f.severity} />
            </div>
            <div>
              <div>{f.message}</div>
              <div class="loc">
                <span class="code">{f.code}</span>
                {f.path && ` · ${f.path}${f.line ? `:${f.line}` : ''}`}
                {f.fix && <span class="tag tag--ok" style="margin-left:0.5rem">{t('val.fixable')}</span>}
              </div>
            </div>
          </li>
        ))}
      </ul>
      {shown.length > limit && (
        <button class="btn btn--link" type="button" style="margin-top:0.75rem" onClick={() => setLimit(limit + 500)}>
          {t('common.more')} ({shown.length - limit})
        </button>
      )}
    </div>
  );
}

interface RepairReportShape {
  before: ValidationReport;
  after: ValidationReport;
  applied: { id: string; title: string; changes?: string[] }[];
  pending: RepairPlanItem[];
  modernized?: { fromVersion: string; toVersion: string; changes: string[] } | null;
}

export function RepairView(props: { locale: Locale; report: RepairReportShape }) {
  const t = useT(props.locale);
  const r = props.report;
  const count = (v: ValidationReport) => ({ e: v.counts.critical + v.counts.error, w: v.counts.warning });
  return (
    <div>
      <div class="stats">
        <div class="stat">
          <b>{count(r.before).e} → {count(r.after).e}</b>
          <span>{t('val.error')}</span>
        </div>
        <div class="stat">
          <b>{count(r.before).w} → {count(r.after).w}</b>
          <span>{t('val.warning')}</span>
        </div>
      </div>
      <h3>{t('rep.applied')}</h3>
      {r.applied.length ? (
        <ul class="list-plain">
          {r.applied.map((a) => (
            <li key={a.id}>
              {a.title}
              {a.changes?.length ? <div class="hint">{a.changes.slice(0, 5).join(' · ')}{a.changes.length > 5 ? ' …' : ''}</div> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p class="hint">{t('rep.none')}</p>
      )}
      {r.modernized && (
        <>
          <h3 style="margin-top:1.5rem">
            EPUB {r.modernized.fromVersion} → {r.modernized.toVersion}
          </h3>
          <ul class="list-plain">
            {r.modernized.changes.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </>
      )}
      {r.pending.length > 0 && (
        <>
          <h3 style="margin-top:1.5rem">{t('rep.pending')}</h3>
          <ul class="list-plain">
            {r.pending.map((p) => (
              <li key={p.id}>
                {p.title} <span class="hint">— {p.description}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {r.after.findings.length > 0 && (
        <details style="margin-top:1.5rem">
          <summary>{t('result.report')}</summary>
          <ValidationView locale={props.locale} report={r.after} />
        </details>
      )}
    </div>
  );
}

interface OptimizeShape {
  before: number;
  after: number;
  saved: number;
  actions: OptimizeAction[];
  validation: { errorsBefore: number; errorsAfter: number; newErrors: string[] };
  recommendations: string[];
}

export function OptimizeView(props: { locale: Locale; report: OptimizeShape }) {
  const t = useT(props.locale);
  const r = props.report;
  const pct = r.before ? `${((r.saved / r.before) * 100).toFixed(1)}%` : '0%';
  return (
    <div>
      <div class="stats">
        <div class="stat">
          <b>{formatBytes(r.before, props.locale)}</b>
          <span>{props.locale === 'tr' ? 'Önce' : 'Before'}</span>
        </div>
        <div class="stat">
          <b>{formatBytes(r.after, props.locale)}</b>
          <span>{props.locale === 'tr' ? 'Sonra' : 'After'}</span>
        </div>
        <div class="stat">
          <b>{pct}</b>
          <span>{t('optz.saved', { saved: formatBytes(Math.max(0, r.saved), props.locale), pct: '' }).replace(/\s*\(\)$/, '')}</span>
        </div>
      </div>
      {r.validation.newErrors.length > 0 && (
        <div class="notice notice--danger">
          <strong>{t('optz.newErrors')}</strong>
          <ul>
            {r.validation.newErrors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      <table class="table">
        <thead>
          <tr>
            <th>{t('result.report')}</th>
            <th style="text-align:right">{props.locale === 'tr' ? 'Kazanç' : 'Saved'}</th>
          </tr>
        </thead>
        <tbody>
          {r.actions.map((a, i) => (
            <tr key={i}>
              <td>
                {a.detail}
                {a.path && <div class="hint">{a.path}</div>}
                {a.risk === 'risky' && <span class="tag tag--warning">{props.locale === 'tr' ? 'riskli' : 'risky'}</span>}
              </td>
              <td style="text-align:right;white-space:nowrap">{formatBytes(a.saved, props.locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {r.recommendations.length > 0 && (
        <>
          <h3 style="margin-top:1.5rem">{t('optz.recommend')}</h3>
          <ul class="list-plain">
            {r.recommendations.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

interface ConvertShape {
  route?: string[];
  warnings?: string[];
  validation?: ValidationReport;
  pdfReport?: { analysis?: { pages: number; kind: string }; ocrPages?: { page: number; confidence: number }[]; headings?: number; footnotes?: number; images?: number; dehyphenated?: number; chapterSource?: string };
  restoreReport?: { applied: number; proposed: number };
}

export function ConvertView(props: { locale: Locale; report: ConvertShape }) {
  const t = useT(props.locale);
  const r = props.report;
  const ocr = r.pdfReport?.ocrPages ?? [];
  return (
    <div>
      {r.route && (
        <p>
          <span class="label">{t('result.route')}: </span>
          {r.route.join(' → ')}
        </p>
      )}
      {r.validation && (
        <p>
          <span class="label">EPUB: </span>
          {r.validation.valid ? <span class="tag tag--ok">{t('val.valid')}</span> : <span class="tag tag--error">{t('val.invalid', { n: r.validation.counts.critical + r.validation.counts.error })}</span>}
        </p>
      )}
      {r.pdfReport?.analysis && (
        <div class="stats">
          <div class="stat"><b>{r.pdfReport.analysis.pages}</b><span>{props.locale === 'tr' ? 'Sayfa' : 'Pages'}</span></div>
          <div class="stat"><b>{r.pdfReport.headings ?? 0}</b><span>{props.locale === 'tr' ? 'Başlık' : 'Headings'}</span></div>
          <div class="stat"><b>{r.pdfReport.footnotes ?? 0}</b><span>{props.locale === 'tr' ? 'Dipnot' : 'Footnotes'}</span></div>
          <div class="stat"><b>{r.pdfReport.images ?? 0}</b><span>{props.locale === 'tr' ? 'Görsel' : 'Images'}</span></div>
          <div class="stat"><b>{r.pdfReport.dehyphenated ?? 0}</b><span>{props.locale === 'tr' ? 'Birleştirilen kelime' : 'Joined words'}</span></div>
        </div>
      )}
      {ocr.length > 0 && (
        <div>
          <h3>OCR</h3>
          <table class="table">
            <thead>
              <tr>
                <th>{props.locale === 'tr' ? 'Sayfa' : 'Page'}</th>
                <th>{props.locale === 'tr' ? 'Güven' : 'Confidence'}</th>
              </tr>
            </thead>
            <tbody>
              {ocr.slice(0, 300).map((p) => (
                <tr key={p.page}>
                  <td>{p.page}</td>
                  <td>
                    {Math.round(p.confidence * 100)}%{' '}
                    {p.confidence < 0.75 && <span class="tag tag--warning">{props.locale === 'tr' ? 'düşük' : 'low'}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {r.restoreReport && (
        <p class="hint">
          {props.locale === 'tr' ? `Metin restorasyonu: ${r.restoreReport.applied} düzeltme uygulandı.` : `Text restoration: ${r.restoreReport.applied} fixes applied.`}
        </p>
      )}
      {r.warnings && r.warnings.length > 0 && (
        <>
          <h3>{t('result.warnings')}</h3>
          <ul class="list-plain">
            {r.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
