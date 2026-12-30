/**
 * Recognition engine: acoustic chunks in, verified text references out.
 *
 *   events ─┬─ FingerprintIndex  (where in the whole Quran is this?)
 *           └─ PositionTracker   (which word are we on right now?)
 *
 * The two stages run side by side. The tracker owns the position; the index
 * keeps listening to the entire Quran and may overrule the tracker, but only
 * with clearly stronger evidence over several updates.
 */
import { PositionTracker, alignSuffix } from "./align.ts";
import type { TrackResult } from "./align.ts";
import { EventExtractor } from "./events.ts";
import type { PhoneticEvent } from "./events.ts";
import { FingerprintIndex } from "./fingerprint.ts";
import type { ExtraPosting, Match } from "./fingerprint.ts";
import { ReferenceMap } from "./reference.ts";
import { RecitationSession } from "./session.ts";
import type { SessionOptions } from "./session.ts";
import type {
  AcousticChunk,
  EngineSnapshot,
  Movement,
  PassageCandidate,
  PhoneticReference,
  SessionPhase,
  WordRef,
} from "./types.ts";

export interface EngineTuning {
  /** Events kept as rolling identification context. */
  context: number;
  /** Matching sounds needed before a passage can be confirmed. */
  lockScore: number;
  /**
   * Score per sound explained. Recitation sits near 0.95, ordinary Arabic
   * speech that happens to share words with the Quran near 0.4.
   */
  lockDensity: number;
  /** Consecutive disagreeing sounds before a confirmed passage is released. */
  releaseAfter: number;
  /** Required lead over the next different passage. */
  lockMargin: number;
  /** Lead the whole-Quran search needs to overrule the tracker. */
  moveMargin: number;
  moveScore: number;
  moveVotes: number;
  /** Continuous sounds needed before a backward or skipping move is shown. */
  jumpEvidence: number;
  /**
   * Silence (seconds) after the last sound of a verse before the next word is
   * announced as ready. Short enough to catch the first quiet step of the
   * encoder, long enough not to fire inside a held vowel.
   */
  readyAfter: number;
  /** The position must be at least this confident to announce a verse end. */
  readyQuality: number;
  /**
   * How many final sounds of a verse may stay unmatched and still count as
   * having finished it. A reader who pauses drops the case ending.
   */
  readyGap: number;
}

export const DEFAULT_TUNING: EngineTuning = {
  context: 40,
  lockScore: 8,
  lockDensity: 0.62,
  releaseAfter: 14,
  lockMargin: 2.6,
  moveMargin: 4.5,
  moveScore: 9.5,
  moveVotes: 2,
  jumpEvidence: 2,
  readyAfter: 0.25,
  readyQuality: 0.45,
  readyGap: 5,
};

export interface EngineOptions {
  tuning?: Partial<EngineTuning>;
  session?: Partial<SessionOptions>;
  extraPostings?: ExtraPosting[];
}

const logistic = (x: number) => 1 / (1 + Math.exp(-x));
/** Amount of evidence regardless of how clear the sounds were. */
const strength = (m: Match) => (m.events > 0 && m.mass > 0 ? m.score / (m.mass / m.events) : 0);
/** Evidence per unit of weight: recitation ≈ 0.95, ordinary speech ≈ 0.42. */
const density = (m: Match) => (m.mass > 0 ? m.score / m.mass : 0);

export class RecitationEngine {
  readonly ref: ReferenceMap;
  readonly index: FingerprintIndex;
  readonly tuning: EngineTuning;
  private readonly sessionOptions: Partial<SessionOptions>;
  private readonly extractor: EventExtractor;
  private readonly tracker: PositionTracker;
  private session: RecitationSession;
  private history: PhoneticEvent[] = [];
  private shown = -1;
  private movement: Movement | null = null;
  private moveVotes = 0;
  private moveTarget = -1;
  private candidates: PassageCandidate[] = [];
  private tentative = -1;
  private phrase: string | null = null;
  private phraseUntil = 0;
  private last: TrackResult | null = null;
  private time = 0;
  private passageConfidence = 0;
  /** Phoneme position of the first sound after the verse just finished. */
  private readyPos = -1;
  private sounds = 0;
  private recent: number[] = [];
  private lost = false;
  private disagreeing = 0;
  /** Sounds heard since the last non-sequential move. */
  private sinceMove = 999;

  constructor(reference: PhoneticReference, options: EngineOptions = {}) {
    this.ref = new ReferenceMap(reference);
    this.index = new FingerprintIndex(this.ref, options.extraPostings);
    this.tuning = { ...DEFAULT_TUNING, ...options.tuning };
    this.sessionOptions = options.session ?? {};
    this.extractor = new EventExtractor(this.ref.space);
    this.tracker = new PositionTracker(this.ref);
    this.session = new RecitationSession(this.sessionOptions);
  }

