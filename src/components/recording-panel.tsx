"use client";

import { useState } from "react";
import type { WordRef } from "@/engine/types";
import type { ReciterSummary, SurahSummary } from "@/lib/types";

interface Props {
  reciters: ReciterSummary[];
  surahs: SurahSummary[];
  onRecording: (input: string | File, label: string, truth: WordRef | null) => void;
  disabled?: boolean;
}

const pad = (n: number) => String(n).padStart(3, "0");

/** Lets anyone test recognition with any reciter, without a microphone. */
export function RecordingPanel({ reciters, surahs, onRecording, disabled = false }: Props) {
  const [reciterId, setReciterId] = useState(reciters[0]?.id ?? "");
  const reciter = reciters.find((r) => r.id === reciterId);

  const playRandom = () => {
    if (!reciter) return;
    let n = Math.floor(Math.random() * surahs.reduce((sum, s) => sum + s.ayahCount, 0));
    const surah = surahs.find((s) => (n -= s.ayahCount) < 0) ?? surahs[0];
    const ayah = n + surah.ayahCount + 1;
    onRecording(
      `${reciter.audioBase}${pad(surah.id)}${pad(ayah)}.mp3`,
      reciter.name,
      { surah: surah.id, ayah, word: 1 },
    );
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor="reciter">
        Reciter
      </label>
      <select
        id="reciter"
        className="field"
        value={reciterId}
        onChange={(e) => setReciterId(e.target.value)}
      >
        {reciters.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name} ({r.style})
          </option>
        ))}
      </select>
      <button className="btn" onClick={playRandom} disabled={!reciter || disabled}>
        Play a random ayah
      </button>
    </div>
  );
}
