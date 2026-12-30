import type { EngineSnapshot, WordRef } from "@/engine/types";

export type ToWorker =
  | { type: "load" }
  | { type: "start"; keepPosition: boolean }
  | { type: "audio"; samples: Float32Array; sampleRate: number }
  /** Processes whatever is still buffered at the end of a recording. */
  | { type: "flush" }
  | { type: "seek"; ref: WordRef }
  | { type: "reset" };

export type FromWorker =
  | { type: "progress"; loaded: number; total: number }
  | { type: "ready" }
  | { type: "snapshot"; snapshot: EngineSnapshot; lag: number }
  | { type: "flushed" }
  | { type: "error"; message: string };