  /** Forget the position but keep listening. */
  resetPosition() {
    this.readyPos = -1;
    this.history = [];
    this.tracker.clear();
    this.shown = -1;
    this.tentative = -1;
    this.movement = null;
    this.candidates = [];
    this.last = null;
    this.moveVotes = 0;
    this.passageConfidence = 0;
    this.lost = false;
    this.phrase = null;
    this.sounds = 0;
    this.recent = [];
  }

  /** New audio stream: also resets the clock and pause statistics. */
  resetSession(keepPosition = false) {
    const pos = keepPosition ? this.shown : -1;
    this.resetPosition();
    this.extractor.reset();
    this.session = new RecitationSession(this.sessionOptions);
    this.time = 0;
    if (pos >= 0) {
      this.tracker.seat(pos);
      this.shown = pos;
      this.passageConfidence = 0.5;
    }
  }

  /** Manual selection is only a starting hint; audio can still move it. */
  seek(ref: WordRef) {
    const pos = this.ref.positionOf(ref);
    if (pos < 0) return;
    this.resetPosition();
    this.tracker.seat(pos);
    this.shown = pos;
    this.passageConfidence = 0.5;
  }

  push(chunk: AcousticChunk): EngineSnapshot {
    this.time = (chunk.startFrame + chunk.nFrames) * 0.04;
    while (this.recent.length && this.recent[0] < this.time - 4) this.recent.shift();
    const events = this.extractor.push(chunk);
    this.session.push(chunk, events.length);
    if (events.length) {
      for (const e of events) {
        this.sounds++;
        this.recent.push(e.frame * 0.04);
        this.history.push(e);
        if (this.tracker.active) this.follow(e);
      }
      if (this.history.length > this.tuning.context)
        this.history.splice(0, this.history.length - this.tuning.context);
      this.identify();
    }
    this.updateReady();
    return this.snapshot();
  }

  /**
   * Getting ready for the next verse.
   *
   * Once the tracker has matched the last sound of a verse and the voice has
   * stopped, the next word is known: the first word of the following ayah (or
   * of the next surah's basmala). It is announced until the next word is
   * committed, which happens when the reader recites it, or until the tracker
   * loses confidence or goes back. Nothing here advances on a timer alone: the
   * last sound of the verse must have been matched first.
   */
  private updateReady() {
    if (this.shown < 0 || this.lost || this.disagreeing > 3) {
      this.readyPos = -1;
      return;
    }
    // Already waiting for the next verse: hold until a word is committed.
    if (this.readyPos >= 0) return;
    const ayah = this.ref.ayahAt(this.shown);
    const next = this.ref.ayahStart[ayah + 1];
    // Only once the verse's last word is being finished. A reader who pauses
    // drops the case ending, so a few final sounds may stay unmatched.
    if (this.ref.wordAt[this.shown] !== this.ref.ayahFirstWord[ayah + 1] - 1) return;
    if (next - this.shown > this.tuning.readyGap) return;
    if (this.tracker.quality < this.tuning.readyQuality) return;
    if (this.session.silence < this.tuning.readyAfter) return;
    if (next >= this.ref.length) return; // the end of the Quran
    this.readyPos = next;
  }

  // ---- word-level tracking -------------------------------------------------

  private follow(e: PhoneticEvent) {
    const r = this.tracker.step(e);
    this.last = r;
    this.sinceMove++;
    this.disagreeing = r.quality < 0.42 ? this.disagreeing + 1 : 0;
    const from = this.shown;
    if (from < 0) {
      this.shown = r.pos;
      return;
    }
    if (r.pos === from) return;
    const fromWord = this.ref.wordAt[from];
    const toWord = this.ref.wordAt[r.pos];
    const delta = toWord - fromWord;
    if (delta === 0) {
      this.shown = r.pos;
      return;
    }
    const back = delta < 0;
    const far = Math.abs(this.ref.wordAyah[toWord] - this.ref.wordAyah[fromWord]) > 1;
    const natural = !back && delta <= 2;
    if (natural && r.sinceJump > 1) {
      // The tail of a closing sound must not open the next word or ayah early,
      // but a clearly heard one may: that is what makes marking feel immediate.
      const into = r.pos - this.ref.wordStart[toWord];
      const newAyah = this.ref.wordAyah[toWord] !== this.ref.wordAyah[fromWord];
      if (newAyah ? into < 2 && e.conf < 0.85 : into < 1 && e.conf < 0.6) return;
      // Push on only while the next word is still the likeliest reading.
      if (r.lead < 0 && e.conf < 0.7) return;
      this.commit(r.pos, "forward", e);
      return;
    }
    // Anything else is a jump and needs consecutive matching sounds. Returning
    // is deliberately cheap: a reader who corrects should not have to wait.
    const needed = back
      ? this.sinceMove < 6
        ? 1
        : far
          ? 0.7
          : 0.3
      : this.sinceMove < 8
        ? 1.8
        : far
          ? 1.3
          : 0.6;
    if (r.sinceJump < this.tuning.jumpEvidence || r.lead < needed) return;
    if (delta > 0) this.commit(r.pos, delta <= 2 ? "forward" : "skip", e);
    else this.commit(r.pos, this.backKind(from, r.pos), e);
  }

