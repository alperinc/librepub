/**
 * Optional AI-assisted restoration. Off by default and never automatic:
 *
 *  - nothing is sent unless the caller passes `consent: true` (the UI asks
 *    first and shows which paragraphs go to which service);
 *  - only paragraphs that look damaged are sent, one per request, without
 *    titles, authors or other metadata;
 *  - every answer must pass guardrails: length within ±10 %, at most 15 %
 *    edited characters, standalone numbers unchanged, no words added or
 *    removed, no word rewritten beyond recognition, no markup or new lines;
 *  - answers that pass become word-level proposals; the user accepts or
 *    rejects each one and `applyAiProposals` applies only those.
 *
 * Providers: OpenAI-compatible chat completions (OpenAI, Qwen through
 * DashScope's compatible mode, vLLM, LM Studio, llama.cpp server…) and
 * Ollama's native chat API. `fetch` is injectable; the server wraps it with
 * its SSRF guard.
 */
import type { BookDoc, Block, Inline } from '../doc/model.js';
import { inlineText } from '../doc/model.js';
import { assessText } from './quality.js';
import { diffText, levenshtein, tokenize, type Hunk } from './diff.js';
import { detectLanguage } from '../text/lang-detect.js';

export type AiProviderKind = 'openai' | 'qwen' | 'ollama';

export interface AiProviderConfig {
  kind: AiProviderKind;
  /** API base URL; defaults in AI_BASE_URLS. */
  baseUrl?: string;
  /** Model name as the service knows it. Required: LibrePub does not pick one for you. */
  model: string;
  apiKey?: string;
  /** Per-request timeout in ms (default 60 000). */
  timeoutMs?: number;
  /** Sampling temperature (default 0). */
  temperature?: number;
}

export const AI_BASE_URLS: Record<AiProviderKind, string> = {
  openai: 'https://api.openai.com/v1',
  qwen: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  ollama: 'http://localhost:11434',
};

export class AiConsentError extends Error {
  constructor() {
    super('AI restoration needs the user’s explicit consent before any text is sent.');
    this.name = 'AiConsentError';
  }
}

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}

/** True for endpoints on this machine (text does not leave it). */
export function isLocalEndpoint(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
  } catch {
    return false;
  }
}

export function providerEndpoint(cfg: AiProviderConfig): string {
  const base = (cfg.baseUrl ?? AI_BASE_URLS[cfg.kind]).replace(/\/+$/, '');
  return cfg.kind === 'ollama' ? `${base}/api/chat` : `${base}/chat/completions`;
}

// ---------------------------------------------------------------------------
// Selection

export interface AiCandidate {
  /** "ai:<chapter>:<block path>" */
  id: string;
  chapter: number;
  block: string;
  text: string;
  score: number;
  reasons: string[];
}

export interface AiSelectOptions {
  language?: string;
  /** Minimum damage score (0–1, default 0.12). */
  threshold?: number;
  /** At most this many paragraphs, worst first (default 200). */
  max?: number;
  /** Exactly these candidate ids, whatever their score. */
  only?: string[];
}

type TextBlock = Extract<Block, { t: 'p' } | { t: 'h' }>;

function textBlocks(blocks: Block[], path: string, out: { path: string; block: TextBlock }[] = []): { path: string; block: TextBlock }[] {
  blocks.forEach((b, i) => {
    const p = path ? `${path}.${i}` : String(i);
    if (b.t === 'p' || b.t === 'h') out.push({ path: p, block: b });
    else if (b.t === 'quote' || b.t === 'div') textBlocks(b.c, p, out);
    else if (b.t === 'list') b.items.forEach((it, k) => textBlocks(it, `${p}.${k}`, out));
  });
  return out;
}

function allTextBlocks(book: BookDoc): { chapter: number; path: string; block: TextBlock }[] {
  return book.chapters.flatMap((ch, ci) => {
    const list = textBlocks(ch.blocks, '');
    ch.notes.forEach((n, ni) => textBlocks(n.c, `n${ni}`, list));
    return list.map((x) => ({ chapter: ci, ...x }));
  });
}

