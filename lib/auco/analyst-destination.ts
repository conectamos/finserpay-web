import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import prisma from "@/lib/prisma";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { createAucoCreditClient } from "./client";
import { productionAucoEnabled, productionKeys } from "./config";
import { prepare } from "./draft";
import { AUCO_FACE_RESERVATION_LIMIT, aucoFaceLimitMessage, aucoFaceReservationCountSql, hasAlerts, lockAucoNotices, writeReceipt } from "./evidence";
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
  if (row.state === "READY") return row.faceReservations === 0 && !receipt && !row.faceHash;
  return row.state === "FACE_PENDING" && row.revision === 2 && row.faceReservations === 1 &&
    receipt?.channel === "whatsapp" && !!receipt.contactAuthorizedAt &&
    (!receipt.signatureDelivery || matchesEmailSignatureDelivery(row,receipt)) &&
    !!receipt.face && digest("veriface:" + receipt.face) === row.faceHash && !receipt.folioRedirect && !receipt.faceRestart &&
    receipt.documentNumber === row.clienteDocumento && !receipt.destination?.approvedReconciliation &&
    !receipt.identityAt && !receipt.identityRejection && !receipt.finalFace && !receipt.manualFace && !receipt.administrativeFace &&
    !receipt.surnameReview && !receipt.portalFace && !receipt.partialFace &&
    !receipt.signature && !receipt.verifyingSince && !receipt.original &&
    !receipt.signed && receipt.fingerprint === fingerprint(row) && Date.now() < receipt.startedAt + 86400000;
}

const started = "La invitación ya se usó o AUCO no ha confirmado que esté libre. Abre Gestionar firma para revisar los intentos y las opciones de recuperación.";

async function unusedInvitation(api: ReturnType<typeof createAucoCreditClient>, row: Selected, prior: Receipt, phone: string) {
  if (!prior.face || !prior.contactAuthorizedAt || prior.contactAuthorizedAt < prior.startedAt || prior.contactAuthorizedAt > Date.now()) return false;
  const live = await api.getFace({ reference: prior.destination?.reference ?? row.processUuid,
    name: prior.fullName, documentNumber: prior.documentNumber, channel: "whatsapp", phone, code: prior.face });
  return live.status === "INPROGRESS" && "unused" in live && live.unused === true;
}

function current(row: Selected) {
  const receipt = row.sealed ? openReceipt(row) : undefined;
  const digits = (row.payload as Record<string,unknown>)?.clienteTelefono;
  const phone = receipt?.destination?.phone ?? receipt?.phone ?? ("+57" + String(digits ?? ""));
  const eligible = canReplace(row, receipt) && /^\+573\d{9}$/.test(phone);
  return { receipt, phone, eligible };
}

export async function analystDestination(id: number, actor: number, initialOnly=false) {
  if (!productionAucoEnabled() || !productionKeys().whatsapp) return { available: false };
  const row = await selected(id);
  if (!row || (initialOnly && row.state!=="READY") || !["READY","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED","SIGN_PENDING"].includes(row.state))
    return { available: false };
  const { phone, eligible, receipt } = current(row);
  const canSend = eligible && !await hasAlerts(prisma, row);
  if (canSend && receipt && !await unusedInvitation(createAucoCreditClient(productionKeys()), row, receipt, phone)) {
    return { available: true, state: row.state, canSend: false, suffix: phone.slice(-4), proof: "", reason: started };
  }
  const reason = row.faceReservations >= AUCO_FACE_RESERVATION_LIMIT ? aucoFaceLimitMessage : row.state.startsWith("SIGN") || row.state === "FACE_APPROVED"
    ? "La identidad ya avanzó. Revisa la firma en curso antes de solicitar otro envío."
    : blocked;
  return { available: true, state: row.state, canSend, suffix: eligible ? phone.slice(-4) : "",
    signatureChannel: receipt?.signatureDelivery ? "email" : "whatsapp",
    proof: canSend ? proofFor(row, actor, phone) : "", reason: canSend ? undefined : reason };
}

export async function sendAnalystDestination(id: number, actor: number, edit: Edit) {
  const keys = productionKeys();
  if (!productionAucoEnabled() || !keys.whatsapp || !Number.isSafeInteger(actor) || actor <= 0) throw new DestinationError(blocked, 403);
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
    if (prior && !await unusedInvitation(api, row, prior, before)) throw new DestinationError(started);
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
      ...(prior?.face && row.faceHash && row.sealed ? { faceRestart: {
        actorId: actor, at, previousFaceHash: row.faceHash, previousSealed: row.sealed, previousRevision: row.revision,
        previousReference: prior.destination?.reference ?? row.processUuid,
        invitation: { kind: "UNUSED" as const, digest: digest(JSON.stringify(["auco-untouched", row.faceHash, before, edit.proof])),
          reason: "El cliente autorizó cambiar el WhatsApp antes de iniciar las capturas." },
      } } : {}) };
    const reserved = await prisma.$transaction(async tx => {
      await lockAucoNotices(tx, [row.faceHash]);
      const [open] = await tx.$queryRawUnsafe<{id:number}[]>(`
        SELECT d.id FROM public."CreditoBorrador" d WHERE d.id=$1 AND d.estado='ABIERTO' AND d."creditoId" IS NULL
          AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()
          AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE "processHash"=$2::text)
        FOR UPDATE`, row.draftId, row.faceHash);
      if (!open) throw new DestinationError(changed);
      return writeReceipt(tx, row, "FACE_RESERVED", receipt);
    });
    try {
      if (prior && (!await unusedInvitation(api, row, prior, before) ||
          await hasAlerts(prisma, reserved, receipt.faceRestart))) throw new DestinationError(changed);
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
