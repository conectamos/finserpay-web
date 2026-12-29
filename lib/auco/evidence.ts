import type { Prisma } from "@/app/generated/prisma/client";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { DELIVERY_EVIDENCE_DRAFT_FIELDS } from "../delivery-evidence-draft";
import { areReactivationRejectNotices, digest, emailSignatureNoticeMatches, fingerprint, isGuardianFaceReview, matchesAdministrativeFace, matchesEmailSignature, matchesFinalFace, matchesHistoricalEmailSignature, matchesSignatureReactivation, matchesMixedCaptureNotices, openReceipt, sealReceipt, type GuardianFaceReview, type Row, type Receipt, type Phase, type ReactivationRejectNotice } from "./record";
import { productionAucoEnabled, productionKeys } from "./config";

type Db=Pick<Prisma.TransactionClient,"$queryRawUnsafe">;
export const AUCO_FACE_RESERVATION_LIMIT = 2;
export const aucoFaceLimitMessage = "Esta solicitud ya alcanzó el límite de dos procesos de validación de identidad en AUCO.";

// FACE_RESERVED is committed before calling AUCO. A lost response may still
// consume a credit, so every reservation counts, including historic ones.
export function aucoFaceReservationCountSql(draftId: "$1" | 'p."draftId"' | 'f."draftId"') {
  return `(SELECT count(*)::int FROM public."AucoFactoryAudit" a
    WHERE a."draftId"=${draftId} AND a."state"='FACE_RESERVED')`;
}

export async function aucoFaceLimitReached(db: Db, draftId: number) {
  const [row] = await db.$queryRawUnsafe<{count:number}[]>(
    `SELECT ${aucoFaceReservationCountSql("$1")} AS count`, draftId);
  return !row || !Number.isSafeInteger(row.count) || row.count >= AUCO_FACE_RESERVATION_LIMIT;
}

async function database(db?:Db):Promise<Db> {
  return db ?? (await import("@/lib/prisma")).default;
}

async function installed(db:Db) {
  if (process.env.AUCO_PRODUCTION_STORAGE_KEY || process.env.AUCO_PRODUCTION_ENABLED==="true" ||
    process.env.AUCO_PRODUCTION_WEBHOOKS_ENABLED==="true") return true;
  const result=await db.$queryRawUnsafe<{present:boolean}[]>('SELECT to_regclass(\'public."AucoFactoryProcess"\') IS NOT NULL AS "present"');
  return result[0]?.present===true;
}

export async function aucoPhase(draftId:number, tx?:Db) {
  const db=await database(tx);
  if(!await installed(db)) return null;
  const [row]=await db.$queryRawUnsafe<{state:Phase}[]>('SELECT "state" FROM public."AucoFactoryProcess" WHERE "draftId"=$1',draftId);
  return row?.state??null;
}

export async function isAucoAssigned(draftId:number,tx?:Db) {
  return (await aucoPhase(draftId,tx))!==null;
}

// Invoked only for a newly inserted draft, in the reservation transaction.
// A live configuration error must abort that reservation, never silently switch vendors.
export async function assignNewDraft(tx:Db,draftId:number) {
  if(process.env.AUCO_PRODUCTION_ENABLED!=="true") return;
  if(!productionAucoEnabled()) throw Error("AUCO_DISABLED");
  productionKeys();
  const rows=await tx.$queryRawUnsafe<{draftId:number}[]>('INSERT INTO public."AucoFactoryProcess" ("draftId") VALUES ($1) RETURNING "draftId"',draftId);
  if(rows[0]?.draftId!==draftId) throw Error("AUCO_RESERVATION");
}

export async function writeReceipt(db:Db,row:Row,state:Phase,value:Receipt) {
  const revision=row.revision+1;
  const sealed=sealReceipt({...row,state,revision},value);
  const [saved]=await db.$queryRawUnsafe<Row[]>(`
    WITH changed AS (
      UPDATE public."AucoFactoryProcess"
      SET "state"=$3, "revision"="revision"+1, "sealed"=$4,
        "faceHash"=$5, "docHash"=$6, "ticketHash"=$7, "mobileHash"=$8, "updatedAt"=now(),
        "completedAt"=$9::timestamptz
      WHERE "draftId"=$1 AND "revision"=$2 AND "creditoId" IS NULL AND "processUuid"=$10::uuid
        AND "state" NOT IN ('SIGNED','BLOCKED','REVIEW')
        AND ($3::text<>'FACE_RESERVED' OR ${aucoFaceReservationCountSql("$1")}<${AUCO_FACE_RESERVATION_LIMIT})
      RETURNING *
    ), audited AS (
      INSERT INTO public."AucoFactoryAudit" ("draftId","revision","state")
      SELECT "draftId","revision","state" FROM changed
    ) SELECT * FROM changed`,row.draftId,row.revision,state,sealed,
    value.face?digest("veriface:"+value.face):null, value.signature?digest("document:"+value.signature.code):null,
    value.ticket?.hash??null,value.mobile?.hash??null,value.signed?new Date(value.signed.at):null,row.processUuid);
  if (!saved || saved.revision!==revision) {
    if (state==="FACE_RESERVED" && await aucoFaceLimitReached(db,row.draftId)) throw Error("AUCO_FACE_LIMIT");
    throw Error("AUCO_CONFLICT");
  }
  return saved;
}

