import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { ArchiveDiagnostic } from './consent-archive-diagnostics'

/** Separate path and key from the upstream WhatsApp decision and the financing execution routes. */
export const archiveEndpoint = Object.freeze({ channel: 'movil-consent-archive-to-finser', path: '/api/mfin/consent-archive' })
export type ArchiveSigningKey = { id: string; secret: Uint8Array }
export type ArchiveDelivery = { method: string; path: string; headers: Headers; body: Uint8Array }

const keyIdPattern = /^[A-Za-z0-9_-]{1,64}$/
const noncePattern = /^[a-f0-9]{32}$/
const digestPattern = /^[a-f0-9]{64}$/
const maxBody = 24_576
const maxSkew = 5 * 60_000

const hash = (body: Uint8Array) => createHash('sha256').update(body).digest('hex')
const validKey = (key: ArchiveSigningKey) => keyIdPattern.test(key.id) && key.secret instanceof Uint8Array && key.secret.byteLength === 32 && key.secret.some(byte => byte !== 0)
const timestamp = (value: string) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
function signature(key: ArchiveSigningKey, at: string, nonce: string, body: Uint8Array) {
  return createHmac('sha256', key.secret).update(['mfin-delivery-v1','POST',archiveEndpoint.path,archiveEndpoint.channel,key.id,at,nonce,hash(body)].join('\n')).digest('hex')
}

/** Candidate relay helper. No key generation, provisioning, or transport on import. */
export function signArchiveDelivery(key: ArchiveSigningKey, payload: unknown, now = new Date(), nonce = randomBytes(16).toString('hex')): ArchiveDelivery {
  if (!validKey(key) || !Number.isFinite(now.getTime()) || !noncePattern.test(nonce)) throw Error('Configuración de archivo inválida.')
  const body=Buffer.from(JSON.stringify(payload),'utf8'),at=now.toISOString()
  if(body.length<2||body.length>maxBody)throw Error('Archivo inválido.')
  return {method:'POST',path:archiveEndpoint.path,body,headers:new Headers({'content-type':'application/json','x-mfin-channel':archiveEndpoint.channel,
    'x-mfin-key-id':key.id,'x-mfin-timestamp':at,'x-mfin-nonce':nonce,'x-mfin-signature':signature(key,at,nonce,body)})}
}

export function verifyArchiveDelivery<T>(delivery:ArchiveDelivery,resolver:(keyId:string)=>ArchiveSigningKey|null,validate:(value:unknown)=>T|null,now:Date,diagnostic?:ArchiveDiagnostic):{payload:T;transportDigest:string}|null{
  let authenticated=false
  const get=(name:string)=>delivery.headers.get(name)??''
  const intended=get('x-mfin-channel')===archiveEndpoint.channel&&keyIdPattern.test(get('x-mfin-key-id'))
  try{
    if(delivery.method!=='POST'||delivery.path!==archiveEndpoint.path||delivery.body.length<2||delivery.body.length>maxBody||!Number.isFinite(now.getTime()))return null
    if(get('content-type')!=='application/json'||get('x-mfin-channel')!==archiveEndpoint.channel){if(intended)diagnostic?.('transport-headers-rejected');return null}
    const keyId=get('x-mfin-key-id'),at=get('x-mfin-timestamp'),nonce=get('x-mfin-nonce'),mac=get('x-mfin-signature')
    if(!keyIdPattern.test(keyId)||!timestamp(at)||!noncePattern.test(nonce)||!digestPattern.test(mac)){if(intended)diagnostic?.('transport-headers-rejected');return null}
    if(Math.abs(now.getTime()-Date.parse(at))>maxSkew){diagnostic?.('transport-clock-rejected');return null}
    const key=resolver(keyId)
    if(!key||key.id!==keyId||!validKey(key)||!timingSafeEqual(Buffer.from(signature(key,at,nonce,delivery.body),'hex'),Buffer.from(mac,'hex'))){diagnostic?.('transport-mac-rejected');return null}
    authenticated=true;diagnostic?.('transport-authenticated')
    const json=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(delivery.body),value:unknown=JSON.parse(json)
    if(JSON.stringify(value)!==json){diagnostic?.('transport-json-rejected');return null}
    const payload=validate(value)
    if(!payload){diagnostic?.('transport-submission-rejected');return null}
    return {payload,transportDigest:hash(delivery.body)}
  }catch{if(authenticated)diagnostic?.('transport-json-rejected');else if(intended)diagnostic?.('transport-mac-rejected');return null}
}
