import {createHash,verify,type KeyObject} from 'node:crypto'

/** Approved external holder act. The legacy operator attestation is a distinct record. */
export const riskAct=Object.freeze({
  version:'risk-finser-v1',purpose:'evaluate-financial-risk',
  text:'¿Autorizas a FINSER PAY S.A.S. a consultar tu información crediticia y financiera en DataCrédito Experian para evaluar la financiación de tu celular? Tu decisión es voluntaria.',
  yes:'SÍ AUTORIZO',no:'NO AUTORIZO',privacyPolicy:'https://finserpay.com/politica-privacidad',
} as const)
export const riskActDigest=createHash('sha256').update(JSON.stringify([riskAct.purpose,riskAct.version,riskAct.text,riskAct.yes,riskAct.no]),'utf8').digest('hex')
export const internalAttestationVersion='v1'
export const internalAttestationHash=createHash('sha256').update('Confirmo que el titular, antes de esta consulta, autorizó de manera previa, expresa e informada a FINSER PAY S.A.S. para consultar su información crediticia y financiera en DataCrédito Experian con el fin de evaluar esta solicitud de financiación.','utf8').digest('hex')

type Source='institutional-verified'|'fixture'
type Decision='granted'|'denied'|'revoked'
export type BusinessScope={allyId:number;sedeId:number;userId:number;sellerId:number;role:'seller'}
/** Produced by a trusted FINSER resolver after rechecking authenticated scope, official draft and holder. */
export type InquiryScope={caseRef:string;draftRef:string;draftId:number;holderRef:string;holderBindingDigest:string;scope:BusinessScope;platform:'IPHONE'|'ANDROID'}
export type HolderEvidence={kind:'protected-holder-session'|'institutional-holder-proof';receiptRef:string;originalEvidenceDigest:string}
export type HolderDecision=InquiryScope&{
  schemaVersion:1;source:Source;consentRef:string;eventRef:string;revision:1|2;decision:Decision;
  act:typeof riskAct;actDigest:string;authorizationDigest:string;evidence:HolderEvidence;
  occurredAt:string;verifiedAt:string;expiresAt:string;holderVerified:true;authorizationVerified:true;
}
export type SignedHolderDecision={keyId:string;payload:HolderDecision;signature:string}
export type StoredHolderDecision={envelope:SignedHolderDecision;digest:string;receivedAt:string}
export type InquiryAttempt={consentRef:string;assessmentId:string;correlationId:string;consentDigest:string;officialBindingDigest:string;markedAt:string}
/** Resolve this record from the protected official assessment and draft, never from the HTTP body. */
type OfficialAssessment=InquiryScope&{assessmentId:string;correlationId:string;createdAt:string;consentAt:string;consentVersion:string;consentHash:string;providerEnvironment:string}
export type OfficialPendingAssessment=OfficialAssessment&{status:'PENDING'}
export type OfficialCompletedAssessment=OfficialAssessment&{status:'APROBADO'|'RECHAZADO'|'NO_EVALUADO';completedAt:string;expiresAt:string}
export type InquiryDecisionStore={
  append(record:StoredHolderDecision):Promise<'registered'|'duplicate'|'blocked'>;
  latest(allyId:number,consentRef:string):Promise<StoredHolderDecision|null>;
  claim(allyId:number,attempt:InquiryAttempt):Promise<'claimed'|'blocked'|'duplicate'>;
  original(allyId:number,consentRef:string):Promise<StoredHolderDecision|null>;
  attempt(allyId:number,consentRef:string):Promise<InquiryAttempt|null>;
}

const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&[null,Object.prototype].includes(Object.getPrototypeOf(value))
const exact=(value:unknown,keys:readonly string[]):boolean=>plain(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k))
const hash=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const ref=(value:unknown,kind=''):value is string=>typeof value==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
const positive=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0
const at=(value:unknown):number=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value?Date.parse(value):NaN
const keyName=(value:unknown):value is string=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(value)
function canonical(value:unknown):string{
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
  if(plain(value))return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}'
  return JSON.stringify(value)
}
export const digest=(value:unknown)=>createHash('sha256').update(canonical(value),'utf8').digest('hex')
export const signingBytes=(value:HolderDecision)=>Buffer.from('FINSER-MFIN-PREINQUIRY-HOLDER-DECISION-v1\0'+digest(value),'utf8')
export function inquiryScopeDigest(value:InquiryScope){
  return digest({caseRef:value.caseRef,draftRef:value.draftRef,draftId:value.draftId,holderRef:value.holderRef,holderBindingDigest:value.holderBindingDigest,scope:value.scope,platform:value.platform})
}
function validScope(value:InquiryScope):boolean{
  return ref(value.caseRef)&&ref(value.draftRef,'B')&&positive(value.draftId)&&ref(value.holderRef,'H')&&hash(value.holderBindingDigest)&&
    exact(value.scope,['allyId','sedeId','userId','sellerId','role'])&&value.scope.role==='seller'&&[value.scope.allyId,value.scope.sedeId,value.scope.userId,value.scope.sellerId].every(positive)&&['IPHONE','ANDROID'].includes(value.platform)
}
function matchesOfficial(official:OfficialAssessment,expected:InquiryScope,source:Source):boolean{
  return validScope(official)&&inquiryScopeDigest(official)===inquiryScopeDigest(expected)&&uuid(official.assessmentId)&&uuid(official.correlationId)&&
    official.consentVersion===internalAttestationVersion&&official.consentHash===internalAttestationHash&&
    (source==='institutional-verified'?['prod','production'].includes(official.providerEnvironment):official.providerEnvironment==='fixture')
}
function officialBindingDigest(official:OfficialAssessment):string{
  const {assessmentId,correlationId,createdAt,consentAt,consentVersion,consentHash,providerEnvironment}=official
  return digest({scopeDigest:inquiryScopeDigest(official),assessmentId,correlationId,createdAt,consentAt,consentVersion,consentHash,providerEnvironment})
}

