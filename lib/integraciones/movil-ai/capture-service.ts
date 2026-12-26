import {createHash,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {approvedActDigest,isFinancialConsentVersion,RISK_CONSENT_VERSION,type FinancialConsentVersion} from './approved-financial-acts'

export const CONSENT_VERSION=RISK_CONSENT_VERSION
export const CAPTURE_TTL_MS=20*60_000
export type Platform='ANDROID'|'IPHONE'
export type ConsentEvent={eventRef:string;caseRef:string;consentRef:string;consentVersion:FinancialConsentVersion;decision:'granted'|'denied';occurredAt:string;actDigest:string;authorizationDigest:string}
export type BusinessScope={allyId:number;sedeId:number;userId:number;sellerId:number|null;role:'seller'|'administrator'}
export type VerifiedGrant={event:ConsentEvent;scope:BusinessScope;validUntil:string}
export type FormReceipt={eventRef:string;caseRef:string;consentRef:string;formRef:string;occurredAt:string;expiresAt:string;deliveryRef:string;deliveryStatus:'accepted'|'delivered'}
export type CaptureConsumption={eventRef:string;caseRef:string;consentRef:string;formRef:string;expedientRef:string;occurredAt:string;evidenceDigest:string}
export type Conditions={platform:Platform;policyRevision:string;minDownPaymentBps:number;maxPrincipal:number;maxInstallments:number;maxInstallment:number;configurationDigest:string;expiresAt:string}
export type Offer={offerRef:string;deviceReference:string;commercialValue:number;downPayment:number;paymentFrequency:'QUINCENAL';installments:number;installmentValue:number;lastInstallmentValue:number;totalWithInitial:number;currency:'COP';verifiedAt:string;expiresAt:string;evidenceDigest:string}
export type RiskResult={eventRef:string;caseRef:string;consentRef:string;formRef:string;expedientRef:string|null;resultRef:string;status:'pending'|'not-eligible'|'eligible'|'technical-failure';occurredAt:string;expiresAt:string|null;evidenceDigest:string;offer:Offer|null;conditions:Conditions|null}
export type Callback={ordinal:number;kind:'form'|'consumption'|'result';payload:FormReceipt|CaptureConsumption|RiskResult}
export type VerifiedResultProof={result:RiskResult;scope:BusinessScope;holderVerified:true;assessmentEvidenceVerified:true;conditionsVerified:boolean}
export interface CaptureAuthority {
  /** Resolve authenticated service/operator and exact WhatsApp consent evidence. Do not trust JSON claims alone. */
  verifyConsent(principal:unknown,event:ConsentEvent):Promise<VerifiedGrant|null>
  /** Revalidate ally, operator, consent and purpose; must use the trusted FINSER boundary. */
  isActive(grant:VerifiedGrant):Promise<boolean>
  /** Verify against an existing, authorized FINSER assessment and protected holder review. */
  verifyResult(principal:unknown,grant:VerifiedGrant,result:RiskResult):Promise<VerifiedResultProof|null>
}
export interface CaptureDelivery {
  /** Private server-to-server delivery to the bound CONECTAMOS conversation, never to MOVIL AI. */
  deliver(input:{caseRef:string;consentRef:string;formRef:string;link:string;expiresAt:string}):Promise<{deliveryRef:string;deliveryStatus:'accepted'|'delivered'}>
}
export interface CaptureKeyring {activeKey():{id:string;key:Uint8Array};key(id:string):Uint8Array|null}
export type SealedIdentity={algorithm:'AES-256-GCM';keyId:string;nonce:string;tag:string;ciphertext:string;expiresAt:string}
export type CaptureIdentity={documentNumber:string;firstSurname:string;platform:Platform}
export type CaptureCase={caseRef:string;grant:VerifiedGrant;lastConsentEvent:ConsentEvent;formRef:string|null;tokenHash:string|null;expiresAt:string|null;state:'awaiting-capture'|'captured'|'denied'|'revoked';formReceipt:FormReceipt|null;consumption:CaptureConsumption|null;capturedPlatform:Platform|null;latestResult:RiskResult|null;callbackOrdinal:number}
export interface CaptureTransaction {
  lockCaseRef(caseRef:string):Promise<void>
  getCase(caseRef:string):Promise<CaptureCase|null>
  getCaseByTokenHash(hash:string):Promise<CaptureCase|null>
  getConsentEvent(eventRef:string):Promise<ConsentEvent|null>
  insertConsentEvent(event:ConsentEvent):Promise<void>
  insertCase(record:CaptureCase):Promise<void>
  updateCase(record:CaptureCase):Promise<void>
  insertVault(caseRef:string,envelope:SealedIdentity):Promise<void>
  deleteVault(caseRef:string):Promise<void>
  getCallback(eventRef:string):Promise<Callback|null>
  appendCallback(callback:Callback):Promise<void>
}
export interface CaptureStore {
  withAlly<T>(allyId:number,operation:(tx:CaptureTransaction)=>Promise<T>):Promise<T>
  /** Resolve only the unexpired, unused random token digest. The transaction locks the case before consumption. */
  withToken<T>(tokenHash:string,operation:(tx:CaptureTransaction)=>Promise<T>):Promise<T|null>
}

export class CaptureError extends Error {
  readonly code:'INVALID_INPUT'|'UNAVAILABLE'|'CONFLICT'|'AUTHORIZATION_REQUIRED'
  constructor(code:CaptureError['code']){super('La operación de captura protegida no está disponible.');this.name='CaptureError';this.code=code}
}
const invalid=()=>new CaptureError('INVALID_INPUT')
const unavailable=()=>new CaptureError('UNAVAILABLE')
const conflict=()=>new CaptureError('CONFLICT')
const unauthorized=()=>new CaptureError('AUTHORIZATION_REQUIRED')
const hashPattern=/^[a-f0-9]{64}$/
const tokenPattern=/^[A-Za-z0-9_-]{43}$/
const ref=(kind:string)=>`MFIN-${kind}-${randomBytes(16).toString('hex')}`
const isRef=(value:unknown,kind:string)=>typeof value==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const isHash=(value:unknown)=>typeof value==='string'&&hashPattern.test(value)
const utc=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const positive=(value:unknown,max=Number.MAX_SAFE_INTEGER):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=max
const integer=(value:unknown,min:number,max:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw invalid();return value as Record<string,unknown>}
function exact(value:unknown,keys:string[]):Record<string,unknown>{const data=object(value);if(Object.keys(data).length!==keys.length||keys.some(key=>!Object.hasOwn(data,key)))throw invalid();return data}
function canonical(value:unknown):string{if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';if(value!==null&&typeof value==='object'){const data=object(value);return '{'+Object.keys(data).sort().map(key=>JSON.stringify(key)+':'+canonical(data[key])).join(',')+'}'}return JSON.stringify(value)}
export function digestOpaque(value:unknown):string{return createHash('sha256').update(canonical(value),'utf8').digest('hex')}
const same=(a:unknown,b:unknown)=>canonical(a)===canonical(b)
export function captureTokenHash(token:string):string{if(typeof token!=='string'||!tokenPattern.test(token))throw invalid();return createHash('sha256').update('FINSERPAY-MOVIL-CAPTURE-V1\0'+token).digest('hex')}
function localNow(clock:()=>Date):Date{const now=clock();if(!(now instanceof Date)||!Number.isFinite(now.getTime()))throw unavailable();return now}

export function parseConsentEvent(value:unknown):ConsentEvent{
  const x=exact(value,['eventRef','caseRef','consentRef','consentVersion','decision','occurredAt','actDigest','authorizationDigest'])
  if(!isRef(x.eventRef,'E')||!isRef(x.caseRef,'')||!isRef(x.consentRef,'C')||x.consentVersion!==CONSENT_VERSION||!['granted','denied'].includes(String(x.decision))||!utc(x.occurredAt)||!isHash(x.actDigest)||!isHash(x.authorizationDigest))throw invalid()
  return x as ConsentEvent
}
/** Institutional directory may recognize either act; the capture/credit route above still admits risk only. */
export function parseInstitutionalConsentEvent(value:unknown):ConsentEvent{
  const x=exact(value,['eventRef','caseRef','consentRef','consentVersion','decision','occurredAt','actDigest','authorizationDigest'])
  if(!isRef(x.eventRef,'E')||!isRef(x.caseRef,'')||!isRef(x.consentRef,'C')||!isFinancialConsentVersion(x.consentVersion)||!['granted','denied'].includes(String(x.decision))||!utc(x.occurredAt)||x.actDigest!==approvedActDigest(x.consentVersion)||!isHash(x.authorizationDigest))throw invalid()
  return x as ConsentEvent
}
function validScope(value:unknown):value is BusinessScope{
  const x=exact(value,['allyId','sedeId','userId','sellerId','role'])
  return positive(x.allyId)&&positive(x.sedeId)&&positive(x.userId)&&(x.role==='seller'&&positive(x.sellerId)||x.role==='administrator'&&(x.sellerId===null||positive(x.sellerId)))
}
function verifiedGrant(value:unknown,event:ConsentEvent,now:Date):VerifiedGrant{
  const x=exact(value,['event','scope','validUntil'])
  if(!same(parseConsentEvent(x.event),event)||!validScope(x.scope)||!utc(x.validUntil)||Date.parse(event.occurredAt)>now.getTime()||Date.parse(x.validUntil)<=now.getTime()&&event.decision==='granted')throw unauthorized()
  return structuredClone(x) as VerifiedGrant
}
function parseIdentity(value:unknown):{token:string;identity:CaptureIdentity}{
  const x=exact(value,['token','documentNumber','firstSurname','platform','holderAttested'])
  if(typeof x.token!=='string'||!tokenPattern.test(x.token)||typeof x.documentNumber!=='string'||!/^\d{3,13}$/.test(x.documentNumber)||typeof x.firstSurname!=='string'||x.firstSurname.length>160||!['ANDROID','IPHONE'].includes(String(x.platform))||x.holderAttested!==true)throw invalid()
  const firstSurname=x.firstSurname.normalize('NFKC').replace(/\s+/g,' ').trim().toLocaleUpperCase('es-CO')
  if(firstSurname.length>80||!/^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)*$/u.test(firstSurname))throw invalid()
  return {token:x.token,identity:{documentNumber:x.documentNumber,firstSurname,platform:x.platform as Platform}}
}
function aad(record:CaptureCase,keyId:string){return Buffer.from(canonical({purpose:CONSENT_VERSION,caseRef:record.caseRef,allyId:record.grant.scope.allyId,consentRef:record.grant.event.consentRef,actDigest:record.grant.event.actDigest,authorizationDigest:record.grant.event.authorizationDigest,formRef:record.formRef,keyId}),'utf8')}
function keyMaterial(value:Uint8Array|null):Buffer{if(!value||!(value instanceof Uint8Array)||value.byteLength!==32)throw unavailable();return Buffer.from(value)}
function validKeyId(id:unknown):id is string{return typeof id==='string'&&/^[A-Za-z0-9._-]{1,32}$/.test(id)}
export function sealCaptureIdentity(record:CaptureCase,identity:CaptureIdentity,keyring:CaptureKeyring):SealedIdentity{
  const active=keyring.activeKey();if(!validKeyId(active.id))throw unavailable()
  const key=keyMaterial(active.key),plain=Buffer.from(JSON.stringify(identity),'utf8'),nonce=randomBytes(12)
  try{const cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(aad(record,active.id));const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);return {algorithm:'AES-256-GCM',keyId:active.id,nonce:nonce.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64'),expiresAt:record.grant.validUntil}}finally{key.fill(0);plain.fill(0)}
}
/** Internal FINSER-only primitive. The future evaluation integration must authorize retrieval, holder verification and retention before invoking it. */
export function openCaptureIdentity(record:CaptureCase,sealed:SealedIdentity,keyring:CaptureKeyring,now:Date):CaptureIdentity{
  if(record.state!=='captured'||record.lastConsentEvent.decision!=='granted'||sealed.algorithm!=='AES-256-GCM'||!validKeyId(sealed.keyId)||!utc(sealed.expiresAt)||sealed.expiresAt!==record.grant.validUntil||Date.parse(sealed.expiresAt)<=now.getTime())throw unavailable()
  const key=keyMaterial(keyring.key(sealed.keyId));let plain:Buffer|undefined
  try{const nonce=Buffer.from(sealed.nonce,'base64'),tag=Buffer.from(sealed.tag,'base64'),ciphertext=Buffer.from(sealed.ciphertext,'base64');if(nonce.length!==12||tag.length!==16||ciphertext.length>1024)throw unavailable();const decipher=createDecipheriv('aes-256-gcm',key,nonce);decipher.setAAD(aad(record,sealed.keyId));decipher.setAuthTag(tag);plain=Buffer.concat([decipher.update(ciphertext),decipher.final()]);const parsed=exact(JSON.parse(plain.toString('utf8')),['documentNumber','firstSurname','platform']);return parseIdentity({...parsed,token:'a'.repeat(43),holderAttested:true}).identity}catch{throw unavailable()}finally{plain?.fill(0);key.fill(0)}
}

function parseConditions(value:unknown):Conditions{
  const x=exact(value,['platform','policyRevision','minDownPaymentBps','maxPrincipal','maxInstallments','maxInstallment','configurationDigest','expiresAt'])
  if(!['ANDROID','IPHONE'].includes(String(x.platform))||!isRef(x.policyRevision,'P')||!integer(x.minDownPaymentBps,0,10000)||!positive(x.maxPrincipal,100_000_000)||!positive(x.maxInstallments,120)||!positive(x.maxInstallment,100_000_000)||!isHash(x.configurationDigest)||!utc(x.expiresAt))throw invalid()
  return x as Conditions
}
function parseOffer(value:unknown):Offer{
  const x=exact(value,['offerRef','deviceReference','commercialValue','downPayment','paymentFrequency','installments','installmentValue','lastInstallmentValue','totalWithInitial','currency','verifiedAt','expiresAt','evidenceDigest'])
  if(!isRef(x.offerRef,'Q')||typeof x.deviceReference!=='string'||!/^[\p{L}\p{M}0-9 +()./-]{2,80}$/u.test(x.deviceReference)||/\d{7,}/.test(x.deviceReference)||!positive(x.commercialValue,100_000_000)||!integer(x.downPayment,0,x.commercialValue-1)||x.paymentFrequency!=='QUINCENAL'||!positive(x.installments,120)||!positive(x.installmentValue,100_000_000)||!positive(x.lastInstallmentValue,100_000_000)||!positive(x.totalWithInitial,1_000_000_000)||x.totalWithInitial!==x.downPayment+(x.installments-1)*x.installmentValue+x.lastInstallmentValue||x.currency!=='COP'||!utc(x.verifiedAt)||!utc(x.expiresAt)||Date.parse(x.expiresAt)<=Date.parse(x.verifiedAt)||!isHash(x.evidenceDigest))throw invalid()
  return x as Offer
}
export function parseRiskResult(value:unknown):RiskResult{
  const x=exact(value,['eventRef','caseRef','consentRef','formRef','expedientRef','resultRef','status','occurredAt','expiresAt','evidenceDigest','offer','conditions'])
  if(!isRef(x.eventRef,'E')||!isRef(x.caseRef,'')||!isRef(x.consentRef,'C')||!isRef(x.formRef,'F')||!isRef(x.resultRef,'R')||!['pending','not-eligible','eligible','technical-failure'].includes(String(x.status))||!utc(x.occurredAt)||!isHash(x.evidenceDigest)||!(isRef(x.expedientRef,'X')||x.status==='technical-failure'&&x.expedientRef===null))throw invalid()
  if(x.status==='eligible'){
    if(!utc(x.expiresAt)||Date.parse(x.expiresAt)<=Date.parse(x.occurredAt))throw invalid()
    const conditions=parseConditions(x.conditions);if(conditions.expiresAt!==x.expiresAt)throw invalid()
    if(x.offer!==null){const offer=parseOffer(x.offer);if(Date.parse(offer.verifiedAt)>Date.parse(x.occurredAt)||Date.parse(offer.expiresAt)<=Date.parse(x.occurredAt)||Date.parse(offer.expiresAt)>Date.parse(x.expiresAt)||offer.downPayment*10000<offer.commercialValue*conditions.minDownPaymentBps||offer.commercialValue-offer.downPayment>conditions.maxPrincipal||offer.installments>conditions.maxInstallments||Math.max(offer.installmentValue,offer.lastInstallmentValue)>conditions.maxInstallment)throw invalid()}
  }else if(x.status==='not-eligible'){
    if(!utc(x.expiresAt)||Date.parse(x.expiresAt)<=Date.parse(x.occurredAt)||x.conditions!==null||x.offer!==null)throw invalid()
  }else if(x.expiresAt!==null||x.offer!==null||x.conditions!==null)throw invalid()
  return x as RiskResult
}

export function createFinserCaptureService(deps:{store:CaptureStore;authority:CaptureAuthority;delivery:CaptureDelivery;keyring:CaptureKeyring;origin:string;clock?:()=>Date;capturePath?:string}){
  const clock=deps.clock??(()=>new Date()),origin=new URL(deps.origin),capturePath=deps.capturePath??'/precalificacion/movil-ai'
  if(origin.protocol!=='https:'||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash||!/^\/[A-Za-z0-9/-]+$/.test(capturePath))throw invalid()
  type IssueResult={status:'issued'|'denied'|'already-recorded'|'delivery-uncertain';receipt:FormReceipt|null}
  async function callback(tx:CaptureTransaction,record:CaptureCase,kind:Callback['kind'],payload:Callback['payload']){record.callbackOrdinal++;await tx.appendCallback({ordinal:record.callbackOrdinal,kind,payload})}
  async function recordConsent(value:unknown,principal:unknown):Promise<IssueResult>{
    const event=parseConsentEvent(value),now=localNow(clock),resolved=await deps.authority.verifyConsent(principal,event);if(!resolved)throw unauthorized()
    const grant=verifiedGrant(resolved,event,now);if(event.decision==='granted'&&!await deps.authority.isActive(grant))throw unauthorized()
    const created=await deps.store.withAlly(grant.scope.allyId,async tx=>{
      await tx.lockCaseRef(event.caseRef)
      const priorEvent=await tx.getConsentEvent(event.eventRef),existing=await tx.getCase(event.caseRef)
      if(priorEvent){if(!same(priorEvent,event)||!existing||!same(existing.grant.scope,grant.scope))throw conflict();return {repeat:true as const,record:existing,token:null}}
      if(existing&&!same(existing.grant.scope,grant.scope))throw unauthorized()
      if(existing&&Date.parse(event.occurredAt)<=Date.parse(existing.lastConsentEvent.occurredAt))throw conflict()
      if(existing&&event.decision==='granted')throw conflict() // Never recover or rotate a previously issued token implicitly.
      await tx.insertConsentEvent(event)
      if(event.decision==='denied'){
        if(existing){existing.lastConsentEvent=event;existing.state='revoked';existing.tokenHash=null;await tx.deleteVault(existing.caseRef);await tx.updateCase(existing);return {repeat:false as const,record:existing,token:null}}
        const record:CaptureCase={caseRef:event.caseRef,grant,lastConsentEvent:event,formRef:null,tokenHash:null,expiresAt:null,state:'denied',formReceipt:null,consumption:null,capturedPlatform:null,latestResult:null,callbackOrdinal:0}
        await tx.insertCase(record);return {repeat:false as const,record,token:null}
      }
      const token=randomBytes(32).toString('base64url'),expiresAt=new Date(Math.min(now.getTime()+CAPTURE_TTL_MS,Date.parse(grant.validUntil))).toISOString()
      const record:CaptureCase={caseRef:event.caseRef,grant,lastConsentEvent:event,formRef:ref('F'),tokenHash:captureTokenHash(token),expiresAt,state:'awaiting-capture',formReceipt:null,consumption:null,capturedPlatform:null,latestResult:null,callbackOrdinal:0}
      await tx.insertCase(record);return {repeat:false as const,record,token}
    })
    if(created.record.state==='denied'||created.record.state==='revoked')return {status:'denied',receipt:null}
    if(created.repeat)return {status:'already-recorded',receipt:created.record.formReceipt}
    const record=created.record,token=created.token!
    // Plain token lives only here and in the dedicated, authenticated delivery call.
    try{
      if(!await deps.authority.isActive(grant)||Date.parse(record.expiresAt!)<=localNow(clock).getTime())return {status:'delivery-uncertain',receipt:null}
      const link=new URL(capturePath,origin);link.hash=token
      const delivered=exact(await deps.delivery.deliver({caseRef:record.caseRef,consentRef:event.consentRef,formRef:record.formRef!,link:link.href,expiresAt:record.expiresAt!}),['deliveryRef','deliveryStatus'])
      if(!isRef(delivered.deliveryRef,'D')||!['accepted','delivered'].includes(String(delivered.deliveryStatus)))throw unavailable()
      return await deps.store.withAlly(grant.scope.allyId,async tx=>{
        await tx.lockCaseRef(event.caseRef);const latest=await tx.getCase(event.caseRef)
        if(!latest||latest.state!=='awaiting-capture'||latest.lastConsentEvent.decision!=='granted')return {status:'denied',receipt:null}
        if(latest.formReceipt)return {status:'already-recorded',receipt:latest.formReceipt}
        const occurredAt=localNow(clock).toISOString();if(Date.parse(occurredAt)>=Date.parse(latest.expiresAt!))return {status:'delivery-uncertain',receipt:null}
        const receipt:FormReceipt={eventRef:ref('E'),caseRef:latest.caseRef,consentRef:event.consentRef,formRef:latest.formRef!,occurredAt,expiresAt:latest.expiresAt!,deliveryRef:delivered.deliveryRef as string,deliveryStatus:delivered.deliveryStatus as FormReceipt['deliveryStatus']}
        latest.formReceipt=receipt;await callback(tx,latest,'form',receipt);await tx.updateCase(latest);return {status:'issued',receipt}
      })
    }catch{return {status:'delivery-uncertain',receipt:null}}
  }
  async function submitCapture(value:unknown):Promise<{status:'captured';consumption:CaptureConsumption;result:RiskResult}>{
    const {token,identity}=parseIdentity(value),hash=captureTokenHash(token)
    const output=await deps.store.withToken(hash,async tx=>{
      const record=await tx.getCaseByTokenHash(hash),now=localNow(clock)
      if(!record||record.tokenHash!==hash||record.state!=='awaiting-capture'||!record.formReceipt||!record.expiresAt||Date.parse(record.expiresAt)<=now.getTime()||Date.parse(record.grant.validUntil)<=now.getTime()||record.lastConsentEvent.decision!=='granted'||!await deps.authority.isActive(record.grant))throw unavailable()
      // Recheck clock after authority verification. The row remains locked, so withdrawal cannot race a second consumption.
      const occurredAt=localNow(clock).toISOString();if(Date.parse(occurredAt)>=Date.parse(record.expiresAt)||Date.parse(occurredAt)>=Date.parse(record.grant.validUntil))throw unavailable()
      const sealed=sealCaptureIdentity(record,identity,deps.keyring)
      const base={eventRef:ref('E'),caseRef:record.caseRef,consentRef:record.grant.event.consentRef,formRef:record.formRef!,expedientRef:ref('X'),occurredAt}
      const consumption:CaptureConsumption={...base,evidenceDigest:digestOpaque({purpose:CONSENT_VERSION,...base,actDigest:record.grant.event.actDigest,authorizationDigest:record.grant.event.authorizationDigest})}
      const pendingBase={eventRef:ref('E'),caseRef:record.caseRef,consentRef:record.grant.event.consentRef,formRef:record.formRef!,expedientRef:consumption.expedientRef,resultRef:ref('R'),status:'pending' as const,occurredAt,expiresAt:null,offer:null,conditions:null}
      const result:RiskResult={...pendingBase,evidenceDigest:digestOpaque({purpose:'capture-only',consumption:consumption.evidenceDigest,...pendingBase})}
      await tx.insertVault(record.caseRef,sealed)
      record.state='captured';record.tokenHash=null;record.consumption=consumption;record.capturedPlatform=identity.platform;record.latestResult=result
      await callback(tx,record,'consumption',consumption);await callback(tx,record,'result',result);await tx.updateCase(record)
      return {status:'captured' as const,consumption,result}
    })
    if(!output)throw unavailable();return output
  }
  async function recordVerifiedResult(allyId:number,caseRef:string,value:unknown,principal:unknown):Promise<RiskResult>{
    if(!positive(allyId)||!isRef(caseRef,''))throw invalid();const proposed=parseRiskResult(value)
    if(proposed.caseRef!==caseRef||proposed.status==='pending')throw invalid()
    return deps.store.withAlly(allyId,async tx=>{
      await tx.lockCaseRef(caseRef);const record=await tx.getCase(caseRef),now=localNow(clock)
      if(!record||record.state!=='captured'||!record.consumption||record.grant.scope.allyId!==allyId||record.lastConsentEvent.decision!=='granted'||Date.parse(record.grant.validUntil)<=now.getTime()||!await deps.authority.isActive(record.grant))throw unauthorized()
      if(proposed.consentRef!==record.grant.event.consentRef||proposed.formRef!==record.formRef||proposed.expedientRef!==record.consumption.expedientRef||proposed.status==='eligible'&&proposed.conditions?.platform!==record.capturedPlatform||Date.parse(proposed.occurredAt)<Date.parse(record.consumption.occurredAt)||Date.parse(proposed.occurredAt)>now.getTime()||proposed.expiresAt!==null&&Date.parse(proposed.expiresAt)<=now.getTime())throw conflict()
      const proof=await deps.authority.verifyResult(principal,record.grant,proposed)
      if(!proof||!same(proof.scope,record.grant.scope)||!same(parseRiskResult(proof.result),proposed)||proof.holderVerified!==true||proof.assessmentEvidenceVerified!==true||proposed.status==='eligible'&&proof.conditionsVerified!==true)throw unauthorized()
      const replay=await tx.getCallback(proposed.eventRef)
      if(replay){if(replay.kind!=='result'||!same(replay.payload,proposed))throw conflict();return proposed}
      if(record.latestResult?.status==='eligible'||record.latestResult?.status==='not-eligible'||record.latestResult?.resultRef===proposed.resultRef||record.latestResult&&Date.parse(proposed.occurredAt)<Date.parse(record.latestResult.occurredAt))throw conflict()
      const beforeCommit=localNow(clock).getTime()
      if(Date.parse(record.grant.validUntil)<=beforeCommit||proposed.expiresAt!==null&&Date.parse(proposed.expiresAt)<=beforeCommit||!await deps.authority.isActive(record.grant))throw unauthorized()
      record.latestResult=proposed;await callback(tx,record,'result',proposed);await tx.updateCase(record);return proposed
    })
  }
  return {recordConsent,submitCapture,recordVerifiedResult}
}
