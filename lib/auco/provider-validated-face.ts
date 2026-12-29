import "server-only";
import { isDeepStrictEqual } from "node:util";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import prisma from "@/lib/prisma";
import type { AucoCreditClient } from "./client";
import { hasAlerts, lockAucoNotices, providerValidatedNoticeKeys, providerValidatedNoticesClear } from "./evidence";
import type { Prepared } from "./flow";
import { digest, fingerprint, finalFaceNameParts, providerValidatedContact, matchesAdministrativeFace, matchesEmailSignatureDelivery,
  openReceipt, sealReceipt, type Row, type Receipt } from "./record";

type Notice = { eventKey: string; kind: string; status: string; finished: boolean | null;
  needsReview: boolean; receivedAt: string };
type Candidate = Row & Parameters<typeof fingerprint>[0] & {
  draftVersion: string; processVersion: string; history: string[]; notices: Notice[];
};
const candidateQuery = `
  SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei, d.payload,
    d.xmin::text AS "draftVersion", p.xmin::text AS "processVersion",
    (SELECT CASE WHEN min(a.revision)=1 AND max(a.revision)=p.revision AND count(*)=p.revision
      THEN jsonb_agg(a.state ORDER BY a.revision) END
      FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId") AS history,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('eventKey',w."eventKey",'kind',w.kind,'status',w.status,
      'finished',w.finished,'needsReview',w."needsReview",'receivedAt',w."receivedAt") ORDER BY w."eventKey"),'[]'::jsonb)
      FROM public."AucoWebhookInbox" w WHERE w."processHash"=p."faceHash") AS notices
  FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
  WHERE p."draftId"=$1 AND p.state IN ('FACE_PENDING','REVIEW','BLOCKED')
    AND p."creditoId" IS NULL AND p."completedAt" IS NULL AND p."faceHash" IS NOT NULL
    AND p."docHash" IS NULL AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
    AND d.estado='ABIERTO' AND d."currentStep"=4 AND d."creditoId" IS NULL
    AND d."withdrawalRequestedAt" IS NULL AND d."closedReason" IS NULL AND d."closedAt" IS NULL
    AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
    AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId" AND a.state='SIGN_RESERVED')
    AND NOT EXISTS (SELECT 1 FROM public."VeriffIdentityValidation" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroProcess" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroDraftDispatch" x WHERE x."draftId"=d.id)`;
const noticesQuery = `
  SELECT "eventKey",kind,status,finished,"needsReview",date_trunc('milliseconds',"receivedAt")::text AS "receivedAt"
  FROM public."AucoWebhookInbox" WHERE "processHash"=$1 ORDER BY "eventKey"`;
const deadlineFor = (receipt: Receipt) => receipt.startedAt+86_400_000;

function recognizedNotices(row: Pick<Row,"faceHash">, notices: Notice[], contactAt: number, latest: number) {
  const faceHash = row.faceHash;
  if (!faceHash || !Array.isArray(notices)) return false;
  const keys = providerValidatedNoticeKeys(row);
  const blocked=keys.slice(0,3), validated=keys.slice(3);
  const blocks: number[] = [], decisions: number[] = [];
  for (const notice of notices) {
    const at = Date.parse(notice.receivedAt);
    if (!keys.includes(notice.eventKey) || notice.kind!=="veriface" || notice.finished!==true ||
        typeof notice.needsReview!=="boolean" || !Number.isSafeInteger(at) || at<contactAt || at>latest) return false;
    if (notice.status==="BLOCKED" && blocked.includes(notice.eventKey)) blocks.push(at);
    else if (notice.status==="VALIDATED" && validated.includes(notice.eventKey)) decisions.push(at);
    else return false;
  }
  return new Set(notices.map(notice=>notice.eventKey)).size===notices.length &&
    (!blocks.length || !decisions.length || Math.max(...blocks)<Math.min(...decisions));
}

