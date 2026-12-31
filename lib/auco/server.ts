import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import prisma from "@/lib/prisma";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { createAucoCreditClient } from "./client";
import { productionAucoEnabled, productionKeys, webhook, origin } from "./config";
import { authorizeAdvisor, prepare } from "./draft";
import { aucoFaceLimitReached, aucoFaceLimitMessage, aucoPhase, emailFinishNoticeAt, finalFaceNoticeAt, getAucoEvidenceForDraft, hasAlerts, hasPortalFaceNotice, lockAucoNotices, reactivationRejectNotices, writeReceipt } from "./evidence";
import { transition, summary, type Action } from "./flow";
import { digest, emailSignatureNoticeMatches, emailSignatureOfferProof, matchesAdministrativeFace, matchesEmailSignature, matchesReactivationRequest, openReceipt, matchesGrant, validSignatureEmail, type Row, type PdfReview, type Receipt } from "./record";
import { verifyAucoPdf } from "./verify";

const sessionName="__Host-finser-auco";
const withdrawalMessage = "La solicitud está pausada por desistimiento. Un analista o Administración Central debe revisarla.";
const headers={"Cache-Control":"private, no-store, max-age=0","Referrer-Policy":"no-referrer",
  "X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow, noarchive"};
function failure(status:number) {
  return Response.json({error:"No se pudo consultar la identidad y firma. Revisa la solicitud antes de continuar."},{status,headers});
}
function allowedOrigin(request:Request,mobile:boolean) {
  return request.headers.get("origin")===origin && (!mobile || productionAucoEnabled()) &&
    !["cross-site","same-site"].includes(request.headers.get("sec-fetch-site")??"");
}
async function readPost(request: Request, mobile: boolean) {
  const maxBody=mobile?256:1024;
  if (!allowedOrigin(request,mobile) || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "") ||
      !request.body || Number(request.headers.get("content-length"))>maxBody) throw Error("AUCO_FORBIDDEN");
  const reader=request.body.getReader();
  const chunks: Uint8Array[]=[];
  let count=0;
  try {
    for (;;) {
      const item=await reader.read();
      if (item.done) break;
      count+=item.value.byteLength;
      if(count>maxBody) throw Error("AUCO_INPUT");
      chunks.push(item.value);
    }
  } finally { await reader.cancel().catch(()=>{}); }
  const body=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!mobile && body?.action==="whatsapp" &&
      typeof body.destinationProof==="string" && /^[a-f0-9]{64}$/.test(body.destinationProof)) {
    if (Object.keys(body).length===2) return {action:"whatsapp" as const,token:body.destinationProof as string};
    if (Object.keys(body).length===4 && body.sameCustomer===true &&
        typeof body.alternatePhone==="string" && /^3\d{9}$/.test(body.alternatePhone)) {
      return {action:"whatsapp" as const,token:body.destinationProof as string,alternatePhone:"+57"+body.alternatePhone};
    }
    const keys=Object.keys(body).length;
    if ([6,8].includes(keys) && body.signatureChannel==="email" && body.sameEmailCustomer===true &&
        validSignatureEmail(body.signatureEmail) && typeof body.emailSignatureProof==="string" &&
        /^[a-f0-9]{64}$/.test(body.emailSignatureProof)) {
      const alternatePhone=keys===8 && body.sameCustomer===true && typeof body.alternatePhone==="string" &&
        /^3\d{9}$/.test(body.alternatePhone)?"+57"+body.alternatePhone:undefined;
      if (keys===6 || alternatePhone) return {action:"whatsapp" as const,token:body.destinationProof as string,
        alternatePhone,emailSelection:{email:body.signatureEmail,proof:body.emailSignatureProof as string}};
    }
    throw Error("AUCO_INPUT");
  }
  if (!body || Object.keys(body).length!==1) throw Error("AUCO_INPUT");
  if (mobile && typeof body.token==="string" && /^[A-Za-z0-9_-]{43}$/.test(body.token)) return {action:"redeem" as const,token:body.token as string};
  if (mobile && body.action==="continue") {
    const cookies=(request.headers.get("cookie")||"").split(";").map(v=>v.trim())
      .filter(v=>v.startsWith(sessionName+"="));
    const token=cookies.length===1 ? cookies[0].slice(sessionName.length+1) : undefined;
    return {action:"continue" as const,token};
  }
  if (!mobile && (body.action==="refresh"||body.action==="share")) return {action:body.action as Action};
  throw Error("AUCO_INPUT");
}


export async function confirmOrganization({puk,company}:ReturnType<typeof productionKeys>) {
  const response=await fetch("https://api.auco.ai/v1.5/ext/company",{
    method:"GET",headers:{Authorization:puk,Accept:"application/json"},
    signal:AbortSignal.timeout(8000),cache:"no-store",credentials:"omit",redirect:"error",
  });
  if(!response.ok) throw Error("AUCO_ORGANIZATION");
  const data=await response.json();
  const hooks=data?.webhooks;
  const value=hooks?.[0]?.header?.value;
  const secret=process.env.AUCO_PRODUCTION_WEBHOOK_SECRET;
  if(!secret || typeof value!=="string" ||
    !timingSafeEqual(Buffer.from(digest(value)),Buffer.from(digest("Bearer "+secret)))) throw Error("AUCO_ORGANIZATION");
  if(typeof data.id!=="string"||digest(data.id)!==company||data.name?.trim().toUpperCase()!=="FINSER PAY"||
    data.webhook||!Array.isArray(hooks)||hooks.length!==1||hooks[0]?.url!==webhook||
    hooks[0]?.id!=="default"||hooks[0]?.header?.key?.toLowerCase()!=="authorization") throw Error("AUCO_ORGANIZATION");
}

