/**
 * Deterministic text restoration, Turkish first.
 *
 * Rules are explicit and ordered. Every change is recorded with its rule,
 * location, before/after text, context and confidence. Changes of "safe"
 * rules are applied; "review" changes stay proposals until the user accepts
 * them (by change id or rule id), and any change can be rejected. Change ids
 * are derived from the original structure and the matched text, so a second
 * run with `accept`/`reject` reproduces the same list.
 *
 * Nothing is invented: rules only re-decode, re-join or normalise text that
 * is already there. Encoding repairs that could hit legitimate text (an "Ä"
 * followed by "…", an "ý" in a Turkish book) need evidence from the same
 * chapter before they run.
 *
 * Works on the document model (`restoreBook`) and in place on EPUB content
 * documents (`restoreEpub`), which keeps the publication's own markup.
 */
import type { BookDoc, Block, Chapter, Inline } from '../doc/model.js';
import { inlineText } from '../doc/model.js';
import { detectLanguage } from '../text/lang-detect.js';
import { openEpub } from '../epub/parse.js';
import { readingOrder } from '../epub/model.js';
import { NS, localName, parseXml, removeNode, serializeDocument } from '../xml/dom.js';
import { DrmProtectedError } from '../convert/from-epub.js';
import { validateEpubBytes } from '../validate/validate.js';

export type RuleCategory = 'encoding' | 'ligature' | 'hyphenation' | 'spacing' | 'ocr' | 'structure' | 'typography';

export interface RestoreRule {
  id: string;
  category: RuleCategory;
  /** safe = applied automatically, review = proposal until accepted. */
  risk: 'safe' | 'review';
  /** Only for these languages (primary subtags). */
  languages?: string[];
  /** Off unless listed in `enable`. */
  optIn?: boolean;
  /** Off by default when restoring an EPUB in place (rendering hints there are usually intentional). */
  epubOptIn?: boolean;
  description: string;
}

export interface Change {
  id: string;
  rule: string;
  category: RuleCategory;
  risk: 'safe' | 'review';
  /** Chapter index (document model) or spine document index (EPUB). */
  chapter: number;
  /** Block path, e.g. "3", "4.1", "n0.2" (note 0, block 2); in EPUB mode the text block's ordinal in the document ("p7" for paragraph rules). */
  block: string;
  /** Content document (EPUB mode). */
  file?: string;
  before: string;
  after: string;
  /** The original text around the change. */
  context: string;
  confidence: number;
  applied: boolean;
}

export interface RestoreOptions {
  /** Language of the text (primary subtag is used); detected when absent. */
  language?: string;
  /** Change ids or rule ids to apply in addition to safe changes, or 'all'. */
  accept?: Iterable<string> | 'all';
  /** Change ids or rule ids not to apply, safe ones included. */
  reject?: Iterable<string>;
  /** Rule ids to switch off entirely. */
  disable?: string[];
  /** Opt-in rules to switch on: quotes, ellipsis, dashes (and soft-hyphen, spaces in EPUB mode). */
  enable?: string[];
}

export interface RestoreSummary {
  changes: Change[];
  applied: number;
  proposed: number;
  byRule: Record<string, number>;
  language: string;
}

export interface RestoreResult extends RestoreSummary {
  book: BookDoc;
}

export interface RestoreEpubResult extends RestoreSummary {
  bytes: Uint8Array;
  /** Content documents that changed. */
  files: string[];
  validation: { errorsBefore: number; errorsAfter: number; newErrors: string[] };
}