  private backKind(from: number, to: number): Movement["kind"] {
    const a = this.ref.ayahAt(from);
    const b = this.ref.ayahAt(to);
    return a - b <= 1 ? "repeat" : "backward";
  }

  private commit(pos: number, kind: Movement["kind"], e?: PhoneticEvent) {
    this.movement = {
      kind,
      from: this.shown >= 0 ? this.ref.refAt(this.shown) : null,
      to: this.ref.refAt(pos),
      at: e ? e.frame * 0.04 : this.time,
    };
    this.shown = pos;
    this.readyPos = -1;
    if (kind !== "forward") this.sinceMove = 0;
  }

  // ---- passage identification ----------------------------------------------

  private identify() {
    const { tuning, ref } = this;
    const matches = this.index.search(this.history);
    const best = matches[0];
    this.publish(matches);
    if (!best) return;

    if (ref.isPhrase(best.pos)) {
      if (best.score >= 6 && !this.tracker.active) {
        this.phrase = ref.phraseNames[ref.ayahNumber[ref.ayahAt(best.pos)] - 1];
        this.phraseUntil = this.time + 2.5;
        this.tentative = -1;
      }
      return;
    }

    if (!this.tracker.active) {
      const rival = this.rivalScore(matches, best);
      const evidence = strength(best);
      const perSound = density(best);
      const lead = evidence - rival;
      // Rougher pronunciation needs either more sounds or a clearer lead.
      const rough = perSound < 0.75 && lead < 3.2;
      if (
        evidence >= tuning.lockScore + (rough ? 3 : 0) &&
        perSound >= tuning.lockDensity &&
        lead >= tuning.lockMargin
      ) {
        this.seatFromHistory(best, "start");
      } else {
        this.tentative = strength(best) >= 5.5 ? this.representative(matches) : -1;
      }
      return;
    }

    // Does the whole-Quran search disagree with the tracker?
    const [lo, hi] = this.tracker.window;
    const pos = this.tracker.pos;
    const own = alignSuffix(ref, this.history, Math.max(lo, pos - 110), Math.min(hi, pos + 12));
    const ownStrength = strength(own);
    this.lost = ownStrength < 3 && this.history.length > 12;
    if (this.disagreeing >= tuning.releaseAfter) {
      this.release();
      return;
    }
    const foreign = this.preferred(matches, pos);
    const near = foreign && Math.abs(foreign.pos - pos) < 40;
    // Nearby text is the tracker's job: it knows about repeats and returns,
    // which this search does not. Step in there only when it is struggling.
    const inWindow = !!foreign && foreign.pos >= lo && foreign.pos < hi;
    const strong =
      foreign &&
      !near &&
      (!inWindow || this.tracker.quality < 0.5) &&
      strength(foreign) >= tuning.moveScore &&
      density(foreign) >= tuning.lockDensity &&
      strength(foreign) - ownStrength >= tuning.moveMargin;
    if (!strong) {
      this.moveVotes = 0;
      return;
    }
    const advance = foreign.pos - this.moveTarget;
    this.moveVotes = this.moveVotes && advance >= -4 && advance < 40 ? this.moveVotes + 1 : 1;
    this.moveTarget = foreign.pos;
    const rival = this.rivalScore(matches, foreign);
    if (
      this.moveVotes >= tuning.moveVotes &&
      (inWindow || strength(foreign) - rival >= tuning.lockMargin * 0.7)
    )
      this.seatFromHistory(foreign, "relocate");
  }

  /**
   * While several places still match, show the most natural one. A basmala
   * heard on its own belongs to al-Fatihah until the next words say otherwise.
   */
  private representative(matches: Match[]): number {
    const top = matches[0];
    if (this.ref.ayahNumber[this.ref.ayahAt(top.pos)] !== 0) return top.pos;
    const offset = top.pos - this.ref.ayahStart[this.ref.ayahAt(top.pos)];
    return this.ref.ayahStart[0] + offset;
  }

  /** Identical wording occurs in many ayahs: prefer the one closest to us. */
  private preferred(matches: Match[], pos: number): Match | undefined {
    const top = strength(matches[0]);
    let pick: Match | undefined;
    let pickCost = Infinity;
    for (const m of matches) {
      if (strength(m) < top - 0.6) break;
      if (this.ref.isPhrase(m.pos)) continue;
      const d = m.pos - pos;
      const cost = d >= 0 ? d : -d * 1.5;
      if (cost < pickCost) {
        pick = m;
        pickCost = cost;
      }
    }
    return pick;
  }