export type AucoEvidence = {
  draftId:number;creditoId:number|null;signed:boolean;processUuid:string;revision:number;
  channel?:"web"|"whatsapp";
  invitationChannel?:"web"|"whatsapp"|"email";
  signatureChannel?:"web"|"whatsapp"|"email";
  otpMethod?:"phone"|"email";
  providerSignedAt?:Date|null;
  finishNoticeAt?:Date|null;
  identityStatus?:"VALIDATED"|"APPROVED";
  draftPayload:Record<string,unknown>;draftFolio:string|null;signedDocumentBase64:string|null;
  signedDocumentFileName:string|null;completedAt:Date|null;identityApproved:boolean;
  identityApprovedAt:Date|null;documentNumber:string;fullName:string;signedHash:string|null;
};

export function onlyTechnicalCaptureBlockSql(hashParameter:"$1"|"$10", keyParameter:"$2"|"$11") {
  return `(SELECT count(*)=1 AND count(*) FILTER (
    WHERE kind='veriface' AND status='BLOCKED' AND finished IS TRUE AND "needsReview" AND "eventKey"=${keyParameter}
  )=1 FROM public."AucoWebhookInbox" WHERE "processHash"=${hashParameter}::text)`;
}

export async function lockAucoNotices(db:Db,hashes:readonly (string|null|undefined)[]) {
  for (const hash of [...new Set(hashes.filter((value):value is string=>typeof value==="string"))].sort()) {
    await db.$queryRawUnsafe(`
      SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('auco:notice:' || $1::text, 0))`,hash);
  }
}

export async function oldFolioHasFinish(db:Db,docHash:string) {
  if (!/^[a-f0-9]{64}$/.test(docHash)) return true;
  const [row]=await db.$queryRawUnsafe<{found:boolean}[]>(`
    SELECT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE "processHash"=$1
      AND kind='document' AND status='FINISH') AS found`,docHash);
  return row?.found!==false;
}

export async function previousIdentityHasAlert(db:Db,faceHash:string) {
  if (!/^[a-f0-9]{64}$/.test(faceHash)) return true;
  const [row]=await db.$queryRawUnsafe<{found:boolean}[]>(`
    SELECT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE "processHash"=$1
      AND kind='veriface' AND ("needsReview" OR status='INVALIDATED')) AS found`,faceHash);
  return row?.found!==false;
}

export async function finalFaceNoticeAt(db:Db,row:Row): Promise<number|null> {
  if (!row.faceHash) return null;
  const eventKey=digest(JSON.stringify(["auco-v1","veriface",row.faceHash,"APPROVED",true,"",false]));
  const [notice]=await db.$queryRawUnsafe<{receivedAt:Date|null}[]>(`
    SELECT CASE WHEN count(*)=1 THEN max("receivedAt") FILTER (WHERE
      kind='veriface' AND status='APPROVED' AND finished IS TRUE AND NOT "needsReview" AND "eventKey"=$2)
    END AS "receivedAt" FROM public."AucoWebhookInbox" WHERE "processHash"=$1`,row.faceHash,eventKey);
  return notice?.receivedAt?.getTime() ?? null;
}

export async function hasPortalFaceNotice(db:Db, row:Row, decision:NonNullable<Receipt["portalFace"]>) {
  if (!row.faceHash || !/^[a-f0-9]{64}$/.test(decision.eventKey) ||
      !Number.isSafeInteger(decision.approvedNoticeAt)) return false;
  const [notice]=await db.$queryRawUnsafe<{ok:boolean}[]>(`
    SELECT count(*)=1 AND count(*) FILTER (WHERE kind='veriface' AND status='APPROVED'
      AND finished IS TRUE AND NOT "needsReview" AND "eventKey"=$2
      AND date_trunc('milliseconds',"receivedAt")=$3::timestamptz)=1 AS ok
    FROM public."AucoWebhookInbox" WHERE "processHash"=$1`,
    row.faceHash,decision.eventKey,new Date(decision.approvedNoticeAt));
  return notice?.ok===true;
}

