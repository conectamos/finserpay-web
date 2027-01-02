import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readAttentionSticker } from "./atencion-meta-sticker";
import { saraExtensionLabels } from "./integraciones/movil-ai/collections-live/sara-extension-copy";
import { saraBirthyearOffer, saraIdentifiedMenu, saraReadSessionPrompt, saraReadSessionRetry } from "./integraciones/movil-ai/collections-live/public-copy";
import saraLearningCatalog from "./integraciones/movil-ai/collections-live/sara-learning-catalog.json";
import saraEconomicCatalog from "./integraciones/movil-ai/collections-live/sara-economic-copy.json";
import { compileMetaTemplate, readMetaManualTemplate, type MetaManualTemplate, type MetaTemplateSnapshot } from "./atencion-meta-templates";
import { metaAutomationHeaderUrl } from "./whatsapp-automation-meta-config";
import { isMetaBusinessUserId, isMetaRecipient, metaRecipientPhone } from "./atencion-meta-identity";
import { createAttentionMetaVerificationCache, sharedAttentionMetaVerificationCache, type AttentionVerifiedMetaConnection } from "./atencion-meta-verification-cache";
import { createMetaRateLimitGuard, isMetaRateLimitResponse, MetaRateLimitError } from "./whatsapp-meta-rate-limit";
import { parseWelcomePermissionButton } from "./finser-native-welcome-permission";

// Dedicated Attention credentials. Never fall back to OTP or settlement tokens.
// Meta contracts: https://www.postman.com/meta/whatsapp-business-platform
// Signature contract: https://whatsapp.github.io/WhatsApp-Nodejs-SDK/api-reference/webhooks/start/
// BSUID fields and recipient-string contract: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids/
export const META_ATTENTION_LINE = Object.freeze({
  phoneNumberId: "1162059967000416", wabaId: "2148284059050848", displayPhone: "+573124085562",
});
export const META_ATTENTION_MAX_MEDIA_BYTES = 16 * 1024 * 1024;
export const META_ATTENTION_MAX_WEBHOOK_BYTES = 1024 * 1024;
const SARA_LEGACY_CHOICES = [
  "PAGAR CUOTA", "MEDIOS DE PAGOS", "LIQUIDAR DEUDA", "COPIA DE RECIBO", "EXTENSIÓN FECHA DE PAGO", "CERRAR SESIÓN",
] as const;
const SARA_MENU_VERSION = "sara-v2";
export const SARA_MENU_CHOICES = [
  "PAGAR CUOTA", "MEDIOS DE PAGOS", "RECOGER DEUDA", "DESCARGAR ÚLTIMO RECIBO", "EXTENSIÓN FECHA DE PAGO",
  "CUOTAS PENDIENTES", "HISTORIAL DE PAGOS", "ASESOR", "CERRAR SESIÓN",
] as const;
type SaraMenuTitle = typeof SARA_MENU_CHOICES[number] | typeof SARA_LEGACY_CHOICES[number];
// The stored text must go through the existing credit, receipt, handoff and
// session policies. A list selection never authorizes an operation on its own.
const SARA_MENU_COMMANDS: Record<SaraMenuTitle, string> = {
  "PAGAR CUOTA": "PAGAR CUOTA",
  "MEDIOS DE PAGOS": "MEDIOS DE PAGOS",
  "RECOGER DEUDA": "LIQUIDAR DEUDA",
  "LIQUIDAR DEUDA": "LIQUIDAR DEUDA",
  "DESCARGAR ÚLTIMO RECIBO": "COPIA DE RECIBO",
  "COPIA DE RECIBO": "COPIA DE RECIBO",
  "EXTENSIÓN FECHA DE PAGO": "Extensión fecha de pago",
  "CUOTAS PENDIENTES": "Cuántas cuotas debo",
  "HISTORIAL DE PAGOS": "Mis pagos",
  "ASESOR": "Quiero hablar con un asesor",
  "CERRAR SESIÓN": "Cerrar sesión",
};
export type MetaScope = { phoneNumberId: string; wabaId: string };
export type MetaMediaKind = "image" | "audio" | "video" | "document" | "sticker";
export const META_DOCUMENT_EDIT_PENDING = "[Edición de mensaje pendiente de confirmación]";
export const META_DOCUMENT_EDIT_PREFIX = "Cédula corregida: ";
export type MetaInboundMessage = {
  id: string; from: string; phone: string | null; name: string | null; timestamp: string;
  userId?: string | null; username?: string | null;
  type: "text" | MetaMediaKind; text?: string; replyToId?: string;
  paymentReceiptRequested?: true;
  saraMenuSelection?: {id:string;title:SaraMenuTitle};
  saraYearAttemptId?: string;
  welcomePermission?: {decision:"granted"|"declined";payload:string};
  messageEdit?: { originalMessageId?: string; correctedDocument?: string };
  media?: { id: string; mimeType: string; sha256?: string; fileName?: string; caption?: string };
};
/** A message sent from the business app, not a customer message or a CRM actor. */
export type MetaMessageEcho = Omit<MetaInboundMessage, "phone" | "name"> & {
  to: string; phone: string | null; name: null;
};
export type MetaDeliveryStatus = {
  id: string; recipient: string; timestamp: string;
  userId?: string | null;
  status: "sent" | "delivered" | "read" | "failed"; errorCodes: number[]; requestId?: string;
};
export type MetaWebhookEvents = { scope: MetaScope; messages: MetaInboundMessage[]; echoes?: MetaMessageEcho[]; statuses: MetaDeliveryStatus[]; ignored: number };
export type MetaSendInput = {
  recipient: string; attemptId: string; cutoverConfirmed: boolean; lastInboundAt: string;
  replyToId?: string;
};
export type MetaSendReceipt = { providerMessageId: string; recipient: string };
export type MetaMediaDownload = { bytes: Uint8Array; mimeType: string; totalBytes: number; status: 200 | 206; contentRange?: string };
type Env = Record<string, string | undefined>;
type Dict = Record<string, unknown>;
type Config = MetaScope & { token: string; version: string };
type BeforeSend = () => Promise<void>;
type SendGuard = <T>(send: () => Promise<T>) => Promise<T>;
type Options = { env?: Env; fetch?: typeof fetch; now?: () => number; timeoutMs?: number;
  verificationCache?: ReturnType<typeof createAttentionMetaVerificationCache>;
  rateLimitGuard?: ReturnType<typeof createMetaRateLimitGuard> };
export function getMetaAttentionScope(env: Env = process.env): MetaScope | null {
  return env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID === META_ATTENTION_LINE.phoneNumberId && env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID === META_ATTENTION_LINE.wabaId
    ? { phoneNumberId: META_ATTENTION_LINE.phoneNumberId, wabaId: META_ATTENTION_LINE.wabaId } : null;
}
const GRAPH = "https://graph.facebook.com";
const PRIVATE_MEDIA_HOST = "lookaside.fbsbx.com";
const MAX_PRIVATE_MEDIA_ERROR_BYTES = 16 * 1024;
const ID = /^\d{5,30}$/;
const PHONE = /^[1-9]\d{6,14}$/;
const WAMID = /^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_JSON = 1024 * 1024;
const MIME: Record<string, { kind: MetaMediaKind; extensions: string[]; max: number }> = {
  "image/jpeg": { kind: "image", extensions: ["jpg", "jpeg"], max: 5 * 1024 * 1024 },
  "image/png": { kind: "image", extensions: ["png"], max: 5 * 1024 * 1024 },
  "image/webp": { kind: "sticker", extensions: ["webp"], max: 500 * 1024 },
  "audio/aac": { kind: "audio", extensions: ["aac"], max: META_ATTENTION_MAX_MEDIA_BYTES },
  "audio/mp4": { kind: "audio", extensions: ["m4a", "mp4"], max: META_ATTENTION_MAX_MEDIA_BYTES },
  "audio/mpeg": { kind: "audio", extensions: ["mp3"], max: META_ATTENTION_MAX_MEDIA_BYTES },
  "audio/amr": { kind: "audio", extensions: ["amr"], max: META_ATTENTION_MAX_MEDIA_BYTES },
  "audio/ogg": { kind: "audio", extensions: ["ogg", "opus"], max: META_ATTENTION_MAX_MEDIA_BYTES },
  "video/mp4": { kind: "video", extensions: ["mp4"], max: META_ATTENTION_MAX_MEDIA_BYTES },
  "video/3gpp": { kind: "video", extensions: ["3gp"], max: META_ATTENTION_MAX_MEDIA_BYTES },
  // Deliberately narrower than Meta: no executable, HTML, SVG or Office archive.
  "application/pdf": { kind: "document", extensions: ["pdf"], max: META_ATTENTION_MAX_MEDIA_BYTES },
};
// Receive-only: Meta supports Excel documents. Do not expand the CRM's upload/send formats.
// https://whatsapp.github.io/WhatsApp-Nodejs-SDK/api-reference/messages/document/
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const RECEIVED_MIME = { [XLSX_MIME]: { kind: "document" as const, extensions: ["xlsx"], max: META_ATTENTION_MAX_MEDIA_BYTES } };

