export type Severity = 'critical' | 'error' | 'warning' | 'info';

export type Category = 'container' | 'package' | 'navigation' | 'content' | 'style' | 'media' | 'accessibility' | 'security' | 'compatibility';

export interface Finding {
  /** Stable LibrePub check code, e.g. "OPF-014". */
  code: string;
  severity: Severity;
  category: Category;
  message: string;
  path?: string;
  line?: number;
  column?: number;
  /** Id of the repair that can fix this finding, if any. */
  fix?: string;
  /** Extra data for the repairer (ids, hrefs…). */
  data?: Record<string, unknown>;
}

export interface ValidationStats {
  files: number;
  bytes: number;
  contentDocuments: number;
  images: number;
  stylesheets: number;
  fonts: number;
  spineItems: number;
  tocEntries: number;
  words: number;
}

export interface ValidationReport {
  /** No critical or error findings. */
  valid: boolean;
  version: string | null;
  title: string | null;
  findings: Finding[];
  counts: Record<Severity, number>;
  stats: ValidationStats;
  drm: { protected: boolean; scheme?: string };
  /** Milliseconds spent. */
  elapsed: number;
}

export function countFindings(findings: Finding[]): Record<Severity, number> {
  const c: Record<Severity, number> = { critical: 0, error: 0, warning: 0, info: 0 };
  for (const f of findings) c[f.severity]++;
  return c;
}

export const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, error: 1, warning: 2, info: 3 };
