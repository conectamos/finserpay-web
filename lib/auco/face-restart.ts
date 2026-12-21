import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import prisma from "@/lib/prisma";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { createAucoCreditClient } from "./client";
import { productionAucoEnabled, productionKeys } from "./config";
import { prepare } from "./draft";
import { hasAlerts, lockAucoNotices, writeReceipt } from "./evidence";
import { digest, fingerprint, openReceipt, sealReceipt, type Receipt, type Row } from "./record";
import { confirmOrganization } from "./server";

const reviewWindow = 24 * 60 * 60 * 1000;
const proofWindow = 5 * 60 * 1000;
const openDraft = `d."estado"='ABIERTO' AND d."currentStep"=4 AND d."creditoId" IS NULL
  AND COALESCE(d."expiresAt", d."createdAt"+interval '15 days')>clock_timestamp()`;
const eligibleProcess = `p."state" IN ('REVIEW','BLOCKED','FACE_PENDING') AND p."creditoId" IS NULL AND p."completedAt" IS NULL
  AND p."faceHash" IS NOT NULL AND p."docHash" IS NULL AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
  AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"=p."revision"-1 AND (a."state"='FACE_PENDING'
      OR (p."state"='FACE_PENDING' AND a."state"='FACE_RESERVED')))
  AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"<p."revision" AND a."state" NOT IN ('FACE_RESERVED','FACE_PENDING'))`;

