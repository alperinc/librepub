/**
 * Token-level diff (Myers' O(ND) algorithm) and edit distances, used to turn
 * a corrected paragraph into small reviewable changes and to measure how
 * much a correction moved away from the original.
 */

/** Words (letters, marks, digits, inner apostrophes), whitespace runs or single other characters. Joining the tokens gives the input back. */
export function tokenize(s: string): string[] {
  return s.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’]*|\s+|[^]/gu) ?? [];
}

export interface Hunk {
  /** Token range in the original. */
  aStart: number;
  aEnd: number;
  /** Token range in the revision. */
  bStart: number;
  bEnd: number;
  /** Character range in the original text. */
  start: number;
  end: number;
  before: string;
  after: string;
}

/**
 * Myers diff over two token arrays. Returns the changed regions, or null if
 * the inputs differ by more than `maxEdits` insertions + deletions.
 */
export function diffTokens(a: string[], b: string[], maxEdits = Infinity): Hunk[] | null {
  // Common prefix and suffix are cheap and keep the search small.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const n = A.length;
  const m = B.length;
  const ops: ('=' | '-' | '+')[] = [];
  if (n === 0 || m === 0) {
    for (let i = 0; i < n; i++) ops.push('-');
    for (let j = 0; j < m; j++) ops.push('+');
    if (n + m > maxEdits) return null;
  } else {
    const max = n + m;
    const limit = Math.min(max, maxEdits);
    const off = max + 1;
    const v = new Int32Array(2 * max + 3);
    const trace: Int32Array[] = [];
    let found = false;
    for (let d = 0; d <= limit && !found; d++) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && A[x] === B[y]) {
          x++;
          y++;
        }
        v[off + k] = x;
        if (x >= n && y >= m) {
          found = true;
          break;
        }
      }
    }
    if (!found) return null;
    // Walk back through the trace.
    let x = n;
    let y = m;
    const rev: ('=' | '-' | '+')[] = [];
    for (let d = trace.length - 1; d >= 0; d--) {
      const tv = trace[d];
      const k = x - y;
      const prevK = k === -d || (k !== d && tv[off + k - 1] < tv[off + k + 1]) ? k + 1 : k - 1;
      const prevX = d === 0 ? 0 : tv[off + prevK];
      const prevY = d === 0 ? 0 : prevX - prevK;
      while (x > prevX && y > prevY) {
        rev.push('=');
        x--;
        y--;
      }
      if (d > 0) rev.push(x === prevX ? '+' : '-');
      x = prevX;
      y = prevY;
    }
    ops.push(...rev.reverse());
  }

  // Group the edit script into hunks, in original coordinates.
  const hunks: Hunk[] = [];
  const charAt: number[] = [0];
  for (const t of a) charAt.push(charAt[charAt.length - 1] + t.length);
  let i = pre;
  let j = pre;
  let cur: { aStart: number; bStart: number } | null = null;
  const close = () => {
    if (!cur) return;
    const before = a.slice(cur.aStart, i).join('');
    const after = b.slice(cur.bStart, j).join('');
    hunks.push({ aStart: cur.aStart, aEnd: i, bStart: cur.bStart, bEnd: j, start: charAt[cur.aStart], end: charAt[i], before, after });
    cur = null;
  };
  for (const op of ops) {
    if (op === '=') {
      close();
      i++;
      j++;
    } else {
      cur ??= { aStart: i, bStart: j };
      if (op === '-') i++;
      else j++;
    }
  }
  close();
  return coalesce(hunks, a, b, charAt);
}

const hasWord = (s: string) => /[\p{L}\p{N}]/u.test(s);

/**
 * A hunk that only adds or only removes words next to another change, with
 * nothing but whitespace between them, is the same edit split differently
 * ("gu zel" → "güzel" can come out as "gu"→"güzel" plus "zel " removed):
 * merge them and trim the tokens both sides share.
 */
function coalesce(hunks: Hunk[], a: string[], b: string[], charAt: number[]): Hunk[] {
  const lonely = (h: Hunk) => hasWord(h.before) !== hasWord(h.after);
  const out: Hunk[] = [];
  for (const h of hunks) {
    const prev = out[out.length - 1];
    if (prev && (lonely(h) || lonely(prev)) && a.slice(prev.aEnd, h.aStart).every((t) => /^\s+$/.test(t))) {
      let aStart = prev.aStart;
      let aEnd = h.aEnd;
      let bStart = prev.bStart;
      let bEnd = h.bEnd;
      while (aStart < aEnd && bStart < bEnd && a[aStart] === b[bStart]) {
        aStart++;
        bStart++;
      }
      while (aEnd > aStart && bEnd > bStart && a[aEnd - 1] === b[bEnd - 1]) {
        aEnd--;
        bEnd--;
      }
      out[out.length - 1] = { aStart, aEnd, bStart, bEnd, start: charAt[aStart], end: charAt[aEnd], before: a.slice(aStart, aEnd).join(''), after: b.slice(bStart, bEnd).join('') };
    } else out.push(h);
  }
  return out;
}

/** Diff two strings at token level. */
export function diffText(before: string, after: string, maxEdits?: number): Hunk[] | null {
  return diffTokens(tokenize(before), tokenize(after), maxEdits);
}

/** Levenshtein distance; stops early and returns `max + 1` once the distance must exceed `max`. */
export function levenshtein(a: string | string[], b: string | string[], max = Infinity): number {
  const A = typeof a === 'string' ? [...a] : a;
  const B = typeof b === 'string' ? [...b] : b;
  if (A.length < B.length) return levenshtein(B, A, max);
  if (A.length - B.length > max) return max + 1;
  if (B.length === 0) return A.length;
  let prev = new Uint32Array(B.length + 1);
  let row = new Uint32Array(B.length + 1);
  for (let j = 0; j <= B.length; j++) prev[j] = j;
  for (let i = 1; i <= A.length; i++) {
    row[0] = i;
    let best = row[0];
    for (let j = 1; j <= B.length; j++) {
      const cost = A[i - 1] === B[j - 1] ? 0 : 1;
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (row[j] < best) best = row[j];
    }
    if (best > max) return max + 1;
    [prev, row] = [row, prev];
  }
  return prev[B.length];
}

/** Character error rate and word error rate of `hypothesis` against `reference`. */
export function errorRates(reference: string, hypothesis: string): { cer: number; wer: number } {
  const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
  const r = norm(reference);
  const h = norm(hypothesis);
  const rw = r ? r.split(' ') : [];
  const hw = h ? h.split(' ') : [];
  return {
    cer: r.length ? levenshtein(r, h) / [...r].length : h.length ? 1 : 0,
    wer: rw.length ? levenshtein(rw, hw) / rw.length : hw.length ? 1 : 0,
  };
}
