/**
 * Acoustic alignment.
 *
 * `alignSuffix`   subsequence alignment (DTW family, Smith-Waterman scoring) of
 *                 recent events against one stretch of the Quran. The match may
 *                 begin anywhere but must explain the most recent sound.
 * `PositionTracker` online Viterbi over a neighbourhood of the current word,
 *                 with explicit transitions for repeating, going back and
 *                 skipping. It moves only when a sound supports the move.
 */
import type { PhoneticEvent } from "./events.ts";
import type { Match } from "./fingerprint.ts";
import type { ReferenceMap } from "./reference.ts";

let rowA = new Float32Array(512);
let rowB = new Float32Array(512);
let startA = new Int32Array(512);
let startB = new Int32Array(512);
let countA = new Int32Array(512);
let countB = new Int32Array(512);
let massA = new Float32Array(512);
let massB = new Float32Array(512);

export function alignSuffix(
  ref: ReferenceMap,
  events: PhoneticEvent[],
  from: number,
  to: number,
): Match {
  const lo = Math.max(0, from);
  const hi = Math.min(ref.length, to);
  const n = hi - lo;
  if (n <= 0) return { pos: 0, score: 0, start: 0, events: 0, mass: 0 };
  if (rowA.length < n) {
    const size = n + 256;
    rowA = new Float32Array(size);
    rowB = new Float32Array(size);
    startA = new Int32Array(size);
    startB = new Int32Array(size);
    countA = new Int32Array(size);
    countB = new Int32Array(size);
    massA = new Float32Array(size);
    massB = new Float32Array(size);
  }
  let prev = rowA;
  let cur = rowB;
  let ps = startA;
  let cs = startB;
  let pc = countA;
  let cc = countB;
  let pm = massA;
  let cm = massB;
  prev.fill(0, 0, n);
  const { ph, dropCost } = ref;
  for (const e of events) {
    const { gain, insertCost, weight } = e;
    for (let j = 0; j < n; j++) {
      const p = lo + j;
      const g = gain[ph[p]];
      const diagonal = j > 0 && prev[j - 1] > 0;
      let best = (diagonal ? prev[j - 1] : 0) + g;
      let start = diagonal ? ps[j - 1] : p;
      let count = diagonal ? pc[j - 1] + 1 : 1;
      let mass = diagonal ? pm[j - 1] + weight : weight;
      const stay = prev[j] - insertCost;
      if (stay > best) {
        best = stay;
        start = ps[j];
        count = pc[j] + 1;
        mass = pm[j] + weight;
      }
      if (j > 0) {
        const skip = cur[j - 1] - dropCost[p];
        if (skip > best) {
          best = skip;
          start = cs[j - 1];
          count = cc[j - 1];
          mass = cm[j - 1];
        }
      }
      cur[j] = best > 0 ? best : 0;
      cs[j] = start;
      cc[j] = count;
      cm[j] = best > 0 ? mass : 0;
    }
    [prev, cur] = [cur, prev];
    [ps, cs] = [cs, ps];
    [pc, cc] = [cc, pc];
    [pm, cm] = [cm, pm];
  }
  let bestJ = 0;
  for (let j = 1; j < n; j++) if (prev[j] > prev[bestJ]) bestJ = j;
  return {
    pos: lo + bestJ,
    score: prev[bestJ],
    start: ps[bestJ],
    events: pc[bestJ],
    mass: pm[bestJ],
  };
}

export interface TrackResult {
  pos: number;
  /** Lead over the best explanation at a different word. */
  lead: number;
  /** Events since the path last jumped (large = continuous reading). */
  sinceJump: number;
  /** 0..1 running agreement between audio and text. */
  quality: number;
}

const NONE = -1e9;
const BEAM = 14;

export class PositionTracker {
  pos = -1;
  quality = 0.7;
  private lo = 0;
  private hi = 0;
  private score = new Float32Array(0);
  private next = new Float32Array(0);
  private age = new Uint16Array(0);
  private nextAge = new Uint16Array(0);
  private jumpCost = new Float32Array(0);
  private jumpFrom = -1;
  private readonly ref: ReferenceMap;

  constructor(ref: ReferenceMap) {
    this.ref = ref;
  }

  get active() {
    return this.pos >= 0;
  }

  get window(): [number, number] {
    return [this.lo, this.hi];
  }

  clear() {
    this.pos = -1;
  }

  seat(pos: number, quality = 0.7) {
    this.pos = pos;
    this.quality = quality;
    this.allocate(pos);
    this.score.fill(NONE);
    this.score[pos - this.lo] = 0;
    this.age.fill(999);
  }

