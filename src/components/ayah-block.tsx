"use client";

import { memo } from "react";
import { HighlightBand } from "./highlight-band";
import type { WordCell } from "@/lib/types";

export const arabicDigits = (n: number) =>
  String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);

const SAJDAH_MARK = /\s*\u06e9$/;
const TRAILING_WAQF = /\s+([\u06d6-\u06dc]+(?:\s+[\u06d6-\u06dc]+)*)$/;

const WAQF_WIDTH: Record<string, "wide" | "med" | "narrow"> = {
  "\u06d6": "wide",
  "\u06d7": "wide",
  "\u06dc": "wide",
  "\u06da": "med",
  "\u06d8": "narrow",
  "\u06d9": "narrow",
  "\u06db": "narrow",
};

/**
 * Renders an Arabic word with any trailing Quranic stop marks (`ۖ ۗ ۘ ۙ ۚ ۛ ۜ`)
 * tucked beside the word end rather than left to Amiri Quran's sky-high bare-mark offset.
 */
export function ArabicWord({ arabic }: { arabic: string }) {
  const match = arabic.match(TRAILING_WAQF);
  if (!match) return arabic;
  const word = arabic.slice(0, match.index);
  const marks = Array.from(match[1].replace(/\s+/g, ""));
  return (
    <>
      {word}
      <span className="word-waqf">
        {marks.map((mark, i) => (
          <span key={i} className="word-waqf-mark" data-w={WAQF_WIDTH[mark] ?? "wide"}>
            {"\u00a0"}
            {mark}
          </span>
        ))}
      </span>
    </>
  );
}

/** 12-petal scalloped shamsa rosette with optically centered Arabic-Indic digits. */
const SHAMSA_OUTER =
  "M 24.00 1.90 C 26.07 3.21 26.05 5.91 28.66 6.61 C 31.27 7.31 32.60 4.97 35.05 4.86 C 36.18 7.03 34.82 9.36 36.73 11.27 C 38.64 13.18 40.97 11.82 43.14 12.95 C 43.03 15.40 40.69 16.73 41.39 19.34 C 42.09 21.95 44.79 21.93 46.10 24.00 C 44.79 26.07 42.09 26.05 41.39 28.66 C 40.69 31.27 43.03 32.60 43.14 35.05 C 40.97 36.18 38.64 34.82 36.73 36.73 C 34.82 38.64 36.18 40.97 35.05 43.14 C 32.60 43.03 31.27 40.69 28.66 41.39 C 26.05 42.09 26.07 44.79 24.00 46.10 C 21.93 44.79 21.95 42.09 19.34 41.39 C 16.73 40.69 15.40 43.03 12.95 43.14 C 11.82 40.97 13.18 38.64 11.27 36.73 C 9.36 34.82 7.03 36.18 4.86 35.05 C 4.97 32.60 7.31 31.27 6.61 28.66 C 5.91 26.05 3.21 26.07 1.90 24.00 C 3.21 21.93 5.91 21.95 6.61 19.34 C 7.31 16.73 4.97 15.40 4.86 12.95 C 7.03 11.82 9.36 13.18 11.27 11.27 C 13.18 9.36 11.82 7.03 12.95 4.86 C 15.40 4.97 16.73 7.31 19.34 6.61 C 21.95 5.91 21.93 3.21 24.00 1.90 Z";

const SHAMSA_DOTS: readonly [number, number][] = [
  [24.0, 5.4],
  [33.3, 7.89],
  [40.11, 14.7],
  [42.6, 24.0],
  [40.11, 33.3],
  [33.3, 40.11],
  [24.0, 42.6],
  [14.7, 40.11],
  [7.89, 33.3],
  [5.4, 24.0],
  [7.89, 14.7],
  [14.7, 7.89],
];

function AyahEndMark({ number }: { number: number }) {
  const fontSize = number >= 100 ? 13.2 : 17.5;
  // Measured from Amiri Quran's glyf table: digit ink center sits 0.227em above baseline.
  const textY = 24 + 0.227 * fontSize;
  return (
    <span className="ayah-end" aria-label={`End of ayah ${number}`}>
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <path d={SHAMSA_OUTER} className="ayah-end-shell" />
        <circle
          cx="24"
          cy="24"
          r="15.3"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.6"
          opacity="0.58"
        />
        {SHAMSA_DOTS.map(([cx, cy], i) => (
          <circle key={i} cx={cx} cy={cy} r="0.72" fill="currentColor" opacity="0.82" />
        ))}
        <circle
          cx="24"
          cy="24"
          r="13.2"
          fill="var(--paper)"
          stroke="currentColor"
          strokeWidth="1.05"
        />
        <text
          x="24"
          y={textY}
          textAnchor="middle"
          dominantBaseline="alphabetic"
          direction="ltr"
          style={{
            fontFamily: "var(--arabic)",
            fontSize: `${fontSize}px`,
            fill: "var(--emerald-deep)",
          }}
        >
          {arabicDigits(number)}
        </text>
      </svg>
    </span>
  );
}

