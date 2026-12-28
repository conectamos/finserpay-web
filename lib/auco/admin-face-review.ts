import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import prisma from "@/lib/prisma";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { type AucoCreditClient, createAucoCreditClient } from "./client";
import { productionAucoEnabled, productionKeys } from "./config";
import { prepare } from "./draft";
import { hasAlerts, lockAucoNotices } from "./evidence";
import { manualFaceKey } from "./production-webhook";
import { digest, fingerprint, isInitialWhatsappContact, matchesAdministrativeFace, openReceipt, sealReceipt, type Receipt, type Row } from "./record";
import { confirmOrganization, recheckAucoReview } from "./server";

const reviewWindow = 86_400_000;
const proofWindow = 300_000;
const conflict = () => new CreditApprovalError(
  "AUCO_ADMIN_REVIEW_CONFLICT", "La solicitud o la evidencia cambió. Consulta el proceso activo en AUCO.", 409,
);
type Notice = { eventKey: string; kind: string; status: string; finished: boolean | null;
  needsReview: boolean; receivedAt: string };
type Candidate = Row & Parameters<typeof fingerprint>[0] & {
  draftVersion: string; processVersion: string; history: string[]; notices: Notice[];
};

const query = `
  SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei, d.payload,
    d.xmin::text AS "draftVersion", p.xmin::text AS "processVersion",
    (SELECT CASE WHEN min(a.revision)=1 AND max(a.revision)=p.revision AND count(*)=p.revision
      THEN array_agg(a.state::text ORDER BY a.revision) END
      FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId") AS history,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('eventKey',w."eventKey",'kind',w.kind,'status',w.status,
      'finished',w.finished,'needsReview',w."needsReview",'receivedAt',w."receivedAt") ORDER BY w."eventKey"),'[]'::jsonb)
      FROM public."AucoWebhookInbox" w WHERE w."processHash"=p."faceHash") AS notices
  FROM public."AucoFactoryProcess" p
  JOIN public."CreditoBorrador" d ON d.id=p."draftId"
  WHERE p."draftId"=$1 AND p.state IN ('BLOCKED','REVIEW') AND p."creditoId" IS NULL AND p."completedAt" IS NULL
    AND p."faceHash" IS NOT NULL AND p."docHash" IS NULL AND p."mobileHash" IS NULL AND p."ticketHash" IS NULL
    AND d.estado='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL
    AND d."closedAt" IS NULL AND d."closedReason" IS NULL
    AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
    AND NOT EXISTS (SELECT 1 FROM public."VeriffIdentityValidation" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroProcess" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroDraftDispatch" x WHERE x."draftId"=d.id)`;

function reviewableHistory(row: Candidate, receipt: Receipt) {
  const restart = receipt.faceRestart;
  const destination = receipt.destination;
  const states = restart
    ? ["FACE_RESERVED", "FACE_PENDING", "BLOCKED", "FACE_RESERVED", "FACE_PENDING", row.state]
    : ["FACE_RESERVED", "FACE_PENDING", row.state];
  if (row.revision !== states.length || !Array.isArray(row.history) || row.history.length !== states.length ||
      !row.history.every((state, i) => state === states[i])) return false;
  // The first invitation may use the customer's explicitly authorized number.
  if (!restart) return isInitialWhatsappContact(row,receipt);
  return !!restart?.manualMismatch && !!destination &&
    restart.previousRevision === 3 &&
    /^[a-f0-9]{64}$/.test(restart.manualMismatch.digest) &&
    !!restart.previousSealed && /^[a-f0-9]{64}$/.test(restart.previousFaceHash) &&
    restart.previousFaceHash !== row.faceHash && !!restart.previousReference &&
    restart.previousReference !== destination.reference &&
    !restart.ocrManualKey && !restart.technicalBlockKey && !restart.additionalCapture && !restart.expiredRenewal &&
    Number.isSafeInteger(restart.actorId) && restart.actorId > 0 &&
    restart.at === receipt.startedAt && restart.at === receipt.contactAuthorizedAt;
}

function reviewableNotices(notices: Notice[], faceHash: string, contactAt: number, deadline: number) {
  if (!Array.isArray(notices)) return false;
  if (!notices.length) return true;
  if (notices.length !== 1) return false;
  const item = notices[0], receivedAt = new Date(item.receivedAt).getTime();
  return item.eventKey === manualFaceKey(faceHash) &&
    item.kind === "veriface" && item.status === "VALIDATED" && item.finished === true &&
    typeof item.needsReview === "boolean" && Number.isSafeInteger(receivedAt) &&
    receivedAt >= contactAt && receivedAt < deadline && receivedAt <= Date.now();
}

