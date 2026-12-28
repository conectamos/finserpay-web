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
import { digest, fingerprint, matchesPortalFace, openReceipt, sealReceipt, type Receipt, type Row } from "./record";
import { confirmOrganization, recheckAucoReview } from "./server";

const reviewWindow = 86_400_000;
const proofWindow = 300_000;
const conflict = () => new CreditApprovalError(
  "AUCO_PORTAL_REVIEW_CONFLICT", "El código o la evidencia ya no coincide. Consulta la solicitud antes de continuar.", 409,
);
type Candidate = Row & Parameters<typeof fingerprint>[0] & {
  draftVersion: string; processVersion: string; noticeVersion: string; eventKey: string;
  approvedNoticeAt: Date; history: string[];
};
const query = `
  SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei, d.payload,
    d.xmin::text AS "draftVersion", p.xmin::text AS "processVersion", w.xmin::text AS "noticeVersion",
    w."eventKey", w."receivedAt" AS "approvedNoticeAt",
    (SELECT CASE WHEN min(a.revision)=1 AND max(a.revision)=p.revision AND count(*)=p.revision
      THEN array_agg(a.state::text ORDER BY a.revision) END
      FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId") AS history
  FROM public."AucoFactoryProcess" p
  JOIN public."CreditoBorrador" d ON d.id=p."draftId"
  JOIN public."AucoWebhookInbox" w ON w."processHash"=p."faceHash" AND w.kind='veriface'
    AND w.status='APPROVED' AND w.finished IS TRUE AND NOT w."needsReview"
  WHERE p."draftId"=$1 AND p.state='REVIEW' AND p."creditoId" IS NULL AND p."completedAt" IS NULL
    AND p."faceHash" IS NOT NULL AND p."docHash" IS NULL AND p."mobileHash" IS NULL AND p."ticketHash" IS NULL
    AND d.estado='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL AND d."closedAt" IS NULL
    AND d."closedReason" IS NULL AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
    AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" n
      WHERE n."processHash"=p."faceHash" AND n."eventKey"<>w."eventKey")`;

function captureHistoryMatches(row: Candidate, receipt: Receipt) {
  const restart = receipt.faceRestart;
  const additional = restart?.additionalCapture;
  if (!restart?.ocrManualKey || restart.technicalBlockKey || !additional || !receipt.destination ||
      !Number.isSafeInteger(restart.previousRevision) || restart.previousRevision < 3 ||
      additional.previousRevision !== restart.previousRevision + 3 || additional.previousRevision !== row.revision - 3 ||
      additional.at !== receipt.startedAt || additional.at !== receipt.contactAuthorizedAt ||
      additional.previousReference === receipt.destination.reference || restart.previousReference === receipt.destination.reference ||
      restart.previousFaceHash === row.faceHash || additional.previousFaceHash === row.faceHash ||
      !restart.previousSealed || !additional.previousSealed || row.history?.length !== row.revision) return false;
  const expected = ["REVIEW", "FACE_RESERVED", "FACE_PENDING", "REVIEW", "FACE_RESERVED", "FACE_PENDING", "REVIEW"];
  const first = restart.previousRevision - 1;
  return first % 2 === 0 && row.history.slice(0, first).every((state, i) => state === (i % 2 ? "FACE_PENDING" : "FACE_RESERVED")) &&
    row.history.slice(first).every((state, i) => state === expected[i]);
}

async function inspect(id: number, preview?: AucoCreditClient) {
  if (!productionAucoEnabled()) return null;
  const keys = productionKeys();
  if (!keys.whatsapp) return null;
  const [row] = await prisma.$queryRawUnsafe<Candidate[]>(query, id);
  if (!row?.sealed || !row.faceHash) return null;
  const receipt = openReceipt(row);
  const now = Date.now();
  const deadline = receipt.startedAt + reviewWindow;
  const noticeAt = row.approvedNoticeAt.getTime();
  const phone = receipt.destination?.phone;
  if (receipt.channel !== "whatsapp" || !receipt.face || !receipt.destination || !phone || !/^\+573\d{9}$/.test(phone) ||
      receipt.identityAt || receipt.portalFace || receipt.manualFace || receipt.surnameReview || receipt.partialFace ||
      receipt.identityRejection || receipt.folioRedirect || receipt.signature || receipt.original || receipt.signed ||
      receipt.signatureReminder || receipt.verifyingSince || !Number.isSafeInteger(receipt.startedAt) ||
      !Number.isSafeInteger(receipt.contactAuthorizedAt) || !receipt.contactAuthorizedAt ||
      !Number.isSafeInteger(receipt.actorId) || receipt.actorId <= 0 ||
      receipt.contactAuthorizedAt < receipt.startedAt || !Number.isSafeInteger(noticeAt) ||
      noticeAt < receipt.contactAuthorizedAt || noticeAt > now ||
      now >= deadline || row.eventKey !== digest(JSON.stringify(["auco-v1","veriface",row.faceHash,"APPROVED",true,"",false])) ||
      !captureHistoryMatches(row, receipt) || receipt.documentNumber !== row.clienteDocumento ||
      receipt.fingerprint !== fingerprint(row) || await hasAlerts(prisma, row, receipt.faceRestart)) return null;

  const draft = await prepare(id, receipt);
  const seal = readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
  const liveSeal = readFinancingTermsSeal(draft.snapshot.financialTermsSeal);
  if (!seal || seal.checksum !== liveSeal?.checksum || seal.snapshot.documento !== receipt.documentNumber ||
      seal.snapshot.folio !== receipt.snapshot.aucoFolio || draft.snapshot.aucoFolio !== receipt.snapshot.aucoFolio ||
      draft.fingerprint !== receipt.fingerprint || draft.signer.identification !== receipt.documentNumber ||
      draft.signer.name !== receipt.fullName || draft.signer.phone !== receipt.phone || draft.signer.email !== receipt.email) return null;
  const api = preview ?? createAucoCreditClient(keys);
  const evidence = await api.inspectPortalApprovedFace({ code: receipt.face, reference: receipt.destination.reference,
    phone, channel: "whatsapp", name: receipt.fullName, documentNumber: receipt.documentNumber },
    receipt.contactAuthorizedAt, noticeAt);
  return evidence ? { row, receipt, phone, keys, deadline, noticeAt, evidence, checksum: seal.checksum } : null;
}

