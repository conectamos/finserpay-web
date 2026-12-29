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
import { finalFaceNoticeAt, hasAlerts, lockAucoNotices, providerValidatedNoticeKeys } from "./evidence";
import { digest, finalFaceNameParts, fingerprint, isInitialWhatsappContact, matchesAdministrativeFace, matchesFinalFace, openReceipt, sealReceipt, type Receipt, type Row } from "./record";
import { confirmOrganization, recheckAucoReview } from "./server";

const proofWindow = 5 * 60_000;
const unavailable = () => ({ available:false as const, reason:"Esta solicitud no tiene una aprobación facial con otro WhatsApp que se pueda confirmar." });
const conflict = () => new CreditApprovalError("AUCO_APPROVED_CONTACT_CONFLICT",
  "La solicitud, el WhatsApp o la aprobación de AUCO cambió. Consulta nuevamente el expediente.",409);
const validId = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
type Candidate = Row & Parameters<typeof fingerprint>[0] & { draftVersion: string; processVersion: string };

// Only the first invitation and its authenticated final approval can use
// this action. It never replaces a dispatched folio or a retired face.
const query = `
  SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei,d.payload,
    d.xmin::text AS "draftVersion",p.xmin::text AS "processVersion"
  FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
  WHERE p."draftId"=$1 AND p.state='REVIEW' AND p.revision=3 AND p."creditoId" IS NULL AND p."completedAt" IS NULL
    AND p."faceHash" IS NOT NULL AND p."docHash" IS NULL AND p."mobileHash" IS NULL AND p."ticketHash" IS NULL
    AND (SELECT CASE WHEN min(a.revision)=1 AND max(a.revision)=3 AND count(*)=3
      THEN array_agg(a.state::text ORDER BY a.revision) END FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId")
      =ARRAY['FACE_RESERVED','FACE_PENDING','REVIEW']::text[]
    AND d.estado='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL
    AND d."closedAt" IS NULL AND d."closedReason" IS NULL
    AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
    AND NOT EXISTS (SELECT 1 FROM public."VeriffIdentityValidation" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroProcess" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroDraftDispatch" x WHERE x."draftId"=d.id)`;

// Require the exact pair of authenticated events. Guardian alerts and terminal
// invalidations have distinct keys and cannot be cleared by this contact action.
async function manualNotices(db:Parameters<typeof finalFaceNoticeAt>[0],row:Row,contactAt:number) {
  const keys=providerValidatedNoticeKeys(row);
  if (keys.length!==5) return null;
  const [pair]=await db.$queryRawUnsafe<{blockedAt:Date;validatedAt:Date}[]>(`
    SELECT min("receivedAt") FILTER (WHERE status='BLOCKED') AS "blockedAt",
      min("receivedAt") FILTER (WHERE status='VALIDATED') AS "validatedAt"
    FROM public."AucoWebhookInbox" WHERE "processHash"=$1
    HAVING count(*)=2 AND count(*) FILTER (WHERE kind='veriface' AND finished IS TRUE AND "needsReview" AND
      ((status='BLOCKED' AND "eventKey"=$2) OR (status='VALIDATED' AND "eventKey"=$3)))=2`,
    row.faceHash,keys[1],keys[3]);
  const blockedAt=pair?.blockedAt?.getTime(), validatedAt=pair?.validatedAt?.getTime();
  return blockedAt>=contactAt && validatedAt>blockedAt ? {blockedAt,validatedAt} : null;
}

