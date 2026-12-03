import "server-only";
import { createHash } from "node:crypto";
import { attentionDocumentKey, attentionPhoneOrNull, attentionPhoneSql, resolveAttentionCreditIdentity } from "./atencion-classification";
import { isMetaPhoneRecipient, metaRecipientPhone } from "./atencion-meta-identity";
import { colombiaDateKey } from "./colombia-date";
import { buildAttentionPaymentReceiptPdfInput, type AttentionReceiptCredit, type AttentionReceiptPayment } from "./atencion-financial-storage";
import type { AttentionDb } from "./atencion-storage";
import type { ClientPaymentReceiptPdfInput } from "./client-payment-receipt-pdf";

export const ATTENTION_PAYMENT_RECEIPT_MAX_COUNT = 10;
export type AttentionPaymentReceiptDataInput = {
  conversationId: string; phoneNumberId: string; wabaId: string; contactId: string;
  day: string; now: Date; inboundWamid: string; expected?: { fingerprint: string };
};
export type AttentionPaymentReceiptDocument = {
  creditId: number; paymentId: number; fileName: string; pdf: ClientPaymentReceiptPdfInput; fingerprint: string;
};
export type AttentionPaymentReceiptReady = {
  status: "ready"; identityKey: string; identityFingerprint: string; fingerprint: string;
  conversationVersion: number; contactId: string; phone: string; day: string;
  inbound: { messageId: string; wamid: string; sentAt: string; day: string };
  receipts: AttentionPaymentReceiptDocument[];
};
export type AttentionPaymentReceiptData = AttentionPaymentReceiptReady | {
  status: "blocked"; reason: "NO_PAYMENT" | "AMBIGUOUS_IDENTITY" | "SCOPE_CHANGED" | "REQUEST_NOT_CURRENT" | "LIMIT_EXCEEDED" | "SOURCE_CHANGED" | "RECEIPT_UNAVAILABLE";
};
type Conversation = { id: string; phone: string | null; linkedCreditId: number | null; version: number; channel: string; metaManaged: boolean };
type Payment = AttentionReceiptPayment & { fechaEfectivaPagoVerificada: boolean };
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const blocked=(reason:Extract<AttentionPaymentReceiptData,{status:"blocked"}>["reason"]):AttentionPaymentReceiptData=>({status:"blocked",reason});
const instant=(value:unknown) => value instanceof Date ? value.getTime()
  : typeof value==="string" && /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value).getTime() : NaN;
const paymentColumns=`id,"creditoId",valor,"fechaAbono","createdAt","metodoPago",observacion,"fechaEfectivaPagoVerificada"`;

