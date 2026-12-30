# Ayn / أَيْنَ

Know where you are as you recite the Quran. Start anywhere — Ayn recognises the passage by sound and follows each word in Arabic, transliteration, and English. **Audio is analysed locally in the browser and never uploaded.**

## Brand

**Ayn — أَيْنَ — is the Arabic word for "where".** It is the exact question someone asks when they open the Quran to recite and do not know the surah or ayah. The interface answers it plainly.

| | |
| --- | --- |
| Name | `ayn` with `أَيْنَ` beside it in Amiri Quran (`src/components/brand.tsx`) |
| Mark | A gold bookmark ribbon on an open book ("you are here"); hero & listening screens set `أَيْنَ` in Amiri Quran |
| Colour | Ivory paper, emerald ink, and a touch of gold; Night theme reverses it (`src/app/globals.css`) |
| Type | Alegreya (wordmark & headings), Alegreya Sans (UI), Gentium Book Plus (transliteration & translation), Amiri Quran (Arabic) |
| Motif | Eight-pointed star (quarter-hizb marker) as a faint lattice on the start screen |
| Voice | Plain and calm: "Finding your place", "Following you", "Getting ready for Al-Kahf 10" — never judges recitation |

## Features

- **Zero-setup live listening**: start reciting from anywhere and Ayn finds the surah and ayah automatically.
- **Go to (`/`)**: jump straight to a surah name, number, or `surah:ayah` (e.g. `2:255`).
- **Continuous two-word highlight**: a smooth right-to-left band behind the current word that fades left over the next word, glides on the same line, and places cleanly across wraps/jumps.
- **From memory mode**: hide words until they are recited, keeping covered words concealed under the highlight band.
- **Verse-end readiness**: when a verse finishes and the voice pauses, the next ayah's first word lights up in a pulsing gold *ready* outline so the eye is already in place.
- **Natural navigation**: pause, repeat, go back, or skip — returning is tuned to be faster than advancing. "Find my place again" re-searches the whole Quran.
- **Instant mic feedback**: rings open with your voice; the dock surfaces permission, silence, and model-loading states clearly.
- **Session continuity**: "Continue from" your last place and view a short summary when a session ends.
- **Customisable reading**: Night theme, adjustable text sizes, toggleable transliteration/translation, translation selector, and microphone picker.
- **Demo & accuracy tools**: test without a microphone and inspect published benchmark metrics at `/accuracy`.
- **Companion Flutter shell**: optional native WebView wrapper in `shell/` with a native audio bridge.

## How Recognition Works

```text
microphone → acoustic encoder → phonetic events ─┬→ fingerprint index  (where in the Quran?)
             (phoneme posteriors,                └→ position tracker   (which word now?)
              voice activity)                          ↓
                                              verified text reference (surah, ayah, word)
```

- `src/engine/events.ts` turns encoder output into phonetic events (no words are transcribed).
- `src/engine/fingerprint.ts` hashes runs of four coarse sounds, votes on a common offset, and verifies candidates by local alignment.
- `src/engine/align.ts` implements subsequence alignment and the online word tracker, with explicit transitions for repeating, going back, and skipping.
- `src/engine/engine.ts` combines both, manages confidence, and releases matches that stop fitting.
- `src/engine/session.ts` handles pauses with a tolerance that adapts to the reciter.

The engine is pure TypeScript with no UI or browser dependency. `src/recognition/` runs it inside a Web Worker.

### The two-word highlight

