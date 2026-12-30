// Adds a reciter to the reference audio database.
//
//   DATABASE_URL=... node scripts/ingest-reciter.mjs \
//     --id husary --name "Mahmoud Khalil al-Husary" --style Murattal \
//     --base https://everyayah.com/data/Husary_64kbps/ --surahs 78-114
//
// Files must be named SSSAAA.mp3. Needs ffmpeg on PATH. Safe to re-run: ayahs
// that are already stored are skipped. Restart the server afterwards so the
// matching index is rebuilt. Only ingest recordings you are licensed to use.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createV6StreamListener } from "@tilawa/core";
import * as ort from "onnxruntime-web";
import pg from "pg";
import "dotenv/config";
import { alignTrack } from "../src/engine/ingest.ts";
import { INVENTORY_VERSION, PHRASES, TOKENS } from "../src/engine/inventory.ts";
import { MODEL_URL } from "../src/engine/model/source.ts";
import { ReferenceMap } from "../src/engine/reference.ts";

const { values: o } = parseArgs({
  options: {
    id: { type: "string" },
    name: { type: "string" },
    style: { type: "string", default: "Murattal" },
    source: { type: "string", default: "EveryAyah.com" },
    base: { type: "string" },
    surahs: { type: "string", default: "1-114" },
  },
});
if (!o.id || !o.name || !o.base) throw new Error("--id, --name and --base are required");
const [from, to = from] = o.surahs.split("-").map(Number);

const manifest = JSON.parse(
  readFileSync(new URL("../src/engine/model/manifest.json", import.meta.url), "utf8"),
);
const model = new Uint8Array(await (await fetch(MODEL_URL)).arrayBuffer());
if (createHash("sha256").update(model).digest("hex") !== manifest.sha256)
  throw new Error("Model checksum mismatch");
const session = await ort.InferenceSession.create(model);
const backend = {
  name: "wasm",
  async run(feeds) {
    const input = {};
    for (const [k, t] of Object.entries(feeds)) input[k] = new ort.Tensor(t.type, t.data, t.dims);
    return session.run(input);
  },
  async release() {},
};

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const { rows: ayahs } = await pool.query(
  "select id, surah_id, number, phonemes from ayahs order by id",
);
const ref = new ReferenceMap({
  version: INVENTORY_VERSION,
  tokens: TOKENS,
  phrases: PHRASES,
  ayahs: ayahs.map((a) => [a.surah_id, a.number, a.phonemes]),
});
await pool.query(
  `insert into reciters (id, name, style, source, audio_base, indexed)
   values ($1, $2, $3, $4, $5, true) on conflict (id) do update set indexed = true`,
  [o.id, o.name, o.style, o.source, o.base],
);
const { rows: stored } = await pool.query(
  "select ayah_id from reference_recordings where reciter_id = $1",
  [o.id],
);
const done = new Set(stored.map((r) => r.ayah_id));
const pad = (n) => String(n).padStart(3, "0");

for (const a of ayahs) {
  if (a.surah_id < from || a.surah_id > to || done.has(a.id)) continue;
  const url = `${o.base}${pad(a.surah_id)}${pad(a.number)}.mp3`;
  const response = await fetch(url);
  if (!response.ok) {
    console.warn(`skipped ${url}: HTTP ${response.status}`);
    continue;
  }
  const raw = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", "pipe:0", "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"],
    { input: Buffer.from(await response.arrayBuffer()), maxBuffer: 1 << 30 },
  );
  const pcm = new Float32Array(new Uint8Array(raw).buffer);
  const listener = createV6StreamListener(manifest, backend, { topK: 5, resetOnPauseMs: 400 });
  const chunks = [...(await listener.pushAudio(pcm, 16000)), ...(await listener.end())];
  const heard = chunks.flatMap((c) => c.evidence.phonemes);
  const fingerprint = heard.map((h) => h.p).join("");
  const t = alignTrack(ref, ref.findAyah(a.surah_id, a.number), ref.space.encode(fingerprint));
  if (t.agreement < 0.6) {
    console.warn(`rejected ${url}: only ${(t.agreement * 100).toFixed(0)}% agrees with the text`);
    continue;
  }
  await pool.query(
    `insert into reference_recordings
       (reciter_id, ayah_id, audio_url, duration_ms, fingerprint, word_starts, agreement)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      o.id,
      a.id,
      url,
      Math.round(pcm.length / 16),
      fingerprint,
      JSON.stringify(t.wordFirst.map((k) => (k < 0 ? null : heard[k].start * 40))),
      t.agreement,
    ],
  );
  console.log(`${a.surah_id}:${a.number} ${(t.agreement * 100).toFixed(0)}%`);
}
await pool.end();
