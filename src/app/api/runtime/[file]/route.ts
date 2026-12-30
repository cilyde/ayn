/**
 * Serves the acoustic model and the WebAssembly runtime from our own origin.
 * The model is fetched once from its publisher, verified, and kept on disk.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import manifest from "@/engine/model/manifest.json";
import { MODEL_URL } from "@/engine/model/source";

export const dynamic = "force-dynamic";

const RUNTIME: Record<string, string> = {
  "ort.mjs": "ort.wasm.min.mjs",
  "ort-wasm-simd-threaded.mjs": "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm": "ort-wasm-simd-threaded.wasm",
};

let pending: Promise<Buffer> | null = null;

async function loadModel(): Promise<Buffer> {
  const dir = path.join(os.tmpdir(), "quran-companion");
  const target = path.join(dir, `${manifest.sha256}.onnx`);
  const valid = (b: Buffer) =>
    b.length === manifest.bytes &&
    createHash("sha256").update(b).digest("hex") === manifest.sha256;
  const cached = await readFile(target).catch(() => null);
  if (cached && valid(cached)) return cached;
  // Fail quickly: the browser then tries the publisher directly.
  const response = await fetch(MODEL_URL, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Model download failed (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes)) throw new Error("Model checksum mismatch");
  await mkdir(dir, { recursive: true }).catch(() => undefined);
  const partial = `${target}.${process.pid}.${Date.now()}`;
  await writeFile(partial, bytes)
    .then(() => rename(partial, target))
    .catch(() => undefined);
  return bytes;
}

export async function GET(_: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  const headers: Record<string, string> = {
    "cache-control": "public, max-age=604800",
    "cross-origin-resource-policy": "same-origin",
  };
  if (file === "model.onnx") {
    try {
      pending ??= loadModel();
      const bytes = await pending;
      return new Response(new Uint8Array(bytes), {
        headers: {
          ...headers,
          "content-type": "application/octet-stream",
          "content-length": String(bytes.length),
        },
      });
    } catch (error) {
      pending = null;
      console.error("Acoustic model unavailable", error);
      return Response.json({ error: "The recognition model is unavailable." }, { status: 502 });
    }
  }
  const name = RUNTIME[file];
  if (!name) return Response.json({ error: "Unknown runtime file." }, { status: 404 });
  let bytes: Buffer;
  try {
    bytes = await readFile(
      path.join(process.cwd(), "node_modules", "onnxruntime-web", "dist", name),
    );
  } catch (error) {
    console.error(`Runtime file unavailable: ${name}`, error);
    return Response.json({ error: "The recognition runtime file is unavailable." }, { status: 404 });
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      ...headers,
      "content-type": name.endsWith(".wasm") ? "application/wasm" : "text/javascript",
      "content-length": String(bytes.length),
    },
  });
}
