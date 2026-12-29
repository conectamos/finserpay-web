import "server-only";
import type { AucoCreditClient } from "./client";
import { createHmac, timingSafeEqual } from "node:crypto";
import prisma from "@/lib/prisma";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { productionAucoEnabled, productionKeys } from "./config";
import { finalFaceNoticeAt, hasAlerts, hasPortalFaceNotice, lockAucoNotices, reactivationRejectNotices } from "./evidence";
import { digest, openReceipt, sealReceipt, type Row } from "./record";
import { confirmOrganization } from "./server";
import { openDraft, verifyAucoWhatsappSigner } from "./signature-reminder";

type Selected = Parameters<typeof verifyAucoWhatsappSigner>[0] & {fromPending:boolean};
const unavailable = (reason: string) => ({ available: false as const, reason });
const changed = () => new CreditApprovalError("AUCO_REACTIVATION_CONFLICT",
  "El folio cambió o ya no permite reactivación. Verifica la firma y el PDF.", 409);
const windowMs = 300_000;

// A completed sale, pending withdrawal, lost provider response or any previous
// FINISH rules out a new delivery, even when the last status is a rejection.
const held = `p.state IN ('BLOCKED','REVIEW') AND p."creditoId" IS NULL AND p."completedAt" IS NULL
  AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL AND p."docHash" IS NOT NULL AND p."faceHash" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE "processHash"=p."docHash" AND status='FINISH')
  AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" WHERE "draftId"=p."draftId"
    AND "revision"=p."revision" AND state=p.state)`;
const fromPending = `EXISTS (SELECT 1 FROM public."AucoFactoryAudit" WHERE "draftId"=p."draftId"
  AND "revision"=p."revision"-1 AND state='SIGN_PENDING')`;

async function inspect(id: number, preview?: AucoCreditClient) {
  const invalid = unavailable("Verifica la firma y el PDF. Solo se puede reactivar el mismo folio rechazado o vencido, sin firma ni alertas.");
  if (!productionAucoEnabled()) return invalid;
  const keys = productionKeys();
  if (!keys.whatsapp) return invalid;
  const [row] = await prisma.$queryRawUnsafe<Selected[]>(`
    SELECT p.*, d.id,d."usuarioId",d."vendedorId",d."sedeId",d."clienteDocumento",d.imei,d.payload,
      d.xmin::text AS "draftVersion", EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE
        "processHash"=p."faceHash" AND "needsReview") AS "pendingManualFaceNotice",
      ${fromPending} AS "fromPending"
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND ${openDraft} AND ${held}`, id);
  if (!row?.sealed) return invalid;
  const receipt = openReceipt(row);
  if (receipt.reactivationRequest) return unavailable(receipt.reactivationRequest.status === "ACCEPTED"
    ? "AUCO aceptó la reactivación. Cuando el cliente firme, verifica la firma y el PDF de este folio."
    : "Hay una reactivación sin confirmar. Consulta el envío en AUCO y verifica el mismo folio antes de continuar.");
  if (!row.fromPending || !receipt.signature || !receipt.face ||
      receipt.signatureReactivation || receipt.signatureDelivery || receipt.historicalEmailSignature ||
      receipt.emailSignature || receipt.ticket || receipt.mobile || receipt.folioRedirect ||
      (receipt.signatureReminder && receipt.signatureReminder.status !== "ACCEPTED") ||
      (row.pendingManualFaceNotice && !receipt.administrativeFace) ||
      digest("document:" + receipt.signature.code) !== row.docHash || digest("veriface:" + receipt.face) !== row.faceHash) return invalid;

  const checked = await verifyAucoWhatsappSigner(row, receipt, keys, preview);
  if (!checked.available) return checked;
  const { api, input, deadline, identityAt } = checked;
  const trace = await api.inspectDocumentReactivation(input, identityAt);
  if (!trace) return unavailable("AUCO no confirmó el rechazo o vencimiento, el autor y la trazabilidad del mismo firmante por WhatsApp. Consulta el folio en AUCO.");
  receipt.signature.signerId = trace.signerId;
  const notices = await reactivationRejectNotices(prisma,row,receipt);
  if (!notices || notices.some(n => n.noticeAt <= identityAt || n.noticeAt > Date.now()) ||
      (trace.status === "EXPIRED"
        ? notices[0].status !== "EXPIRED" || notices[0].noticeAt <= trace.notifiedAt
        : notices.length !== trace.rejections.length || notices.some(n => n.status === "EXPIRED") ||
          notices.map(n=>n.noticeAt).sort((a,b)=>a-b).some((at,i)=>at < trace.rejections[i]-60_000)) ||
      await hasAlerts(prisma,row,receipt.faceRestart,undefined,receipt.administrativeFace,notices)) return invalid;
  return { available:true as const, row, receipt, keys, api, input:{...input,signerId:trace.signerId}, deadline, trace, notices };
}

