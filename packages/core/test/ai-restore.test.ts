import { describe, expect, it } from 'vitest';
import {
  aiRestore,
  applyAiProposals,
  checkGuardrails,
  cleanAnswer,
  selectAiCandidates,
  isLocalEndpoint,
  AiConsentError,
  AiProviderError,
  type AiProviderConfig,
} from '../src/restore/ai.js';
import { assessText } from '../src/restore/quality.js';
import { diffText, levenshtein, tokenize, errorRates } from '../src/restore/diff.js';
import type { Block, BookDoc } from '../src/doc/model.js';
import { blockText } from '../src/doc/model.js';

const DAMAGED = 'Bu ka1em ç0k gu zel bir ka|em değil, D0ĞRU yaz ~ ve 1923 yılında.';
const FIXED = 'Bu kalem çok güzel bir kalem değil, DOĞRU yaz ve 1923 yılında.';

const book = (): BookDoc => ({
  meta: { title: 'Gizli Başlık', creators: [{ name: 'Gizli Yazar', role: 'aut' }], language: 'tr', subjects: [] },
  chapters: [
    {
      id: 'c1',
      title: 'Bir',
      blocks: [
        { t: 'p', c: [{ t: 'text', v: 'Şehrin ışıkları söndü ve herkes evine döndü.' }] },
        { t: 'p', c: [{ t: 'text', v: DAMAGED }] },
        { t: 'h', level: 2, c: [{ t: 'text', v: 'Kısım' }] },
        { t: 'p', c: [{ t: 'text', v: 'Çok gu ' }, { t: 'em', c: [{ t: 'text', v: 'zel' }] }, { t: 'text', v: ' bir ka1em yazısı burada duruyor.' }] },
      ],
      notes: [{ id: 'n1', label: '1', c: [{ t: 'p', c: [{ t: 'text', v: 'Dipnot metni tamamen temiz durumda.' }] }] }],
    },
  ],
  resources: [],
  warnings: [],
});

interface Call {
  url: string;
  headers: Record<string, string>;
  body: { model: string; messages: { role: string; content: string }[]; stream?: boolean; temperature?: number; options?: { temperature: number } };
}

/** A stand-in for the AI service: answers from a table, records every request. */
function stubFetch(answers: Record<string, string>, opts: { status?: number; shape?: 'openai' | 'ollama' } = {}) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body });
    if (opts.status && opts.status !== 200) return new Response('{"error":"nope"}', { status: opts.status });
    const input = body.messages[body.messages.length - 1].content;
    const content = answers[input] ?? input;
    const json = opts.shape === 'ollama' ? { message: { role: 'assistant', content } } : { choices: [{ message: { role: 'assistant', content } }] };
    return new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fn, calls };
}

const openai: AiProviderConfig = { kind: 'openai', model: 'test-model', apiKey: 'sk-test' };

describe('text quality and diff helpers', () => {
  it('scores damaged paragraphs and explains why', () => {
    expect(assessText('Şehrin ışıkları söndü ve herkes evine döndü.', 'tr').score).toBe(0);
    const q = assessText(DAMAGED, 'tr');
    expect(q.score).toBeGreaterThan(0.3);
    expect(q.reasons.join(' ')).toMatch(/digits inside words/);
    expect(q.reasons.join(' ')).toMatch(/stray symbols/);
    expect(assessText('A4 kâğıda MP3 ve CO2 yazdım, 1st place.', 'tr').score).toBe(0);
  });

  it('diffs tokens and measures edits', () => {
    expect(tokenize(DAMAGED).join('')).toBe(DAMAGED);
    expect(diffText('Bu ka1em güzel', 'Bu kalem güzel')).toEqual([{ aStart: 2, aEnd: 3, bStart: 2, bEnd: 3, start: 3, end: 8, before: 'ka1em', after: 'kalem' }]);
    expect(diffText('a b c d e f', 'u v w x y z', 3)).toBeNull();
    expect(diffText('aynı', 'aynı')).toEqual([]);
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(levenshtein('kitten', 'sitting', 1)).toBe(2);
    const e = errorRates('abc def', 'abd def');
    expect(e.cer).toBeCloseTo(1 / 7);
    expect(e.wer).toBeCloseTo(1 / 2);
  });
});

