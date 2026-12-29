import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import prisma from "@/lib/prisma";
import { readFinancingTermsSeal, type FinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { resolveActivationFirstPaymentDate } from "@/lib/credit-factory";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { type AucoCreditClient, createAucoCreditClient } from "./client";
import { productionAucoEnabled, productionKeys } from "./config";
import { prepare } from "./draft";
import { AUCO_FACE_RESERVATION_LIMIT, aucoFaceLimitMessage, aucoFaceReservationCountSql, finalFaceNoticeAt, hasAlerts, lockAucoNotices, writeReceipt } from "./evidence";
import { digest, finalFaceNameParts, fingerprint, isInitialWhatsappContact, matchesEmailSignatureDelivery, mixedCaptureBlockKey, mixedCaptureInvalidationKey, openReceipt, sealReceipt, type Receipt, type Row } from "./record";
import { confirmOrganization } from "./server";

const reviewWindow = 24 * 60 * 60 * 1000;
const proofWindow = 5 * 60 * 1000;
const openDraft = `d."estado"='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL
  AND COALESCE(d."expiresAt", d."createdAt"+interval '15 days')>clock_timestamp()`;
const pendingCapture = `p."creditoId" IS NULL AND p."completedAt" IS NULL AND p."faceHash" IS NOT NULL
  AND p."docHash" IS NULL AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL`;
const eligibleProcess = `p."state" IN ('REVIEW','BLOCKED','FACE_PENDING') AND ${pendingCapture}
  AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"=p."revision"-1 AND (a."state"='FACE_PENDING'
      OR (p."state"='FACE_PENDING' AND a."state"='FACE_RESERVED')))
  AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"<p."revision" AND a."state" NOT IN ('FACE_RESERVED','FACE_PENDING'))`;
const eligibleAdditional = `p."state"='REVIEW' AND ${pendingCapture}
  AND (SELECT array_agg(a."state"::text ORDER BY a."revision") FROM public."AucoFactoryAudit" a
    WHERE a."draftId"=p."draftId" AND a."revision" BETWEEN p."revision"-3 AND p."revision")
    =ARRAY['REVIEW','FACE_RESERVED','FACE_PENDING','REVIEW']::text[]`;
const firstInvitation = `(SELECT CASE WHEN min(a.revision)=1 AND max(a.revision)=p.revision AND count(*)=p.revision
    THEN array_agg(a.state::text ORDER BY a.revision) END
  FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId")
  = CASE WHEN p.state='FACE_PENDING' AND p.revision=2 THEN ARRAY['FACE_RESERVED','FACE_PENDING']::text[]
    WHEN p.state IN ('REVIEW','BLOCKED') AND p.revision=3 THEN ARRAY['FACE_RESERVED','FACE_PENDING',p.state::text]::text[]
    ELSE NULL END`;

// Only the webhook receiver can identify capture-only notices. A legacy
// manual confirmation may accompany a known technical block. The live
// response must still prove that every capture failed for a technical reason.
const notices = `(
      SELECT w."eventKey", w."receivedAt", w.finished,
        w.kind='veriface' AND w.status='APPROVED' AND w.finished IS TRUE AND NOT w."needsReview" AS approved,
        w.kind='veriface' AND w.status='BLOCKED' AND w."needsReview"
          AND w."eventKey"=encode(sha256(convert_to('finser.auco.capture-block.v1:'||w."processHash"||':'
            ||CASE WHEN w.finished THEN '1' ELSE '0' END,'UTF8')),'hex') AS capture_block,
        w.kind='veriface' AND w.status='BLOCKED' AND w.finished IS TRUE AND w."needsReview"
          AND w."eventKey"=encode(sha256(convert_to(
            '["auco-v1","veriface","'||w."processHash"||'","BLOCKED",true,"",true]', 'UTF8')),'hex') AS mixed_capture,
        w.kind='veriface' AND w.status='INVALIDATED' AND w.finished IS TRUE AND w."needsReview"
          AND w."eventKey"=encode(sha256(convert_to(
            '["auco-v1","veriface","'||w."processHash"||'","INVALIDATED",true,"",true]', 'UTF8')),'hex') AS invalidated_capture,
        w.kind='veriface' AND w.status='VALIDATED' AND w.finished IS TRUE AND w."needsReview"
          AND w."eventKey"=encode(sha256(convert_to('finser.auco.manual-face.v1:'||w."processHash",'UTF8')),'hex') AS manual_face,
        w.kind='veriface' AND w.status='VALIDATED' AND w.finished IS TRUE AND w."needsReview"
          AND w."eventKey"=encode(sha256(convert_to(
            '["auco-v1","veriface","'||w."processHash"||'","VALIDATED",true,"",true]', 'UTF8')),'hex') AS legacy_manual
      FROM public."AucoWebhookInbox" w WHERE w."processHash"=p."faceHash"
    ) notices`;
const sourceForRestart = `(SELECT CASE
    WHEN count(*)=0 AND p."state" IN ('FACE_PENDING','BLOCKED') THEN p."state"
    WHEN count(*)=0 AND p."state"='REVIEW' THEN 'CAPTURE_HISTORY'
    WHEN p."state"='REVIEW' AND bool_and(approved) THEN 'REVIEW'
    WHEN bool_and(capture_block) THEN 'CAPTURE_BLOCK'
    WHEN count(*)=1 AND bool_and(mixed_capture) THEN 'MIXED_CAPTURE'
    WHEN p.state='BLOCKED' AND count(*)=2
      AND count(*) FILTER (WHERE capture_block AND finished IS TRUE)=1
      AND count(*) FILTER (WHERE invalidated_capture)=1
      AND max("receivedAt") FILTER (WHERE capture_block AND finished IS TRUE)
        < min("receivedAt") FILTER (WHERE invalidated_capture) THEN 'INVALIDATED_CAPTURE'
    WHEN bool_and(capture_block OR manual_face OR legacy_manual)
      AND (bool_or(manual_face) OR bool_or(capture_block)) THEN 'CAPTURE_HISTORY'
    END FROM ${notices})`;
// Require exactly one completed technical block followed by a manual notice.
// Bind the pair at inspection and again under the webhook lock at reservation.
const ocrManualKey = `(SELECT CASE WHEN p.state='REVIEW' AND count(*)=2
    AND max("receivedAt") FILTER (WHERE capture_block AND finished IS TRUE)
      < min("receivedAt") FILTER (WHERE manual_face OR legacy_manual)
    THEN max("eventKey") FILTER (WHERE manual_face OR legacy_manual) END FROM ${notices})`;
const technicalBlockKey = `(SELECT CASE WHEN p.state IN ('BLOCKED','REVIEW') AND count(*)=1
    AND bool_and(capture_block AND finished IS TRUE) THEN max("eventKey") END FROM ${notices})`;
const incompleteApprovalKey = `(SELECT CASE WHEN count(*)=1 AND bool_and(approved)
    THEN max("eventKey") END FROM ${notices})`;
const reasons = {
  FACE_PENDING: "AUCO aún no registra capturas. Usa primero la invitación actual. Si no llegó o necesitas otro WhatsApp del mismo cliente, puedes solicitar la última validación disponible.",
  BLOCKED: "La invitación venció sin capturas. Puedes enviar una nueva al mismo WhatsApp.",
  CAPTURE_BLOCK: "AUCO confirmó errores de captura. Pide al cliente que esté solo en la foto, con buena luz, y que muestre las dos caras de la cédula sin reflejos.",
  CAPTURE_HISTORY: "AUCO confirmó que fallaron las fotos del intento anterior. Envía una validación nueva por WhatsApp en esta misma solicitud.",
  OCR_RECAPTURE: "AUCO leyó otra cédula en una foto intermedia. Solicita al cliente fotos nuevas de ambas caras de su cédula y una selfie. La firma seguirá bloqueada hasta completar la nueva validación.",
  REVIEW: "AUCO devolvió una captura incompleta. El cliente debe repetir las fotos de la cédula y la selfie.",
  ADDITIONAL_CAPTURE: "La última aprobación de AUCO quedó con fotos faltantes. El cliente debe fotografiar ambas caras de su cédula y tomarse una selfie nueva en el mismo WhatsApp.",
  EXPIRED_RENEWAL: "Venció el plazo de la primera validación. Puedes enviar una sola invitación nueva al mismo WhatsApp.",
  MANUAL_MISMATCH: "La revisión anterior conserva fallos de coincidencia facial. Puedes solicitar una sola captura completa. Si cambias el WhatsApp, confirma que pertenece al mismo cliente. El folio requiere una nueva aprobación automática de AUCO.",
  MIXED_CAPTURE: "AUCO agotó tres capturas sin aprobar la identidad. Tras revisar los fallos puedes autorizar un segundo y último proceso al mismo WhatsApp. El folio exige una nueva aprobación automática de AUCO.",
};
type Invitation = Omit<NonNullable<NonNullable<Receipt["faceRestart"]>["invitation"]>, "reason">;
const invitationReasons = {
  UNUSED: reasons.FACE_PENDING,
  EXPIRED: "La invitación venció sin capturas. Puedes enviar la última validación disponible al mismo WhatsApp o a otro autorizado por el cliente.",
  TECHNICAL: "La validación está en curso con fallos de captura. Pide al cliente continuar en el mensaje original. Si no puede retomarla, autoriza un segundo proceso en este WhatsApp o en otro del mismo cliente.",
  IN_PROGRESS: "El cliente ya inició la captura. Pídele continuar en el mensaje original y usa Revalidar con AUCO si terminó. Para cambiar el WhatsApp hace falta confirmar el resultado del intento.",
  COMPLETED: "AUCO ya reportó una aprobación. Usa Revalidar con AUCO para comprobar la identidad sin pedir otra captura.",
  INVALIDATED: "AUCO invalidó la identidad. La solicitud no admite una captura nueva ni el envío del folio.",
  MISMATCH: "Los datos de la captura difieren de los de la solicitud. Revisa la cédula y la identidad del cliente antes de continuar.",
  UNKNOWN: "AUCO no confirmó el uso de la invitación o hay una señal que requiere revisión. Consulta el proceso en AUCO y actualiza las opciones sin repetir el envío.",
};
type ExpiredRenewal = NonNullable<NonNullable<Receipt["faceRestart"]>["expiredRenewal"]>;
type Selected = Row & Parameters<typeof fingerprint>[0] & {
  draftVersion: string; source: Exclude<keyof typeof reasons, "OCR_RECAPTURE" | "ADDITIONAL_CAPTURE" | "EXPIRED_RENEWAL" | "MANUAL_MISMATCH"> | "INVALIDATED_CAPTURE" | null;
  ocrManualKey: string | null; technicalBlockKey: string | null; technicalBlockAt: Date | null; eligible: boolean;
  eligibleAdditional: boolean; incompleteApprovalKey: string | null; incompleteApprovedAt: Date | null;
  firstInvitation: boolean; noNotices: boolean; onlyManualNotices: boolean; faceReservations: number;
  mixedCaptureAt: Date | null; invalidatedCaptureAt: Date | null;
};
const unavailable = (reason = "Esta solicitud no admite una nueva captura de identidad.") =>
  ({ available: false as const, reason });
const changed = () => new CreditApprovalError("AUCO_FACE_RESTART_CONFLICT",
  "La solicitud cambió o ya no permite otro intento. Consulta su estado antes de continuar.", 409);

function additionalCaptureSource(row: Selected, prior: Receipt) {
  const firstRestart=prior.faceRestart;
  const contactAt=prior.contactAuthorizedAt;
  const approvedAt=row.incompleteApprovedAt?.getTime();
  if (!firstRestart?.ocrManualKey || firstRestart.technicalBlockKey || firstRestart.additionalCapture ||
      !row.eligibleAdditional || row.source!=="REVIEW" || !row.incompleteApprovalKey ||
      !prior.face || digest("veriface:"+prior.face)!==row.faceHash ||
      firstRestart.previousRevision!==row.revision-3 || firstRestart.previousFaceHash===row.faceHash ||
      !prior.destination || prior.destination.reference===firstRestart.previousReference ||
      !contactAt || approvedAt===undefined || !Number.isSafeInteger(approvedAt) ||
      approvedAt<contactAt || approvedAt>=prior.startedAt+reviewWindow) return null;
  const first=openReceipt({...row,state:"REVIEW",revision:firstRestart.previousRevision,
    sealed:firstRestart.previousSealed,faceHash:firstRestart.previousFaceHash});
  if (first.channel!=="whatsapp" || !first.face || first.folioRedirect || first.faceRestart ||
      first.identityAt || first.identityRejection || first.manualFace || first.surnameReview || first.partialFace ||
      first.original || first.signature || first.signed ||
      digest("veriface:"+first.face)!==firstRestart.previousFaceHash ||
      (first.destination?.reference??row.processUuid)!==firstRestart.previousReference ||
      (first.destination?.phone??first.phone)!==prior.destination.phone || first.fingerprint!==prior.fingerprint ||
      first.documentNumber!==prior.documentNumber || first.fullName!==prior.fullName) return null;
  return {eventKey:row.incompleteApprovalKey,approvedAt,contactAt,firstRestart};
}

function firstPaymentChangeForRestart(prior: FinancingTermsSeal, current: FinancingTermsSeal) {
  const { fechaPrimerPago: previous, ...priorTerms } = prior.snapshot;
  const { fechaPrimerPago: next, ...currentTerms } = current.snapshot;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(previous) || !/^\d{4}-\d{2}-\d{2}$/.test(next) || next <= previous) return null;
  // Rebuilding the seal creates a fresh copy of the holder's authorization checklist.
  if (!isDeepStrictEqual(priorTerms, currentTerms)) return null;
  return { previous, next, priorChecksum: prior.checksum, newChecksum: current.checksum };
}

