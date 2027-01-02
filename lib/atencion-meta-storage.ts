import { createHash, randomUUID } from "node:crypto";
import { AttentionError, assertAttentionActor, attentionText, attentionUuid } from "./atencion-core";
import type { AttentionActor, AttentionMessage } from "./atencion-types";
import type { AttentionDatabase, AttentionDb } from "./atencion-storage";
import type { MetaScope, MetaWebhookEvents, MetaDeliveryStatus, MetaInboundMessage } from "./atencion-meta";
import { META_ATTENTION_LINE, META_DOCUMENT_EDIT_PENDING, META_DOCUMENT_EDIT_PREFIX, metaEditDocument, saraMenuChoice } from "./atencion-meta";
import { saraIdentifiedMenu, saraReadSessionPrompt, saraReadSessionRetry } from "./integraciones/movil-ai/collections-live/public-copy";
import { applyWhatsAppAutomationDelivery } from "./whatsapp-automation-meta-storage";
import { compileMetaTemplate, templateIntentFingerprint, type MetaTemplateSnapshot } from "./atencion-meta-templates";
import { reconcileAttentionBusinessReads } from "./atencion-team-read";
import { attentionMetaFailureMessage } from "./atencion-meta-error-messages";
import { isMetaPhoneRecipient, isMetaBusinessUserId, isMetaRecipient, metaRecipientPhone } from "./atencion-meta-identity";

export type MetaReplyAttachment = {
  kind: "image" | "audio" | "video" | "document" | "sticker";
  mimeType: string; fileName: string | null; sha256: string; size: number;
};
type StoredAttachment = { kind: MetaReplyAttachment["kind"]; mediaId: string; mimeType: string; fileName: string | null; sha256?: string };
type MessageSource = { id: string; conversationId: string; direction: "inbound" | "outbound"; text: string; presentationText?:string|null; author: string | null;
  metaWamid: string | null; metaPhoneNumberId: string | null; attachment: StoredAttachment | null; deliveryStatus: AttentionMessage["deliveryStatus"] | null };
type MessageContext = { reply?: { messageId: string; wamid: string; quote: NonNullable<AttentionMessage["replyTo"]> };
  forward?: { conversationId: string; messageId: string; fingerprint: string } };
type ReplyInput = {requestId:string;version:number;text:string;attachment?:MetaReplyAttachment;template?:MetaTemplateSnapshot;
  replyToMessageId?:string;forwardConversationId?:string;forwardMessageId?:string;forwardFingerprint?:string};
const forwardFormats: Record<string, StoredAttachment["kind"]> = { "image/jpeg":"image", "image/png":"image", "image/webp":"sticker",
  "audio/aac":"audio", "audio/mp4":"audio", "audio/mpeg":"audio", "audio/amr":"audio", "audio/ogg":"audio",
  "video/mp4":"video", "video/3gpp":"video", "application/pdf":"document" };
function nativeSource(row: Pick<MessageSource,"metaPhoneNumberId"|"metaWamid"|"deliveryStatus">) {
  return row.metaPhoneNumberId === META_ATTENTION_LINE.phoneNumberId && typeof row.metaWamid === "string" && /^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(row.metaWamid)
    && !["queued","sending","failed","uncertain"].includes(row.deliveryStatus || "");
}
function displayMessageText(row:{text:string;presentationText?:string|null;direction?:'inbound'|'outbound'}){
  return row.direction!=='inbound'&&typeof row.presentationText==='string'&&row.presentationText.trim()?row.presentationText:row.text;
}
function forwardable(row: MessageSource) {
  const text=displayMessageText(row);
  return nativeSource(row) && (row.attachment ? forwardFormats[row.attachment.mimeType] === row.attachment.kind
    && /^\d{5,30}$/.test(row.attachment.mediaId) && text.length <= 1024
    && (!["audio","sticker"].includes(row.attachment.kind) || !text) : Boolean(text.trim()) && text.length <= 4096);
}
function sourceFingerprint(row: MessageSource) {
  return createHash("sha256").update(JSON.stringify({id:row.id,conversationId:row.conversationId,metaWamid:row.metaWamid,
    phoneNumberId:row.metaPhoneNumberId,text:displayMessageText(row),attachment:row.attachment})).digest("hex");
}
function quote(row: MessageSource): NonNullable<AttentionMessage["replyTo"]> {
  return {id:row.id,text:displayMessageText(row).slice(0,1000),author:row.author,
    ...(row.attachment?{attachment:{kind:row.attachment.kind,fileName:row.attachment.fileName}}:{})};
}
type MetaConversation = { id: string; name: string; phone: string | null; version: number; metaManaged: boolean; metaLastInboundAt: Date | string | null;
  channel: string; lastContactAt: Date | string | null; closedAt: Date | string | null; status: string; assigneeKey: string | null };
export type MetaReply = {
  id: string; conversationId: string; userId: number; actorKey: string; authorName: string; requestId: string;
  fingerprint: string; conversationVersion: number; phoneNumberId: string; wabaId: string; contactId: string;
  text: string; presentationText?:string|null; attachment: MetaReplyAttachment | null; uploadedMediaId: string | null;
  template?: MetaTemplateSnapshot | null;
  messageContext?: MessageContext | null;
  status: NonNullable<AttentionMessage["deliveryStatus"]>; messageId: string | null; wamid: string | null;
  leaseToken: string | null; leaseUntil: Date | string | null; sendStartedAt: Date | string | null;
  acceptedAt: Date | string | null; deliveryAt: Date | string | null; errorCode: string | null;
  createdAt: Date | string; updatedAt: Date | string; attempts: number;
};
export type AttentionMetaStorageOptions = { scope: MetaScope; sendingEnabled?: boolean; cutoverConfirmed?: boolean; now?: () => Date;
  onReminderOptOut?: (db: AttentionDb, input: {conversationId:string;message:MetaInboundMessage;scope:MetaScope;boundPhone?:string|null}) => Promise<void | boolean>;
  onPaymentReceiptRequested?: (db: AttentionDb, input: {conversationId:string;message:MetaInboundMessage;scope:MetaScope}) => Promise<void | boolean>;
  onWelcomePermission?: (db: AttentionDb, input: {conversationId:string;inboundId:string;message:MetaInboundMessage;scope:MetaScope}) => Promise<void | boolean>;
  onPaymentReceiptDelivery?: (db: AttentionDb, event: MetaDeliveryStatus, scope: MetaScope) => Promise<boolean>;
  beforeReplySend?: (db: AttentionDb, actor: AttentionActor, reply: MetaReply) => Promise<void> };