export const RULES: RestoreRule[] = [
  { id: 'unicode-nfc', category: 'encoding', risk: 'safe', description: 'Compose decomposed characters (Unicode NFC)' },
  { id: 'mojibake', category: 'encoding', risk: 'safe', description: 'Re-decode UTF-8 text that was read as Windows-1252/Latin-1 (Ã§ → ç, Ä± → ı, ÅŸ → ş, â€™ → ’), also when it happened twice' },
  { id: 'invisible', category: 'encoding', risk: 'safe', description: 'Remove control characters, stray byte-order marks and zero-width characters next to Latin letters' },
  { id: 'turkish-dotted-i', category: 'encoding', risk: 'safe', languages: ['tr', 'az'], description: 'Remove the combining dot left by lower-casing İ without Turkish rules (i̇ → i)' },
  { id: 'turkish-codepage', category: 'encoding', risk: 'safe', languages: ['tr'], description: 'Repair Turkish letters read with a Western or Central European code page (ý → ı, þ → ş, ð → ğ, Ý → İ, ţ → ş); needs several such letters in the chapter' },
  { id: 'ligatures', category: 'ligature', risk: 'safe', description: 'Expand typographic ligature characters (ﬁ → fi, ﬂ → fl, ﬀ → ff)' },
  { id: 'soft-hyphen', category: 'hyphenation', risk: 'safe', epubOptIn: true, description: 'Remove soft hyphens left inside words' },
  { id: 'hyphen-join', category: 'hyphenation', risk: 'review', description: 'Join a word split by a line-end hyphen ("ışık- ları" → "ışıkları"); applied automatically when the joined word occurs elsewhere in the book' },
  { id: 'spaces', category: 'spacing', risk: 'safe', epubOptIn: true, description: 'Collapse repeated spaces and tabs' },
  { id: 'space-before-punct', category: 'spacing', risk: 'safe', description: 'Remove spaces before , . ; : ! ? and closing brackets/quotes (French high punctuation is left alone)' },
  { id: 'space-after-punct', category: 'spacing', risk: 'review', description: 'Add a missing space after sentence punctuation ("söndü.Sonra" → "söndü. Sonra")' },
  { id: 'ocr-apostrophe', category: 'ocr', risk: 'safe', languages: ['tr'], description: 'Remove spaces around the apostrophe before a Turkish suffix (İstanbul ’da → İstanbul’da); grave/acute accents used as apostrophes become ’' },
  { id: 'ocr-digit-in-word', category: 'ocr', risk: 'review', description: 'A 0, 1 or 5 inside a word that OCR confused with a letter (ka1em → kalem, D0ĞRU → DOĞRU)' },
  { id: 'ocr-letter-in-number', category: 'ocr', risk: 'review', description: 'A letter inside a number that OCR confused with a digit (19O5 → 1905, 2l3 → 213)' },
  { id: 'page-number', category: 'structure', risk: 'review', description: 'Remove paragraphs that contain only a page number' },
  { id: 'paragraph-join', category: 'structure', risk: 'review', description: 'Join a paragraph that stops mid-sentence with the next one, which starts in lower case' },
  { id: 'quotes', category: 'typography', risk: 'safe', optIn: true, description: 'Typographic quotes ("…" → “…”, l\'a → l’a)' },
  { id: 'ellipsis', category: 'typography', risk: 'safe', optIn: true, description: 'Three dots → ellipsis character (... → …)' },
  { id: 'dashes', category: 'typography', risk: 'safe', optIn: true, description: 'Spaced hyphen → spaced en dash ( - → – )' },
];
const RULE_BY_ID = new Map(RULES.map((r) => [r.id, r]));

// ---------------------------------------------------------------------------
// Encoding helpers

/** Windows-1252 characters for bytes 0x80–0x9F. */
const CP1252_TO_BYTE = new Map<number, number>([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88],
  [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93],
  [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97], [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b],
  [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
]);
const CONT = `[\\u0080-\\u00BF${[...CP1252_TO_BYTE.keys()].map((c) => `\\u${c.toString(16).padStart(4, '0')}`).join('')}]`;
/** Two-byte sequences decoding to U+00A0–U+017F, three-byte ones decoding to punctuation, €, ™. */
const MOJIBAKE_RE = new RegExp(`[\\u00C2-\\u00C5]${CONT}|\\u00E2${CONT}{2}`, 'g');
/** Continuation bytes that read as ordinary punctuation after a word (‚ „ … ‹ ‘ ’ “ ” • – — ™ ›). */
const AMBIGUOUS_CONT = new Set([0x82, 0x84, 0x85, 0x8b, 0x91, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x99, 0x9b]);

function toByte(ch: string): number {
  const c = ch.codePointAt(0)!;
  return c < 0x100 ? c : (CP1252_TO_BYTE.get(c) ?? -1);
}

/** Decode one candidate sequence ("Ã§", "â€™"); null when it is not a plausible misreading. */
export function decodeMojibakeSequence(seq: string): { text: string; ambiguous: boolean } | null {
  const bytes = [...seq].map(toByte);
  if (bytes.some((b) => b < 0)) return null;
  if (bytes.length === 2) {
    const cp = ((bytes[0] & 0x1f) << 6) | (bytes[1] & 0x3f);
    if (cp < 0xa0 || cp > 0x17f) return null;
    return { text: String.fromCodePoint(cp), ambiguous: AMBIGUOUS_CONT.has(bytes[1]) };
  }
  if (bytes.length === 3) {
    const cp = ((bytes[0] & 0x0f) << 12) | ((bytes[1] & 0x3f) << 6) | (bytes[2] & 0x3f);
    if (!((cp >= 0x2010 && cp <= 0x203a) || cp === 0x20ac || cp === 0x2122)) return null;
    return { text: String.fromCodePoint(cp), ambiguous: false };
  }
  return null;
}

function mojibakeEvidence(text: string): number {
  let n = 0;
  for (const m of text.matchAll(MOJIBAKE_RE)) {
    const d = decodeMojibakeSequence(m[0]);
    if (d && !d.ambiguous) n++;
  }
  return n;
}

const CP_LATIN1: Record<string, string> = { ð: 'ğ', Ð: 'Ğ', ý: 'ı', Ý: 'İ', þ: 'ş', Þ: 'Ş' };
const CP_LATIN2: Record<string, string> = { đ: 'ğ', Đ: 'Ğ', ý: 'ı', Ý: 'İ', ţ: 'ş', Ţ: 'Ş' };

