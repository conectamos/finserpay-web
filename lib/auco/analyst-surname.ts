import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import prisma from "@/lib/prisma";
import { createAucoCreditClient, type AucoSurnameReview } from "./client";
import { productionAucoEnabled, productionKeys } from "./config";
import { prepare } from "./draft";
import { hasAlerts, writeReceipt } from "./evidence";
import { transition, type Prepared } from "./flow";
import type { originalIdentityProof } from "./original-identity";
import { fingerprint, openReceipt, sealReceipt, type Receipt, type Row } from "./record";
import { confirmOrganization } from "./server";
import { verifyAucoPdf } from "./verify";

const closed = "No hay una diferencia de apellido que se pueda revisar en esta solicitud. No repitas el envío.";
const changed = "La solicitud o la validación cambió. Vuelve a buscar la solicitud.";
const windowMs = 24 * 60 * 60 * 1000;
const proofLifetime = 5 * 60 * 1000;
type Selected = Row & Parameters<typeof fingerprint>[0] & { draftVersion: string };
type Decision = { proof: string; surname: string; confirmed: true };
export class SurnameReviewError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}
const canonical = (value: unknown) => typeof value === "string"
  ? value.normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase() : "";

// Only a facial review, never a failed upload, signed document or previous decision.
// The approved notification binds this review to the same invitation as the live GET.
async function selected(id: number) {
  const [row] = await prisma.$queryRawUnsafe<Selected[]>(`
    SELECT p.*, d."id", d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento",
           d."imei", d."payload", d.xmin::text AS "draftVersion"
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND p."state"='REVIEW' AND p."creditoId" IS NULL AND p."completedAt" IS NULL
      AND p."faceHash" IS NOT NULL AND p."docHash" IS NULL AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
      AND d."estado"='ABIERTO' AND d."currentStep"=4 AND d."creditoId" IS NULL
      AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()
      AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
        AND a."revision"=p."revision"-1 AND a."state"='FACE_PENDING')
      AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
        AND a."revision"<p."revision" AND a."state" NOT IN ('FACE_RESERVED','FACE_PENDING'))
      AND EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."kind"='veriface'
        AND w."processHash"=p."faceHash" AND w."status"='APPROVED' AND w.finished AND NOT w."needsReview")
    `, id);
  return row;
}

async function inspect(id: number, actor: number) {
  if (!Number.isSafeInteger(actor) || actor <= 0) throw new SurnameReviewError(closed, 403);
  const result = await inspectEvidence(id);
  return result?.candidate ? result : null;
}

async function inspectEvidence(id: number, automatic = false) {
  if (!productionAucoEnabled()) return null;
  const keys = productionKeys();
  if (!keys.whatsapp) return null;
  const row = await selected(id);
  if (!row || await hasAlerts(prisma, row)) return null;
  const receipt = openReceipt(row);
  const phone = receipt.destination?.phone ?? receipt.phone;
  if (receipt.channel !== "whatsapp" || !receipt.contactAuthorizedAt || !receipt.face || receipt.identityRejection ||
      !Number.isSafeInteger(receipt.contactAuthorizedAt) || receipt.contactAuthorizedAt < receipt.startedAt ||
      receipt.contactAuthorizedAt > Date.now() ||
      receipt.identityAt || receipt.surnameReview || receipt.original || receipt.signature ||
      receipt.signed || receipt.verifyingSince || receipt.ticket || receipt.mobile ||
      !Number.isSafeInteger(receipt.startedAt) || Date.now() >= receipt.startedAt + windowMs ||
      receipt.fingerprint !== fingerprint(row) || receipt.documentNumber !== row.clienteDocumento ||
      !/^\+573\d{9}$/.test(phone)) return null;
  const terms = readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
  if (!terms || terms.snapshot.documento !== receipt.documentNumber ||
      terms.snapshot.folio !== receipt.snapshot.aucoFolio || receipt.snapshot.clienteNombre !== receipt.fullName) return null;
  const api = createAucoCreditClient(keys);
  const query = {
    reference: receipt.destination?.reference ?? row.processUuid, code: receipt.face,
    name: receipt.fullName, documentNumber: receipt.documentNumber, channel: "whatsapp" as const, phone,
  };
  const candidate = await api.inspectSurname(query, automatic);
  const context = { row, receipt, phone, keys, api, query, checksum: terms.checksum };
  if (candidate === null) return { ...context, candidate };
  if (!Number.isSafeInteger(candidate.approvedAt) || candidate.approvedAt < receipt.startedAt ||
      candidate.approvedAt > Date.now() + 60000 || !/^[a-f0-9]{64}$/.test(candidate.digest)) return null;
  // Some DataCrédito approvals provide only the canonical full name. Both
  // provider readings must already agree on the exact given-name boundary.
  const first = canonical(receipt.snapshot.clientePrimerApellido);
  const second = canonical(receipt.snapshot.clienteSegundoApellido);
  if (!canonical(receipt.fullName).endsWith(" " + candidate.registeredSurname) ||
      ((first || second) && [first, second].filter(Boolean).join(" ") !== candidate.registeredSurname)) return null;
  return { ...context, candidate };
}