// Only the webhook receiver can identify capture-only notices. A legacy
// manual confirmation may accompany a known technical block. The live
// response must still prove that every capture failed for a technical reason.
const notices = `(
      SELECT w."eventKey", w."receivedAt", w.finished,
        w.kind='veriface' AND w.status='APPROVED' AND w.finished IS TRUE AND NOT w."needsReview" AS approved,
        w.kind='veriface' AND w.status='BLOCKED' AND w."needsReview"
          AND w."eventKey"=encode(sha256(convert_to('finser.auco.capture-block.v1:'||w."processHash"||':'
            ||CASE WHEN w.finished THEN '1' ELSE '0' END,'UTF8')),'hex') AS capture_block,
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
const reasons = {
  FACE_PENDING: "AUCO aún no registra capturas. Puedes enviar una invitación nueva al mismo WhatsApp.",
  BLOCKED: "La invitación venció sin capturas. Puedes enviar una nueva al mismo WhatsApp.",
  CAPTURE_BLOCK: "AUCO confirmó errores de captura. Pide al cliente que esté solo en la foto, con buena luz, y que muestre las dos caras de la cédula sin reflejos.",
  CAPTURE_HISTORY: "AUCO confirmó que fallaron las fotos del intento anterior. Envía una validación nueva por WhatsApp en esta misma solicitud.",
  OCR_RECAPTURE: "AUCO leyó otra cédula en una foto intermedia. Solicita al cliente fotos nuevas de ambas caras de su cédula y una selfie. La firma seguirá bloqueada hasta completar la nueva validación.",
  REVIEW: "AUCO devolvió una captura incompleta. El cliente debe repetir las fotos de la cédula y la selfie.",
};
type Selected = Row & Parameters<typeof fingerprint>[0] & {
  draftVersion: string; source: Exclude<keyof typeof reasons, "OCR_RECAPTURE"> | null;
  ocrManualKey: string | null; technicalBlockKey: string | null; eligible: boolean;
};
const unavailable = (reason = "Esta solicitud no admite una nueva captura de identidad.") =>
  ({ available: false as const, reason });
const changed = () => new CreditApprovalError("AUCO_FACE_RESTART_CONFLICT",
  "La solicitud cambió o ya no permite otro intento. Consulta su estado antes de continuar.", 409);

async function inspect(id: number) {
  if (!productionAucoEnabled()) return unavailable();
  const keys = productionKeys();
  if (!keys.whatsapp) return unavailable();
  const [row] = await prisma.$queryRawUnsafe<Selected[]>(`
    SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei,
      d.payload, d.xmin::text AS "draftVersion", (${eligibleProcess}) AS eligible, ${sourceForRestart} AS source,
      ${ocrManualKey} AS "ocrManualKey", ${technicalBlockKey} AS "technicalBlockKey"
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND ${openDraft} AND p."creditoId" IS NULL AND p."docHash" IS NULL
      AND p."state" IN ('FACE_PENDING','BLOCKED','REVIEW')`, id);
  if (!row?.sealed) return unavailable();
  const prior = openReceipt(row);
  if (prior.faceRestart || prior.folioRedirect) return unavailable("Ya se solicitó un nuevo intento. Consulta el estado en AUCO.");
  if (!row.eligible || !row.faceHash) return unavailable();
  const source = row.source;
  if (!source) return unavailable("El resultado requiere revisión en AUCO antes de continuar.");
  const now = Date.now();
  const deadline = prior.startedAt + reviewWindow;
  const phone = prior.destination?.phone ?? prior.phone;
  const reference = prior.destination?.reference ?? row.processUuid;
  if (now >= deadline) return unavailable("Venció el plazo de 24 horas para solicitar una nueva captura.");
  if (prior.channel !== "whatsapp" || !prior.face || prior.identityAt || prior.identityRejection || prior.manualFace ||
      prior.original || prior.signature || prior.signed || prior.surnameReview || prior.verifyingSince ||
      !Number.isSafeInteger(prior.startedAt) || !Number.isSafeInteger(prior.contactAuthorizedAt) ||
      !prior.contactAuthorizedAt || prior.contactAuthorizedAt < prior.startedAt || prior.contactAuthorizedAt > now ||
      !Number.isSafeInteger(prior.actorId) || prior.actorId <= 0 || prior.startedAt > now ||
      prior.documentNumber !== row.clienteDocumento || prior.fingerprint !== fingerprint(row) ||
      !/^\+573\d{9}$/.test(phone)) return unavailable();

  const draft = await prepare(id, prior);
  const seal = readFinancingTermsSeal(prior.snapshot.financialTermsSeal);
  if (!seal || seal.checksum !== readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum ||
      draft.fingerprint !== prior.fingerprint || draft.signer.identification !== prior.documentNumber ||
      draft.signer.name !== prior.fullName || draft.signer.phone !== prior.phone ||
      draft.signer.email !== prior.email || seal.snapshot.folio !== prior.snapshot.aucoFolio ||
      seal.snapshot.documento !== prior.documentNumber) return unavailable();

  const api = createAucoCreditClient(keys);
  const input = { reference, documentNumber: prior.documentNumber, name: prior.fullName,
    code: prior.face, channel: "whatsapp" as const, phone };
  let recovery: keyof typeof reasons = source;
  let allowAlternatePhone = false;
  try {
    if (source === "CAPTURE_BLOCK" && row.technicalBlockKey) {
      allowAlternatePhone = await api.inspectFaceRestart(input, source, true, true);
    }
    if (!allowAlternatePhone && !await api.inspectFaceRestart(input, source, true)) {
      if ((source === "BLOCKED" || source === "FACE_PENDING" || source === "CAPTURE_BLOCK") &&
          await api.inspectFaceRestart(input, "CAPTURE_HISTORY", true)) {
        recovery = "CAPTURE_HISTORY";
      } else {
        return unavailable(source === "FACE_PENDING"
          ? "AUCO no confirmó una invitación sin usar. Consulta el estado de la validación."
          : "AUCO no confirmó un error de captura recuperable. Revisa la validación en AUCO.");
      }
    }
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "AUCO_CAPTURE_OCR_MISMATCH") throw error;
    if (source !== "CAPTURE_HISTORY" || !row.ocrManualKey ||
        !await api.inspectFaceRestart(input, "OCR_RECAPTURE", true)) {
      return unavailable("AUCO leyó un número de cédula distinto al de la solicitud en una de las fotos. Contrasta el documento original antes de continuar.");
    }
    recovery = "OCR_RECAPTURE";
  }
  return { available: true as const, row, prior, phone, reference, deadline, keys, api, source, recovery, allowAlternatePhone };
}

type Eligible = Extract<Awaited<ReturnType<typeof inspect>>, { available: true }>;

function makeProof({ row, prior, phone, recovery, allowAlternatePhone }: Eligible, actorId: number, expiresAt: number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  const mac = createHmac("sha256", Buffer.from(key, "base64url"))
    .update(JSON.stringify(["finser.auco.face-restart.v1", actorId, row.draftId, row.processUuid, row.revision,
      row.faceHash, row.state, row.source, recovery, row.draftVersion, prior.fingerprint, phone, expiresAt,
      ...(recovery === "OCR_RECAPTURE" ? [row.ocrManualKey] : []),
      ...(allowAlternatePhone ? ["alternate-phone", row.technicalBlockKey] : [])])).digest("hex");
  return `${expiresAt}.${mac}`;
}

export async function inspectAucoFaceRestart(id: number, actorId: number) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0) throw changed();
  const current = await inspect(id);
  if (!current.available) return current;
  const expiresAt = Math.min(current.deadline, Date.now() + proofWindow);
  if (expiresAt <= Date.now()) return unavailable();
  return { available: true, reason: reasons[current.recovery], suffix: current.phone.slice(-4),
    ...(current.allowAlternatePhone ? { allowAlternatePhone: true as const } : {}),
    proof: makeProof(current, actorId, expiresAt) };
}

async function reserve({ row }: Eligible, next: Receipt, expiresAt: number) {
  const sealed = sealReceipt({ ...row, state: "FACE_RESERVED", revision: row.revision + 1 }, next);
  const saved = await prisma.$transaction(async tx => {
    // Match the webhook receiver's lock and start the reservation with a fresh view of the inbox.
    await lockAucoNotices(tx, [row.faceHash]);
    const [result] = await tx.$queryRawUnsafe<Row[]>(`
    WITH locked AS (
      SELECT d.id FROM public."CreditoBorrador" d
      WHERE d.id=$1 AND d.xmin::text=$2 AND ${openDraft} FOR UPDATE
    ), reserved AS (
      UPDATE public."AucoFactoryProcess" p
      SET "state"='FACE_RESERVED', "revision"=p."revision"+1, "sealed"=$3,
        "faceHash"=NULL, "updatedAt"=clock_timestamp()
      WHERE p."draftId" IN (SELECT id FROM locked) AND p."revision"=$4
        AND p."processUuid"=$5::uuid AND p."faceHash"=$6 AND p."sealed"=$7
        AND clock_timestamp()<to_timestamp($8::double precision / 1000) AND ${eligibleProcess}
        AND ${sourceForRestart}=$9 AND ($10::text IS NULL OR ${ocrManualKey}=$10)
        AND ($11::text IS NULL OR ${technicalBlockKey}=$11)
      RETURNING p.*
    ), audited AS (
      INSERT INTO public."AucoFactoryAudit" ("draftId","revision","state")
      SELECT "draftId","revision","state" FROM reserved
    ) SELECT * FROM reserved`, row.draftId, row.draftVersion, sealed,
      row.revision, row.processUuid, row.faceHash, row.sealed, expiresAt, row.source,
      next.faceRestart?.ocrManualKey ?? null, next.faceRestart?.technicalBlockKey ?? null);
    return result;
  });
  if (!saved || saved.revision !== row.revision + 1) throw changed();
  return saved;
}

export async function restartAucoFace(id: number, actorId: number, proof: string, alternatePhone?: string) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0 || !/^\d{13}\.[a-f0-9]{64}$/.test(proof)) throw changed();
  if (alternatePhone !== undefined && !/^3\d{9}$/.test(alternatePhone)) throw changed();
  const expiresAt = Number(proof.slice(0, 13));
  if (expiresAt <= Date.now() || expiresAt > Date.now() + proofWindow) throw changed();
  const lock = await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw changed();
  try {
    const current = await inspect(id);
    if (!current.available || expiresAt > current.deadline ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(makeProof(current, actorId, expiresAt)))) throw changed();
    const { row, prior, phone, reference, keys, api } = current;
    const nextPhone = alternatePhone === undefined ? phone : "+57" + alternatePhone;
    if (alternatePhone !== undefined && (!current.allowAlternatePhone || !row.technicalBlockKey || nextPhone === phone)) {
      throw changed();
    }
    if (!row.sealed || !row.faceHash || (!["CAPTURE_BLOCK", "CAPTURE_HISTORY"].includes(current.source) &&
        await hasAlerts(prisma, row))) throw changed();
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
      fingerprint: prior.fingerprint,
      snapshot: prior.snapshot,
      phone: prior.phone,
      email: prior.email,
      fullName: prior.fullName,
      documentNumber: prior.documentNumber,
      destination: { reference: nextReference, phone: nextPhone, changes },
      faceRestart: {
        ...(current.recovery === "OCR_RECAPTURE" && row.ocrManualKey ? { ocrManualKey: row.ocrManualKey } : {}),
        ...(current.allowAlternatePhone && row.technicalBlockKey ? { technicalBlockKey: row.technicalBlockKey } : {}),
        actorId, at, previousFaceHash: row.faceHash, previousReference: reference,
        previousRevision: row.revision, previousSealed: row.sealed,
      },
    };
    const reserved = await reserve(current, next, expiresAt);
    try {
      const { code } = await api.createFace({ reference: nextReference, name: next.fullName,
        documentNumber: next.documentNumber, phone: nextPhone, channel: "whatsapp" });
      const nextHash = digest("veriface:" + code);
      if (nextHash === row.faceHash || next.destination?.changes.some(change => change.previousFaceHash === nextHash)) {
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
