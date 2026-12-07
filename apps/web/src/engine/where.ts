/**
 * Decides where a job runs. The browser is the default; the server is used
 * only when the work needs it (OCR, AI) or the file is too big for a
 * comfortable in-browser run, and only if the server is reachable.
 */
export type Where = 'browser' | 'server';

/** Above this size, PDFs are better processed on the server when it is available. */
export const BROWSER_PDF_LIMIT = 80 * 1024 * 1024;
/** Above this size, anything is better processed on the server. */
export const BROWSER_LIMIT = 250 * 1024 * 1024;

export interface WhereInput {
  op: string;
  format: string;
  size: number;
  ocr?: boolean;
  serverAvailable: boolean;
  serverHasOcr?: boolean;
  serverMaxUpload?: number;
}

export interface WhereDecision {
  /** Where it will run, or null when it cannot run anywhere right now. */
  where: Where | null;
  /** Whether the user may switch. */
  choice: Where[];
  reason: 'default' | 'needs-server' | 'large-file' | 'server-unavailable' | 'too-large-for-server';
}

export function decideWhere(i: WhereInput): WhereDecision {
  const fitsServer = i.serverAvailable && (!i.serverMaxUpload || i.size <= i.serverMaxUpload);
  const needsServer = i.op === 'ai-restore' || (i.ocr === true);
  if (needsServer) {
    if (!i.serverAvailable || (i.ocr && !i.serverHasOcr)) return { where: null, choice: [], reason: 'server-unavailable' };
    if (!fitsServer) return { where: null, choice: [], reason: 'too-large-for-server' };
    return { where: 'server', choice: ['server'], reason: 'needs-server' };
  }
  const serverOps = ['convert', 'validate', 'repair', 'optimize', 'restore'];
  const serverCan = fitsServer && serverOps.includes(i.op);
  const large = i.size > BROWSER_LIMIT || (i.format === 'pdf' && i.size > BROWSER_PDF_LIMIT);
  if (large && serverCan) return { where: 'server', choice: ['server', 'browser'], reason: 'large-file' };
  return { where: 'browser', choice: serverCan ? ['browser', 'server'] : ['browser'], reason: i.serverAvailable ? 'default' : 'server-unavailable' };
}