// A central review can precede delivery of the provider's manual webhook.
// Only the clean, canonical VALIDATED event may subsequently corroborate it.
export async function administrativeFaceNoticesClear(db:Db,row:Row) {
  if (!row.faceHash) return false;
  const [notice]=await db.$queryRawUnsafe<{ok:boolean}[]>(`
    SELECT count(*)<=1 AND count(*)=count(*) FILTER (
      WHERE kind='veriface' AND status='VALIDATED' AND finished IS TRUE AND "eventKey"=$2
    ) AS ok FROM public."AucoWebhookInbox" WHERE "processHash"=$1`,row.faceHash,
    digest("finser.auco.manual-face.v1:"+row.faceHash));
  return notice?.ok===true;
}

// Only notices whose meanings are known may be reconciled against an
// authoritative final manual decision. Invalidations and unclassified holds
// remain blocking even if an unrelated message arrived later.
export function providerValidatedNoticeKeys(row:Pick<Row,"faceHash">): readonly string[] {
  const hash = row.faceHash;
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return [];
  return [digest("finser.auco.capture-block.v1:"+hash+":1"),
    digest(JSON.stringify(["auco-v1","veriface",hash,"BLOCKED",true,"",true])),
    digest("finser.auco.blocked-face-alert.v1:"+hash+":1"),
    digest("finser.auco.manual-face.v1:"+hash), digest("finser.auco.manual-face-alert.v1:"+hash)];
}

export async function providerValidatedNoticesClear(db:Db,row:Row) {
  const keys=providerValidatedNoticeKeys(row);
  if (keys.length!==5) return false;
  const [notice]=await db.$queryRawUnsafe<{ok:boolean}[]>(`
    SELECT count(*)=count(*) FILTER (WHERE kind='veriface' AND finished IS TRUE AND NOT "needsReview" AND
      ((status='BLOCKED' AND "eventKey" IN ($2,$3,$4)) OR (status='VALIDATED' AND "eventKey" IN ($5,$6))))
      AND (count(*) FILTER (WHERE status='BLOCKED')=0 OR count(*) FILTER (WHERE status='VALIDATED')=0 OR
        max("receivedAt") FILTER (WHERE status='BLOCKED')<min("receivedAt") FILTER (WHERE status='VALIDATED')) AS ok
    FROM public."AucoWebhookInbox" WHERE "processHash"=$1`,row.faceHash,...keys);
  return notice?.ok===true;
}

// Keep both authenticated Guardian notices. Their exact keys and arrival
// times are recorded in the sealed decision when the approved case resolves them.
export async function guardianFaceNoticesClear(db:Db,row:Row,review:GuardianFaceReview) {
  if (!isGuardianFaceReview(row, review)) return false;
  const [notice] = await db.$queryRawUnsafe<{ok:boolean}[]>(`
    SELECT count(*)=2 AND
      count(*) FILTER (WHERE kind='veriface' AND status='BLOCKED' AND finished IS TRUE
        AND NOT "needsReview" AND "eventKey"=$2
        AND date_trunc('milliseconds',"receivedAt")=$3::timestamptz)=1 AND
      count(*) FILTER (WHERE kind='veriface' AND status='VALIDATED' AND finished IS TRUE
        AND NOT "needsReview" AND "eventKey"=$4
        AND date_trunc('milliseconds',"receivedAt")=$5::timestamptz)=1 AS ok
    FROM public."AucoWebhookInbox" WHERE "processHash"=$1`, row.faceHash,
    review.blockedEventKey,new Date(review.blockedAt),review.validatedEventKey,new Date(review.validatedAt));
  return notice?.ok===true;
}

export async function reactivationRejectNotices(db:Db,row:Row,receipt:Receipt):Promise<ReactivationRejectNotice[]|null> {
  if (!row.docHash || !receipt.signature) return null;
  const notices=await db.$queryRawUnsafe<Array<{eventKey:string; status:ReactivationRejectNotice["status"]; noticeAt:Date}>>(`
    SELECT "eventKey",status,date_trunc('milliseconds',"receivedAt") AS "noticeAt"
    FROM public."AucoWebhookInbox" WHERE "processHash"=$1 AND "needsReview"
      AND kind='document' AND finished IS NULL ORDER BY "eventKey"`,row.docHash);
  const normalized=notices.map(raw=>({eventKey:raw.eventKey,status:raw.status,noticeAt:raw.noticeAt.getTime()}));
  return areReactivationRejectNotices(row,receipt,normalized)?normalized:null;
}

export async function hasReactivationFinish(db:Db,row:Row,proof:NonNullable<Receipt["signatureReactivation"]>) {
  if (!row.docHash) return false;
  const eventKey=digest(JSON.stringify(["auco-v1","document",row.docHash,"FINISH",null,"",false]));
  const [notice]=await db.$queryRawUnsafe<{ok:boolean}[]>(`
    SELECT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE "processHash"=$1
      AND kind='document' AND status='FINISH' AND finished IS NULL AND NOT "needsReview"
      AND "eventKey"=$2 AND "receivedAt">=$3::timestamptz) AS ok`,
    row.docHash,eventKey,new Date(proof.signedAt-60_000));
  return notice?.ok===true;
}