function proofFor(row: Selected, actor: number, candidate: AucoSurnameReview, expiresAt: number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  const mac = createHmac("sha256", Buffer.from(key, "base64url"))
    .update(JSON.stringify(["auco-surname-v1", actor, row.draftId, row.processUuid, row.revision,
      row.faceHash, fingerprint(row), candidate.digest, expiresAt])).digest("hex");
  return String(expiresAt) + "." + mac;
}

export async function inspectAnalystSurname(id: number, actor: number) {
  const result = await inspect(id, actor);
  if (!result) return { available: false, reason: closed };
  const { row, receipt, candidate, phone } = result;
  const expiresAt = Math.min(Date.now() + proofLifetime, receipt.startedAt + windowMs);
  return { available: true, registeredSurname: candidate.registeredSurname, readSurname: candidate.readSurname,
    suffix: phone.slice(-4), expiresAt, proof: proofFor(row, actor, candidate, expiresAt) };
}

// This is the only exit from an eligible REVIEW. Seal the decision and
// append its revision atomically. Normal webhook/refresh writes still reject REVIEW.
async function resume(row: Selected, receipt: Receipt, expiresAt: number) {
  const sealed = sealReceipt({ ...row, revision: row.revision + 1, state: "FACE_PENDING" }, receipt);
  const [updated] = await prisma.$queryRawUnsafe<Row[]>(`
    WITH locked AS (
      SELECT d.id FROM public."CreditoBorrador" d WHERE d.id=$1 AND d.xmin::text=$2
        AND d."estado"='ABIERTO' AND d."currentStep"=4 AND d."creditoId" IS NULL
        AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now() FOR UPDATE
    ), resumed AS (
      UPDATE public."AucoFactoryProcess" p
         SET "state"='FACE_PENDING', "revision"="revision"+1, "sealed"=$3, "updatedAt"=now()
       WHERE p."draftId" IN (SELECT id FROM locked) AND p."state"='REVIEW'
         AND p."revision"=$4 AND p."processUuid"=$5::uuid AND p."faceHash"=$6 AND p."docHash" IS NULL
         AND p."creditoId" IS NULL AND p."completedAt" IS NULL AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
         AND clock_timestamp() < to_timestamp($7::double precision / 1000)
         AND EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."kind"='veriface'
           AND w."processHash"=p."faceHash" AND w."status"='APPROVED' AND w.finished AND NOT w."needsReview")
         AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."processHash"=p."faceHash" AND w."needsReview")
         AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
           AND a."revision"<p."revision" AND a."state" NOT IN ('FACE_RESERVED','FACE_PENDING'))
       RETURNING p.*
    ), audited AS (
      INSERT INTO public."AucoFactoryAudit" ("draftId","revision","state")
        SELECT "draftId","revision","state" FROM resumed
    ) SELECT * FROM resumed`, row.draftId, row.draftVersion, sealed, row.revision, row.processUuid, row.faceHash, expiresAt);
  if (!updated) throw new SurnameReviewError(changed);
  return updated;
}

type Inspected = NonNullable<Awaited<ReturnType<typeof inspectEvidence>>>;

function matchesDraft({ receipt, checksum }: Inspected, draft: Prepared) {
  const seal = readFinancingTermsSeal(draft.snapshot.financialTermsSeal);
  return seal && checksum === seal.checksum && draft.fingerprint === receipt.fingerprint &&
    draft.signer.name === receipt.fullName && draft.signer.identification === receipt.documentNumber &&
    draft.signer.phone === receipt.phone && draft.signer.email === receipt.email;
}