/** Which code page a Turkish chapter was misread with, if the evidence is clear. */
function turkishCodepage(text: string): Record<string, string> | null {
  const l1 = (text.match(/[ðÐþÞ]/g) ?? []).length;
  const l2 = (text.match(/[đĐţŢ]/g) ?? []).length;
  const y = (text.match(/[ýÝ]/g) ?? []).length;
  const genuine = (text.match(/[ğĞışŞİ]/g) ?? []).length;
  const suspicious = l1 + l2 + y;
  if (suspicious < 3 || suspicious <= genuine * 0.25) return null;
  return l2 > l1 ? CP_LATIN2 : CP_LATIN1;
}

const LIGATURES: Record<string, string> = { ﬀ: 'ff', ﬁ: 'fi', ﬂ: 'fl', ﬃ: 'ffi', ﬄ: 'ffl', ﬅ: 'st', ﬆ: 'st' };

/** Turkish suffixes written after an apostrophe (case endings, plural, copula, -ki, -li, -ce). */
const TR_SUFFIX = '(?:y?[aeıiuü]|n[aeıiuü]|y?l[ae]|n?[dt][aeıiuü](?:n|ki)?|n?[ıiuü]n(?:ki)?|l[ae]r(?:[ıi]n?|[ae]|[dt][ae]n?)?|s[ıiuü]|[cç][ae]|l[ıiuü]|[dt][ıiuü]r|yd[ıiuü])';

const PAGE_NUMBER_RE = /^[-–—]?\s*\d{1,4}\s*[-–—]?$/;

// ---------------------------------------------------------------------------
// Rule engine

interface Ctx {
  lang: string;
  mode: 'ir' | 'epub';
  /** Lower-cased words (4+ letters) of the whole book. */
  words: Set<string>;
  /** Lower-cased hyphenated compounds of the whole book. */
  compounds: Set<string>;
  /** Unambiguous mojibake sequences in this chapter. */
  mojibake: number;
  /** Code page repair map for this chapter, when the evidence is clear. */
  codepage: Record<string, string> | null;
}

interface TextRule {
  id: string;
  re: RegExp;
  /** Replacement for a match, or null to leave it. */
  fix: (m: RegExpExecArray, text: string, ctx: Ctx) => { after: string; confidence: number } | null;
  /** A review rule's change at or above this confidence counts as safe. */
  promoteAt?: number;
  /** Run again on the result (double-encoded text). */
  passes?: number;
}

/** "kelime" + "ler" across a line-end hyphen: joined, kept as a compound, or joined with low confidence. */
function resolveHyphen(left: string, right: string, ctx: Ctx): { text: string; confidence: number } {
  const joined = left + right;
  if (ctx.words.has(joined.toLocaleLowerCase(ctx.lang))) return { text: joined, confidence: 0.95 };
  if (ctx.compounds.has(`${left}-${right}`.toLocaleLowerCase(ctx.lang))) return { text: `${left}-${right}`, confidence: 0.85 };
  return { text: joined, confidence: 0.6 };
}

