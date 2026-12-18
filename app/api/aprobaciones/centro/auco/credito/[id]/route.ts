import { analystCenterErrorResponse, analystCenterPrivateHeaders, analystCenterQuery, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { changeReissue, initialPdf, inspectAucoReissue, ReissueError, type ReissueAction } from "@/lib/auco/reissue";
import { origin } from "@/lib/auco/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

class DestinationError extends Error {
  constructor(message:string,readonly status:number){super(message);}
}
type Context = { params: Promise<{ id: string }> };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: analystCenterPrivateHeaders });

async function selected(request: Request, context: Context) {
  const actor = await requireAnalystCenterActor();
  analystCenterQuery(request, request.method === "GET" ? ["original"] : []);
  const { id } = await context.params;
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) throw new DestinationError("Solicitud inválida.", 400);
  return { id: Number(id), actor };
}

function failure(error: unknown) {
  if (error instanceof ReissueError) return json({ error: error.message }, 409);
  return error instanceof DestinationError ? json({ error: error.message }, error.status) : analystCenterErrorResponse(error);
}

export async function GET(request: Request, context: Context) {
  try {
    const { id, actor } = await selected(request, context);
    if (new URL(request.url).search) {
      if (new URL(request.url).search !== "?original=1") throw new DestinationError("Consulta inválida.",400);
      return new Response(new Uint8Array(await initialPdf(id)), { headers: { ...analystCenterPrivateHeaders,
        "Content-Type":"application/pdf", "Content-Disposition":'attachment; filename="folio-inicial.pdf"' } });
    }
    return json(await inspectAucoReissue(id, actor));
  } catch (error) { return failure(error); }
}

async function readEdit(request: Request):Promise<ReissueAction> {
  if (request.headers.get("origin") !== origin || ![null,"same-origin"].includes(request.headers.get("sec-fetch-site")))
    throw new DestinationError("Origen no permitido.", 403);
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") ||
      Number(request.headers.get("content-length")) > 4096) throw new DestinationError("Solicitud inválida.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) throw Error();
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body.proof !== "string" || !/^[a-f0-9]{64}$/.test(body.proof)) throw Error();
    if (body.action === "refresh" && Object.keys(body).length === 2) return { action:"refresh", proof:body.proof };
    if (body.action !== "send" || Object.keys(body).length !== 4 || body.confirmed !== true ||
        typeof body.reason !== "string" || /[\u0000-\u001f\u007f]/.test(body.reason)) throw Error();
    const reason = body.reason.trim().replace(/\s+/g," ");
    if (reason.length < 5 || reason.length > 500) throw Error();
    return { action:"send", proof:body.proof, reason, confirmed:true };
  } catch {
    throw new DestinationError("Confirma la autorización del cliente y escribe un motivo de 5 a 500 caracteres.", 400);
  } finally { await reader.cancel().catch(() => {}); }
}

export async function POST(request: Request, context: Context) {
  try {
    const { id, actor } = await selected(request, context);
    const edit = await readEdit(request);
    return json(await changeReissue(id, actor, edit));
  } catch (error) { return failure(error); }
}