describe('AI restoration', () => {
  it('selects only damaged paragraphs and shows why', () => {
    const c = selectAiCandidates(book());
    expect(c.map((x) => x.id)).toEqual(['ai:0:1', 'ai:0:3']);
    expect(c[0].reasons.length).toBeGreaterThan(0);
    expect(selectAiCandidates(book(), { only: ['ai:0:0'] }).map((x) => x.id)).toEqual(['ai:0:0']);
  });

  it('sends nothing without consent', async () => {
    const s = stubFetch({});
    await expect(aiRestore(book(), { provider: openai, consent: false, fetch: s.fn })).rejects.toBeInstanceOf(AiConsentError);
    expect(s.calls).toEqual([]);
  });

  it('sends only suspect paragraphs, without metadata, and returns reviewable proposals', async () => {
    const s = stubFetch({ [DAMAGED]: FIXED });
    const r = await aiRestore(book(), { provider: openai, consent: true, fetch: s.fn });
    expect(s.calls.length).toBe(2);
    const call = s.calls[0];
    expect(call.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(call.headers.authorization).toBe('Bearer sk-test');
    expect(call.body.model).toBe('test-model');
    expect(call.body.temperature).toBe(0);
    expect(call.body.messages[0].content).toMatch(/Turkish/);
    expect(call.body.messages[1].content).toBe(DAMAGED);
    const everything = JSON.stringify(s.calls);
    for (const secret of ['Gizli Başlık', 'Gizli Yazar', 'Şehrin ışıkları', 'Dipnot metni']) expect(everything).not.toContain(secret);
    expect(r.local).toBe(false);
    expect(r.sent).toBe(2);
    expect(r.unchanged).toEqual(['ai:0:3']);
    expect(r.proposals).toHaveLength(1);
    const p = r.proposals[0];
    expect(p.after).toBe(FIXED);
    expect(p.hunks.map((h) => [h.before, h.after])).toEqual([
      ['ka1em', 'kalem'],
      ['ç0k', 'çok'],
      ['gu zel', 'güzel'],
      ['ka|em', 'kalem'],
      ['D0ĞRU', 'DOĞRU'],
      [' ~', ''],
    ]);
    // Nothing is applied until the user accepts.
    expect(blockText(book().chapters[0].blocks[1])).toBe(DAMAGED);
    const all = applyAiProposals(book(), r.proposals, 'all');
    expect(blockText(all.book.chapters[0].blocks[1])).toBe(FIXED);
    const some = applyAiProposals(book(), r.proposals, [p.hunks[0].id, p.hunks[4].id]);
    expect(blockText(some.book.chapters[0].blocks[1])).toBe('Bu kalem ç0k gu zel bir ka|em değil, DOĞRU yaz ~ ve 1923 yılında.');
    expect(some.applied.sort()).toEqual([p.hunks[0].id, p.hunks[4].id].sort());
  });

  it('rejects answers that rewrite, add, drop or renumber', () => {
    expect(checkGuardrails(DAMAGED, FIXED).ok).toBe(true);
    const paraphrase = checkGuardrails(DAMAGED, 'Bu kalem gerçekten çok güzel, harika bir kalem; doğru yazmalısın, 1923 yılında.');
    expect(paraphrase.ok).toBe(false);
    expect(paraphrase.reasons.join(' | ')).toMatch(/added words|rewrote|length/);
    const numbers = checkGuardrails(DAMAGED, FIXED.replace('1923', '1924'));
    expect(numbers.reasons).toEqual(expect.arrayContaining(['new number 1924', 'numbers removed or changed: 1923']));
    expect(checkGuardrails(DAMAGED, `**Bu** ${FIXED.slice(3)}`).reasons).toContain('added markup');
    // A dropped word is refused whichever way the diff aligns it.
    const dropped = checkGuardrails(DAMAGED, FIXED.replace(' bir', ''));
    expect(dropped.ok).toBe(false);
    expect(dropped.reasons.join(' ')).toMatch(/removed words|rewrote/);
    expect(checkGuardrails('Şehrin ışıkları bugün yine erkenden söndü.', 'Şehrin ışıkları yine erkenden söndü.').reasons.join(' ')).toMatch(/removed words/);
    // A number recovered from an OCR-garbled token is allowed.
    expect(checkGuardrails('Bu olay 19O5 yılında oldu, herkes biliyor.', 'Bu olay 1905 yılında oldu, herkes biliyor.').ok).toBe(true);
  });

  it('records rejected answers instead of proposing them', async () => {
    const s = stubFetch({ [DAMAGED]: 'Tamamen farklı bir cümle yazdım ve hiçbir şey aynı değil artık burada.' });
    const r = await aiRestore(book(), { provider: openai, consent: true, fetch: s.fn });
    expect(r.proposals).toEqual([]);
    expect(r.rejected[0].id).toBe('ai:0:1');
    expect(r.rejected[0].reasons.length).toBeGreaterThan(0);
  });

  it('cleans reasoning blocks, fences and wrapping quotes from answers', () => {
    expect(cleanAnswer('<think>hmm, ı vs i…</think>\n“Bu kalem.”', 'Bu ka1em.')).toBe('Bu kalem.');
    expect(cleanAnswer('```\nBu kalem.\n```', 'Bu ka1em.')).toBe('Bu kalem.');
    expect(cleanAnswer('“Gel” dedi.', '“Ge1” dedi.')).toBe('“Gel” dedi.');
  });

  it('talks to Ollama natively and Qwen in compatible mode', async () => {
    const s = stubFetch({ [DAMAGED]: `<think>düşünüyorum</think>${FIXED}` }, { shape: 'ollama' });
    const r = await aiRestore(book(), { provider: { kind: 'ollama', model: 'qwen2.5' }, consent: true, fetch: s.fn });
    expect(s.calls[0].url).toBe('http://localhost:11434/api/chat');
    expect(s.calls[0].body.stream).toBe(false);
    expect(s.calls[0].body.options).toEqual({ temperature: 0 });
    expect(s.calls[0].headers.authorization).toBeUndefined();
    expect(r.local).toBe(true);
    expect(r.proposals[0].after).toBe(FIXED);
    const q = stubFetch({ [DAMAGED]: FIXED });
    const rq = await aiRestore(book(), { provider: { kind: 'qwen', model: 'qwen-plus', apiKey: 'k' }, consent: true, fetch: q.fn });
    expect(q.calls[0].url).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions');
    expect(rq.local).toBe(false);
    expect(isLocalEndpoint('http://127.0.0.1:8080/v1')).toBe(true);
    expect(isLocalEndpoint('http://[::1]:11434')).toBe(true);
    expect(isLocalEndpoint('https://example.com')).toBe(false);
  });

  it('stops on configuration errors and on cancellation', async () => {
    const s = stubFetch({}, { status: 401 });
    await expect(aiRestore(book(), { provider: openai, consent: true, fetch: s.fn })).rejects.toBeInstanceOf(AiProviderError);
    expect(s.calls.length).toBe(1);
    const ctl = new AbortController();
    ctl.abort();
    await expect(aiRestore(book(), { provider: openai, consent: true, fetch: stubFetch({}).fn, signal: ctl.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('applies hunks inside formatting and skips those that cross it or are stale', async () => {
    const formatted = 'Çok gu zel bir ka1em yazısı burada duruyor.';
    const s = stubFetch({ [formatted]: 'Çok güzel bir kalem yazısı burada duruyor.', [DAMAGED]: FIXED });
    const r = await aiRestore(book(), { provider: openai, consent: true, fetch: s.fn });
    const p = r.proposals.find((x) => x.id === 'ai:0:3')!;
    expect(p.hunks.map((h) => h.before)).toEqual(['gu zel', 'ka1em']);
    const out = applyAiProposals(book(), [p], 'all');
    const para = out.book.chapters[0].blocks[3] as Extract<Block, { t: 'p' }>;
    expect(blockText(para)).toBe('Çok gu zel bir kalem yazısı burada duruyor.');
    expect(para.c.map((i) => i.t)).toEqual(['text', 'em', 'text']);
    expect(out.skipped).toEqual([{ id: p.hunks[0].id, reason: 'crosses formatting boundaries' }]);
    const changed = book();
    (changed.chapters[0].blocks[3] as Extract<Block, { t: 'p' }>).c.push({ t: 'text', v: ' Ek.' });
    expect(applyAiProposals(changed, [p], 'all').skipped.map((x) => x.reason)).toEqual(['the paragraph changed after the proposal was made', 'the paragraph changed after the proposal was made']);
  });
});