function textRules(ctx: Ctx, enabled: Set<string>): TextRule[] {
  const lang = ctx.lang;
  const rules: TextRule[] = [
    {
      id: 'mojibake',
      re: MOJIBAKE_RE,
      passes: 2,
      fix: (m, _t, c) => {
        const d = decodeMojibakeSequence(m[0]);
        if (!d) return null;
        if (d.ambiguous && c.mojibake < 2) return null;
        return { after: d.text, confidence: d.ambiguous ? 0.9 : 0.98 };
      },
    },
    {
      id: 'invisible',
      // Controls (not tab/newline), stray BOMs; zero-width space/joiners only next to Latin letters (they matter in other scripts and emoji).
      re: /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFEFF]|(?<=\p{Script=Latin})[\u200B-\u200D]|[\u200B-\u200D](?=\p{Script=Latin})/gu,
      fix: () => ({ after: '', confidence: 1 }),
    },
    { id: 'turkish-dotted-i', re: /i\u0307/g, fix: () => ({ after: 'i', confidence: 1 }) },
    {
      id: 'turkish-codepage',
      re: /[ðÐþÞýÝđĐţŢ]/g,
      fix: (m, _t, c) => (c.codepage?.[m[0]] ? { after: c.codepage[m[0]], confidence: 0.95 } : null),
    },
    { id: 'ligatures', re: /[ﬀﬁﬂﬃﬄﬅﬆ]/g, fix: (m) => ({ after: LIGATURES[m[0]], confidence: 1 }) },
    { id: 'soft-hyphen', re: /\u00AD/g, fix: () => ({ after: '', confidence: 1 }) },
    {
      id: 'hyphen-join',
      re: /(\p{L}{2,})[-‐]\s+(\p{Ll}{2,})/gu,
      promoteAt: 0.95,
      fix: (m, _t, c) => {
        const r = resolveHyphen(m[1], m[2], c);
        return { after: r.text, confidence: r.confidence };
      },
    },
    { id: 'spaces', re: /[ \t]{2,}|\t/g, fix: () => ({ after: ' ', confidence: 1 }) },
    {
      id: 'space-before-punct',
      re:
        lang === 'fr'
          ? /([^\s.,;:!?…])[ \t\r\n]+([,)\]]|\.(?![ \t]?\.))(?=\s|$)/g
          : lang === 'de'
            ? /([^\s.,;:!?…])[ \t\r\n]+([,;:!?)\]”’]|\.(?![ \t]?\.))(?=\s|$)/g
            : /([^\s.,;:!?…])[ \t\r\n]+([,;:!?)\]»”’]|\.(?![ \t]?\.))(?=\s|$)/g,
      fix: (m) => ({ after: m[1] + m[2], confidence: 0.95 }),
    },
    {
      id: 'space-after-punct',
      re: /(\p{Ll}{2,})([.!?;:,])(\p{Lu}\p{Ll}+)/gu,
      fix: (m, text) => {
        const lead = text.slice(Math.max(0, m.index - 40), m.index + m[0].length);
        if (/(?:https?:\/\/|www\.|@)\S*$/i.test(lead)) return null; // URLs, e-mail addresses
        return { after: `${m[1]}${m[2]} ${m[3]}`, confidence: 0.8 };
      },
    },
    {
      id: 'ocr-apostrophe',
      re: new RegExp(`(\\p{Lu}\\p{Ll}+)(?:[ \\t]*(['’\`´])[ \\t]+|[ \\t]+(['’\`´])[ \\t]*|([\`´]))(${TR_SUFFIX})(?![\\p{L}'’\`´])`, 'gu'),
      fix: (m) => {
        const ap = m[2] ?? m[3] ?? m[4];
        return { after: `${m[1]}${ap === "'" ? "'" : '’'}${m[5]}`, confidence: 0.9 };
      },
    },
    {
      id: 'ocr-digit-in-word',
      re: /(?<![\p{L}\p{N}])(\p{L}+)([015])(\p{L}+)(?![\p{L}\p{N}])/gu,
      fix: (m) => {
        const [, a, d, b] = m;
        if (a.length + b.length < 3) return null;
        const w = a + b;
        const upper = w === w.toLocaleUpperCase(lang) && w !== w.toLocaleLowerCase(lang);
        const map: Record<string, string> = upper ? { '0': 'O', '1': 'I', '5': 'S' } : { '0': 'o', '1': 'l', '5': 's' };
        return { after: a + map[d] + b, confidence: 0.7 };
      },
    },
    {
      id: 'ocr-letter-in-number',
      re: /(?<![\p{L}\p{N}])(\d+)([OoIlS])(\d+)(?![\p{L}\p{N}])/gu,
      fix: (m) => ({ after: m[1] + ({ O: '0', o: '0', I: '1', l: '1', S: '5' } as Record<string, string>)[m[2]] + m[3], confidence: 0.7 }),
    },
  ];
  if (enabled.has('quotes')) {
    const [open, close] = lang === 'de' ? ['„', '“'] : lang === 'fr' ? ['«\u00A0', '\u00A0»'] : ['“', '”'];
    rules.push(
      { id: 'quotes', re: /"([^"\n]{1,400})"/g, fix: (m) => ({ after: `${open}${m[1]}${close}`, confidence: 0.9 }) },
      { id: 'quotes', re: /(\p{L})'(\p{L})/gu, fix: (m) => ({ after: `${m[1]}’${m[2]}`, confidence: 0.95 }) },
    );
  }
  if (enabled.has('ellipsis')) rules.push({ id: 'ellipsis', re: /(?<!\.)\.\.\.(?!\.)/g, fix: () => ({ after: '…', confidence: 0.95 }) });
  if (enabled.has('dashes')) rules.push({ id: 'dashes', re: / - /g, fix: () => ({ after: ' – ', confidence: 0.9 }) });
  return rules;
}

type Decide = (id: string, rule: string, risk: 'safe' | 'review') => boolean;

function decider(opts: RestoreOptions): Decide {
  const accept = opts.accept === 'all' ? 'all' : new Set(opts.accept ?? []);
  const reject = new Set(opts.reject ?? []);
  return (id, rule, risk) => {
    if (reject.has(id) || reject.has(rule)) return false;
    if (risk === 'safe') return true;
    return accept === 'all' || accept.has(id) || accept.has(rule);
  };
}

interface Slot {
  get(): string;
  set(v: string): void;
}

interface Unit {
  block: string;
  slots: Slot[];
}

function ruleActive(id: string, ctx: Ctx, opts: RestoreOptions, enabled: Set<string>): boolean {
  const r = RULE_BY_ID.get(id)!;
  if (opts.disable?.includes(id)) return false;
  if (r.languages && !r.languages.includes(ctx.lang)) return false;
  if (r.optIn && !enabled.has(id)) return false;
  if (r.epubOptIn && ctx.mode === 'epub' && !enabled.has(id)) return false;
  return true;
}

