"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { WordRef } from "@/engine/types";
import type { RecitationController, RecitationState } from "@/recognition/controller";
import { DetailsIcon, MicIcon, PauseIcon, PlayIcon, StopIcon } from "./icons";

interface DockProps {
  controller: RecitationController;
  state: RecitationState;
  describe: (ref: WordRef) => string;
  /** What was recited, shown once a session has ended. */
  summary: string | null;
  onStart: () => void;
  onReset: () => void;
  onPick: (ref: WordRef) => void;
}

const MOVES: Partial<Record<string, string>> = {
  repeat: "Repeating",
  backward: "Went back to",
  skip: "Moved ahead to",
};

const PHRASES: Record<string, string> = {
  istiadha: "Heard the isti'adhah",
  takbir: "Heard the takbir",
  amin: "Heard amin",
};

interface Status {
  title: string;
  detail: string;
  /** Offer to search the whole Quran again. */
  lost?: boolean;
}

/** One calm status at a time; see `useSettled` for the anti-flicker part. */
function statusOf(
  state: RecitationState,
  describe: (ref: WordRef) => string,
  summary: string | null,
): Status {
  const { status, snapshot: s } = state;
  const percent = Math.round(state.progress * 100);
  const preparing = percent < 100 ? `${percent}% loaded` : "Almost there";
  if (state.micError)
    return {
      title:
        state.source === "device" ? "Device audio unavailable" : "Microphone unavailable",
      detail: state.micError,
    };
  if (state.model === "failed")
    return {
      title: "Can't listen right now",
      detail: state.engineError ?? "Could not finish setting up.",
    };
  if (status === "idle")
    return state.model === "off" || state.model === "loading"
      ? {
          title: "Setting up",
          detail:
            percent === 0
              ? "Getting ready…"
              : percent < 100
                ? `Getting ready (${percent}%)…`
                : "Almost ready…",
        }
      : { title: "Ready", detail: "Start, then recite from anywhere" };
  if (status === "paused")
    return { title: "Paused", detail: "Your place is kept. Resume when you are ready." };
  if (status === "stopped")
    return {
      title: state.endedBySilence ? "Ended after a long silence" : "Session ended",
      detail:
        summary ??
        (s?.position ? `Last place: ${describe(s.position)}` : "Start again any time"),
    };
  if (state.awaitingMic)
    return state.source === "device"
      ? {
          title: "Waiting for device audio",
          detail: "Choose the audio to listen to when asked.",
        }
      : {
          title: "Waiting for the microphone",
          detail: "Choose Allow when your browser asks.",
        };
  if (state.model === "loading")
    return {
      title: "Listening",
      detail: `Getting ready: ${preparing.toLowerCase()}. Nothing you recite is lost.`,
    };
  // The previous verse has ended and the next word is already known. This is
  // worth saying even through a long pause, so it comes before the warning.
  if (s?.ready)
    return {
      title: `Getting ready for ${describe({ ...s.ready, word: 0 })}`,
      detail: "Start the next verse whenever you are ready.",
    };
  if (state.quietInput)
    return state.source === "device"
      ? {
          title: "No device audio yet",
          detail: "Listening to this device, but no sound is playing yet.",
        }
      : {
          title: "No sound yet",
          detail: "The microphone is open but silent. Check which microphone is selected.",
        };
  if (!s)
    return {
      title: "Listening",
      detail: state.listened > 2.5 ? "Analysing the first sounds" : "Begin whenever you are ready",
    };
  const at = s.position ? describe(s.position) : "";
  switch (s.phase) {
    case "pause":
      return { title: "Holding your place", detail: at || "Still listening" };
    case "identifying":
      return {
        title: "Finding your place",
        detail: s.phrase
          ? (PHRASES[s.phrase] ?? "Heard a phrase outside the Quran")
          : s.candidates.filter((c) => c.score >= 5.5).length > 1
            ? "Several places fit so far"
            : "Keep reciting",
      };
    case "uncertain":
      return { title: "Not sure", detail: at ? `Holding ${at}.` : "Still listening.", lost: true };
    case "aligning": {
      const m = s.movement;
      const recent = m && s.time - m.at < 3 ? MOVES[m.kind] : undefined;
      if (recent) return { title: `${recent} ${describe(m!.to)}`, detail: "Following you" };
      return { title: s.confidence.word > 0.4 ? "Following you" : "Finding the word", detail: at };
    }
    default:
      return { title: "Listening", detail: "Begin whenever you are ready" };
  }
}

