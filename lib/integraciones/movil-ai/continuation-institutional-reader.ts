import {digestOpaque,type BusinessScope,type RiskResult} from './capture-service'
import {type InstitutionalDirectory,type AssessmentReader} from './institutional-authority'
import {isApprovedContinuationActDigest,REUSE_CONSENT_DIGEST} from './approved-financial-acts'
import {creditFieldOrder,type CreditField,type ContinuationAuthority,type ContinuationGrant,type ContinuationRequest,type ContinuationRecord,type LockedDraft,type ContinuationPatch} from './continuation-service'
import type {SqlClient,SqlPool} from './postgres-store'
import type {PreexistingContinuationSource} from './preexisting-institutional-reader'

export const accreditedContinuationRevision='644007aa1d0cb7bfd812cfd36a9d537a21ee89c3'
export const currentApprovedDeploymentRevision='e2367aa4a73669339538b9bff38c9115738452f5'
type ProofSource='institutional-verified'|'fixture'
type OfficialValues=Record<CreditField,string>
export type OfficialCreditClientValidator=(values:OfficialValues,now:Date,options:{verifiedFullName?:string})=>{errors:Partial<Record<CreditField,string>>;complete:boolean;firstInvalidField:CreditField|null}
export type VerifiedDraftProof={source:ProofSource;request:ContinuationRequest;caseRef:string;draftRef:string;draftId:number;resultRef:string;authorityRef:string;actorRef:string;holderRef:string;scope:BusinessScope;consentRef:string;authorizationDigest:string;actDigest:string;bindingDigest:string;platform:'ANDROID'|'IPHONE';expiresAt:string;operatorVerified:true;holderVerified:true;specificConsentVerified:true;thirdPartyReferencesAuthorized:boolean;operatorKeyId?:string;operatorKeyFingerprint?:string}
/** These are real provider-side proof ports, not assertions from the incoming payload or the browser. */
export interface TrustedContinuationProofs {
  source:ProofSource
  resolveOperator(request:ContinuationRequest,principal:unknown):Promise<VerifiedDraftProof|null>
  resolveHolder(record:ContinuationRecord,holderPrincipal:unknown):Promise<VerifiedDraftProof|null>
  /** Verify the actual protected draft identity against the bound assessment, current Veriff/signing/withdrawal/approval state,
   * authoritative location/catalog/contact options, reference authorization and purpose of this exact continuation.
   * May recover the official FULL_NAME_ONLY identity. Do not query DataCrédito or send data outside FINSER. */
  validateOfficialContext(input:{proof:VerifiedDraftProof;assessmentId:string;original:LockedDraft;merged:Record<string,unknown>}):Promise<{source:ProofSource;holderIdentityVerified:true;continuationAllowed:true;verifiedFullName?:string;fieldErrors:CreditField[]}|null>
}
type Link={draft_id:number;result_ref:string;binding_digest:string;proof_source:ProofSource}
type Draft=LockedDraft&{expiresAt:string}
const ref=(v:unknown,k='')=>typeof v==='string'&&new RegExp(`^MFIN-${k?k+'-':''}[a-f0-9]{32}$`).test(v)
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const number=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>0
const date=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
const same=(a:unknown,b:unknown)=>digestOpaque(a)===digestOpaque(b)
const empty=(v:unknown)=>v===null||v===undefined||v===''
const fail=()=>new Error('La autoridad de continuación no está disponible.')
const fields=(value:unknown):value is CreditField[]=>Array.isArray(value)&&new Set(value).size===value.length&&value.every(v=>creditFieldOrder.includes(v))
function validProof(p:VerifiedDraftProof|null,request:ContinuationRequest,source:ProofSource,now:Date):p is VerifiedDraftProof{
  return !!p&&p.source===source&&(source==='fixture'&&p.operatorKeyId===undefined&&p.operatorKeyFingerprint===undefined||typeof p.operatorKeyId==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(p.operatorKeyId)&&hex(p.operatorKeyFingerprint))&&Object.keys(request).length===4&&ref(request.requestRef,'E')&&ref(request.continuationRef,'N')&&same(p.request,request)&&p.caseRef===request.caseRef&&p.draftRef===request.draftRef&&number(p.draftId)&&ref(p.caseRef)&&ref(p.draftRef,'B')&&ref(p.resultRef,'R')&&ref(p.authorityRef,'A')&&ref(p.actorRef,'O')&&ref(p.holderRef,'H')&&ref(p.consentRef,'C')&&hex(p.authorizationDigest)&&hex(p.bindingDigest)&&isApprovedContinuationActDigest(p.actDigest)&&p.scope?.role==='seller'&&[p.scope.allyId,p.scope.sedeId,p.scope.userId,p.scope.sellerId].every(number)&&['ANDROID','IPHONE'].includes(p.platform)&&p.operatorVerified===true&&p.holderVerified===true&&p.specificConsentVerified===true&&typeof p.thirdPartyReferencesAuthorized==='boolean'&&date(p.expiresAt)&&Date.parse(p.expiresAt)>now.getTime()
}
async function scoped<T>(pool:SqlPool,allyId:number,work:(client:SqlClient)=>Promise<T>):Promise<T>{
  const client=await pool.connect();try{await client.query('BEGIN');const row=(await client.query<{enabled:boolean}>("SELECT row_security_active('finser_movil_capture.institutional_draft_link') AS enabled")).rows[0];if(!number(allyId)||row?.enabled!==true)throw fail();await client.query("SELECT set_config('finser_movil_capture.ally_id',$1,true)",[String(allyId)]);const result=await work(client);await client.query('COMMIT');return result}
  catch{await client.query('ROLLBACK').catch(()=>{});throw fail()}finally{client.release()}
}
async function existing(client:SqlClient,p:VerifiedDraftProof):Promise<Link|null>{return (await client.query<Link>('SELECT draft_id,result_ref,binding_digest,proof_source FROM finser_movil_capture.institutional_draft_link WHERE case_ref=$1 AND draft_ref=$2',[p.caseRef,p.draftRef])).rows[0]??null}
const linkMatches=(l:Link,p:VerifiedDraftProof)=>l.draft_id===p.draftId&&l.result_ref===p.resultRef&&l.binding_digest===p.bindingDigest&&l.proof_source===p.source
const validDraft=(d:Draft|null|undefined,now:Date):d is Draft=>!!d&&date(d.updatedAt)&&date(d.expiresAt)&&Date.parse(d.expiresAt)>now.getTime()&&Date.parse(d.updatedAt)<=now.getTime()&&!!d.payload&&typeof d.payload==='object'&&!Array.isArray(d.payload)