/** Accept only a receipt signed by a configured independent holder-evidence issuer. */
export function validateHolderDecision(value:unknown,expected:InquiryScope,source:Source,publicKeys:ReadonlyMap<string,KeyObject>,now:Date,allowExpired=false):SignedHolderDecision|null{
  try{
    if(!exact(value,['keyId','payload','signature'])||!['institutional-verified','fixture'].includes(source)||!validScope(expected)||!(now instanceof Date)||!Number.isFinite(now.getTime()))return null
    const envelope=value as SignedHolderDecision,p=envelope.payload
    if(!keyName(envelope.keyId)||typeof envelope.signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(envelope.signature)||
      !exact(p,['caseRef','draftRef','draftId','holderRef','holderBindingDigest','scope','platform','schemaVersion','source','consentRef','eventRef','revision','decision','act','actDigest','authorizationDigest','evidence','occurredAt','verifiedAt','expiresAt','holderVerified','authorizationVerified'])||
      !validScope(p)||inquiryScopeDigest(p)!==inquiryScopeDigest(expected)||p.schemaVersion!==1||p.source!==source||!ref(p.consentRef,'C')||!ref(p.eventRef,'E')||
      !((p.revision===1&&['granted','denied'].includes(p.decision))||(p.revision===2&&p.decision==='revoked'))||
      !exact(p.act,Object.keys(riskAct))||digest(p.act)!==digest(riskAct)||p.actDigest!==riskActDigest||!hash(p.authorizationDigest)||
      !exact(p.evidence,['kind','receiptRef','originalEvidenceDigest'])||!['protected-holder-session','institutional-holder-proof'].includes(p.evidence.kind)||!ref(p.evidence.receiptRef,'E')||!hash(p.evidence.originalEvidenceDigest)||
      [p.authorizationDigest,p.evidence.originalEvidenceDigest].some(value=>value===internalAttestationHash||value===riskActDigest)||
      p.authorizationDigest===p.evidence.originalEvidenceDigest||p.holderVerified!==true||p.authorizationVerified!==true)return null
    const times=[at(p.occurredAt),at(p.verifiedAt),at(p.expiresAt)],instant=now.getTime(),[occurred,verified,expiry]=times
    if(!times.every(Number.isFinite)||occurred>verified||verified>instant||expiry<=verified||(!allowExpired&&expiry<=instant))return null
    const key=publicKeys.get(envelope.keyId),sig=Buffer.from(envelope.signature,'base64url')
    if(!key||key.asymmetricKeyType!=='ed25519'||sig.length!==64||sig.toString('base64url')!==envelope.signature||!verify(null,signingBytes(p),key,sig))return null
    return structuredClone(envelope)
  }catch{return null}
}

