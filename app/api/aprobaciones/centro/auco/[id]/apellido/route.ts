import { analystCenterErrorResponse, analystCenterPrivateHeaders, analystCenterQuery, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { approveAnalystSurname, inspectAnalystSurname, SurnameReviewError } from "@/lib/auco/analyst-surname";
import { origin } from "@/lib/auco/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: analystCenterPrivateHeaders });

async function selected(request: Request, context: Context) {
  const actor = await requireAnalystCenterActor();
  analystCenterQuery(request, []);
  const { id } = await context.params;
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) throw new SurnameReviewError("Solicitud inválida.", 400);
  return { id: Number(id), actor: actor.id };
}

function failure(error: unknown) {
  return error instanceof SurnameReviewError ? json({ error: error.message }, error.status) : analystCenterErrorResponse(error);
}

export async function GET(request: Request, context: Context) {
  try {
    const { id, actor } = await selected(request, context);
    return json(await inspectAnalystSurname(id, actor));
  } catch (error) { return failure(error); }
}

async function readDecision(request: Request) {
  if (request.headers.get("origin") !== origin || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) {
    throw new SurnameReviewError("Origen no permitido.", 403);
  }
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") ||
      Number(request.headers.get("content-length")) > 1024) throw new SurnameReviewError("Solicitud inválida.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1024) throw Error();
      chunks.push(value);
    }
    const body = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!body || Object.keys(body).length !== 3 || body.confirmed !== true ||
        typeof body.surname !== "string" || typeof body.proof !== "string") throw Error();
    return { confirmed: true as const, surname: body.surname as string, proof: body.proof as string };
  } catch {
    throw new SurnameReviewError("Escribe los apellidos y confirma que cotejaste el documento original.", 400);
  } finally { await reader.cancel().catch(() => {}); }
}

export async function POST(request: Request, context: Context) {
  try {
    const { id, actor } = await selected(request, context);
    return json(await approveAnalystSurname(id, actor, await readDecision(request)));
  } catch (error) { return failure(error); }
}