/** Installation adapter. No fixture or unaccredited validation can enable institutional grants. */
export function createInstitutionalContinuationAuthority(config:{enabled?:boolean;mode:'institutional'|'fixture';pool:SqlPool;writerPool?:SqlPool;directory:InstitutionalDirectory;assessments:AssessmentReader;readPublished:(input:{caseRef:string;resultRef:string})=>Promise<RiskResult|null>;preexisting?:PreexistingContinuationSource;proofs:TrustedContinuationProofs;validator:{revision:string;validateCreditClientForm:OfficialCreditClientValidator};installedSourceRevision?:string;deploymentRevision?:string;approvedReuseDeploymentRevision?:string;approvals?:{verifiedDeploymentArtifact:boolean;draftStorageCompatibility:boolean;institutionalOperatorIdentity:boolean;protectedHolderVerification:boolean;privacyAndReferenceHandling:boolean;officialDraftWrite:boolean};clock?:()=>Date}){
  const source=config.mode==='institutional'?'institutional-verified':'fixture',clock=config.clock??(()=>new Date())
  const a=config.approvals,installed=config.mode==='fixture'||config.installedSourceRevision===accreditedContinuationRevision&&(config.approvedReuseDeploymentRevision!==undefined?(/^[a-f0-9]{40}$/.test(config.approvedReuseDeploymentRevision)&&config.deploymentRevision===config.approvedReuseDeploymentRevision):config.deploymentRevision===currentApprovedDeploymentRevision)&&a?.verifiedDeploymentArtifact===true&&a.draftStorageCompatibility===true&&a.institutionalOperatorIdentity===true&&a.protectedHolderVerification===true&&a.privacyAndReferenceHandling===true&&a.officialDraftWrite===true
  const enabled=config.enabled===true&&installed&&config.proofs.source===source&&config.validator.revision===accreditedContinuationRevision&&typeof config.validator.validateCreditClientForm==='function'
  const holderBindings=new WeakMap<ContinuationRecord,{proof:VerifiedDraftProof;grant:ContinuationGrant;draft:Draft}>()
  async function capturedCurrent(p:VerifiedDraftProof){
    if(p.actDigest===REUSE_CONSENT_DIGEST)return null
    const b=await config.directory.lookupCase(p.caseRef);if(!b||b.source!==source||b.consent.decision!=='granted'||b.consent.consentRef!==p.consentRef||b.consent.actDigest!==p.actDigest||b.consent.authorizationDigest!==p.authorizationDigest||!same(b.scope,p.scope)||b.commercial.platform!==p.platform||b.operator.profileType!=='VENDEDOR'||b.operator.mustChangePin!==false||b.operator.sessionVerified!==true||!b.operator.userActive||!b.operator.allyActive||!b.operator.sedeActive||!b.operator.sellerActive||!b.operator.assignmentActive)return null
    const result=await config.readPublished({caseRef:p.caseRef,resultRef:p.resultRef});if(!result||result.caseRef!==p.caseRef||result.resultRef!==p.resultRef||result.status!=='eligible'||result.consentRef!==p.consentRef||result.conditions?.platform!==p.platform||!result.expedientRef||!result.expiresAt||Date.parse(result.expiresAt)<=clock().getTime())return null
    const assessment=await config.assessments.readCompleted({caseRef:p.caseRef,formRef:result.formRef,expedientRef:result.expedientRef,resultRef:p.resultRef,scope:p.scope})
    if(!assessment||assessment.source!==source||assessment.status!=='APROBADO'||assessment.caseRef!==p.caseRef||assessment.resultRef!==p.resultRef||assessment.holderVerified!==true||assessment.identityBindingVerified!==true||assessment.authorizationVerified!==true||assessment.assessmentEvidenceVerified!==true||!same(assessment.scope,p.scope))return null
    return {binding:b,result,assessment,draft:null}
  }
  async function current(p:VerifiedDraftProof){return await capturedCurrent(p)??await config.preexisting?.readCurrent(p)??null}
  async function officialFields(p:VerifiedDraftProof,assessmentId:string,original:LockedDraft,merged:Record<string,unknown>):Promise<CreditField[]|null>{
    const context=await config.proofs.validateOfficialContext({proof:p,assessmentId,original,merged})
    if(!context||context.source!==source||context.holderIdentityVerified!==true||context.continuationAllowed!==true||!fields(context.fieldErrors)||context.verifiedFullName!==undefined&&typeof context.verifiedFullName!=='string')return null
    const values=Object.fromEntries(creditFieldOrder.map(field=>[field,typeof merged[field]==='string'?merged[field]:''])) as OfficialValues
    const result=config.validator.validateCreditClientForm(values,clock(),{verifiedFullName:context.verifiedFullName})
    if(!result||typeof result.errors!=='object'||result.errors===null||!fields(Object.keys(result.errors))||typeof result.complete!=='boolean'||result.complete!==(Object.keys(result.errors).length===0))return null
    const failures=creditFieldOrder.filter(field=>Object.hasOwn(result.errors,field)||context.fieldErrors.includes(field))
    return failures
  }
  async function getDraft(p:VerifiedDraftProof,client:SqlClient,allowUnregistered:boolean):Promise<Draft|null>{
    const link=await existing(client,p);if(link&&!linkMatches(link,p)||!link&&!allowUnregistered)return null
    const row=link?(await client.query<{value:Draft|null}>('SELECT finser_movil_capture.read_linked_continuation_draft($1,$2) AS value',[p.caseRef,p.draftRef])).rows[0]?.value:(await client.query<{value:Draft|null}>('SELECT finser_movil_capture.continuation_draft_for_link($1,$2,$3) AS value',[p.caseRef,p.resultRef,p.draftId])).rows[0]?.value
    return validDraft(row,clock())?row:null
  }
  async function derive(p:VerifiedDraftProof,draft:Draft,authority:NonNullable<Awaited<ReturnType<typeof current>>>):Promise<ContinuationGrant|null>{
    const remaining=await officialFields(p,authority.assessment.assessmentId,draft,draft.payload)
    // Previously supplied invalid data needs FINSER's protected correction workflow, not an overwrite link.
    if(!remaining||remaining.some(field=>!empty(draft.payload[field])))return null
    const expiresAt=new Date(Math.min(Date.parse(p.expiresAt),Date.parse(draft.expiresAt),Date.parse(authority.binding.validUntil),Date.parse(authority.result.expiresAt!))).toISOString();if(Date.parse(expiresAt)<=clock().getTime())return null
    const operatorKey=p.operatorKeyId?{operatorKeyId:p.operatorKeyId,operatorKeyFingerprint:p.operatorKeyFingerprint}:{}
    const grantRevision=digestOpaque({purpose:'finser-continuation-grant-v1',bindingDigest:p.bindingDigest,consent:p.authorizationDigest,resultEvidence:authority.result.evidenceDigest,draftUpdatedAt:draft.updatedAt,draftRef:p.draftRef,holderRef:p.holderRef,scope:p.scope,missingFields:remaining,thirdPartyReferencesAuthorized:p.thirdPartyReferencesAuthorized,expiresAt,...operatorKey})
    return {caseRef:p.caseRef,consentRef:p.consentRef,draftRef:p.draftRef,authorityRef:p.authorityRef,actorRef:p.actorRef,holderRef:p.holderRef,authorizationDigest:p.authorizationDigest,actDigest:p.actDigest,grantRevision,draftId:p.draftId,assessmentId:authority.assessment.assessmentId,scope:p.scope,platform:p.platform,operatorVerified:true,specificConsentVerified:true,approvedAssessmentVerified:true,thirdPartyReferencesAuthorized:p.thirdPartyReferencesAuthorized,missingFields:remaining,expiresAt,...operatorKey}
  }
  async function resolve(p:VerifiedDraftProof|null,request:ContinuationRequest){
    if(!enabled||!validProof(p,request,source,clock()))return null
    const authority=await current(p);if(!authority)return null
    const draft=authority.draft??await scoped(config.pool,p.scope.allyId,client=>getDraft(p,client,false));if(!draft)return null
    const grant=await derive(p,draft,authority);return grant?{draft,grant}:null
  }
  async function registerDraft(request:ContinuationRequest,principal:unknown):Promise<'recorded'|'already-recorded'|null>{
    if(!enabled||!config.writerPool)return null
    try{const p=await config.proofs.resolveOperator(request,principal);if(!validProof(p,request,source,clock()))return null;const authority=await capturedCurrent(p)
      if(!authority){const recorded=await config.preexisting?.registerDraft(p);if(!recorded)return null;const existing=await config.preexisting?.readCurrent(p);return existing&&await derive(p,existing.draft,existing)?recorded:null}
      return await scoped(config.writerPool,p.scope.allyId,async client=>{
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,2))',[p.caseRef]);const previous=await existing(client,p);if(previous&&!linkMatches(previous,p))return null
        const draft=await getDraft(p,client,true);if(!draft||!await derive(p,draft,authority))return null
        if(previous)return 'already-recorded'
        await client.query('INSERT INTO finser_movil_capture.institutional_draft_link(draft_ref,case_ref,ally_id,result_ref,draft_id,binding_digest,proof_source) VALUES($1,$2,$3,$4,$5,$6,$7)',[p.draftRef,p.caseRef,p.scope.allyId,p.resultRef,p.draftId,p.bindingDigest,p.source]);return 'recorded'
      })}catch{return null}
  }
  const authority:ContinuationAuthority={
    authorizeOperator:async(request,principal)=>{if(!enabled)return null;try{return (await resolve(await config.proofs.resolveOperator(request,principal),request))?.grant??null}catch{return null}},
    authorizeHolder:async(record,principal)=>{if(!enabled)return null;try{const p=await config.proofs.resolveHolder(record,principal),resolved=await resolve(p,record.request);if(!p||!resolved||!same(resolved.grant,record.grant))return null;holderBindings.set(record,{proof:p,...resolved});return resolved.grant}catch{return null}},
    validateLockedPatch:async(record,draft,patch:ContinuationPatch)=>{const holder=holderBindings.get(record);if(!enabled||!holder||!same(holder.grant,record.grant)||holder.draft.updatedAt!==draft.updatedAt||!same(holder.draft.payload,draft.payload)||Object.keys(patch).length!==record.fields.length||!Object.keys(patch).every(field=>record.fields.includes(field as CreditField)&&empty(draft.payload[field])))return null
      try{const verification=await current(holder.proof);if(!verification||verification.assessment.assessmentId!==record.grant.assessmentId)return null;return await officialFields(holder.proof,record.grant.assessmentId,draft,{...draft.payload,...patch})}catch{return null}},
  }
  return {authority,registerDraft}
}
