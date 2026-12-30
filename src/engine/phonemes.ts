/**
 * Phoneme alphabet handling and the acoustic similarity model.
 *
 * Similarity is defined on phonetic *classes*, so a reciter with a different
 * accent (ص→س, ح→ه, ق→ك …) or a different madd length still lands close to the
 * reference, while unrelated sounds stay far apart.
 */

/** Allophones folded to their base letter before hashing. */
const FOLD: Record<string, string> = {
  "ɫ": "ل",
  "ʀ": "ر",
  "ŋ": "ن",
  "ɱ": "م",
  Q: "ق",
  T: "ط",
  B: "ب",
  J: "ج",
  D: "د",
};

/** Coarse classes used by the fingerprint hash: survives accent + madd length. */
const COARSE: Record<string, string> = {
  "ā": "a",
  "ī": "i",
  "ū": "u",
  "ص": "س",
  "ط": "ت",
  "ض": "د",
  "ظ": "ذ",
  "ز": "ذ",
  "ث": "س",
  "ح": "ه",
  "ق": "ك",
  "ع": "ء",
};

/** Pairs that are frequently confused across accents, ages and microphones. */
const NEAR: [string, number][] = [
  ["aā", 0.8],
  ["iī", 0.8],
  ["uū", 0.8],
  ["سص", 0.6],
  ["تط", 0.6],
  ["دض", 0.55],
  ["ذظ", 0.65],
  ["ذز", 0.6],
  ["زظ", 0.55],
  ["ثس", 0.55],
  ["حه", 0.6],
  ["قك", 0.55],
  ["ءع", 0.5],
  ["غخ", 0.4],
  ["خح", 0.4],
  ["ضظ", 0.6],
  ["من", 0.45],
  ["دت", 0.35],
  ["يī", 0.5],
  ["يi", 0.35],
  ["وū", 0.5],
  ["وu", 0.35],
  ["شس", 0.3],
  ["فث", 0.35],
  ["بم", 0.25],
  ["لن", 0.25],
];

export const VOWELS = new Set(["a", "i", "u", "ā", "ī", "ū"]);
export const NON_SPEECH_TOKEN = "§";

export class PhonemeSpace {
  readonly size: number;
  /** token id → symbol ("" for blank). */
  readonly symbols: string[];
  /** token id → folded token id. */
  readonly fold: Uint8Array;
  /** token id → dense coarse class (0 = none). */
  readonly coarse: Uint8Array;
  readonly isVowel: Uint8Array;
  readonly nonSpeechId: number;
  /** size × size similarity in 0..1. */
  readonly similarity: Float32Array;
  private readonly idOf = new Map<string, number>();

  constructor(tokens: string) {
    this.symbols = ["", ...tokens];
    this.size = this.symbols.length;
    this.symbols.forEach((s, i) => this.idOf.set(s, i));
    this.fold = new Uint8Array(this.size);
    this.coarse = new Uint8Array(this.size);
    this.isVowel = new Uint8Array(this.size);
    this.nonSpeechId = this.idOf.get(NON_SPEECH_TOKEN) ?? -1;

    const coarseIds = new Map<string, number>();
    for (let i = 1; i < this.size; i++) {
      const base = FOLD[this.symbols[i]] ?? this.symbols[i];
      this.fold[i] = this.idOf.get(base) ?? i;
      const c = COARSE[base] ?? base;
      if (!coarseIds.has(c)) coarseIds.set(c, coarseIds.size + 1);
      this.coarse[i] = coarseIds.get(c)!;
      this.isVowel[i] = VOWELS.has(base) ? 1 : 0;
    }

    this.similarity = new Float32Array(this.size * this.size);
    const near = new Map<string, number>();
    for (const [pair, v] of NEAR) {
      const [a, b] = [...pair];
      near.set(a + b, v);
      near.set(b + a, v);
    }
    for (let i = 1; i < this.size; i++) {
      for (let j = 1; j < this.size; j++) {
        const a = this.symbols[this.fold[i]];
        const b = this.symbols[this.fold[j]];
        this.similarity[i * this.size + j] =
          i === j ? 1 : a === b ? 0.97 : (near.get(a + b) ?? 0);
      }
    }
  }

  encode(text: string): number[] {
    const out: number[] = [];
    for (const ch of text) {
      const id = this.idOf.get(ch);
      if (id) out.push(id);
    }
    return out;
  }
}
