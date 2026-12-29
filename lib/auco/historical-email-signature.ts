import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import prisma from "@/lib/prisma";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { type AucoCreditClient, createAucoCreditClient } from "./client";
import { productionAucoEnabled, productionKeys } from "./config";
import { recoverSignedDocument } from "./document-recovery";
import { prepare } from "./draft";
import { finalFaceNoticeAt, hasAlerts, historicalEmailFinishNoticeAt } from "./evidence";
import { digest, finalFaceNameParts, fingerprint, historicalEmailProofDigest, matchesFinalFace, openReceipt, type Row } from "./record";
import { confirmOrganization } from "./server";
import { verifyAucoPdf } from "./verify";

const proofWindow=5*60_000;
const unavailable=()=>({available:false as const,reason:"No hay una firma por correo que cumpla los controles de esta solicitud."});
const conflict=()=>new CreditApprovalError("AUCO_EMAIL_SIGNATURE_CONFLICT",
  "La firma, la identidad o el expediente cambió. Consulta nuevamente la solicitud.",409);
const validId=(value:number)=>Number.isSafeInteger(value)&&value>0&&value<=2147483647;
const validEmail=(email:unknown):email is string=>typeof email==="string" && email.length<=254 &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
type Candidate=Row & Parameters<typeof fingerprint>[0] & {draftVersion:string;processVersion:string};

const query=`
  SELECT p.*,d.id,d."usuarioId",d."vendedorId",d."sedeId",d."clienteDocumento",d.imei,d.payload,
    d.xmin::text AS "draftVersion",p.xmin::text AS "processVersion"
  FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
  WHERE p."draftId"=$1 AND p.state='REVIEW' AND p."creditoId" IS NULL AND p."completedAt" IS NULL
    AND p."faceHash" IS NOT NULL AND p."docHash" IS NOT NULL AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
    AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
      AND a.revision=p.revision-1 AND a.state='SIGN_PENDING')
    AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
      AND a.revision=p.revision AND a.state='REVIEW')
    AND d.estado='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL
    AND d."closedAt" IS NULL AND d."closedReason" IS NULL
    AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
    AND NOT EXISTS (SELECT 1 FROM public."VeriffIdentityValidation" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroProcess" x WHERE x."draftId"=d.id)
    AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroDraftDispatch" x WHERE x."draftId"=d.id)`;

async function inspect(id:number, preview?: AucoCreditClient) {
  if (!productionAucoEnabled()) return null;
  const keys=productionKeys();
  if (!keys.whatsapp) return null;
  const [row]=await prisma.$queryRawUnsafe<Candidate[]>(query,id);
  if (!row?.sealed || !row.faceHash || !row.docHash) return null;
  const receipt=openReceipt(row);
  const {original,signature,finalFace,identityAt,contactAuthorizedAt}=receipt;
  const deadline=receipt.startedAt+86_400_000;
  const phone=receipt.destination?.phone??receipt.phone;
  const person={reference:receipt.destination?.reference??row.processUuid,name:receipt.fullName,
    documentNumber:receipt.documentNumber,phone,channel:"whatsapp" as const};
  if (!original || !signature || !finalFace || !identityAt || !contactAuthorizedAt ||
      receipt.channel!=="whatsapp" || !receipt.face || !validEmail(receipt.email) || !/^\+573\d{9}$/.test(phone) ||
      receipt.signed || receipt.signatureDelivery || receipt.historicalEmailSignature || receipt.priorRejection || receipt.signatureTimeline ||
      receipt.signatureReactivation || receipt.folioRedirect || receipt.identityRejection || receipt.ticket || receipt.mobile ||
      !/^[\w-]{2}$/.test(signature.signerId) || digest("veriface:"+receipt.face)!==row.faceHash ||
      digest("document:"+signature.code)!==row.docHash || digest(Buffer.from(original.bytes,"base64"))!==original.sha ||
      !Number.isSafeInteger(receipt.startedAt) || Date.now()>=deadline || fingerprint(row)!==receipt.fingerprint ||
      !matchesFinalFace(row,receipt,finalFace) || await hasAlerts(prisma,row,receipt.faceRestart)) return null;
  const faceNoticeAt=await finalFaceNoticeAt(prisma,row);
  const finishNoticeAt=await historicalEmailFinishNoticeAt(prisma,row,receipt);
  if (faceNoticeAt!==finalFace.noticeAt || finishNoticeAt===null || finishNoticeAt<identityAt || finishNoticeAt>deadline) return null;
  const draft=await prepare(id,receipt);
  const terms=readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
  if (!terms || terms.checksum!==readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum ||
      terms.snapshot.documento!==receipt.documentNumber || terms.snapshot.folio!==original.folio ||
      draft.snapshot.aucoFolio!==original.folio || receipt.snapshot.aucoFolio!==original.folio ||
      draft.fingerprint!==receipt.fingerprint || draft.signer.identification!==receipt.documentNumber ||
      draft.signer.name!==receipt.fullName || draft.signer.email!==receipt.email || draft.signer.phone!==receipt.phone) return null;
  const api = preview ?? createAucoCreditClient(keys);
  try {
    const parts=receipt.faceRestart?.mixedCapture?undefined:finalFaceNameParts(receipt.snapshot,receipt.fullName);
    const face=await api.inspectFinalFaceApproval({...person,code:receipt.face},contactAuthorizedAt,faceNoticeAt,parts,
      !!receipt.destination?.approvedReconciliation || !!receipt.faceRestart?.mixedCapture, !!receipt.destination?.approvedReconciliation);
    if (!matchesFinalFace(row,receipt,face)) return null;
    const proof=await api.inspectHistoricalEmailSignature({...person,...signature,email:receipt.email,
      originalSha256:original.sha},identityAt);
    if (!proof || proof.signedAt>finishNoticeAt+60_000 || historicalEmailProofDigest(row,receipt,proof)!==proof.digest) return null;
    const {digest,notifiedAt,whatsappReadAt,remindedAt,updatedAt,signerUpdatedAt,readAt,signedAt}=proof;
    const timeline={digest,notifiedAt,whatsappReadAt,remindedAt,updatedAt,signerUpdatedAt,readAt,signedAt};
    return {row,receipt,draft,keys,api,deadline,timeline,finishNoticeAt,checksum:terms.checksum};
  } catch(error) {
    if (error instanceof Error && /^AUCO_(?:MISMATCH|SCHEMA|INPUT|URL|SIGNER_CONFIG)$/.test(error.message)) return null;
    throw error;
  }
}

