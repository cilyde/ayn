/**
 * Owns the audio graph and the recognition worker. Knows nothing about React.
 *
 *   microphone ─┐
 *               ├─ capture worklet ── worker (encoder → engine) ── snapshots
 *   recording ──┘
 *   microphone ── denoise worklet ── speakers   (optional monitoring)
 *
 * The audio context is created and resumed inside the click that starts a
 * session. Browsers only allow sound to start from a user action, and a
 * context created after an `await` is silently suspended on some phones.
 */
import type { EngineSnapshot, WordRef } from "@/engine/types";
import {
  callNativeAudio,
  decodePcm16Base64,
  getNativeShellCapabilities,
  isNativeShell,
  setSafariAudioSession,
  supportsWebDeviceAudio,
  type LiveAudioMode,
  type NativeDeviceInfo,
  type NativeShellCapabilities,
  type NativeStartResult,
} from "./native-bridge";
import type { FromWorker, ToWorker } from "./protocol";

export type SessionStatus = "idle" | "listening" | "paused" | "stopped";
export type ModelStatus = "off" | "loading" | "ready" | "failed";

export interface RecitationState {
  status: SessionStatus;
  model: ModelStatus;
  /** 0..1 while the model downloads. */
  progress: number;
  snapshot: EngineSnapshot | null;
  /** Seconds of audio waiting to be analysed. */
  lag: number;
  /** Seconds of audio received since the session started. */
  listened: number;
  /** Seconds of audio the engine has processed. */
  analysed: number;
  /** No sound above the noise floor for several seconds while listening. */
  quietInput: boolean;
  /** The browser is still asking the reader for microphone permission. */
  awaitingMic: boolean;
  source: "microphone" | "device" | "recording";
  recordingLabel: string | null;
  micError: string | null;
  engineError: string | null;
  /** True when a long silence ended the session. */
  endedBySilence: boolean;
  devices: { id: string; label: string }[];
  deviceId: string;
  monitoring: boolean;
  /** True when device/system audio capture is available in this environment. */
  deviceAudioAvailable: boolean;
  /** Non-null when running inside the Flutter InAppWebView shell. */
  nativeShell: NativeShellCapabilities | null;
}

const INITIAL: RecitationState = {
  status: "idle",
  model: "off",
  progress: 0,
  snapshot: null,
  lag: 0,
  listened: 0,
  analysed: 0,
  quietInput: false,
  awaitingMic: false,
  source: "microphone",
  recordingLabel: null,
  micError: null,
  engineError: null,
  endedBySilence: false,
  devices: [],
  deviceId: "",
  monitoring: false,
  deviceAudioAvailable: false,
  nativeShell: null,
};

export const SERVER_STATE = INITIAL;

/** Below about -54 dBFS a microphone is picking up nothing at all. */
const SOUND_FLOOR = 0.002;
/** Seconds of listening without a single sound before we say so. */
const QUIET_AFTER = 4;

function describeMicError(error: unknown): string {
  if (typeof window !== "undefined" && !window.isSecureContext)
    return "Microphone access needs a secure web address (https).";
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Microphone access is blocked. Allow it in your browser's site settings, then start again. If this page is embedded, open it in its own tab.";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return "No microphone was found. Connect one or choose another in Settings.";
  if (name === "NotReadableError")
    return "Another application is using the microphone. Close it and start again.";
  if (name === "NotSupportedError" || name === "AbortError")
    return "This browser could not use your microphone. Try updating Chrome, Edge, Firefox, or Safari.";
  return "The microphone could not be started.";
}

function describeDeviceAudioError(error: unknown): string {
  if (typeof window !== "undefined" && !window.isSecureContext)
    return "Device audio needs a secure web address (https).";
  if (error instanceof Error && error.message === "no-audio-track")
    return 'No sound was shared. Turn on "Share audio" when you pick a tab or screen (works in Chrome and Edge on desktop).';
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "AbortError")
    return "Audio sharing was cancelled. Choose a tab or screen and enable audio sharing to listen.";
  if (name === "NotSupportedError" || name === "TypeError")
    return "This browser cannot listen to device audio. Use Chrome or Edge on desktop, or open Ayn in the app.";
  return error instanceof Error && error.message ? error.message : "Device audio could not be started.";
}

