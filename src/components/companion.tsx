"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { CSSProperties } from "react";
import type { WordRef } from "@/engine/types";
import { lastPlaceStore, resolveTheme, settingsStore } from "@/lib/settings";
import { loadSurah, peekSurah } from "@/lib/surah-cache";
import type {
  ReciterSummary,
  SurahContent,
  SurahSummary,
  TranslationSource,
} from "@/lib/types";
import { RecitationController, SERVER_STATE } from "@/recognition/controller";
import type { LiveAudioMode } from "@/recognition/native-bridge";
import { AynMark, Emblem, Wordmark } from "./brand";
import { Dock } from "./dock";
import { GoTo } from "./go-to";
import {
  ArrowIcon,
  AudioFileIcon,
  BookClosedIcon,
  BookOpenIcon,
  DeviceAudioIcon,
  MicIcon,
  NextIcon,
  PrevIcon,
  SearchIcon,
  SettingsIcon,
} from "./icons";
import { IdentifyView } from "./identify-view";
import { Reader } from "./reader";
import { SettingsSheet } from "./settings-sheet";

interface Props {
  surahs: SurahSummary[];
  sources: TranslationSource[];
  reciters: ReciterSummary[];
  initial: { surah: number; ayah: number } | null;
}

interface Place {
  /** Surah on screen. */
  surah: number | null;
  active: WordRef | null;
  /**
   * First word of the next verse, once the previous one has ended. The view
   * moves here and waits; it becomes the active word as soon as it is recited.
   */
  ready: WordRef | null;
  /** True while the position is remembered but not currently confirmed. */
  held: boolean;
  /** Chosen by hand: the next session starts looking from here. */
  chosen: boolean;
  reached: Record<number, number>;
}

type PlaceAction =
  | { type: "heard"; ref: WordRef; held: boolean }
  | { type: "ready"; ref: WordRef }
  | { type: "settle" }
  | { type: "lost" }
  | { type: "choose"; ref: WordRef }
  | { type: "clear" }
  | { type: "home" };

function placeReducer(state: Place, action: PlaceAction): Place {
  switch (action.type) {
    case "heard": {
      const { ref, held } = action;
      const a = state.active;
      const same =
        a && a.surah === ref.surah && a.ayah === ref.ayah && a.word === ref.word;
      const wasReady = state.ready !== null;
      if (same && state.held === held && !state.chosen && !wasReady) return state;
      const reached = state.surah === ref.surah ? state.reached : {};
      return {
        surah: ref.surah,
        active: same ? a : ref,
        ready: null,
        held,
        chosen: false,
        reached:
          (reached[ref.ayah] ?? 0) >= ref.word ? reached : { ...reached, [ref.ayah]: ref.word },
      };
    }
    case "ready": {
      const { ref } = action;
      if (!state.active) return state;
      if (state.chosen) return { ...state, chosen: false };
      const same =
        state.ready &&
        state.ready.surah === ref.surah &&
        state.ready.ayah === ref.ayah &&
        state.ready.word === ref.word;
      if (same && state.surah === ref.surah && !state.held) return state;
      // The view moves into the next verse and waits there.
      const reached = state.surah === ref.surah ? state.reached : {};
      return { ...state, surah: ref.surah, reached, ready: ref, held: false };
    }
    case "settle": {
      // A session ended: the word we were getting ready for is where to resume.
      const at = state.ready;
      if (!at) return state.active && !state.held ? { ...state, held: true } : state;
      const reached = state.surah === at.surah ? state.reached : {};
      return {
        surah: at.surah,
        active: at,
        ready: null,
        held: true,
        chosen: false,
        reached:
          (reached[at.ayah] ?? 0) >= at.word ? reached : { ...reached, [at.ayah]: at.word },
      };
    }
    case "lost":
      return state.active && !state.held && !state.chosen
        ? { ...state, held: true, ready: null }
        : state;
    case "choose":
      return {
        surah: action.ref.surah,
        active: action.ref,
        ready: null,
        held: false,
        chosen: true,
        reached: state.surah === action.ref.surah ? state.reached : {},
      };
    case "home":
      return { surah: null, active: null, ready: null, held: false, chosen: false, reached: {} };
    case "clear":
      return { ...state, active: null, ready: null, held: false, chosen: false, reached: {} };
  }
}

