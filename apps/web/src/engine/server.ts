/**
 * Client for the LibrePub server API (packages/server). Used only for work
 * the browser cannot do well: OCR, AI restoration and very large files.
 */
import { EngineError, type RunHandle } from './client';
import type { FileOutput } from './protocol';

export const STATIC = import.meta.env.PUBLIC_LIBREPUB_STATIC === '1';
export const API_BASE: string = (import.meta.env.PUBLIC_LIBREPUB_API as string | undefined) ?? '/api';

export interface ServerHealth {
  ok: boolean;
  version: string;
  engines: { tesseract: string | null; ai: { provider: string; model: string } | null };
  limits: { maxUploadBytes: number; jobTimeoutMs: number; perClientJobs: number; resultTtlMs: number };
}

export interface JobView {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  stage: string;
  progress: { done: number; total: number } | null;
  position: number | null;
  error: { code: string; message: string } | null;
  result: { fileName: string; mediaType: string; size: number } | null;
  report: unknown;
  expiresAt: string | null;
}

let healthPromise: Promise<ServerHealth | null> | null = null;

/** Health of the server, or null when it is not reachable (cached per page). */
export function serverHealth(): Promise<ServerHealth | null> {
  if (STATIC) return Promise.resolve(null);
  healthPromise ??= (async () => {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 4000);
      const r = await fetch(`${API_BASE}/health`, { signal: ctl.signal, credentials: 'omit' });
      clearTimeout(timer);
      if (!r.ok) return null;
      const h = (await r.json()) as ServerHealth;
      return h?.ok ? h : null;
    } catch {
      return null;
    }
  })();
  return healthPromise;
}

export interface ServerProgress {
  (stage: string, done?: number, total?: number, position?: number | null): void;
}

export interface ServerResult {
  output?: FileOutput;
  report: unknown;
  expiresAt: string | null;
}

/** Upload a file, follow the job with server-sent events, download the result. */
export function runOnServer(file: { bytes: Uint8Array; fileName: string }, operation: string, options: Record<string, unknown>, onProgress: ServerProgress): RunHandle<ServerResult> {
  let job: { id: string; token: string } | null = null;
  let xhr: XMLHttpRequest | null = null;
  let events: EventSource | null = null;
  let cancelled = false;
  let rejectRun: (e: unknown) => void = () => {};

  const promise = new Promise<ServerResult>((resolve, reject) => {
    rejectRun = reject;
    const form = new FormData();
    form.append('operation', operation);
    form.append('options', JSON.stringify(options));
    form.append('file', new Blob([file.bytes as BlobPart]), file.fileName);
    xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/jobs`);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => onProgress('uploading', e.loaded, e.lengthComputable ? e.total : undefined);
    xhr.onerror = () => reject(new EngineError('NETWORK', 'The server could not be reached.'));
    xhr.onload = () => {
      const body = xhr!.response as { id?: string; token?: string; error?: string; message?: string } | null;
      if (xhr!.status !== 202 || !body?.id || !body.token) {
        reject(new EngineError(body?.error ?? 'FAILED', body?.message ?? `The server answered ${xhr!.status}.`));
        return;
      }
      job = { id: body.id, token: body.token };
      if (cancelled) return void cancelJob();
      onProgress('waiting');
      const url = `${API_BASE}/jobs/${encodeURIComponent(job.id)}/events?token=${encodeURIComponent(job.token)}`;
      events = new EventSource(url);
      events.addEventListener('job', async (ev) => {
        const v = JSON.parse((ev as MessageEvent<string>).data) as JobView;
        if (v.status === 'queued') onProgress('waiting', undefined, undefined, v.position);
        else if (v.status === 'running') onProgress(v.stage || 'running', v.progress?.done, v.progress?.total);
        else {
          events?.close();
          if (v.status === 'failed') reject(new EngineError(v.error?.code ?? 'FAILED', v.error?.message ?? 'The job failed.'));
          else if (v.status === 'cancelled') reject(new EngineError('CANCELLED', 'Cancelled'));
          else {
            try {
              let output: FileOutput | undefined;
              if (v.result) {
                onProgress('downloading');
                const r = await fetch(`${API_BASE}/jobs/${encodeURIComponent(job!.id)}/result`, { headers: { authorization: `Bearer ${job!.token}` }, credentials: 'omit' });
                if (!r.ok) throw new EngineError('FAILED', `Download failed (${r.status}).`);
                output = { bytes: new Uint8Array(await r.arrayBuffer()), fileName: v.result.fileName, mediaType: v.result.mediaType };
                // The copy on the server is no longer needed.
                void fetch(`${API_BASE}/jobs/${encodeURIComponent(job!.id)}`, { method: 'DELETE', headers: { authorization: `Bearer ${job!.token}` }, credentials: 'omit' }).catch(() => {});
              }
              resolve({ output, report: v.report, expiresAt: v.expiresAt });
            } catch (e) {
              reject(e);
            }
          }
        }
      });
      events.onerror = () => {
        if (events?.readyState === EventSource.CLOSED) reject(new EngineError('NETWORK', 'The connection to the server was lost.'));
      };
    };
    xhr.send(form);
  });

  function cancelJob() {
    if (!job) return;
    void fetch(`${API_BASE}/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE', headers: { authorization: `Bearer ${job.token}` }, credentials: 'omit' }).catch(() => {});
  }

  return {
    promise,
    cancel: () => {
      cancelled = true;
      xhr?.abort();
      events?.close();
      cancelJob();
      rejectRun(new EngineError('CANCELLED', 'Cancelled'));
    },
  };
}
