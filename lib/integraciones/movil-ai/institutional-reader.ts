import {createHash} from 'node:crypto'
import {CONSENT_VERSION,digestOpaque,parseInstitutionalConsentEvent,type BusinessScope,type CaptureConsumption,type ConsentEvent,type RiskResult} from './capture-service'
import {isFinancialConsentVersion,type FinancialConsentVersion} from './approved-financial-acts'
import {individualConfigurationDigest,minimizePublishedAssessment,type InstitutionalCase,type InstitutionalDirectory,type AssessmentReader,type PublishedAssessment,type CommercialContext} from './institutional-authority'
import type {SqlClient,SqlPool} from './postgres-store'

// FINSER's existing internal declaration is distinct from the approved WhatsApp act.
export const FINSER_INTERNAL_CONSENT_HASH=createHash('sha256').update('Confirmo que el titular, antes de esta consulta, autorizó de manera previa, expresa e informada a FINSER PAY S.A.S. para consultar su información crediticia y financiera en DataCrédito Experian con el fin de evaluar esta solicitud de financiación.','utf8').digest('hex')
export type ProofSource='institutional-verified'|'fixture'
export type ExistingAssessmentRequest={caseRef:string;formRef:string;expedientRef:string;resultRef:string}
export type VerifiedCaseAuthority={source:ProofSource;scope:BusinessScope;accessSedeId:number;caseRef:string;consent:ConsentEvent;commercial:CommercialContext;purpose:FinancialConsentVersion;validUntil:string;authorityDigest:string;sessionVerified:true;heldForFinancing:true}
export type VerifiedExistingReview={source:ProofSource;assessmentId:string;request:ExistingAssessmentRequest;eventRef:string;scope:BusinessScope;consent:ConsentEvent;consumptionDigest:string;holderEvidenceDigest:string;identityBindingDigest:string;verifiedAt:string;validUntil:string;
  holderVerified:true;authorizationVerified:true;identityBindingVerified:true;assessmentEvidenceVerified:true;
  // Produced inside FINSER by its protected identity matcher with the established audit HMAC. Never persisted or returned.
  identityHashes:{documentHash:string;surnameHash:string};verifiedPlan:PublishedAssessment['verifiedPlan']}