async function inspect(id: number, preview?: AucoCreditClient) {
  if (!productionAucoEnabled()) return null;
  const keys = productionKeys();
  if (!keys.whatsapp) return null;
  const [row] = await prisma.$queryRawUnsafe<Candidate[]>(query,id);
  if (!row?.sealed || !row.faceHash) return null;
  const receipt = openReceipt(row);
  const contactAt = receipt.contactAuthorizedAt;
  const previousPhone = receipt.destination?.phone ?? receipt.phone;
  const deadline = receipt.startedAt + 86_400_000;
  const now = Date.now();
  if (!receipt.face || digest("veriface:"+receipt.face)!==row.faceHash || receipt.channel!=="whatsapp" ||
      !isInitialWhatsappContact(row,receipt) || receipt.destination?.approvedReconciliation || receipt.faceRestart || receipt.folioRedirect ||
      receipt.identityAt || receipt.identityRejection || receipt.finalFace || receipt.manualFace || receipt.administrativeFace ||
      receipt.portalFace || receipt.surnameReview || receipt.partialFace || receipt.original || receipt.signature || receipt.signed ||
      receipt.priorRejection || receipt.signatureTimeline || receipt.signatureReminder || receipt.verifyingSince || receipt.ticket || receipt.mobile ||
      !Number.isSafeInteger(receipt.actorId) || receipt.actorId<=0 || !Number.isSafeInteger(receipt.startedAt) ||
      !contactAt || !Number.isSafeInteger(contactAt) || contactAt<receipt.startedAt || contactAt>now || now>=deadline ||
      !/^\+573\d{9}$/.test(previousPhone) || receipt.documentNumber!==row.clienteDocumento ||
      receipt.snapshot.clienteDocumento!==receipt.documentNumber || receipt.snapshot.clienteNombre!==receipt.fullName ||
      fingerprint(row)!==receipt.fingerprint) return null;

  const automatic=await finalFaceNoticeAt(prisma,row);
  const manual=automatic===null && !receipt.signatureDelivery && !receipt.directFace
    ? await manualNotices(prisma,row,contactAt) : null;
  const noticeAt = manual?.validatedAt ?? automatic;
  if (noticeAt===null || noticeAt<contactAt || noticeAt>=deadline || noticeAt>now) return null;
  if (await hasAlerts(prisma,manual?{...row,faceHash:null}:row)) return null;
  const draft = await prepare(id,receipt);
  const seal = readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
  if (!seal || seal.checksum!==readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum ||
      seal.snapshot.documento!==receipt.documentNumber || seal.snapshot.folio!==receipt.snapshot.aucoFolio ||
      draft.snapshot.aucoFolio!==receipt.snapshot.aucoFolio || draft.fingerprint!==receipt.fingerprint ||
      draft.signer.identification!==receipt.documentNumber || draft.signer.name!==receipt.fullName ||
      draft.signer.email!==receipt.email || draft.signer.phone!==receipt.phone) return null;

  const api = preview ?? createAucoCreditClient(keys);
  let approved;
  try {
    const input={code:receipt.face,reference:row.processUuid,name:receipt.fullName,
      documentNumber:receipt.documentNumber,channel:"whatsapp" as const,phone:previousPhone};
    const parts=finalFaceNameParts(receipt.snapshot,receipt.fullName);
    if (manual) {
      const proof=await api.inspectValidatedContactMismatch(input,contactAt,noticeAt,parts);
      if (!proof) return null;
      approved={...proof,approvedAt:noticeAt};
    } else approved=await api.inspectApprovedContactMismatch(input,contactAt,noticeAt,parts);
  } catch (error) {
    if (error instanceof Error && /^AUCO_(?:MISMATCH|SCHEMA|INPUT)$/.test(error.message)) return null;
    throw error;
  }
  if (!approved || !/^\+573\d{9}$/.test(approved.phone) || approved.phone===previousPhone ||
      !/^[a-f0-9]{64}$/.test(approved.digest) || !Number.isSafeInteger(approved.approvedAt) ||
      approved.approvedAt<contactAt || approved.approvedAt>=deadline || approved.approvedAt>Math.min(now+60_000,noticeAt+60_000)) return null;
  return { row,receipt,keys,deadline,noticeAt,previousPhone,approved,manual,checksum:seal.checksum };
}

type Eligible = NonNullable<Awaited<ReturnType<typeof inspect>>>;
function offerProof({ row,receipt,noticeAt,previousPhone,approved,checksum,manual }: Eligible, actorId:number, expiresAt:number) {
  const key=process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  return `${expiresAt}.${createHmac("sha256",Buffer.from(key,"base64url"))
    .update(JSON.stringify(["finser.auco.contact-approved.v1",actorId,expiresAt,row.draftId,row.processUuid,row.revision,
      row.draftVersion,row.processVersion,row.faceHash,receipt.fingerprint,noticeAt,checksum,previousPhone,
      approved.phone,approved.digest,approved.approvedAt,...(manual?["VALIDATED",manual.blockedAt]:[])])).digest("hex")}`;
}

export async function inspectAucoApprovedContact(id:number,actorId:number, preview?: AucoCreditClient) {
  if (!validId(id) || !validId(actorId)) throw conflict();
  const candidate = await inspect(id, preview);
  if (!candidate) return unavailable();
  const expiresAt = Math.min(candidate.deadline,Date.now()+proofWindow);
  if (expiresAt<=Date.now()) return unavailable();
  return { available:true as const,proof:offerProof(candidate,actorId,expiresAt),
    ...(candidate.manual?{manualValidation:true as const}:{}),
    suffix:candidate.approved.phone.slice(-4),registeredSuffix:candidate.previousPhone.slice(-4),
    ...(candidate.receipt.signatureDelivery?.channel === "email" ? { signatureChannel: "email" as const } : {}) };
}