async function byDraft(id:number) {
  const [row]=await prisma.$queryRaw<(Row & {withdrawalPending:boolean})[]>`
    SELECT p.*, (d."withdrawalRequestedAt" IS NOT NULL) AS "withdrawalPending"
    FROM public."AucoFactoryProcess" p
    JOIN public."CreditoBorrador" d ON d.id=p."draftId" WHERE p."draftId"=${id}`;
  if(!row||row.creditoId!==null) throw Error("AUCO_ACCESS");
  return row;
}

async function resolveToken(token:string|undefined,action:Action) {
  if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token)) throw Error("AUCO_ACCESS");
  const hash=digest(token);
  const result=await prisma.$queryRaw<{draftId:number}[]>`
    SELECT "draftId" FROM public."AucoFactoryProcess" WHERE
      (CASE WHEN ${action}::text='redeem' THEN "ticketHash" ELSE "mobileHash" END)=${hash} AND "creditoId" IS NULL`;
  if(result.length!==1)throw Error("AUCO_ACCESS");
  return result[0].draftId;
}

function destinationProof(row:Row,phone:string) {
  const key=process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if(!key)throw Error("AUCO_CONFIGURATION");
  return createHmac("sha256",Buffer.from(key,"base64url"))
    .update(JSON.stringify(["contact-wa-v1",row.processUuid,row.draftId,row.revision,phone])).digest("hex");
}

async function delivery(row:Row,receipt?:ReturnType<typeof openReceipt>) {
  if(!productionAucoEnabled() || ["BLOCKED","REVIEW","SIGNED"].includes(row.state)) return {};
  if (["READY","SHARED"].includes(row.state) && await aucoFaceLimitReached(prisma,row.draftId)) {
    return {qrAvailable:false,whatsappAvailable:false};
  }
  const keys=productionKeys();
  const qrAvailable=Boolean(keys.sdk) && receipt?.channel!=="whatsapp";
  if(receipt||row.state!=="READY"||!keys.whatsapp) {
    return {qrAvailable,whatsappAvailable:false,phoneSuffix:receipt?.channel==="whatsapp"?(receipt.destination?.phone??receipt.phone).slice(-4):undefined};
  }
  const [draft]=await prisma.$queryRaw<{phone:string|null;email:string|null}[]>`
    SELECT "payload"->>'clienteTelefono' AS phone,"payload"->>'clienteCorreo' AS email FROM "CreditoBorrador"
    WHERE "id"=${row.draftId} AND "creditoId" IS NULL AND "estado"='ABIERTO'`;
  const phone=draft?.phone?.trim();
  if(!phone || !/^3\d{9}$/.test(phone))return {qrAvailable,whatsappAvailable:false};
  const email=draft?.email;
  const offer=validSignatureEmail(email) ? {emailSignatureAvailable:true as const,
    signatureEmailMasked:(/^[a-zA-Z0-9]/.test(email)?email[0]:"*")+"***@"+email.split("@")[1],
    emailSignatureProof:emailSignatureOfferProof(row,"+57"+phone,email)} : {};
  return {whatsappAvailable:true,qrAvailable,phoneSuffix:phone.slice(-4),destinationProof:destinationProof(row,"+57"+phone),...offer};
}

type Wake = { kind:"document"|"veriface"; hash:string; invalidationOnly?:boolean; manualEventKey?:string;
  recovery?:{ revision:number; eventKey:string | null };
  providerValidatedPoll?:{ revision:number; fromUtc:string } } |
  {kind:"recheck"; actor:number; reportContactMismatch?:()=>void};

async function finishConfirmed(row:Row,receipt?:Receipt) {
  if (!row.docHash || !row.faceHash) return false;
  if (receipt?.administrativeFace) {
    if (!matchesAdministrativeFace(row,receipt,receipt.administrativeFace.digest) ||
        await hasAlerts(prisma,row,receipt.faceRestart,receipt.folioRedirect,receipt.administrativeFace)) return false;
    const [confirmation]=await prisma.$queryRaw<{ok:boolean}[]>`
      SELECT EXISTS (SELECT 1 FROM public."AucoWebhookInbox"
        WHERE "processHash"=${row.docHash} AND kind='document' AND status='FINISH' AND NOT "needsReview") AS ok`;
    return confirmation?.ok===true;
  }
  const manualKey=receipt?.manualFace?.eventKey;
  const [evidence]=await prisma.$queryRaw<{ok:boolean}[]>`
    SELECT EXISTS (SELECT 1 FROM public."AucoWebhookInbox"
      WHERE "processHash"=${row.docHash} AND kind='document' AND status='FINISH' AND NOT "needsReview")
    AND EXISTS (SELECT 1 FROM public."AucoWebhookInbox"
      WHERE "processHash"=${row.faceHash} AND kind='veriface' AND finished AND NOT "needsReview"
        AND ((status='APPROVED' AND ${manualKey ?? null}::text IS NULL)
          OR (status='VALIDATED' AND "eventKey"=${manualKey ?? null}::text))) AS ok`;
  return evidence?.ok===true;
}

