import {timingSafeEqual} from 'node:crypto'
import {signMfinDelivery,verifyMfinDelivery,type MfinEndpoint,type MfinSigningKey} from './authenticated-envelope'
import {callbackEndpoints} from './signed-transport'
import type {CasePollScope,CasePollStore,CasePollAck} from './callback-poll-store'
import {digestOpaque} from './capture-service'

export const pollPath='/api/mfin/internal/outbox-poll', ackPath='/api/mfin/internal/outbox-ack'
export const pollEndpoint=(path:string):MfinEndpoint=>({channel:'movil-outbox-poll-to-finser',path})
export const pollResponseEndpoint=(path:string):MfinEndpoint=>({channel:'finser-outbox-poll-to-movil',path})
const opaque=(v:unknown,prefix:string):v is string=>typeof v==='string'&&new RegExp('^MFIN-'+(prefix?prefix+'-':'')+'[a-f0-9]{32}$').test(v)
const fail=(status=409)=>Response.json({ok:false},{status,headers:{'cache-control':'no-store'}})
type PollRequest={requestRef:string;caseRef:string;consentRef:string}
type AckRequest=PollRequest&CasePollAck
function parse(value:unknown,ack:boolean):PollRequest|AckRequest|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null
  const v=value as Record<string,unknown>,keys=['requestRef','caseRef','consentRef',...(ack?['eventRef','payloadDigest','leaseRef']:[])]
  if(Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k))||!opaque(v.requestRef,'E')||!opaque(v.caseRef,'')||!opaque(v.consentRef,'C'))return null
  if(ack&&(!opaque(v.eventRef,'E')||typeof v.payloadDigest!=='string'||!/^[a-f0-9]{64}$/.test(v.payloadDigest)||typeof v.leaseRef!=='string'||!/^[a-f0-9]{32}$/.test(v.leaseRef)))return null
  return v as PollRequest|AckRequest
}
async function bounded(request:Request):Promise<Uint8Array|null>{
  if(!request.body||request.headers.get('content-type')!=='application/json')return null
  const reader=request.body.getReader(),chunks:Uint8Array[]=[];let size=0
  try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>4096)return null;chunks.push(part.value)}return Buffer.concat(chunks)}
  finally{await reader.cancel().catch(()=>{})}
}
/** Dedicated per-case pull mode. Only original immutable, authenticated callbacks are delivered. */
export function createCasePollHandler(config:{enabled?:boolean;origin:string;store:CasePollStore;
  resolveKey:(id:string)=>MfinSigningKey|null;responseKey:()=>MfinSigningKey|null;callbackSigningKey:()=>MfinSigningKey|null;
  authorize:(caseRef:string,consentRef:string)=>Promise<CasePollScope|null>;now?:()=>Date;leaseMs?:number}){
  const clock=config.now??(()=>new Date()),origin=new URL(config.origin)
  if(origin.protocol!=='https:'||origin.origin!==config.origin)throw Error('Origen institucional inválido.')
  return async(request:Request):Promise<Response>=>{
    if(config.enabled!==true)return fail(404)
    try{
      const url=new URL(request.url),path=url.pathname,isAck=path===ackPath
      if(request.method!=='POST'||url.origin!==origin.origin||url.search||url.hash||!isAck&&path!==pollPath)return fail(404)
      const raw=await bounded(request);if(!raw)return fail(401)
      let ingressKey:MfinSigningKey|null=null
      const proof=verifyMfinDelivery(pollEndpoint(path),{method:'POST',path,headers:request.headers,body:raw},(_channel,id)=>{
        ingressKey=config.resolveKey(id);return ingressKey
      },value=>parse(value,isAck),clock())
      if(!proof)return fail(401)
      const query=proof.payload,scope=await config.authorize(query.caseRef,query.consentRef)
      if(!scope||scope.caseRef!==query.caseRef||scope.consentRef!==query.consentRef)return fail(403)
      const responseKey=config.responseKey(),callbackKey=config.callbackSigningKey(),sourceKey=ingressKey as MfinSigningKey|null
      if(!responseKey||!callbackKey||!sourceKey||[responseKey,callbackKey,sourceKey].some(key=>key.secret.length!==32)||
        timingSafeEqual(responseKey.secret,callbackKey.secret)||timingSafeEqual(responseKey.secret,sourceKey.secret)||timingSafeEqual(callbackKey.secret,sourceKey.secret))return fail(503)
      let response:unknown
      if(isAck){const ack=query as AckRequest;if(!await config.store.ack(scope,ack,clock()))return fail();response={requestRef:query.requestRef,caseRef:query.caseRef,consentRef:query.consentRef,eventRef:ack.eventRef,payloadDigest:ack.payloadDigest,leaseRef:ack.leaseRef,status:'acknowledged'}}
      else{
        const lease=await config.store.claim(scope,clock(),config.leaseMs??60_000)
        if(!lease)response={requestRef:query.requestRef,caseRef:query.caseRef,consentRef:query.consentRef,status:'empty',lease:null}
        else{
          if(lease.payload.caseRef!==scope.caseRef||lease.payload.consentRef!==scope.consentRef||lease.payload.eventRef!==lease.eventRef||digestOpaque(lease.payload)!==lease.payloadDigest)return fail()
          const nested=signMfinDelivery(callbackEndpoints[lease.kind],callbackKey,lease.payload,clock())
          response={requestRef:query.requestRef,caseRef:query.caseRef,consentRef:query.consentRef,status:'leased',lease:{kind:lease.kind,ordinal:lease.ordinal,eventRef:lease.eventRef,payloadDigest:lease.payloadDigest,leaseRef:lease.leaseRef,expiresAt:lease.expiresAt,
            delivery:{headers:Object.fromEntries(nested.headers.entries()),body:Buffer.from(nested.body).toString('utf8')}}}
        }
      }
      const signed=signMfinDelivery(pollResponseEndpoint(path),responseKey,response,clock())
      signed.headers.set('cache-control','no-store')
      return new Response(new Uint8Array(signed.body),{status:200,headers:signed.headers})
    }catch{return fail()}
  }
}
