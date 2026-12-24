import "server-only";
import { isDeepStrictEqual } from "node:util";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import prisma from "@/lib/prisma";
import { emailFinishNoticeAt, finalFaceNoticeAt, hasAlerts, hasPortalFaceNotice, hasReactivationFinish, historicalEmailFinishNoticeAt, lockAucoNotices, oldFolioHasFinish, previousIdentityHasAlert, reactivationRejectNotices } from "./evidence";
import { transition, summary, type Prepared } from "./flow";
import { matchesReactivationRequest } from "./record";
import { digest, emailSignatureNoticeMatches, fingerprint, matchesAdministrativeFace, matchesEmailSignature, matchesEmailSignatureDelivery, matchesHistoricalEmailSignature, matchesSignatureReactivation, openReceipt, sealReceipt, type Receipt, type Row } from "./record";

type VersionedDraft = Parameters<typeof fingerprint>[0] & { draftVersion: string; processVersion: string };

// Recheck the same events at commit, including any intervening negative notice.
// A document FINISH has finished=NULL. Only veriface sets that boolean.
const eligible = `
  p."draftId"=$1 AND p."revision"=$2 AND p."processUuid"=$3::uuid
  AND p."faceHash"=$4 AND p."docHash"=$5 AND p."state" IN ('REVIEW','BLOCKED')
  AND p."completedAt" IS NULL AND p."creditoId" IS NULL
  AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
  AND clock_timestamp() < to_timestamp($6::double precision / 1000)
  AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"=$11::int-1 AND a."state"='SIGN_PENDING')
  AND $11::int BETWEEN p."revision"-2 AND p."revision"
  AND (SELECT count(*) FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision" BETWEEN $11::int AND p."revision" AND a."state"=p."state")=p."revision"-$11::int+1
  AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"=p."revision" AND a."state"=p."state")
  AND ($8::text IS NOT NULL OR EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."kind"='veriface'
    AND w."processHash"=p."faceHash" AND w.finished AND NOT w."needsReview"
    AND ((w."status"='APPROVED' AND $7::text IS NULL)
      OR (w."status"='VALIDATED' AND w."eventKey"=$7::text))))
  AND ($10::boolean OR EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."kind"='document'
    AND w."processHash"=p."docHash" AND w."status"='FINISH' AND NOT w."needsReview"))
  AND ($9::jsonb='[]'::jsonb OR EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w
    WHERE w."processHash"=p."docHash" AND w.kind='document' AND w.status='FINISH' AND w.finished IS NULL
      AND NOT w."needsReview" AND w."eventKey"=encode(sha256(convert_to(
        format('["auco-v1","document","%s","FINISH",null,"",false]',p."docHash"),'UTF8')),'hex')))
  AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($9::jsonb) AS prior("eventKey" text,status text,"noticeAt" timestamptz)
    WHERE NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w
      WHERE w."processHash"=p."docHash" AND w.kind='document' AND w.status=prior.status
        AND w.finished IS NULL AND w."needsReview" AND w."eventKey"=prior."eventKey"
        AND date_trunc('milliseconds',w."receivedAt")=prior."noticeAt"))
  AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w
    WHERE w."processHash" IN (p."faceHash",p."docHash") AND w."needsReview"
      AND NOT ($8::text IS NOT NULL AND w."processHash"=p."faceHash" AND w.kind='veriface'
        AND w.status='VALIDATED' AND w.finished IS TRUE AND w."eventKey"=$8::text)
      AND NOT (w."processHash"=p."docHash" AND w.kind='document' AND w.finished IS NULL
        AND EXISTS (SELECT 1 FROM jsonb_to_recordset($9::jsonb) AS prior("eventKey" text,status text,"noticeAt" timestamptz)
          WHERE w.status=prior.status AND w."eventKey"=prior."eventKey"
            AND date_trunc('milliseconds',w."receivedAt")=prior."noticeAt")))`;

const openDraft = `
  d."estado"='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL
  AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()`;

async function forbidden(): Promise<never> {
  throw Error("AUCO_ORDER");
}

