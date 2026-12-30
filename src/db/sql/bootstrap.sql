CREATE TABLE IF NOT EXISTS "ayahs" (
	"id" integer PRIMARY KEY NOT NULL,
	"surah_id" smallint NOT NULL,
	"number" smallint NOT NULL,
	"page" smallint NOT NULL,
	"juz" smallint NOT NULL,
	"text_uthmani" text NOT NULL,
	"phonemes" text NOT NULL
);

CREATE TABLE IF NOT EXISTS "benchmark_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"position" smallint NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"clips" integer NOT NULL,
	"metrics" jsonb NOT NULL,
	"measured_at" timestamp with time zone NOT NULL
);

CREATE TABLE IF NOT EXISTS "reciters" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"style" text NOT NULL,
	"narration" text DEFAULT 'Hafs ''an Asim' NOT NULL,
	"source" text NOT NULL,
	"audio_base" text NOT NULL,
	"indexed" boolean DEFAULT false NOT NULL
);

CREATE TABLE IF NOT EXISTS "reference_recordings" (
	"id" serial PRIMARY KEY NOT NULL,
	"reciter_id" text NOT NULL,
	"ayah_id" integer NOT NULL,
	"audio_url" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"word_starts" jsonb NOT NULL,
	"agreement" real NOT NULL
);

CREATE TABLE IF NOT EXISTS "seed_state" (
	"key" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL
);

CREATE TABLE IF NOT EXISTS "surahs" (
	"id" smallint PRIMARY KEY NOT NULL,
	"name_arabic" text NOT NULL,
	"name_simple" text NOT NULL,
	"name_english" text NOT NULL,
	"revelation_place" text NOT NULL,
	"ayah_count" smallint NOT NULL
);

CREATE TABLE IF NOT EXISTS "translation_sources" (
	"id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"author" text NOT NULL,
	"provider" text NOT NULL,
	"url" text NOT NULL
);

CREATE TABLE IF NOT EXISTS "translations" (
	"source_id" integer NOT NULL,
	"ayah_id" integer NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "translations_source_id_ayah_id_pk" PRIMARY KEY("source_id","ayah_id")
);

CREATE TABLE IF NOT EXISTS "words" (
	"ayah_id" integer NOT NULL,
	"position" smallint NOT NULL,
	"arabic" text NOT NULL,
	"transliteration" text NOT NULL,
	"gloss" text NOT NULL,
	CONSTRAINT "words_ayah_id_position_pk" PRIMARY KEY("ayah_id","position")
);

ALTER TABLE "ayahs" ADD CONSTRAINT "ayahs_surah_id_surahs_id_fk" FOREIGN KEY ("surah_id") REFERENCES "public"."surahs"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reference_recordings" ADD CONSTRAINT "reference_recordings_reciter_id_reciters_id_fk" FOREIGN KEY ("reciter_id") REFERENCES "public"."reciters"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reference_recordings" ADD CONSTRAINT "reference_recordings_ayah_id_ayahs_id_fk" FOREIGN KEY ("ayah_id") REFERENCES "public"."ayahs"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "translations" ADD CONSTRAINT "translations_source_id_translation_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."translation_sources"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "translations" ADD CONSTRAINT "translations_ayah_id_ayahs_id_fk" FOREIGN KEY ("ayah_id") REFERENCES "public"."ayahs"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "words" ADD CONSTRAINT "words_ayah_id_ayahs_id_fk" FOREIGN KEY ("ayah_id") REFERENCES "public"."ayahs"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX IF NOT EXISTS "ayahs_surah_number" ON "ayahs" USING btree ("surah_id","number");
CREATE UNIQUE INDEX IF NOT EXISTS "reference_reciter_ayah" ON "reference_recordings" USING btree ("reciter_id","ayah_id");
CREATE INDEX IF NOT EXISTS "reference_ayah" ON "reference_recordings" USING btree ("ayah_id");