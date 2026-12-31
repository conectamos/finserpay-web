import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import prisma from "@/lib/prisma";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { type AucoCreditClient, createAucoCreditClient } from "./client";
import { productionAucoEnabled, productionKeys } from "./config";
import { prepare } from "./draft";
import { finalFaceNoticeAt, hasAlerts, hasPortalFaceNotice, lockAucoNotices, onlyTechnicalCaptureBlockSql, writeReceipt } from "./evidence";
import { originalIdentityProof } from "./original-identity";
import { digest, finalFaceNameParts, fingerprint, matchesAdministrativeFace, matchesFinalFace, matchesManualFace, matchesPortalFace, openReceipt, partialNameParts, sealReceipt, type Receipt, type Row } from "./record";
import { confirmOrganization } from "./server";

const proofWindow = 5 * 60_000;
const reminderInterval = 5 * 60_000;
const maxReminders = 3;
export const openDraft = `d."estado"='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL
  AND COALESCE(d."expiresAt", d."createdAt"+interval '15 days')>clock_timestamp()`;
const pending = (allowManualNotice:boolean) => `p."state"='SIGN_PENDING' AND p."creditoId" IS NULL AND p."completedAt" IS NULL
  AND p."faceHash" IS NOT NULL AND p."docHash" IS NOT NULL AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
  AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w
    WHERE w."processHash" IN (p."faceHash",p."docHash") AND
      ((w."needsReview" AND NOT (${allowManualNotice ? "TRUE" : "FALSE"}
        AND w."processHash"=p."faceHash" AND w.kind='veriface' AND w.status='VALIDATED' AND w.finished IS TRUE))
        OR (w."kind"='document' AND w."status" IN ('NOTIFICATION','FINISH'))))`;
type Selected = Row & Parameters<typeof fingerprint>[0] & { draftVersion: string; pendingManualFaceNotice: boolean };
const changed = () => new CreditApprovalError("AUCO_SIGNATURE_REMINDER_CONFLICT",
  "La firma cambió o ya no permite un recordatorio. Actualiza la solicitud.", 409);
const unavailable = (reason: string) => ({ available: false as const, reason });

function reminderLimit(reminder: Receipt["signatureReminder"]) {
  if (!reminder) return null;
  if (reminder.status !== "ACCEPTED" || !Number.isSafeInteger(reminder.at) || reminder.at <= 0 ||
      !Number.isSafeInteger(reminder.actorId) || reminder.actorId <= 0 ||
      !Number.isSafeInteger(reminder.count) || reminder.count < 1) {
    return "Hay un recordatorio sin confirmar. Consulta el envío en AUCO antes de continuar.";
  }
  if (reminder.count >= maxReminders) return "Ya se enviaron tres recordatorios para este folio.";
  if (Date.now() < reminder.at + reminderInterval) return "Espera cinco minutos desde el último recordatorio y actualiza la solicitud.";
  return null;
}

