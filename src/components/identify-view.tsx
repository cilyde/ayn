"use client";

import { useEffect, useState } from "react";
import type { PassageCandidate, WordRef } from "@/engine/types";
import { loadSurah, peekSurah } from "@/lib/surah-cache";
import type { WordCell } from "@/lib/types";
import { ArabicWord } from "./ayah-block";

interface Props {
  candidates: PassageCandidate[];
  translationId: number;
  describe: (ref: WordRef) => string;
  onPick: (ref: WordRef) => void;
}

const SPAN = 7;

/** Places that fit so far, shown quietly until one of them is confirmed. */
export function IdentifyView({ candidates, translationId, describe, onPick }: Props) {
  const [, refresh] = useState(0);
  const top = candidates.filter((c) => c.score >= 5.5).slice(0, 3);
  const needed = [...new Set(top.map((c) => c.surah))].join(",");

  useEffect(() => {
    if (!needed) return;
    let alive = true;
    for (const id of needed.split(","))
      loadSurah(Number(id), translationId)
        .then(() => alive && refresh((n) => n + 1))
        .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [needed, translationId]);

  if (!top.length) return null;
  return (
    <section className="mx-auto mt-10 max-w-2xl" aria-label="Possible places">
      <h2 className="px-4 pb-2 text-[var(--ink-soft)]">
        {top.length > 1 ? "These places fit so far" : "This may be your place"}
      </h2>
      <ul className="border-b border-[var(--line)]">
        {top.map((c) => {
          const words: WordCell[] =
            peekSurah(c.surah, translationId)?.ayahs[c.ayah - 1]?.words ?? [];
          const from = Math.max(0, Math.min(c.word - 5, words.length - SPAN));
          return (
            <li key={`${c.surah}:${c.ayah}`}>
              <button className="candidate" onClick={() => onPick(c)}>
                <span className="candidate-ar" lang="ar">
                  {from > 0 && "… "}
                  {words.slice(from, from + SPAN).map((w, i) =>
                    from + i + 1 === c.word ? (
                      <mark key={i}>
                        <ArabicWord arabic={w[0]} />{" "}
                      </mark>
                    ) : (
                      <span key={i}>
                        <ArabicWord arabic={w[0]} />{" "}
                      </span>
                    ),
                  )}
                  {from + SPAN < words.length && "…"}
                </span>
                <span className="text-[var(--ink-soft)]">{describe({ ...c, word: 0 })}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