export async function historicalEmailFinishNoticeAt(db:Db,row:Row,receipt:Receipt) {
  if (!row.docHash || !receipt.signature || digest("document:"+receipt.signature.code)!==row.docHash ||
      !/^[\w-]{2}$/.test(receipt.signature.signerId)) return null;
  const key=(status:string,participant:string)=>digest(JSON.stringify(["auco-v1","document",row.docHash,status,null,participant,false]));
  const [notice]=await db.$queryRawUnsafe<{ok:boolean;finishAt:Date|null}[]>(`
    SELECT count(*) FILTER (WHERE status='FINISH' AND "eventKey"=$4)=1
      AND count(*) FILTER (WHERE status='NOTIFICATION' AND "eventKey"=$3)=1
      AND count(*)=count(*) FILTER (WHERE kind='document' AND finished IS NULL AND NOT "needsReview"
      AND ((status='CREATE' AND "eventKey"=$2) OR (status='NOTIFICATION' AND "eventKey"=$3) OR
        (status='FINISH' AND "eventKey"=$4))) AS ok,
      date_trunc('milliseconds',max("receivedAt") FILTER (WHERE status='FINISH' AND "eventKey"=$4)) AS "finishAt"
    FROM public."AucoWebhookInbox" WHERE "processHash"=$1`,row.docHash,key("CREATE",""),
    key("NOTIFICATION",receipt.signature.signerId),key("FINISH",""));
  return notice?.ok===true && notice.finishAt ? notice.finishAt.getTime():null;
}

export async function emailFinishNoticeAt(db:Db,row:Row):Promise<number|null|false> {
  if (!row.docHash) return false;
  const key=digest(JSON.stringify(["auco-v1","document",row.docHash,"FINISH",null,"",false]));
  const [notice]=await db.$queryRawUnsafe<{total:number;ok:boolean;finishAt:Date|null}[]>(`
    SELECT count(*)::int AS total,count(*)=1 AND count(*) FILTER (WHERE finished IS NULL AND NOT "needsReview" AND "eventKey"=$2)=1 AS ok,
      date_trunc('milliseconds',max("receivedAt")) AS "finishAt"
    FROM public."AucoWebhookInbox" WHERE "processHash"=$1 AND kind='document' AND status='FINISH'`,row.docHash,key);
  if (notice?.total===0) return null;
  return notice?.ok===true && notice.finishAt ? notice.finishAt.getTime():false;
}

