import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  serial,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/* ---- Verified text -------------------------------------------------------
 * Written once from the bundled source files. Recognition only ever reads
 * these tables; nothing derived from audio is stored here. */

export const surahs = pgTable("surahs", {
  id: smallint("id").primaryKey(),
  nameArabic: text("name_arabic").notNull(),
  nameSimple: text("name_simple").notNull(),
  nameEnglish: text("name_english").notNull(),
  revelationPlace: text("revelation_place").notNull(),
  ayahCount: smallint("ayah_count").notNull(),
});

export const ayahs = pgTable(
  "ayahs",
  {
    /** surah * 1000 + ayah */
    id: integer("id").primaryKey(),
    surahId: smallint("surah_id")
      .notNull()
      .references(() => surahs.id),
    number: smallint("number").notNull(),
    page: smallint("page").notNull(),
    juz: smallint("juz").notNull(),
    /** Tanzil Uthmani text, verbatim. */
    textUthmani: text("text_uthmani").notNull(),
    /** Phonetic rendering used only for matching, one group per word. */
    phonemes: text("phonemes").notNull(),
  },
  (t) => [uniqueIndex("ayahs_surah_number").on(t.surahId, t.number)],
);

export const words = pgTable(
  "words",
  {
    ayahId: integer("ayah_id")
      .notNull()
      .references(() => ayahs.id),
    position: smallint("position").notNull(),
    arabic: text("arabic").notNull(),
    transliteration: text("transliteration").notNull(),
    gloss: text("gloss").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ayahId, t.position] })],
);

export const translationSources = pgTable("translation_sources", {
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  author: text("author").notNull(),
  provider: text("provider").notNull(),
  url: text("url").notNull(),
});

export const translations = pgTable(
  "translations",
  {
    sourceId: integer("source_id")
      .notNull()
      .references(() => translationSources.id),
    ayahId: integer("ayah_id")
      .notNull()
      .references(() => ayahs.id),
    text: text("text").notNull(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.ayahId] })],
);

/* ---- Reference audio -----------------------------------------------------
 * Adding a reciter means adding rows here; the matching index is rebuilt from
 * these tables, so no code changes are needed. */

export const reciters = pgTable("reciters", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  style: text("style").notNull(),
  narration: text("narration").notNull().default("Hafs 'an Asim"),
  source: text("source").notNull(),
  audioBase: text("audio_base").notNull(),
  /** True when the reciter's recordings feed the matching index. */
  indexed: boolean("indexed").notNull().default(false),
});

export const referenceRecordings = pgTable(
  "reference_recordings",
  {
    id: serial("id").primaryKey(),
    reciterId: text("reciter_id")
      .notNull()
      .references(() => reciters.id),
    ayahId: integer("ayah_id")
      .notNull()
      .references(() => ayahs.id),
    audioUrl: text("audio_url").notNull(),
    durationMs: integer("duration_ms").notNull(),
    /** Phonetic fingerprint extracted from the recording. */
    fingerprint: text("fingerprint").notNull(),
    /** Start time (ms) of each word in the recording, from acoustic alignment. */
    wordStarts: jsonb("word_starts").$type<(number | null)[]>().notNull(),
    /** Share of the ayah's phonemes confirmed by this recording. */
    agreement: real("agreement").notNull(),
  },
  (t) => [
    uniqueIndex("reference_reciter_ayah").on(t.reciterId, t.ayahId),
    index("reference_ayah").on(t.ayahId),
  ],
);

/* ---- Validation ---------------------------------------------------------- */

export const benchmarkRuns = pgTable("benchmark_runs", {
  id: text("id").primaryKey(),
  position: smallint("position").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  clips: integer("clips").notNull(),
  metrics: jsonb("metrics").$type<Record<string, number | null>>().notNull(),
  measuredAt: timestamp("measured_at", { withTimezone: true }).notNull(),
});

/** Remembers which data bundle has been imported. */
export const seedState = pgTable("seed_state", {
  key: text("key").primaryKey(),
  version: text("version").notNull(),
});