async function inspect(id: number, preview?: AucoCreditClient) {
  const invalid = unavailable("Consulta el estado de la firma. Solo se puede recordar un folio pendiente de firma por WhatsApp.");
  if (!productionAucoEnabled()) return invalid;
  const keys = productionKeys();
  if (!keys.whatsapp) return invalid;
  const [row] = await prisma.$queryRawUnsafe<Selected[]>(`
    SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei,
      d.payload, d.xmin::text AS "draftVersion",
      EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w
        WHERE w."processHash"=p."faceHash" AND w."needsReview") AS "pendingManualFaceNotice"
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND ${openDraft} AND ${pending(true)}`, id);
  if (!row?.sealed) return invalid;
  const receipt = openReceipt(row);
  if (receipt.signatureDelivery) return unavailable("El cliente debe completar la firma desde el correo electrónico registrado. Consulta el estado del mismo folio.");
  if (row.pendingManualFaceNotice && !receipt.administrativeFace) return invalid;
  if ((receipt.administrativeFace || receipt.faceRestart?.invitation || receipt.faceRestart?.technicalBlockKey || receipt.faceRestart?.additionalCapture ||
      receipt.faceRestart?.expiredRenewal || receipt.faceRestart?.manualMismatch || receipt.faceRestart?.mixedCapture || receipt.folioRedirect) &&
      await hasAlerts(prisma, row, receipt.faceRestart, receipt.folioRedirect, receipt.administrativeFace)) return invalid;
  if (receipt.reactivationRequest) return invalid;
  const reason = reminderLimit(receipt.signatureReminder);
  if (reason) return unavailable(reason);
  const checked = await verifyAucoWhatsappSigner(row, receipt, keys, preview);
  if (!checked.available) return checked;
  const { api, input, deadline, identityAt } = checked;
  const doc = await api.getDocument({ ...input, forReminder: true });
  if (doc.status !== "CREATED" || !["NOTIFICATION", "PENDING"].includes(doc.signerStatus)) return invalid;
  if (!doc.signerId) return unavailable("AUCO está asignando el firmante. Actualiza la solicitud en unos minutos.");
  const recipient = { code: input.code, signerId: doc.signerId, phone: input.phone, channel: "whatsapp" as const };
  const trail = await api.getRoadmap({ ...recipient, identityAt });
  if (!("canRemind" in trail) || !trail.canRemind || trail.signed || trail.review) return invalid;
  return { available: true as const, row, receipt, recipient, api, keys, deadline };
}

