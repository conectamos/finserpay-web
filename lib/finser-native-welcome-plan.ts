import { createHash } from "node:crypto";
import { buildCreditPaymentPlan, type CreditPaymentPlanInput } from "./credit-payment-plan";
import type { CreditPaymentPlanPdfInput } from "./credit-payment-plan-pdf";
import { FINSER_WELCOME_PLAN_TEMPLATE, isMetaAutomationConfigured, type MetaAutomationEnv } from "./whatsapp-automation-meta-config";
import type { MetaAutomationOptions, MetaAutomationResult } from "./whatsapp-automation-meta";

const proofAgeMs = 120_000;
const referencePattern = /^[A-Za-z0-9_-]{8,128}$/;
const documentLimit = 16 * 1024 * 1024;
const utc = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const text = (value: unknown, maximum = 500): value is string => typeof value === "string" && !!value.trim() && value.length <= maximum && !/[\x00-\x1f\x7f]/.test(value);
const ref = (value: unknown): value is string => typeof value === "string" && referencePattern.test(value);
const money = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0 && Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
const calendar = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
const digest = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const frequencies = { SEMANAL:"semanales", CATORCENAL:"catorcenales", QUINCENAL:"quincenales", MENSUAL:"mensuales" } as const;
const bogotaDay=(value:Date)=>new Date(value.getTime()-5*3_600_000).toISOString().slice(0,10);

/** The authorized institution must derive these facts from its canonical credit,
 * activation, identity and contact consent sources in the same governed scope.
 * No browser payload or OTP channel is a substitute for a contact opt-in. */
export type NativeWelcomePlanSource = {
  scopeRef:string; exclusiveWelcomeAuthority:true; ownerApprovedAt:string; cutoverAt:string;
  credit:{id:number;folio:string;displayNumber:string;customerName:string;document:string;phone:string;sede:string;equipment:string;
    createdAt:string;activatedAt:string;formalizationVerifiedAt:string;contractAcceptedAt:string;pagareAcceptedAt:string;
    state:"ENTREGABLE";deliverableReady:true;origin:"individual-new-origination"};
  contact:{reference:string;creditId:number;phone:string;verifiedAt:string;validUntil:string;verified:true};
  consent:{reference:string;creditId:number;phone:string;grantedAt:string;validUntil:string;channel:"whatsapp";purpose:"credit-welcome-and-servicing";revoked:false};
  plan:CreditPaymentPlanInput & {frecuenciaPago:keyof typeof frequencies;fechaPrimerPago:string;revisionRef:string};
};
export type NativeWelcomePlanAuthority = Readonly<{
  creditId:number;scopeRef:string;operationKey:string;recipient:string;planDigest:string;sourceDigest:string;contactRef:string;consentRef:string;
  verifiedAt:string;validUntil:string;
}>;
/** Runtime-issued token, deliberately no serializable private facts or PDF. */
export type NativeWelcomePlanProof = Readonly<{authority:NativeWelcomePlanAuthority}>;
type ProofPayload = {authority:NativeWelcomePlanAuthority;body:readonly string[];documentDigest:string;pdf:Buffer};
const issued = new WeakMap<object,ProofPayload>();

function validSource(source:NativeWelcomePlanSource,now:Date){
  if(!source||!Number.isFinite(now.getTime()))return false;
  const {credit,contact,consent,plan}=source,at=now.toISOString();
  if(!credit||!contact||!consent||!plan||source.exclusiveWelcomeAuthority!==true||!ref(source.scopeRef)||!utc(source.ownerApprovedAt)||!utc(source.cutoverAt)||source.ownerApprovedAt>source.cutoverAt||source.cutoverAt>at)return false;
  if(!Number.isSafeInteger(credit.id)||credit.id<1||credit.state!=="ENTREGABLE"||credit.deliverableReady!==true||credit.origin!=="individual-new-origination"||
    ![credit.folio,credit.displayNumber,credit.customerName,credit.document,credit.sede,credit.equipment].every(value=>text(value))||!/^573\d{9}$/.test(credit.phone)||credit.phone==="573124085562"||
    ![credit.createdAt,credit.activatedAt,credit.formalizationVerifiedAt,credit.contractAcceptedAt,credit.pagareAcceptedAt].every(utc)||credit.createdAt<source.cutoverAt||
    [credit.createdAt,credit.formalizationVerifiedAt,credit.contractAcceptedAt,credit.pagareAcceptedAt].some(value=>value>credit.activatedAt)||credit.activatedAt>at)return false;
  if(!ref(contact.reference)||contact.creditId!==credit.id||contact.phone!==credit.phone||contact.verified!==true||!utc(contact.verifiedAt)||!utc(contact.validUntil)||contact.verifiedAt>at||contact.validUntil<=at)return false;
  if(!ref(consent.reference)||consent.creditId!==credit.id||consent.phone!==credit.phone||consent.revoked!==false||consent.channel!=="whatsapp"||consent.purpose!=="credit-welcome-and-servicing"||!utc(consent.grantedAt)||!utc(consent.validUntil)||consent.grantedAt>at||consent.validUntil<=at)return false;
  return ref(plan.revisionRef)&&Object.hasOwn(frequencies,plan.frecuenciaPago)&&calendar(plan.fechaPrimerPago)&&plan.fechaPrimerPago>=bogotaDay(new Date(credit.activatedAt))&&
    calendar(plan.today)&&plan.today===bogotaDay(now)&&money(plan.montoCredito)&&money(plan.valorCuota)&&
    typeof plan.plazoMeses==='number'&&Number.isSafeInteger(plan.plazoMeses)&&plan.plazoMeses>=1&&plan.plazoMeses<=1200&&plan.settled!==true&&
    (plan.fechaProximoPago==null||calendar(plan.fechaProximoPago))&&Array.isArray(plan.abonos)&&plan.abonos.every(item=>item&&money(item.valor));
}

