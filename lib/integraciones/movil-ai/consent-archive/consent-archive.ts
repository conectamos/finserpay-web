import { createHash } from 'node:crypto'
// Exact approved text from the deployed FINSER contract. When ported to FINSER,
// the relative import becomes ../approved-financial-acts.
import { approvedFinserReuseAct, REUSE_CONSENT_DIGEST } from '../approved-financial-acts'
import { verifyArchiveDelivery, type ArchiveSigningKey, type ArchiveDelivery } from './consent-archive-transport'
import type { ArchiveDiagnostic } from './consent-archive-diagnostics'

const hashPattern=/^[a-f0-9]{64}$/
const keyIdPattern=/^[A-Za-z0-9_-]{1,64}$/
const noncePattern=/^[a-f0-9]{32}$/
const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const referralPattern=/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/
const ref=(kind:string,value:unknown):value is string=>typeof value==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const digest=(value:unknown):value is string=>typeof value==='string'&&hashPattern.test(value)
const positive=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0
const utc=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value))
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>object(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))

function canonical(value:unknown):string{
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
  if(object(value))return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}'
  return JSON.stringify(value)
}
export const archiveDigest=(value:unknown)=>createHash('sha256').update(canonical(value),'utf8').digest('hex')
const bodyDigest=(body:string)=>createHash('sha256').update(body,'utf8').digest('hex')

export type OriginalConsentSource={body:string;keyId:string;signedAt:string;nonce:string;signature:string;payloadDigest:string;receivedAt:string}
export type NativeConsentArchiveSubmission={caseRef:string;scopeRef:string;actorRef:string;referralRef:string;consentRef:string;receiptRef:string;
  source:OriginalConsentSource;evidence:{nativeAttemptRef:string;nativeReceiptDigest:string}}
/** A future authenticated withdrawal action, distinct from the existing native grant/deny event. */
export type RevocationArchiveSubmission=NativeConsentArchiveSubmission&{kind:'revocation';priorEventRef:string}
export type ConsentArchiveSubmission=NativeConsentArchiveSubmission|RevocationArchiveSubmission
export type ArchivedConsentEvent={eventRef:string;caseRef:string;consentRef:string;consentVersion:typeof approvedFinserReuseAct.version;
  decision:'granted'|'denied'|'revoked';occurredAt:string;actDigest:string;authorizationDigest:string;priorEventRef?:string}
type Scope={allyId:number;sedeId:number;userId:number;sellerId:number;role:'seller'}
type HolderBinding={draftRef:string;assessmentId:string;holderRef:string;holderBindingDigest:string;holderIdentityVerified:true;verifiedAt:string}

/** The ports must independently authenticate original CON evidence and FINSER admission. Echoed JSON is insufficient. */
export type VerifiedArchiveSource={source:'institutional-verified'|'fixture';submissionDigest:string;verificationDigest:string;
  eventRef:string;originalSignatureVerified:true;nativeReceiptVerified:true;verifiedAt:string}
export type VerifiedArchiveCase={source:'institutional-verified'|'fixture';submissionDigest:string;verificationDigest:string;caseRef:string;scopeRef:string;actorRef:string;
  referralRef:string;scope:Scope;verifiedAt:string;binding?:HolderBinding}
export interface ArchiveAuthority{
  verifyOriginal(submission:ConsentArchiveSubmission,event:ArchivedConsentEvent,attestation:unknown):Promise<VerifiedArchiveSource|null>
  verifyCase(submission:ConsentArchiveSubmission,event:ArchivedConsentEvent):Promise<VerifiedArchiveCase|null>
}
export type ConsentArchiveRecord={schemaVersion:1;purpose:typeof approvedFinserReuseAct.purpose;archiveRef:string;event:ArchivedConsentEvent;
  act:typeof approvedFinserReuseAct;submission:ConsentArchiveSubmission;submissionDigest:string;scope:Scope;
  originAttestation:unknown;transport:OriginalConsentSource;
  sourceVerificationDigest:string;caseVerificationDigest:string;sourceVerifiedAt:string;caseVerifiedAt:string;
  holderBinding:HolderBinding|null;archivedAt:string;recordDigest:string}
export type ArchiveResult={status:'registered'|'duplicate';archiveRef:string}|{status:'blocked'|'disabled'}
export interface ConsentArchiveStore{
  /** Atomic append: an identical event is a replay, a different event for the decision or a withdrawal with no granted original fails. */
  append(record:ConsentArchiveRecord):Promise<ArchiveResult>
}