type AudioContextCtor = typeof AudioContext;

function audioContextClass(): AudioContextCtor | undefined {
  if (typeof window === "undefined") return undefined;
  const legacy = (window as unknown as { webkitAudioContext?: AudioContextCtor })
    .webkitAudioContext;
  return window.AudioContext ?? legacy;
}

export class RecitationController {
  private state = INITIAL;
  private readonly listeners = new Set<() => void>();
  private readonly levelListeners = new Set<(level: number) => void>();
  private worker: Worker | null = null;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: AudioNode | null = null;
  private capture: AudioWorkletNode | null = null;
  private monitor: AudioWorkletNode | null = null;
  private element: HTMLAudioElement | null = null;
  private bufferSource: AudioBufferSourceNode | null = null;
  private objectUrl: string | null = null;
  private run = 0;
  private nativeActive = false;
  private capabilitiesWired = false;
  private nativeReadyHandler: (() => void) | null = null;
  private listened = 0;
  private lastSoundAt = 0;
  private lastPublish = 0;

  /** Reads browser/native-shell capabilities after client mount to avoid SSR mismatch. */
  syncCapabilities() {
    if (typeof window === "undefined") return;
    if (!this.capabilitiesWired) {
      this.capabilitiesWired = true;
      this.wireNativeCallbacks();
      this.nativeReadyHandler = () => this.syncCapabilities();
      window.addEventListener("ayn-native-ready", this.nativeReadyHandler);
    }
    const nativeShell = getNativeShellCapabilities();
    const deviceAudioAvailable = nativeShell ? nativeShell.deviceAudio : supportsWebDeviceAudio();
    if (
      nativeShell !== this.state.nativeShell ||
      deviceAudioAvailable !== this.state.deviceAudioAvailable
    ) {
      this.set({ nativeShell, deviceAudioAvailable });
    }
    if (isNativeShell()) void this.refreshDevices();
  }