const transactionOptions = { isolationLevel: "ReadCommitted" as const, timeout: 30000, maxWait: 10000 };
const rank: Record<string, number> = { queued: 0, sending: 0, uncertain: 0, failed: 0, accepted: 1, sent: 2, delivered: 3, read: 4 };
const date = (value: Date | string) => new Date(value).toISOString();
const strictId = (value: unknown, max = 256) => {
  if (typeof value !== "string" || !value || value.length > max || !/^[A-Za-z0-9_.:+/=-]+$/.test(value)) throw new AttentionError("Identificador de Meta inválido.");
  return value;
};
const wamid = (value: unknown) => { const id = strictId(value, 512); if (!id.startsWith("wamid.")) throw new AttentionError("Identificador de mensaje inválido."); return id; };
function contactIdentity(id: unknown, phone: unknown, userId?: unknown) {
  if (!isMetaRecipient(id) || phone !== metaRecipientPhone(id)
    || (userId != null && !isMetaBusinessUserId(userId))
    || (isMetaBusinessUserId(id) && userId != null && userId !== id)) throw new AttentionError("La identidad del mensaje de WhatsApp no coincide.",403);
  return {id:id as string,phone:phone as string|null,aliases:[...new Set([id,...(userId ? [userId] : [])])] as string[]};
}
function incomingName(name: unknown, username: unknown, fallback: string) {
  const display=typeof name==="string"&&name.trim()?attentionText(name,160):null;
  const handle=typeof username==="string"&&/^@?[\p{L}\p{N}_.]{1,120}$/u.test(username)?`@${username.replace(/^@/,"")}`:null;
  if (!handle) return display||fallback;
  if (!display || display===handle || display===handle.slice(1)) return handle;
  return `${display.slice(0,Math.max(0,157-handle.length))} · ${handle}`;
}
function identityConflict(): never {
  console.warn("[attention-meta-identity]",JSON.stringify({code:"CONTACT_BINDING_CONFLICT"}));
  throw new AttentionError("Las identidades de WhatsApp corresponden a conversaciones diferentes. Requieren revisión antes de vincularlas.",409);
}
const safeCode = (value: unknown) => typeof value === "string" && /^[A-Z0-9_:-]{1,80}$/i.test(value) ? value : "META_DELIVERY_ERROR";
function timestamp(value: unknown) {
  if (typeof value !== "string" || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) throw new AttentionError("Fecha de Meta inválida.");
  return new Date(value).toISOString();
}
// The transport signature authenticates Meta. Bind each interactive action
// to the actual Sara prompt before importing its text as a customer command.
// A co-bound business-scoped alias can reply, never establish a new binding.
// An opaque-only contact can select its own menu, but cannot submit a phone-only Flow.
async function saraPromptMatches(db: AttentionDb, scope: MetaScope, conversationId: string | undefined,
  message: MetaInboundMessage, attemptId: string, expectedCopies: readonly string[]) {
  if (!conversationId || message.type !== "text" || message.media || !message.replyToId ||
    !/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(message.replyToId) ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(attemptId)) return false;
  const rows = await db.$queryRawUnsafe<{id:string}[]>(`SELECT o.id FROM "AttentionMetaOutbox" o
    JOIN "AttentionMessage" m ON m.id=o."messageId" AND m."conversationId"=o."conversationId"
    JOIN "AttentionConversation" c ON c.id=o."conversationId" AND c."metaManaged" AND c.channel='whatsapp'
    JOIN "AttentionMetaBinding" recipient ON recipient."conversationId"=c.id AND recipient."phoneNumberId"=o."phoneNumberId"
      AND recipient."wabaId"=o."wabaId" AND recipient."contactId"=o."contactId"
    JOIN "AttentionMetaBinding" sender ON sender."conversationId"=c.id AND sender."phoneNumberId"=o."phoneNumberId"
      AND sender."wabaId"=o."wabaId" AND sender."contactId"=$6
    WHERE o.id=$1::uuid AND o."conversationId"=$2::uuid AND o."phoneNumberId"=$3 AND o."wabaId"=$4
      AND o.wamid=$5 AND (
        (o."contactId" ~ '^573[0-9]{9}$' AND c.phone='+'||o."contactId"
          AND (sender."contactId"=o."contactId" OR sender."contactId" ~ '^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'))
        OR (NOT $9::boolean AND c.phone IS NULL AND o."contactId" ~ '^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'
          AND sender."contactId"=o."contactId"
          AND (SELECT count(*) FROM "AttentionMetaBinding" b WHERE b."conversationId"=c.id)=1
          AND NOT EXISTS(SELECT FROM "AttentionMetaBinding" b WHERE b."phoneNumberId"=o."phoneNumberId"
            AND b."contactId"=o."contactId" AND b."conversationId"<>c.id))
      )
      AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
      AND (o.status IN ('delivered','read') OR ($9::boolean AND o.status IN ('accepted','sent')))
      AND o."acceptedAt" BETWEEN o."sendStartedAt" AND $7::timestamptz+interval '1 second'
      AND o."sendStartedAt"<$7::timestamptz+interval '1 second'
      AND o.attachment IS NULL AND o.template IS NULL AND o.text=ANY($8::text[])
      AND m.direction='outbound' AND m."metaPhoneNumberId"=o."phoneNumberId" AND m.author=o."authorName"
      AND m."metaWamid"=o.wamid AND m."externalId"='meta:'||o.wamid AND m.text=o.text
      AND (NOT $9::boolean OR (o."sendStartedAt">clock_timestamp()-interval '5 minutes'
        AND NOT EXISTS(SELECT FROM "AttentionMessage" subsequent WHERE subsequent."conversationId"=c.id
          AND subsequent.id<>m.id AND (subsequent."sentAt">=m."sentAt" OR subsequent."replyToWamid"=o.wamid))))
      LIMIT 2`,
    attemptId,conversationId,scope.phoneNumberId,scope.wabaId,message.replyToId,message.from,message.timestamp,[...expectedCopies],message.saraYearAttemptId!==undefined);
  return rows.length===1;
}
export async function attentionMetaSchemaFeatures(db: AttentionDb, includeReceiptHistory = false) {
  const [row] = await db.$queryRawUnsafe<{ready: boolean; automation: boolean; requestedReceipts?: boolean; appliedReceipts?: boolean}[]>(`SELECT to_regclass('public."AttentionMetaBinding"') IS NOT NULL
    AND to_regclass('public."AttentionMetaOutbox"') IS NOT NULL AND to_regclass('public."AttentionMetaDelivery"') IS NOT NULL
    AND to_regclass('public."AttentionTeamReadState"') IS NOT NULL
    AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='AttentionMetaOutbox' AND column_name='messageContext' AND data_type='jsonb')
    AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='AttentionMessage' AND column_name='teamReadReply' AND data_type='boolean') AS ready,
    to_regclass('public."WhatsAppAutomationMetaOutbox"') IS NOT NULL AS automation
    ${includeReceiptHistory ? `,to_regclass('public."AttentionPaymentReceiptOutbox"') IS NOT NULL AS "requestedReceipts",
      (SELECT count(*)=2 FROM pg_attribute
        WHERE attrelid=to_regclass('public."PaymentAppliedReceipt"') AND attname IN ('conversationId','messageId')
          AND atttypid='uuid'::regtype AND attnum>0 AND NOT attisdropped) AS "appliedReceipts"` : ""}`);
  return { ready: row?.ready === true, automation: row?.automation === true,
    requestedReceipts: row?.requestedReceipts === true, appliedReceipts: row?.appliedReceipts === true };
}
export async function attentionMetaSchemaReady(db: AttentionDb) {
  return (await attentionMetaSchemaFeatures(db)).ready;
}
async function systemAudit(db: AttentionDb, action: string, conversationId: string | null, metadata: object = {}) {
  await db.$queryRawUnsafe(`INSERT INTO "AttentionAudit"("conversationId","actorKind","actorKey",action,metadata)
    VALUES($1::uuid,'system','SYSTEM_META',$2,$3::jsonb) RETURNING id`, conversationId, action, JSON.stringify(metadata));
}
type DocumentEdit = {text:string;replyToId:string|null;corrected:boolean};
// Store the correction as a distinct, ordered inbound event. The original
// stays available for the CRM and for auditing previous decisions.
async function resolveDocumentEdit(db:AttentionDb,scope:MetaScope,conversationId:string,bound:boolean,message:MetaInboundMessage,sentAt:string):Promise<DocumentEdit|null>{
  const pending:DocumentEdit={text:META_DOCUMENT_EDIT_PENDING,replyToId:null,corrected:false};
  const edit=message.messageEdit;
  if(!bound||!edit?.originalMessageId)return pending;
  const originalId=wamid(edit.originalMessageId);
  // Compare the signed UTC event time against PostgreSQL's actual epoch. A
  // driver's timestamp-to-Date conversion can translate the original through
  // the server timezone and erroneously reject a fresh edit in Colombia.
  const [original]=await db.$queryRawUnsafe<{text:string;sentAtMs:bigint|number|string}[]>(`SELECT text,(extract(epoch FROM "sentAt")*1000)::bigint AS "sentAtMs" FROM "AttentionMessage" WHERE "conversationId"=$1::uuid
    AND "metaPhoneNumberId"=$2 AND "metaWamid"=$3 AND "externalId"='meta:'||$3 AND direction='inbound'
    AND (attachment IS NULL OR attachment='null'::jsonb)`,conversationId,scope.phoneNumberId,originalId);
  if(!original)return pending;
  const originalTime=Number(original.sentAtMs), editTime=Date.parse(sentAt);
  if(!Number.isSafeInteger(originalTime)||editTime<originalTime||editTime-originalTime>15*60_000)return pending;
  const linked={...pending,replyToId:originalId};
  const [prior]=await db.$queryRawUnsafe<{latest:bigint|number|string|null}[]>(`SELECT (extract(epoch FROM max("sentAt"))*1000)::bigint AS latest FROM "AttentionMessage"
    WHERE "conversationId"=$1::uuid AND "metaPhoneNumberId"=$2 AND direction='inbound' AND "replyToWamid"=$3
      AND (text=$4 OR left(text,length($5::text))=$5::text)`,conversationId,scope.phoneNumberId,originalId,META_DOCUMENT_EDIT_PENDING,META_DOCUMENT_EDIT_PREFIX);
  // Replayed older revisions cannot replace a newer correction. When two
  // different edits have the same provider timestamp, ask for confirmation.
  const priorTime=prior?.latest==null?-Infinity:Number(prior.latest);
  if(prior?.latest!=null&&!Number.isSafeInteger(priorTime))return linked;
  if(editTime<priorTime)return null;
  if(editTime===priorTime||!metaEditDocument(original.text)||!edit.correctedDocument)return linked;
  const [intervening]=await db.$queryRawUnsafe<{present:boolean}[]>(`SELECT EXISTS(SELECT FROM "AttentionMessage" m
    WHERE m."conversationId"=$1::uuid AND m."metaPhoneNumberId"=$2 AND m.direction='inbound' AND m."metaWamid"<>$3
      AND m."replyToWamid" IS DISTINCT FROM $3 AND m."sentAt" BETWEEN to_timestamp($4::double precision / 1000) AND $5::timestamptz
      AND (trim(m.text)~'^[0-9]{5,12}$' OR trim(m.text)~*'^(cc|c[eé]dula)[[:blank:]]*:?([[:blank:]]|[0-9])' OR m.text=$6)) AS present`,
      conversationId,scope.phoneNumberId,originalId,originalTime,sentAt,META_DOCUMENT_EDIT_PENDING);
  if(intervening?.present)return linked;
  return {text:META_DOCUMENT_EDIT_PREFIX+edit.correctedDocument,replyToId:originalId,corrected:true};
}
async function userAudit(db: AttentionDb, actor: AttentionActor, action: string, conversationId: string, metadata: object = {}) {
  await db.$queryRawUnsafe(`INSERT INTO "AttentionAudit"("conversationId","userId","actorKey",action,metadata)
    VALUES($1::uuid,$2,$3,$4,$5::jsonb) RETURNING id`, conversationId, actor.userId, actor.key, action, JSON.stringify(metadata));
}
async function assertActor(db: AttentionDb, actor: AttentionActor) {
  assertAttentionActor(actor);
  const [row] = await db.$queryRawUnsafe<{role: string}[]>(`SELECT upper(trim(r.nombre)) AS role FROM "Usuario" u
    JOIN "Rol" r ON r.id=u."rolId" JOIN "Sede" s ON s.id=u."sedeId" JOIN "Aliado" a ON a.id=s."aliadoId"
    WHERE u.id=$1 AND u.activo=true AND s.activa=true AND a.activo=true AND upper(trim(a.codigo))='FINSERPAY'
    AND u."sedeId"=$2 AND s."aliadoId"=$3 FOR SHARE OF u,r,s,a`, actor.userId, actor.sedeId, actor.aliadoId);
  if (row?.role !== (actor.central ? "ADMIN" : "ANALISTA_APROBACION")) throw new AttentionError("La cuenta de atención ya no está autorizada.", 403);
}
async function scopedConversation(db: AttentionDb, actor: AttentionActor, id: string, actorLocked = false) {
  // actorLocked is used only by lockConversations after locking this actor's
  // current user/role/branch rows in the same transaction.
  if (!actorLocked) await assertActor(db, actor);
  const [row] = await db.$queryRawUnsafe<MetaConversation[]>(`SELECT * FROM "AttentionConversation" c WHERE c.id=$1::uuid
    AND ($2::boolean OR (c."assigneeUserId"=$3 AND c."assigneeKey"=$4 AND c."assigneeSellerId" IS NULL)) FOR UPDATE`, attentionUuid(id), actor.central, actor.userId, actor.key);
  if (!row) throw new AttentionError("Conversación no encontrada o no autorizada.", 404);
  return row;
}
type HistoryTemplate = NonNullable<AttentionMessage["template"]>;
type HistoryTemplateSnapshot = { kind: "manual" | "automation"; metadata: unknown };

function jsonObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function historyTemplate(text: string, source: HistoryTemplateSnapshot): HistoryTemplate | null {
  const metadata = jsonObject(source.metadata);
  const definition = source.kind === "manual" ? jsonObject(metadata?.definition) : metadata;
  if (!definition || typeof definition.body !== "string" || !definition.body.trim() ||
    !Array.isArray(definition.buttons) || definition.buttons.length > 10 ||
    (definition.footer != null && typeof definition.footer !== "string")) return null;

  const footer = typeof definition.footer === "string" ? definition.footer : null;
  const parameters = jsonObject(metadata?.parameters);
  const buttons: string[] = [];
  const renderedButtons: string[] = [];
  for (const [index, raw] of definition.buttons.entries()) {
    let label: string;
    let rendered: string;
    if (source.kind === "manual") {
      const button = jsonObject(raw);
      if (!button || typeof button.text !== "string") return null;
      label = button.text;
      const parameter = parameters?.[`button:${index}`];
      rendered = typeof button.url === "string" && button.url
        ? `${label}: ${button.url.replace("{{1}}", typeof parameter === "string" ? parameter : "{{1}}")}`
        : label;
    } else {
      if (typeof raw !== "string") return null;
      rendered = raw;
      label = raw.replace(/: https?:\/\/\S+$/i, "");
    }
    if (!label.trim() || label.length > 80 || /[\r\n]/.test(label) || /^https?:\/\//i.test(label)) return null;
    buttons.push(label);
    renderedButtons.push(rendered);
  }

  // Preserve the stored personalization and formatting. Only separate a footer and
  // button suffix that matches the snapshot recorded for this exact message.
  const suffix = [footer, ...renderedButtons].filter(Boolean).join("\n");
  if (suffix && !text.endsWith(`\n${suffix}`)) return null;
  const body = suffix ? text.slice(0, -suffix.length - 1) : text;
  return body.trim() ? { body, footer: footer || null, buttons } : null;
}

export async function attentionMetaHistoryTemplates(db: AttentionDb, conversationId: string, messageIds: string[], automation: boolean) {
  const rows = await db.$queryRawUnsafe<(HistoryTemplateSnapshot & { messageId: string })[]>(`
    SELECT o."messageId",'manual' AS kind,to_jsonb(o)->'template' AS metadata
    FROM "AttentionMetaOutbox" o JOIN "AttentionMessage" m ON m.id=o."messageId"
    WHERE o."conversationId"=$1::uuid AND m."conversationId"=o."conversationId" AND m."metaPhoneNumberId"=o."phoneNumberId"
      AND o."messageId"=ANY($2::uuid[]) AND jsonb_typeof(to_jsonb(o)->'template')='object'
    ${automation ? `UNION ALL
    SELECT o."messageId",'automation' AS kind,to_jsonb(o)->'templateMetadata' AS metadata
    FROM "WhatsAppAutomationMetaOutbox" o JOIN "AttentionMessage" m ON m.id=o."messageId"
    WHERE o."conversationId"=$1::uuid AND m."conversationId"=o."conversationId" AND m."metaPhoneNumberId"=o."phoneNumberId"
      AND o."messageId"=ANY($2::uuid[]) AND jsonb_typeof(to_jsonb(o)->'templateMetadata')='object'` : ""}`,
    conversationId,messageIds);
  const templates = new Map<string, HistoryTemplateSnapshot>();
  const ambiguous = new Set<string>();
  for (const { messageId, kind, metadata } of rows) {
    if (templates.has(messageId)) ambiguous.add(messageId);
    templates.set(messageId, { kind, metadata });
  }
  for (const id of ambiguous) templates.delete(id);
  return templates;
}

export function attentionMetaMessage(row: {id: string; conversationId: string; direction: "inbound" | "outbound"; text: string; presentationText?:string|null;
  sentAt: Date | string; author: string | null; attachment?: StoredAttachment | null; deliveryStatus?: AttentionMessage["deliveryStatus"] | null;
  metaWamid?: string | null; metaPhoneNumberId?: string | null; replyToWamid?: string | null; quotedMessage?: MessageSource | null; forwarded?: boolean; system?: boolean},
  snapshot?: HistoryTemplateSnapshot): AttentionMessage {
  const template = row.direction === "outbound" && snapshot ? historyTemplate(row.text, snapshot) : null;
  return { id: row.id, direction: row.direction, text: displayMessageText(row), sentAt: date(row.sentAt), author: row.author,
    ...(row.direction === "outbound" && row.system === true ? { system: true as const } : {}),
    ...(template ? { template } : {}),
    canReplyTo: nativeSource({...row,metaWamid:row.metaWamid??null,metaPhoneNumberId:row.metaPhoneNumberId??null,deliveryStatus:row.deliveryStatus??null}),
    canForward: forwardable({...row,metaWamid:row.metaWamid??null,metaPhoneNumberId:row.metaPhoneNumberId??null,attachment:row.attachment??null,deliveryStatus:row.deliveryStatus??null}),
    ...(row.forwarded ? {forwarded:true}:{}),
    ...(row.replyToWamid ? {replyTo:row.quotedMessage?quote(row.quotedMessage):{id:null,text:"Mensaje original no disponible",author:null}}:{}),
    ...(row.deliveryStatus ? { deliveryStatus: row.deliveryStatus } : {}),
    ...(row.attachment ? { attachment: { id: row.id, kind: row.attachment.kind, mimeType: row.attachment.mimeType,
      fileName: row.attachment.fileName, url: `/api/atencion/${row.conversationId}/messages/${row.id}/media` } } : {}) };
}
export function attentionMetaReplyMessage(row: MetaReply): AttentionMessage {
  const template = row.template ? historyTemplate(row.text, { kind: "manual", metadata: row.template }) : null;
  return { id: row.messageId || row.id, direction: "outbound", text: displayMessageText(row), sentAt: date(row.acceptedAt || row.createdAt), author: row.authorName,
    ...(template ? { template } : {}),
    deliveryStatus: row.status, deliveryError: row.status === "failed" ? attentionMetaFailureMessage(row.errorCode) : row.status === "uncertain" ? "El envío está pendiente de confirmación. No lo reenvíes." : null,
    ...(row.messageContext?.reply?{replyTo:row.messageContext.reply.quote}:{}),
    ...(row.messageContext?.forward?{forwarded:true}:{}),
    ...(row.attachment ? { attachment: { id: row.messageId || row.id, kind: row.attachment.kind, mimeType: row.attachment.mimeType,
      fileName: row.attachment.fileName, url: row.messageId ? `/api/atencion/${row.conversationId}/messages/${row.messageId}/media` : null } } : {}) };
}
export async function attentionMetaPendingMessages(db: AttentionDb, conversationId: string): Promise<AttentionMessage[]> {
  const rows = await db.$queryRawUnsafe<MetaReply[]>(`SELECT * FROM "AttentionMetaOutbox" WHERE "conversationId"=$1::uuid AND "messageId" IS NULL ORDER BY "createdAt" DESC,id DESC LIMIT 100`, conversationId);
  return rows.reverse().map(attentionMetaReplyMessage);
}
function attachmentInput(input?: MetaReplyAttachment) {
  if (!input) return null;
  if (!["image","audio","video","document","sticker"].includes(input.kind) || typeof input.mimeType !== "string" || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(input.mimeType)
    || !Number.isSafeInteger(input.size) || input.size <= 0 || input.size > 100 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(input.sha256)) throw new AttentionError("Adjunto inválido.");
  return { kind: input.kind, mimeType: input.mimeType.toLowerCase(), fileName: input.fileName ? attentionText(input.fileName, 240) : null, sha256: input.sha256.toLowerCase(), size: input.size };
}
function statusAfter(current: string, incoming: string) {
  if (incoming === "failed") return (rank[current] ?? 0) < 3 ? "failed" : current;
  return (rank[incoming] ?? 0) > (rank[current] ?? 0) ? incoming : current;
}

/** No network calls. The route verifies webhook signatures; the configured scope is checked again here. */
export function createAttentionMetaStore(database: AttentionDatabase, options: AttentionMetaStorageOptions) {
  const scope = { phoneNumberId: strictId(options.scope.phoneNumberId), wabaId: strictId(options.scope.wabaId) };
  const now = options.now ?? (() => new Date());
  const transact = <T>(fn: (db: AttentionDb) => Promise<T>) => database.$transaction(async db => {
    if (!await attentionMetaSchemaReady(db)) throw new AttentionError("La preparación de Meta está pendiente.", 503);
    return fn(db);
  }, transactionOptions);
  async function lockConversations(db: AttentionDb, actor: AttentionActor, ids: string[]) {
    const rows=new Map<string,MetaConversation>();
    await assertActor(db,actor);
    for(const id of [...new Set(ids.map(value=>attentionUuid(value)))].sort())rows.set(id,await scopedConversation(db,actor,id,true));
    return rows;
  }
  async function source(db:AttentionDb,actor:AttentionActor,conversationId:string,messageId:string,forward=false,lockedConversation?:MetaConversation) {
    // Reuse only a scoped FOR UPDATE row obtained by this transaction. Every
    // new transaction (including pre-POST) still revalidates the actor and scope.
    const conversation=lockedConversation?.id===conversationId?lockedConversation:await scopedConversation(db,actor,conversationId);
    if(conversation.channel!=="whatsapp"||!conversation.metaManaged)throw new AttentionError("El mensaje no pertenece al canal de WhatsApp configurado.",409);
    await binding(db,conversationId);
    const [row]=await db.$queryRawUnsafe<MessageSource[]>(`SELECT id,"conversationId",direction,text,author,"metaWamid","metaPhoneNumberId",attachment,"deliveryStatus",to_jsonb("AttentionMessage")->>'presentationText' AS "presentationText"
      FROM "AttentionMessage" WHERE id=$1::uuid AND "conversationId"=$2::uuid FOR SHARE`,attentionUuid(messageId),conversationId);
    if(!row||!nativeSource(row))throw new AttentionError("Este mensaje no está disponible para responder o reenviar por WhatsApp.",409);
    if(forward&&!forwardable(row))throw new AttentionError("Este tipo de mensaje no se puede reenviar desde el CRM.",409);
    return row;
  }
  function messaging(row: MetaConversation) {
    const expiresAt = row.metaLastInboundAt ? new Date(new Date(row.metaLastInboundAt).getTime() + 24 * 3600000) : null;
    const reason = !row.metaManaged ? "Esta conversación todavía no está conectada a Meta."
      : !options.sendingEnabled || !options.cutoverConfirmed ? "El envío está pendiente de validar Meta y el control de la IA."
        : !expiresAt ? "Aún no se ha recibido un mensaje del cliente que habilite la ventana de respuesta de 24 horas."
          : expiresAt.getTime() <= now().getTime() ? "La ventana de respuesta de 24 horas está cerrada." : null;
    return { windowExpiresAt: expiresAt?.toISOString() ?? null, canReply: reason === null, reason };
  }
  async function binding(db: AttentionDb, conversationId: string) {
    const rows = await db.$queryRawUnsafe<{contactId: string;phone:string|null}[]>(`SELECT b."contactId",c.phone FROM "AttentionMetaBinding" b
      JOIN "AttentionConversation" c ON c.id=b."conversationId" WHERE b."conversationId"=$1::uuid
      AND b."phoneNumberId"=$2 AND b."wabaId"=$3 ORDER BY b.id`,conversationId,scope.phoneNumberId,scope.wabaId);
    const phone=rows[0]?.phone;
    const eligible=rows.filter(row=>phone!==null&&phone!==undefined?isMetaPhoneRecipient(row.contactId)&&metaRecipientPhone(row.contactId)===phone:isMetaBusinessUserId(row.contactId));
    if (eligible.length!==1) throw new AttentionError("La conversación no tiene un destinatario de Meta único y verificable.",409);
    return {contactId:eligible[0].contactId};
  }
  async function recipientMatches(db:AttentionDb,conversationId:string,expected:string,event:Pick<MetaDeliveryStatus,"recipient"|"userId">){
    if(!isMetaRecipient(expected)||!isMetaRecipient(event.recipient)||(event.userId!=null&&!isMetaBusinessUserId(event.userId)))return false;
    const identifiers=[...new Set([expected,event.recipient,...(event.userId?[event.userId]:[])])];
    const rows=await db.$queryRawUnsafe<{contactId:string;conversationId:string;wabaId:string}[]>(`SELECT "contactId","conversationId","wabaId" FROM "AttentionMetaBinding"
      WHERE "phoneNumberId"=$1 AND "contactId"=ANY($2::text[])`,scope.phoneNumberId,identifiers);
    if(rows.some(row=>row.wabaId!==scope.wabaId||row.conversationId!==conversationId))return false;
    const bound=new Set(rows.map(row=>row.contactId));
    return bound.has(expected)&&(bound.has(event.recipient)||Boolean(event.userId&&bound.has(event.userId)));
  }
  async function templateCapability(db: AttentionDb, conversation: MetaConversation, createBinding=false) {
    const [schema]=await db.$queryRawUnsafe<{ready:boolean}[]>(`SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='AttentionMetaOutbox' AND column_name='template' AND data_type='jsonb') AS ready`);
    if(!schema?.ready)throw new AttentionError("La preparación del envío de plantillas está pendiente.",503);
    let reason: string|null = !options.sendingEnabled || !options.cutoverConfirmed ? "El envío está pendiente de validar Meta y el control de la IA." : null;
    if(conversation.channel!=="whatsapp"||!/^\+[1-9]\d{6,14}$/.test(conversation.phone||""))reason="Este chat no tiene un destinatario de WhatsApp verificable.";
    const contactId=conversation.phone?.slice(1)||"";
    const bindings=await db.$queryRawUnsafe<{conversationId:string;phoneNumberId:string;wabaId:string;contactId:string}[]>(`SELECT "conversationId","phoneNumberId","wabaId","contactId" FROM "AttentionMetaBinding"
      WHERE "conversationId"=$1::uuid OR ("phoneNumberId"=$2 AND "contactId"=$3)`,conversation.id,scope.phoneNumberId,contactId);
    if(bindings.some(b=>b.conversationId!==conversation.id||b.phoneNumberId!==scope.phoneNumberId||b.wabaId!==scope.wabaId||!isMetaRecipient(b.contactId)
      ||(isMetaPhoneRecipient(b.contactId)&&b.contactId!==contactId)))reason="El vínculo de WhatsApp no coincide de forma única con este contacto.";
    const requiresBindingConfirmation=!bindings.some(b=>b.contactId===contactId&&b.conversationId===conversation.id&&b.phoneNumberId===scope.phoneNumberId&&b.wabaId===scope.wabaId);
    if(requiresBindingConfirmation && conversation.channel==='whatsapp' && /^\+[1-9]\d{6,14}$/.test(conversation.phone||"")){
      const matches=await db.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "AttentionConversation" WHERE channel='whatsapp' AND phone=$1 ORDER BY id LIMIT 2`,conversation.phone);
      if(matches.length!==1||matches[0].id!==conversation.id)reason="Hay varias conversaciones para este teléfono. Revisa la identidad antes de enviar.";
    }
    if(createBinding){
      if(reason)throw new AttentionError(reason,409);
      if(requiresBindingConfirmation){
        await db.$queryRawUnsafe(`INSERT INTO "AttentionMetaBinding"(id,"conversationId","phoneNumberId","wabaId","contactId") VALUES($1::uuid,$2::uuid,$3,$4,$5) RETURNING id`,randomUUID(),conversation.id,scope.phoneNumberId,scope.wabaId,contactId);
        await db.$queryRawUnsafe(`UPDATE "AttentionConversation" SET "metaManaged"=true WHERE id=$1::uuid RETURNING id`,conversation.id);
        await systemAudit(db,"META_TEMPLATE_CONTACT_LINKED",conversation.id);
      }
    }
    return {canSend:reason===null,reason,conversationVersion:conversation.version,requiresBindingConfirmation,contactId};
  }
  async function reply(db: AttentionDb, actor: AttentionActor, conversationId: string, requestId: string, lockedConversation?:MetaConversation) {
    if(lockedConversation?.id!==conversationId)await scopedConversation(db, actor, conversationId);
    const [row] = await db.$queryRawUnsafe<MetaReply[]>(`SELECT * FROM "AttentionMetaOutbox" WHERE "actorKey"=$1 AND "requestId"=$2::uuid FOR UPDATE`, actor.key, attentionUuid(requestId));
    if (row && row.conversationId !== conversationId) throw new AttentionError("La solicitud pertenece a otra conversación.", 409);
    if (row && (row.phoneNumberId !== scope.phoneNumberId || row.wabaId !== scope.wabaId)) throw new AttentionError("El canal configurado cambió.", 409);
    return row ?? null;
  }
  async function ownedReply(db: AttentionDb, actor: AttentionActor, id: string, leaseToken: string) {
    const [location] = await db.$queryRawUnsafe<{conversationId: string;messageContext:MessageContext|null}[]>(`SELECT "conversationId","messageContext" FROM "AttentionMetaOutbox" WHERE id=$1::uuid`, attentionUuid(id));
    if (!location) throw new AttentionError("Envío no encontrado.", 404);
    const conversations=await lockConversations(db,actor,[location.conversationId,...(location.messageContext?.forward?[location.messageContext.forward.conversationId]:[])]);
    const conversation = conversations.get(location.conversationId)!;
    const [row] = await db.$queryRawUnsafe<MetaReply[]>(`SELECT * FROM "AttentionMetaOutbox" WHERE id=$1::uuid FOR UPDATE`, id);
    if (row.actorKey !== actor.key || row.userId !== actor.userId) throw new AttentionError("El envío pertenece a otro usuario.", 403);
    if (row.phoneNumberId !== scope.phoneNumberId || row.wabaId !== scope.wabaId || row.leaseToken !== attentionUuid(leaseToken)
      || !row.leaseUntil || new Date(row.leaseUntil) <= now()) throw new AttentionError("La reserva del envío venció.", 409);
    return { row, conversation, conversations };
  }
  // Every writer locks the conversation before its outbox row, including webhooks.
  async function systemReply(db: AttentionDb, id: string) {
    const [location] = await db.$queryRawUnsafe<{conversationId:string}[]>(`SELECT "conversationId" FROM "AttentionMetaOutbox" WHERE id=$1::uuid AND "phoneNumberId"=$2 AND "wabaId"=$3`, attentionUuid(id), scope.phoneNumberId, scope.wabaId);
    if (!location) throw new AttentionError("Envío no encontrado.",404);
    await db.$queryRawUnsafe(`SELECT id FROM "AttentionConversation" WHERE id=$1::uuid FOR UPDATE`, location.conversationId);
    return (await db.$queryRawUnsafe<MetaReply[]>(`SELECT * FROM "AttentionMetaOutbox" WHERE id=$1::uuid FOR UPDATE`,id))[0];
  }
  async function accepted(db: AttentionDb, row: MetaReply, providerId: string) {
    const messageId = row.messageId || randomUUID();
    if (row.wamid && row.wamid !== providerId) throw new AttentionError("El envío tiene otra confirmación de Meta.", 409);
    if (!row.sendStartedAt) throw new AttentionError("El envío todavía no fue iniciado.", 409);
    const attachment = row.attachment && row.uploadedMediaId ? { ...row.attachment, mediaId: row.uploadedMediaId } : null;
    if (!row.messageId) {
      await db.$queryRawUnsafe(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId",attachment,"deliveryStatus","replyToWamid")
        VALUES($1::uuid,$2::uuid,$3,'outbound',$4,$5::timestamptz,$6,$7,$8,$9::jsonb,'accepted',$10) RETURNING id`,
      messageId, row.conversationId, `meta:${providerId}`, row.text, row.sendStartedAt, row.authorName, providerId, row.phoneNumberId, JSON.stringify(attachment),row.messageContext?.reply?.wamid??null);
      await db.$queryRawUnsafe(`UPDATE "AttentionConversation" SET "lastContactAt"=GREATEST("lastContactAt",$2::timestamptz),"updatedAt"=now(),version=version+1 WHERE id=$1::uuid RETURNING id`, row.conversationId, row.sendStartedAt);
    }
    const [updated] = await db.$queryRawUnsafe<MetaReply[]>(`UPDATE "AttentionMetaOutbox" SET "messageId"=$2::uuid,wamid=$3,
      status=CASE WHEN status IN ('queued','sending','uncertain') THEN 'accepted' ELSE status END,"acceptedAt"=COALESCE("acceptedAt",now()),
      "leaseToken"=NULL,"leaseUntil"=NULL,"errorCode"=NULL,"updatedAt"=now() WHERE id=$1::uuid RETURNING *`, row.id, messageId, providerId);
    return updated;
  }
  async function applyDelivery(db: AttentionDb, event: MetaDeliveryStatus) {
    const candidates = await db.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "AttentionMetaOutbox" WHERE "phoneNumberId"=$1 AND "wabaId"=$2
      AND (wamid=$3 OR ($4::uuid IS NOT NULL AND id=$4::uuid)) ORDER BY id LIMIT 2`, scope.phoneNumberId, scope.wabaId, event.id, event.requestId ?? null);
    if(candidates.length !== 1) return false;
    let outbox = await systemReply(db,candidates[0].id);
    if (!outbox.sendStartedAt || !await recipientMatches(db,outbox.conversationId,outbox.contactId,event)) return false;
    if (outbox.wamid && outbox.wamid !== event.id) return false;
    if (!outbox.messageId) outbox = await accepted(db, outbox, event.id);
    // A replayed pre-failure "sent" receipt cannot revive a confirmed failure.
    // Actual delivery/read evidence is stronger and may still advance it.
    if(outbox.status==='failed' && event.status==='sent' && outbox.deliveryAt && new Date(event.timestamp)<=new Date(outbox.deliveryAt))return false;
    const staleFailure = event.status === "failed" && outbox.deliveryAt && new Date(event.timestamp) < new Date(outbox.deliveryAt);
    const next = staleFailure ? outbox.status : statusAfter(outbox.status, event.status);
    // A later receipt may improve delivery even when webhook arrival order differs.
    if (next === outbox.status && outbox.deliveryAt && new Date(outbox.deliveryAt) >= new Date(event.timestamp)) return false;
    const errorCode = next === "failed" ? safeCode(event.errorCodes?.[0]?.toString()) : null;
    await db.$queryRawUnsafe(`UPDATE "AttentionMetaOutbox" SET status=$2,"deliveryAt"=GREATEST("deliveryAt",$3::timestamptz),"errorCode"=$4,"updatedAt"=now() WHERE id=$1::uuid RETURNING id`, outbox.id, next, event.timestamp, errorCode);
    await db.$queryRawUnsafe(`UPDATE "AttentionMessage" SET "deliveryStatus"=$2,"deliveryAt"=GREATEST("deliveryAt",$3::timestamptz) WHERE id=$1::uuid RETURNING id`, outbox.messageId, next, event.timestamp);
    await systemAudit(db, "META_DELIVERY_UPDATED", outbox.conversationId, { outboxId: outbox.id, status: next });
    return true;
  }
  // Business-app echoes have no CRM sending intent. Receipts can advance only an
  // already imported echo for the same business channel and exact recipient.
  async function applyEchoDelivery(db: AttentionDb, event: MetaDeliveryStatus) {
    if (event.requestId) return false;
    const recipients=[...new Set([event.recipient,...(event.userId?[event.userId]:[])])].filter(isMetaRecipient);
    if(!recipients.length)return false;
    const [location] = await db.$queryRawUnsafe<{id: string; conversationId: string;contactId:string}[]>(`SELECT m.id,m."conversationId",b."contactId" FROM "AttentionMessage" m
      JOIN "AttentionMetaBinding" b ON b."conversationId"=m."conversationId" AND b."phoneNumberId"=m."metaPhoneNumberId"
      WHERE m."metaPhoneNumberId"=$1 AND m."metaWamid"=$2 AND m.direction='outbound' AND m.author='WhatsApp Business'
      AND b."wabaId"=$3 AND b."contactId"=ANY($4::text[])`,scope.phoneNumberId,event.id,scope.wabaId,recipients);
    if (!location || !await recipientMatches(db,location.conversationId,location.contactId,event)) return false;
    await db.$queryRawUnsafe(`SELECT id FROM "AttentionConversation" WHERE id=$1::uuid FOR UPDATE`,location.conversationId);
    const [message] = await db.$queryRawUnsafe<{deliveryStatus: string; deliveryAt: Date | string | null}[]>(`SELECT "deliveryStatus","deliveryAt" FROM "AttentionMessage" WHERE id=$1::uuid FOR UPDATE`,location.id);
    const older = message.deliveryAt && new Date(event.timestamp) <= new Date(message.deliveryAt);
    if (message.deliveryStatus === "failed" && event.status === "sent" && older) return false;
    const staleFailure = event.status === "failed" && message.deliveryAt && new Date(event.timestamp) < new Date(message.deliveryAt);
    const next = staleFailure ? message.deliveryStatus : statusAfter(message.deliveryStatus,event.status);
    if (next === message.deliveryStatus && older) return false;
    await db.$queryRawUnsafe(`UPDATE "AttentionMessage" SET "deliveryStatus"=$2,"deliveryAt"=GREATEST("deliveryAt",$3::timestamptz) WHERE id=$1::uuid RETURNING id`,location.id,next,event.timestamp);
    await systemAudit(db,"META_ECHO_DELIVERY_UPDATED",location.conversationId,{messageId:location.id,status:next});
    return true;
  }
  async function applyAutomationDelivery(db:AttentionDb,event:MetaDeliveryStatus){
    if(isMetaPhoneRecipient(event.recipient)&&!event.userId)return applyWhatsAppAutomationDelivery(db,scope,event);
    const [ready]=await db.$queryRawUnsafe<{ready:boolean}[]>(`SELECT to_regclass('public."WhatsAppAutomationMetaOutbox"') IS NOT NULL AS ready`);
    if(!ready?.ready)return false;
    const rows=await db.$queryRawUnsafe<{conversationId:string;contactId:string;phone:string|null}[]>(`SELECT o."conversationId",o."contactId",c.phone FROM "WhatsAppAutomationMetaOutbox" o
      JOIN "AttentionConversation" c ON c.id=o."conversationId" WHERE o."phoneNumberId"=$1 AND o."wabaId"=$2 AND (o.wamid=$3 OR ($4::uuid IS NOT NULL AND o.id=$4::uuid)) LIMIT 2`,scope.phoneNumberId,scope.wabaId,event.id,event.requestId??null);
    const row=rows[0];
    if(rows.length!==1||!row||!isMetaPhoneRecipient(row.contactId)||row.phone!==metaRecipientPhone(row.contactId)
      ||!await recipientMatches(db,row.conversationId,row.contactId,event))return false;
    return applyWhatsAppAutomationDelivery(db,scope,{...event,recipient:row.contactId});
  }
  async function replayContactDeliveries(db:AttentionDb,conversationId:string){
    const [automation]=await db.$queryRawUnsafe<{ready:boolean}[]>(`SELECT to_regclass('public."WhatsAppAutomationMetaOutbox"') IS NOT NULL AS ready`);
    const automationClause=automation?.ready?`OR EXISTS(SELECT 1 FROM "WhatsAppAutomationMetaOutbox" a WHERE a."conversationId"=$3::uuid AND a."phoneNumberId"=$1 AND a."wabaId"=$2 AND (a.wamid=d.wamid OR a.id=d."requestId"))`:"";
    const receipts=await db.$queryRawUnsafe<{id:string;recipient:string;timestamp:Date|string;status:MetaDeliveryStatus["status"];errorCode:string|null;requestId:string|null}[]>(`SELECT d.wamid AS id,d.recipient,d."eventAt" AS timestamp,d.status,d."errorCode",d."requestId"
      FROM "AttentionMetaDelivery" d WHERE d."phoneNumberId"=$1 AND d."wabaId"=$2 AND (
        EXISTS(SELECT 1 FROM "AttentionMetaOutbox" o WHERE o."conversationId"=$3::uuid AND o."phoneNumberId"=$1 AND o."wabaId"=$2 AND (o.wamid=d.wamid OR o.id=d."requestId"))
        OR EXISTS(SELECT 1 FROM "AttentionMessage" m WHERE m."conversationId"=$3::uuid AND m."metaPhoneNumberId"=$1 AND m."metaWamid"=d.wamid AND m.author='WhatsApp Business') ${automationClause})
      ORDER BY d."eventAt" DESC,d.id DESC LIMIT 200`,scope.phoneNumberId,scope.wabaId,conversationId);
    let applied=0;
    for(const row of receipts.reverse()){
      const event={...row,timestamp:date(row.timestamp),errorCodes:row.errorCode?[Number(row.errorCode)]:[],requestId:row.requestId??undefined};
      if(await applyDelivery(db,event)||await applyAutomationDelivery(db,event)||await options.onPaymentReceiptDelivery?.(db,event,scope)||await applyEchoDelivery(db,event))applied++;
    }
    return applied;
  }
  async function recoverExpired(db: AttentionDb,row:MetaReply) {
    const expires = row.leaseUntil ? new Date(row.leaseUntil).getTime() : new Date(row.createdAt).getTime()+120000;
    if(expires>now().getTime() || !['queued','sending'].includes(row.status))return row;
    const uncertain = row.status==='sending' || Boolean(row.sendStartedAt);
    const [updated]=await db.$queryRawUnsafe<MetaReply[]>(`UPDATE "AttentionMetaOutbox" SET status=$2,"leaseToken"=NULL,"leaseUntil"=NULL,"errorCode"=$3,"updatedAt"=now() WHERE id=$1::uuid RETURNING *`,row.id,uncertain?'uncertain':'failed',uncertain?'LEASE_EXPIRED_AFTER_SEND':'LEASE_EXPIRED_BEFORE_SEND');
    await systemAudit(db,"META_REPLY_RECOVERED",row.conversationId,{outboxId:row.id,status:updated.status});return updated;
  }
  return {
    async getTemplateAccess(actor: AttentionActor, conversationId: string) {
      return transact(async db=>{
        const conversation=await scopedConversation(db,actor,conversationId);
        const {contactId:_contact,...capability}=await templateCapability(db,conversation);void _contact;
        await userAudit(db,actor,"META_TEMPLATES_READ",conversationId);return capability;
      });
    },
    async getMessaging(actor: AttentionActor, conversationId: string) {
      return database.$transaction(async db => {
        const row = await scopedConversation(db, actor, conversationId);
        await db.$queryRawUnsafe(`INSERT INTO "AttentionAudit"("conversationId","userId",action) VALUES($1::uuid,$2,'META_MESSAGING_READ') RETURNING id`,row.id,actor.userId);
        if (!await attentionMetaSchemaReady(db)) return {windowExpiresAt:null,canReply:false,reason:"La preparación de Meta está pendiente."};
        const [channel] = await db.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "AttentionMetaBinding" WHERE "conversationId"=$1::uuid AND "phoneNumberId"=$2 AND "wabaId"=$3 LIMIT 1`,row.id,scope.phoneNumberId,scope.wabaId);
        if(!channel)return {windowExpiresAt:null,canReply:false,reason:"Este chat aún no está vinculado a la línea de WhatsApp de FINSER PAY. La respuesta por este canal todavía no está disponible."};
        try{await binding(db,row.id);}catch(error){if(!(error instanceof AttentionError&&error.status===409))throw error;return {...messaging(row),canReply:false,reason:error.message};}
        return messaging(row);
      }, transactionOptions);
    },
    async ingest(events: MetaWebhookEvents) {
      if (events.scope.phoneNumberId !== scope.phoneNumberId || events.scope.wabaId !== scope.wabaId) throw new AttentionError("El evento no pertenece al canal configurado.", 403);
      const echoes = events.echoes ?? [];
      if (!Array.isArray(events.messages) || !Array.isArray(events.statuses) || !Array.isArray(echoes)
        || events.messages.length + events.statuses.length + echoes.length > 1000) throw new AttentionError("Lote Meta inválido.");
      for (const message of events.messages) {
        if(!message)throw new AttentionError("La identidad del mensaje de WhatsApp no coincide.",403);
        contactIdentity(message.from,message.phone,message.userId);
        if(message.messageEdit!==undefined){
          const edit=message.messageEdit;
          if(!edit||typeof edit!=="object"||Array.isArray(edit)||message.type!=="text"||message.text!==META_DOCUMENT_EDIT_PENDING||
            message.media||message.replyToId||message.paymentReceiptRequested||message.saraMenuSelection||message.saraYearAttemptId||message.welcomePermission||
            (edit.originalMessageId!==undefined&&(wamid(edit.originalMessageId)===message.id))||
            (edit.correctedDocument!==undefined&&(!edit.originalMessageId||typeof edit.correctedDocument!=="string"||!/^[0-9]{5,12}$/.test(edit.correctedDocument))))
              throw new AttentionError("Edición de mensaje de WhatsApp inválida.",403);
        }
      }
      for (const echo of echoes) {
        if (!echo || scope.phoneNumberId !== META_ATTENTION_LINE.phoneNumberId || scope.wabaId !== META_ATTENTION_LINE.wabaId
          || echo.from !== META_ATTENTION_LINE.displayPhone.slice(1) || echo.to === echo.from || echo.name !== null) throw new AttentionError("La identidad del eco de WhatsApp no coincide.",403);
        contactIdentity(echo.to,echo.phone,echo.userId);
        if (!["text","image","audio","video","document","sticker"].includes(echo.type)||echo.messageEdit!==undefined) throw new AttentionError("Tipo de eco inválido.");
      }
      for(const event of events.statuses){
        if(!event||!isMetaRecipient(event.recipient)||(event.userId!=null&&!isMetaBusinessUserId(event.userId))
          ||(isMetaBusinessUserId(event.recipient)&&event.userId!=null&&event.userId!==event.recipient))throw new AttentionError("La identidad del estado de WhatsApp no coincide.",403);
      }
      return transact(async db => {
        await db.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('attention:provider-import',0))`);
        let messagesImported = 0, echoesImported = 0, statusesApplied = 0;
        const reminderOptOuts: Array<Parameters<NonNullable<AttentionMetaStorageOptions["onReminderOptOut"]>>[1]> = [];
        const incoming = [...events.messages.map(message => ({message,echo:false,contactId:message.from})),
          ...echoes.map(message => ({message,echo:true,contactId:message.to}))];
        for (const entry of incoming.sort((a,b) => Number(Boolean(a.message.messageEdit))-Number(Boolean(b.message.messageEdit)) ||
          a.contactId.localeCompare(b.contactId) || (a.message.messageEdit&&b.message.messageEdit?a.message.timestamp.localeCompare(b.message.timestamp):0) ||
          a.message.id.localeCompare(b.message.id))) {
          const {message,echo} = entry;
          const providerId = wamid(message.id), sentAt = timestamp(message.timestamp);
          const identity=contactIdentity(entry.contactId,message.phone,message.userId),phone=identity.phone;
          // The signed provider identities are exact. An opaque ID is never a telephone.
          for(const identifier of identity.aliases.sort())await db.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended($1,0))`, `attention:meta:identity:${scope.phoneNumberId}:${identifier}`);
          if(phone)await db.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended($1,0))`, `attention:phone:${phone}`);
          const [duplicate] = await db.$queryRawUnsafe<{id: string; conversationId: string}[]>(`SELECT id,"conversationId" FROM "AttentionMessage" WHERE "metaPhoneNumberId"=$1 AND "metaWamid"=$2`, scope.phoneNumberId, providerId);
          const bindings = await db.$queryRawUnsafe<{contactId:string;conversationId: string; wabaId: string}[]>(`SELECT "contactId","conversationId","wabaId" FROM "AttentionMetaBinding" WHERE "phoneNumberId"=$1 AND "contactId"=ANY($2::text[]) FOR UPDATE`,scope.phoneNumberId,identity.aliases);
          if(bindings.some(value=>value.wabaId!==scope.wabaId))identityConflict();
          const conversations=[...new Set(bindings.map(value=>value.conversationId))];
          if(conversations.length>1)identityConflict();
          let conversationId = conversations[0];
          if(message.saraYearAttemptId!==undefined){
            if(echo||message.saraMenuSelection||message.welcomePermission||message.paymentReceiptRequested||
               !/^(19|20)[0-9]{2}$/.test(message.text??"")||
               !await saraPromptMatches(db,scope,conversationId,message,message.saraYearAttemptId,[saraReadSessionPrompt,saraReadSessionRetry]))continue;
          }
          let menuCommand: string | undefined;
          if (message.saraMenuSelection) {
            const choice = saraMenuChoice(message.saraMenuSelection.id, message.text);
            if (echo || message.paymentReceiptRequested || message.welcomePermission || !choice ||
              choice.selection.title !== message.saraMenuSelection.title ||
              !await saraPromptMatches(db,scope,conversationId,message,choice.attemptId,[saraIdentifiedMenu])) continue;
            menuCommand = choice.command;
          }
          if (!conversationId && phone) {
            const candidates = await db.$queryRawUnsafe<{id: string}[]>(`SELECT c.id FROM "AttentionConversation" c WHERE c.channel='whatsapp' AND c.phone=$1
              AND NOT EXISTS(SELECT 1 FROM "AttentionMetaBinding" b WHERE b."conversationId"=c.id AND (b."phoneNumberId"<>$2 OR b."wabaId"<>$3)) ORDER BY c.id LIMIT 2 FOR UPDATE`, phone, scope.phoneNumberId, scope.wabaId);
            if (candidates.length === 1) conversationId = candidates[0].id;
          }
          if(duplicate&&duplicate.conversationId!==conversationId)identityConflict();
          if (!conversationId) {
            conversationId = randomUUID();
            await db.$queryRawUnsafe(`INSERT INTO "AttentionConversation"(id,channel,phone,name,"metaManaged") VALUES($1::uuid,'whatsapp',$2,$3,true) RETURNING id`,conversationId,phone,
              incomingName(message.name,message.username,phone||"Contacto de WhatsApp"));
          }
          const [conversation] = await db.$queryRawUnsafe<MetaConversation[]>(`SELECT * FROM "AttentionConversation" WHERE id=$1::uuid FOR UPDATE`, conversationId);
          if (conversation.phone && phone && conversation.phone !== phone)identityConflict();
          const foreign=await db.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "AttentionMetaBinding" WHERE "conversationId"=$1::uuid AND ("phoneNumberId"<>$2 OR "wabaId"<>$3) LIMIT 1`,conversationId,scope.phoneNumberId,scope.wabaId);
          if(foreign.length)identityConflict();
          let identitiesAdded=0;
          for(const alias of identity.aliases)if(!bindings.some(value=>value.contactId===alias)){
            await db.$queryRawUnsafe(`INSERT INTO "AttentionMetaBinding"(id,"conversationId","phoneNumberId","wabaId","contactId") VALUES($1::uuid,$2::uuid,$3,$4,$5) RETURNING id`,randomUUID(),conversationId,scope.phoneNumberId,scope.wabaId,alias);
            identitiesAdded++;
          }
          if(identitiesAdded&&identity.aliases.length>1)await systemAudit(db,"META_CONTACT_ALIAS_LINKED",conversationId,{identitiesAdded});
          // Echoes carry no profile name. Preserve an already known display name.
          const name=echo&&conversation.name!=="Contacto de WhatsApp"&&conversation.name!==conversation.phone
            ?conversation.name:incomingName(message.name,message.username,conversation.name);
          if(name!==conversation.name&&(!conversation.lastContactAt||Date.parse(sentAt)>=new Date(conversation.lastContactAt).getTime()))
            await db.$queryRawUnsafe(`UPDATE "AttentionConversation" SET name=$2 WHERE id=$1::uuid RETURNING id`,conversationId,name);
          if(duplicate&&phone&&!conversation.phone)await db.$queryRawUnsafe(`UPDATE "AttentionConversation" SET phone=$2 WHERE id=$1::uuid AND phone IS NULL RETURNING id`,conversationId,phone);
          if(duplicate){if(identitiesAdded)statusesApplied+=await replayContactDeliveries(db,conversationId);continue;}
          const edit=message.messageEdit?await resolveDocumentEdit(db,scope,conversationId,conversations[0]===conversationId,message,sentAt):undefined;
          if(edit===null)continue;
          if (echo) {
            const [externalDuplicate] = await db.$queryRawUnsafe<{id: string}[]>(`SELECT id FROM "AttentionMessage" WHERE "conversationId"=$1::uuid AND "externalId"=$2`,conversationId,`meta:${providerId}`);
            if (externalDuplicate) continue;
          }
          let attachment: StoredAttachment | null = null;
          if (message.media) {
            if (!["image","audio","video","document","sticker"].includes(message.type)) throw new AttentionError("Tipo de adjunto inválido.");
            attachment = { kind: message.type as StoredAttachment["kind"], mediaId: strictId(message.media.id), mimeType: attentionText(message.media.mimeType,120),
              fileName: message.media.fileName ? attentionText(message.media.fileName,240) : null, ...(message.media.sha256 ? {sha256:attentionText(message.media.sha256,128)} : {}) };
          }
          // Under LC_CTYPE=C lower('Ó') remains 'Ó'. Use the canonical command
          // only after authenticating the originating menu in this conversation.
          const text = edit?.text ?? menuCommand ?? attentionText(message.text || message.media?.caption || "",16000,false);
          if (!text && !attachment) throw new AttentionError("Mensaje vacío.");
          if (echo) {
            await db.$queryRawUnsafe(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId",attachment,"replyToWamid","deliveryStatus","deliveryAt","teamReadReply")
              VALUES($1::uuid,$2::uuid,$3,'outbound',$4,$5::timestamptz,'WhatsApp Business',$6,$7,$8::jsonb,$9,'sent',$5::timestamptz,true) RETURNING id`,randomUUID(),conversationId,`meta:${providerId}`,text,sentAt,providerId,scope.phoneNumberId,JSON.stringify(attachment),message.replyToId ? wamid(message.replyToId) : null);
            // An outgoing echo does not reopen chats, claim an analyst or extend
            // the customer-service window. Old history must not reorder the inbox.
            await db.$queryRawUnsafe(`UPDATE "AttentionConversation" SET "metaManaged"=true,phone=COALESCE(phone,$2),
              "lastContactAt"=GREATEST("lastContactAt",$3::timestamptz),version=version+1,"updatedAt"=now()
              WHERE id=$1::uuid AND (NOT "metaManaged" OR (phone IS NULL AND $2::text IS NOT NULL) OR "lastContactAt" IS NULL OR "lastContactAt"<$3::timestamptz) RETURNING id`,conversationId,phone,sentAt);
            await systemAudit(db,"META_MESSAGE_ECHOED",conversationId,{attachment:Boolean(attachment)});
            await reconcileAttentionBusinessReads(db,conversationId,scope.phoneNumberId);
            const receipts = await db.$queryRawUnsafe<{id: string; recipient: string; timestamp: Date | string; status: MetaDeliveryStatus["status"]}[]>(`SELECT wamid AS id,recipient,"eventAt" AS timestamp,status
              FROM "AttentionMetaDelivery" WHERE "phoneNumberId"=$1 AND "wabaId"=$2 AND wamid=$3 AND "requestId" IS NULL ORDER BY "eventAt",id`,scope.phoneNumberId,scope.wabaId,providerId);
            for (const event of receipts) if (await applyEchoDelivery(db,{...event,timestamp:date(event.timestamp),errorCodes:[]})) statusesApplied++;
            if(identitiesAdded)statusesApplied+=await replayContactDeliveries(db,conversationId);
            echoesImported++;
            continue;
          }
          const inboundId=randomUUID();
          await db.$queryRawUnsafe(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId",attachment,"replyToWamid")
            VALUES($1::uuid,$2::uuid,$3,'inbound',$4,$5::timestamptz,$6,$7,$8::jsonb,$9) RETURNING id`,inboundId,conversationId,`meta:${providerId}`,text,sentAt,providerId,scope.phoneNumberId,JSON.stringify(attachment),edit?edit.replyToId:message.replyToId ? wamid(message.replyToId) : null);
          await db.$queryRawUnsafe(`UPDATE "AttentionConversation" SET "metaManaged"=true,phone=COALESCE(phone,$2),
            "metaLastInboundAt"=GREATEST("metaLastInboundAt",$3::timestamptz),"lastContactAt"=GREATEST("lastContactAt",$3::timestamptz),
            status=CASE WHEN status='closed' AND $3::timestamptz>COALESCE("closedAt","updatedAt") THEN 'pending' ELSE status END,
            "closedAt"=CASE WHEN status='closed' AND $3::timestamptz>COALESCE("closedAt","updatedAt") THEN NULL ELSE "closedAt" END,
            version=version+1,"updatedAt"=now() WHERE id=$1::uuid RETURNING id`, conversationId,phone,sentAt);
          await systemAudit(db,"META_MESSAGE_RECEIVED",conversationId,{attachment:Boolean(attachment)}); messagesImported++;
          if(edit)await systemAudit(db,"META_MESSAGE_EDIT_RECEIVED",conversationId,{targetLinked:Boolean(edit.replyToId),correctedDocumentAvailable:edit.corrected});
          if(message.welcomePermission)await options.onWelcomePermission?.(db,{conversationId,inboundId,message,scope});
          if(message.type==="text"&&message.saraYearAttemptId===undefined&&!edit)reminderOptOuts.push({conversationId,message,scope,boundPhone:phone??conversation.phone});
          if(message.paymentReceiptRequested)await options.onPaymentReceiptRequested?.(db,{conversationId,message,scope});
          await reconcileAttentionBusinessReads(db,conversationId,scope.phoneNumberId);
          if(identitiesAdded)statusesApplied+=await replayContactDeliveries(db,conversationId);
        }
        for (const event of events.statuses) {
          wamid(event.id); strictId(event.recipient); timestamp(event.timestamp);
          if (!["sent","delivered","read","failed"].includes(event.status)) throw new AttentionError("Estado Meta inválido.");
          if (event.requestId) attentionUuid(event.requestId);
          let persistedRecipient=event.recipient;
          if(event.userId||isMetaBusinessUserId(event.recipient)){
            const identifiers=[...new Set([event.recipient,...(event.userId?[event.userId]:[])])];
            const known=await db.$queryRawUnsafe<{contactId:string;conversationId:string;wabaId:string}[]>(`SELECT "contactId","conversationId","wabaId" FROM "AttentionMetaBinding" WHERE "phoneNumberId"=$1 AND "contactId"=ANY($2::text[])`,scope.phoneNumberId,identifiers);
            // Do not retain a conflicting dual-ID receipt as a single-ID receipt:
            // a later replay must not lose the evidence of the contradiction.
            if(known.some(value=>value.wabaId!==scope.wabaId)||new Set(known.map(value=>value.conversationId)).size>1){
              await systemAudit(db,"META_DELIVERY_IDENTITY_REJECTED",null);continue;
            }
            if(known.length&&known.every(value=>value.wabaId===scope.wabaId)&&new Set(known.map(value=>value.conversationId)).size===1){
              try{persistedRecipient=(await binding(db,known[0].conversationId)).contactId;}catch(error){if(!(error instanceof AttentionError&&error.status===409))throw error;}
            }
          }
          await db.$queryRawUnsafe(`INSERT INTO "AttentionMetaDelivery"(id,"phoneNumberId","wabaId",wamid,recipient,status,"eventAt","errorCode","requestId")
            VALUES($1::uuid,$2,$3,$4,$5,$6,$7::timestamptz,$8,$9::uuid) ON CONFLICT("phoneNumberId",wamid,status,"eventAt") DO NOTHING RETURNING id`,
          randomUUID(),scope.phoneNumberId,scope.wabaId,event.id,persistedRecipient,event.status,event.timestamp,event.errorCodes?.[0]?.toString() ?? null,event.requestId ?? null);
          if(await applyDelivery(db,event) || await applyAutomationDelivery(db,event) || await options.onPaymentReceiptDelivery?.(db,event,scope) || await applyEchoDelivery(db,event)) statusesApplied++;
        }
        // Capture every contact/status first. The preference writer takes an
        // exclusive fence, so no conversation/binding/FK work may follow it in
        // this batch. Messages and preferences still commit or roll back together.
        for(const input of reminderOptOuts)await options.onReminderOptOut?.(db,input);
        return {messagesImported,echoesImported,statusesApplied};
      });
    },
    async getForwardSource(actor:AttentionActor,conversationId:string,messageId:string) {return transact(async db=>{
      const row=await source(db,actor,attentionUuid(conversationId),messageId,true);
      await userAudit(db,actor,"META_FORWARD_SOURCE_READ",conversationId,{messageId:row.id});
      return {text:displayMessageText(row),attachment:row.attachment,fingerprint:sourceFingerprint(row)};
    });},
    async queueReply(actor: AttentionActor, conversationId: string, input: ReplyInput) {
      const template=input.template??null, compiled=template?compileMetaTemplate(template):null;
      const requestId=attentionUuid(input.requestId), attachment=attachmentInput(input.attachment);
      const replyToMessageId=input.replyToMessageId?attentionUuid(input.replyToMessageId):null;
      const forwarding=Boolean(input.forwardConversationId||input.forwardMessageId);
      const forwardConversationId=forwarding?attentionUuid(input.forwardConversationId):null;
      const forwardMessageId=forwarding?attentionUuid(input.forwardMessageId):null;
      if((template&&(replyToMessageId||forwarding))||(replyToMessageId&&forwarding))throw new AttentionError("El mensaje contiene acciones incompatibles.");
      let text=attentionText(compiled?.text??input.text,template?16000:4096,false);
      if(template&&attachment)throw new AttentionError("La plantilla no admite un archivo adicional.");
      if ((!forwarding&&!text&&!attachment)||!Number.isSafeInteger(input.version)||input.version<1) throw new AttentionError("Respuesta inválida.");
      const fingerprint=template?templateIntentFingerprint(conversationId,{version:input.version,templateKey:template.definition.key,revision:template.definition.revision,parameters:template.parameters,
        ...(template.financial?{creditId:template.financial.creditId,financialRevision:template.financial.reviewHash}:{})})
        :createHash("sha256").update(JSON.stringify({conversationId,...(forwarding?{forwardConversationId,forwardMessageId}:{text,attachment}),version:input.version,
          ...(replyToMessageId?{replyToMessageId}:{})})).digest("hex");
      return transact(async db=>{
        // Match provider import lock order while establishing a historical chat's binding.
        if(template){
          await db.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('attention:provider-import',0))`);
          const [location]=await db.$queryRawUnsafe<{phone:string|null}[]>(`SELECT phone FROM "AttentionConversation" WHERE id=$1::uuid`,attentionUuid(conversationId));
          if(location?.phone)await db.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended($1,0))`,`attention:phone:${location.phone}`);
        }
        const locked=await lockConversations(db,actor,[conversationId,...(forwardConversationId?[forwardConversationId]:[])]);
        const conversation=locked.get(conversationId)!;
        let messageContext:MessageContext|null=null;
        if(replyToMessageId){const original=await source(db,actor,conversationId,replyToMessageId,false,conversation);messageContext={reply:{messageId:original.id,wamid:original.metaWamid!,quote:quote(original)}};}
        if(forwardConversationId&&forwardMessageId){
          const original=await source(db,actor,forwardConversationId,forwardMessageId,true,locked.get(forwardConversationId));
          const originalFingerprint=sourceFingerprint(original);
          if(input.forwardFingerprint!==originalFingerprint)throw new AttentionError("El mensaje original cambió. Revísalo antes de reenviar.",409);
          if(Boolean(original.attachment)!==Boolean(attachment)||original.attachment&&(original.attachment.kind!==attachment?.kind||original.attachment.mimeType!==attachment?.mimeType
            ||original.attachment.fileName!==attachment?.fileName))throw new AttentionError("El archivo original no coincide con el reenvío.",409);
          text=displayMessageText(original);messageContext={forward:{conversationId:forwardConversationId,messageId:forwardMessageId,fingerprint:originalFingerprint}};
        }
        await db.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended($1,0))`, `attention:meta:request:${actor.key}:${requestId}`);
        const [reserved]=await db.$queryRawUnsafe<{fingerprint:string}[]>(`SELECT fingerprint FROM "AttentionRequest" WHERE "actorKey"=$1 AND "requestId"=$2::uuid`,actor.key,requestId);
        if(reserved)throw new AttentionError(reserved.fingerprint==='META_REPLY_CANCELLED'?"La solicitud fue cancelada y ya no puede enviarse.":"La solicitud ya corresponde a otra operación.",409);
        const existing=await reply(db,actor,conversationId,requestId,conversation);
        if(existing){ if(existing.fingerprint!==fingerprint)throw new AttentionError("La solicitud ya se usó con otro contenido.",409); return existing; }
        const [unresolved]=await db.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "AttentionMetaOutbox" WHERE "conversationId"=$1::uuid AND status IN ('queued','sending','uncertain') LIMIT 1`,conversationId);
        if(unresolved)throw new AttentionError("Hay un envío pendiente de confirmación. Revisa su estado antes de escribir otro mensaje.",409);
        if(conversation.version!==input.version)throw new AttentionError("La conversación cambió. Actualiza antes de responder.",409);
        if(template)await templateCapability(db,conversation,true);
        else {const capability=messaging(conversation);if(!capability.canReply)throw new AttentionError(capability.reason!,409);}
        const recipient=await binding(db,conversationId);
        const values=[randomUUID(),conversationId,actor.userId,actor.key,actor.name,requestId,fingerprint,input.version,scope.phoneNumberId,scope.wabaId,recipient.contactId,text,JSON.stringify(attachment)];
        values.push(JSON.stringify(messageContext),JSON.stringify(template));
        const [row]=await db.$queryRawUnsafe<MetaReply[]>(`INSERT INTO "AttentionMetaOutbox"(id,"conversationId","userId","actorKey","authorName","requestId",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,attachment,"messageContext",template)
          VALUES($1::uuid,$2::uuid,$3,$4,$5,$6::uuid,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::jsonb) RETURNING *`,...values);
        await userAudit(db,actor,"META_REPLY_QUEUED",conversationId,{outboxId:row.id,requestId}); return row;
      });
    },
    async cancelReply(actor:AttentionActor,conversationId:string,requestId:string){
      attentionUuid(requestId);
      return transact(async db=>{
        await scopedConversation(db,actor,conversationId);
        await db.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended($1,0))`, `attention:meta:request:${actor.key}:${requestId}`);
        const [reserved]=await db.$queryRawUnsafe<{fingerprint:string;resultId:string|null}[]>(`SELECT fingerprint,"resultId" FROM "AttentionRequest" WHERE "actorKey"=$1 AND "requestId"=$2::uuid`,actor.key,requestId);
        if(reserved){
          if(reserved.fingerprint==='META_REPLY_CANCELLED'&&reserved.resultId===conversationId)return {cancelled:true};
          throw new AttentionError("La solicitud ya corresponde a otra operación.",409);
        }
        const row=await reply(db,actor,conversationId,requestId);
        if(row && (row.sendStartedAt || row.wamid || row.messageId || ['sending','uncertain','accepted','sent','delivered','read'].includes(row.status)))throw new AttentionError("El envío ya se inició y no puede cancelarse. Consulta su estado.",409);
        if(row)await db.$queryRawUnsafe(`UPDATE "AttentionMetaOutbox" SET status='failed',"errorCode"='USER_CANCELLED',"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=now() WHERE id=$1::uuid RETURNING id`,row.id);
        await db.$queryRawUnsafe(`INSERT INTO "AttentionRequest"("actorKey","requestId",fingerprint,"resultId") VALUES($1,$2::uuid,'META_REPLY_CANCELLED',$3::uuid) RETURNING "requestId"`,actor.key,requestId,conversationId);
        await userAudit(db,actor,"META_REPLY_CANCELLED",conversationId,{requestId,outboxId:row?.id??null});return {cancelled:true};
      });
    },
    async findReply(actor:AttentionActor,conversationId:string,requestId:string){return transact(async db=>{const row=await reply(db,actor,conversationId,requestId);await userAudit(db,actor,"META_REPLY_READ",conversationId);return row?recoverExpired(db,row):null;});},
    async claimReply(actor:AttentionActor,conversationId:string,requestId:string){return transact(async db=>{
      const conversation=await scopedConversation(db,actor,conversationId);
      const lastInboundAt=conversation.metaLastInboundAt?date(conversation.metaLastInboundAt):null;
      const row=await reply(db,actor,conversationId,requestId,conversation);if(!row)throw new AttentionError("Envío no encontrado.",404);
      if(row.status==='sending'&&row.leaseUntil&&new Date(row.leaseUntil)<=now()){
        const [uncertain]=await db.$queryRawUnsafe<MetaReply[]>(`UPDATE "AttentionMetaOutbox" SET status='uncertain',"leaseToken"=NULL,"leaseUntil"=NULL,"errorCode"='LEASE_EXPIRED_AFTER_SEND',"updatedAt"=now() WHERE id=$1::uuid RETURNING *`,row.id);
        await systemAudit(db,"META_REPLY_UNCERTAIN",conversationId,{outboxId:row.id});return {reply:uncertain,claimed:false,lastInboundAt};
      }
      if(row.status!=='queued'||row.leaseUntil&&new Date(row.leaseUntil)>now())return {reply:{...row,leaseToken:null},claimed:false,lastInboundAt};
      const [claimed]=await db.$queryRawUnsafe<MetaReply[]>(`UPDATE "AttentionMetaOutbox" SET "leaseToken"=$2::uuid,"leaseUntil"=$3::timestamptz,attempts=attempts+1,"updatedAt"=now() WHERE id=$1::uuid RETURNING *`,row.id,randomUUID(),new Date(now().getTime()+120000));
      await userAudit(db,actor,"META_REPLY_CLAIMED",conversationId,{outboxId:row.id});return {reply:claimed,claimed:true,lastInboundAt};
    });},
    async setUploadedMedia(actor:AttentionActor,id:string,leaseToken:string,mediaId:string){return transact(async db=>{
      const {row}=await ownedReply(db,actor,id,leaseToken);if(row.status!=='queued'||!row.attachment||row.sendStartedAt)throw new AttentionError("El envío no admite un adjunto nuevo.",409);
      const [updated]=await db.$queryRawUnsafe<MetaReply[]>(`UPDATE "AttentionMetaOutbox" SET "uploadedMediaId"=$2,"updatedAt"=now() WHERE id=$1::uuid RETURNING *`,id,strictId(mediaId));
      await userAudit(db,actor,"META_MEDIA_UPLOADED",row.conversationId,{outboxId:id});return updated;
    });},
    async setTemplateMedia(actor:AttentionActor,id:string,leaseToken:string,input:{mediaId:string;attachment:MetaReplyAttachment}){return transact(async db=>{
      const {row}=await ownedReply(db,actor,id,leaseToken);
      if(row.status!=="queued"||row.sendStartedAt||row.template?.definition.name!=="2dias"||row.template.financial?.templateName!=="2dias"
        || row.template.definition.headerImageUrl!=="/whatsapp/templates/2dias.png")throw new AttentionError("El envío no admite esta imagen de plantilla.",409);
      const attachment=attachmentInput(input.attachment);
      if(!attachment||attachment.kind!=="image"||attachment.mimeType!=="image/png"||attachment.fileName!=="2dias.png"||!/^\d{5,30}$/.test(input.mediaId))throw new AttentionError("La imagen de la plantilla no es válida.");
      if(row.uploadedMediaId){
        if(row.uploadedMediaId!==input.mediaId||row.attachment?.sha256!==attachment.sha256)throw new AttentionError("La imagen del envío ya fue preparada.",409);
        return row;
      }
      const [updated]=await db.$queryRawUnsafe<MetaReply[]>(`UPDATE "AttentionMetaOutbox" SET attachment=$2::jsonb,"uploadedMediaId"=$3,"updatedAt"=now() WHERE id=$1::uuid RETURNING *`,id,JSON.stringify(attachment),input.mediaId);
      await userAudit(db,actor,"META_TEMPLATE_MEDIA_UPLOADED",row.conversationId,{outboxId:id});return updated;
    });},
    async beforeSend(actor:AttentionActor,id:string,leaseToken:string){return transact(async db=>{
      const {row,conversation,conversations}=await ownedReply(db,actor,id,leaseToken);
      if(row.messageContext?.reply){const original=await source(db,actor,row.conversationId,row.messageContext.reply.messageId,false,conversation);
        if(original.metaWamid!==row.messageContext.reply.wamid)throw new AttentionError("El mensaje original cambió.",409);}
      if(row.messageContext?.forward){const forwarded=row.messageContext.forward,original=await source(db,actor,forwarded.conversationId,forwarded.messageId,true,conversations.get(forwarded.conversationId));
        if(sourceFingerprint(original)!==forwarded.fingerprint)throw new AttentionError("El mensaje original cambió. No se reenvió.",409);}
      if(row.template){compileMetaTemplate(row.template);const capability=await templateCapability(db,conversation);if(!capability.canSend)throw new AttentionError(capability.reason!,409);}
      else {const capability=messaging(conversation);if(!capability.canReply)throw new AttentionError(capability.reason!,409);}
      if(row.status!=='queued'||row.sendStartedAt||conversation.version!==row.conversationVersion)throw new AttentionError("La conversación o el envío cambió. No se envió el mensaje.",409);
      const [recipient]=await db.$queryRawUnsafe<{contactId:string}[]>(`SELECT "contactId" FROM "AttentionMetaBinding" WHERE "conversationId"=$1::uuid AND "phoneNumberId"=$2 AND "wabaId"=$3 AND "contactId"=$4`,conversation.id,scope.phoneNumberId,scope.wabaId,row.contactId);
      if(!recipient||!isMetaRecipient(row.contactId)||(isMetaPhoneRecipient(row.contactId)&&metaRecipientPhone(row.contactId)!==conversation.phone))throw new AttentionError("El contacto cambió.",409);
      if(row.attachment&&!row.uploadedMediaId)throw new AttentionError("El adjunto no fue cargado.",409);
      await options.beforeReplySend?.(db,actor,row);
      const [updated]=await db.$queryRawUnsafe<MetaReply[]>(`UPDATE "AttentionMetaOutbox" SET status='sending',"sendStartedAt"=$2::timestamptz,"updatedAt"=now() WHERE id=$1::uuid RETURNING *`,id,now());
      await userAudit(db,actor,"META_REPLY_SENDING",row.conversationId,{outboxId:id});return updated;
    });},
    async acceptReply(id:string,leaseToken:string,providerId:string){return transact(async db=>{
      const row=await systemReply(db,id);
      const confirmed=wamid(providerId);if(row.wamid===confirmed&&row.messageId)return row;
      if(row.leaseToken!==attentionUuid(leaseToken)||!['sending','uncertain'].includes(row.status))throw new AttentionError("La reserva del envío cambió.",409);
      const result=await accepted(db,row,confirmed);
      const deliveries=await db.$queryRawUnsafe<{id:string;recipient:string;timestamp:Date|string;status:MetaDeliveryStatus['status'];errorCode:string|null;requestId:string|null}[]>(`SELECT wamid AS id,recipient,"eventAt" AS timestamp,status,"errorCode","requestId" FROM "AttentionMetaDelivery" WHERE "phoneNumberId"=$1 AND "wabaId"=$2 AND wamid=$3 ORDER BY "eventAt",id`,scope.phoneNumberId,scope.wabaId,confirmed);
      for(const event of deliveries)await applyDelivery(db,{...event,timestamp:date(event.timestamp),errorCodes:event.errorCode?[Number(event.errorCode)]:[],requestId:event.requestId??undefined});
      await systemAudit(db,"META_REPLY_ACCEPTED",row.conversationId,{outboxId:id});
      return (await db.$queryRawUnsafe<MetaReply[]>(`SELECT * FROM "AttentionMetaOutbox" WHERE id=$1::uuid`,result.id))[0];
    });},
    async failReply(id:string,leaseToken:string,input:{code:string;uncertain:boolean}){return transact(async db=>{
      const row=await systemReply(db,id);
      if(row.wamid||row.messageId)return row;
      if(row.leaseToken!==attentionUuid(leaseToken))throw new AttentionError("La reserva del envío cambió.",409);
      const [updated]=await db.$queryRawUnsafe<MetaReply[]>(`UPDATE "AttentionMetaOutbox" SET status=$2,"errorCode"=$3,"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=now() WHERE id=$1::uuid RETURNING *`,id,input.uncertain?'uncertain':'failed',safeCode(input.code));
      await systemAudit(db,"META_REPLY_FAILED",row.conversationId,{outboxId:id,status:updated.status});return updated;
    });},
    async getMedia(actor:AttentionActor,conversationId:string,messageId:string){return transact(async db=>{
      await scopedConversation(db,actor,conversationId);
      await binding(db,conversationId);
      const [row]=await db.$queryRawUnsafe<{attachment:StoredAttachment|null}[]>(`SELECT attachment FROM "AttentionMessage" WHERE id=$1::uuid AND "conversationId"=$2::uuid AND "metaPhoneNumberId"=$3`,attentionUuid(messageId),conversationId,scope.phoneNumberId);
      if(!row?.attachment)throw new AttentionError("Adjunto no encontrado.",404);
      await userAudit(db,actor,"META_MEDIA_READ",conversationId,{messageId});return {...row.attachment,phoneNumberId:scope.phoneNumberId};
    });},
  };
}
