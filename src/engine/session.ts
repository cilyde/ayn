/**
 * Recitation-aware session management.
 *
 * Silence is judged against how *this* reciter pauses. A breath keeps the
 * session and all recognition context alive; only a long, genuine silence ends
 * it. Speech that is not recitation never counts as recitation.
 */
import type { AcousticChunk } from "./types.ts";

export interface SessionOptions {
  /** Silence shorter than this never changes the status. */
  minPause: number;
  maxPause: number;
  /** Silence after which the session is considered finished. */
  endAfter: number;
}

export const DEFAULT_SESSION: SessionOptions = {
  minPause: 1.1,
  maxPause: 4,
  endAfter: 45,
};

export type VoiceState = "waiting" | "active" | "pause" | "ended";

export class RecitationSession {
  state: VoiceState = "waiting";
  silence = 0;
  tolerance: number;
  /** Smoothed probability that the current audio is recitation. */
  activity = 0;
  private pauses: number[] = [];
  private voiced = 0;
  private readonly options: SessionOptions;

  constructor(options: Partial<SessionOptions> = {}) {
    this.options = { ...DEFAULT_SESSION, ...options };
    this.tolerance = this.options.minPause;
  }

  push(chunk: AcousticChunk, heardPhonemes: number): VoiceState {
    const triplets = Math.floor(chunk.vad.length / 3);
    const seconds = triplets * 0.02;
    let recitation = 0;
    for (let i = 0; i < triplets; i++) recitation += chunk.vad[i * 3 + 1];
    recitation /= Math.max(1, triplets);
    this.activity += 0.5 * (recitation - this.activity);

    // Soft voices and long vowels may dip in energy, so either cue is enough.
    const voiced = recitation > 0.4 || heardPhonemes >= 2;
    if (voiced) {
      this.voiced += seconds;
      if (this.silence > 0.25 && this.state !== "waiting") {
        this.pauses.push(Math.min(this.silence, 6));
        if (this.pauses.length > 12) this.pauses.shift();
        this.adapt();
      }
      this.silence = 0;
      if (this.state !== "waiting" || this.voiced > 0.4) this.state = "active";
      return this.state;
    }
    this.silence += seconds;
    if (this.state === "waiting") {
      if (this.silence > 1) this.voiced = 0;
      return this.state;
    }
    if (this.silence >= this.options.endAfter) this.state = "ended";
    else if (this.silence >= this.tolerance) this.state = "pause";
    return this.state;
  }

  /** Someone who breathes slowly gets a longer grace period. */
  private adapt() {
    const sorted = [...this.pauses].sort((a, b) => a - b);
    const typical = sorted[Math.floor(sorted.length * 0.75)];
    this.tolerance = Math.min(
      this.options.maxPause,
      Math.max(this.options.minPause, typical * 1.5),
    );
  }
}