function clip(s: string, n = 80): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/** Apply the text rules to every text slot of a chapter's units. */
function restoreUnits(units: Unit[], chapter: number, file: string | undefined, ctx: Ctx, opts: RestoreOptions, decide: Decide, changes: Change[]): void {
  const enabled = new Set(opts.enable ?? []);
  const rules = textRules(ctx, enabled).filter((r) => ruleActive(r.id, ctx, opts, enabled));
  const nfc = ruleActive('unicode-nfc', ctx, opts, enabled);
  for (const unit of units) {
    unit.slots.forEach((slot, si) => {
      let text = slot.get();
      if (!text.trim()) return;
      const original = text;
      if (nfc) {
        const n = text.normalize('NFC');
        if (n !== text) {
          const id = `unicode-nfc:${chapter}:${unit.block}:${si}`;
          const ok = decide(id, 'unicode-nfc', 'safe');
          changes.push({ id, rule: 'unicode-nfc', category: 'encoding', risk: 'safe', chapter, block: unit.block, file, before: clip(text), after: clip(n), context: clip(text), confidence: 1, applied: ok });
          if (ok) text = n;
        }
      }
      for (const rule of rules) {
        const def = RULE_BY_ID.get(rule.id)!;
        for (let pass = 0; pass < (rule.passes ?? 1); pass++) {
          const seen = new Map<string, number>();
          const input = text;
          const re = new RegExp(rule.re.source, rule.re.flags.includes('g') ? rule.re.flags : `${rule.re.flags}g`);
          let out = '';
          let last = 0;
          for (let m = re.exec(input); m; m = re.exec(input)) {
            if (!m[0]) {
              re.lastIndex++;
              continue;
            }
            const r = rule.fix(m, input, ctx);
            if (!r || r.after === m[0]) continue;
            const k = seen.get(m[0]) ?? 0;
            seen.set(m[0], k + 1);
            const id = `${rule.id}${pass ? `~${pass}` : ''}:${chapter}:${unit.block}:${si}:${m[0]}:${k}`;
            const risk = (def.risk === 'safe' && r.confidence >= 0.9) || (rule.promoteAt !== undefined && r.confidence >= rule.promoteAt) ? 'safe' : 'review';
            const ok = decide(id, rule.id, risk);
            changes.push({
              id,
              rule: rule.id,
              category: def.category,
              risk,
              chapter,
              block: unit.block,
              file,
              before: m[0],
              after: r.after,
              context: input.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30),
              confidence: r.confidence,
              applied: ok,
            });
            if (ok) {
              out += input.slice(last, m.index) + r.after;
              last = m.index + m[0].length;
            }
          }
          text = out + input.slice(last);
          if (text === input) break;
        }
      }
      if (text !== original) slot.set(text);
    });
  }
}

/** Confidence that paragraph B continues paragraph A, or 0. */
function joinConfidence(ta: string, tb: string, lang: string): number {
  if (!ta || !tb) return 0;
  if (/[.!?…:;"»«”“’)\]]$/.test(ta)) return 0;
  if (!/^\p{Ll}/u.test(tb)) return 0;
  if (PAGE_NUMBER_RE.test(ta) || PAGE_NUMBER_RE.test(tb)) return 0;
  if (/\p{L}/u.test(ta) && ta === ta.toLocaleUpperCase(lang)) return 0; // all capitals: a heading
  return /\p{L}[-‐]$/u.test(ta) ? 0.9 : 0.85;
}

/** How the end of A and the start of B meet: hyphenated word split, or a space. */
function joinSeam(ta: string, tb: string, ctx: Ctx): { dropHyphen: boolean; space: boolean } {
  const hy = /(\p{L}+)[-‐]$/u.exec(ta);
  if (!hy) return { dropHyphen: false, space: true };
  const right = /^\p{L}+/u.exec(tb)?.[0] ?? '';
  return { dropHyphen: !resolveHyphen(hy[1], right, ctx).text.includes('-'), space: false };
}

function seamPreview(ta: string, tb: string, seam: { dropHyphen: boolean; space: boolean }): string {
  return `${seam.dropHyphen ? ta.slice(-41, -1) : ta.slice(-40)}${seam.space ? ' ' : ''}${tb.slice(0, 40)}`;
}

function bookWords(texts: string[], lang: string): { words: Set<string>; compounds: Set<string> } {
  const words = new Set<string>();
  const compounds = new Set<string>();
  for (const t of texts) {
    const lower = t.toLocaleLowerCase(lang);
    for (const w of lower.match(/\p{L}{4,}/gu) ?? []) words.add(w);
    for (const w of lower.match(/\p{L}+[-‐]\p{L}+/gu) ?? []) compounds.add(w.replace('‐', '-'));
  }
  return { words, compounds };
}

function pickLanguage(explicit: string | undefined, declared: string | undefined, sample: string): string {
  const raw = explicit || (declared && declared !== 'und' ? declared : '') || detectLanguage(sample)?.language || 'en';
  return raw.split('-')[0].toLowerCase();
}

function summarize(changes: Change[], language: string): RestoreSummary {
  const byRule: Record<string, number> = {};
  for (const c of changes) if (c.applied) byRule[c.rule] = (byRule[c.rule] ?? 0) + 1;
  const applied = changes.filter((c) => c.applied).length;
  return { changes, applied, proposed: changes.length - applied, byRule, language };
}

// ---------------------------------------------------------------------------
// Document model

function textNodes(c: Inline[], out: Slot[] = []): Slot[] {
  for (const i of c) {
    if (i.t === 'text') out.push({ get: () => i.v, set: (v) => void (i.v = v) });
    else if ('c' in i && Array.isArray(i.c)) textNodes(i.c, out);
  }
  return out;
}

function irUnits(blocks: Block[], path: string, out: Unit[] = []): Unit[] {
  blocks.forEach((b, i) => {
    const p = path ? `${path}.${i}` : String(i);
    switch (b.t) {
      case 'p':
      case 'h':
        out.push({ block: p, slots: textNodes(b.c) });
        break;
      case 'figure':
        if (b.caption) out.push({ block: `${p}.caption`, slots: textNodes(b.caption) });
        break;
      case 'table':
        b.rows.forEach((r, ri) => r.cells.forEach((cell, ci) => out.push({ block: `${p}.${ri}.${ci}`, slots: textNodes(cell.c) })));
        break;
      case 'quote':
      case 'div':
        irUnits(b.c, p, out);
        break;
      case 'list':
        b.items.forEach((it, k) => irUnits(it, `${p}.${k}`, out));
        break;
      default:
        break; // code blocks and rules are left alone
    }
  });
  return out;
}

function chapterText(ch: Chapter): string {
  const parts: string[] = [];
  const walk = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.t === 'p' || b.t === 'h') parts.push(inlineText(b.c));
      else if (b.t === 'figure' && b.caption) parts.push(inlineText(b.caption));
      else if (b.t === 'table') for (const r of b.rows) for (const c of r.cells) parts.push(inlineText(c.c));
      else if (b.t === 'quote' || b.t === 'div') walk(b.c);
      else if (b.t === 'list') b.items.forEach(walk);
    }
  };
  walk(ch.blocks);
  for (const n of ch.notes) walk(n.c);
  return parts.join('\n');
}