  private wireNativeCallbacks() {
    if (typeof window === "undefined") return;
    window.__aynNativeAudio = {
      pushPcm16: (base64: string, sampleRate: number) => {
        if (!this.nativeActive || this.state.status !== "listening") return;
        const { samples, rms } = decodePcm16Base64(base64);
        if (samples.length > 0) this.feedAudioSamples(samples, rms, sampleRate || 16000);
      },
      onEnded: (reason?: string) => {
        if (!this.nativeActive) return;
        this.nativeActive = false;
        this.stop();
        if (reason) this.set({ micError: reason });
      },
      onError: (message: string) => {
        if (!this.nativeActive) return;
        this.nativeActive = false;
        this.stop();
        this.set({ micError: message });
      },
      onCapabilities: (caps: NativeShellCapabilities) => {
        window.__AYN_NATIVE_SHELL__ = caps;
        this.set({ nativeShell: caps, deviceAudioAvailable: caps.deviceAudio });
      },
    };
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getState = () => this.state;

  /** Input level 0..1, about 12 times per second, outside React state. */
  onLevel(fn: (level: number) => void) {
    this.levelListeners.add(fn);
    return () => void this.levelListeners.delete(fn);
  }

  private set(patch: Partial<RecitationState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  private send(message: ToWorker, transfer: Transferable[] = []) {
    this.worker?.postMessage(message, transfer);
  }

  // ---- model ----------------------------------------------------------------

  load() {
    if (this.state.model === "loading" || (this.worker && this.state.model !== "failed"))
      return;
    this.worker?.terminate();
    this.worker = null;
    this.startWorker();
  }

  private startWorker() {
    this.set({ model: "loading", progress: 0, engineError: null });
    const worker = new Worker(new URL("./recognizer.worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker = worker;
    const dead = () => {
      if (this.worker !== worker) return;
      if (this.state.model === "ready") {
        this.stop();
        this.set({ engineError: "Listening stopped unexpectedly." });
      } else {
        this.failEngine("Could not start listening in this browser.");
      }
    };
    worker.onmessage = (event: MessageEvent<FromWorker>) => {
      if (this.worker === worker) this.receive(event.data);
    };
    worker.onerror = dead;
    worker.onmessageerror = dead;
    this.send({ type: "load" });
  }

  private failEngine(message: string) {
    this.set({ model: "failed", engineError: message });
  }

  /** Try loading the engine again after a failure. */
  retryEngine() {
    this.worker?.terminate();
    this.worker = null;
    this.set({ engineError: null });
    this.load();
  }

  private receive(message: FromWorker) {
    switch (message.type) {
      case "progress":
        return this.set({ progress: message.loaded / message.total });
      case "ready":
        return this.set({ model: "ready", progress: 1, engineError: null });
      case "snapshot": {
        if (this.state.status === "idle") return;
        this.set({
          snapshot: message.snapshot,
          lag: message.lag,
          analysed: message.snapshot.time,
        });
        if (message.snapshot.phase === "ended" && this.state.status === "listening") {
          this.set({ endedBySilence: true });
          this.stop();
        }
        return;
      }
      case "flushed":
        return;
      case "error":
        if (this.state.model === "loading") {
          this.stop();
          this.failEngine(message.message);
        } else {
          this.stop();
          this.set({ engineError: message.message });
        }
        return;
    }
  }

  // ---- session --------------------------------------------------------------

  /**
   * Must be called straight from a click or tap: the audio context is created
   * here, before the first `await`, so the browser lets it produce sound.
   */
  private openContextNow(): AudioContext {
    this.teardown();
    const Ctor = audioContextClass();
    if (!Ctor) throw new Error("This browser does not support live audio.");
    const context = new Ctor();
    this.context = context;
    void context.resume().catch(() => undefined);
    return context;
  }

  private tryOpenContext(): AudioContext | null {
    try {
      return this.openContextNow();
    } catch (error) {
      this.set({
        status: "stopped",
        micError: error instanceof Error ? error.message : "Audio could not start.",
      });
      return null;
    }
  }

  private startWaitingTimer(run: number, shouldShow: () => boolean) {
    return setTimeout(() => {
      if (run === this.run && shouldShow()) this.set({ awaitingMic: true });
    }, 700);
  }

  async start(mode: LiveAudioMode = "microphone") {
    this.syncCapabilities();
    if (isNativeShell()) {
      await this.startNative(mode);
      return;
    }
    const context = this.tryOpenContext();
    if (!context) return;
    if (mode === "microphone") setSafariAudioSession("play-and-record");
    this.load();
    const run = ++this.run;
    this.resetCounters();
    this.set({
      status: "listening",
      source: mode,
      recordingLabel: null,
      snapshot: null,
      micError: null,
      endedBySilence: false,
    });
    this.send({ type: "start", keepPosition: false });
    // Only mention the permission prompt if the input is slow to open.
    const waiting = this.startWaitingTimer(run, () => !this.stream);
    try {
      if (mode === "device") await this.openDeviceAudio(run, context);
      else await this.openMicrophone(run, context);
    } catch (error) {
      if (run !== this.run) return;
      this.teardown();
      this.set({
        status: "stopped",
        micError:
          mode === "device" ? describeDeviceAudioError(error) : describeMicError(error),
      });
    } finally {
      clearTimeout(waiting);
      if (this.state.awaitingMic) this.set({ awaitingMic: false });
    }
  }

  private async startNative(mode: LiveAudioMode) {
    this.teardown();
    this.load();
    const run = ++this.run;
    this.resetCounters();
    this.nativeActive = true;
    this.set({
      status: "listening",
      source: mode,
      recordingLabel: null,
      snapshot: null,
      micError: null,
      endedBySilence: false,
    });
    this.send({ type: "start", keepPosition: false });
    const waiting = this.startWaitingTimer(run, () => this.nativeActive && this.listened === 0);
    try {
      const result = await callNativeAudio<NativeStartResult>("start", {
        mode,
        deviceId: this.state.deviceId,
      });
      if (run !== this.run) {
        void callNativeAudio("stop").catch(() => undefined);
        return;
      }
      if (!result?.ok) {
        this.nativeActive = false;
        this.set({
          status: "stopped",
          micError:
            result?.error ??
            (mode === "device"
              ? "Device audio could not be started."
              : "The microphone could not be started."),
        });
        return;
      }
      this.lastSoundAt = Date.now();
      await this.refreshDevices();
    } catch (error) {
      if (run !== this.run) return;
      this.nativeActive = false;
      this.set({
        status: "stopped",
        micError:
          error instanceof Error
            ? error.message
            : mode === "device"
              ? "Device audio could not be started."
              : "The microphone could not be started.",
      });
    } finally {
      clearTimeout(waiting);
      if (this.state.awaitingMic) this.set({ awaitingMic: false });
    }
  }

  /** Runs a recording through exactly the same path as the microphone. */
  async startRecording(input: string | File, label: string) {
    setSafariAudioSession("playback");
    const context = this.tryOpenContext();
    if (!context) return;
    this.load();
    const run = ++this.run;
    this.resetCounters();
    this.set({
      status: "listening",
      source: "recording",
      recordingLabel: label,
      snapshot: null,
      micError: null,
      endedBySilence: false,
    });
    this.send({ type: "start", keepPosition: false });
    let playPromise: Promise<void> | null = null;
    try {
      if (typeof input !== "string") {
        // Decode local files into an AudioBuffer instead of routing a blob:
        // URL through HTMLAudioElement + createMediaElementSource, which
        // silently outputs nothing on iOS Safari / WKWebView.
        const bytes = await input.arrayBuffer();
        if (run !== this.run || context !== this.context) return;
        const audioBuffer = await context.decodeAudioData(bytes);
        if (run !== this.run || context !== this.context) return;
        const bufferSource = context.createBufferSource();
        bufferSource.buffer = audioBuffer;
        bufferSource.onended = () => {
          if (run !== this.run || this.bufferSource !== bufferSource) return;
          this.send({ type: "flush" });
          this.stop();
        };
        const node = await this.attachGraph(context, bufferSource, true);
        if (run !== this.run || context !== this.context) {
          bufferSource.disconnect();
          return;
        }
        this.source = node;
        this.bufferSource = bufferSource;
        if (context.state !== "running") await context.resume().catch(() => undefined);
        bufferSource.start(0);
        return;
      }

      const element = new Audio();
      element.crossOrigin = "anonymous";
      element.preload = "auto";
      element.setAttribute("playsinline", "");
      element.src = input;
      this.element = element;
      element.onended = () => {
        if (run !== this.run) return;
        this.send({ type: "flush" });
        this.stop();
      };
      // Create the MediaElement source and initiate play() before awaiting
      // addModule so iOS Safari preserves the user tap gesture.
      const sourceNode = context.createMediaElementSource(element);
      playPromise = element.play().catch((err) => {
        throw err;
      });
      const node = await this.attachGraph(context, sourceNode, true);
      if (run !== this.run) return;
      this.source = node;
      await playPromise;
      if (element.currentTime > 0) element.currentTime = 0;
    } catch (error) {
      void playPromise?.catch(() => undefined);
      if (run !== this.run) return;
      this.teardown();
      this.set({
        status: "stopped",
        micError:
          error instanceof Error && error.message.startsWith("This browser")
            ? error.message
            : "This recording could not be played. Try another one.",
      });
    }
  }

  pause() {
    if (this.state.status !== "listening") return;
    if (this.nativeActive) {
      void callNativeAudio("pause").catch(() => undefined);
    } else {
      this.element?.pause();
      void this.context?.suspend();
    }
    this.set({ status: "paused" });
  }

  resume() {
    if (this.state.status !== "paused") return;
    if (this.nativeActive) {
      void callNativeAudio("resume").catch(() => undefined);
    } else {
      void this.context?.resume();
      void this.element?.play();
    }
    this.set({ status: "listening" });
  }

  stop() {
    this.run++;
    if (this.state.status === "listening" || this.state.status === "paused") {
      if (this.state.source === "microphone" || this.state.source === "device")
        this.send({ type: "flush" });
      this.set({ status: "stopped", quietInput: false, awaitingMic: false });
    }
    this.teardown();
  }

  /** Back to the start screen: stops the session and clears its result. */
  goIdle() {
    this.stop();
    this.set({
      status: "idle",
      snapshot: null,
      micError: null,
      recordingLabel: null,
      endedBySilence: false,
      listened: 0,
      analysed: 0,
    });
  }

  /** Forget the recognised position and identify from scratch. */
  resetPosition() {
    this.send({ type: "reset" });
    this.set({ snapshot: null, analysed: 0 });
  }

  seek(ref: WordRef) {
    this.send({ type: "seek", ref });
  }

  private resetCounters() {
    this.listened = 0;
    this.lastSoundAt = Date.now();
    this.lastPublish = 0;
  }

  // ---- audio graph ----------------------------------------------------------

  private feedAudioSamples(samples: Float32Array, rms: number, sampleRate: number) {
    if (this.state.status !== "listening") return;
    const level = Math.min(1, Math.max(0, (20 * Math.log10(rms + 1e-6) + 58) / 48));
    this.levelListeners.forEach((fn) => fn(level));
    this.listened += samples.length / sampleRate;
    if (rms > SOUND_FLOOR) this.lastSoundAt = Date.now();
    const now = Date.now();
    if (now - this.lastPublish > 300) {
      this.lastPublish = now;
      this.set({
        listened: this.listened,
        quietInput:
          this.listened > QUIET_AFTER && now - this.lastSoundAt > QUIET_AFTER * 1000,
      });
    }
    this.send({ type: "audio", samples, sampleRate }, [samples.buffer]);
  }

  /** Adds the worklet and the capture node to an already running context. */
  private async attachGraph(
    context: AudioContext,
    existingNode?: AudioNode,
    monitorOutput = false,
  ) {
    if (!context.audioWorklet)
      throw new Error("This browser cannot listen to live audio.");
    await context.audioWorklet.addModule("/worklets/audio.js");
    if (context !== this.context) throw new Error("The session changed while starting.");
    if (context.state === "suspended") await context.resume().catch(() => undefined);
    const capture = new AudioWorkletNode(context, "capture", { numberOfOutputs: 1 });
    capture.port.onmessage = (event: MessageEvent<{ samples: Float32Array; rms: number }>) => {
      if (this.capture !== capture || context !== this.context) return;
      const { samples, rms } = event.data;
      this.feedAudioSamples(samples, rms, context.sampleRate);
    };
    // The node is pulled by the graph; it outputs silence.
    capture.connect(context.destination);
    this.capture = capture;
    const node = existingNode ?? context.createMediaStreamSource(this.stream!);
    node.connect(capture);
    if (monitorOutput) node.connect(context.destination);
    return node;
  }

  private async openDeviceAudio(run: number, context: AudioContext) {
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("NotSupportedError");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          systemAudio: "include",
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        } as MediaTrackConstraints,
      });
    } catch (error) {
      if (error instanceof TypeError || (error instanceof DOMException && error.name === "OverconstrainedError")) {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      } else {
        throw error;
      }
    }
    // We only need the audio track; drop video immediately.
    stream.getVideoTracks().forEach((t) => t.stop());
    if (stream.getAudioTracks().length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("no-audio-track");
    }
    if (run !== this.run || context !== this.context) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    stream.getAudioTracks()[0].onended = () => {
      if (this.stream !== stream || run !== this.run) return;
      this.stop();
      this.set({ micError: "Device audio sharing ended." });
    };
    this.source = await this.attachGraph(context);
    if (run !== this.run) return;
    this.lastSoundAt = Date.now();
  }

