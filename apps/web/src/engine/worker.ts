/// <reference lib="webworker" />
/**
 * The engine worker: runs @librepub/core off the main thread so the page
 * never freezes. Files arrive as transferred bytes and results go back the
 * same way; nothing here touches the network except loading LibrePub's own
 * static assets (fonts, pdf.js data).
 */
// pdf.js runs its parser in this worker instead of spawning another one.
import { browserOcr } from './browser-ocr';
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import {
  analyzePdf,
  applyAiProposals,
  buildEpub,
  convertBook,
  detectFormat,
  epubToIr,
  manifestById,
  modernizeEpub,
  openEpub,
  readZip,
  optimizeEpub,
  planRepairs,
  repairEpub,
  restoreEpub,
  restoreText,
  suggestActions,
  targetsFor,
  validateEpubBytes,
  writeMetadata,
  decodeUtf8,
  encodeUtf8,
  type PdfFonts,
} from '@librepub/core';
import regularUrl from '@expo-google-fonts/literata/400Regular/Literata_400Regular.ttf?url';
import italicUrl from '@expo-google-fonts/literata/400Regular_Italic/Literata_400Regular_Italic.ttf?url';
import boldUrl from '@expo-google-fonts/literata/700Bold/Literata_700Bold.ttf?url';
import boldItalicUrl from '@expo-google-fonts/literata/700Bold_Italic/Literata_700Bold_Italic.ttf?url';
import type { DetectResult, Incoming, MetadataRead, Outgoing, Request, WorkerResult } from './protocol';
import { errorCode, outputName } from './names';

declare const self: DedicatedWorkerGlobalScope;

const pdfAssets = () => ({
  standardFontDataUrl: new URL('/pdfjs/standard_fonts/', self.location.origin).href,
  cMapUrl: new URL('/pdfjs/cmaps/', self.location.origin).href,
});

let fonts: Promise<PdfFonts> | null = null;
function bookFonts(): Promise<PdfFonts> {
  fonts ??= (async () => {
    const get = async (u: string) => new Uint8Array(await (await fetch(u)).arrayBuffer());
    const [regular, italic, bold, boldItalic] = await Promise.all([get(regularUrl), get(italicUrl), get(boldUrl), get(boldItalicUrl)]);
    return { regular, italic, bold, boldItalic };
  })();
  return fonts;
}

const EPUB = 'application/epub+zip';
const isEpub = (f: string) => f === 'epub' || f === 'kepub';