function irStructure(ch: Chapter, ci: number, ctx: Ctx, opts: RestoreOptions, decide: Decide, changes: Change[]): void {
  const enabled = new Set(opts.enable ?? []);
  const pageRule = ruleActive('page-number', ctx, opts, enabled);
  const joinRule = ruleActive('paragraph-join', ctx, opts, enabled);
  const isPageNumber = (b: Block) => b.t === 'p' && PAGE_NUMBER_RE.test(inlineText(b.c).trim());
  const kept: { b: Block; i: number }[] = [];
  ch.blocks.forEach((b, i) => {
    if (pageRule && b.t === 'p' && isPageNumber(b)) {
      const t = inlineText(b.c).trim();
      const id = `page-number:${ci}:${i}`;
      const ok = decide(id, 'page-number', 'review');
      changes.push({ id, rule: 'page-number', category: 'structure', risk: 'review', chapter: ci, block: String(i), before: t, after: '', context: t, confidence: b.align === 'center' ? 0.6 : 0.75, applied: ok });
      if (ok) return;
    }
    kept.push({ b, i });
  });
  const out: Block[] = [];
  let target: Block | null = null;
  for (const { b, i } of kept) {
    if (isPageNumber(b)) {
      out.push(b); // a page number left in place does not break the sentence
      continue;
    }
    if (joinRule && target?.t === 'p' && b.t === 'p' && !target.align && !b.align) {
      const ta = inlineText(target.c).trimEnd();
      const tb = inlineText(b.c).trimStart();
      const confidence = joinConfidence(ta, tb, ctx.lang);
      if (confidence) {
        const seam = joinSeam(ta, tb, ctx);
        const id = `paragraph-join:${ci}:${i}`;
        const ok = decide(id, 'paragraph-join', 'review');
        changes.push({ id, rule: 'paragraph-join', category: 'structure', risk: 'review', chapter: ci, block: String(i), before: `${ta.slice(-40)} ¶ ${tb.slice(0, 40)}`, after: seamPreview(ta, tb, seam), context: `${ta.slice(-80)} ¶ ${tb.slice(0, 80)}`, confidence, applied: ok });
        if (ok) {
          const tail = textNodes(target.c);
          const last = tail[tail.length - 1];
          if (last) last.set(last.get().replace(/\s+$/, ''));
          if (seam.dropHyphen && last) last.set(last.get().replace(/[-‐]$/, ''));
          const head = textNodes(b.c)[0];
          if (head) head.set(head.get().replace(/^\s+/, ''));
          if (b.id) target.c.push({ t: 'anchor', id: b.id });
          if (seam.space) target.c.push({ t: 'text', v: ' ' });
          target.c.push(...b.c);
          continue;
        }
      }
    }
    out.push(b);
    target = b;
  }
  ch.blocks = out;
}

function clone<T>(v: T): T {
  return typeof structuredClone === 'function' ? structuredClone(v) : (JSON.parse(JSON.stringify(v)) as T);
}

