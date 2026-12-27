import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
import {hex,keyId,utc} from '../holder-data-intake/service'
import {originationInvitePath,originationStatusPath} from './service'

export const originationChannels=['movil-multi-finance-invite-to-finser','finser-multi-finance-invite-receipt-to-movil','movil-multi-finance-status-to-finser','finser-multi-finance-status-to-movil'] as const
export type OriginationChannel=typeof originationChannels[number]
export type OriginationSigningKey={id:string;secret:Uint8Array}
export type OriginationKeys=Record<OriginationChannel,OriginationSigningKey>
const maxBody=16_384
const pathFor=(channel:OriginationChannel)=>channel===originationChannels[0]||channel===originationChannels[1]?originationInvitePath:originationStatusPath
const validKey=(key:OriginationSigningKey)=>keyId(key.id)&&key.secret.byteLength===32&&!key.secret.every(x=>x===0)
const noncePattern=/^[a-f0-9]{32}$/

function signature(channel:OriginationChannel,key:OriginationSigningKey,timestamp:string,nonce:string,body:Uint8Array){
  return createHmac('sha256',key.secret).update(['mfin-delivery-v1','POST',pathFor(channel),channel,key.id,timestamp,nonce,createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex')
}

export function signOriginationDelivery(channel:OriginationChannel,key:OriginationSigningKey,payload:unknown,now=new Date(),nonce=randomBytes(16).toString('hex')){
  if(!originationChannels.includes(channel)||!validKey(key)||!noncePattern.test(nonce)||!Number.isFinite(now.getTime()))throw Error('Transporte no disponible.')
  const data=JSON.stringify(payload);if(!data)throw Error('Transporte no disponible.')
  const body=Buffer.from(data,'utf8');if(body.length>maxBody)throw Error('Transporte no disponible.')
  const timestamp=now.toISOString()
  return {body,headers:new Headers({'content-type':'application/json','x-mfin-channel':channel,'x-mfin-key-id':key.id,'x-mfin-timestamp':timestamp,'x-mfin-nonce':nonce,'x-mfin-signature':signature(channel,key,timestamp,nonce,body)})}
}

export function verifyOriginationDelivery<T>(channel:OriginationChannel,key:OriginationSigningKey,headers:Headers,body:Uint8Array,parse:(v:unknown)=>T|null,now=new Date()):T|null{
  if(!originationChannels.includes(channel)||!validKey(key)||headers.get('content-type')!=='application/json'||headers.get('x-mfin-channel')!==channel||headers.get('x-mfin-key-id')!==key.id||body.length<2||body.length>maxBody)return null
  const timestamp=headers.get('x-mfin-timestamp'),nonce=headers.get('x-mfin-nonce')??'',mac=headers.get('x-mfin-signature')
  if(!utc(timestamp)||!Number.isFinite(now.getTime())||Math.abs(Date.parse(timestamp)-now.getTime())>120_000||!noncePattern.test(nonce)||!hex(mac))return null
  try{
    if(!timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(signature(channel,key,timestamp,nonce,body),'hex')))return null
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body),decoded=JSON.parse(raw)
    return JSON.stringify(decoded)===raw?parse(decoded):null
  }catch{return null}
}
