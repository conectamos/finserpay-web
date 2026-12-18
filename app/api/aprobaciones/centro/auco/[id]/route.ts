import { analystCenterErrorResponse, analystCenterPrivateHeaders, analystCenterQuery, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { analystDestination, DestinationError, sendAnalystDestination } from "@/lib/auco/analyst-destination";
import { origin } from "@/lib/auco/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: analystCenterPrivateHeaders });

async function selected(request: Request, context: Context) {
  const actor = await requireAnalystCenterActor();
  analystCenterQuery(request, []);
  const { id } = await context.params;
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) throw new DestinationError("Solicitud inválida.", 400);
  return { id: Number(id), actor: actor.id };
}

function failure(error: unknown) {
  return error instanceof DestinationError ? json({ error: error.message }, error.status) : analystCenterErrorResponse(error);
}

export async function GET(request: Request, context: Context) {
  try {
    const { id, actor } = await selected(request, context);
    return json(await analystDestination(id, actor));
  } catch (error) { return failure(error); }
}

async function readEdit(request: Request) {
  if (request.headers.get("origin") !== origin || ![null,"same-origin"].includes(request.headers.get("sec-fetch-site")))
    throw new DestinationError("Origen no permitido.", 403);
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") ||
      Number(request.headers.get("content-length")) > 512) throw new DestinationError("Solicitud inválida.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 512) throw Error();
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || Object.keys(body).length !== 3 || body.confirmed !== true ||
        typeof body.proof !== "string" || typeof body.phone !== "string" || !/^3\d{9}$/.test(body.phone)) throw Error();
    return { phone: body.phone as string, proof: body.proof as string };
  } catch {
    throw new DestinationError("Confirma el permiso del cliente y su celular de diez dígitos.", 400);
  } finally { await reader.cancel().catch(() => {}); }
}

export async function POST(request: Request, context: Context) {
  try {
    const { id, actor } = await selected(request, context);
    const edit = await readEdit(request);
    return json(await sendAnalystDestination(id, actor, edit));
  } catch (error) { return failure(error); }
}