/** Restore a book in the document model. The input is not modified. */
export function restoreBook(input: BookDoc, opts: RestoreOptions = {}): RestoreResult {
  const book = clone(input);
  const texts = book.chapters.map(chapterText);
  const lang = pickLanguage(opts.language, book.meta.language, texts.join('\n').slice(0, 20000));
  const { words, compounds } = bookWords(texts, lang);
  const decide = decider(opts);
  const changes: Change[] = [];
  book.chapters.forEach((ch, ci) => {
    const ctx: Ctx = { lang, mode: 'ir', words, compounds, mojibake: mojibakeEvidence(texts[ci]), codepage: turkishCodepage(texts[ci]) };
    const units = irUnits(ch.blocks, '');
    ch.notes.forEach((n, ni) => irUnits(n.c, `n${ni}`, units));
    restoreUnits(units, ci, undefined, ctx, opts, decide, changes);
    irStructure(ch, ci, ctx, opts, decide, changes);
  });
  return { book, ...summarize(changes, lang) };
}

/** Restore plain text (OCR output, a pasted paragraph). Paragraphs are separated by blank lines. */
export function restoreText(text: string, opts: RestoreOptions = {}): { text: string } & RestoreSummary {
  const paras = text.split(/\n[ \t]*\n/);
  const book: BookDoc = {
    meta: { title: '', creators: [], language: opts.language ?? 'und', subjects: [] },
    chapters: [{ id: 'c', title: '', blocks: paras.map((p) => ({ t: 'p', c: [{ t: 'text', v: p.replace(/[ \t]*\n[ \t]*/g, ' ') }] })), notes: [] }],
    resources: [],
    warnings: [],
  };
  const r = restoreBook(book, opts);
  const out = r.book.chapters[0].blocks.map((b) => (b.t === 'p' ? inlineText(b.c) : '')).join('\n\n');
  return { text: out, changes: r.changes, applied: r.applied, proposed: r.proposed, byRule: r.byRule, language: r.language };
}

// ---------------------------------------------------------------------------
// EPUB, in place

const BLOCK_ELEMENTS = new Set(['body', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'dt', 'dd', 'td', 'th', 'caption', 'figcaption', 'blockquote', 'div', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'address', 'summary', 'figure', 'table', 'tr', 'ul', 'ol', 'dl']);
const SKIP_ELEMENTS = new Set(['head', 'script', 'style', 'code', 'pre', 'kbd', 'samp', 'var', 'tt', 'math', 'svg', 'textarea', 'rt', 'rp']);

function setData(t: Text, v: string): void {
  t.replaceData(0, t.data.length, v);
}

function domUnits(body: Element): Unit[] {
  const byEl = new Map<Element, Unit>();
  const units: Unit[] = [];
  const walk = (node: Node, block: Element) => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        let u = byEl.get(block);
        if (!u) {
          u = { block: String(units.length), slots: [] };
          byEl.set(block, u);
          units.push(u);
        }
        const t = c as Text;
        u.slots.push({ get: () => t.data, set: (v) => setData(t, v) });
      } else if (c.nodeType === 1) {
        const name = localName(c as Element).toLowerCase();
        if (SKIP_ELEMENTS.has(name)) continue;
        walk(c, BLOCK_ELEMENTS.has(name) ? (c as Element) : block);
      }
    }
  };
  walk(body, body);
  return units;
}

function prevElementSibling(el: Element): Element | null {
  for (let n = el.previousSibling; n; n = n.previousSibling) {
    if (n.nodeType === 1) return n as Element;
    if (n.nodeType === 3 && (n as Text).data.trim()) return null;
  }
  return null;
}

function lastTextNode(el: Node): Text | null {
  for (let n = el.lastChild; n; n = n.previousSibling) {
    if (n.nodeType === 3 && (n as Text).data.trim()) return n as Text;
    if (n.nodeType === 1) {
      const t = lastTextNode(n);
      if (t) return t;
    }
  }
  return null;
}

