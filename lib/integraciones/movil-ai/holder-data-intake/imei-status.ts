import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { parseArchiveInstitutionConfiguration, createArchiveCaseReader } from '../consent-archive/consent-archive-server-config'
import type { InstitutionEnvironment, InstitutionPoolFactory } from '../institutional-server-config'
import type { SqlPool } from '../postgres-store'
import { boundedJsonBody } from './transport'

export const holderImeiStatusPath='/api/mfin/holder-imei-status'
export const holderImeiRequestChannel='movil-holder-imei-status-to-finser'
export const holderImeiReceiptChannel='finser-holder-imei-status-to-movil'
const channels=[holderImeiRequestChannel,holderImeiReceiptChannel] as const
type Channel=typeof channels[number]
type Key={id:string;secret:Uint8Array}
const anchorExpiry='2027-01-01T20:30:31.036Z'
const priorReviewDomain='finser-holder-data-review-v1'
const resolutionDomain='finser-holder-data-date-resolution-v1'
const unavailable=()=>Error('Consulta de estado IMEI no disponible.')
const headers={'Cache-Control':'private, no-store, max-age=0','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'}
const deny=(status:number)=>Response.json({status:'unavailable'},{status,headers})
const disabledFlags=['FINSER_MFIN_CAPTURE_ENABLED','FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED','FINSER_MFIN_VERIFIED_RESULTS_ENABLED','FINSER_MFIN_CALLBACKS_ENABLED','FINSER_MFIN_OUTBOX_POLL_ENABLED','FINSER_MOVIL_CONTINUATION_ENABLED','FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED','FINSER_MFIN_PREEXISTING_RETURN_ENABLED','FINSER_MFIN_PREEXISTING_QUOTE_ENABLED','FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED','FINSER_MFIN_HOLDER_DATA_REVIEW_EXECUTE_ENABLED','FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_EXECUTE_ENABLED']
const ref=(kind:string,v:unknown):v is string=>typeof v==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(v)
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const utc=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
const keyId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v)
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
export const canonicalImeiJson=(v:unknown):string=>Array.isArray(v)?'['+v.map(canonicalImeiJson).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,value])=>JSON.stringify(k)+':'+canonicalImeiJson(value)).join(',')+'}':JSON.stringify(v)
const sha=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex')
const hmac=(key:Key,domain:string,v:unknown)=>createHmac('sha256',key.secret).update(`${domain}\n${canonicalImeiJson(v)}`,'utf8').digest('hex')
const equalHash=(a:unknown,b:unknown)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'))
const validKey=(v:unknown):Key|null=>{
  if(!exact(v,['id','secret'])||!keyId(v.id)||typeof v.secret!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v.secret))return null
  const bytes=Buffer.from(v.secret,'base64url')
  return bytes.byteLength===32&&bytes.toString('base64url')===v.secret&&!bytes.every(x=>x===0)?{id:v.id,secret:bytes}:null
}
const bindingKeys=['caseRef','scopeRef','actorRef','referralRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','holderStatusDigest'] as const
const requestKeys=['version','requestRef',...bindingKeys,'quoteDigest','device','price','initial','installments','paymentPerInstallment','acceptedAt','quoteObservedAt'] as const
export type HolderImeiStatusRequest={version:1;requestRef:string;caseRef:string;scopeRef:string;actorRef:string;referralRef:string;consentRef:string;consentEventRef:string;
  authorizationDigest:string;archiveRef:string;archiveSubmissionDigest:string;holderStatusDigest:string;quoteDigest:string;device:'iPhone 13 128GB';price:2200000;initial:500000;
  installments:37;paymentPerInstallment:90850;acceptedAt:string;quoteObservedAt:string}
export type HolderImeiStatusReceipt={version:1;requestRef:string;caseRef:string;scopeRef:string;requestDigest:string;quoteDigest:string;
  status:'waiting-imei'|'imei-confirmed'|'blocked';imeiConfirmed:boolean;identityVerified:false;historicalConsentVerified:false;creditCheckPerformed:false;observedAt:string;evidenceDigest:string}