function bookLanguage(book: BookDoc, explicit?: string): string {
  const declared = book.meta.language && book.meta.language !== 'und' ? book.meta.language : '';
  const sample = () => allTextBlocks(book).slice(0, 200).map((b) => inlineText(b.block.c)).join('\n');
  return (explicit || declared || detectLanguage(sample())?.language || 'en').split('-')[0].toLowerCase();
}

/** Paragraphs worth sending, with the reasons — shown to the user before asking for consent. Sends nothing. */
export function selectAiCandidates(book: BookDoc, opts: AiSelectOptions = {}): AiCandidate[] {
  const lang = bookLanguage(book, opts.language);
  const only = opts.only ? new Set(opts.only) : null;
  const all: AiCandidate[] = [];
  for (const { chapter, path, block } of allTextBlocks(book)) {
    const id = `ai:${chapter}:${path}`;
    const text = inlineText(block.c);
    if (only && !only.has(id)) continue;
    if (!only && (text.trim().length < 20 || text.length > 4000)) continue;
    const q = assessText(text, lang);
    if (!only && q.score < (opts.threshold ?? 0.12)) continue;
    all.push({ id, chapter, block: path, text, score: q.score, reasons: q.reasons });
  }
  const max = opts.max ?? 200;
  if (all.length <= max) return all;
  const keep = new Set([...all].sort((a, b) => b.score - a.score).slice(0, max));
  return all.filter((c) => keep.has(c));
}

// ---------------------------------------------------------------------------
// Prompt and answer

const LANGUAGE_NAMES: Record<string, string> = { tr: 'Turkish', en: 'English', de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese', nl: 'Dutch' };

export function buildMessages(text: string, language: string): { role: 'system' | 'user'; content: string }[] {
  const name = LANGUAGE_NAMES[language] ?? language;
  const diacritics = language === 'tr' ? ' (ı/i, İ/I, ş/s, ğ/g, ç/c, ö/o, ü/u)' : '';
  const system = [
    `You correct OCR and character-encoding errors in single paragraphs of a book written in ${name}.`,
    'Rules:',
    `1. Fix only character-level recognition errors: wrong or missing diacritics${diacritics}, confused characters (rn/m, 0/O, 1/l), words broken apart or glued together, stray symbols.`,
    '2. Never add, remove, reorder, translate, modernise or paraphrase words.',
    '3. Keep punctuation, numbers, names and the author’s spelling unless they are clearly recognition errors.',
    '4. When unsure, keep the original text.',
    '5. Reply with the corrected paragraph only: no quotes, comments, explanations or Markdown.',
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: text },
  ];
}

/** Strip reasoning blocks, code fences and wrapping quotes the original did not have. */
export function cleanAnswer(raw: string, original: string): string {
  let s = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = /^```[\w-]*\n?([\s\S]*?)\n?```$/.exec(s);
  if (fence) s = fence[1].trim();
  const o = original.trim();
  for (const [open, close] of [['"', '"'], ['“', '”'], ['«', '»'], ['„', '“'], ["'", "'"]]) {
    if (s.length > 2 && s.startsWith(open) && s.endsWith(close) && !(o.startsWith(open) && o.endsWith(close))) {
      s = s.slice(open.length, s.length - close.length).trim();
      break;
    }
  }
  return s;
}

// ---------------------------------------------------------------------------
// Guardrails

export interface GuardrailOptions {
  /** Largest share of edited characters (default 0.15). */
  maxEditRatio?: number;
  minLengthRatio?: number;
  maxLengthRatio?: number;
}

export interface GuardrailResult {
  ok: boolean;
  reasons: string[];
  hunks: Hunk[];
  editRatio: number;
  lengthRatio: number;
}

