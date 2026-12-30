import { getSurah } from "@/server/queries";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const source = Number(new URL(request.url).searchParams.get("translation") ?? 20);
  if (!Number.isInteger(id) || id < 1 || id > 114 || !Number.isInteger(source))
    return Response.json({ error: "Surah must be a number from 1 to 114." }, { status: 400 });
  const surah = await getSurah(id, source);
  if (!surah) return Response.json({ error: "Surah not found." }, { status: 404 });
  return Response.json(surah, { headers: { "cache-control": "public, max-age=86400" } });
}
