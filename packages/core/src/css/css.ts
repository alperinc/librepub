/**
 * A small, tolerant CSS scanner: enough to find references (url(), @import),
 * @font-face rules, selectors and syntax problems without a full CSS engine.
 */

export interface CssRef {
  kind: 'url' | 'import';
  url: string;
  /** Character offset of the reference. */
  offset: number;
  line: number;
}

export interface CssRule {
  /** "@font-face", "@media …", or a selector list. */
  prelude: string;
  body: string;
  start: number;
  end: number;
  atRule: string | null;
  /** Nested rules (for @media/@supports). */
  children: CssRule[];
}

export interface CssScan {
  refs: CssRef[];
  rules: CssRule[];
  problems: { message: string; line: number }[];
  charset: string | null;
}

function lineAt(src: string, offset: number): number {
  let n = 1;
  for (let i = 0; i < offset && i < src.length; i++) if (src.charCodeAt(i) === 10) n++;
  return n;
}

/** Replace comments and strings' contents with spaces (offsets stay valid). */
export function maskCss(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== ch && src[j] !== '\n') {
        if (src[j] === '\\') j++;
        j++;
      }
      out += ch + src.slice(i + 1, j).replace(/[^\n]/g, '_') + (src[j] === ch ? ch : '');
      i = src[j] === ch ? j + 1 : j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function scanCss(src: string): CssScan {
  const refs: CssRef[] = [];
  const problems: CssScan['problems'] = [];
  const masked = maskCss(src);
  const charsetM = /^@charset\s+"([^"]+)"\s*;/.exec(src);

  const urlRe = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi;
  let m: RegExpExecArray | null;
  // Search in the original (strings matter for url()), but skip matches inside comments.
  while ((m = urlRe.exec(src))) {
    if (masked.slice(m.index, m.index + 4).toLowerCase() !== 'url(') continue;
    const url = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (url) refs.push({ kind: 'url', url, offset: m.index, line: lineAt(src, m.index) });
  }
  const importRe = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/gi;
  while ((m = importRe.exec(src))) {
    if (masked.slice(m.index, m.index + 7).toLowerCase() !== '@import') continue;
    // url() imports are already counted as urls; flag them as imports instead.
    const existing = refs.find((r) => r.offset > m!.index && r.offset < m!.index + m![0].length + 6);
    if (existing) existing.kind = 'import';
    else refs.push({ kind: 'import', url: m[1], offset: m.index, line: lineAt(src, m.index) });
  }

  const rules = parseRules(src, masked, 0, src.length, problems);
  return { refs, rules, problems, charset: charsetM ? charsetM[1].toLowerCase() : null };
}

function parseRules(src: string, masked: string, from: number, to: number, problems: CssScan['problems']): CssRule[] {
  const rules: CssRule[] = [];
  let i = from;
  while (i < to) {
    // Skip whitespace and stray semicolons.
    while (i < to && /[\s;]/.test(masked[i])) i++;
    if (i >= to) break;
    const preludeStart = i;
    // Statement at-rules end with ";" before any "{".
    while (i < to && masked[i] !== '{' && masked[i] !== '}' && !(masked[i] === ';' && masked[preludeStart] === '@')) i++;
    if (i >= to) {
      const tail = src.slice(preludeStart, to).trim();
      if (tail) problems.push({ message: `Unterminated rule "${tail.slice(0, 40)}"`, line: lineAt(src, preludeStart) });
      break;
    }
    if (masked[i] === ';') {
      i++;
      continue;
    }
    if (masked[i] === '}') {
      problems.push({ message: 'Unexpected "}"', line: lineAt(src, i) });
      i++;
      continue;
    }
    const prelude = src.slice(preludeStart, i).trim();
    // Find the matching close brace.
    let depth = 1;
    let j = i + 1;
    while (j < to && depth > 0) {
      if (masked[j] === '{') depth++;
      else if (masked[j] === '}') depth--;
      j++;
    }
    if (depth > 0) problems.push({ message: `Missing "}" for rule "${prelude.slice(0, 40)}"`, line: lineAt(src, preludeStart) });
    const bodyStart = i + 1;
    const bodyEnd = depth > 0 ? to : j - 1;
    const atM = /^@([a-zA-Z-]+)/.exec(prelude);
    const atRule = atM ? atM[1].toLowerCase() : null;
    const rule: CssRule = { prelude, body: src.slice(bodyStart, bodyEnd), start: preludeStart, end: depth > 0 ? to : j, atRule, children: [] };
    if (atRule === 'media' || atRule === 'supports' || atRule === 'document' || atRule === 'layer' || atRule === 'container') {
      rule.children = parseRules(src, masked, bodyStart, bodyEnd, problems);
    }
    rules.push(rule);
    i = rule.end;
  }
  return rules;
}

/** All style rules, flattening @media and friends. */
export function flattenRules(rules: CssRule[]): CssRule[] {
  const out: CssRule[] = [];
  for (const r of rules) {
    out.push(r);
    if (r.children.length) out.push(...flattenRules(r.children));
  }
  return out;
}

export function declarations(body: string): { prop: string; value: string }[] {
  return maskCss(body)
    .split(';')
    .map((d, idx, arr) => {
      // Re-take original text by offsets.
      let start = 0;
      for (let k = 0; k < idx; k++) start += arr[k].length + 1;
      const orig = body.slice(start, start + d.length);
      const c = orig.indexOf(':');
      if (c < 0) return null;
      return { prop: orig.slice(0, c).trim().toLowerCase(), value: orig.slice(c + 1).trim() };
    })
    .filter((x): x is { prop: string; value: string } => !!x && !!x.prop);
}

/** Class names and ids used in selectors. */
export function selectorTokens(prelude: string): { classes: string[]; ids: string[]; elements: string[] } {
  const classes = [...prelude.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
  const ids = [...prelude.matchAll(/#(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
  const elements = [...prelude.replace(/\[[^\]]*\]|:[\w-]+(\([^)]*\))?|::[\w-]+/g, ' ').matchAll(/(?:^|[\s>+~,(])([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1].toLowerCase());
  return { classes, ids, elements };
}

/** Remove comments and collapse whitespace (safe, lossless for rendering). */
export function minifyCss(src: string): string {
  const masked = maskCss(src);
  let out = '';
  for (let i = 0; i < src.length; i++) {
    // Drop characters that belong to comments (masked as spaces where the original isn't).
    if (masked[i] === ' ' && src[i] !== ' ' && src[i] !== '\n' && src[i] !== '\t' && src[i] !== '\r') continue;
    out += src[i];
  }
  // Only whitespace *between lines* is touched, never inside a line, so strings
  // and selectors keep their exact meaning.
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}
