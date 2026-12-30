import { Companion } from "@/components/companion";
import { listReciters, listSurahs, listTranslationSources } from "@/server/queries";

export const dynamic = "force-dynamic";

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ surah?: string; ayah?: string }>;
}) {
  const [params, surahs, sources, reciters] = await Promise.all([
    searchParams,
    listSurahs(),
    listTranslationSources(),
    listReciters(),
  ]);
  const surah = surahs.find((s) => s.id === Number(params.surah));
  const ayah = Number(params.ayah ?? 1);
  const initial = surah
    ? {
        surah: surah.id,
        ayah: Number.isInteger(ayah) && ayah >= 1 && ayah <= surah.ayahCount ? ayah : 1,
      }
    : null;
  return (
    <Companion
      surahs={surahs}
      sources={sources}
      // Reciters whose audio feeds the index would make the test too easy.
      reciters={reciters.filter((r) => !r.indexed)}
      initial={initial}
    />
  );
}
