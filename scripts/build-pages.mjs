import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const openNext = path.join(root, ".open-next");
const dist = path.join(root, ".pages-dist");
const engineCache = path.join(root, ".pages-engine.json");
const existingEngine = path.join(dist, "api", "engine");

if (fs.existsSync(existingEngine)) {
  fs.copyFileSync(existingEngine, engineCache);
}

execSync("npx opennextjs-cloudflare build", { stdio: "inherit" });

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, "_worker.js"), { recursive: true });
fs.cpSync(path.join(openNext, "assets"), dist, { recursive: true });
fs.cpSync(openNext, path.join(dist, "_worker.js"), {
  recursive: true,
  filter: (src) => src !== path.join(openNext, "assets"),
});
fs.renameSync(
  path.join(dist, "_worker.js", "worker.js"),
  path.join(dist, "_worker.js", "index.js"),
);

const runtimeDest = path.join(dist, "api", "runtime");
fs.mkdirSync(runtimeDest, { recursive: true });
const ortDist = path.join(root, "node_modules", "onnxruntime-web", "dist");
fs.copyFileSync(path.join(ortDist, "ort.wasm.min.mjs"), path.join(runtimeDest, "ort.mjs"));
fs.copyFileSync(
  path.join(ortDist, "ort-wasm-simd-threaded.mjs"),
  path.join(runtimeDest, "ort-wasm-simd-threaded.mjs"),
);
fs.copyFileSync(
  path.join(ortDist, "ort-wasm-simd-threaded.wasm"),
  path.join(runtimeDest, "ort-wasm-simd-threaded.wasm"),
);

const manifest = JSON.parse(
  fs.readFileSync(path.join(root, "src", "engine", "model", "manifest.json"), "utf8"),
);
const sourceTs = fs.readFileSync(path.join(root, "src", "engine", "model", "source.ts"), "utf8");
const modelUrlMatch = sourceTs.match(/MODEL_URL\s*=\s*"([^"]+)"/);
if (!modelUrlMatch) {
  throw new Error("Could not parse MODEL_URL from src/engine/model/source.ts");
}
const modelUrl = modelUrlMatch[1];
const modelCacheDir = path.join(root, ".model-cache");
const modelCachePath = path.join(modelCacheDir, `${manifest.sha256}.onnx`);
const isValidModel = (buf) =>
  buf.length === manifest.bytes &&
  createHash("sha256").update(buf).digest("hex") === manifest.sha256;

let modelBytes = fs.existsSync(modelCachePath) ? fs.readFileSync(modelCachePath) : null;
if (!modelBytes || !isValidModel(modelBytes)) {
  console.log(`Downloading ${manifest.id} from ${modelUrl}...`);
  const res = await fetch(modelUrl);
  if (!res.ok) throw new Error(`Model download failed (${res.status}) from ${modelUrl}`);
  modelBytes = Buffer.from(await res.arrayBuffer());
  if (!isValidModel(modelBytes)) {
    throw new Error(`Model checksum/size mismatch for ${modelUrl}`);
  }
  fs.mkdirSync(modelCacheDir, { recursive: true });
  fs.writeFileSync(modelCachePath, modelBytes);
}
fs.copyFileSync(modelCachePath, path.join(runtimeDest, "model.onnx"));

const hasStaticEngine = fs.existsSync(engineCache);
if (hasStaticEngine) {
  fs.copyFileSync(engineCache, path.join(dist, "api", "engine"));
} else {
  console.warn("Warning: .pages-engine.json not found; /api/engine was not bundled statically.");
}

const serverDefault = path.join(dist, "_worker.js", "server-functions", "default");
fs.rmSync(path.join(serverDefault, "node_modules", "onnxruntime-web"), { recursive: true, force: true });
fs.rmSync(path.join(serverDefault, "data"), { recursive: true, force: true });

const handlerPath = path.join(serverDefault, "handler.mjs");
const handlerSrc = fs.readFileSync(handlerPath, "utf8");
const shim = [
  'import { createRequire as __cr } from "node:module";',
  'const __req = __cr(import.meta.url || "file:///worker.js");',
  "const __cache = new Map();",
  "globalThis.require ??= (id) => {",
  "  if (__cache.has(id)) return __cache.get(id);",
  "  let res;",
  "  try {",
  "    const m = __req(id);",
  '    res = (id === "node:timers" || id === "timers" || id === "node:timers/promises" || id === "timers/promises") ? { ...m } : m;',
  "  } catch (e) {",
  '    if (id === "node:inspector" || id === "inspector") res = { url: () => undefined };',
  '    else if (id === "node:worker_threads" || id === "worker_threads") res = { isMainThread: true, parentPort: null };',
  '    else if (id === "node:vm" || id === "vm") res = {};',
  "    else throw e;",
  "  }",
  "  __cache.set(id, res);",
  "  return res;",
  "};",
  "",
].join("\n");
fs.writeFileSync(handlerPath, shim + handlerSrc);

fs.writeFileSync(
  path.join(dist, "_headers"),
  [
    "/api/engine",
    "  Content-Type: application/json",
    "/api/runtime/model.onnx",
    "  Content-Type: application/octet-stream",
    "  Cache-Control: public, max-age=31536000, immutable",
    "/runtime/*.mjs",
    "  Content-Type: text/javascript",
    "/runtime/*.wasm",
    "  Content-Type: application/wasm",
    "/api/runtime/*.mjs",
    "  Content-Type: text/javascript",
    "/api/runtime/*.wasm",
    "  Content-Type: application/wasm",
    "",
  ].join("\n"),
);

const routeExcludes = [
  "/_next/static/*",
  "/fonts/*",
  "/icons/*",
  "/runtime/*",
  "/worklets/*",
  ...(hasStaticEngine ? ["/api/engine"] : []),
  "/api/runtime/*",
];

fs.writeFileSync(
  path.join(dist, "_routes.json"),
  JSON.stringify(
    {
      version: 1,
      include: ["/*"],
      exclude: routeExcludes,
    },
    null,
    2,
  ),
);

console.log("Cloudflare Pages bundle ready in .pages-dist/");