const submissionFields=['caseRef','scopeRef','actorRef','referralRef','consentRef','receiptRef','source','evidence'] as const
const eventFields=['eventRef','caseRef','consentRef','consentVersion','decision','occurredAt','actDigest','authorizationDigest'] as const

export function parseArchiveSubmission(value:unknown):ConsentArchiveSubmission|null{
  if(!object(value))return null
  const revocation=value.kind==='revocation'
  if(!exact(value,revocation?[...submissionFields,'kind','priorEventRef']:submissionFields)||
    !ref('',value.caseRef)||!ref('V',value.scopeRef)||!ref('O',value.actorRef)||typeof value.referralRef!=='string'||!referralPattern.test(value.referralRef)||
    !ref('C',value.consentRef)||!ref('E',value.receiptRef)||revocation&&!ref('E',value.priorEventRef)||
    !exact(value.source,['body','keyId','signedAt','nonce','signature','payloadDigest','receivedAt'])||
    !exact(value.evidence,['nativeAttemptRef','nativeReceiptDigest'])||!ref('E',value.evidence.nativeAttemptRef)||!digest(value.evidence.nativeReceiptDigest)||
    value.receiptRef!=='MFIN-E-'+value.evidence.nativeReceiptDigest.slice(0,32))return null
  const source=value.source
  if(typeof source.body!=='string'||Buffer.byteLength(source.body,'utf8')<2||Buffer.byteLength(source.body,'utf8')>16_384||
    typeof source.keyId!=='string'||!keyIdPattern.test(source.keyId)||!utc(source.signedAt)||!utc(source.receivedAt)||
    typeof source.nonce!=='string'||!noncePattern.test(source.nonce)||!digest(source.signature)||!digest(source.payloadDigest)||bodyDigest(source.body)!==source.payloadDigest||
    Math.abs(Date.parse(source.receivedAt)-Date.parse(source.signedAt))>5*60_000)return null
  const submission=value as unknown as ConsentArchiveSubmission
  return originalEvent(submission)?submission:null
}

function parseArchivePayload(value:unknown):{submission:ConsentArchiveSubmission;attestation:Record<string,unknown>}|null{
  if(!exact(value,['submission','attestation'])||!object(value.attestation))return null
  const submission=parseArchiveSubmission(value.submission)
  return submission?{submission,attestation:value.attestation}:null
}

function originalEvent(submission:ConsentArchiveSubmission):ArchivedConsentEvent|null{
  try{
    const body=submission.source.body,value:unknown=JSON.parse(body),revocation='kind' in submission
    if(JSON.stringify(value)!==body||!exact(value,revocation?[...eventFields,'priorEventRef']:eventFields)||
      !ref('E',value.eventRef)||value.caseRef!==submission.caseRef||value.consentRef!==submission.consentRef||
      value.consentVersion!==approvedFinserReuseAct.version||value.actDigest!==REUSE_CONSENT_DIGEST||!digest(value.authorizationDigest)||value.authorizationDigest===value.actDigest||
      !utc(value.occurredAt)||Date.parse(value.occurredAt)>Date.parse(submission.source.receivedAt)||
      (revocation?(value.decision!=='revoked'||value.priorEventRef!==submission.priorEventRef||value.eventRef===value.priorEventRef):!['granted','denied'].includes(String(value.decision))))return null
    return value as ArchivedConsentEvent
  }catch{return null}
}

const verifiedAt=(value:unknown,now:Date)=>utc(value)&&Date.parse(value)<=now.getTime()+2_000&&now.getTime()-Date.parse(value)<=5*60_000
function validScope(value:unknown):value is Scope{
  return exact(value,['allyId','sedeId','userId','sellerId','role'])&&value.role==='seller'&&[value.allyId,value.sedeId,value.userId,value.sellerId].every(positive)
}
function validHolderBinding(value:unknown,now:Date):value is HolderBinding{
  return exact(value,['draftRef','assessmentId','holderRef','holderBindingDigest','holderIdentityVerified','verifiedAt'])&&
    ref('B',value.draftRef)&&typeof value.assessmentId==='string'&&uuidPattern.test(value.assessmentId)&&ref('H',value.holderRef)&&digest(value.holderBindingDigest)&&
    value.holderIdentityVerified===true&&verifiedAt(value.verifiedAt,now)
}
export function validArchiveRecordDigest(record:ConsentArchiveRecord){
  const {recordDigest,...body}=record
  try{return digest(recordDigest)&&archiveDigest(body)===recordDigest&&archiveDigest(record.submission)===record.submissionDigest&&
    bodyDigest(record.transport.body)===record.transport.payloadDigest&&archiveDigest(JSON.parse(record.transport.body))===archiveDigest({submission:record.submission,attestation:record.originAttestation})&&
    archiveDigest(originalEvent(record.submission))===archiveDigest(record.event)&&archiveDigest(record.act)===archiveDigest(approvedFinserReuseAct)}catch{return false}
}

