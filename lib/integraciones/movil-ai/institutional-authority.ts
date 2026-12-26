import {createHmac} from 'node:crypto'
import {CONSENT_VERSION,digestOpaque,parseConsentEvent,parseRiskResult,type BusinessScope,type CaptureAuthority,type ConsentEvent,type Conditions,type Offer,type RiskResult,type VerifiedGrant} from './capture-service'
import {verifyMfinDelivery,type MfinChannel,type MfinEndpoint,type MfinSigningKey} from './authenticated-envelope'
import {RISK_CONSENT_DIGEST,type FinancialConsentVersion} from './approved-financial-acts'

export type CommercialContext={deviceReference:string;initial:number;perPaymentLimit?:number;paymentFrequency:'QUINCENAL';platform:'ANDROID'|'IPHONE'}
export type InstitutionalCase={caseRef:string;purpose:FinancialConsentVersion;heldForFinancing:true;consent:ConsentEvent;validUntil:string;scope:BusinessScope;commercial:CommercialContext;
  operator:{scope:BusinessScope;profileType:'VENDEDOR';userActive:boolean;allyActive:boolean;sedeActive:boolean;sellerActive:boolean;assignmentActive:boolean;sessionVerified:boolean;mustChangePin:boolean};
  source:'institutional-verified'|'fixture'}
export interface InstitutionalDirectory {
  /** Trusted registry: exact case binding, receipt and currently authenticated institutional identity. */
  lookupCase(caseRef:string):Promise<InstitutionalCase|null>
}
export type PublishedAssessment={source:'institutional-verified'|'fixture';assessmentId:string;caseRef:string;consentRef:string;formRef:string;expedientRef:string;eventRef:string;resultRef:string;
  scope:BusinessScope;holderVerified:true;authorizationVerified:true;identityBindingVerified:true;assessmentEvidenceVerified:true;
  providerEnvironment:string;platform:'ANDROID'|'IPHONE';status:'APROBADO'|'RECHAZADO'|'NO_EVALUADO';occurredAt:string;expiresAt:string|null;
  policyRevisionId:string|null;policyVersion:number|null;individualPolicyVerified:boolean;configurationVerified:boolean;usedLegacyFallback:boolean;
  sourceReceiptDigest?:string;
  financingTerms:{initialPaymentPercentage:number;maxFinancedAmount:number;installmentCount:number;maxInstallmentAmount:number|null;financialSettings:unknown}|null;
  verifiedPlan:{offer:Offer;configurationDigest:string;commercialSourceVerified:true;individualCalculationVerified:true}|null}
export interface AssessmentReader {
  /** Read an already persisted assessment linked to this exact case; never issue a query. */
  readCompleted(input:{caseRef:string;formRef:string;expedientRef:string;resultRef:string;scope:BusinessScope}):Promise<PublishedAssessment|null>
}
export interface NonceRegistry {
  claim(input:{allyId:number;channel:MfinChannel;keyId:string;nonce:string;payloadDigest:string;expiresAt:string}):Promise<'new'|'same'|'conflict'>
}
export type ResolveSigningKey=(channel:MfinChannel,keyId:string)=>MfinSigningKey|null
export const APPROVED_INSTITUTIONAL_ACT_DIGEST=RISK_CONSENT_DIGEST
export const internalEndpoints={consent:{channel:'movil-case-to-finser',path:'/api/mfin/internal/consent'},result:{channel:'finser-assessment-internal',path:'/api/mfin/internal/result'}} as const satisfies Record<string,MfinEndpoint>
type Operation=keyof typeof internalEndpoints
type Input={method:string;path:string;headers:Headers;body:Uint8Array}
const validRef=(value:unknown,kind:string)=>typeof value==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const utc=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const num=(value:unknown,min=1,max=Number.MAX_SAFE_INTEGER):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max
const same=(a:unknown,b:unknown)=>{try{return digestOpaque(a)===digestOpaque(b)}catch{return false}}
const unavailable=()=>new Error('La autoridad financiera institucional no está disponible.')
const scopeOK=(scope:BusinessScope)=>scope&&scope.role==='seller'&&num(scope.allyId)&&num(scope.sedeId)&&num(scope.userId)&&num(scope.sellerId)
const commercialOK=(commercial:CommercialContext)=>commercial&&typeof commercial.deviceReference==='string'&&/^[\p{L}\p{M}0-9 +()./-]{2,80}$/u.test(commercial.deviceReference)&&!/\d{7,}/.test(commercial.deviceReference)&&num(commercial.initial,0,100_000_000)&&(['ANDROID','IPHONE'] as const).includes(commercial.platform)&&commercial.paymentFrequency==='QUINCENAL'&&(commercial.perPaymentLimit===undefined||num(commercial.perPaymentLimit,1,100_000_000))