// A clean manual notice can reach the inbox after Central approved the
// matching VALIDATED result. Clear that notice only after the same live proof,
// never as a substitute for the sealed administrative decision.
async function resolveLateAdministrativeNotice(row:Row,receipt:Receipt,keys:ReturnType<typeof productionKeys>) {
  const decision=receipt.administrativeFace;
  if (decision?.source==="AUCO_VALIDATED") {
    const { resolveLateProviderValidatedNotice }=await import("./provider-validated-face");
    await resolveLateProviderValidatedNotice(row,receipt,createAucoCreditClient(keys));
    return;
  }
  if (decision?.guardianReview) return;
  if (!row.faceHash || !receipt.face || !receipt.contactAuthorizedAt || !decision ||
      !matchesAdministrativeFace(row,receipt,decision.digest)) return;
  const eventKey=digest("finser.auco.manual-face.v1:"+row.faceHash);
  const [pending]=await prisma.$queryRaw<{found:boolean}[]>`
    SELECT EXISTS (SELECT 1 FROM public."AucoWebhookInbox"
      WHERE "processHash"=${row.faceHash} AND "eventKey"=${eventKey} AND kind='veriface'
        AND status='VALIDATED' AND finished IS TRUE AND "needsReview") AS found`;
  if (!pending?.found || await hasAlerts(prisma,row,receipt.faceRestart,receipt.folioRedirect,decision)) return;
  const api=createAucoCreditClient(keys);
  const input={code:receipt.face,channel:"whatsapp" as const,
    reference:receipt.destination?.reference??row.processUuid,phone:receipt.destination?.phone??receipt.phone,
    documentNumber:receipt.documentNumber,name:receipt.fullName};
  const proof=decision.centralPortalReview===true
    ? await api.inspectCentralPortalValidatedMismatch(input,receipt.contactAuthorizedAt)
    : await api.inspectManualMismatchRestart(input,receipt.contactAuthorizedAt,decision.attributed===true);
  if (!matchesAdministrativeFace(row,receipt,proof)) return;
  await prisma.$transaction(async tx=>{
    await lockAucoNotices(tx,[row.faceHash,row.docHash,receipt.faceRestart?.previousFaceHash]);
    if (await hasAlerts(tx,row,receipt.faceRestart,receipt.folioRedirect,decision)) return;
    const [current]=await tx.$queryRaw<Row[]>`
      SELECT * FROM public."AucoFactoryProcess" WHERE "draftId"=${row.draftId} FOR UPDATE`;
    if (!current || current.creditoId!==null || current.revision!==row.revision || current.state!==row.state ||
        current.sealed!==row.sealed || current.faceHash!==row.faceHash || current.docHash!==row.docHash) return;
    await tx.$executeRaw`
      UPDATE public."AucoWebhookInbox" SET "needsReview"=FALSE WHERE "processHash"=${row.faceHash}
        AND "eventKey"=${eventKey} AND kind='veriface' AND status='VALIDATED' AND finished IS TRUE AND "needsReview"`;
  });
}

async function pendingRedirectReview(row:Row,receipt:Parameters<typeof summary>[1]) {
  if (!row.faceHash || row.docHash || !["REVIEW","BLOCKED"].includes(row.state) ||
      receipt?.channel!=="whatsapp" || receipt.folioRedirect?.status!=="CANCELLED" ||
      receipt.manualFace || receipt.identityRejection || Date.now()>=receipt.startedAt+86400000) return false;
  const [notice]=await prisma.$queryRaw<{pending:boolean}[]>`
    SELECT EXISTS (SELECT 1 FROM public."AucoWebhookInbox"
      WHERE "processHash"=${row.faceHash} AND "eventKey"=${digest("finser.auco.manual-face.v1:"+row.faceHash)}
        AND kind='veriface' AND status='VALIDATED' AND finished IS TRUE AND "needsReview") AS pending`;
  return notice?.pending===true;
}

function paused(row:Row,receipt?:ReturnType<typeof openReceipt>) {
  return {...summary(row,receipt),withdrawalPending:true as const,mobileActive:false,ticketActive:false,verifying:false,canResume:undefined};
}