function guardianReviewNotices(row: Candidate, receipt: Receipt, contactAt: number, deadline: number) {
  // Require the authenticated block and subsequent manual decision for the
  // initial invitation. An unmatched or additional alert stays unresolved.
  if (!row.faceHash || receipt.faceRestart || row.revision !== 3 || row.notices.length !== 2) return null;
  const blockedEventKey = digest("finser.auco.blocked-face-alert.v1:" + row.faceHash + ":1");
  const validatedEventKey = digest("finser.auco.manual-face-alert.v1:" + row.faceHash);
  const blocked = row.notices.find(notice => notice.eventKey === blockedEventKey);
  const validated = row.notices.find(notice => notice.eventKey === validatedEventKey);
  if (!blocked || !validated || blocked.status !== "BLOCKED" || validated.status !== "VALIDATED" ||
      [blocked, validated].some(notice => notice.kind !== "veriface" || notice.finished !== true || notice.needsReview !== true)) return null;
  const blockedAt = Date.parse(blocked.receivedAt);
  const validatedAt = Date.parse(validated.receivedAt);
  if (!Number.isSafeInteger(blockedAt) || !Number.isSafeInteger(validatedAt) ||
      blockedAt < contactAt || blockedAt >= validatedAt || validatedAt >= deadline || validatedAt > Date.now()) return null;
  return { blockedEventKey, validatedEventKey, blockedAt, validatedAt };
}

async function inspect(id: number, guardianOnly = false, preview?: AucoCreditClient) {
  if (!productionAucoEnabled()) return null;
  const keys = productionKeys();
  if (!keys.whatsapp) return null;
  const [row] = await prisma.$queryRawUnsafe<Candidate[]>(query, id);
  if (!row?.sealed || !row.faceHash) return null;
  const receipt = openReceipt(row);
  const now = Date.now();
  const deadline = receipt.startedAt + reviewWindow;
  const phone = receipt.destination?.phone ?? receipt.phone;
  const reference = receipt.destination?.reference ?? row.processUuid;
  const contactAt = receipt.contactAuthorizedAt;
  if (receipt.channel !== "whatsapp" || !receipt.face || digest("veriface:" + receipt.face) !== row.faceHash ||
      !phone || !/^\+573\d{9}$/.test(phone) || !reference ||
      receipt.identityAt !== undefined || receipt.administrativeFace || receipt.manualFace || receipt.portalFace ||
      receipt.surnameReview || receipt.partialFace || receipt.finalFace || receipt.identityRejection || receipt.folioRedirect ||
      receipt.signature || receipt.original || receipt.signed || receipt.signatureReminder || receipt.verifyingSince ||
      receipt.priorRejection || receipt.signatureTimeline || receipt.ticket || receipt.mobile ||
      !Number.isSafeInteger(receipt.actorId) || receipt.actorId <= 0 ||
      !Number.isSafeInteger(receipt.startedAt) || !contactAt || !Number.isSafeInteger(contactAt) ||
      contactAt < receipt.startedAt || contactAt > now || now >= deadline ||
      receipt.snapshot.clienteDocumento !== receipt.documentNumber || receipt.snapshot.clienteNombre !== receipt.fullName ||
      receipt.documentNumber !== row.clienteDocumento || receipt.fingerprint !== fingerprint(row) ||
      !reviewableHistory(row, receipt) ||
      await hasAlerts(prisma, { ...row, faceHash: null }, receipt.faceRestart)) return null;
  const guardianReview = guardianReviewNotices(row, receipt, contactAt, deadline);
  if (!guardianReview && (guardianOnly || !reviewableNotices(row.notices, row.faceHash, contactAt, deadline))) return null;

  const draft = await prepare(id, receipt);
  const seal = readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
  const liveSeal = readFinancingTermsSeal(draft.snapshot.financialTermsSeal);
  if (!seal || seal.checksum !== liveSeal?.checksum || seal.snapshot.documento !== receipt.documentNumber ||
      seal.snapshot.folio !== receipt.snapshot.aucoFolio || draft.snapshot.aucoFolio !== receipt.snapshot.aucoFolio ||
      draft.fingerprint !== receipt.fingerprint || draft.signer.identification !== receipt.documentNumber ||
      draft.signer.name !== receipt.fullName || draft.signer.phone !== receipt.phone || draft.signer.email !== receipt.email) return null;
  const api = preview ?? createAucoCreditClient(keys);
  const input = { code: receipt.face, reference, channel: "whatsapp" as const,
    phone, name: receipt.fullName, documentNumber: receipt.documentNumber };
  let evidenceDigest = guardianReview
    ? await api.inspectGuardianManualFace(input, contactAt, guardianReview.validatedAt,
      guardianReview.blockedEventKey, guardianReview.validatedEventKey)
    : await api.inspectManualMismatchRestart(input, contactAt, true);
  // When photos span attempts or the Guardian alert requires portal review,
  // only a named Central user may confirm the exact accepted evidence.
  let guardianPortalReview: true | undefined;
  if (!evidenceDigest && !guardianOnly && guardianReview) {
    evidenceDigest = await api.inspectGuardianPortalFace(input, contactAt, guardianReview.validatedAt,
      guardianReview.blockedEventKey, guardianReview.validatedEventKey);
    if (evidenceDigest) guardianPortalReview = true;
  }
  // A decision explicitly reviewed in the AUCO portal may have no webhook
  // and no attributable provider reviewer. Only the original invitation and
  // an empty inbox qualify for this named Central review.
  let centralPortalReview: true | undefined;
  if (!evidenceDigest && !guardianOnly && !guardianReview && row.notices.length === 0 &&
      !receipt.faceRestart && row.revision === 3) {
    evidenceDigest = await api.inspectCentralPortalValidatedMismatch(input, contactAt);
    if (evidenceDigest) centralPortalReview = true;
  }
  if (!evidenceDigest || !/^[a-f0-9]{64}$/.test(evidenceDigest)) return null;
  return { row, receipt, phone, keys, deadline, evidenceDigest, checksum: seal.checksum, guardianReview, guardianPortalReview, centralPortalReview };
}

