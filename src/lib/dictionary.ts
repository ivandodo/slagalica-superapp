import { computeWordMask, LETTER_TO_INDEX } from './cyrillic';

export interface RawDictionaryPayload {
  meta: {
    totalWords: number;
    seedCounts: Record<string, number>;
    rules: string;
  };
  wordsByLen: Record<string, string>;
  seedsByLen: Record<string, string>;
}

interface IndexedBucket {
  length: number;
  words: string[];
  masks: Int32Array;
}

export class SlagalicaDictionary {
  readonly wordSet: Set<string>;
  readonly bucketsDesc: IndexedBucket[]; // sorted from length 12 down to 2
  readonly seeds10: string[];
  readonly seeds11: string[];
  readonly seeds12: string[];
  readonly totalWords: number;

  constructor(payload: RawDictionaryPayload) {
    this.wordSet = new Set<string>();
    this.bucketsDesc = [];

    for (let len = 12; len >= 2; len--) {
      const raw = payload.wordsByLen[String(len)] ?? '';
      const words = raw ? raw.split('\n').filter(Boolean) : [];
      const masks = new Int32Array(words.length);
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        this.wordSet.add(w);
        masks[i] = computeWordMask(w);
      }
      this.bucketsDesc.push({ length: len, words, masks });
    }

    this.seeds10 = (payload.seedsByLen['10'] ?? '').split('\n').filter(Boolean);
    this.seeds11 = (payload.seedsByLen['11'] ?? '').split('\n').filter(Boolean);
    this.seeds12 = (payload.seedsByLen['12'] ?? '').split('\n').filter(Boolean);
    this.totalWords = this.wordSet.size;
  }

  has(word: string): boolean {
    return this.wordSet.has(word.toUpperCase());
  }

  /**
   * Finds the longest valid words formable from the given 12 Cyrillic letters.
   * Uses a 30-bit presence bitmask prefilter followed by exact letter-count verification.
   */
  findBestWords(boardLetters: string[], maxResults = 18): {
    longestWord: string;
    maxLength: number;
    longestWords: string[];
    topWords: string[];
  } {
    const availCounts = new Uint8Array(30);
    let availMask = 0;

    for (const ch of boardLetters) {
      const idx = LETTER_TO_INDEX.get(ch);
      if (idx !== undefined) {
        availCounts[idx]++;
        availMask |= 1 << idx;
      }
    }

    const invAvailMask = ~availMask;
    const scratchCounts = new Uint8Array(30);
    const topWords: string[] = [];
    const longestWords: string[] = [];
    let maxLength = 0;

    for (const bucket of this.bucketsDesc) {
      // Stop once we already have maxLength words AND enough topWords
      if (maxLength > 0 && bucket.length < maxLength && topWords.length >= maxResults) {
        break;
      }

      const { words, masks, length } = bucket;
      for (let i = 0; i < words.length; i++) {
        // Fast 30-bit bitmask rejection (>98% rejected in a single CPU op)
        if ((masks[i] & invAvailMask) !== 0) continue;

        const w = words[i];
        if (canSpellWithCounts(w, availCounts, scratchCounts)) {
          if (maxLength === 0) {
            maxLength = length;
          }
          if (length === maxLength && longestWords.length < maxResults) {
            longestWords.push(w);
          }
          if (topWords.length < maxResults) {
            topWords.push(w);
          }
          if (
            length < maxLength &&
            topWords.length >= maxResults
          ) {
            break;
          }
        }
      }
    }

    return {
      longestWord: longestWords[0] ?? '',
      maxLength,
      longestWords,
      topWords,
    };
  }
}

function canSpellWithCounts(
  word: string,
  availCounts: Uint8Array,
  scratch: Uint8Array
): boolean {
  // Check & increment scratch for only characters used in `word`
  let ok = true;
  let end = 0;
  for (let i = 0; i < word.length; i++) {
    const idx = LETTER_TO_INDEX.get(word[i]);
    if (idx === undefined) {
      ok = false;
      end = i;
      break;
    }
    const next = scratch[idx] + 1;
    scratch[idx] = next;
    if (next > availCounts[idx]) {
      ok = false;
      end = i + 1;
      break;
    }
    end = i + 1;
  }
  // Reset only touched indices so we don't zero 30 bytes unnecessarily
  for (let i = 0; i < end; i++) {
    const idx = LETTER_TO_INDEX.get(word[i]);
    if (idx !== undefined) scratch[idx] = 0;
  }
  return ok;
}

let cachedDictionaryPromise: Promise<SlagalicaDictionary> | null = null;

export function loadDictionary(): Promise<SlagalicaDictionary> {
  if (!cachedDictionaryPromise) {
    const baseUrl = import.meta.env?.BASE_URL ?? '/';
    cachedDictionaryPromise = fetch(`${baseUrl}dictionary.json`)
      .then((res) => {
        if (!res.ok) {
          throw new Error(`Грешка при учитавању речника (${res.status})`);
        }
        return res.json() as Promise<RawDictionaryPayload>;
      })
      .then((payload) => new SlagalicaDictionary(payload));
  }
  return cachedDictionaryPromise;
}