export interface TrustedInstitutionalProofs {
  source:ProofSource
  /** Independent authorized case mapping plus actual consent, current service/operator grant, purpose and commercial context. */
  resolveCase(caseRef:string):Promise<VerifiedCaseAuthority|null>
  /** Independent FINSER holder/consent/identity review of an existing assessment. Never create or query an assessment here. */
  resolveReview(request:ExistingAssessmentRequest):Promise<VerifiedExistingReview|null>
}
type AuthorityRow={consent:ConsentEvent;business_scope:BusinessScope;access_sede_id:number;commercial:CommercialContext;valid_until:Date|string;authority_digest:string;proof_source:ProofSource}
type OperatorRow=Omit<InstitutionalCase['operator'],'scope'|'sessionVerified'>
type LinkRow={result_ref:string;event_ref:string;case_ref:string;consent_event_ref:string;form_ref:string;expedient_ref:string;assessment_id:string;source_digest:string;source_receipt:SourceRow;review_digest:string;verified_plan:PublishedAssessment['verifiedPlan'];holder_evidence_digest:string;identity_binding_digest:string;consumption_digest:string;verified_at:Date|string;valid_until:Date|string}
type SourceRow={platform:PublishedAssessment['platform'];providerEnvironment:string;status:PublishedAssessment['status'];occurredAt:string;expiresAt:string;policyRevisionId:string;policyVersion:number;policySettings:unknown;terms:PublishedAssessment['financingTerms'];offerPolicyVersion:number|null;consumption:CaptureConsumption;consentVersion:string;consentHash:string;consentAt:string}
const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
const ref=(value:unknown,kind='')=>typeof value==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const validDate=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const iso=(value:Date|string)=>new Date(value).toISOString()
const positive=(value:unknown)=>Number.isSafeInteger(value)&&Number(value)>0
const scopeOK=(s:BusinessScope)=>s&&s.role==='seller'&&[s.allyId,s.sedeId,s.userId,s.sellerId].every(positive)
const same=(a:unknown,b:unknown)=>digestOpaque(a)===digestOpaque(b)
const unavailable=()=>new Error('La evidencia institucional no está disponible.')
const within=(value:string,now:Date)=>validDate(value)&&Date.parse(value)>now.getTime()
const exactRequest=(r:ExistingAssessmentRequest)=>r&&ref(r.caseRef)&&ref(r.formRef,'F')&&ref(r.expedientRef,'X')&&ref(r.resultRef,'R')
const activeOperator=(o:OperatorRow|null)=>!!o&&o.userActive===true&&o.allyActive===true&&o.sedeActive===true&&o.sellerActive===true&&o.assignmentActive===true&&o.profileType==='VENDEDOR'&&o.mustChangePin===false
function validCommercial(value:CommercialContext){return !!value&&typeof value.deviceReference==='string'&&/^[\p{L}\p{M}0-9 +()./-]{2,80}$/u.test(value.deviceReference)&&!/\d{7,}/.test(value.deviceReference)&&['ANDROID','IPHONE'].includes(value.platform)&&Number.isSafeInteger(value.initial)&&value.initial>=0&&value.initial<=100_000_000&&value.paymentFrequency==='QUINCENAL'&&(value.perPaymentLimit===undefined||positive(value.perPaymentLimit)&&value.perPaymentLimit<=100_000_000)}
function commercialFields(c:CommercialContext):CommercialContext{return {deviceReference:c.deviceReference,initial:c.initial,...(c.perPaymentLimit===undefined?{}:{perPaymentLimit:c.perPaymentLimit}),paymentFrequency:c.paymentFrequency,platform:c.platform}}
function scopeFields(s:BusinessScope):BusinessScope{return {allyId:s.allyId,sedeId:s.sedeId,userId:s.userId,sellerId:s.sellerId,role:s.role}}
function validAuthority(caseRef:string,p:VerifiedCaseAuthority|null,source:ProofSource,now:Date):p is VerifiedCaseAuthority{
  if(!p||p.source!==source||p.caseRef!==caseRef||!ref(caseRef)||!scopeOK(p.scope)||!positive(p.accessSedeId)||!isFinancialConsentVersion(p.purpose)||p.heldForFinancing!==true||p.sessionVerified!==true||!hex(p.authorityDigest)||!validCommercial(p.commercial)||!within(p.validUntil,now))return false
  try{const c=parseInstitutionalConsentEvent(p.consent);return c.caseRef===caseRef&&c.consentVersion===p.purpose&&Date.parse(c.occurredAt)<=now.getTime()}catch{return false}
}
function sameAuthority(p:VerifiedCaseAuthority,row:AuthorityRow){return p.source===row.proof_source&&same(p.consent,row.consent)&&same(scopeFields(p.scope),row.business_scope)&&p.accessSedeId===row.access_sede_id&&same(commercialFields(p.commercial),row.commercial)&&p.validUntil===iso(row.valid_until)&&p.authorityDigest===row.authority_digest}
function validReview(r:ExistingAssessmentRequest,p:VerifiedExistingReview|null,b:InstitutionalCase,source:ProofSource,now:Date):p is VerifiedExistingReview{
  if(!p||p.source!==source||!exactRequest(r)||!same(p.request,r)||!uuid(p.assessmentId)||!ref(p.eventRef,'E')||!same(p.scope,b.scope)||!same(p.consent,b.consent)||p.holderVerified!==true||p.authorizationVerified!==true||p.identityBindingVerified!==true||p.assessmentEvidenceVerified!==true||!hex(p.consumptionDigest)||!hex(p.holderEvidenceDigest)||!hex(p.identityBindingDigest)||!hex(p.identityHashes?.documentHash)||!hex(p.identityHashes?.surnameHash)||!validDate(p.verifiedAt)||Date.parse(p.verifiedAt)>now.getTime()||!within(p.validUntil,now)||Date.parse(p.validUntil)>Date.parse(b.validUntil))return false
  return p.verifiedPlan===null||!!p.verifiedPlan&&p.verifiedPlan.commercialSourceVerified===true&&p.verifiedPlan.individualCalculationVerified===true
}
function reviewDigest(p:VerifiedExistingReview){return digestOpaque({source:p.source,assessmentId:p.assessmentId,request:p.request,eventRef:p.eventRef,scope:p.scope,consent:p.consent,consumptionDigest:p.consumptionDigest,holderEvidenceDigest:p.holderEvidenceDigest,identityBindingDigest:p.identityBindingDigest,verifiedAt:p.verifiedAt,validUntil:p.validUntil,verifiedPlan:p.verifiedPlan})}
async function withScope<T>(pool:SqlPool,allyId:number,run:(client:SqlClient)=>Promise<T>):Promise<T>{
  const client=await pool.connect()
  try{await client.query('BEGIN');const flags=(await client.query<{authority:boolean;link:boolean}>("SELECT row_security_active('finser_movil_capture.institutional_case_authority') AS authority,row_security_active('finser_movil_capture.institutional_assessment_link') AS link")).rows[0]
    if(flags?.authority!==true||flags.link!==true||!positive(allyId))throw unavailable()
    await client.query("SELECT set_config('finser_movil_capture.ally_id',$1,true)",[String(allyId)]);const result=await run(client);await client.query('COMMIT');return result
  }catch{await client.query('ROLLBACK').catch(()=>{});throw unavailable()}finally{client.release()}
}
async function latest(client:SqlClient,caseRef:string):Promise<AuthorityRow|null>{return (await client.query<AuthorityRow>('SELECT consent,business_scope,access_sede_id,commercial,valid_until,authority_digest,proof_source FROM finser_movil_capture.institutional_case_authority WHERE case_ref=$1 ORDER BY occurred_at DESC LIMIT 1',[caseRef])).rows[0]??null}
async function existingLink(client:SqlClient,r:ExistingAssessmentRequest):Promise<LinkRow|null>{return (await client.query<LinkRow>('SELECT * FROM finser_movil_capture.institutional_assessment_link WHERE case_ref=$1 AND result_ref=$2 AND form_ref=$3 AND expedient_ref=$4',[r.caseRef,r.resultRef,r.formRef,r.expedientRef])).rows[0]??null}
async function directoryBinding(client:SqlClient,p:VerifiedCaseAuthority):Promise<InstitutionalCase|null>{
  const row=await latest(client,p.caseRef);if(!row||!sameAuthority(p,row))return null
  const operator=(await client.query<{value:OperatorRow|null}>('SELECT finser_movil_capture.current_institutional_operator($1,$2) AS value',[p.caseRef,p.consent.eventRef])).rows[0]?.value
  if(!operator||!activeOperator(operator))return null
  return {source:p.source,caseRef:p.caseRef,purpose:p.purpose,heldForFinancing:true,consent:parseInstitutionalConsentEvent(p.consent),scope:scopeFields(p.scope),commercial:commercialFields(p.commercial),validUntil:p.validUntil,operator:{...operator,scope:scopeFields(p.scope),sessionVerified:true}}
}
function published(s:SourceRow,p:VerifiedExistingReview,b:InstitutionalCase,now:Date):PublishedAssessment|null{
  const c=s?.consumption
  if(!s||!c||c.caseRef!==b.caseRef||c.consentRef!==b.consent.consentRef||c.formRef!==p.request.formRef||c.expedientRef!==p.request.expedientRef||c.evidenceDigest!==p.consumptionDigest||!validDate(c.occurredAt)||Date.parse(c.occurredAt)>now.getTime()||s.platform!==b.commercial.platform||!validDate(s.occurredAt)||!validDate(s.consentAt)||Date.parse(s.consentAt)<Date.parse(c.occurredAt)||Date.parse(s.occurredAt)<Date.parse(s.consentAt)||Date.parse(s.occurredAt)>Date.parse(p.verifiedAt)||s.consentVersion!=='v1'||s.consentHash!==FINSER_INTERNAL_CONSENT_HASH||!within(s.expiresAt,now)||!uuid(s.policyRevisionId)||!positive(s.policyVersion)||!['APROBADO','RECHAZADO','NO_EVALUADO'].includes(s.status)||p.source==='institutional-verified'&&!['prod','production'].includes(s.providerEnvironment?.toLowerCase())||p.source==='fixture'&&s.providerEnvironment!=='fixture')return null
  if(s.status==='APROBADO'&&(!s.terms||s.offerPolicyVersion!==s.policyVersion||s.terms.financialSettings===null||!same(s.terms.financialSettings,s.policySettings)||!positive(s.terms.installmentCount)||!positive(s.terms.maxInstallmentAmount)))return null
  if(s.status!=='APROBADO'&&p.verifiedPlan!==null)return null
  const expiresAt=new Date(Math.min(Date.parse(s.expiresAt),Date.parse(p.validUntil),Date.parse(b.validUntil))).toISOString()
  const result:PublishedAssessment={source:p.source,assessmentId:p.assessmentId,caseRef:b.caseRef,consentRef:b.consent.consentRef,formRef:p.request.formRef,expedientRef:p.request.expedientRef,eventRef:p.eventRef,resultRef:p.request.resultRef,scope:scopeFields(b.scope),holderVerified:true,authorizationVerified:true,identityBindingVerified:true,assessmentEvidenceVerified:true,providerEnvironment:s.providerEnvironment,platform:s.platform,status:s.status,occurredAt:p.verifiedAt,expiresAt:s.status==='NO_EVALUADO'?null:expiresAt,
    sourceReceiptDigest:digestOpaque({sourceDigest:digestOpaque(s),reviewDigest:reviewDigest(p)}),
    policyRevisionId:s.policyRevisionId,policyVersion:s.policyVersion,individualPolicyVerified:true,configurationVerified:s.status==='APROBADO',usedLegacyFallback:false,financingTerms:s.terms,verifiedPlan:p.verifiedPlan}
  if(s.status==='APROBADO'){try{const digest=individualConfigurationDigest(result);if(p.verifiedPlan?.configurationDigest!==undefined&&p.verifiedPlan.configurationDigest!==digest)return null}catch{return null}}
  return result
}

