import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { META_ATTENTION_LINE, META_ATTENTION_MAX_MEDIA_BYTES } from "./atencion-meta";
import { isMetaPhoneRecipient, isMetaRecipient, metaRecipientPhone } from "./atencion-meta-identity";
import { attentionDocumentKey, attentionPhoneSql, resolveAttentionCreditIdentity, type AttentionCreditIdentityRecord } from "./atencion-classification";
import { readPaymentAppliedReceiptData } from "./payment-applied-receipt-data";
import type { AttentionDatabase, AttentionDb } from "./atencion-storage";

export type PaymentAppliedReceiptChatSnapshot = { conversationId: string; version: number; fingerprint: string };
type Conversation = { id: string; version: number; phone: string | null; channel: string; metaManaged: boolean; mode: string; status: string;
  linkedCreditId: number | null; assigneeKey: string | null; assigneeUserId: number | null; assigneeSellerId: number | null };
type Job = { id: string; creditId: number; paymentId: number; status: string; phone: string | null; fingerprint: string | null;
  wamid: string | null; fileName: string | null; mediaId: string | null; attachment: unknown; text: string | null;
  acceptedAt: Date | string | null; sendStartedAt: Date | string | null; updatedAt: Date | string;
  conversationId: string | null; conversationVersion: number | null; conversationFingerprint: string | null;
  messageId: string | null; closedVersion: number | null; finalizedAt: Date | string | null };
const accepted=new Set(["ACCEPTED","SENT","DELIVERED","READ"]);
const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const validDate=(value:unknown)=>value instanceof Date || typeof value==="string" ? Number.isFinite(new Date(value as string|Date).getTime()):false;
const phoneDigits=(value:unknown)=>typeof value==="string"&&/^\+?573\d{9}$/.test(value)?value.replace(/^\+/,""):null;
const conversationColumns=`id,version,phone,channel,"metaManaged",mode,status,"linkedCreditId","assigneeKey","assigneeUserId","assigneeSellerId"`;

async function inspectChat(db:AttentionDb,current:Conversation,input:{phone:string;creditId:number}) {
  const phone=phoneDigits(input.phone);
  if(!phone||current.phone!==`+${phone}`||current.channel!=="whatsapp"||current.metaManaged!==true||!Number.isSafeInteger(current.version)||current.version<1)return null;
  const bindings=await db.$queryRawUnsafe<Array<{conversationId:string;phoneNumberId:string;wabaId:string;contactId:string}>>(`SELECT "conversationId","phoneNumberId","wabaId","contactId" FROM "AttentionMetaBinding"
    WHERE "conversationId"=$1::uuid OR ("phoneNumberId"=$2 AND "contactId"=$3) FOR SHARE`,current.id,META_ATTENTION_LINE.phoneNumberId,phone);
  if(bindings.filter(b=>b.conversationId===current.id&&b.phoneNumberId===META_ATTENTION_LINE.phoneNumberId&&b.wabaId===META_ATTENTION_LINE.wabaId&&b.contactId===phone).length!==1
    ||bindings.some(b=>b.conversationId!==current.id||b.phoneNumberId!==META_ATTENTION_LINE.phoneNumberId||b.wabaId!==META_ATTENTION_LINE.wabaId||!isMetaRecipient(b.contactId)
      ||isMetaPhoneRecipient(b.contactId)&&metaRecipientPhone(b.contactId)!==current.phone))return null;
  const credits=await db.$queryRawUnsafe<AttentionCreditIdentityRecord[]>(`SELECT c.id,c."clienteTelefono",c."clienteDocumento",to_jsonb(c)->>'clienteTipoDocumento' AS "clienteTipoDocumento",c.estado
    FROM "Credito" c WHERE ${attentionPhoneSql("c")}=$1 ORDER BY c.id LIMIT 101 FOR SHARE OF c`,current.phone);
  if(credits.length>100)return null;
  const identity=resolveAttentionCreditIdentity(current,credits),credit=credits.find(c=>c.id===input.creditId);
  const document=credit&&attentionDocumentKey(credit);
  if(identity.classification.status!=="finserpay"||!identity.creditIds.includes(input.creditId)||!document)return null;
  // Watermarks also catch native history or a queued/cancelled human reply that
  // did not advance the conversation's ordinary optimistic version.
  const [messages]=await db.$queryRawUnsafe<Array<{count:string|number}>>(`SELECT count(*) AS count FROM "AttentionMessage"
    WHERE "conversationId"=$1::uuid AND (direction='inbound' OR direction='outbound' AND COALESCE(author,'')<>'Sistema FINSER PAY')`,current.id);
  const [outbox]=await db.$queryRawUnsafe<Array<{count:string|number;changedAt:Date|string|null;pending:boolean}>>(`SELECT count(*) AS count,max("updatedAt") AS "changedAt",
    COALESCE(bool_or(status IN ('queued','sending','uncertain')),FALSE) AS pending FROM "AttentionMetaOutbox" WHERE "conversationId"=$1::uuid`,current.id);
  const fingerprint=hash({id:current.id,phone:current.phone,creditId:input.creditId,document,linkedCreditId:current.linkedCreditId,mode:current.mode,
    assigneeKey:current.assigneeKey,assigneeUserId:current.assigneeUserId,assigneeSellerId:current.assigneeSellerId,
    messageCount:Number(messages.count),outboxCount:Number(outbox.count),outboxChangedAt:outbox.changedAt?new Date(outbox.changedAt).toISOString():null});
  return {snapshot:{conversationId:current.id,version:current.version,fingerprint},pendingOutbox:outbox.pending};
}