export async function hasAlerts(db:Db,row:Row,restart?:Receipt["faceRestart"],redirect?:Receipt["folioRedirect"],
  administrativeFace?:Receipt["administrativeFace"],reactivation?:ReactivationRejectNotice[]) {
  if (redirect && (redirect.status!=="CANCELLED" || redirect.sourceDocHash===row.docHash ||
      await oldFolioHasFinish(db,redirect.sourceDocHash) ||
      await previousIdentityHasAlert(db,redirect.sourceFaceHash))) return true;
  if (restart?.invitation) {
    const { invitation, previousFaceHash } = restart;
    if (restart.previousRevision !== 2 || !restart.previousSealed || previousFaceHash === row.faceHash ||
        restart.manualMismatch || restart.mixedCapture || restart.technicalBlockKey || restart.ocrManualKey ||
        restart.additionalCapture || restart.expiredRenewal || redirect ||
        !Number.isSafeInteger(restart.actorId) || restart.actorId <= 0 || !Number.isSafeInteger(restart.at) || restart.at <= 0 ||
        !["UNUSED", "EXPIRED", "TECHNICAL"].includes(invitation.kind) || !/^[a-f0-9]{64}$/.test(invitation.digest) ||
        typeof invitation.reason !== "string" || invitation.reason.trim() !== invitation.reason ||
        invitation.reason.length < 8 || invitation.reason.length > 500 ||
        await previousIdentityHasAlert(db, previousFaceHash)) return true;
  }
  if (restart?.mixedCapture) {
    const {previousFaceHash,previousRevision,mixedCapture}=restart;
    if (!/^[a-f0-9]{64}$/.test(previousFaceHash)||previousFaceHash===row.faceHash||previousRevision!==3||!restart.previousSealed||
        restart.manualMismatch||restart.technicalBlockKey||restart.ocrManualKey||restart.expiredRenewal||restart.additionalCapture||redirect||
        !Number.isSafeInteger(restart.actorId)||restart.actorId<=0||!Number.isSafeInteger(restart.at)||restart.at<=0||
        !/^[a-f0-9]{64}$/.test(mixedCapture.digest)||!matchesMixedCaptureNotices(previousFaceHash,mixedCapture)||
        !Number.isSafeInteger(mixedCapture.noticeAt)||mixedCapture.noticeAt>restart.at||mixedCapture.noticeAt<=0||
        typeof mixedCapture.reason!=="string"||mixedCapture.reason.trim()!==mixedCapture.reason||mixedCapture.reason.length<8||mixedCapture.reason.length>500) return true;
    const technical=mixedCapture.technicalInvalidation;
    const [prior]=technical
      ? await db.$queryRawUnsafe<{ok:boolean}[]>(`
        SELECT count(*)=2 AND count(*) FILTER (WHERE kind='veriface' AND finished IS TRUE AND "needsReview" AND
          ((status='BLOCKED' AND "eventKey"=$2 AND date_trunc('milliseconds',"receivedAt")=$3::timestamptz) OR
           (status='INVALIDATED' AND "eventKey"=$4 AND date_trunc('milliseconds',"receivedAt")=$5::timestamptz)))=2 AS ok
        FROM public."AucoWebhookInbox" WHERE "processHash"=$1`,previousFaceHash,technical.blockKey,new Date(technical.blockAt),
        mixedCapture.eventKey,new Date(mixedCapture.noticeAt))
      : await db.$queryRawUnsafe<{ok:boolean}[]>(`
        SELECT count(*)=1 AND count(*) FILTER (WHERE kind='veriface' AND status='BLOCKED' AND finished IS TRUE AND "needsReview"
          AND "eventKey"=$2 AND date_trunc('milliseconds',"receivedAt")=$3::timestamptz)=1 AS ok
        FROM public."AucoWebhookInbox" WHERE "processHash"=$1`,previousFaceHash,mixedCapture.eventKey,new Date(mixedCapture.noticeAt));
    if (prior?.ok!==true) return true;
  }
  if (restart?.manualMismatch) {
    const { previousFaceHash, previousRevision, manualMismatch }=restart;
    if (!/^[a-f0-9]{64}$/.test(previousFaceHash) || previousFaceHash===row.faceHash ||
        !/^[a-f0-9]{64}$/.test(manualMismatch.digest) || previousRevision!==3 || !restart.previousSealed ||
        !Number.isSafeInteger(restart.actorId) || restart.actorId<=0 || !Number.isSafeInteger(restart.at) || restart.at<=0 ||
        restart.ocrManualKey!==undefined || restart.technicalBlockKey!==undefined ||
        restart.expiredRenewal || restart.additionalCapture || redirect) return true;
    // A replay of the previous manual decision cannot approve the new invitation.
    // Keep every other notice from the retired hash in scope as a blocking event.
    const [past]=await db.$queryRawUnsafe<{ok:boolean}[]>(`
      SELECT NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE "processHash"=$1
        AND (kind='veriface' AND status='VALIDATED' AND finished IS TRUE AND "needsReview" AND "eventKey"=$2)
          IS NOT TRUE) AS ok`,previousFaceHash,digest("finser.auco.manual-face.v1:"+previousFaceHash));
    if (past?.ok!==true) return true;
  }
  if (restart?.expiredRenewal) {
    const { previousFaceHash, expiredRenewal } = restart;
    const { reason, eventKey, noticeAt } = expiredRenewal;
    if (!/^[a-f0-9]{64}$/.test(previousFaceHash) || previousFaceHash===row.faceHash ||
        restart.ocrManualKey || restart.technicalBlockKey || restart.additionalCapture) return true;
    if (reason==="TECHNICAL_BLOCK") {
      if (noticeAt===undefined || !Number.isSafeInteger(noticeAt) ||
          eventKey!==digest("finser.auco.capture-block.v1:"+previousFaceHash+":1")) return true;
      const [past]=await db.$queryRawUnsafe<{ok:boolean}[]>(`
        SELECT ${onlyTechnicalCaptureBlockSql("$1","$2")} AND EXISTS (
          SELECT 1 FROM public."AucoWebhookInbox" WHERE "eventKey"=$2
            AND date_trunc('milliseconds',"receivedAt")=$3::timestamptz) AS ok`,previousFaceHash,eventKey,new Date(noticeAt));
      if (past?.ok!==true) return true;
    } else if (reason==="INCOMPLETE") {
      if (!Number.isSafeInteger(noticeAt) ||
          eventKey!==digest(JSON.stringify(["auco-v1","veriface",previousFaceHash,"APPROVED",true,"",false])) ||
          await finalFaceNoticeAt(db,{...row,faceHash:previousFaceHash})!==noticeAt) return true;
    } else if (reason==="UNUSED" && eventKey===undefined && noticeAt===undefined) {
      const [past]=await db.$queryRawUnsafe<{ok:boolean}[]>(`
        SELECT NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE "processHash"=$1) AS ok`,previousFaceHash);
      if (past?.ok!==true) return true;
    } else return true;
  }
  if (restart?.technicalBlockKey !== undefined) {
    const {previousFaceHash, technicalBlockKey}=restart;
    if (restart.ocrManualKey || !/^[a-f0-9]{64}$/.test(previousFaceHash) || previousFaceHash===row.faceHash ||
        technicalBlockKey!==digest("finser.auco.capture-block.v1:"+previousFaceHash+":1")) return true;
    const [prior]=await db.$queryRawUnsafe<{ok:boolean}[]>(
      `SELECT ${onlyTechnicalCaptureBlockSql("$1", "$2")} AS ok`, previousFaceHash, technicalBlockKey);
    if (prior?.ok!==true) return true;
  }
  if (restart?.ocrManualKey) {
    // Only the two notices that justified recapture may remain unresolved.
    // A subsequent warning against the former invitation must stop the sale.
    const [prior]=await db.$queryRawUnsafe<{ok:boolean}[]>(`
      SELECT count(*)=2 AND count(*) FILTER (WHERE kind='veriface' AND finished AND "needsReview"
        AND ((status='BLOCKED' AND "eventKey"=$2) OR (status='VALIDATED' AND "eventKey"=$3)))=2 AS ok
      FROM public."AucoWebhookInbox" WHERE "processHash"=$1`,restart.previousFaceHash,
      digest("finser.auco.capture-block.v1:"+restart.previousFaceHash+":1"),restart.ocrManualKey);
    if (prior?.ok!==true) return true;
  }
  const additional=restart?.additionalCapture;
  if (additional) {
    if (!restart?.ocrManualKey || restart.technicalBlockKey ||
        !/^[a-f\d]{64}$/.test(additional.previousFaceHash) || !/^[a-f\d]{64}$/.test(additional.approvedEventKey) ||
        additional.previousFaceHash===restart.previousFaceHash || additional.previousFaceHash===row.faceHash) return true;
    const [prior]=await db.$queryRawUnsafe<{ok:boolean}[]>(`
      SELECT count(*)=1 AND count(*) FILTER (WHERE kind='veriface' AND status='APPROVED'
        AND finished IS TRUE AND NOT "needsReview" AND "eventKey"=$2)=1 AS ok
      FROM public."AucoWebhookInbox" WHERE "processHash"=$1`,additional.previousFaceHash,additional.approvedEventKey);
    if (prior?.ok!==true) return true;
  }
  if (administrativeFace) {
    if (administrativeFace.source === "AUCO_VALIDATED") {
      if (redirect || restart?.mixedCapture || administrativeFace.actorId !== undefined || administrativeFace.attributed !== undefined ||
          administrativeFace.guardianReview !== undefined || administrativeFace.centralPortalReview !== undefined ||
          administrativeFace.guardianPortalReview !== undefined || !Number.isSafeInteger(administrativeFace.sourceRevision) ||
          administrativeFace.sourceRevision<2 || !await providerValidatedNoticesClear(db,row)) return true;
    } else {
    if ((restart && !restart.manualMismatch) || redirect) return true;
    const providerDecision = administrativeFace.source === "AUCO";
    if (providerDecision) {
      if (administrativeFace.actorId !== undefined || administrativeFace.attributed !== undefined ||
          !administrativeFace.guardianReview) return true;
    } else if (administrativeFace.source !== undefined) return true;
    if (administrativeFace.centralPortalReview !== undefined &&
        (administrativeFace.centralPortalReview !== true || providerDecision || restart ||
          administrativeFace.attributed !== undefined || administrativeFace.guardianReview !== undefined ||
          administrativeFace.guardianPortalReview !== undefined ||
          administrativeFace.sourceRevision !== 3 || !Number.isSafeInteger(administrativeFace.actorId) ||
          (administrativeFace.actorId ?? 0) <= 0)) return true;
    if (administrativeFace.guardianPortalReview !== undefined &&
        (administrativeFace.guardianPortalReview !== true || providerDecision || restart ||
          administrativeFace.attributed !== true || !administrativeFace.guardianReview ||
          administrativeFace.sourceRevision !== 3 || !Number.isSafeInteger(administrativeFace.actorId) ||
          (administrativeFace.actorId ?? 0) <= 0)) return true;
    if (administrativeFace.guardianReview !== undefined) {
      if (restart || (!providerDecision && administrativeFace.attributed !== true) ||
          !await guardianFaceNoticesClear(db,row,administrativeFace.guardianReview)) return true;
    } else if (!await administrativeFaceNoticesClear(db,row)) return true;
    }
  }
  if (!reactivation) {
    const [item]=await db.$queryRawUnsafe<{alert:boolean}[]>(`
      SELECT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE "needsReview"
        AND "processHash" IN ($1::text,$2::text)) AS alert`,administrativeFace ? null : row.faceHash,row.docHash);
    return item?.alert!==false;
  }
  const [item]=await db.$queryRawUnsafe<{alert:boolean}[]>(`
    SELECT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE "needsReview"
      AND "processHash" IN ($1::text,$2::text)
      AND NOT ("processHash"=$2 AND kind='document' AND finished IS NULL
        AND EXISTS (SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS prior("eventKey" text,status text,"noticeAt" timestamptz)
          WHERE prior.status="AucoWebhookInbox".status AND prior."eventKey"="AucoWebhookInbox"."eventKey"
            AND prior."noticeAt"=date_trunc('milliseconds',"AucoWebhookInbox"."receivedAt"))))
    OR EXISTS (SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS prior("eventKey" text,status text,"noticeAt" timestamptz)
      WHERE NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."processHash"=$2 AND w."needsReview"
        AND w.kind='document' AND w.status=prior.status AND w.finished IS NULL AND w."eventKey"=prior."eventKey"
        AND date_trunc('milliseconds',w."receivedAt")=prior."noticeAt")) AS alert`,
    administrativeFace ? null : row.faceHash,row.docHash,
    JSON.stringify((reactivation??[]).map(item=>({...item,noticeAt:new Date(item.noticeAt)}))));
  return item?.alert!==false;
}

