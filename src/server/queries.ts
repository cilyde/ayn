import "server-only";
import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  ayahs,
  benchmarkRuns,
  reciters,
  referenceRecordings,
  surahs,
  translationSources,
  translations,
  words,
} from "@/db/schema";
import { audioPostings } from "@/engine/ingest";
import { INVENTORY_VERSION, PHRASES, TOKENS } from "@/engine/inventory";
import { ReferenceMap } from "@/engine/reference";
import type { EngineAssets, SurahContent, SurahSummary, TranslationSource } from "@/lib/types";
import { ensureData } from "./bootstrap";

export async function listSurahs(): Promise<SurahSummary[]> {
  await ensureData();
  return db.select().from(surahs).orderBy(asc(surahs.id));
}

export async function listTranslationSources(): Promise<TranslationSource[]> {
  await ensureData();
  return db.select().from(translationSources).orderBy(asc(translationSources.id));
}

export async function getSurah(id: number, sourceId: number): Promise<SurahContent | null> {
  await ensureData();
  const [surah] = await db.select().from(surahs).where(eq(surahs.id, id));
  if (!surah) return null;
  const range = [id * 1000, (id + 1) * 1000] as const;
  const [ayahRows, wordRows, basmala] = await Promise.all([
    db
      .select({
        id: ayahs.id,
        number: ayahs.number,
        page: ayahs.page,
        juz: ayahs.juz,
        translation: translations.text,
      })
      .from(ayahs)
      .leftJoin(
        translations,
        and(eq(translations.ayahId, ayahs.id), eq(translations.sourceId, sourceId)),
      )
      .where(eq(ayahs.surahId, id))
      .orderBy(asc(ayahs.number)),
    db
      .select()
      .from(words)
      .where(and(gte(words.ayahId, range[0]), lt(words.ayahId, range[1])))
      .orderBy(asc(words.ayahId), asc(words.position)),
    db.select().from(words).where(eq(words.ayahId, 1001)).orderBy(asc(words.position)),
  ]);
  const byAyah = new Map<number, SurahContent["ayahs"][number]["words"]>();
  for (const w of wordRows) {
    const list = byAyah.get(w.ayahId) ?? [];
    list.push([w.arabic, w.transliteration, w.gloss]);
    byAyah.set(w.ayahId, list);
  }
  return {
    surah,
    basmala:
      id === 1 || id === 9 ? null : basmala.map((w) => [w.arabic, w.transliteration, w.gloss]),
    ayahs: ayahRows.map((a) => ({
      number: a.number,
      page: a.page,
      juz: a.juz,
      translation: a.translation ?? "",
      words: byAyah.get(a.id) ?? [],
    })),
  };
}

const cache = globalThis as typeof globalThis & { __engineAssets?: Promise<EngineAssets> };

/** Matching data for the recognition worker, assembled from the database. */
export function getEngineAssets(): Promise<EngineAssets> {
  cache.__engineAssets ??= buildEngineAssets().catch((error) => {
    cache.__engineAssets = undefined;
    throw error;
  });
  return cache.__engineAssets;
}

async function buildEngineAssets(): Promise<EngineAssets> {
  await ensureData();
  const rows = await db
    .select({ s: ayahs.surahId, a: ayahs.number, p: ayahs.phonemes })
    .from(ayahs)
    .orderBy(asc(ayahs.id));
  const reference = {
    version: INVENTORY_VERSION,
    tokens: TOKENS,
    phrases: PHRASES,
    ayahs: rows.map((r) => [r.s, r.a, r.p] as [number, number, string]),
  };
  const indexed = await db.select().from(reciters).where(eq(reciters.indexed, true));
  const recordings = indexed.length
    ? await db
        .select({ ayahId: referenceRecordings.ayahId, p: referenceRecordings.fingerprint })
        .from(referenceRecordings)
        .where(
          inArray(
            referenceRecordings.reciterId,
            indexed.map((r) => r.id),
          ),
        )
    : [];
  const extra = audioPostings(
    new ReferenceMap(reference),
    recordings.map((r) => ({
      surah: Math.floor(r.ayahId / 1000),
      ayah: r.ayahId % 1000,
      p: r.p,
    })),
  );
  return { reference, audioPostings: extra.flatMap((e) => [e.key, e.pos]) };
}

export async function getValidation() {
  await ensureData();
  const [runs, reciterRows] = await Promise.all([
    db.select().from(benchmarkRuns).orderBy(asc(benchmarkRuns.position)),
    db
      .select({
        id: reciters.id,
        name: reciters.name,
        style: reciters.style,
        narration: reciters.narration,
        source: reciters.source,
        indexed: reciters.indexed,
        recordings: sql<number>`count(${referenceRecordings.id})::int`,
        hours: sql<number>`coalesce(sum(${referenceRecordings.durationMs}), 0)::float / 3600000`,
        agreement: sql<number>`coalesce(avg(${referenceRecordings.agreement}), 0)::float`,
      })
      .from(reciters)
      .leftJoin(referenceRecordings, eq(referenceRecordings.reciterId, reciters.id))
      .groupBy(reciters.id)
      .orderBy(asc(reciters.name)),
  ]);
  return { runs, reciters: reciterRows };
}

export async function listReciters() {
  await ensureData();
  return db
    .select({
      id: reciters.id,
      name: reciters.name,
      style: reciters.style,
      audioBase: reciters.audioBase,
      indexed: reciters.indexed,
    })
    .from(reciters)
    .orderBy(asc(reciters.name));
}