// Re-read the same face result, financing seal, signer and original PDF before
// either of the two operations that can notify the existing WhatsApp.
export async function verifyAucoWhatsappSigner(row: Selected, receipt: Receipt, keys: ReturnType<typeof productionKeys>, preview?: AucoCreditClient) {
  const id = row.draftId;
  const invalid = unavailable("No se confirmó la identidad vigente, el contacto o el folio original. Revisa el expediente.");
  const { original, signature, face, identityAt, startedAt, contactAuthorizedAt, surnameReview } = receipt;
  const deadline = startedAt + 86_400_000;
  const phone = receipt.destination?.phone ?? receipt.phone;
  const reference = receipt.destination?.reference ?? row.processUuid;
  if (receipt.channel !== "whatsapp" || !original || !signature || !face || receipt.signed || receipt.verifyingSince ||
      receipt.identityRejection || receipt.priorRejection || receipt.signatureTimeline ||
      !Number.isSafeInteger(receipt.actorId) || receipt.actorId <= 0 || !Number.isSafeInteger(startedAt) ||
      !contactAuthorizedAt || !Number.isSafeInteger(contactAuthorizedAt) || contactAuthorizedAt < startedAt ||
      !identityAt || !Number.isSafeInteger(identityAt) || identityAt < contactAuthorizedAt || identityAt > Date.now()+60_000 ||
      contactAuthorizedAt > Date.now() || Date.now() >= deadline || !/^\+573\d{9}$/.test(phone) ||
      receipt.documentNumber !== row.clienteDocumento || receipt.fingerprint !== fingerprint(row) ||
      digest(Buffer.from(original.bytes, "base64")) !== original.sha) return invalid;
  const draft = await prepare(id, receipt);
  const seal = readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
  if (!seal || seal.checksum !== readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum ||
      seal.snapshot.folio !== original.folio || seal.snapshot.documento !== receipt.documentNumber ||
      receipt.snapshot.aucoFolio !== original.folio || receipt.snapshot.clienteNombre !== receipt.fullName ||
      receipt.snapshot.clienteDocumento !== receipt.documentNumber || draft.fingerprint !== receipt.fingerprint ||
      draft.signer.identification !== receipt.documentNumber || draft.signer.name !== receipt.fullName ||
      draft.signer.email !== receipt.email || draft.signer.phone !== receipt.phone) return invalid;

  if (surnameReview) {
    if (surnameReview.approvedAt !== identityAt || !/^[a-f0-9]{64}$/.test(surnameReview.digest) ||
        !Number.isSafeInteger(surnameReview.sourceRevision) || surnameReview.sourceRevision < 1 ||
        surnameReview.sourceRevision >= row.revision || !Number.isSafeInteger(surnameReview.reviewedAt) ||
        surnameReview.reviewedAt < startedAt || surnameReview.reviewedAt >= deadline ||
        (surnameReview.reason !== undefined && (surnameReview.method !== "DATACREDITO" ||
          !["SELFIE_RETRY", "GIVEN_NAME_OCR", "SINGLE_NAME_OCR"].includes(surnameReview.reason) ||
          (surnameReview.reason === "SINGLE_NAME_OCR"
            ? (!Number.isSafeInteger(surnameReview.noticeAt) || await finalFaceNoticeAt(prisma, row) !== surnameReview.noticeAt)
            : surnameReview.registeredSurname !== surnameReview.readSurname)))) return invalid;
    if (surnameReview.method === "DATACREDITO") {
      const assessmentId = receipt.snapshot.dataCreditoAssessmentId;
      if ("actorId" in surnameReview || typeof assessmentId !== "string" || draft.snapshot.dataCreditoAssessmentId !== assessmentId ||
          !/^[a-f0-9]{64}$/.test(surnameReview.originalProof) ||
          surnameReview.originalProof !== await originalIdentityProof(id, {
            assessmentId, documentNumber: receipt.documentNumber, fullName: receipt.fullName,
            registeredSurname: surnameReview.registeredSurname,
          })) return invalid;
    } else if ((surnameReview.method !== undefined && surnameReview.method !== "ANALYST") ||
        !Number.isSafeInteger(surnameReview.actorId) || surnameReview.actorId <= 0 || "originalProof" in surnameReview) return invalid;
  }
  const api = preview ?? createAucoCreditClient(keys);
  const person = { reference, name: receipt.fullName, documentNumber: receipt.documentNumber, phone, channel: "whatsapp" as const };
  if (receipt.faceRestart?.mixedCapture && !receipt.finalFace) return invalid;
  if (receipt.administrativeFace) {
    const guardianReview = receipt.administrativeFace.guardianReview;
    const proof = receipt.administrativeFace.source === "AUCO_VALIDATED"
      ? await api.inspectProviderValidatedFace({ ...person, code: face }, contactAuthorizedAt,
        receipt.administrativeFace.reviewedAt, finalFaceNameParts(receipt.snapshot,receipt.fullName), false,
        receipt.destination?.approvedReconciliation?.manualValidation === true)
      : guardianReview
      ? receipt.administrativeFace.guardianPortalReview === true
        ? await api.inspectGuardianPortalFace({ ...person, code: face }, contactAuthorizedAt,
          guardianReview.validatedAt, guardianReview.blockedEventKey, guardianReview.validatedEventKey)
        : await api.inspectGuardianManualFace({ ...person, code: face }, contactAuthorizedAt,
          guardianReview.validatedAt, guardianReview.blockedEventKey, guardianReview.validatedEventKey)
      : receipt.administrativeFace.centralPortalReview === true
        ? await api.inspectCentralPortalValidatedMismatch({ ...person, code: face }, contactAuthorizedAt)
        : await api.inspectManualMismatchRestart({ ...person, code: face }, contactAuthorizedAt,
          receipt.administrativeFace.attributed === true);
    if (!matchesAdministrativeFace(row, receipt, proof)) return invalid;
  } else if (receipt.finalFace) {
    const { noticeAt } = receipt.finalFace;
    if (await finalFaceNoticeAt(prisma, row) !== noticeAt) return invalid;
    const proof = await api.inspectFinalFaceApproval({ ...person, code: face }, contactAuthorizedAt, noticeAt,
      receipt.faceRestart?.mixedCapture?undefined:finalFaceNameParts(receipt.snapshot, receipt.fullName),
      !!receipt.destination?.approvedReconciliation||!!receipt.faceRestart?.mixedCapture, !!receipt.destination?.approvedReconciliation);
    if (!matchesFinalFace(row, receipt, proof)) return invalid;
  } else if (receipt.portalFace) {
    if (!await hasPortalFaceNotice(prisma, row, receipt.portalFace)) return invalid;
    const proof = await api.inspectPortalApprovedFace({ ...person, code: face }, contactAuthorizedAt, receipt.portalFace.approvedNoticeAt);
    if (!matchesPortalFace(row, receipt, proof)) return invalid;
  } else if (receipt.manualFace) {
    const { eventKey, captureBlockKey } = receipt.manualFace;
    const proof = await api.inspectManualFace({ ...person, code: face },
      captureBlockKey !== undefined ? { eventKey, captureBlockKey } : undefined);
    if (!matchesManualFace(row, receipt, proof)) return invalid;
  } else {
    const parts = receipt.partialFace && !surnameReview ? partialNameParts(receipt.snapshot, receipt.fullName) : undefined;
    if (receipt.partialFace && (!parts || receipt.partialFace.approvedAt !== identityAt ||
        !/^[a-f0-9]{64}$/.test(receipt.partialFace.digest))) return invalid;
    const identity = await api.getFace({ ...person, code: face, surnameReviewDigest: surnameReview?.digest,
      ...(receipt.directFace ? { directCheck: { contactAt: contactAuthorizedAt, observedAt: receipt.directFace.observedAt,
        nameParts: finalFaceNameParts(receipt.snapshot, receipt.fullName) } } : {}),
      selfieRetry: surnameReview?.reason === "SELFIE_RETRY", givenNameOcr: surnameReview?.reason === "GIVEN_NAME_OCR",
      ...(surnameReview?.reason === "SINGLE_NAME_OCR" ? { singleNameOcr: true } : {}),
      ...(parts ? { partialNameParts: parts } : {}) });
    if (identity.status !== "APPROVED" || identity.approvedAt !== identityAt) return invalid;
    if (receipt.directFace && (!("directFace" in identity) || identity.directFace?.digest !== receipt.directFace.digest ||
        identity.directFace?.observedAt !== receipt.directFace.observedAt)) return invalid;
    const proof = "partialNameDigest" in identity ? identity.partialNameDigest : undefined;
    if (proof !== receipt.partialFace?.digest) return invalid;
  }
  return { available: true as const, api, deadline, identityAt,
    input: { ...person, ...signature, originalSha256: original.sha, email: receipt.email } };
}