type Binding=Pick<HolderImeiStatusRequest,typeof bindingKeys[number]>
type Configuration={binding:Binding;operatorKeyId:string;operatorFingerprint:string;incoming:Key;outgoing:Key;statusKey:Key;expiresAt:string;runtime:NonNullable<ReturnType<typeof parseArchiveInstitutionConfiguration>>['runtime']}
export const quoteDigestFor=(p:Pick<HolderImeiStatusRequest,'device'|'price'|'initial'|'installments'|'paymentPerInstallment'|'acceptedAt'|'quoteObservedAt'>)=>sha(canonicalImeiJson({device:p.device,price:p.price,initial:p.initial,installments:p.installments,paymentPerInstallment:p.paymentPerInstallment,acceptedAt:p.acceptedAt,quoteObservedAt:p.quoteObservedAt}))

export function parseHolderImeiRequest(v:unknown,b:Binding):HolderImeiStatusRequest|null{
  if(!exact(v,requestKeys)||v.version!==1||!ref('E',v.requestRef)||bindingKeys.some(k=>v[k]!==b[k])||!hex(v.quoteDigest)||
    v.device!=='iPhone 13 128GB'||v.price!==2200000||v.initial!==500000||v.installments!==37||v.paymentPerInstallment!==90850||
    v.acceptedAt!=='2026-12-27T04:35:44.000Z'||v.quoteObservedAt!=='2026-12-27T04:33:18.000Z')return null
  const p=v as HolderImeiStatusRequest
  return equalHash(quoteDigestFor(p),p.quoteDigest)?p:null
}

export function parseHolderImeiConfiguration(env:InstitutionEnvironment,now:Date):Configuration|null{
  if(env.FINSER_MFIN_HOLDER_IMEI_STATUS_ENABLED!=='true'||!Number.isFinite(now.getTime())||disabledFlags.some(name=>![undefined,'','false'].includes(env[name])))return null
  try{
    const archive=parseArchiveInstitutionConfiguration(env,'institutional',now)
    const expiresAt=env.FINSER_MFIN_HOLDER_IMEI_STATUS_EXPIRES_AT
    if(!archive||!utc(expiresAt)||Date.parse(expiresAt)>Date.parse(anchorExpiry)||Date.parse(expiresAt)<=now.getTime())return null
    const b=JSON.parse(env.FINSER_MFIN_HOLDER_DATA_REVIEW_BINDING_JSON??'null') as Record<string,unknown>
    if(!b||!ref('',b.caseRef)||!ref('V',b.scopeRef)||!ref('O',b.actorRef)||typeof b.referralRef!=='string'||!/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(b.referralRef)||!ref('C',b.consentRef)||!ref('E',b.consentEventRef)||!hex(b.authorizationDigest)||!ref('E',b.archiveRef)||!hex(b.archiveSubmissionDigest)||!hex(b.holderStatusDigest)||
      b.caseRef!==archive.approved.caseRef||b.scopeRef!==archive.approved.scopeRef||b.actorRef!==archive.approved.actorRef||b.referralRef!==archive.approved.referralRef||b.consentRef!==env.FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF||b.consentEventRef!==env.FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF)return null
    const raw:unknown=JSON.parse(env.FINSER_MFIN_HOLDER_IMEI_STATUS_KEYS_JSON??'null')
    if(!exact(raw,channels))return null
    const incoming=validKey(raw[holderImeiRequestChannel]),outgoing=validKey(raw[holderImeiReceiptChannel])
    const oldKeys=JSON.parse(env.FINSER_MFIN_HOLDER_DATA_KEYS_JSON??'null') as Record<string,unknown>|null
    const statusKey=validKey(oldKeys?.['finser-holder-data-status-to-movil'])
    if(!incoming||!outgoing||!statusKey||incoming.id===outgoing.id||Buffer.from(incoming.secret).equals(Buffer.from(outgoing.secret)))return null
    const prior:unknown[]=[...Object.values(oldKeys??{}),archive.transportKey]
    if(env.FINSER_MFIN_CHANNEL_KEYS_JSON)prior.push(...Object.values(JSON.parse(env.FINSER_MFIN_CHANNEL_KEYS_JSON)))
    const reservedSecrets=[env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY,env.FINSER_MFIN_REFERENCE_SECRET,env.FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY,env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY,env.FINSER_MFIN_HOLDER_DATA_TOKEN_KEY]
    if(env.FINSER_MFIN_VAULT_KEYS_JSON)reservedSecrets.push(...Object.values(JSON.parse(env.FINSER_MFIN_VAULT_KEYS_JSON).keys) as string[])
    for(const fresh of [incoming,outgoing]){
      const encoded=Buffer.from(fresh.secret).toString('base64url')
      if(reservedSecrets.includes(encoded)||[env.FINSER_MFIN_ARCHIVE_ORIGIN_ISSUER_KEY_ID,env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY_ID,archive.approved.operatorKeyId].includes(fresh.id))return null
      for(const item of prior){if(item&&typeof item==='object'&&'id' in item&&item.id===fresh.id)return null;const known=validKey(item);if(known&&Buffer.from(fresh.secret).equals(Buffer.from(known.secret)))return null}
    }
    return {binding:Object.fromEntries(bindingKeys.map(k=>[k,b[k]])) as Binding,operatorKeyId:archive.approved.operatorKeyId,operatorFingerprint:archive.approved.operatorFingerprint,incoming,outgoing,statusKey,expiresAt,runtime:archive.runtime}
  }catch{return null}
}