type Offer = Extract<Awaited<ReturnType<typeof inspect>>, {available:true}>;
function makeProof({row,receipt,trace,notices,input}:Offer, actorId:number, expiresAt:number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  const mac = createHmac("sha256",Buffer.from(key,"base64url"))
    .update(JSON.stringify(["finser.auco.reactivate.v1",actorId,row.draftId,row.processUuid,row.faceHash,row.docHash,
      row.revision,row.draftVersion,row.state,receipt.fingerprint,input.phone,trace,notices,expiresAt])).digest("hex");
  return `${expiresAt}.${mac}`;
}

export async function inspectAucoReactivation(id:number,actorId:number, preview?: AucoCreditClient) {
  if (!Number.isSafeInteger(actorId) || actorId<=0) throw changed();
  const current = await inspect(id, preview);
  if (!current.available) return current;
  const expiresAt = Math.min(current.deadline,Date.now()+windowMs);
  if (expiresAt<=Date.now()) throw changed();
  return {available:true as const,outcome:current.trace.status,suffix:current.input.phone.slice(-4),
    proof:makeProof(current,actorId,expiresAt)};
}

// Always stay in the hold, including while the network outcome is unknown.
// Only recoverSignedDocument may move this record to SIGNED.
async function saveHeld(db:Pick<typeof prisma,"$queryRawUnsafe">, current:Offer, row:Row, expiresAt:number, reserve:boolean) {
  const sealed = sealReceipt({...row,revision:row.revision+1},current.receipt);
  const [saved] = await db.$queryRawUnsafe<Row[]>(`
    WITH locked AS (
      SELECT d.id FROM public."CreditoBorrador" d
      WHERE d.id=$1 AND d.xmin::text=$2 AND ${openDraft} FOR UPDATE
    ), changed AS (
      UPDATE public."AucoFactoryProcess" p SET "revision"=p."revision"+1,"sealed"=$3,"updatedAt"=clock_timestamp()
      WHERE p."draftId" IN (SELECT id FROM locked) AND p."revision"=$4 AND p."processUuid"=$5::uuid
        AND p."faceHash"=$6 AND p."docHash"=$7 AND p."sealed"=$8 AND p.state=$9
        AND ${held} AND (NOT $10::boolean OR (${fromPending} AND
          clock_timestamp()<to_timestamp($11::double precision/1000)))
      RETURNING p.*
    ), audited AS (
      INSERT INTO public."AucoFactoryAudit" ("draftId","revision","state")
      SELECT "draftId","revision","state" FROM changed
    ) SELECT * FROM changed`,row.draftId,current.row.draftVersion,sealed,row.revision,row.processUuid,row.faceHash,row.docHash,
    row.sealed,row.state,reserve,expiresAt);
  if (!saved || saved.revision !== row.revision+1) throw changed();
  return saved;
}