type Eligible = Extract<Awaited<ReturnType<typeof inspect>>, { available: true }>;
function makeProof({ row, receipt, recipient }: Eligible, actorId: number, expiresAt: number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  const mac = createHmac("sha256", Buffer.from(key, "base64url"))
    .update(JSON.stringify(["finser.auco.signature-reminder.v1", actorId, row.draftId, row.processUuid,
      row.revision, row.faceHash, row.docHash, row.draftVersion, receipt.fingerprint,
      recipient.phone, recipient.signerId, expiresAt])).digest("hex");
  return `${expiresAt}.${mac}`;
}

export async function inspectAucoSignatureReminder(id: number, actorId: number, preview?: AucoCreditClient) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0) throw changed();
  const current = await inspect(id, preview);
  if (!current.available) return current;
  const expiresAt = Math.min(current.deadline, Date.now() + proofWindow);
  if (expiresAt <= Date.now()) throw changed();
  return { available: true as const, suffix: current.recipient.phone.slice(-4), proof: makeProof(current, actorId, expiresAt) };
}

async function reserve({ row, receipt }: Eligible, expiresAt: number) {
  const sealed = sealReceipt({ ...row, revision: row.revision + 1 }, receipt);
  const technicalBlockKey = receipt.faceRestart?.technicalBlockKey ?? null;
  const previousFaceHash = technicalBlockKey ? receipt.faceRestart?.previousFaceHash : null;
  const update = (db: Pick<typeof prisma, "$queryRawUnsafe">) => db.$queryRawUnsafe<Row[]>(`
    WITH locked AS (
      SELECT d.id FROM public."CreditoBorrador" d
      WHERE d.id=$1 AND d.xmin::text=$2 AND ${openDraft} FOR UPDATE
    ), reserved AS (
      UPDATE public."AucoFactoryProcess" p
      SET "revision"=p."revision"+1, "sealed"=$3, "updatedAt"=clock_timestamp()
      WHERE p."draftId" IN (SELECT id FROM locked) AND p."revision"=$4
        AND p."processUuid"=$5::uuid AND p."faceHash"=$6 AND p."docHash"=$7 AND p."sealed"=$8
        AND clock_timestamp()<to_timestamp($9::double precision / 1000) AND ${pending(receipt.administrativeFace !== undefined)}
        AND ($10::text IS NULL OR ${onlyTechnicalCaptureBlockSql("$10", "$11")})
      RETURNING p.*
    ), audited AS (
      INSERT INTO public."AucoFactoryAudit" ("draftId","revision","state")
      SELECT "draftId","revision","state" FROM reserved
    ) SELECT * FROM reserved`, row.draftId, row.draftVersion, sealed, row.revision,
    row.processUuid, row.faceHash, row.docHash, row.sealed, expiresAt, previousFaceHash, technicalBlockKey);
  const redirect = receipt.folioRedirect;
  const added = receipt.faceRestart?.additionalCapture;
  const historicalRestart = added || receipt.faceRestart?.invitation || receipt.faceRestart?.expiredRenewal || receipt.faceRestart?.manualMismatch || receipt.faceRestart?.mixedCapture || receipt.administrativeFace;
  const [saved] = await (technicalBlockKey || redirect || historicalRestart || receipt.finalFace || receipt.directFace ? prisma.$transaction(async tx => {
    await lockAucoNotices(tx, [previousFaceHash, added?.previousFaceHash, historicalRestart ? receipt.faceRestart?.previousFaceHash : undefined,
      redirect?.sourceDocHash, redirect?.sourceFaceHash, row.faceHash, row.docHash]);
    if ((redirect || historicalRestart || receipt.directFace) && await hasAlerts(tx, row, receipt.faceRestart, redirect,receipt.administrativeFace)) throw changed();
    if (receipt.portalFace && !await hasPortalFaceNotice(tx, row, receipt.portalFace)) throw changed();
    if (receipt.finalFace && await finalFaceNoticeAt(tx,row) !== receipt.finalFace.noticeAt) throw changed();
    return update(tx);
  }) : update(prisma));
  if (!saved || saved.revision !== row.revision + 1) throw changed();
  return saved;
}