async function inspect(id: number, nominalReview = false, preview?: AucoCreditClient) {
  if (!productionAucoEnabled()) return unavailable();
  const keys = productionKeys();
  if (!keys.whatsapp) return unavailable();
  const [row] = await prisma.$queryRawUnsafe<Selected[]>(`
    SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei,
      d.payload, d.xmin::text AS "draftVersion", ${aucoFaceReservationCountSql('p."draftId"')} AS "faceReservations",
      (${eligibleProcess}) AS eligible, ${sourceForRestart} AS source,
      ${ocrManualKey} AS "ocrManualKey", ${technicalBlockKey} AS "technicalBlockKey",
      (SELECT max("receivedAt") FILTER (WHERE capture_block AND finished IS TRUE) FROM ${notices}) AS "technicalBlockAt",
      (${eligibleAdditional}) AS "eligibleAdditional", ${incompleteApprovalKey} AS "incompleteApprovalKey",
      (${firstInvitation} AND d."closedAt" IS NULL AND d."closedReason" IS NULL) AS "firstInvitation",
      (SELECT count(*)=0 FROM ${notices}) AS "noNotices",
      (SELECT COALESCE(bool_and(manual_face),true) FROM ${notices}) AS "onlyManualNotices",
      (SELECT max("receivedAt") FILTER (WHERE mixed_capture) FROM ${notices}) AS "mixedCaptureAt",
      (SELECT max("receivedAt") FILTER (WHERE invalidated_capture) FROM ${notices}) AS "invalidatedCaptureAt",
      (SELECT max("receivedAt") FILTER (WHERE approved) FROM ${notices}) AS "incompleteApprovedAt"
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND ${openDraft} AND p."creditoId" IS NULL AND p."docHash" IS NULL
      AND p."state" IN ('FACE_PENDING','BLOCKED','REVIEW')`, id);
  if (!row?.sealed) return unavailable();
  if (row.faceReservations >= AUCO_FACE_RESERVATION_LIMIT) return unavailable(aucoFaceLimitMessage);
  const prior = openReceipt(row);
  if (prior.signatureDelivery && !matchesEmailSignatureDelivery(row,prior)) return unavailable();
  if (prior.folioRedirect) return unavailable("Ya se solicitó un nuevo intento. Consulta el estado en AUCO.");
  const additional=prior.faceRestart ? additionalCaptureSource(row,prior) : null;
  if (prior.faceRestart && !additional) return unavailable("Ya se solicitó un nuevo intento. Consulta el estado en AUCO.");
  if ((!row.eligible && !additional) || !row.faceHash) return unavailable();
  const source = row.source;
  if (!source) return unavailable("El resultado requiere revisión en AUCO antes de continuar.");
  const now = Date.now();
  const priorDeadline = prior.startedAt + reviewWindow;
  const renewing = !additional && now >= priorDeadline;
  const deadline = additional || renewing ? now + proofWindow : priorDeadline;
  const phone = prior.destination?.phone ?? prior.phone;
  const reference = prior.destination?.reference ?? row.processUuid;
  if (renewing && (!row.firstInvitation || prior.faceRestart || prior.identityAt!==undefined || prior.ticket || prior.mobile ||
      prior.destination?.changes.some(change=>change.previousFaceHash))) {
    return unavailable("Venció el plazo de 24 horas y la solicitud no admite una renovación.");
  }
  if (prior.channel !== "whatsapp" || !prior.face || prior.identityAt || prior.identityRejection || prior.manualFace ||
      prior.administrativeFace || prior.destination?.approvedReconciliation || digest("veriface:"+prior.face)!==row.faceHash ||
      prior.original || prior.signature || prior.signed || prior.surnameReview || prior.partialFace || prior.finalFace ||
      prior.portalFace || prior.verifyingSince || prior.signatureReminder || prior.priorRejection || prior.signatureTimeline ||
      !Number.isSafeInteger(prior.startedAt) || !Number.isSafeInteger(prior.contactAuthorizedAt) ||
      !prior.contactAuthorizedAt || prior.contactAuthorizedAt < prior.startedAt || prior.contactAuthorizedAt > now ||
      !Number.isSafeInteger(prior.actorId) || prior.actorId <= 0 || prior.startedAt > now ||
      prior.documentNumber !== row.clienteDocumento || prior.fingerprint !== fingerprint(row) ||
      !/^\+573\d{9}$/.test(phone) || (renewing && digest("veriface:"+prior.face)!==row.faceHash)) return unavailable();

  const draft = await prepare(id, prior);
  const seal = readFinancingTermsSeal(prior.snapshot.financialTermsSeal);
  const currentSeal = readFinancingTermsSeal(draft.snapshot.financialTermsSeal);
  if (!seal || !currentSeal ||
      draft.fingerprint !== prior.fingerprint || draft.signer.identification !== prior.documentNumber ||
      draft.signer.name !== prior.fullName || draft.signer.phone !== prior.phone ||
      draft.signer.email !== prior.email || seal.snapshot.folio !== prior.snapshot.aucoFolio ||
      seal.snapshot.documento !== prior.documentNumber) return unavailable();
  const firstPaymentChange = additional || renewing ? firstPaymentChangeForRestart(seal, currentSeal) : null;
  if (seal.checksum !== currentSeal.checksum && (!firstPaymentChange ||
      (row.payload as Record<string, unknown>).fechaPrimerPago !== firstPaymentChange.previous ||
      prior.snapshot.fechaPrimerPago !== firstPaymentChange.previous ||
      draft.snapshot.fechaPrimerPago !== firstPaymentChange.next)) {
    return unavailable("Las condiciones del crédito cambiaron. Revisa el plan de pagos antes de solicitar una nueva captura.");
  }
  const refreshedTerms = firstPaymentChange && {
    change: firstPaymentChange,
    frequency: currentSeal.snapshot.frecuenciaPago,
    fingerprint: fingerprint({ ...row, payload: { ...(row.payload as Record<string, unknown>), fechaPrimerPago: firstPaymentChange.next } }),
    snapshot: { ...prior.snapshot, fechaPrimerPago: firstPaymentChange.next, financialTermsSeal: currentSeal },
  };

  const api = preview ?? createAucoCreditClient(keys);
  const input = { reference, documentNumber: prior.documentNumber, name: prior.fullName,
    code: prior.face, channel: "whatsapp" as const, phone };
  if (source==="MIXED_CAPTURE" || source==="INVALIDATED_CAPTURE") {
    const invalidated=source==="INVALIDATED_CAPTURE";
    const mixedNoticeAt=(invalidated ? row.invalidatedCaptureAt : row.mixedCaptureAt)?.getTime();
    const blockAt=row.technicalBlockAt?.getTime();
    if (!nominalReview || renewing || additional || row.state!==(invalidated ? "BLOCKED" : "REVIEW") || !row.firstInvitation || row.faceReservations!==1 ||
        !isInitialWhatsappContact(row,prior) || prior.administrativeFace || prior.destination?.approvedReconciliation ||
        digest("veriface:"+prior.face)!==row.faceHash || mixedNoticeAt===undefined || !Number.isSafeInteger(mixedNoticeAt) ||
        mixedNoticeAt<prior.contactAuthorizedAt || mixedNoticeAt>now || mixedNoticeAt>=priorDeadline) return unavailable();
    if (invalidated && (blockAt===undefined || !Number.isSafeInteger(blockAt) ||
        blockAt<prior.contactAuthorizedAt || blockAt>=mixedNoticeAt)) return unavailable();
    const technicalInvalidation=invalidated && blockAt!==undefined
      ? { blockKey:digest("finser.auco.capture-block.v1:"+row.faceHash+":1"), blockAt } : undefined;
    const proof=technicalInvalidation
      ? await api.inspectInvalidatedMixedCaptureRestart(input,prior.contactAuthorizedAt,mixedNoticeAt,technicalInvalidation.blockAt)
      : await api.inspectMixedCaptureRestart(input,prior.contactAuthorizedAt,mixedNoticeAt);
    if (!proof||!/^[a-f0-9]{64}$/.test(proof)) return unavailable("AUCO no confirmó las capturas fallidas para autorizar un nuevo proceso.");
    return {available:true as const,row,prior,phone,reference,deadline,keys,api,source,recovery:"MIXED_CAPTURE" as const,
      allowAlternatePhone:false,additional:null,expiredRenewal:null,refreshedTerms:null,manualMismatch:null,
      mixedCapture:{digest:proof,eventKey:invalidated ? mixedCaptureInvalidationKey(row.faceHash) : mixedCaptureBlockKey(row.faceHash),
        noticeAt:mixedNoticeAt, ...(technicalInvalidation ? { technicalInvalidation } : {})}};
  }
  const noticeAt = source==="REVIEW" ? await finalFaceNoticeAt(prisma,row) : null;
  if (renewing) {
    let expiredRenewal: ExpiredRenewal | null = null;
    const blockedAt = row.technicalBlockAt?.getTime();
    const contactAt = prior.contactAuthorizedAt;
    if (row.noNotices) expiredRenewal = { reason:"UNUSED" };
    else if (source==="CAPTURE_BLOCK" && row.technicalBlockKey &&
        blockedAt!==undefined && blockedAt>=contactAt && blockedAt<priorDeadline) {
      expiredRenewal = { reason:"TECHNICAL_BLOCK",eventKey:row.technicalBlockKey,noticeAt:blockedAt };
    } else if (source==="REVIEW" && row.incompleteApprovalKey && noticeAt!==null &&
        noticeAt>=contactAt && noticeAt<priorDeadline) {
      expiredRenewal = { reason:"INCOMPLETE",eventKey:row.incompleteApprovalKey,noticeAt };
    }
    if (!expiredRenewal || !await api.inspectExpiredFaceRestart(input,expiredRenewal.reason,
      contactAt,expiredRenewal.noticeAt)) {
      return unavailable("AUCO no confirmó una validación vencida o recuperable. Revisa el resultado en AUCO.");
    }
    return {available:true as const,row,prior,phone,reference,deadline,keys,api,source,
      recovery:"EXPIRED_RENEWAL" as const,allowAlternatePhone:false,additional:null,expiredRenewal,refreshedTerms,manualMismatch:null,mixedCapture:null};
  }
  if (noticeAt!==null && !await hasAlerts(prisma,row,prior.faceRestart) &&
      await api.inspectFinalFaceApproval(input,prior.contactAuthorizedAt,noticeAt,finalFaceNameParts(prior.snapshot,prior.fullName))) {
    return unavailable("AUCO aprobó la identidad. Usa Revalidar con AUCO para continuar con esta misma validación.");
  }
  if (additional) {
    if (await hasAlerts(prisma,row,additional.firstRestart) ||
        !await api.inspectIncompleteApprovedFace(input,additional.contactAt,additional.approvedAt)) return unavailable();
    return {available:true as const,row,prior,phone,reference,deadline,keys,api,source,
      recovery:"ADDITIONAL_CAPTURE" as const,allowAlternatePhone:false,additional,expiredRenewal:null,refreshedTerms,manualMismatch:null,mixedCapture:null};
  }
  if (nominalReview && row.state==="BLOCKED" && row.firstInvitation && row.onlyManualNotices &&
      !prior.destination?.changes.some(change=>change.previousFaceHash) && digest("veriface:"+prior.face)===row.faceHash) {
    const proof = await api.inspectManualMismatchRestart(input,prior.contactAuthorizedAt);
    if (proof) {
      return {available:true as const,row,prior,phone,reference,deadline,keys,api,source,
        recovery:"MANUAL_MISMATCH" as const,allowAlternatePhone:true,additional:null,expiredRenewal:null,refreshedTerms:null,
        manualMismatch:{digest:proof},mixedCapture:null};
    }
  }
  let recovery: keyof typeof reasons = source;
  let allowAlternatePhone = false;
  let invitation: Invitation | null = null;
  try {
    if (source === "FACE_PENDING") {
      if (!row.firstInvitation || row.faceReservations !== 1 || !row.noNotices ||
          prior.destination?.changes.some(change => change.previousFaceHash)) return unavailable();
      const live = await api.inspectFaceInvitation(input, prior.contactAuthorizedAt);
      if (live.kind === "BLOCKED") {
        if (!await api.inspectFaceRestart(input, "CAPTURE_HISTORY", true)) {
          return unavailable("AUCO bloqueó el proceso. Revalida para comprobar el motivo antes de solicitar otra captura.");
        }
        recovery = "CAPTURE_HISTORY";
      } else if ("digest" in live && /^[a-f0-9]{64}$/.test(live.digest)) {
        invitation = live;
        allowAlternatePhone = true;
      } else {
        return unavailable(invitationReasons[live.kind]);
      }
    } else if (source === "CAPTURE_BLOCK" && row.technicalBlockKey) {
      allowAlternatePhone = await api.inspectFaceRestart(input, source, true, true);
    }
    if (source !== "FACE_PENDING" && !allowAlternatePhone && !await api.inspectFaceRestart(input, source, true)) {
      if ((source === "BLOCKED" || source === "CAPTURE_BLOCK") &&
          await api.inspectFaceRestart(input, "CAPTURE_HISTORY", true)) {
        recovery = "CAPTURE_HISTORY";
      } else {
        return unavailable("AUCO no confirmó un error de captura recuperable. Revisa la validación en AUCO.");
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === "AUCO_MISMATCH") {
      return unavailable("Los datos de la invitación no coinciden con AUCO. Usa Revalidar con AUCO y revisa el contacto autorizado antes de pedir otra captura.");
    }
    if (!(error instanceof Error) || error.message !== "AUCO_CAPTURE_OCR_MISMATCH") throw error;
    if (source !== "CAPTURE_HISTORY" || !row.ocrManualKey ||
        !await api.inspectFaceRestart(input, "OCR_RECAPTURE", true)) {
      return unavailable("AUCO leyó un número de cédula distinto al de la solicitud en una de las fotos. Contrasta el documento original antes de continuar.");
    }
    recovery = "OCR_RECAPTURE";
  }
  return { available: true as const, row, prior, phone, reference, deadline, keys, api, source, recovery, allowAlternatePhone, invitation,
    additional:null, expiredRenewal:null, refreshedTerms:null, manualMismatch:null,mixedCapture:null };
}

type Eligible = Extract<Awaited<ReturnType<typeof inspect>>, { available: true }> & { invitation?: Invitation | null };

function makeProof({ row, prior, phone, recovery, allowAlternatePhone, additional, expiredRenewal, refreshedTerms, manualMismatch,mixedCapture, invitation }: Eligible, actorId: number, expiresAt: number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  const mac = createHmac("sha256", Buffer.from(key, "base64url"))
    .update(JSON.stringify(["finser.auco.face-restart.v1", actorId, row.draftId, row.processUuid, row.revision,
      row.faceHash, row.state, row.source, recovery, row.draftVersion, prior.fingerprint, phone, expiresAt,
      ...(recovery === "OCR_RECAPTURE" ? [row.ocrManualKey] : []),
      ...(additional ? [additional.eventKey,additional.firstRestart.ocrManualKey,additional.firstRestart.previousFaceHash] : []),
      ...(expiredRenewal ? [expiredRenewal.reason,expiredRenewal.eventKey ?? null,expiredRenewal.noticeAt ?? null] : []),
      ...(manualMismatch ? [manualMismatch.digest] : []),
      ...(mixedCapture ? [mixedCapture.digest,mixedCapture.eventKey,mixedCapture.noticeAt,
        ...(mixedCapture.technicalInvalidation ? [mixedCapture.technicalInvalidation] : [])] : []),
      ...(invitation ? [invitation.kind, invitation.digest] : []),
      ...(refreshedTerms ? [refreshedTerms.change] : []),
      ...(allowAlternatePhone ? ["alternate-phone", row.technicalBlockKey] : [])])).digest("hex");
  return `${expiresAt}.${mac}`;
}

export async function inspectAucoFaceRestart(id: number, actorId: number, nominalReview = false, preview?: AucoCreditClient) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0) throw changed();
  const current = await inspect(id, nominalReview, preview);
  if (!current.available) return current;
  const expiresAt = Math.min(current.deadline, Date.now() + proofWindow);
  if (expiresAt <= Date.now()) return unavailable();
  const change = current.refreshedTerms?.change;
  return { available: true, reason: current.invitation ? invitationReasons[current.invitation.kind] : reasons[current.recovery],
    suffix: current.phone.slice(-4), signatureChannel: current.prior.signatureDelivery ? "email" : "whatsapp",
    ...(current.mixedCapture ? { review: "MIXED_CAPTURE" as const } :
      current.invitation || current.manualMismatch ? { review: "REPLACEMENT" as const } : {}),
    ...(current.allowAlternatePhone ? { allowAlternatePhone: true as const } : {}),
    ...(change ? { firstPaymentChange: { previous: change.previous, next: change.next } } : {}),
    proof: makeProof(current, actorId, expiresAt) };
}

