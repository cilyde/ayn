/**
 * Recognition worker. Runs the acoustic encoder and the matching engine off
 * the main thread. Audio never leaves this device.
 */
import { createV6StreamListener } from "@tilawa/core";
import type { InferenceBackend, V6StreamListener, V6StreamManifest } from "@tilawa/core";
import { RecitationEngine } from "@/engine/engine";
import manifestJson from "@/engine/model/manifest.json";
import { MODEL_URL } from "@/engine/model/source";
import type { EngineAssets } from "@/lib/types";
import type { FromWorker, ToWorker } from "./protocol";

const manifest = manifestJson as unknown as V6StreamManifest & { bytes: number };
const CACHE = "quran-companion-model-1";
const MODEL_HELP =
  "Could not finish setting up. Check your internet connection, then press Try again.";

const post = (message: FromWorker) => (self as unknown as Worker).postMessage(message);

let engine: RecitationEngine | null = null;
let listener: V6StreamListener | null = null;
let backend: InferenceBackend | null = null;
let queued = 0;
let chain: Promise<void> = Promise.resolve();

/**
 * The acoustic encoder reports probabilities, never text. It does, however,
 * run its vocabulary through a tokenizer that uses Intl.Segmenter for Arabic
 * word breaks, and browsers without the Arabic dictionary for that API throw
 * inside the encoder. Supplying one coarse break per word keeps it working.
 * Nothing Quranic is produced here, and the engine never reads it.
 */
if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
  const Original = Intl.Segmenter;
  (Intl as any).Segmenter = class extends Original {
    segment(input: any, ...rest: any[]) {
      const it = (super.segment as any)(input, ...rest);
      if (typeof input !== "string" || !/\p{Script=Arabic}/u.test(input)) return it;
      return {
        containing: () => undefined,
        *[Symbol.iterator]() {
          let start = 0;
          try {
            for (const part of it) {
              if (typeof part.segment === "string" && /^\s+$/.test(part.segment)) {
                if (part.index > start)
                  yield {
                    segment: input.slice(start, part.index),
                    index: start,
                    input,
                    isWordLike: true,
                  };
                start = part.index + part.segment.length;
              }
            }
          } catch {
            start = 0;
          }
          if (start < input.length)
            yield { segment: input.slice(start), index: start, input, isWordLike: true };
        },
      };
    }
  };
}

interface OrtTensor {
  type: string;
  data: unknown;
  dims: readonly number[];
}
interface Ort {
  env: { wasm: { wasmPaths: unknown; numThreads: number } };
  Tensor: new (type: string, data: unknown, dims: readonly number[]) => OrtTensor;
  InferenceSession: {
    create(
      model: Uint8Array,
      options: Record<string, unknown>,
    ): Promise<{ run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>> }>;
  };
}

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(manifest.bytes);
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > bytes.length) throw new Error("Unexpected model size");
    bytes.set(value, loaded);
    loaded += value.length;
    post({ type: "progress", loaded, total: bytes.length });
  }
  if (loaded !== bytes.length) throw new Error("Incomplete model download");
  return bytes;
}

async function loadModel(): Promise<Uint8Array> {
  const store = await caches.open(CACHE).catch(() => null);
  const key = `/model/${manifest.sha256}`;
  const hit = await store?.match(key);
  if (hit) {
    const bytes = new Uint8Array(await hit.arrayBuffer());
    if (bytes.length === manifest.bytes) return bytes;
  }
  let bytes: Uint8Array;
  try {
    bytes = await download("/api/runtime/model.onnx");
  } catch {
    // The server could not reach the publisher; try it from this browser.
    bytes = await download(MODEL_URL);
  }
  await store?.put(key, new Response(bytes.slice().buffer)).catch(() => undefined);
  return bytes;
}

async function createBackend(model: Uint8Array): Promise<InferenceBackend> {
  const base = new URL("/runtime/", self.location.origin);
  const runtimeUrl = new URL("ort.mjs", base).href;
  const ort = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ runtimeUrl)) as Ort;
  ort.env.wasm.wasmPaths = {
    mjs: new URL("ort-wasm-simd-threaded.mjs", base).href,
    wasm: new URL("ort-wasm-simd-threaded.wasm", base).href,
  };
  ort.env.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(2, navigator.hardwareConcurrency || 1)
    : 1;
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });
  return {
    name: "wasm",
    async run(feeds) {
      const input: Record<string, OrtTensor> = {};
      for (const [name, t] of Object.entries(feeds))
        input[name] = new ort.Tensor(t.type, t.data, t.dims);
      return (await session.run(input)) as unknown as Awaited<ReturnType<InferenceBackend["run"]>>;
    },
    async release() {},
  } as InferenceBackend;
}

const newListener = () =>
  createV6StreamListener(manifest, backend!, { topK: 5, resetOnPauseMs: 400 });

async function load() {
  if (engine) return post({ type: "ready" });
  const [assets, model] = await Promise.all([
    fetch("/api/engine").then((r) => {
      if (!r.ok) throw new Error("Could not load the Quran text.");
      return r.json() as Promise<EngineAssets>;
    }),
    loadModel().catch((error: unknown) => {
      throw new Error(
        error instanceof Error && error.message.startsWith("HTTP")
          ? `${MODEL_HELP} (${error.message})`
          : MODEL_HELP,
      );
    }),
  ]);
  const extraPostings = [];
  for (let i = 0; i < assets.audioPostings.length; i += 2)
    extraPostings.push({ key: assets.audioPostings[i], pos: assets.audioPostings[i + 1] });
  backend = await createBackend(model);
  engine = new RecitationEngine(assets.reference, { extraPostings });
  listener = newListener();
  // Warm up so the first word is not delayed by compilation.
  await listener.pushAudio(new Float32Array(16000), 16000);
  listener = newListener();
  post({ type: "ready" });
}

type Chunks = Awaited<ReturnType<V6StreamListener["pushAudio"]>>;

function consume(chunks: Chunks) {
  if (!engine) return;
  for (const chunk of chunks) {
    const top = chunk.evidence.posteriors!;
    const snapshot = engine.push({
      startFrame: top.startFrame,
      nFrames: top.nFrames,
      ids: top.ids,
      probs: top.probs,
      k: top.k,
      vad: chunk.vadProbs20ms,
    });
    post({ type: "snapshot", snapshot, lag: queued });
  }
}

async function handle(message: ToWorker) {
  switch (message.type) {
    case "load":
      return load();
    case "start":
      queued = 0;
      if (!backend) return;
      listener = newListener();
      engine?.resetSession(message.keepPosition);
      return;
    case "audio":
      try {
        if (listener) consume(await listener.pushAudio(message.samples, message.sampleRate));
      } finally {
        queued = Math.max(0, queued - message.samples.length / message.sampleRate);
      }
      return;
    case "flush":
      queued = 0;
      if (listener && backend) {
        consume(await listener.end());
        listener = newListener();
      }
      return post({ type: "flushed" });
    case "seek":
      return engine?.seek(message.ref);
    case "reset":
      return engine?.resetPosition();
  }
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "audio") queued += message.samples.length / message.sampleRate;
  // Strictly in order: the encoder is stateful.
  chain = chain
    .then(() => handle(message))
    .catch((error: unknown) => {
      post({
        type: "error",
        message: error instanceof Error ? error.message : "Something went wrong while listening.",
      });
    });
};