async function mutate(id:number,action:Action,token?:string,system?:Wake,alternatePhone?:string,
  emailSelection?:{email:string;proof:string}): Promise<Awaited<ReturnType<typeof transition>>> {
  const mobile=action==="redeem"||action==="continue";
  const keys=productionKeys();
  let lock=await tryAcquireSolicitudOperationLock(id);
  // The advisor may be polling AUCO when the approval webhook arrives. A
  // manual notice can wait for that read, but provider writes never retry.
  if (system && system.kind !== "recheck" && !system.recovery && !system.providerValidatedPoll) {
    for (const delay of system.manualEventKey ? [150, 400, 900, 1800, 3000, 6000, 9000] : [150, 400, 900, 1800]) {
      if (lock) break;
      await new Promise(resolve=>setTimeout(resolve,delay));
      lock=await tryAcquireSolicitudOperationLock(id);
    }
  }
  if(!lock) throw Error("AUCO_CONFLICT");
  try {
    const row=await byDraft(id);
    if (system && system.kind!=="recheck" &&
        (system.kind==="veriface"?row.faceHash:row.docHash)!==system.hash) throw Error("AUCO_CONFLICT");
    if (row.withdrawalPending && system && system.kind!=="recheck") return paused(row);
    const receipt=row.sealed?openReceipt(row):undefined;
    const providerPoll=system?.kind==="veriface"?system.providerValidatedPoll:undefined;
    if (providerPoll) {
      if (action!=="refresh" || !keys.whatsapp || receipt?.channel!=="whatsapp" ||
          !receipt.face || !receipt.contactAuthorizedAt || receipt.identityRejection || receipt.folioRedirect ||
          receipt.signature || receipt.original || receipt.signed || row.docHash || row.completedAt ||
          row.revision!==providerPoll.revision || digest("veriface:"+receipt.face)!==row.faceHash ||
          receipt.startedAt<Date.parse(providerPoll.fromUtc) || Date.now()>=receipt.startedAt+86_400_000 ||
          !(["FACE_PENDING","REVIEW","BLOCKED"].includes(row.state) ||
            (row.state==="FACE_APPROVED" && receipt.administrativeFace?.source==="AUCO_VALIDATED")))
        throw Error("AUCO_CONFLICT");
      const [open]=await prisma.$queryRaw<{id:number}[]>`
        SELECT d.id FROM public."CreditoBorrador" d JOIN public."AucoFactoryProcess" p ON p."draftId"=d.id
        WHERE d.id=${id} AND d.estado='ABIERTO' AND d."creditoId" IS NULL AND d."currentStep"=4
          AND d."withdrawalRequestedAt" IS NULL AND d."closedAt" IS NULL AND d."closedReason" IS NULL
          AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()
          AND p."updatedAt" BETWEEN greatest(${providerPoll.fromUtc}::timestamptz,now()-interval '24 hours') AND now()
          AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId" AND a.state='SIGN_RESERVED')`;
      if (!open) throw Error("AUCO_CONFLICT");
    }
    if (system && system.kind !== "recheck" && system.recovery) {
      // Re-check the active correlation *after* acquiring the normal operation
      // lock. No queued read may replay a reservation or authorize a manual OK.
      if (action !== "refresh" || !keys.whatsapp || receipt?.channel !== "whatsapp" ||
          !receipt.contactAuthorizedAt || !receipt.face || receipt.signed || receipt.identityRejection ||
          receipt.folioRedirect?.status === "RESERVED" || row.completedAt || row.revision !== system.recovery.revision ||
          digest("veriface:" + receipt.face) !== row.faceHash ||
          Date.now() >= receipt.startedAt + 86_400_000) throw Error("AUCO_CONFLICT");
      if (system.kind === "veriface") {
        if (row.docHash || receipt.signature || receipt.original || !["FACE_PENDING","FACE_APPROVED","REVIEW"].includes(row.state) ||
            system.recovery.eventKey !== digest(JSON.stringify(["auco-v1","veriface",row.faceHash,"APPROVED",true,"",false])) ||
            await finalFaceNoticeAt(prisma, row) === null) throw Error("AUCO_CONFLICT");
      } else if (!receipt.signature || !receipt.original || !receipt.identityAt ||
          digest("document:" + receipt.signature.code) !== row.docHash ||
          !(row.state === "SIGN_PENDING" || (["REVIEW","BLOCKED"].includes(row.state) && system.recovery.eventKey))) throw Error("AUCO_CONFLICT");
      // An earlier refusal/expiry is not itself permission to replay a send.
      // Only an authenticated FINISH for a named, sealed reactivation can
      // trigger verification of the same PDF in the presence of those notices.
      const prior = receipt.reactivationRequest ? await reactivationRejectNotices(prisma,row,receipt) : null;
      if (row.state === "BLOCKED" && !receipt.reactivationRequest) throw Error("AUCO_CONFLICT");
      if (receipt.reactivationRequest && (system.kind !== "document" || !["REVIEW","BLOCKED"].includes(row.state) ||
          system.recovery.eventKey !== digest(JSON.stringify(["auco-v1","document",row.docHash,"FINISH",null,"",false])) ||
          !prior || !matchesReactivationRequest(row.revision,receipt,prior))) throw Error("AUCO_CONFLICT");
      const [open] = await prisma.$queryRaw<{ id: number }[]>`
        SELECT d.id FROM public."CreditoBorrador" d
        WHERE d.id=${id} AND d."estado"='ABIERTO' AND d."creditoId" IS NULL AND d."withdrawalRequestedAt" IS NULL
          AND d."currentStep"=4 AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()
          AND (${system.kind}::text<>'veriface' OR NOT EXISTS (
            SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=d.id AND a.state='SIGN_RESERVED'))
          AND (${system.recovery.eventKey}::text IS NULL OR EXISTS (
            SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."eventKey"=${system.recovery.eventKey}
              AND w."processHash"=${system.hash} AND w.kind=${system.kind} AND NOT w."needsReview"
              AND w."receivedAt" BETWEEN now()-interval '24 hours' AND now()
              AND w."receivedAt">=to_timestamp(${receipt.reactivationRequest?.at ?? receipt.contactAuthorizedAt}::double precision/1000)
              AND ((w.kind='document' AND w.status='FINISH' AND w.finished IS NULL)
                OR (w.kind='veriface' AND w.status='APPROVED' AND w.finished IS TRUE))))`;
      if (!open || await hasAlerts(prisma, row, receipt.faceRestart, receipt.folioRedirect, receipt.administrativeFace, prior ?? undefined)) {
        throw Error("AUCO_CONFLICT");
      }
    }
    const recheckedBy=system?.kind==="recheck"?system.actor:undefined;
    if (row.withdrawalPending && recheckedBy) return paused(row,receipt);
    if (system?.kind==="recheck" && (action!=="refresh" || !keys.whatsapp || receipt?.channel!=="whatsapp" ||
        (!["FACE_PENDING","FACE_APPROVED","SIGN_PENDING","REVIEW","BLOCKED"].includes(row.state) &&
          !(row.state==="SIGNED" && receipt.administrativeFace)) ||
        !Number.isSafeInteger(system.actor) || system.actor<=0)) throw Error("AUCO_CONFLICT");
    if(mobile&&!matchesGrant(token,action==="redeem"?receipt?.ticket:receipt?.mobile)) throw Error("AUCO_ACCESS");
    const actorId=mobile||system?receipt?.actorId:await authorizeAdvisor(id);
    if(!actorId)throw Error("AUCO_FORBIDDEN");
    if(row.withdrawalPending)throw Error("AUCO_WITHDRAWAL_PENDING");
    if (receipt?.folioRedirect?.status==="RESERVED") {
      if (action==="refresh" && (recheckedBy || system?.kind==="document")) {
        const { reconcileReservedFolio }=await import("./folio-redirect");
        const restored=await reconcileReservedFolio(row,receipt,createAucoCreditClient(keys));
        if (restored) return summary(restored.row,restored.receipt);
      }
      return summary(row,receipt);
    }
    if (action==="refresh" && keys.whatsapp && receipt?.channel==="whatsapp" && row.faceHash && !row.docHash &&
        ["FACE_PENDING","REVIEW","BLOCKED"].includes(row.state) && await hasAlerts(prisma,row)) {
      const { rejectInvalidatedIdentity }=await import("./identity-rejection");
      const rejected=await rejectInvalidatedIdentity(row,receipt,createAucoCreditClient(keys));
      if (rejected) return summary(rejected,openReceipt(rejected));
    }
    if (system?.kind==="veriface" && system.invalidationOnly) return summary(row,receipt);
    if (action==="refresh" && keys.whatsapp && receipt?.administrativeFace) {
      await resolveLateAdministrativeNotice(row,receipt,keys);
    }
    if(row.state==="SIGNED") {
      if (alternatePhone || emailSelection) throw Error("AUCO_CONFLICT");
      const signed=await getAucoEvidenceForDraft(id);
      if(!signed?.signed)throw Error("AUCO_EVIDENCE");
      return summary(row,receipt) as Awaited<ReturnType<typeof transition>>;
    }
    if (action === "refresh" && row.state === "READY" && !receipt) return summary(row);
    if (action==="whatsapp" && (!keys.whatsapp || receipt || row.state!=="READY" || !token)) throw Error("AUCO_CONFLICT");
    const draft=await prepare(id,receipt);
    const redirect=receipt?.folioRedirect;
    const api=createAucoCreditClient(keys);
    const redirected=receipt && redirect?.status==="CANCELLED" ? await import("./folio-redirect") : undefined;
    if (receipt && redirected) draft.render=()=>redirected.renderRedirectedFolio(row,receipt,draft);
    if(action==="whatsapp" && (!token ||
        !timingSafeEqual(Buffer.from(token),Buffer.from(destinationProof(row,draft.signer.phone)))))throw Error("AUCO_CONFLICT");
    if (alternatePhone && (action!=="whatsapp" || !token)) throw Error("AUCO_INPUT");
    if (emailSelection && (action!=="whatsapp" || !token || receipt || emailSelection.email!==draft.signer.email ||
        !timingSafeEqual(Buffer.from(emailSelection.proof),
          Buffer.from(emailSignatureOfferProof(row,draft.signer.phone,draft.signer.email))))) throw Error("AUCO_CONFLICT");
    const alternate=alternatePhone && alternatePhone!==draft.signer.phone ? alternatePhone : undefined;
    const ports={
      api,sdk:keys.sdk,whatsapp:keys.whatsapp,authorize:async()=>{
        await confirmOrganization(keys);
        if (receipt && redirected && !await redirected.verifyPriorFolioCancellation(row,receipt,api)) throw Error("AUCO_CONFLICT");
      },
      save:async(target,state,data)=>{
        const restart=data.faceRestart;
        const transfer=data.folioRedirect;
        const guardTransfer=transfer?.status==="CANCELLED" && (state==="SIGN_RESERVED" || state==="SIGNED");
        const guardRestart=(restart?.invitation || restart?.additionalCapture || restart?.expiredRenewal || restart?.manualMismatch || restart?.mixedCapture) &&
          (state==="FACE_APPROVED" || state==="SIGN_RESERVED" || state==="SIGNED");
        const singleName=data.surnameReview?.reason==="SINGLE_NAME_OCR" ? data.surnameReview : undefined;
        const guardFinal=(data.finalFace || data.directFace || singleName) && (state==="FACE_APPROVED" || state==="SIGN_RESERVED" || state==="SIGNED");
        const guardAdministrative=data.administrativeFace && (state==="FACE_APPROVED" || state==="SIGN_RESERVED" || state==="SIGNED");
        const guardEmail=!!data.signatureDelivery && state==="SIGNED";
        if (state==="SIGNED" && guardTransfer &&
            (!redirected || !await redirected.verifyPriorFolioCancellation(target,data,api))) throw Error("AUCO_CONFLICT");
        if (!guardTransfer && !guardRestart && !guardFinal && !guardAdministrative && !guardEmail && (state!=="SIGN_RESERVED" || !restart?.technicalBlockKey))
          return writeReceipt(prisma,target,state,data);
        return prisma.$transaction(async tx=>{
          await lockAucoNotices(tx,[restart?.previousFaceHash,restart?.additionalCapture?.previousFaceHash,
            transfer?.sourceDocHash,transfer?.sourceFaceHash,target.faceHash,target.docHash]);
          if (await hasAlerts(tx,target,restart,transfer,data.administrativeFace) ||
              (guardEmail && (!matchesEmailSignature({...target,revision:target.revision+1},data) ||
                !data.emailSignature || !emailSignatureNoticeMatches(data.emailSignature,await emailFinishNoticeAt(tx,target)))) ||
              (data.portalFace && !await hasPortalFaceNotice(tx,target,data.portalFace)) ||
              (singleName && await finalFaceNoticeAt(tx,target)!==singleName.noticeAt) ||
              (data.finalFace && await finalFaceNoticeAt(tx,target)!==data.finalFace.noticeAt)) throw Error("AUCO_CONFLICT");
          return writeReceipt(tx,target,state,data);
        });
      },
      alerted:async target=>await hasAlerts(prisma,target,receipt?.faceRestart,redirect,receipt?.administrativeFace) ||
        (!!receipt?.portalFace && !await hasPortalFaceNotice(prisma,target,receipt.portalFace)),verify:verifyAucoPdf,
      finalFaceNoticeAt:target=>finalFaceNoticeAt(prisma,target),
      emailFinishNoticeAt:target=>emailFinishNoticeAt(prisma,target),
      reportContactMismatch:system?.kind==="recheck"?system.reportContactMismatch:undefined,
      finishConfirmed:target=>finishConfirmed(target,receipt),recheckedBy,
      originalIdentity:async(id,expected)=>(await import("./original-identity")).originalIdentityProof(id,expected),
    } satisfies Parameters<typeof transition>[1];
    if (action==="refresh" && keys.whatsapp && receipt?.channel==="whatsapp" && row.faceHash && !row.docHash &&
        (!system || system.kind==="recheck" || system.kind==="veriface") &&
        ["FACE_PENDING","REVIEW","BLOCKED"].includes(row.state)) {
      const { resumeProviderValidatedFace }=await import("./provider-validated-face");
      const resumed=await resumeProviderValidatedFace(row,receipt,draft,api,ports.authorize,ports.reportContactMismatch);
      if (resumed) return await transition({...resumed,draft,action,actorId},{
        ...ports,
        alerted:target=>hasAlerts(prisma,target,resumed.receipt.faceRestart,undefined,resumed.receipt.administrativeFace),
        finishConfirmed:target=>finishConfirmed(target,resumed.receipt),
      });
    }
    // The bounded poll only reconciles provider-validated decisions. It must
    // never introduce a different dispatch or a new biometric invitation.
    if (providerPoll) {
      return row.state==="FACE_APPROVED" && receipt?.administrativeFace?.source==="AUCO_VALIDATED"
        ? await transition({row,receipt,draft,action,actorId},ports) : summary(row,receipt);
    }
    // A fresh manual notice or a named analyst recheck can resolve a hold.
    // For a redirected folio, an advisor refresh can also pick up the same
    // authenticated notice if the webhook could not acquire the operation lock.
    const manualEventKey=system?.kind==="veriface"?system.manualEventKey:undefined;
    const guardianEventKey = row.faceHash ? digest("finser.auco.manual-face-alert.v1:" + row.faceHash) : null;
    if (action==="refresh" && keys.whatsapp && receipt?.channel==="whatsapp" &&
        guardianEventKey && (manualEventKey===guardianEventKey || (recheckedBy && !manualEventKey)) && !row.docHash &&
        (row.state==="REVIEW" || row.state==="BLOCKED") && !receipt.administrativeFace) {
      const [guardianNotice] = await prisma.$queryRaw<{eventKey:string}[]>`
        SELECT v."eventKey" FROM public."AucoWebhookInbox" v
        WHERE v."processHash"=${row.faceHash} AND v.kind='veriface' AND v.status='VALIDATED'
          AND v.finished AND v."needsReview" AND v."eventKey"=${guardianEventKey}
          AND EXISTS (SELECT 1 FROM public."AucoWebhookInbox" b
            WHERE b."processHash"=v."processHash" AND b.kind='veriface' AND b.status='BLOCKED'
              AND b.finished AND b."needsReview" AND b."receivedAt"<v."receivedAt"
              AND b."eventKey"=${digest("finser.auco.blocked-face-alert.v1:"+row.faceHash+":1")})`;
      if (guardianNotice) {
        const { resumeGuardianFromAuco } = await import("./admin-face-review");
        const resumed = await resumeGuardianFromAuco(row, guardianNotice.eventKey);
        if (resumed) return await transition({...resumed,draft,action,actorId},{
          ...ports,
          alerted:target=>hasAlerts(prisma,target,resumed.receipt.faceRestart,undefined,resumed.receipt.administrativeFace),
          finishConfirmed:target=>finishConfirmed(target,resumed.receipt),
        });
      }
    }
    const manualRedirect=redirect?.status==="CANCELLED" && row.docHash===null;
    const retryManualNotice=manualRedirect && !system;
    if ((!redirect || manualRedirect) && (manualEventKey || recheckedBy || retryManualNotice) &&
        action==="refresh" && keys.whatsapp && receipt?.channel==="whatsapp" &&
        row.faceHash && !receipt.faceRestart?.manualMismatch && !receipt.faceRestart?.mixedCapture && !receipt.manualFace && !receipt.administrativeFace && !receipt.identityRejection &&
        ["FACE_PENDING","REVIEW","BLOCKED","SIGN_PENDING"].includes(row.state)) {
      const [notice]=await prisma.$queryRaw<{eventKey:string}[]>`
        SELECT "eventKey" FROM public."AucoWebhookInbox"
        WHERE "processHash"=${row.faceHash} AND kind='veriface' AND status='VALIDATED' AND finished AND "needsReview"
          AND "eventKey"=${manualEventKey ?? digest("finser.auco.manual-face.v1:"+row.faceHash)}`;
      if (notice) {
        const { resumeManualFace }=await import("./manual-face");
        const proofNotice=retryManualNotice?notice.eventKey:manualEventKey;
        const resumed=await resumeManualFace(row,receipt,draft,ports.api,ports.authorize,proofNotice,recheckedBy);
        if (resumed) return await transition({...resumed,draft,action,actorId},{
          ...ports,finishConfirmed:target=>finishConfirmed(target,resumed.receipt),
        });
      }
    }
    if((row.state==="REVIEW" || row.state==="BLOCKED") && receipt?.channel==="whatsapp" && receipt.signature &&
       action==="refresh" && (!system || recheckedBy || system.kind==="document")) {
      if (redirected && !await redirected.verifyPriorFolioCancellation(row,receipt,api)) return summary(row,receipt);
      const { recoverSignedDocument }=await import("./document-recovery");
      return await recoverSignedDocument(row,receipt,draft,ports) ?? summary(row,receipt);
    }
    if (row.state==="REVIEW" && receipt?.channel==="whatsapp" && !receipt.administrativeFace && !row.docHash && !redirect &&
        action==="refresh" && keys.whatsapp && (!system || recheckedBy || system.kind==="veriface") &&
        await finalFaceNoticeAt(prisma,row)!==null) {
      const { resumeFinalFaceReview }=await import("./final-face-recovery");
      const resumed=await resumeFinalFaceReview(row,receipt,draft,api,ports.reportContactMismatch);
      if (resumed) return await transition({...resumed,draft,action,actorId},ports);
    }
    const status=await transition({row,receipt,draft,action,actorId,token,
      ...(emailSelection?{initialEmailSignature:emailSelection}:{}),
      ...(alternate && token ? {initialWhatsappDestination:{phone:alternate,proof:token}} : {})},ports);
    // Only a fresh face review or its matching webhook can start a comparison.
    // A GET, an old advisor refresh and a document callback cannot authorize it.
    if (redirect || action!=="refresh" || !keys.whatsapp || receipt?.channel!=="whatsapp" ||
        status.state!=="REVIEW" || receipt.faceRestart?.manualMismatch || receipt.faceRestart?.mixedCapture || receipt.identityAt || receipt.signature || receipt.surnameReview ||
        !(row.state==="FACE_PENDING" || (row.state==="REVIEW" && (system?.kind==="veriface" || recheckedBy)))) return status;
    const noticeAt=await finalFaceNoticeAt(prisma,row);
    if (noticeAt!==null && (receipt.fullName.trim().split(/\s+/).length!==3 || receipt.administrativeFace ||
        receipt.manualFace || receipt.portalFace || receipt.finalFace || receipt.directFace || receipt.identityRejection)) return status;
    const { resumeAutomaticSurname }=await import("./analyst-surname");
    const resumed=await resumeAutomaticSurname({
      draftId:id, processUuid:row.processUuid, revision:status.revision,
    },draft,ports.originalIdentity,recheckedBy,noticeAt ?? undefined);
    if (!resumed) return status;
    return await transition({...resumed,draft,action,actorId},ports);
  } finally { await lock.release() }
}