/** Call in its own transaction before the send/job lock. Does not claim, create or mutate a chat. */
export async function snapshotPaymentAppliedReceiptChat(db:AttentionDb,input:{phone:string;creditId:number}):Promise<PaymentAppliedReceiptChatSnapshot|null> {
  const phone=phoneDigits(input.phone);
  if(!phone||!Number.isSafeInteger(input.creditId)||input.creditId<1)return null;
  const rows=await db.$queryRawUnsafe<Conversation[]>(`SELECT ${conversationColumns} FROM "AttentionConversation" c
    WHERE c.phone=$1 AND c.channel='whatsapp' AND c."metaManaged"=TRUE AND EXISTS(SELECT 1 FROM "AttentionMetaBinding" b
      WHERE b."conversationId"=c.id AND b."phoneNumberId"=$2 AND b."wabaId"=$3 AND b."contactId"=$4)
    ORDER BY c.id LIMIT 2 FOR SHARE OF c`,`+${phone}`,META_ATTENTION_LINE.phoneNumberId,META_ATTENTION_LINE.wabaId,phone);
  if(rows.length!==1)return null;
  return (await inspectChat(db,rows[0],input))?.snapshot??null;
}

function attachment(job:Job) {
  const raw=job.attachment;
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||typeof job.mediaId!=="string"||!/^\d{5,30}$/.test(job.mediaId)
    ||job.fileName!==`recibo-pago-${job.creditId}-${job.paymentId}.pdf`)return null;
  const a=raw as Record<string,unknown>;
  if(a.kind!=="document"||a.mimeType!=="application/pdf"||a.mediaId!==job.mediaId||a.fileName!==job.fileName
    ||typeof a.sha256!=="string"||!/^[a-f0-9]{64}$/.test(a.sha256)||!Number.isSafeInteger(a.size)||Number(a.size)<1||Number(a.size)>META_ATTENTION_MAX_MEDIA_BYTES)return null;
  return {kind:"document",mimeType:"application/pdf",mediaId:job.mediaId,fileName:job.fileName,sha256:a.sha256,size:Number(a.size)};
}
async function audit(db:AttentionDb,job:Job,action:string,reason?:string) {
  await db.$queryRawUnsafe(`INSERT INTO "AttentionAudit"("conversationId","actorKind","actorKey",action,metadata)
    VALUES($1::uuid,'system','SYSTEM_META',$2,$3::jsonb) RETURNING id`,job.conversationId,action,JSON.stringify({jobId:job.id,paymentId:job.paymentId,creditId:job.creditId,...(reason?{reason}:{})}));
}
async function record(db:AttentionDb,job:Job,at:Date) {
  const a=attachment(job);
  if(!a||!job.wamid||!/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(job.wamid)||typeof job.text!=="string"||!job.text.trim()||job.text.length>16000||!validDate(job.sendStartedAt))return null;
  const existing=await db.$queryRawUnsafe<Array<{id:string;conversationId:string;direction:string;text:string;attachment:{mediaId?:string}|null;metaWamid:string;metaPhoneNumberId:string}>>(`SELECT id,"conversationId",direction,text,attachment,"metaWamid","metaPhoneNumberId" FROM "AttentionMessage"
    WHERE ("metaPhoneNumberId"=$1 AND "metaWamid"=$2) OR ($3::uuid IS NOT NULL AND id=$3::uuid) FOR UPDATE`,META_ATTENTION_LINE.phoneNumberId,job.wamid,job.messageId);
  if(existing.length>1||existing.some(m=>m.conversationId!==job.conversationId||m.direction!=="outbound"||m.metaWamid!==job.wamid||m.metaPhoneNumberId!==META_ATTENTION_LINE.phoneNumberId||m.text!==job.text||m.attachment?.mediaId!==job.mediaId))return null;
  if(existing[0]){
    await db.$queryRawUnsafe(`UPDATE "AttentionMessage" SET author='Sistema FINSER PAY',"deliveryStatus"=$2,"deliveryAt"=$3 WHERE id=$1::uuid RETURNING id`,existing[0].id,job.status.toLowerCase(),at);
    return {id:existing[0].id,created:false};
  }
  const sentAt=validDate(job.acceptedAt)?new Date(job.acceptedAt!):new Date(job.sendStartedAt!);
  const [message]=await db.$queryRawUnsafe<Array<{id:string}>>(`INSERT INTO "AttentionMessage"
    (id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId",attachment,"deliveryStatus","deliveryAt")
    VALUES($1::uuid,$2::uuid,$3,'outbound',$4,$5,'Sistema FINSER PAY',$6,$7,$8::jsonb,$9,$10)
    ON CONFLICT("metaPhoneNumberId","metaWamid") DO NOTHING RETURNING id`,randomUUID(),job.conversationId,`meta:${job.wamid}`,job.text,sentAt,job.wamid,META_ATTENTION_LINE.phoneNumberId,JSON.stringify(a),job.status.toLowerCase(),at);
  return message?{id:message.id,created:true}:null;
}