function needsGuardianCorroboration(row:Pick<Row,"faceHash">,notices:Notice[]) {
  const keys=providerValidatedNoticeKeys(row);
  return notices.some(notice=>notice.eventKey===keys[2] || notice.eventKey===keys[4]);
}

function validHistory(row: Candidate, receipt: Receipt) {
  if (!Array.isArray(row.history) || row.history.length!==row.revision ||
      row.history.at(-1)!==row.state || row.history.some(state=>!["FACE_RESERVED","FACE_PENDING","REVIEW","BLOCKED"].includes(state))) return false;
  const history=row.history.slice();
  while (history.at(-1)==="REVIEW" || history.at(-1)==="BLOCKED") history.pop();
  if (history.at(-1)!=="FACE_PENDING" || history.at(-2)!=="FACE_RESERVED") return false;
  const restart=receipt.faceRestart;
  if (!restart) return history.length===2;
  // Reuse the active mandate of a sanctioned restart. Mixed similarity
  // failures retain their requirement for a fresh automatic approval.
  if (restart.mixedCapture || receipt.destination?.approvedReconciliation) return false;
  const previous=restart.additionalCapture ?? restart;
  const priorIndex=previous.previousRevision-1;
  if (!receipt.destination || !previous.previousSealed || previous.previousFaceHash===row.faceHash ||
      previous.previousReference===receipt.destination.reference || !Number.isSafeInteger(priorIndex) ||
      priorIndex<1 || history.length!==priorIndex+3 || previous.at!==receipt.startedAt ||
      previous.at!==receipt.contactAuthorizedAt || !Number.isSafeInteger(previous.actorId) || previous.actorId<=0 ||
      !["FACE_PENDING","REVIEW","BLOCKED"].includes(history[priorIndex])) return false;
  try {
    const prior=openReceipt({...row, revision:previous.previousRevision,
      state:history[priorIndex] as Row["state"],sealed:previous.previousSealed,faceHash:previous.previousFaceHash});
    return prior.channel==="whatsapp" && !!prior.face && digest("veriface:"+prior.face)===previous.previousFaceHash &&
      (prior.destination?.reference??row.processUuid)===previous.previousReference &&
      prior.documentNumber===receipt.documentNumber && prior.fullName===receipt.fullName && prior.phone===receipt.phone &&
      prior.email===receipt.email && !prior.signature && !prior.original && !prior.signed && !prior.identityRejection;
  } catch { return false; }
}