// A notification only wakes a server read. WhatsApp can advance to one signature
// after two authoritative reads, the advisor mandate and a committed reservation.
export async function reconcileAuco(hash:string,kind:"document"|"veriface",invalidationOnly=false,manualEventKey?:string) {
  if(!productionAucoEnabled()||!/^[a-f0-9]{64}$/.test(hash))return;
  if (manualEventKey!==undefined && (kind!=="veriface" || invalidationOnly ||
      (manualEventKey!==digest("finser.auco.manual-face.v1:"+hash) &&
        manualEventKey!==digest("finser.auco.manual-face-alert.v1:"+hash)))) return;
  const guardianWake = manualEventKey===digest("finser.auco.manual-face-alert.v1:"+hash);
  const rows=await prisma.$queryRaw<{draftId:number}[]>`
    SELECT "draftId" FROM public."AucoFactoryProcess"
    WHERE "creditoId" IS NULL AND (("faceHash"=${hash} AND ${kind}::text='veriface')
      OR ("docHash"=${hash} AND ${kind}::text='document'))
      AND (NOT ${guardianWake}::boolean OR "docHash" IS NULL OR "state" IN ('SIGN_PENDING','REVIEW','BLOCKED','SIGNED'))
      AND ("state" IN ('FACE_PENDING','FACE_APPROVED','SIGN_PENDING')
        OR ("state" IN ('REVIEW','BLOCKED') AND ${kind}::text='veriface' AND "docHash" IS NULL)
        OR ("state" IN ('REVIEW','BLOCKED') AND "docHash" IS NOT NULL
          AND (${kind}::text='document' OR ${manualEventKey!==undefined}::boolean))
        OR ("state"='SIGNED' AND ${manualEventKey!==undefined}::boolean))`;
  if(rows.length===1) await mutate(rows[0].draftId,"refresh",undefined,{kind,hash,invalidationOnly,manualEventKey});
  else if (!rows.length && !invalidationOnly && !manualEventKey) {
    const { reconcileReissue } = await import("./reissue");
    await reconcileReissue(hash, kind);
  }
}

