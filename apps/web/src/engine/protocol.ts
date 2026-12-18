/** Messages between the page and the engine worker. */
import type { DetectedFormat, SuggestedAction, ValidationReport, RepairPlanItem, Metadata, MetadataEdit, RestoreOptions, OptimizeOptions, DeviceProfile, PageSizeName, AiProposal } from '@librepub/core';

export interface FileOutput {
  bytes: Uint8Array;
  fileName: string;
  mediaType: string;
}

export interface DetectResult {
  detected: DetectedFormat;
  suggestions: SuggestedAction[];
  targets: string[];
  /** For EPUBs: validation preview so tools can show what will be repaired. */
  epub?: { title: string; version: string; drm: { protected: boolean; scheme?: string }; pendingRisky: RepairPlanItem[] };
  /** For PDFs: whether OCR is recommended. */
  pdf?: { pages: number; kind: string; pagesNeedingOcr: number[]; recommendation: string; encrypted: boolean; copyAllowed: boolean };
}

export interface ConvertArgs {
  novel?: boolean;
  ocr?: boolean;
  to: string;
  fileName: string;
  language?: string;
  restore?: boolean;
  pageSize?: PageSizeName;
  password?: string;
}

export interface RepairArgs {
  approve: string[];
  modernize: boolean;
}

export interface OptimizeArgs extends Pick<OptimizeOptions, 'removeUnusedResources' | 'removeUnusedCssRules' | 'removeFonts'> {
  profile: DeviceProfile;
}

export interface MetadataRead {
  metadata: Metadata;
  version: string;
  cover: { bytes: Uint8Array; mediaType: string } | null;
  isbn: string | null;
}

export type Request =
  | { op: 'readerFiles'; bytes: Uint8Array }
  | { op: 'detect'; preview?: boolean; repair?: boolean; bytes: Uint8Array; fileName: string }
  | { op: 'validate'; bytes: Uint8Array }
  | { op: 'repair'; bytes: Uint8Array; fileName: string; args: RepairArgs }
  | { op: 'optimize'; bytes: Uint8Array; fileName: string; args: OptimizeArgs }
  | { op: 'convert'; bytes: Uint8Array; args: ConvertArgs }
  | { op: 'modernize'; bytes: Uint8Array; fileName: string }
  | { op: 'restore'; bytes: Uint8Array; fileName: string; args: RestoreOptions & { format: string } }
  | { op: 'applyAi'; bytes: Uint8Array; fileName: string; proposals: AiProposal[]; accepted: string[] }
  | { op: 'metadataRead'; bytes: Uint8Array }
  | { op: 'metadataWrite'; bytes: Uint8Array; fileName: string; edit: MetadataEdit };

export interface WorkerResult {
  output?: FileOutput;
  report?: unknown;
}

export type Incoming = { id: number; req: Request };
export type Outgoing =
  | { id: number; type: 'progress'; stage: string; done?: number; total?: number }
  | { id: number; type: 'result'; value: unknown }
  | { id: number; type: 'error'; code: string; message: string };

export type { ValidationReport };
