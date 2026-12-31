import prisma from "@/lib/prisma";
import { origin } from "@/lib/auco/config";
import { readActor } from "@/lib/auco/draft";
import { resumeLegacyDraft } from "@/lib/auco/legacy-resume";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

export async function POST(request: Request, { params }: Context) {
  const { id } = await params;
  const fail = (status: number, code: string) => Response.json({ code }, { status, headers });
  if (request.method !== "POST" || !/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647 ||
      new URL(request.url).search || request.headers.has("transfer-encoding") ||
      (request.headers.get("content-length") ?? "0") !== "0") return fail(400, "AUCO_INPUT");
  const expectedOrigin = process.env.AUCO_PRODUCTION_ENABLED === "true" ? origin : new URL(request.url).origin;
  if (request.headers.get("origin") !== expectedOrigin ||
      (request.headers.get("sec-fetch-site") ?? "same-origin") !== "same-origin") return fail(403, "AUCO_FORBIDDEN");
  try {
    const actor = await readActor();
    const provider = await prisma.$transaction(tx => resumeLegacyDraft(tx, Number(id), actor));
    return Response.json({ provider }, { headers });
  } catch (err) {
    const reason = err instanceof Error ? err.message : "";
    if (reason === "AUCO_AUTH_REQUIRED") return fail(401, "AUTH_REQUIRED");
    if (reason === "AUCO_SELLER_SESSION_REQUIRED") return fail(403, "SELLER_SESSION_REQUIRED");
    if (reason === "AUCO_FORBIDDEN") return fail(403, "AUCO_FORBIDDEN");
    if (reason === "AUCO_BUSY") return fail(503, "AUCO_BUSY");
    return fail(503, "AUCO_RESUME_UNAVAILABLE");
  }
}
