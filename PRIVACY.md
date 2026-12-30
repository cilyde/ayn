# Privacy Policy

**Last updated:** December 30, 2026

Ayn / أَيْنَ ("Ayn", "we", "our") is built to help you follow along as you recite the Quran while keeping your voice and usage private. This policy explains what happens when you use the Ayn web app and its optional Flutter companion app.

## 1. Summary

- **Your audio never leaves your device.** Microphone audio, device/system audio, and local audio files are analysed locally in real time and are never recorded, saved, or uploaded.
- **No accounts or tracking.** Ayn does not require sign-in and does not use advertising networks, third-party analytics, or tracking cookies.
- **Minimal local storage.** Preferences and your last reading position are stored only in your browser/device (`localStorage`).

## 2. Audio & Microphone Data

When you start a listening session:

- **Microphone access:** Ayn requests microphone permission only after you tap to start listening (or run the microphone check). Raw audio is processed on-device inside a Web Worker using an embedded acoustic encoder (`tilawa-v6-lite-int8` via `onnxruntime-web`).
- **Device / system audio (optional):** When you choose to listen to device or tab audio, Ayn captures the audio stream strictly for local recognition. On the web, any video track returned by the browser's screen-sharing picker is stopped immediately and discarded—only the audio track is read locally.
- **Local recordings (optional):** Audio files you choose to test are decoded locally in memory on your device and are never uploaded.
- **No retention:** Audio frames are analysed in memory and discarded immediately. No recordings, transcripts, or voiceprints are stored on disk or transmitted to any server.
- **Diagnostic copy (user-initiated):** The "Copy diagnostics" button copies technical status lines (such as mic state and engine counts) to your clipboard only when you explicitly click it. Ayn never sends diagnostics automatically.

## 3. Data Stored Locally on Your Device

Ayn stores small pieces of non-personal state in your browser's `localStorage` so your experience persists between visits:

- **Reader settings** (`ayn-settings`, and legacy keys `rihal-settings` / `tilawah-settings`): selected translation, font scales, auto-scroll, transliteration/translation visibility, "From memory" mode, and theme.
- **Last position** (`ayn-place`, and legacy keys `rihal-place` / `tilawah-place`): the last surah, ayah, and word you reached.

You can clear this data at any time by clearing your browser's site data or uninstalling the companion app.

## 4. Network Requests & Hosting

While audio analysis runs locally, Ayn makes standard requests to load the app and its reference data:

- **App & Quran data:** Fetches surah text, translations, and the phonetic/fingerprint index from the app server (`/api/surahs/[id]`, `/api/engine`).
- **Acoustic model & runtime:** Downloads the WebAssembly runtime and the ~26 MB acoustic model (`model.onnx`) from the app origin (`/api/runtime/...`) or, if unavailable, from the published model host. Browsers cache these files locally.
- **Hosting logs:** Like any website, the hosting provider or CDN may temporarily process standard technical request metadata (such as IP address, browser user agent, and timestamps) to deliver the service and prevent abuse. Ayn itself does not build user profiles from these logs.

## 5. Companion Mobile & Desktop Shell

The optional Flutter shell (`shell/`) loads the Ayn web interface inside a WebView and bridges microphone or system-audio capture directly to the on-device recognition worker:

- **iOS / macOS:** Uses native audio capture (and an optional broadcast extension for device audio) solely to forward live PCM frames into the local WebView.
- **Android / Windows:** Uses native audio capture services solely to forward live PCM frames into the local WebView.

Permissions requested by the shell are used only while a session is active and stop when you pause, stop, or close the app.

## 6. Third-Party Services & Data Sources

Ayn bundles or references public Quranic and technical resources:

- **Arabic text:** Tanzil 1.1 (CC BY 3.0)
- **Transliteration & word meanings:** Quran.com API / Quranic Arabic Corpus
- **Translations:** Saheeh International, Pickthall, Yusuf Ali (via Quran Foundation)
- **Reference audio fingerprints:** Saud ash-Shuraym, EveryAyah.com (fingerprints and links only)
- **Acoustic encoder:** `tilawa-v6-lite-int8` (MIT licence)

If you play an external demo recording or follow a link to a third-party site (such as Tanzil, Quran.com, or Quranic Arabic Corpus), that third party's own privacy policy applies.

## 7. Self-Hosting

If you deploy your own instance of Ayn, you control the server, database, and hosting environment, and your deployment's infrastructure policies apply to any standard server logs it generates.

## 8. Children's Privacy

Ayn does not knowingly collect personal information from anyone, including children, because it collects no personal accounts or uploaded audio.

## 9. Changes to This Policy

We may update this privacy policy as the app evolves. Changes will be committed to this repository with an updated "Last updated" date.

## 10. Contact

If you have questions about this privacy policy or how Ayn handles data, please open an issue at [github.com/cilyde/ayn/issues](https://github.com/cilyde/ayn/issues).
