import {createHash,createHmac,timingSafeEqual} from 'node:crypto'
import type {AcceptedDeliveryPlan} from './delivery-status-source'
import type {DeliveryBinding} from './delivery-status'

export type C02HolderBinding={caseRef:string;scopeRef:string;actorRef:string;referralRef:string;consentRef:string;consentEventRef:string;archiveRef:string;authorizationDigest:string;archiveSubmissionDigest:string;holderStatusDigest:string}
export type C02DeliveryPin=DeliveryBinding&{holderBinding:C02HolderBinding;plan:AcceptedDeliveryPlan;draftRef:string;assessmentId:string;resolutionReceiptSignature:string;expiresAt:string}
export const c02DeliveryPlan:AcceptedDeliveryPlan={device:'iPhone 13 128GB',price:2200000,initial:500000,installments:37,paymentPerInstallment:90850,acceptedAt:'2026-12-27T04:35:44.000Z',quoteObservedAt:'2026-12-27T04:33:18.000Z'}
export const c02DeliveryAnchorExpiry='2027-01-01T20:30:31.036Z'

const canonical=(value:unknown):string=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value!==null&&typeof value==='object'?'{'+Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,item])=>JSON.stringify(key)+':'+canonical(item)).join(',')+'}':JSON.stringify(value)
const digest=(value:unknown)=>createHash('sha256').update(canonical(value),'utf8').digest('hex')
const hmac=(key:Uint8Array,domain:string,value:unknown)=>createHmac('sha256',key).update(`${domain}\n${canonical(value)}`,'utf8').digest('hex')
const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const equalHash=(a:unknown,b:unknown)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'))
const ref=(k:string,value:unknown)=>typeof value==='string'&&new RegExp(`^MFIN-${k?k+'-':''}[a-f0-9]{32}$`).test(value)
const referral=(value:unknown)=>typeof value==='string'&&/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(value)
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)
const utc=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const positive=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>plain(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))

/** Only the private installer calls this with the authenticated prior
 * read_c02_holder_imei_status result and original holder-status verification
 * key. It derives an observation pin, never the original authorization or
 * an institutional escrow link. The runtime gets neither that verification
 * key nor the raw prior result. */
export function prepareC02DeliveryPin(input:{binding:DeliveryBinding;holderBinding:C02HolderBinding;plan:AcceptedDeliveryPlan;draftRef:string;expiresAt:string;source:unknown;statusKey:{id:string;secret:Uint8Array};now:Date}):C02DeliveryPin|null{
  try{
    const {binding,holderBinding,plan,draftRef,expiresAt,source,statusKey,now}=input
    if(!Number.isFinite(now.getTime())||!ref('B',draftRef)||!utc(expiresAt)||Date.parse(expiresAt)<=now.getTime()||Date.parse(expiresAt)>Date.parse(c02DeliveryAnchorExpiry)||
      Date.parse(plan.acceptedAt)>now.getTime()||canonical(plan)!==canonical(c02DeliveryPlan)||!equalHash(binding.planDigest,digest(c02DeliveryPlan))||
      !exact(binding,['caseRef','scopeRef','referralRef','planDigest'])||!ref('',binding.caseRef)||!ref('V',binding.scopeRef)||!referral(binding.referralRef)||
      !exact(holderBinding,['caseRef','scopeRef','actorRef','referralRef','consentRef','consentEventRef','archiveRef','authorizationDigest','archiveSubmissionDigest','holderStatusDigest'])||
      holderBinding.caseRef!==binding.caseRef||holderBinding.scopeRef!==binding.scopeRef||holderBinding.referralRef!==binding.referralRef||
      !ref('O',holderBinding.actorRef)||!ref('C',holderBinding.consentRef)||!ref('E',holderBinding.consentEventRef)||!ref('E',holderBinding.archiveRef)||
      !hex(holderBinding.authorizationDigest)||!hex(holderBinding.archiveSubmissionDigest)||!hex(holderBinding.holderStatusDigest)||
      typeof statusKey.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(statusKey.id)||!(statusKey.secret instanceof Uint8Array)||statusKey.secret.byteLength!==32||statusKey.secret.every(byte=>byte===0))return null
    if(!exact(source,['status','imeiConfirmed','confirmationAt','draftUpdatedAt','resolutionReceipt','assessmentBinding'])||
      (source.status!=='imei-confirmed'&&source.status!=='waiting-imei')||typeof source.imeiConfirmed!=='boolean'||source.imeiConfirmed!==(source.status==='imei-confirmed')||
      !utc(source.draftUpdatedAt)||Date.parse(source.draftUpdatedAt)>now.getTime())return null
    if(source.imeiConfirmed?(!utc(source.confirmationAt)||Date.parse(source.confirmationAt)<Date.parse(plan.acceptedAt)||Date.parse(source.confirmationAt)>now.getTime()):source.confirmationAt!==null)return null
    const receipt=source.resolutionReceipt,assessment=source.assessmentBinding
    if(!exact(receipt,['payload','keyId','signature'])||receipt.keyId!==statusKey.id||!plain(receipt.payload)||!equalHash(receipt.signature,hmac(statusKey.secret,'finser-holder-data-date-resolution-v1',receipt.payload))||
      !exact(assessment,['id','scope','platform','createdAt','updatedAt','expiresAt'])||!uuid(assessment.id)||assessment.platform!=='IPHONE'||
      assessment.createdAt!=='2026-12-26T05:34:07.707Z'||assessment.updatedAt!=='2026-12-26T05:34:15.866Z'||assessment.expiresAt!=='2027-01-10T05:34:07.707Z'||
      !exact(assessment.scope,['role','allyId','sedeId','userId','sellerId'])||assessment.scope.role!=='seller')return null
    const scope=assessment.scope
    if(!['allyId','sedeId','userId','sellerId'].every(key=>positive(scope[key])))return null
    const original=receipt.payload
    if(original.source!=='finser-holder-data-date-resolution-v1'||original.status!=='imported'||original.newCreditCheck!==false||original.identityVerified!==false||original.historicalConsentVerified!==false||
      original.fieldCount!==20||original.conflictingFieldCount!==0||!utc(original.observedAt)||Date.parse(original.observedAt)>Date.parse(source.draftUpdatedAt)||
      !utc(original.holderReceivedAt)||Date.parse(original.holderReceivedAt)>Date.parse(original.observedAt)||!ref('E',original.requestRef)||!ref('E',original.inviteReceiptRef)||
      !(['caseRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','holderStatusDigest'] as const).every(key=>original[key]===holderBinding[key])||
      !equalHash(original.assessmentDigest,hmac(statusKey.secret,'finser-holder-data-review-v1:assessment',assessment)))return null
    return {...binding,holderBinding:{...holderBinding},plan:{...plan},draftRef,assessmentId:assessment.id,resolutionReceiptSignature:receipt.signature as string,expiresAt}
  }catch{return null}
}
