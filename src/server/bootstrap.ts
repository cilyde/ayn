import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  ayahs,
  benchmarkRuns,
  reciters,
  referenceRecordings,
  seedState,
  surahs,
  translationSources,
  translations,
  words,
} from "@/db/schema";

const unzip = promisify(gunzip);
const DATA_VERSION = "2026-12-29.2";

type QuranBundle = {
  surahs: [number, string, string, string, string, number][];
  /** surah, ayah, page, juz, words, phonemes, transliteration, gloss */
  ayahs: [number, number, number, number, string[], string, string[], string[]][];
};
type TranslationBundle = {
  sources: [number, string, string][];
  texts: Record<string, string[]>;
};
type AudioBundle = {
  reciters: {
    id: string;
    name: string;
    style: string;
    source: string;
    audioBase: string;
    indexed: boolean;
  }[];
  /** reciter, surah, ayah, durationMs, fingerprint, wordStarts, agreement */
  recordings: [string, number, number, number, string, (number | null)[], number][];
};
type BenchmarkBundle = {
  measuredAt: string;
  runs: {
    id: string;
    title: string;
    description: string;
    clips: number;
    metrics: Record<string, number | null>;
  }[];
};

const file = (name: string) => path.join(process.cwd(), "data", name);

async function readBundle<T>(name: string): Promise<T> {
  return JSON.parse((await unzip(await readFile(file(name)))).toString("utf8")) as T;
}

type Db = typeof db;

async function inBatches<T>(rows: T[], size: number, run: (batch: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += size) await run(rows.slice(i, i + size));
}

async function importAll(tx: Db) {
  const quran = await readBundle<QuranBundle>("quran.json.gz");
  const tr = await readBundle<TranslationBundle>("translations.json.gz");
  const audio = await readBundle<AudioBundle>("reference-audio.json.gz");
  const bench = JSON.parse(await readFile(file("benchmarks.json"), "utf8")) as BenchmarkBundle;

  await tx.execute(
    sql`truncate table words, translations, translation_sources, reference_recordings, reciters, benchmark_runs, ayahs, surahs restart identity`,
  );
  await tx.insert(surahs).values(
    quran.surahs.map(([id, nameArabic, nameSimple, nameEnglish, revelationPlace, ayahCount]) => ({
      id,
      nameArabic,
      nameSimple,
      nameEnglish,
      revelationPlace,
      ayahCount,
    })),
  );
  await inBatches(quran.ayahs, 3000, (batch) =>
    tx.insert(ayahs).values(
      batch.map(([s, a, page, juz, w, phonemes]) => ({
        id: s * 1000 + a,
        surahId: s,
        number: a,
        page,
        juz,
        textUthmani: w.join(" "),
        phonemes,
      })),
    ),
  );
  const wordRows = quran.ayahs.flatMap(([s, a, , , w, , translit, gloss]) =>
    w.map((arabic, i) => ({
      ayahId: s * 1000 + a,
      position: i + 1,
      arabic,
      transliteration: translit[i],
      gloss: gloss[i],
    })),
  );
  await inBatches(wordRows, 6000, (batch) => tx.insert(words).values(batch));

  await tx.insert(translationSources).values(
    tr.sources.map(([id, name, author]) => ({
      id,
      name,
      author,
      provider: "Quran Foundation (Quran.com API)",
      url: "https://api-docs.quran.foundation/",
    })),
  );
  const translationRows = tr.sources.flatMap(([id]) =>
    tr.texts[String(id)].map((text, i) => ({
      sourceId: id,
      ayahId: quran.ayahs[i][0] * 1000 + quran.ayahs[i][1],
      text,
    })),
  );
  await inBatches(translationRows, 6000, (batch) => tx.insert(translations).values(batch));

  await tx.insert(reciters).values(audio.reciters);
  const base = new Map(audio.reciters.map((r) => [r.id, r.audioBase]));
  const pad = (n: number) => String(n).padStart(3, "0");
  await inBatches(audio.recordings, 2000, (batch) =>
    tx.insert(referenceRecordings).values(
      batch.map(([reciterId, s, a, durationMs, fingerprint, wordStarts, agreement]) => ({
        reciterId,
        ayahId: s * 1000 + a,
        audioUrl: `${base.get(reciterId)}${pad(s)}${pad(a)}.mp3`,
        durationMs,
        fingerprint,
        wordStarts,
        agreement,
      })),
    ),
  );
  await tx.insert(benchmarkRuns).values(
    bench.runs.map((r, position) => ({
      ...r,
      position,
      measuredAt: new Date(bench.measuredAt),
    })),
  );
  await tx
    .insert(seedState)
    .values({ key: "data", version: DATA_VERSION })
    .onConflictDoUpdate({ target: seedState.key, set: { version: DATA_VERSION } });
}

async function bootstrap() {
  const [existing] = await db
    .select()
    .from(seedState)
    .where(eq(seedState.key, "data"))
    .catch(() => []);
  if (existing?.version === DATA_VERSION) return;

  const present = await db.execute<{ t: string | null }>(
    sql`select to_regclass('public.seed_state')::text as t`,
  );
  if (!present.rows[0]?.t) {
    const ddl = await readFile(path.join(process.cwd(), "src/db/sql/bootstrap.sql"), "utf8");
    for (const stmt of ddl.split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean)) {
      await db.execute(sql.raw(stmt));
    }
  }
  const [state] = await db.select().from(seedState).where(eq(seedState.key, "data"));
  if (state?.version === DATA_VERSION) return;
  await importAll(db);
}

let readyPromise: Promise<void> | null = null;

/** Creates tables and imports the verified data once; safe to await anywhere. */
export function ensureData(): Promise<void> {
  readyPromise ??= bootstrap().catch((error) => {
    readyPromise = null;
    throw error;
  });
  return readyPromise;
}