  private async openMicrophone(run: number, context: AudioContext) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
    const { deviceId } = this.state;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        channelCount: 1,
        // Browser "enhancement" is tuned for phone calls and damages long
        // vowels and melody, so recognition gets the natural signal.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    if (run !== this.run || context !== this.context) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    stream.getAudioTracks()[0].onended = () => {
      if (this.stream !== stream || run !== this.run) return;
      this.stop();
      this.set({ micError: "The microphone was disconnected." });
    };
    this.source = await this.attachGraph(context);
    if (run !== this.run) return;
    this.lastSoundAt = Date.now();
    this.applyMonitoring();
    await this.refreshDevices();
  }

  async refreshDevices() {
    if (isNativeShell()) {
      const devices = await callNativeAudio<NativeDeviceInfo[]>("devices").catch(() => []);
      this.set({ devices: Array.isArray(devices) ? devices : [] });
      return;
    }
    const all = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
    this.set({
      devices: all
        .filter((d) => d.kind === "audioinput" && d.deviceId)
        .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` })),
    });
  }

  async setDevice(deviceId: string) {
    this.set({ deviceId });
    if (this.state.source !== "microphone" || this.state.status !== "listening") return;
    if (isNativeShell()) {
      await this.startNative("microphone");
      return;
    }
    // Swap the input without losing the recognised position.
    const context = this.tryOpenContext();
    if (!context) return;
    const run = ++this.run;
    this.resetCounters();
    this.set({ snapshot: this.state.snapshot, quietInput: false });
    try {
      await this.openMicrophone(run, context);
    } catch (error) {
      if (run !== this.run) return;
      this.teardown();
      this.set({ status: "stopped", micError: describeMicError(error) });
    }
  }

  setMonitoring(monitoring: boolean) {
    this.set({ monitoring });
    this.applyMonitoring();
  }

  private applyMonitoring() {
    const { context, source } = this;
    if (this.monitor) {
      source?.disconnect(this.monitor);
      this.monitor.disconnect();
      this.monitor = null;
    }
    if (!this.state.monitoring || !context || !source || !this.stream) return;
    this.monitor = new AudioWorkletNode(context, "denoise", { outputChannelCount: [2] });
    source.connect(this.monitor);
    this.monitor.connect(context.destination);
  }

  private teardown() {
    this.levelListeners.forEach((fn) => fn(0));
    if (this.nativeActive) {
      this.nativeActive = false;
      void callNativeAudio("stop").catch(() => undefined);
    }
    if (this.bufferSource) {
      this.bufferSource.onended = null;
      try {
        this.bufferSource.stop();
      } catch {
        // Already stopped or never started.
      }
      this.bufferSource.disconnect();
      this.bufferSource = null;
    }
    if (this.element) {
      this.element.onended = null;
      this.element.pause();
      this.element.removeAttribute("src");
      this.element = null;
    }
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
    this.stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    this.stream = null;
    this.source?.disconnect();
    this.capture?.disconnect();
    this.monitor?.disconnect();
    this.source = this.capture = this.monitor = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
    setSafariAudioSession("auto");
  }

  dispose() {
    this.run++;
    this.teardown();
    if (typeof window !== "undefined" && this.nativeReadyHandler) {
      window.removeEventListener("ayn-native-ready", this.nativeReadyHandler);
      this.nativeReadyHandler = null;
    }
    this.worker?.terminate();
    this.worker = null;
    this.state = INITIAL;
  }
}