const subscribeNothing = () => () => {};
/** Pages shown inside another site need their own tab for microphone access. */
const inFrame = () => window.self !== window.top;

/** Keeps a status on screen briefly so quick changes do not flash. */
function useSettled(status: Status) {
  const { title, detail, lost } = status;
  const [shown, setShown] = useState(status);
  const since = useRef(0);
  useEffect(() => {
    const wait = title === shown.title ? 0 : Math.max(0, 300 - (Date.now() - since.current));
    const timer = setTimeout(() => {
      if (title !== shown.title) since.current = Date.now();
      setShown((old) =>
        old.title === title && old.detail === detail && old.lost === lost
          ? old
          : { title, detail, lost },
      );
    }, wait);
    return () => clearTimeout(timer);
  }, [title, detail, lost, shown.title]);
  return shown;
}

export function Dock({ controller, state, describe, summary, onStart, onReset, onPick }: DockProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const embedded = useSyncExternalStore(subscribeNothing, inFrame, () => false);
  const shown = useSettled(statusOf(state, describe, summary));
  const running = state.status === "listening" || state.status === "paused";

  const main =
    state.status === "listening"
      ? { label: "Pause", icon: <PauseIcon />, run: () => controller.pause() }
      : state.status === "paused"
        ? { label: "Resume", icon: <PlayIcon />, run: () => controller.resume() }
        : { label: "Start listening", icon: <MicIcon size={26} />, run: onStart };
  const mainDisabled =
    state.status !== "listening" && state.status !== "paused" && state.model !== "ready";
  const modelPreparing = state.model === "off" || state.model === "loading";
  const percent = Math.round(state.progress * 100);

  const copy = () => {
    void navigator.clipboard?.writeText(diagnostics(state, describe)).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      },
      () => setCopied(false),
    );
  };

  return (
    <div className="dock" role="group" aria-label="Recitation controls">
      {open && (
        <Details
          state={state}
          running={running}
          describe={describe}
          onPick={onPick}
          onReset={onReset}
          onRetry={() => controller.retryEngine()}
          copied={copied}
          onCopy={copy}
        />
      )}
      {(running && (state.source === "microphone" || state.source === "device")) && (
        <div className="dock-meter" aria-hidden="true">
          <span />
        </div>
      )}
      {!running && modelPreparing && (
        <div
          className="dock-progress"
          role="progressbar"
          aria-label="Getting ready"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          data-indeterminate={percent === 0 ? "true" : undefined}
        >
          <span style={{ transform: `scaleX(${state.progress})` }} />
        </div>
      )}
      <div className="dock-row">
        <button
          className="dock-main"
          onClick={main.run}
          disabled={mainDisabled}
          aria-label={main.label}
          title={main.label}
        >
          {main.icon}
        </button>
        <div className="min-w-0 flex-1">
          <p className="dock-title" aria-live="polite">
            {shown.title}
          </p>
          <p className="dock-status dock-detail leading-snug">
            {shown.detail}
            {shown.lost && running && (
              <>
                {" "}
                <button className="dock-link" onClick={onReset}>
                  Find my place again
                </button>
              </>
            )}
          </p>
        </div>
        <div className="flex flex-none items-center">
          {state.micError && embedded && (
            <a className="dock-btn" href={window.location.href} target="_blank" rel="noreferrer">
              Open in a tab
            </a>
          )}
          {state.model === "failed" && (
            <button className="dock-btn" onClick={() => controller.retryEngine()}>
              Try again
            </button>
          )}
          {running && (
            <button className="dock-btn" onClick={() => controller.stop()} aria-label="Stop" title="Stop">
              <StopIcon />
            </button>
          )}
          <button
            className="dock-btn"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label="Details"
            title="Details"
          >
            <DetailsIcon />
          </button>
        </div>
      </div>
    </div>
  );
}

function Meter({ label, value }: { label: string; value: number }) {
  const percent = Math.round(value * 100);
  return (
    <div>
      <p className="mb-1 flex justify-between">
        <span>{label}</span>
        <span className="tabular-nums">{percent}%</span>
      </p>
      <div
        className="meter"
        role="meter"
        aria-label={`${label} match`}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span style={{ transform: `scaleX(${value})` }} />
      </div>
    </div>
  );
}