/** Only native, current-day customer requests can read this capability. No nominal actor is manufactured and no row is written. */
export async function readAttentionPaymentReceiptData(db:AttentionDb,input:AttentionPaymentReceiptDataInput):Promise<AttentionPaymentReceiptData> {
  if(!input || !uuid.test(input.conversationId) || !/^\d{5,30}$/.test(input.phoneNumberId) || !/^\d{5,30}$/.test(input.wabaId)
    || !isMetaPhoneRecipient(input.contactId) || !/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(input.inboundWamid))return blocked("SCOPE_CHANGED");
  const now=instant(input.now);
  const calendar=new Date(`${input.day}T12:00:00Z`);
  if(!Number.isFinite(now) || !/^\d{4}-\d{2}-\d{2}$/.test(input.day)
    || !Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0,10)!==input.day || colombiaDateKey(input.now)!==input.day)return blocked("REQUEST_NOT_CURRENT");
  const [conversation]=await db.$queryRawUnsafe<Conversation[]>(`SELECT id,phone,"linkedCreditId",version,channel,"metaManaged"
    FROM "AttentionConversation" WHERE id=$1::uuid FOR SHARE`,input.conversationId);
  const phone=metaRecipientPhone(input.contactId);
  if(!conversation || conversation.channel!=="whatsapp" || !conversation.metaManaged || !phone || conversation.phone!==phone
    || !Number.isSafeInteger(conversation.version) || conversation.version<1)return blocked("SCOPE_CHANGED");
  const bindings=await db.$queryRawUnsafe<Array<{conversationId:string;phoneNumberId:string;wabaId:string;contactId:string}>>(`SELECT "conversationId","phoneNumberId","wabaId","contactId"
    FROM "AttentionMetaBinding" WHERE "conversationId"=$1::uuid OR ("phoneNumberId"=$2 AND "contactId"=$3) FOR SHARE`,input.conversationId,input.phoneNumberId,input.contactId);
  if(bindings.filter(b=>b.conversationId===conversation.id&&b.phoneNumberId===input.phoneNumberId&&b.wabaId===input.wabaId&&b.contactId===input.contactId).length!==1
    || bindings.some(b=>b.conversationId!==conversation.id || b.phoneNumberId!==input.phoneNumberId || b.wabaId!==input.wabaId
      || isMetaPhoneRecipient(b.contactId)&&metaRecipientPhone(b.contactId)!==phone))return blocked("SCOPE_CHANGED");
  const messages=await db.$queryRawUnsafe<Array<{id:string;metaWamid:string;sentAt:Date|string;text:string}>>(`SELECT id,"metaWamid","sentAt",text
    FROM "AttentionMessage" WHERE "conversationId"=$1::uuid AND "metaPhoneNumberId"=$2 AND "metaWamid"=$3 AND direction='inbound' FOR SHARE`,conversation.id,input.phoneNumberId,input.inboundWamid);
  const inbound=messages[0], at=instant(inbound?.sentAt);
  if(messages.length!==1 || !Number.isFinite(at) || at>now || colombiaDateKey(new Date(at))!==input.day
    || typeof inbound.text!=="string" || inbound.text.normalize("NFD").replace(/\p{M}/gu,"").trim().replace(/\s+/g," ").toUpperCase()!=="YA REALICE EL PAGO")return blocked("REQUEST_NOT_CURRENT");
  const rawCredits=await db.$queryRawUnsafe<AttentionReceiptCredit[]>(`SELECT c.id,c.folio,c."clienteNombre",c."clienteDocumento",to_jsonb(c)->>'clienteTipoDocumento' AS "clienteTipoDocumento",c."clienteTelefono",c.estado,
    c."montoCredito",c."valorCuota",c."plazoMeses",c."frecuenciaPago",c."fechaPrimerPago",c."fechaProximoPago",c."pazYSalvoEmitidoAt",to_jsonb(c)->'planCapitalVigente' AS "planCapitalVigente"
    FROM "Credito" c WHERE ${attentionPhoneSql("c")}=$1 ORDER BY c.id LIMIT 101 FOR SHARE OF c`,phone);
  if(rawCredits.length>100)return blocked("LIMIT_EXCEEDED");
  const identity=resolveAttentionCreditIdentity(conversation,rawCredits);
  const credits=rawCredits.filter(c=>identity.creditIds.includes(c.id)).map(c=>({...c,montoCredito:Number(c.montoCredito),valorCuota:Number(c.valorCuota)}));
  const keys=new Set(credits.map(attentionDocumentKey)),identityKey=keys.values().next().value;
  if(identity.classification.status!=="finserpay" || !credits.length || keys.size!==1 || !identityKey
    || credits.some(c=>attentionPhoneOrNull(c.clienteTelefono)!==phone))return blocked("AMBIGUOUS_IDENTITY");
  // Dates in CreditoAbono are persisted as UTC timestamp values. Bogotá's day
  // starts at 05:00 UTC; never use the date helper's noon compatibility default.
  const start=new Date(`${input.day}T05:00:00.000Z`),end=new Date(start.getTime()+86400000);
  const selected=await db.$queryRawUnsafe<Payment[]>(`SELECT ${paymentColumns} FROM "CreditoAbono"
    WHERE "creditoId"=ANY($1::int[]) AND UPPER(BTRIM(estado))='ACTIVO' AND "anuladoAt" IS NULL AND valor>0
      AND "fechaEfectivaPagoVerificada"=TRUE AND "fechaAbono">=$2::timestamp AND "fechaAbono"<$3::timestamp
    ORDER BY "fechaAbono",id LIMIT $4 FOR SHARE`,credits.map(c=>c.id),start.toISOString().slice(0,-1),end.toISOString().slice(0,-1),ATTENTION_PAYMENT_RECEIPT_MAX_COUNT+1);
  if(selected.length>ATTENTION_PAYMENT_RECEIPT_MAX_COUNT)return blocked("LIMIT_EXCEEDED");
  if(!selected.length)return blocked("NO_PAYMENT");
  const ids=[...new Set(selected.map(p=>p.creditoId))].sort((a,b)=>a-b);
  const active=await db.$queryRawUnsafe<Payment[]>(`SELECT ${paymentColumns} FROM "CreditoAbono"
    WHERE "creditoId"=ANY($1::int[]) AND UPPER(BTRIM(estado))='ACTIVO' AND "anuladoAt" IS NULL AND valor>0
    ORDER BY "creditoId","fechaAbono",id LIMIT 10001 FOR SHARE`,ids);
  if(active.length>10000)return blocked("LIMIT_EXCEEDED");
  if(active.some(p=>!Number.isSafeInteger(p.id)||!Number.isFinite(instant(p.fechaAbono))||!Number.isFinite(instant(p.createdAt))
    ||!Number.isFinite(Number(p.valor))||Number(p.valor)<=0))return blocked("RECEIPT_UNAVAILABLE");
  const identityFingerprint=digest({conversationId:conversation.id,phoneNumberId:input.phoneNumberId,wabaId:input.wabaId,contactId:input.contactId,phone,
    linkedCreditId:conversation.linkedCreditId,identityKey,creditIds:credits.map(c=>c.id)});
  const receipts:AttentionPaymentReceiptDocument[]=[];
  for(const payment of selected){
    if(payment.fechaEfectivaPagoVerificada!==true || !active.some(p=>p.id===payment.id&&p.creditoId===payment.creditoId))return blocked("SOURCE_CHANGED");
    const credit=credits.find(c=>c.id===payment.creditoId);
    if(!credit)return blocked("SCOPE_CHANGED");
    const receipt=await buildAttentionPaymentReceiptPdfInput(db,credit,{...payment,valor:Number(payment.valor)},active.filter(p=>p.creditoId===credit.id).map(p=>({...p,valor:Number(p.valor)})));
    receipts.push({creditId:credit.id,paymentId:payment.id,...receipt,fingerprint:digest({creditId:credit.id,paymentId:payment.id,...receipt})});
  }
  const fingerprint=digest({identityFingerprint,day:input.day,inboundWamid:input.inboundWamid,receipts:receipts.map(r=>({creditId:r.creditId,paymentId:r.paymentId,fingerprint:r.fingerprint}))});
  if(input.expected && input.expected.fingerprint!==fingerprint)return blocked("SOURCE_CHANGED");
  return {status:"ready",identityKey,identityFingerprint,fingerprint,conversationVersion:conversation.version,contactId:input.contactId,phone,day:input.day,
    inbound:{messageId:inbound.id,wamid:inbound.metaWamid,sentAt:new Date(at).toISOString(),day:input.day},receipts};
}
