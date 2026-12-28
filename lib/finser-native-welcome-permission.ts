import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { AttentionDb } from "./atencion-storage";
import type { MetaInboundMessage, MetaScope } from "./atencion-meta";
import { FINSER_WELCOME_PERMISSION_TEMPLATE, FINSER_WELCOME_PLAN_V2_TEMPLATE, META_AUTOMATION_SCOPE,
  isMetaAutomationConfigured, type MetaAutomationEnv } from "./whatsapp-automation-meta-config";

const action = "META_WELCOME_PERMISSION_DECISION";
const actor = "SYSTEM_META";
const hour = 3_600_000;
const promptWindow = 15 * 60_000;
const operation = /^bienvenida:permiso:credito:([1-9]\d{0,9})$/;
const phonePattern = /^573\d{9}$/;
const wamid = /^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
type Decision = "granted" | "declined";
type Proof = { version: 1; decision: Decision; operationKey: string; promptId: string; promptWamid: string;
  conversationId: string; inboundId: string; inboundWamid: string; grantedAt: string };
type Receipt = Proof & { mac: string };
type Prompt = { id: string; operationKey: string; contactId: string; conversationId: string; status: string; fingerprint: string;
  wamid: string | null; sendStartedAt: Date | string; acceptedAt: Date | string | null; createdAt: Date | string };
