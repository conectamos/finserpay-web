import {createCipheriv,createDecipheriv,createPublicKey,randomBytes,verify,type KeyObject} from 'node:crypto'
import {digestOpaque,type RiskResult,type BusinessScope} from './capture-service'
import type {SqlPool,SqlClient} from './postgres-store'
import type {InstitutionProviderPorts,OperatorAuthentication,ApprovedProof} from './institution-installed-bindings'
import type {TrustedInstitutionalProofs,VerifiedCaseAuthority,VerifiedExistingReview,ExistingAssessmentRequest} from './institutional-reader'
import type {TrustedContinuationProofs,VerifiedDraftProof} from './continuation-institutional-reader'
import type {CreditField,ContinuationRequest,ContinuationRecord} from './continuation-service'
import {creditFieldOrder} from './continuation-service'
import type {IndividualProofRequest} from './individual-proof-http'
import type {VerifiedPreexistingReview,PreexistingProofReader} from './preexisting-institutional-reader'
import type {PreexistingQuoteRequest,TrustedPreexistingQuoteSource} from './preexisting-quote-http'
import type {PreexistingContinuationReturn} from './preexisting-institutional-reader'
import {isApprovedContinuationActDigest,RISK_CONSENT_DIGEST,REUSE_CONSENT_DIGEST} from './approved-financial-acts'
import type {HistoricalAssessmentConsentProof} from './preexisting-dual-consent'

