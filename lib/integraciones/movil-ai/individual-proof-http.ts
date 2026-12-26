import { createHash, timingSafeEqual } from 'node:crypto'
import { signMfinDelivery, verifyMfinDelivery, type MfinEndpoint, type MfinSigningKey } from './authenticated-envelope'
import { digestOpaque, type Conditions, type Offer, type RiskResult } from './capture-service'

export const individualProofEndpoint={channel:'movil-individual-proof-to-finser',path:'/api/mfin/internal/individual-proof'} as const satisfies MfinEndpoint
export const individualProofReceiptEndpoint={channel:'finser-individual-proof-to-movil',path:individualProofEndpoint.path} as const satisfies MfinEndpoint
type Commercial={deviceReference:string;initial:number;perPaymentLimit?:number;paymentFrequency:'QUINCENAL'}
export type IndividualProofRequest={requestRef:string;caseRef:string;resultRef:string;evidenceDigest:string;kind:'offer'|'conditions';commercial:Commercial;conditions:Conditions;offer:Offer|null}
const isRef=(v:unknown,kind:string)=>typeof v==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(v)
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const isObject=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)
const integer=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=100_000_000
const same=(a:unknown,b:unknown)=>digestOpaque(a)===digestOpaque(b)
const fail=(status=409)=>Response.json({ok:false},{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
function parse(value:unknown):IndividualProofRequest|null{
  if(!isObject(value)||Object.keys(value).length!==8||!['requestRef','caseRef','resultRef','evidenceDigest','kind','commercial','conditions','offer'].every(k=>Object.hasOwn(value,k))||
      !isRef(value.requestRef,'E')||!isRef(value.caseRef,'')||!isRef(value.resultRef,'R')||!digest(value.evidenceDigest)||
      !['offer','conditions'].includes(String(value.kind))||!isObject(value.commercial)||!isObject(value.conditions))return null
  const commercial=value.commercial,fields=['deviceReference','initial','paymentFrequency']
  if(Object.keys(commercial).some(k=>![...fields,'perPaymentLimit'].includes(k))||!fields.every(k=>Object.hasOwn(commercial,k))||
    typeof commercial.deviceReference!=='string'||!/^[\p{L}0-9 +()./-]{2,80}$/u.test(commercial.deviceReference)||/\d{7,}/.test(commercial.deviceReference)||
    !integer(commercial.initial)||commercial.paymentFrequency!=='QUINCENAL'||Object.hasOwn(commercial,'perPaymentLimit')&&!integer(commercial.perPaymentLimit))return null
  if(value.kind==='offer'&&!isObject(value.offer)||value.kind==='conditions'&&value.offer!==null)return null
  return value as IndividualProofRequest
}
async function read(request:Request):Promise<Uint8Array|null>{
  if(!request.body||request.headers.get('content-type')!=='application/json')return null
  const reader=request.body.getReader(),chunks:Uint8Array[]=[];let length=0
  try{while(true){const part=await reader.read();if(part.done)break;length+=part.value.byteLength;if(length>16_384)return null;chunks.push(part.value)}return Buffer.concat(chunks)}
  finally{await reader.cancel().catch(()=>{})}
}

/** A read-only verification against an already published, case-bound assessment. No provider query. */
export function createIndividualProofHandler(config:{enabled?:boolean;origin:string;
  resolveKey:(keyId:string)=>MfinSigningKey|null;responseKey:()=>MfinSigningKey|null;
  authorizeCase:(request:IndividualProofRequest)=>Promise<boolean>;
  readPublishedResult:(caseRef:string,resultRef:string)=>Promise<RiskResult|null>;
  /** Independent evidence of exact plan, or confirmed absence of compatible plan within the unchanged budget. */
  verifyPublishedPlan:(request:IndividualProofRequest,result:RiskResult)=>Promise<{validUntil:string}|null>;now?:()=>Date}){
  const origin=new URL(config.origin),clock=config.now??(()=>new Date())
  if(origin.protocol!=='https:'||origin.origin!==config.origin)throw Error('Origen institucional inválido.')
  return async(request:Request):Promise<Response>=>{
    if(config.enabled!==true)return fail(404)
    try{
      const url=new URL(request.url)
      if(request.method!=='POST'||url.origin!==origin.origin||url.pathname!==individualProofEndpoint.path||url.search||url.hash)return fail(404)
      const raw=await read(request);if(!raw)return fail(401)
      let incomingKey:MfinSigningKey|null=null
      const input=verifyMfinDelivery(individualProofEndpoint,{method:'POST',path:url.pathname,headers:request.headers,body:raw},(_channel,id)=>{
        incomingKey=config.resolveKey(id);return incomingKey
      },parse,clock())
      if(!input||!await config.authorizeCase(input.payload))return fail(401)
      const query=input.payload,result=await config.readPublishedResult(query.caseRef,query.resultRef)
      if(!result||result.status!=='eligible'||result.caseRef!==query.caseRef||result.resultRef!==query.resultRef||result.evidenceDigest!==query.evidenceDigest||
          !result.expiresAt||!result.conditions||!same(result.conditions,query.conditions)||!same(result.offer,query.offer)||
          Date.parse(result.expiresAt)<=clock().getTime())return fail()
      if(query.offer&&(query.offer.deviceReference!==query.commercial.deviceReference||query.offer.downPayment>query.commercial.initial||
          query.commercial.perPaymentLimit!==undefined&&Math.max(query.offer.installmentValue,query.offer.lastInstallmentValue)>query.commercial.perPaymentLimit))return fail()
      // Absence of an offer does not itself establish that the budget is incompatible.
      const checked=await config.verifyPublishedPlan(query,result)
      if(!checked||!await config.authorizeCase(query))return fail()
      const expires=Math.min(Date.parse(checked.validUntil),Date.parse(result.expiresAt),Date.parse(result.conditions.expiresAt),query.offer?Date.parse(query.offer.expiresAt):Infinity)
      const at=clock(),key=config.responseKey(),priorKey=incomingKey as MfinSigningKey|null
      if(!Number.isFinite(expires)||expires<=at.getTime()||!key||!priorKey||key.secret.byteLength!==32||
          priorKey.secret.byteLength!==32||timingSafeEqual(priorKey.secret,key.secret))return fail()
      const payload={requestRef:query.requestRef,caseRef:query.caseRef,resultRef:query.resultRef,requestDigest:createHash('sha256').update(raw).digest('hex'),
        verified:true,expiresAt:new Date(expires).toISOString()}
      const signed=signMfinDelivery(individualProofReceiptEndpoint,key,payload,at)
      signed.headers.set('cache-control','no-store');signed.headers.set('x-content-type-options','nosniff')
      return new Response(new Uint8Array(signed.body),{status:200,headers:signed.headers})
    }catch{return fail()}
  }
}
