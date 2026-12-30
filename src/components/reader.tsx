"use client";

import { useEffect, useRef } from "react";
import type { WordRef } from "@/engine/types";
import type { SurahContent } from "@/lib/types";
import { AyahBlock } from "./ayah-block";

interface ReaderProps {
  content: SurahContent;
  active: WordRef | null;
  /** Next word expected, when the previous verse has just ended. */
  ready: WordRef | null;
  held: boolean;
  live: boolean;
  /** Furthest word recited per ayah in this surah. */
  reached: Record<number, number>;
  autoScroll: boolean;
  /** From memory: cover every word that has not been recited yet. */
  conceal: boolean;
  onSelect: (ref: WordRef) => void;
  onShowText: () => void;
}

export function Reader({
  content,
  active,
  ready,
  held,
  live,
  reached,
  autoScroll,
  conceal,
  onSelect,
  onShowText,
}: ReaderProps) {
  const root = useRef<HTMLDivElement>(null);
  const touchedAt = useRef(0);
  const { surah } = content;
  const readyHere = ready?.surah === surah.id ? ready : null;
  // While waiting at the start of the next verse, only that word is marked:
  // the word just recited is finished and reads like the rest of the verse.
  const here = readyHere ? null : active?.surah === surah.id ? active : null;

  // Leave the page alone for a moment after the reader scrolls by hand.
  useEffect(() => {
    const touched = () => {
      touchedAt.current = Date.now();
    };
    window.addEventListener("wheel", touched, { passive: true });
    window.addEventListener("touchmove", touched, { passive: true });
    return () => {
      window.removeEventListener("wheel", touched);
      window.removeEventListener("touchmove", touched);
    };
  }, []);

  // The ready word is the latest place: follow it into the next verse.
  const target = readyHere ?? here;
  const ayah = target?.ayah ?? -1;
  const word = target?.word ?? 0;
  useEffect(() => {
    if (!autoScroll || ayah < 0 || Date.now() - touchedAt.current < 4000) return;
    const find = () =>
      root.current?.querySelector<HTMLElement>(
        `[data-ayah="${ayah}"] [data-word="${word}"]`,
      );
    const place = (smooth: boolean) => {
      const el = find();
      if (!el) return;
      const box = el.getBoundingClientRect();
      const height = window.innerHeight;
      if (box.top > height * 0.16 && box.bottom < height * 0.62) return;
      const far = Math.abs(box.top - height * 0.35) > height * 1.5;
      window.scrollTo({
        top: window.scrollY + box.top - height * 0.3,
        behavior: smooth && !far ? "smooth" : "auto",
      });
      // Off-screen ayahs have estimated heights: correct once they render.
      if (far) requestAnimationFrame(() => requestAnimationFrame(() => place(false)));
    };
    place(true);
  }, [ayah, word, autoScroll, surah.id]);

  const move = (step: number) => {
    const ayahs = content.ayahs;
    const from = here && here.ayah > 0 ? here : { surah: surah.id, ayah: 1, word: 0 };
    let a = from.ayah;
    let w = from.word + step;
    if (w < 1) {
      if (a === 1) return;
      a -= 1;
      w = ayahs[a - 1].words.length;
    } else if (w > ayahs[a - 1].words.length) {
      if (a === ayahs.length) return;
      a += 1;
      w = 1;
    }
    onSelect({ surah: surah.id, ayah: a, word: w });
  };

  /** Everything up to the reader's place is shown, and anything recited beyond it. */
  const concealFrom = (number: number) => {
    if (!conceal) return 0;
    const recited = reached[number] ?? 0;
    if (!here || number > here.ayah) return recited + 1;
    if (number < here.ayah) return 0;
    return Math.max(recited, here.word) + 1;
  };

  return (
    <div
      ref={root}
      className="mx-auto max-w-5xl px-4 pb-48"
      role="region"
      aria-label={`Surah ${surah.nameSimple}. Use the left and right arrow keys to choose a word.`}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          move(e.key === "ArrowLeft" ? 1 : -1);
        }
      }}
      onClick={(e) => {
        const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-word]");
        const block = cell?.closest<HTMLElement>("[data-ayah]");
        if (!cell || !block || window.getSelection()?.toString()) return;
        const number = Number(block.dataset.ayah);
        onSelect({ surah: surah.id, ayah: number, word: Number(cell.dataset.word) });
      }}
    >
      <header className="cartouche">
        <p className="cartouche-arabic" lang="ar" dir="rtl">
          سورة {surah.nameArabic}
        </p>
        <h1>{surah.nameSimple}</h1>
        <p className="text-[var(--ink-soft)]">
          {surah.nameEnglish}, {surah.ayahCount} ayahs
        </p>
      </header>
      {conceal && (
        <p className="banner" role="status">
          From memory · Tap a bar to peek ·{" "}
          <button className="link" onClick={onShowText}>
            Show text
          </button>
        </p>
      )}
      <ol className="list-none p-0">
        {content.basmala && (
          <AyahBlock
            number={0}
            words={content.basmala}
            translation=""
            current={here?.ayah === 0 ? here.word : 0}
            reached={reached[0] ?? 0}
            held={held}
            live={live}
            concealFrom={concealFrom(0)}
            ready={readyHere?.ayah === 0 ? readyHere.word : 0}
          />
        )}
        {content.ayahs.map((a) => (
          <AyahBlock
            key={a.number}
            number={a.number}
            words={a.words}
            translation={a.translation}
            current={here?.ayah === a.number ? here.word : 0}
            reached={reached[a.number] ?? 0}
            held={held && here?.ayah === a.number}
            live={live}
            concealFrom={concealFrom(a.number)}
            ready={readyHere?.ayah === a.number ? readyHere.word : 0}
          />
        ))}
      </ol>
    </div>
  );
}