export class AttentionMetaError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 502,
    public readonly uncertain = false, public readonly retryable = false, public readonly retryAt?: number) {
    super(message); this.name = "AttentionMetaError";
  }
}
class MetaHttpRejection extends AttentionMetaError {
  constructor(readonly httpStatus: number, readonly graphCode: number | null, readonly graphSubcode: number | null, sending: boolean) {
    super("META_HTTP_ERROR", "Meta no pudo completar la solicitud.", httpStatus === 401 || httpStatus === 403 ? 503 : 502,
      sending && !(httpStatus >= 400 && httpStatus < 500 && graphCode !== null), !sending && (httpStatus === 429 || httpStatus >= 500));
  }
}
function fail(code: string, message: string, status = 400): never { throw new AttentionMetaError(code, message, status); }
function mediaUnavailable(): never {
  fail("META_MEDIA_UNAVAILABLE", "WhatsApp no tiene disponible este archivo.", 404);
}
function dict(value: unknown): Dict { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Dict : {}; }
function list(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function str(value: unknown): string { return typeof value === "string" ? value : ""; }
function validSecret(value: string | undefined): value is string {
  return Boolean(value && value.length >= 8 && value.length <= 8192 && !/[\s\u0000-\u001f\u007f]/.test(value));
}
function safeEqual(a: string, b: string): boolean {
  const x = createHash("sha256").update(a).digest(); const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
}
function mime(value: unknown): string {
  const type=str(value).split(";")[0].trim().toLowerCase();
  const aliases:Record<string,string>={"audio/mp3":"audio/mpeg","audio/x-m4a":"audio/mp4","audio/m4a":"audio/mp4","application/ogg":"audio/ogg"};
  return Object.hasOwn(aliases,type)?aliases[type]:type;
}
function mediaRule(type: string) { return Object.hasOwn(MIME, type) ? MIME[type] : undefined; }
function receivedMediaRule(type: string) { return mediaRule(type) ?? (Object.hasOwn(RECEIVED_MIME, type) ? RECEIVED_MIME[type as keyof typeof RECEIVED_MIME] : undefined); }
function recipient(value: unknown): string {
  const result = str(value).replace(/^\+/, "");
  if (!isMetaRecipient(result) || (str(value).startsWith("+") && !PHONE.test(result))) fail("INVALID_RECIPIENT", "El destinatario de WhatsApp no es válido.");
  return result;
}
function recipientPayload(value: string): { to: string } | { recipient: string } {
  return isMetaBusinessUserId(value) ? { recipient: value } : { to: value };
}
/** Match each message against its explicit identifiers, never contacts[0]. */
function webhookIdentity(message: Dict, phoneField: string, userField: string, contacts: unknown[]) {
  const rawPhone = message[phoneField], rawUser = message[userField];
  const phone = PHONE.test(str(rawPhone)) ? str(rawPhone) : undefined;
  const userId = isMetaBusinessUserId(rawUser) ? rawUser : undefined;
  if ((rawPhone !== undefined && !phone) || (rawUser !== undefined && !userId) || (!phone && !userId)) return null;
  const matching = contacts.map(dict).filter(contact => (phone && contact.wa_id === phone) || (userId && contact.user_id === userId));
  const phones = new Set(phone ? [phone] : []), users = new Set(userId ? [userId] : []);
  for (const contact of matching) {
    if (contact.wa_id !== undefined) {
      if (!PHONE.test(str(contact.wa_id))) return null;
      phones.add(str(contact.wa_id));
    }
    if (contact.user_id !== undefined) {
      if (!isMetaBusinessUserId(contact.user_id)) return null;
      users.add(contact.user_id);
    }
  }
  if (phones.size > 1 || users.size > 1) return null;
  const uniqueProfileValue = (key: string) => {
    const values = new Set(matching.map(contact => safeText(dict(contact.profile)[key], 120)).filter((value): value is string => value !== undefined));
    return values.size === 1 ? [...values][0] : undefined;
  };
  return { recipient: phone ?? userId!, phone: phone ? metaRecipientPhone(phone) : null,
    ...(userId ? { userId } : {}), name: uniqueProfileValue("name") ?? null,
    ...(uniqueProfileValue("username") ? { username: uniqueProfileValue("username") } : {}) };
}
function sendReceipt(result: Dict, to: string): MetaSendReceipt {
  const message = dict(list(result.messages)[0]), contacts = list(result.contacts).map(dict), contact = contacts[0];
  const matches = contacts.length === 1 && (isMetaBusinessUserId(to)
    ? contact.user_id === to && contact.input === to
    : contact.wa_id === to && str(contact.input).replace(/^\+/, "") === to);
  if (result.messaging_product !== "whatsapp" || !WAMID.test(str(message.id)) || !matches)
    throw new AttentionMetaError("INVALID_SEND_RECEIPT", "Meta no confirmó de forma verificable el envío. No lo reenvíes automáticamente.", 502, true);
  return { providerMessageId: str(message.id), recipient: to };
}
function safeText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string" || !value.trim() || value.length > max) return undefined;
  // Best effort display redaction, not a guarantee that arbitrary text contains no secret.
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\b(bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, "$1[oculto]")
    .replace(/\b((?:api[-_ ]?key|contrase[ñn]a|password|otp|pin|c[oó]digo(?: de (?:verificaci[oó]n|seguridad|acceso))?)\s*[:=]?\s*)[^\s,;]{3,}/gi, "$1[oculto]")
    .replace(/\b(?:\d[ -]?){13,19}\b/g, "[dato protegido]");
}
function fileName(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 150 || !/^[\p{L}\p{N} _().-]+$/u.test(value) || value.startsWith(".")) return undefined;
  return value;
}
function isoTimestamp(value: unknown, now: number): string | undefined {
  if (typeof value !== "string" || !/^\d{10}$/.test(value)) return undefined;
  const ms = Number(value) * 1000;
  return ms >= Date.UTC(2020, 0, 1) && ms <= now + 5 * 60_000 ? new Date(ms).toISOString() : undefined;
}
function mediaHash(value: unknown): string | undefined {
  const hash = str(value);
  return /^(?:[a-f0-9]{64}|[A-Za-z0-9+/]{43}=)$/i.test(hash) ? hash : undefined;
}
function paymentReceiptLabel(text: string | undefined) {
  return typeof text==="string"&&text.normalize("NFD").replace(/[\u0300-\u036f]/g,"").trim().replace(/\s+/g," ").toUpperCase()==="YA REALICE EL PAGO";
}
/** An edit event never carries a payment instruction, a new identity or a
 * completed authorization. Only accept the literal document syntax when
 * the original message is subsequently authenticated by storage. */
