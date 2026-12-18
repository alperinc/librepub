/**
 * Text restoration with review. Deterministic rules run in the browser;
 * safe changes start accepted, uncertain ones start rejected, and the user
 * decides each one. AI suggestions are optional, need explicit consent that
 * names the service, and are applied only where the user accepts them.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import { RULES, type Change, type AiProposal } from '@librepub/core';
import { localePath, useT, type Locale } from '../i18n/ui';
import { runEngine, type EngineError, type RunHandle } from '../engine/client';
import { STATIC, runOnServer, serverHealth, type ServerHealth } from '../engine/server';
import type { DetectResult, WorkerResult } from '../engine/protocol';
import { download, openIn, type LoadedFile } from '../lib/files';
import { DropZone, ErrorNotice, FileCard, LanguageSelect, Loading, Progress, WhereBadge } from './ui';

const TR_RULES: Record<string, string> = {
  'unicode-nfc': 'Ayrışmış karakterleri birleştir (Unicode NFC)',
  mojibake: 'Yanlış kodlamayla okunmuş UTF-8 metni düzelt (Ã§ → ç)',
  invisible: 'Kontrol ve sıfır genişlikli karakterleri kaldır',
  'turkish-dotted-i': 'Küçük harfe çevrilmiş İ’den kalan birleşik noktayı kaldır',
  'turkish-codepage': 'Batı kod sayfasıyla okunmuş Türkçe harfleri onar (ý → ı, þ → ş)',
  ligatures: 'Ligatür karakterlerini aç (ﬁ → fi)',
  'soft-hyphen': 'Kelime içindeki yumuşak tireleri kaldır',
  'hyphen-join': 'Satır sonunda bölünmüş kelimeleri birleştir',
  spaces: 'Fazla boşlukları düzelt',
  'space-before-punct': 'Noktalamadan önceki boşluğu kaldır',
  'space-after-punct': 'Noktalamadan sonra eksik boşluğu ekle',
  'ocr-apostrophe': 'OCR’ın bozduğu kesme işaretlerini düzelt',
  'ocr-digit-in-word': 'Kelime içindeki rakam karışıklığını düzelt (0 → O)',
  'ocr-letter-in-number': 'Sayı içindeki harf karışıklığını düzelt (O → 0)',
  'page-number': 'Metne karışmış sayfa numaralarını kaldır',
  'paragraph-join': 'Sayfa sonunda bölünmüş paragrafları birleştir',
  quotes: 'Düz tırnakları tipografik tırnağa çevir',
  ellipsis: 'Üç noktayı tek karaktere çevir',
  dashes: 'Çift tireyi uzun tireye çevir',
};
const OPT_IN = ['quotes', 'ellipsis', 'dashes', 'soft-hyphen', 'spaces'];

interface RestoreReport {
  changes: Change[];
  applied: number;
  proposed: number;
  byRule: Record<string, number>;
  language: string;
  validation?: { errorsBefore: number; errorsAfter: number; newErrors: string[] };
}

function Marked(props: { change: Change }) {
  const { before, after, context } = props.change;
  const i = before ? context.indexOf(before) : -1;
  if (i < 0)
    return (
      <span>
        <del class="d">{before || '∅'}</del> <ins class="d">{after || '∅'}</ins>
      </span>
    );
  return (
    <span>
      {context.slice(0, i)}
      <del class="d">{before}</del>
      {after && <ins class="d">{after}</ins>}
      {context.slice(i + before.length)}
    </span>
  );
}

function AiMarked(props: { p: AiProposal }) {
  const { before, hunks } = props.p;
  const out: preact.ComponentChildren[] = [];
  let at = 0;
  for (const h of hunks) {
    out.push(before.slice(at, h.start));
    out.push(<del class="d">{h.before}</del>);
    out.push(<ins class="d">{h.after}</ins>);
    at = h.end;
  }
  out.push(before.slice(at));
  return <span>{out}</span>;
}

export default function RestoreTool(props: { locale: Locale }) {
  const { locale } = props;
  const t = useT(locale);
  const ruleName = (id: string) => (locale === 'tr' ? TR_RULES[id] : RULES.find((r) => r.id === id)?.description) ?? id;
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [format, setFormat] = useState('');
  const [language, setLanguage] = useState('');
  const [enable, setEnable] = useState<string[]>([]);
  const [busy, setBusy] = useState<{ started: number; label: string } | null>(null);
  const [report, setReport] = useState<RestoreReport | null>(null);
  const [on, setOn] = useState<Record<string, boolean>>({});
  const [rule, setRule] = useState('');
  const [result, setResult] = useState<WorkerResult['output'] | null>(null);
  const [err, setErr] = useState<{ code: string; message: string } | null>(null);
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const [consent, setConsent] = useState(false);
  const [ai, setAi] = useState<{ proposals: AiProposal[]; rejected: number; sent: number } | null>(null);
  const [aiOn, setAiOn] = useState<Record<string, boolean>>({});
  const [aiHandle, setAiHandle] = useState<RunHandle<unknown> | null>(null);

  useEffect(() => {
    void serverHealth().then(setHealth);
  }, []);

  const isEpub = format === 'epub' || format === 'kepub';
  const accepted = ['epub', 'kepub', 'txt', 'markdown'].includes(format);

  async function onFiles([f]: LoadedFile[]) {
    if (!f) return;
    setErr(null);
    setReport(null);
    setResult(null);
    setAi(null);
    setFile(f);
    try {
      const d = await runEngine<DetectResult>({ op: 'detect', bytes: f.bytes, fileName: f.fileName }).promise;
      setFormat(d.detected.format);
      if (d.epub?.drm.protected) setErr({ code: 'DRM_PROTECTED', message: '' });
    } catch (e) {
      setErr({ code: (e as EngineError).code ?? 'FAILED', message: (e as Error).message });
    }
  }

  async function analyse(accept?: string[], reject?: string[]) {
    if (!file) return;
    setErr(null);
    setBusy({ started: Date.now(), label: t('stage.restoring') });
    try {
      const r = await runEngine<WorkerResult>({
        op: 'restore',
        bytes: file.bytes,
        fileName: file.fileName,
        args: { format, language: language || undefined, enable, accept, reject },
      }).promise;
      const rep = r.report as RestoreReport;
      if (!accept && !reject) {
        setReport(rep);
        setOn(Object.fromEntries(rep.changes.map((c) => [c.id, c.risk === 'safe'])));
      }
      setResult(r.output ?? null);
    } catch (e) {
      setErr({ code: (e as EngineError).code ?? 'FAILED', message: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  function applyChoices() {
    if (!report) return;
    const accept = report.changes.filter((c) => c.risk === 'review' && on[c.id]).map((c) => c.id);
    const reject = report.changes.filter((c) => c.risk === 'safe' && !on[c.id]).map((c) => c.id);
    void analyse(accept, reject.length ? reject : []);
  }

  function askAi() {
    if (!result || !consent) return;
    setErr(null);
    setBusy({ started: Date.now(), label: t('res.aiRun') });
    const h = runOnServer({ bytes: result.bytes, fileName: result.fileName }, 'ai-restore', { consent: true, language: language || undefined }, () => {});
    setAiHandle(h);
    h.promise.then(
      (r) => {
        const rep = r.report as { proposals: AiProposal[]; rejected: unknown[]; sent: number };
        setAi({ proposals: rep.proposals, rejected: rep.rejected.length, sent: rep.sent });
        setAiOn(Object.fromEntries(rep.proposals.map((p) => [p.id, false])));
        setBusy(null);
      },
      (e: EngineError) => {
        setBusy(null);
        if (e.code !== 'CANCELLED') setErr({ code: e.code ?? 'FAILED', message: e.message });
      },
    );
  }

  async function applyAi() {
    if (!ai || !result) return;
    const accepted = Object.entries(aiOn).filter(([, v]) => v).map(([k]) => k);
    setBusy({ started: Date.now(), label: t('stage.restoring') });
    try {
      const r = await runEngine<WorkerResult>({ op: 'applyAi', bytes: result.bytes, fileName: result.fileName, proposals: ai.proposals, accepted }).promise;
      setResult(r.output ?? null);
      setAi(null);
    } catch (e) {
      setErr({ code: (e as EngineError).code ?? 'FAILED', message: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const shown = useMemo(() => (report ? report.changes.filter((c) => !rule || c.rule === rule) : []), [report, rule]);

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

  const aiCfg = health?.engines.ai;
  return (
    <div class="studio">
      <div class="panel">
        <FileCard
          locale={locale}
          file={file}
          label={format.toUpperCase()}
          onReset={() => {
            setFile(null);
            setReport(null);
            setResult(null);
            setAi(null);
            aiHandle?.cancel();
          }}
        />
        {format && !accepted && <div class="notice notice--danger">{t('err.WRONG_FORMAT')} (EPUB, TXT, Markdown)</div>}
        {err && <ErrorNotice locale={locale} code={err.code} message={err.message} />}
      </div>

      {accepted && !report && !busy && (
        <div class="panel">
          <div class="options">
            <LanguageSelect locale={locale} value={language} onChange={setLanguage} />
          </div>
          <fieldset style="border:0;padding:0;margin:0 0 1rem">
            <legend class="label" style="margin-bottom:0.4rem">{locale === 'tr' ? 'İsteğe bağlı kurallar' : 'Optional rules'}</legend>
            {OPT_IN.filter((r) => isEpub || !['soft-hyphen', 'spaces'].includes(r)).map((r) => (
              <label class="check" key={r}>
                <input type="checkbox" checked={enable.includes(r)} onChange={(e) => setEnable((x) => ((e.target as HTMLInputElement).checked ? [...x, r] : x.filter((y) => y !== r)))} />
                <span>{ruleName(r)}</span>
              </label>
            ))}
          </fieldset>
          <WhereBadge locale={locale} where="browser" />
          <div class="actions" style="margin-top:1.25rem">
            <button class="btn btn--accent" type="button" onClick={() => void analyse()}>
              {t('run.start')}
            </button>
          </div>
        </div>
      )}

      {busy && (
        <Loading locale={locale} label={busy.label}>
          <Progress locale={locale} started={busy.started} stages={[{ key: 'x', label: busy.label, state: 'active' }]} onCancel={aiHandle ? () => aiHandle.cancel() : undefined} />
        </Loading>
      )}

      {report && !busy && (
        <div class="panel">
          <div class="result-head">
            <h2 style="font-size:1.3rem;margin:0">{t('res.title')}</h2>
            <span class="hint">{t('res.summary', { applied: report.applied, proposed: report.proposed })}</span>
          </div>
          {report.changes.length === 0 ? (
            <p class="hint" style="margin-top:1rem">{t('res.none')}</p>
          ) : (
            <>
              <div class="toolbar" style="margin-top:1rem">
                <label class="field" style="margin:0;min-width:240px">
                  <span>{t('res.filterRule')}</span>
                  <select value={rule} onChange={(e) => setRule((e.target as HTMLSelectElement).value)}>
                    <option value="">
                      {t('val.all')} ({report.changes.length})
                    </option>
                    {Object.entries(report.byRule).map(([r, n]) => (
                      <option key={r} value={r}>
                        {ruleName(r)} ({n})
                      </option>
                    ))}
                  </select>
                </label>
                <button class="btn btn--ghost btn--small" type="button" onClick={() => setOn({ ...on, ...Object.fromEntries(shown.map((c) => [c.id, true])) })}>
                  {t('res.acceptAll')}
                </button>
                <button class="btn btn--ghost btn--small" type="button" onClick={() => setOn({ ...on, ...Object.fromEntries(shown.map((c) => [c.id, false])) })}>
                  {t('res.rejectAll')}
                </button>
              </div>
              <ul class="changes">
                {shown.slice(0, 500).map((c) => (
                  <li key={c.id} data-on={!!on[c.id]}>
                    <div>
                      <div class="ctx">
                        <Marked change={c} />
                      </div>
                      <div class="meta">
                        <span class={`tag ${c.risk === 'safe' ? 'tag--ok' : 'tag--warning'}`}>{c.risk === 'safe' ? t('res.safe') : t('res.review')}</span> {ruleName(c.rule)} · {Math.round(c.confidence * 100)}%{c.file ? ` · ${c.file}` : ''}
                      </div>
                    </div>
                    <label class="check" style="margin:0">
                      <input type="checkbox" checked={!!on[c.id]} onChange={(e) => setOn({ ...on, [c.id]: (e.target as HTMLInputElement).checked })} />
                      <span>{t('res.accept')}</span>
                    </label>
                  </li>
                ))}
              </ul>
              {shown.length > 500 && <p class="hint">+{shown.length - 500}</p>}
              <div class="actions" style="margin-top:1rem">
                <button class="btn btn--accent" type="button" onClick={applyChoices}>
                  {t('res.apply')}
                </button>
              </div>
            </>
          )}
          {report.validation && report.validation.newErrors.length > 0 && (
            <div class="notice notice--warn">
              {report.validation.newErrors.map((e, i) => (
                <div key={i}>{e}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {result && !busy && (
        <div class="panel">
          <div class="actions">
            <button class="btn btn--file" type="button" onClick={() => download(result.bytes, result.fileName, result.mediaType)}>
              {t('result.download', { name: result.fileName })}
            </button>
            {isEpub && (
              <button class="btn btn--ghost" type="button" onClick={() => void openIn({ bytes: result.bytes, fileName: result.fileName, size: result.bytes.length }, localePath(locale, 'epub-reader'))}>
                {t('result.openReader')}
              </button>
            )}
          </div>
        </div>
      )}

      {!STATIC && report && !busy && isEpub && (
        <div class="panel">
          <h2 style="font-size:1.2rem">{t('res.ai')}</h2>
          {!aiCfg ? (
            <p class="hint">
              {t('res.aiOff')} {health ? t('res.aiUnavailable') : t('where.serverOff').split(';')[0]}
            </p>
          ) : !ai ? (
            <div>
              <p class="hint">{t('res.aiNote')}</p>
              <label class="check">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent((e.target as HTMLInputElement).checked)} />
                <span>{t('res.aiConsent', { provider: `${aiCfg.provider} · ${aiCfg.model}` })}</span>
              </label>
              <WhereBadge locale={locale} where="server" ttlMs={health?.limits.resultTtlMs} />
              <div class="actions" style="margin-top:1rem">
                <button class="btn btn--ghost" type="button" disabled={!consent || !result} onClick={askAi}>
                  {t('res.aiRun')}
                </button>
              </div>
            </div>
          ) : (
            <div>
              <p class="hint">
                {ai.proposals.length} / {ai.sent} · {t('res.aiRejected', { n: ai.rejected })}
              </p>
              <ul class="changes">
                {ai.proposals.map((p) => (
                  <li key={p.id} data-on={!!aiOn[p.id]}>
                    <div class="ctx">
                      <AiMarked p={p} />
                    </div>
                    <label class="check" style="margin:0">
                      <input type="checkbox" checked={!!aiOn[p.id]} onChange={(e) => setAiOn({ ...aiOn, [p.id]: (e.target as HTMLInputElement).checked })} />
                      <span>{t('res.accept')}</span>
                    </label>
                  </li>
                ))}
              </ul>
              <div class="actions" style="margin-top:1rem">
                <button class="btn btn--accent" type="button" disabled={!Object.values(aiOn).some(Boolean)} onClick={() => void applyAi()}>
                  {t('res.apply')}
                </button>
                <button class="btn btn--ghost" type="button" onClick={() => setAi(null)}>
                  {t('res.rejectAll')}
                </button>
              </div>
              <p class="hint" style="margin-top:0.5rem">
                {locale === 'tr' ? 'Yapay zekâ önerilerini uygulamak kitabı yapısından yeniden oluşturur; özel CSS sadeleşebilir.' : 'Applying AI suggestions rebuilds the book from its structure; custom styling may be simplified.'}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
