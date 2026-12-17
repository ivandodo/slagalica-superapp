import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { classifyLetterKey, mapKeyToCyrillic } from '../lib/cyrillic';
import { countStopTokens, isVoiceStopSupported } from '../lib/voiceStop';
import { RawDictionaryPayload, SlagalicaDictionary } from '../lib/dictionary';
import {
  canFormFromBoard,
  evaluateSinglePlayerRound,
  evaluateTwoPlayerRound,
  generateGuaranteedBoard,
} from '../lib/gameEngine';

let dict: SlagalicaDictionary;

beforeAll(() => {
  const jsonPath = path.resolve(__dirname, '../../public/dictionary.json');
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as RawDictionaryPayload;
  dict = new SlagalicaDictionary(raw);
});

describe('Serbian Cyrillic Slagalica Dictionary Rules', () => {
  it('loads over 150,000 Cyrillic words of lengths 2..12', () => {
    expect(dict.totalWords).toBeGreaterThan(150_000);
    expect(dict.seeds10.length).toBeGreaterThan(1000);
    expect(dict.seeds11.length).toBeGreaterThan(800);
    expect(dict.seeds12.length).toBeGreaterThan(400);
  });

  it('accepts nominative singular AND nominative plural for nouns, rejecting oblique cases', () => {
    expect(dict.has('КУЋА')).toBe(true);
    expect(dict.has('КУЋЕ')).toBe(true);
    expect(dict.has('КУЋАМА')).toBe(false);

    expect(dict.has('РАЧУНАР')).toBe(true);
    expect(dict.has('РАЧУНАРИ')).toBe(true);
    expect(dict.has('РАЧУНАРИМА')).toBe(false);
    expect(dict.has('РАЧУНАРОМ')).toBe(false);

    expect(dict.has('ЧОВЕК')).toBe(true);
    expect(dict.has('ЉУДИ')).toBe(true);
    expect(dict.has('ЉУДИМА')).toBe(false);

    expect(dict.has('ДЕТЕ')).toBe(true);
    expect(dict.has('ДЕЦА')).toBe(true);
    expect(dict.has('ДЕЦОМ')).toBe(false);
  });

  it('accepts nominative singular AND nominative plural for adjectives, rejecting oblique cases and comparatives', () => {
    expect(dict.has('ЗЕЛЕН')).toBe(true);
    expect(dict.has('ЗЕЛЕНИ')).toBe(true);
    expect(dict.has('ЗЕЛЕНЕ')).toBe(true);
    expect(dict.has('ЗЕЛЕНА')).toBe(true);
    expect(dict.has('ЗЕЛЕНОГ')).toBe(false);
    expect(dict.has('ЗЕЛЕНИМА')).toBe(false);
    expect(dict.has('ЗЕЛЕНИЈИ')).toBe(false);
    expect(dict.has('НАЈЗЕЛЕНИЈИ')).toBe(false);
  });

  it('accepts valid не- (PFX 19) prefixed nominative forms and rejects oblique cases', () => {
    expect(dict.has('ОСПОРЕНА')).toBe(true);
    expect(dict.has('НЕОСПОРЕНА')).toBe(true);
    expect(dict.has('НЕОСПОРЕН')).toBe(true);
    expect(dict.has('НЕОСПОРЕНО')).toBe(true);
    expect(dict.has('НЕОСПОРЕНИ')).toBe(true);
    expect(dict.has('НЕОСПОРЕНЕ')).toBe(true);
    expect(dict.has('НЕОТВОРЕНА')).toBe(true);

    expect(dict.has('НЕОСПОРЕНОГ')).toBe(false);
    expect(dict.has('ОСПОРЕНОМ')).toBe(false);
  });

  it('accepts verb infinitives and rejects finite/past/gerund verb forms and proper nouns', () => {
    expect(dict.has('ПРОГРАМИРАТИ')).toBe(true);
    expect(dict.has('ПИСАТИ')).toBe(true);
    expect(dict.has('РАДИТИ')).toBe(true);
    expect(dict.has('НАДЖИВЕТИ')).toBe(true);

    expect(dict.has('РАДИМ')).toBe(false);
    expect(dict.has('ПИСАО')).toBe(false);
    expect(dict.has('РАДЕЋИ')).toBe(false);

    expect(dict.has('БЕОГРАД')).toBe(false);
    expect(dict.has('СРБИЈА')).toBe(false);
    expect(dict.has('ПЕТРОВИЋ')).toBe(false);
    expect(dict.has('СРПСКИ')).toBe(true);
    expect(dict.has('БЕОГРАДСКИ')).toBe(true);
  });

  it('treats Љ, Њ, Џ as single Cyrillic letters', () => {
    expect('ПРИЈАТЕЉСТВО'.length).toBe(12);
    expect(dict.has('ПРИЈАТЕЉСТВО')).toBe(true);
    expect('КЊИЖЕВНОСТ'.length).toBe(10);
    expect(dict.has('КЊИЖЕВНОСТ')).toBe(true);
    expect(dict.has('КЊИЖЕВНОСТИ')).toBe(true);
  });

  it('enforces Strict Ekavian and Pravopis (RTS TV Slagalica standard)', () => {
    // Ekavian counterparts must be accepted
    for (const w of [
      'МЛЕКО',
      'ВРЕМЕ',
      'ПЕСМА',
      'СЕВЕР',
      'МЕСТО',
      'ЛЕТО',
      'ЛЕПОТА',
      'РЕШЕЊЕ',
      'НАДЖИВЕТИ',
    ]) {
      expect(dict.has(w), `${w} should be accepted`).toBe(true);
    }

    // Ijekavian yat-reflex variants must be rejected
    for (const w of [
      'МЛИЈЕКО',
      'ВРИЈЕМЕ',
      'ПЈЕСМА',
      'СЈЕВЕР',
      'МЈЕСТО',
      'ЉЕТО',
      'ЉЕПОТА',
      'РЈЕШЕЊЕ',
      'НАДЖИВЈЕТИ',
      'ПРИМИЈЕНИТИ',
      'ДВИЈЕ',
      'ПРИЈЕ',
      'ГДЈЕ',
    ]) {
      expect(dict.has(w), `${w} should be rejected`).toBe(false);
    }

    // Genuine Ekavian words containing ије / је / ље / ње must remain accepted
    for (const w of [
      'ОРИЈЕНТАЦИЈА',
      'КЛИЈЕНТИ',
      'ХИГИЈЕНА',
      'ПРИЈАТЕЉСТВО',
      'ОДЕЉЕЊЕ',
      'ПОЉЕ',
      'ЗЕМЉА',
      'КУХИЊА',
      'ВИЗИЈЕ',
      'ПОЛИЦИЈЕ',
      'МЊЕЊЕ',
    ]) {
      expect(dict.has(w), `${w} should be preserved`).toBe(true);
    }

    // Pravopis cleanup: standard нј forms accepted, non-standard њ forms rejected
    expect(dict.has('КОНЈУГАЦИЈА')).toBe(true);
    expect(dict.has('КОЊУГАЦИЈА')).toBe(false);
    expect(dict.has('КОЊУНКТИВ')).toBe(false);
    expect(dict.has('ИНЈЕКЦИЈА')).toBe(true);
    expect(dict.has('ИЊЕКЦИЈА')).toBe(false);
  });
});