function validCase(value:InstitutionalCase|null,caseRef:string,mode:'institutional'|'fixture'):value is InstitutionalCase{
  if(!value||value.caseRef!==caseRef||!validRef(value.caseRef,'')||value.purpose!==CONSENT_VERSION||value.heldForFinancing!==true||!scopeOK(value.scope)||!same(value.scope,value.operator?.scope)||value.operator.profileType!=='VENDEDOR'||!commercialOK(value.commercial)||!utc(value.validUntil)||value.source!==(mode==='institutional'?'institutional-verified':'fixture'))return false
  try{const consent=parseConsentEvent(value.consent);return consent.caseRef===value.caseRef&&(mode==='fixture'||consent.actDigest===APPROVED_INSTITUTIONAL_ACT_DIGEST)}catch{return false}
}
function active(value:InstitutionalCase,now:Date):boolean{
  const operator=value.operator
  return value.consent.decision==='granted'&&Date.parse(value.validUntil)>now.getTime()&&Date.parse(value.consent.occurredAt)<=now.getTime()&&
    operator.userActive===true&&operator.allyActive===true&&operator.sedeActive===true&&operator.sellerActive===true&&operator.assignmentActive===true&&operator.sessionVerified===true&&operator.mustChangePin===false
}
export function policyReceiptRef(revisionId:string,version:number,secret:Uint8Array):string{
  if(!uuid.test(revisionId)||!num(version)||secret.byteLength!==32)throw unavailable()
  return 'MFIN-P-'+createHmac('sha256',secret).update('mfin-policy-v1\0'+revisionId.toLowerCase()+'\0'+version).digest('hex').slice(0,32)
}
function safeConfiguration(value:unknown):boolean{
  // Accredited policy.ts at 528 emits FRANCES_V1 and ARES_FRANCES_V1/V2 canonical approved snapshots.
  // The source read independently pins the already-approved snapshot; new origination without one follows the current official terms.
  const exact=(row:Record<string,unknown>,keys:string[])=>Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key))
  const percentage=(x:unknown)=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=100&&Math.abs(Math.round(x*1_000_000)/1_000_000-x)<1e-10
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  const row=value as Record<string,unknown>,base=['calculoVersion','tasaInteresEa','seguroCuotaPorcentaje','frecuenciaPago']
  if(!percentage(row.tasaInteresEa)||!percentage(row.seguroCuotaPorcentaje)||row.frecuenciaPago!=='QUINCENAL')return false
  if(row.calculoVersion==='FRANCES_V1')return exact(row,[...base,'fianzaCuotaPorcentaje'])&&percentage(row.fianzaCuotaPorcentaje)
  if(!['ARES_FRANCES_V1','ARES_FRANCES_V2'].includes(String(row.calculoVersion))||!exact(row,[...base,'fianzaTotalPorcentaje','tasaPeriodoDecimales','redondeoComercial'])||!percentage(row.fianzaTotalPorcentaje)||row.tasaPeriodoDecimales!==6||!row.redondeoComercial||typeof row.redondeoComercial!=='object'||Array.isArray(row.redondeoComercial))return false
  const rounding=row.redondeoComercial as Record<string,unknown>;return exact(rounding,['modo','multiplo'])&&rounding.modo==='PISO'&&rounding.multiplo===50
}
export function individualConfigurationDigest(assessment:Pick<PublishedAssessment,'policyRevisionId'|'policyVersion'|'platform'|'financingTerms'|'configurationVerified'>):string{
  if(!assessment.policyRevisionId||!num(assessment.policyVersion)||!assessment.financingTerms||!safeConfiguration(assessment.financingTerms.financialSettings)||assessment.configurationVerified!==true)throw unavailable()
  return digestOpaque({purpose:'finser-individual-policy-v1',revision:assessment.policyRevisionId,version:assessment.policyVersion,platform:assessment.platform,terms:assessment.financingTerms})
}