/** Pointed-arch mihrab marking the 15 places of sajdah (prostration). */
function SajdahMark({ hidden }: { hidden: boolean }) {
  return (
    <span
      className="sajdah-mark"
      data-hidden={hidden || undefined}
      role="img"
      aria-label="Sajdah, place of prostration"
      title="Sajdah — place of prostration"
    >
      <svg viewBox="0 0 28 40" aria-hidden="true">
        <path
          d="M 14 5.4 C 17.9 9.5 21.5 14.1 21.5 20.1 L 21.5 31.6 L 6.5 31.6 L 6.5 20.1 C 6.5 14.1 10.1 9.5 14 5.4 Z"
          className="sajdah-shell"
        />
        <path
          d="M 14 9.2 C 16.6 12.2 18.6 15.6 18.6 20.2 L 18.6 29.0 L 9.4 29.0 L 9.4 20.2 C 9.4 15.6 11.4 12.2 14 9.2 Z"
          className="sajdah-inner"
        />
        <path d="M 14 1.6 L 15.3 3.4 L 14 5.1 L 12.7 3.4 Z" fill="var(--gold)" />
        <line x1="14" y1="9.6" x2="14" y2="16.4" stroke="var(--gold)" strokeWidth="0.72" />
        <path
          d="M 14 16.1 C 15.2 17.6 15.7 18.6 15.7 19.6 A 1.7 1.7 0 1 1 12.3 19.6 C 12.3 18.6 12.8 17.6 14 16.1 Z"
          fill="var(--gold)"
        />
        <circle cx="14" cy="22.8" r="0.65" fill="var(--gold)" opacity="0.75" />
        <line x1="3.4" y1="31.6" x2="24.6" y2="31.6" className="sajdah-base" />
        <line
          x1="6.8"
          y1="34.5"
          x2="21.2"
          y2="34.5"
          stroke="var(--gold)"
          strokeWidth="0.95"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

export interface AyahBlockProps {
  number: number;
  words: WordCell[];
  translation: string;
  /** 1-based current word, 0 when the reader is elsewhere. */
  current: number;
  /** Highest word recited so far in this ayah. */
  reached: number;
  /** The position is remembered but not confirmed right now. */
  held: boolean;
  /** Whether a session is running (dims the words still to come). */
  live: boolean;
  /** First word that is still covered when reciting from memory; 0 shows all. */
  concealFrom: number;
  /** Word waiting to be recited because the previous verse just ended; 0 none. */
  ready: number;
}

/** All three layers of a word share one cell, so they always light up together. */
export const AyahBlock = memo(function AyahBlock({
  number,
  words,
  translation,
  current,
  reached,
  held,
  live,
  concealFrom,
  ready,
}: AyahBlockProps) {
  const concealed = concealFrom > 0 && concealFrom <= words.length;
  const lastIndex = words.length - 1;
  const hasSajdah = lastIndex >= 0 && SAJDAH_MARK.test(words[lastIndex][0]);
  const lastHidden = concealFrom > 0 && words.length >= concealFrom;
  return (
    <li
      className="ayah"
      data-ayah={number}
      data-concealed={concealed || undefined}
      id={`ayah-${number}`}
    >
      <div className="words" lang="ar">
        <HighlightBand current={held ? 0 : current} count={words.length} />
        {words.map(([arabic, transliteration, gloss], i) => {
          const w = i + 1;
          const hidden = concealFrom > 0 && w >= concealFrom;
          const displayArabic =
            hasSajdah && i === lastIndex ? arabic.replace(SAJDAH_MARK, "") : arabic;
          const state =
            w === current
              ? held
                ? "held"
                : "current"
              : w === ready
                ? "ready"
                : current > 0 && !held && w === current + 1
                  ? "next"
                  : live && (current > 0 || ready > 0) && w > Math.max(reached, current, ready)
                    ? "ahead"
                    : undefined;
          return (
            <span
              key={w}
              className="word"
              data-word={w}
              data-state={state}
              data-hidden={hidden || undefined}
              aria-hidden={hidden || undefined}
              aria-current={w === current ? "true" : undefined}
            >
              <span className="word-ar">
                <ArabicWord arabic={displayArabic} />
              </span>
              <span className="word-tl" lang="ar-Latn">
                {transliteration}
              </span>
              <span className="word-en" lang="en">
                {gloss}
              </span>
            </span>
          );
        })}
        {hasSajdah && <SajdahMark hidden={lastHidden} />}
        {number > 0 && <AyahEndMark number={number} />}
      </div>
      {translation && (
        <p className="ayah-translation" aria-hidden={concealed || undefined}>
          <span className="me-2 font-bold text-[var(--gold)]" aria-hidden="true">
            {number}
          </span>
          {translation}
        </p>
      )}
    </li>
  );
});
