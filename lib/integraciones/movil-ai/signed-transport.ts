import {signMfinDelivery,type MfinChannel,type MfinEndpoint,type MfinSignedDelivery,type MfinSigningKey} from './authenticated-envelope'
import {digestOpaque,parseRiskResult,type Callback,type CaptureDelivery} from './capture-service'
import type {CallbackDeliveryStore} from './callback-store'
import type {ContinuationDelivery} from './continuation-service'

export type SigningKeyProvider=(channel:MfinChannel)=>MfinSigningKey|null
export interface SignedTransport {post(input:{origin:string;endpoint:MfinEndpoint;delivery:MfinSignedDelivery}):Promise<Response>}
export const callbackEndpoints={form:{channel:'finser-form-result-to-movil',path:'/api/mfin/finser-form'},consumption:{channel:'finser-form-result-to-movil',path:'/api/mfin/finser-capture'},result:{channel:'finser-form-result-to-movil',path:'/api/mfin/finser-result'}} as const satisfies Record<Callback['kind'],MfinEndpoint>
export const linkEndpoint={channel:'finser-link-to-conectamos',path:'/api/mfin/finser-link'} as const satisfies MfinEndpoint
export const continuationDeliveryEndpoint={channel:'finser-continuation-to-conectamos',path:'/api/mfin/finser-continuation'} as const satisfies MfinEndpoint
const unavailable=()=>new Error('La entrega financiera no está disponible.')
function validOrigin(value:string):string{const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw unavailable();return url.origin}
const ref=(value:unknown,kind:string)=>typeof value==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const utc=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const exact=(value:unknown,keys:string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
async function boundedReply(response:Response):Promise<unknown>{
  if(response.status!==200||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')||!response.body)throw unavailable()
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let bytes=0,body=''
  try{while(true){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.byteLength;if(bytes>4096)throw unavailable();body+=decoder.decode(chunk.value,{stream:true})}body+=decoder.decode();return JSON.parse(body)}finally{await reader.cancel().catch(()=>{})}
}
function callbackPayload(callback:Callback):boolean{
  const value=callback.payload as unknown as Record<string,unknown>;if(!ref(value.eventRef,'E')||!ref(value.caseRef,'')||!ref(value.consentRef,'C')||!ref(value.formRef,'F')||!utc(value.occurredAt))return false
  if(callback.kind==='form')return exact(value,['eventRef','caseRef','consentRef','formRef','occurredAt','expiresAt','deliveryRef','deliveryStatus'])&&ref(value.deliveryRef,'D')&&utc(value.expiresAt)&&['accepted','delivered'].includes(String(value.deliveryStatus))
  if(callback.kind==='consumption')return exact(value,['eventRef','caseRef','consentRef','formRef','expedientRef','occurredAt','evidenceDigest'])&&ref(value.expedientRef,'X')&&typeof value.evidenceDigest==='string'&&/^[a-f0-9]{64}$/.test(value.evidenceDigest)
  try{parseRiskResult(value);return true}catch{return false}
}

/** Private, one-time link delivery to CONECTAMOS. A failed/uncertain response is never retried here. */
export function createSignedCaptureDelivery(config:{enabled?:boolean;conectamosOrigin:string;finserOrigin:string;signingKey:SigningKeyProvider;transport:SignedTransport;clock?:()=>Date}):CaptureDelivery{
  const origin=validOrigin(config.conectamosOrigin),finser=validOrigin(config.finserOrigin),clock=config.clock??(()=>new Date())
  return {deliver:async input=>{
    const now=clock(),link=new URL(input.link),key=config.signingKey(linkEndpoint.channel)
    if(config.enabled!==true||!key||!exact(input,['caseRef','consentRef','formRef','link','expiresAt'])||!ref(input.caseRef,'')||!ref(input.consentRef,'C')||!ref(input.formRef,'F')||!utc(input.expiresAt)||Date.parse(input.expiresAt)<=now.getTime()||
      link.origin!==finser||link.pathname!=='/precalificacion/movil-ai'||link.search||link.username||link.password||!/^#[A-Za-z0-9_-]{43}$/.test(link.hash))throw unavailable()
    const delivery=signMfinDelivery(linkEndpoint,key,input,now),response=await boundedReply(await config.transport.post({origin,endpoint:linkEndpoint,delivery}))
    if(!exact(response,['deliveryRef','deliveryStatus'])||!ref(response.deliveryRef,'D')||!['accepted','sent','delivered','read'].includes(String(response.deliveryStatus)))throw unavailable()
    return {deliveryRef:response.deliveryRef as string,deliveryStatus:response.deliveryStatus==='read'||response.deliveryStatus==='delivered'?'delivered':'accepted'}
  }}
}

/** The continuation secret is disclosed only to the separately authenticated CONECTAMOS delivery boundary. */
export function createSignedContinuationDelivery(config:{enabled?:boolean;conectamosOrigin:string;finserOrigin:string;signingKey:SigningKeyProvider;transport:SignedTransport;clock?:()=>Date}):ContinuationDelivery{
  const origin=validOrigin(config.conectamosOrigin),finser=validOrigin(config.finserOrigin),clock=config.clock??(()=>new Date())
  return {deliver:async input=>{
    const now=clock(),key=config.signingKey(continuationDeliveryEndpoint.channel)
    if(config.enabled!==true||!key||!exact(input,['caseRef','consentRef','continuationRef','draftRef','link','expiresAt'])||!ref(input.caseRef,'')||!ref(input.consentRef,'C')||!ref(input.continuationRef,'N')||!ref(input.draftRef,'B')||!utc(input.expiresAt)||Date.parse(input.expiresAt)<=now.getTime()||Date.parse(input.expiresAt)>now.getTime()+20*60_000)throw unavailable()
    const link=new URL(input.link),token=link.hash.slice(1)
    if(link.origin!==finser||link.pathname!=='/precalificacion/movil-ai/continuar'||link.search||link.username||link.password||!/^#[A-Za-z0-9_-]{43}$/.test(link.hash)||Buffer.from(token,'base64url').toString('base64url')!==token)throw unavailable()
    const delivery=signMfinDelivery(continuationDeliveryEndpoint,key,input,now),response=await boundedReply(await config.transport.post({origin,endpoint:continuationDeliveryEndpoint,delivery}))
    if(!exact(response,['deliveryRef','deliveryStatus'])||!ref(response.deliveryRef,'D')||!['accepted','sent','delivered','read'].includes(String(response.deliveryStatus)))throw unavailable()
    return {deliveryRef:response.deliveryRef as string,deliveryStatus:response.deliveryStatus==='read'||response.deliveryStatus==='delivered'?'delivered':'accepted'}
  }}
}

export type CallbackPollStatus='disabled'|'idle'|'delivered'|'uncertain'|'retired'
/** Explicit, bounded dispatch. Retries preserve the immutable eventRef and payload, with a fresh transport signature. No scheduler is started here. */
export function createCallbackSender(config:{enabled?:boolean;movilOrigin:string;store:CallbackDeliveryStore;signingKey:SigningKeyProvider;transport:SignedTransport;
  authorize:(allyId:number,payload:Callback['payload'])=>Promise<boolean>;clock?:()=>Date;leaseMs?:number;retryDelayMs?:number;maxAttempts?:number}){
  const origin=validOrigin(config.movilOrigin),clock=config.clock??(()=>new Date()),leaseMs=config.leaseMs??30_000,retry=config.retryDelayMs??15_000,maxAttempts=config.maxAttempts??8
  if(!Number.isSafeInteger(leaseMs)||leaseMs<1000||leaseMs>300_000||!Number.isSafeInteger(retry)||retry<1000||retry>600_000||!Number.isSafeInteger(maxAttempts)||maxAttempts<1||maxAttempts>50)throw unavailable()
  async function pollOnce(allyId:number):Promise<CallbackPollStatus>{
    if(config.enabled!==true)return 'disabled'
    const key=config.signingKey('finser-form-result-to-movil');if(!key)return 'disabled'
    const lease=await config.store.claimNext(allyId,clock(),leaseMs);if(!lease)return 'idle'
    try{
      if(lease.payload.eventRef!==lease.eventRef||digestOpaque(lease.payload)!==lease.payloadDigest||!callbackPayload(lease)||!await config.authorize(lease.allyId,lease.payload))throw unavailable()
      const endpoint=callbackEndpoints[lease.kind],signed=signMfinDelivery(endpoint,key,lease.payload,clock())
      const response=await boundedReply(await config.transport.post({origin,endpoint,delivery:signed}))
      if(!exact(response,['ok'])||response.ok!==true)throw unavailable()
      if(!await config.store.confirm(lease,clock()))throw unavailable()
      return 'delivered'
    }catch{
      const retire=lease.attemptCount>=maxAttempts
      await config.store.uncertain(lease,new Date(clock().getTime()+retry*Math.min(lease.attemptCount,10)),retire)
      return retire?'retired':'uncertain'
    }
  }
  return {pollOnce}
}

/** Optional future real HTTPS adapter. Requires explicit fetch injection and pinned channel origins. */
export function createPinnedHttpsTransport(config:{enabled?:boolean;origins:Partial<Record<MfinChannel,string>>;fetcher?:typeof fetch}):SignedTransport{
  return {post:async input=>{
    if(config.enabled!==true||!config.fetcher||!config.origins[input.endpoint.channel]||validOrigin(config.origins[input.endpoint.channel]!)!==validOrigin(input.origin))throw unavailable()
    const url=new URL(input.endpoint.path,input.origin);if(url.origin!==input.origin||url.search||url.hash)throw unavailable()
    return config.fetcher(url,{method:'POST',headers:input.delivery.headers,body:input.delivery.body as BodyInit,redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10_000)})
  }}
}