async function reserve({ row, additional, expiredRenewal, refreshedTerms, manualMismatch,mixedCapture, invitation }: Eligible, next: Receipt, expiresAt: number) {
  const sealed = sealReceipt({ ...row, state: "FACE_RESERVED", revision: row.revision + 1 }, next);
  const saved = await prisma.$transaction(async tx => {
    // Match the webhook receiver's lock and start the reservation with a fresh view of the inbox.
    await lockAucoNotices(tx, [row.faceHash,additional?.firstRestart.previousFaceHash]);
    if ((additional || expiredRenewal || manualMismatch || mixedCapture || invitation) && await hasAlerts(tx,{...row,faceHash:null},next.faceRestart)) throw changed();
    if (refreshedTerms && resolveActivationFirstPaymentDate({frequency:refreshedTerms.frequency}).dateKey !==
        refreshedTerms.change.next) throw changed();
    const [result] = await tx.$queryRawUnsafe<Row[]>(`
    WITH locked AS (
      SELECT d.id FROM public."CreditoBorrador" d
      WHERE d.id=$1 AND d.xmin::text=$2 AND ${openDraft}
        AND (NOT $14::boolean OR (d."closedAt" IS NULL AND d."closedReason" IS NULL)) FOR UPDATE
    ), reserved AS (
      UPDATE public."AucoFactoryProcess" p
      SET "state"='FACE_RESERVED', "revision"=p."revision"+1, "sealed"=$3,
        "faceHash"=NULL, "updatedAt"=clock_timestamp()
      WHERE p."draftId" IN (SELECT id FROM locked) AND p."revision"=$4
        AND p."processUuid"=$5::uuid AND p."faceHash"=$6 AND p."sealed"=$7
        AND clock_timestamp()<to_timestamp($8::double precision / 1000)
        AND ${aucoFaceReservationCountSql('p."draftId"')}<${AUCO_FACE_RESERVATION_LIMIT}
        AND (CASE WHEN $12::text IS NULL THEN ${eligibleProcess}
          ELSE ${eligibleAdditional} AND ${incompleteApprovalKey}=$12 END)
        AND (NOT $14::boolean OR ${firstInvitation})
        AND ${sourceForRestart}=$9 AND ($10::text IS NULL OR ${ocrManualKey}=$10)
        AND ($11::text IS NULL OR ${technicalBlockKey}=$11)
      RETURNING p.*
    ), updated_date AS (
      UPDATE public."CreditoBorrador" d
      SET payload=jsonb_set(d.payload, '{fechaPrimerPago}', to_jsonb($13::text)), "updatedAt"=clock_timestamp()
      FROM reserved r WHERE d.id=r."draftId" AND $13::text IS NOT NULL
      RETURNING d.id
    ), audited AS (
      INSERT INTO public."AucoFactoryAudit" ("draftId","revision","state")
      SELECT "draftId","revision","state" FROM reserved
    ) SELECT * FROM reserved WHERE $13::text IS NULL OR EXISTS (SELECT 1 FROM updated_date)`, row.draftId, row.draftVersion, sealed,
      row.revision, row.processUuid, row.faceHash, row.sealed, expiresAt, row.source,
      additional ? null : next.faceRestart?.ocrManualKey ?? null,
      next.faceRestart?.technicalBlockKey ?? null, additional?.eventKey ?? null, refreshedTerms?.change.next ?? null,
      !!(expiredRenewal || manualMismatch || mixedCapture || invitation));
    if (!result || result.revision !== row.revision + 1) throw changed();
    return result;
  });
  return saved;
}

