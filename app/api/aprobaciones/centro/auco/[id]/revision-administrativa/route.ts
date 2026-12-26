import { isFinserPayCentralAlly } from "@/lib/aliados";
import { analystCenterErrorResponse, analystCenterPrivateHeaders, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { getNominalApprovalWorkspaceSessionUser } from "@/lib/auth";
import { origin } from "@/lib/auco/config";
import { confirmAucoAdministrativeReview, inspectAucoAdministrativeReview } from "@/lib/auco/admin-face-review";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { isAdminRole } from "@/lib/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
const maxBodyBytes = 4096;
const json = (data: unknown) => Response.json(data, { headers: analystCenterPrivateHeaders });
const invalid = () => new CreditApprovalError("INVALID_REQUEST", "Confirma la aprobación manual de AUCO e indica el motivo de tu decisión.", 400);

async function selected(request: Request, { params }: Context) {
  const actor = await requireAnalystCenterActor();
  const user = await getNominalApprovalWorkspaceSessionUser();
  if (!user || user.id !== actor.id || !isAdminRole(user.rolNombre) || !isFinserPayCentralAlly(user.aliadoAccesoCodigo)) {
    throw new CreditApprovalError("FORBIDDEN", "Esta revisión requiere una cuenta de Administración Central.", 403);
  }
  const url = new URL(request.url);
  const { id } = await params;
  if (url.search || url.hash || url.href.endsWith("?") || !/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) throw invalid();
  return { id: Number(id), actorId: actor.id };
}

async function confirmation(request: Request) {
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
    if (!data || typeof data !== "object" || Array.isArray(data) ||
        ![4, 5, 6].includes(Object.keys(data).length) ||
        (Object.keys(data).length >= 5 && data.guardianAcknowledged !== true) ||
        (Object.keys(data).length === 4 && data.guardianAcknowledged !== undefined) ||
        (Object.keys(data).length === 6 && data.guardianPortalAcknowledged !== true) ||
        (Object.keys(data).length < 6 && data.guardianPortalAcknowledged !== undefined) ||
        data.confirm !== true || typeof data.proof !== "string" || !/^\d{13}\.[a-f0-9]{64}$/.test(data.proof) ||
        typeof data.portalCode !== "string" || !/^[a-zA-Z0-9_-]{16}$/.test(data.portalCode) ||
        typeof data.reason !== "string") throw invalid();
    const reason = data.reason.trim();
    if (reason.length < 8 || reason.length > 500) throw invalid();
    return { proof: data.proof as string, portalCode: data.portalCode as string, reason,
      guardianAcknowledged: data.guardianAcknowledged === true,
      guardianPortalAcknowledged: data.guardianPortalAcknowledged === true };
  } catch {
    throw invalid();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function GET(request: Request, context: Context) {
  try {
    const { id, actorId } = await selected(request, context);
    const offer = await inspectAucoAdministrativeReview(id, actorId);
    return json(offer.available ? {
      available: true, suffix: offer.suffix, proof: offer.proof,
      ...(offer.guardianReview === true ? { guardianReview: true } : {}),
      ...(offer.guardianPortalReview === true ? { guardianPortalReview: true } : {}),
      ...(offer.centralPortalReview === true ? { centralPortalReview: true } : {}),
      ...(offer.signatureChannel === "email" ? { signatureChannel: "email" } : {}),
    } : { available: false });
  } catch (error) { return analystCenterErrorResponse(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    const { id, actorId } = await selected(request, context);
    if (request.headers.get("origin") !== origin || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) {
      throw new CreditApprovalError("INVALID_ORIGIN", "Origen no permitido.", 403);
    }
    const { proof, portalCode, reason, guardianAcknowledged, guardianPortalAcknowledged } = await confirmation(request);
    const result = await confirmAucoAdministrativeReview(id, actorId, proof, portalCode, reason,
      ...(guardianPortalAcknowledged ? [true, true] as const : guardianAcknowledged ? [true] as const : []));
    return json({ state: result.state });
  } catch (error) { return analystCenterErrorResponse(error); }
}
