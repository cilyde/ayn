import type { Metadata } from "next";
import Link from "next/link";
import { AynMark, Wordmark } from "@/components/brand";
import { getValidation } from "@/server/queries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "How it works and accuracy" };

type Metrics = Record<string, number | null>;

const percent = (v: number | null | undefined) => (v == null ? "–" : `${(v * 100).toFixed(1)}%`);
const seconds = (v: number | null | undefined) => (v == null ? "–" : `${v.toFixed(1)} s`);

export default async function AccuracyPage() {
  const { runs, reciters } = await getValidation();
  const recitation = runs.filter((r) => r.metrics.identified != null);
  const find = (id: string): Metrics => runs.find((r) => r.id === id)?.metrics ?? {};
  const speech = find("speech");
  const movement = runs.filter((r) => r.metrics.word != null);
  const indexed = reciters.filter((r) => r.indexed);
  const measured = runs[0]?.measuredAt;

  return (
    <main className="mx-auto max-w-4xl px-5 pb-[calc(6rem+var(--safe-bottom))] pt-[calc(1.5rem+var(--safe-top))]">
      <Link className="brand w-fit" href="/" aria-label="Ayn (أَيْنَ), back to reciting">
        <AynMark size={30} />
        <span className="brand-name !block">
          <Wordmark />
        </span>
      </Link>
      <h1 className="display mt-8 text-4xl sm:text-6xl">How accurate is it?</h1>
      <p className="mt-5 max-w-2xl text-pretty text-xl text-[var(--ink-soft)]">
        These results come from recordings that were kept apart from the ones used to tune
        Ayn. None of them were used to build it.
        {measured && ` Measured ${measured.toLocaleDateString("en-GB", { dateStyle: "long" })}.`}
      </p>

      <section className="mt-10">
        <h2 className="display text-3xl">Finding your place</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[42rem] text-start tabular-nums">
            <thead>
              <tr className="border-b border-[var(--gold)] text-start">
                <th className="py-2 pe-4 text-start">Recordings</th>
                <th className="py-2 pe-4 text-end">Clips</th>
                <th className="py-2 pe-4 text-end">Correct ayah</th>
                <th className="py-2 pe-4 text-end">Several fit</th>
                <th className="py-2 pe-4 text-end">Wrong place shown</th>
                <th className="py-2 text-end">Typical time</th>
              </tr>
            </thead>
            <tbody>
              {recitation.map((r) => (
                <tr key={r.id} className="border-b border-[var(--line)] align-top">
                  <th scope="row" className="py-3 pe-4 text-start font-normal">
                    <span className="block font-bold">{r.title}</span>
                    <span className="block max-w-sm text-[var(--ink-soft)]">{r.description}</span>
                  </th>
                  <td className="py-3 pe-4 text-end">{r.clips}</td>
                  <td className="py-3 pe-4 text-end font-bold">{percent(r.metrics.identified)}</td>
                  <td className="py-3 pe-4 text-end">{percent(r.metrics.ambiguous)}</td>
                  <td className="py-3 pe-4 text-end">{percent(r.metrics.wrong)}</td>
                  <td className="py-3 text-end">{seconds(r.metrics.latency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 max-w-2xl text-[var(--ink-soft)]">
          &ldquo;Several fit&rdquo; means the recited words occur in more than one ayah. The correct
          one was listed, and Ayn waits for more instead of guessing.
          &ldquo;Wrong place shown&rdquo; counts clips where a wrong ayah was on screen for about a
          second or more, even if it was corrected later. Time is counted from the
          start of the recording, including any opening silence.
        </p>
      </section>

      <section className="mt-12">
        <h2 className="display text-3xl">Following each word</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[46rem] tabular-nums">
            <thead>
              <tr className="border-b border-[var(--gold)]">
                <th className="py-2 pe-4 text-start">Recitation</th>
                <th className="py-2 pe-4 text-end">Clips</th>
                <th className="py-2 pe-4 text-end">Exact word</th>
                <th className="py-2 pe-4 text-end">Within one word</th>
                <th className="py-2 pe-4 text-end">Returns noticed</th>
                <th className="py-2 pe-4 text-end">Time to mark a word</th>
                <th className="py-2 text-end">Time to notice a return</th>
              </tr>
            </thead>
            <tbody>
              {movement.map((r) => (
                <tr key={r.id} className="border-b border-[var(--line)] align-top">
                  <th scope="row" className="py-3 pe-4 text-start font-normal">
                    <span className="block font-bold">{r.title}</span>
                    <span className="block max-w-sm text-[var(--ink-soft)]">{r.description}</span>
                  </th>
                  <td className="py-3 pe-4 text-end">{r.clips}</td>
                  <td className="py-3 pe-4 text-end font-bold">{percent(r.metrics.word)}</td>
                  <td className="py-3 pe-4 text-end">{percent(r.metrics.wordNear)}</td>
                  <td className="py-3 pe-4 text-end">{percent(r.metrics.jumps)}</td>
                  <td className="py-3 pe-4 text-end">{seconds(r.metrics.markLatency)}</td>
                  <td className="py-3 text-end">{seconds(r.metrics.jumpLatency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 max-w-2xl text-[var(--ink-soft)]">
          Word timings come from matching a reference recording, and the position is checked three
          times a second. &ldquo;Exact word&rdquo; is strict: the mark has to be on that word at
          that instant. Marking time counts only words recited after the passage was found.
        </p>
      </section>

      <section className="mt-12 grid gap-10 sm:grid-cols-2">
        <div>
          <h2 className="display text-3xl">How quickly</h2>
          <p className="mt-3 max-w-md">
            A word is usually marked about a fifth of a second after you recite it. Ayn listens in
            about a third of a second at a time, so that is nearly as fast as possible. The
            highlight appears as soon as the sound is recognised.
          </p>
          <p className="mt-3 max-w-md">
            When a verse ends and you pause, the first word of the next verse is marked “ready” in
            about a third of a second and the page moves on to it, so you can start the next verse
            from a highlighted word. It is not a guess: the last sound of the verse must have been
            matched and you must have stopped, and it gives way at once if you go back or repeat.
          </p>
        </div>
        <div>
          <h2 className="display text-3xl">Ignoring ordinary speech</h2>
          <p className="mt-4 text-4xl font-bold tabular-nums text-[var(--emerald)]">
            {percent(speech.falseMatch)}
          </p>
          <p className="mt-1 text-[var(--ink-soft)]">
            of everyday Arabic speech clips were mistaken for a Quran passage at any moment.
          </p>
        </div>
      </section>

      <section className="mt-12">
        <h2 className="display text-3xl">How it finds your place</h2>
        <div className="mt-3 max-w-2xl space-y-3">
          <p>
            Ayn listens to the sounds you make, not written words. It matches short patterns of
            those sounds against the whole Quran, then checks the closest matches sound by sound.
          </p>
          <p>
            Once it finds the ayah, it follows each sound against the text so you can pause,
            repeat, go back, or skip ahead. The highlight only moves when it hears you, never on a
            timer.
          </p>
          {indexed.map((r) => (
            <p key={r.id}>
              The reference recording is {r.name}&rsquo;s recitation: {r.recordings.toLocaleString("en")}{" "}
              recordings, {r.hours.toFixed(1)} hours, {r.narration}. On average {percent(r.agreement)} of the
              expected sounds matched, which confirms both the audio and the text.
            </p>
          ))}
        </div>
      </section>

      <section className="mt-12">
        <h2 className="display text-3xl">The name</h2>
        <p className="mt-3 max-w-2xl">
          <span lang="ar" dir="rtl" className="font-[family-name:var(--arabic)] text-2xl">
            أَيْنَ
          </span>{" "}
          (ayn) is the Arabic word for <strong>“where”</strong> — the question you are really asking
          when you open the Quran to recite and cannot remember the reference. Ayn answers it from
          your voice, finds where you are, keeps that place through pauses and repeats, and never
          judges how you recite.
        </p>
      </section>

      <section className="mt-12">
        <h2 className="display text-3xl">Known limits</h2>
        <ul className="mt-3 max-w-2xl list-disc space-y-2 ps-5">
          <li>
            Ayn was built using public recitation collections. We tested it with reciters from
            outside its main collection, though some may have appeared in both.
          </li>
          <li>Only Hafs &apos;an Asim is supported. Other narrations may match poorly.</li>
          <li>
            Very short ayahs, and learners with uncertain pronunciation, are the most common misses.
            About one learner clip in five was not resolved. Children&rsquo;s voices have not been measured
            separately.
          </li>
          <li>
            Background noise and echo were added to clean recordings during testing. Real mosques
            and phones will vary.
          </li>
          <li>It follows recitation. It does not judge Tajweed or correct mistakes.</li>
        </ul>
      </section>
    </main>
  );
}