export async function recoverAucoNotice(item: {
  draftId: number; revision: number; hash: string; kind: "veriface" | "document"; eventKey: string | null;
}) {
  if (!productionAucoEnabled() || !Number.isSafeInteger(item.draftId) || item.draftId <= 0 ||
      !Number.isSafeInteger(item.revision) || item.revision < 1 || !/^[a-f0-9]{64}$/.test(item.hash) ||
      !["veriface", "document"].includes(item.kind) || !(item.eventKey === null && item.kind === "document" ||
        typeof item.eventKey === "string" && /^[a-f0-9]{64}$/.test(item.eventKey))) return false;
  const result = await mutate(item.draftId, "refresh", undefined, {
    kind:item.kind, hash:item.hash, recovery:{revision:item.revision, eventKey:item.eventKey},
  });
  return result.revision !== item.revision;
}

export async function recoverProviderValidatedFace(item:{draftId:number;revision:number;hash:string},fromUtc:string) {
  if (!productionAucoEnabled() || !Number.isSafeInteger(item.draftId) || item.draftId<=0 ||
      !Number.isSafeInteger(item.revision) || item.revision<2 || !/^[a-f0-9]{64}$/.test(item.hash) ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(fromUtc) ||
      !Number.isFinite(Date.parse(fromUtc)) || new Date(fromUtc).toISOString()!==fromUtc ||
      Date.parse(fromUtc)>Date.now()) return false;
  const result=await mutate(item.draftId,"refresh",undefined,{
    kind:"veriface",hash:item.hash,providerValidatedPoll:{revision:item.revision,fromUtc},
  });
  return result.revision!==item.revision;
}

