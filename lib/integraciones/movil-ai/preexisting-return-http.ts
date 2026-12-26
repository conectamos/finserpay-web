import {createHash,timingSafeEqual} from 'node:crypto'
import {signMfinDelivery,verifyMfinDelivery,type MfinEndpoint,type MfinSigningKey} from './authenticated-envelope'
import type {PreexistingContinuationReturn} from './preexisting-institutional-reader'

export const preexistingReturnEndpoint={channel:'movil-individual-proof-to-finser',path:'/api/mfin/internal/preexisting-return'} as const satisfies MfinEndpoint
export const preexistingReturnReceiptEndpoint={channel:'finser-individual-proof-to-movil',path:preexistingReturnEndpoint.path} as const satisfies MfinEndpoint
export type PreexistingReturnRequest={requestRef:string;caseRef:string;consentRef:string;draftRef:string;continuationRef:string}
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>object(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const ref=(v:unknown,k='')=>typeof v==='string'&&new RegExp(`^MFIN-${k?k+'-':''}[a-f0-9]{32}$`).test(v)
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const date=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
const integer=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max
const fail=(status:number)=>Response.json({ok:false},{status,headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}})
function parse(v:unknown):PreexistingReturnRequest|null{if(!exact(v,['requestRef','caseRef','consentRef','draftRef','continuationRef'])||!ref(v.requestRef,'E')||!ref(v.caseRef)||!ref(v.consentRef,'C')||!ref(v.draftRef,'B')||!ref(v.continuationRef,'N'))return null;return v as PreexistingReturnRequest}
async function body(request:Request):Promise<Uint8Array|null>{if(!request.body||request.headers.get('content-type')!=='application/json')return null;const reader=request.body.getReader(),chunks:Uint8Array[]=[];let size=0;try{while(true){const r=await reader.read();if(r.done)break;size+=r.value.byteLength;if(size>4096)return null;chunks.push(r.value)}return Buffer.concat(chunks)}finally{await reader.cancel().catch(()=>{})}}
function verified(value:PreexistingContinuationReturn|null,input:PreexistingReturnRequest,now:Date):value is PreexistingContinuationReturn{
  if(!exact(value,['source','caseRef','consentRef','resultRef','draftRef','expedientRef','holderReceiptDigest','assessmentDigest','status','conditions','offer','occurredAt','expiresAt','evidenceDigest','continuationRef','continuationReceiptDigest','completedAt','remainingFieldCount','clientDataComplete'])||value.source!=='preexisting-finser-assessment'||value.caseRef!==input.caseRef||value.consentRef!==input.consentRef||value.draftRef!==input.draftRef||value.continuationRef!==input.continuationRef||!ref(value.resultRef,'R')||!ref(value.expedientRef,'X')||![value.holderReceiptDigest,value.assessmentDigest,value.continuationReceiptDigest,value.evidenceDigest].every(hash)||value.status!=='eligible'||value.offer!==null||value.remainingFieldCount!==0||value.clientDataComplete!==true||!date(value.occurredAt)||!date(value.completedAt)||!date(value.expiresAt)||Date.parse(value.occurredAt)>Date.parse(value.completedAt)||Date.parse(value.completedAt)>now.getTime()||Date.parse(value.expiresAt)<=now.getTime())return false
  const c=value.conditions;return exact(c,['platform','policyRevision','configurationDigest','minDownPaymentBps','maxPrincipal','maxInstallments','maxInstallment','expiresAt'])&&['ANDROID','IPHONE'].includes(String(c.platform))&&ref(c.policyRevision,'P')&&hash(c.configurationDigest)&&integer(c.minDownPaymentBps,0,10000)&&integer(c.maxPrincipal,1,100_000_000)&&integer(c.maxInstallments,1,120)&&integer(c.maxInstallment,1,100_000_000)&&c.expiresAt===value.expiresAt
}
/** Authenticated read-only receipt of a real completed pre-existing continuation. Does not read, create, or publish capture history. */
export function createPreexistingReturnHandler(config:{enabled?:boolean;origin:string;resolveKey:(id:string)=>MfinSigningKey|null;responseKey:()=>MfinSigningKey|null;readCompleted:(input:Omit<PreexistingReturnRequest,'requestRef'>)=>Promise<PreexistingContinuationReturn|null>;now?:()=>Date}){
  const origin=new URL(config.origin),clock=config.now??(()=>new Date());if(origin.protocol!=='https:'||origin.origin!==config.origin)throw Error('Origen institucional inválido.')
  return async(request:Request):Promise<Response>=>{
    if(config.enabled!==true)return fail(404)
    try{const url=new URL(request.url);if(request.method!=='POST'||url.origin!==origin.origin||url.pathname!==preexistingReturnEndpoint.path||url.search||url.hash)return fail(404)
      const raw=await body(request);if(!raw)return fail(401);const incoming=config.resolveKey(request.headers.get('x-mfin-key-id')??'')
      const signed=verifyMfinDelivery(preexistingReturnEndpoint,{method:'POST',path:url.pathname,headers:request.headers,body:raw},(_channel,id)=>incoming?.id===id?incoming:null,parse,clock());if(!signed||!incoming)return fail(401)
      const outgoing=config.responseKey();if(!outgoing||incoming.secret.byteLength!==32||outgoing.secret.byteLength!==32||timingSafeEqual(incoming.secret,outgoing.secret))return fail(409)
      const {requestRef,...refs}=signed.payload,proof=await config.readCompleted(refs),now=clock();if(!verified(proof,signed.payload,now))return fail(409)
      const reply=signMfinDelivery(preexistingReturnReceiptEndpoint,outgoing,{requestRef,requestDigest:createHash('sha256').update(raw).digest('hex'),proof},now);reply.headers.set('cache-control','private, no-store');reply.headers.set('x-content-type-options','nosniff');reply.headers.set('referrer-policy','no-referrer');return new Response(new Uint8Array(reply.body),{status:200,headers:reply.headers})
    }catch{return fail(409)}
  }
}
