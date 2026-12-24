import "server-only";
import { isDeepStrictEqual } from "node:util";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import prisma from "@/lib/prisma";
import type { AucoCreditClient } from "./client";
import { hasAlerts, lockAucoNotices } from "./evidence";
import type { Prepared } from "./flow";
import { captureBlockKey, manualFaceKey } from "./production-webhook";
import { digest, fingerprint, matchesManualFace, openReceipt, sealReceipt, type Receipt, type Row } from "./record";

type Candidate = Parameters<typeof fingerprint>[0] & {
  draftVersion: string; processVersion: string; noticeVersion: string;
  validatedAt: Date; history: string[]; noticeKeys: string[];
};

// The manual notice must be clean and unresolved. Prior technical blocks are
// identifiable by their own keys. An ambiguous legacy event remains a hold.
const eligible = `
  SELECT d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei, d.payload,
    d.xmin::text AS "draftVersion", p.xmin::text AS "processVersion", v.xmin::text AS "noticeVersion",
    v."receivedAt" AS "validatedAt",
    (SELECT CASE WHEN min(a.revision)=1 AND max(a.revision)=p.revision AND count(*)=p.revision
      THEN jsonb_agg(a.state ORDER BY a.revision) END
      FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId") AS history,
    (SELECT jsonb_agg(w."eventKey" ORDER BY w."eventKey") FROM public."AucoWebhookInbox" w
      WHERE w."processHash"=p."faceHash" AND w."needsReview") AS "noticeKeys"
  FROM public."AucoFactoryProcess" p
  JOIN public."CreditoBorrador" d ON d.id=p."draftId"
  JOIN public."AucoWebhookInbox" v ON v."processHash"=p."faceHash" AND v."eventKey"=$8
    AND v.kind='veriface' AND v.status='VALIDATED' AND v.finished IS TRUE AND v."needsReview"
  WHERE p."draftId"=$1 AND p.revision=$2 AND p."processUuid"=$3::uuid
    AND p."faceHash"=$4 AND p.state=$5 AND p.sealed=$6 AND p."docHash" IS NOT DISTINCT FROM $7::text
    AND p."creditoId" IS NULL AND p."completedAt" IS NULL AND p."mobileHash" IS NULL AND p."ticketHash" IS NULL
    AND d.estado='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL
    AND d."closedReason" IS NULL AND d."closedAt" IS NULL
    AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
    AND clock_timestamp()<to_timestamp($9::double precision / 1000)
    AND NOT EXISTS (SELECT 1 FROM public."VeriffIdentityValidation" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroProcess" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroDraftDispatch" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."processHash"=p."docHash" AND w."needsReview")
    AND (p."docHash" IS NULL OR EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w
      WHERE w."processHash"=p."faceHash" AND w.kind='veriface' AND w.status='APPROVED'
        AND w.finished IS TRUE AND NOT w."needsReview" AND w."receivedAt"<=v."receivedAt"))
    AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w
      WHERE w."processHash"=p."faceHash" AND w."eventKey"<>v."eventKey" AND NOT (
        w.kind='veriface' AND w."receivedAt"<=v."receivedAt" AND (
          (p."docHash" IS NULL AND w.status='BLOCKED' AND w."needsReview"
            AND w."eventKey"=CASE WHEN w.finished THEN $10::text ELSE $11::text END)
          OR (p."docHash" IS NOT NULL AND w.status='APPROVED' AND w.finished IS TRUE AND NOT w."needsReview")
        )))`;

