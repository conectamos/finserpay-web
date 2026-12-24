import type { Prisma } from "@/app/generated/prisma/client";
import { digest, emailSignatureNoticeMatches, matchesEmailSignature, matchesHistoricalEmailSignature, matchesSignatureReactivation, openReceipt, type Row } from "./record";
import { emailFinishNoticeAt, hasAlerts, historicalEmailFinishNoticeAt } from "./evidence";
import type { readInitialAucoCreditDocument } from "./credit-close";

type Db = Pick<Prisma.TransactionClient, "$queryRawUnsafe">;
type Initial = NonNullable<Awaited<ReturnType<typeof readInitialAucoCreditDocument>>>;
export type ReissueRow = Row & {
  creditoId: number;
  sourceHash: string;
  previousProcessUuid: string;
  requestedByUserId: number;
  reason: string;
  createdAt: Date;
};

export async function originalSource(db: Db, creditId: number, initial: Initial) {
  const [row] = await db.$queryRawUnsafe<Row[]>(`
    SELECT * FROM public."AucoFactoryProcess" WHERE "creditoId"=$1
      AND "draftId"=$2 AND "processUuid"=$3::uuid AND "state"='SIGNED'`, creditId, initial.id, initial.processUuid);
  if (!row) throw Error("AUCO_SOURCE");
  const receipt = openReceipt(row);
  if (!receipt.original || digest(Buffer.from(receipt.original.bytes, "base64")) !== receipt.original.sha ||
      !receipt.signed || receipt.signed.bytes !== initial.signedDocumentBase64 ||
      !receipt.face || !receipt.identityAt || !receipt.signature ||
      (!!receipt.signatureDelivery!==!!receipt.emailSignature) ||
      (receipt.signatureDelivery && (!matchesEmailSignature(row,receipt) ||
        !receipt.emailSignature || !emailSignatureNoticeMatches(receipt.emailSignature,await emailFinishNoticeAt(db,row)))) ||
      (receipt.signatureReactivation && !matchesSignatureReactivation(row,receipt)) ||
      (receipt.historicalEmailSignature && (!matchesHistoricalEmailSignature(row,receipt) ||
        await historicalEmailFinishNoticeAt(db,row,receipt)!==receipt.historicalEmailSignature.finishNoticeAt)) ||
      ((receipt.faceRestart?.invitation || receipt.faceRestart?.technicalBlockKey || receipt.faceRestart?.additionalCapture || receipt.faceRestart?.mixedCapture ||
        receipt.folioRedirect || receipt.signatureReactivation || receipt.historicalEmailSignature || receipt.signatureDelivery) &&
        await hasAlerts(db,row,receipt.faceRestart,receipt.folioRedirect,receipt.administrativeFace,receipt.signatureReactivation?.notices))) throw Error("AUCO_SOURCE");
  return { row, receipt, original: receipt.original };
}

export async function currentAucoDocument(db: Db, creditId: number, initial: Initial) {
  try {
    const [row] = await db.$queryRawUnsafe<ReissueRow[]>(`
      SELECT * FROM public."AucoApprovalReissue" WHERE "creditoId"=$1 AND "state"='SIGNED'
      ORDER BY "createdAt" DESC, "processUuid" DESC LIMIT 1`, creditId);
    if (!row) return initial;
    const source = await originalSource(db, creditId, initial);
    const saved = openReceipt(row);
    const signed = saved.signed;
    if (!row.completedAt || row.draftId !== initial.id || row.sourceHash !== source.original.sha ||
        !signed || !saved.identityAt || saved.identityAt < saved.startedAt || !saved.face || !saved.signature || saved.channel !== "whatsapp" ||
        saved.fingerprint !== source.receipt.fingerprint || saved.fullName !== source.receipt.fullName ||
        saved.documentNumber !== source.receipt.documentNumber ||
        saved.phone !== (source.receipt.destination?.phone ?? source.receipt.phone) ||
        saved.email !== source.receipt.email || saved.original?.bytes !== source.original.bytes ||
        saved.original.sha !== source.original.sha || saved.original.folio !== source.original.folio ||
        signed.at < saved.identityAt || signed.at !== row.completedAt.getTime() ||
        signed.at < saved.startedAt || saved.actorId !== row.requestedByUserId ||
        digest(Buffer.from(signed.bytes, "base64")) !== signed.sha || await hasAlerts(db, row)) return null;
    return { ...initial, processUuid: row.processUuid, signedDocumentBase64: signed.bytes,
      signedDocumentFileName: `folio-auco-${creditId}-corregido.pdf`, completedAt: row.completedAt };
  } catch {
    // Never expose provider or database errors through legacy PDF endpoints.
    return null;
  }
}
