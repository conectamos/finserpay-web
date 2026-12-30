import { createHash } from "node:crypto";
import { buildCreditPaymentPlan, type CreditPaymentPlanInput } from "./credit-payment-plan";
import { addPaymentFrequency } from "./credit-factory";
import type { CreditPaymentPlanPdfInput } from "./credit-payment-plan-pdf";
import { FINSER_WELCOME_PERMISSION_TEMPLATE, FINSER_WELCOME_PLAN_TEMPLATE, FINSER_WELCOME_PLAN_V2_TEMPLATE, FINSER_WELCOME_PLAN_V5_TEMPLATE, FINSER_WELCOME_CONECTAMOS_TEMPLATE, META_AUTOMATION_SCOPE, isGeneralWelcomeTemplate, isMetaAutomationConfigured, isWelcomePlanTemplate, isWelcomePlanSummaryTemplate, isWelcomePlanV3Template, type MetaAutomationEnv, type WelcomePlanTemplate } from "./whatsapp-automation-meta-config";
import type { MetaAutomationOptions, MetaAutomationResult } from "./whatsapp-automation-meta";
import { welcomePermissionButtons } from "./finser-native-welcome-permission";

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
export type NativeWelcomeVariant = {kind:"general";allyId:number|null;reference?:string;imei?:string} | {kind:"conectamos";allyId:number;reference:string};
export type NativeWelcomePlanSource = {
  scopeRef:string; exclusiveWelcomeAuthority:true; ownerApprovedAt:string; cutoverAt:string;
  credit:{id:number;folio:string;displayNumber:string;customerName:string;document:string;phone:string;sede:string;equipment:string;signedModel?:string;
    createdAt:string;activatedAt:string;formalizationVerifiedAt:string;contractAcceptedAt:string;pagareAcceptedAt:string;
    state:"ENTREGABLE";deliverableReady:true;origin:"individual-new-origination"};
  contact:{reference:string;creditId:number;phone:string;verifiedAt:string;validUntil:string;verified:true};
  consent:{reference:string;creditId:number;phone:string;grantedAt:string;validUntil:string;channel:"whatsapp";purpose:"credit-welcome-and-servicing"|"send-current-credit-plan-once";revoked:false};
  plan:CreditPaymentPlanInput & {frecuenciaPago:keyof typeof frequencies;fechaPrimerPago:string;revisionRef:string;
    cuotaInicial?:number|null;saldoBaseFinanciado?:number|null};
  welcomeVariant?:NativeWelcomeVariant;
};
export type NativeWelcomePlanAuthority = Readonly<{
  creditId:number;scopeRef:string;operationKey:string;recipient:string;planDigest:string;sourceDigest:string;contactRef:string;consentRef:string;
  verifiedAt:string;validUntil:string;template:WelcomePlanTemplate;
}>;
/** Runtime-issued token, deliberately no serializable private facts or PDF. */
export type NativeWelcomePlanProof = Readonly<{authority:NativeWelcomePlanAuthority}>;
type ProofPayload = {authority:NativeWelcomePlanAuthority;body:readonly string[];documentDigest:string;pdf:Buffer};
const issued = new WeakMap<object,ProofPayload>();

export type NativeWelcomePermissionSource = Omit<NativeWelcomePlanSource,"consent">;

/** A sales reference is the signed model, never the unique IMEI or an arbitrary message. */
export function validWelcomeEquipmentReference(value:unknown):value is string {
  return text(value,120) && value===value.trim() && value===value.normalize("NFC") &&
    /^[\p{L}\p{M}\p{N} .,+()/_-]+$/u.test(value) && /\p{L}/u.test(value) && value.replace(/\D/g,"").length<15;
}

function validWelcomeVariant(source:NativeWelcomePermissionSource,template:WelcomePlanTemplate) {
  if(!isWelcomePlanV3Template(template))return true;
  const variant=source.welcomeVariant;
  if(!variant)return false;
  const positiveId=typeof variant.allyId==="number"&&Number.isSafeInteger(variant.allyId)&&variant.allyId>0;
  if(isGeneralWelcomeTemplate(template))return variant.kind==="general"&&(variant.allyId===null||positiveId)&&
    (variant.reference===undefined||validWelcomeEquipmentReference(variant.reference)&&
      variant.reference===(source.credit.signedModel??(template===FINSER_WELCOME_PLAN_V5_TEMPLATE?undefined:source.credit.equipment)))&&
    (variant.imei===undefined||typeof variant.imei==="string"&&/^\d{15}$/.test(variant.imei));
  return variant.kind==="conectamos"&&positiveId&&validWelcomeEquipmentReference(variant.reference)&&variant.reference===source.credit.equipment;
}