function validHistory(row: Row, receipt: Receipt, states: string[]) {
  if (!Array.isArray(states) || states.length !== row.revision || states.at(-1) !== row.state) return false;
  const history = states.slice();
  if (row.state === "REVIEW" || row.state === "BLOCKED") history.pop();
  const redirect = receipt.folioRedirect;
  if (redirect) {
    // The sealed source folio is checked separately. Only the new invitation
    // after the cancellation can supply the manual decision.
    const sourceRevision = redirect.sourceRevision;
    return redirect.status === "CANCELLED" && row.docHash === null &&
      Number.isSafeInteger(sourceRevision) && sourceRevision > 1 &&
      history.length === sourceRevision + 3 && history[sourceRevision - 1] === "SIGN_PENDING" &&
      history[sourceRevision] === "REVIEW" && history[sourceRevision + 1] === "FACE_RESERVED" &&
      history[sourceRevision + 2] === "FACE_PENDING" &&
      /^[a-f\d]{64}$/.test(redirect.sourceFaceHash) && /^[a-f\d]{64}$/.test(redirect.sourceDocHash) &&
      redirect.sourceFaceHash !== row.faceHash && digest("veriface:" + receipt.face) === row.faceHash &&
      receipt.destination?.reference === redirect.reference && receipt.destination?.phone === redirect.phone &&
      receipt.actorId === redirect.actorId && Number.isSafeInteger(redirect.cancelledAt) &&
      Number.isSafeInteger(redirect.at) && receipt.startedAt === redirect.cancelledAt &&
      receipt.contactAuthorizedAt === redirect.cancelledAt && receipt.startedAt >= redirect.at &&
      !!redirect.sourceSealed;
  }
  if (row.docHash) {
    if (history.at(-1) !== "SIGN_PENDING") return false;
    while (history.at(-1) === "SIGN_PENDING") history.pop();
    if (history.pop() !== "SIGN_RESERVED" || history.pop() !== "FACE_APPROVED") return false;
  }
  const restart = receipt.faceRestart;
  if (restart?.additionalCapture) {
    const additional=restart.additionalCapture;
    const prefix=history.slice(0,restart.previousRevision-1);
    const suffix=history.slice(restart.previousRevision-1);
    const expected=["REVIEW","FACE_RESERVED","FACE_PENDING","REVIEW","FACE_RESERVED","FACE_PENDING"];
    return !!restart.ocrManualKey && !restart.technicalBlockKey &&
      Number.isSafeInteger(restart.previousRevision) && restart.previousRevision>=3 &&
      additional.previousRevision===restart.previousRevision+3 &&
      Number.isSafeInteger(additional.actorId) && additional.actorId>0 && additional.at===receipt.startedAt &&
      additional.at===receipt.contactAuthorizedAt &&
      !!receipt.destination && additional.previousReference!==receipt.destination.reference &&
      restart.previousReference!==receipt.destination.reference && restart.previousFaceHash!==row.faceHash &&
      additional.previousFaceHash!==row.faceHash && !!restart.previousSealed && !!additional.previousSealed &&
      prefix.length%2===0 && prefix.every((state,index)=>state===(index%2===0?"FACE_RESERVED":"FACE_PENDING")) &&
      suffix.length===expected.length && suffix.every((state,index)=>state===expected[index]);
  }
  if (restart) {
    const index = restart.previousRevision - 1;
    if (!Number.isSafeInteger(index) || index < 1 || history[index + 1] !== "FACE_RESERVED" ||
        !receipt.destination || restart.previousReference === receipt.destination.reference ||
        restart.previousFaceHash === row.faceHash || !restart.previousSealed) return false;
    if (history[index] === "REVIEW" || history[index] === "BLOCKED") history.splice(index, 1);
    else if (history[index] !== "FACE_PENDING") return false;
  }
  return history.length >= 2 && history.length % 2 === 0 &&
    history.every((state, i) => state === (i % 2 === 0 ? "FACE_RESERVED" : "FACE_PENDING"));
}

