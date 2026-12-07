/**
 * Cheap, explainable text-quality signals for a paragraph: OCR garbage,
 * encoding remnants, broken words. Used to list suspicious paragraphs for
 * review and to choose what (if anything) is offered to AI restoration.
 */

export interface TextQuality {
  /** 0 = looks clean, 1 = very likely damaged. */
  score: number;
  reasons: string[];
  words: number;
}

const VOWELS: Record<string, string> = {
  tr: 'aeıioöuüâîû',
  en: 'aeiouy',
  de: 'aeiouyäöü',
  fr: 'aeiouyàâæéèêëîïôœùûü',
  es: 'aeiouáéíóúü',
  it: 'aeiouàèéìíîòóùú',
  pt: 'aeiouáâãàéêíóôõú',
  nl: 'aeiouyé',
};

/** Score a paragraph. Short paragraphs are judged leniently. */
export function assessText(text: string, language = 'en'): TextQuality {
  const lang = language.split('-')[0].toLowerCase();
  const tokens = text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’]*/gu) ?? [];
  const words = tokens.filter((t) => /\p{L}/u.test(t));
  const reasons: string[] = [];
  let penalty = 0;
  const add = (n: number, weight: number, reason: string) => {
    if (n > 0) {
      penalty += n * weight;
      reasons.push(`${reason} (${n})`);
    }
  };

  // Letters and digits mixed inside one word: "ka1em", "D0ĞRU" (but not "1st", "MP3", "A4", "H2O", "CO2").
  const mixed = tokens.filter(
    (t) =>
      /\p{L}/u.test(t) &&
      /\d/.test(t) &&
      !/^\d+(?:st|nd|rd|th|s|e|er|ème|º|ª)$/iu.test(t) &&
      // Capitals with digits are codes and formulas, unless a 0/1/5 sits between letters.
      (/\p{L}[015]\p{L}/u.test(t) || !/^(?:\p{Lu}\d*)+$/u.test(t)),
  );
  add(mixed.length, 1.5, 'digits inside words');

  // Characters OCR engines emit for specks and rules, private-use glyphs, replacement characters.
  const odd = (text.match(/[|~^_\\{}<>¦¬¤■□▪▫◆◇●○★☐�-\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g) ?? []).length;
  add(odd, 1, 'stray symbols');

  // Encoding remnants.
  const moji = (text.match(/[ÃÂ][\u0080-¿]|Ä[±°\u009fŸž]|Å[\u009fŸž]|â€/g) ?? []).length;
  add(moji, 2, 'encoding remnants');

  // Lower-to-upper case switches inside a word: "kElime" (names like "McDonald" are rare enough).
  const caseNoise = words.filter((w) => /\p{Ll}\p{Lu}/u.test(w) && !/^(?:Mc|Mac|O’|O'|d’|d'|l’|l')/u.test(w) && !/^\p{Ll}\p{Lu}/u.test(w)).length;
  add(caseNoise, 1, 'mixed case inside words');

  // Long words without vowels are not words in these languages.
  const vowels = VOWELS[lang];
  if (vowels) {
    const vre = new RegExp(`[${vowels}]`, 'iu');
    const noVowel = words.filter((w) => w.length >= 5 && !vre.test(w.toLocaleLowerCase(lang)) && w !== w.toLocaleUpperCase(lang)).length;
    add(noVowel, 1.5, 'long words without vowels');
  }

  // Letter-spaced or shattered text: "b u r a d a".
  const singles = text.match(/(?:^|\s)(?:\p{L}\s){3,}\p{L}(?=\s|$)/gu)?.length ?? 0;
  add(singles, 2, 'letters separated by spaces');

  // Absurdly long tokens are usually words glued together.
  add(words.filter((w) => w.length > 32).length, 1, 'very long words');

  // Doubled punctuation that is not an ellipsis: ",,", ".,", ";;".
  add((text.match(/[,;:]{2,}|\.,|,\./g) ?? []).length, 0.5, 'doubled punctuation');

  const n = Math.max(words.length, 1);
  // Few-word paragraphs: one oddity should not make them "very damaged".
  const score = Math.min(1, penalty / Math.max(n, 8));
  return { score: Number(score.toFixed(3)), reasons, words: words.length };
}