/** Authenticates one record-only channel, verifies the independently trusted source and case, and appends.
 * The handler has no credit provider, delivery, identity-collection, case mutation or activation capability. */
export function createConsentArchiveHandler(config:{enabled?:boolean;mode:'institutional'|'fixture';resolveTransportKey:(keyId:string)=>ArchiveSigningKey|null;
  authority:ArchiveAuthority;store:ConsentArchiveStore;now?:()=>Date;diagnostic?:ArchiveDiagnostic}){
  const blocked=():ArchiveResult=>({status:'blocked'})
  const clock=config.now??(()=>new Date()),sourceMode=config.mode==='institutional'?'institutional-verified':'fixture',diagnostic=config.diagnostic
  return {async handle(delivery:ArchiveDelivery):Promise<ArchiveResult>{
    if(config.enabled!==true)return {status:'disabled'}
    let authenticated=false
    try{
      const checkedAt=clock(),verified=verifyArchiveDelivery(delivery,config.resolveTransportKey,parseArchivePayload,checkedAt,diagnostic)
      if(!verified)return blocked()
      authenticated=true
      const {submission,attestation}=verified.payload,event=originalEvent(submission)
      if(!event||Date.parse(submission.source.receivedAt)>checkedAt.getTime()){diagnostic?.('source-time-rejected');return blocked()}
      const submissionDigest=archiveDigest(submission)
      const source=await config.authority.verifyOriginal(submission,event,attestation)
      const sourceCheckedAt=clock()
      if(!source||source.source!==sourceMode||source.submissionDigest!==submissionDigest||source.eventRef!==event.eventRef||source.originalSignatureVerified!==true||
        source.nativeReceiptVerified!==true||!digest(source.verificationDigest)||!verifiedAt(source.verifiedAt,sourceCheckedAt)){diagnostic?.('origin-rejected');return blocked()}
      diagnostic?.('origin-verified')
      const authority=await config.authority.verifyCase(submission,event)
      const now=clock()
      if(!authority||authority.source!==sourceMode||authority.submissionDigest!==submissionDigest||!digest(authority.verificationDigest)||
        !verifiedAt(source.verifiedAt,now)||!verifiedAt(authority.verifiedAt,now)||authority.caseRef!==submission.caseRef||authority.scopeRef!==submission.scopeRef||authority.actorRef!==submission.actorRef||
        authority.referralRef!==submission.referralRef||!validScope(authority.scope)||authority.binding!==undefined&&!validHolderBinding(authority.binding,now)){diagnostic?.('case-rejected');return blocked()}
      diagnostic?.('case-verified')
      const archiveRef='MFIN-E-'+archiveDigest(['finser-consent-archive-v1',submission.caseRef,event.eventRef]).slice(0,32)
      const body:Omit<ConsentArchiveRecord,'recordDigest'>={schemaVersion:1,purpose:approvedFinserReuseAct.purpose,archiveRef,event,act:approvedFinserReuseAct,
        submission,submissionDigest,scope:authority.scope,originAttestation:attestation,
        transport:{body:Buffer.from(delivery.body).toString('utf8'),keyId:delivery.headers.get('x-mfin-key-id')!,signedAt:delivery.headers.get('x-mfin-timestamp')!,
          nonce:delivery.headers.get('x-mfin-nonce')!,signature:delivery.headers.get('x-mfin-signature')!,payloadDigest:verified.transportDigest,receivedAt:checkedAt.toISOString()},
        sourceVerificationDigest:source.verificationDigest,caseVerificationDigest:authority.verificationDigest,
        sourceVerifiedAt:source.verifiedAt,caseVerifiedAt:authority.verifiedAt,holderBinding:authority.binding??null,archivedAt:now.toISOString()}
      const result=await config.store.append({...body,recordDigest:archiveDigest(body)})
      diagnostic?.(result.status==='registered'?'store-registered':result.status==='duplicate'?'store-duplicate':'store-blocked')
      return result
    }catch(error){if(authenticated)diagnostic?.('handler-error',error);return blocked()}
  }}
}