/** After HTTP only: lock order is conversation → payment-receipt job → credit. No network or nominal actor. */
export async function finalizePaymentAppliedReceiptChats(database:AttentionDatabase,options:{limit?:number;now?:()=>Date}={}) {
  const limit=options.limit??10,now=options.now??(()=>new Date());
  if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw new Error("INVALID_RECEIPT_FINALIZE_LIMIT");
  const candidates=await database.$queryRawUnsafe<Array<{id:string;conversationId:string|null}>>(`SELECT j.id,j."conversationId" FROM "PaymentAppliedReceipt" j
    WHERE (j.status IN ('ACCEPTED','SENT','DELIVERED','READ') AND j."finalizedAt" IS NULL)
      OR (j.status='FAILED' AND j."closedVersion" IS NOT NULL)
      OR (j.status IN ('ACCEPTED','SENT','DELIVERED','READ','FAILED') AND j."messageId" IS NOT NULL AND EXISTS(
        SELECT 1 FROM "AttentionMessage" m WHERE m.id=j."messageId" AND m."deliveryStatus" IS DISTINCT FROM lower(j.status)))
    ORDER BY j."updatedAt",j.id LIMIT $1`,limit);
  const report={processed:0,recorded:0,closed:0,reopened:0,skipped:0};
  for(const candidate of candidates){
    const outcome=await database.$transaction(async db=>{
      let current:Conversation|undefined;
      if(candidate.conversationId){
        [current]=await db.$queryRawUnsafe<Conversation[]>(`SELECT ${conversationColumns} FROM "AttentionConversation" WHERE id=$1::uuid FOR UPDATE SKIP LOCKED`,candidate.conversationId);
        if(!current)return {recorded:0,closed:0,reopened:0,skipped:1};
      }
      const [job]=await db.$queryRawUnsafe<Job[]>(`SELECT * FROM "PaymentAppliedReceipt" WHERE id=$1::uuid FOR UPDATE SKIP LOCKED`,candidate.id);
      if(!job||job.conversationId!==candidate.conversationId||!accepted.has(job.status)&&job.status!=="FAILED")return {recorded:0,closed:0,reopened:0,skipped:1};
      const at=now();if(!validDate(at))throw new Error("INVALID_RECEIPT_FINALIZE_TIME");
      if(!current||!job.phone){
        await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET "finalizedAt"=$2,"closedVersion"=NULL WHERE id=$1::uuid RETURNING id`,job.id,at);
        return {recorded:0,closed:0,reopened:0,skipped:1};
      }
      const context=await inspectChat(db,current,{phone:job.phone,creditId:job.creditId});
      const sameIdentity=context?.snapshot.conversationId===job.conversationId&&context.snapshot.fingerprint===job.conversationFingerprint;
      if(job.status==="FAILED"){
        if(job.messageId&&job.wamid)await db.$queryRawUnsafe(`UPDATE "AttentionMessage" SET "deliveryStatus"='failed',"deliveryAt"=$3
          WHERE id=$1::uuid AND "conversationId"=$2::uuid AND "metaPhoneNumberId"=$4 AND "metaWamid"=$5 RETURNING id`,job.messageId,job.conversationId,at,META_ATTENTION_LINE.phoneNumberId,job.wamid);
        const reopen=Boolean(sameIdentity&&!context!.pendingOutbox&&current.status==="closed"&&job.closedVersion!==null&&current.version===job.closedVersion);
        if(reopen)await db.$queryRawUnsafe(`UPDATE "AttentionConversation" SET status='pending',"closedAt"=NULL,version=version+1,"updatedAt"=$2 WHERE id=$1::uuid RETURNING id`,current.id,at);
        await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET "closedVersion"=NULL,"finalizedAt"=$2 WHERE id=$1::uuid RETURNING id`,job.id,at);
        if(reopen)await audit(db,job,"PAYMENT_APPLIED_RECEIPT_CHAT_REOPENED");
        return {recorded:0,closed:0,reopened:Number(reopen),skipped:Number(!reopen)};
      }
      if(!context){
        await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET "finalizedAt"=$2 WHERE id=$1::uuid RETURNING id`,job.id,at);
        await audit(db,job,"PAYMENT_APPLIED_RECEIPT_CHAT_SKIPPED","IDENTITY_CHANGED");
        return {recorded:0,closed:0,reopened:0,skipped:1};
      }
      const initial=job.finalizedAt===null;
      const fresh=initial?await readPaymentAppliedReceiptData(db,{creditId:job.creditId,paymentId:job.paymentId,expectedFingerprint:job.fingerprint??""}):null;
      if(initial&&fresh?.status!=="ready"){
        // The accepted provider receipt remains on the job. Do not associate
        // its old PDF with a current CRM identity/payment that no longer matches.
        await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET "finalizedAt"=$2 WHERE id=$1::uuid RETURNING id`,job.id,at);
        await audit(db,job,"PAYMENT_APPLIED_RECEIPT_CHAT_SKIPPED","PAYMENT_SOURCE_CHANGED");
        return {recorded:0,closed:0,reopened:0,skipped:1};
      }
      const close=Boolean(initial&&sameIdentity&&fresh?.status==="ready"&&!context.pendingOutbox&&current.version===job.conversationVersion&&current.status!=="closed");
      const message=await record(db,job,at);
      if(!message){
        await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET "finalizedAt"=$2 WHERE id=$1::uuid RETURNING id`,job.id,at);
        await audit(db,job,"PAYMENT_APPLIED_RECEIPT_CHAT_SKIPPED","RECEIPT_PROOF_CHANGED");
        return {recorded:0,closed:0,reopened:0,skipped:1};
      }
      let closedVersion=job.closedVersion;
      if(message.created||close){
        const [changed]=await db.$queryRawUnsafe<Array<{version:number}>>(`UPDATE "AttentionConversation" SET version=version+1,"lastContactAt"=GREATEST("lastContactAt",$2),"updatedAt"=$2,
          status=CASE WHEN $3::boolean THEN 'closed' ELSE status END,"closedAt"=CASE WHEN $3::boolean THEN $2 ELSE "closedAt" END WHERE id=$1::uuid RETURNING version`,current.id,at,close);
        if(close)closedVersion=changed.version;
      }
      await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET "messageId"=$2::uuid,"closedVersion"=$3,"finalizedAt"=$4 WHERE id=$1::uuid RETURNING id`,job.id,message.id,closedVersion,at);
      if(message.created)await audit(db,job,"PAYMENT_APPLIED_RECEIPT_CHAT_RECORDED");
      if(close)await audit(db,job,"PAYMENT_APPLIED_RECEIPT_CHAT_CLOSED");
      return {recorded:Number(message.created),closed:Number(close),reopened:0,skipped:Number(!close&&!message.created)};
    },{isolationLevel:"ReadCommitted",timeout:30000,maxWait:10000});
    report.processed++;for(const key of ["recorded","closed","reopened","skipped"] as const)report[key]+=outcome[key];
  }
  return report;
}