function validContactAndTerms(source:NativeWelcomePermissionSource,now:Date){
  if(!source||!Number.isFinite(now.getTime()))return false;
  const {credit,contact,plan}=source,at=now.toISOString();
  if(!credit||!contact||!plan||source.exclusiveWelcomeAuthority!==true||!ref(source.scopeRef)||!utc(source.ownerApprovedAt)||!utc(source.cutoverAt)||source.ownerApprovedAt>source.cutoverAt||source.cutoverAt>at)return false;
  if(!Number.isSafeInteger(credit.id)||credit.id<1||credit.state!=="ENTREGABLE"||credit.deliverableReady!==true||credit.origin!=="individual-new-origination"||
    ![credit.folio,credit.displayNumber,credit.customerName,credit.document,credit.sede,credit.equipment].every(value=>text(value))||!/^573\d{9}$/.test(credit.phone)||credit.phone==="573124085562"||
    ![credit.createdAt,credit.activatedAt,credit.formalizationVerifiedAt,credit.contractAcceptedAt,credit.pagareAcceptedAt].every(utc)||credit.createdAt<source.cutoverAt||
    [credit.createdAt,credit.formalizationVerifiedAt,credit.contractAcceptedAt,credit.pagareAcceptedAt].some(value=>value>credit.activatedAt)||credit.activatedAt>at)return false;
  if(!ref(contact.reference)||contact.creditId!==credit.id||contact.phone!==credit.phone||contact.verified!==true||!utc(contact.verifiedAt)||!utc(contact.validUntil)||contact.verifiedAt>at||contact.validUntil<=at)return false;
  return ref(plan.revisionRef)&&Object.hasOwn(frequencies,plan.frecuenciaPago)&&calendar(plan.fechaPrimerPago)&&plan.fechaPrimerPago>=bogotaDay(new Date(credit.activatedAt))&&
    calendar(plan.today)&&plan.today===bogotaDay(now)&&money(plan.montoCredito)&&money(plan.valorCuota)&&
    typeof plan.plazoMeses==='number'&&Number.isSafeInteger(plan.plazoMeses)&&plan.plazoMeses>=1&&plan.plazoMeses<=1200&&plan.settled!==true&&
    (plan.fechaProximoPago==null||calendar(plan.fechaProximoPago))&&Array.isArray(plan.abonos)&&plan.abonos.every(item=>item&&money(item.valor));
}

function validSource(source:NativeWelcomePlanSource,now:Date,template:WelcomePlanTemplate){
  if(!validContactAndTerms(source,now)||!validWelcomeVariant(source,template))return false;
  const {consent,credit}=source,at=now.toISOString();
  return !!consent && ref(consent.reference) && consent.creditId===credit.id && consent.phone===credit.phone && consent.revoked===false &&
    consent.channel==="whatsapp" && (consent.purpose==="credit-welcome-and-servicing" ||
      (isWelcomePlanSummaryTemplate(template) && consent.purpose==="send-current-credit-plan-once" && Date.parse(consent.grantedAt)>=Math.floor(Date.parse(credit.createdAt)/1000)*1000
        && Date.parse(consent.validUntil)<=Date.parse(credit.createdAt)+24*60*60_000)) && utc(consent.grantedAt) && utc(consent.validUntil) &&
    consent.grantedAt<=at && consent.validUntil>at;
}