  private rivalScore(matches: Match[], best: Match): number {
    let rival = 0;
    for (const m of matches) {
      if (m === best) continue;
      if (Math.abs(m.pos - best.pos) < 60) continue;
      if (this.ref.isPhrase(m.pos)) continue;
      rival = Math.max(rival, strength(m));
    }
    return rival;
  }

  private seatFromHistory(m: Match, kind: Movement["kind"]) {
    this.tracker.seat(m.pos, Math.min(0.95, 0.45 + strength(m) / 40));
    this.last = null;
    this.tentative = -1;
    this.moveVotes = 0;
    this.lost = false;
    this.disagreeing = 0;
    this.phrase = null;
    const target = m.pos;
    if (kind === "relocate" && this.shown >= 0) {
      const gap = this.ref.ayahAt(target) - this.ref.ayahAt(this.shown);
      if (gap < 0 && gap > -12) kind = "backward";
      else if (gap > 0 && gap < 12) kind = "skip";
    }
    this.commit(target, kind);
  }

  /**
   * The audio no longer matches any text nearby (talking, a different source).
   * Stop following, keep the last position on screen as unconfirmed.
   */
  private release() {
    this.readyPos = -1;
    this.tentative = this.shown;
    this.tracker.clear();
    this.last = null;
    this.disagreeing = 0;
    this.moveVotes = 0;
    this.lost = false;
    this.history = this.history.slice(-8);
    this.passageConfidence = 0;
  }

  private publish(matches: Match[]) {
    if (!matches.length) {
      this.candidates = [];
      this.passageConfidence *= 0.9;
      return;
    }
    const top = matches.slice(0, 12);
    const seen = new Set<number>();
    const list: PassageCandidate[] = [];
    let total = 0;
    const best100 = strength(matches[0]);
    for (const m of top) {
      if (this.ref.isPhrase(m.pos)) continue;
      let a = this.ref.ayahAt(m.pos);
      if (this.ref.ayahNumber[a] === 0 && !this.tracker.active) a = 0;
      if (strength(m) < 4 || seen.has(a)) continue;
      seen.add(a);
      const weight = Math.exp((strength(m) - best100) / 1.4);
      total += weight;
      const shown = this.ref.refAt(m.pos);
      if (a === 0) Object.assign(shown, { surah: 1, ayah: 1 });
      list.push({ ...shown, score: strength(m), probability: weight });
    }
    for (const c of list) c.probability /= total || 1;
    this.candidates = list.slice(0, 5);
    if (!list.length) {
      this.passageConfidence *= 0.9;
      return;
    }
    // Evidence amount × uniqueness.
    const amount = logistic((best100 - 7) / 1.8);
    if (!this.tracker.active) this.passageConfidence = amount * list[0].probability;
  }

  // ---- output ---------------------------------------------------------------

  private snapshot(): EngineSnapshot {
    const { ref } = this;
    const active = this.tracker.active;
    const quality = this.tracker.quality;
    if (this.phrase && this.time > this.phraseUntil) this.phrase = null;
    if (active) {
      const target = this.lost ? 0.25 : logistic((quality - 0.45) * 9);
      this.passageConfidence += 0.2 * (target - this.passageConfidence);
    }
    const lead = this.last?.lead ?? 1.5;
    const word = active ? logistic((quality - 0.5) * 7) * logistic(lead * 1.3) : 0;
    const uncertain = active && (this.lost || quality < 0.42);

    let phase: SessionPhase;
    const voice = this.session.state;
    if (voice === "ended") phase = "ended";
    else if (voice === "waiting") phase = "listening";
    else if (voice === "pause") phase = "pause";
    else if (!active) phase = "identifying";
    else phase = uncertain ? "uncertain" : "aligning";

    return {
      time: this.time,
      phase,
      passage: active
        ? "confirmed"
        : this.tentative >= 0
          ? "candidate"
          : voice === "waiting"
            ? "none"
            : "searching",
      position: active && this.shown >= 0 ? ref.refAt(this.shown) : null,
      ready: active && this.readyPos >= 0 ? ref.refAt(this.readyPos) : null,
      tentative: !active && this.tentative >= 0 ? ref.refAt(this.tentative) : null,
      candidates: this.candidates,
      confidence: {
        passage: this.passageConfidence,
        ayah: active
          ? Math.min(1, this.passageConfidence * (0.75 + 0.25 * logistic(lead)))
          : 0,
        word,
      },
      movement: this.movement,
      phrase: this.phrase,
      sounds: this.sounds,
      soundsRecent: this.recent.length,
      silence: this.session.silence,
      pauseTolerance: this.session.tolerance,
    };
  }
}
