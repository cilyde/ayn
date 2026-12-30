/**
 * Public contract of the recognition engine.
 *
 * The engine is UI-independent: it consumes acoustic chunks and returns
 * *references* into the verified Quran text (surah / ayah / word). It never
 * produces Quranic text itself.
 */

export interface WordRef {
  surah: number;
  ayah: number;
  /** 1-based word index inside the ayah (Tanzil whitespace segmentation). */
  word: number;
}

/** One acoustic chunk as emitted by the streaming encoder. */
export interface AcousticChunk {
  /** Index of the first 40 ms frame. */
  startFrame: number;
  nFrames: number;
  /** Top-k phoneme ids per frame, flattened. */
  ids: ArrayLike<number>;
  /** Matching probabilities (0..1). */
  probs: ArrayLike<number>;
  k: number;
  /** 20 ms voice-activity triplets [pause, recitation, nonSpeech], flattened. */
  vad: ArrayLike<number>;
}

/** Phonetic reference derived from the verified text (one row per ayah). */
export interface PhoneticReference {
  version: string;
  /** Ordered alphabet; token id = index + 1, id 0 is the CTC blank. */
  tokens: string;
  /** [surah, ayah, "space separated phonemes per word"] */
  ayahs: [number, number, string][];
  /** Devotional phrases that are recited around the Quran but are not ayahs. */
  phrases: { name: string; p: string }[];
}

/** Realised phonemes extracted from one verified reference recording. */
export interface AudioFingerprintTrack {
  surah: number;
  ayah: number;
  /** Observed phoneme symbols. */
  p: string;
}

export type PassageStatus = "none" | "searching" | "candidate" | "confirmed";

export interface PassageCandidate {
  surah: number;
  ayah: number;
  word: number;
  /** 0..1 share of the evidence among the retained candidates. */
  probability: number;
  /** Alignment score, roughly "number of matching phonemes". */
  score: number;
}

export interface Confidence {
  passage: number;
  ayah: number;
  word: number;
}

export type MovementKind =
  | "start"
  | "forward"
  | "repeat"
  | "backward"
  | "skip"
  | "relocate";

export interface Movement {
  kind: MovementKind;
  from: WordRef | null;
  to: WordRef;
  /** Seconds on the session audio clock. */
  at: number;
}

export type SessionPhase =
  | "idle"
  | "listening"
  | "identifying"
  | "aligning"
  | "pause"
  | "uncertain"
  | "ended";

export interface EngineSnapshot {
  /** Session audio clock in seconds. */
  time: number;
  phase: SessionPhase;
  passage: PassageStatus;
  /** Confirmed position (primary highlight). */
  position: WordRef | null;
  /**
   * A verse has just ended and its last sound was matched confidently, so the
   * next word to be recited is known in advance: the first word of the next
   * ayah (or the basmala of the next surah). The interface moves the highlight
   * there and waits. Cleared as soon as the next word is heard or the reader
   * goes back.
   */
  ready: WordRef | null;
  /** Preliminary position that is not confirmed yet (subtle highlight). */
  tentative: WordRef | null;
  candidates: PassageCandidate[];
  confidence: Confidence;
  movement: Movement | null;
  /** Name of a recognised non-ayah phrase such as the isti'adhah. */
  phrase: string | null;
  /** Sounds heard since the session started. */
  sounds: number;
  /** Sounds heard in the last four seconds. */
  soundsRecent: number;
  silence: number;
  /** Current adaptive pause tolerance in seconds. */
  pauseTolerance: number;
}