/** A short report to paste into a message when something does not work. */
function diagnostics(state: RecitationState, describe: (ref: WordRef) => string): string {
  const s = state.snapshot;
  return [
    "Ayn diagnostics",
    `status: ${state.status} | source: ${state.source}`,
    `engine: ${state.model} (${Math.round(state.progress * 100)}%)${state.engineError ? ` | ${state.engineError}` : ""}`,
    `microphone: ${state.micError ?? (state.quietInput ? "no sound arriving" : state.listened ? "sound arriving" : "not open")}`,
    `audio: ${state.analysed.toFixed(1)} s analysed of ${state.listened.toFixed(1)} s received`,
    `sounds heard: ${s ? `${s.sounds} total, ${s.soundsRecent} in the last 4 s` : "none yet"}`,
    `passage: ${s ? s.passage : "-"} | phase: ${s ? s.phase : "-"}`,
    `position: ${s?.position ? describe(s.position) : state.micError ? "-" : "none"}`,
    `confidence: passage ${s ? s.confidence.passage.toFixed(2) : "-"}, word ${s ? s.confidence.word.toFixed(2) : "-"}`,
    `secure: ${typeof window !== "undefined" ? window.isSecureContext : "?"} | embedded: ${typeof window !== "undefined" ? window.self !== window.top : "?"}`,
  ].join("\n");
}

function Details({
  state,
  running,
  describe,
  onPick,
  onReset,
  onRetry,
  copied,
  onCopy,
}: {
  state: RecitationState;
  running: boolean;
  describe: (ref: WordRef) => string;
  onPick: (ref: WordRef) => void;
  onReset: () => void;
  onRetry: () => void;
  copied: boolean;
  onCopy: () => void;
}) {
  const snapshot = state.snapshot;
  const c = snapshot?.confidence ?? { passage: 0, ayah: 0, word: 0 };
  const engine =
    state.model === "ready"
      ? "ready"
      : state.model === "loading"
        ? `getting ready, ${Math.round(state.progress * 100)}%`
        : state.model === "failed"
          ? "failed"
          : "not started";
  const input =
    state.source === "recording"
      ? "playing the recording"
      : state.status === "listening"
        ? state.quietInput
          ? "no sound arriving"
          : "sound arriving"
        : "not open";
  const candidates = (snapshot?.candidates ?? []).filter((m) => m.probability >= 0.01);
  return (
    <div className="dock-panel">
      <p className="mb-2 font-bold">How sure it is</p>
      <div className="grid grid-cols-3 gap-4">
        <Meter label="Passage" value={c.passage} />
        <Meter label="Ayah" value={c.ayah} />
        <Meter label="Word" value={c.word} />
      </div>
      {candidates.length > 1 && (
        <>
          <p className="dock-detail mt-3">Places that fit:</p>
          <ul className="flex flex-wrap gap-x-1" aria-label="Places that fit">
            {candidates.slice(0, 4).map((m) => (
              <li key={`${m.surah}:${m.ayah}`}>
                <button className="dock-btn" onClick={() => onPick(m)}>
                  {describe({ ...m, word: 0 })}
                  <span className="dock-detail tabular-nums">{Math.round(m.probability * 100)}%</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <dl className="dock-detail mt-3 grid grid-cols-[auto_1fr] gap-x-4">
        <dt>{state.source === "device" ? "Device audio" : "Microphone"}</dt>
        <dd>{input}</dd>
        <dt>Setup</dt>
        <dd>{engine}</dd>
        <dt>Audio</dt>
        <dd className="tabular-nums">
          {state.analysed.toFixed(1)} s checked of {state.listened.toFixed(1)} s heard
        </dd>
        <dt>Sounds heard</dt>
        <dd className="tabular-nums">
          {snapshot ? `${snapshot.sounds} in total, ${snapshot.soundsRecent} in the last 4 s` : "none yet"}
        </dd>
        {snapshot && (
          <>
            <dt>Pauses</dt>
            <dd>waiting up to {snapshot.pauseTolerance.toFixed(1)} s during pauses</dd>
          </>
        )}
      </dl>
      {state.engineError && <p className="dock-detail mt-2">{state.engineError}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {running && (
          <button className="dock-btn dock-btn-outline" onClick={onReset}>
            Find my place again
          </button>
        )}
        {state.model === "failed" && (
          <button className="dock-btn dock-btn-outline" onClick={onRetry}>
            Try again
          </button>
        )}
        <button className="dock-btn dock-btn-outline" onClick={onCopy}>
          {copied ? "Copied" : "Copy details"}
        </button>
      </div>
    </div>
  );
}