describe('Fake Letter Randomizer & Longest-Word Solver', () => {
  it('ALWAYS generates 12 letters whose longest valid word has at least 10 letters', () => {
    const used = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const board = generateGuaranteedBoard(dict, used);
      expect(board.letters).toHaveLength(12);
      expect(board.maxLength).toBeGreaterThanOrEqual(10);
      expect(board.maxLength).toBeLessThanOrEqual(12);
      expect(board.longestWord.length).toBe(board.maxLength);
      expect(dict.has(board.longestWord)).toBe(true);
      expect(canFormFromBoard(board.longestWord, board.letters)).toBe(true);
    }
  });
});

describe('Scoring Engine (Single Player & Two-Player)', () => {
  it('awards 2 pts/letter + bonuses and rejects unavailable tile multiplicities', () => {
    const board = generateGuaranteedBoard(dict);
    const maxEval = evaluateSinglePlayerRound(board.longestWord, board, dict);
    expect(maxEval.status).toBe('valid');
    expect(maxEval.basePoints).toBe(board.maxLength * 2);
    expect(maxEval.maxWordBonus).toBe(5);
    expect(maxEval.totalPoints).toBe(board.maxLength * 2 + 5);

    // Non-existent / over-used letters
    const badEval = evaluateSinglePlayerRound('АААААААААААА', board, dict);
    expect(badEval.totalPoints).toBe(0);
    expect(badEval.status).not.toBe('valid');
  });

  it('awards +3 length bonus to longer word or priority player on tie in 2-player mode', () => {
    const letters = Array.from('ПРИЈАТЕЉСТВО');
    const solved = dict.findBestWords(letters);
    const board = {
      letters: letters as never[],
      seedWord: 'ПРИЈАТЕЉСТВО',
      ...solved,
    };

    // Blue finds ПРИЈАТЕЉ (8 letters), Red finds ПОСТЕЉА (7 letters)
    const res1 = evaluateTwoPlayerRound('ПРИЈАТЕЉ', 'ПОСТЕЉА', board, dict, 'red');
    expect(res1.blue.status).toBe('valid');
    expect(res1.red.status).toBe('valid');
    expect(res1.blue.totalPoints).toBe(8 * 2 + 3);
    expect(res1.red.totalPoints).toBe(7 * 2);

    // Equal length tie -> priorityPlayer gets +3
    const resTie = evaluateTwoPlayerRound('ПРИЈАТЕЉ', 'ПРИЈАТЕЉ', board, dict, 'red');
    expect(resTie.blue.totalPoints).toBe(8 * 2);
    expect(resTie.red.totalPoints).toBe(8 * 2 + 3);
  });
});

