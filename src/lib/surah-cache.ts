import type { SurahContent } from "./types";

const cache = new Map<string, Promise<SurahContent>>();
const loaded = new Map<string, SurahContent>();

const key = (id: number, translation: number) => `${id}:${translation}`;

export function peekSurah(id: number, translation: number) {
  return loaded.get(key(id, translation));
}

export function rememberSurah(content: SurahContent, translation: number) {
  loaded.set(key(content.surah.id, translation), content);
}

export function loadSurah(id: number, translation: number): Promise<SurahContent> {
  const k = key(id, translation);
  const ready = loaded.get(k);
  if (ready) return Promise.resolve(ready);
  let pending = cache.get(k);
  if (!pending) {
    pending = fetch(`/api/surahs/${id}?translation=${translation}`)
      .then((r) => {
        if (!r.ok) throw new Error("This surah could not be loaded.");
        return r.json() as Promise<SurahContent>;
      })
      .then((content) => {
        loaded.set(k, content);
        return content;
      })
      .finally(() => cache.delete(k));
    cache.set(k, pending);
  }
  return pending;
}