type Source=InstitutionProviderPorts['source']
export type ProviderReceiptKind='case'|'assessment-review'|'preexisting-review'|'operator-access'|'holder-session'|'draft'|'draft-context'|'individual-plan'|'preexisting-quote-source'|'historical-assessment-consent'
export type ProviderReceiptMetadata={kind:ProviderReceiptKind;caseRef:string;subjectRef:string;allyId:number;issuedAt:string;expiresAt:string;state:'active'|'revoked';source:Source;keyId:string;payloadDigest:string}
export type ProviderReceiptRecord={metadata:ProviderReceiptMetadata;signature:string;sealed:{nonce:string;tag:string;ciphertext:string}}
export const providerSubject=(kind:ProviderReceiptKind,value:unknown)=>digestOpaque({purpose:'finser-institutional-subject-v1',kind,value})
export const providerReceiptSigningBytes=(metadata:ProviderReceiptMetadata)=>Buffer.from('FINSER-MFIN-PROVIDER-RECEIPT-v1\0'+digestOpaque(metadata))
export const installationSigningBytes=(payload:unknown)=>Buffer.from('FINSER-MFIN-INSTALLATION-v1\0'+digestOpaque(payload))
const fail=()=>new Error('La constancia institucional no está disponible.')
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const ref=(v:unknown,k='')=>typeof v==='string'&&new RegExp(`^MFIN-${k?k+'-':''}[a-f0-9]{32}$`).test(v)
const iso=(v:Date|string)=>new Date(v).toISOString()
const utc=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&iso(v)===v
const number=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
const same=(a:unknown,b:unknown)=>digestOpaque(a)===digestOpaque(b)
export function parseProviderPublicKeys(value:string|undefined):Map<string,KeyObject>|null{try{if(!value||value.length>20000)return null;const parsed:unknown=JSON.parse(value);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return null;const entries=Object.entries(parsed);if(!entries.length||entries.length>8)return null;const out=new Map<string,KeyObject>();for(const [id,pem] of entries){if(!/^[A-Za-z0-9_-]{1,64}$/.test(id)||typeof pem!=='string')return null;const key=createPublicKey(pem);if(key.asymmetricKeyType!=='ed25519')return null;out.set(id,key)}return out}catch{return null}}
function sigBytes(value:unknown):Buffer|null{if(typeof value!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(value))return null;const bytes=Buffer.from(value,'base64url');return bytes.length===64&&bytes.toString('base64url')===value?bytes:null}
function binary(value:string,length:number):Buffer{const data=Buffer.from(value,'base64url');if(data.length!==length||data.toString('base64url')!==value)throw fail();return data}
function authentic(metadata:ProviderReceiptMetadata,signature:string,keys:Map<string,KeyObject>){const key=keys.get(metadata.keyId),bytes=sigBytes(signature);return !!key&&!!bytes&&ref(metadata.caseRef)&&hash(metadata.subjectRef)&&hash(metadata.payloadDigest)&&number(metadata.allyId)&&utc(metadata.issuedAt)&&utc(metadata.expiresAt)&&Date.parse(metadata.expiresAt)>Date.parse(metadata.issuedAt)&&verify(null,providerReceiptSigningBytes(metadata),key,bytes)}
/** Protected issuer ingestion utility: cannot mint a receipt, accepts only a valid independent Ed25519 signature. */
export function sealVerifiedProviderReceipt(metadata:ProviderReceiptMetadata,payload:unknown,signature:string,keys:Map<string,KeyObject>,sealKey:Uint8Array):ProviderReceiptRecord{
  if(sealKey.byteLength!==32||!authentic(metadata,signature,keys)||digestOpaque(payload)!==metadata.payloadDigest)throw fail()
  const plain=Buffer.from(JSON.stringify(payload)),nonce=randomBytes(12);if(plain.byteLength>49000)throw fail()
  try{const cipher=createCipheriv('aes-256-gcm',sealKey,nonce);cipher.setAAD(providerReceiptSigningBytes(metadata));const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);return {metadata,signature,sealed:{nonce:nonce.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),ciphertext:ciphertext.toString('base64url')}}}finally{plain.fill(0)}
}
export function openVerifiedProviderReceipt(record:ProviderReceiptRecord,keys:Map<string,KeyObject>,sealKey:Uint8Array,source:Source,now:Date):unknown|null{
  const m=record.metadata;if(m?.state!=='active'||m.source!==source||!authentic(m,record.signature,keys)||Date.parse(m.issuedAt)>now.getTime()||Date.parse(m.expiresAt)<=now.getTime()||sealKey.byteLength!==32)return null
  let plain:Buffer|undefined
  try{const sealed=record.sealed,decipher=createDecipheriv('aes-256-gcm',sealKey,binary(sealed.nonce,12));decipher.setAAD(providerReceiptSigningBytes(m));decipher.setAuthTag(binary(sealed.tag,16));plain=Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext,'base64url')),decipher.final()]);const value:unknown=JSON.parse(plain.toString('utf8'));return same(digestOpaque(value),m.payloadDigest)?value:null}catch{return null}finally{plain?.fill(0)}
}
type ProviderRow={kind:ProviderReceiptKind;case_ref:string;subject_ref:string;ally_id:string|number;issued_at:Date|string;expires_at:Date|string;state:'active'|'revoked';proof_source:Source;key_id:string;payload_digest:string;signature:string;sealed:ProviderReceiptRecord['sealed']}
type Receipt<T>={value:T;meta:ProviderReceiptMetadata}
export function createInstitutionalProviderRegistry(config:{pool:SqlPool;source:Source;publicKeys:Map<string,KeyObject>;sealKey:Uint8Array;clock?:()=>Date;isApproved?:()=>boolean;continuationKey?:{id:string;fingerprint:string};approvedConsentActDigest?:string}){
  const approvedConsentActDigest=config.approvedConsentActDigest??RISK_CONSENT_DIGEST
  if(!isApprovedContinuationActDigest(approvedConsentActDigest))throw fail()
  const clock=config.clock??(()=>new Date()),operatorPrincipals=new WeakMap<object,{caseRef:string;subject:string;principalRef:string;request:ContinuationRequest}>(),holderPrincipals=new WeakMap<object,{caseRef:string;subject:string;principalRef:string;holderRef:string;draftRef:string}>()
  async function inTransaction<T>(work:(db:SqlClient)=>Promise<T>):Promise<T>{const db=await config.pool.connect();try{await db.query('BEGIN');const value=await work(db);await db.query('COMMIT');return value}catch{await db.query('ROLLBACK').catch(()=>{});throw fail()}finally{db.release()}}
  type CurrentPrincipal={actorRef:string;scope:BusinessScope;validUntil:string;fingerprint:string}
  async function currentPrincipal(actorRef:string,caseRef:string,keyId:string):Promise<CurrentPrincipal|null>{
    if(!config.continuationKey||config.continuationKey.id!==keyId||!ref(actorRef,'O')||!ref(caseRef)||!hash(config.continuationKey.fingerprint))return null
    try{return await inTransaction(async db=>{const p=(await db.query<{value:CurrentPrincipal|null}>('SELECT finser_movil_capture.current_institutional_principal($1,$2,$3,$4::timestamptz) AS value',[actorRef,keyId,caseRef,clock().toISOString()])).rows[0]?.value
      return p&&p.actorRef===actorRef&&p.fingerprint===config.continuationKey!.fingerprint&&p.scope?.role==='seller'&&[p.scope.allyId,p.scope.sedeId,p.scope.userId,p.scope.sellerId].every(number)&&utc(p.validUntil)&&Date.parse(p.validUntil)>clock().getTime()?p:null})}catch{return null}
  }
  async function receipt<T>(kind:ProviderReceiptKind,subjectRef:string,caseRef:string|null):Promise<Receipt<T>|null>{
    try{if(config.isApproved&&!config.isApproved())return null;return await inTransaction(async db=>{
      if(!hash(subjectRef)||caseRef!==null&&!ref(caseRef))return null
      const rls=(await db.query<{active:boolean}>("SELECT row_security_active('finser_movil_capture.provider_proof_receipt') AS active")).rows[0];if(rls?.active!==true)return null
      let allyId:number,actualCase:string
      if(caseRef===null){const scope=(await db.query<{value:{caseRef:string;allyId:number}|null}>('SELECT finser_movil_capture.provider_scope_for_holder($1) AS value',[subjectRef])).rows[0]?.value;if(!scope||!ref(scope.caseRef))return null;allyId=Number(scope.allyId);actualCase=scope.caseRef}
      else{allyId=Number((await db.query<{value:number|string|null}>('SELECT finser_movil_capture.provider_scope_for_case($1) AS value',[caseRef])).rows[0]?.value);actualCase=caseRef}
      if(!number(allyId))return null;await db.query("SELECT set_config('finser_movil_capture.ally_id',$1,true)",[String(allyId)])
      const row=(await db.query<ProviderRow>('SELECT * FROM finser_movil_capture.provider_proof_receipt WHERE kind=$1 AND subject_ref=$2 AND case_ref=$3 ORDER BY issued_at DESC LIMIT 1',[kind,subjectRef,actualCase])).rows[0];if(!row)return null
      const m:ProviderReceiptMetadata={kind:row.kind,caseRef:row.case_ref,subjectRef:row.subject_ref,allyId:Number(row.ally_id),issuedAt:iso(row.issued_at),expiresAt:iso(row.expires_at),state:row.state,source:row.proof_source,keyId:row.key_id,payloadDigest:row.payload_digest};if(m.kind!==kind||m.subjectRef!==subjectRef||m.caseRef!==actualCase||m.allyId!==allyId)return null
      const value=openVerifiedProviderReceipt({metadata:m,signature:row.signature,sealed:row.sealed},config.publicKeys,config.sealKey,config.source,clock());return value&&typeof value==='object'?{value:value as T,meta:m}:null
    })}catch{return null}
  }
  const institutional:TrustedInstitutionalProofs={source:config.source,resolveCase:async caseRef=>{const r=await receipt<VerifiedCaseAuthority>('case',providerSubject('case',{caseRef}),caseRef),p=r?.value;return p&&r&&p.caseRef===caseRef&&p.consent?.actDigest===approvedConsentActDigest&&p.scope?.allyId===r.meta.allyId&&Date.parse(p.validUntil)<=Date.parse(r.meta.expiresAt)?p:null},resolveReview:async request=>{const r=await receipt<VerifiedExistingReview>('assessment-review',providerSubject('assessment-review',request),request.caseRef),p=r?.value;return p&&r&&same(p.request,request)&&p.scope?.allyId===r.meta.allyId&&Date.parse(p.validUntil)<=Date.parse(r.meta.expiresAt)?p:null}}
  const preexisting:PreexistingProofReader={resolvePreexistingReview:async request=>{
    const r=await receipt<VerifiedPreexistingReview>('preexisting-review',providerSubject('preexisting-review',request),request.caseRef),p=r?.value
    if(!p||!r||!same(p.request,request)||p.scope?.allyId!==r.meta.allyId||p.consent?.actDigest!==approvedConsentActDigest||Date.parse(p.validUntil)>Date.parse(r.meta.expiresAt))return null
    if(approvedConsentActDigest!==REUSE_CONSENT_DIGEST)return p
    // The historical proof must come from a separate authenticated receipt. Never accept a copy
    // asserted by the current review, a recipient click made today, or an untrusted caller.
    const subject=providerSubject('historical-assessment-consent',{caseRef:request.caseRef,draftRef:request.draftRef,assessmentId:p.assessmentId})
    const historical=await receipt<HistoricalAssessmentConsentProof>('historical-assessment-consent',subject,request.caseRef),h=historical?.value
    if(!historical||!h||historical.meta.allyId!==r.meta.allyId||h.source!==p.source||h.caseRef!==request.caseRef||h.draftRef!==request.draftRef||h.assessmentId!==p.assessmentId||h.draftId!==p.draftId||h.holderRef!==p.holderRef||!same(h.scope,p.scope)||h.holderBindingDigest!==p.holderBindingDigest||!utc(h.validUntil)||Date.parse(h.validUntil)>Date.parse(historical.meta.expiresAt)||!utc(h.verifiedAt)||Date.parse(h.verifiedAt)>Date.parse(historical.meta.issuedAt))return null
    return {...p,historicalConsent:h}
  },resolveDraftForRead:async request=>draftProof(await draft(request),request)}
  type Access={caseRef:string;draftRef:string;principalRef:string;keyId:string}
  type Holder={caseRef:string;draftRef:string;principalRef:string;holderRef:string;tokenSubject:string}
  type Draft=Omit<VerifiedDraftProof,'request'>&{operatorPrincipalRef:string}
  const access=async(caseRef:string,subject:string)=>receipt<Access>('operator-access',subject,caseRef)
  const holder=async(caseRef:string|null,subject:string)=>receipt<Holder>('holder-session',subject,caseRef)
  const draft=async(request:ContinuationRequest)=>receipt<Draft>('draft',providerSubject('draft',{caseRef:request.caseRef,draftRef:request.draftRef}),request.caseRef)
  async function draftProof(r:Receipt<Draft>|null,request:ContinuationRequest):Promise<VerifiedDraftProof|null>{if(!r||r.value.caseRef!==request.caseRef||r.value.draftRef!==request.draftRef||r.value.scope?.allyId!==r.meta.allyId||r.value.actorRef!==r.value.operatorPrincipalRef||r.value.actDigest!==approvedConsentActDigest||!utc(r.value.expiresAt)||Date.parse(r.value.expiresAt)>Date.parse(r.meta.expiresAt)||!config.continuationKey)return null
    const live=await currentPrincipal(r.value.operatorPrincipalRef,request.caseRef,config.continuationKey.id);if(!live||!same(live.scope,r.value.scope))return null
    const {operatorPrincipalRef:_,...proof}=r.value;return {...proof,operatorKeyId:config.continuationKey.id,operatorKeyFingerprint:config.continuationKey.fingerprint,expiresAt:new Date(Math.min(Date.parse(proof.expiresAt),Date.parse(live.validUntil))).toISOString(),request}}
  async function authenticateContinuationOperator(input:OperatorAuthentication):Promise<unknown|null>{const {caseRef,draftRef,keyId,requestRef,continuationRef}=input,subject=providerSubject('operator-access',{caseRef,draftRef,keyId}),r=await access(caseRef,subject),p=r?.value;if(!p||p.caseRef!==caseRef||p.draftRef!==draftRef||p.keyId!==keyId||!ref(p.principalRef,'O')||!hash(input.signedDigest)||!ref(requestRef,'E')||!ref(continuationRef,'N'))return null
    const live=await currentPrincipal(p.principalRef,caseRef,keyId);if(!live||live.scope.allyId!==r!.meta.allyId)return null
    const principal={};operatorPrincipals.set(principal,{caseRef,subject,principalRef:p.principalRef,request:{caseRef,draftRef,requestRef,continuationRef}});return principal}
  async function authenticateHolder(request:Request):Promise<unknown|null>{const cookies=request.headers.get('cookie')??'',values=cookies.split(';').map(v=>v.trim()).filter(v=>v.startsWith('__Host-mfin-holder='));if(values.length!==1)return null;const token=values[0].slice('__Host-mfin-holder='.length);if(!/^[A-Za-z0-9_-]{43}$/.test(token)||Buffer.from(token,'base64url').toString('base64url')!==token)return null
    const subject=providerSubject('holder-session',{token}),r=await holder(null,subject),p=r?.value;if(!p||!r||p.caseRef!==r.meta.caseRef||p.tokenSubject!==subject||!ref(p.holderRef,'H')||!ref(p.principalRef,'O')||!ref(p.draftRef,'B'))return null;const principal={};holderPrincipals.set(principal,{caseRef:p.caseRef,subject,principalRef:p.principalRef,holderRef:p.holderRef,draftRef:p.draftRef});return principal}
  const continuation:TrustedContinuationProofs={source:config.source,resolveOperator:async(request,principal)=>{const mark=principal&&typeof principal==='object'?operatorPrincipals.get(principal):undefined;if(!mark||!same(mark.request,request))return null;const p=await access(mark.caseRef,mark.subject),r=await draft(request);return p?.value.principalRef===mark.principalRef&&r?.value.operatorPrincipalRef===mark.principalRef?draftProof(r,request):null},resolveHolder:async(record,principal)=>{const mark=principal&&typeof principal==='object'?holderPrincipals.get(principal):undefined;if(!mark||mark.caseRef!==record.request.caseRef||mark.draftRef!==record.request.draftRef)return null;const p=await holder(mark.caseRef,mark.subject),r=await draft(record.request);return p?.value.principalRef===mark.principalRef&&p.value.holderRef===mark.holderRef&&r?.value.holderRef===mark.holderRef?draftProof(r,record.request):null},
    validateOfficialContext:async({proof,assessmentId,original,merged})=>{
      type Context={caseRef:string;draftRef:string;assessmentId:string;holderRef:string;originalDigest:string;holderIdentityVerified:true;continuationAllowed:true;verifiedFullName?:string;fieldErrors:CreditField[];allowedOptions:Record<string,string[]>}
      const originalDigest=digestOpaque(original.payload),subject=providerSubject('draft-context',{caseRef:proof.caseRef,draftRef:proof.draftRef,originalDigest}),r=await receipt<Context>('draft-context',subject,proof.caseRef),p=r?.value
      if(!p||!r||p.caseRef!==proof.caseRef||p.draftRef!==proof.draftRef||p.assessmentId!==assessmentId||p.holderRef!==proof.holderRef||p.originalDigest!==originalDigest||p.holderIdentityVerified!==true||p.continuationAllowed!==true||!Array.isArray(p.fieldErrors)||p.fieldErrors.some(f=>!creditFieldOrder.includes(f))||!p.allowedOptions||typeof p.allowedOptions!=='object'||Array.isArray(p.allowedOptions))return null
      const locked=['clientePrimerNombre','clientePrimerApellido','clienteTipoDocumento','clienteDocumento'];if(locked.some(field=>merged[field]!==original.payload[field]))return null
      const changed=creditFieldOrder.filter(field=>merged[field]!==original.payload[field]);if(changed.some(field=>field.startsWith('referenciaFamiliar')&&!proof.thirdPartyReferencesAuthorized))return null
      const enumerated=['clienteDepartamento','clienteCiudad','clienteGenero','clienteEstadoCivil','clienteEstrato','referenciaFamiliar1Parentesco','referenciaFamiliar2Parentesco'];const invalid=new Set(p.fieldErrors)
      for(const field of changed){if(enumerated.includes(field)&&(!Array.isArray(p.allowedOptions[field])||!p.allowedOptions[field].includes(String(merged[field]))))invalid.add(field)}
      // Municipality options are independently issued for the exact department in the official catalogue.
      if(changed.includes('clienteCiudad')||changed.includes('clienteDepartamento')){const key='clienteCiudad:'+String(merged.clienteDepartamento);if(!Array.isArray(p.allowedOptions[key])||!p.allowedOptions[key].includes(String(merged.clienteCiudad)))invalid.add('clienteCiudad')}
      return {source:config.source,holderIdentityVerified:true,continuationAllowed:true,verifiedFullName:p.verifiedFullName,fieldErrors:creditFieldOrder.filter(f=>invalid.has(f))}
    }}
  async function verifyOfficialIndividualPlan(request:IndividualProofRequest,result:RiskResult):Promise<ApprovedProof|null>{
    const {requestRef:_,...stable}=request,subject=providerSubject('individual-plan',stable)
    type Plan=Omit<ApprovedProof,'requestDigest'> & {stableRequestDigest:string}
    const r=await receipt<Plan>('individual-plan',subject,request.caseRef),p=r?.value;if(!p||!r||p.caseRef!==request.caseRef||p.resultRef!==request.resultRef||p.stableRequestDigest!==digestOpaque(stable)||p.resultEvidenceDigest!==result.evidenceDigest||p.source!==config.source||Date.parse(p.validUntil)>Date.parse(r.meta.expiresAt))return null
    const {stableRequestDigest:__,...proof}=p;return {...proof,requestDigest:digestOpaque(request)}
  }
  async function readPreexistingQuoteSource(request:PreexistingQuoteRequest,completion:PreexistingContinuationReturn):Promise<TrustedPreexistingQuoteSource|null>{
    const {requestRef:_,...stable}=request,subject=providerSubject('preexisting-quote-source',stable)
    type QuoteReceipt={source:Source;stableRequestDigest:string;actorRef:string;scope:BusinessScope;draftBindingDigest:string;holderRef:string;validUntil:string;quoteSource:TrustedPreexistingQuoteSource}
    const r=await receipt<QuoteReceipt>('preexisting-quote-source',subject,request.caseRef),p=r?.value
    if(!p||!r||p.source!==config.source||p.stableRequestDigest!==digestOpaque(stable)||p.scope?.allyId!==r.meta.allyId||!ref(p.actorRef,'O')||!hash(p.draftBindingDigest)||!ref(p.holderRef,'H')||
      !utc(p.validUntil)||Date.parse(p.validUntil)>Date.parse(r.meta.expiresAt)||Date.parse(p.validUntil)<=clock().getTime()||
      p.quoteSource?.caseRef!==request.caseRef||p.quoteSource.resultRef!==completion.resultRef||p.quoteSource.completionEvidenceDigest!==completion.evidenceDigest||
      p.quoteSource.assessmentDigest!==completion.assessmentDigest||p.quoteSource.continuationReceiptDigest!==completion.continuationReceiptDigest||!config.continuationKey)return null
    const live=await currentPrincipal(p.actorRef,request.caseRef,config.continuationKey.id),known=await institutional.resolveCase(request.caseRef)
    if(!live||!known||!same(live.scope,p.scope)||!same(known.scope,p.scope)||known.consent.decision!=='granted'||known.consent.consentRef!==request.consentRef||
      Date.parse(p.validUntil)>Date.parse(live.validUntil)||Date.parse(p.validUntil)>Date.parse(known.validUntil))return null
    const {platform,...confirmedCommercial}=known.commercial
    if(platform!==request.conditions.platform||!same(confirmedCommercial,request.commercial))return null
    const input=p.quoteSource.input
    if(!input||input.assessment?.source!==config.source||![input.assessment?.validUntil,input.draft?.validUntil,input.capitalLimit?.validUntil,input.platformSettings?.validUntil,input.catalog?.validUntil]
      .every(value=>utc(value)&&Date.parse(value)<=Date.parse(p.validUntil)))return null
    const currentDraft=await draftProof(await draft({caseRef:request.caseRef,draftRef:request.draftRef,requestRef:request.requestRef,continuationRef:request.continuationRef}),
      {caseRef:request.caseRef,draftRef:request.draftRef,requestRef:request.requestRef,continuationRef:request.continuationRef})
    if(!currentDraft||currentDraft.actorRef!==p.actorRef||!same(currentDraft.scope,p.scope)||currentDraft.resultRef!==request.resultRef||
      currentDraft.consentRef!==request.consentRef||currentDraft.bindingDigest!==p.draftBindingDigest||currentDraft.holderRef!==p.holderRef||Date.parse(p.validUntil)>Date.parse(currentDraft.expiresAt))return null
    return p.quoteSource
  }
  return {institutional,preexisting,continuation,authenticateContinuationOperator,authenticateHolder,verifyOfficialIndividualPlan,readPreexistingQuoteSource,receipt}
}