export async function sendAucoSignatureReminder(id: number, actorId: number, proof: string) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0 || !/^\d{13}\.[a-f0-9]{64}$/.test(proof)) throw changed();
  const expiresAt = Number(proof.slice(0, 13));
  if (expiresAt <= Date.now() || expiresAt > Date.now() + proofWindow) throw changed();
  const lock = await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw changed();
  try {
    const current = await inspect(id);
    if (!current.available || expiresAt > current.deadline ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(makeProof(current, actorId, expiresAt)))) throw changed();
    const { receipt, recipient, api, keys } = current;
    await confirmOrganization(keys);
    if (receipt.folioRedirect) {
      const { verifyPriorFolioCancellation }=await import("./folio-redirect");
      if (!await verifyPriorFolioCancellation(current.row,receipt,api)) throw changed();
    }
    const at = Date.now();
    if (at >= expiresAt) throw changed();
    receipt.signature = { code: recipient.code, signerId: recipient.signerId };
    receipt.signatureReminder = { actorId, at, status: "RESERVED", count: (receipt.signatureReminder?.count ?? 0) + 1 };
    const reserved = await reserve(current, expiresAt);
    try {
      await api.remindDocument(recipient);
      receipt.signatureReminder.status = "ACCEPTED";
      await writeReceipt(prisma, reserved, "SIGN_PENDING", receipt);
    } catch {
      // Even if the acknowledgment is lost, the existing folio may still be signed.
      receipt.signatureReminder.status = "UNCERTAIN";
      await writeReceipt(prisma, reserved, "SIGN_PENDING", receipt).catch(() => undefined);
      throw new CreditApprovalError("AUCO_SIGNATURE_REMINDER_UNCERTAIN",
        "No se pudo confirmar el recordatorio. Consulta el envío en AUCO antes de continuar.", 502);
    }
    return { state: "SIGN_PENDING" as const, message: "AUCO aceptó el recordatorio de firma para el mismo WhatsApp." };
  } finally {
    await lock.release();
  }
}