export async function restartAucoFace(id: number, actorId: number, proof: string, alternatePhone?: string, confirmedFirstPaymentDate?: string,
  nominalReview = false, reason?: string) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0 || !/^\d{13}\.[a-f0-9]{64}$/.test(proof)) throw changed();
  if (alternatePhone !== undefined && !/^3\d{9}$/.test(alternatePhone)) throw changed();
  const expiresAt = Number(proof.slice(0, 13));
  if (expiresAt <= Date.now() || expiresAt > Date.now() + proofWindow) throw changed();
  const lock = await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw changed();
  try {
    const current = await inspect(id, nominalReview);
    if (!current.available || expiresAt > current.deadline ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(makeProof(current, actorId, expiresAt)))) throw changed();
    const { row, prior, phone, reference, keys, api, additional, expiredRenewal, refreshedTerms, manualMismatch,mixedCapture, invitation } = current;
    const normalizedReason=typeof reason==="string"?reason.trim():undefined;
    if (mixedCapture || manualMismatch || invitation ? (!nominalReview||!normalizedReason||normalizedReason.length<8||normalizedReason.length>500||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(normalizedReason)) : reason!==undefined) throw changed();
    if (confirmedFirstPaymentDate !== refreshedTerms?.change.next) throw changed();
    const nextPhone = alternatePhone === undefined ? phone : "+57" + alternatePhone;
    if (alternatePhone !== undefined &&
        (!current.allowAlternatePhone || (!row.technicalBlockKey && !manualMismatch && !invitation) || nextPhone === phone)) {
      throw changed();
    }
    if (!row.sealed || !row.faceHash || (!["CAPTURE_BLOCK", "CAPTURE_HISTORY", "MIXED_CAPTURE", "INVALIDATED_CAPTURE"].includes(current.source) &&
        await hasAlerts(prisma, row,additional?.firstRestart))) throw changed();
    await confirmOrganization(keys);
    const at = Date.now();
    if (at >= expiresAt) throw changed();

    const nextReference = randomUUID();
    const alternatives = prior.destination?.changes ?? [];
    const changes = alternatePhone === undefined ? alternatives : [...alternatives, {
      at, analystId: actorId, previousPhone: phone, previousReference: reference,
      previousActorId: prior.actorId, previousContactAt: prior.contactAuthorizedAt, previousFaceHash: row.faceHash,
    }];
    const next: Receipt = {
      actorId: prior.actorId,
      channel: "whatsapp",
      startedAt: at,
      contactAuthorizedAt: at,
      fingerprint: refreshedTerms?.fingerprint ?? prior.fingerprint,
      snapshot: refreshedTerms?.snapshot ?? prior.snapshot,
      phone: prior.phone,
      email: prior.email,
      fullName: prior.fullName,
      documentNumber: prior.documentNumber,
      ...(prior.signatureDelivery ? { signatureDelivery: prior.signatureDelivery } : {}),
      destination: { ...prior.destination, reference: nextReference, phone: nextPhone, changes },
      faceRestart: additional ? {
        ...additional.firstRestart,
        additionalCapture: {actorId,at,previousFaceHash:row.faceHash,previousReference:reference,
          previousRevision:row.revision,previousSealed:row.sealed,approvedEventKey:additional.eventKey,
          ...(refreshedTerms ? { firstPaymentChange: refreshedTerms.change } : {})},
      } : {
        ...(current.recovery === "OCR_RECAPTURE" && row.ocrManualKey ? { ocrManualKey: row.ocrManualKey } : {}),
        ...(!manualMismatch && current.allowAlternatePhone && row.technicalBlockKey ? { technicalBlockKey: row.technicalBlockKey } : {}),
        ...(invitation && normalizedReason ? { invitation: { ...invitation, reason: normalizedReason } } : {}),
        ...(manualMismatch && normalizedReason ? { manualMismatch: { ...manualMismatch, reason: normalizedReason } } : {}),
        ...(mixedCapture && normalizedReason ? { mixedCapture:{...mixedCapture,reason:normalizedReason} } : {}),
        ...(expiredRenewal ? { expiredRenewal: { ...expiredRenewal,
          ...(refreshedTerms ? { firstPaymentChange: refreshedTerms.change } : {}) } } : {}),
        actorId, at, previousFaceHash: row.faceHash, previousReference: reference,
        previousRevision: row.revision, previousSealed: row.sealed,
      },
    };
    const reserved = await reserve(current, next, expiresAt);
    try {
      if ((expiredRenewal || manualMismatch || mixedCapture || invitation) && await hasAlerts(prisma,reserved,next.faceRestart)) throw changed();
      if (invitation || manualMismatch) {
        const input = { reference, code: prior.face!, name: prior.fullName, documentNumber: prior.documentNumber,
          channel: "whatsapp" as const, phone };
        if (invitation) {
          const live = await api.inspectFaceInvitation(input, prior.contactAuthorizedAt!);
          if (live.kind !== invitation.kind || !("digest" in live) || live.digest !== invitation.digest) throw changed();
        } else if (await api.inspectManualMismatchRestart(input, prior.contactAuthorizedAt!) !== manualMismatch?.digest) throw changed();
        if (await hasAlerts(prisma, reserved, next.faceRestart)) throw changed();
      }
      if (mixedCapture) {
        const input={reference,code:prior.face!,name:prior.fullName,documentNumber:prior.documentNumber,
          channel:"whatsapp" as const,phone};
        const liveProof=mixedCapture.technicalInvalidation
          ? await api.inspectInvalidatedMixedCaptureRestart(input,prior.contactAuthorizedAt!,mixedCapture.noticeAt,mixedCapture.technicalInvalidation.blockAt)
          : await api.inspectMixedCaptureRestart(input,prior.contactAuthorizedAt!,mixedCapture.noticeAt);
        if (liveProof!==mixedCapture.digest || await hasAlerts(prisma,reserved,next.faceRestart)) throw changed();
      }
      const { code } = await api.createFace({ reference: nextReference, name: next.fullName,
        documentNumber: next.documentNumber, phone: nextPhone, channel: "whatsapp" });
      const nextHash = digest("veriface:" + code);
      if (nextHash === row.faceHash || nextHash===additional?.firstRestart.previousFaceHash ||
          next.destination?.changes.some(change => change.previousFaceHash === nextHash)) {
        throw Error("AUCO_REPLAY");
      }
      next.face = code;
      await writeReceipt(prisma, reserved, "FACE_PENDING", next);
    } catch {
      // A write or provider response can be lost after dispatch. Never submit again.
      delete next.face;
      await writeReceipt(prisma, reserved, "REVIEW", next).catch(() => undefined);
      throw new CreditApprovalError("AUCO_FACE_RESTART_UNCERTAIN",
        "No fue posible confirmar el nuevo intento. Consulta la solicitud antes de continuar.", 502);
    }
    return { state: "FACE_PENDING", message: "AUCO recibió el nuevo intento de validación por WhatsApp." };
  } finally {
    await lock.release();
  }
}