export async function confirmAucoApprovedContact(id:number,actorId:number,proof:string,phone:string,reason:string) {
  if (!validId(id) || !validId(actorId) || !/^\d{13}\.[a-f0-9]{64}$/.test(proof) || !/^3\d{9}$/.test(phone) || typeof reason!=="string") throw conflict();
  const normalizedReason=reason.trim();
  if (normalizedReason.length<8 || normalizedReason.length>500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(normalizedReason)) throw conflict();
  const expiresAt=Number(proof.slice(0,13));
  if (expiresAt<=Date.now() || expiresAt>Date.now()+proofWindow) throw conflict();
  const lock=await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw conflict();
  try {
    const candidate=await inspect(id);
    if (!candidate || expiresAt>candidate.deadline ||
        !timingSafeEqual(Buffer.from(proof),Buffer.from(offerProof(candidate,actorId,expiresAt))) ||
        !timingSafeEqual(Buffer.from("+57"+phone),Buffer.from(candidate.approved.phone))) throw conflict();
    await confirmOrganization(candidate.keys);
    const { row,receipt,approved,noticeAt,previousPhone,manual } = candidate;
    if (!row.sealed || !row.faceHash) throw conflict();
    const target:Row={ ...row,state:"FACE_APPROVED",revision:row.revision+1 };
    await prisma.$transaction(async tx=>{
      await lockAucoNotices(tx,[row.faceHash]);
      const [live]=await tx.$queryRawUnsafe<Candidate[]>(query+" FOR UPDATE OF p,d",id);
      const at=Date.now();
      if (!live || !isDeepStrictEqual(live,row) || at>=expiresAt) throw conflict();
      if (manual) {
        if (!isDeepStrictEqual(await manualNotices(tx,row,receipt.contactAuthorizedAt!),manual)) throw conflict();
        const keys=providerValidatedNoticeKeys(row);
        const resolved=await tx.$queryRawUnsafe<{eventKey:string}[]>(`
          UPDATE public."AucoWebhookInbox" SET "needsReview"=false WHERE "processHash"=$1 AND "needsReview"
            AND "eventKey" IN ($2,$3) RETURNING "eventKey"`,row.faceHash,keys[1],keys[3]);
        if (resolved.length!==2) throw conflict();
      } else if (await finalFaceNoticeAt(tx,row)!==noticeAt || await hasAlerts(tx,row)) throw conflict();
      const next:Receipt={ ...receipt,identityAt:approved.approvedAt,
        ...(manual?{administrativeFace:{source:"AUCO_VALIDATED" as const,sourceRevision:row.revision,
          reviewedAt:noticeAt,reason:normalizedReason,digest:approved.digest}}
          :{finalFace:{digest:approved.digest,approvedAt:approved.approvedAt,noticeAt}}),
        recheckedBy:actorId,destination:{ ...receipt.destination,phone:approved.phone,reference:row.processUuid,changes:[],
          approvedReconciliation:{actorId,at,reason:normalizedReason,sameCustomer:true,previousPhone,confirmedPhone:approved.phone,
            ...(manual?{manualValidation:true as const}:{}),
            sourceRevision:row.revision,faceHash:row.faceHash!,noticeAt,evidenceDigest:approved.digest,previousSealed:row.sealed!} } };
      if (manual ? !matchesAdministrativeFace(target,next,approved.digest) ||
          await hasAlerts(tx,target,undefined,undefined,next.administrativeFace)
        : !matchesFinalFace(target,next,approved)) throw conflict();
      const [saved]=await tx.$queryRawUnsafe<{revision:number}[]>(`
        WITH approved AS (
          UPDATE public."AucoFactoryProcess" SET state='FACE_APPROVED',revision=revision+1,sealed=$3,"updatedAt"=clock_timestamp()
          WHERE "draftId"=$1 AND revision=$2 AND state='REVIEW' AND "faceHash"=$4 AND "docHash" IS NULL AND "creditoId" IS NULL
          RETURNING "draftId",revision,state
        ), audited AS (
          INSERT INTO public."AucoFactoryAudit" ("draftId",revision,state)
          SELECT "draftId",revision,state FROM approved
        ) SELECT revision FROM approved`,id,row.revision,sealReceipt(target,next),row.faceHash);
      if (saved?.revision!==target.revision) throw conflict();
    });
  } finally { await lock.release(); }
  return recheckAucoReview(id,actorId);
}
