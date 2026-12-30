import { getEngineAssets } from "@/server/queries";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await getEngineAssets(), {
    headers: { "cache-control": "public, max-age=3600" },
  });
}