  /** Neighbourhood: a few ayahs either side, wide enough for repetitions. */
  private allocate(pos: number) {
    const { ref } = this;
    const a = ref.ayahAt(pos);
    let first = a;
    while (first > 0 && (a - first < 3 || pos - ref.ayahStart[first] < 260)) first--;
    let last = a;
    while (
      last < ref.ayahCount - 1 &&
      (last - a < 3 || ref.ayahStart[last + 1] - pos < 260)
    )
      last++;
    this.lo = Math.max(ref.ayahStart[first], pos - 1800);
    this.hi = Math.min(ref.ayahStart[last + 1], pos + 1200);
    const n = this.hi - this.lo;
    this.score = new Float32Array(n);
    this.next = new Float32Array(n);
    this.age = new Uint16Array(n);
    this.nextAge = new Uint16Array(n);
    this.jumpCost = new Float32Array(n);
    this.jumpFrom = -1;
  }

  private recenter() {
    const { score, age, lo, hi } = this;
    const pos = this.pos;
    this.allocate(pos);
    this.score.fill(NONE);
    this.age.fill(999);
    const from = Math.max(lo, this.lo);
    const to = Math.min(hi, this.hi);
    for (let p = from; p < to; p++) {
      this.score[p - this.lo] = score[p - lo];
      this.age[p - this.lo] = age[p - lo];
    }
  }

  /** Cost of re-entering the text at each word opening. */
  private updateJumpCosts(best: number) {
    if (this.jumpFrom === best) return;
    this.jumpFrom = best;
    const { ref, lo, hi, jumpCost } = this;
    const word = ref.wordAt[best];
    const ayah = ref.wordAyah[word];
    for (let p = lo; p < hi; p++) {
      if (!ref.opensWord[p]) {
        jumpCost[p - lo] = 1e6;
        continue;
      }
      const w = ref.wordAt[p];
      const a = ref.wordAyah[w];
      const opensAyah = p === ref.ayahStart[a];
      const back = word - w;
      let cost: number;
      if (a === ayah && opensAyah) cost = 2.6;
      // Slightly cheaper than continuing: corrections are common and welcome.
      else if (back >= 0 && back <= 12) cost = 2.45 + back * 0.05;
      else if (opensAyah && a < ayah) cost = 3 + (ayah - a) * 0.25;
      else if (opensAyah && a > ayah) cost = 3.6 + (a - ayah) * 0.25;
      else cost = 5.5;
      jumpCost[p - lo] = cost;
    }
  }

  step(e: PhoneticEvent): TrackResult {
    const { ref, lo } = this;
    const n = this.hi - lo;
    const { ph, dropCost } = ref;
    const { score, next, age, nextAge, jumpCost } = this;
    const { gain, insertCost, weight } = e;

    let topPrev = NONE;
    let topAt = 0;
    for (let j = 0; j < n; j++)
      if (score[j] > topPrev) {
        topPrev = score[j];
        topAt = j;
      }
    this.updateJumpCosts(lo + topAt);
    // Reciters usually go back or restart after taking a breath.
    const pauseBonus = e.gapBefore > 0.3 ? 0.9 : 0;

    let top = NONE;
    let topJ = 0;
    for (let j = 0; j < n; j++) {
      const p = lo + j;
      const g = gain[ph[p]];
      let best = NONE;
      let a = 999;
      if (j > 0 && score[j - 1] > NONE) {
        best = score[j - 1] + g;
        a = age[j - 1];
      }
      const stay = score[j] - insertCost;
      if (stay > best) {
        best = stay;
        a = age[j];
      }
      const jump = topPrev - jumpCost[j] + pauseBonus + g;
      if (jump > best) {
        best = jump;
        a = 0;
      }
      if (j > 0) {
        const skip = next[j - 1] - dropCost[p];
        if (skip > best) {
          best = skip;
          a = nextAge[j - 1];
          if (a > 0) a--; // skipping text is not evidence
        }
      }
      next[j] = best;
      nextAge[j] = Math.min(a + 1, 999);
      if (best > top) {
        top = best;
        topJ = j;
      }
    }

    const word = ref.wordAt[lo + topJ];
    let rival = NONE;
    for (let j = 0; j < n; j++) {
      next[j] = next[j] < top - BEAM ? NONE : next[j] - top;
      if (next[j] > rival && Math.abs(ref.wordAt[lo + j] - word) > 1)
        rival = next[j];
    }
    this.score = next;
    this.next = score;
    this.age = nextAge;
    this.nextAge = age;

    // Net gain of this sound relative to a perfect match.
    // Relative to how much this sound counts, so soft voices score fairly.
    const full = 1.6 * e.weight;
    const agreement = Math.max(0, Math.min(1, (top - topPrev + 0.75 * e.weight) / full));
    this.quality += 0.12 * (agreement - this.quality);
    this.pos = lo + topJ;
    const result: TrackResult = {
      pos: this.pos,
      lead: rival <= NONE ? BEAM : -rival,
      sinceJump: this.age[topJ],
      quality: this.quality,
    };
    if (
      (this.pos - this.lo < 130 && this.lo > 0) ||
      (this.hi - this.pos < 130 && this.hi < ref.length)
    )
      this.recenter();
    return result;
  }
}