/** New protected readers. Deployment must explicitly provide independently authenticated proof ports and two least-privilege pools. */
export function createPostgresInstitutionalReaders(config:{pool:SqlPool;writerPool?:SqlPool;writerReferenceSecret?:Uint8Array;mode:'institutional'|'fixture';authority:TrustedInstitutionalProofs;enabled?:boolean;clock?:()=>Date}){
  const clock=config.clock??(()=>new Date()),source=config.mode==='institutional'?'institutional-verified':'fixture'
  const enabled=config.enabled===true&&config.authority.source===source
  async function current(caseRef:string){if(!enabled||!ref(caseRef))return null;try{const p=await config.authority.resolveCase(caseRef);return validAuthority(caseRef,p,source,clock())?p:null}catch{return null}}
  const directory:InstitutionalDirectory={lookupCase:async caseRef=>{const p=await current(caseRef);if(!p)return null;try{return await withScope(config.pool,p.scope.allyId,client=>directoryBinding(client,p))}catch{return null}}}
  async function bindCase(caseRef:string):Promise<'recorded'|'already-recorded'|null>{
    const p=await current(caseRef),writer=config.writerPool;if(!p||!writer)return null
    try{return await withScope(writer,p.scope.allyId,async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,1))',[caseRef]);const row=await latest(client,caseRef)
      if(row&&sameAuthority(p,row))return 'already-recorded'
      const c=parseInstitutionalConsentEvent(p.consent)
      if(row&&(p.source!==row.proof_source||!same(scopeFields(p.scope),row.business_scope)||p.accessSedeId!==row.access_sede_id||!same(commercialFields(p.commercial),row.commercial)||c.consentRef!==row.consent.consentRef||c.consentVersion!==row.consent.consentVersion||c.actDigest!==row.consent.actDigest||row.consent.decision!=='granted'||c.decision!=='denied'||Date.parse(c.occurredAt)<=Date.parse(row.consent.occurredAt)))return null
      await client.query('INSERT INTO finser_movil_capture.institutional_case_authority(case_ref,ally_id,event_ref,occurred_at,consent,business_scope,access_sede_id,commercial,valid_until,authority_digest,proof_source) VALUES($1,$2,$3,$4::timestamptz,$5::jsonb,$6::jsonb,$7,$8::jsonb,$9::timestamptz,$10,$11)',[caseRef,p.scope.allyId,c.eventRef,c.occurredAt,JSON.stringify(c),JSON.stringify(scopeFields(p.scope)),p.accessSedeId,JSON.stringify(commercialFields(p.commercial)),p.validUntil,p.authorityDigest,p.source]);return 'recorded'
    })}catch{return null}
  }
  async function review(r:ExistingAssessmentRequest,b:InstitutionalCase){if(!exactRequest(r)||b.purpose!==CONSENT_VERSION||b.consent.decision!=='granted')return null;try{const p=await config.authority.resolveReview(r);return validReview(r,p,b,source,clock())?p:null}catch{return null}}
  async function linked(client:SqlClient,r:ExistingAssessmentRequest,b:InstitutionalCase,p:VerifiedExistingReview):Promise<PublishedAssessment|null>{
    const link=await existingLink(client,r);if(!link||link.consent_event_ref!==b.consent.eventRef||link.assessment_id!==p.assessmentId||link.event_ref!==p.eventRef||link.review_digest!==reviewDigest(p)||link.holder_evidence_digest!==p.holderEvidenceDigest||link.identity_binding_digest!==p.identityBindingDigest||link.consumption_digest!==p.consumptionDigest||iso(link.verified_at)!==p.verifiedAt||iso(link.valid_until)!==p.validUntil||!within(p.validUntil,clock()))return null
    const s=(await client.query<{value:SourceRow|null}>('SELECT finser_movil_capture.review_linked_source($1,$2,$3,$4) AS value',[r.caseRef,r.resultRef,p.identityHashes.documentHash,p.identityHashes.surnameHash])).rows[0]?.value
    if(!s||digestOpaque(s)!==link.source_digest||!same(s,link.source_receipt)||!same(p.verifiedPlan,link.verified_plan))return null
    return published(s,p,b,clock())
  }
  async function linkAssessment(r:ExistingAssessmentRequest):Promise<'recorded'|'already-recorded'|null>{
    const authority=await current(r.caseRef),writer=config.writerPool,secret=config.writerReferenceSecret;if(!authority||!writer||secret?.byteLength!==32||!exactRequest(r))return null
    try{return await withScope(writer,authority.scope.allyId,async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,1))',[r.caseRef]);const b=await directoryBinding(client,authority);if(!b)return null
      const p=await review(r,b);if(!p)return null
      if(await existingLink(client,r))return await linked(client,r,b,p)?'already-recorded':null
      const s=(await client.query<{value:SourceRow|null}>('SELECT finser_movil_capture.review_source_for_link($1,$2,$3::uuid,$4,$5) AS value',[r.caseRef,b.consent.eventRef,p.assessmentId,p.identityHashes.documentHash,p.identityHashes.surnameHash])).rows[0]?.value
      const assessment=s?published(s,p,b,clock()):null;if(!assessment||!s)return null
      // Validate the complete official minimized result, including any exact quote, before persisting its receipt.
      minimizePublishedAssessment(assessment,b,secret,clock(),config.mode)
      await client.query('INSERT INTO finser_movil_capture.institutional_assessment_link(result_ref,event_ref,case_ref,ally_id,consent_event_ref,form_ref,expedient_ref,assessment_id,source_digest,source_receipt,verified_plan,review_digest,holder_evidence_digest,identity_binding_digest,consumption_digest,verified_at,valid_until) VALUES($1,$2,$3,$4,$5,$6,$7,$8::uuid,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15,$16::timestamptz,$17::timestamptz)',[r.resultRef,p.eventRef,r.caseRef,b.scope.allyId,b.consent.eventRef,r.formRef,r.expedientRef,p.assessmentId,digestOpaque(s),JSON.stringify(s),JSON.stringify(p.verifiedPlan),reviewDigest(p),p.holderEvidenceDigest,p.identityBindingDigest,p.consumptionDigest,p.verifiedAt,p.validUntil]);return 'recorded'
    })}catch{return null}
  }
  const assessments:AssessmentReader={readCompleted:async input=>{const r:ExistingAssessmentRequest={caseRef:input.caseRef,formRef:input.formRef,expedientRef:input.expedientRef,resultRef:input.resultRef},p=await current(r.caseRef);if(!p||!same(scopeFields(p.scope),input.scope)||!exactRequest(r))return null;try{return await withScope(config.pool,p.scope.allyId,async client=>{const b=await directoryBinding(client,p);if(!b)return null;const proof=await review(r,b);return proof?linked(client,r,b,proof):null})}catch{return null}}}
  // This projection is safe to pass only to the signed result/proof boundary; internal assessment UUID stays in the readers.
  async function readLinkedResult(r:ExistingAssessmentRequest,referenceSecret:Uint8Array):Promise<RiskResult|null>{const b=await directory.lookupCase(r.caseRef);if(!b)return null;const assessment=await assessments.readCompleted({...r,scope:b.scope});if(!assessment)return null;try{return minimizePublishedAssessment(assessment,b,referenceSecret,clock(),config.mode)}catch{return null}}
  /** Signed proof use: resolve only the result already recorded as the current result of this case. */
  async function readPublishedIndividualResult(input:{caseRef:string;resultRef:string},referenceSecret:Uint8Array):Promise<RiskResult|null>{
    if(!ref(input.caseRef)||!ref(input.resultRef,'R'))return null
    const b=await directory.lookupCase(input.caseRef);if(!b||b.consent.decision!=='granted')return null
    try{
      const stored=await withScope(config.pool,b.scope.allyId,async client=>(await client.query<{value:RiskResult|null}>("SELECT data->'latestResult' AS value FROM finser_movil_capture.capture_case WHERE case_ref=$1 AND state='captured' AND data#>>'{latestResult,resultRef}'=$2",[input.caseRef,input.resultRef])).rows[0]?.value)
      if(!stored?.expedientRef||stored.status==='pending')return null
      const currentResult=await readLinkedResult({...input,formRef:stored.formRef,expedientRef:stored.expedientRef},referenceSecret)
      return currentResult&&same(currentResult,stored)?currentResult:null
    }catch{return null}
  }
  return {directory,assessments,bindCase,linkAssessment,readLinkedResult,readPublishedIndividualResult}
}