const NUMBER_RE = /(?<![\p{L}\p{N}])\d+(?:[.,:/]\d+)*(?![\p{L}\p{N}])/gu;
const OCR_DIGITS: Record<string, string> = { O: '0', o: '0', D: '0', I: '1', l: '1', '|': '1', i: '1', S: '5', s: '5', B: '8', Z: '2', z: '2', g: '9', q: '9' };

function markup(s: string): boolean {
  return /\*\*|__|`|^#{1,6}\s|<\/?[a-z][^>]*>|\[[^\]]*\]\([^)]*\)/im.test(s);
}

/** Check a corrected paragraph against the original. */
export function checkGuardrails(before: string, after: string, opts: GuardrailOptions = {}): GuardrailResult {
  const reasons: string[] = [];
  const maxEdit = opts.maxEditRatio ?? 0.15;
  const lengthRatio = after.length / Math.max(1, before.length);
  if (!after.trim()) reasons.push('empty answer');
  if (before.length < 50 ? Math.abs(after.length - before.length) > 5 : lengthRatio < (opts.minLengthRatio ?? 0.9) || lengthRatio > (opts.maxLengthRatio ?? 1.1))
    reasons.push(`length changed by ${Math.round((lengthRatio - 1) * 100)}%`);
  if (/\n/.test(after) && !/\n/.test(before)) reasons.push('added line breaks');
  if (markup(after) && !markup(before)) reasons.push('added markup');

  // Standalone numbers must survive; a new one may only come from an OCR-garbled token ("19O5" → "1905").
  const nb = before.match(NUMBER_RE) ?? [];
  const na = after.match(NUMBER_RE) ?? [];
  const pool = [...nb];
  const garbled = new Set(
    (before.match(/[\p{L}\p{N}|]+/gu) ?? []).filter((t) => /\d/.test(t) && /\D/.test(t)).map((t) => [...t].map((c) => OCR_DIGITS[c] ?? c).join('')),
  );
  for (const n of na) {
    const i = pool.indexOf(n);
    if (i >= 0) pool.splice(i, 1);
    else if (!garbled.has(n)) reasons.push(`new number ${n}`);
  }
  if (pool.length) reasons.push(`numbers removed or changed: ${pool.join(', ')}`);

  const tokens = tokenize(before).length;
  const hunks = diffText(before, after, Math.max(10, Math.ceil(tokens * 0.6)));
  let dist = 0;
  if (!hunks) reasons.push('answer is too different from the original');
  else
    for (const h of hunks) {
      const bw = h.before.match(/[\p{L}\p{N}]+/gu) ?? [];
      const aw = h.after.match(/[\p{L}\p{N}]+/gu) ?? [];
      if (!bw.length && aw.length) reasons.push(`added words: “${h.after.trim()}”`);
      else if (bw.length && !aw.length) reasons.push(`removed words: “${h.before.trim()}”`);
      else if (bw.length) {
        // Recognition fixes keep a word's shape: few edits, about the same number of letters.
        const bj = bw.join('').toLocaleLowerCase();
        const aj = aw.join('').toLocaleLowerCase();
        const shrink = Math.abs([...bj].length - [...aj].length);
        if (levenshtein(bj, aj) / Math.max(bj.length, aj.length) > 0.4 || shrink > Math.max(2, Math.ceil(bj.length * 0.25)))
          reasons.push(`rewrote “${h.before.trim()}” as “${h.after.trim()}”`);
      }
      dist += levenshtein(h.before, h.after);
    }
  const editRatio = dist / Math.max(1, before.length);
  if (hunks && editRatio > maxEdit) reasons.push(`${Math.round(editRatio * 100)}% of the characters changed (limit ${Math.round(maxEdit * 100)}%)`);
  return { ok: reasons.length === 0, reasons, hunks: hunks ?? [], editRatio: Number(editRatio.toFixed(4)), lengthRatio: Number(lengthRatio.toFixed(4)) };
}

// ---------------------------------------------------------------------------
// Calling the service

type Message = { role: 'system' | 'user'; content: string };

function abortError(): Error {
  const e = new Error('Cancelled');
  e.name = 'AbortError';
  return e;
}

async function callProvider(cfg: AiProviderConfig, messages: Message[], fetchImpl: typeof fetch, signal?: AbortSignal): Promise<string> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs ?? 60_000);
  const onAbort = () => ctl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const temperature = cfg.temperature ?? 0;
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
    const body =
      cfg.kind === 'ollama'
        ? { model: cfg.model, messages, stream: false, options: { temperature } }
        : { model: cfg.model, messages, temperature };
    const res = await fetchImpl(providerEndpoint(cfg), { method: 'POST', headers, body: JSON.stringify(body), signal: ctl.signal, redirect: 'error' });
    if (!res.ok) throw new AiProviderError(`The AI service answered HTTP ${res.status}`, res.status);
    const data = (await res.json()) as { message?: { content?: unknown }; choices?: { message?: { content?: unknown } }[] };
    const content = cfg.kind === 'ollama' ? data?.message?.content : data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new AiProviderError('The AI service sent an answer without text');
    return content;
  } catch (e) {
    if (signal?.aborted) throw abortError();
    if (e instanceof AiProviderError) throw e;
    if (ctl.signal.aborted) throw new AiProviderError('The AI service did not answer in time');
    throw new AiProviderError(`Could not reach the AI service (${(e as Error).name})`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

// ---------------------------------------------------------------------------
// Restoration run

export interface AiRestoreOptions extends AiSelectOptions {
  provider: AiProviderConfig;
  /** Must be true: the user agreed to send the selected paragraphs to this provider. */
  consent: boolean;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  guardrails?: GuardrailOptions;
  onProgress?: (done: number, total: number) => void;
}

export interface AiHunk {
  /** "<proposal id>#<n>" */
  id: string;
  before: string;
  after: string;
  /** Character range in the paragraph text. */
  start: number;
  end: number;
}

export interface AiProposal {
  id: string;
  chapter: number;
  block: string;
  before: string;
  after: string;
  hunks: AiHunk[];
  score: number;
  editRatio: number;
}

export interface AiRestoreResult {
  proposals: AiProposal[];
  rejected: { id: string; chapter: number; block: string; reasons: string[] }[];
  /** Paragraphs the service returned unchanged. */
  unchanged: string[];
  /** Paragraphs sent. */
  sent: number;
  provider: AiProviderKind;
  model: string;
  endpoint: string;
  local: boolean;
}

/** Ask the configured service for corrections of damaged paragraphs. Returns proposals; changes nothing. */
export async function aiRestore(book: BookDoc, opts: AiRestoreOptions): Promise<AiRestoreResult> {
  if (opts.consent !== true) throw new AiConsentError();
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  if (!fetchImpl) throw new AiProviderError('No fetch implementation is available');
  if (!opts.provider.model) throw new AiProviderError('No model is configured');
  const lang = bookLanguage(book, opts.language);
  const candidates = selectAiCandidates(book, { ...opts, language: lang });
  const endpoint = providerEndpoint(opts.provider);
  const result: AiRestoreResult = { proposals: [], rejected: [], unchanged: [], sent: 0, provider: opts.provider.kind, model: opts.provider.model, endpoint, local: isLocalEndpoint(endpoint) };
  let failures = 0;
  for (const [i, c] of candidates.entries()) {
    if (opts.signal?.aborted) throw abortError();
    const trimmed = c.text.trim();
    const lead = c.text.length - c.text.trimStart().length;
    let answer: string;
    try {
      result.sent++;
      answer = cleanAnswer(await callProvider(opts.provider, buildMessages(trimmed, lang), fetchImpl, opts.signal), trimmed);
      failures = 0;
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      const status = (e as AiProviderError).status;
      // Wrong key, model or endpoint, or rate limited: stop instead of repeating the failure.
      if (status === 401 || status === 403 || status === 404 || status === 429 || ++failures >= 2) throw e;
      result.rejected.push({ id: c.id, chapter: c.chapter, block: c.block, reasons: [(e as Error).message] });
      opts.onProgress?.(i + 1, candidates.length);
      continue;
    }
    if (answer === trimmed) result.unchanged.push(c.id);
    else {
      const g = checkGuardrails(trimmed, answer, opts.guardrails);
      if (!g.ok) result.rejected.push({ id: c.id, chapter: c.chapter, block: c.block, reasons: g.reasons });
      else
        result.proposals.push({
          id: c.id,
          chapter: c.chapter,
          block: c.block,
          before: c.text,
          after: c.text.slice(0, lead) + answer + c.text.slice(lead + trimmed.length),
          hunks: g.hunks.map((h, k) => ({ id: `${c.id}#${k}`, before: h.before, after: h.after, start: h.start + lead, end: h.end + lead })),
          score: c.score,
          editRatio: g.editRatio,
        });
    }
    opts.onProgress?.(i + 1, candidates.length);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Applying accepted proposals

