import { handleAuco } from "@/lib/auco/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request:Request) {
  return handleAuco(request);
}
