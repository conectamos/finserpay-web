import { isFinserPayCentralAlly } from "@/lib/aliados";
import {
  analystCenterErrorResponse,
  analystCenterPrivateHeaders,
  requireAnalystCenterActor,
} from "@/lib/analyst-center-http";
import { getNominalApprovalWorkspaceSessionUser } from "@/lib/auth";
import { origin } from "@/lib/auco/config";
import { inspectAucoFaceRestart, restartAucoFace } from "@/lib/auco/face-restart";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { isAdminRole, isApprovalAnalystRole } from "@/lib/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const json = (value: unknown) => Response.json(value, { headers: analystCenterPrivateHeaders });
const invalid = () => new CreditApprovalError(
  "INVALID_REQUEST", "Confirma la solicitud y el destino antes de enviar otro intento.", 400,
);

async function canReviewReplacement(actorId: number) {
  const user = await getNominalApprovalWorkspaceSessionUser();
  return !!user && user.id === actorId && isFinserPayCentralAlly(user.aliadoAccesoCodigo) &&
    (isAdminRole(user.rolNombre) || isApprovalAnalystRole(user.rolNombre));
}

async function requestTarget(request: Request, context: Context) {
  const url = new URL(request.url);
  if (url.hash || url.href.endsWith("?") || (url.search && url.search !== "?etapa=firma")) throw invalid();
  const { id } = await context.params;
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) throw invalid();
  return { id: Number(id), signature: url.search === "?etapa=firma" };
}

async function readConfirmation(request: Request, signature: boolean): Promise<{
  proof: string; alternatePhone?: string; confirmedFirstPaymentDate?: string; reason?: string;
}> {
  const maxBodyBytes=signature?192:4096;
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") ||
      Number(request.headers.get("content-length")) > maxBodyBytes) throw invalid();
  const reader = request.body.getReader();
  const buffers: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBodyBytes) throw invalid();
      buffers.push(part.value);
    }
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(buffers)));
    if (data?.confirm !== true || typeof data.proof !== "string" ||
        !/^\d{13}\.[a-f0-9]{64}$/.test(data.proof)) throw invalid();
    const count = Object.keys(data).length;
    if (typeof data.reason!=="string" && bytes>192) throw invalid();
    if (count === 2) return { proof: data.proof };
    if (!signature && (count === 3 || count === 5) && typeof data.reason === "string") {
      const reason=data.reason.trim();
      if(reason.length<8||reason.length>500||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(reason)) throw invalid();
      if (count === 3) return {proof:data.proof,reason};
      if (data.sameCustomer !== true || typeof data.alternatePhone !== "string" || !/^3\d{9}$/.test(data.alternatePhone)) throw invalid();
      return {proof:data.proof, reason, alternatePhone:data.alternatePhone};
    }
    if (!signature && count === 3 && typeof data.confirmedFirstPaymentDate === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(data.confirmedFirstPaymentDate)) {
      const day = new Date(`${data.confirmedFirstPaymentDate}T00:00:00.000Z`);
      if (Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === data.confirmedFirstPaymentDate) {
        return { proof: data.proof, confirmedFirstPaymentDate: data.confirmedFirstPaymentDate };
      }
    }
    if (signature || count !== 4 || data.sameCustomer !== true ||
        typeof data.alternatePhone !== "string" || !/^3\d{9}$/.test(data.alternatePhone)) throw invalid();
    return { proof: data.proof, alternatePhone: data.alternatePhone };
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
    return json(await inspectAucoFaceRestart(id, actor.id, await canReviewReplacement(actor.id)));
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
    const { proof, alternatePhone, confirmedFirstPaymentDate,reason } = await readConfirmation(request, signature);
    if (signature) {
      const { sendAucoSignatureReminder } = await import("@/lib/auco/signature-reminder");
      return json(await sendAucoSignatureReminder(id, actor.id, proof));
    }
    const nominal=await canReviewReplacement(actor.id);
    if (reason!==undefined) {
      if(!nominal) throw new CreditApprovalError("FORBIDDEN","Usa una cuenta personal de analista o de Administración Central.",403);
      return json(await restartAucoFace(id,actor.id,proof,alternatePhone,confirmedFirstPaymentDate,nominal,reason));
    }
    return json(await restartAucoFace(id, actor.id, proof, alternatePhone, confirmedFirstPaymentDate,nominal));
  } catch (error) {
    return analystCenterErrorResponse(error);
  }
}