function domStructure(doc: Document, body: Element, ci: number, file: string, ctx: Ctx, opts: RestoreOptions, decide: Decide, changes: Change[]): boolean {
  const enabled = new Set(opts.enable ?? []);
  const pageRule = ruleActive('page-number', ctx, opts, enabled);
  const joinRule = ruleActive('paragraph-join', ctx, opts, enabled);
  const paragraphs: Element[] = [];
  const collect = (el: Element) => {
    for (let c = el.firstChild; c; c = c.nextSibling) {
      if (c.nodeType !== 1) continue;
      const name = localName(c as Element).toLowerCase();
      if (name === 'p') paragraphs.push(c as Element);
      else if (!SKIP_ELEMENTS.has(name)) collect(c as Element);
    }
  };
  collect(body);
  const isP = (el: Element | null): el is Element => !!el && localName(el).toLowerCase() === 'p';
  const isPageNumber = (p: Element) => PAGE_NUMBER_RE.test((p.textContent ?? '').trim());
  let modified = false;
  const removed = new Set<Element>();
  if (pageRule)
    paragraphs.forEach((p, i) => {
      if (!isPageNumber(p)) return;
      const t = (p.textContent ?? '').trim();
      const id = `page-number:${ci}:p${i}`;
      const ok = decide(id, 'page-number', 'review');
      changes.push({ id, rule: 'page-number', category: 'structure', risk: 'review', chapter: ci, block: `p${i}`, file, before: t, after: '', context: t, confidence: 0.75, applied: ok });
      if (ok) {
        removeNode(p);
        removed.add(p);
        modified = true;
      }
    });
  if (!joinRule) return modified;
  paragraphs.forEach((b, i) => {
    if (removed.has(b) || isPageNumber(b)) return;
    let a = prevElementSibling(b);
    while (isP(a) && isPageNumber(a)) a = prevElementSibling(a);
    if (!isP(a) || a.getAttribute('style') || b.getAttribute('style')) return;
    const ta = (a.textContent ?? '').trimEnd();
    const tb = (b.textContent ?? '').trimStart();
    const confidence = joinConfidence(ta, tb, ctx.lang);
    if (!confidence) return;
    const seam = joinSeam(ta, tb, ctx);
    const id = `paragraph-join:${ci}:p${i}`;
    const ok = decide(id, 'paragraph-join', 'review');
    changes.push({ id, rule: 'paragraph-join', category: 'structure', risk: 'review', chapter: ci, block: `p${i}`, file, before: `${ta.slice(-40)} ¶ ${tb.slice(0, 40)}`, after: seamPreview(ta, tb, seam), context: `${ta.slice(-80)} ¶ ${tb.slice(0, 80)}`, confidence, applied: ok });
    if (!ok) return;
    const tail = lastTextNode(a);
    if (tail) {
      let v = tail.data.replace(/\s+$/, '');
      if (seam.dropHyphen) v = v.replace(/[-‐]$/, '');
      setData(tail, v);
    }
    const anchorId = b.getAttribute('id');
    if (anchorId) {
      // Keep the paragraph's id as a link target.
      const span = doc.createElementNS(NS.xhtml, 'span');
      span.setAttribute('id', anchorId);
      a.appendChild(span);
    }
    if (seam.space) a.appendChild(doc.createTextNode(' '));
    let first = true;
    while (b.firstChild) {
      const n = b.firstChild;
      if (first && n.nodeType === 3) setData(n as Text, (n as Text).data.replace(/^\s+/, ''));
      first = false;
      a.appendChild(n);
    }
    removeNode(b);
    removed.add(b);
    modified = true;
  });
  return modified;
}

/** Restore the text of an EPUB's content documents in place; markup, styles and other files are kept. */
export function restoreEpub(input: Uint8Array, opts: RestoreOptions = {}): RestoreEpubResult {
  const book = openEpub(input);
  if (book.drm.protected) throw new DrmProtectedError(book.drm.scheme);
  const container = book.container.clone();
  const docs: { path: string; doc: Document; body: Element; text: string }[] = [];
  for (const item of readingOrder(book)) {
    if (item.mediaType !== 'application/xhtml+xml' || !item.path) continue;
    const src = container.text(item.path);
    if (src === undefined) continue;
    const { doc } = parseXml(src, { mode: 'xhtml' });
    if (!doc) continue;
    const body = Array.from(doc.getElementsByTagNameNS(NS.xhtml, 'body'))[0] ?? Array.from(doc.getElementsByTagName('body'))[0];
    if (!body) continue;
    docs.push({ path: item.path, doc, body, text: body.textContent ?? '' });
  }
  const lang = pickLanguage(opts.language, book.metadata.languages[0], docs.map((d) => d.text).join('\n').slice(0, 20000));
  const { words, compounds } = bookWords(docs.map((d) => d.text), lang);
  const decide = decider(opts);
  const changes: Change[] = [];
  const files: string[] = [];
  docs.forEach((d, ci) => {
    const ctx: Ctx = { lang, mode: 'epub', words, compounds, mojibake: mojibakeEvidence(d.text), codepage: turkishCodepage(d.text) };
    const before = changes.length;
    restoreUnits(domUnits(d.body), ci, d.path, ctx, opts, decide, changes);
    const structural = domStructure(d.doc, d.body, ci, d.path, ctx, opts, decide, changes);
    if (structural || changes.slice(before).some((c) => c.applied)) {
      const src = container.text(d.path)!;
      const doctype = /<!DOCTYPE[^>]*>/i.exec(src)?.[0];
      let out = serializeDocument(d.doc);
      if (doctype && !/<!DOCTYPE/i.test(out)) out = out.replace(/^(<\?xml[^>]*\?>\s*)/, `$1${doctype}\n`);
      container.set(d.path, out);
      files.push(d.path);
    }
  });
  const bytes = files.length ? container.toZip() : input.slice();
  const errors = (b: Uint8Array) => validateEpubBytes(b, { fast: true }).findings.filter((f) => f.severity === 'error' || f.severity === 'critical');
  const eb = errors(input);
  const ea = files.length ? errors(bytes) : eb;
  const known = new Set(eb.map((f) => f.code));
  return {
    bytes,
    files,
    validation: { errorsBefore: eb.length, errorsAfter: ea.length, newErrors: [...new Set(ea.filter((f) => !known.has(f.code)).map((f) => f.code))] },
    ...summarize(changes, lang),
  };
}