/** Translate only a persisted, linked and authenticated result from the existing FINSER assessment contract. */
export function minimizePublishedAssessment(assessment:PublishedAssessment,binding:InstitutionalCase,secret:Uint8Array,now:Date,mode:'institutional'|'fixture'):RiskResult{
  if(!validCase(binding,assessment.caseRef,mode)||!active(binding,now)||assessment.source!==(mode==='institutional'?'institutional-verified':'fixture')||
    mode==='institutional'&&!/^[a-f0-9]{64}$/.test(assessment.sourceReceiptDigest??'')||
    mode==='institutional'&&!['prod','production'].includes(assessment.providerEnvironment.toLowerCase())||mode==='fixture'&&assessment.providerEnvironment!=='fixture'||
    !uuid.test(assessment.assessmentId)||!same(assessment.scope,binding.scope)||assessment.consentRef!==binding.consent.consentRef||assessment.holderVerified!==true||assessment.authorizationVerified!==true||assessment.identityBindingVerified!==true||assessment.assessmentEvidenceVerified!==true||
    assessment.platform!==binding.commercial.platform||!validRef(assessment.formRef,'F')||!validRef(assessment.expedientRef,'X')||!validRef(assessment.eventRef,'E')||!validRef(assessment.resultRef,'R')||!utc(assessment.occurredAt)||Date.parse(assessment.occurredAt)>now.getTime())throw unavailable()
  let status:RiskResult['status'],expiresAt:string|null=null,conditions:Conditions|null=null,offer:Offer|null=null
  if(assessment.status==='APROBADO'){
    const terms=assessment.financingTerms
    if(assessment.individualPolicyVerified!==true||assessment.configurationVerified!==true||assessment.usedLegacyFallback!==false||!terms||!utc(assessment.expiresAt)||Date.parse(assessment.expiresAt)<=now.getTime()||!assessment.policyRevisionId||!num(assessment.policyVersion)||!num(terms.maxFinancedAmount,1,100_000_000)||!num(terms.installmentCount,1,120)||!num(terms.maxInstallmentAmount,1,100_000_000))throw unavailable()
    const bps=Math.round(terms.initialPaymentPercentage*100)
    if(typeof terms.initialPaymentPercentage!=='number'||!num(bps,0,10000)||Math.abs(terms.initialPaymentPercentage*100-bps)>1e-7)throw unavailable()
    expiresAt=assessment.expiresAt;status='eligible'
    conditions={platform:assessment.platform,policyRevision:policyReceiptRef(assessment.policyRevisionId,assessment.policyVersion,secret),minDownPaymentBps:bps,maxPrincipal:terms.maxFinancedAmount,maxInstallments:terms.installmentCount,maxInstallment:terms.maxInstallmentAmount,configurationDigest:individualConfigurationDigest(assessment),expiresAt}
    if(assessment.verifiedPlan){
      const plan=assessment.verifiedPlan,projected=plan.offer
      if(plan.commercialSourceVerified!==true||plan.individualCalculationVerified!==true||plan.configurationDigest!==conditions.configurationDigest||projected.deviceReference!==binding.commercial.deviceReference||projected.downPayment!==binding.commercial.initial||binding.commercial.perPaymentLimit!==undefined&&Math.max(projected.installmentValue,projected.lastInstallmentValue)>binding.commercial.perPaymentLimit)throw unavailable()
      offer=projected
    }
  }else if(assessment.status==='RECHAZADO'){
    if(assessment.individualPolicyVerified!==true||!assessment.policyRevisionId||!uuid.test(assessment.policyRevisionId)||!num(assessment.policyVersion)||!utc(assessment.expiresAt)||Date.parse(assessment.expiresAt)<=now.getTime()||assessment.verifiedPlan!==null)throw unavailable()
    status='not-eligible';expiresAt=assessment.expiresAt
  }else if(assessment.status==='NO_EVALUADO'){
    if(assessment.verifiedPlan!==null)throw unavailable();status='technical-failure'
  }else throw unavailable()
  const base={eventRef:assessment.eventRef,caseRef:assessment.caseRef,consentRef:assessment.consentRef,formRef:assessment.formRef,expedientRef:assessment.expedientRef,resultRef:assessment.resultRef,status,occurredAt:assessment.occurredAt,expiresAt,conditions,offer}
  const evidenceDigest=digestOpaque({purpose:'mfin-verified-finser-assessment-v1',internalAssessment:assessment.assessmentId,source:assessment.source,scope:assessment.scope,consentDigest:binding.consent.authorizationDigest,configuration:conditions?.configurationDigest??null,...(assessment.sourceReceiptDigest?{sourceReceiptDigest:assessment.sourceReceiptDigest}:{}),outcome:base})
  return parseRiskResult({...base,evidenceDigest})
}