// The caller owns the normal per-draft operation lock. The provider must
// prove the final decision on the existing invitation before any write.
export async function resumeProviderValidatedFace(
  row: Row, receipt: Receipt, draft: Prepared, api: AucoCreditClient, authorize: () => Promise<void>,
  reportContactMismatch?:()=>void,
): Promise<{row:Row;receipt:Receipt}|null> {
  if (!row.faceHash || !row.sealed || row.docHash || row.creditoId!==null || row.completedAt ||
      !["FACE_PENDING","REVIEW","BLOCKED"].includes(row.state) || receipt.channel!=="whatsapp" || !receipt.face ||
      digest("veriface:"+receipt.face)!==row.faceHash || receipt.identityAt!==undefined ||
      receipt.identityRejection || receipt.manualFace || receipt.administrativeFace || receipt.portalFace ||
      receipt.finalFace || receipt.directFace || receipt.surnameReview || receipt.partialFace || receipt.folioRedirect ||
      receipt.original || receipt.signature || receipt.signed || receipt.ticket || receipt.mobile ||
      receipt.signatureReminder || receipt.verifyingSince || receipt.priorRejection || receipt.signatureTimeline ||
      receipt.destination?.approvedReconciliation || !Number.isSafeInteger(receipt.actorId) || receipt.actorId<=0) return null;
  const contactAt=receipt.contactAuthorizedAt, deadline=deadlineFor(receipt), observedAt=Date.now();
  const phone=receipt.destination?.phone??receipt.phone, reference=receipt.destination?.reference??row.processUuid;
  if (!contactAt || !Number.isSafeInteger(contactAt) || !Number.isSafeInteger(receipt.startedAt) ||
      contactAt<receipt.startedAt || contactAt>observedAt || observedAt>=deadline || !/^\+573\d{9}$/.test(phone) ||
      !reference || !providerValidatedContact(row,receipt) ||
      (receipt.signatureDelivery && !matchesEmailSignatureDelivery(row,receipt)) || !isDeepStrictEqual(openReceipt(row),receipt)) return null;
  const [candidate]=await prisma.$queryRawUnsafe<Candidate[]>(candidateQuery,row.draftId);
  if (!candidate || candidate.revision!==row.revision || candidate.sealed!==row.sealed ||
      candidate.state!==row.state || candidate.faceHash!==row.faceHash || candidate.processUuid!==row.processUuid ||
      !validHistory(candidate,receipt) || candidate.clienteDocumento!==receipt.documentNumber ||
      fingerprint(candidate)!==receipt.fingerprint || draft.fingerprint!==receipt.fingerprint ||
      draft.signer.identification!==receipt.documentNumber || draft.signer.name!==receipt.fullName ||
      draft.signer.phone!==receipt.phone || draft.signer.email!==receipt.email ||
      receipt.snapshot.clienteDocumento!==receipt.documentNumber || receipt.snapshot.clienteNombre!==receipt.fullName ||
      !recognizedNotices(row,candidate.notices,contactAt,observedAt) ||
      await hasAlerts(prisma,{...row,faceHash:null},receipt.faceRestart)) return null;
  const terms=readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
  if (!terms || terms.checksum!==readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum ||
      terms.snapshot.documento!==receipt.documentNumber || terms.snapshot.folio!==receipt.snapshot.aucoFolio ||
      draft.snapshot.aucoFolio!==receipt.snapshot.aucoFolio) return null;
  let proof: string|null;
  try {
    proof=await api.inspectProviderValidatedFace({code:receipt.face,reference,channel:"whatsapp",
      phone,name:receipt.fullName,documentNumber:receipt.documentNumber},contactAt,observedAt,
      finalFaceNameParts(receipt.snapshot,receipt.fullName),needsGuardianCorroboration(row,candidate.notices));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code==="AUCO_FACE_CONTACT_MISMATCH") reportContactMismatch?.();
    return null;
  }
  if (!proof || !/^[a-f0-9]{64}$/.test(proof)) return null;
  await authorize();
  const next:Receipt={...receipt,identityAt:observedAt,
    administrativeFace:{source:"AUCO_VALIDATED",digest:proof,sourceRevision:row.revision,reviewedAt:observedAt,
      reason:"AUCO confirmó la decisión manual vigente mediante consulta autenticada."}};
  delete next.reviewCause;
  const target:Row={...row,revision:row.revision+1,state:"FACE_APPROVED"};
  if (!matchesAdministrativeFace(target,next,proof)) return null;
  return prisma.$transaction(async tx=>{
    await lockAucoNotices(tx,[receipt.faceRestart?.previousFaceHash,receipt.faceRestart?.additionalCapture?.previousFaceHash,row.faceHash]);
    const [live]=await tx.$queryRawUnsafe<Candidate[]>(candidateQuery+" FOR UPDATE OF p,d",row.draftId);
    if (!live || !isDeepStrictEqual(live,candidate) || Date.now()>=deadline ||
        await hasAlerts(tx,{...row,faceHash:null},receipt.faceRestart)) return null;
    const unresolved=live.notices.filter(notice=>notice.needsReview).map(notice=>notice.eventKey);
    if (unresolved.length) {
      const updated=await tx.$queryRawUnsafe<{eventKey:string}[]>(`
        UPDATE public."AucoWebhookInbox" SET "needsReview"=false WHERE "processHash"=$1 AND "needsReview"
          AND "eventKey" IN (SELECT jsonb_array_elements_text($2::jsonb)) RETURNING "eventKey"`,
        row.faceHash,JSON.stringify(unresolved));
      if (updated.length!==unresolved.length || updated.some(notice=>!unresolved.includes(notice.eventKey))) throw Error("AUCO_CONFLICT");
    }
    if (!await providerValidatedNoticesClear(tx,row) || await hasAlerts(tx,target,receipt.faceRestart,undefined,next.administrativeFace))
      throw Error("AUCO_CONFLICT");
    const [saved]=await tx.$queryRawUnsafe<Row[]>(`
      WITH changed AS (
        UPDATE public."AucoFactoryProcess" SET state='FACE_APPROVED',revision=revision+1,sealed=$3,"updatedAt"=clock_timestamp()
        WHERE "draftId"=$1 AND revision=$2 AND "creditoId" IS NULL AND "docHash" IS NULL RETURNING *
      ), audited AS (
        INSERT INTO public."AucoFactoryAudit" ("draftId",revision,state)
        SELECT "draftId",revision,state FROM changed
      ) SELECT * FROM changed`,row.draftId,row.revision,sealReceipt(target,next));
    if (!saved) throw Error("AUCO_CONFLICT");
    return {row:saved,receipt:next};
  });
}

