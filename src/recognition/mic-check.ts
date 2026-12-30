import {
  callNativeAudio,
  isNativeShell,
  type NativeMicCheckResult,
} from "./native-bridge";

/**
 * A short microphone check for the start screen. It opens the microphone for a
 * few seconds, reports the loudest level, and closes it again. Nothing is
 * recognised or kept.
 */
export interface MicCheckResult {
  ok: boolean;
  /** Loudest level in dBFS, or null when nothing was heard. */
  peakDb: number | null;
  message: string;
}

const workletUrl = "/worklets/audio.js";

export async function checkMicrophone(deviceId?: string): Promise<MicCheckResult> {
  if (typeof window === "undefined")
    return { ok: false, peakDb: null, message: "The microphone can only be checked in a browser." };
  if (isNativeShell()) {
    try {
      return await callNativeAudio<NativeMicCheckResult>("checkMic", { deviceId: deviceId ?? "" });
    } catch {
      return { ok: false, peakDb: null, message: "The microphone could not be checked." };
    }
  }
  if (!window.isSecureContext)
    return { ok: false, peakDb: null, message: "The microphone needs a secure web address (https)." };
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return { ok: false, peakDb: null, message: "This browser cannot record audio." };
  let context: AudioContext | null = null;
  let stream: MediaStream | null = null;
  try {
    // Created inside the click so the browser lets it run.
    context = new Ctor();
    void context.resume().catch(() => undefined);
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    await context.audioWorklet.addModule(workletUrl);
    if (context.state === "suspended") await context.resume().catch(() => undefined);
    const node = new AudioWorkletNode(context, "capture", { numberOfOutputs: 1 });
    const source = context.createMediaStreamSource(stream);
    source.connect(node);
    node.connect(context.destination);
    const peak = await new Promise<number>((resolve) => {
      let loudest = 0;
      const started = Date.now();
      node.port.onmessage = (event: MessageEvent<{ rms: number }>) => {
        loudest = Math.max(loudest, event.data.rms);
        if (Date.now() - started > 3500) resolve(loudest);
      };
      setTimeout(() => resolve(loudest), 4200);
    });
    const peakDb = peak > 0 ? 20 * Math.log10(peak) : null;
    if (peakDb === null || peakDb < -50)
      return {
        ok: false,
        peakDb,
        message:
          "No sound reached the app. Check the selected microphone, its volume, and the system's microphone privacy settings.",
      };
    return {
      ok: true,
      peakDb,
      message: "The microphone is working.",
    };
  } catch (error) {
    const name = error instanceof DOMException ? error.name : "";
    const message =
      name === "NotAllowedError" || name === "SecurityError"
        ? "Microphone access is blocked. Allow it for this page, or open the page in its own tab."
        : "The microphone could not be opened. It may be in use by another application.";
    return { ok: false, peakDb: null, message };
  } finally {
    stream?.getTracks().forEach((t) => t.stop());
    void context?.close().catch(() => undefined);
  }
}
