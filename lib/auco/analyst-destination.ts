import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import prisma from "@/lib/prisma";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { createAucoCreditClient } from "./client";
import { productionAucoEnabled, productionKeys } from "./config";
import { prepare } from "./draft";
import { AUCO_FACE_RESERVATION_LIMIT, aucoFaceLimitMessage, aucoFaceReservationCountSql, hasAlerts, writeReceipt } from "./evidence";
import { digest, fingerprint, matchesEmailSignatureDelivery, openReceipt, type Receipt, type Row } from "./record";
import { confirmOrganization } from "./server";

type Selected = Row & Parameters<typeof fingerprint>[0] & { faceReservations: number };
type Edit = { phone: string; proof: string };
const blocked = "No se puede cambiar el destino en este estado. Revisa la solicitud.";
const changed = "La solicitud cambió. Vuelve a buscarla antes de reenviar.";

export class DestinationError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

function proofFor(row: Selected, actor: number, phone: string) {
  const raw = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!raw) throw Error("AUCO_CONFIGURATION");
  return createHmac("sha256", Buffer.from(raw, "base64url"))
    .update(JSON.stringify(["auco-analyst-destination-v1", actor, row.draftId, row.processUuid,
      row.revision, row.state, phone, fingerprint(row)])).digest("hex");
}

async function selected(id: number) {
  const [row] = await prisma.$queryRawUnsafe<Selected[]>(`
    SELECT f."draftId", f."processUuid", f."creditoId", f."state", f."revision", f."completedAt",
           f."ticketHash", f."mobileHash", f."faceHash", f."docHash",
           CASE WHEN f."state" IN ('READY', 'FACE_PENDING') THEN f."sealed" END AS "sealed",
           d."id", d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d."imei", d."payload",
           ${aucoFaceReservationCountSql('f."draftId"')} AS "faceReservations"
    FROM public."AucoFactoryProcess" f JOIN public."CreditoBorrador" d ON d."id"=f."draftId"
    WHERE f."draftId"=$1 AND f."creditoId" IS NULL AND d."estado"='ABIERTO' AND d."creditoId" IS NULL
      AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()`, id);
  return row;
}

function canReplace(row: Selected, receipt?: Receipt) {
  if (row.faceReservations >= AUCO_FACE_RESERVATION_LIMIT || row.creditoId != null || row.completedAt || row.ticketHash || row.mobileHash || row.docHash) return false;
  if (row.state === "READY") return !receipt && !row.faceHash;
  return row.state === "FACE_PENDING" && receipt?.channel === "whatsapp" && !!receipt.contactAuthorizedAt &&
    (!receipt.signatureDelivery || matchesEmailSignatureDelivery(row,receipt)) &&
    !!receipt.face && !receipt.folioRedirect && !receipt.faceRestart?.ocrManualKey &&
    !receipt.faceRestart?.technicalBlockKey && !receipt.faceRestart?.expiredRenewal &&
    !receipt.faceRestart?.manualMismatch && !receipt.faceRestart?.mixedCapture && !receipt.identityAt &&
    !receipt.signature && !receipt.verifyingSince && !receipt.original &&
    !receipt.signed && receipt.fingerprint === fingerprint(row) && Date.now() < receipt.startedAt + 86400000;
}

function current(row: Selected) {
  const receipt = row.sealed ? openReceipt(row) : undefined;
  const digits = (row.payload as Record<string,unknown>)?.clienteTelefono;
  const phone = receipt?.destination?.phone ?? receipt?.phone ?? ("+57" + String(digits ?? ""));
  const eligible = canReplace(row, receipt) && /^\+573\d{9}$/.test(phone);
  return { receipt, phone, eligible };
}

export async function analystDestination(id: number, actor: number) {
  if (!productionAucoEnabled() || !productionKeys().whatsapp) return { available: false };
  const row = await selected(id);
  if (!row || !["READY","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED","SIGN_PENDING"].includes(row.state))
    return { available: false };
  const { phone, eligible } = current(row);
  const canSend = eligible && !await hasAlerts(prisma, row);
  const reason = row.faceReservations >= AUCO_FACE_RESERVATION_LIMIT ? aucoFaceLimitMessage : row.state.startsWith("SIGN") || row.state === "FACE_APPROVED"
    ? "La identidad ya avanzó. Revisa la firma en curso antes de solicitar otro envío."
    : blocked;
  return { available: true, state: row.state, canSend, suffix: eligible ? phone.slice(-4) : "",
    proof: canSend ? proofFor(row, actor, phone) : "", reason: canSend ? undefined : reason };
}

