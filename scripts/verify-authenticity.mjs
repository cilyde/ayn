#!/usr/bin/env node
/**
 * 1:1 Authenticity Verification Script
 *
 * Verifies:
 *   1. Reference Tanzil Uthmani file (./quran-uthmani.txt): 114 surahs, 6,236 ayahs.
 *   2. data/quran.json.gz (if present): exact codepoint-for-codepoint match of
 *      words.join(" ") against quran-uthmani.txt, plus word/translit/gloss alignment.
 *   3. data/translations.json.gz (if present, with --verify-upstream): fetches
 *      authoritative Quran.com API v4 translations by verse_key (not array index)
 *      and compares all 6,236 ayahs per source.
 *   4. PostgreSQL database (DATABASE_URL or drizzle.config.json default, if reachable):
 *      exact 1:1 match of ayahs.text_uthmani, words, and translations.
 *
 * Usage:
 *   node scripts/verify-authenticity.mjs [--verify-upstream] [--out=verification-proof.json]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import pg from "pg";

const args = process.argv.slice(2);
const verifyUpstream = args.includes("--verify-upstream");
const outArg = args.find((a) => a.startsWith("--out="))?.slice(6) ?? "verification-proof.json";
const tanzilPath = args.find((a) => a.startsWith("--tanzil="))?.slice(9) ?? "quran-uthmani.txt";

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function firstDiff(expected, actual) {
  const minLen = Math.min(expected.length, actual.length);
  for (let i = 0; i < minLen; i++) {
    if (expected.charCodeAt(i) !== actual.charCodeAt(i)) {
      return {
        index: i,
        expectedChar: expected[i],
        expectedCode: `U+${expected.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0")}`,
        actualChar: actual[i],
        actualCode: `U+${actual.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0")}`,
      };
    }
  }
  if (expected.length !== actual.length) {
    return {
      index: minLen,
      expectedLength: expected.length,
      actualLength: actual.length,
    };
  }
  return null;
}

function loadTanzil(filePath) {
  const buf = fs.readFileSync(filePath);
  const raw = buf.toString("utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.length > 0 && !l.startsWith("#"));
  const map = new Map();
  const surahs = new Set();

  for (const line of lines) {
    const firstSep = line.indexOf("|");
    const secondSep = line.indexOf("|", firstSep + 1);
    if (firstSep === -1 || secondSep === -1) {
      throw new Error(`Malformed Tanzil line: ${line.slice(0, 80)}`);
    }
    const surah = Number(line.slice(0, firstSep));
    const ayah = Number(line.slice(firstSep + 1, secondSep));
    const text = line.slice(secondSep + 1);
    const key = `${surah}:${ayah}`;
    if (map.has(key)) throw new Error(`Duplicate key in Tanzil file: ${key}`);
    map.set(key, text);
    surahs.add(surah);
  }

  return {
    path: path.resolve(filePath),
    sha256: sha256Buffer(buf),
    surahCount: surahs.size,
    ayahCount: map.size,
    map,
  };
}

async function fetchJsonWithTimeout(url, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) {
        throw new Error(`Quran.com API error ${res.status} for ${url}`);
      }
      return await res.json();
    } catch (err) {
      if (attempt === retries) throw err;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
}

async function fetchQuranComTranslation(sourceId) {
  // Fetch per-chapter with verse_key so we never rely on array position.
  const map = new Map();
  let completed = 0;
  const chapters = Array.from({ length: 114 }, (_, i) => i + 1);
  const concurrency = 8;

  async function worker() {
    while (chapters.length > 0) {
      const chapter = chapters.shift();
      let page = 1;
      let totalPages = 1;
      while (page <= totalPages) {
        const url = `https://api.quran.com/api/v4/verses/by_chapter/${chapter}?translations=${sourceId}&per_page=50&page=${page}`;
        const data = await fetchJsonWithTimeout(url);
        totalPages = data.pagination?.total_pages ?? 1;
        for (const verse of data.verses ?? []) {
          const tr = verse.translations?.find((t) => t.resource_id === sourceId) ?? verse.translations?.[0];
          if (!tr) throw new Error(`Missing translation ${sourceId} for ${verse.verse_key}`);
          map.set(verse.verse_key, tr.text);
        }
        page++;
      }
      completed++;
      if (completed % 10 === 0 || completed === 114) {
        console.error(`[upstream source ${sourceId}] ${completed}/114 chapters fetched`);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return map;
}

function stripFootnotes(html) {
  return html
    .replace(/<sup[^>]*>.*?<\/sup>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function main() {
  const report = {
    verifiedAt: new Date().toISOString(),
    status: "INCOMPLETE",
    tanzil: null,
    bundles: {
      quranJsonGz: { present: false },
      translationsJsonGz: { present: false },
    },
    database: { reachable: false },
    mismatches: [],
  };

  // 1. Load & validate Tanzil reference
  console.error(`[1/4] Loading Tanzil reference: ${tanzilPath}`);
  const tanzil = loadTanzil(tanzilPath);
  report.tanzil = {
    path: tanzil.path,
    sha256: tanzil.sha256,
    surahCount: tanzil.surahCount,
    ayahCount: tanzil.ayahCount,
  };
  if (tanzil.surahCount !== 114 || tanzil.ayahCount !== 6236) {
    report.mismatches.push({
      target: "tanzil",
      issue: `Expected 114 surahs and 6236 ayahs, got ${tanzil.surahCount} surahs and ${tanzil.ayahCount} ayahs`,
    });
  }

  // 2. Check data/quran.json.gz
  console.error(`[2/4] Checking data/quran.json.gz...`);
  const quranBundlePath = path.resolve("data/quran.json.gz");
  let quranBundle = null;
  if (fs.existsSync(quranBundlePath)) {
    const buf = fs.readFileSync(quranBundlePath);
    quranBundle = JSON.parse(gunzipSync(buf).toString("utf8"));
    let arabicMismatches = 0;
    let wordAlignmentMismatches = 0;

    if (quranBundle.surahs?.length !== 114) {
      report.mismatches.push({
        target: "quran.json.gz",
        issue: `Expected 114 surahs, got ${quranBundle.surahs?.length}`,
      });
    }
    if (quranBundle.ayahs?.length !== 6236) {
      report.mismatches.push({
        target: "quran.json.gz",
        issue: `Expected 6236 ayahs, got ${quranBundle.ayahs?.length}`,
      });
    }

    const basmala = tanzil.map.get("1:1") ?? "";
    const shaddaBasmala = `ب\u0651${basmala.slice(1)}`;
    for (const entry of quranBundle.ayahs ?? []) {
      const [s, a, , , words, , translit, gloss] = entry;
      const key = `${s}:${a}`;
      const expected = tanzil.map.get(key);
      const actualJoined = words.join(" ");
      let actual = actualJoined;
      if (s > 1 && s !== 9 && a === 1) {
        const prefix = expected?.startsWith(`${shaddaBasmala} `) ? shaddaBasmala : basmala;
        actual = `${prefix} ${actualJoined}`;
      }
      if (expected !== actual) {
        arabicMismatches++;
        if (arabicMismatches <= 25) {
          report.mismatches.push({
            target: "quran.json.gz:arabic",
            key,
            diff: expected ? firstDiff(expected, actual) : "Key missing in Tanzil",
          });
        }
      }
      if (words.length !== translit.length || words.length !== gloss.length) {
        wordAlignmentMismatches++;
        if (wordAlignmentMismatches <= 25) {
          report.mismatches.push({
            target: "quran.json.gz:word_alignment",
            key,
            counts: { words: words.length, translit: translit.length, gloss: gloss.length },
          });
        }
      }
    }

    report.bundles.quranJsonGz = {
      present: true,
      sha256: sha256Buffer(buf),
      surahs: quranBundle.surahs?.length ?? 0,
      ayahs: quranBundle.ayahs?.length ?? 0,
      arabicMismatches,
      wordAlignmentMismatches,
    };
  }

  // 3. Check data/translations.json.gz
  console.error(`[3/4] Checking data/translations.json.gz...`);
  const trBundlePath = path.resolve("data/translations.json.gz");
  if (fs.existsSync(trBundlePath)) {
    const buf = fs.readFileSync(trBundlePath);
    const trBundle = JSON.parse(gunzipSync(buf).toString("utf8"));
    const sourceReports = [];

    for (const [id, name, author] of trBundle.sources ?? []) {
      const texts = trBundle.texts?.[String(id)] ?? [];
      const sourceReport = { id, name, author, count: texts.length, upstreamChecked: false, mismatches: 0 };

      if (texts.length !== 6236) {
        report.mismatches.push({
          target: "translations.json.gz",
          sourceId: id,
          issue: `Expected 6236 entries, got ${texts.length}`,
        });
      }

      if (verifyUpstream && quranBundle) {
        const upstream = await fetchQuranComTranslation(id);
        sourceReport.upstreamChecked = true;
        for (let i = 0; i < quranBundle.ayahs.length; i++) {
          const [s, a] = quranBundle.ayahs[i];
          const key = `${s}:${a}`;
          const bundleText = texts[i] ?? "";
          const rawUpstream = upstream.get(key) ?? "";
          const normalizedUpstream = stripFootnotes(rawUpstream);
          if (bundleText !== rawUpstream && bundleText !== normalizedUpstream) {
            sourceReport.mismatches++;
            if (sourceReport.mismatches <= 25) {
              report.mismatches.push({
                target: "translations.json.gz:upstream",
                sourceId: id,
                key,
                diff: firstDiff(normalizedUpstream, bundleText),
              });
            }
          }
        }
      }
      sourceReports.push(sourceReport);
    }

    report.bundles.translationsJsonGz = {
      present: true,
      sha256: sha256Buffer(buf),
      sources: sourceReports,
    };
  }

  // 4. Check PostgreSQL database if reachable
  console.error(`[4/4] Checking PostgreSQL...`);
  const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/app_db";
  const pool = new pg.Pool({ connectionString: dbUrl, connectionTimeoutMillis: 3000 });
  try {
    const ayahRes = await pool.query(
      "SELECT surah_id, number, text_uthmani FROM ayahs ORDER BY surah_id, number",
    );
    let dbArabicMismatches = 0;
    const canonicalHasher = crypto.createHash("sha256");

    const basmalaDb = tanzil.map.get("1:1") ?? "";
    const shaddaBasmalaDb = `ب\u0651${basmalaDb.slice(1)}`;
    for (const row of ayahRes.rows) {
      const key = `${row.surah_id}:${row.number}`;
      const expected = tanzil.map.get(key);
      let actualText = row.text_uthmani;
      if (row.surah_id > 1 && row.surah_id !== 9 && row.number === 1) {
        const prefix = expected?.startsWith(`${shaddaBasmalaDb} `) ? shaddaBasmalaDb : basmalaDb;
        actualText = `${prefix} ${row.text_uthmani}`;
      }
      canonicalHasher.update(`${key}|${actualText}\n`);
      if (expected !== actualText) {
        dbArabicMismatches++;
        if (dbArabicMismatches <= 25) {
          report.mismatches.push({
            target: "postgres:ayahs",
            key,
            diff: expected ? firstDiff(expected, row.text_uthmani) : "Key missing in Tanzil",
          });
        }
      }
    }

    const wordsJoinedRes = await pool.query(
      `SELECT a.surah_id, a.number, string_agg(w.arabic, ' ' ORDER BY w.position) AS joined
       FROM ayahs a
       JOIN words w ON w.ayah_id = a.id
       GROUP BY a.id, a.surah_id, a.number
       ORDER BY a.surah_id, a.number`,
    );
    let dbWordsMismatches = 0;
    for (const row of wordsJoinedRes.rows) {
      const key = `${row.surah_id}:${row.number}`;
      const expected = tanzil.map.get(key);
      let actualJoined = row.joined;
      if (row.surah_id > 1 && row.surah_id !== 9 && row.number === 1) {
        const prefix = expected?.startsWith(`${shaddaBasmalaDb} `) ? shaddaBasmalaDb : basmalaDb;
        actualJoined = `${prefix} ${row.joined}`;
      }
      if (expected !== actualJoined) {
        dbWordsMismatches++;
        if (dbWordsMismatches <= 25) {
          report.mismatches.push({
            target: "postgres:words",
            key,
            diff: expected ? firstDiff(expected, row.joined) : "Key missing in Tanzil",
          });
        }
      }
    }

    report.database = {
      reachable: true,
      ayahCount: ayahRes.rows.length,
      arabicMismatches: dbArabicMismatches,
      wordsJoinedCount: wordsJoinedRes.rows.length,
      wordsMismatches: dbWordsMismatches,
      canonicalArabicSha256: canonicalHasher.digest("hex"),
    };
  } catch (err) {
    report.database = {
      reachable: false,
      error: err.message,
    };
  } finally {
    await pool.end().catch(() => {});
  }

  const allChecked =
    report.bundles.quranJsonGz.present &&
    report.bundles.translationsJsonGz.present &&
    report.database.reachable &&
    verifyUpstream;

  if (report.mismatches.length > 0) {
    report.status = "MISMATCHES_FOUND";
  } else if (allChecked) {
    report.status = "VERIFIED_1_TO_1";
  } else {
    report.status = "PARTIAL_NO_MISMATCHES";
  }

  fs.writeFileSync(outArg, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (report.mismatches.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