The highlight is one continuous band (`.hl-band` inside each ayah's `.words`, rendered by `src/components/highlight-band.tsx`), not individual boxes per word:

- **Right edge is sharp**: starts flush with the current word's right edge (RTL).
- **Current word is in full wash**: full wash strength across the current word, with `current` ink on Arabic, transliteration, and English.
- **Fades left over the next word**: tapers across three soft stops to transparent at the left edge of `data-state="next"`.
- **Glides on the same line**: uses a 0.28 s ease-out curve (`cubic-bezier(0.22, 1, 0.36, 1)`); line wraps, far jumps, and first appearance place directly with a short opacity fade.
- **Reduced motion**: instant transitions for users who prefer reduced motion.

### Responsiveness

- Words are marked roughly **0.15–0.19 s** after recitation (p90 **0.32 s**), near the floor of the 320 ms acoustic encoder step (microphone batched at 40 ms, highlight transition 130 ms).
- Returning to an earlier word uses looser thresholds (two supporting sounds instead of three) so self-corrections feel immediate.
- At verse ends, `EngineSnapshot.ready` latches when the last word is matched and the voice stops (`readyAfter`, first quiet step). It clears only when the next word (or another word) is committed or confidence drops.

## Tech Stack

- **Web App**: Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4
- **Database**: PostgreSQL with Drizzle ORM (`@neondatabase/serverless` & `pg`)
- **On-device ML**: `onnxruntime-web` running `tilawa-v6-lite-int8` in a Web Worker
- **Edge Deployment**: OpenNext + Cloudflare Pages (`@opennextjs/cloudflare`, `wrangler`)
- **Mobile Shell**: Flutter (`shell/`) with `flutter_inappwebview` and a native audio bridge

## Project Structure

```text
.
├── data/                  # Bundled Quran text, translations, reference fingerprints, benchmarks
├── public/                # Fonts, icons, ONNX runtime WASM files, audio worklet
├── scripts/               # Benchmarking, Cloudflare Pages bundling, reciter ingestion, Tanzil verification
├── shell/                 # Optional Flutter WebView wrapper (iOS / Android / macOS / Windows)
├── src/
│   ├── app/               # Next.js routes (/ , /accuracy, /api/{engine,health,runtime,surahs})
│   ├── components/        # Reader UI, highlight band, dock, settings sheet, Go to dialog
│   ├── db/                # Drizzle schema and DB connection
│   ├── engine/            # Pure TypeScript recognition engine & model manifest
│   ├── lib/               # Settings, client caches, shared types
│   ├── recognition/       # Web Worker controller, mic check, native bridge
│   └── server/            # DB bootstrap and query helpers
├── drizzle.config.json    # Drizzle ORM config
├── neon.ts                # Neon branch policy config
└── wrangler.jsonc         # Cloudflare Worker/Pages config
```

## Getting Started

### Prerequisites

- Node.js 20+
- PostgreSQL 14+ (local or hosted, e.g. Neon)

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

Copy `.env.example` to `.env.local` and set your PostgreSQL connection string:

```bash
cp .env.example .env.local
```

```env
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/app_db"
```

### 3. Run the development server

```bash
npm run dev
```

On first start, `src/server/bootstrap.ts` automatically imports the bundled `data/` files into PostgreSQL.

### 4. Useful scripts

```bash
npm run lint        # Run ESLint
npm run typecheck   # Run TypeScript type checking
npm run build       # Build Next.js for production
npm run start       # Start the production server
```

### 5. Build for Cloudflare Pages

```bash
node scripts/build-pages.mjs
```

This runs OpenNext, copies the ONNX runtime assets, downloads and verifies the acoustic model into `.model-cache/`, and outputs a deployable bundle in `.pages-dist/`.

## Flutter Shell (Optional)

The `shell/` directory provides a Flutter wrapper with native audio bridging. To keep deployment URLs out of version control, copy the example config before running:

```bash
cp shell/lib/config.example.dart shell/lib/config.dart
```

Set your deployment URL in `shell/lib/config.dart` or pass it at runtime:

```bash
cd shell
flutter run --dart-define=AYN_URL=https://your-domain.com
```

Android release signing uses `shell/android/key.properties` and a local keystore (both gitignored).

## Scripts & Verification

- **Benchmark the recognition engine**:
  ```bash
  node scripts/bench.mjs <set.jsonl>
  ```
  Reports `markLat`, `jumps`, and `jumpLat`. Published results live in `data/benchmarks.json` and `/accuracy`.
- **Verify Quran text authenticity**:
  ```bash
  node scripts/verify-authenticity.mjs
  ```
- **Add a reference reciter**:
  See the header of `scripts/ingest-reciter.mjs`. It fingerprints recordings, validates them against the text, and stores them in PostgreSQL. Restart the server to rebuild the index. Changing `DATA_VERSION` re-imports the bundle and removes reciters added this way.

## Data Sources & Licensing

| What | Source |
| --- | --- |
| Arabic (Uthmani, Hafs) | Tanzil 1.1, verbatim, CC BY 3.0 — https://tanzil.net |
| Transliteration & word meanings | Quran.com API and Quranic Arabic Corpus |
| Translations | Saheeh International, Pickthall, Yusuf Ali via Quran Foundation |
| Reference audio | Saud ash-Shuraym, EveryAyah.com (fingerprints and links only) |
| Acoustic encoder | `tilawa-v6-lite-int8`, MIT — https://github.com/yazinsai/tilawa |

Check translation and recording rights for your own use before publishing commercially.

## Troubleshooting

Open **Details** in the dock (the last button) to see where the pipeline stops:

| Line | Meaning |
| --- | --- |
| Microphone: blocked / unavailable | The browser refused mic access. Allow it for the page (embedded pages may need their own tab). |
| Microphone: no sound arriving | The mic is open but receiving silence. Check the selected device and input level. |
| Engine: failed | The ~26 MB acoustic model could not be downloaded. Check your connection and choose "Try again". |
| Sounds heard: 0 | Audio arrives, but no speech is detected in it. |
| Sounds heard: many, passage: none | Speech is detected, but no Quranic passage has matched yet. |

Use **Check my microphone** on the start screen to measure peak input level for three seconds, and **Copy diagnostics** to copy a summary.

## Privacy

Microphone audio is processed entirely on-device inside a Web Worker. No audio is recorded, persisted, or sent to any server. See [PRIVACY.md](PRIVACY.md) for full details.