/** HMAC authenticates the sender and exact bytes. The registry must independently prove the actual operator, ally and consent. */
export function createInstitutionalAuthority(config:{directory:InstitutionalDirectory;assessments:AssessmentReader;nonceRegistry:NonceRegistry;resolveKey:ResolveSigningKey;referenceSecret:Uint8Array;mode:'institutional'|'fixture';clock?:()=>Date}){
  if(config.referenceSecret.byteLength!==32)throw unavailable()
  const clock=config.clock??(()=>new Date()),principals=new WeakMap<object,{operation:Operation;caseRef:string;scope:BusinessScope;payloadDigest:string;event:ConsentEvent|RiskResult}>()
  async function lookup(caseRef:string,requireActive:boolean):Promise<InstitutionalCase|null>{const entry=await config.directory.lookupCase(caseRef);return validCase(entry,caseRef,config.mode)&&(!requireActive||active(entry,clock()))?entry:null}
  const authority:CaptureAuthority={
    verifyConsent:async(principal,event)=>{const mark=principal&&typeof principal==='object'?principals.get(principal):undefined;if(!mark||mark.operation!=='consent'||mark.caseRef!==event.caseRef||!same(mark.event,event))return null;const entry=await lookup(event.caseRef,event.decision==='granted');if(!entry||!same(entry.consent,event)||!same(mark.scope,entry.scope))return null;return {event,scope:entry.scope,validUntil:entry.validUntil}},
    isActive:async grant=>{const entry=await lookup(grant.event.caseRef,true);return !!entry&&same(entry.scope,grant.scope)&&same(entry.consent,grant.event)&&entry.validUntil===grant.validUntil},
    verifyResult:async(principal,grant,result)=>{const mark=principal&&typeof principal==='object'?principals.get(principal):undefined;if(!mark||mark.operation!=='result'||mark.caseRef!==result.caseRef||!same(mark.scope,grant.scope)||!same(mark.event,result)||!result.expedientRef)return null;const entry=await lookup(result.caseRef,true);if(!entry||!same(entry.consent,grant.event)||!same(entry.scope,grant.scope))return null;const assessment=await config.assessments.readCompleted({caseRef:result.caseRef,formRef:result.formRef,expedientRef:result.expedientRef,resultRef:result.resultRef,scope:grant.scope});if(!assessment)return null;try{const verified=minimizePublishedAssessment(assessment,entry,config.referenceSecret,clock(),config.mode);if(!same(verified,result))return null;return {result:verified,scope:entry.scope,holderVerified:true,assessmentEvidenceVerified:true,conditionsVerified:verified.status==='eligible'}}catch{return null}},
  }
  async function authenticate(operation:Operation,input:Input){
    const endpoint=internalEndpoints[operation],delivery=verifyMfinDelivery(endpoint,input,config.resolveKey,raw=>{try{return operation==='consent'?parseConsentEvent(raw):parseRiskResult(raw)}catch{return null}},clock())
    if(!delivery)return null
    const event=delivery.payload,entry=await lookup(event.caseRef,operation==='result'||'decision' in event&&event.decision==='granted')
    if(!entry||operation==='consent'&&!same(entry.consent,event))return null
    const keyId=input.headers.get('x-mfin-key-id')??'',expiresAt=new Date(Date.parse(delivery.timestamp)+5*60_000).toISOString()
    const claimed=await config.nonceRegistry.claim({allyId:entry.scope.allyId,channel:endpoint.channel,keyId,nonce:delivery.nonce,payloadDigest:delivery.payloadDigest,expiresAt})
    if(claimed==='conflict')return null
    const principal={};principals.set(principal,{operation,caseRef:entry.caseRef,scope:structuredClone(entry.scope),payloadDigest:delivery.payloadDigest,event:structuredClone(event)})
    return {principal,payload:event,allyId:entry.scope.allyId,caseRef:entry.caseRef}
  }
  async function authorizeCallback(allyId:number,payload:{caseRef:string;consentRef:string}):Promise<boolean>{
    const entry=await lookup(payload.caseRef,true);return !!entry&&entry.scope.allyId===allyId&&entry.consent.consentRef===payload.consentRef
  }
  return {authority,authenticate,authorizeCallback}
}