export async function sendAnalystDestination(id: number, actor: number, edit: Edit) {
  const keys = productionKeys();
  if (!keys.whatsapp || !Number.isSafeInteger(actor) || actor <= 0) throw new DestinationError(blocked, 403);
  if (!/^3\d{9}$/.test(edit.phone) || !/^[a-f0-9]{64}$/.test(edit.proof)) throw new DestinationError(changed, 400);
  const lock = await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw new DestinationError("Hay otra operación en curso. Consulta el estado antes de reenviar.");
  try {
    const row = await selected(id);
    if (!row) throw new DestinationError(changed);
    const { receipt: prior, phone: before, eligible } = current(row);
    if (!eligible || !timingSafeEqual(Buffer.from(proofFor(row, actor, before)), Buffer.from(edit.proof)) ||
        await hasAlerts(prisma, row)) throw new DestinationError(changed);
    const phone = "+57" + edit.phone;
    if (phone === before) throw new DestinationError("Escribe un celular diferente al destino actual.", 400);
    const api = createAucoCreditClient(keys);
    await confirmOrganization(keys);
    if (prior?.face) {
      const status = await api.getFace({ reference: prior.destination?.reference ?? row.processUuid,
        name: prior.fullName, documentNumber: prior.documentNumber, channel: "whatsapp", phone: before, code: prior.face });
      if (status.status !== "INPROGRESS" || !("unused" in status) || status.unused !== true)
        throw new DestinationError("AUCO no confirmó una invitación sin usar. Actualiza la validación antes de continuar.");
    }
    const draft = await prepare(id, prior);
    const { signer, snapshot } = draft;
    if (draft.fingerprint !== fingerprint(row) || (prior && (prior.phone !== signer.phone ||
        prior.documentNumber !== signer.identification || prior.fullName !== signer.name ||
        prior.email !== signer.email)) || await hasAlerts(prisma, row)) throw new DestinationError(changed);

    const at = Date.now();
    const changes = [...(prior?.destination?.changes ?? []), {
      at, analystId: actor, previousPhone: before, previousReference: prior?.destination?.reference ?? row.processUuid,
      previousActorId: prior?.actorId, previousContactAt: prior?.contactAuthorizedAt,
      previousFaceHash: row.faceHash ?? undefined,
    }];
    // One encrypted record per draft. Replace the provider correlation before sending.
    // An obsolete face can no longer unlock the folio, even if its webhook arrives late.
    const reference = randomUUID();
    const receipt: Receipt = { actorId: actor, channel: "whatsapp", startedAt: at, contactAuthorizedAt: at,
      fingerprint: draft.fingerprint, snapshot: prior?.snapshot ?? snapshot, phone: signer.phone,
      email: signer.email, fullName: signer.name, documentNumber: signer.identification,
      destination: { ...prior?.destination, phone, reference, changes },
      ...(prior?.signatureDelivery ? { signatureDelivery: prior.signatureDelivery } : {}),
      ...(prior?.faceRestart ? { faceRestart: prior.faceRestart } : {}) };
    const reserved = await writeReceipt(prisma, row, "FACE_RESERVED", receipt);
    try {
      const { code } = await api.createFace({ reference, name: signer.name, documentNumber: signer.identification,
        phone, channel: "whatsapp" });
      if (!code || changes.some(c => c.previousFaceHash === digest("veriface:" + code))) throw Error("AUCO_REPLAY");
      receipt.face = code;
    } catch {
      await writeReceipt(prisma, reserved, "REVIEW", receipt);
      throw new DestinationError("No se pudo confirmar el envío. No lo repitas. Revisa el proceso en AUCO.", 502);
    }
    await writeReceipt(prisma, reserved, "FACE_PENDING", receipt);
    return { sent: true, suffix: phone.slice(-4) };
  } finally { await lock.release(); }
}
