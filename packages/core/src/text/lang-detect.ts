/**
 * Tiny stop-word based language guesser for the languages LibrePub users
 * most often need. Used only to *suggest* a language (a risky repair the
 * user approves), never silently.
 */
const STOPWORDS: Record<string, string[]> = {
  tr: ['ve', 'bir', 'bu', 'da', 'de', 'için', 'ile', 'ne', 'çok', 'gibi', 'daha', 'ama', 'o', 'ben', 'sen', 'diye', 'kadar', 'sonra', 'her', 'şey', 'değil', 'mi', 'olan', 'olarak'],
  en: ['the', 'and', 'of', 'to', 'a', 'in', 'is', 'that', 'it', 'was', 'he', 'for', 'with', 'as', 'his', 'on', 'be', 'at', 'by', 'had', 'not', 'are', 'but', 'from'],
  de: ['der', 'die', 'und', 'in', 'den', 'von', 'zu', 'das', 'mit', 'sich', 'des', 'auf', 'für', 'ist', 'im', 'dem', 'nicht', 'ein', 'eine', 'als', 'auch', 'es', 'an', 'er'],
  fr: ['le', 'de', 'la', 'et', 'les', 'des', 'en', 'un', 'du', 'une', 'que', 'est', 'pour', 'qui', 'dans', 'par', 'pas', 'au', 'sur', 'ne', 'se', 'il', 'avec', 'plus'],
  es: ['de', 'la', 'que', 'el', 'en', 'y', 'a', 'los', 'del', 'se', 'las', 'por', 'un', 'para', 'con', 'no', 'una', 'su', 'al', 'lo', 'como', 'más', 'pero', 'sus'],
  it: ['di', 'e', 'il', 'la', 'che', 'a', 'in', 'per', 'un', 'del', 'non', 'è', 'una', 'si', 'le', 'con', 'della', 'gli', 'da', 'i', 'come', 'ma', 'lo', 'al'],
  pt: ['de', 'a', 'o', 'que', 'e', 'do', 'da', 'em', 'um', 'para', 'é', 'com', 'não', 'uma', 'os', 'no', 'se', 'na', 'por', 'mais', 'as', 'dos', 'como', 'mas'],
  nl: ['de', 'en', 'van', 'het', 'een', 'in', 'is', 'dat', 'op', 'te', 'zijn', 'voor', 'met', 'die', 'niet', 'aan', 'er', 'om', 'ook', 'als', 'maar', 'bij', 'of', 'nog'],
};

const SETS = Object.fromEntries(Object.entries(STOPWORDS).map(([k, v]) => [k, new Set(v)]));

export interface LanguageGuess {
  language: string;
  confidence: number;
}

export function detectLanguage(text: string): LanguageGuess | null {
  const words = text.toLocaleLowerCase('tr').match(/[\p{L}']+/gu)?.slice(0, 5000) ?? [];
  if (words.length < 20) return null;
  const scores: Record<string, number> = {};
  for (const w of words) for (const [lang, set] of Object.entries(SETS)) if (set.has(w)) scores[lang] = (scores[lang] ?? 0) + 1;
  // Turkish-specific letters are a strong signal.
  const trLetters = (text.match(/[ğışĞİŞ]/g) ?? []).length;
  if (trLetters) scores.tr = (scores.tr ?? 0) + trLetters * 0.5;
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return null;
  const [best, s] = ranked[0];
  const second = ranked[1]?.[1] ?? 0;
  const confidence = Math.min(1, (s - second) / Math.max(1, s) + Math.min(0.5, s / words.length));
  return { language: best, confidence: Number(confidence.toFixed(2)) };
}
