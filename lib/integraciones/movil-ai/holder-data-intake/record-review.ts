import {createDecipheriv,createHash,createHmac,timingSafeEqual} from 'node:crypto'
import {CREDIT_CLIENT_FIELD_ORDER,validateCreditClientForm,type CreditClientFormValues} from '../../../credit-client-validation'
import {getColombiaDepartmentLabel,getColombiaCityOptions} from '../../../colombia-locations'
import {base64Key,exact,hex,keyId,parseInvite,utc,validateIntakeValues,type IntakeInvite,type IntakeSealedSubmission} from './service'

type Scope={allyId:number;userId:number;sellerId:number;sedeId:number;role:'seller'}
export type HolderReviewBinding={caseRef:string;scopeRef:string;actorRef:string;referralRef:string;consentRef:string;consentEventRef:string;authorizationDigest:string;archiveRef:string;archiveSubmissionDigest:string;requestRef:string;inviteReceiptRef:string;holderStatusDigest:string;holderReceivedAt:string;draftId:number;scope:Scope;platform:'IPHONE'|'ANDROID';assessmentCreatedAt:string;assessmentConsentAt:string;assessmentUpdatedAt:string;assessmentExpiresAt:string;providerEnvironment:string}
export type HolderReviewRecord={invite:unknown;inviteReceiptRef:string;issuedAt:string;submission:IntakeSealedSubmission}
export type HolderReviewDraft={id:number;scope:Scope;assessmentId:string;platform:string;state:string;currentStep:number;updatedAt:string;expiresAt:string;document:string;phone:string|null;identitySigningReachedAt:string|null;withdrawalRequestedAt:string|null;creditId:number|null;closedAt:string|null;payload:Record<string,unknown>}
export type HolderReviewAssessment={id:string;scope:Scope;providerEnvironment:string;platform:string;status:string;decision:string;createdAt:string;consentAt:string;updatedAt:string;expiresAt:string;retainedUntil:string;documentHash:string;surnameHash:string;consumedAt:string|null;claimedAt:string|null;claimTokenHash:string|null;creditId:number|null;reusedFromAssessmentId:string|null}
export type HolderReviewReceipt={version:1;source:'finser-holder-data-review-v1';caseRef:string;requestRef:string;inviteReceiptRef:string;consentRef:string;consentEventRef:string;authorizationDigest:string;archiveRef:string;archiveSubmissionDigest:string;holderStatusDigest:string;holderReceivedAt:string;assessmentDigest:string;draftDigest:string;submissionReceiptDigest:string;fieldCount:number;matchedFieldCount:number;validFieldCount:number;conflictingFieldCount:number;importedMissingCount:number;remainingFieldCount:number;draftStep:1;newCreditCheck:false;identityVerified:false;historicalConsentVerified:false;observedAt:string;status:'verified'|'imported'}
export type HolderReviewEnvelope={payload:HolderReviewReceipt;keyId:string;signature:string}
type Patch=Partial<Record<keyof CreditClientFormValues,string>>
/** Exact public signature of FINSER's buildDataCreditoIdentityHashes. The composition supplies that official implementation. */
export type OfficialIdentityHasher=(input:{documentNumber:string;firstSurname:string})=>{documentHash:string;documentLast4:string;surnameHash:string}
export type HolderConflict={field:keyof CreditClientFormValues;category:'normalization-equivalent'|'substantive'}
export type HolderDateResolutionReceipt=Omit<HolderReviewReceipt,'source'|'status'>&{source:'finser-holder-data-date-resolution-v1';status:'imported';priorReviewDigest:string;diagnosticDigest:string;ownerDecisionDigest:string;selectedSource:'form'|'draft';resolvedConflictField:'clienteFechaExpedicion';resolvedConflictCategory:'substantive';correctedFieldCount:0|1}
export type HolderDateResolutionEnvelope={payload:HolderDateResolutionReceipt;keyId:string;signature:string}
type DateResolutionPlan={patch:Patch;finalize:(applied:{fields:readonly string[];updatedAt:string})=>HolderDateResolutionEnvelope|null}
export type HolderReviewPlan={/** Protected FINSER-internal values. Never serialize outside the write transaction or log. */ patch:Patch;conflicts:readonly HolderConflict[];finalize:(applied:{fields:readonly string[];updatedAt:string})=>HolderReviewEnvelope|null;resolveDateExpedition:(proof:{priorReviewDigest:string;diagnosticDigest:string;ownerDecisionDigest:string;selectedSource:'form'|'draft'})=>DateResolutionPlan|null}
const domain='finser-holder-data-review-v1'
const resolutionDomain='finser-holder-data-date-resolution-v1'
const patchFields=CREDIT_CLIENT_FIELD_ORDER.filter(field=>!['clientePrimerNombre','clientePrimerApellido','clienteTipoDocumento','clienteDocumento'].includes(field))
const ref=(v:unknown):v is string=>typeof v==='string'&&/^MFIN-E-[a-f0-9]{32}$/.test(v)
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)
const sha=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex')
const sameHex=(left:string,right:string)=>hex(left)&&hex(right)&&timingSafeEqual(Buffer.from(left,'hex'),Buffer.from(right,'hex'))
function canonical(value:unknown):string{
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
  if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical((value as Record<string,unknown>)[k])).join(',')+'}'
  return JSON.stringify(value)
}
const hmac=(key:Uint8Array,label:string,value:unknown)=>createHmac('sha256',key).update(`${domain}:${label}\n${canonical(value)}`,'utf8').digest('hex')
const scopeValid=(s:Scope)=>s?.role==='seller'&&[s.allyId,s.userId,s.sellerId,s.sedeId].every(v=>Number.isSafeInteger(v)&&v>0)
const sameScope=(a:Scope,b:Scope)=>scopeValid(a)&&scopeValid(b)&&a.allyId===b.allyId&&a.userId===b.userId&&a.sellerId===b.sellerId&&a.sedeId===b.sedeId
const blank=(value:unknown)=>value===null||value===undefined||value===''
const normalized=(value:string)=>value.normalize('NFKC').replace(/\s+/g,' ').trim().toLocaleUpperCase('es-CO')
function b64(v:unknown,bytes?:number):Buffer|null{
  if(typeof v!=='string'||v.length>16384||!/^[A-Za-z0-9_-]+$/.test(v))return null
  const decoded=Buffer.from(v,'base64url');return decoded.length>0&&(bytes===undefined||decoded.length===bytes)&&decoded.toString('base64url')===v?decoded:null
}
function officialIdentityEqual(field:keyof CreditClientFormValues,existing:unknown,incoming:string){
  if(typeof existing!=='string')return false
  if(field==='clienteCorreo')return existing.trim().toLowerCase()===incoming.trim().toLowerCase()
  if(field==='clienteDocumento')return existing.replace(/\D/g,'')===incoming
  if(['clienteTelefono','referenciaFamiliar1Telefono','referenciaFamiliar2Telefono'].includes(field))return existing.replace(/\D/g,'')===incoming
  return normalized(existing)===normalized(incoming)
}
// Only documented official aliases/location normalization can explain a
// conflict as a representation difference. A partial vs whole legal name is
// deliberately not equated, and no field gets changed based on this result.
function classifyConflict(field:keyof CreditClientFormValues,existing:unknown,incoming:string,department:string):HolderConflict{
  let equivalent=false
  const folded=(v:string)=>v.normalize('NFD').replace(/\p{M}/gu,'').replace(/\s+/g,' ').trim().toLocaleUpperCase('es-CO')
  if(typeof existing==='string'){
    if(field==='clienteTipoDocumento'&&incoming==='CEDULA_DE_CIUDADANIA')equivalent=['1','CC','C.C.','CEDULA_DE_CIUDADANIA','CEDULA DE CIUDADANIA'].includes(folded(existing))
    if(field==='clienteDepartamento')equivalent=folded(existing)===folded(getColombiaDepartmentLabel(incoming))
    if(field==='clienteCiudad')equivalent=folded(existing)===folded(incoming)&&getColombiaCityOptions(department).some(city=>folded(city)===folded(incoming))
  }
  return {field,category:equivalent?'normalization-equivalent':'substantive'}
}
function remaining(payload:Record<string,unknown>,now:Date){
  const values=Object.fromEntries(CREDIT_CLIENT_FIELD_ORDER.map(field=>[field,typeof payload[field]==='string'?payload[field]:''])) as CreditClientFormValues
  return Object.keys(validateCreditClientForm(values,now).errors).length
}
function sameIntake(invite:IntakeInvite,binding:HolderReviewBinding){
  return invite.caseRef===binding.caseRef&&invite.scopeRef===binding.scopeRef&&invite.actorRef===binding.actorRef&&invite.referralRef===binding.referralRef&&invite.consentRef===binding.consentRef&&invite.consentEventRef===binding.consentEventRef&&sameHex(invite.authorizationDigest,binding.authorizationDigest)&&invite.archiveRef===binding.archiveRef&&sameHex(invite.archiveSubmissionDigest,binding.archiveSubmissionDigest)&&invite.requestRef===binding.requestRef
}
/** Data is verified as the authenticated submission and matched with existing official records; no biometric or past consent is inferred. */
type ReviewDiagnostic='configuration'|'assessment-context'|'intake-binding'|'intake-receipt'|'aad'|'field-schema'|'identity-hash'|'draft-merge'
export function planHolderRecordReview(input:{binding:HolderReviewBinding;record:HolderReviewRecord;draft:HolderReviewDraft;assessment:HolderReviewAssessment;encryptionKey:Uint8Array;encryptionKeyId:string;statusKey:{id:string;secret:Uint8Array};hashIdentity:OfficialIdentityHasher;now:Date;diagnostic?:(reason:ReviewDiagnostic)=>void}):HolderReviewPlan|null{
  let stage:ReviewDiagnostic='configuration';const rejected=()=>{try{input.diagnostic?.(stage)}catch{}return null}
  try{
    const {binding:b,record,draft:d,assessment:a,now,hashIdentity,statusKey}=input
    if(!ref(b.inviteReceiptRef)||!hex(b.holderStatusDigest)||!utc(b.holderReceivedAt)||!scopeValid(b.scope)||!keyId(input.encryptionKeyId)||!keyId(statusKey.id)||!base64Key(Buffer.from(input.encryptionKey).toString('base64url'))||!base64Key(Buffer.from(statusKey.secret).toString('base64url'))||timingSafeEqual(input.encryptionKey,statusKey.secret)||!Number.isFinite(now.getTime()))return rejected()
    stage='assessment-context'
    if(d.id!==b.draftId||d.assessmentId!==a.id||!uuid(a.id)||!sameScope(b.scope,d.scope)||!sameScope(b.scope,a.scope)||d.currentStep!==1||d.state!=='ABIERTO'||d.identitySigningReachedAt!==null||d.withdrawalRequestedAt!==null||d.creditId!==null||d.closedAt!==null||a.status!=='APROBADO'||a.decision!=='APROBADO'||a.consumedAt!==null||a.claimedAt!==null||a.claimTokenHash!==null||a.creditId!==null||a.reusedFromAssessmentId!==null||d.platform!==b.platform||a.platform!==b.platform||a.providerEnvironment!==b.providerEnvironment||!['production','prod'].includes(a.providerEnvironment.toLowerCase())||
      a.createdAt!==b.assessmentCreatedAt||a.consentAt!==b.assessmentConsentAt||a.updatedAt!==b.assessmentUpdatedAt||a.expiresAt!==b.assessmentExpiresAt||![d.updatedAt,d.expiresAt,a.createdAt,a.consentAt,a.updatedAt,a.expiresAt,a.retainedUntil].every(utc)||Date.parse(a.consentAt)>Date.parse(a.createdAt)||Date.parse(a.createdAt)>Date.parse(a.updatedAt)||Date.parse(a.updatedAt)>now.getTime()||Date.parse(d.updatedAt)>now.getTime()||Math.min(Date.parse(a.expiresAt),Date.parse(d.expiresAt),Date.parse(a.retainedUntil))<=now.getTime()||!d.payload||typeof d.payload!=='object'||Array.isArray(d.payload)||!blank(d.payload.dataCreditoAssessmentId)&&d.payload.dataCreditoAssessmentId!==a.id)return rejected()
    stage='intake-binding'
    const invite=parseInvite(record.invite),sealed=record.submission
    if(!invite||!sameIntake(invite,b)||record.inviteReceiptRef!==b.inviteReceiptRef||!utc(record.issuedAt)||!exact(sealed,['receiptRef','fieldCount','receivedAt','keyId','iv','tag','ciphertext'])||!ref(sealed.receiptRef)||sealed.fieldCount!==20||sealed.keyId!==input.encryptionKeyId||sealed.receivedAt!==b.holderReceivedAt||Date.parse(record.issuedAt)>Date.parse(sealed.receivedAt)||Date.parse(sealed.receivedAt)>=Date.parse(invite.expiresAt)||Date.parse(sealed.receivedAt)>now.getTime())return rejected()
    stage='intake-receipt'
    // parseInvite returns the exact canonical field ordering used when sealing.
    const invitationCanonical=JSON.stringify(Object.values(invite)),derivedReceipt='MFIN-E-'+sha('FINSER-HOLDER-DATA-INVITE-RECEIPT-V1\0'+invitationCanonical).slice(0,32)
    if(derivedReceipt!==record.inviteReceiptRef)return rejected()
    const statusBody={version:1,requestRef:invite.requestRef,caseRef:invite.caseRef,inviteReceiptRef:record.inviteReceiptRef,status:'received',fieldCount:sealed.fieldCount,receivedAt:sealed.receivedAt}
    if(!sameHex(sha(JSON.stringify(statusBody)),b.holderStatusDigest))return rejected()
    stage='aad'
    const iv=b64(sealed.iv,12),tag=b64(sealed.tag,16),ciphertext=b64(sealed.ciphertext)
    if(!iv||!tag||!ciphertext)return rejected()
    const decipher=createDecipheriv('aes-256-gcm',input.encryptionKey,iv)
    decipher.setAAD(Buffer.from(JSON.stringify(['finser-holder-data-custody-v1',invitationCanonical,record.inviteReceiptRef,sealed.receiptRef,sealed.receivedAt,sealed.fieldCount,sealed.keyId]),'utf8'));decipher.setAuthTag(tag)
    const plaintext=Buffer.concat([decipher.update(ciphertext),decipher.final()]);let data:unknown
    try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plaintext))}finally{plaintext.fill(0)}
    stage='field-schema'
    if(!exact(data,['purpose','data','holderDeclared','referencesAuthorized','identityVerified','receivedAt'])||data.purpose!=='record-only-holder-data'||data.holderDeclared!==true||data.referencesAuthorized!==true||data.identityVerified!==false||data.receivedAt!==sealed.receivedAt)return rejected()
    const values=validateIntakeValues(data.data,data.holderDeclared,data.referencesAuthorized,new Date(sealed.receivedAt))
    if(!values||values.fieldCount!==20)return rejected()
    stage='identity-hash'
    const fields=values.data as CreditClientFormValues
    const hashes=hashIdentity({documentNumber:fields.clienteDocumento,firstSurname:fields.clientePrimerApellido})
    if(!sameHex(hashes.documentHash,a.documentHash)||!sameHex(hashes.surnameHash,a.surnameHash)||!officialIdentityEqual('clienteDocumento',d.document,fields.clienteDocumento)||!blank(d.payload.clienteDocumento)&&!officialIdentityEqual('clienteDocumento',d.payload.clienteDocumento,fields.clienteDocumento))return rejected()
    stage='draft-merge'
    let matched=0;const conflicts:HolderConflict[]=[],patch:Patch={}
    for(const field of CREDIT_CLIENT_FIELD_ORDER){
      const existing=d.payload[field],incoming=fields[field]
      if(field==='clienteTelefono'&&!blank(d.phone)&&!officialIdentityEqual(field,d.phone,incoming)){conflicts.push(classifyConflict(field,d.phone,incoming,fields.clienteDepartamento));continue}
      if(!blank(existing)){if(officialIdentityEqual(field,existing,incoming))matched++;else conflicts.push(classifyConflict(field,existing,incoming,fields.clienteDepartamento));continue}
      if(patchFields.includes(field))patch[field]=incoming
    }
    // Never write any contact data on a conflicting existing record. The review
    // receipt still distinguishes the official conflict without disclosing it.
    // Keep an internal missing-only candidate for the separately authorized
    // date-resolution workflow; ordinary review still suppresses every write.
    const datePatch=conflicts.length===1&&conflicts[0].field==='clienteFechaExpedicion'&&conflicts[0].category==='substantive'?{...patch}:null
    if(conflicts.length>0)for(const field of Object.keys(patch) as (keyof Patch)[])delete patch[field]
    const patchKeys=Object.keys(patch).sort(),merged={...d.payload,...patch}
    const remainingCount=remaining(merged,now),remainingOriginal=remaining(d.payload,now)
    if(remainingCount>remainingOriginal||matched+conflicts.length+patchKeys.length>sealed.fieldCount)return rejected()
    const evidence={version:1 as const,source:domain as 'finser-holder-data-review-v1',caseRef:b.caseRef,requestRef:b.requestRef,inviteReceiptRef:b.inviteReceiptRef,consentRef:b.consentRef,consentEventRef:b.consentEventRef,authorizationDigest:b.authorizationDigest,archiveRef:b.archiveRef,archiveSubmissionDigest:b.archiveSubmissionDigest,holderStatusDigest:b.holderStatusDigest,holderReceivedAt:b.holderReceivedAt,
      assessmentDigest:hmac(statusKey.secret,'assessment',{id:a.id,scope:a.scope,platform:a.platform,createdAt:a.createdAt,updatedAt:a.updatedAt,expiresAt:a.expiresAt}),submissionReceiptDigest:hmac(statusKey.secret,'submission',{requestRef:b.requestRef,receiptRef:sealed.receiptRef,receivedAt:sealed.receivedAt,fieldCount:sealed.fieldCount}),fieldCount:sealed.fieldCount,matchedFieldCount:matched,validFieldCount:sealed.fieldCount,conflictingFieldCount:conflicts.length,remainingFieldCount:remainingCount,draftStep:1 as const,newCreditCheck:false as const,identityVerified:false as const,historicalConsentVerified:false as const}
    return {patch,conflicts:Object.freeze(conflicts.map(value=>Object.freeze(value))),finalize(applied){
      if(!utc(applied.updatedAt)||Date.parse(applied.updatedAt)<Date.parse(d.updatedAt)||Date.parse(applied.updatedAt)>now.getTime()+5000||patchKeys.join('|')!==[...applied.fields].sort().join('|')||(!patchKeys.length&&applied.updatedAt!==d.updatedAt)||patchKeys.length&&Date.parse(applied.updatedAt)===Date.parse(d.updatedAt))return null
      const payload:HolderReviewReceipt={...evidence,draftDigest:hmac(statusKey.secret,'draft',{id:d.id,assessmentId:a.id,prior:d.updatedAt,current:applied.updatedAt,fields:patchKeys}),importedMissingCount:patchKeys.length,observedAt:new Date(Math.max(now.getTime(),Date.parse(applied.updatedAt))).toISOString(),status:patchKeys.length?'imported':'verified'}
      return {payload,keyId:statusKey.id,signature:createHmac('sha256',statusKey.secret).update(`${domain}\n${canonical(payload)}`,'utf8').digest('hex')}
    },resolveDateExpedition(proof){
      if(!datePatch||!hex(proof.priorReviewDigest)||!hex(proof.diagnosticDigest)||!hex(proof.ownerDecisionDigest)||!['form','draft'].includes(proof.selectedSource))return null
      const missingKeys=Object.keys(datePatch),correctedFieldCount=proof.selectedSource==='form'?1:0
      if(missingKeys.length===0||missingKeys.includes('clienteFechaExpedicion')||matched+1+missingKeys.length>sealed.fieldCount)return null
      // All other fields use the original missing-only set. The single date
      // may change only when the exact owner decision selected the form source.
      const resolutionPatch:Patch={...datePatch,...(correctedFieldCount?{clienteFechaExpedicion:fields.clienteFechaExpedicion}:{})}
      const resolutionKeys=Object.keys(resolutionPatch).sort(),resolvedValues={...d.payload,...resolutionPatch}
      const official=validateCreditClientForm(Object.fromEntries(CREDIT_CLIENT_FIELD_ORDER.map(field=>[field,typeof resolvedValues[field]==='string'?resolvedValues[field]:''])) as CreditClientFormValues,now)
      const remainingAfter=Object.keys(official.errors).length
      if(official.errors.clienteFechaExpedicion||official.errors.clienteFechaNacimiento||remainingAfter>remainingOriginal)return null
      return {patch:resolutionPatch,finalize(applied){
        if(!utc(applied.updatedAt)||Date.parse(applied.updatedAt)<=Date.parse(d.updatedAt)||Date.parse(applied.updatedAt)>now.getTime()+5000||resolutionKeys.join('|')!==[...applied.fields].sort().join('|'))return null
        const payload:HolderDateResolutionReceipt={...evidence,source:resolutionDomain,conflictingFieldCount:0,remainingFieldCount:remainingAfter,draftDigest:hmac(statusKey.secret,'draft',{id:d.id,assessmentId:a.id,prior:d.updatedAt,current:applied.updatedAt,fields:resolutionKeys}),importedMissingCount:missingKeys.length,observedAt:new Date(Math.max(now.getTime(),Date.parse(applied.updatedAt))).toISOString(),status:'imported',priorReviewDigest:proof.priorReviewDigest,diagnosticDigest:proof.diagnosticDigest,ownerDecisionDigest:proof.ownerDecisionDigest,selectedSource:proof.selectedSource,resolvedConflictField:'clienteFechaExpedicion',resolvedConflictCategory:'substantive',correctedFieldCount}
        return {payload,keyId:statusKey.id,signature:createHmac('sha256',statusKey.secret).update(`${resolutionDomain}\n${canonical(payload)}`,'utf8').digest('hex')}
      }}
    }}
  }catch{return rejected()}
}