// The caller holds the per-draft operation lock. A webhook wakes a fresh
// provider read. Only the ordinary transition can dispatch or accept a PDF.
export async function resumeManualFace(
  row: Row, receipt: Receipt, draft: Prepared, api: AucoCreditClient, authorize: () => Promise<void>,
  eventKey?: string, recheckedBy?: number,
): Promise<{ row: Row; receipt: Receipt } | null> {
  if (receipt.faceRestart?.manualMismatch || receipt.faceRestart?.mixedCapture ||
      !row.faceHash || !row.sealed || row.creditoId !== null || row.completedAt || row.ticketHash || row.mobileHash ||
      !Number.isSafeInteger(row.revision) || row.revision < 2) return null;
  const key = manualFaceKey(row.faceHash);
  if ((eventKey !== undefined && eventKey !== key) || (eventKey === undefined && recheckedBy === undefined) ||
      (recheckedBy !== undefined && (!Number.isSafeInteger(recheckedBy) || recheckedBy <= 0))) return null;
  const existing = row.docHash !== null;
  const redirect = receipt.folioRedirect;
  const additional=receipt.faceRestart?.additionalCapture;
  const historicalRestart=redirect || additional || receipt.faceRestart?.invitation || receipt.faceRestart?.expiredRenewal;
  if (redirect && (redirect.status !== "CANCELLED" || existing)) return null;
  if (existing ? !["SIGN_PENDING", "REVIEW"].includes(row.state) :
      !["FACE_PENDING", "REVIEW", "BLOCKED"].includes(row.state)) return null;

  const phone = receipt.destination?.phone ?? receipt.phone;
  const reference = receipt.destination?.reference ?? row.processUuid;
  const deadline = receipt.startedAt + 86_400_000;
  const { original, signature, snapshot, identityAt } = receipt;
  if (!isDeepStrictEqual(receipt, openReceipt(row)) || receipt.channel !== "whatsapp" || !receipt.face ||
      receipt.manualFace || receipt.portalFace || receipt.finalFace || receipt.surnameReview || receipt.partialFace || receipt.identityRejection || receipt.signed ||
      receipt.signatureTimeline || receipt.priorRejection || !Number.isSafeInteger(receipt.actorId) || receipt.actorId <= 0 ||
      !Number.isSafeInteger(receipt.startedAt) || Date.now() >= deadline ||
      !receipt.contactAuthorizedAt || !Number.isSafeInteger(receipt.contactAuthorizedAt) ||
      receipt.contactAuthorizedAt < receipt.startedAt || receipt.contactAuthorizedAt > Date.now() ||
      !/^\+573\d{9}$/.test(phone) || !reference || receipt.fingerprint !== draft.fingerprint ||
      draft.signer.phone !== receipt.phone || draft.signer.email !== receipt.email ||
      draft.signer.identification !== receipt.documentNumber || draft.signer.name !== receipt.fullName ||
      snapshot.clienteDocumento !== receipt.documentNumber || snapshot.clienteNombre !== receipt.fullName) return null;
  const terms = readFinancingTermsSeal(snapshot.financialTermsSeal);
  if (!terms || terms.checksum !== readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum ||
      terms.snapshot.documento !== receipt.documentNumber || terms.snapshot.folio !== snapshot.aucoFolio ||
      draft.snapshot.aucoFolio !== snapshot.aucoFolio) return null;
  if (existing) {
    if (!signature || !original || !identityAt || !Number.isSafeInteger(identityAt) || identityAt < receipt.contactAuthorizedAt ||
        original.folio !== snapshot.aucoFolio || digest(Buffer.from(original.bytes, "base64")) !== original.sha ||
        (signature.signerId !== "" && !/^[\w-]{2}$/.test(signature.signerId))) return null;
  } else if (identityAt !== undefined || original || signature || receipt.signatureReminder || receipt.verifyingSince) return null;

  const completedCaptureBlock = captureBlockKey(row.faceHash, true);
  const args = [row.draftId, row.revision, row.processUuid, row.faceHash, row.state, row.sealed, row.docHash,
    key, deadline, completedCaptureBlock, captureBlockKey(row.faceHash, false)];
  const [candidate] = await prisma.$queryRawUnsafe<Candidate[]>(eligible, ...args);
  if (!candidate || candidate.clienteDocumento !== receipt.documentNumber || fingerprint(candidate) !== receipt.fingerprint ||
      !validHistory(row, receipt, candidate.history)) return null;
  // The current manual notice is still unresolved. The SQL above checks
  // current notices; here only check the previous invitations and folio.
  const historical = { ...row, faceHash: null };
  if (historicalRestart && await hasAlerts(prisma, historical, receipt.faceRestart, redirect)) return null;
  const noticeContext = !existing && row.state === "BLOCKED" && candidate.noticeKeys?.length === 2 &&
    candidate.noticeKeys.includes(key) && candidate.noticeKeys.includes(completedCaptureBlock)
    ? { eventKey: key, captureBlockKey: completedCaptureBlock } : undefined;
  const proof = await api.inspectManualFace({ reference, code: receipt.face, channel: "whatsapp", phone,
    documentNumber: receipt.documentNumber, name: receipt.fullName }, noticeContext);
  if (!proof || (proof.captureBlockKey !== undefined && proof.captureBlockKey !== noticeContext?.captureBlockKey)) return null;
  const validatedAt = candidate.validatedAt.getTime();
  const next: Receipt = { ...receipt, identityAt: identityAt ?? validatedAt,
    ...(recheckedBy ? { recheckedBy } : {}),
    manualFace: { eventKey: key, digest: proof.digest, sourceRevision: row.revision, validatedAt,
      ...(proof.captureBlockKey !== undefined ? { captureBlockKey: proof.captureBlockKey } : {}),
      ...(existing ? { priorIdentityAt: identityAt } : {}) } };
  const target: Row = { ...row, revision: row.revision + 1, state: existing ? "SIGN_PENDING" : "FACE_APPROVED" };
  if (!matchesManualFace(target, next, proof)) return null;
  await authorize();
  const sealed = sealReceipt(target, next);

  return prisma.$transaction(async tx => {
    // Serialize with the inbox on both active hashes. Re-read on a fresh
    // snapshot after locking, without holding a transaction over network I/O.
    await lockAucoNotices(tx, [row.faceHash, row.docHash, redirect?.sourceFaceHash, redirect?.sourceDocHash,
      historicalRestart ? receipt.faceRestart?.previousFaceHash : null, additional?.previousFaceHash]);
    if (historicalRestart && await hasAlerts(tx, historical, receipt.faceRestart, redirect)) return null;
    const [live] = await tx.$queryRawUnsafe<Candidate[]>(eligible + " FOR UPDATE OF d,p,v", ...args);
    if (!live || !isDeepStrictEqual(live, candidate) || Date.now() >= deadline) return null;
    const [saved] = await tx.$queryRawUnsafe<Row[]>(`
      WITH changed AS (
        UPDATE public."AucoFactoryProcess"
        SET state=$3, revision=revision+1, sealed=$4, "updatedAt"=clock_timestamp()
        WHERE "draftId"=$1 AND revision=$2 AND "creditoId" IS NULL RETURNING *
      ), audited AS (
        INSERT INTO public."AucoFactoryAudit" ("draftId",revision,state)
        SELECT "draftId",revision,state FROM changed
      ) SELECT * FROM changed`, row.draftId, row.revision, target.state, sealed);
    if (!saved) return null;
    const resolved = await tx.$queryRawUnsafe<{ eventKey: string }[]>(`
      UPDATE public."AucoWebhookInbox" SET "needsReview"=false
      WHERE "processHash"=$1 AND "kind"='veriface' AND "needsReview"
        AND "eventKey" IN (SELECT jsonb_array_elements_text($2::jsonb))
      RETURNING "eventKey"`, row.faceHash, JSON.stringify(live.noticeKeys));
    if (resolved.length !== live.noticeKeys.length || !resolved.some(item => item.eventKey === key)) throw Error("AUCO_CONFLICT");
    return { row: saved, receipt: next };
  });
}