type Eligible = NonNullable<Awaited<ReturnType<typeof inspect>>>;
function reviewProof({ row, receipt, evidenceDigest, checksum, centralPortalReview, guardianPortalReview }: Eligible, actorId: number, expiresAt: number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  return `${expiresAt}.${createHmac("sha256",Buffer.from(key,"base64url"))
    .update(JSON.stringify(["finser.auco.admin-review.v1", actorId, expiresAt, row.draftId, row.processUuid, row.revision,
      row.draftVersion, row.processVersion, row.faceHash, receipt.faceRestart?.previousFaceHash,
      receipt.fingerprint, row.notices, checksum, evidenceDigest, centralPortalReview === true, guardianPortalReview === true]))
    .digest("hex")}`;
}

function validId(id: number) {
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
}

export async function inspectAucoAdministrativeReview(id: number, actorId: number, preview?: AucoCreditClient) {
  if (!validId(id) || !validId(actorId)) throw conflict();
  const candidate = await inspect(id, false, preview);
  if (!candidate) return { available: false as const };
  const expiresAt = Math.min(candidate.deadline, Date.now() + proofWindow);
  if (expiresAt <= Date.now()) return { available: false as const };
  return { available: true as const, suffix: candidate.phone.slice(-4), proof: reviewProof(candidate, actorId, expiresAt),
    ...(candidate.guardianReview ? { guardianReview: true as const } : {}),
    ...(candidate.guardianPortalReview ? { guardianPortalReview: true as const } : {}),
    ...(candidate.centralPortalReview ? { centralPortalReview: true as const } : {}),
    ...(candidate.receipt.signatureDelivery?.channel === "email" ? { signatureChannel: "email" as const } : {}) };
}

type Reviewer = { source: "CENTRAL"; actorId: number; reason: string } | { source: "AUCO" };

