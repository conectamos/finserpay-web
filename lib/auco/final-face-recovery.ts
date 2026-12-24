import "server-only";
import prisma from "@/lib/prisma";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import type { AucoCreditClient } from "./client";
import { finalFaceNoticeAt, hasAlerts, lockAucoNotices } from "./evidence";
import type { Prepared } from "./flow";
import { finalFaceNameParts, fingerprint, matchesFinalFace, sealReceipt, type Receipt, type Row } from "./record";

type DraftVersion = Parameters<typeof fingerprint>[0] & { version: string };
const draftQuery = `
  SELECT d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei, d.payload, d.xmin::text AS version
  FROM public."CreditoBorrador" d
  WHERE d.id=$1 AND d.estado='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL
    AND d."closedReason" IS NULL AND d."closedAt" IS NULL
    AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()`;

// The caller holds the draft operation lock. Only pre-folio histories with an
// authenticated approval for the active invitation enter the normal dispatch.
export async function resumeFinalFaceReview(row:Row, receipt:Receipt, draft:Prepared, api:AucoCreditClient, reportContactMismatch?:()=>void) {
  const { face, contactAuthorizedAt, faceRestart, destination } = receipt;
  const phone = destination?.phone ?? receipt.phone;
  const deadline = receipt.startedAt + 86_400_000;
  if (row.state!=="REVIEW" || !row.faceHash || !row.sealed || row.docHash || row.creditoId!==null || row.completedAt ||
      row.ticketHash || row.mobileHash || !face || receipt.channel!=="whatsapp" || receipt.identityAt || receipt.identityRejection ||
      receipt.manualFace || receipt.portalFace || receipt.finalFace || receipt.surnameReview || receipt.partialFace ||
      receipt.folioRedirect || receipt.original || receipt.signature || receipt.signed || receipt.verifyingSince ||
      !Number.isSafeInteger(receipt.startedAt) || !contactAuthorizedAt || !Number.isSafeInteger(contactAuthorizedAt) ||
      contactAuthorizedAt<receipt.startedAt || Date.now()>=deadline || !/^\+573\d{9}$/.test(phone) ||
      receipt.fingerprint!==draft.fingerprint || receipt.documentNumber!==draft.signer.identification ||
      receipt.fullName!==draft.signer.name || receipt.email!==draft.signer.email || receipt.phone!==draft.signer.phone) return null;

  const seal = readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
  if (!seal || seal.checksum!==readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum ||
      seal.snapshot.documento!==receipt.documentNumber || seal.snapshot.folio!==receipt.snapshot.aucoFolio ||
      draft.snapshot.aucoFolio!==receipt.snapshot.aucoFolio) return null;
  const [current] = await prisma.$queryRawUnsafe<DraftVersion[]>(draftQuery,row.draftId);
  if (!current || fingerprint(current)!==receipt.fingerprint || await hasAlerts(prisma,row,faceRestart)) return null;
  const noticeAt = await finalFaceNoticeAt(prisma,row);
  if (noticeAt===null || noticeAt<contactAuthorizedAt || noticeAt>=deadline) return null;
  let proof;
  try {
    proof = await api.inspectFinalFaceApproval({ code:face, reference:destination?.reference ?? row.processUuid,
      name:receipt.fullName, documentNumber:receipt.documentNumber, channel:"whatsapp", phone },
      contactAuthorizedAt,noticeAt,faceRestart?.mixedCapture?undefined:finalFaceNameParts(receipt.snapshot,receipt.fullName),!!faceRestart?.mixedCapture);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "AUCO_FACE_CONTACT_MISMATCH") reportContactMismatch?.();
    if (error instanceof Error && /^AUCO_(?:MISMATCH|SCHEMA|INPUT)$/.test(error.message)) return null;
    throw error;
  }
  if (!proof) return null;

  const next: Receipt = { ...receipt, identityAt:proof.approvedAt, finalFace:{...proof,noticeAt} };
  const target: Row = { ...row, state:"FACE_APPROVED", revision:row.revision+1 };
  if (!matchesFinalFace(target,next,proof)) return null;
  const sealed = sealReceipt(target,next);
  return prisma.$transaction(async tx => {
    await lockAucoNotices(tx,[row.faceHash,faceRestart?.previousFaceHash,faceRestart?.additionalCapture?.previousFaceHash]);
    if (Date.now()>=deadline || await finalFaceNoticeAt(tx,row)!==noticeAt || await hasAlerts(tx,row,faceRestart)) return null;
    const [live] = await tx.$queryRawUnsafe<DraftVersion[]>(draftQuery+" FOR UPDATE OF d",row.draftId);
    if (!live || live.version!==current.version || fingerprint(live)!==receipt.fingerprint) return null;
    const [saved] = await tx.$queryRawUnsafe<Row[]>(`
      WITH approved AS (
        UPDATE public."AucoFactoryProcess" p SET state='FACE_APPROVED', revision=revision+1, sealed=$6,
          "updatedAt"=clock_timestamp()
        WHERE p."draftId"=$1 AND p.revision=$2 AND p."processUuid"=$3::uuid AND p."faceHash"=$4 AND p.sealed=$5
          AND p.state='REVIEW' AND p."creditoId" IS NULL AND p."completedAt" IS NULL
          AND p."docHash" IS NULL AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
          AND EXISTS(SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
            AND a.revision=p.revision-1 AND a.state='FACE_PENDING')
          AND (SELECT count(*)=p.revision AND min(a.revision)=1 AND max(a.revision)=p.revision
            AND bool_and(a.state IN ('FACE_RESERVED','FACE_PENDING','REVIEW','BLOCKED'))
            FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId")
          AND EXISTS(SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
            AND a.revision=p.revision AND a.state='REVIEW')
        RETURNING p.*
      ), audited AS (
        INSERT INTO public."AucoFactoryAudit" ("draftId",revision,state)
        SELECT "draftId",revision,state FROM approved
      ) SELECT * FROM approved`,row.draftId,row.revision,row.processUuid,row.faceHash,row.sealed,sealed);
    return saved ? {row:saved,receipt:next} : null;
  });
}