const signature=(channel:Channel,key:Key,timestamp:string,nonce:string,body:Uint8Array)=>createHmac('sha256',key.secret).update(['mfin-delivery-v1','POST',holderImeiStatusPath,channel,key.id,timestamp,nonce,sha(body)].join('\n')).digest('hex')
export function signHolderImeiDelivery(channel:Channel,key:Key,payload:unknown,now:Date,nonce=randomBytes(16).toString('hex')){
  const body=Buffer.from(JSON.stringify(payload),'utf8'),timestamp=now.toISOString()
  return {body,headers:new Headers({'content-type':'application/json','x-mfin-channel':channel,'x-mfin-key-id':key.id,'x-mfin-timestamp':timestamp,'x-mfin-nonce':nonce,'x-mfin-signature':signature(channel,key,timestamp,nonce,body)})}
}
function authenticatedRequest(key:Key,body:Uint8Array,request:Request,now:Date){
  const tag=request.headers.get('x-mfin-signature'),timestamp=request.headers.get('x-mfin-timestamp'),nonce=request.headers.get('x-mfin-nonce')??''
  if(request.headers.get('x-mfin-channel')!==holderImeiRequestChannel||request.headers.get('x-mfin-key-id')!==key.id||!utc(timestamp)||Math.abs(Date.parse(timestamp)-now.getTime())>90_000||!/^([a-f0-9]{32})$/.test(nonce)||!equalHash(tag,signature(holderImeiRequestChannel,key,timestamp,nonce,body)))return null
  try{const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body),decoded:unknown=JSON.parse(raw);return JSON.stringify(decoded)===raw?decoded:null}catch{return null}
}

const sourceKeys=['status','imeiConfirmed','confirmationAt','draftUpdatedAt','resolutionReceipt','assessmentBinding'] as const
export function verifyImeiSource(source:unknown,p:HolderImeiStatusRequest,statusKey:Key,now:Date):{status:HolderImeiStatusReceipt['status'];imeiConfirmed:boolean;sourceDigest:string}|null{
  if(!exact(source,sourceKeys)||!['waiting-imei','imei-confirmed','blocked'].includes(String(source.status))||typeof source.imeiConfirmed!=='boolean'||source.imeiConfirmed!==(source.status==='imei-confirmed')||!utc(source.draftUpdatedAt)||Date.parse(source.draftUpdatedAt)>now.getTime())return null
  if(source.imeiConfirmed?(!utc(source.confirmationAt)||Date.parse(source.confirmationAt)<Date.parse(p.acceptedAt)||Date.parse(source.confirmationAt)>now.getTime()):source.confirmationAt!==null)return null
  const receipt=source.resolutionReceipt
  if(!exact(receipt,['payload','keyId','signature'])||receipt.keyId!==statusKey.id||!equalHash(receipt.signature,hmac(statusKey,resolutionDomain,receipt.payload)))return null
  const q=receipt.payload
  if(!q||typeof q!=='object'||!('source' in q)||q.source!==resolutionDomain||!('status' in q)||q.status!=='imported'||!('newCreditCheck' in q)||q.newCreditCheck!==false||!('historicalConsentVerified' in q)||q.historicalConsentVerified!==false||!('identityVerified' in q)||q.identityVerified!==false)return null
  const old=q as Record<string,unknown>
  if(['caseRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','holderStatusDigest'].some(k=>old[k]!==p[k as keyof HolderImeiStatusRequest])||!equalHash(old.assessmentDigest,hmac(statusKey,`${priorReviewDomain}:assessment`,source.assessmentBinding))||!utc(old.observedAt)||Date.parse(source.draftUpdatedAt)<Date.parse(old.observedAt))return null
  return {status:source.status as HolderImeiStatusReceipt['status'],imeiConfirmed:source.imeiConfirmed,sourceDigest:hmac(statusKey,'finser-holder-imei-source-v1',{assessmentDigest:old.assessmentDigest,draftUpdatedAt:source.draftUpdatedAt,confirmationAt:source.confirmationAt,oldReceiptSignature:receipt.signature,status:source.status})}
}

