import { analystCenterErrorResponse, analystCenterPrivateHeaders, analystCenterQuery, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { origin } from "@/lib/auco/config";
import { recheckAucoReview } from "@/lib/auco/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: analystCenterPrivateHeaders });

async function confirmed(request: Request) {
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") ||
      Number(request.headers.get("content-length")) > 128) return false;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > 128) return false;
      chunks.push(part.value);
    }
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    return value?.confirm === true && Object.keys(value).length === 1;
  } catch { return false; }
  finally { await reader.cancel().catch(() => {}); }
}

export async function POST(request: Request, context: Context) {
  try {
    const actor = await requireAnalystCenterActor();
    if (request.headers.get("origin") !== origin || ![null,"same-origin"].includes(request.headers.get("sec-fetch-site"))) {
      return json({ error: "Origen no permitido." }, 403);
    }
    analystCenterQuery(request, []);
    const { id } = await context.params;
    if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647 || !await confirmed(request)) {
      return json({ error: "Confirma la solicitud que vas a revalidar." }, 400);
    }
    return json(await recheckAucoReview(Number(id), actor.id));
  } catch (error) {
    if (error instanceof Error && ["AUCO_DRAFT","AUCO_CONFLICT","AUCO_ACCESS"].includes(error.message)) {
      return json({ error: "Cambió la solicitud o ya está en trámite. Actualiza el estado antes de continuar." }, 409);
    }
    return analystCenterErrorResponse(error);
  }
}
