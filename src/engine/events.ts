/**
 * Turns the encoder's per-frame posteriors into discrete phonetic events.
 *
 * An event keeps the whole probability distribution, not a single symbol, so
 * later stages can stay undecided about an unclear sound. No text is decoded.
 */
import type { PhonemeSpace } from "./phonemes.ts";
import type { AcousticChunk } from "./types.ts";

export interface PhoneticEvent {
  /** Most likely token id. */
  id: number;
  /** Runner-up token id or 0. */
  alt: number;
  altProb: number;
  conf: number;
  /** 40 ms frame index of the peak. */
  frame: number;
  /** Expected similarity to each token id, scaled to -1..1. */
  gain: Float32Array;
  /** How much this sound counts (0.45 for an unclear one, 1 for a clear one). */
  weight: number;
  insertCost: number;
  /** Seconds of silence heard directly before this event. */
  gapBefore: number;
}

const FRAME_SECONDS = 0.04;
/** Upper bound of the breath gate; quiet voices get a lower one. */
const BREATH_VOICE = 0.3;

export class EventExtractor {
  private prev = 0;
  private lastVowel = -1;
  private lastEventFrame = -1;
  private pauseFrames = 0;
  /** Typical voice activity of this reciter, tracked over every frame. */
  private voiceLevel = 0.6;
  private readonly space: PhonemeSpace;

  constructor(space: PhonemeSpace) {
    this.space = space;
  }

  reset() {
    this.prev = 0;
    this.lastVowel = -1;
    this.lastEventFrame = -1;
    this.pauseFrames = 0;
    this.voiceLevel = 0.6;
  }

  push(chunk: AcousticChunk): PhoneticEvent[] {
    const { size, similarity, isVowel, fold, nonSpeechId } = this.space;
    const out: PhoneticEvent[] = [];
    let mass: Float32Array | null = null;
    let peak = 0;
    let peakFrame = 0;
    let current = 0;
    let voiced = 0;

    const flush = () => {
      if (!mass || !current) return;
      // Breaths and room noise often look like a faint "wa" or "a". The gate
      // follows this reciter: someone who recites softly is not mistaken for
      // background noise.
      const gate = Math.min(BREATH_VOICE, this.voiceLevel * 0.42);
      if (voiced < gate && peak < 0.95) return;
      let total = 0;
      for (let i = 1; i < size; i++) total += mass[i];
      if (total <= 0) return;
      const gain = new Float32Array(size);
      let alt = 0;
      let altMass = 0;
      for (let i = 1; i < size; i++) {
        const m = mass[i];
        if (m <= 0) continue;
        const share = m / total;
        if (fold[i] !== fold[current] && share > altMass) {
          alt = i;
          altMass = share;
        }
        const row = i * size;
        for (let r = 1; r < size; r++) gain[r] += share * similarity[row + r];
      }
      for (let r = 1; r < size; r++) gain[r] = 2 * gain[r] - 1;
      const vowel = isVowel[current] === 1;
      // A long madd often re-triggers the same vowel: nearly free to skip.
      const heldVowel = vowel && this.lastVowel === fold[current];
      // Unclear sounds carry less weight in both directions.
      const weight = 0.45 + 0.55 * Math.min(1, peak);
      for (let r = 1; r < size; r++) gain[r] *= weight;
      out.push({
        id: current,
        alt,
        altProb: altMass,
        conf: peak,
        frame: peakFrame,
        gain,
        weight,
        insertCost: heldVowel ? 0.08 : (vowel ? 0.5 : 0.75) * weight,
        gapBefore:
          this.lastEventFrame < 0 ? 0 : this.pauseFrames * FRAME_SECONDS,
      });
      this.lastVowel = vowel ? fold[current] : -1;
      this.lastEventFrame = peakFrame;
      this.pauseFrames = 0;
    };

    for (let t = 0; t < chunk.nFrames; t++) {
      const off = t * chunk.k;
      let best = chunk.ids[off];
      if (best === nonSpeechId) best = 0;
      const vadAt = Math.min(t * 6, chunk.vad.length - 6);
      const recitation =
        chunk.vad.length >= 6
          ? 0.5 * (chunk.vad[vadAt + 1] + chunk.vad[vadAt + 4])
          : 1;
      const nonSpeech =
        chunk.vad.length >= 6
          ? 0.5 * (chunk.vad[vadAt + 2] + chunk.vad[vadAt + 5])
          : 0;
      if (nonSpeech > 0.8) best = 0;
      if (recitation > 0.05) this.voiceLevel += 0.008 * (recitation - this.voiceLevel);
      if (best === 0) {
        if (recitation < 0.4) this.pauseFrames++;
        flush();
        mass = null;
        current = 0;
        this.prev = 0;
        continue;
      }
      // Same token carried over from the previous chunk: already emitted.
      if (best === this.prev && !mass) continue;
      if (best !== this.prev) {
        flush();
        mass = new Float32Array(size);
        current = best;
        peak = 0;
        voiced = 0;
      }
      this.prev = best;
      if (!mass) continue;
      for (let k = 0; k < chunk.k; k++) {
        const id = chunk.ids[off + k];
        if (id && id !== nonSpeechId) mass[id] += chunk.probs[off + k];
      }
      voiced = Math.max(voiced, recitation);
      const p = chunk.probs[off];
      if (p > peak) {
        peak = p;
        peakFrame = chunk.startFrame + t;
      }
    }
    flush();
    return out;
  }
}
