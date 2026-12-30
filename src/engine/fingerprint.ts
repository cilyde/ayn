/**
 * Quran audio fingerprint index.
 *
 * Shazam hashes pairs of spectral peaks and looks for many hashes that agree on
 * one time offset. The same idea is used here, but the "peaks" are phonetic
 * events from the acoustic encoder. They stay stable when the voice, pitch,
 * melody or tempo changes, which spectral peaks do not.
 *
 *   hash    = four consecutive coarse phonetic classes (plus skip-grams)
 *   posting = position in the Quran's phoneme line
 *   vote    = posting - event index  → matching passages pile up on one diagonal
 *
 * The strongest diagonals are then verified by local alignment.
 */
import { alignSuffix } from "./align.ts";
import type { PhoneticEvent } from "./events.ts";
import type { ReferenceMap } from "./reference.ts";

const GRAM = 4;
const BASE = 32;
const KEYS = BASE ** GRAM;
const BIN_SHIFT = 3;

export interface Match {
  /** Phoneme position of the last matched sound. */
  pos: number;
  score: number;
  /** Phoneme position where the matched stretch begins. */
  start: number;
  /** Number of sounds the matched stretch explains. */
  events: number;
  /** Sum of their weights (1 per clear sound, less for unclear ones). */
  mass: number;
}

export interface ExtraPosting {
  key: number;
  pos: number;
}

export class FingerprintIndex {
  private offsets: Uint32Array;
  private postings: Uint32Array;
  private readonly bins: Float32Array;
  private readonly touched: Int32Array;
  private readonly ref: ReferenceMap;

  constructor(ref: ReferenceMap, extra: ExtraPosting[] = []) {
    this.ref = ref;
    const { coarse } = ref.space;
    const total = ref.length - GRAM + 1;
    const keys = new Int32Array(total + extra.length);
    const counts = new Uint32Array(KEYS + 1);
    for (let i = 0; i < total; i++) {
      let key = 0;
      for (let j = 0; j < GRAM; j++) key = key * BASE + coarse[ref.ph[i + j]];
      keys[i] = key;
      counts[key + 1]++;
    }
    extra.forEach((e, i) => {
      keys[total + i] = e.key;
      counts[e.key + 1]++;
    });
    for (let k = 0; k < KEYS; k++) counts[k + 1] += counts[k];
    this.offsets = counts.slice();
    this.postings = new Uint32Array(keys.length);
    for (let i = 0; i < keys.length; i++) {
      this.postings[counts[keys[i]]++] = i < total ? i : extra[i - total].pos;
    }
    const pad = 256;
    this.bins = new Float32Array(((ref.length + pad) >> BIN_SHIFT) + 4);
    this.touched = new Int32Array(this.bins.length);
  }

  get size() {
    return this.postings.length;
  }

  /** Best verified passages for the most recent events. */
  search(events: PhoneticEvent[], limit = 40): Match[] {
    const n = events.length;
    if (n < GRAM) return [];
    const { coarse } = this.ref.space;
    const { bins, touched, offsets, postings } = this;
    let nTouched = 0;
    const shift = n; // keeps diagonals non-negative

    const vote = (key: number, index: number, weight: number) => {
      const from = offsets[key];
      const to = offsets[key + 1];
      const count = to - from;
      if (!count) return;
      const w = weight / (1 + Math.log2(1 + count));
      for (let h = from; h < to; h++) {
        const bin = (postings[h] - index + shift) >> BIN_SHIFT;
        if (bin < 0 || bin >= bins.length) continue;
        if (bins[bin] === 0) touched[nTouched++] = bin;
        bins[bin] += w;
      }
    };

    const c = events.map((e) => coarse[e.id]);
    const alt = events.map((e) => (e.altProb > 0.22 ? coarse[e.alt] : 0));
    for (let i = 0; i + GRAM <= n; i++) {
      const recency = 0.6 + (0.4 * i) / n;
      const [a, b, d, e] = [c[i], c[i + 1], c[i + 2], c[i + 3]];
      vote(((a * BASE + b) * BASE + d) * BASE + e, i, recency);
      // Second-best readings of an unclear sound.
      for (let j = 0; j < GRAM; j++) {
        const other = alt[i + j];
        if (!other || other === c[i + j]) continue;
        const g = [a, b, d, e];
        g[j] = other;
        vote(((g[0] * BASE + g[1]) * BASE + g[2]) * BASE + g[3], i, recency * 0.6);
      }
      // Skip-grams tolerate one inserted sound.
      if (i + GRAM < n) {
        const f = c[i + 4];
        vote(((a * BASE + d) * BASE + e) * BASE + f, i + 1, recency * 0.5);
        vote(((a * BASE + b) * BASE + e) * BASE + f, i + 1, recency * 0.5);
        vote(((a * BASE + b) * BASE + d) * BASE + f, i + 1, recency * 0.5);
      }
    }

    // Neighbouring bins belong to the same passage (tempo drift).
    const top: { bin: number; v: number }[] = [];
    let floor = 0;
    for (let i = 0; i < nTouched; i++) {
      const bin = touched[i];
      const v =
        bins[bin] + 0.7 * ((bins[bin - 1] ?? 0) + (bins[bin + 1] ?? 0));
      if (top.length >= limit && v <= floor) continue;
      let at = top.length;
      while (at > 0 && top[at - 1].v < v) at--;
      top.splice(at, 0, { bin, v });
      if (top.length > limit) top.pop();
      floor = top[top.length - 1].v;
    }
    for (let i = 0; i < nTouched; i++) bins[touched[i]] = 0;

    const matches: Match[] = [];
    const seen: number[] = [];
    for (const { bin } of top) {
      if (seen.some((s) => Math.abs(s - bin) <= 1)) continue;
      seen.push(bin);
      const diag = (bin << BIN_SHIFT) - shift;
      const m = alignSuffix(this.ref, events, diag - 14, diag + n + 24);
      if (m.score > 0) matches.push(m);
    }
    matches.sort((x, y) => y.score - x.score);
    // One entry per end region.
    const distinct: Match[] = [];
    for (const m of matches) {
      if (!distinct.some((d) => Math.abs(d.pos - m.pos) < 12)) distinct.push(m);
    }
    return distinct;
  }
}
