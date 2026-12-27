import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'

export const deliveryStatusPath='/api/mfin/delivery-status'
export const deliveryRequestChannel='movil-delivery-status-to-finser'
export const deliveryReceiptChannel='finser-delivery-status-to-movil'
type Channel=typeof deliveryRequestChannel|typeof deliveryReceiptChannel
export type DeliveryKey={id:string;secret:Uint8Array}
export type DeliveryBinding={caseRef:string;scopeRef:string;referralRef:string;planDigest:string}
export type DeliveryStatusRequest=DeliveryBinding&{version:1;requestRef:string}
export type DeliveryStatus='waiting-identity'|'waiting-enrollment'|'waiting-delivery'|'finalized'|'blocked'
export type DeliveryFacts={imeiConfirmed:boolean;identityVerified:boolean;historicalConsentVerified:boolean;contractSigned:boolean;enrollmentConfirmed:boolean;evidenceCount:number;deliveryConfirmed:boolean;creditFinalized:boolean;creditCheckPerformed:false}
export type DeliveryStatusReceipt=DeliveryBinding&DeliveryFacts&{version:1;requestRef:string;requestDigest:string;observedAt:string;status:DeliveryStatus;finalizationDigest:string|null;evidenceDigest:string}

/** The trusted FINSER source owns the proof. Its readings are server-only.
 *  Each positive fact has an independently verified, opaque proof digest;
 *  a UI checkbox, customer assertion or field presence alone is insufficient. */
export type OfficialDeliveryRead={binding:DeliveryBinding;source:'institutional-verified';observedAt:string;facts:DeliveryFacts;
  proofs:{imei:string|null;identity:string|null;historicalConsent:string|null;contract:string|null;enrollment:string|null;evidence:string|null;delivery:string|null;finalization:string|null};blocked:boolean}
export type OfficialDeliverySource={read(binding:DeliveryBinding,now:Date):Promise<OfficialDeliveryRead|null>}
type ProviderConfig={binding:DeliveryBinding;expiresAt:string;incoming:DeliveryKey;outgoing:DeliveryKey;origin:string}

const fields=['caseRef','scopeRef','referralRef','planDigest'] as const
const requestFields=['version','requestRef',...fields]
const factFields=['imeiConfirmed','identityVerified','historicalConsentVerified','contractSigned','enrollmentConfirmed','evidenceCount','deliveryConfirmed','creditFinalized','creditCheckPerformed'] as const
const proofFields=['imei','identity','historicalConsent','contract','enrollment','evidence','delivery','finalization'] as const
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const ref=(kind:string,v:unknown):v is string=>typeof v==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(v)
const safeId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v)
const utc=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const sha=(v:Uint8Array|string)=>createHash('sha256').update(v).digest('hex')
const sameHash=(a:unknown,b:unknown)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'))
const keyOK=(k:DeliveryKey)=>safeId(k?.id)&&k.secret instanceof Uint8Array&&k.secret.byteLength===32&&!Buffer.from(k.secret).every(v=>v===0)
const fresh=(at:string,now:Date)=>Date.parse(at)>=now.getTime()-90_000&&Date.parse(at)<=now.getTime()+2_000
const headers={'Cache-Control':'private, no-store, max-age=0','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'}
const deny=(status:number)=>Response.json({status:'unavailable'},{status,headers})
const emptyFacts=():DeliveryFacts=>({imeiConfirmed:false,identityVerified:false,historicalConsentVerified:false,contractSigned:false,enrollmentConfirmed:false,evidenceCount:0,deliveryConfirmed:false,creditFinalized:false,creditCheckPerformed:false})

export function validDeliveryBinding(value:unknown):value is DeliveryBinding{
  return exact(value,fields)&&ref('',value.caseRef)&&ref('V',value.scopeRef)&&typeof value.referralRef==='string'&&/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(value.referralRef)&&hex(value.planDigest)
}
function sameBinding(a:DeliveryBinding,b:DeliveryBinding){return fields.every(field=>a[field]===b[field])}
export function parseDeliveryRequest(value:unknown,binding:DeliveryBinding):DeliveryStatusRequest|null{
  if(!exact(value,requestFields)||value.version!==1||!ref('E',value.requestRef))return null
  const request=value as DeliveryStatusRequest
  return validDeliveryBinding(Object.fromEntries(fields.map(k=>[k,request[k]])))&&sameBinding(request,binding)?request:null
}

