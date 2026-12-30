"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { WordRef } from "@/engine/types";
import { settingsStore } from "@/lib/settings";
import type { Settings, Theme } from "@/lib/settings";
import type { ReciterSummary, SurahSummary, TranslationSource } from "@/lib/types";
import type { RecitationController, RecitationState } from "@/recognition/controller";
import { checkMicrophone } from "@/recognition/mic-check";
import { CloseIcon } from "./icons";
import { RecordingPanel } from "./recording-panel";
import { Segmented } from "./segmented";

interface Props {
  open: boolean;
  onClose: () => void;
  settings: Settings;
  sources: TranslationSource[];
  controller: RecitationController;
  state: RecitationState;
  reciters: ReciterSummary[];
  surahs: SurahSummary[];
  modelReady: boolean;
  onPlayDemo: () => void;
  onRecording: (input: string | File, label: string, truth: WordRef | null) => void;
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center justify-between gap-4 py-1">
      <span>
        {label}
        {hint && <span className="block text-[var(--ink-soft)]">{hint}</span>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

function Slider({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block py-2">
      <span className="flex justify-between">
        {label}
        <span className="tabular-nums text-[var(--ink-soft)]">{Math.round(value * 100)}%</span>
      </span>
      <input
        type="range"
        className="mt-2 w-full"
        min={0.7}
        max={1.8}
        step={0.05}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-[var(--line)] py-5">
      <h3 className="mb-2 font-bold text-[var(--emerald)]">{title}</h3>
      {children}
    </section>
  );
}

export function SettingsSheet({
  open,
  onClose,
  settings,
  sources,
  controller,
  state,
  reciters,
  surahs,
  modelReady,
  onPlayDemo,
  onRecording,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const [micCheck, setMicCheck] = useState<string | null>(null);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      void controller.refreshDevices();
    }
    if (!open && el.open) el.close();
  }, [open, controller]);

  useEffect(
    () =>
      controller.onLevel((level) => {
        if (meter.current) meter.current.style.transform = `scaleX(${level})`;
      }),
    [controller],
  );

  const source = sources.find((s) => s.id === settings.translationId);
  return (
    <dialog
      ref={dialog}
      className="sheet"
      aria-label="Settings"
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && onClose()}
    >
      <div className="sheet-inner flex min-h-full flex-col px-5">
        <div className="sheet-header sticky top-0 z-10 -mx-5 flex items-center justify-between bg-[var(--raised)] px-5 pb-4">
          <h2 className="display text-3xl">Settings</h2>
          <button className="btn btn-icon" onClick={onClose} aria-label="Close settings">
            <CloseIcon />
          </button>
        </div>

        <Section title="Reciting">
          <Toggle
            label="From memory"
            hint="Words stay covered until you recite them."
            checked={settings.hideUpcoming}
            onChange={(hideUpcoming) => settingsStore.update({ hideUpcoming })}
          />
          <Toggle
            label="Scroll to the current word"
            checked={settings.autoScroll}
            onChange={(autoScroll) => settingsStore.update({ autoScroll })}
          />
        </Section>

        <Section title="Reading">
          <label className="block">
            <span className="mb-1 block">English translation</span>
            <select
              className="field w-full"
              value={settings.translationId}
              onChange={(e) => settingsStore.update({ translationId: Number(e.target.value) })}
            >
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          {source && (
            <p className="mt-1 text-[var(--ink-soft)]">
              {source.author}, provided by {source.provider}
            </p>
          )}
          <div className="mt-2">
            <Toggle
              label="Show transliteration"
              checked={settings.showTransliteration}
              onChange={(showTransliteration) => settingsStore.update({ showTransliteration })}
            />
            <Toggle
              label="Show translation"
              checked={settings.showTranslation}
              onChange={(showTranslation) => settingsStore.update({ showTranslation })}
            />
            <Slider
              label="Arabic size"
              value={settings.arabicScale}
              onChange={(arabicScale) => settingsStore.update({ arabicScale })}
            />
            <Slider
              label="Transliteration size"
              value={settings.latinScale}
              onChange={(latinScale) => settingsStore.update({ latinScale })}
            />
          </div>
        </Section>

        <Section title="Appearance">
          <Segmented<Theme>
            label="Theme"
            value={settings.theme}
            options={[
              { value: "light", label: "Ivory" },
              { value: "night", label: "Night" },
              { value: "auto", label: "Match device" },
            ]}
            onChange={(theme) => settingsStore.update({ theme })}
          />
          <p className="mt-2 text-[var(--ink-soft)]">Night is easier on the eyes in a dim room.</p>
        </Section>

        <Section title="Audio">
          <label className="block">
            <span className="mb-1 block">Microphone</span>
            <select
              className="field w-full"
              value={state.deviceId}
              onChange={(e) => void controller.setDevice(e.target.value)}
            >
              <option value="">System default</option>
              {state.devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          {state.devices.length === 0 && (
            <p className="mt-1 text-[var(--ink-soft)]">
              Other microphones are listed after you allow access.
            </p>
          )}
          <p className="mb-1 mt-4">Input level</p>
          <div className="h-2 overflow-hidden rounded-full bg-[var(--line)]">
            <span
              ref={meter}
              className="block h-full origin-left bg-[var(--emerald)]"
              style={{ transform: "scaleX(0)" }}
            />
          </div>
          {!state.nativeShell && (
            <div className="mt-3">
              <Toggle
                label="Hear yourself"
                hint="Use headphones to avoid an echo. This only changes what you hear."
                checked={state.monitoring}
                onChange={(v) => controller.setMonitoring(v)}
              />
            </div>
          )}
          {state.nativeShell?.platform === "ios" && (
            <p className="mt-3 text-[var(--ink-soft)]">
              On iPhone, use device audio when listening with headphones.
            </p>
          )}
        </Section>

        <Section title="Try it">
          <div className="flex flex-wrap gap-2">
            <button className="btn" onClick={onPlayDemo} disabled={!modelReady}>
              Watch a demo
            </button>
            <button
              className="btn"
              onClick={async () => {
                setMicCheck("Checking mic for 3 seconds…");
                setMicCheck((await checkMicrophone(state.deviceId || undefined)).message);
              }}
            >
              Check microphone
            </button>
          </div>
          {micCheck && (
            <p className="mt-2 text-[var(--ink-soft)]" role="status">
              {micCheck}
            </p>
          )}
          <div className="mt-3">
            <RecordingPanel
              reciters={reciters}
              surahs={surahs}
              onRecording={onRecording}
              disabled={!modelReady}
            />
          </div>
        </Section>

        <footer className="mt-auto border-t border-[var(--line)] pt-5 text-[var(--ink-soft)]">
          <p>
            Arabic text:{" "}
            <a className="link" href="https://tanzil.net" target="_blank" rel="noreferrer">
              Tanzil
            </a>{" "}
            Uthmani, Hafs &apos;an Asim. Transliteration and word meanings:{" "}
            <a className="link" href="https://quran.com" target="_blank" rel="noreferrer">
              Quran.com
            </a>{" "}
            and the{" "}
            <a className="link" href="https://corpus.quran.com" target="_blank" rel="noreferrer">
              Quranic Arabic Corpus
            </a>
            .
          </p>
          <p className="mt-2">Your voice stays on this device and is never uploaded.</p>
          <p className="mt-2">
            <Link className="link" href="/accuracy">
              How Ayn works, and how accurate it is
            </Link>
          </p>
        </footer>
      </div>
    </dialog>
  );
}
