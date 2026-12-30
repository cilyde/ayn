import type { PhoneticReference } from "@/engine/types";

export interface SurahSummary {
  id: number;
  nameArabic: string;
  nameSimple: string;
  nameEnglish: string;
  revelationPlace: string;
  ayahCount: number;
}

export interface TranslationSource {
  id: number;
  name: string;
  author: string;
  provider: string;
  url: string;
}

/** [arabic, transliteration, gloss] */
export type WordCell = [string, string, string];

export interface AyahContent {
  number: number;
  page: number;
  juz: number;
  translation: string;
  words: WordCell[];
}

export interface SurahContent {
  surah: SurahSummary;
  basmala: WordCell[] | null;
  ayahs: AyahContent[];
}

export interface ReciterSummary {
  id: string;
  name: string;
  style: string;
  audioBase: string;
  indexed: boolean;
}

export interface EngineAssets {
  reference: PhoneticReference;
  /** Flattened [key, position] pairs heard in reference recordings. */
  audioPostings: number[];
}