// Called only under the factory operation lock. The browser never supplies
// a name, authorization, assessment or destination for this decision.
export async function resumeAutomaticSurname(
  expected: Pick<Row, "draftId" | "processUuid" | "revision">,
  draft: Prepared,
  originalIdentity: typeof originalIdentityProof,
  recheckedBy?: number,
) {
  if (recheckedBy !== undefined && (!Number.isSafeInteger(recheckedBy) || recheckedBy <= 0)) return null;
  const result = await inspectEvidence(expected.draftId, true);
  if (!result || !matchesDraft(result, draft)) return null;
  const { row, receipt, candidate, keys } = result;
  if (row.processUuid !== expected.processUuid || row.revision !== expected.revision) return null;
  const expiresAt = receipt.startedAt + windowMs;
  if (candidate === null) {
    // A named recheck can resume an ordinary approval after delayed evidence.
    // Never synthesize a surname override or accept identity here. The ordinary
    // transition must read the same invitation twice before reserving a folio.
    if (!recheckedBy) return null;
    const face = await result.api.getFace(result.query);
    if (face.status !== "APPROVED" || !Number.isSafeInteger(face.approvedAt) ||
        face.approvedAt < receipt.startedAt || face.approvedAt >= expiresAt ||
        face.approvedAt > Date.now() + 60000) return null;
    await confirmOrganization(keys);
    if (Date.now() >= expiresAt || await hasAlerts(prisma, row)) return null;
    receipt.recheckedBy = recheckedBy;
    return { row: await resume(row, receipt, expiresAt), receipt };
  }
  const assessmentId = receipt.snapshot.dataCreditoAssessmentId;
  if (typeof assessmentId !== "string" || !assessmentId || draft.snapshot.dataCreditoAssessmentId !== assessmentId ||
      receipt.snapshot.creditRiskExceptionId || receipt.snapshot.manualSaleAuthorizationId) return null;
  const originalProof = await originalIdentity(row.draftId, {
    assessmentId, documentNumber: receipt.documentNumber, fullName: receipt.fullName,
    registeredSurname: candidate.registeredSurname,
  });
  if (!originalProof || !/^[a-f0-9]{64}$/.test(originalProof)) return null;
  await confirmOrganization(keys);
  const reviewedAt = Date.now();
  if (reviewedAt >= expiresAt || candidate.approvedAt > reviewedAt + 60000) return null;
  if (recheckedBy) receipt.recheckedBy = recheckedBy;
  receipt.surnameReview = {
    ...candidate, method: "DATACREDITO", originalProof, reviewedAt, sourceRevision: row.revision,
  };
  return { row: await resume(row, receipt, expiresAt), receipt };
}

export async function approveAnalystSurname(id: number, actor: number, decision: Decision) {
  if (decision.confirmed !== true || !/^\d{13}\.[a-f0-9]{64}$/.test(decision.proof) ||
      !canonical(decision.surname) || decision.surname.length > 120) throw new SurnameReviewError(changed, 400);
  const expiresAt = Number(decision.proof.slice(0, 13));
  if (expiresAt <= Date.now() || expiresAt > Date.now() + proofLifetime) throw new SurnameReviewError(changed);
  const lock = await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw new SurnameReviewError("Hay otra operación en curso. Consulta el estado antes de continuar.");
  try {
    const result = await inspect(id, actor);
    if (!result) throw new SurnameReviewError(closed);
    const { row, receipt, candidate, keys, api } = result;
    if (!timingSafeEqual(Buffer.from(decision.proof), Buffer.from(proofFor(row, actor, candidate, expiresAt)))) {
      throw new SurnameReviewError(changed);
    }
    if (canonical(decision.surname) !== candidate.registeredSurname) {
      throw new SurnameReviewError("Los apellidos no coinciden con el registro. Revisa la cédula antes de continuar.", 400);
    }
    const draft = await prepare(id, receipt);
    if (!matchesDraft(result, draft)) throw new SurnameReviewError(changed);
    await confirmOrganization(keys);
    const reviewedAt = Date.now();
    if (reviewedAt >= expiresAt || reviewedAt >= receipt.startedAt + windowMs) throw new SurnameReviewError(changed);
    receipt.surnameReview = { ...candidate, actorId: actor, reviewedAt, sourceRevision: row.revision };
    const resumed = await resume(row, receipt, expiresAt);
    // The ordinary WhatsApp path rereads the approved attempt twice, checks
    // the frozen folio, then commits SIGN_RESERVED before the only remote POST.
    try {
      const status = await transition({ row: resumed, receipt, draft, actorId: actor, action: "refresh" }, {
        api, whatsapp: true, authorize: () => confirmOrganization(keys),
        save: (current, phase, data) => writeReceipt(prisma, current, phase, data),
        alerted: current => hasAlerts(prisma, current), verify: verifyAucoPdf,
      });
      if (status.state === "SIGN_PENDING") {
        return { sent: true, message: "AUCO recibió el folio para firma por WhatsApp. El cliente debe completar la firma en el chat." };
      }
      if (status.state === "REVIEW" || status.state === "BLOCKED") {
        return { sent: false, message: "La revisión se registró, pero AUCO requiere verificación. No repitas el envío ni entregues el equipo." };
      }
    } catch {
      // A response may be lost after a provider reservation. Never replay a send.
    }
    return { sent: false, pending: true, message: "Revisión registrada. Consulta el estado en la fábrica antes de continuar. No repitas el envío." };
  } finally { await lock.release(); }
}