type DraftSnapshot=Parameters<typeof fingerprint>[0];
async function evidence(key:"draftId"|"creditoId",id:number,tx?:Db,lock=false): Promise<AucoEvidence|null> {
  const db=await database(tx);
  if (!await installed(db)) return null;
  const [row]=await db.$queryRawUnsafe<Row[]>(`SELECT * FROM public."AucoFactoryProcess"
    WHERE "${key}"=$1 ${lock?"FOR UPDATE":""}`,id);
  if(!row) return null;
  const {draftId,creditoId,processUuid,revision}=row;
  const empty:AucoEvidence={draftId,creditoId,processUuid,revision,signed:false,identityApproved:false,
    draftPayload:{},draftFolio:null,signedDocumentBase64:null,signedDocumentFileName:null,completedAt:null,
    identityApprovedAt:null,documentNumber:"",fullName:"",signedHash:null};
  if(row.state!=="SIGNED"||!row.completedAt) return empty;
  const receipt=openReceipt(row);
  if (lock && (receipt.signatureDelivery || receipt.historicalEmailSignature || receipt.signatureReactivation || receipt.administrativeFace || receipt.folioRedirect || receipt.faceRestart?.additionalCapture || receipt.faceRestart?.expiredRenewal ||
      receipt.faceRestart?.invitation || receipt.faceRestart?.manualMismatch || receipt.faceRestart?.mixedCapture || receipt.finalFace)) {
    await lockAucoNotices(db,[row.faceHash,row.docHash,receipt.folioRedirect?.sourceDocHash,
      receipt.folioRedirect?.sourceFaceHash,receipt.faceRestart?.previousFaceHash,
      receipt.faceRestart?.additionalCapture?.previousFaceHash]);
  }
  const {signed,identityAt,original,documentNumber,fullName,snapshot}=receipt;
  const terms=readFinancingTermsSeal(snapshot.financialTermsSeal);
  if(!receipt.face||!identityAt||!receipt.signature||!original||!signed||!terms||
    identityAt<receipt.startedAt||identityAt>signed.at||row.completedAt.getTime()!==signed.at||
    terms.snapshot.folio!==original.folio||terms.snapshot.documento!==documentNumber||
    snapshot.clienteDocumento!==documentNumber||snapshot.clienteNombre!==fullName||
    digest(Buffer.from(signed.bytes,"base64"))!==signed.sha||
    digest(Buffer.from(original.bytes,"base64"))!==original.sha||
    (receipt.faceRestart?.manualMismatch && (receipt.manualFace || receipt.portalFace || receipt.surnameReview)) ||
    (receipt.faceRestart?.mixedCapture && !matchesFinalFace(row,receipt,receipt.finalFace??null)) ||
    (receipt.administrativeFace && !matchesAdministrativeFace(row,receipt,receipt.administrativeFace.digest)) ||
    (receipt.destination?.approvedReconciliation && (receipt.destination.approvedReconciliation.manualValidation
      ? !receipt.administrativeFace : !matchesFinalFace(row,receipt,receipt.finalFace??null))) ||
    (receipt.portalFace && !await hasPortalFaceNotice(db,row,receipt.portalFace)) ||
    (receipt.finalFace && await finalFaceNoticeAt(db,row)!==receipt.finalFace.noticeAt) ||
    (receipt.reactivationRequest && !receipt.signatureReactivation) ||
    (receipt.signatureReactivation && (!matchesSignatureReactivation(row,receipt) ||
      !await hasReactivationFinish(db,row,receipt.signatureReactivation))) ||
    (receipt.historicalEmailSignature && (!matchesHistoricalEmailSignature(row,receipt) ||
      await historicalEmailFinishNoticeAt(db,row,receipt)!==receipt.historicalEmailSignature.finishNoticeAt)) ||
    (!!receipt.signatureDelivery!==!!receipt.emailSignature) ||
    (receipt.signatureDelivery && (!matchesEmailSignature(row,receipt) || !receipt.emailSignature ||
      !emailSignatureNoticeMatches(receipt.emailSignature,await emailFinishNoticeAt(db,row)))) ||
    await hasAlerts(db,row,receipt.faceRestart,receipt.folioRedirect,receipt.administrativeFace,receipt.signatureReactivation?.notices)) return empty;
  if(creditoId===null) {
    // fingerprint() already excludes these fields. Avoid transferring the delivery
    // photos on each enrollment check, keeping legacy non-object payloads intact.
    const [draft]=await db.$queryRawUnsafe<DraftSnapshot[]>(`
      SELECT "id","usuarioId","vendedorId","sedeId","clienteDocumento","imei",
        CASE WHEN jsonb_typeof("payload")='object'
          THEN "payload" - $2::text[] ELSE "payload" END AS "payload"
      FROM public."CreditoBorrador" WHERE "id"=$1 AND "estado"='ABIERTO' AND "creditoId" IS NULL
        AND COALESCE("expiresAt","createdAt"+interval '15 days')>now()
        AND NOT EXISTS(SELECT 1 FROM "VeriffIdentityValidation" WHERE "draftId"=$1)
        AND NOT EXISTS(SELECT 1 FROM "FirmaSeguroProcess" WHERE "draftId"=$1)
        AND NOT EXISTS(SELECT 1 FROM "FirmaSeguroDraftDispatch" WHERE "draftId"=$1)
      ${lock?"FOR UPDATE":""}`,draftId,DELIVERY_EVIDENCE_DRAFT_FIELDS);
    if(!draft || fingerprint(draft)!==receipt.fingerprint) return empty;
  }
  const emailProof=receipt.emailSignature ?? receipt.historicalEmailSignature;
  const providerAt=emailProof?.signedAt ?? receipt.signatureTimeline?.signedAt ?? receipt.providerSignedAt;
  if (providerAt!==undefined && (!Number.isSafeInteger(providerAt) || providerAt<=identityAt || providerAt>signed.at+60_000)) {
    return empty;
  }
  // A webhook is a separate clock, not a substitute for the signer's action.
  const noticeAt=emailProof?.finishNoticeAt ?? (receipt.channel==="whatsapp" ? await emailFinishNoticeAt(db,row) : null);
  return {...empty,channel:receipt.channel,signed:true,identityApproved:true,identityApprovedAt:new Date(identityAt),
    identityStatus:receipt.manualFace || receipt.administrativeFace ? "VALIDATED" : "APPROVED",
    invitationChannel:receipt.signatureDelivery?"email":receipt.channel,
    signatureChannel:emailProof?"email":receipt.channel,otpMethod:receipt.certificateOtp,
    providerSignedAt:providerAt===undefined?null:new Date(providerAt),
    finishNoticeAt:typeof noticeAt==="number"?new Date(noticeAt):null,
    draftPayload:snapshot,draftFolio:original.folio,completedAt:row.completedAt,documentNumber,fullName,
    signedDocumentBase64:signed.bytes,signedHash:signed.sha,signedDocumentFileName:original.name};
}
export function getAucoEvidenceForDraft(draftId:number,db?:Db) {return evidence("draftId",draftId,db)}
export function getAucoEvidenceForCredit(creditId:number,db?:Db) {return evidence("creditoId",creditId,db)}

export async function linkAucoEvidence(db:Db,draftId:number,creditId:number,processUuid:string,revision:number) {
  const verified=await evidence("draftId",draftId,db,true);
  if(!verified?.signed || verified.creditoId!==null || verified.revision!==revision ||
    verified.processUuid!==processUuid) return false;
  const linked=await db.$queryRawUnsafe<{creditoId:number}[]>(`
    UPDATE public."AucoFactoryProcess" SET "creditoId"=$2, "updatedAt"=now()
    WHERE "draftId"=$1 AND "processUuid"=$3::uuid AND "revision"=$4
      AND "state"='SIGNED' AND "creditoId" IS NULL RETURNING "creditoId"`,draftId,creditId,processUuid,revision);
  return linked[0]?.creditoId===creditId;
}
