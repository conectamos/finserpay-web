import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { FixtureError, fixtureScope, parseFixtureProvision, type FinserFlowFixtureService } from './finser-flow-fixture-service'
import { fixtureKey } from '../scripts/movil-ai-mfin/fixture-flow-config.mjs'

export const fixtureInstitutionPaths={provision:'/api/mfin/flow-fixture/provision',status:'/api/mfin/flow-fixture/status'} as const
export const fixtureInstitutionChannels={
  provision:'lab-flow-fixture-provision-to-finser',provisionReceipt:'finser-flow-fixture-provision-to-conectamos',
  status:'lab-flow-fixture-status-to-finser',statusReceipt:'finser-flow-fixture-status-to-conectamos',
} as const
type Operation=keyof typeof fixtureInstitutionPaths
type Channel=typeof fixtureInstitutionChannels[keyof typeof fixtureInstitutionChannels]
export type FixtureEnvelopeKey={channel:Channel;id:string;key:Buffer}
const MAX=16_384
const keyPattern=/^[A-Za-z0-9_-]{1,64}$/
function mac(path:string,key:FixtureEnvelopeKey,timestamp:string,nonce:string,body:Uint8Array){
  return createHmac('sha256',key.key).update(['mfin-delivery-v1','POST',path,key.channel,key.id,timestamp,nonce,createHash('sha256').update(body).digest('hex')].join('\n')).digest('base64url')
}
function canonicalEncoded(value:string,size:number){const decoded=Buffer.from(value,'base64url');return decoded.length===size&&decoded.toString('base64url')===value}
export function signFixtureEnvelope(path:string,key:FixtureEnvelopeKey,payload:unknown,now=new Date(),nonce=randomBytes(16).toString('base64url')){
  const body=Buffer.from(JSON.stringify(payload)),timestamp=now.toISOString()
  if(!keyPattern.test(key.id)||key.key.length!==32||body.length>MAX||!canonicalEncoded(nonce,16))throw Error('Fixture signed envelope invalid')
  const headers=new Headers({'content-type':'application/json','x-mfin-channel':key.channel,'x-mfin-key-id':key.id,'x-mfin-timestamp':timestamp,'x-mfin-nonce':nonce,'x-mfin-signature':mac(path,key,timestamp,nonce,body)})
  return {body,headers}
}
export function verifyFixtureEnvelope(path:string,key:FixtureEnvelopeKey,headers:Headers,body:Uint8Array,now=new Date()):unknown|null{
  const id=headers.get('x-mfin-key-id'),timestamp=headers.get('x-mfin-timestamp'),nonce=headers.get('x-mfin-nonce'),signature=headers.get('x-mfin-signature')
  if(headers.get('content-type')!=='application/json'||headers.get('x-mfin-channel')!==key.channel||id!==key.id||!timestamp||!nonce||!signature||body.length<2||body.length>MAX||!keyPattern.test(key.id)||key.key.length!==32||
      !canonicalEncoded(nonce,16)||!canonicalEncoded(signature,32)||!Number.isFinite(now.getTime()))return null
  try{
    const time=Date.parse(timestamp)
    if(!Number.isFinite(time)||new Date(time).toISOString()!==timestamp||Math.abs(now.getTime()-time)>5*60_000)return null
    if(!timingSafeEqual(Buffer.from(signature,'base64url'),Buffer.from(mac(path,key,timestamp,nonce,body),'base64url')))return null
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body),payload:unknown=JSON.parse(raw)
    if(JSON.stringify(payload)!==raw)return null
    return payload
  }catch{return null}
}
const secureHeaders={'cache-control':'private, no-store, max-age=0','referrer-policy':'no-referrer','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow'}
export function fixtureRequestOrigin(request:Request,path:string){
  try{
    const url=new URL(request.url),host=request.headers.get('host'),forwardedHost=request.headers.get('x-forwarded-host'),proto=request.headers.get('x-forwarded-proto')
    if(request.method!=='POST'||url.pathname!==path||url.search||url.hash||url.username||url.password||
      (host!==null&&host!=='finserpay.com')||(forwardedHost!==null&&forwardedHost!=='finserpay.com')||(proto!==null&&proto!=='https'))return false
    if(url.origin==='https://finserpay.com')return true

    // Next standalone constructs the URL from its own listener and the
    // forwarded protocol after Railway terminates TLS. Neither an arbitrary
    // internal hostname nor a proxy header alone proves the public origin.
    const listenerHost=process.env.HOSTNAME??'0.0.0.0',listenerPort=process.env.PORT??'3000'
    if(!/^[A-Za-z0-9.-]+$/.test(listenerHost)||!/^[1-9][0-9]{0,4}$/.test(listenerPort)||Number(listenerPort)>65535)return false
    return (url.protocol==='http:'||url.protocol==='https:')&&url.hostname===listenerHost.toLowerCase()&&url.port===listenerPort&&
      host==='finserpay.com'&&proto==='https'
  }catch{return false}
}
export async function readFixtureBody(request:Request){
  const length=request.headers.get('content-length'),encoding=request.headers.get('content-encoding')
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX)||encoding!==null&&encoding!=='identity')throw Error('Fixture request invalid')
  const reader=request.body?.getReader()
  if(!reader)throw Error('Fixture request invalid')
  const chunks:Uint8Array[]=[],limit=MAX;let size=0
  try{while(true){const entry=await reader.read();if(entry.done)break;size+=entry.value.length;if(size>limit){await reader.cancel();throw Error('Fixture request invalid')}chunks.push(entry.value)}}finally{reader.releaseLock()}
  return Buffer.concat(chunks)
}
const deny=(status:number)=>new Response(null,{status,headers:secureHeaders})
export function createFixtureInstitutionHandler(options:{operation:Operation;keys:{request:FixtureEnvelopeKey;receipt:FixtureEnvelopeKey}|null;getService:()=>Promise<FinserFlowFixtureService|null>;clock?:()=>Date}){
  return async (request:Request)=>{
    const path=fixtureInstitutionPaths[options.operation],keys=options.keys,clock=options.clock??(()=>new Date())
    if(!keys||!fixtureRequestOrigin(request,path))return deny(404)
    try{
      const payload=verifyFixtureEnvelope(path,keys.request,request.headers,await readFixtureBody(request),clock())
      if(!payload)return deny(403)
      const input=options.operation==='provision'?parseFixtureProvision(payload):fixtureScope(payload)
      const service=await options.getService()
      if(!service)return deny(404)
      const result=options.operation==='provision'?await service.launch(input):await service.status(input)
      const signed=signFixtureEnvelope(path,keys.receipt,result,clock())
      for(const [key,value] of Object.entries(secureHeaders))signed.headers.set(key,value)
      return new Response(signed.body as BodyInit,{status:200,headers:signed.headers})
    }catch(error){return deny(error instanceof FixtureError?409:400)}
  }
}
export function parseFixtureInstitutionKeys(operation:Operation,env:Record<string,string|undefined>){
  if(env.FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED!=='true'||env.FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_APPROVED!=='true'||env.FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_INSTITUTION_ENABLED!=='true')return null
  const prefix='FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_'
  const channels=[fixtureInstitutionChannels.provision,fixtureInstitutionChannels.provisionReceipt,fixtureInstitutionChannels.status,fixtureInstitutionChannels.statusReceipt]
  const names=['PROVISION_REQUEST','PROVISION_RECEIPT','STATUS_REQUEST','STATUS_RECEIPT']
  const keys:FixtureEnvelopeKey[]=[]
  for(let i=0;i<names.length;i++){
    const id=env[prefix+names[i]+'_KEY_ID'],raw=env[prefix+names[i]+'_KEY']
    const key=fixtureKey(raw)
    if(!id||!keyPattern.test(id)||!key)return null
    keys.push({channel:channels[i],id,key})
  }
  if(new Set(keys.map(entry=>entry.id)).size!==4||new Set(keys.map(entry=>entry.key.toString('hex'))).size!==4)return null
  return operation==='provision'?{request:keys[0],receipt:keys[1]}:{request:keys[2],receipt:keys[3]}
}