async function handle(req: Request, progress: (stage: string, done?: number, total?: number) => void): Promise<unknown> {
  switch (req.op) {
    case 'readerFiles': {
      const zip = readZip(req.bytes);
      const files: [string, Uint8Array][] = [];
      for (const entry of zip.entries) if (entry.data) files.push([entry.name, entry.data]);
      return { files };
    }
    case 'detect': {
      progress('detecting');
      const detected = detectFormat(req.bytes, req.fileName);
      const r: DetectResult = { detected, suggestions: suggestActions(detected), targets: detected.supported ? targetsFor(detected.format) : [] };
      if (isEpub(detected.format)) {
        try {
          // A preview only needs the package and protection metadata.
          if (req.preview) {
            const b = openEpub(req.bytes, { filter: path => /^(?:META-INF\/)|\.opf$/i.test(path) });
            r.epub = { title: b.metadata.title ?? '', version: b.version, drm: b.drm, pendingRisky: [] };
            return r;
          }
          const report = validateEpubBytes(req.bytes, { fast: true });
          const pendingRisky = planRepairs(report).filter((p) => p.risk === 'risky');
          // Safe repairs can uncover more problems (a chapter found once a path's
          // letter case is fixed): a safe dry run lists every repair that needs
          // approval before the user starts, not after.
          if (req.repair && !report.drm.protected && req.bytes.length <= 60 * 1024 * 1024) {
            const dry = repairEpub(req.bytes);
            for (const p of dry.pending) if (!pendingRisky.some((x) => x.id === p.id)) pendingRisky.push(p);
          }
          r.epub = { title: report.title ?? '', version: report.version ?? '', drm: report.drm, pendingRisky };
        } catch {
          /* unreadable books are reported by the tool itself */
        }
      } else if (detected.format === 'pdf') {
        try {
          const a = await analyzePdf(req.bytes, { ...pdfAssets(), maxPages: 40 });
          r.pdf = { pages: a.pages, kind: a.kind, pagesNeedingOcr: a.pagesNeedingOcr, recommendation: a.recommendation, encrypted: a.encrypted, copyAllowed: a.copyAllowed };
        } catch {
          /* reported when the conversion runs */
        }
      }
      return r;
    }
    case 'validate': {
      progress('validating');
      return { report: validateEpubBytes(req.bytes) } satisfies WorkerResult;
    }
    case 'repair': {
      progress('repairing');
      const r = repairEpub(req.bytes, { approve: req.args.approve.length ? req.args.approve : 'safe' });
      let bytes = r.bytes;
      let modernized: unknown = null;
      if (req.args.modernize) {
        progress('packaging');
        const m = modernizeEpub(bytes);
        bytes = m.bytes;
        modernized = { fromVersion: m.fromVersion, toVersion: m.toVersion, changes: m.changes, after: m.after.counts };
      }
      const { bytes: _b, ...report } = r;
      return { output: { bytes, fileName: outputName(req.fileName, 'repaired', 'epub'), mediaType: EPUB }, report: { ...report, modernized } } satisfies WorkerResult;
    }
    case 'modernize': {
      progress('repairing');
      const m = modernizeEpub(req.bytes);
      const { bytes, ...report } = m;
      return { output: { bytes, fileName: outputName(req.fileName, 'epub3', 'epub'), mediaType: EPUB }, report } satisfies WorkerResult;
    }
    case 'optimize': {
      progress('optimizing');
      const r = await optimizeEpub(req.bytes, req.args);
      const { bytes, ...report } = r;
      return { output: { bytes, fileName: outputName(req.fileName, 'optimized', 'epub'), mediaType: EPUB }, report } satisfies WorkerResult;
    }
    case 'convert': {
      const a = req.args;
      progress('converting');
      let pages = 0;
      const local = a.ocr ? browserOcr(a.language, n => progress('ocr', n, pages)) : null;
      try {
        const r = await convertBook(req.bytes, a.to as never, {
          fileName: a.fileName,
          language: a.language || undefined,
          restore: a.restore || undefined,
          pdf: { ...pdfAssets(), novel: a.novel, password: a.password, ocr: local?.recognize, ocrDpi: 200,
            onProgress: (d, t) => { pages = t; progress('converting', d, t); } },
          typeset: a.to === 'pdf' ? { fonts: await bookFonts(), pageSize: a.pageSize } : undefined,
        });
        const { bytes, ...report } = r;
        const ext = r.fileName.endsWith('.kepub.epub') ? 'kepub.epub' : r.fileName.split('.').pop()!;
        return { output: { bytes, fileName: outputName(a.fileName, '', ext), mediaType: r.mediaType }, report } satisfies WorkerResult;
      } finally { local?.close(); }
    }
    case 'restore': {
      progress('restoring');
      const { format, ...opts } = req.args;
      if (isEpub(format)) {
        const r = restoreEpub(req.bytes, opts);
        const { bytes, ...report } = r;
        return { output: { bytes, fileName: outputName(req.fileName, 'restored', 'epub'), mediaType: EPUB }, report } satisfies WorkerResult;
      }
      const r = restoreText(decodeUtf8(req.bytes), opts);
      const { text, ...report } = r;
      const ext = format === 'markdown' ? 'md' : 'txt';
      return { output: { bytes: encodeUtf8(text), fileName: outputName(req.fileName, 'restored', ext), mediaType: 'text/plain; charset=utf-8' }, report } satisfies WorkerResult;
    }
    case 'applyAi': {
      progress('restoring');
      const book = epubToIr(req.bytes);
      const r = applyAiProposals(book, req.proposals, req.accepted);
      const bytes = buildEpub(r.book).toZip();
      return { output: { bytes, fileName: outputName(req.fileName, 'restored', 'epub'), mediaType: EPUB }, report: { applied: r.applied, skipped: r.skipped } } satisfies WorkerResult;
    }
    case 'metadataRead': {
      const book = openEpub(req.bytes);
      const item = book.metadata.coverImageId ? manifestById(book, book.metadata.coverImageId) : undefined;
      const data = item?.path ? book.container.get(item.path) : undefined;
      const isbn = book.metadata.identifiers.find((i) => i.scheme === 'isbn')?.value ?? null;
      return { metadata: book.metadata, version: book.version, cover: data && item ? { bytes: data, mediaType: item.mediaType } : null, isbn } satisfies MetadataRead;
    }
    case 'metadataWrite': {
      progress('packaging');
      const book = openEpub(req.bytes);
      if (book.drm.protected) throw Object.assign(new Error('This book is protected by DRM.'), { name: 'DrmProtectedError' });
      const r = writeMetadata(book, req.edit);
      const bytes = book.container.toZip();
      return { output: { bytes, fileName: outputName(req.fileName, 'edited', 'epub'), mediaType: EPUB }, report: r } satisfies WorkerResult;
    }
  }
}

function transferables(v: unknown): Transferable[] {
  const out: Transferable[] = [];
  const o = v as { output?: { bytes?: Uint8Array }; cover?: { bytes?: Uint8Array } } | null;
  if (o?.output?.bytes) out.push(o.output.bytes.buffer as ArrayBuffer);
  if (o?.cover?.bytes) out.push(o.cover.bytes.buffer as ArrayBuffer);
  return out.filter((b, i, a) => a.indexOf(b) === i);
}

self.onmessage = async (e: MessageEvent<Incoming>) => {
  const { id, req } = e.data;
  const post = (m: Outgoing, t: Transferable[] = []) => self.postMessage(m, t);
  try {
    const value = await handle(req, (stage, done, total) => post({ id, type: 'progress', stage, done, total }));
    const transfers = req.op === 'readerFiles'
      ? Array.from(new Set((value as { files: [string, Uint8Array][] }).files.map(([, data]) => data.buffer as ArrayBuffer)))
      : transferables(value);
    post({ id, type: 'result', value }, transfers);
  } catch (err) {
    const { code, message } = errorCode(err);
    post({ id, type: 'error', code, message });
  }
};