const pesos=new Intl.NumberFormat("es-CO",{style:"currency",currency:"COP",maximumFractionDigits:2});
const colombiaDate=new Intl.DateTimeFormat("es-CO",{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"});
const weekday=new Intl.DateTimeFormat("es-CO",{weekday:"long",timeZone:"UTC"});
const atNoon=(value:string)=>new Date(value+"T12:00:00Z");
const initialUppercase=(value:string)=>value.charAt(0).toUpperCase()+value.slice(1);

function paymentDatesLabels(frequency:NativeWelcomePlanSource["plan"]["frecuenciaPago"], installments:ReturnType<typeof buildCreditPaymentPlan>["installments"]) {
  const first=atNoon(installments[0].fechaVencimiento);
  if(installments.length===1)return {legacy:"",general:`El ${colombiaDate.format(first)}`,message:`el ${colombiaDate.format(first)}`};
  const followsCalendar=installments.every((row,index)=>{
    const monthly=frequency==="MENSUAL";
    const anchor=monthly?first:atNoon(installments[Math.max(0,index-1)].fechaVencimiento);
    const periods=monthly?index:index===0?0:1;
    return addPaymentFrequency(anchor,frequency,periods).toISOString().slice(0,10)===row.fechaVencimiento;
  });
  if(!followsCalendar){
    const next=installments.slice(0,2).map(row=>colombiaDate.format(atNoon(row.fechaVencimiento)));
    const remainder=installments.length>2?"; las demás en el plan adjunto":"";
    const description=next.map(date=>`el ${date}`).join(" y ")+remainder;
    return {legacy:next.join(" y ")+remainder,general:initialUppercase(description),message:description};
  }
  if(frequency==="QUINCENAL")return {legacy:"02 y 17 de cada mes",general:"Días 02 y 17 de cada mes",message:"los días 02 y 17 de cada mes"};
  const weekDay=weekday.format(first);
  const pluralDay=["sábado","domingo"].includes(weekDay)?`${weekDay}s`:weekDay;
  if(frequency==="SEMANAL"){
    const description=`todos los ${pluralDay}`;
    return {legacy:description,general:initialUppercase(description),message:description};
  }
  if(frequency==="CATORCENAL"){
    const description=`cada 14 días, los ${pluralDay}`;
    return {legacy:description,general:initialUppercase(description),message:description};
  }
  const day=first.getUTCDate();
  const description=`día ${String(day).padStart(2,"0")} de cada mes${day>28?" (o el último día si el mes es más corto)":""}`;
  return {legacy:description,general:`El ${description}`,message:`el ${description}`};
}

function sourceFingerprint(source:NativeWelcomePlanSource,planDigest:string,template:WelcomePlanTemplate){
  return digest(JSON.stringify({scopeRef:source.scopeRef,ownerApprovedAt:source.ownerApprovedAt,cutoverAt:source.cutoverAt,credit:source.credit,contact:source.contact,consent:source.consent,planDigest,
    ...(isWelcomePlanV3Template(template)?{template,routing:source.welcomeVariant}:{})}));
}
function officialPlanDigest(source:NativeWelcomePermissionSource,official:ReturnType<typeof buildCreditPaymentPlan>,template:WelcomePlanTemplate){
  const plan=source.plan;
  const summary=isWelcomePlanSummaryTemplate(template)
    ? {template,initial:plan.cuotaInicial,principal:plan.saldoBaseFinanciado,installment:plan.valorCuota,count:plan.plazoMeses,total:plan.montoCredito} : undefined;
  return digest(JSON.stringify({currency:"COP",frequency:plan.frecuenciaPago,revisionRef:plan.revisionRef,installments:official.installments,summary,
    ...(isWelcomePlanV3Template(template)?{routing:source.welcomeVariant}:{})}));
}

function summaryBody(source:NativeWelcomePermissionSource,installments:ReturnType<typeof buildCreditPaymentPlan>["installments"],template:WelcomePlanTemplate=FINSER_WELCOME_PLAN_V2_TEMPLATE) {
  const plan=source.plan;
  const {cuotaInicial,saldoBaseFinanciado,valorCuota,montoCredito}=plan;
  if((cuotaInicial!==0 && !money(cuotaInicial)) || !money(saldoBaseFinanciado) || !money(valorCuota) || !money(montoCredito)
    || saldoBaseFinanciado>montoCredito || installments.length!==plan.plazoMeses || !installments.length) return null;
  const cents=(value:number)=>Math.round(value*100);
  const first=installments[0];
  const scheduled=installments.reduce((sum,item)=>sum+cents(item.valorProgramado),0);
  if(!Number.isSafeInteger(scheduled) || scheduled!==cents(montoCredito) || first.fechaVencimiento!==plan.fechaPrimerPago || cents(first.valorProgramado)!==cents(valorCuota)
    || installments.slice(0,-1).some(item=>cents(item.valorProgramado)!==cents(valorCuota))) return null;
  const cadence=installments.length===1 ? {SEMANAL:"semanal",CATORCENAL:"catorcenal",QUINCENAL:"quincenal",MENSUAL:"mensual"}[plan.frecuenciaPago] : frequencies[plan.frecuenciaPago];
  const plazo=`${installments.length} ${installments.length===1 ? "cuota" : "cuotas"} ${cadence}`;
  const dates=paymentDatesLabels(plan.frecuenciaPago,installments),firstDue=colombiaDate.format(atNoon(first.fechaVencimiento));
  const initial=pesos.format(cuotaInicial),principal=pesos.format(saldoBaseFinanciado),installment=pesos.format(valorCuota),total=pesos.format(montoCredito);
  const variant=source.welcomeVariant;
  if(isGeneralWelcomeTemplate(template))return variant?.kind==="general"?[source.credit.customerName,variant.reference??"No disponible",variant.imei??"No disponible",initial,principal,installment,plazo,total,dates.general,firstDue]:null;
  if(template===FINSER_WELCOME_CONECTAMOS_TEMPLATE)return variant?.kind==="conectamos"?[source.credit.customerName,dates.message,firstDue,variant.reference,initial,principal,installment,plazo]:null;
  return [source.credit.customerName,initial,principal,installment,dates.legacy?`${plazo} · Fechas de pago: ${dates.legacy}`:plazo,total,firstDue];
}

/** For the institution's transaction guard, compare the current canonical
 * source to the same authority used to render the private PDF. */
export function validateNativeWelcomePlanAuthority(source:NativeWelcomePlanSource,authority:NativeWelcomePlanAuthority,now:Date){
  if(!authority||!validSource(source,now,authority.template)||authority.validUntil<=now.toISOString()||authority.verifiedAt>now.toISOString())return false;
  const planDigest=officialPlanDigest(source,buildCreditPaymentPlan({...source.plan}),authority.template);
  return authority.creditId===source.credit.id&&authority.scopeRef===source.scopeRef&&authority.recipient===source.credit.phone&&
    authority.consentRef===source.consent.reference&&authority.contactRef===source.contact.reference&&authority.planDigest===planDigest&&
    authority.sourceDigest===sourceFingerprint(source,planDigest,authority.template);
}

/** Builds the same official canonical plan used by the authenticated PDF route.
 * Only a protected, freshly validated source can produce an in-memory token. */
export async function prepareNativeWelcomePlan(source:NativeWelcomePlanSource,now:Date,renderPdf?:(input:CreditPaymentPlanPdfInput)=>Promise<Buffer>,
  template:WelcomePlanTemplate=FINSER_WELCOME_PLAN_TEMPLATE):Promise<NativeWelcomePlanProof|null>{
  if(!isWelcomePlanTemplate(template))return null;
  if(!validSource(source,now,template))return null;
  const {credit,plan,contact,consent}=source,at=now.toISOString();
  const official=buildCreditPaymentPlan({...plan});
  const installments=official.installments.filter(row=>!row.eliminada);
  if(!installments.length||installments.length>1200||installments.some((row,index)=>!money(row.valorProgramado)||!calendar(row.fechaVencimiento)||index>0&&row.fechaVencimiento<=installments[index-1].fechaVencimiento))return null;
  const first=installments[0];
  const body=isWelcomePlanSummaryTemplate(template) ? summaryBody(source,installments,template) :
    [credit.customerName,String(installments.length),frequencies[plan.frecuenciaPago],pesos.format(first.valorProgramado),colombiaDate.format(new Date(first.fechaVencimiento+"T12:00:00Z"))];
  if(!body || !body.every(value=>text(value)))return null;
  const planDigest=officialPlanDigest(source,official,template);
  const validUntil=new Date(Math.min(now.getTime()+proofAgeMs,Date.parse(contact.validUntil),Date.parse(consent.validUntil))).toISOString();
  const authority:NativeWelcomePlanAuthority=Object.freeze({creditId:credit.id,scopeRef:source.scopeRef,operationKey:`bienvenida:credito:${credit.id}`,recipient:credit.phone,planDigest,
    sourceDigest:sourceFingerprint(source,planDigest,template),
    contactRef:contact.reference,consentRef:consent.reference,verifiedAt:at,validUntil,template});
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
export function nativeWelcomePlanPayload(proof:unknown,input:{operationKey:string;phone:string;body:readonly string[];template?:string},now:Date){
  if(!proof||typeof proof!=="object"||!Number.isFinite(now.getTime()))return null;
  const payload=issued.get(proof);if(!payload)return null;
  const {authority}=payload,at=now.toISOString();
  if(authority.template!==(input.template??FINSER_WELCOME_PLAN_TEMPLATE)||authority.operationKey!==input.operationKey||authority.recipient!==input.phone.replace(/^\+/,"")||authority.verifiedAt>at||authority.validUntil<=at||
    JSON.stringify(payload.body)!==JSON.stringify(input.body)||digest(payload.pdf)!==payload.documentDigest)return null;
  return {authority,body:[...payload.body],documentDigest:payload.documentDigest,pdf:Buffer.from(payload.pdf),fileName:"plan-pagos.pdf" as const};
}

export type NativeWelcomePermissionAuthority=Readonly<{
  creditId:number;operationKey:string;recipient:string;sourceDigest:string;verifiedAt:string;validUntil:string;
}>;
export type NativeWelcomePermissionProof=Readonly<{authority:NativeWelcomePermissionAuthority}>;
const permissions=new WeakMap<NativeWelcomePermissionProof,Readonly<{grant:string;decline:string}>>();

function permissionContextDigest(source:NativeWelcomePermissionSource){
  const official=buildCreditPaymentPlan(source.plan);
  const steps=official.installments.filter(row=>!row.eliminada);
  if(steps.some((r,i)=>!money(r.valorProgramado)||!calendar(r.fechaVencimiento)||(i>0 && r.fechaVencimiento<=steps[i-1].fechaVencimiento)) ||
    !summaryBody(source,steps))return null;
  const {plan,contact}=source;
  return digest(JSON.stringify({operation:"request-plan-once",scopeRef:source.scopeRef,ownerApprovedAt:source.ownerApprovedAt,
    cutoverAt:source.cutoverAt,credit:source.credit,contactRef:contact.reference,contactVerifiedAt:contact.verifiedAt,
    financialRevision:plan.revisionRef,initial:plan.cuotaInicial,principal:plan.saldoBaseFinanciado,total:plan.montoCredito,
    installment:plan.valorCuota,frequency:plan.frecuenciaPago,count:plan.plazoMeses,first:plan.fechaPrimerPago,
    schedule:steps.map(row=>[row.numero,row.fechaVencimiento,row.valorProgramado,row.valorAbonado])}));
}
function permissionFingerprint(source:NativeWelcomePermissionSource,now:Date){
  return validContactAndTerms(source,now) && !("consent" in source) && now.getTime()-Date.parse(source.credit.createdAt)<15*60_000
    ? permissionContextDigest(source) : null;
}
export function welcomePermissionReservationFingerprint(phone:string,sourceDigest:string,buttons:Readonly<{grant:string;decline:string}>){
  return digest(JSON.stringify({provider:"meta",...META_AUTOMATION_SCOPE,template:FINSER_WELCOME_PERMISSION_TEMPLATE,language:"es",
    phone,body:[],image:null,permissionSource:sourceDigest,buttons:{grant:buttons.grant,decline:buttons.decline}}));
}
export function matchesWelcomePermissionReservation(source:NativeWelcomePermissionSource,fingerprint:string,env:MetaAutomationEnv){
  const sourceDigest=permissionContextDigest(source),phone=source.credit.phone;
  const buttons=welcomePermissionButtons({operationKey:`bienvenida:permiso:credito:${source.credit.id}`,phone},env);
  return !!sourceDigest && !!buttons && fingerprint===welcomePermissionReservationFingerprint(phone,sourceDigest,{grant:buttons.yes,decline:buttons.no});
}

/** This authority permits a single contact-only prompt. It cannot produce or release a PDF. */
export function prepareNativeWelcomePermission(source:NativeWelcomePermissionSource,now:Date,env:MetaAutomationEnv):NativeWelcomePermissionProof|null{
  const sourceDigest=permissionFingerprint(source,now);
  if(!sourceDigest)return null;
  const creditId=source.credit.id,operationKey=`bienvenida:permiso:credito:${creditId}`,recipient=source.credit.phone;
  const buttons=welcomePermissionButtons({operationKey,phone:recipient},env);
  if(!buttons || !buttons.yes || !buttons.no || buttons.yes===buttons.no)return null;
  const validUntil=new Date(Math.min(now.getTime()+proofAgeMs,Date.parse(source.contact.validUntil),Date.parse(source.credit.createdAt)+15*60_000)).toISOString();
  if(validUntil<=now.toISOString())return null;
  const proof=Object.freeze({authority:Object.freeze({creditId,operationKey,recipient,sourceDigest,verifiedAt:now.toISOString(),validUntil})});
  permissions.set(proof,Object.freeze({grant:buttons.yes,decline:buttons.no}));
  return proof;
}

export function validateNativeWelcomePermission(source:NativeWelcomePermissionSource,proof:NativeWelcomePermissionProof,now:Date){
  return Number.isFinite(now.getTime()) && permissions.has(proof) && proof.authority.validUntil>now.toISOString() && proof.authority.verifiedAt<=now.toISOString()
    && proof.authority.sourceDigest===permissionFingerprint(source,now);
}

export function nativeWelcomePermissionPayload(proof:unknown,input:{operationKey:string;phone:string;body:readonly string[];template:string},now:Date){
  if(!proof || typeof proof!=="object" || !Number.isFinite(now.getTime()))return null;
  const token=proof as NativeWelcomePermissionProof,buttons=permissions.get(token);
  if(!buttons || input.template!==FINSER_WELCOME_PERMISSION_TEMPLATE || !Array.isArray(input.body) || input.body.length!==0 ||
    token.authority.operationKey!==input.operationKey || token.authority.recipient!==input.phone.replace(/^\+/,"") ||
    token.authority.verifiedAt>now.toISOString() || token.authority.validUntil<=now.toISOString())return null;
  return {authority:token.authority,buttons};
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
export async function sendNativeWelcomePlan(creditId:number,ports:NativePlanPorts,options:MetaAutomationOptions & {env?:MetaAutomationEnv;template?:WelcomePlanTemplate} = {}):Promise<MetaAutomationResult>{
  const env=options.env??process.env;
  const template=options.template??FINSER_WELCOME_PLAN_TEMPLATE;
  if(!isMetaAutomationConfigured(env,template))return {status:"failed",code:"WELCOME_PLAN_DISABLED"};
  if(!Number.isSafeInteger(creditId)||creditId<1)return {status:"failed",code:"WELCOME_PLAN_INVALID_CREDIT"};
  const operationKey=`bienvenida:credito:${creditId}`;
  try{
    if(await ports.existingReservation(operationKey)!=="absent")return {status:"unknown",code:"WELCOME_PLAN_EXISTING_RESERVATION"};
    const source=await ports.loadSource(creditId),now=new Date(options.now?.()??Date.now());
    if(source?.credit.id!==creditId)return {status:"failed",code:"WELCOME_PLAN_AUTHORITY_UNAVAILABLE"};
    const proof=await prepareNativeWelcomePlan(source,now,undefined,template);if(!proof)return {status:"failed",code:"WELCOME_PLAN_AUTHORITY_UNAVAILABLE"};
    const payload=issued.get(proof)!;
    const {sendWhatsAppAutomationTemplate}=await import("./whatsapp-automation-meta");
    return sendWhatsAppAutomationTemplate({operationKey,template,phone:payload.authority.recipient,body:[...payload.body],welcomePlanProof:proof},{...options,env,
      withSendGuard:send=>ports.withAuthoritativeGuard(payload.authority,send)});
  }catch{return {status:"failed",code:"WELCOME_PLAN_AUTHORITY_UNAVAILABLE"};}
}
