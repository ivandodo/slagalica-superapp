import {
  CONSONANT_WEIGHTS,
  CyrillicLetter,
  LETTER_TO_INDEX,
  normalizeCyrillicWord,
  VOWEL_WEIGHTS,
  VOWELS,
} from './cyrillic';
import { SlagalicaDictionary } from './dictionary';

export type GameMode = 'single' | 'two-player';

export type ValidationStatus =
  | 'valid'
  | 'empty'
  | 'too_short'
  | 'invalid_letters'
  | 'not_in_dictionary';

export interface WordEvaluation {
  word: string;
  status: ValidationStatus;
  message: string;
  basePoints: number;
  lengthBonus: number;
  maxWordBonus: number;
  totalPoints: number;
}

export interface GeneratedBoard {
  letters: CyrillicLetter[];
  seedWord: string;
  longestWord: string;
  maxLength: number;
  longestWords: string[];
  topWords: string[];
}

function pickWeighted(weights: Array<[CyrillicLetter, number]>, rng = Math.random): CyrillicLetter {
  let total = 0;
  for (const [, w] of weights) total += w;
  let r = rng() * total;
  for (const [ch, w] of weights) {
    r -= w;
    if (r <= 0) return ch;
  }
  return weights[0][0];
}

function shuffleInPlace<T>(arr: T[], rng = Math.random): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Fake-randomizes 12 Serbian Cyrillic letters so that the longest possible
 * valid dictionary word is ALWAYS at least 10 letters (10, 11, or 12 letters).
 */
export function generateGuaranteedBoard(
  dict: SlagalicaDictionary,
  usedSeeds: Set<string> = new Set(),
  rng = Math.random
): GeneratedBoard {
  // Choose seed word length bucket: 35% 10-letter, 35% 11-letter, 30% 12-letter
  const roll = rng();
  let pool =
    roll < 0.35 && dict.seeds10.length > 0
      ? dict.seeds10
      : roll < 0.7 && dict.seeds11.length > 0
      ? dict.seeds11
      : dict.seeds12.length > 0
      ? dict.seeds12
      : dict.seeds10;

  let seedWord = pool[Math.floor(rng() * pool.length)];
  for (let tries = 0; tries < 12; tries++) {
    const candidate = pool[Math.floor(rng() * pool.length)];
    if (!usedSeeds.has(candidate)) {
      seedWord = candidate;
      break;
    }
  }

  const letters: CyrillicLetter[] = Array.from(seedWord) as CyrillicLetter[];

  // Pad remaining slots up to 12 while keeping natural Serbian vowel balance (4..6 vowels)
  while (letters.length < 12) {
    const vowelCount = letters.filter((ch) => VOWELS.has(ch)).length;
    const needVowel = vowelCount < 4 ? true : vowelCount >= 6 ? false : rng() < 0.42;
    const extra = needVowel
      ? pickWeighted(VOWEL_WEIGHTS, rng)
      : pickWeighted(CONSONANT_WEIGHTS, rng);
    letters.push(extra);
  }

  shuffleInPlace(letters, rng);

  const solved = dict.findBestWords(letters);

  return {
    letters,
    seedWord,
    longestWord: solved.longestWord || seedWord,
    maxLength: Math.max(solved.maxLength, seedWord.length),
    longestWords: solved.longestWords.length > 0 ? solved.longestWords : [seedWord],
    topWords: solved.topWords.length > 0 ? solved.topWords : [seedWord],
  };
}

export function canFormFromBoard(word: string, boardLetters: string[]): boolean {
  const counts = new Uint8Array(30);
  for (const ch of boardLetters) {
    const idx = LETTER_TO_INDEX.get(ch);
    if (idx !== undefined) counts[idx]++;
  }
  for (const ch of word) {
    const idx = LETTER_TO_INDEX.get(ch);
    if (idx === undefined || counts[idx] === 0) return false;
    counts[idx]--;
  }
  return true;
}

export function validateWord(
  rawWord: string,
  boardLetters: string[],
  dict: SlagalicaDictionary
): { word: string; status: ValidationStatus; message: string } {
  const word = normalizeCyrillicWord(rawWord);
  if (word.length === 0) {
    return { word, status: 'empty', message: 'Није пријављена ниједна реч.' };
  }
  if (word.length < 2) {
    return { word, status: 'too_short', message: 'Реч мора имати најмање 2 слова.' };
  }
  if (!canFormFromBoard(word, boardLetters)) {
    return {
      word,
      status: 'invalid_letters',
      message: 'Реч садржи слова која нису међу понуђених 12 слова.',
    };
  }
  if (!dict.has(word)) {
    return {
      word,
      status: 'not_in_dictionary',
      message: 'Реч није пронађена у речнику дозвољених облика.',
    };
  }
  return {
    word,
    status: 'valid',
    message: `Признаје се реч од ${word.length} слова!`,
  };
}

export function evaluateSinglePlayerRound(
  rawWord: string,
  board: GeneratedBoard,
  dict: SlagalicaDictionary
): WordEvaluation {
  const v = validateWord(rawWord, board.letters, dict);
  if (v.status !== 'valid') {
    return {
      ...v,
      basePoints: 0,
      lengthBonus: 0,
      maxWordBonus: 0,
      totalPoints: 0,
    };
  }

  const basePoints = v.word.length * 2;
  const maxWordBonus = v.word.length >= board.maxLength ? 5 : 0;
  const lengthBonus = v.word.length >= 10 && maxWordBonus === 0 ? 3 : 0;

  return {
    ...v,
    basePoints,
    lengthBonus,
    maxWordBonus,
    totalPoints: basePoints + lengthBonus + maxWordBonus,
  };
}

export function evaluateTwoPlayerRound(
  blueRawWord: string,
  redRawWord: string,
  board: GeneratedBoard,
  dict: SlagalicaDictionary,
  priorityPlayer: 'blue' | 'red'
): { blue: WordEvaluation; red: WordEvaluation } {
  const blueVal = validateWord(blueRawWord, board.letters, dict);
  const redVal = validateWord(redRawWord, board.letters, dict);

  const blueLen = blueVal.status === 'valid' ? blueVal.word.length : 0;
  const redLen = redVal.status === 'valid' ? redVal.word.length : 0;

  let blueLengthBonus = 0;
  let redLengthBonus = 0;

  if (blueLen > 0 || redLen > 0) {
    if (blueLen > redLen) {
      blueLengthBonus = 3;
    } else if (redLen > blueLen) {
      redLengthBonus = 3;
    } else if (blueLen === redLen && blueLen > 0) {
      // Classic TV Slagalica priority bonus when both players find equal-length valid words:
      // the contestant who stopped the letters / reported first in that round gets the +3 bonus
      if (priorityPlayer === 'blue') {
        blueLengthBonus = 3;
      } else {
        redLengthBonus = 3;
      }
    }
  }

  const blueBase = blueLen * 2;
  const redBase = redLen * 2;
  const blueMaxBonus = blueLen > 0 && blueLen >= board.maxLength ? 5 : 0;
  const redMaxBonus = redLen > 0 && redLen >= board.maxLength ? 5 : 0;

  return {
    blue: {
      ...blueVal,
      basePoints: blueBase,
      lengthBonus: blueLengthBonus,
      maxWordBonus: blueMaxBonus,
      totalPoints: blueBase + blueLengthBonus + blueMaxBonus,
    },
    red: {
      ...redVal,
      basePoints: redBase,
      lengthBonus: redLengthBonus,
      maxWordBonus: redMaxBonus,
      totalPoints: redBase + redLengthBonus + redMaxBonus,
    },
  };
}