const signature=(channel:Channel,key:DeliveryKey,timestamp:string,nonce:string,body:Uint8Array)=>createHmac('sha256',key.secret).update(['mfin-delivery-v1','POST',deliveryStatusPath,channel,key.id,timestamp,nonce,sha(body)].join('\n')).digest('hex')
export function signDeliveryStatus(channel:Channel,key:DeliveryKey,value:unknown,now:Date,nonce=randomBytes(16).toString('hex')){
  if(!keyOK(key)||!Number.isFinite(now.getTime())||!/^[a-f0-9]{32}$/.test(nonce))throw Error('Transporte de estado no disponible.')
  const body=Buffer.from(JSON.stringify(value),'utf8'),timestamp=now.toISOString()
  if(body.length>8192)throw Error('Transporte de estado no disponible.')
  return {body,headers:new Headers({'content-type':'application/json','x-mfin-channel':channel,'x-mfin-key-id':key.id,'x-mfin-timestamp':timestamp,'x-mfin-nonce':nonce,'x-mfin-signature':signature(channel,key,timestamp,nonce,body)})}
}
function authenticate(key:DeliveryKey,request:Request,body:Uint8Array,now:Date):unknown|null{
  const h=request.headers,timestamp=h.get('x-mfin-timestamp'),nonce=h.get('x-mfin-nonce')??'',tag=h.get('x-mfin-signature')
  if(h.get('x-mfin-channel')!==deliveryRequestChannel||h.get('x-mfin-key-id')!==key.id||!utc(timestamp)||!fresh(timestamp,now)||!/^[a-f0-9]{32}$/.test(nonce)||!sameHash(tag,signature(deliveryRequestChannel,key,timestamp,nonce,body)))return null
  try{return JSON.parse(Buffer.from(body).toString('utf8'))}catch{return null}
}
async function readBody(request:Request):Promise<Uint8Array|null>{
  if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return null
  if(request.headers.has('authorization')||request.headers.has('cookie')||request.headers.has('proxy-authorization')||!request.body)return null
  const length=request.headers.get('content-length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>4096))return null
  const reader=request.body.getReader(),chunks:Uint8Array[]=[];let count=0
  try{for(;;){const part=await reader.read();if(part.done)break;count+=part.value.byteLength;if(count>4096){await reader.cancel();return null}chunks.push(part.value)}return Buffer.concat(chunks)}catch{return null}finally{reader.releaseLock()}
}

function deriveStatus(read:OfficialDeliveryRead):DeliveryStatus{
  const f=read.facts
  if(read.blocked)return 'blocked'
  // Internal delivery coordination may use authentic current identity and
  // signature, independently from the historical act. The missing historic
  // proof always blocks a final receipt, even if the official credit exists.
  if(!f.imeiConfirmed||!f.identityVerified||!f.contractSigned)return 'waiting-identity'
  if(!f.enrollmentConfirmed)return 'waiting-enrollment'
  if(!f.deliveryConfirmed||!f.creditFinalized)return 'waiting-delivery'
  if(!f.historicalConsentVerified)return 'blocked'
  return 'finalized'
}
function validSource(read:unknown,binding:DeliveryBinding,now:Date):read is OfficialDeliveryRead{
  if(!exact(read,['binding','source','observedAt','facts','proofs','blocked'])||!validDeliveryBinding(read.binding)||!sameBinding(read.binding,binding)||read.source!=='institutional-verified'||!utc(read.observedAt)||!fresh(read.observedAt,now)||Date.parse(read.observedAt)>now.getTime()||typeof read.blocked!=='boolean'||!exact(read.facts,factFields)||!exact(read.proofs,proofFields))return false
  const f=read.facts as DeliveryFacts,p=read.proofs as OfficialDeliveryRead['proofs']
  if(factFields.some(k=>k!=='evidenceCount'&&typeof f[k]!=='boolean')||f.creditCheckPerformed!==false||!Number.isSafeInteger(f.evidenceCount)||f.evidenceCount<0||f.evidenceCount>5)return false
  const pairs:[boolean,string|null][]=[[f.imeiConfirmed,p.imei],[f.identityVerified,p.identity],[f.historicalConsentVerified,p.historicalConsent],[f.contractSigned,p.contract],[f.enrollmentConfirmed,p.enrollment],[f.evidenceCount>0,p.evidence],[f.deliveryConfirmed,p.delivery],[f.creditFinalized,p.finalization]]
  if(pairs.some(([done,digest])=>done?!hex(digest):digest!==null))return false
  if((f.contractSigned&&(!f.imeiConfirmed||!f.identityVerified))||(f.enrollmentConfirmed&&(!f.imeiConfirmed||!f.identityVerified||!f.contractSigned))||(f.evidenceCount>0&&!f.enrollmentConfirmed)||(f.deliveryConfirmed&&(!f.enrollmentConfirmed||f.evidenceCount!==5))||(f.creditFinalized&&!f.deliveryConfirmed))return false
  return true
}
function publicReceipt(request:DeliveryStatusRequest,requestDigest:string,read:OfficialDeliveryRead|null,observed:Date,key:DeliveryKey):DeliveryStatusReceipt{
  const status=read?deriveStatus(read):'blocked'
  // A blocked read exposes no positive state permitting commercial action.
  // This also prevents contradictory or incomplete authority from creating a
  // terminal receipt while preserving an auditable failure status.
  const facts=status==='blocked'?emptyFacts():read!.facts
  const finalizationDigest=status==='finalized'?read!.proofs.finalization:null
  const result={version:1 as const,requestRef:request.requestRef,caseRef:request.caseRef,scopeRef:request.scopeRef,referralRef:request.referralRef,planDigest:request.planDigest,requestDigest,observedAt:observed.toISOString(),status,...facts,finalizationDigest}
  const evidenceDigest=createHmac('sha256',key.secret).update('finser-delivery-status-evidence-v1\n'+JSON.stringify({result,source:status==='blocked'?null:read!.proofs}),'utf8').digest('hex')
  return {...result,evidenceDigest}
}

/** The handler has no financial mutation, credit check, delivery send or
 *  enrollment operations. Uninstalled or unapproved source is disabled. */
export function createDeliveryStatusHandler(options:{configuration:ProviderConfig|null;source?:OfficialDeliverySource;clock?:()=>Date}){
  const config=options.configuration,clock=options.clock??(()=>new Date())
  return async(request:Request):Promise<Response>=>{
    const now=clock()
    if(!config||!options.source||!validDeliveryBinding(config.binding)||!utc(config.expiresAt)||!keyOK(config.incoming)||!keyOK(config.outgoing)||config.incoming.id===config.outgoing.id||Buffer.from(config.incoming.secret).equals(Buffer.from(config.outgoing.secret))||!Number.isFinite(now.getTime())||Date.parse(config.expiresAt)<=now.getTime())return deny(503)
    const u=new URL(request.url),host=request.headers.get('host'),forwarded=request.headers.get('x-forwarded-host'),proto=request.headers.get('x-forwarded-proto')
    const expected=new URL(config.origin)
    if(request.method!=='POST'||u.pathname!==deliveryStatusPath||u.search||u.hash||u.username||u.password||!(u.origin===expected.origin||host===expected.host&&proto==='https')||host!==null&&host!==expected.host||forwarded!==null&&forwarded!==expected.host||proto!==null&&proto!=='https')return deny(404)
    const body=await readBody(request);if(!body)return deny(401)
    const payload=parseDeliveryRequest(authenticate(config.incoming,request,body,now),config.binding)
    if(!payload)return deny(401)
    try{
      const official=await options.source.read(config.binding,now),observed=clock()
      if(!Number.isFinite(observed.getTime())||observed.getTime()<now.getTime()||observed.getTime()-now.getTime()>90_000||Date.parse(config.expiresAt)<=observed.getTime())return deny(503)
      const receipt=publicReceipt(payload,sha(body),validSource(official,config.binding,observed)?official:null,observed,config.outgoing)
      const signed=signDeliveryStatus(deliveryReceiptChannel,config.outgoing,receipt,observed)
      for(const [name,value] of Object.entries(headers))signed.headers.set(name,value)
      return new Response(new Uint8Array(signed.body),{status:200,headers:signed.headers})
    }catch{return deny(503)}
  }
}

/** Runtime composition is explicitly off until an institutional source is
 *  installed. New keys are dedicated and require separate approval. */
export function createDeliveryStatusRuntime(env:Record<string,string|undefined>,source?:OfficialDeliverySource,clock=()=>new Date()){
  let configuration:ProviderConfig|null=null
  if(env.FINSER_MFIN_DELIVERY_STATUS_ENABLED==='true'&&source){
    try{
      const binding:unknown=JSON.parse(env.FINSER_MFIN_DELIVERY_STATUS_BINDING_JSON??'null'),keys:unknown=JSON.parse(env.FINSER_MFIN_DELIVERY_STATUS_KEYS_JSON??'null'),expiresAt=env.FINSER_MFIN_DELIVERY_STATUS_EXPIRES_AT
      const parse=(value:unknown):DeliveryKey|null=>{if(!exact(value,['id','secret'])||!safeId(value.id)||typeof value.secret!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(value.secret))return null;const secret=Buffer.from(value.secret,'base64url'),k={id:value.id,secret};return secret.toString('base64url')===value.secret&&keyOK(k)?k:null}
      if(validDeliveryBinding(binding)&&exact(keys,[deliveryRequestChannel,deliveryReceiptChannel])&&utc(expiresAt)){
        const incoming=parse(keys[deliveryRequestChannel]),outgoing=parse(keys[deliveryReceiptChannel])
        if(incoming&&outgoing&&incoming.id!==outgoing.id&&!Buffer.from(incoming.secret).equals(Buffer.from(outgoing.secret)))configuration={binding,expiresAt,incoming,outgoing,origin:'https://finserpay.com'}
      }
    }catch{/* default disabled */}
  }
  return createDeliveryStatusHandler({configuration,source,clock})
}
