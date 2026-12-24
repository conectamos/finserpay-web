import "server-only";
import { isDeepStrictEqual } from "node:util";
import prisma from "@/lib/prisma";
import type { AucoCreditClient } from "./client";
import { digest, fingerprint, openReceipt, sealReceipt, type Receipt, type Row } from "./record";

type VersionedDraft = Parameters<typeof fingerprint>[0] & { draftVersion: string; processVersion: string };

const openDraft = `d."estado"='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL
  AND d."closedReason" IS NULL AND d."closedAt" IS NULL
  AND NOT EXISTS (SELECT 1 FROM public."VeriffIdentityValidation" v WHERE v."draftId"=d.id)
  AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroProcess" f WHERE f."draftId"=d.id)
  AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroDraftDispatch" s WHERE s."draftId"=d.id)
  AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()`;

// INVALIDATED notifications always require review. Only the exact active face
// and a matching server read can turn one into a terminal decision.
const eligible = `p."draftId"=$1 AND p."revision"=$2 AND p."processUuid"=$3::uuid
  AND p."faceHash"=$4 AND p."state"=$5 AND p."sealed"=$6
  AND p."creditoId" IS NULL AND p."completedAt" IS NULL AND p."docHash" IS NULL
  AND p."mobileHash" IS NULL AND p."ticketHash" IS NULL
  AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"=p."revision" AND a."state"=p."state")
  AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId" AND a."state"='FACE_PENDING')
  AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."state" NOT IN ('FACE_RESERVED','FACE_PENDING','REVIEW','BLOCKED'))
  AND EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."processHash"=p."faceHash"
    AND w."kind"='veriface' AND w."status"='INVALIDATED' AND w."finished" AND w."needsReview" AND w."eventKey"=$7)
  AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."processHash"=p."faceHash"
    AND w."kind"='veriface' AND w."eventKey"<>$7)`;

// The caller holds the operation lock. Keep the network read outside the short
// transaction and recheck the draft, receipt, history and notices at commit.
export async function rejectInvalidatedIdentity(
  row: Row, receipt: Receipt, api: AucoCreditClient,
): Promise<Row | null> {
  if (!["FACE_PENDING", "REVIEW", "BLOCKED"].includes(row.state) || !row.sealed || !row.faceHash ||
      row.creditoId !== null || row.completedAt || row.docHash || row.ticketHash || row.mobileHash) return null;
  const current = openReceipt(row);
  if (!isDeepStrictEqual(current, receipt) || current.channel !== "whatsapp" || !current.face ||
      digest("veriface:" + current.face) !== row.faceHash ||
      !current.contactAuthorizedAt || current.identityAt != null || current.identityRejection || current.surnameReview ||
      current.original || current.signature || current.signed || current.verifyingSince || current.priorRejection ||
      current.signatureTimeline || current.snapshot.clienteDocumento !== current.documentNumber ||
      current.snapshot.clienteNombre !== current.fullName) return null;

  const eventKey = digest(JSON.stringify(["auco-v1", "veriface", row.faceHash, "INVALIDATED", true, "", true]));
  const args = [row.draftId, row.revision, row.processUuid, row.faceHash, row.state, row.sealed, eventKey];
  const [draft] = await prisma.$queryRawUnsafe<VersionedDraft[]>(`
    SELECT d.id,d."usuarioId",d."vendedorId",d."sedeId",d."clienteDocumento",d.imei,d.payload,
      d.xmin::text AS "draftVersion",p.xmin::text AS "processVersion"
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE ${eligible} AND ${openDraft}`, ...args);
  if (!draft || draft.clienteDocumento !== current.documentNumber || fingerprint(draft) !== current.fingerprint) return null;

  const invalidated = await api.confirmInvalidatedFace({
    reference: current.destination?.reference ?? row.processUuid,
    documentNumber: current.documentNumber, name: current.fullName,
    code: current.face, channel: "whatsapp", phone: current.destination?.phone ?? current.phone,
  }, current.contactAuthorizedAt).catch(() => false);
  if (invalidated !== true) return null;

  const at = Date.now();
  const sealed = sealReceipt({ ...row, state: "BLOCKED", revision: row.revision + 1 }, {
    ...current, identityRejection: { at, reason: "INVALIDATED" },
  });
  return prisma.$transaction(async tx => {
    // A separate statement gives the decision a fresh snapshot after any
    // concurrent webhook for this face commits. Never lock during the GET.
    await tx.$queryRawUnsafe(`
      SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('auco:notice:' || $1::text, 0))`,row.faceHash);
    const [saved] = await tx.$queryRawUnsafe<Row[]>(`
      WITH locked AS (
        SELECT d.id FROM public."CreditoBorrador" d
        WHERE d.id=$1 AND d.xmin::text=$8 AND ${openDraft} FOR UPDATE
      ), rejected AS (
        UPDATE public."AucoFactoryProcess" p
        SET "state"='BLOCKED', "revision"=p."revision"+1, "sealed"=$10, "updatedAt"=$11::timestamptz
        WHERE ${eligible} AND p.xmin::text=$9 AND p."draftId" IN (SELECT id FROM locked)
        RETURNING p.*
      ), audited AS (
        INSERT INTO public."AucoFactoryAudit" ("draftId","revision","state")
        SELECT "draftId","revision","state" FROM rejected
      ) SELECT * FROM rejected`, ...args, draft.draftVersion, draft.processVersion, sealed, new Date(at));
    if (!saved) return null;
    const [closed] = await tx.$queryRawUnsafe<{ id: number }[]>(`
      UPDATE public."CreditoBorrador" d SET "estado"='CERRADO',"closedReason"='RECHAZADA',
        "closedAt"=$2::timestamptz,"updatedAt"=$2::timestamptz
      WHERE d.id=$1 AND ${openDraft}
        AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."processHash"=$3
          AND w.kind='veriface' AND w."eventKey"<>$4)
      RETURNING id`, row.draftId, new Date(at), row.faceHash, eventKey);
    if (!closed) throw Error("AUCO_CONFLICT");
    return saved;
  });
}