async function reserve(current:Offer, actorId:number, expiresAt:number) {
  const { row,receipt,notices }=current;
  return prisma.$transaction(async tx=>{
    await lockAucoNotices(tx,[row.faceHash,row.docHash,receipt.faceRestart?.previousFaceHash,
      receipt.faceRestart?.additionalCapture?.previousFaceHash]);
    const [actor]=await tx.$queryRawUnsafe<{id:number}[]>(`
      SELECT u.id FROM "Usuario" u JOIN "Rol" r ON r.id=u."rolId"
      JOIN "Sede" s ON s.id=u."sedeId" JOIN "Aliado" a ON a.id=s."aliadoId"
      WHERE u.id=$1 AND u.activo AND s.activa AND a.activo AND upper(btrim(a.codigo))='FINSERPAY'
        AND upper(btrim(r.nombre)) IN ('ADMIN','ANALISTA_APROBACION')
      FOR SHARE OF u,r,s,a`,actorId);
    if (!actor || await hasAlerts(tx,row,receipt.faceRestart,undefined,receipt.administrativeFace,notices) ||
        (receipt.portalFace && !await hasPortalFaceNotice(tx,row,receipt.portalFace)) ||
        (receipt.finalFace && await finalFaceNoticeAt(tx,row)!==receipt.finalFace.noticeAt)) throw changed();
    if (!receipt.administrativeFace) {
      const [confirmation]=await tx.$queryRawUnsafe<{ok:boolean}[]>(`
        SELECT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" WHERE "processHash"=$1 AND kind='veriface'
          AND finished IS TRUE AND NOT "needsReview" AND (("status"='APPROVED' AND $2::text IS NULL)
            OR ("status"='VALIDATED' AND "eventKey"=$2::text))) AS ok`,row.faceHash,receipt.manualFace?.eventKey??null);
      if (!confirmation?.ok) throw changed();
    }
    return saveHeld(tx,current,row,expiresAt,true);
  });
}

export type ReactivationConfirmation = {proof:string; suffix:string; reason:string; sameCustomer:true; confirm:true};

export async function reactivateAucoSignature(id:number, actorId:number, confirmation:ReactivationConfirmation) {
  const {proof,suffix,reason}=confirmation;
  if (!Number.isSafeInteger(actorId) || actorId<=0 || !/^\d{13}\.[a-f0-9]{64}$/.test(proof) ||
      confirmation.confirm!==true || confirmation.sameCustomer!==true || !/^\d{4}$/.test(suffix) ||
      typeof reason!=="string" || reason.trim().length<8 || reason.length>500 || /\p{Cc}/u.test(reason)) throw changed();
  const expiresAt=Number(proof.slice(0,13));
  if (expiresAt<=Date.now() || expiresAt>Date.now()+windowMs) throw changed();
  const lock=await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw changed();
  try {
    const current=await inspect(id);
    if (!current.available || current.input.phone.slice(-4)!==suffix || expiresAt>current.deadline ||
        !timingSafeEqual(Buffer.from(proof),Buffer.from(makeProof(current,actorId,expiresAt)))) throw changed();
    const {receipt,api,keys,row,input,trace,notices}=current;
    await confirmOrganization(keys);
    receipt.reactivationRequest={actorId,at:Date.now(),sourceRevision:row.revision,status:"RESERVED",
      reason:reason.trim(),outcome:trace.status,notices,sameCustomer:true};
    const reserved=await reserve(current,actorId,expiresAt);
    try {
      await api.reactivateDocument(input);
      receipt.reactivationRequest.status="ACCEPTED";
      await saveHeld(prisma,current,reserved,expiresAt,false);
    } catch {
      receipt.reactivationRequest.status="UNCERTAIN";
      await saveHeld(prisma,current,reserved,expiresAt,false).catch(()=>undefined);
      throw new CreditApprovalError("AUCO_REACTIVATION_UNCERTAIN",
        "No se pudo confirmar la reactivación. Consulta el mismo folio en AUCO. No repitas el envío.",502);
    }
    return {message:"AUCO confirmó la reactivación y el envío del mismo folio por WhatsApp. Falta verificar la firma y el PDF."};
  } finally { await lock.release(); }
}