type Inbound = { id: string; sentAt: Date | string; text: string; replyToWamid: string | null };
const positive = ["accepted", "sent", "delivered", "read"];
const label = (decision: Decision) => decision === "granted" ? "SÍ, ENVIAR MI PLAN" : "NO, GRACIAS";
function withdrawsPermission(text: unknown) {
  if (typeof text !== "string") return false;
  const normalized=text.normalize("NFD").replace(/\p{M}+/gu,"").toUpperCase().replace(/[\p{P}\p{S}]+/gu," ").trim().replace(/\s+/g," ");
  return /^(?:NO|NO GRACIAS|STOP|BAJA|CANCELAR|NO ENVIAR MENSAJES)$/.test(normalized) ||
    /\b(?:NO (?:AUTORIZO|ACEPTO|DESEO RECIBIR|QUIERO RECIBIR|ME (?:ENVIE[NS]?|MANDEN?|MANDES|ESCRIBAN?|ESCRIBAS|CONTACTEN?|CONTACTES)|ENVIAR|MANDAR)|RETIR[OA] (?:MI )?(?:AUTORIZACION|CONSENTIMIENTO)|REVOC[OA]|DESAUTORIZO|DEJEN? DE (?:ENVIAR|MANDAR|ESCRIBIR|ESCRIBIRME|CONTACTARME))\b/.test(normalized) ||
    /\bNO QUIERO (?:EL PLAN|MI PLAN|MENSAJES|MAS MENSAJES|EL PDF|QUE ME ENVIEN|QUE ME MANDEN|QUE ME ESCRIBAN)\b/.test(normalized);
}
const iso = (value: string | Date) => new Date(value).toISOString();
const wholeSecond = (value: string | Date) => Math.floor(new Date(value).getTime() / 1000) * 1000;
const validDate = (value: unknown): value is string | Date => (typeof value === "string" || value instanceof Date) && Number.isFinite(new Date(value).getTime());
function domainKey(env: MetaAutomationEnv, domain: string) {
  const secret = env.WHATSAPP_ATTENTION_APP_SECRET;
  if (!secret || secret.length < 8 || secret.length > 8192 || /[\s\u0000-\u001f\u007f]/.test(secret)) return null;
  return createHmac("sha256", secret).update(`finser-welcome-permission-v1\n${domain}`).digest();
}
function equal(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Opaque identifiers have no credit, telephone, or customer information on the wire. */
export function welcomePermissionButtons(input: {operationKey: string; phone: string}, env: MetaAutomationEnv = process.env) {
  const key = domainKey(env, "button");
  if (!key || !operation.test(input.operationKey) || !phonePattern.test(input.phone)) return null;
  const token = (decision: Decision, prefix: string) => `fwp1_${prefix}_${createHmac("sha256", key)
    .update(JSON.stringify([META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId, input.operationKey, input.phone, decision])).digest("base64url")}`;
  return {yes: token("granted", "y"), no: token("declined", "n")};
}
export function parseWelcomePermissionButton(payload: unknown, text: string | undefined, context: string | undefined) {
  if (typeof payload !== "string" || !context || !wamid.test(context)) return undefined;
  const match = /^fwp1_([yn])_[A-Za-z0-9_-]{43}$/.exec(payload);
  if (!match) return undefined;
  const decision: Decision = match[1] === "y" ? "granted" : "declined";
  return text?.normalize("NFC").trim() === label(decision) ? {decision, payload} : undefined;
}

function proofMac(proof: Proof, env: MetaAutomationEnv) {
  const key = domainKey(env, "receipt");
  return key && createHmac("sha256", key).update(JSON.stringify([proof.version, proof.decision, proof.operationKey,
    proof.promptId, proof.promptWamid, proof.conversationId, proof.inboundId, proof.inboundWamid, proof.grantedAt])).digest("hex");
}
function verifiedReceipt(value: unknown, env: MetaAutomationEnv): Receipt | null {
  if (!value || typeof value !== "object") return null;
  const proof = value as Receipt;
  if (proof.version !== 1 || !["granted", "declined"].includes(proof.decision) || !operation.test(proof.operationKey) ||
    !uuid.test(proof.promptId) || !uuid.test(proof.conversationId) || !uuid.test(proof.inboundId) || !wamid.test(proof.promptWamid) ||
    !wamid.test(proof.inboundWamid) || typeof proof.mac !== "string" || !validDate(proof.grantedAt)) return null;
  const mac = proofMac(proof, env);
  return mac && equal(mac, proof.mac) ? proof : null;
}
const exactScope = (scope: MetaScope) => scope.phoneNumberId === META_AUTOMATION_SCOPE.phoneNumberId && scope.wabaId === META_AUTOMATION_SCOPE.wabaId;

/** Only call inside the authenticated Meta ingest transaction, after persisting the inbound message. */
export async function persistWelcomePermissionDecision(db: AttentionDb, input: {conversationId: string; inboundId: string;
  message: MetaInboundMessage; scope: MetaScope}, env: MetaAutomationEnv = process.env, now = new Date()) {
  const {conversationId, inboundId, message, scope} = input;
  const button = message.welcomePermission;
  const phone=message.phone?.replace(/^\+/,"");
  if (!button || !exactScope(scope) || !isMetaAutomationConfigured(env, FINSER_WELCOME_PERMISSION_TEMPLATE) ||
    !phone || message.from !== phone || !phonePattern.test(phone) || !message.replyToId ||
    message.type!=="text" || !uuid.test(conversationId) || !uuid.test(inboundId) || !wamid.test(message.id) || !validDate(message.timestamp) ||
    parseWelcomePermissionButton(button.payload, message.text, message.replyToId)?.decision!==button.decision) return false;
  const [ready] = await db.$queryRawUnsafe<{ready: boolean}[]>(`SELECT to_regclass('public."WhatsAppAutomationMetaOutbox"') IS NOT NULL AS ready`);
  if (!ready?.ready) return false;
  const candidates = await db.$queryRawUnsafe<Prompt[]>(`SELECT id,"operationKey","contactId","conversationId",status,fingerprint,wamid,"sendStartedAt","acceptedAt","createdAt"
    FROM public."WhatsAppAutomationMetaOutbox" WHERE "conversationId"=$1::uuid AND "contactId"=$2 AND "phoneNumberId"=$3 AND "wabaId"=$4
      AND "templateName"=$5 AND provider='meta' AND "sendStartedAt" IS NOT NULL
      AND (wamid=$6 OR (wamid IS NULL AND status IN ('sending','uncertain')))
      AND "createdAt">=$7::timestamptz AND "createdAt"<=$8::timestamptz ORDER BY "createdAt" DESC LIMIT 6`,
    conversationId, phone, scope.phoneNumberId, scope.wabaId, FINSER_WELCOME_PERMISSION_TEMPLATE, message.replyToId,
    new Date(now.getTime()-24*hour), now);
  if (candidates.length > 5) return false;
  const matches = candidates.filter(row => {
    const tokens = welcomePermissionButtons({operationKey: row.operationKey, phone: row.contactId}, env);
    const sent = new Date(message.timestamp).getTime();
    return tokens && ["sending", "uncertain", ...positive].includes(row.status) &&
      equal(button.payload, button.decision === "granted" ? tokens.yes : tokens.no) && sent >= wholeSecond(row.sendStartedAt) &&
      sent <= now.getTime()+2_000 && sent < new Date(row.createdAt).getTime()+24*hour;
  });
  if (matches.length !== 1) return false;
  const row = matches[0];
  const proof: Proof = {version:1, decision:button.decision, operationKey:row.operationKey, promptId:row.id,
    promptWamid:message.replyToId, conversationId, inboundId, inboundWamid:message.id, grantedAt:iso(message.timestamp)};
  const mac = proofMac(proof, env);
  if (!mac) return false;
  await db.$queryRawUnsafe(`INSERT INTO public."AttentionAudit"("conversationId","actorKind","actorKey",action,metadata)
    VALUES($1::uuid,'system',$2,$3,$4::jsonb) RETURNING id`, conversationId, actor, action, JSON.stringify({...proof,mac}));
  return true;
}

/** Re-read the latest signed click, exact accepted prompt and principal binding before dispatch. */
export async function loadVerifiedWelcomePermission(db: AttentionDb, input: {creditId: number; phone: string;
  createdAt: string | Date; now: Date; lock: boolean; env?: MetaAutomationEnv}) {
  const {creditId, phone, createdAt, now, lock} = input, env = input.env ?? process.env;
  if (!Number.isSafeInteger(creditId) || creditId<=0 || !phonePattern.test(phone) || !validDate(createdAt) ||
    !isMetaAutomationConfigured(env, FINSER_WELCOME_PERMISSION_TEMPLATE)) return null;
  const created = new Date(createdAt).getTime();
  if (created > now.getTime() || created + 24*hour <= now.getTime()) return null;
  const key = `bienvenida:permiso:credito:${creditId}`;
  const [row] = await db.$queryRawUnsafe<Prompt[]>(`SELECT o.id,o."operationKey",o."contactId",o."conversationId",o.status,o.fingerprint,o.wamid,o."sendStartedAt",o."acceptedAt",o."createdAt"
    FROM public."WhatsAppAutomationMetaOutbox" o JOIN public."AttentionConversation" c ON c.id=o."conversationId"
    JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id AND b."phoneNumberId"=o."phoneNumberId" AND b."wabaId"=o."wabaId" AND b."contactId"=o."contactId"
    WHERE o."operationKey"=$1 AND o."contactId"=$2 AND o."phoneNumberId"=$3 AND o."wabaId"=$4 AND o."templateName"=$5
    AND o.provider='meta' AND c.channel='whatsapp' AND c."metaManaged" AND c.phone='+'||$2 AND (c."linkedCreditId" IS NULL OR c."linkedCreditId"=$6)
    ${lock ? "FOR UPDATE OF c,o" : ""}`, key, phone, META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId,
    FINSER_WELCOME_PERMISSION_TEMPLATE, creditId);
  if (!row || !positive.includes(row.status) || !/^[a-f0-9]{64}$/.test(row.fingerprint) || !row.wamid || !validDate(row.sendStartedAt) || !validDate(row.acceptedAt) ||
    !validDate(row.createdAt) || new Date(row.createdAt).getTime()<created || new Date(row.createdAt).getTime()>created+promptWindow ||
    new Date(row.sendStartedAt).getTime()<created || new Date(row.sendStartedAt).getTime()>created+promptWindow) return null;
  const receipts = await db.$queryRawUnsafe<{metadata: unknown}[]>(`SELECT metadata FROM public."AttentionAudit" WHERE "conversationId"=$1::uuid
    AND "actorKind"='system' AND "actorKey"=$2 AND action=$3 AND "userId" IS NULL AND "sellerId" IS NULL AND metadata->>'promptId'=$4
    ORDER BY id DESC LIMIT 21`, row.conversationId, actor, action, row.id);
  if (!receipts.length || receipts.length>20) return null;
  const proofs = receipts.map(item=>verifiedReceipt(item.metadata,env));
  if (proofs.some(p=>!p || p.decision==='declined' || p.operationKey!==key || p.promptId!==row.id ||
    p.promptWamid!==row.wamid || p.conversationId!==row.conversationId)) return null;
  const proof = proofs.filter((p):p is Receipt=>p!==null).sort((a,b)=>b.grantedAt.localeCompare(a.grantedAt))[0];
  if (!proof) return null;
  const [exact] = await db.$queryRawUnsafe<Inbound[]>(`SELECT id,"sentAt",text,"replyToWamid" FROM public."AttentionMessage"
    WHERE "conversationId"=$1::uuid AND direction='inbound' AND id=$2::uuid AND "metaPhoneNumberId"=$3 AND "metaWamid"=$4`,
    row.conversationId, proof.inboundId, META_AUTOMATION_SCOPE.phoneNumberId, proof.inboundWamid);
  if (!exact || !validDate(exact.sentAt) || iso(exact.sentAt)!==proof.grantedAt || exact.replyToWamid!==row.wamid || exact.text!==label("granted") ||
    Date.parse(proof.grantedAt)<wholeSecond(row.sendStartedAt) || Date.parse(proof.grantedAt)>now.getTime()) return null;
  const later = await db.$queryRawUnsafe<{text:string}[]>(`SELECT text FROM public."AttentionMessage"
    WHERE "conversationId"=$1::uuid AND direction='inbound' AND id<>$2::uuid AND "sentAt">=$3::timestamptz ORDER BY "sentAt",id LIMIT 51`,
    row.conversationId, proof.inboundId, new Date(wholeSecond(row.sendStartedAt)).toISOString());
  if (later.length>50 || later.some(message=>withdrawsPermission(message.text))) return null;
  const validUntil = Math.min(created+24*hour,new Date(row.createdAt).getTime()+24*hour,new Date(row.acceptedAt).getTime()+24*hour);
  if (validUntil<=now.getTime() || Date.parse(proof.grantedAt)>=validUntil) return null;
  return {reference:createHash("sha256").update(proof.mac).digest("hex"), grantedAt:proof.grantedAt, validUntil:new Date(validUntil).toISOString(),reservationFingerprint:row.fingerprint};
}

let resuming = false;
let resumeCursor = "";
export async function listWelcomePermissionResumeCandidates(db:AttentionDb,cursor:string) {
  return db.$queryRawUnsafe<{operationKey:string}[]>(`SELECT o."operationKey" FROM public."WhatsAppAutomationMetaOutbox" o
      WHERE o."templateName"=$1 AND o.provider='meta' AND o."phoneNumberId"=$2 AND o."wabaId"=$3 AND o.status IN ('accepted','sent','delivered','read')
      AND o."createdAt">now()-interval '24 hours' AND o."operationKey"~'^bienvenida:permiso:credito:[1-9][0-9]{0,9}$'
      AND NOT EXISTS(SELECT 1 FROM public."WhatsAppAutomationMetaOutbox" p WHERE p."operationKey"=replace(o."operationKey",'bienvenida:permiso:','bienvenida:'))
      AND EXISTS(SELECT 1 FROM public."AttentionAudit" a JOIN public."AttentionMessage" m ON m."conversationId"=a."conversationId" AND m."metaWamid"=a.metadata->>'inboundWamid'
        WHERE a."conversationId"=o."conversationId" AND a."actorKind"='system' AND a."actorKey"=$4 AND a.action=$5 AND a.metadata->>'promptId'=o.id::text
        AND a.metadata->>'decision'='granted' AND m.direction='inbound')
      AND NOT EXISTS(SELECT 1 FROM public."AttentionAudit" a WHERE a."conversationId"=o."conversationId" AND a."actorKind"='system' AND a."actorKey"=$4 AND a.action=$5 AND a.metadata->>'promptId'=o.id::text AND a.metadata->>'decision'='declined')
      ORDER BY (o."operationKey">$6) DESC,o."operationKey" LIMIT 5`, FINSER_WELCOME_PERMISSION_TEMPLATE, META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId, actor, action,cursor);
}
/** Independent bounded sweep; the existing plan outbox gives cross-worker single-send semantics. */
export async function resumeWelcomePermissionGrants(options: {env?: MetaAutomationEnv} = {}) {
  const env = options.env ?? process.env;
  if (resuming || env.DAPTA_BIENVENIDA_ENABLED!=="true" || !isMetaAutomationConfigured(env,FINSER_WELCOME_PERMISSION_TEMPLATE) || !domainKey(env,"receipt")) return;
  resuming = true;
  try {
    const {default:db} = await import("./prisma");
    const {tryNativeCreditWelcome} = await import("./finser-native-welcome-authority");
    const rows = await listWelcomePermissionResumeCandidates(db,resumeCursor);
    if (!rows.length) resumeCursor="";
    for (const row of rows) {
      const match=operation.exec(row.operationKey), id=match ? Number(match[1]) : 0;
      resumeCursor=row.operationKey;
      if (id>0) {
        // The permission fingerprint and one-use acceptance belong to the
        // V2 compatibility flow, even after signed originations switch to V3.
        try { await tryNativeCreditWelcome(id,env,undefined,db,FINSER_WELCOME_PLAN_V2_TEMPLATE,"after-permission"); }
        catch { console.warn("[finser-welcome-permission] Scoped resume unavailable"); }
      }
    }
  } finally { resuming=false; }
}