// A callback can arrive after a verified direct read. Resolve a late manual
// notice only against the same sealed decision. A new block remains a hold.
export async function resolveLateProviderValidatedNotice(row:Row,receipt:Receipt,api:AucoCreditClient) {
  const decision=receipt.administrativeFace,contactAt=receipt.contactAuthorizedAt;
  if (decision?.source!=="AUCO_VALIDATED" || !row.faceHash || !receipt.face || !contactAt ||
      !matchesAdministrativeFace(row,receipt,decision.digest)) return;
  const notices=await prisma.$queryRawUnsafe<Notice[]>(noticesQuery,row.faceHash);
  const unresolved=notices.filter(notice=>notice.needsReview);
  if (!unresolved.length || unresolved.some(notice=>notice.status!=="VALIDATED") ||
      !recognizedNotices(row,notices,contactAt,Date.now()) ||
      await hasAlerts(prisma,{...row,faceHash:null},receipt.faceRestart,receipt.folioRedirect)) return;
  const proof=await api.inspectProviderValidatedFace({code:receipt.face,reference:receipt.destination?.reference??row.processUuid,
    channel:"whatsapp",phone:receipt.destination?.phone??receipt.phone,
    name:receipt.fullName,documentNumber:receipt.documentNumber},contactAt,decision.reviewedAt,
    finalFaceNameParts(receipt.snapshot,receipt.fullName),needsGuardianCorroboration(row,notices),
    receipt.destination?.approvedReconciliation?.manualValidation === true);
  if (!matchesAdministrativeFace(row,receipt,proof)) return;
  await prisma.$transaction(async tx=>{
    await lockAucoNotices(tx,[row.faceHash,row.docHash,receipt.faceRestart?.previousFaceHash,receipt.faceRestart?.additionalCapture?.previousFaceHash]);
    const [current]=await tx.$queryRawUnsafe<Row[]>(`
      SELECT * FROM public."AucoFactoryProcess" WHERE "draftId"=$1 FOR UPDATE`,row.draftId);
    if (!current || current.creditoId!==null || current.state!==row.state || current.revision!==row.revision ||
        current.sealed!==row.sealed || current.faceHash!==row.faceHash || current.docHash!==row.docHash ||
        await hasAlerts(tx,{...row,faceHash:null},receipt.faceRestart,receipt.folioRedirect)) return;
    const live=await tx.$queryRawUnsafe<Notice[]>(noticesQuery,row.faceHash);
    if (!isDeepStrictEqual(live,notices)) return;
    await tx.$queryRawUnsafe(`UPDATE public."AucoWebhookInbox" SET "needsReview"=false
      WHERE "processHash"=$1 AND "needsReview" AND "eventKey" IN (SELECT jsonb_array_elements_text($2::jsonb)) RETURNING "eventKey"`,
      row.faceHash,JSON.stringify(unresolved.map(notice=>notice.eventKey)));
    if (!await providerValidatedNoticesClear(tx,row)) throw Error("AUCO_CONFLICT");
  });
}