interface Span {
  node: Extract<Inline, { t: 'text' }> | null;
  start: number;
  end: number;
}

/** Text spans of an inline run, in the coordinates of inlineText(). */
function spans(c: Inline[], out: Span[] = [], pos = { at: 0 }): Span[] {
  for (const i of c) {
    switch (i.t) {
      case 'text':
        out.push({ node: i, start: pos.at, end: pos.at + i.v.length });
        pos.at += i.v.length;
        break;
      case 'code':
        out.push({ node: null, start: pos.at, end: pos.at + i.v.length });
        pos.at += i.v.length;
        break;
      case 'br':
        out.push({ node: null, start: pos.at, end: pos.at + 1 });
        pos.at += 1;
        break;
      case 'img':
        out.push({ node: null, start: pos.at, end: pos.at + i.alt.length });
        pos.at += i.alt.length;
        break;
      case 'noteref':
      case 'anchor':
        break;
      default:
        spans(i.c, out, pos);
    }
  }
  return out;
}

function clone<T>(v: T): T {
  return typeof structuredClone === 'function' ? structuredClone(v) : (JSON.parse(JSON.stringify(v)) as T);
}

/** Apply accepted hunks (hunk ids, or proposal ids for all of a proposal's hunks). The input is not modified. */
export function applyAiProposals(input: BookDoc, proposals: AiProposal[], accepted: Iterable<string> | 'all'): { book: BookDoc; applied: string[]; skipped: { id: string; reason: string }[] } {
  const book = clone(input);
  const ok = accepted === 'all' ? null : new Set(accepted);
  const index = new Map(allTextBlocks(book).map((b) => [`ai:${b.chapter}:${b.path}`, b.block]));
  const applied: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const p of proposals) {
    const hunks = p.hunks.filter((h) => !ok || ok.has(h.id) || ok.has(p.id));
    if (!hunks.length) continue;
    const block = index.get(p.id);
    if (!block || inlineText(block.c) !== p.before) {
      for (const h of hunks) skipped.push({ id: h.id, reason: 'the paragraph changed after the proposal was made' });
      continue;
    }
    const sp = spans(block.c);
    // Right to left, so earlier offsets stay valid.
    for (const h of [...hunks].sort((a, b) => b.start - a.start)) {
      const s = sp.find((x) => x.start <= h.start && h.end <= x.end && (h.start < x.end || h.start === h.end));
      if (!s || !s.node) {
        skipped.push({ id: h.id, reason: s ? 'inside code, an image or a line break' : 'crosses formatting boundaries' });
        continue;
      }
      s.node.v = s.node.v.slice(0, h.start - s.start) + h.after + s.node.v.slice(h.end - s.start);
      applied.push(h.id);
    }
  }
  return { book, applied, skipped };
}
