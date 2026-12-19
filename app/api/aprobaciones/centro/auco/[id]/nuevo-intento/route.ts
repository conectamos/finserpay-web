import {
  analystCenterErrorResponse,
  analystCenterPrivateHeaders,
  requireAnalystCenterActor,
} from "@/lib/analyst-center-http";
import { origin } from "@/lib/auco/config";
import { inspectAucoFaceRestart, restartAucoFace } from "@/lib/auco/face-restart";
import { CreditApprovalError } from "@/lib/credit-approval-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const json = (value: unknown) => Response.json(value, { headers: analystCenterPrivateHeaders });
const invalid = () => new CreditApprovalError(
  "INVALID_REQUEST", "Confirma la solicitud y el destino antes de enviar otro intento.", 400,
);

async function requestTarget(request: Request, context: Context) {
  const url = new URL(request.url);
  if (url.hash || url.href.endsWith("?") || (url.search && url.search !== "?etapa=firma")) throw invalid();
  const { id } = await context.params;
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) throw invalid();
  return { id: Number(id), signature: url.search === "?etapa=firma" };
}

async function readProof(request: Request): Promise<string> {
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") ||
      Number(request.headers.get("content-length")) > 192) throw invalid();
  const reader = request.body.getReader();
  const buffers: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 192) throw invalid();
      buffers.push(part.value);
    }
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(buffers)));
    if (data?.confirm !== true || typeof data.proof !== "string" ||
        !/^\d{13}\.[a-f0-9]{64}$/.test(data.proof) || Object.keys(data).length !== 2) throw invalid();
    return data.proof;
  } catch {
    throw invalid();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function GET(request: Request, context: Context) {
  try {
    const actor = await requireAnalystCenterActor();
    const { id, signature } = await requestTarget(request, context);
    if (signature) {
      const { inspectAucoSignatureReminder } = await import("@/lib/auco/signature-reminder");
      return json(await inspectAucoSignatureReminder(id, actor.id));
    }
    return json(await inspectAucoFaceRestart(id, actor.id));
  } catch (error) {
    return analystCenterErrorResponse(error);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const actor = await requireAnalystCenterActor();
    if (request.headers.get("origin") !== origin || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) {
      throw new CreditApprovalError("INVALID_ORIGIN", "Origen no permitido.", 403);
    }
    const { id, signature } = await requestTarget(request, context);
    const proof = await readProof(request);
    if (signature) {
      const { sendAucoSignatureReminder } = await import("@/lib/auco/signature-reminder");
      return json(await sendAucoSignatureReminder(id, actor.id, proof));
    }
    return json(await restartAucoFace(id, actor.id, proof));
  } catch (error) {
    return analystCenterErrorResponse(error);
  }
}