const pesos=new Intl.NumberFormat("es-CO",{style:"currency",currency:"COP",maximumFractionDigits:2});
const colombiaDate=new Intl.DateTimeFormat("es-CO",{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"});
function sourceFingerprint(source:NativeWelcomePlanSource,planDigest:string){
  return digest(JSON.stringify({scopeRef:source.scopeRef,ownerApprovedAt:source.ownerApprovedAt,cutoverAt:source.cutoverAt,credit:source.credit,contact:source.contact,consent:source.consent,planDigest}));
}
function officialPlanDigest(source:NativeWelcomePlanSource,official:ReturnType<typeof buildCreditPaymentPlan>){
  return digest(JSON.stringify({currency:"COP",frequency:source.plan.frecuenciaPago,revisionRef:source.plan.revisionRef,installments:official.installments}));
}

/** For the institution's transaction guard, compare the current canonical
 * source to the same authority used to render the private PDF. */
export function validateNativeWelcomePlanAuthority(source:NativeWelcomePlanSource,authority:NativeWelcomePlanAuthority,now:Date){
  if(!validSource(source,now)||!authority||authority.validUntil<=now.toISOString()||authority.verifiedAt>now.toISOString())return false;
  const planDigest=officialPlanDigest(source,buildCreditPaymentPlan({...source.plan}));
  return authority.creditId===source.credit.id&&authority.scopeRef===source.scopeRef&&authority.recipient===source.credit.phone&&
    authority.consentRef===source.consent.reference&&authority.contactRef===source.contact.reference&&authority.planDigest===planDigest&&
    authority.sourceDigest===sourceFingerprint(source,planDigest);
}

/** Builds the same official canonical plan used by the authenticated PDF route.
 * Only a protected, freshly validated source can produce an in-memory token. */
export async function prepareNativeWelcomePlan(source:NativeWelcomePlanSource,now:Date,renderPdf?:(input:CreditPaymentPlanPdfInput)=>Promise<Buffer>):Promise<NativeWelcomePlanProof|null>{
  if(!validSource(source,now))return null;
  const {credit,plan,contact,consent}=source,at=now.toISOString();
  const official=buildCreditPaymentPlan({...plan});
  const installments=official.installments.filter(row=>!row.eliminada);
  if(!installments.length||installments.length>1200||installments.some((row,index)=>!money(row.valorProgramado)||!calendar(row.fechaVencimiento)||index>0&&row.fechaVencimiento<=installments[index-1].fechaVencimiento))return null;
  const first=installments[0];
  const body=[credit.customerName,String(installments.length),frequencies[plan.frecuenciaPago],pesos.format(first.valorProgramado),colombiaDate.format(new Date(first.fechaVencimiento+"T12:00:00Z"))];
  if(!body.every(value=>text(value)))return null;
  const planDigest=officialPlanDigest(source,official);
  const validUntil=new Date(Math.min(now.getTime()+proofAgeMs,Date.parse(contact.validUntil),Date.parse(consent.validUntil))).toISOString();
  const authority:NativeWelcomePlanAuthority=Object.freeze({creditId:credit.id,scopeRef:source.scopeRef,operationKey:`bienvenida:credito:${credit.id}`,recipient:credit.phone,planDigest,
    sourceDigest:sourceFingerprint(source,planDigest),
    contactRef:contact.reference,consentRef:consent.reference,verifiedAt:at,validUntil});
  const render=renderPdf??(await import("./credit-payment-plan-pdf")).buildCreditPaymentPlanPdf;
  const file=await render({folio:credit.folio,numeroCreditoVisible:credit.displayNumber,clienteNombre:credit.customerName,clienteDocumento:credit.document,sedeNombre:credit.sede,equipo:credit.equipment,
    fechaGeneracion:new Date(credit.activatedAt),valorCuota:first.valorProgramado,frecuencia:plan.frecuenciaPago,referenciaEfecty:credit.document,convenioEfecty:"113950",plan:official});
  if(!Buffer.isBuffer(file)||file.length<16||file.length>documentLimit||file.subarray(0,5).toString()!=="%PDF-"||!file.subarray(Math.max(0,file.length-2048)).includes(Buffer.from("%%EOF")))return null;
  const proof=Object.freeze({authority});
  issued.set(proof,{authority,body:Object.freeze(body),documentDigest:digest(file),pdf:Buffer.from(file)});
  return proof;
}

/** The native sender accepts only an in-process token, exact credit key,
 * recipient and named parameters, and a PDF whose digest still matches. */
export function nativeWelcomePlanPayload(proof:unknown,input:{operationKey:string;phone:string;body:readonly string[]},now:Date){
  if(!proof||typeof proof!=="object"||!Number.isFinite(now.getTime()))return null;
  const payload=issued.get(proof);if(!payload)return null;
  const {authority}=payload,at=now.toISOString();
  if(authority.operationKey!==input.operationKey||authority.recipient!==input.phone.replace(/^\+/,"")||authority.verifiedAt>at||authority.validUntil<=at||
    JSON.stringify(payload.body)!==JSON.stringify(input.body)||digest(payload.pdf)!==payload.documentDigest)return null;
  return {authority,body:[...payload.body],documentDigest:payload.documentDigest,pdf:Buffer.from(payload.pdf),fileName:"plan-pagos.pdf" as const};
}

type NativePlanPorts={
  /** Must read the existing native operation first, including uncertain rows. */
  existingReservation(operationKey:string):Promise<"absent"|"existing"|"unknown">;
  /** A missing authoritative contact opt-in must return null. */
  loadSource(creditId:number):Promise<NativeWelcomePlanSource|null>;
  /** Revalidate the same source digest and consent while holding the governing
   * lock for upload and final POST. Never invoke network after revoked consent. */
  withAuthoritativeGuard<T>(authority:NativeWelcomePlanAuthority,send:()=>Promise<T>):Promise<T>;
};

/** New opt-in path. The present sendDaptaWelcome contract is unchanged and
 * never invokes this function without a separately installed authority source. */
export async function sendNativeWelcomePlan(creditId:number,ports:NativePlanPorts,options:MetaAutomationOptions & {env?:MetaAutomationEnv} = {}):Promise<MetaAutomationResult>{
  const env=options.env??process.env;
  if(!isMetaAutomationConfigured(env,FINSER_WELCOME_PLAN_TEMPLATE))return {status:"failed",code:"WELCOME_PLAN_DISABLED"};
  if(!Number.isSafeInteger(creditId)||creditId<1)return {status:"failed",code:"WELCOME_PLAN_INVALID_CREDIT"};
  const operationKey=`bienvenida:credito:${creditId}`;
  try{
    if(await ports.existingReservation(operationKey)!=="absent")return {status:"unknown",code:"WELCOME_PLAN_EXISTING_RESERVATION"};
    const source=await ports.loadSource(creditId),now=new Date(options.now?.()??Date.now());
    if(source?.credit.id!==creditId)return {status:"failed",code:"WELCOME_PLAN_AUTHORITY_UNAVAILABLE"};
    const proof=await prepareNativeWelcomePlan(source,now);if(!proof)return {status:"failed",code:"WELCOME_PLAN_AUTHORITY_UNAVAILABLE"};
    const payload=issued.get(proof)!;
    const {sendWhatsAppAutomationTemplate}=await import("./whatsapp-automation-meta");
    return sendWhatsAppAutomationTemplate({operationKey,template:FINSER_WELCOME_PLAN_TEMPLATE,phone:payload.authority.recipient,body:[...payload.body],welcomePlanProof:proof},{...options,env,
      withSendGuard:send=>ports.withAuthoritativeGuard(payload.authority,send)});
  }catch{return {status:"failed",code:"WELCOME_PLAN_AUTHORITY_UNAVAILABLE"};}
}