export function createImeiStatusHandler(options:{configuration:Configuration|null;pool?:SqlPool;clock?:()=>Date}){
  const config=options.configuration,now=options.clock??(()=>new Date())
  return async function POST(request:Request):Promise<Response>{
    if(!config||!options.pool||now().getTime()>=Date.parse(config.expiresAt))return deny(503)
    const url=new URL(request.url),host=request.headers.get('host'),forwardedHost=request.headers.get('x-forwarded-host'),proto=request.headers.get('x-forwarded-proto')
    if(request.method!=='POST'||url.pathname!==holderImeiStatusPath||url.search||url.hash||url.username||url.password||!(url.origin==='https://finserpay.com'||host==='finserpay.com'&&proto==='https')||host!==null&&host!=='finserpay.com'||forwardedHost!==null&&forwardedHost!=='finserpay.com'||proto!==null&&proto!=='https')return deny(404)
    const body=await boundedJsonBody(request,4096);if(!body)return deny(401)
    const payload=parseHolderImeiRequest(authenticatedRequest(config.incoming,body,request,now()),config.binding)
    if(!payload)return deny(401)
    try{
      const client=await options.pool.connect();let read:unknown
      try{
        await client.query('BEGIN READ ONLY')
        try{
          const result=await client.query<{value:unknown}>('SELECT finser_movil_capture.read_c02_holder_imei_status($1::jsonb,$2,$3) AS value',[JSON.stringify(payload),config.operatorKeyId,config.operatorFingerprint])
          if(result.rows.length!==1)throw unavailable();read=result.rows[0].value
          await client.query('COMMIT')
        }catch{await client.query('ROLLBACK').catch(()=>{});throw unavailable()}
      }finally{client.release()}
      const observed=now();if(observed.getTime()>=Date.parse(config.expiresAt)||observed.getTime()<Date.parse(payload.acceptedAt))return deny(503)
      const source=verifyImeiSource(read,payload,config.statusKey,observed)
      // The official IMEI acknowledgement is independent of the holder's
      // validated identity/contract and the contemporaneous historic consent.
      // This status-only route has no authority to attest either or execute them.
      const facts={version:1 as const,requestRef:payload.requestRef,caseRef:payload.caseRef,scopeRef:payload.scopeRef,requestDigest:sha(body),quoteDigest:payload.quoteDigest,
        status:source?.status??'blocked' as const,imeiConfirmed:source?.imeiConfirmed??false,identityVerified:false as const,historicalConsentVerified:false as const,creditCheckPerformed:false as const,observedAt:observed.toISOString()}
      const receipt:HolderImeiStatusReceipt={...facts,evidenceDigest:hmac(config.outgoing,'finser-holder-imei-evidence-v1',{...facts,sourceDigest:source?.sourceDigest??null})}
      const signed=signHolderImeiDelivery(holderImeiReceiptChannel,config.outgoing,receipt,observed)
      for(const [k,v] of Object.entries(headers))signed.headers.set(k,v)
      return new Response(new Uint8Array(signed.body),{status:200,headers:signed.headers})
    }catch{return deny(503)}
  }
}

export function createHolderImeiStatusRuntime(env:InstitutionEnvironment,options:{factory?:InstitutionPoolFactory;clock?:()=>Date}={}){
  const clock=options.clock??(()=>new Date()),configuration=parseHolderImeiConfiguration(env,clock())
  return createImeiStatusHandler({configuration,pool:configuration?createArchiveCaseReader(configuration.runtime,options.factory):undefined,clock})
}
export const holderImeiStatusRuntime=createHolderImeiStatusRuntime(process.env)
