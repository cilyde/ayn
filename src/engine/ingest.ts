/**
 * Turns reference recordings into index entries.
 *
 * Each recording was run through the acoustic encoder once. Its realised sounds
 * are aligned to the verified ayah, which yields word timings, an agreement
 * score that exposes bad recordings, and extra fingerprints for pronunciations
 * that differ from the textbook form (pauses, assimilation, reduced vowels).
 */
import type { ExtraPosting } from "./fingerprint.ts";
import type { ReferenceMap } from "./reference.ts";
import type { AudioFingerprintTrack } from "./types.ts";

export interface TrackAlignment {
  /** Canonical phoneme position for each observed sound (-1 = extra sound). */
  map: Int32Array;
  /** Share of the ayah's sounds that were heard. */
  agreement: number;
  /** Index of the first observed sound of each word (-1 = not heard). */
  wordFirst: number[];
}

export function alignTrack(
  ref: ReferenceMap,
  ayahIndex: number,
  observed: number[],
): TrackAlignment {
  const from = ref.ayahStart[ayahIndex];
  const n = ref.ayahStart[ayahIndex + 1] - from;
  const m = observed.length;
  const { similarity, size } = ref.space;
  const width = n + 1;
  const score = new Float32Array((m + 1) * width);
  const step = new Uint8Array((m + 1) * width);
  for (let j = 1; j <= n; j++) {
    score[j] = score[j - 1] - ref.dropCost[from + j - 1];
    step[j] = 2;
  }
  for (let i = 1; i <= m; i++) {
    score[i * width] = score[(i - 1) * width] - 0.5;
    step[i * width] = 1;
    for (let j = 1; j <= n; j++) {
      const p = from + j - 1;
      const at = i * width + j;
      const hit =
        score[at - width - 1] + 2 * similarity[observed[i - 1] * size + ref.ph[p]] - 1;
      const extra = score[at - width] - 0.6;
      const missed = score[at - 1] - ref.dropCost[p];
      if (hit >= extra && hit >= missed) score[at] = hit;
      else if (extra >= missed) {
        score[at] = extra;
        step[at] = 1;
      } else {
        score[at] = missed;
        step[at] = 2;
      }
    }
  }
  const map = new Int32Array(m).fill(-1);
  let i = m;
  let j = n;
  let heard = 0;
  while (i > 0 || j > 0) {
    const s = step[i * width + j];
    if (i > 0 && j > 0 && s === 0) {
      i--;
      j--;
      if (similarity[observed[i] * size + ref.ph[from + j]] >= 0.5) {
        map[i] = from + j;
        heard++;
      }
    } else if (s === 1) i--;
    else j--;
  }
  const w0 = ref.ayahFirstWord[ayahIndex];
  const count = ref.ayahFirstWord[ayahIndex + 1] - w0;
  const wordFirst = new Array<number>(count).fill(-1);
  for (let k = 0; k < m; k++) {
    if (map[k] < 0) continue;
    const w = ref.wordAt[map[k]] - w0;
    if (wordFirst[w] < 0) wordFirst[w] = k;
  }
  return { map, agreement: heard / n, wordFirst };
}

/** Fingerprints heard in reference audio that the text alone does not predict. */
export function audioPostings(
  ref: ReferenceMap,
  tracks: AudioFingerprintTrack[],
): ExtraPosting[] {
  const { coarse } = ref.space;
  const out: ExtraPosting[] = [];
  const seen = new Set<number>();
  const keyAt = (ids: ArrayLike<number>, i: number) =>
    ((coarse[ids[i]] * 32 + coarse[ids[i + 1]]) * 32 + coarse[ids[i + 2]]) * 32 +
    coarse[ids[i + 3]];
  for (const t of tracks) {
    const a = ref.findAyah(t.surah, t.ayah);
    if (a < 0) continue;
    const ids = ref.space.encode(t.p);
    const { map, agreement } = alignTrack(ref, a, ids);
    if (agreement < 0.6) continue;
    for (let i = 0; i + 4 <= ids.length; i++) {
      if (map[i] < 0) continue;
      const pos = map[i];
      const key = keyAt(ids, i);
      if (pos + 4 <= ref.length && keyAt(ref.ph, pos) === key) continue;
      const unique = pos * 1048576 + key;
      if (seen.has(unique)) continue;
      seen.add(unique);
      out.push({ key, pos });
    }
  }
  return out;
}
