import { analystCenterErrorResponse, analystCenterPrivateHeaders, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { origin } from "@/lib/auco/config";
import { FolioRedirectError, inspectAucoFolioRedirect, redirectAucoFolio } from "@/lib/auco/folio-redirect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
const maxBodyBytes = 192;
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: analystCenterPrivateHeaders });
const invalid = () => new FolioRedirectError("Confirma la solicitud y el WhatsApp autorizado antes de cambiar el destino del folio.", 400);

async function selected(request: Request, context: Context) {
  const actor = await requireAnalystCenterActor();
  const url = new URL(request.url);
  const { id } = await context.params;
  if (url.search || url.hash || url.href.endsWith("?") || !/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) throw invalid();
  return { id: Number(id), actorId: actor.id };
}

function failure(error: unknown) {
  return error instanceof FolioRedirectError
    ? json({ ok: false, error: error.message }, error.status)
    : analystCenterErrorResponse(error);
}

async function confirmedDestination(request: Request) {
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") ||
      Number(request.headers.get("content-length")) > maxBodyBytes) throw invalid();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBodyBytes) throw invalid();
      chunks.push(value);
    }
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!data || Object.keys(data).length !== 4 || data.confirm !== true || data.sameCustomer !== true ||
        typeof data.proof !== "string" || !/^\d{13}\.[a-f0-9]{64}$/.test(data.proof) ||
        typeof data.phone !== "string" || !/^3\d{9}$/.test(data.phone)) throw invalid();
    return { proof: data.proof as string, phone: data.phone as string };
  } catch {
    throw invalid();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function GET(request: Request, context: Context) {
  try {
    const { id, actorId } = await selected(request, context);
    const offer = await inspectAucoFolioRedirect(id, actorId);
    return json(offer.available
      ? { available: true, suffix: offer.suffix, proof: offer.proof }
      : { available: false, reason: offer.reason });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    const { id, actorId } = await selected(request, context);
    if (request.headers.get("origin") !== origin || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) {
      throw new FolioRedirectError("Origen no permitido.", 403);
    }
    const { proof, phone } = await confirmedDestination(request);
    const { state, message } = await redirectAucoFolio(id, actorId, proof, phone);
    return json({ state, message });
  } catch (error) { return failure(error); }
}