interface Summary {
  ayahs: number;
  seconds: number;
  last: WordRef | null;
}

/** Short, unmistakable ayahs for the demo. It is not told which one plays. */
const DEMOS: [number, number][] = [
  [59, 21],
  [18, 10],
  [39, 53],
  [2, 186],
  [3, 8],
];

const pad = (n: number) => String(n).padStart(3, "0");
const duration = (seconds: number) =>
  seconds < 90 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.round(seconds / 60)} min`;

const subscribeNothing = () => () => {};
const inFrame = () => window.self !== window.top;

export function Companion({ surahs, sources, reciters, initial }: Props) {
  const [controller] = useState(() => new RecitationController());
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    () => SERVER_STATE,
  );
  const settings = useSyncExternalStore(
    settingsStore.subscribe,
    settingsStore.get,
    settingsStore.getServer,
  );
  const last = useSyncExternalStore(
    lastPlaceStore.subscribe,
    lastPlaceStore.get,
    lastPlaceStore.getServer,
  );
  const [place, dispatch] = useReducer(placeReducer, {
    surah: initial?.surah ?? null,
    active: initial ? { ...initial, word: 1 } : null,
    ready: null,
    held: false,
    chosen: initial !== null,
    reached: {},
  });
  const [content, setContent] = useState<SurahContent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [goTo, setGoTo] = useState(false);
  const [truth, setTruth] = useState<WordRef | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const embedded = useSyncExternalStore(subscribeNothing, inFrame, () => false);
  const root = useRef<HTMLDivElement>(null);
  const scrollTo = useRef<number | null>(initial?.ayah ?? null);
  const session = useRef({ ayahs: new Set<number>(), last: null as WordRef | null });
  const { translationId } = settings;

  // Fetch the recognition model immediately on mount so setup completes before listening.
  useEffect(() => {
    controller.syncCapabilities();
    controller.load();
    return () => {
      controller.dispose();
    };
  }, [controller]);

  // The voice level drives the listening rings and meters without re-rendering.
  useEffect(
    () =>
      controller.onLevel((level) =>
        root.current?.style.setProperty("--level", level.toFixed(3)),
      ),
    [controller],
  );

  useEffect(() => {
    const apply = () => {
      const theme = resolveTheme(settings.theme);
      document.documentElement.dataset.theme = theme;
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute("content", theme === "night" ? "#0a1813" : "#f8f4e8");
    };
    apply();
    if (settings.theme !== "auto") return;
    const device = window.matchMedia("(prefers-color-scheme: dark)");
    device.addEventListener("change", apply);
    return () => device.removeEventListener("change", apply);
  }, [settings.theme]);

  // Recognition results move the reading position; they never touch the text.
  useEffect(() => {
    let seen = controller.getState().snapshot;
    let before = controller.getState().status;
    return controller.subscribe(() => {
      const { snapshot, status, listened } = controller.getState();
      if (status !== before) {
        const wasRunning = before === "listening" || before === "paused";
        if (status === "stopped" && wasRunning) {
          const { ayahs, last: end } = session.current;
          setSummary(ayahs.size ? { ayahs: ayahs.size, seconds: listened, last: end } : null);
          // Keep the place to resume from: the word we were waiting for, if any.
          dispatch({ type: "settle" });
        }
        if (status === "listening" && !wasRunning) {
          session.current = { ayahs: new Set(), last: null };
          setSummary(null);
        }
        before = status;
      }
      if (!snapshot || snapshot === seen) return;
      seen = snapshot;
      if (status === "stopped") return;
      const at = snapshot.position;
      if (at) {
        if (at.ayah > 0) session.current.ayahs.add(at.surah * 1000 + at.ayah);
        session.current.last = at;
        // A finished verse announces the next word before it is recited.
        if (snapshot.ready) dispatch({ type: "ready", ref: snapshot.ready });
        else dispatch({ type: "heard", ref: at, held: snapshot.phase === "uncertain" });
      } else dispatch({ type: "lost" });
    });
  }, [controller]);

  const scrollToAyah = useCallback((ayah: number) => {
    requestAnimationFrame(() => {
      // Ayah 1 opens with the surah title in view.
      if (ayah === 1) window.scrollTo(0, 0);
      else document.getElementById(`ayah-${ayah}`)?.scrollIntoView({ block: "start" });
    });
  }, []);

  useEffect(() => {
    if (!place.surah) return;
    let alive = true;
    loadSurah(place.surah, translationId)
      .then((next) => {
        if (!alive) return;
        setContent(next);
        setLoadError(null);
        if (scrollTo.current !== null) scrollToAyah(scrollTo.current);
        scrollTo.current = null;
      })
      .catch((e: Error) => alive && setLoadError(e.message));
    return () => {
      alive = false;
    };
  }, [place.surah, translationId, scrollToAyah]);

  // Reciters often continue into the next surah.
  const nearEnd =
    content && place.active && place.active.ayah > content.surah.ayahCount - 3
      ? content.surah.id + 1
      : 0;
  useEffect(() => {
    if (nearEnd && nearEnd <= 114) void loadSurah(nearEnd, translationId).catch(() => undefined);
  }, [nearEnd, translationId]);

  // Remember the place between visits.
  const active = place.active;
  useEffect(() => {
    if (!active) return;
    lastPlaceStore.save(
      active.ayah > 0 ? active : { surah: active.surah, ayah: 1, word: 1 },
    );
  }, [active]);

  const names = useMemo(() => new Map(surahs.map((s) => [s.id, s.nameSimple])), [surahs]);
  const describe = useCallback(
    (ref: WordRef) => {
      const name = names.get(ref.surah) ?? "";
      if (ref.ayah === 0) return `${name}, basmala`;
      return `${name} ${ref.ayah}${ref.word ? `, word ${ref.word}` : ""}`;
    },
    [names],
  );

  const choose = useCallback(
    (ref: WordRef) => {
      dispatch({ type: "choose", ref });
      controller.seek(ref);
    },
    [controller],
  );

  const open = useCallback(
    (ref: WordRef) => {
      choose(ref);
      if (peekSurah(ref.surah, translationId) && ref.surah === place.surah) scrollToAyah(ref.ayah);
      else scrollTo.current = ref.ayah;
    },
    [choose, place.surah, scrollToAyah, translationId],
  );

  const start = useCallback(
    (audioMode: LiveAudioMode = "microphone") => {
      if (controller.getState().model !== "ready") return;
      const from = place.chosen ? place.active : null;
      setTruth(null);
      if (!from) dispatch({ type: "clear" });
      void controller.start(audioMode);
      if (from) controller.seek(from);
    },
    [controller, place.active, place.chosen],
  );

  const reset = useCallback(() => {
    dispatch({ type: "clear" });
    controller.resetPosition();
  }, [controller]);

  const goHome = useCallback(() => {
    controller.goIdle();
    setTruth(null);
    setSummary(null);
    dispatch({ type: "home" });
    window.scrollTo(0, 0);
  }, [controller]);

  const playRecording = useCallback(
    (input: string | File, label: string, answer: WordRef | null) => {
      if (controller.getState().model !== "ready") return;
      setTruth(answer);
      dispatch({ type: "clear" });
      void controller.startRecording(input, label);
    },
    [controller],
  );

  const playDemo = () => {
    const reciter = reciters.find((r) => r.id === "alafasy") ?? reciters[0];
    if (!reciter) return;
    const [surah, ayah] = DEMOS[Math.floor(Math.random() * DEMOS.length)];
    playRecording(`${reciter.audioBase}${pad(surah)}${pad(ayah)}.mp3`, reciter.name, {
      surah,
      ayah,
      word: 1,
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.key === "/" && !target.closest("input, select, textarea, dialog")) {
        e.preventDefault();
        setGoTo(true);
        return;
      }
      if (e.code !== "Space" || target.closest("button, a, input, select, summary, dialog")) return;
      e.preventDefault();
      const { status, model } = controller.getState();
      if (status === "listening") controller.pause();
      else if (status === "paused") controller.resume();
      else if (model === "ready") start("microphone");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [controller, start]);

  const running = state.status === "listening" || state.status === "paused";
  const modelReady = state.model === "ready";
  const modelPreparing = state.model === "off" || state.model === "loading";
  const mode =
    running && !place.active
      ? "identify"
      : place.surah && content && content.surah.id === place.surah
        ? "read"
        : "start";
  const shownSurah = surahs.find((s) => s.id === place.surah);
  // The verse we are at: the one just finished, or the next one we wait at.
  const here0 = place.ready && place.ready.surah === place.surah ? place.ready : active;
  const ayahNow = here0 && here0.surah === place.surah ? Math.max(1, here0.ayah) : 1;
  const percent = Math.round(state.progress * 100);

  const step = (delta: number) => {
    if (!shownSurah) return;
    const next = ayahNow + delta;
    if (next < 1) {
      if (shownSurah.id > 1)
        open({ surah: shownSurah.id - 1, ayah: surahs[shownSurah.id - 2].ayahCount, word: 1 });
    } else if (next > shownSurah.ayahCount) {
      if (shownSurah.id < 114) open({ surah: shownSurah.id + 1, ayah: 1, word: 1 });
    } else open({ surah: shownSurah.id, ayah: next, word: 1 });
  };

  const finding: [string, string] =
    state.status === "paused"
      ? ["Paused", "Tap play to continue."]
      : state.awaitingMic
        ? state.source === "device"
          ? ["Allow audio", "Choose the audio when asked."]
          : ["Allow mic", "Tap Allow, then recite."]
        : state.model === "failed"
          ? ["Can't listen", state.engineError ?? "Could not finish setting up."]
          : state.model === "loading"
            ? ["Listening", `Getting ready, ${percent}%.`]
            : state.quietInput
              ? state.source === "device"
                ? ["No audio yet", "Make sure audio is playing."]
                : ["Can't hear you", "Speak louder or check your mic."]
              : !state.snapshot || state.snapshot.phase === "listening"
                ? [
                    "Listening",
                    state.source === "recording"
                      ? "Listening to recording."
                      : state.source === "device"
                        ? "Listening to device audio."
                        : "Recite whenever ready.",
                  ]
                : ["Finding it…", "Keep reciting."];

  const heard = state.snapshot?.position ?? null;
  const summaryText = summary
    ? `${summary.ayahs} ${summary.ayahs === 1 ? "ayah" : "ayahs"} in ${duration(summary.seconds)}.${
        summary.last ? ` Last place: ${describe({ ...summary.last, word: 0 })}.` : ""
      }`
    : null;

  return (
    <div
      ref={root}
      data-translit={settings.showTransliteration ? "on" : "off"}
      data-translation={settings.showTranslation ? "on" : "off"}
      style={
        {
          "--ar-scale": settings.arabicScale,
          "--tl-scale": settings.latinScale,
        } as CSSProperties
      }
    >
      <header className="topbar" data-crowded={shownSurah ? "true" : undefined}>
        <div className="topbar-inner">
          <button className="brand" onClick={goHome} aria-label="Ayn (أَيْنَ), back to the start">
            <AynMark size={30} />
            <span className="brand-name">
              <Wordmark />
            </span>
          </button>
          <button
            className="place-chip"
            onClick={() => setGoTo(true)}
            aria-haspopup="dialog"
            aria-label={
              shownSurah
                ? `Go to: now at ${shownSurah.nameSimple}, ayah ${ayahNow}`
                : "Go to a surah or ayah"
            }
          >
            <SearchIcon size={18} />
            <span className="place-chip-name">
              {shownSurah ? shownSurah.nameSimple : "Surahs"}
            </span>
            {shownSurah && <span className="place-chip-ayah">{ayahNow}</span>}
          </button>
          {shownSurah && (
            <>
              <button
                className="btn btn-icon max-[480px]:hidden"
                onClick={() => step(-1)}
                aria-label="Previous ayah"
                title="Previous ayah"
              >
                <PrevIcon />
              </button>
              <button
                className="btn btn-icon max-[480px]:hidden"
                onClick={() => step(1)}
                aria-label="Next ayah"
                title="Next ayah"
              >
                <NextIcon />
              </button>
            </>
          )}
          {mode === "read" && (
            <button
              className="btn btn-icon"
              aria-pressed={settings.hideUpcoming}
              onClick={() => settingsStore.update({ hideUpcoming: !settings.hideUpcoming })}
              aria-label="From memory: cover words until recited"
              title="From memory: cover words until recited"
            >
              {settings.hideUpcoming ? <BookClosedIcon /> : <BookOpenIcon />}
            </button>
          )}
          <button
            className="btn btn-icon"
            onClick={() => setSheet(true)}
            aria-label="Settings"
            title="Settings"
          >
            <SettingsIcon />
          </button>
        </div>
      </header>

      {state.source === "recording" && state.status !== "idle" && (
        <p className="banner" role="status">
          {running
            ? `Playing a recitation by ${state.recordingLabel}.${truth ? " Ayn is not told which ayah it is." : ""}`
            : truth
              ? `That was ${describe({ ...truth, word: 0 })}. ${
                  heard
                    ? `Ayn found ${describe({ ...heard, word: 0 })}.`
                    : "It could not be narrowed down to one place."
                }`
              : `Finished ${state.recordingLabel}.`}
        </p>
      )}

      <main>
        {mode === "read" && content && (
          <Reader
            content={content}
            active={active}
            ready={place.ready}
            held={place.held}
            live={running}
            reached={place.reached}
            autoScroll={settings.autoScroll}
            conceal={settings.hideUpcoming}
            onSelect={choose}
            onShowText={() => settingsStore.update({ hideUpcoming: false })}
          />
        )}

        {mode === "identify" && (
          <section className="px-5 pb-48 pt-[6vh] text-center">
            <div
              className="voice"
              data-quiet={state.quietInput || state.awaitingMic ? "true" : undefined}
            >
              <Emblem />
            </div>
            <h1 className="display mt-6 text-4xl sm:text-5xl">{finding[0]}</h1>
            <p
              className="mx-auto mt-3 max-w-md text-pretty text-xl text-[var(--ink-soft)]"
              role="status"
            >
              {finding[1]}
            </p>
            <div className="text-start">
              <IdentifyView
                candidates={state.snapshot?.candidates ?? []}
                translationId={translationId}
                describe={describe}
                onPick={choose}
              />
            </div>
          </section>
        )}

        {mode === "start" && place.surah && (
          <p className="px-5 pt-[14vh] text-center text-xl text-[var(--ink-soft)]" role="status">
            {loadError ?? "Opening the surah"}
          </p>
        )}

        {mode === "start" && !place.surah && (
          <div className="hero hero-simple">
            <div className="lattice" aria-hidden="true" />
            <section className="mx-auto flex w-full max-w-lg flex-col items-center px-6 py-10 text-center">
              <Emblem />

              <h1 className="display mt-6 text-[2.4rem] sm:text-5xl">
                Recite to begin
              </h1>

              <div className="mt-9 flex flex-col items-center gap-4">
                <button
                  className="start-mic"
                  onClick={() => start("microphone")}
                  disabled={!modelReady}
                  aria-label="Start listening"
                >
                  <MicIcon size={52} />
                </button>
                <span className="text-lg font-bold text-[var(--emerald-deep)]">
                  {modelPreparing
                    ? `${percent}%`
                    : state.model === "failed"
                      ? "Unavailable"
                      : "Listen"}
                </span>
              </div>

              {modelPreparing && (
                <div className="mt-3 w-44" role="status" aria-live="polite">
                  <div
                    className="setup-bar"
                    role="progressbar"
                    aria-label="Getting ready"
                    aria-valuenow={percent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    data-indeterminate={percent === 0 ? "true" : undefined}
                  >
                    <span style={{ transform: `scaleX(${state.progress})` }} />
                  </div>
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                {state.deviceAudioAvailable && (
                  <button
                    className="btn"
                    onClick={() => start("device")}
                    disabled={!modelReady}
                  >
                    <DeviceAudioIcon size={20} />
                    Device audio
                  </button>
                )}
                <label
                  className={`btn focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--emerald)] ${
                    !modelReady ? "cursor-not-allowed opacity-45" : "cursor-pointer"
                  }`}
                >
                  <AudioFileIcon size={20} />
                  Audio file
                  <input
                    type="file"
                    accept="audio/*,audio/mpeg,audio/mp3,audio/mp4,audio/x-m4a,.mp3,.m4a,.wav,.aac,.ogg,.oga,.opus,.flac,.webm,.mp4,.caf,.aiff"
                    className="sr-only"
                    disabled={!modelReady}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) playRecording(file, file.name, null);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>

              {state.micError && (
                <div className="notice mx-auto mt-6 w-full max-w-sm" role="alert">
                  <h2 className="text-lg font-bold">
                    {state.source === "device" ? "No device audio" : "Mic blocked"}
                  </h2>
                  <p className="mt-1 text-[var(--ink-soft)]">{state.micError}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      className="btn btn-solid"
                      onClick={() => start(state.source === "device" ? "device" : "microphone")}
                    >
                      Try again
                    </button>
                    {embedded && (
                      <a
                        className="btn"
                        href={window.location.href}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open full page
                      </a>
                    )}
                    <button className="btn" onClick={playDemo} disabled={!modelReady}>
                      Demo
                    </button>
                  </div>
                </div>
              )}

              {embedded && !state.micError && (
                <p className="mt-5 text-[var(--ink-soft)]">
                  <a className="link" href={window.location.href} target="_blank" rel="noreferrer">
                    Open in a new tab
                  </a>{" "}
                  if the mic doesn&apos;t start.
                </p>
              )}

              {state.model === "failed" && (
                <p className="mt-4 text-[var(--danger)]" role="alert">
                  {state.engineError ?? "Could not finish setting up."}{" "}
                  <button className="link" onClick={() => controller.retryEngine()}>
                    Try again
                  </button>
                </p>
              )}

              {last && (
                <button className="btn mt-8" onClick={() => open(last)}>
                  Continue · {describe({ ...last, word: 0 })}
                  <ArrowIcon />
                </button>
              )}
            </section>
          </div>
        )}
      </main>

      {/* The start screen has its own start button; the dock takes over from there. */}
      {(mode !== "start" || running) && (
        <Dock
          controller={controller}
          state={state}
          describe={describe}
          summary={summaryText}
          onStart={() => start(state.source === "device" ? "device" : "microphone")}
          onReset={reset}
          onPick={(ref) => open({ ...ref, word: Math.max(1, ref.word) })}
        />
      )}
      <GoTo
        open={goTo}
        onClose={() => setGoTo(false)}
        surahs={surahs}
        here={shownSurah ? { surah: shownSurah, ayah: ayahNow } : null}
        onGo={(surah, ayah) => open({ surah, ayah, word: 1 })}
        onStep={step}
      />
      <SettingsSheet
        open={sheet}
        onClose={() => setSheet(false)}
        settings={settings}
        sources={sources}
        controller={controller}
        state={state}
        reciters={reciters}
        surahs={surahs}
        modelReady={modelReady}
        onPlayDemo={() => {
          setSheet(false);
          playDemo();
        }}
        onRecording={(input, label, answer) => {
          setSheet(false);
          playRecording(input, label, answer);
        }}
      />
    </div>
  );
}