const aucoPdfReviewMessage: Record<PdfReview, string> = {
  DOWNLOAD: "No se pudo descargar el PDF firmado de AUCO. Vuelve a verificar el mismo folio.",
  INTEGRITY: "No se pudo comprobar la integridad o el sellado del PDF. Escala el folio existente si persiste.",
  CERTIFICATE_LAYOUT: "No se pudieron comprobar las seis firmas o la evidencia visible del certificado. Escala el folio existente si persiste.",
};

export async function recheckAucoReview(id:number,actor:number) {
  if(!productionAucoEnabled() || !Number.isSafeInteger(id) || id<=0 || !Number.isSafeInteger(actor) || actor<=0)
    throw Error("AUCO_FORBIDDEN");
  let contactMismatch=false;
  const result=await mutate(id,"refresh",undefined,{kind:"recheck",actor,reportContactMismatch:()=>{contactMismatch=true}});
  if(result.withdrawalPending) return {state:result.state,withdrawalPending:true,message:withdrawalMessage};
  if(result.identityRejected) return {state:result.state,identityRejected:true,
    message:"AUCO confirmó la invalidación definitiva de identidad. La solicitud quedó rechazada."};
  if (contactMismatch && result.state==="REVIEW") return {state:result.state,code:"AUCO_FACE_CONTACT_MISMATCH",
    message:"AUCO reporta un WhatsApp distinto al autorizado en esta solicitud. Administración Central debe confirmar el contacto antes de enviar el folio."};
  const message=result.state==="SIGNED" ? "PDF firmado y verificado. La fábrica ya puede continuar a entrega."
    : result.state==="FACE_PENDING" ? "La validación facial sigue pendiente en AUCO."
    : result.verifying ? "AUCO está preparando el PDF. Espera la verificación antes de continuar."
    : result.state==="SIGN_PENDING" ? `AUCO recibió el folio para firma por ${result.signatureChannel==="email"?"correo":"WhatsApp"}. No repitas el envío.`
    : result.pdfReview ? aucoPdfReviewMessage[result.pdfReview]
    : result.state==="BLOCKED" && result.folio ? "El folio está bloqueado y no se pudo verificar el cierre. Revisa la trazabilidad en AUCO antes de continuar."
    : result.state==="BLOCKED" ? "El proceso está bloqueado en AUCO. Revisa las opciones disponibles para esta etapa."
    : result.state==="REVIEW" && result.folio ? "El folio sigue en revisión. Verifica el estado en AUCO antes de continuar."
    : result.state==="REVIEW" ? "La evidencia todavía requiere revisión. No repitas la validación ni la firma."
    : "Consulta el estado en la fábrica. No repitas el envío.";
  return {state:result.state,message};
}

