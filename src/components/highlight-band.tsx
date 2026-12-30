"use client";

import { useLayoutEffect, useRef } from "react";

interface Props {
  /** 1-based word currently being recited, or 0 when this ayah is not active. */
  current: number;
  /** Word count of the ayah. */
  count: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * One highlight band behind two words, rendered inside `.words` (its parent).
 *
 * Written for right-to-left text, so the current word is on the right and the
 * next word is to its left:
 *
 *   [ solid wash: current word | fade over the next word to transparent ]
 *   ^ crisp edge on the right (0% in `to left`)                ^ 100% = clear
 *
 * It is a single element rather than a background on each `.word`, so there is
 * never a seam in the wash between the words and it can glide as you recite.
 */
export function HighlightBand({ current, count }: Props) {
  const bandRef = useRef<HTMLSpanElement>(null);
  const placedAt = useRef<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const band = bandRef.current;
    const wordsEl = band?.parentElement;
    if (!band || !wordsEl) return;

    const place = () => {
      if (current < 1 || current > count) {
        band.style.opacity = "0";
        placedAt.current = null;
        return;
      }
      const cur = wordsEl.querySelector<HTMLElement>(`[data-word="${current}"]`);
      if (!cur) {
        band.style.opacity = "0";
        placedAt.current = null;
        return;
      }

      const wBox = wordsEl.getBoundingClientRect();
      const cBox = cur.getBoundingClientRect();
      const fontSize =
        parseFloat(
          getComputedStyle(cur.querySelector<HTMLElement>(".word-ar") ?? cur).fontSize,
        ) || 36;
      const padX = fontSize * 0.22;

      // All positions in `.words` coordinates (left = 0 increasing rightwards).
      const rightEdge = cBox.right - wBox.left + padX;
      // The solid wash covers the whole current word plus a little overlap.
      const solidLeft = cBox.left - wBox.left - padX * 0.4;

      // The next word to recite is immediately to the left in RTL.
      const next =
        current < count
          ? wordsEl.querySelector<HTMLElement>(`[data-word="${current + 1}"]`)
          : null;
      let fadeLeft: number;
      if (next) {
        const nBox = next.getBoundingClientRect();
        const sameLine = Math.abs(nBox.top - cBox.top) < cBox.height * 0.5;
        fadeLeft = sameLine
          ? nBox.left - wBox.left - padX * 0.3
          : Math.max(0, solidLeft - fontSize * 1.2);
      } else {
        // Last word of the ayah: just a short, soft tail on the same line.
        fadeLeft = Math.max(0, solidLeft - fontSize * 0.85);
      }

      const x = clamp(fadeLeft, 0, solidLeft - 4);
      const width = Math.max(8, rightEdge - x);
      // Share of the band that stays solid (covering the current word).
      // In `to left`, 0% is the right edge, so measure from `rightEdge` back to `solidLeft`.
      const solidPct = clamp(((rightEdge - solidLeft) / width) * 100, 12, 97);

      const top = cBox.top - wBox.top - 1;
      const height = cBox.height + 2;

      const gradient = `linear-gradient(to left, var(--hl-wash) 0%, var(--hl-wash) var(--solid-pct), color-mix(in srgb, var(--hl-wash) 62%, transparent) calc(var(--solid-pct) * 0.66 + 34%), color-mix(in srgb, var(--hl-wash) 26%, transparent) calc(var(--solid-pct) * 0.28 + 72%), transparent 100%)`;

      // Same line: glide. Wrapped line, jump or first sight: place it directly so
      // the band never shoots diagonally across the page.
      const nearby =
        placedAt.current !== null && Math.abs(top - placedAt.current.y) < cBox.height * 0.55;
      // Use a data attribute (not inline transition styles) so a jump takes
      // effect immediately and the next glide always transitions cleanly.
      if (nearby) band.removeAttribute("data-jump");
      else band.setAttribute("data-jump", "true");

      band.style.setProperty("--solid-pct", `${solidPct.toFixed(1)}%`);
      band.style.transform = `translate3d(${x.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;
      band.style.width = `${width.toFixed(1)}px`;
      band.style.height = `${height.toFixed(1)}px`;
      band.style.backgroundImage = gradient;
      band.style.opacity = "1";
      placedAt.current = { x, y: top };
    };

    let alive = true;
    const onFontsReady = () => {
      if (alive) place();
    };
    place();
    const raf = requestAnimationFrame(place);
    document.fonts?.ready.then(onFontsReady).catch(() => undefined);
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => place()) : null;
    observer?.observe(wordsEl);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [current, count]);

  return <span ref={bandRef} className="hl-band" aria-hidden="true" />;
}