export function metaEditDocument(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 60) return undefined;
  return /^(?:(?:cc|c[eé]dula(?: corregida)?)\s*:?\s*)?([0-9]{5,12})(?:\s*(?:cc|c[eé]dula))?$/iu.exec(value.trim())?.[1];
}
function readInboundMessageEdit(message: Dict): Pick<MetaInboundMessage,"type"|"text"|"messageEdit"> | null {
  // The Meta Cloud API can announce an edit without the new content or
  // previous WAMID. Record the barrier and request the document again.
  if (message.type === "unsupported" && dict(message.unsupported).type === "edit" &&
      list(message.errors).some(raw => dict(raw).code === 131051)) {
    return {type:"text",text:META_DOCUMENT_EDIT_PENDING,messageEdit:{}};
  }
  if (message.type !== "edit") return null;
  const edit = dict(message.edit), originalMessageId = str(edit.original_message_id);
  if (!WAMID.test(originalMessageId) || originalMessageId === message.id) return null;
  const content = dict(edit.message);
  const correctedDocument = content.type === "text" ? metaEditDocument(dict(content.text).body) : undefined;
  return {type:"text",text:META_DOCUMENT_EDIT_PENDING,messageEdit:{originalMessageId,...(correctedDocument?{correctedDocument}:{})}};
}
export function saraMenuChoice(payload:unknown,text:unknown) {
  if(typeof payload!=="string")return undefined;
  const [version,attemptId,index,...extra]=payload.split(".");
  const choices=version===SARA_MENU_VERSION?SARA_MENU_CHOICES:version==="sara"?SARA_LEGACY_CHOICES:null;
  if(!choices||extra.length||!UUID.test(attemptId)||!/^\d$/.test(index))return undefined;
  const title=choices[Number(index)];
  if(!title||text!==title)return undefined;
  return {attemptId,command:SARA_MENU_COMMANDS[title],selection:{id:payload,title}};
}
// Separate from the retired financing-data lab. The token associates a
// response with an outbound attempt. It never authorizes a financial read.
// Bind the approved interactive Flow to the exact Meta recipient, including
// ordinary business-scoped IDs. The stored prompt still authorizes the reply.
function saraYearFlow(env:Env,recipient:string){
  const id=env.FINSER_SARA_YEAR_FLOW_ID,secret=env.WHATSAPP_ATTENTION_APP_SECRET;
  if(env.FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED!=="true"||env.FINSER_SARA_YEAR_FLOW_ENABLED!=="true"||
    !id||!ID.test(id)||!validSecret(secret)||!(/^573[0-9]{9}$/.test(recipient)||isMetaBusinessUserId(recipient))||!getMetaAttentionScope(env))return null;
  const token=(attempt:string,issued:number)=>{
    const scope=[META_ATTENTION_LINE.wabaId,META_ATTENTION_LINE.phoneNumberId,id,recipient,attempt,issued];
    const mac=createHmac("sha256",secret).update("finser-sara-year-flow-v1\n"+JSON.stringify(scope)).digest("base64url");
    return "sy1."+attempt+"."+issued+"."+mac;
  };
  return {id,token};
}
function readSaraYearReply(message:Dict,recipient:string,env:Env,nowMs:number):Pick<MetaInboundMessage,"type"|"text"|"replyToId"|"saraYearAttemptId">|null{
  const flow=saraYearFlow(env,recipient),context=str(dict(message.context).id);
  const nfm=dict(dict(message.interactive).nfm_reply),raw=str(nfm.response_json);
  if(!flow||!WAMID.test(context)||nfm.name!=="flow"||!raw||raw.length>512)return null;
  // Strict two-key response. Reject duplicate keys, encoded field names
  // and non-string input before reducing to the standard typed-year turn.
  if(raw.includes("\\")||raw.split('"birth_year"').length!==2||raw.split('"flow_token"').length!==2)return null;
  let reply:Dict;
  try{reply=dict(JSON.parse(raw))}catch{return null}
  const year=str(reply.birth_year),token=str(reply.flow_token);
  if(Object.keys(reply).length!==2||!/^(19|20)\d{2}$/.test(year))return null;
  const [tag,attempt,seconds,mac,...extra]=token.split(".");
  if(tag!=="sy1"||!UUID.test(attempt)||!/^\d{10}$/.test(seconds)||!/^[\w-]{43}$/.test(mac)||extra.length)return null;
  const issued=Number(seconds),age=Math.floor(nowMs/1000)-issued;
  if(!Number.isSafeInteger(age)||age<0||age>=300||!safeEqual(flow.token(attempt,issued),token))return null;
  return {type:"text",text:year,replyToId:context,saraYearAttemptId:attempt};
}
function messageContent(message: Dict): Pick<MetaInboundMessage, "type" | "text" | "media" | "replyToId" | "paymentReceiptRequested" | "welcomePermission" | "saraMenuSelection"> | null {
  const context = WAMID.test(str(dict(message.context).id)) ? { replyToId: str(dict(message.context).id) } : {};
  if (message.type === "text") {
    const text = safeText(dict(message.text).body, 16_000);
    return text ? { ...context, type: "text", text,...(paymentReceiptLabel(text)?{paymentReceiptRequested:true as const}:{}) } : null;
  }
  // Payloads and IDs never supply identity, credit IDs or payment facts. Only
  // this explicit customer button requests a server-side receipt lookup.
  if (message.type === "button" || message.type === "interactive") {
    const interactive=dict(message.interactive),kind=str(interactive.type);
    const label=message.type === "button" ? dict(message.button).text
      : ["button_reply","list_reply"].includes(kind) ? dict(interactive[kind]).title : undefined;
    const text=safeText(label,4096);
    const paymentReceiptRequested=(message.type==="button"||kind==="button_reply")&&paymentReceiptLabel(text);
    const payload=message.type==="button" ? dict(message.button).payload : kind==="button_reply" ? dict(interactive[kind]).id : undefined;
    const welcomePermission=parseWelcomePermissionButton(payload,text,context.replyToId);
    // A list selection records only the requested topic. It never establishes
    // credit access, payment evidence, or consent to a financial operation.
    const list=message.type==="interactive"&&kind==="list_reply"?dict(interactive[kind]):undefined;
    const saraMenuSelection=list&&context.replyToId?saraMenuChoice(list.id,label)?.selection:undefined;
    const actionId=str(list?list.id:payload);
    // Legacy malformed public payment labels can still be read as ordinary
    // text. Never reinterpret a damaged versioned action as a typed command.
    const reservedListTitle = list && text && text !== "PAGAR CUOTA" && text !== "MEDIOS DE PAGOS" &&
      Object.hasOwn(SARA_MENU_COMMANDS,text);
    if(!saraMenuSelection && (actionId.startsWith("sara-v") || reservedListTitle))return null;
    const logoutLabel=/^(cerrar sesi[oó]n|olvidar este whatsapp)$/iu.test(text??"");
    const logoutId=/^sara\.[^.]+\.5$/.test(actionId);
    if((logoutLabel||logoutId)&&saraMenuSelection?.title!=="CERRAR SESIÓN")return null;
    return text ? {...context,type:"text",text,...(paymentReceiptRequested?{paymentReceiptRequested:true as const}:{}),...(welcomePermission?{welcomePermission}:{}),...(saraMenuSelection?{saraMenuSelection}:{})} : null;
  }
  if (!["image", "audio", "video", "document", "sticker"].includes(str(message.type))) return null;
  const type = message.type as MetaMediaKind, media = dict(message[type]), mimeType = mime(media.mime_type);
  if (!ID.test(str(media.id))) return null;
  const name = fileName(media.filename), rule = receivedMediaRule(mimeType);
  if (rule?.kind !== type || (mimeType === XLSX_MIME && media.filename !== undefined && (!name || !name.toLowerCase().endsWith(".xlsx")))) {
    if (type !== "document") return null;
    // Preserve the actual message ID, sender and caption without inventing a downloadable attachment.
    const caption = safeText(media.caption, 1024);
    return { ...context, type: "text", text: `${caption ? `${caption}\n\n` : ""}[Documento recibido no compatible${name ? `: ${name}` : ""}]` };
  }
  return { ...context, type, media: { id: str(media.id), mimeType,
    ...(mediaHash(media.sha256) ? { sha256: mediaHash(media.sha256) } : {}),
    ...(fileName(media.filename) ? { fileName: fileName(media.filename) } : {}),
    ...(safeText(media.caption, 1024) ? { caption: safeText(media.caption, 1024) } : {}) } };
}
/** Inspect ZIP records only: never inflate, parse worksheets, render Office or execute workbook content. */
function isReceivedXlsx(b: Buffer): boolean {
  if (b.length < 22 || b.readUInt32LE(0) !== 0x04034b50) return false;
  let end = -1;
  for (let p = b.length - 22; p >= Math.max(0, b.length - 65557); p--) {
    if (b.readUInt32LE(p) === 0x06054b50 && p + 22 + b.readUInt16LE(p + 20) === b.length) { end = p; break; }
  }
  if (end < 0 || b.readUInt16LE(end + 4) || b.readUInt16LE(end + 6)) return false;
  const count = b.readUInt16LE(end + 10), central = b.readUInt32LE(end + 16), size = b.readUInt32LE(end + 12);
  if (!count || count > 4096 || b.readUInt16LE(end + 8) !== count || central + size !== end) return false;
  const names = new Set<string>(), ranges: {start: number; end: number}[] = [];
  let p = central, expanded = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > end || b.readUInt32LE(p) !== 0x02014b50) return false;
    const flags = b.readUInt16LE(p + 8), method = b.readUInt16LE(p + 10), crc = b.readUInt32LE(p + 16);
    const compressed = b.readUInt32LE(p + 20), uncompressed = b.readUInt32LE(p + 24), length = b.readUInt16LE(p + 28);
    const extra = b.readUInt16LE(p + 30), comment = b.readUInt16LE(p + 32), offset = b.readUInt32LE(p + 42);
    if ((flags & ~0x080e) || ![0, 8].includes(method) || !length || length > 1024 || p + 46 + length + extra + comment > end || b.readUInt16LE(p + 34)) return false;
    const rawName = b.subarray(p + 46, p + 46 + length), name = rawName.toString("utf8"), lower = name.toLowerCase();
    const parts = name.replace(/\/$/, "").split("/");
    if (!/^[A-Za-z0-9_().\[\] /-]+$/.test(name) || parts.some(part => !part || part === "." || part === "..") || names.has(lower)) return false;
    if (!(name === "[Content_Types].xml" || /^(?:_rels|docProps|xl)\//.test(name)) || /(?:^|\/)(?:vba[^/]*|macrosheets|dialogsheets|activex|embeddings|customui)(?:\/|\.|$)/i.test(name)) return false;
    const printerSettings = /^xl\/printerSettings\/printerSettings[1-9]\d*\.bin$/i.test(name);
    const drawing = /^xl\/(?:media\/[^/]+\.(?:emf|wmf)|drawings\/vmlDrawing[1-9]\d*\.vml)$/i.test(name);
    if (!name.endsWith("/") && !/\.(?:xml|rels|png|jpe?g|gif|bmp|tiff?)$/i.test(name) && !printerSettings && !drawing) return false;
    if (((b.readUInt32LE(p + 38) >>> 16) & 0xf000) === 0xa000) return false;
    expanded += uncompressed;
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || expanded > 64 * 1024 * 1024 || uncompressed > Math.max(1024 * 1024, compressed * 200) || (method === 0 && compressed !== uncompressed)) return false;
    if (offset + 30 > central || b.readUInt32LE(offset) !== 0x04034b50 || b.readUInt16LE(offset + 6) !== flags || b.readUInt16LE(offset + 8) !== method || b.readUInt16LE(offset + 26) !== length) return false;
    const data = offset + 30 + length + b.readUInt16LE(offset + 28);
    if (data + compressed > central || !b.subarray(offset + 30, offset + 30 + length).equals(rawName)) return false;
    let stop = data + compressed;
    if (flags & 8) {
      if (stop + 12 > central) return false;
      if (b.readUInt32LE(stop) === 0x08074b50) stop += 4;
      if (stop + 12 > central || b.readUInt32LE(stop) !== crc || b.readUInt32LE(stop + 4) !== compressed || b.readUInt32LE(stop + 8) !== uncompressed) return false;
      stop += 12;
    } else if (b.readUInt32LE(offset + 14) !== crc || b.readUInt32LE(offset + 18) !== compressed || b.readUInt32LE(offset + 22) !== uncompressed) return false;
    names.add(lower); ranges.push({start: offset, end: stop}); p += 46 + length + extra + comment;
  }
  ranges.sort((a, c) => a.start - c.start);
  if (p !== end || ranges[0]?.start !== 0 || ranges.at(-1)?.end !== central || ranges.some((range, index) => index > 0 && range.start !== ranges[index - 1].end)) return false;
  return names.has("[content_types].xml") && names.has("_rels/.rels") && names.has("xl/workbook.xml") && [...names].some(name => /^xl\/worksheets\/[^/]+\.xml$/.test(name));
}
function validateMagic(bytes: Uint8Array, type: string): boolean {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const head = b.subarray(0, 32).toString("latin1");
  switch (type) {
    case XLSX_MIME: return isReceivedXlsx(b);
    case "image/jpeg": return b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case "image/png": return b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case "image/webp": return head.startsWith("RIFF") && head.slice(8, 12) === "WEBP";
    case "application/pdf": return head.startsWith("%PDF-") && b.subarray(Math.max(0, b.length - 2048)).includes(Buffer.from("%%EOF"));
    case "audio/ogg": return head.startsWith("OggS") && b.subarray(0, 8192).includes(Buffer.from("OpusHead"));
    case "audio/amr": return head.startsWith("#!AMR\n") || head.startsWith("#!AMR-WB\n");
    case "audio/aac": return b.length > 7 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0;
    case "audio/mpeg": return head.startsWith("ID3") || (b.length > 4 && b[0] === 0xff && (b[1] & 0xe6) === 0xe2);
    case "audio/mp4": case "video/mp4": case "video/3gpp": {
      if (head.slice(4, 8) !== "ftyp") return false;
      const handlers = new Set<string>(); let visited = 0;
      function boxes(start: number, end: number, depth: number): boolean {
        if (depth > 8) return false;
        for (let p = start; p < end;) {
          if (p + 8 > end || ++visited > 4096) return false;
          let size = b.readUInt32BE(p); const name = b.toString("ascii", p + 4, p + 8); let header = 8;
          if (size === 1) { if (p + 16 > end) return false; const wide = b.readBigUInt64BE(p + 8); if (wide > BigInt(b.length)) return false; size = Number(wide); header = 16; }
          if (size === 0) size = end - p;
          if (size < header || p + size > end) return false;
          if (["moov", "trak", "mdia"].includes(name) && !boxes(p + header, p + size, depth + 1)) return false;
          if (name === "hdlr" && size >= header + 12) handlers.add(b.toString("ascii", p + header + 8, p + header + 12));
          p += size;
        }
        return true;
      }
      if (!boxes(0, b.length, 0)) return false;
      return type === "audio/mp4" ? handlers.has("soun") && !handlers.has("vide") : handlers.has("vide");
    }
    default: return false;
  }
}
function validateMedia(input: { bytes: Uint8Array; mimeType: string; fileName?: string; kind?: MetaMediaKind }, received = false) {
  const type = mime(input.mimeType); const rule = received ? receivedMediaRule(type) : mediaRule(type);
  if (!rule || (input.kind && input.kind !== rule.kind)) fail("UNSUPPORTED_MEDIA", "Este formato de archivo no está habilitado.", 415);
  if (!(input.bytes instanceof Uint8Array) || input.bytes.length === 0 || input.bytes.length > rule.max) fail("MEDIA_TOO_LARGE", "El archivo está vacío o excede el límite permitido.", 413);
  if (input.fileName !== undefined && (!fileName(input.fileName) || !rule.extensions.includes(input.fileName.split(".").pop()?.toLowerCase() || ""))) fail("INVALID_MEDIA_NAME", "El nombre y la extensión del archivo no corresponden al formato.");
  if (!validateMagic(input.bytes, type)) fail("INVALID_MEDIA_CONTENT", "El contenido del archivo no corresponde al formato declarado.", 415);
  if (type === "image/webp") {
    const sticker=readAttentionSticker(input.bytes);
    if(!sticker)fail("INVALID_MEDIA_CONTENT","El archivo no contiene un sticker WebP válido.",415);
    if(sticker.width!==512 || sticker.height!==512)fail("INVALID_STICKER_DIMENSIONS","El sticker debe medir 512 × 512 píxeles.",415);
    if(input.bytes.length>(sticker.animated?500:100)*1024)fail("MEDIA_TOO_LARGE",sticker.animated?"El sticker animado excede 500 KB.":"El sticker estático excede 100 KB.",413);
  }
  return { mimeType: type, kind: rule.kind, size: input.bytes.length };
}
export function validateMetaAttentionMedia(input: { bytes: Uint8Array; mimeType: string; fileName?: string; kind?: MetaMediaKind }) { return validateMedia(input); }

