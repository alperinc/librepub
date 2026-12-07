/**
 * One entry point for running a tool, in the browser engine or on the
 * server, with the same progress reporting either way.
 */
import { runEngine, type RunHandle } from '../engine/client';
import { runOnServer } from '../engine/server';
import type { ConvertArgs, FileOutput, OptimizeArgs, RepairArgs, WorkerResult } from '../engine/protocol';
import type { Where } from '../engine/where';
import type { LoadedFile } from './files';

export type JobSpec =
  | { op: 'validate' }
  | { op: 'repair'; args: RepairArgs }
  | { op: 'optimize'; args: OptimizeArgs }
  | { op: 'convert'; args: Omit<ConvertArgs, 'fileName'> & { ocr?: boolean } };

export interface JobProgress {
  stage: string;
  done?: number;
  total?: number;
  position?: number | null;
}

export interface JobOutcome {
  output?: FileOutput;
  report: unknown;
  where: Where;
}

export function startJob(file: LoadedFile, spec: JobSpec, where: Where, onProgress: (p: JobProgress) => void): RunHandle<JobOutcome> {
  if (where === 'server') {
    const options: Record<string, unknown> =
      spec.op === 'convert'
        ? { to: spec.args.to, language: spec.args.language || undefined, ocr: spec.args.ocr || undefined, restore: spec.args.restore || undefined, pageSize: spec.args.pageSize }
        : spec.op === 'repair'
          ? { approve: spec.args.approve.length ? spec.args.approve : undefined }
          : spec.op === 'optimize'
            ? { ...spec.args }
            : {};
    const h = runOnServer(file, spec.op, options, (stage, done, total, position) => onProgress({ stage, done, total, position }));
    return { cancel: h.cancel, promise: h.promise.then((r) => ({ output: r.output, report: r.report, where })) };
  }
  const progress = (stage: string, done?: number, total?: number) => onProgress({ stage, done, total });
  let h: RunHandle<WorkerResult>;
  switch (spec.op) {
    case 'validate':
      h = runEngine({ op: 'validate', bytes: file.bytes }, progress);
      break;
    case 'repair':
      h = runEngine({ op: 'repair', bytes: file.bytes, fileName: file.fileName, args: spec.args }, progress);
      break;
    case 'optimize':
      h = runEngine({ op: 'optimize', bytes: file.bytes, fileName: file.fileName, args: spec.args }, progress);
      break;
    case 'convert': {
      const { ocr: _ocr, ...args } = spec.args;
      h = runEngine({ op: 'convert', bytes: file.bytes, args: { ...args, fileName: file.fileName } }, progress);
      break;
    }
  }
  return { cancel: h.cancel, promise: h.promise.then((r) => ({ output: r.output, report: r.report, where })) };
}

/** Stage keys, in order, for the progress list. */
export function stagesFor(op: JobSpec['op'], where: Where): string[] {
  const work = { validate: 'validating', repair: 'repairing', optimize: 'optimizing', convert: 'converting' }[op];
  return where === 'server' ? ['uploading', 'waiting', work, 'downloading'] : ['reading', work, 'packaging'];
}

/** Map a server stage name (free text) or engine stage onto our stage keys. */
export function normaliseStage(op: JobSpec['op'], stage: string): string {
  if (['uploading', 'waiting', 'downloading', 'reading', 'packaging', 'detecting'].includes(stage)) return stage;
  return { validate: 'validating', repair: 'repairing', optimize: 'optimizing', convert: 'converting' }[op];
}