async function saveReview(candidate: Eligible, expiresAt: number, reviewer: Reviewer) {
  const id = candidate.row.draftId;
  const { row, receipt, evidenceDigest, guardianReview, centralPortalReview, guardianPortalReview } = candidate;
  if (centralPortalReview && (reviewer.source !== "CENTRAL" || row.notices.length !== 0 || guardianReview)) throw conflict();
  if (guardianPortalReview && (reviewer.source !== "CENTRAL" || !guardianReview || centralPortalReview)) throw conflict();
  const target: Row = { ...row, state: "FACE_APPROVED", revision: row.revision + 1 };
  return prisma.$transaction(async tx => {
    const restart = receipt.faceRestart;
    await lockAucoNotices(tx,[restart?.previousFaceHash, row.faceHash]);
    const [live] = await tx.$queryRawUnsafe<Candidate[]>(query + " FOR UPDATE OF p,d", id);
    const reviewedAt = Date.now();
    if (!live || !isDeepStrictEqual(live, row) || reviewedAt >= expiresAt ||
        await hasAlerts(tx, { ...row, faceHash: null }, restart)) throw conflict();
    // Preserve the original notices and the source of the review in the receipt.
    if (guardianReview) {
      // Resolve only the authenticated block and its final manual decision.
      const resolved = await tx.$queryRawUnsafe<{ eventKey: string }[]>(`
        UPDATE public."AucoWebhookInbox" SET "needsReview"=false
        WHERE "processHash"=$1 AND kind='veriface' AND finished IS TRUE AND "needsReview"
          AND (("eventKey"=$2 AND status='BLOCKED') OR ("eventKey"=$3 AND status='VALIDATED'))
        RETURNING "eventKey"`, row.faceHash, guardianReview.blockedEventKey, guardianReview.validatedEventKey);
      if (resolved.length !== 2 || !resolved.some(notice => notice.eventKey === guardianReview.blockedEventKey) ||
          !resolved.some(notice => notice.eventKey === guardianReview.validatedEventKey)) throw conflict();
    } else if (live.notices[0]?.needsReview === true) {
      const resolved = await tx.$queryRawUnsafe<{ eventKey: string }[]>(`
        UPDATE public."AucoWebhookInbox" SET "needsReview"=false
        WHERE "processHash"=$1 AND "eventKey"=$2 AND kind='veriface' AND status='VALIDATED'
          AND finished IS TRUE AND "needsReview" RETURNING "eventKey"`, row.faceHash, live.notices[0].eventKey);
      if (resolved.length !== 1 || resolved[0].eventKey !== live.notices[0].eventKey) throw conflict();
    }
    const next: Receipt = { ...receipt, identityAt: reviewedAt,
      ...(reviewer.source === "CENTRAL" ? { recheckedBy: reviewer.actorId } : {}),
      administrativeFace: { digest: evidenceDigest, sourceRevision: row.revision, reviewedAt,
        ...(reviewer.source === "CENTRAL" ? { actorId: reviewer.actorId, reason: reviewer.reason,
          ...(centralPortalReview ? { centralPortalReview } : { attributed: true as const }) }
          : { source: "AUCO" as const, reason: "Decisión manual de AUCO consultada y verificada contra sus avisos autenticados." }),
        ...(guardianReview ? { guardianReview } : {}),
        ...(guardianPortalReview ? { guardianPortalReview } : {}) } };
    const sealed = sealReceipt(target, next);
    if (!matchesAdministrativeFace(target, next, evidenceDigest) ||
        await hasAlerts(tx, target, restart, undefined, next.administrativeFace)) throw conflict();
    const [saved] = await tx.$queryRawUnsafe<{ revision: number }[]>(`
      WITH approved AS (
        UPDATE public."AucoFactoryProcess" SET state='FACE_APPROVED', revision=revision+1, sealed=$3,
          "updatedAt"=clock_timestamp()
        WHERE "draftId"=$1 AND revision=$2 AND state IN ('BLOCKED','REVIEW')
          AND "creditoId" IS NULL AND "docHash" IS NULL RETURNING "draftId", revision, state
      ), audited AS (
        INSERT INTO public."AucoFactoryAudit" ("draftId",revision,state)
        SELECT "draftId",revision,state FROM approved
      ) SELECT revision FROM approved`, id, row.revision, sealed);
    if (saved?.revision !== target.revision) throw conflict();
    return { row: { ...target, sealed }, receipt: next };
  });
}

// Called only under the existing request operation lock. An authenticated
// VALIDATED notice wakes an authoritative read of the same active process.
export async function resumeGuardianFromAuco(expected: Row, eventKey?: string) {
  const candidate = await inspect(expected.draftId, true);
  const review = candidate?.guardianReview;
  if (!candidate || !review || candidate.guardianPortalReview || (eventKey !== undefined && review.validatedEventKey !== eventKey) ||
      candidate.row.revision !== expected.revision || candidate.row.sealed !== expected.sealed ||
      candidate.row.faceHash !== expected.faceHash || candidate.row.processUuid !== expected.processUuid) return null;
  await confirmOrganization(candidate.keys);
  return saveReview(candidate, candidate.deadline, { source: "AUCO" });
}

export async function confirmAucoAdministrativeReview(id: number, actorId: number, proof: string, portalCode: string, reason: string,
  guardianAcknowledged = false, guardianPortalAcknowledged = false) {
  if (!validId(id) || !validId(actorId) || !/^\d{13}\.[a-f0-9]{64}$/.test(proof) ||
      !/^[A-Za-z0-9_-]{16}$/.test(portalCode) || typeof reason !== "string") throw conflict();
  const normalizedReason = reason.trim();
  if (normalizedReason.length < 8 || normalizedReason.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(normalizedReason)) throw conflict();
  const expiresAt = Number(proof.slice(0,13));
  if (expiresAt <= Date.now() || expiresAt > Date.now() + proofWindow) throw conflict();
  const lock = await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw conflict();
  try {
    const candidate = await inspect(id);
    if (!candidate || !candidate.row.faceHash || guardianAcknowledged !== Boolean(candidate.guardianReview) ||
        guardianPortalAcknowledged !== Boolean(candidate.guardianPortalReview) || expiresAt > candidate.deadline ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(reviewProof(candidate, actorId, expiresAt))) ||
        !timingSafeEqual(Buffer.from(digest("veriface:" + portalCode)), Buffer.from(candidate.row.faceHash))) throw conflict();
    await confirmOrganization(candidate.keys);
    await saveReview(candidate, expiresAt, { source: "CENTRAL", actorId, reason: normalizedReason });
  } finally { await lock.release(); }
  return recheckAucoReview(id, actorId);
}
