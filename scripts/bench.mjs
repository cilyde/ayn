// Offline benchmark. Replays stored acoustic output (JSONL) through the engine.
// usage: node scripts/bench.mjs <set.jsonl ...> [--audio-index file] [--verbose]
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { INVENTORY_VERSION, PHRASES, TOKENS } from "../src/engine/inventory.ts";
import { RecitationEngine } from "../src/engine/engine.ts";
const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const tuning = JSON.parse(args.find((a) => a.startsWith("--tuning="))?.slice(9) ?? "{}");
const ex = args.find((a) => a.startsWith("--extra="))?.slice(8);
const files = args.filter((a) => !a.startsWith("--"));
const quran = JSON.parse(gunzipSync(readFileSync(new URL("../data/quran.json.gz", import.meta.url))));
const reference = { version: INVENTORY_VERSION, tokens: TOKENS, phrases: PHRASES, ayahs: quran.ayahs.map((a) => [a[0], a[1], a[5]]) };
// Replaces the text-derived reference with one built only from a reciter's audio.
const audioOnly = args.find((a) => a.startsWith("--audio-only="))?.slice(13);
if (audioOnly) reference.ayahs = JSON.parse(readFileSync(audioOnly));
const extraPostings = ex ? JSON.parse(readFileSync(ex)) : [];
let t0 = performance.now();
const engine = new RecitationEngine(reference, { tuning, extraPostings });
console.log("index build ms", (performance.now() - t0).toFixed(0), "phonemes", engine.ref.length, "postings", engine.index.size);
const text = new Map(reference.ayahs.map(([s, a, p]) => [`${s}:${a}`, p]));
const med = (x) => (x.length ? [...x].sort((a, b) => a - b)[Math.floor(x.length / 2)] : NaN);
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + "%" : "-");
export const results = {};
for (const f of files) {
  const rows = readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const st = { markLat: [], n: 0, locked: 0, ok: 0, surah: 0, everWrong: 0, wrongTime: 0, lockedTime: 0, lat: [], w0: 0, w1: 0, wn: 0, tags: 0, tagHit: 0, tagLat: [], cpu: 0, dur: 0, pauses: 0, by: {} };
  for (const c of rows) {
    if (c.dur < 2) continue;
    engine.resetSession();
    const snaps = [];
    const t = performance.now();
    for (const ch of c.ch) snaps.push(engine.push({ startFrame: ch.f, nFrames: ch.n, ids: ch.ids, probs: ch.p.map((x) => x / 1000), k: 5, vad: ch.v.map((x) => x / 100) }));
    st.cpu += performance.now() - t; st.dur += c.dur; st.n++;
    const pos = snaps.filter((s) => s.position);
    const first = pos[0]; const lastS = snaps.at(-1);
    st.pauses += snaps.filter((s, i) => s.phase === "pause" && snaps[i - 1]?.phase !== "pause").length;
    if (first) { st.locked++; st.lat.push(first.time); }
    let good = false; let wrong = 0;
    if (c.truth?.length) {
      const at = (x) => { let w = null; for (const z of c.truth) if (z.t0 <= x) w = z; return w; };
      // How long after a word is recited does it get marked? Skips the first
      // words, which include the time spent finding the passage.
      const firstShown = new Map();
      for (const s2 of pos) {
        const p2 = s2.position;
        const k = `${p2.surah}:${p2.ayah}:${p2.word}`;
        if (!firstShown.has(k)) firstShown.set(k, s2.time);
      }
      const lock = firstShown.size ? Math.min(...firstShown.values()) : 0;
      for (const w of c.truth) {
        if (w.t0 < lock + 1.5 || w.t0 > 120) continue;
        const t = firstShown.get(`${w.s}:${w.a}:${w.w}`);
        if (t !== undefined) st.markLat.push(t - w.t0);
      }
      for (const s of pos) { const w = at(s.time - 0.35); if (!w) continue; const p = s.position; st.lockedTime++; const same = p.surah === w.s && p.ayah === w.a; const nearA = p.surah === w.s && Math.abs(p.ayah - w.a) <= 1; if (!nearA) { wrong++; } st.wn++; if (same && p.word >= w.w && p.word <= w.w2) st.w0++; if (same && p.word >= w.w - 1 && p.word <= w.w2 + 1) st.w1++; }
      const tw = c.truth.at(-1); const p = lastS.position; good = !!p && p.surah === tw.s && p.ayah === tw.a; if (p?.surah === tw.s) st.surah++;
      const tags = c.truth.filter((z, i) => z.tag && c.truth[i - 1]?.tag !== z.tag);
      for (const z of tags) { st.tags++; const end = c.truth.filter((q) => q.tag).at(-1).t1; const hit = snaps.find((s) => s.time > z.t0 && s.time < end + 1 && s.position && s.position.surah === z.s && s.position.ayah === z.a && s.position.word >= z.w && s.position.word <= z.w + 6 && s.movement && s.movement.at >= z.t0 - 0.3 ); if (hit) { st.tagHit++; st.tagLat.push(hit.time - z.t0); } else if (verbose) console.log("  miss tag", c.id, c.kind, z); }
    } else if (c.s) {
      const key = `${c.s}:${c.a}`; const eq = (p) => p && (text.get(`${p.surah}:${p.ayah}`) === text.get(key) || (c.alts ?? []).some(([s, a]) => p.surah === s && p.ayah === a)) || (p && p.ayah === 0 && c.s === 1 && c.a === 1);
      // Learner clips are labelled with one ayah but often contain the whole surah.
      const free = c.set === "learner";
      const p = lastS.position; good = eq(p) || (free && pos.some((s) => eq(s.position))) || (!p && eq(lastS.tentative) && text.get(key) === text.get("1:1")); if (p?.surah === c.s) st.surah++; wrong = pos.filter((s) => (free ? s.position.surah !== c.s && s.position.ayah !== 0 : !eq(s.position))).length; st.lockedTime += pos.length;
      st.cand = (st.cand ?? 0) + (good || lastS.candidates.slice(0,5).some(eq) ? 1 : 0);
    } else wrong = pos.length;
    const amb = !good && !lastS.position && lastS.candidates.length > 1 && lastS.candidates[0].score - lastS.candidates[1].score < 2.6 && c.s && lastS.candidates.some((x) => x.surah === c.s && x.ayah === c.a); if (amb) st.amb = (st.amb ?? 0) + 1;
    if (good) st.ok++;
    st.wrongTime += wrong; if (wrong > 2) st.everWrong++;
    const b = (st.by[c.kind ?? (c.snr ? "snr" + c.snr : c.rec) ?? c.g ?? "?"] ??= [0, 0, 0]); b[0]++; if (good || amb) b[1]++; if (wrong > 2) b[2]++;
    if (verbose && ((!good && !amb) || wrong > 2)) console.log("  bad", c.id, c.rec ?? "", c.kind ?? "", c.dur.toFixed(1) + "s", c.label ?? "", "lock", first?.time.toFixed(1), JSON.stringify(first?.position), "end", JSON.stringify(lastS.position), "wrong", wrong, "cand", lastS.candidates.slice(0, 2).map((x) => `${x.surah}:${x.ayah}(${x.score.toFixed(1)})`).join(" "));
  }
  results[f.split("/").pop().replace(".jsonl", "")] = { clips: st.n, identified: st.ok / st.n, ambiguous: (st.amb ?? 0) / st.n, wrong: st.everWrong / st.n, wrongTime: st.lockedTime ? st.wrongTime / st.lockedTime : null, surah: st.surah / st.n, latency: med(st.lat), word: st.wn ? st.w0 / st.wn : null, wordNear: st.wn ? st.w1 / st.wn : null, markLatency: st.markLat.length ? med(st.markLat) : null, jumps: st.tags ? st.tagHit / st.tags : null, jumpLatency: st.tags ? med(st.tagLat) : null, falseMatch: st.locked / st.n, pausesPerMinute: st.pauses / (st.dur / 60) };
  console.log(`${f.split("/").pop()} n=${st.n} locked=${pct(st.locked, st.n)} endAyah=${pct(st.ok, st.n)} ambig=${pct(st.amb ?? 0, st.n)} surah=${pct(st.surah, st.n)} top5=${st.cand != null ? pct(st.cand, st.n) : "-"} wrongClips=${pct(st.everWrong, st.n)} wrongTime=${pct(st.wrongTime, st.lockedTime)} lockLat=${med(st.lat).toFixed(2)}s markLat=${med(st.markLat).toFixed(2)}s/p90 ${[...st.markLat].sort((a,b)=>a-b)[Math.floor(st.markLat.length*0.9)]?.toFixed(2) ?? "-"}s word=${pct(st.w0, st.wn)} word±1=${pct(st.w1, st.wn)} jumps=${st.tagHit}/${st.tags} jumpLat=${med(st.tagLat).toFixed(2)} pauses=${st.pauses} rt=${(st.dur * 1000 / st.cpu).toFixed(0)}x`);
  console.log("   ", Object.entries(st.by).map(([k, v]) => `${k}:${v[1]}/${v[0]}(w${v[2]})`).join("  "));
}

const json = args.find((a) => a.startsWith("--json="))?.slice(7);
if (json) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(json, JSON.stringify(results, null, 2));
}