export function createMetaAttentionAdapter(options: Options = {}) {
  const env = options.env ?? process.env; const transport = options.fetch ?? fetch; const now = options.now ?? Date.now;
  // Parser-only adapters never initialize the database. Every actual Graph
  // request uses the durable WABA guard, including reads and media uploads.
  let sharedRateGuard: Promise<ReturnType<typeof createMetaRateLimitGuard>> | undefined;
  const rateGuard = () => options.rateLimitGuard ? Promise.resolve(options.rateLimitGuard)
    : (sharedRateGuard ??= import("./prisma").then(({ default: database }) => createMetaRateLimitGuard(database, { now })));
  const rateError = (error: unknown) => error instanceof MetaRateLimitError
    ? new AttentionMetaError(error.code, "Meta limitó temporalmente las solicitudes de esta cuenta.", 429, false, false, error.retryAt)
    : new AttentionMetaError("META_RATE_LIMIT_STORAGE_FAILED", "No fue posible verificar la disponibilidad del canal de Meta.", 503);
  const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? 20_000, 30_000));
  // Reuse provider identity within the existing five-second allowance.
  // Sharing the positive check also coalesces simultaneous sends. A rotated
  // token, version or business scope has a different opaque fingerprint.
  const verificationCache = options.verificationCache ?? (options.fetch ? createAttentionMetaVerificationCache() : sharedAttentionMetaVerificationCache);
  const sameConfig = (a: Config, b: Config) => a.token === b.token && a.version === b.version && a.phoneNumberId === b.phoneNumberId && a.wabaId === b.wabaId;
  const configKey = (cfg: Config) => createHash("sha256").update(JSON.stringify([cfg.token,cfg.version,cfg.phoneNumberId,cfg.wabaId])).digest("hex");
  // A request can reuse only its own most recent successful upload once. This
  // is not a client-supplied receipt or a cache of downloaded/private media.
  let uploadedReceipt: { id: string; key: string; checkedAt: number; kind: MetaMediaKind; mimeType: string; size: number } | null = null;
  function scope(): MetaScope {
    const selected = getMetaAttentionScope(env);
    if (!selected) fail("META_SCOPE_CONFIG", "La línea de Atención no coincide con la autorizada.", 503);
    return selected;
  }
  function config(): Config {
    const selected = scope();
    if (!validSecret(env.WHATSAPP_ATTENTION_ACCESS_TOKEN)) fail("META_NOT_CONFIGURED", "Falta la credencial privada de Atención.", 503);
    const version = env.WHATSAPP_GRAPH_API_VERSION;
    if (!version || !/^v\d{2}\.0$/.test(version)) fail("META_NOT_CONFIGURED", "Falta una versión válida de Graph API.", 503);
    return { ...selected, token: env.WHATSAPP_ATTENTION_ACCESS_TOKEN, version };
  }
  function enabled() {
    if (env.WHATSAPP_ATTENTION_SEND_ENABLED !== "true") fail("META_SEND_DISABLED", "El envío desde Atención todavía no está habilitado.", 503);
    if (env.WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED !== "true") fail("META_CUTOVER_REQUIRED", "Falta confirmar la coordinación de la IA antes de responder.", 409);
  }
  function status() {
    const missing: string[] = [];
    for (const key of ["WHATSAPP_ATTENTION_ACCESS_TOKEN", "WHATSAPP_ATTENTION_APP_SECRET", "WHATSAPP_ATTENTION_VERIFY_TOKEN"]) if (!validSecret(env[key])) missing.push(key);
    if (env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID !== META_ATTENTION_LINE.phoneNumberId) missing.push("WHATSAPP_ATTENTION_PHONE_NUMBER_ID");
    if (env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID !== META_ATTENTION_LINE.wabaId) missing.push("WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID");
    if (!/^v\d{2}\.0$/.test(env.WHATSAPP_GRAPH_API_VERSION ?? "")) missing.push("WHATSAPP_GRAPH_API_VERSION");
    return { configured: missing.length === 0, webhookReady: !missing.some(k => k !== "WHATSAPP_ATTENTION_ACCESS_TOKEN" && k !== "WHATSAPP_GRAPH_API_VERSION"),
      sendEnabled: env.WHATSAPP_ATTENTION_SEND_ENABLED === "true", cutoverConfirmed: env.WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED === "true",
      canSend: missing.length === 0 && env.WHATSAPP_ATTENTION_SEND_ENABLED === "true" && env.WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED === "true", missing };
  }
  function verifyWebhookChallenge(params: URLSearchParams): string {
    scope(); const token = env.WHATSAPP_ATTENTION_VERIFY_TOKEN;
    if (!validSecret(token)) fail("META_NOT_CONFIGURED", "La verificación de Atención no está configurada.", 503);
    for (const key of ["hub.mode", "hub.verify_token", "hub.challenge"]) if (params.getAll(key).length !== 1) fail("INVALID_CHALLENGE", "Verificación no válida.", 403);
    if (params.get("hub.mode") !== "subscribe" || !safeEqual(params.get("hub.verify_token") ?? "", token)) fail("INVALID_CHALLENGE", "Verificación no válida.", 403);
    const challenge = params.get("hub.challenge") ?? "";
    if (!/^\d{1,128}$/.test(challenge)) fail("INVALID_CHALLENGE", "Verificación no válida.", 403);
    return challenge;
  }
  function parseWebhook(rawBody: Uint8Array, signature: string | null): MetaWebhookEvents {
    const selected = scope(); const secret = env.WHATSAPP_ATTENTION_APP_SECRET;
    if (!validSecret(secret)) fail("META_NOT_CONFIGURED", "La firma de Atención no está configurada.", 503);
    if (!(rawBody instanceof Uint8Array) || rawBody.length === 0 || rawBody.length > META_ATTENTION_MAX_WEBHOOK_BYTES) fail("WEBHOOK_TOO_LARGE", "El evento excede el límite permitido.", 413);
    if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) fail("INVALID_SIGNATURE", "Firma de evento no válida.", 401);
    const digest = createHmac("sha256", secret).update(rawBody).digest();
    if (!timingSafeEqual(digest, Buffer.from(signature.slice(7), "hex"))) fail("INVALID_SIGNATURE", "Firma de evento no válida.", 401);
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody)); } catch { fail("INVALID_WEBHOOK", "El evento no tiene un formato válido."); }
    const body = dict(parsed); const events: MetaWebhookEvents & { echoes: MetaMessageEcho[] } = { scope: selected, messages: [], echoes: [], statuses: [], ignored: 0 };
    if (body.object !== "whatsapp_business_account") { events.ignored++; return events; }
    for (const item of list(body.entry)) {
      const entry = dict(item);
      if (entry.id !== selected.wabaId) { events.ignored++; continue; }
      for (const changeRaw of list(entry.changes)) {
        const change = dict(changeRaw); const value = dict(change.value);
        if (!["messages", "smb_message_echoes"].includes(str(change.field)) || value.messaging_product !== "whatsapp" || dict(value.metadata).phone_number_id !== selected.phoneNumberId) { events.ignored++; continue; }
        if (change.field === "smb_message_echoes") {
          const businessPhone = META_ATTENTION_LINE.displayPhone.slice(1);
          for (const raw of list(value.message_echoes)) {
            const message = dict(raw), from = str(message.from), id = str(message.id), timestamp = isoTimestamp(message.timestamp, now());
            const identity = webhookIdentity(message, "to", "to_user_id", list(value.contacts));
            if (from !== businessPhone || !identity || identity.recipient === businessPhone
              || (identity.userId && list(value.contacts).some(rawContact => dict(rawContact).user_id === identity.userId && dict(rawContact).wa_id === businessPhone))
              || !WAMID.test(id) || !timestamp
              || (message.recipient_type !== undefined && message.recipient_type !== "individual")
              || message.group_id !== undefined || value.group_id !== undefined) { events.ignored++; continue; }
            const content = messageContent(message);
            if (!content) { events.ignored++; continue; }
            const { recipient: to, ...peer } = identity;
            events.echoes.push({ id, from, to, ...peer, name: null, timestamp, ...content });
          }
          continue;
        }
        for (const raw of list(value.messages)) {
          const message = dict(raw), id = str(message.id), timestamp = isoTimestamp(message.timestamp, now());
          const identity = webhookIdentity(message, "from", "from_user_id", list(value.contacts));
          if (!identity || !WAMID.test(id) || !timestamp || message.group_id !== undefined || value.group_id !== undefined
            || (message.recipient_type !== undefined && message.recipient_type !== "individual")) { events.ignored++; continue; }
          const content = message.type==="edit"||message.type==="unsupported" ? readInboundMessageEdit(message)
            : message.type==="interactive"&&dict(message.interactive).type==="nfm_reply"
              ? readSaraYearReply(message,identity.recipient,env,now()) : messageContent(message);
          if (content) { const { recipient: from, ...peer } = identity; events.messages.push({ id, from, ...peer, timestamp, ...content }); }
          else events.ignored++;
        }
        for (const raw of list(value.statuses)) {
          const event = dict(raw); const timestamp = isoTimestamp(event.timestamp, now());
          const identity = webhookIdentity(event, "recipient_id", "recipient_user_id", list(value.contacts));
          if (!WAMID.test(str(event.id)) || !identity || !timestamp || !["sent", "delivered", "read", "failed"].includes(str(event.status))) { events.ignored++; continue; }
          events.statuses.push({ id: str(event.id), recipient: identity.recipient, ...(identity.userId ? { userId: identity.userId } : {}), timestamp, status: event.status as MetaDeliveryStatus["status"],
            errorCodes: list(event.errors).map(error => dict(error).code).filter((code): code is number => Number.isSafeInteger(code) && Number(code) >= 0).slice(0, 20),
            ...(UUID.test(str(event.biz_opaque_callback_data)) ? { requestId: str(event.biz_opaque_callback_data) } : {}) });
        }
      }
    }
    return events;
  }
  async function readBytes(response: Response, max: number, signal: AbortSignal): Promise<Uint8Array> {
    const declared = response.headers.get("content-length");
    if (declared && (!/^\d+$/.test(declared) || Number(declared) > max)) { await response.body?.cancel(); fail("RESPONSE_TOO_LARGE", "Meta devolvió un contenido que excede el límite.", 502); }
    if (!response.body) fail("INVALID_RESPONSE", "Meta devolvió una respuesta vacía.", 502);
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    try { for (;;) {
      if (signal.aborted) throw Object.assign(new Error("Request aborted"), { name: "AbortError" });
      const { done, value } = await reader.read();
      if (signal.aborted) throw Object.assign(new Error("Request aborted"), { name: "AbortError" });
      if (done) break; total += value.length; if (total > max) { await reader.cancel(); fail("RESPONSE_TOO_LARGE", "Meta devolvió un contenido que excede el límite.", 502); } chunks.push(value);
    } }
    finally { signal.removeEventListener("abort", cancel); reader.releaseLock(); }
    return Buffer.concat(chunks, total);
  }
  function requestOperation(url: URL, sending: boolean, method = "GET") {
    return sending ? "send" : url.origin !== GRAPH ? "private_media" : url.pathname.endsWith("/message_templates") ? "templates"
      : method === "POST" && url.pathname.endsWith("/media") ? "upload_media"
      : url.pathname.endsWith("/phone_numbers") ? "waba_phones" : url.pathname.endsWith(`/${META_ATTENTION_LINE.phoneNumberId}`) ? "phone"
      : method === "GET" && /^\/v\d{2}\.0\/\d{5,30}$/.test(url.pathname) ? "metadata" : "graph";
  }
  async function assertGraphAllowed() {
    const selectedScope = scope();
    try { await (await rateGuard()).assertAllowed(selectedScope); }
    catch (error) { throw rateError(error); }
  }
  async function requestOnce(url: URL, init: RequestInit, max: number, sending: boolean, budgetMs: number, beforePost?: () => void, withSendGuard?: SendGuard): Promise<{ response: Response; bytes: Uint8Array }> {
    if (url.origin === GRAPH) await assertGraphAllowed();
    const controller = new AbortController();
    let attempted = false, callbackEntered = false;
    const stage: { guardFailure?: { error: unknown } } = {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(new Error("Request deadline"), { name: "AbortError" }));
        controller.abort();
      }, budgetMs);
    });
    try {
      const networkOnly = async () => {
        callbackEntered = true;
        if(controller.signal.aborted)throw Object.assign(new Error("Request aborted"),{name:"AbortError"});
        beforePost?.(); attempted = true;
        const response = await transport(url, { ...init, redirect: "error", cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) { void response.body?.cancel().catch(() => undefined); throw Object.assign(new Error("Request aborted"), { name: "AbortError" }); }
        const privateMediaFailure = !response.ok && url.hostname === PRIVATE_MEDIA_HOST;
        let bytes: Uint8Array;
        try {
          bytes = await readBytes(response, privateMediaFailure ? MAX_PRIVATE_MEDIA_ERROR_BYTES : max, controller.signal);
        } catch (error) {
          if (!privateMediaFailure || !(error instanceof AttentionMetaError)
            || !["RESPONSE_TOO_LARGE", "INVALID_RESPONSE"].includes(error.code)) throw error;
          // A private CDN rejection can have a larger body than the media and
          // does not need a readable payload to preserve the HTTP status.
          bytes = new Uint8Array();
        }
        return { response, bytes };
      };
      const work = (async () => {
        let read;
        try { read=withSendGuard?await withSendGuard(networkOnly):await networkOnly(); }
        catch(error){if(withSendGuard&&!callbackEntered)stage.guardFailure={error};throw error;}
        if(withSendGuard&&!attempted)fail("FINANCIAL_GUARD_REQUIRED","No se confirmó la validación financiera del envío.",409);
        return read;
      })();
      const { response, bytes } = await Promise.race([work, deadline]);
      if (!response.ok) {
        // Only a structured Graph rejection proves a send was not accepted.
        let graphError = false;
        let providerError: Dict = {};
        try { providerError = dict(dict(JSON.parse(Buffer.from(bytes).toString("utf8"))).error); graphError = Number.isInteger(providerError.code); } catch { /* no raw provider payload in errors */ }
        // Provider descriptions can contain credentials or customer data. Only
        // fixed stages and bounded numeric/boolean diagnostics reach the log.
        const numeric = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
        console.warn("[attention-meta-http]", JSON.stringify({ operation: requestOperation(url, sending, init.method), httpStatus: response.status,
          ...(numeric(providerError.code) ? { graphCode: providerError.code } : {}),
          ...(numeric(providerError.error_subcode) ? { graphSubcode: providerError.error_subcode } : {}),
          ...(typeof providerError.is_transient === "boolean" ? { isTransient: providerError.is_transient } : {}) }));
        if (url.origin === GRAPH && isMetaRateLimitResponse(response.status, graphError ? providerError.code as number : null)) {
          try {
            const observed = await (await rateGuard()).observe(scope(), { status: response.status, code: graphError ? providerError.code as number : null, headers: response.headers });
            if (observed.limited && observed.retryAt !== null) throw new MetaRateLimitError(observed.retryAt);
          } catch (error) { throw rateError(error); }
        }
        throw new MetaHttpRejection(response.status, graphError ? providerError.code as number : null,
          numeric(providerError.error_subcode) ? providerError.error_subcode as number : null, sending);
      }
      return { response, bytes };
    } catch (error) {
      // Business guards retain their own authorization/financial error. An
      // adapter deadline while the guard is still waiting is handled below.
      if(stage.guardFailure&&stage.guardFailure.error===error)throw error;
      if (error instanceof AttentionMetaError) {
        if (sending && attempted && !error.uncertain && !["META_HTTP_ERROR", "META_RATE_LIMITED", "META_RATE_LIMIT_STORAGE_FAILED"].includes(error.code)) throw new AttentionMetaError(error.code, error.message, error.status, true, false);
        throw error;
      }
      // Transport diagnostics must never include raw errors, signed URLs,
      // headers, credentials or customer identifiers.
      const cause=dict(dict(error).cause),code=str(cause.code)||str(dict(error).code);
      const safeCodes=new Set(["ENOTFOUND","EAI_AGAIN","ENETUNREACH","EHOSTUNREACH","ECONNRESET","ECONNREFUSED","ETIMEDOUT","EPIPE","ERR_INVALID_URL","ERR_INVALID_ARG_TYPE",
        "ERR_INVALID_CHAR","ERR_INVALID_HTTP_TOKEN","ERR_SSL_WRONG_VERSION_NUMBER","ERR_TLS_CERT_ALTNAME_INVALID","CERT_HAS_EXPIRED","DEPTH_ZERO_SELF_SIGNED_CERT",
        "UNABLE_TO_VERIFY_LEAF_SIGNATURE","UND_ERR_CONNECT_TIMEOUT","UND_ERR_HEADERS_TIMEOUT","UND_ERR_BODY_TIMEOUT","UND_ERR_SOCKET"]);
      const name=str(dict(error).name),operation=requestOperation(url,sending,init.method);
      console.warn("[attention-meta-transport]",JSON.stringify({operation,error:["TypeError","ReferenceError","AbortError","TimeoutError","Error"].includes(name)?name:"UnknownError",
        cause:safeCodes.has(code)?code:"UNKNOWN",aborted:controller.signal.aborted}));
      throw new AttentionMetaError("META_UNAVAILABLE", "No fue posible completar la conexión con Meta.", 502, sending && attempted, !sending);
    } finally { if (timer) clearTimeout(timer); }
  }
  async function request(url: URL, init: RequestInit, max: number, sending = false, beforePost?: () => void, withSendGuard?: SendGuard): Promise<{ response: Response; bytes: Uint8Array }> {
    // Reads may recover once from a transient connection failure. Uploads and
    // message/template POSTs are never repeated, even when no response arrives.
    const started = Date.now();
    for (let attempt = 1; ; attempt++) {
      try { return await requestOnce(url, init, max, sending, Math.max(1, timeoutMs - (Date.now() - started)), beforePost, withSendGuard); }
      catch (error) {
        if (init.method !== "GET" || sending || attempt !== 1 || !(error instanceof AttentionMetaError) || !error.retryable || Date.now() - started + 250 >= timeoutMs) throw error;
        console.warn("[attention-meta-read-retry]", JSON.stringify({ operation: requestOperation(url, false, init.method), attempt: 2,
          code: /^[A-Z0-9_:-]{1,80}$/.test(error.code) ? error.code : "UNKNOWN", delayMs: 250 }));
        await new Promise<void>(resolve => setTimeout(resolve, 250));
        if (Date.now() - started >= timeoutMs) throw error;
      }
    }
  }
  async function graph(path: string, query: Record<string, string> = {}, body?: Dict | FormData, sending = false, beforePost?: () => void, withSendGuard?: SendGuard): Promise<Dict> {
    const cfg = config(); const url = new URL(`${GRAPH}/${cfg.version}/${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const headers: Record<string, string> = { Authorization: `Bearer ${cfg.token}` };
    if (body && !(body instanceof FormData)) headers["Content-Type"] = "application/json";
    const { bytes } = await request(url, { method: body ? "POST" : "GET", headers, ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}) }, MAX_JSON, sending, beforePost, withSendGuard);
    try { const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.error) throw new Error(); return parsed; }
    catch { throw new AttentionMetaError("INVALID_RESPONSE", "Meta devolvió una respuesta no válida.", 502, sending); }
  }
  async function verifyConnection() {
    const cfg = config();
    const key = configKey(cfg);
    const value = await verificationCache.verify(key, now, async (): Promise<AttentionVerifiedMetaConnection> => {
      const [phone, firstPage] = await Promise.all([
        graph(cfg.phoneNumberId, { fields: "id,display_phone_number" }),
        graph(`${cfg.wabaId}/phone_numbers`, { fields: "id,display_phone_number", limit: "100" }),
      ]);
      const matches = (item: Dict) => item.id === cfg.phoneNumberId && str(item.display_phone_number).replace(/[+\s()-]/g, "") === META_ATTENTION_LINE.displayPhone.slice(1);
      if (!matches(phone)) fail("META_SCOPE_MISMATCH", "Meta no confirmó la línea autorizada de Atención.", 503);
      let result = firstPage; const seen = new Set<string>();
      for (let page = 0; page < 10; page++) {
        if (list(result.data).some(item => matches(dict(item)))) {
          if (!sameConfig(cfg, config())) fail("META_SCOPE_CONFIG", "La configuración del canal cambió. Vuelve a verificar la conexión.", 503);
          const value = { phoneNumberId: cfg.phoneNumberId, wabaId: cfg.wabaId, displayPhone: META_ATTENTION_LINE.displayPhone };
          return value;
        }
        const paging = dict(result.paging), next = str(dict(paging.cursors).after);
        if (page === 9 || !paging.next || !next || next.length > 2048 || seen.has(next)) break;
        seen.add(next);
        result = await graph(`${cfg.wabaId}/phone_numbers`, { fields: "id,display_phone_number", limit: "100", after: next });
      }
      fail("META_SCOPE_MISMATCH", "Meta no confirmó que la línea pertenezca a la cuenta autorizada.", 503);
    }, assertGraphAllowed); // On reuse only: no Graph GET would otherwise check the shared WABA pause.
    // Each waiter checks its own current configuration, even when another
    // request supplied the shared successful verification.
    if (!sameConfig(cfg, config())) fail("META_SCOPE_CONFIG", "La configuración del canal cambió. Vuelve a verificar la conexión.", 503);
    return { ...value };
  }
  function validateSendBase(input: Omit<MetaSendInput,"lastInboundAt">, beforeSend: BeforeSend) {
    config(); enabled();
    if (!status().configured) fail("META_NOT_CONFIGURED", "Falta completar la configuración privada del canal de Atención.", 503);
    if (input.cutoverConfirmed !== true) fail("META_CUTOVER_REQUIRED", "La conversación no está habilitada para respuesta humana.", 409);
    if (!UUID.test(input.attemptId) || typeof beforeSend !== "function") fail("INVALID_ATTEMPT", "Falta un intento de envío autorizado.");
    return recipient(input.recipient);
  }
  function validateSend(input: MetaSendInput, beforeSend: BeforeSend) {
    const to=validateSendBase(input,beforeSend);
    if (typeof input.lastInboundAt !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/.test(input.lastInboundAt)) fail("SERVICE_WINDOW_CLOSED", "La conversación no tiene una ventana de respuesta válida.", 409);
    const incoming = Date.parse(input.lastInboundAt); const age = now() - incoming;
    if (!Number.isFinite(age) || age < 0 || age >= 24 * 60 * 60_000) fail("SERVICE_WINDOW_CLOSED", "La ventana de 24 horas está cerrada; se necesita una plantilla aprobada.", 409);
    return to;
  }
  async function listManualTemplates(name?: string): Promise<MetaManualTemplate[]> {
    config(); await verifyConnection();
    let after=""; const seen=new Set<string>(), templates:MetaManualTemplate[]=[];
    for(let page=0;page<10;page++){
      const result=await graph(`${scope().wabaId}/message_templates`,{fields:"id,name,status,language,category,parameter_format,components",limit:"100",...(name?{name}:{}),...(after?{after}:{})});
      for(const raw of list(result.data)){const template=readMetaManualTemplate(raw);if(template){
        if(template.headerImageUrl && !metaAutomationHeaderUrl(env.WHATSAPP_AUTOMATIONS_2DIAS_HEADER_IMAGE_URL||"","2dias")){
          template.available=false;template.reason="La imagen aprobada de esta plantilla todavía no está configurada.";
        }
        templates.push(template);
      }}
      const paging=dict(result.paging),next=str(dict(paging.cursors).after);
      if(!paging.next)return templates.sort((a,b)=>a.name.localeCompare(b.name)||a.language.localeCompare(b.language));
      if(!next||next.length>2048||seen.has(next))break;seen.add(next);after=next;
    }
    fail("TEMPLATE_CATALOGUE_INCOMPLETE","No fue posible obtener el catálogo completo de plantillas. Inténtalo nuevamente.",503);
  }
  async function prepareTemplateMedia(snapshot:MetaTemplateSnapshot){
    compileMetaTemplate(snapshot);config();enabled();
    if(snapshot.definition.name!=="2dias" || snapshot.definition.headerImageUrl!=="/whatsapp/templates/2dias.png" || snapshot.financial?.templateName!=="2dias")
      fail("INVALID_TEMPLATE_IMAGE","Esta plantilla no admite una imagen manual.",409);
    const url=metaAutomationHeaderUrl(env.WHATSAPP_AUTOMATIONS_2DIAS_HEADER_IMAGE_URL||"","2dias");
    if(!url)fail("INVALID_TEMPLATE_IMAGE","La imagen aprobada de esta plantilla todavía no está configurada.",503);
    // Fixed first-party asset, no Authorization header and no redirects.
    const downloaded=await request(new URL(url),{method:"GET"},5*1024*1024);
    const mimeType=mime(downloaded.response.headers.get("content-type"));
    const validated=validateMetaAttentionMedia({bytes:downloaded.bytes,mimeType,fileName:"2dias.png",kind:"image"});
    const uploaded=await uploadMedia({bytes:downloaded.bytes,mimeType:validated.mimeType,fileName:"2dias.png",kind:"image"});
    return {mediaId:uploaded.mediaId,attachment:{kind:"image" as const,mimeType:validated.mimeType,fileName:"2dias.png",
      sha256:createHash("sha256").update(downloaded.bytes).digest("hex"),size:downloaded.bytes.length}};
  }
  async function sendTemplate(input: Omit<MetaSendInput,"lastInboundAt"> & {snapshot:MetaTemplateSnapshot;headerMediaId?:string},beforeSend:BeforeSend,
    withSendGuard?:<T>(send:()=>Promise<T>)=>Promise<T>,onPost?:()=>void): Promise<MetaSendReceipt> {
    const to=validateSendBase(input,beforeSend), expected=input.snapshot.definition;
    const matches=(await listManualTemplates(expected.name)).filter(t=>t.key===expected.key);
    if(matches.length!==1||matches[0].revision!==expected.revision)fail("TEMPLATE_CHANGED","La plantilla cambió o dejó de estar aprobada. Actualiza el catálogo y revísala antes de confirmar.",409);
    const compiled=compileMetaTemplate({...input.snapshot,definition:matches[0]});
    if(matches[0].headerImageUrl){
      if(!ID.test(input.headerMediaId||""))fail("INVALID_TEMPLATE_IMAGE","Hace falta la imagen aprobada de la plantilla.",409);
      compiled.template.components=[{type:"header",parameters:[{type:"image",image:{id:input.headerMediaId}}]},...(compiled.template.components||[])];
    }else if(input.headerMediaId)fail("INVALID_TEMPLATE_IMAGE","Esta plantilla no admite una imagen.",409);
    if(input.snapshot.financial&&!withSendGuard)fail("FINANCIAL_GUARD_REQUIRED","Falta validar el crédito antes del envío.",409);
    validateSendBase(input,beforeSend);await beforeSend();validateSendBase(input,beforeSend);
    let invoked=false, attempted=false;
    const send=async()=>{
      if(invoked)fail("SEND_ALREADY_STARTED","Este envío ya se inició.",409);invoked=true;
      validateSendBase(input,beforeSend);
      return graph(`${scope().phoneNumberId}/messages`,{},{messaging_product:"whatsapp",recipient_type:"individual",...recipientPayload(to),
        type:"template",template:compiled.template,biz_opaque_callback_data:input.attemptId},true,()=>{validateSendBase(input,beforeSend);if(attempted)fail("SEND_ALREADY_STARTED","Este envío ya se inició.",409);onPost?.();attempted=true;},withSendGuard);
    };
    const result=await send();
    if(!attempted)fail("FINANCIAL_GUARD_REQUIRED","No se confirmó la validación financiera del envío.",409);
    return sendReceipt(result,to);
  }
  async function send(input: MetaSendInput, body: Dict, beforeSend: BeforeSend): Promise<MetaSendReceipt> {
    if (input.replyToId !== undefined && !WAMID.test(input.replyToId)) fail("INVALID_REPLY_CONTEXT", "El mensaje de respuesta no es válido.");
    const cfg = config();
    const to = validateSend(input, beforeSend); await verifyConnection();
    const validateVerified = () => {
      if (!sameConfig(cfg, config())) fail("META_SCOPE_CONFIG", "La configuración del canal cambió. Vuelve a verificar la conexión.", 503);
      validateSend(input, beforeSend);
    };
    validateVerified();
    // The request checks the durable rate limit before advancing the outbox.
    // Then claim and validate immediately before its single network call.
    const claim: SendGuard = async network => {
      validateVerified(); await beforeSend(); validateVerified();
      return network();
    };
    const result = await graph(`${scope().phoneNumberId}/messages`, {}, { messaging_product: "whatsapp", recipient_type: "individual", ...recipientPayload(to),
      biz_opaque_callback_data: input.attemptId, ...(input.replyToId ? { context: { message_id: input.replyToId } } : {}), ...body }, true, validateVerified, claim);
    return sendReceipt(result,to);
  }
  async function sendSaraMenu(input: MetaSendInput & {text:string;presentationText?:string}, beforeSend: BeforeSend) {
    const text=input.text;
    const prefix="*Sara · FINSER PAY:*\n";
    const visible=input.presentationText??text;
    if(input.presentationText!==undefined&&(!text.startsWith(prefix)||!visible.startsWith(prefix)||!visible.slice(prefix.length).trim()||
      visible.length>4096||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(visible)))
      fail("INVALID_TEXT","La presentación del mensaje no es válida.");
    const outgoing={...input,text:visible};
    if(!text.startsWith(prefix) || text.length>1024 || !text.trim()) return sendText(outgoing,beforeSend);
    const body=text.slice("*Sara · FINSER PAY:*\n".length);
    const interactiveBody=(value:string)=>{
      if(value.length>1024)fail("INVALID_TEXT","La presentación del mensaje interactivo es demasiado larga.");
      return {text:value};
    };
    if(body===saraReadSessionPrompt||body===saraReadSessionRetry){
      // Keep the challenge text used to verify a reply in the outbox intact.
      // Explain the scope of a session before opening the Flow or typing a year.
      const disclosure=env.FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED==='true'&&env.FINSER_MOVIL_COLLECTIONS_LIVE_SARA_EXTENSIONS_ENABLED==='true'
        ?'\n\nDurante esa sesión también podrás confirmar prórrogas si tu crédito aplica.':'';
      const prompt=visible+disclosure;
      const flow=saraYearFlow(env,input.recipient);
      if(flow&&UUID.test(input.attemptId)&&input.replyToId&&WAMID.test(input.replyToId)){
        const parameters={mode:"published",flow_message_version:"3",flow_id:flow.id,
          flow_token:flow.token(input.attemptId,Math.floor(now()/1000)),flow_cta:"Ingresar año",flow_action:"navigate",flow_action_payload:{screen:"SARA_YEAR"}};
        const receipt=await send(input,{type:"interactive",interactive:{type:"flow",body:interactiveBody(prompt),action:{name:"flow",parameters}}},beforeSend);
        console.info("[attention-meta] sara-year-flow-accepted");
        return receipt;
      }
      console.info("[attention-meta] sara-year-text-entry",flow?"missing-reply-context":"flow-unavailable");
      return sendText({...outgoing,text:prompt},beforeSend);
    }
    if(body===saraBirthyearOffer&&env.FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED==='true'){
      return send(input,{type:"interactive",interactive:{type:"button",body:interactiveBody(visible),action:{buttons:[{
        type:"reply",reply:{id:"sara-holder."+input.attemptId+".0",title:"VALIDAR IDENTIDAD"}
      }]}}},beforeSend);
    }
    // Only the exact native reply for an identified credit opens the list.
    // Ordinary greetings, clarification and unverified lookups remain text.
    if(body===saraIdentifiedMenu){
      return send(input,{type:"interactive",interactive:{type:"list",body:interactiveBody(visible),action:{
        button:"Ver opciones",sections:[{rows:SARA_MENU_CHOICES.map((title,index)=>({
          id:SARA_MENU_VERSION+"."+input.attemptId+"."+index,title,
          ...(title==="DESCARGAR ÚLTIMO RECIBO"?{description:"De pago · PDF"}:{}),
        }))}]
      }}},beforeSend);
    }
    const menuBody=saraEconomicCatalog.find(entry=>entry.kind==='greeting'&&entry.variants.includes(body))?.baselines[0]??saraLearningCatalog.find(entry=>entry.alternative===body)?.baseline??body;
    const extensionLabels=saraExtensionLabels(menuBody);
    const labels=extensionLabels.length?extensionLabels:menuBody.includes("elige Pagar cuota")?["Pagar cuota","Cambiar cédula"]:[];
    if(!labels.length)return sendText(outgoing,beforeSend);
    // The receiver verifies the prior delivered terms, inbound context and current credit under lock.
    return send(input,{type:"interactive",interactive:{type:"button",body:interactiveBody(visible),action:{buttons:labels.map((title,index)=>({
      type:"reply",reply:{id:"sara."+input.attemptId+"."+index,title}
    }))}}},beforeSend);
  }
  async function sendText(input: MetaSendInput & { text: string }, beforeSend: BeforeSend) {
    if (typeof input.text !== "string" || !input.text.trim() || input.text.length > 4096 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.text)) fail("INVALID_TEXT", "El mensaje debe contener entre 1 y 4096 caracteres válidos.");
    return send(input, { type: "text", text: { body: input.text, preview_url: false } }, beforeSend);
  }
  async function uploadMedia(input: { bytes: Uint8Array; mimeType: string; fileName: string; kind?: MetaMediaKind }) {
    uploadedReceipt = null;
    config(); enabled(); const validated = validateMetaAttentionMedia(input); await verifyConnection();
    const form = new FormData(); form.set("messaging_product", "whatsapp"); form.set("type", validated.mimeType);
    form.set("file", new Blob([new Uint8Array(input.bytes)], { type: validated.mimeType }), input.fileName);
    const cfg = config(), dispatchedAt = now();
    const result = await graph(`${cfg.phoneNumberId}/media`, {}, form);
    if (!ID.test(str(result.id))) fail("INVALID_MEDIA_RECEIPT", "Meta no confirmó la carga del archivo.", 502);
    const checkedAt = now();
    try {
      if (sameConfig(cfg, config()) && Number.isFinite(dispatchedAt) && Number.isFinite(checkedAt) && checkedAt >= dispatchedAt) {
        uploadedReceipt = { id: str(result.id), key: configKey(cfg), checkedAt, kind: validated.kind, mimeType: validated.mimeType, size: validated.size };
      }
    } catch { /* A changed configuration gets the ordinary metadata check at send time. */ }
    return { mediaId: str(result.id) };
  }
  async function mediaMetadata(mediaId: string, received = false) {
    if (!ID.test(mediaId)) fail("INVALID_MEDIA_ID", "El identificador del archivo no es válido.");
    let result: Dict;
    try {
      result = await graph(mediaId, { phone_number_id: scope().phoneNumberId });
    } catch (error) {
      if (received && error instanceof MetaHttpRejection && error.httpStatus === 400
        && error.graphCode === 100 && error.graphSubcode === 33) mediaUnavailable();
      throw error;
    }
    const type = mime(result.mime_type); const rule = received ? receivedMediaRule(type) : mediaRule(type);
    const declaredSize = result.file_size;
    const size = received && typeof declaredSize === "string" && /^[1-9]\d{0,15}$/.test(declaredSize) ? Number(declaredSize) : declaredSize;
    if (result.id !== mediaId || !rule || typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 || size > rule.max) fail("UNSUPPORTED_MEDIA", "El archivo de Meta excede los límites o no tiene un formato habilitado.", 415);
    let url: URL;
    try { url = new URL(str(result.url)); } catch { fail("INVALID_MEDIA_URL", "Meta no devolvió una ubicación válida para el archivo.", 502); }
    // Exact host and path; neither user URLs nor redirects can receive the token.
    if (url.protocol !== "https:" || url.hostname !== PRIVATE_MEDIA_HOST || url.port || url.username || url.password || url.hash || !url.pathname.startsWith("/whatsapp_business/attachments/")) fail("INVALID_MEDIA_URL", "La ubicación del archivo no pertenece al servicio autorizado de Meta.", 502);
    return { url, mimeType: type, size, kind: rule.kind, sha256: mediaHash(result.sha256) };
  }
  async function sendMedia(input: MetaSendInput & { mediaId: string; kind: MetaMediaKind; caption?: string; fileName?: string }, beforeSend: BeforeSend) {
    validateSend(input, beforeSend);
    if (!ID.test(input.mediaId)) fail("INVALID_MEDIA_ID", "El identificador del archivo no es válido.");
    const ownUpload = uploadedReceipt; uploadedReceipt = null;
    const instant = now();
    const freshUpload = ownUpload && ownUpload.id === input.mediaId && ownUpload.key === configKey(config())
      && Number.isFinite(instant) && instant >= ownUpload.checkedAt && instant - ownUpload.checkedAt < 5_000 ? ownUpload : null;
    // Both are read-only provider preconditions. Validate them together rather
    // than serializing two network round trips before the transactional guard.
    // A just-uploaded asset already has validated bytes/type and a successful
    // authenticated Meta ID. Stored, expired or other-runtime IDs still use GET.
    const [metadata] = await Promise.all([freshUpload ? Promise.resolve(freshUpload) : mediaMetadata(input.mediaId), verifyConnection()]);
    if (metadata.kind !== input.kind) fail("UNSUPPORTED_MEDIA", "El archivo no corresponde al tipo de mensaje.", 415);
    if (input.caption !== undefined && (typeof input.caption !== "string" || input.caption.length > 1024 || !["image", "video", "document"].includes(input.kind))) fail("INVALID_CAPTION", "La descripción del archivo no es válida.");
    if (input.fileName !== undefined && (input.kind !== "document" || !fileName(input.fileName) || !MIME[metadata.mimeType].extensions.includes(input.fileName.split(".").pop()?.toLowerCase() || ""))) fail("INVALID_MEDIA_NAME", "El nombre del archivo no es válido.");
    return send(input, { type: input.kind, [input.kind]: { id: input.mediaId, ...(input.caption ? { caption: input.caption } : {}), ...(input.fileName ? { filename: input.fileName } : {}) } }, beforeSend);
  }
  async function downloadMedia(input: { mediaId: string; range?: string | null; maxBytes?: number }): Promise<MetaMediaDownload> {
    const cfg = config();
    if (input.range != null && (input.range.length > 100 || !/^bytes=(?:\d+-\d*|-\d+)$/.test(input.range))) fail("INVALID_RANGE", "El rango solicitado no es válido.", 416);
    let metadata = await mediaMetadata(input.mediaId, true);
    const fetchBinary = () => {
      if (input.maxBytes !== undefined && (!Number.isSafeInteger(input.maxBytes) || input.maxBytes < 1 || metadata.size > input.maxBytes)) fail("UNSUPPORTED_MEDIA", "El archivo excede el límite autorizado.", 415);
      return request(metadata.url, { method: "GET", headers: { Authorization: `Bearer ${cfg.token}` } }, metadata.size);
    };
    let download: Awaited<ReturnType<typeof fetchBinary>>;
    try {
      download = await fetchBinary();
    } catch (error) {
      if (!(error instanceof MetaHttpRejection) || error.httpStatus !== 404) throw error;
      // Meta recommends retrieving a fresh URL once after a CDN 404.
      metadata = await mediaMetadata(input.mediaId, true);
      try {
        download = await fetchBinary();
      } catch (retryError) {
        if (retryError instanceof MetaHttpRejection && retryError.httpStatus === 404) mediaUnavailable();
        throw retryError;
      }
    }
    const { bytes, response } = download;
    const contentType = mime(response.headers.get("content-type"));
    const hasExpectedType = contentType === metadata.mimeType || (contentType === "application/octet-stream" && Boolean(metadata.sha256));
    if (response.status !== 200 || bytes.length !== metadata.size || !hasExpectedType) fail("INVALID_MEDIA_CONTENT", "El archivo recibido no coincide con los metadatos de Meta.", 502);
    validateMedia({ bytes, mimeType: metadata.mimeType }, true);
    if (metadata.sha256) {
      const expected = Buffer.from(metadata.sha256, /^[a-f0-9]{64}$/i.test(metadata.sha256) ? "hex" : "base64");
      if (!timingSafeEqual(createHash("sha256").update(bytes).digest(), expected)) fail("INVALID_MEDIA_HASH", "El archivo recibido no pasó la verificación de integridad.", 502);
    }
    if (!input.range) return { bytes, mimeType: metadata.mimeType, totalBytes: bytes.length, status: 200 };
    const [a, b] = input.range.slice(6).split("-");
    const start = a ? Number(a) : Math.max(0, bytes.length - Number(b));
    const end = a ? (b ? Math.min(Number(b), bytes.length - 1) : bytes.length - 1) : bytes.length - 1;
    if (![start, end].every(Number.isSafeInteger) || start >= bytes.length || end < start || (!a && Number(b) === 0)) fail("INVALID_RANGE", "El rango solicitado está fuera del archivo.", 416);
    return { bytes: bytes.slice(start, end + 1), mimeType: metadata.mimeType, totalBytes: bytes.length, status: 206, contentRange: `bytes ${start}-${end}/${bytes.length}` };
  }
  return { status, verifyWebhookChallenge, parseWebhook, verifyConnection, sendText, sendSaraMenu, uploadMedia, sendMedia, downloadMedia, listManualTemplates, prepareTemplateMedia, sendTemplate };
}