describe('Cyrillic Keyboard Classification', () => {
  it('classifies Serbian Cyrillic letters, non-Cyrillic letters, and non-letter keys', () => {
    expect(classifyLetterKey('о')).toEqual({ kind: 'cyrillic', letter: 'О' });
    expect(classifyLetterKey('љ')).toEqual({ kind: 'cyrillic', letter: 'Љ' });
    expect(classifyLetterKey('Ш')).toEqual({ kind: 'cyrillic', letter: 'Ш' });

    expect(classifyLetterKey('o')).toEqual({ kind: 'non-cyrillic' });
    expect(classifyLetterKey('q')).toEqual({ kind: 'non-cyrillic' });
    expect(classifyLetterKey('č')).toEqual({ kind: 'non-cyrillic' });
    expect(classifyLetterKey('ß')).toEqual({ kind: 'non-cyrillic' });

    expect(classifyLetterKey('Enter')).toBeNull();
    expect(classifyLetterKey(' ')).toBeNull();
    expect(classifyLetterKey('1')).toBeNull();

    expect(mapKeyToCyrillic('q')).toBeNull();
  });
});

describe('Voice СТОП Token Detection', () => {
  it('counts whole-token stop variants and returns false for support in Node', () => {
    expect(countStopTokens('стоп')).toBe(1);
    expect(countStopTokens('Стоп!')).toBe(1);
    expect(countStopTokens('stop stop')).toBe(2);
    expect(countStopTokens('стоп, стоп и стоп')).toBe(3);
    expect(countStopTokens('штоп')).toBe(1);

    expect(countStopTokens('стопало')).toBe(0);
    expect(countStopTokens('аутостоп')).toBe(0);
    expect(countStopTokens('')).toBe(0);

    expect(isVoiceStopSupported()).toBe(false);
  });
});
