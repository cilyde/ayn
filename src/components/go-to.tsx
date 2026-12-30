"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { SurahSummary } from "@/lib/types";
import { CloseIcon, NextIcon, PrevIcon, SearchIcon } from "./icons";

interface Props {
  open: boolean;
  onClose: () => void;
  surahs: SurahSummary[];
  /** The surah on screen and the ayah the reader is at, if any. */
  here: { surah: SurahSummary; ayah: number } | null;
  onGo: (surah: number, ayah: number) => void;
  onStep: (delta: number) => void;
}

/** Folds spelling variants so "yaseen", "Ya-Sin" and "يس" style input all match. */
const fold = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .replace(/ee/g, "i")
    .replace(/oo|ou/g, "u")
    .replace(/aa/g, "a");

const ARTICLE = /^(al|an|ar|as|ash|at|az|ad|adh)-/i;

/** "2:255", "kahf 10" and "al imran, 26" all name a surah and an ayah. */
function parse(query: string): { text: string; ayah: number | null } {
  const q = query.trim();
  const m = q.match(/^(.+?)[\s:،,.\-]+(\d{1,3})$/);
  return m ? { text: m[1], ayah: Number(m[2]) } : { text: q, ayah: null };
}

function search(surahs: SurahSummary[], query: string) {
  const { text, ayah } = parse(query);
  const key = fold(text);
  const at = (s: SurahSummary) => ({
    surah: s,
    ayah: ayah && ayah >= 1 && ayah <= s.ayahCount ? ayah : 1,
    named: ayah !== null && ayah >= 1 && ayah <= s.ayahCount,
  });
  if (!key) return surahs.map(at);
  if (/^\d+$/.test(key))
    return surahs
      .filter((s) => String(s.id).startsWith(key))
      .sort((a, b) => Number(String(b.id) === key) - Number(String(a.id) === key) || a.id - b.id)
      .map(at);
  const ranked: [number, SurahSummary][] = [];
  for (const s of surahs) {
    const name = fold(s.nameSimple);
    const bare = fold(s.nameSimple.replace(ARTICLE, ""));
    const rank =
      bare.startsWith(key) || name.startsWith(key)
        ? 0
        : name.includes(key)
          ? 1
          : fold(s.nameEnglish).includes(key) || fold(s.nameArabic).includes(key)
            ? 2
            : -1;
    if (rank >= 0) ranked.push([rank, s]);
  }
  return ranked.sort((a, b) => a[0] - b[0] || a[1].id - b[1].id).map(([, s]) => at(s));
}

function Body({ surahs, here, onGo, onStep, onClose }: Omit<Props, "open">) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [draft, setDraft] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const results = useMemo(() => search(surahs, query), [surahs, query]);
  const index = Math.min(active, Math.max(0, results.length - 1));
  const chosen = results[index];

  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  const go = (surah: number, ayah: number) => {
    onGo(surah, ayah);
    onClose();
  };

  return (
    <>
      <div className="goto-search">
        <SearchIcon />
        <input
          role="combobox"
          aria-expanded="true"
          aria-controls="goto-list"
          aria-activedescendant={chosen ? `goto-${chosen.surah.id}` : undefined}
          aria-label="Go to a surah or ayah"
          placeholder="Surah name or number, or 2:255"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setActive(Math.min(Math.max(index + step, 0), results.length - 1));
            } else if (e.key === "Enter" && chosen) {
              e.preventDefault();
              go(chosen.surah.id, chosen.ayah);
            }
          }}
        />
        <button className="btn btn-icon" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </div>
      {here && (
        <form
          className="goto-here"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Number(draft ?? here.ayah);
            if (Number.isInteger(n) && n >= 1 && n <= here.surah.ayahCount) go(here.surah.id, n);
          }}
        >
          <span className="me-auto font-medium">{here.surah.nameSimple}</span>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => {
              setDraft(null);
              onStep(-1);
            }}
            aria-label="Previous ayah"
            title="Previous ayah"
          >
            <PrevIcon />
          </button>
          <label className="flex items-center gap-2">
            Ayah
            <input
              className="field w-20 tabular-nums"
              type="number"
              inputMode="numeric"
              min={1}
              max={here.surah.ayahCount}
              value={draft ?? here.ayah}
              onChange={(e) => setDraft(e.target.value)}
            />
            <span className="text-[var(--ink-soft)]">of {here.surah.ayahCount}</span>
          </label>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => {
              setDraft(null);
              onStep(1);
            }}
            aria-label="Next ayah"
            title="Next ayah"
          >
            <NextIcon />
          </button>
          <button type="submit" className="btn btn-solid">
            Go
          </button>
        </form>
      )}
      <div className="goto-list" id="goto-list" role="listbox" aria-label="Surahs" ref={list}>
        {results.map((r, i) => (
          <button
            key={r.surah.id}
            id={`goto-${r.surah.id}`}
            role="option"
            aria-selected={i === index}
            className="goto-option"
            onClick={() => go(r.surah.id, r.ayah)}
          >
            <span className="goto-num">{r.surah.id}</span>
            <span className="min-w-0">
              <span className="block truncate font-medium">
                {r.surah.nameSimple}
                {r.named && `, ayah ${r.ayah}`}
              </span>
              <span className="goto-sub block truncate">
                {r.surah.nameEnglish} · {r.surah.ayahCount} ayahs
              </span>
            </span>
            <span className="goto-ar" lang="ar" dir="rtl">
              {r.surah.nameArabic}
            </span>
          </button>
        ))}
        {results.length === 0 && (
          <p className="p-4 text-[var(--ink-soft)]">
            No surah matches “{query.trim()}”. Try another spelling or the surah number.
          </p>
        )}
      </div>
    </>
  );
}

/** Search for a surah by name or number, or jump to an ayah. */
export function GoTo({ open, onClose, ...rest }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      className="goto"
      aria-label="Go to"
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && onClose()}
    >
      {open && <Body {...rest} onClose={onClose} />}
    </dialog>
  );
}