type Eligible=NonNullable<Awaited<ReturnType<typeof inspect>>>;
function offerProof({row,receipt,timeline,finishNoticeAt,checksum}:Eligible,actorId:number,expiresAt:number) {
  const key=process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  return `${expiresAt}.${createHmac("sha256",Buffer.from(key,"base64url"))
    .update(JSON.stringify(["finser.auco.historical-email-review.v1",actorId,expiresAt,row.draftId,row.processUuid,
      row.revision,row.draftVersion,row.processVersion,row.faceHash,row.docHash,receipt.fingerprint,
      receipt.signature?.code,receipt.signature?.signerId,receipt.original?.sha,receipt.email,receipt.finalFace?.digest,
      finishNoticeAt,checksum,timeline.digest])).digest("hex")}`;
}

export async function inspectAucoHistoricalEmail(id:number,actorId:number, preview?: AucoCreditClient) {
  if (!validId(id) || !validId(actorId)) throw conflict();
  const candidate=await inspect(id, preview);
  if (!candidate) return unavailable();
  const expiresAt=Math.min(candidate.deadline,Date.now()+proofWindow);
  if (expiresAt<=Date.now()) return unavailable();
  const [local,domain]=candidate.receipt.email.split("@");
  const emailMasked=(/^[a-zA-Z0-9]/.test(local)?local[0]:"*")+"***@"+domain;
  return {available:true as const,proof:offerProof(candidate,actorId,expiresAt),emailMasked};
}

export async function confirmAucoHistoricalEmail(id:number,actorId:number,proof:string,email:string,reason:string) {
  if (!validId(id) || !validId(actorId) || !/^\d{13}\.[a-f0-9]{64}$/.test(proof) ||
      !validEmail(email) || typeof reason!=="string") throw conflict();
  const normalized=reason.trim();
  if (normalized.length<8 || normalized.length>500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(normalized)) throw conflict();
  const expiresAt=Number(proof.slice(0,13));
  if (expiresAt<=Date.now() || expiresAt>Date.now()+proofWindow) throw conflict();
  const lock=await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw conflict();
  try {
    const candidate=await inspect(id);
    if (!candidate || expiresAt>candidate.deadline || candidate.receipt.email!==email ||
        !timingSafeEqual(Buffer.from(proof),Buffer.from(offerProof(candidate,actorId,expiresAt)))) throw conflict();
    await confirmOrganization(candidate.keys);
    if (Date.now()>=expiresAt) throw conflict();
    const {row,receipt,draft,api,timeline,finishNoticeAt}=candidate;
    const authorization={...timeline,actorId,sourceRevision:row.revision,reviewedAt:Date.now(),reason:normalized,email,finishNoticeAt};
    const forbidden=async():Promise<never>=>{throw Error("AUCO_ORDER");};
    const verified=await recoverSignedDocument(row,receipt,draft,{
      api,whatsapp:true,recheckedBy:actorId,historicalEmailAuthorization:authorization,
      authorize:forbidden,save:forbidden,verify:verifyAucoPdf,
      finalFaceNoticeAt:target=>finalFaceNoticeAt(prisma,target),
      alerted:target=>hasAlerts(prisma,target,receipt.faceRestart),
      finishConfirmed:async target=>await historicalEmailFinishNoticeAt(prisma,target,receipt)===finishNoticeAt,
    });
    if (!verified) throw conflict();
    return verified;
  } finally { await lock.release(); }
}
