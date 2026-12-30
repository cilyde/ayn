/**
 * Phonetic map of the verified Quran text.
 *
 * All 6,236 ayahs become one long phoneme line. Every phoneme knows which word
 * it belongs to, so any acoustic match resolves to a verified word reference.
 * Surah openings carry their own basmala (ayah 0) because that is how they are
 * recited; it is stored once per surah but never counted as an ayah.
 */
import { PhonemeSpace } from "./phonemes.ts";
import type { PhoneticReference, WordRef } from "./types.ts";

export class ReferenceMap {
  readonly space: PhonemeSpace;
  /** Token id per phoneme position. */
  readonly ph: Uint8Array;
  /** Word index per phoneme position. */
  readonly wordAt: Int32Array;
  /** Cost of not hearing this phoneme (word endings drop at a pause). */
  readonly dropCost: Float32Array;
  /** 1 when the position opens a word. */
  readonly opensWord: Uint8Array;

  readonly wordStart: Int32Array;
  readonly wordAyah: Int32Array;
  readonly wordNumber: Uint16Array;

  readonly ayahSurah: Uint8Array;
  readonly ayahNumber: Uint16Array;
  readonly ayahStart: Int32Array;
  readonly ayahFirstWord: Int32Array;
  readonly ayahCount: number;
  readonly length: number;
  readonly phraseNames: string[];
  private readonly ayahIndex = new Map<number, number>();

  constructor(ref: PhoneticReference) {
    this.space = new PhonemeSpace(ref.tokens);
    const basmala = ref.ayahs[0][2];
    const rows: [number, number, string][] = [];
    for (const row of ref.ayahs) {
      if (row[1] === 1 && row[0] !== 1 && row[0] !== 9)
        rows.push([row[0], 0, basmala]);
      rows.push(row);
    }
    this.phraseNames = ref.phrases.map((p) => p.name);
    // Phrases live in "surah 0": they can win a match but never show as Quran.
    ref.phrases.forEach((p, i) => rows.push([0, i + 1, p.p]));

    const ph: number[] = [];
    const wordAt: number[] = [];
    const drop: number[] = [];
    const opens: number[] = [];
    const wordStart: number[] = [];
    const wordAyah: number[] = [];
    const wordNumber: number[] = [];
    const n = rows.length;
    this.ayahCount = n;
    this.ayahSurah = new Uint8Array(n);
    this.ayahNumber = new Uint16Array(n);
    this.ayahStart = new Int32Array(n + 1);
    this.ayahFirstWord = new Int32Array(n + 1);

    rows.forEach(([s, a, text], ai) => {
      this.ayahSurah[ai] = s;
      this.ayahNumber[ai] = a;
      this.ayahStart[ai] = ph.length;
      this.ayahFirstWord[ai] = wordStart.length;
      this.ayahIndex.set(s * 1000 + a, ai);
      const words = text.split(" ");
      words.forEach((w, wi) => {
        const ids = this.space.encode(w);
        const last = wi === words.length - 1;
        wordStart.push(ph.length);
        wordAyah.push(ai);
        wordNumber.push(wi + 1);
        ids.forEach((id, k) => {
          const vowel = this.space.isVowel[id] === 1;
          let cost = vowel ? 0.5 : 0.85;
          const fromEnd = ids.length - 1 - k;
          const sym = this.space.symbols[id];
          if (fromEnd === 0 && vowel) cost = last ? 0.12 : 0.3;
          else if (fromEnd === 0 && sym === "ن" && k > 0 && this.space.isVowel[ids[k - 1]])
            cost = last ? 0.3 : 0.5;
          else if (fromEnd === 1 && vowel && this.space.symbols[ids[k + 1]] === "ن")
            cost = last ? 0.3 : 0.5;
          ph.push(id);
          wordAt.push(wordStart.length - 1);
          drop.push(cost);
          opens.push(k === 0 ? 1 : 0);
        });
      });
    });
    this.ayahStart[n] = ph.length;
    this.ayahFirstWord[n] = wordStart.length;
    this.ph = Uint8Array.from(ph);
    this.wordAt = Int32Array.from(wordAt);
    this.dropCost = Float32Array.from(drop);
    this.opensWord = Uint8Array.from(opens);
    wordStart.push(ph.length);
    this.wordStart = Int32Array.from(wordStart);
    this.wordAyah = Int32Array.from(wordAyah);
    this.wordNumber = Uint16Array.from(wordNumber);
    this.length = ph.length;
  }

  refAt(pos: number): WordRef {
    const w = this.wordAt[pos];
    const a = this.wordAyah[w];
    return {
      surah: this.ayahSurah[a],
      ayah: this.ayahNumber[a],
      word: this.wordNumber[w],
    };
  }

  ayahAt(pos: number): number {
    return this.wordAyah[this.wordAt[pos]];
  }

  findAyah(surah: number, ayah: number): number {
    return this.ayahIndex.get(surah * 1000 + ayah) ?? -1;
  }

  /** First phoneme position of a word reference, or -1. */
  positionOf(ref: WordRef): number {
    const a = this.findAyah(ref.surah, ref.ayah);
    if (a < 0) return -1;
    const first = this.ayahFirstWord[a];
    const count = this.ayahFirstWord[a + 1] - first;
    const w = first + Math.min(Math.max(ref.word, 1), count) - 1;
    return this.wordStart[w];
  }

  isPhrase(pos: number): boolean {
    return this.ayahSurah[this.ayahAt(pos)] === 0;
  }
}
