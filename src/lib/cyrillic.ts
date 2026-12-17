// 30-letter Serbian Cyrillic alphabet (Азбука)
export const AZBUKA = [
  'А', 'Б', 'В', 'Г', 'Д', 'Ђ',
  'Е', 'Ж', 'З', 'И', 'Ј', 'К',
  'Л', 'Љ', 'М', 'Н', 'Њ', 'О',
  'П', 'Р', 'С', 'Т', 'Ћ', 'У',
  'Ф', 'Х', 'Ц', 'Ч', 'Џ', 'Ш',
] as const;

export type CyrillicLetter = (typeof AZBUKA)[number];

export const VOWELS = new Set<string>(['А', 'Е', 'И', 'О', 'У']);

// Map each uppercase Cyrillic letter to 0..29 index for fast 30-bit bitmasking
export const LETTER_TO_INDEX = new Map<string, number>(
  AZBUKA.map((ch, idx) => [ch, idx])
);

// Natural Serbian letter weights for padding extra letters (when seed word is 10 or 11 chars)
export const VOWEL_WEIGHTS: Array<[CyrillicLetter, number]> = [
  ['А', 28],
  ['Е', 24],
  ['И', 25],
  ['О', 23],
  ['У', 11],
];

export const CONSONANT_WEIGHTS: Array<[CyrillicLetter, number]> = [
  ['Н', 16],
  ['Р', 15],
  ['С', 15],
  ['Т', 14],
  ['Ј', 12],
  ['К', 11],
  ['Л', 10],
  ['М', 10],
  ['В', 10],
  ['П', 9],
  ['Д', 9],
  ['З', 6],
  ['Б', 5],
  ['Г', 5],
  ['Ш', 4],
  ['Ч', 4],
  ['Ц', 4],
  ['Ж', 3],
  ['Ћ', 3],
  ['Х', 2],
  ['Њ', 2],
  ['Љ', 2],
  ['Ђ', 2],
  ['Ф', 1],
  ['Џ', 1],
];

// Keyboard single-key mapping (Serbian Cyrillic only)
const KEY_TO_CYRILLIC: Record<string, CyrillicLetter> = {
  'а': 'А', 'б': 'Б', 'в': 'В', 'г': 'Г', 'д': 'Д', 'ђ': 'Ђ',
  'е': 'Е', 'ж': 'Ж', 'з': 'З', 'и': 'И', 'ј': 'Ј', 'к': 'К',
  'л': 'Л', 'љ': 'Љ', 'м': 'М', 'н': 'Н', 'њ': 'Њ', 'о': 'О',
  'п': 'П', 'р': 'Р', 'с': 'С', 'т': 'Т', 'ћ': 'Ћ', 'у': 'У',
  'ф': 'Ф', 'х': 'Х', 'ц': 'Ц', 'ч': 'Ч', 'џ': 'Џ', 'ш': 'Ш',
};

export function mapKeyToCyrillic(key: string): CyrillicLetter | null {
  if (!key || key.length !== 1) return null;
  return KEY_TO_CYRILLIC[key.toLowerCase()] ?? null;
}

export type LetterKeyClass =
  | { kind: 'cyrillic'; letter: CyrillicLetter }
  | { kind: 'non-cyrillic' }
  | null;

export function classifyLetterKey(key: string): LetterKeyClass {
  if (!key || key.length !== 1 || !/\p{L}/u.test(key)) return null;
  const letter = mapKeyToCyrillic(key);
  if (letter) {
    return { kind: 'cyrillic', letter };
  }
  return { kind: 'non-cyrillic' };
}

export function normalizeCyrillicWord(input: string): string {
  const upper = input.trim().toUpperCase();
  let result = '';
  for (const ch of upper) {
    if (LETTER_TO_INDEX.has(ch)) {
      result += ch;
    } else {
      const mapped = KEY_TO_CYRILLIC[ch.toLowerCase()];
      if (mapped) result += mapped;
    }
  }
  return result;
}

export function computeWordMask(upperWord: string): number {
  let mask = 0;
  for (let i = 0; i < upperWord.length; i++) {
    const idx = LETTER_TO_INDEX.get(upperWord[i]);
    if (idx === undefined) return -1;
    mask |= 1 << idx;
  }
  return mask;
}
