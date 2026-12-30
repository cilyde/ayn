#!/usr/bin/env node
/**
 * Syncs data/quran.json.gz Arabic words to match quran-uthmani.txt (Tanzil 1.1) verbatim,
 * while preserving the app's separate Basmala (ayah 0) structure used by queries.ts
 * and ReferenceMap.
 *
 * Usage:
 *   node scripts/sync-tanzil.mjs          # dry run (reports word-count & text diffs)
 *   node scripts/sync-tanzil.mjs --write  # updates data/quran.json.gz if word counts align
 */

import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const writeMode = process.argv.includes("--write");
const tanzilPath = path.resolve("quran-uthmani.txt");
const bundlePath = path.resolve("data/quran.json.gz");

function loadTanzil(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.length > 0 && !l.startsWith("#"));
  const map = new Map();
  for (const line of lines) {
    const i1 = line.indexOf("|");
    const i2 = line.indexOf("|", i1 + 1);
    const s = Number(line.slice(0, i1));
    const a = Number(line.slice(i1 + 1, i2));
    map.set(`${s}:${a}`, line.slice(i2 + 1));
  }
  return map;
}

const tanzil = loadTanzil(tanzilPath);
const basmala = tanzil.get("1:1");
if (!basmala) throw new Error("Missing 1:1 Basmala in quran-uthmani.txt");
const basmalaPrefix = `${basmala} `;
// Tanzil 1.1 places a shadda on the initial Ba of Basmala in 95:1 and 97:1.
const shaddaBasmalaPrefix = `ب\u0651${basmala.slice(1)} `;
const waqfMarkRegex = /^[\u06D6-\u06DC\u06DE\u06E9]+$/;

function groupWaqfTokens(text) {
  const grouped = [];
  for (const tok of text.split(" ")) {
    if (waqfMarkRegex.test(tok) && grouped.length > 0) {
      grouped[grouped.length - 1] += ` ${tok}`;
    } else {
      grouped.push(tok);
    }
  }
  return grouped;
}

const bundle = JSON.parse(gunzipSync(fs.readFileSync(bundlePath)).toString("utf8"));

let textDiffs = 0;
const wordCountDiffs = [];

for (const entry of bundle.ayahs) {
  const [s, a, , , words] = entry;
  const key = `${s}:${a}`;
  let expected = tanzil.get(key);
  if (!expected) throw new Error(`Missing ${key} in quran-uthmani.txt`);

  // Tanzil prepends Basmala to ayah 1 of surahs 2..114 (except 9).
  // The app renders Basmala separately from 1:1 in src/server/queries.ts.
  if (s > 1 && s !== 9 && a === 1) {
    if (expected.startsWith(basmalaPrefix)) {
      expected = expected.slice(basmalaPrefix.length);
    } else if (expected.startsWith(shaddaBasmalaPrefix)) {
      expected = expected.slice(shaddaBasmalaPrefix.length);
    } else {
      throw new Error(`Expected Basmala prefix on ${key} in quran-uthmani.txt`);
    }
  }

  const expectedWords = groupWaqfTokens(expected);
  if (expectedWords.length !== words.length) {
    wordCountDiffs.push({
      key,
      tanzilCount: expectedWords.length,
      bundleCount: words.length,
      tanzilWords: expectedWords,
      bundleWords: words,
    });
  }

  if (words.join(" ") !== expected) {
    textDiffs++;
    if (writeMode && expectedWords.length === words.length) {
      entry[4] = expectedWords;
    }
  }
}

console.log(
  JSON.stringify(
    {
      ayahsChecked: bundle.ayahs.length,
      textDiffs,
      wordCountDiffsCount: wordCountDiffs.length,
      wordCountDiffsSample: wordCountDiffs.slice(0, 15),
      written: writeMode && wordCountDiffs.length === 0,
    },
    null,
    2,
  ),
);

if (writeMode) {
  if (wordCountDiffs.length > 0) {
    console.error(
      `Aborted --write: ${wordCountDiffs.length} ayahs have different word counts between quran-uthmani.txt and data/quran.json.gz (transliteration/gloss alignment would shift).`,
    );
    process.exit(1);
  }
  const serialized = JSON.stringify(bundle);
  fs.writeFileSync(bundlePath, gzipSync(serialized));
  const plainPath = path.resolve("data/quran.json");
  if (fs.existsSync(plainPath)) {
    fs.writeFileSync(plainPath, serialized);
  }
  console.log(`Updated ${bundlePath} with verbatim quran-uthmani.txt words.`);
}