export function createPreInquiryConsentGate(options:{enabled?:boolean;source:Source;publicKeys:ReadonlyMap<string,KeyObject>;store:InquiryDecisionStore;
  /** Must independently confirm original evidence exists in the protected vault and corresponds to the verified holder, act, decision and digest. */
  verifyCustody:(decision:HolderDecision)=>Promise<boolean>;clock?:()=>Date}){
  const clock=options.clock??(()=>new Date())
  async function verified(record:StoredHolderDecision|null,expected:InquiryScope,allowExpired=false):Promise<SignedHolderDecision|null>{
    if(!record||digest(record.envelope)!==record.digest)return null
    const envelope=validateHolderDecision(record.envelope,expected,options.source,options.publicKeys,clock(),allowExpired)
    const received=at(record.receivedAt)
    if(!envelope||!Number.isFinite(received)||received<at(envelope.payload.verifiedAt)||received>clock().getTime()||received>=at(envelope.payload.expiresAt))return null
    return await options.verifyCustody(envelope.payload)?envelope:null
  }
  async function authorized(expected:InquiryScope,consentRef:string){
    if(options.enabled!==true||!validScope(expected)||!ref(consentRef,'C'))return null
    const record=await options.store.latest(expected.scope.allyId,consentRef),envelope=await verified(record,expected)
    return record&&envelope?.payload.decision==='granted'?record:null
  }
  return {
    async register(expected:InquiryScope,value:unknown){
      if(options.enabled!==true)return 'blocked' as const
      try{
        const envelope=validateHolderDecision(value,expected,options.source,options.publicKeys,clock())
        if(!envelope||!await options.verifyCustody(envelope.payload))return 'blocked' as const
        return await options.store.append({envelope,digest:digest(envelope),receivedAt:clock().toISOString()})
      }catch{return 'blocked' as const}
    },
    async check(expected:InquiryScope,consentRef:string){try{return !!await authorized(expected,consentRef)}catch{return false}},
    /** Invoke after official PENDING assessment creation and immediately before provider dispatch. Duplicate never starts another call. */
    async claimDispatch(expected:InquiryScope,consentRef:string,official:OfficialPendingAssessment){
      try{
        const record=await authorized(expected,consentRef),instant=clock(),created=at(official.createdAt),declared=at(official.consentAt)
        if(!record||!matchesOfficial(official,expected,options.source)||official.status!=='PENDING'||
          ![created,declared].every(Number.isFinite)||at(record.receivedAt)>declared||declared>created||created>instant.getTime())return 'blocked' as const
        return await options.store.claim(expected.scope.allyId,{consentRef,assessmentId:official.assessmentId,correlationId:official.correlationId,consentDigest:record.digest,officialBindingDigest:officialBindingDigest(official),markedAt:instant.toISOString()})
      }catch{return 'blocked' as const}
    },
    /** Historical candidate only, never a new signature or proof fabricated after the credit query. */
    async historicalCandidate(expected:InquiryScope,consentRef:string,official:OfficialCompletedAssessment){
      if(options.enabled!==true)return null
      try{
        const record=await options.store.original(expected.scope.allyId,consentRef),attempt=await options.store.attempt(expected.scope.allyId,consentRef)
        const envelope=await verified(record,expected,true),now=clock(),completed=at(official.completedAt),expires=at(official.expiresAt)
        if(!record||!envelope||!attempt||envelope.payload.decision!=='granted'||attempt.consentDigest!==record.digest||attempt.assessmentId!==official.assessmentId||attempt.correlationId!==official.correlationId||attempt.officialBindingDigest!==officialBindingDigest(official)||
          !matchesOfficial(official,expected,options.source)||!['APROBADO','RECHAZADO','NO_EVALUADO'].includes(official.status)||![at(official.consentAt),at(official.createdAt),at(attempt.markedAt),completed,expires].every(Number.isFinite)||
          at(record.receivedAt)>at(official.consentAt)||at(official.consentAt)>at(official.createdAt)||at(official.createdAt)>at(attempt.markedAt)||at(attempt.markedAt)>=at(envelope.payload.expiresAt)||at(attempt.markedAt)>completed||completed>now.getTime()||expires<=now.getTime())return null
        const p=envelope.payload
        return {source:p.source,caseRef:p.caseRef,draftRef:p.draftRef,assessmentId:attempt.assessmentId,draftId:p.draftId,scope:p.scope,holderRef:p.holderRef,holderBindingDigest:p.holderBindingDigest,purpose:riskAct.purpose,
          actDigest:p.actDigest,authorizationDigest:p.authorizationDigest,originalEvidenceDigest:p.evidence.originalEvidenceDigest,decision:'granted' as const,occurredAt:p.occurredAt,verifiedAt:p.verifiedAt,validUntil:official.expiresAt,holderVerified:true as const,authorizationVerified:true as const}
      }catch{return null}
    },
  }
}

/** Compose with FINSER's existing provider callback. It runs before every query POST,
 * including the current client library's automatic retry after HTTP 401. The second
 * invocation cannot authorize another POST under the same consent. */
export function createPreInquiryDispatchHook(input:{gate:ReturnType<typeof createPreInquiryConsentGate>;expected:InquiryScope;consentRef:string;
  resolveOfficialPending:()=>Promise<OfficialPendingAssessment|null>;recordExistingDispatch:()=>Promise<void>}){
  return async()=>{
    const official=await input.resolveOfficialPending()
    if(!official||await input.gate.claimDispatch(input.expected,input.consentRef,official)!=='claimed')throw new Error('La consulta requiere autorización auténtica archivada y disponible.')
    // If the existing audit fails, keep the claim consumed and stop before the network call.
    await input.recordExistingDispatch()
  }
}