export async function handleAuco(request:Request,id?:number) {
  const mobile=id===undefined;
  try {
    const query=new URL(request.url).search;
    if(mobile&&!productionAucoEnabled())return failure(404);
    if(id!==undefined && (!Number.isSafeInteger(id)||id<=0||id>2147483647))return failure(400);
    if(query && (request.method!=="GET"||query!=="?pdf=1"))return failure(400);
    if(request.method==="GET"&&id!==undefined){
      const advisor=await authorizeAdvisor(id,!query);
      const state=await aucoPhase(id);
      if(advisor===null && (!state || query))return failure(410);
      if(!state)return Response.json({provider:"LEGACY"},{headers});
      const row=await byDraft(id);
      const receipt=row.sealed?openReceipt(row):undefined;
      if(advisor===null && !summary(row,receipt).identityRejected)return failure(410);
      if(query||row.state==="SIGNED"){
        const signed=await getAucoEvidenceForDraft(id);
        if(!signed?.signed||!signed.signedDocumentBase64)return failure(409);
        if(query)return new Response(new Uint8Array(Buffer.from(signed.signedDocumentBase64,"base64")),{headers:{
          ...headers,"Content-Type":"application/pdf","Content-Disposition":'attachment; filename="folio-firmado.pdf"'}});
      }
      if (row.withdrawalPending) return Response.json({
        ...paused(row,receipt),qrAvailable:false,whatsappAvailable:false,
      },{headers});
      const manualRedirectPending=await pendingRedirectReview(row,receipt);
      return Response.json({...summary(row,receipt),...await delivery(row,receipt),
        ...(manualRedirectPending?{manualRedirectPending:true}:{})},{headers});
    }
    if(request.method!=="POST")return failure(405);
    if(!productionAucoEnabled())return failure(409);
    const {action,token,alternatePhone,emailSelection}=await readPost(request,mobile);
    if(id!==undefined)await authorizeAdvisor(id);
    const result=await mutate(id??await resolveToken(token,action),action,token,undefined,alternatePhone,emailSelection);
    if(!mobile) {
      const {provider,state,processUuid,revision,identityApproved,signed,mobileActive,verifying,ticketActive,
        folio,financialTermsChecksum,remission,channel,signatureChannel,signatureChannelReconciled,qr,expiresAt,identityRejected,identityRecorded,pdfReview,canResume,phoneSuffix}=result;
      return Response.json({provider,state,processUuid,revision,identityApproved,signed,mobileActive,verifying,ticketActive,
        folio,financialTermsChecksum,remission,channel,signatureChannel,signatureChannelReconciled,qr,expiresAt,identityRejected,identityRecorded,pdfReview,canResume,phoneSuffix,
        qrAvailable:channel==="web"&&Boolean(productionKeys().sdk),whatsappAvailable:false},{headers});
    }
    const response=Response.json({state:result.state,frame:result.frame,verifying:result.verifying,
      integrity:result.signed?"VERIFIED":result.state==="REVIEW"?"REVIEW":undefined},{headers});
    const grant=result.session;
    const ttl=grant?Math.floor((grant.expires-Date.now())/1000):0;
    if(grant&&ttl<=0)return failure(410);
    if(grant||!result.mobileActive)response.headers.set("Set-Cookie",sessionName+"="+(grant?.token??"")+
      "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+ttl);
    return response;
  } catch(error) {
    const reason=error instanceof Error?error.message:"";
    if(reason==="AUCO_ACCESS")return failure(410);
    if(reason==="AUCO_AUTH_REQUIRED")return Response.json({code:"AUTH_REQUIRED",error:"No autenticado"},{status:401,headers});
    if(reason==="AUCO_SELLER_SESSION_REQUIRED")return Response.json({code:"SELLER_SESSION_REQUIRED",
      error:"Confirma nuevamente tu PIN para recuperar la sesión comercial y continuar con esta solicitud."},{status:403,headers});
    if(reason==="AUCO_FORBIDDEN")return failure(403);
    if(reason==="CREDIT_AUTHORIZATIONS_REQUIRED" || reason==="CREDIT_AUTHORIZATIONS_CHANGED") {
      return Response.json({ code: reason, error: reason === "CREDIT_AUTHORIZATIONS_REQUIRED"
        ? "Completa el checklist de autorizaciones del titular antes de iniciar la firma."
        : "Las decisiones del titular cambiaron después de iniciar la firma. Actualiza la solicitud y conserva el expediente autorizado." }, {status:409,headers});
    }
    if(reason==="AUCO_FACE_LIMIT")return Response.json({code:reason,error:aucoFaceLimitMessage},{status:409,headers});
    if(reason==="AUCO_INPUT"||error instanceof SyntaxError)return failure(400);
    if(reason==="AUCO_WITHDRAWAL_PENDING")return Response.json({
      code:reason,error:withdrawalMessage,
    },{status:409,headers});
    if(["AUCO_CONFLICT","AUCO_DRAFT","AUCO_EVIDENCE"].includes(reason))return failure(409);
    return failure(503);
  }
}