// Called under the draft operation lock. Never reopen the stored process. Only
// the fully verified SIGNED result may replace a hold, in one audited write.
export async function recoverSignedDocument(
  row: Row, receipt: Receipt, draft: Prepared, ports: Parameters<typeof transition>[1],
): Promise<Awaited<ReturnType<typeof transition>> | null> {
  const { original, signature, identityAt, startedAt, folioRedirect, portalFace, finalFace, administrativeFace } = receipt;
  const deadline = startedAt + 86_400_000;
  const analystCheck = row.state === "BLOCKED" && Number.isSafeInteger(ports.recheckedBy) && Number(ports.recheckedBy) > 0;
  if (!ports.whatsapp || !["REVIEW","BLOCKED"].includes(row.state) || !row.sealed || !row.faceHash || !row.docHash ||
      row.creditoId !== null || row.completedAt || receipt.channel !== "whatsapp" ||
      !receipt.contactAuthorizedAt || !receipt.face || !identityAt || !Number.isSafeInteger(identityAt) ||
      !Number.isSafeInteger(startedAt) || identityAt < startedAt || Date.now() >= deadline ||
      receipt.signed || receipt.emailSignature || receipt.historicalEmailSignature || receipt.signatureReactivation || receipt.ticket || receipt.mobile || !original || !signature ||
      !/^[\w-]{2}$/.test(signature.signerId) || receipt.fingerprint !== draft.fingerprint ||
      !isDeepStrictEqual(receipt, openReceipt(row))) return null;
  const reactivation=await reactivationRejectNotices(prisma,row,receipt);
  if ((receipt.reactivationRequest || reactivation) &&
      (!reactivation || !matchesReactivationRequest(row.revision,receipt,reactivation))) return null;
  const emailReview=ports.historicalEmailAuthorization;
  const emailDelivery=receipt.signatureDelivery;
  if (emailDelivery && (reactivation || emailReview || !matchesEmailSignatureDelivery(row,receipt))) return null;
  if (emailReview && (row.state!=="REVIEW" || reactivation || !finalFace ||
      await historicalEmailFinishNoticeAt(prisma,row,receipt)!==emailReview.finishNoticeAt ||
      await hasAlerts(prisma,row,receipt.faceRestart,folioRedirect,administrativeFace))) return null;
  if (row.state==="BLOCKED" && !analystCheck && !reactivation) return null;
  if (portalFace && (!receipt.faceRestart?.additionalCapture || identityAt !== portalFace.lastAttemptAt ||
      receipt.manualFace || receipt.surnameReview || receipt.partialFace || receipt.identityRejection || folioRedirect ||
      !await hasPortalFaceNotice(prisma, row, portalFace))) return null;
  if (receipt.faceRestart?.mixedCapture && !finalFace) return null;
  if (finalFace && await finalFaceNoticeAt(prisma, row) !== finalFace.noticeAt) return null;
  if (administrativeFace && (!matchesAdministrativeFace(row,receipt,administrativeFace.digest) ||
      await hasAlerts(prisma,row,receipt.faceRestart,folioRedirect,administrativeFace,reactivation??undefined))) return null;
  if (folioRedirect && (folioRedirect.status !== "CANCELLED" || folioRedirect.sourceDocHash === row.docHash ||
      await oldFolioHasFinish(prisma, folioRedirect.sourceDocHash) ||
      await previousIdentityHasAlert(prisma, folioRedirect.sourceFaceHash))) return null;

  const seal = readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
  if (!seal || seal.checksum !== readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum ||
      seal.snapshot.folio !== original.folio || seal.snapshot.documento !== receipt.documentNumber ||
      receipt.snapshot.aucoFolio !== original.folio || receipt.snapshot.clienteNombre !== receipt.fullName ||
      receipt.snapshot.clienteDocumento !== receipt.documentNumber ||
      digest(Buffer.from(original.bytes, "base64")) !== original.sha) return null;

  const args = [row.draftId, row.revision, row.processUuid, row.faceHash, row.docHash, deadline,
    receipt.manualFace?.eventKey ?? null,
    administrativeFace ? digest("finser.auco.manual-face.v1:" + row.faceHash) : null,
    JSON.stringify((reactivation??[]).map(notice=>({...notice,noticeAt:new Date(notice.noticeAt)}))),!!emailDelivery,
    receipt.reactivationRequest?.sourceRevision??row.revision];
  const [current] = await prisma.$queryRawUnsafe<VersionedDraft[]>(`
    SELECT d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei, d.payload,
           d.xmin::text AS "draftVersion", p.xmin::text AS "processVersion"
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE ${eligible} AND ${openDraft} AND p."sealed"=$12`, ...args, row.sealed);
  if (!current || fingerprint(current) !== receipt.fingerprint) return null;

  // Use the ordinary checks for the same signer, WhatsApp trail, original
  // identity, PDF, certificate and six marks, including the current provider approval.
  // No provider creation is available.
  const verified: { receipt?: Receipt } = {};
  const result = await transition({
    row: { ...row, state: "SIGN_PENDING" }, receipt, action: "refresh", actorId: receipt.actorId,
    draft: { ...draft, render: forbidden },
  }, {
    ...ports, authorize: forbidden,
    ...(emailDelivery?{emailFinishNoticeAt:(target:Row)=>emailFinishNoticeAt(prisma,target)}:{}),
    ...(reactivation ? {
      reactivationNotices:reactivation,
      alerted:async(target:Row)=>await hasAlerts(prisma,target,receipt.faceRestart,folioRedirect,administrativeFace,reactivation) ||
        (!!portalFace && !await hasPortalFaceNotice(prisma,target,portalFace)),
      finishConfirmed:async(target:Row)=>{
        if (target.docHash!==row.docHash || target.faceHash!==row.faceHash) return false;
        const [confirmed]=await prisma.$queryRawUnsafe<{ok:boolean}[]>(`
          SELECT EXISTS (SELECT 1 FROM public."AucoFactoryProcess" p WHERE ${eligible}) AS ok`,...args);
        return confirmed?.ok===true;
      },
    } : {}),
    api: { ...ports.api, createFace: forbidden, uploadDocument: forbidden },
    save: async (target, state, data) => {
      if (state === "SIGNED") verified.receipt = data;
      return { ...target, state };
    },
  });
  const completed = verified.receipt;
  if (result.state === "REVIEW" && result.pdfReview && ports.recheckedBy) {
    return { ...summary(row, receipt), pdfReview: result.pdfReview };
  }
  if (result.state !== "SIGNED" || !result.signed || !completed?.signed ||
      completed.signed.at < identityAt || completed.signed.at >= deadline ||
      (portalFace && !isDeepStrictEqual(completed.portalFace, portalFace)) ||
      (administrativeFace && !isDeepStrictEqual(completed.administrativeFace, administrativeFace)) ||
      (finalFace && !isDeepStrictEqual(completed.finalFace, finalFace)) ||
      (emailReview && (!isDeepStrictEqual(completed.historicalEmailSignature,emailReview) ||
        !matchesHistoricalEmailSignature({...row,revision:row.revision+1},completed) ||
        await historicalEmailFinishNoticeAt(prisma,row,receipt)!==emailReview.finishNoticeAt)) ||
      (emailDelivery && (!isDeepStrictEqual(completed.signatureDelivery,emailDelivery) ||
        !matchesEmailSignature({...row,revision:row.revision+1},completed) ||
        !completed.emailSignature || !emailSignatureNoticeMatches(completed.emailSignature,await emailFinishNoticeAt(prisma,row)))) ||
      (reactivation && (!matchesSignatureReactivation({...row,revision:row.revision+1},completed) ||
        !completed.signatureReactivation || !await hasReactivationFinish(prisma,row,completed.signatureReactivation)))) return null;
  if (ports.recheckedBy !== undefined) {
    if (!Number.isSafeInteger(ports.recheckedBy) || ports.recheckedBy <= 0) return null;
    completed.recheckedBy = ports.recheckedBy;
  }

  const sealed = sealReceipt({ ...row, state: "SIGNED", revision: row.revision + 1 }, completed);
  const completedAt = new Date(completed.signed.at);
  const commit = (db: Pick<typeof prisma, "$queryRawUnsafe">) => db.$queryRawUnsafe<Row[]>(`
    WITH locked AS (
      SELECT d.id FROM public."CreditoBorrador" d
      WHERE d.id=$1 AND d.xmin::text=$12 AND ${openDraft} FOR UPDATE
    ), changed AS (
      UPDATE public."AucoFactoryProcess" p
      SET "state"='SIGNED', "revision"=p."revision"+1, "sealed"=$14,
          "completedAt"=$15::timestamptz, "updatedAt"=now()
      WHERE ${eligible} AND p.xmin::text=$13 AND p."draftId" IN (SELECT id FROM locked)
      RETURNING p.*
    ), audited AS (
      INSERT INTO public."AucoFactoryAudit" ("draftId","revision","state")
      SELECT "draftId","revision","state" FROM changed
    ) SELECT * FROM changed`, ...args, current.draftVersion, current.processVersion, sealed, completedAt);
  const restart=receipt.faceRestart;
  const historicalRestart = restart?.invitation || restart?.additionalCapture || restart?.expiredRenewal || restart?.manualMismatch || restart?.mixedCapture || administrativeFace;
  const [updated] = emailDelivery || emailReview || reactivation || folioRedirect || historicalRestart || finalFace ? await prisma.$transaction(async tx => {
    await lockAucoNotices(tx, [row.faceHash, row.docHash, folioRedirect?.sourceDocHash, folioRedirect?.sourceFaceHash,
      restart?.previousFaceHash, restart?.additionalCapture?.previousFaceHash]);
    if (folioRedirect && (await oldFolioHasFinish(tx, folioRedirect.sourceDocHash) ||
        await previousIdentityHasAlert(tx, folioRedirect.sourceFaceHash))) return [];
    if ((historicalRestart || reactivation || emailReview || emailDelivery) && await hasAlerts(tx,row,restart,folioRedirect,administrativeFace,reactivation??undefined)) return [];
    if (reactivation && (!completed.signatureReactivation || !await hasReactivationFinish(tx,row,completed.signatureReactivation))) return [];
    if (emailReview && await historicalEmailFinishNoticeAt(tx,row,receipt)!==emailReview.finishNoticeAt) return [];
    if (emailDelivery && (!completed.emailSignature ||
        !emailSignatureNoticeMatches(completed.emailSignature,await emailFinishNoticeAt(tx,row)))) return [];
    if (portalFace && !await hasPortalFaceNotice(tx,row,portalFace)) return [];
    if (finalFace && await finalFaceNoticeAt(tx,row) !== finalFace.noticeAt) return [];
    return commit(tx);
  }) : await commit(prisma);
  return updated ? summary(updated, completed) : null;
}