type Eligible = NonNullable<Awaited<ReturnType<typeof inspect>>>;
function reviewProof({ row, evidence, checksum }: Eligible, actor: number, expiresAt: number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  return `${expiresAt}.${createHmac("sha256",Buffer.from(key,"base64url"))
    .update(JSON.stringify(["finser.auco.portal-review.v1", actor, expiresAt, row.draftId, row.processUuid, row.revision,
      row.draftVersion, row.processVersion, row.noticeVersion, row.faceHash, row.eventKey, checksum, evidence.digest]))
    .digest("hex")}`;
}

export async function inspectAucoPortalEvidence(id: number, actor: number, preview?: AucoCreditClient) {
  if (!Number.isSafeInteger(actor) || actor <= 0) throw conflict();
  const candidate = await inspect(id, preview);
  if (!candidate) return { available: false as const };
  const expiresAt = Math.min(candidate.deadline, Date.now() + proofWindow);
  if (expiresAt <= Date.now()) return { available: false as const };
  return { available: true as const, suffix: candidate.phone.slice(-4), proof: reviewProof(candidate, actor, expiresAt),
    ...(candidate.receipt.signatureDelivery?.channel === "email" ? { signatureChannel: "email" as const } : {}) };
}

export async function confirmAucoPortalEvidence(id: number, actor: number, proof: string, portalCode: string) {
  if (!Number.isSafeInteger(actor) || actor <= 0 || !/^\d{13}\.[a-f0-9]{64}$/.test(proof) ||
      !/^[A-Za-z0-9_-]{16}$/.test(portalCode)) throw conflict();
  const expiresAt = Number(proof.slice(0,13));
  if (expiresAt <= Date.now() || expiresAt > Date.now() + proofWindow) throw conflict();
  const lock = await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw conflict();
  try {
    const candidate = await inspect(id);
    if (!candidate || !candidate.row.faceHash || expiresAt > candidate.deadline ||
        !timingSafeEqual(Buffer.from(proof),Buffer.from(reviewProof(candidate,actor,expiresAt))) ||
        !timingSafeEqual(Buffer.from(digest("veriface:"+portalCode)),Buffer.from(candidate.row.faceHash))) throw conflict();
    await confirmOrganization(candidate.keys);
    const { row, receipt, noticeAt, evidence } = candidate;
    const target: Row = { ...row, state: "FACE_APPROVED", revision: row.revision + 1 };

    await prisma.$transaction(async tx => {
      const restart = receipt.faceRestart;
      await lockAucoNotices(tx,[restart?.previousFaceHash,restart?.additionalCapture?.previousFaceHash,row.faceHash]);
      const [live] = await tx.$queryRawUnsafe<Candidate[]>(query + " FOR UPDATE OF p,d,w", id);
      const reviewedAt = Date.now();
      if (!live || !isDeepStrictEqual(live,row) || reviewedAt >= expiresAt ||
          await hasAlerts(tx,row,restart)) throw conflict();
      const next: Receipt = { ...receipt, identityAt: evidence.lastAttemptAt, recheckedBy: actor,
        portalFace: { ...evidence, actorId: actor, sourceRevision: row.revision, reviewedAt,
          eventKey: row.eventKey, approvedNoticeAt: noticeAt } };
      if (!matchesPortalFace(target,next,evidence)) throw conflict();
      const [saved] = await tx.$queryRawUnsafe<{ revision: number }[]>(`
        WITH approved AS (
          UPDATE public."AucoFactoryProcess" SET state='FACE_APPROVED', revision=revision+1, sealed=$3,
            "updatedAt"=clock_timestamp()
          WHERE "draftId"=$1 AND revision=$2 AND state='REVIEW' AND "creditoId" IS NULL RETURNING "draftId", revision, state
        ), audited AS (
          INSERT INTO public."AucoFactoryAudit" ("draftId",revision,state)
          SELECT "draftId",revision,state FROM approved
        ) SELECT revision FROM approved`,id,row.revision,sealReceipt(target,next));
      if (saved?.revision !== target.revision) throw conflict();
    });
  } finally { await lock.release(); }
  return recheckAucoReview(id,actor);
}
