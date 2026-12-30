/**
 * Bridge between the web app and the Flutter InAppWebView native audio shell,
 * plus browser audio-session helpers for desktop system capture and iOS Safari.
 */

export type LiveAudioMode = "microphone" | "device";

export interface NativeShellCapabilities {
  platform: "ios" | "android" | "macos" | "windows" | "linux" | "unknown";
  microphone: boolean;
  deviceAudio: boolean;
  replayKit?: boolean;
  deviceAudioMode?: "loopback" | "playback-capture" | "mix-speaker" | "replaykit";
}

export interface NativeDeviceInfo {
  id: string;
  label: string;
}

export interface NativeStartResult {
  ok: boolean;
  error?: string;
  sampleRate?: number;
}

export interface NativeMicCheckResult {
  ok: boolean;
  peakDb: number | null;
  message: string;
}

export interface NativeAudioHandlers {
  pushPcm16?: (base64: string, sampleRate: number) => void;
  onEnded?: (reason?: string) => void;
  onError?: (message: string) => void;
  onCapabilities?: (caps: NativeShellCapabilities) => void;
}

declare global {
  interface Window {
    __AYN_NATIVE_SHELL__?: NativeShellCapabilities;
    __aynNativeAudio?: NativeAudioHandlers;
    flutter_inappwebview?: {
      callHandler: (name: string, ...args: unknown[]) => Promise<unknown>;
    };
  }
}

export function getNativeShellCapabilities(): NativeShellCapabilities | null {
  if (typeof window === "undefined") return null;
  return window.__AYN_NATIVE_SHELL__ ?? null;
}

export function isNativeShell(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.__AYN_NATIVE_SHELL__ && window.flutter_inappwebview?.callHandler);
}

/**
 * Desktop Chrome/Edge support tab and system audio via getDisplayMedia;
 * mobile browsers (iOS/Android) expose the symbol or block it without audio.
 */
export function supportsWebDeviceAudio(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!navigator.mediaDevices?.getDisplayMedia) return false;
  const ua = navigator.userAgent || "";
  const isMobile = /Android|iPhone|iPad|iPod/i.test(ua);
  // iPadOS desktop-class Safari also reports Macintosh + maxTouchPoints > 1 and
  // does not support audio in getDisplayMedia.
  const isIPad = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
  return !isMobile && !isIPad;
}

export function setSafariAudioSession(type: "auto" | "playback" | "play-and-record"): void {
  if (typeof navigator === "undefined") return;
  const nav = navigator as Navigator & { audioSession?: { type: string } };
  try {
    if (nav.audioSession && "type" in nav.audioSession) {
      nav.audioSession.type = type;
    }
  } catch {
    // Ignore browsers that expose a read-only or partial audioSession.
  }
}

export async function callNativeAudio<T = unknown>(
  action: string,
  payload?: Record<string, unknown>,
): Promise<T> {
  const bridge = typeof window !== "undefined" ? window.flutter_inappwebview : undefined;
  if (!bridge?.callHandler) throw new Error("Native audio bridge is unavailable.");
  return (await bridge.callHandler("aynAudio", action, payload ?? {})) as T;
}

/** Decodes a Base64-encoded little-endian Int16 mono buffer into Float32 samples and RMS. */
export function decodePcm16Base64(base64: string): { samples: Float32Array; rms: number } {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return { samples: new Float32Array(0), rms: 0 };
  }
  const byteLength = binary.length;
  const bytes = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.floor(byteLength / 2);
  const samples = new Float32Array(count);
  let energy = 0;
  for (let i = 0; i < count; i++) {
    const s = view.getInt16(i * 2, true) / 32768;
    samples[i] = s;
    energy += s * s;
  }
  const rms = count > 0 ? Math.sqrt(energy / count) : 0;
  return { samples, rms };
}
